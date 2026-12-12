import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateAttendanceAlertDto } from './dto/create-attendance-alert.dto';
import { UpdateAttendanceAlertDto } from './dto/update-attendance-alert.dto';

@Injectable()
export class AttendanceAlertsService {
  private readonly logger = new Logger(AttendanceAlertsService.name);

  constructor(private prisma: PrismaService) {}

  private async getEmployeeNames(employeeIds: string[]) {
    if (employeeIds.length === 0) return new Map<string, any>();

    const employees = (await this.prisma.$queryRawUnsafe(
      `SELECT id, "employeeNumber", "firstNameAr", "lastNameAr", "firstNameEn", "lastNameEn"
       FROM users.employees
       WHERE id::text = ANY($1::text[])`,
      employeeIds,
    )) as Array<{ id: string; employeeNumber: string; firstNameAr: string; lastNameAr: string; firstNameEn: string | null; lastNameEn: string | null }>;

    return new Map(employees.map(e => [e.id, {
      employeeNumber: e.employeeNumber,
      firstNameAr: e.firstNameAr,
      lastNameAr: e.lastNameAr,
      firstNameEn: e.firstNameEn,
      lastNameEn: e.lastNameEn,
    }]));
  }

  // الموظفون غير المرتبطين بالراتب (معفيون من الحضور) — تُستثنى تنبيهاتهم من القوائم
  private async getExemptEmployeeIds(): Promise<string[]> {
    const rows = (await this.prisma.$queryRawUnsafe(
      `SELECT "employeeId" FROM attendance.employee_attendance_configs WHERE "salaryLinked" = false`,
    )) as Array<{ employeeId: string }>;
    return rows.map(r => r.employeeId);
  }

  async create(dto: CreateAttendanceAlertDto) {
    const data: any = {
      employeeId: dto.employeeId,
      date: new Date(dto.date),
      alertType: dto.alertType,
      message: dto.message,
      status: dto.status || 'OPEN',
    };

    if (dto.severity) data.severity = dto.severity;
    if (dto.messageAr) data.messageAr = dto.messageAr;
    if (dto.attendanceRecordId) data.attendanceRecordId = dto.attendanceRecordId;

    return this.prisma.attendanceAlert.create({
      data,
    });
  }

