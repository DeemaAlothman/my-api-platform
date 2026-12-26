import { Injectable, Logger, NotFoundException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateAttendanceJustificationDto } from './dto/create-attendance-justification.dto';
import { ManagerReviewDto } from './dto/manager-review.dto';
import { HrReviewDto } from './dto/hr-review.dto';
import { BulkHrReviewDto, BulkManagerReviewDto } from './dto/bulk-review.dto';

interface OverlappingHourlyLeave {
  id: string;
  status: string;
  startTime: string | null;
  endTime: string | null;
}

@Injectable()
export class AttendanceJustificationsService {
  private readonly logger = new Logger(AttendanceJustificationsService.name);

  constructor(private prisma: PrismaService) {}

  private async getEmployeeNames(employeeIds: string[]) {
    if (employeeIds.length === 0) return new Map<string, any>();

    const employees = (await this.prisma.$queryRawUnsafe(
      `SELECT id, "employeeNumber", "firstNameAr", "lastNameAr", "firstNameEn", "lastNameEn"
       FROM users.employees
       WHERE id::text = ANY($1::text[])`,
      employeeIds,
    )) as Array<{
      id: string;
      employeeNumber: string;
      firstNameAr: string;
      lastNameAr: string;
      firstNameEn: string | null;
      lastNameEn: string | null;
    }>;

    return new Map(employees.map(e => [e.id, {
      employeeNumber: e.employeeNumber,
      firstNameAr: e.firstNameAr,
      lastNameAr: e.lastNameAr,
      firstNameEn: e.firstNameEn,
      lastNameEn: e.lastNameEn,
    }]));
  }

  // ── ما تحتاجه الموارد البشرية لتُقرِّر ────────────────────────────────────

  /**
   * عددُ الإنذارات الفعّالة لكلِّ موظفٍ في الصفحة.
   *
   * يُعرَض عند إصدار إنذارٍ ليُعرَف أنه الثاني أو الثالث لا الأول — فقرارُ إنذارٍ
   * على موظفٍ عنده اثنان ليس قرارَ إنذارٍ على من لا شيءَ عليه. والملغى لا يُعَدّ.
   */
  private async getActiveWarningCounts(employeeIds: string[]): Promise<Map<string, number>> {
    if (employeeIds.length === 0) return new Map();
    const rows = (await this.prisma.$queryRawUnsafe(
      `SELECT "employeeId", COUNT(*)::int AS cnt
       FROM users.employee_warnings
       WHERE "employeeId" = ANY($1::text[]) AND status = 'ACTIVE'
       GROUP BY "employeeId"`,
      employeeIds,
    ).catch(() => [])) as Array<{ employeeId: string; cnt: number }>;
    return new Map(rows.map((r) => [r.employeeId, Number(r.cnt)]));
  }

  /**
   * تفصيلُ دقائقِ اليوم كما استقرَّت بعد الإغلاق — لتَرى الموارد البشرية ما عولِج
   * منها تلقائياً وما بقي لقرارها، لا رقماً واحداً لا يُعرَف كم منه قد عُولج.
   *
   * ومعه رصيدُ الشهر المتبقي: قرارُ الخصم على من نفد رصيدُه ليس كالقرار على من
   * بقي له ساعة.
   */
  private async getAttendanceDetails(
    records: Array<{ attendanceRecordId: string | null; employeeId: string }>,
  ): Promise<Map<string, any>> {
    const recordIds = [...new Set(records.map((r) => r.attendanceRecordId).filter(Boolean))] as string[];
    if (recordIds.length === 0) return new Map();

    const rows = (await this.prisma.$queryRawUnsafe(
      `SELECT id, "employeeId", date,
              COALESCE("lateMinutes", 0)                         AS late,
              COALESCE("lateCompensatedMinutes", 0)              AS late_compensated,
              COALESCE("tardinessOffsetMinutes", 0)              AS late_covered,
              COALESCE("tardinessPendingDeductionMinutes", 0)    AS late_pending,
              COALESCE("earlyLeaveMinutes", 0)                   AS early,
              COALESCE("earlyLeaveOffsetMinutes", 0)             AS early_covered,
              COALESCE("earlyLeavePendingDeductionMinutes", 0)   AS early_pending,
              "clockInTime", "clockOutTime"
       FROM attendance.attendance_records
       WHERE id = ANY($1::text[])`,
      recordIds,
    ).catch(() => [])) as Array<any>;
    if (rows.length === 0) return new Map();

    // سعةُ الرصيد الشهري — من نوع الإجازة الساعية نفسِه، لا رقماً مكتوباً هنا
    const typeRows = (await this.prisma.$queryRawUnsafe(
      `SELECT id, COALESCE("maxHoursPerMonth", 2) AS max_hours
       FROM leaves.leave_types WHERE code = 'HOURLY' AND "isActive" = true LIMIT 1`,
    ).catch(() => [])) as Array<{ id: string; max_hours: number }>;
    const monthlyBalance = Math.round(Number(typeRows[0]?.max_hours ?? 2) * 60);
    const hourlyTypeId = typeRows[0]?.id ?? null;

    // المستهلَكُ من الرصيد لكلِّ (موظف، شهر) ظاهرٍ في هذه الصفحة — باستعلامٍ واحد
    const pairs = [...new Set(rows.map((r) => `${r.employeeId}|${new Date(r.date).toISOString().slice(0, 7)}`))];
    const usedByPair = new Map<string, number>();
    if (hourlyTypeId && pairs.length) {
      const usedRows = (await this.prisma.$queryRawUnsafe(
        `SELECT "employeeId", to_char("startDate", 'YYYY-MM') AS ym,
                COALESCE(SUM("durationHours" * 60), 0)::int AS used
         FROM leaves.leave_requests
         WHERE "employeeId" = ANY($1::text[])
           AND "isHourlyLeave" = true
           AND status = 'APPROVED'
           AND "leaveTypeId" = $2
           AND "deletedAt" IS NULL
         GROUP BY 1, 2`,
        [...new Set(rows.map((r) => r.employeeId))], hourlyTypeId,
      ).catch(() => [])) as Array<{ employeeId: string; ym: string; used: number }>;
      for (const u of usedRows) usedByPair.set(`${u.employeeId}|${u.ym}`, Number(u.used));
    }

    return new Map(rows.map((r) => {
      const ym = new Date(r.date).toISOString().slice(0, 7);
      const used = usedByPair.get(`${r.employeeId}|${ym}`) ?? 0;
      return [r.id, {
        date: new Date(r.date).toISOString().slice(0, 10),
        lateMinutes: Number(r.late),
        compensatedMinutes: Number(r.late_compensated),   // المُمحى بالبقاء بعد الدوام
        coveredByBalance: Number(r.late_covered),          // ما ستره الرصيد (سقفه 15 لليوم)
        pendingDecision: Number(r.late_pending),           // ما بقي لقرار الموارد البشرية
        earlyLeaveMinutes: Number(r.early),
        earlyLeaveCoveredByBalance: Number(r.early_covered),
        earlyLeavePendingDecision: Number(r.early_pending),
        monthlyBalance,
        balanceUsed: used,
        balanceRemaining: Math.max(0, monthlyBalance - used),
        clockIn: r.clockInTime ?? null,
        clockOut: r.clockOutTime ?? null,
      }];
    }));
  }

  /**
   * إثراءُ صفحةٍ من التبريرات بما يَلزم للقرار: اسمُ الموظف، وعددُ إنذاراته
   * الفعّالة، وتفصيلُ دقائق يومه.
   *
   * ومصدرُه واحدٌ لكلِّ من يَعرض التبريرات — الموارد البشرية والمدير وصاحبُ
   * الطلب — فلا تَتفرَّع نسخٌ تَتخلَّف إحداها عن الأخرى.
   */
  private async enrichJustifications(records: any[], hideWarningsCount = false): Promise<any[]> {
    if (records.length === 0) return [];
    const employeeIds = [...new Set(records.map((r: any) => r.employeeId))] as string[];
    // الثلاثةُ للصفحة كلِّها دفعةً واحدة، لا استعلاماً لكل سطر
    const [employeeMap, warningCounts, detailMap, leaveDeductions] = await Promise.all([
      this.getEmployeeNames(employeeIds),
      // لا يُسأل عن الإنذارات أصلاً حين لا تُعرَض — فلا استعلامَ بلا قارئ
      hideWarningsCount ? Promise.resolve(new Map<string, number>()) : this.getActiveWarningCounts(employeeIds),
      this.getAttendanceDetails(records),
      this.getLeaveDeductions(records.map((r: any) => r.id)),
    ]);
    return records.map((r: any) => {
      const row: any = {
        ...r,
        statusLabelAr: this.getStatusLabelAr(r.status),
        employee: employeeMap.get(r.employeeId) || null,
        attendanceDetail: r.attendanceRecordId ? detailMap.get(r.attendanceRecordId) ?? null : null,
        deduction: this.describeDeduction(r.status, leaveDeductions.get(r.id)),
        ...this.describeReviewPath(r),
      };
      // عددُ إنذاراته لا يُعرَض له: رقمٌ يراه عن نفسِه بلا سياقٍ ولا شرحٍ يُقلِق
      // ولا يُفيد، وقرارُ الإنذار ليس قرارَه. ويبقى لمن يُقرِّر.
      if (!hideWarningsCount) row.warningsCount = warningCounts.get(r.employeeId) ?? 0;
      return row;
    });
  }

