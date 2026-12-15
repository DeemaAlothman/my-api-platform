import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditDepartment, Prisma } from '@prisma/client';
import { dateRange, paged } from '../core/dto';
import { DirectoryService } from '../core/directory.service';
import { PrismaService } from '../core/prisma.service';
import { lockUser, oneMinuteAgo } from '../core/tx.util';
import { ObservationsService } from '../observations/observations.service';
import { FileAuditsQueryDto, ReviewFileDto } from './file-audits.dto';

const DEPARTMENT_NAMES: Record<AuditDepartment, string> = {
  PROSTHETICS: 'الأطراف الصناعية',
  ORTHOTICS: 'المقومات',
  PHYSIO: 'العلاج الفيزيائي',
  PODIATRY: 'طب الأقدام',
};

// القسم يُفعَّل حين تُحدَّد حقوله الإجبارية. الأطراف وحدها تحسب نواقصها اليوم.
const READY: AuditDepartment[] = ['PROSTHETICS'];

const PROSTHETICS_SECTIONS: Record<string, string> = {
  team: 'الفريق المعالج',
  general_assessment: 'التقييم العام',
  upper_assessment: 'تقييم الطرف العلوي',
  lower_assessment: 'تقييم الطرف السفلي',
  treatment_program: 'برنامج العلاج',
  review_program: 'برنامج المراجعة',
  gait_analysis: 'تحليل المشي',
  balance_assessment: 'تقييم التوازن',
  final_evaluation: 'التقييم النهائي',
};

interface FileRow {
  fileId: string;
  fileNumber: string;
  patientId: string;
  patientName: string | null;
  caseStatus: string;
  amputationType: string[];
  stillMissing: boolean;
  missingFields: Array<{ section: string; field: string }> | null;
  createdAt: Date;
  auditId: string | null;
  status: string | null;
  note: string | null;
  reviewedByName: string | null;
  reviewedAt: Date | null;
}

export function missingReason(missing: FileRow['missingFields']): string | null {
  if (!missing?.length) return null;
  const counts = new Map<string, number>();
  for (const m of missing) counts.set(m.section, (counts.get(m.section) ?? 0) + 1);
  return 'حقول ناقصة: ' + [...counts].map(([s, n]) => `${PROSTHETICS_SECTIONS[s] ?? s} (${n})`).join('، ');
}

