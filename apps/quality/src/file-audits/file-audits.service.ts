import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditDepartment, Prisma } from '@prisma/client';
import { dateRange, paged } from '../core/dto';
import { DirectoryService } from '../core/directory.service';
import { PrismaService } from '../core/prisma.service';
import { lockUser, oneMinuteAgo } from '../core/tx.util';
import { ObservationsService } from '../observations/observations.service';
import { APPOINTMENT_TYPES } from './appointment-types';
import { CaseLink, resolveCases } from './case-links';
import { FileAuditsQueryDto, ReviewFileDto, ReviewsQueryDto } from './file-audits.dto';

const DEPARTMENT_NAMES: Record<AuditDepartment, string> = {
  PROSTHETICS: 'الأطراف الصناعية',
  ORTHOTICS: 'المقومات',
  PHYSIO: 'العلاج الفيزيائي',
  PODIATRY: 'طب الأقدام',
  MEDICAL: 'الإدارة الطبية',
};

// المواعيد الأقدم لا تدخل السجل، كي لا يمتلئ بالقديم دفعة واحدة
const AUDIT_FROM = new Date(process.env.QUALITY_AUDIT_FROM || '2026-12-16T00:00:00+03:00');

// مواعيد لم يحضرها المريض: لا شيء فيها يُدقَّق
const NOT_ATTENDED = ['CANCELLED', 'NO_SHOW', 'APOLOGIZED', 'RESCHEDULED'];

const DEPT_PHYSIO = '8893e27d-3581-42b6-8111-0fb743ca2403';
const DEPT_MEDICAL = 'dd6fe59f-6b38-44b7-8e13-4df9f6a69701';

interface FileRow {
  fileId: string;
  fileNumber: string | null;
  patientId: string | null;
  patientName: string | null;
  caseId: string | null;
  department: AuditDepartment;
  appointmentType: string;
  appointmentStatus: string;
  appointmentAt: Date;
  practitionerName: string | null;
  createdAt: Date;
  auditId: string | null;
  status: string | null;
  note: string | null;
  reviewedByName: string | null;
  reviewedAt: Date | null;
}

const typeName = (type: string) => APPOINTMENT_TYPES[type] ?? type;
const damascusDay = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Damascus' }).format(d);

