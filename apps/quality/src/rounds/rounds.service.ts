import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { unlink } from 'fs/promises';
import { dateRange, paged, PageQueryDto } from '../core/dto';
import { DirectoryService } from '../core/directory.service';
import { PrismaService } from '../core/prisma.service';
import { lockUser, nextNumber, oneMinuteAgo } from '../core/tx.util';
import { ObservationsService } from '../observations/observations.service';
import { matchAnswers } from './checklist.util';
import { mimeOf } from './round-files.config';
import { ChecklistQueryDto, CreateRoundDto, RoundsQueryDto } from './rounds.dto';

const ROUND_TYPE_NAMES: Record<string, string> = { MORNING: 'صباحية', EVENING: 'مسائية', SPECIALIZED: 'تخصصية' };
const SECTION = { select: { code: true, nameAr: true } };
const ATTACHMENT = { select: { id: true, fileName: true, mimeType: true, size: true, createdAt: true } };

@Injectable()
export class RoundsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly directory: DirectoryService,
    private readonly observations: ObservationsService,
  ) {}

  /** أقسام الجولة التخصصية = الأقسام التي لها بنود، لا كل الأقسام. */
  specializedSections() {
    return this.prisma.section.findMany({
      where: { isActive: true, items: { some: { roundType: 'SPECIALIZED', isActive: true } } },
      orderBy: { position: 'asc' },
      ...SECTION,
    });
  }

  async checklist({ type, sectionCode }: ChecklistQueryDto) {
    if (type === 'SPECIALIZED' && !sectionCode) {
      throw new BadRequestException({ code: 'SECTION_REQUIRED', message: 'اختر قسم الجولة التخصصية' });
    }
    if (type !== 'SPECIALIZED' && sectionCode) {
      throw new BadRequestException({ code: 'SECTION_NOT_ALLOWED', message: 'الجولة اليومية بلا قسم' });
    }
    const items = await this.prisma.checklistItem.findMany({
      where: { roundType: type, sectionCode: sectionCode ?? null, isActive: true },
      orderBy: { position: 'asc' },
    });
    if (!items.length) {
      throw new BadRequestException({ code: 'NO_CHECKLIST', message: 'لا بنود لهذا الاختيار' });
    }
    return items;
  }

  async create(dto: CreateRoundDto, user: any) {
    if (!dto.note && (dto.noteSectionCode || dto.noteResponsibleEmployeeId)) {
      throw new BadRequestException({ code: 'NOTE_REQUIRED', message: 'القسم والمسؤول يخصّان الملاحظة، ولا ملاحظة مكتوبة' });
    }
    const items = await this.checklist({ type: dto.type, sectionCode: dto.sectionCode });
    const matched = matchAnswers(items, dto.answers);

    const people = await this.directory.resolveEmployees(matched.flatMap((m) => m.employeeIds ?? []));
    const nameById = new Map(people.map((p) => [p.id, p.name]));
    const createdByName = await this.directory.nameOfUser(user);
    const observation = dto.note
      ? await this.observations.prepare({
          source: 'FIELD',
          // بلا اختيار: قسم الجولة التخصصية، أو «عام» لليومية
          sectionCode: dto.noteSectionCode ?? dto.sectionCode ?? 'GENERAL',
          description: dto.note,
          responsibleEmployeeId: dto.noteResponsibleEmployeeId,
        })
      : null;

    // الجولة وملاحظتها معاً أو لا شيء
    const id = await this.prisma.$transaction(async (tx) => {
      await lockUser(tx, user.userId);
      const duplicate = await tx.round.findFirst({
        where: {
          createdBy: user.userId, type: dto.type, sectionCode: dto.sectionCode ?? null,
          createdAt: { gte: oneMinuteAgo() },
        },
      });
      if (duplicate) {
        throw new ConflictException({
          code: 'ROUND_JUST_CREATED', message: 'سُجّلت هذه الجولة قبل لحظات',
          details: { id: duplicate.id, number: duplicate.number },
        });
      }
      const round = await tx.round.create({
        data: {
          number: await nextNumber(tx, 'QR'),
          type: dto.type,
          sectionCode: dto.sectionCode,
          note: dto.note,
          createdBy: user.userId,
          createdByName,
          answers: {
            create: matched.map(({ item, answer, employeeIds }) => ({
              itemCode: item.code,
              itemText: item.text,
              position: item.position,
              answer,
              employees: employeeIds
                ? employeeIds.map((e) => ({ id: e, name: nameById.get(e)! }))
                : Prisma.DbNull,
            })),
          },
        },
      });
      if (observation) {
        await this.observations.insert(tx, { ...observation, roundId: round.id }, user.userId, createdByName);
      }
      return round.id;
    });
    return this.findOne(id);
  }

  async list(q: RoundsQueryDto) {
    const where: Prisma.RoundWhereInput = {
      type: q.type,
      sectionCode: q.sectionCode,
      createdAt: dateRange(q.from, q.to),
      ...(q.search && {
        OR: ['number', 'note', 'createdByName'].map((f) => ({ [f]: { contains: q.search, mode: 'insensitive' } })),
      }),
    };
    const [rounds, total] = await Promise.all([
      this.prisma.round.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (q.page - 1) * q.limit,
        take: q.limit,
        include: { section: SECTION, answers: { select: { answer: true } }, _count: { select: { attachments: true } } },
      }),
      this.prisma.round.count({ where }),
    ]);
    const items = rounds.map(({ answers, _count, ...r }) => ({
      ...r,
      attachmentsCount: _count.attachments,
      summary: {
        compliant: answers.filter((a) => a.answer === 'COMPLIANT').length,
        nonCompliant: answers.filter((a) => a.answer === 'NON_COMPLIANT').length,
        needsImprovement: answers.filter((a) => a.answer === 'NEEDS_IMPROVEMENT').length,
      },
    }));
    return paged(items, total, q);
  }

  /** الموظفون المختارون ببنود الأشخاص: سطر لكل (جولة، بند، موظف)، الأحدث أولاً. */
  async nonCompliant(q: PageQueryDto) {
    const range = dateRange(q.from, q.to);
    const search = q.search ? `%${q.search.replace(/\s+/g, ' ').replace(/[\\%_]/g, (c) => '\\' + c)}%` : null;
    const where = Prisma.sql`
      WHERE ra.employees IS NOT NULL AND jsonb_typeof(ra.employees) = 'array'
        ${range?.gte ? Prisma.sql`AND r."createdAt" >= ${range.gte}` : Prisma.empty}
        ${range?.lt ? Prisma.sql`AND r."createdAt" < ${range.lt}` : Prisma.empty}
        ${search ? Prisma.sql`AND regexp_replace(e->>'name', '\\s+', ' ', 'g') ILIKE ${search}` : Prisma.empty}`;
    const from = Prisma.sql`
      FROM quality.round_answers ra
      JOIN quality.rounds r ON r.id = ra."roundId"
      LEFT JOIN quality.sections s ON s.code = r."sectionCode"
      CROSS JOIN LATERAL jsonb_array_elements(ra.employees) e`;
    const [rows, [{ total }]] = await Promise.all([
      this.prisma.$queryRaw<any[]>`
        SELECT e->>'id' AS "employeeId", e->>'name' AS "employeeName",
               ra."itemCode", ra."itemText", r.id AS "roundId", r.number AS "roundNumber",
               r.type::text AS "roundType", r."sectionCode", s."nameAr" AS "sectionName", r."createdAt" AS "roundDate"
        ${from} ${where}
        ORDER BY r."createdAt" DESC, ra.position, e->>'name'
        LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`,
      this.prisma.$queryRaw<Array<{ total: number }>>`SELECT count(*)::int AS total ${from} ${where}`,
    ]);
    const items = rows.map((r) => ({ ...r, roundTypeName: ROUND_TYPE_NAMES[r.roundType] ?? r.roundType }));
    return paged(items, total, q);
  }

  async findOne(id: string) {
    const round = await this.prisma.round.findUnique({
      where: { id },
      include: {
        section: SECTION,
        answers: { orderBy: { position: 'asc' } },
        attachments: { orderBy: { createdAt: 'asc' }, ...ATTACHMENT },
        observations: { select: { id: true, number: true, status: true } },
      },
    });
    if (!round) throw new NotFoundException({ code: 'ROUND_NOT_FOUND', message: 'الجولة غير موجودة' });
    return round;
  }

  async addAttachment(roundId: string, file: Express.Multer.File | undefined, user: any) {
    if (!file) throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'لم يُرفق ملف' });
    try {
      const round = await this.prisma.round.findUnique({ where: { id: roundId }, select: { id: true } });
      if (!round) throw new NotFoundException({ code: 'ROUND_NOT_FOUND', message: 'الجولة غير موجودة' });
      return await this.prisma.roundAttachment.create({
        data: {
          roundId,
          // multer يقرأ الاسم latin1 فتتشوّه العربية
          fileName: Buffer.from(file.originalname, 'latin1').toString('utf8'),
          storedName: file.filename,
          mimeType: mimeOf(file.originalname),
          size: file.size,
          uploadedBy: user.userId,
        },
        ...ATTACHMENT,
      });
    } catch (err) {
      // الملف الذي رُفع للتوّ ولم يُسجَّل — لا يبقى يتيماً على القرص
      await unlink(file.path).catch(() => {});
      throw err;
    }
  }

  async attachment(roundId: string, id: string) {
    const att = await this.prisma.roundAttachment.findFirst({ where: { id, roundId } });
    if (!att) throw new NotFoundException({ code: 'ATTACHMENT_NOT_FOUND', message: 'المرفق غير موجود' });
    return att;
  }
}
