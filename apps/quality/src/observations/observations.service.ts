import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { dateRange, paged } from '../core/dto';
import { DirectoryService } from '../core/directory.service';
import { PrismaService } from '../core/prisma.service';
import { lockUser, nextNumber, oneMinuteAgo } from '../core/tx.util';
import { CreateObservationDto, ObservationsQueryDto, UpdateObservationDto } from './observations.dto';

const INCLUDE = {
  section: { select: { code: true, nameAr: true } },
  round: { select: { id: true, number: true, type: true } },
  fileAudit: { select: { id: true, department: true, fileId: true, fileNumber: true, patientName: true } },
} satisfies Prisma.ObservationInclude;

interface NewObservation {
  source: 'FIELD' | 'FILE_AUDIT';
  sectionCode: string;
  description: string;
  responsibleEmployeeId?: string;
  responsibleName?: string;
  roundId?: string;
  fileAuditId?: string;
}

@Injectable()
export class ObservationsService {
  constructor(private readonly prisma: PrismaService, private readonly directory: DirectoryService) {}

  /** فحص القسم والمسؤول قبل المعاملة، كي لا تُفتح معاملة لطلب مرفوض. */
  async prepare(input: NewObservation): Promise<NewObservation> {
    await this.directory.assertSection(input.sectionCode);
    const [responsible] = input.responsibleEmployeeId
      ? await this.directory.resolveEmployees([input.responsibleEmployeeId])
      : [];
    return { ...input, responsibleName: responsible?.name };
  }

  /** نقطة الإنشاء الوحيدة — اليدوية والقادمة من جولة أو تدقيق ملف. */
  async insert(tx: Prisma.TransactionClient, data: NewObservation, userId: string, createdByName: string | null) {
    return tx.observation.create({
      data: { ...data, number: await nextNumber(tx, 'QO'), createdBy: userId, createdByName },
    });
  }

  async create(dto: CreateObservationDto, user: any) {
    const data = await this.prepare({ ...dto });
    const name = await this.directory.nameOfUser(user);
    const created = await this.prisma.$transaction(async (tx) => {
      await lockUser(tx, user.userId);
      const duplicate = await tx.observation.findFirst({
        where: {
          createdBy: user.userId, description: dto.description, sectionCode: dto.sectionCode,
          roundId: null, fileAuditId: null, createdAt: { gte: oneMinuteAgo() },
        },
      });
      if (duplicate) {
        throw new ConflictException({
          code: 'OBSERVATION_JUST_CREATED', message: 'سُجّلت هذه الملاحظة قبل لحظات',
          details: { id: duplicate.id, number: duplicate.number },
        });
      }
      return this.insert(tx, data, user.userId, name);
    });
    return this.findOne(created.id);
  }

  async list(q: ObservationsQueryDto) {
    const contains = { contains: q.search, mode: 'insensitive' as const };
    const where: Prisma.ObservationWhereInput = {
      status: q.status,
      source: q.source,
      sectionCode: q.sectionCode,
      responsibleEmployeeId: q.responsibleEmployeeId,
      createdAt: dateRange(q.from, q.to),
      ...(q.search && {
        OR: [
          { number: contains }, { description: contains }, { responsibleName: contains },
          { fileAudit: { patientName: contains } },
        ],
      }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.observation.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (q.page - 1) * q.limit,
        take: q.limit,
        include: { ...INCLUDE, _count: { select: { followUps: true } } },
      }),
      this.prisma.observation.count({ where }),
    ]);
    return paged(rows.map(({ _count, ...r }) => ({ ...r, followUpsCount: _count.followUps })), total, q);
  }

  async findOne(id: string) {
    const row = await this.prisma.observation.findUnique({
      where: { id },
      include: { ...INCLUDE, followUps: { orderBy: { createdAt: 'asc' } } },
    });
    if (!row) throw new NotFoundException({ code: 'OBSERVATION_NOT_FOUND', message: 'الملاحظة غير موجودة' });
    return row;
  }

  async update(id: string, dto: UpdateObservationDto) {
    if (dto.sectionCode) await this.directory.assertSection(dto.sectionCode);
    const data: Prisma.ObservationUncheckedUpdateManyInput = {
      sectionCode: dto.sectionCode,
      description: dto.description,
    };
    if (dto.responsibleEmployeeId === null) {
      data.responsibleEmployeeId = null;
      data.responsibleName = null;
    } else if (dto.responsibleEmployeeId) {
      const [e] = await this.directory.resolveEmployees([dto.responsibleEmployeeId]);
      data.responsibleEmployeeId = e.id;
      data.responsibleName = e.name;
    }
    await this.updateOpen(this.prisma, id, data);
    return this.findOne(id);
  }

  async addFollowUp(id: string, note: string, user: any) {
    const createdByName = await this.directory.nameOfUser(user);
    await this.prisma.$transaction(async (tx) => {
      await this.updateOpen(tx, id, { updatedAt: new Date() });
      await tx.observationFollowUp.create({ data: { observationId: id, note, createdBy: user.userId, createdByName } });
    });
    return this.findOne(id);
  }

  /** الإغلاق وإعادة الفتح يُسجَّلان في سجل المتابعات، فلا يضيع من أغلق ومتى. */
  async setStatus(id: string, status: 'CLOSED' | 'IN_FOLLOW_UP', note: string | undefined, user: any) {
    const name = await this.directory.nameOfUser(user);
    const closing = status === 'CLOSED';
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.observation.updateMany({
        where: { id, status: closing ? 'IN_FOLLOW_UP' : 'CLOSED' },
        data: {
          status,
          closedAt: closing ? new Date() : null,
          closedBy: closing ? user.userId : null,
          closedByName: closing ? name : null,
        },
      });
      if (!count) {
        await this.assertExists(tx, id);
        throw new BadRequestException({
          code: closing ? 'ALREADY_CLOSED' : 'NOT_CLOSED',
          message: closing ? 'الملاحظة مغلقة مسبقاً' : 'الملاحظة قيد المتابعة أصلاً',
        });
      }
      await tx.observationFollowUp.create({
        data: {
          observationId: id, kind: closing ? 'CLOSED' : 'REOPENED', note,
          createdBy: user.userId, createdByName: name,
        },
      });
    });
    return this.findOne(id);
  }

  // الشرط داخل الكتابة نفسها: لا تُعدَّل ملاحظة أُغلقت بنفس اللحظة
  private async updateOpen(db: Prisma.TransactionClient, id: string, data: Prisma.ObservationUncheckedUpdateManyInput) {
    const { count } = await db.observation.updateMany({ where: { id, status: 'IN_FOLLOW_UP' }, data });
    if (count) return;
    await this.assertExists(db, id);
    throw new BadRequestException({ code: 'OBSERVATION_CLOSED', message: 'الملاحظة مغلقة، أعد فتحها أولاً' });
  }

  private async assertExists(db: Prisma.TransactionClient, id: string) {
    const row = await db.observation.findUnique({ where: { id }, select: { id: true } });
    if (!row) throw new NotFoundException({ code: 'OBSERVATION_NOT_FOUND', message: 'الملاحظة غير موجودة' });
  }
}