  /**
   * الخصمُ من رصيد الإجازة لا يَترك أثراً على التبرير نفسِه — أثرُه الوحيد سطرٌ
   * في سجل التدقيق يُكتَب قبل الخصم (deductFromLeaveBalance). فيُقرأ من هناك.
   */
  private async getLeaveDeductions(
    ids: string[],
  ): Promise<Map<string, { type: 'ANNUAL' | 'SICK'; days: number; at: Date }>> {
    if (ids.length === 0) return new Map();
    const rows = (await this.prisma.$queryRawUnsafe(
      `SELECT "resourceId" AS id, action,
              COALESCE((metadata->>'deductedDays')::float, 0) AS days, "createdAt" AS at
       FROM public.audit_logs
       WHERE resource = 'attendance_justification'
         AND action IN ('ANNUAL_LEAVE_DEDUCTED', 'SICK_LEAVE_DEDUCTED')
         AND "resourceId" = ANY($1::text[])`,
      ids,
    ).catch((e) => { console.error('getLeaveDeductions failed', e); return []; })) as Array<any>;
    const map = new Map<string, { type: 'ANNUAL' | 'SICK'; days: number; at: Date }>();
    for (const r of rows) {
      const prev = map.get(r.id);
      map.set(r.id, {
        type: r.action === 'SICK_LEAVE_DEDUCTED' ? 'SICK' : 'ANNUAL',
        days: (prev?.days ?? 0) + Number(r.days),
        at: r.at,
      });
    }
    return map;
  }

  /**
   * مسارُ المراجعة جاهزاً للعرض. رفضُ المدير يُكتَب HR_REJECTED (managerReview)
   * فلا تُعرَف الجهةُ من الحالة وحدها — كانت الشاشةُ تُظهر «موافقة» بجانب مديرٍ رفض.
   * يُشتقّ هنا من managerReviewedAt/hrReviewedAt فيبقى مصدرٌ واحد للحقيقة.
   */
  private describeReviewPath(r: any) {
    const status: string = r.status;
    const mgrAt = r.managerReviewedAt ?? null;
    const hrAt = r.hrReviewedAt ?? null;
    const rejected = status === 'HR_REJECTED' || status === 'AUTO_REJECTED';
    const rejectedBy: 'MANAGER' | 'HR' | 'SYSTEM' | null = !rejected
      ? null
      : status === 'AUTO_REJECTED' ? 'SYSTEM' : hrAt ? 'HR' : mgrAt ? 'MANAGER' : null;

    let mgr: { status: string; statusAr: string };
    if (mgrAt) {
      mgr = rejectedBy === 'MANAGER'
        ? { status: 'REJECTED', statusAr: 'مرفوض' }
        : { status: 'APPROVED', statusAr: 'موافقة' };
    } else if (status === 'PENDING_MANAGER') {
      mgr = { status: 'PENDING', statusAr: 'بانتظار المدير' };
    } else {
      mgr = { status: 'SKIPPED', statusAr: '—' };
    }

    let hr: { status: string; statusAr: string };
    if (hrAt) {
      hr = status === 'HR_APPROVED' ? { status: 'APPROVED', statusAr: 'موافقة' }
        : status === 'HR_APPROVED_WITH_DEDUCTION' ? { status: 'APPROVED_WITH_DEDUCTION', statusAr: 'موافقة مع خصم' }
        : status === 'HR_REJECTED' ? { status: 'REJECTED', statusAr: 'مرفوض' }
        : { status: 'DONE', statusAr: status };
    } else if (status === 'PENDING_HR') {
      hr = { status: 'PENDING', statusAr: 'بانتظار الموارد البشرية' };
    } else {
      // رفضه المدير، أو لم يصل بعد، أو أُقفل بغير الموارد البشرية — لا قرارَ لها يُعرَض
      hr = { status: 'NOT_REACHED', statusAr: '—' };
    }

    return {
      rejectedBy,
      reviewPath: [
        { step: 'MANAGER', stepAr: 'المدير المباشر', ...mgr, at: mgrAt, notes: r.managerNotesAr ?? r.managerNotes ?? null },
        { step: 'HR', stepAr: 'الموارد البشرية', ...hr, at: hrAt, notes: r.hrNotesAr ?? r.hrNotes ?? null },
      ],
    };
  }

  /**
   * من أين يُخصَم: رصيدُ السنوية، أو المرضية، أو الراتب، أو لا خصم، أو لم يُبَتَّ بعد.
   * مرآةٌ لقرار hrReview: الخصمُ من الرصيد بديلٌ عن خصم الراتب، والرفضُ والموافقةُ
   * مع خصمٍ بلا رصيدٍ يَذهبان إلى الراتب.
   */
  private describeDeduction(
    status: string,
    leave?: { type: 'ANNUAL' | 'SICK'; days: number; at: Date },
  ) {
    if (leave) {
      const annual = leave.type === 'ANNUAL';
      return {
        source: annual ? 'ANNUAL_LEAVE' : 'SICK_LEAVE',
        sourceLabelAr: annual ? 'من رصيد الإجازة السنوية' : 'من رصيد الإجازة المرضية',
        leaveDays: leave.days,
        deductedAt: leave.at,
      };
    }
    const bySalary = ['HR_APPROVED_WITH_DEDUCTION', 'HR_REJECTED', 'AUTO_REJECTED'];
    const none = ['HR_APPROVED', 'MANAGER_APPROVED'];
    if (bySalary.includes(status)) {
      return { source: 'SALARY', sourceLabelAr: 'من الراتب', leaveDays: null, deductedAt: null };
    }
    if (none.includes(status)) {
      return { source: 'NONE', sourceLabelAr: 'بلا خصم', leaveDays: null, deductedAt: null };
    }
    return { source: 'PENDING', sourceLabelAr: 'لم يُتَّخذ القرار بعد', leaveDays: null, deductedAt: null };
  }

  // ── Notification helpers ──────────────────────────────────────────

  private async notifyUser(
    userId: string, titleAr: string, titleEn: string,
    messageAr: string, messageEn: string, justificationId: string,
  ) {
    try {
      await this.prisma.$queryRawUnsafe(`
        INSERT INTO users.notifications
          (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", data, "isRead", "createdAt")
        VALUES (gen_random_uuid(), $1, 'ATTENDANCE_JUSTIFICATION', $2, $3, $4, $5, $6::jsonb, false, NOW())
      `, userId, titleAr, titleEn, messageAr, messageEn, JSON.stringify({ justificationId }));
    } catch { /* silent */ }
  }

  private async notifyDirectManager(employeeId: string, titleAr: string, titleEn: string, messageAr: string, messageEn: string, justificationId: string) {
    try {
      const rows = (await this.prisma.$queryRawUnsafe(
        `SELECT e2."userId" FROM users.employees e
         JOIN users.employees e2 ON e2.id = e."managerId"
         WHERE e.id = $1 AND e."deletedAt" IS NULL LIMIT 1`,
        employeeId,
      )) as Array<{ userId: string | null }>;
      if (rows[0]?.userId) {
        await this.notifyUser(rows[0].userId, titleAr, titleEn, messageAr, messageEn, justificationId);
      }
    } catch { /* silent */ }
  }

  private async notifyHRTeam(titleAr: string, titleEn: string, messageAr: string, messageEn: string, justificationId: string) {
    try {
      const hrUsers = (await this.prisma.$queryRawUnsafe(
        `SELECT DISTINCT u.id as "userId" FROM users.users u
         JOIN users.user_roles ur ON ur."userId" = u.id
         JOIN users.role_permissions rp ON rp."roleId" = ur."roleId"
         JOIN users.permissions p ON p.id = rp."permissionId"
         WHERE p.name = 'attendance.justifications.hr-review' AND u."deletedAt" IS NULL`,
      )) as Array<{ userId: string }>;
      for (const hr of hrUsers) {
        await this.notifyUser(hr.userId, titleAr, titleEn, messageAr, messageEn, justificationId);
      }
    } catch { /* silent */ }
  }

  private async notifyEmployee(employeeId: string, titleAr: string, titleEn: string, messageAr: string, messageEn: string, justificationId: string) {
    try {
      const rows = (await this.prisma.$queryRawUnsafe(
        `SELECT "userId" FROM users.employees WHERE id = $1 AND "deletedAt" IS NULL LIMIT 1`,
        employeeId,
      )) as Array<{ userId: string | null }>;
      if (rows[0]?.userId) {
        await this.notifyUser(rows[0].userId, titleAr, titleEn, messageAr, messageEn, justificationId);
      }
    } catch { /* silent */ }
  }

