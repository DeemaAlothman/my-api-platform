import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../core/prisma.service';

export interface Target {
  departmentId: string | null;
  departmentName: string | null;
  employeeId: string | null;
  employeeName: string | null;
}

// قراءة فقط من users وclinic_patients، والكتابة الوحيدة صفوف إشعارات
@Injectable()
export class ComplaintsDirectory {
  private readonly logger = new Logger('Complaints');

  constructor(private readonly prisma: PrismaService) {}

  departments() {
    return this.prisma.$queryRaw<Array<{ id: string; name: string; managerName: string | null }>>`
      SELECT d.id, d."nameAr" AS name,
             trim(regexp_replace(m."firstNameAr" || ' ' || m."lastNameAr", '\\s+', ' ', 'g')) AS "managerName"
      FROM users.departments d
      LEFT JOIN users.employees m ON m.id = d."managerId" AND m."deletedAt" IS NULL
      WHERE d."deletedAt" IS NULL
      ORDER BY name
    `;
  }

  searchPatients(search: string) {
    const like = `%${search.replace(/\s+/g, ' ')}%`;
    return this.prisma.$queryRaw<Array<{ id: string; patientNumber: string; name: string; phone: string }>>`
      SELECT id, "patientNumber",
             trim(regexp_replace("firstName" || ' ' || "lastName", '\\s+', ' ', 'g')) AS name, phone
      FROM clinic_patients.patients
      WHERE "deletedAt" IS NULL
        AND (regexp_replace("firstName" || ' ' || "lastName", '\\s+', ' ', 'g') ILIKE ${like}
             OR "patientNumber" ILIKE ${like} OR phone ILIKE ${like})
      ORDER BY name
      LIMIT 20
    `;
  }

  async patient(id: string) {
    const [row] = await this.prisma.$queryRaw<Array<{ patientNumber: string; name: string; phone: string }>>`
      SELECT "patientNumber", trim(regexp_replace("firstName" || ' ' || "lastName", '\\s+', ' ', 'g')) AS name, phone
      FROM clinic_patients.patients WHERE id = ${id} AND "deletedAt" IS NULL
    `;
    if (!row) throw new BadRequestException({ code: 'PATIENT_NOT_FOUND', message: 'المريض غير موجود' });
    return row;
  }

  /** القسم و/أو الشخص المعني. بلا قسم مُرسَل يُؤخذ قسم الشخص نفسه، وبلا الاثنين جهة فارغة. */
  async resolveTarget(departmentId?: string, employeeId?: string): Promise<Target> {
    if (!departmentId && !employeeId) {
      return { departmentId: null, departmentName: null, employeeId: null, employeeName: null };
    }
    let employee: { id: string; name: string; departmentId: string | null } | undefined;
    if (employeeId) {
      [employee] = await this.prisma.$queryRaw<Array<{ id: string; name: string; departmentId: string | null }>>`
        SELECT id, "departmentId", trim(regexp_replace("firstNameAr" || ' ' || "lastNameAr", '\\s+', ' ', 'g')) AS name
        FROM users.employees
        WHERE id = ${employeeId} AND "deletedAt" IS NULL AND "employmentStatus"::text NOT IN ('TERMINATED', 'INACTIVE')
      `;
      if (!employee) throw new BadRequestException({ code: 'EMPLOYEE_NOT_FOUND', message: 'الموظف غير موجود أو غير فعّال' });
    }
    const wanted = departmentId ?? employee?.departmentId ?? null;
    let department: { id: string; name: string } | undefined;
    if (wanted) {
      [department] = await this.prisma.$queryRaw<Array<{ id: string; name: string }>>`
        SELECT id, "nameAr" AS name FROM users.departments WHERE id = ${wanted} AND "deletedAt" IS NULL
      `;
      if (!department && departmentId) {
        throw new BadRequestException({ code: 'DEPARTMENT_NOT_FOUND', message: 'القسم غير موجود' });
      }
    }
    return {
      departmentId: department?.id ?? null,
      departmentName: department?.name ?? null,
      employeeId: employee?.id ?? null,
      employeeName: employee?.name ?? null,
    };
  }

  /** حسابات من يحق لهم الرد: مدير القسم الحالي والشخص المعني. */
  responders(t: Pick<Target, 'departmentId' | 'employeeId'>) {
    return this.prisma.$queryRaw<Array<{ userId: string; isManager: boolean }>>`
      SELECT u.id AS "userId", (d.id IS NOT NULL) AS "isManager"
      FROM users.employees e
      JOIN users.users u ON u.id = e."userId" AND u."deletedAt" IS NULL
      LEFT JOIN users.departments d
        ON d.id = ${t.departmentId}::text AND d."managerId" = e.id AND d."deletedAt" IS NULL
      WHERE e."deletedAt" IS NULL AND e."employmentStatus"::text NOT IN ('TERMINATED', 'INACTIVE')
        AND (e.id = ${t.employeeId}::text OR d.id IS NOT NULL)
    `;
  }

  /** من هو المستخدم كموظف، وأي أقسام يديرها الآن. */
  async identity(userId: string) {
    const rows = await this.prisma.$queryRaw<Array<{ employeeId: string; departmentId: string | null }>>`
      SELECT e.id AS "employeeId", d.id AS "departmentId"
      FROM users.employees e
      LEFT JOIN users.departments d ON d."managerId" = e.id AND d."deletedAt" IS NULL
      WHERE e."userId" = ${userId} AND e."deletedAt" IS NULL
    `;
    return {
      employeeId: rows[0]?.employeeId ?? null,
      departmentIds: rows.map((r) => r.departmentId).filter((x): x is string => !!x),
    };
  }

  /** فشل الإشعار لا يُفشل العملية: الشكوى حُفظت قبله. ولا يصل إشعار لمن قام بالفعل نفسه. */
  async notify(
    to: { permissions?: string[]; userIds?: string[] },
    complaint: { id: string; number: string },
    title: string,
    message: string,
    actorUserId: string,
  ) {
    try {
      const link = `/quality/complaints/${complaint.id}`;
      const data = JSON.stringify({ type: 'PATIENT_COMPLAINT', complaintId: complaint.id, link, detailLink: link });
      await this.prisma.$executeRaw`
        INSERT INTO users.notifications
          (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", "isRead", "data", "createdAt")
        SELECT gen_random_uuid(), u.id, 'GENERAL', ${title}::text, 'Patient complaint',
               ${message}::text, ${message}::text, false, ${data}::jsonb, NOW()
        FROM users.users u
        WHERE u."deletedAt" IS NULL AND u.id <> ${actorUserId}
          AND (u.id = ANY(${to.userIds ?? []}::text[])
               OR EXISTS (
                 SELECT 1 FROM users.user_roles ur
                 JOIN users.roles r             ON r.id = ur."roleId" AND r."deletedAt" IS NULL
                 JOIN users.role_permissions rp ON rp."roleId" = ur."roleId"
                 JOIN users.permissions p       ON p.id = rp."permissionId"
                 WHERE ur."userId" = u.id AND p.name = ANY(${to.permissions ?? []}::text[])))
      `;
    } catch (e: any) {
      this.logger.error(`إشعار الشكوى ${complaint.number} فشل: ${e?.message}`);
    }
  }
}