@Injectable()
export class FileAuditsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly directory: DirectoryService,
    private readonly observations: ObservationsService,
  ) {}

  departments() {
    return (Object.keys(DEPARTMENT_NAMES) as AuditDepartment[]).map((code) => ({
      code, nameAr: DEPARTMENT_NAMES[code], isReady: true,
    }));
  }

  async list(q: FileAuditsQueryDto) {
    const range = dateRange(q.from, q.to);
    const term = q.search && `%${q.search.replace(/\s+/g, ' ')}%`;
    const filters: Prisma.Sql[] = [this.visible()];
    if (q.department) filters.push(Prisma.sql`x.department = ${q.department}`);
    if (q.excludeReviews) filters.push(Prisma.sql`x."appointmentType" <> 'REVIEW'`);
    if (q.appointmentType) filters.push(Prisma.sql`x."appointmentType" = ${q.appointmentType}`);
    if (range?.gte) filters.push(Prisma.sql`x."appointmentAt" >= ${range.gte}`);
    if (range?.lt) filters.push(Prisma.sql`x."appointmentAt" < ${range.lt}`);
    if (q.status === 'NOT_REVIEWED') filters.push(Prisma.sql`x."auditId" IS NULL`);
    else if (q.status) filters.push(Prisma.sql`x.status = ${q.status}`);
    if (term) filters.push(Prisma.sql`(x."fileNumber" ILIKE ${term} OR x."patientName" ILIKE ${term})`);
    const where = Prisma.join(filters, ' AND ');
    const [rows, totals] = await Promise.all([
      this.prisma.$queryRaw<FileRow[]>`
        SELECT * FROM (${this.appointmentFiles()}) x WHERE ${where}
        ORDER BY x."appointmentAt" DESC, x."fileId" LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`,
      this.prisma.$queryRaw<Array<{ total: number }>>`
        SELECT count(*)::int AS total FROM (${this.appointmentFiles()}) x WHERE ${where}`,
    ]);
    const links = await resolveCases(this.prisma, rows);
    return paged(rows.map((r) => this.present(r, links.get(r.fileId)!)), totals[0].total, q);
  }

  /** مواعيد «مراجعة» مجمّعة لكل مريض وقسم، بنفس شرط الظهور في السجل الرئيسي. */
  async reviews(q: ReviewsQueryDto) {
    const range = dateRange(q.from, q.to);
    const term = q.search && `%${q.search.replace(/\s+/g, ' ')}%`;
    const filters: Prisma.Sql[] = [this.visible(), Prisma.sql`x."appointmentType" = 'REVIEW'`];
    if (q.department) filters.push(Prisma.sql`x.department = ${q.department}`);
    if (range?.gte) filters.push(Prisma.sql`x."appointmentAt" >= ${range.gte}`);
    if (range?.lt) filters.push(Prisma.sql`x."appointmentAt" < ${range.lt}`);
    if (term) filters.push(Prisma.sql`(x."fileNumber" ILIKE ${term} OR x."patientName" ILIKE ${term})`);
    const grouped = Prisma.sql`
      SELECT max(x."patientId"::text) AS "patientId",
             (array_agg(x."patientName" ORDER BY x."appointmentAt" DESC))[1] AS "patientName",
             (array_agg(x."fileNumber" ORDER BY x."appointmentAt" DESC))[1] AS "fileNumber",
             x.department,
             count(*)::int AS "reviewCount",
             max(x."appointmentAt") AS "lastReviewAt",
             (array_agg(x."fileId" ORDER BY x."appointmentAt" DESC))[1] AS "lastFileId"
      FROM (${this.appointmentFiles()}) x
      WHERE ${Prisma.join(filters, ' AND ')}
      GROUP BY COALESCE(x."patientId"::text, 'name:' || x."patientName"), x.department
      ${q.minReviews ? Prisma.sql`HAVING count(*) >= ${q.minReviews}` : Prisma.empty}`;
    const [rows, totals] = await Promise.all([
      this.prisma.$queryRaw<Array<{ department: AuditDepartment } & Record<string, any>>>`
        SELECT * FROM (${grouped}) g ORDER BY g."lastReviewAt" DESC, g."lastFileId"
        LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`,
      this.prisma.$queryRaw<Array<{ total: number }>>`SELECT count(*)::int AS total FROM (${grouped}) g`,
    ]);
    const items = rows.map((r) => ({ ...r, departmentName: DEPARTMENT_NAMES[r.department] }));
    return paged(items, totals[0].total, q);
  }

  /**
   * أرقام لوحة المؤشرات، بنفس شرط الظهور في السجل. ضمن المدة على تاريخ الموعد،
   * وما لم يُدقَّق بعد يُعدّ بلا تاريخ (الوضع الحالي).
   */
  async dashboardStats(start: Date, end: Date, department?: string) {
    const dept = department ? Prisma.sql`AND x.department = ${department}` : Prisma.empty;
    const files = Prisma.sql`(${this.appointmentFiles()}) x`;
    const inRange = Prisma.sql`x."appointmentAt" >= ${start} AND x."appointmentAt" < ${end}`;
    const [audited, pending, reviews, reviewPatients] = await Promise.all([
      this.prisma.$queryRaw<Array<{ department: AuditDepartment; status: string | null; n: number }>>`
        SELECT x.department, x.status, count(*)::int AS n FROM ${files}
        WHERE ${this.visible()} AND x."appointmentType" <> 'REVIEW' AND ${inRange} ${dept}
        GROUP BY 1, 2`,
      this.prisma.$queryRaw<Array<{ department: AuditDepartment; n: number }>>`
        SELECT x.department, count(*)::int AS n FROM ${files}
        WHERE ${this.visible()} AND x."appointmentType" <> 'REVIEW' AND x."auditId" IS NULL ${dept}
        GROUP BY 1`,
      this.prisma.$queryRaw<Array<{ department: AuditDepartment; n: number }>>`
        SELECT x.department, count(*)::int AS n FROM ${files}
        WHERE ${this.visible()} AND x."appointmentType" = 'REVIEW' AND ${inRange} ${dept}
        GROUP BY 1`,
      this.prisma.$queryRaw<Array<{ n: number }>>`
        SELECT count(DISTINCT COALESCE(x."patientId"::text, 'name:' || x."patientName"))::int AS n FROM ${files}
        WHERE ${this.visible()} AND x."appointmentType" = 'REVIEW' AND ${inRange} ${dept}`,
    ]);
    return { audited, pending, reviews, reviewPatients: reviewPatients[0]?.n ?? 0, names: DEPARTMENT_NAMES };
  }

  // ما راجعته الجودة يبقى ظاهراً ولو تغيّرت حالة الموعد، فلا يختفي أثر المراجعة
  private visible() {
    return Prisma.sql`(x."auditId" IS NOT NULL OR (
      x."appointmentAt" >= ${AUDIT_FROM} AND x."appointmentAt" <= ${new Date()}
      AND x."appointmentStatus" <> ALL(${NOT_ATTENDED}::text[])))`;
  }

  async review(fileId: string, dto: ReviewFileDto, user: any) {
    if (dto.status === 'NOTE' && !dto.note) {
      throw new BadRequestException({ code: 'NOTE_REQUIRED', message: 'اكتب الملاحظة' });
    }
    if (!dto.note && dto.responsibleEmployeeId) {
      throw new BadRequestException({ code: 'NOTE_REQUIRED', message: 'المسؤول يخصّ الملاحظة، ولا ملاحظة مكتوبة' });
    }
    const file = await this.findFile(fileId);
    const { department } = file;
    const reviewedByName = await this.directory.nameOfUser(user);
    const observation = dto.note
      ? await this.observations.prepare({
          source: 'FILE_AUDIT',
          sectionCode: department,
          description: `${file.patientName ?? 'مريض'} (${[file.fileNumber, typeName(file.appointmentType), damascusDay(file.appointmentAt)].filter(Boolean).join('، ')}): ${dto.note}`,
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
    return this.findOne(fileId);
  }

  async findOne(fileId: string) {
    const file = await this.findFile(fileId);
    const observations = file.auditId
      ? await this.prisma.observation.findMany({
          where: { fileAuditId: file.auditId },
          orderBy: { createdAt: 'desc' },
          select: { id: true, number: true, status: true, description: true, createdAt: true },
        })
      : [];
    const links = await resolveCases(this.prisma, [file]);
    return { ...this.present(file, links.get(file.fileId)!), observations };
  }

  private async findFile(fileId: string) {
    const rows = await this.prisma.$queryRaw<FileRow[]>`${this.appointmentFiles(fileId)}`;
    if (!rows[0]) throw new NotFoundException({ code: 'FILE_NOT_FOUND', message: 'الموعد غير موجود' });
    return rows[0];
  }

  private present(r: FileRow, link: CaseLink) {
    return {
      ...r,
      ...link,
      departmentName: DEPARTMENT_NAMES[r.department],
      appointmentTypeName: typeName(r.appointmentType),
      reason: typeName(r.appointmentType),
    };
  }

  // قراءة فقط من مخططات المواعيد والمرضى والموظفين.
  // الأطراف وطب الأقدام قسم واحد بالنظام، فيُفصلان بملف الموعد ثم بنوعه. وما رُوجع يثبت على قسمه وقت المراجعة.
  private appointmentFiles(id?: string) {
    return Prisma.sql`
      SELECT a.id AS "fileId",
             p."patientNumber" AS "fileNumber",
             a."patientId",
             trim(regexp_replace(COALESCE(p."firstName" || ' ' || p."lastName", a."patientName"), '\\s+', ' ', 'g')) AS "patientName",
             a."caseId",
             COALESCE(f.department::text, CASE
               WHEN a."appointmentType"::text = 'ORTHOTICS' THEN 'ORTHOTICS'
               WHEN a."caseType"::text = 'PROSTHETICS' THEN 'PROSTHETICS'
               WHEN a."caseType"::text = 'PHYSIO' OR a."departmentId" = ${DEPT_PHYSIO}
                 OR a."appointmentType"::text IN ('SESSION', 'ASSESSMENT', 'FOLLOW_UP') THEN 'PHYSIO'
               WHEN a."appointmentType"::text IN ('ANALYSIS', 'INSTALLATION', 'FOOT_ANALYSIS_EXAMINATION') THEN 'PODIATRY'
               WHEN a."appointmentType"::text = 'LIMB_PATIENT_EXAMINATION' THEN 'PROSTHETICS'
               WHEN a."appointmentType"::text = 'ORTHOPEDIC_EXAMINATION' OR a."departmentId" = ${DEPT_MEDICAL} THEN 'MEDICAL'
               WHEN a."appointmentType"::text = 'REVIEW'
                 AND EXISTS (SELECT 1 FROM clinic_podiatry.podiatry_receptions r WHERE r."patientId" = a."patientId")
                 AND NOT EXISTS (SELECT 1 FROM clinic_prosthetics.prosthetics_cases c
                                 WHERE c."patientId" = a."patientId" AND c."deletedAt" IS NULL) THEN 'PODIATRY'
               ELSE 'PROSTHETICS' END) AS department,
             a."appointmentType"::text AS "appointmentType",
             a.status::text AS "appointmentStatus",
             a."startTime" AS "appointmentAt",
             (SELECT string_agg(trim(regexp_replace(e."firstNameAr" || ' ' || e."lastNameAr", '\\s+', ' ', 'g')), '، ')
              FROM users.employees e
              WHERE e."userId" = ANY(CASE WHEN cardinality(a."therapistIds") > 0 THEN a."therapistIds"
                                          ELSE ARRAY[COALESCE(a."physiotherapistId", a."practitionerId")] END)
             ) AS "practitionerName",
             a."createdAt",
             f.id AS "auditId", f.status::text AS status, f.note,
             f."reviewedByName", f."updatedAt" AS "reviewedAt"
      FROM clinic_appointments.appointments a
      LEFT JOIN clinic_patients.patients p ON p.id = a."patientId"
      LEFT JOIN quality.file_audits f ON f."fileId" = a.id
      ${id ? Prisma.sql`WHERE a.id = ${id}` : Prisma.empty}`;
  }
}