  // عدّاد التبريرات المرفوضة نهائياً — عند وصوله لـ3 يُرسل تنبيه بريد داخلي للموظف وكل HR (مرة واحدة فقط)
  private async recordRejectionAndMaybeAlert(employeeId: string) {
    try {
      const config = await this.prisma.employeeAttendanceConfig.upsert({
        where: { employeeId },
        create: { employeeId, rejectedJustificationsCount: 1 },
        update: { rejectedJustificationsCount: { increment: 1 } },
      });

      if (config.rejectedJustificationsCount === 3 && !config.rejectionAlertSentAt) {
        await this.sendRejectionThresholdMail(employeeId);
        await this.prisma.employeeAttendanceConfig.update({
          where: { employeeId },
          data: { rejectionAlertSentAt: new Date() },
        });
      }
    } catch { /* silent — غير حرج، لا يجب أن يكسر عملية الرفض نفسها */ }
  }

  private async sendRejectionThresholdMail(employeeId: string) {
    const empRows = (await this.prisma.$queryRawUnsafe(
      `SELECT "userId", CONCAT("firstNameAr", ' ', "lastNameAr") AS "fullName"
       FROM users.employees WHERE id = $1 AND "deletedAt" IS NULL LIMIT 1`,
      employeeId,
    )) as Array<{ userId: string | null; fullName: string }>;
    const employeeUserId = empRows[0]?.userId;
    const employeeName = empRows[0]?.fullName ?? 'الموظف';

    const hrRows = (await this.prisma.$queryRawUnsafe(
      `SELECT DISTINCT u.id as "userId" FROM users.users u
       JOIN users.user_roles ur ON ur."userId" = u.id
       JOIN users.role_permissions rp ON rp."roleId" = ur."roleId"
       JOIN users.permissions p ON p.id = rp."permissionId"
       WHERE p.name = 'attendance.justifications.hr-review' AND u."deletedAt" IS NULL`,
    )) as Array<{ userId: string }>;

    const recipientUserIds = [...new Set([
      ...(employeeUserId ? [employeeUserId] : []),
      ...hrRows.map(r => r.userId),
    ])];
    if (recipientUserIds.length === 0) return;

    const mailUrl = process.env.MAIL_SERVICE_URL || 'http://mail:4009';
    const token = process.env.INTERNAL_SERVICE_TOKEN || '';
    const SYSTEM_USER_ID = process.env.SYSTEM_USER_ID || '00000000-0000-0000-0000-000000000001';

    await fetch(`${mailUrl}/api/v1/mail/internal/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-internal-token': token },
      body: JSON.stringify({
        senderId: SYSTEM_USER_ID,
        recipientUserIds,
        subject: 'تنبيه: تراكم 3 تبريرات حضور مرفوضة',
        body: `تنبيه آلي: تراكم 3 تبريرات حضور مرفوضة نهائياً للموظف ${employeeName}. يُرجى المراجعة.`,
        data: { employeeId, type: 'JUSTIFICATION_REJECTION_THRESHOLD' },
      }),
    }).catch(() => {});
  }

  // ─────────────────────────────────────────────────────────────────

  async submit(employeeId: string, dto: CreateAttendanceJustificationDto) {
    // التحقق من وجود التنبيه
    const alert = await this.prisma.attendanceAlert.findUnique({
      where: { id: dto.alertId },
      include: { justification: true },
    });

    if (!alert) {
      throw new NotFoundException({
        code: 'ALERT_NOT_FOUND',
        message: 'Attendance alert not found',
        details: [{ alertId: dto.alertId }],
      });
    }

    // التحقق أن التنبيه خاص بالموظف نفسه
    if (alert.employeeId !== employeeId) {
      throw new ForbiddenException({
        code: 'ALERT_NOT_OWNED',
        message: 'You can only justify your own alerts',
      });
    }

    // التحقق من عدم وجود تبرير سابق
    if (alert.justification) {
      throw new BadRequestException({
        code: 'JUSTIFICATION_ALREADY_EXISTS',
        message: 'A justification has already been submitted for this alert',
      });
    }

    // التحقق من المهلة (7 أيام من إنشاء التنبيه)
    const deadline = new Date(alert.createdAt.getTime() + 7 * 24 * 60 * 60 * 1000);
    if (new Date() > deadline) {
      throw new BadRequestException({
        code: 'JUSTIFICATION_DEADLINE_PASSED',
        message: 'The 7-day deadline for submitting a justification has passed',
        details: [{ deadline: deadline.toISOString() }],
      });
    }

    // تحديث حالة التنبيه إلى ACKNOWLEDGED أولاً
    await this.prisma.attendanceAlert.update({
      where: { id: dto.alertId },
      data: { status: 'ACKNOWLEDGED' },
    });

    // إنشاء التبرير
    const justification = await this.prisma.attendanceJustification.create({
      data: {
        employeeId,
        alertId: dto.alertId,
        attendanceRecordId: alert.attendanceRecordId,
        justificationType: dto.justificationType,
        descriptionAr: dto.descriptionAr,
        descriptionEn: dto.descriptionEn,
        attachmentUrl: dto.attachmentUrl,
        leaveRequestId: dto.leaveRequestId,
        deadline,
        status: 'PENDING_MANAGER',
      },
      include: { alert: true },
    });

    const employeeMap = await this.getEmployeeNames([justification.employeeId]);

    await this.notifyDirectManager(
      employeeId,
      'تبرير غياب بانتظار مراجعتك', 'Attendance Justification Awaiting Your Review',
      'قدّم أحد موظفيك تبريراً لتنبيه حضور يحتاج مراجعتك',
      'One of your employees submitted an attendance justification awaiting your review',
      justification.id,
    );

    return { ...justification, statusLabelAr: this.getStatusLabelAr(justification.status), employee: employeeMap.get(justification.employeeId) || null };
  }

  async findAll(filters?: {
    employeeId?: string;
    status?: string;
    alertType?: string[];
    dateFrom?: string;
    dateTo?: string;
    page?: number | string;
    limit?: number | string;
    /** يُسقِط عدَّ الإنذارات من الردّ — لقائمة الموظف عن نفسِه */
    hideWarningsCount?: boolean;
  }) {
    const where: any = {};
    if (filters?.employeeId) where.employeeId = filters.employeeId;
    if (filters?.status) where.status = filters.status;
    // الفلترةُ على نوع التنبيه لا على التبرير: النوعُ صفةُ الواقعة لا صفةُ شرحها
    if (filters?.alertType?.length) where.alert = { alertType: { in: filters.alertType } };
    if (filters?.dateFrom || filters?.dateTo) {
      where.createdAt = {};
      if (filters.dateFrom) where.createdAt.gte = new Date(filters.dateFrom);
      if (filters.dateTo) where.createdAt.lte = new Date(filters.dateTo);
    }

    const page = Math.max(1, Number(filters?.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(filters?.limit) || 10));
    const skip = (page - 1) * limit;

    const [records, total] = await Promise.all([
      this.prisma.attendanceJustification.findMany({
        where,
        include: { alert: true },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.attendanceJustification.count({ where }),
    ]);

    const items = await this.enrichJustifications(records as any[], !!filters?.hideWarningsCount);

    return { items, page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
  }

  private getStatusLabelAr(status: string): string {
    const labels: Record<string, string> = {
      PENDING_MANAGER:  'في انتظار موافقة المدير المباشر',
      MANAGER_APPROVED: 'تمت الموافقة من المدير المباشر',
      PENDING_HR:       'في انتظار موافقة الموارد البشرية',
      HR_APPROVED:      'تم إقرار الطلب',
      HR_REJECTED:      'تم رفض الطلب',
      AUTO_REJECTED:    'رُفض تلقائياً لانتهاء المهلة',
    };
    return labels[status] ?? status;
  }

  async findOne(id: string) {
    const record = await this.prisma.attendanceJustification.findUnique({
      where: { id },
      include: { alert: true },
    });

    if (!record) {
      throw new NotFoundException({
        code: 'JUSTIFICATION_NOT_FOUND',
        message: 'Attendance justification not found',
        details: [{ id }],
      });
    }

    const [enriched] = await this.enrichJustifications([record]);
    return {
      ...enriched,
      // طلبُ الإجازة الذي احتجّ به الموظف — لتَرى الموارد البشرية أنه كان قد
      // قدّم ومتى، فتُفرِّق بين من نسي ومن قدّم ولم يُبَتَّ في طلبه بعد.
      leaveRequest: await this.getLeaveRequestBrief((record as any).leaveRequestId),
    };
  }

  /**
   * بطاقةٌ مختصرةٌ عن طلب إجازة: `{ id, leaveTypeNameAr, createdAt, status }`.
   *
   * قراءةٌ محضة عبر الخدمات (`leaves` لها قاعدتُها، والمرجعُ بلا مفتاحٍ أجنبي)،
   * و`null` إن لم يكن ثَمّ طلبٌ أو تعذّرت القراءة — فلا يَسقط عرضُ التبرير كلِّه
   * من أجل حقلٍ مساعد.
   */
  private async getLeaveRequestBrief(leaveRequestId: string | null | undefined) {
    if (!leaveRequestId) return null;
    try {
      const rows = (await this.prisma.$queryRawUnsafe(
        `SELECT lr.id, lt."nameAr" AS "leaveTypeNameAr", lr."createdAt", lr.status::text AS status
         FROM leaves.leave_requests lr
         LEFT JOIN leaves.leave_types lt ON lt.id = lr."leaveTypeId"
         WHERE lr.id = $1
         LIMIT 1`,
        leaveRequestId,
      )) as Array<{ id: string; leaveTypeNameAr: string | null; createdAt: Date; status: string }>;
      return rows[0] ?? null;
    } catch (err) {
      this.logger.error(`getLeaveRequestBrief failed: ${(err as any)?.message}`);
      return null;
    }
  }

  /**
   * طلبُ إجازةٍ معلَّقٌ يغطّي يومَ التنبيه — ليُعرَض على تنبيه الغياب نفسِه.
   *
   * المعلَّقُ وحدَه (`PENDING_MANAGER` أو `PENDING_HR`): المعتمَدُ يُغلِق التنبيهَ
   * من تلقائه، والمرفوضُ لا حجّةَ فيه.
   */
  async getPendingLeaveRequestForAlert(employeeId: string, date: Date) {
    try {
      const rows = (await this.prisma.$queryRawUnsafe(
        `SELECT lr.id, lt."nameAr" AS "leaveTypeNameAr", lr."createdAt", lr.status::text AS status
         FROM leaves.leave_requests lr
         LEFT JOIN leaves.leave_types lt ON lt.id = lr."leaveTypeId"
         WHERE lr."employeeId" = $1
           AND lr."startDate"::date <= $2::date
           AND lr."endDate"::date   >= $2::date
           AND lr."deletedAt" IS NULL
           AND lr.status IN ('PENDING_MANAGER', 'PENDING_HR')
         ORDER BY lr."createdAt" DESC
         LIMIT 1`,
        employeeId, date,
      )) as Array<{ id: string; leaveTypeNameAr: string | null; createdAt: Date; status: string }>;
      return rows[0] ?? null;
    } catch (err) {
      this.logger.error(`getPendingLeaveRequestForAlert failed: ${(err as any)?.message}`);
      return null;
    }
  }

  async findMine(employeeId: string, filters?: {
    status?: string; alertType?: string[]; page?: number | string; limit?: number | string;
  }) {
    // `hideWarningsCount` هنا لا في الكنترولر: الموظفُ يَصل من هذا الباب وحدَه،
    // وربطُ الحجب بالبابِ نفسِه يَمنع أن يُفتَح له بابٌ ثانٍ يَنسى الحجب
    return this.findAll({ employeeId, ...filters, hideWarningsCount: true });
  }

  async getMyTeamJustifications(managerEmployeeId: string, filters?: {
    status?: string;
    alertType?: string[];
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

    const where: any = { employeeId: { in: subordinateIds } };
    if (filters?.status) where.status = filters.status;
    if (filters?.alertType?.length) where.alert = { alertType: { in: filters.alertType } };
    if (filters?.dateFrom || filters?.dateTo) {
      where.createdAt = {};
      if (filters.dateFrom) where.createdAt.gte = new Date(filters.dateFrom);
      if (filters.dateTo) where.createdAt.lte = new Date(filters.dateTo);
    }

    const page = Math.max(1, Number(filters?.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(filters?.limit) || 10));
    const skip = (page - 1) * limit;

    const [records, total] = await Promise.all([
      this.prisma.attendanceJustification.findMany({
        where,
        include: { alert: true },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.attendanceJustification.count({ where }),
    ]);

    const items = await this.enrichJustifications(records as any[]);

    return { items, page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
  }

  // ── القرار الجماعي ────────────────────────────────────────────────────────

  /**
   * بتُّ عدةِ تبريراتٍ بقرارٍ واحد، وكلُّ واحدٍ منها على حدة.
   *
   * ويُنفَّذ **بالتتابع لا بالتوازي**: القرارُ الواحد يَكتب على أرصدةٍ وعدّادات،
   * فدفعةٌ متوازيةٌ تَتسابق عليها.
   *
   * ولا تُلغي دفعةً كاملةً عثرةُ واحد: يُرَدُّ لكلِّ معرِّفٍ نتيجتُه، فتَرى
   * الموارد البشرية ما نفَذ وما لم يَنفُذ ولماذا — بدل أن يُرَدّ خطأٌ واحدٌ
   * لا يُعرَف أيَّ الخمسين يَخصّ.
   */
  private async bulkReview(
    ids: string[],
    runOne: (id: string) => Promise<unknown>,
  ) {
    const unique = [...new Set(ids)];
    const results: Array<{ id: string; ok: boolean; code?: string; message?: string }> = [];

    for (const id of unique) {
      try {
        await runOne(id);
        results.push({ id, ok: true });
      } catch (err: any) {
        // رسالةُ NestJS تَسكن `response` حين تُرمى كائناً، و`message` حين تُرمى نصّاً
        const body = err?.response ?? err;
        results.push({
          id, ok: false,
          code: body?.code ?? 'UNKNOWN_ERROR',
          message: body?.message ?? err?.message ?? 'تعذّر البتّ في هذا التبرير',
        });
      }
    }

    const succeeded = results.filter((r) => r.ok).length;
    return { results, total: results.length, succeeded, failed: results.length - succeeded };
  }

  bulkHrReview(hrId: string, dto: BulkHrReviewDto) {
    // لا `issueWarning` ولا خصمٌ من رصيدِ إجازةٍ في الدفعة — قراران فرديّان
    // يُنظَر فيهما إلى تاريخ الشخص ورصيده، والخصمُ هنا من الراتب وحدَه
    return this.bulkReview(dto.ids, (id) =>
      this.hrReview(id, hrId, {
        decision: dto.decision, notes: dto.notes, notesAr: dto.notesAr,
      } as HrReviewDto),
    );
  }

  bulkManagerReview(managerId: string, dto: BulkManagerReviewDto) {
    return this.bulkReview(dto.ids, (id) =>
      this.managerReview(id, managerId, {
        decision: dto.decision, notes: dto.notes, notesAr: dto.notesAr,
      } as ManagerReviewDto),
    );
  }

  // ── التجميع بالموظف ───────────────────────────────────────────────────────

  /**
   * ملخَّصُ التبريرات المعلَّقة مجمَّعةً بالموظف — لمن أمامه مئةُ سطرٍ ويُريد أن
   * يَعرف على مَن تتكدَّس قبل أن يَفتحها واحداً واحداً.
   *
   * والدقائقُ المعروضةُ هي **المعلَّقةُ للحسم** لا إجماليُّ التأخير: ما ستره
   * الرصيدُ ليس محلَّ قرار، وعرضُه هنا يُضخِّم الرقمَ ويُوهِم بأثرٍ لا وجودَ له.
   */
  async pendingSummary(filters: {
    status?: string;
    alertType?: string[];
    employeeIds?: string[];
  }) {
    const params: any[] = [];
    const conds: string[] = [];

    params.push(filters.status || 'PENDING_HR');
    conds.push(`aj.status = $${params.length}`);

    if (filters.alertType?.length) {
      params.push(filters.alertType);
      conds.push(`aa."alertType" = ANY($${params.length}::text[])`);
    }
    if (filters.employeeIds) {
      if (filters.employeeIds.length === 0) return [];
      params.push(filters.employeeIds);
      conds.push(`aj."employeeId" = ANY($${params.length}::text[])`);
    }

    const rows = (await this.prisma.$queryRawUnsafe(
      `SELECT aj."employeeId",
              COUNT(*)::int AS cnt,
              COALESCE(SUM(CASE WHEN aa."alertType" = 'LATE'
                   THEN COALESCE(ar."tardinessPendingDeductionMinutes", 0) ELSE 0 END), 0)::int AS late_pending,
              COALESCE(SUM(CASE WHEN aa."alertType" = 'EARLY_LEAVE'
                   THEN COALESCE(ar."earlyLeavePendingDeductionMinutes", 0) ELSE 0 END), 0)::int AS early_pending
       FROM attendance.attendance_justifications aj
       JOIN attendance.attendance_alerts aa ON aa.id = aj."alertId"
       LEFT JOIN attendance.attendance_records ar ON ar.id = aj."attendanceRecordId"
       WHERE ${conds.join(' AND ')}
       GROUP BY aj."employeeId"
       ORDER BY cnt DESC`,
      ...params,
    ).catch(() => [])) as Array<{
      employeeId: string; cnt: number; late_pending: number; early_pending: number;
    }>;

    if (rows.length === 0) return [];

    const employeeIds = rows.map((r) => r.employeeId);
    const [employeeMap, warningCounts] = await Promise.all([
      this.getEmployeeNames(employeeIds),
      this.getActiveWarningCounts(employeeIds),
    ]);

    return rows.map((r) => ({
      employee: { id: r.employeeId, ...(employeeMap.get(r.employeeId) ?? {}) },
      count: Number(r.cnt),
      latePendingMinutes: Number(r.late_pending),
      earlyLeavePendingMinutes: Number(r.early_pending),
      warningsCount: warningCounts.get(r.employeeId) ?? 0,
    }));
  }

  /** معرِّفاتُ مرؤوسي مديرٍ — لقصرِ الملخَّص على فريقه. */
  async subordinateIdsOf(managerEmployeeId: string): Promise<string[]> {
    const rows = (await this.prisma.$queryRawUnsafe(
      `SELECT id FROM users.employees WHERE "managerId" = $1 AND "deletedAt" IS NULL`,
      managerEmployeeId,
    ).catch(() => [])) as Array<{ id: string }>;
    return rows.map((r) => r.id);
  }

  async managerReview(id: string, managerId: string, dto: ManagerReviewDto) {
    const justification = await this.findOne(id);

    if (justification.status !== 'PENDING_MANAGER') {
      throw new BadRequestException({
        code: 'INVALID_JUSTIFICATION_STATUS',
        message: `Cannot review: justification is in status "${justification.status}"`,
      });
    }

    if (dto.decision === 'APPROVE') {
      // المدير وافق → ينتقل لـ HR للقرار النهائي
      await this.prisma.attendanceJustification.update({
        where: { id },
        data: {
          status: 'PENDING_HR',
          managerReviewedBy: managerId,
          managerReviewedAt: new Date(),
          managerNotes: dto.notes,
          managerNotesAr: dto.notesAr,
        },
      });
      await this.notifyHRTeam(
        'تبرير غياب بانتظار مراجعة HR', 'Attendance Justification Awaiting HR Review',
        'وافق المدير المباشر على تبرير حضور ويحتاج قراراً نهائياً من الموارد البشرية',
        'The direct manager approved an attendance justification awaiting HR final decision',
        id,
      );
      return this.findOne(id);
    } else {
      // المدير رفض → ينتهي الطلب بالرفض وتُطبَّق الخصومات
      await this.prisma.attendanceJustification.update({
        where: { id },
        data: {
          status: 'HR_REJECTED',
          managerReviewedBy: managerId,
          managerReviewedAt: new Date(),
          managerNotes: dto.notes,
          managerNotesAr: dto.notesAr,
        },
      });
      await this.applyDeduction(id, justification.alertId);
      await this.notifyEmployee(
        justification.employeeId,
        'تم رفض تبريرك', 'Justification Rejected',
        'تم رفض تبرير الحضور الخاص بك من قِبل المدير المباشر وسيُطبَّق الخصم',
        'Your attendance justification was rejected by your manager and a deduction will be applied',
        id,
      );
      await this.recordRejectionAndMaybeAlert(justification.employeeId);
      return this.findOne(id);
    }
  }

  async hrReview(id: string, hrId: string, dto: HrReviewDto) {
    const justification = await this.findOne(id);

    if (justification.status !== 'PENDING_HR') {
      throw new BadRequestException({
        code: 'INVALID_JUSTIFICATION_STATUS',
        message: `Cannot review: justification is in status "${justification.status}"`,
      });
    }

    // تُحسَب الفترةُ قبل أي تعديل: اعتمادُ التبرير يُصفِّر دقائقَ الانصراف المبكر
    // في سجل الحضور، فلو قُرِئت بعده لضاعت حدودُها.
    const overlappingLeaves = dto.decision === 'APPROVE' || dto.decision === 'APPROVE_WITH_DEDUCTION'
      ? await this.findOverlappingHourlyLeaves(justification)
      : [];

    // إجازةٌ ساعيةٌ معتمدةٌ عن الفترة نفسها، ثم خصمٌ من رصيد السنوية أو المرضية =
    // حسمان عن وقتٍ واحد. أما الخصمُ من الوقت فكشفُ الراتب يَطرح منه المغطَّى بالإجازة.
    if (
      dto.decision === 'APPROVE_WITH_DEDUCTION' &&
      (dto.deductFrom === 'ANNUAL_LEAVE' || dto.deductFrom === 'SICK_LEAVE') &&
      overlappingLeaves.some((l) => l.status === 'APPROVED')
    ) {
      throw new BadRequestException({
        code: 'PERIOD_ALREADY_COVERED_BY_LEAVE',
        message: 'لا يمكن الخصم من رصيد الإجازة: توجد إجازة ساعية معتمدة عن الفترة نفسها',
        details: overlappingLeaves.filter((l) => l.status === 'APPROVED')
          .map((l) => ({ leaveRequestId: l.id, startTime: l.startTime, endTime: l.endTime })),
      });
    }

    // يومُ الغياب قبل 14 كانون الأول كان يأخذ تنبيهين (ABSENT + ANOMALY_NO_STAMP)
    // فتبريرين — وقبولُ الاثنين «مع خصم من الرصيد» خصم يومين عن يومٍ واحد (جود خياطة 12-10).
    // يُرفض الخصمُ الثاني من الرصيد قبل أي تعديل، والراتبُ يَحسب اليومَ مرّةً أصلاً.
    if (
      dto.decision === 'APPROVE_WITH_DEDUCTION' &&
      (dto.deductFrom === 'ANNUAL_LEAVE' || dto.deductFrom === 'SICK_LEAVE') &&
      ['ABSENT', 'ANOMALY_NO_STAMP'].includes((justification as any).alert?.alertType)
    ) {
      const already = (await this.prisma.$queryRawUnsafe(
        `SELECT j.id, l.action, (l.metadata->>'deductedDays') AS days
         FROM attendance.attendance_justifications j
         JOIN attendance.attendance_alerts a ON a.id = j."alertId"
         JOIN public.audit_logs l ON l.resource = 'attendance_justification' AND l."resourceId" = j.id
                                 AND l.action IN ('ANNUAL_LEAVE_DEDUCTED', 'SICK_LEAVE_DEDUCTED')
         WHERE j."employeeId" = $1 AND j.id <> $2
           AND a.date = $3::date AND a."alertType" IN ('ABSENT', 'ANOMALY_NO_STAMP')
         LIMIT 1`,
        justification.employeeId, id, (justification as any).alert.date,
      )) as Array<{ id: string; action: string; days: string }>;
      if (already.length > 0) {
        throw new BadRequestException({
          code: 'DAY_ALREADY_DEDUCTED_FROM_BALANCE',
          message: 'خُصم هذا اليوم من رصيد الإجازة عبر تبريرٍ آخر لنفس اليوم — اختر «موافقة» بلا خصم',
          details: [{ otherJustificationId: already[0].id, action: already[0].action, deductedDays: Number(already[0].days) }],
        });
      }
    }

    if (dto.decision === 'APPROVE') {
      // HR وافقت → حل التنبيه أولاً ثم تحديث التبرير
      await this.resolveAlert(justification.alertId, hrId, 'Justification approved by HR');
      await this.prisma.attendanceJustification.update({
        where: { id },
        data: {
          status: 'HR_APPROVED',
          hrReviewedBy: hrId,
          hrReviewedAt: new Date(),
          hrNotes: dto.notes,
          hrNotesAr: dto.notesAr,
        },
      });
      await this.restoreTardinessOffset(justification);
      await this.restoreEarlyLeaveOffset(justification);
      await this.closePendingHourlyLeaves(overlappingLeaves, justification.employeeId, id, hrId);
      await this.notifyEmployee(
        justification.employeeId,
        'تمت الموافقة على تبريرك', 'Justification Approved',
        'تمت الموافقة على تبرير الحضور الخاص بك من قِبل الموارد البشرية',
        'Your attendance justification has been approved by HR',
        id,
      );
      await this.issueWarningIfRequested(dto, justification, hrId);
      return this.findOne(id);
    } else if (dto.decision === 'APPROVE_WITH_DEDUCTION') {
      // HR وافقت مع خصم: التبرير مقبول (لا يُحتسب رفضاً ولا يدخل بعدّاد التبريرات المرفوضة)،
      // لكن لا يُرجَّع رصيد الإجازة الساعية التلقائي، ويُطبَّق خصم الوقت بنفس آلية applyDeduction
      // المستخدمة بالرفض تماماً — لضمان تطابق حساب الرواتب بين الحالتين.
      await this.prisma.attendanceJustification.update({
        where: { id },
        data: {
          status: 'HR_APPROVED_WITH_DEDUCTION',
          hrReviewedBy: hrId,
          hrReviewedAt: new Date(),
          hrNotes: dto.notes,
          hrNotesAr: dto.notesAr,
        },
      });
      // الخصمُ من الرصيد السنوي بديلٌ عن خصم الوقت لا إضافةٌ إليه — وإلا خُصِم
      // الموظفُ مرّتين عن اليوم نفسِه. وحين يُغفَل الحقلُ يبقى السلوكُ القائم.
      if (dto.deductFrom === 'ANNUAL_LEAVE' || dto.deductFrom === 'SICK_LEAVE') {
        await this.deductFromLeaveBalance(
          justification.employeeId, dto.leaveDays ?? 1, id, hrId,
          dto.deductFrom === 'SICK_LEAVE' ? 'SICK' : 'ANNUAL',
        );
      } else {
        await this.applyDeduction(id, justification.alertId);
      }
      await this.closePendingHourlyLeaves(overlappingLeaves, justification.employeeId, id, hrId);
      const fromLeave = dto.deductFrom === 'ANNUAL_LEAVE' || dto.deductFrom === 'SICK_LEAVE';
      const leaveLabel = dto.deductFrom === 'SICK_LEAVE' ? 'المرضية' : 'السنوية';
      await this.notifyEmployee(
        justification.employeeId,
        'تمت الموافقة على تبريرك مع تطبيق خصم', 'Justification Approved With Deduction',
        fromLeave
          ? `تمت الموافقة على تبرير الحضور الخاص بك من قِبل الموارد البشرية، مع خصم ${dto.leaveDays ?? 1} من رصيد إجازتك ${leaveLabel}`
          : 'تمت الموافقة على تبرير الحضور الخاص بك من قِبل الموارد البشرية، مع تطبيق خصم على الوقت',
        fromLeave
          ? `Your attendance justification has been approved by HR, with ${dto.leaveDays ?? 1} day(s) deducted from your ${dto.deductFrom === 'SICK_LEAVE' ? 'sick' : 'annual'} leave`
          : 'Your attendance justification has been approved by HR, with a time deduction applied',
        id,
      );
      await this.issueWarningIfRequested(dto, justification, hrId);
      return this.findOne(id);
    } else {
      // HR رفضت → تطبيق الخصم أولاً ثم تحديث التبرير
      await this.prisma.attendanceJustification.update({
        where: { id },
        data: {
          status: 'HR_REJECTED',
          hrReviewedBy: hrId,
          hrReviewedAt: new Date(),
          hrNotes: dto.notes,
          hrNotesAr: dto.notesAr,
        },
      });
      await this.applyDeduction(id, justification.alertId);
      await this.notifyEmployee(
        justification.employeeId,
        'تم رفض تبريرك', 'Justification Rejected',
        'تم رفض تبرير الحضور الخاص بك من قِبل الموارد البشرية وسيُطبَّق الخصم',
        'Your attendance justification was rejected by HR and a deduction will be applied',
        id,
      );
      await this.issueWarningIfRequested(dto, justification, hrId);
      await this.recordRejectionAndMaybeAlert(justification.employeeId);
      return this.findOne(id);
    }
  }

  async processExpired() {
    // الرفض التلقائي معطَّل — لا يوجد في السياسة الحالية رفض بمهلة زمنية
    return { processedJustifications: 0, processedAlerts: 0, total: 0 };
  }

  /**
   * رصيدُ الإجازة السنوية — تقرؤه الموارد البشرية قبل أن تختار الخصمَ منه.
   * قراءةٌ محضة، وتُرجِع `null` إن لم يكن للموظف رصيدٌ لهذه السنة.
   */
  /** رصيدُ نوعٍ واحدٍ لهذه السنة. */
  private async leaveBalanceOf(employeeId: string, typeCode: 'ANNUAL' | 'SICK', year: number) {
    const rows = await this.prisma.$queryRawUnsafe<Array<{
      totalDays: number; usedDays: number; pendingDays: number;
      carriedOverDays: number; adjustmentDays: number;
    }>>(
      `SELECT b."totalDays", b."usedDays", b."pendingDays", b."carriedOverDays", b."adjustmentDays"
       FROM leaves.leave_balances b
       JOIN leaves.leave_types t ON t.id = b."leaveTypeId"
       WHERE b."employeeId" = $1 AND b.year = $2 AND t.code = $3
       LIMIT 1`,
      employeeId, year, typeCode,
    ).catch(() => []);

    if (!rows[0]) return { hasBalance: false, available: 0, pendingDays: 0 };
    const b = rows[0];
    const available = Number(b.totalDays) + Number(b.carriedOverDays ?? 0)
      + Number(b.adjustmentDays ?? 0) - Number(b.usedDays) - Number(b.pendingDays);
    return {
      hasBalance: true,
      totalDays: Number(b.totalDays), usedDays: Number(b.usedDays),
      pendingDays: Number(b.pendingDays), carriedOverDays: Number(b.carriedOverDays ?? 0),
      available: Math.round(available * 100) / 100,
    };
  }

  /**
   * رصيدا الإجازة السنويةِ والمرضيةِ معاً، لاختيارِ ما يُخصَم منه.
   *
   * وحقولُ السنويةِ تبقى في أعلى الردِّ كما كانت، ويُضاف `annual` و`sick`
   * بجانبها — فواجهةٌ لم تُحدَّث بعد تبقى عاملةً على ما كانت تقرأ.
   */
  async getAnnualLeaveBalance(employeeId: string) {
    const year = new Date().getFullYear();
    const [annual, sick] = await Promise.all([
      this.leaveBalanceOf(employeeId, 'ANNUAL', year),
      this.leaveBalanceOf(employeeId, 'SICK', year),
    ]);
    return { year, ...annual, annual, sick };
  }

  /**
   * خصمُ يومٍ أو نصفِ يومٍ من الرصيد السنوي.
   *
   * 🔴 هذه الدالةُ وحدَها في هذا الملفّ تَكتب على أرصدة الإجازات. ولذلك:
   * الرصيدُ يُقرَأ ويُفحَص ويُخصَم **في معاملةٍ واحدة**، والشرطُ على الصفِّ نفسِه
   * عند التحديث — فطلبان متزامنان لا يُخرِجان الرصيدَ إلى السالب. والأثرُ يُكتَب
   * في سجلِّ التدقيق قبل الخصم، فلا يُنقَص رصيدٌ لا أثرَ لنقصه.
   */
  private async deductFromLeaveBalance(
    employeeId: string, days: number, justificationId: string, hrId: string,
    typeCode: 'ANNUAL' | 'SICK' = 'ANNUAL',
  ) {
    const typeLabel = typeCode === 'SICK' ? 'المرضية' : 'السنوية';
    const year = new Date().getFullYear();

    await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRawUnsafe<Array<{
        id: string; totalDays: number; usedDays: number; pendingDays: number;
        carriedOverDays: number; adjustmentDays: number;
      }>>(
        `SELECT b.id, b."totalDays", b."usedDays", b."pendingDays",
                b."carriedOverDays", b."adjustmentDays"
         FROM leaves.leave_balances b
         JOIN leaves.leave_types t ON t.id = b."leaveTypeId"
         WHERE b."employeeId" = $1 AND b.year = $2 AND t.code = $3
         LIMIT 1`,
        employeeId, year, typeCode,
      );

      const b = rows[0];
      if (!b) {
        throw new BadRequestException({
          code: 'NO_LEAVE_BALANCE',
          message: `لا يوجد رصيد إجازات ${typeLabel} لهذا الموظف`,
        });
      }

      const available = Number(b.totalDays) + Number(b.carriedOverDays ?? 0)
        + Number(b.adjustmentDays ?? 0) - Number(b.usedDays) - Number(b.pendingDays);
      if (available < days) {
        throw new BadRequestException({
          code: 'INSUFFICIENT_LEAVE_BALANCE',
          message: `لا يوجد رصيد ${typeLabel} كافٍ — المتاح ${Math.round(available * 100) / 100} يوم والمطلوب ${days}`,
          details: [{ available: Math.round(available * 100) / 100, requested: days }],
        });
      }

      // الأثرُ قبل الخصم. ولا `catch` عمداً: إن تعذَّر تسجيلُه لم يُخصَم شيء.
      await tx.$executeRawUnsafe(
        `INSERT INTO public.audit_logs
           ("userId", username, action, resource, "resourceId", method, path, metadata, "createdAt")
         VALUES ($1, NULL, $5, 'attendance_justification', $2,
                 'PATCH', $3, $4::jsonb, NOW())`,
        hrId, justificationId,
        `/api/v1/attendance-justifications/${justificationId}/hr-review`,
        JSON.stringify({
          employeeId, year, leaveType: typeCode, deductedDays: days,
          usedDaysBefore: Number(b.usedDays),
          availableBefore: Math.round(available * 100) / 100,
        }),
        // فعلٌ مستقلٌّ لكلِّ رصيد، فيُفرَّق بينهما في السجل بلا قراءةِ البيانات
        typeCode === 'SICK' ? 'SICK_LEAVE_DEDUCTED' : 'ANNUAL_LEAVE_DEDUCTED',
      );

      // الشرطُ على `usedDays` المقروءة: لو غيَّرها طلبٌ آخرُ بين القراءة والكتابة
      // لم يُصِب التحديثُ صفّاً، فيُرفَض الطلب بدل أن يُكتَب فوق حسابٍ آخر.
      const updated = await tx.$executeRawUnsafe(
        `UPDATE leaves.leave_balances
         SET "usedDays" = "usedDays" + $1,
             "remainingDays" = GREATEST(0, "remainingDays" - $1),
             "updatedAt" = NOW()
         WHERE id = $2 AND "usedDays" = $3`,
        days, b.id, Number(b.usedDays),
      );
      if (updated === 0) {
        throw new BadRequestException({
          code: 'LEAVE_BALANCE_CHANGED',
          message: 'تغيّر رصيد الإجازات أثناء المعالجة — أعد المحاولة',
        });
      }
    });
  }

  /**
   * تسجيلُ إنذارٍ عند طلب الموارد البشرية، عبر خدمة users.
   *
   * ولا يُكرَّر منطقُ «كلِّ ثلاثةٍ حدثٌ في الإضبارة» هنا: هو في خدمة users وحدَها،
   * فلا تَفترق قاعدةٌ عن قاعدة. وفشلُ الإنذار لا يُبطِل القرارَ على التبرير —
   * القرارُ تمَّ وأُشعِر به الموظف، فلا يُعاد لأجل سطرٍ تابع.
   */
  private async issueWarningIfRequested(dto: any, justification: any, hrId: string) {
    if (!dto?.issueWarning) return;
    try {
      const url = process.env.USERS_SERVICE_URL || 'http://users:4002';
      await fetch(`${url}/api/v1/employee-warnings/internal/issue`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-internal-token': process.env.INTERNAL_SERVICE_TOKEN || '',
        },
        body: JSON.stringify({
          employeeId: justification.employeeId,
          reason: (dto.warningReason ?? '').trim()
            || 'إنذار مسجَّل مع قرار الموارد البشرية على تبرير حضور',
          source: 'JUSTIFICATION',
          // لا عمودَ تاريخٍ على التبرير — يُؤخَذ من التنبيه المرتبط به
          // (`findOne` تُرجِعه بـ`include: { alert: true }`)
          relatedDate: justification.alert?.date
            ? new Date(justification.alert.date).toISOString().split('T')[0]
            : undefined,
          issuedBy: hrId,
        }),
      });
    } catch (err: any) {
      this.logger.error(`issueWarning failed for ${justification.employeeId}: ${err?.message}`);
    }
  }

  /**
   * الإجازاتُ الساعيةُ اليدوية (معلَّقةً أو معتمدة) التي تتقاطع مع الفترة التي
   * يعالجها التبرير — أو التي ربطها الموظفُ بالتبرير صراحةً.
   *
   * والفترةُ من البصمة لا من الوردية: الانصرافُ المبكر يبدأ من بصمة الخروج ويمتد
   * بدقائقه، والتأخيرُ ينتهي عند بصمة الدخول. فطلبٌ صباحيٌّ لا يُغلَق بتبرير انصرافٍ
   * مسائيٍّ في اليوم نفسه. وما لا تُعرَف فترتُه لا يُغلَق به إلا الطلبُ المربوط.
   */
  private async findOverlappingHourlyLeaves(justification: any): Promise<OverlappingHourlyLeave[]> {
    const alert = justification.alert;
    if (!alert?.date) return [];

    let from: number | null = null;
    let to: number | null = null;
    if (['ABSENT', 'ANOMALY_NO_STAMP'].includes(alert.alertType)) {
      from = 0;
      to = 24 * 60;
    } else if (['LATE', 'EARLY_LEAVE'].includes(alert.alertType) && justification.attendanceRecordId) {
      const record = await this.prisma.attendanceRecord.findUnique({
        where: { id: justification.attendanceRecordId },
        select: { clockInTime: true, clockOutTime: true, lateMinutes: true, earlyLeaveMinutes: true },
      });
      // البصماتُ محفوظةٌ بالتوقيت العالمي، وأوقاتُ الإجازة الساعية بالتوقيت المحلي (+3)
      const localMinutes = (d: Date) => (d.getUTCHours() * 60 + d.getUTCMinutes() + 3 * 60) % (24 * 60);
      if (alert.alertType === 'LATE' && record?.clockInTime && record.lateMinutes > 0) {
        to = localMinutes(record.clockInTime);
        from = to - record.lateMinutes;
      } else if (alert.alertType === 'EARLY_LEAVE' && record?.clockOutTime && record.earlyLeaveMinutes > 0) {
        from = localMinutes(record.clockOutTime);
        to = from + record.earlyLeaveMinutes;
      }
    }

    const rows = await this.prisma.$queryRawUnsafe<OverlappingHourlyLeave[]>(
      `SELECT id, status::text AS status, "startTime", "endTime"
       FROM leaves.leave_requests
       WHERE "employeeId" = $1
         AND "startDate"::date = $2::date
         AND "isHourlyLeave" = true
         AND COALESCE(source, 'EMPLOYEE_REQUEST') = 'EMPLOYEE_REQUEST'
         AND status IN ('PENDING_SUBSTITUTE', 'PENDING_MANAGER', 'PENDING_HR', 'APPROVED')
         AND "deletedAt" IS NULL`,
      justification.employeeId, new Date(alert.date).toISOString().split('T')[0],
    );

    const toMinutes = (t: string) => {
      const [h, m] = t.split(':').map(Number);
      return h * 60 + m;
    };
    return rows.filter((l) => {
      if (l.id === justification.leaveRequestId) return true;
      if (from === null || to === null || !l.startTime || !l.endTime) return false;
      return toMinutes(l.startTime) < to && toMinutes(l.endTime) > from;
    });
  }

  /**
   * اعتُمد التبرير ⇒ يُلغى الطلبُ الساعيُّ المعلَّق عن الفترة نفسها ويُفَكّ حجزُ رصيده.
   *
   * كان يبقى معلَّقاً بعد أن سُوّيت الفترة، فيُحسَب من حصة الساعتين ويظهر للموظف
   * أن طلبَه التالي كلَّه سيُخصَم. (ظهر على طلب 10 كانون الأول 2026 بعد تبريرٍ بخصم.)
   *
   * إلغاءٌ لا حذف، مع سببٍ مكتوبٍ وسطرٍ في سجل الطلب. والمعتمَدةُ لا تُمَسّ.
   * وفشلُه لا يُبطِل قرارَ التبرير: القرارُ نفَذ، واعتمادُ الطلب لاحقاً يمنعه فحصُ
   * خدمة الإجازات إن كان عليه خصم.
   */
  private async closePendingHourlyLeaves(
    leaves: OverlappingHourlyLeave[], employeeId: string, justificationId: string, hrId: string,
  ): Promise<void> {
    const reason = 'أُلغي تلقائياً: عولجت الفترة نفسها بتبرير حضور معتمد';
    for (const leave of leaves.filter((l) => l.status.startsWith('PENDING_'))) {
      try {
        const closed = await this.prisma.$transaction(async (tx) => {
          // الشرطُ على الحالة المقروءة: لو بُتَّ في الطلب بين القراءة والكتابة لم يُمَسّ
          const rows = await tx.$queryRawUnsafe<Array<{
            leaveTypeId: string; year: number; days: number; hours: number;
          }>>(
            `UPDATE leaves.leave_requests
             SET status = 'CANCELLED', "cancelReason" = $2, "cancelledBy" = $3,
                 "cancelledAt" = NOW(), "updatedAt" = NOW()
             WHERE id = $1 AND status::text = $4 AND "deletedAt" IS NULL
             RETURNING "leaveTypeId", EXTRACT(YEAR FROM "startDate")::int AS year,
                       COALESCE("totalDays", 0)::float AS days,
                       COALESCE("durationHours", 0)::float AS hours`,
            leave.id, reason, hrId, leave.status,
          );
          const r = rows[0];
          if (!r) return false;

          await tx.$executeRawUnsafe(
            `UPDATE leaves.leave_balances b
             SET "pendingDays"   = GREATEST(0, b."pendingDays" - $1::float),
                 "pendingHours"  = GREATEST(0, b."pendingHours" - $2::float),
                 "remainingDays" = CASE WHEN t."isUnlimited" THEN b."remainingDays"
                                        ELSE b."remainingDays" + $1::float END,
                 "updatedAt" = NOW()
             FROM leaves.leave_types t
             WHERE t.id = b."leaveTypeId"
               AND b."employeeId" = $3 AND b."leaveTypeId" = $4 AND b.year = $5::int`,
            r.days, r.hours, employeeId, r.leaveTypeId, r.year,
          );
          await tx.$executeRawUnsafe(
            `INSERT INTO leaves.leave_request_history
               (id, "leaveRequestId", action, "fromStatus", "toStatus", "performedBy", notes, "createdAt")
             VALUES (gen_random_uuid()::text, $1, 'CANCEL', $2, 'CANCELLED', $3, $4, NOW())`,
            leave.id, leave.status, hrId, `${reason} (${justificationId})`,
          );
          return true;
        });
        if (!closed) continue;

        await this.prisma.$executeRawUnsafe(
          `INSERT INTO users.notifications
             (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", data, "isRead", "createdAt")
           SELECT gen_random_uuid()::text, e."userId", 'LEAVE_REQUEST_CANCELLED'::users."NotificationType",
                  'أُغلق طلب إجازتك الساعية', 'Hourly Leave Request Closed', $2::text, $3::text, $4::jsonb, false, NOW()
           FROM users.employees e
           WHERE e.id = $1 AND e."userId" IS NOT NULL AND e."deletedAt" IS NULL`,
          employeeId,
          `أُغلق طلب إجازتك الساعية ${leave.startTime}–${leave.endTime} لأن الفترة نفسها عولجت بتبرير معتمد، ولم يُحسب من رصيدك`,
          'Your hourly leave request was closed because the same period was settled by an approved justification',
          JSON.stringify({ leaveRequestId: leave.id }),
        );
      } catch (err: any) {
        this.logger.error(`closePendingHourlyLeaves failed for leave ${leave.id}: ${err?.message}`);
      }
    }
  }

  private async applyDeduction(justificationId: string, alertId: string) {
    // جلب بيانات التنبيه وسجل الحضور
    const alert = await this.prisma.attendanceAlert.findUnique({
      where: { id: alertId },
    });

    if (!alert?.attendanceRecordId) return;

    const record = await this.prisma.attendanceRecord.findUnique({
      where: { id: alert.attendanceRecordId },
    });

    if (!record) return;

    const deductionMinutes = (record.lateMinutes || 0) + (record.earlyLeaveMinutes || 0);

    // تحديث سجل الحضور بالخصم
    await this.prisma.attendanceRecord.update({
      where: { id: record.id },
      data: {
        deductionApplied: true,
        deductionMinutes,
      },
    });

    // تحديث التبرير
    await this.prisma.attendanceJustification.update({
      where: { id: justificationId },
      data: {
        deductionApplied: true,
        deductionMinutes,
      },
    });

    // تحديث حالة التنبيه
    await this.prisma.attendanceAlert.update({
      where: { id: alertId },
      data: { status: 'RESOLVED', resolutionNotes: 'Deduction applied' },
    });
  }

  /**
   * عند اعتماد تبرير التأخير: ابحث عن TARDINESS_AUTO للتاريخ نفسه وأعِد الرصيد
   */
  private async restoreTardinessOffset(justification: any): Promise<void> {
    try {
      if (!justification.attendanceRecordId) return;

      const recRow = (await this.prisma.$queryRawUnsafe(
        `SELECT date, "employeeId" FROM attendance.attendance_records WHERE id = $1 LIMIT 1`,
        justification.attendanceRecordId,
      )) as Array<{ date: Date; employeeId: string }>;

      if (!recRow[0]) return;

      const dateStr = recRow[0].date.toISOString().split('T')[0];
      const employeeId = recRow[0].employeeId;

      const autoOffsets = (await this.prisma.$queryRawUnsafe(
        `SELECT id, "durationHours", "leaveTypeId"
         FROM leaves.leave_requests
         WHERE "employeeId" = $1
           AND "isHourlyLeave" = true
           AND COALESCE(source, 'EMPLOYEE_REQUEST') = 'TARDINESS_AUTO'
           AND status = 'APPROVED'
           AND "startDate"::date = $2::date
           AND "deletedAt" IS NULL`,
        employeeId, dateStr,
      )) as Array<{ id: string; durationHours: number; leaveTypeId: string }>;

      if (!autoOffsets.length) return;

      const year = new Date(dateStr).getFullYear();
      const leaveTypeId = autoOffsets[0].leaveTypeId;
      const totalDurationHours = autoOffsets.reduce((sum, r) => sum + Number(r.durationHours), 0);

      // إلغاء جميع سجلات TARDINESS_AUTO للتاريخ (لا LIMIT 1 لتفادي تكرار السجلات)
      await this.prisma.$queryRawUnsafe(
        `UPDATE leaves.leave_requests
         SET status = 'CANCELLED', "cancelReason" = 'تم اعتماد تبرير التأخير', "cancelledAt" = NOW(), "updatedAt" = NOW()
         WHERE id = ANY($1::text[])`,
        autoOffsets.map(r => r.id),
      );

      // صفّر tardinessOffsetMinutes على سجل الحضور — التبرير معتمد، لا خصم من الرصيد
      if (justification.attendanceRecordId) {
        await this.prisma.$queryRawUnsafe(
          `UPDATE attendance.attendance_records
           SET "tardinessOffsetMinutes" = 0, "updatedAt" = NOW()
           WHERE id = $1`,
          justification.attendanceRecordId,
        );
      }

      // استعادة usedHours لكل السجلات الملغاة
      await this.prisma.$queryRawUnsafe(
        `UPDATE leaves.leave_balances
         SET "usedHours" = GREATEST(0, "usedHours" - $1), "updatedAt" = NOW()
         WHERE "employeeId" = $2 AND "leaveTypeId" = $3 AND year = $4`,
        totalDurationHours, employeeId, leaveTypeId, year,
      );

      // إشعار للموظف
      const userRow = (await this.prisma.$queryRawUnsafe(
        `SELECT "userId" FROM users.employees WHERE id = $1 AND "deletedAt" IS NULL LIMIT 1`,
        employeeId,
      )) as Array<{ userId: string | null }>;

      const userId = userRow[0]?.userId;
      if (userId) {
        const minutesRestored = Math.round(totalDurationHours * 60);
        await this.prisma.$queryRawUnsafe(
          `INSERT INTO users.notifications
             (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", "isRead", "createdAt")
           VALUES
             (gen_random_uuid(), $1, 'TARDINESS_OFFSET_RESTORED',
              'استعادة رصيد الإجازة الساعية', 'Hourly Leave Balance Restored',
              $2, $3, false, NOW())`,
          userId,
          `تمت إعادة ${minutesRestored} دقيقة لرصيدك بعد اعتماد تبرير التأخير بتاريخ ${dateStr}`,
          `${minutesRestored} min restored to your balance after tardiness justification approved on ${dateStr}`,
        );
      }
    } catch (err) {
      // استعادة الرصيد اختيارية — لا توقف عملية الاعتماد
      console.error(`[restoreTardinessOffset] failed: ${(err as any)?.message}`);
    }
  }

  /**
   * عند اعتماد تبرير الخروج المبكر: ابحث عن EARLY_LEAVE_AUTO للتاريخ نفسه وأعِد الرصيد
   */
  private async restoreEarlyLeaveOffset(justification: any): Promise<void> {
    try {
      if (!justification.attendanceRecordId) return;
      if (justification.alert?.alertType !== 'EARLY_LEAVE') return;

      const recRow = (await this.prisma.$queryRawUnsafe(
        `SELECT date, "employeeId" FROM attendance.attendance_records WHERE id = $1 LIMIT 1`,
        justification.attendanceRecordId,
      )) as Array<{ date: Date; employeeId: string }>;

      if (!recRow[0]) return;

      const dateStr = recRow[0].date.toISOString().split('T')[0];
      const employeeId = recRow[0].employeeId;

      const autoLeaves = (await this.prisma.$queryRawUnsafe(
        `SELECT id, "durationHours", "leaveTypeId"
         FROM leaves.leave_requests
         WHERE "employeeId" = $1
           AND "isHourlyLeave" = true
           AND source = 'EARLY_LEAVE_AUTO'
           AND status = 'APPROVED'
           AND "startDate"::date = $2::date
           AND "deletedAt" IS NULL`,
        employeeId, dateStr,
      )) as Array<{ id: string; durationHours: number; leaveTypeId: string }>;

      // تصفير earlyLeaveMinutes وearlyLeavePendingDeductionMinutes وتحديث الحالة دائماً حين يُعتمد التبرير
      await this.prisma.$queryRawUnsafe(
        `UPDATE attendance.attendance_records
         SET "earlyLeaveMinutes" = 0,
             "earlyLeavePendingDeductionMinutes" = 0,
             status = CASE
               WHEN "lateMinutes" = 0 AND COALESCE("hourlyLeaveMinutes", 0) = 0 THEN 'PRESENT'
               ELSE 'PARTIAL_LEAVE'
             END,
             "updatedAt" = NOW()
         WHERE id = $1`,
        justification.attendanceRecordId,
      );

      if (!autoLeaves.length) return;

      const year = new Date(dateStr).getFullYear();
      const leaveTypeId = autoLeaves[0].leaveTypeId;
      const totalDurationHours = autoLeaves.reduce((sum, r) => sum + Number(r.durationHours), 0);

      // إلغاء جميع EARLY_LEAVE_AUTO للتاريخ
      await this.prisma.$queryRawUnsafe(
        `UPDATE leaves.leave_requests
         SET status = 'CANCELLED', "cancelReason" = 'تم اعتماد تبرير الخروج المبكر', "cancelledAt" = NOW(), "updatedAt" = NOW()
         WHERE id = ANY($1::text[])`,
        autoLeaves.map(r => r.id),
      );

      // استعادة usedHours
      await this.prisma.$queryRawUnsafe(
        `UPDATE leaves.leave_balances
         SET "usedHours" = GREATEST(0, "usedHours" - $1), "updatedAt" = NOW()
         WHERE "employeeId" = $2 AND "leaveTypeId" = $3 AND year = $4`,
        totalDurationHours, employeeId, leaveTypeId, year,
      );

      const userRow = (await this.prisma.$queryRawUnsafe(
        `SELECT "userId" FROM users.employees WHERE id = $1 AND "deletedAt" IS NULL LIMIT 1`,
        employeeId,
      )) as Array<{ userId: string | null }>;

      const userId = userRow[0]?.userId;
      if (userId) {
        const minutesRestored = Math.round(totalDurationHours * 60);
        await this.prisma.$queryRawUnsafe(
          `INSERT INTO users.notifications
             (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", "isRead", "createdAt")
           VALUES
             (gen_random_uuid(), $1, 'TARDINESS_OFFSET_RESTORED',
              'استعادة رصيد الإجازة الساعية', 'Hourly Leave Balance Restored',
              $2, $3, false, NOW())`,
          userId,
          `تمت إعادة ${minutesRestored} دقيقة لرصيدك بعد اعتماد تبرير الخروج المبكر بتاريخ ${dateStr}`,
          `${minutesRestored} min restored to your balance after early leave justification approved on ${dateStr}`,
        );
      }
    } catch (err) {
      console.error(`[restoreEarlyLeaveOffset] failed: ${(err as any)?.message}`);
    }
  }

  private async resolveAlert(alertId: string, resolvedBy: string, notes: string) {
    await this.prisma.attendanceAlert.update({
      where: { id: alertId },
      data: {
        status: 'RESOLVED',
        resolvedBy,
        resolvedAt: new Date(),
        resolutionNotes: notes,
      },
    });
  }
}