@Injectable()
export class FileAuditsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly directory: DirectoryService,
    private readonly observations: ObservationsService,
  ) {}

  departments() {
    return (Object.keys(DEPARTMENT_NAMES) as AuditDepartment[]).map((code) => ({
      code, nameAr: DEPARTMENT_NAMES[code], isReady: READY.includes(code),
    }));
  }

  async list(q: FileAuditsQueryDto) {
    this.assertReady(q.department);
    const created = dateRange(q.from, q.to);
    const term = q.search && `%${q.search.replace(/\s+/g, ' ')}%`;
    // الملف الذي راجعته الجودة يبقى ظاهراً بعد اكتماله، فلا يختفي أثر المراجعة
    const filters: Prisma.Sql[] = [Prisma.sql`c."deletedAt" IS NULL AND (c."hasMissingFields" OR a.id IS NOT NULL)`];
    if (created?.gte) filters.push(Prisma.sql`c."createdAt" >= ${created.gte}`);
    if (created?.lt) filters.push(Prisma.sql`c."createdAt" < ${created.lt}`);
    if (q.status === 'NOT_REVIEWED') filters.push(Prisma.sql`a.id IS NULL`);
    else if (q.status) filters.push(Prisma.sql`a.status::text = ${q.status}`);
    if (term) {
      filters.push(Prisma.sql`(c."caseNumber" ILIKE ${term}
        OR regexp_replace(p."firstName" || ' ' || p."lastName", '\\s+', ' ', 'g') ILIKE ${term})`);
    }
    const where = Prisma.join(filters, ' AND ');
    const [rows, totals] = await Promise.all([
      this.prisma.$queryRaw<FileRow[]>`
        ${this.prostheticsSelect()} WHERE ${where}
        ORDER BY c."createdAt" DESC, c.id LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`,
      this.prisma.$queryRaw<Array<{ total: number }>>`
        SELECT count(*)::int AS total ${this.prostheticsFrom()} WHERE ${where}`,
    ]);
    return paged(rows.map((r) => this.present(r)), totals[0].total, q);
  }

  async review(department: AuditDepartment, fileId: string, dto: ReviewFileDto, user: any) {
    this.assertReady(department);
    if (dto.status === 'NOTE' && !dto.note) {
      throw new BadRequestException({ code: 'NOTE_REQUIRED', message: 'اكتب الملاحظة' });
    }
    if (!dto.note && dto.responsibleEmployeeId) {
      throw new BadRequestException({ code: 'NOTE_REQUIRED', message: 'المسؤول يخصّ الملاحظة، ولا ملاحظة مكتوبة' });
    }
    const file = await this.findFile(fileId);
    const reviewedByName = await this.directory.nameOfUser(user);
    const observation = dto.note
      ? await this.observations.prepare({
          source: 'FILE_AUDIT',
          sectionCode: department,
          description: `${file.patientName ?? 'مريض'} (${file.fileNumber}): ${dto.note}`,
          responsibleEmployeeId: dto.responsibleEmployeeId,
        })
      : null;

    await this.prisma.$transaction(async (tx) => {
      await lockUser(tx, user.userId);
      const data = {
        status: dto.status,
        // تغيير الحالة بلا ملاحظة لا يمحو آخر ملاحظة
        note: dto.note,
        fileNumber: file.fileNumber,
        patientName: file.patientName,
        reviewedBy: user.userId,
        reviewedByName,
      };
      const audit = await tx.fileAudit.upsert({
        where: { department_fileId: { department, fileId } },
        create: { department, fileId, ...data },
        update: data,
      });
      if (!observation) return;
      const duplicate = await tx.observation.findFirst({
        where: { fileAuditId: audit.id, description: observation.description, createdAt: { gte: oneMinuteAgo() } },
      });
      if (duplicate) {
        throw new ConflictException({
          code: 'OBSERVATION_JUST_CREATED', message: 'سُجّلت هذه الملاحظة قبل لحظات',
          details: { id: duplicate.id, number: duplicate.number },
        });
      }
      await this.observations.insert(tx, { ...observation, fileAuditId: audit.id }, user.userId, reviewedByName);
    });
    return this.findOne(department, fileId);
  }

  async findOne(department: AuditDepartment, fileId: string) {
    this.assertReady(department);
    const file = await this.findFile(fileId);
    const observations = file.auditId
      ? await this.prisma.observation.findMany({
          where: { fileAuditId: file.auditId },
          orderBy: { createdAt: 'desc' },
          select: { id: true, number: true, status: true, description: true, createdAt: true },
        })
      : [];
    return { ...this.present(file), observations };
  }

  private assertReady(department: AuditDepartment) {
    if (!READY.includes(department)) {
      throw new BadRequestException({
        code: 'DEPARTMENT_NOT_READY', message: `لم تُحدَّد الحقول الإجبارية لقسم ${DEPARTMENT_NAMES[department]} بعد`,
      });
    }
  }

  private async findFile(fileId: string) {
    const rows = await this.prisma.$queryRaw<FileRow[]>`
      ${this.prostheticsSelect()} WHERE c.id = ${fileId} AND c."deletedAt" IS NULL`;
    if (!rows[0]) throw new NotFoundException({ code: 'FILE_NOT_FOUND', message: 'الملف غير موجود' });
    return rows[0];
  }

  private present(r: FileRow) {
    return {
      ...r,
      department: 'PROSTHETICS' as const,
      departmentName: DEPARTMENT_NAMES.PROSTHETICS,
      missingFields: r.missingFields ?? [],
      reason: missingReason(r.missingFields),
    };
  }

  // قراءة فقط من مخططي الأطراف والمرضى
  private prostheticsFrom() {
    return Prisma.sql`
      FROM clinic_prosthetics.prosthetics_cases c
      LEFT JOIN clinic_patients.patients p ON p.id = c."patientId"
      LEFT JOIN quality.file_audits a ON a."fileId" = c.id AND a.department = 'PROSTHETICS'`;
  }

  private prostheticsSelect() {
    return Prisma.sql`
      SELECT c.id AS "fileId", c."caseNumber" AS "fileNumber", c."patientId",
             trim(regexp_replace(p."firstName" || ' ' || p."lastName", '\\s+', ' ', 'g')) AS "patientName",
             c.status::text AS "caseStatus", c."amputationType"::text[] AS "amputationType",
             c."hasMissingFields" AS "stillMissing", c."missingFields", c."createdAt",
             a.id AS "auditId", a.status::text AS status, a.note,
             a."reviewedByName", a."updatedAt" AS "reviewedAt"
      ${this.prostheticsFrom()}`;
  }
}
