import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from './prisma.service';

export interface EmployeeRef { id: string; name: string }

// قراءة فقط من مخطط users
@Injectable()
export class DirectoryService {
  constructor(private readonly prisma: PrismaService) {}

  listEmployees(search?: string) {
    const term = search?.trim().replace(/\s+/g, ' ');
    const filter = term
      ? Prisma.sql`AND regexp_replace(e."firstNameAr" || ' ' || e."lastNameAr", '\\s+', ' ', 'g') ILIKE ${'%' + term + '%'}`
      : Prisma.empty;
    return this.prisma.$queryRaw<Array<EmployeeRef & { departmentName: string | null }>>`
      SELECT e.id,
             trim(regexp_replace(e."firstNameAr" || ' ' || e."lastNameAr", '\\s+', ' ', 'g')) AS name,
             d."nameAr" AS "departmentName"
      FROM users.employees e
      LEFT JOIN users.departments d ON d.id = e."departmentId"
      WHERE e."deletedAt" IS NULL
        AND e."employmentStatus"::text NOT IN ('TERMINATED', 'INACTIVE')
        ${filter}
      ORDER BY name
    `;
  }

  /** يرجّع الأسماء بنفس ترتيب المعرّفات، ويرفض أي معرّف لا يقابله موظف. */
  async resolveEmployees(ids: string[]): Promise<EmployeeRef[]> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return [];
    const rows = await this.prisma.$queryRaw<EmployeeRef[]>`
      SELECT id, trim(regexp_replace("firstNameAr" || ' ' || "lastNameAr", '\\s+', ' ', 'g')) AS name
      FROM users.employees WHERE id = ANY(${unique}::text[]) AND "deletedAt" IS NULL
    `;
    const byId = new Map(rows.map((r) => [r.id, r]));
    const unknown = unique.filter((id) => !byId.has(id));
    if (unknown.length) {
      throw new BadRequestException({ code: 'EMPLOYEE_NOT_FOUND', message: 'موظف غير موجود', details: unknown });
    }
    return unique.map((id) => byId.get(id)!);
  }

  async employeeOfUser(userId: string): Promise<EmployeeRef | null> {
    const rows = await this.prisma.$queryRaw<EmployeeRef[]>`
      SELECT id, trim(regexp_replace("firstNameAr" || ' ' || "lastNameAr", '\\s+', ' ', 'g')) AS name
      FROM users.employees WHERE "userId" = ${userId} AND "deletedAt" IS NULL LIMIT 1
    `;
    return rows[0] ?? null;
  }

  async nameOfUser(user: { userId: string; username?: string }): Promise<string | null> {
    const rows = await this.prisma.$queryRaw<Array<{ name: string }>>`
      SELECT trim(regexp_replace("firstNameAr" || ' ' || "lastNameAr", '\\s+', ' ', 'g')) AS name
      FROM users.employees WHERE "userId" = ${user.userId} LIMIT 1
    `;
    return rows[0]?.name ?? user.username ?? null;
  }

  async assertSection(code: string) {
    const section = await this.prisma.section.findUnique({ where: { code } });
    if (!section || !section.isActive) {
      throw new BadRequestException({ code: 'INVALID_SECTION', message: 'القسم غير معروف' });
    }
    return section;
  }
}