  /**
   * معرِّفاتُ الموظفين الذين يُطابِق أحدُ أسمائهم أو رقمُهم الوظيفيُّ نصَّ البحث.
   *
   * والأسماءُ في `users` والتنبيهاتُ في `attendance` — قاعدتان منفصلتان لا
   * يَجمعهما استعلامُ Prisma واحد. فتُجلَب المعرِّفاتُ أولاً ثم تُفلتَر بها
   * التنبيهات، **فتقع الفلترةُ قبل التقسيم لصفحات** ويَصدُق العدُّ الكلي.
   */
  private async searchEmployeeIds(term: string): Promise<string[]> {
    const q = `%${term.trim()}%`;
    const rows = await this.prisma.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT id FROM users.employees
       WHERE "deletedAt" IS NULL
         AND ("firstNameAr" ILIKE $1 OR "lastNameAr" ILIKE $1
           OR "firstNameEn" ILIKE $1 OR "lastNameEn" ILIKE $1
           OR "employeeNumber" ILIKE $1
           OR TRIM(COALESCE("firstNameAr",'') || ' ' || COALESCE("lastNameAr",'')) ILIKE $1
           OR TRIM(COALESCE("firstNameEn",'') || ' ' || COALESCE("lastNameEn",'')) ILIKE $1)`,
      q,
    ).catch((e) => {
      this.logger.error(`بحث أسماء الموظفين فشل: ${(e as any)?.message ?? e}`);
      return [] as Array<{ id: string }>;
    });
    return rows.map((r) => r.id);
  }

  /** شرطُ البحث: اسمُ الموظف أو رقمُه، أو نصُّ التنبيه — بـOR. */
  private async buildSearchOr(term?: string): Promise<any[] | null> {
    if (!term?.trim()) return null;
    const q = term.trim();
    const employeeIds = await this.searchEmployeeIds(q);
    return [
      ...(employeeIds.length ? [{ employeeId: { in: employeeIds } }] : []),
      { message:   { contains: q, mode: 'insensitive' } },
      { messageAr: { contains: q, mode: 'insensitive' } },
    ];
  }

  async findAll(filters?: {
    employeeId?: string;
    type?: string;
    status?: string;
    search?: string;
    dateFrom?: string;
    dateTo?: string;
    page?: number | string;
    limit?: number | string;
  }) {
    const where: any = {};

    if (filters?.employeeId) where.employeeId = filters.employeeId;
    if (filters?.type) where.alertType = filters.type;
    if (filters?.status) where.status = filters.status;
    // `OR` مستقلٌّ عن `employeeId` أعلاه وعن استثناء المعفيين أدناه، فيُجمَع
    // معهما بـAND: المعفيُّ لا يَظهر في البحث ولو طابق اسمُه
    const searchOr = await this.buildSearchOr(filters?.search);
    if (searchOr) where.OR = searchOr;
    if (filters?.dateFrom || filters?.dateTo) {
      where.date = {};
      if (filters.dateFrom) where.date.gte = new Date(filters.dateFrom);
      if (filters.dateTo) where.date.lte = new Date(filters.dateTo);
    }

    // استثناء الموظفين غير المرتبطين بالراتب (المعفيين من الحضور)
    const exemptIds = await this.getExemptEmployeeIds();
    if (exemptIds.length) {
      if (filters?.employeeId) {
        if (exemptIds.includes(filters.employeeId)) where.id = '__none__';
      } else {
        where.employeeId = { notIn: exemptIds };
      }
    }

    const page = Math.max(1, Number(filters?.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(filters?.limit) || 10));
    const skip = (page - 1) * limit;

    const [alerts, total] = await Promise.all([
      this.prisma.attendanceAlert.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.attendanceAlert.count({ where }),
    ]);

    const employeeIds = [...new Set(alerts.map((a: any) => a.employeeId))] as string[];
    const employeeMap = await this.getEmployeeNames(employeeIds);

    const pendingLeaves = await this.getPendingLeaveRequestsFor(alerts as any[]);

    const items = alerts.map((alert: any) => ({
      ...alert,
      employee: employeeMap.get(alert.employeeId) || null,
      ...(alert.alertType === 'ABSENT'
        ? { pendingLeaveRequest: pendingLeaves.get(AttendanceAlertsService.leaveKey(alert)) ?? null }
        : {}),
    }));

    return { items, page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
  }

  private static leaveKey(alert: { employeeId: string; date: Date }): string {
    return `${alert.employeeId}|${new Date(alert.date).toISOString().slice(0, 10)}`;
  }

  /**
   * طلبُ الإجازة المعلَّق الذي يغطّي يومَ كلِّ تنبيه غياب — ليَعرف قارئُ التنبيه
   * أن صاحبَه كان قد قدّم ومتى، فيُفرِّق بين من نسي ومن ينتظر البتَّ في طلبه.
   *
   * المعلَّقُ وحدَه: المعتمَدُ يُغلِق التنبيهَ من تلقائه، والمرفوضُ لا حجّةَ فيه.
   *
   * واستعلامٌ واحدٌ للصفحة كلِّها لا استعلامٌ لكلِّ تنبيه — والمطابقةُ بعده في
   * الذاكرة. والفشلُ يُرجِع خريطةً فارغةً فيظهر الحقلُ `null`: حقلٌ مساعدٌ لا
   * تَسقط القائمةُ كلُّها من أجله.
   */
  private async getPendingLeaveRequestsFor(
    alerts: Array<{ employeeId: string; date: Date; alertType: string }>,
  ): Promise<Map<string, { id: string; leaveTypeNameAr: string | null; createdAt: Date; status: string }>> {
    const absent = alerts.filter((a) => a.alertType === 'ABSENT');
    if (absent.length === 0) return new Map();

    const employeeIds = [...new Set(absent.map((a) => a.employeeId))];
    const days = absent.map((a) => new Date(a.date).toISOString().slice(0, 10)).sort();

    try {
      const rows = (await this.prisma.$queryRawUnsafe(
        `SELECT lr."employeeId", lr.id, lt."nameAr" AS "leaveTypeNameAr", lr."createdAt",
                lr.status::text AS status,
                to_char(lr."startDate", 'YYYY-MM-DD') AS "startDay",
                to_char(lr."endDate",   'YYYY-MM-DD') AS "endDay"
         FROM leaves.leave_requests lr
         LEFT JOIN leaves.leave_types lt ON lt.id = lr."leaveTypeId"
         WHERE lr."employeeId" = ANY($1::text[])
           AND lr."endDate"::date   >= $2::date
           AND lr."startDate"::date <= $3::date
           AND lr."deletedAt" IS NULL
           AND lr.status IN ('PENDING_MANAGER', 'PENDING_HR')
         ORDER BY lr."createdAt" DESC`,
        employeeIds, days[0], days[days.length - 1],
      )) as Array<{
        employeeId: string; id: string; leaveTypeNameAr: string | null;
        createdAt: Date; status: string; startDay: string; endDay: string;
      }>;

      const map = new Map<string, { id: string; leaveTypeNameAr: string | null; createdAt: Date; status: string }>();
      for (const a of absent) {
        const day = new Date(a.date).toISOString().slice(0, 10);
        const hit = rows.find(
          (r) => r.employeeId === a.employeeId && r.startDay <= day && r.endDay >= day,
        );
        if (hit) {
          map.set(`${a.employeeId}|${day}`, {
            id: hit.id,
            leaveTypeNameAr: hit.leaveTypeNameAr,
            createdAt: hit.createdAt,
            status: hit.status,
          });
        }
      }
      return map;
    } catch (err) {
      this.logger.error(`getPendingLeaveRequestsFor failed: ${(err as any)?.message}`);
      return new Map();
    }
  }

  async findOne(id: string) {
    const alert = await this.prisma.attendanceAlert.findUnique({
      where: { id },
    });

    if (!alert) {
      throw new NotFoundException({
        code: 'ATTENDANCE_ALERT_NOT_FOUND',
        message: 'Attendance alert not found',
        details: [{ id }],
      });
    }

    const employeeMap = await this.getEmployeeNames([alert.employeeId]);
    const pendingLeaves = await this.getPendingLeaveRequestsFor([alert as any]);

    return {
      ...alert,
      employee: employeeMap.get(alert.employeeId) || null,
      ...(alert.alertType === 'ABSENT'
        ? { pendingLeaveRequest: pendingLeaves.get(AttendanceAlertsService.leaveKey(alert as any)) ?? null }
        : {}),
    };
  }

  async update(id: string, dto: UpdateAttendanceAlertDto) {
    await this.findOne(id);

    return this.prisma.attendanceAlert.update({
      where: { id },
      data: dto,
    });
  }

  async remove(id: string) {
    await this.findOne(id);

    return this.prisma.attendanceAlert.delete({
      where: { id },
    });
  }

  async markAsResolved(id: string, resolvedBy: string, resolutionNotes?: string) {
    await this.findOne(id);

    return this.prisma.attendanceAlert.update({
      where: { id },
      data: {
        status: 'RESOLVED',
        resolvedAt: new Date(),
        resolvedBy,
        resolutionNotes,
      },
    });
  }

  async getMyAlerts(employeeId: string, filters?: { status?: string; type?: string; page?: number; limit?: number }) {
    if (!employeeId) {
      throw new BadRequestException({
        code: 'EMPLOYEE_NOT_FOUND',
        message: 'No employee record linked to your account',
        details: [],
      });
    }
    return this.findAll({ ...filters, employeeId });
  }

  async getMyTeamAlerts(managerEmployeeId: string, filters?: {
    type?: string;
    status?: string;
    search?: string;
    dateFrom?: string;
    dateTo?: string;
    page?: number | string;
    limit?: number | string;
  }) {
    const subordinates = (await this.prisma.$queryRawUnsafe(
      `SELECT id FROM users.employees WHERE "managerId" = $1 AND "deletedAt" IS NULL`,
      managerEmployeeId,
    )) as Array<{ id: string }>;
    if (!subordinates.length) {
      return { items: [], page: 1, limit: 10, total: 0, totalPages: 1 };
    }
    const subordinateIds = subordinates.map(s => s.id);

    // استثناء المرؤوسين غير المرتبطين بالراتب (معفيين من الحضور)
    const exemptSet = new Set(await this.getExemptEmployeeIds());
    const visibleIds = subordinateIds.filter(id => !exemptSet.has(id));
    if (!visibleIds.length) {
      return { items: [], page: 1, limit: 10, total: 0, totalPages: 1 };
    }

    const where: any = { employeeId: { in: visibleIds } };
    if (filters?.type) where.alertType = filters.type;
    if (filters?.status) where.status = filters.status;
    // يُجمَع بـAND مع قصرِ القائمة على المرؤوسين: فلا يَرى المديرُ بالبحث
    // تنبيهَ من ليس من فريقه
    const teamSearchOr = await this.buildSearchOr(filters?.search);
    if (teamSearchOr) where.OR = teamSearchOr;
    if (filters?.dateFrom || filters?.dateTo) {
      where.date = {};
      if (filters.dateFrom) where.date.gte = new Date(filters.dateFrom);
      if (filters.dateTo) where.date.lte = new Date(filters.dateTo);
    }

    const page = Math.max(1, Number(filters?.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(filters?.limit) || 10));
    const skip = (page - 1) * limit;

    const [alerts, total] = await Promise.all([
      this.prisma.attendanceAlert.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take: limit }),
      this.prisma.attendanceAlert.count({ where }),
    ]);

    const employeeIds = [...new Set(alerts.map((a: any) => a.employeeId))] as string[];
    const employeeMap = await this.getEmployeeNames(employeeIds);

    const items = alerts.map((alert: any) => ({
      ...alert,
      employee: employeeMap.get(alert.employeeId) || null,
    }));

    return { items, page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
  }
}
