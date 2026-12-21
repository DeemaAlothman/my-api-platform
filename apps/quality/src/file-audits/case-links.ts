import { AuditDepartment } from '@prisma/client';
import { PrismaService } from '../core/prisma.service';

// حالات المريض في كل الأقسام. معاينات الطبيب مخزَّنة مع حالات الفيزيو، وهي حالات الإدارة الطبية.
interface PatientCase {
  id: string;
  patientId: string;
  department: AuditDepartment;
  createdAt: Date;
  endedAt: Date | null;
  cancelled: boolean;
}

export interface CaseLinkInput {
  fileId: string;
  patientId: string | null;
  caseId: string | null;
  department: AuditDepartment;
  appointmentAt: Date;
}

export interface CaseLink {
  caseId: string | null;
  caseDepartment: AuditDepartment | null;
  // DIRECT: الموعد حُجز على الحالة نفسها. INFERRED: استُنتجت من ملف المريض
  caseLink: 'DIRECT' | 'INFERRED' | null;
}

const NO_CASE: CaseLink = { caseId: null, caseDepartment: null, caseLink: null };
const day = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Damascus' }).format(d);

/** حالة كل موعد. ما لا يُحسم بحالة واحدة يبقى بلا حالة، فلا تُفتح حالة خاطئة. */
export async function resolveCases(prisma: PrismaService, rows: CaseLinkInput[]): Promise<Map<string, CaseLink>> {
  const patientIds = [...new Set(rows.map((r) => r.patientId).filter((x): x is string => !!x))];
  const caseIds = [...new Set(rows.map((r) => r.caseId).filter((x): x is string => !!x))];
  if (!patientIds.length && !caseIds.length) return new Map(rows.map((r) => [r.fileId, NO_CASE]));

  const [cases, sessions] = await Promise.all([
    prisma.$queryRaw<PatientCase[]>`
      SELECT * FROM (
        SELECT id, "patientId", 'PROSTHETICS' AS department, "createdAt", NULL::timestamp AS "endedAt", false AS cancelled
          FROM clinic_prosthetics.prosthetics_cases WHERE "deletedAt" IS NULL
        UNION ALL
        SELECT id, "patientId", CASE WHEN "caseType"::text = 'DOCTOR_EXAM' THEN 'MEDICAL' ELSE 'PHYSIO' END,
               "createdAt", "dischargedAt", status::text = 'CANCELLED'
          FROM clinic_physio.physio_cases WHERE "deletedAt" IS NULL
        UNION ALL
        SELECT id, "patientId", 'PODIATRY', "createdAt", NULL::timestamp, false FROM clinic_podiatry.podiatry_receptions
        UNION ALL
        SELECT id, "patientId", 'ORTHOTICS', "createdAt", NULL::timestamp, false
          FROM clinic_orthotics.orthotics_receptions WHERE "deletedAt" IS NULL
      ) c WHERE c."patientId" = ANY(${patientIds}::text[]) OR c.id = ANY(${caseIds}::text[])`,
    prisma.$queryRaw<Array<{ caseId: string; at: Date }>>`
      SELECT s."caseId", s."sessionDate" AS at
      FROM (SELECT "caseId", "sessionDate" FROM clinic_physio.physio_sessions
            UNION ALL SELECT "caseId", "sessionDate" FROM clinic_physio.physio_follow_ups) s
      JOIN clinic_physio.physio_cases c ON c.id = s."caseId"
      WHERE c."patientId" = ANY(${patientIds}::text[])`,
  ]);

  const byId = new Map(cases.map((c) => [c.id, c]));
  const sessionDays = new Set(sessions.map((s) => `${s.caseId} ${day(s.at)}`));

  return new Map(rows.map((r) => {
    const direct = r.caseId ? byId.get(r.caseId) : undefined;
    if (direct) return [r.fileId, { caseId: direct.id, caseDepartment: direct.department, caseLink: 'DIRECT' }];

    const on = day(r.appointmentAt);
    const own = cases.filter((c) => r.patientId && c.patientId === r.patientId && c.department === r.department && !c.cancelled);
    const steps = [
      // جلسة مسجَّلة بيوم الموعد هي الدليل الأقوى
      own.filter((c) => sessionDays.has(`${c.id} ${on}`)),
      own,
      // عدة حالات: ما كان منها قائماً يوم الموعد
      own.filter((c) => day(c.createdAt) <= on && (!c.endedAt || day(c.endedAt) >= on)),
    ];
    const found = steps.find((s) => s.length === 1)?.[0];
    return [r.fileId, found
      ? { caseId: found.id, caseDepartment: found.department, caseLink: 'INFERRED' }
      : NO_CASE];
  }));
}
