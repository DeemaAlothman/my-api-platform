import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class DailyClosureService implements OnModuleInit {
  private readonly logger = new Logger(DailyClosureService.name);

  /**
   * أقصى ما يَستره الرصيدُ الشهريُّ من تأخيرِ يومٍ واحد — قرارُ الإدارة 2026-12-07.
   *
   * وما زاد عنه يصير تنبيهاً يُبرِّره صاحبُه، فإن لم يُبرَّر حُسِم من الراتب.
   * وهو نفسُ الربعِ ساعةٍ الذي يُمحى به التأخيرُ بالبقاء بعد الدوام، عن قصد:
   * ما يُمحى بالعمل هو ما يُستَر بالرصيد، فلا يَحفظ الموظفُ رقمين.
   *
   * ⚠️ مكتوبٌ مرّتين — هنا، وفي `payroll.service.ts` حيث يُعاد حسابُ الرصيد آخرَ
   * الشهر من سجلات الحضور. فليُغيَّرا معاً، وإلا اختلفت الشاشةُ عن كشف الراتب.
   */
  private static readonly DAILY_LATE_POOL_CAP = 15;

  /**
   * أولُ شهرٍ تَسري عليه قاعدةُ 2026-12-07 (سقفُ الربع ساعة، والانصرافُ المبكر
   * خارجَ الرصيد).
   *
   * وأدواتُ المعالجة التعويضية أدناه مكتوبةٌ بالقاعدة القديمة وتُنادى من مسارٍ
   * إداري. فتشغيلُها على شهرٍ تَسري عليه الجديدةُ يَكتب أرقاماً يُناقضها كشفُ
   * الراتب — ولا يَظهر التناقضُ إلا في الكشف. فتُمنَع هناك، وتبقى عاملةً على
   * الشهور التي أُغلقت بالقاعدة القديمة فعلاً، وهي غرضُها الأصلي.
   */
  private static readonly NEW_RULE_FIRST_MONTH = '2026-12';

  /** يَرفض المعالجةَ التعويضيةَ لشهرٍ تَسري عليه القاعدةُ الجديدة. */
  private assertLegacyMonth(year: number, month: number, toolName: string): void {
    const ym = `${year}-${String(month).padStart(2, '0')}`;
    if (ym >= DailyClosureService.NEW_RULE_FIRST_MONTH) {
      throw new BadRequestException({
        code: 'LEGACY_BACKFILL_ON_NEW_RULE_MONTH',
        message:
          `${toolName} مكتوبة بقاعدة الرصيد القديمة، وشهر ${ym} تسري عليه قاعدة `
          + `${DailyClosureService.NEW_RULE_FIRST_MONTH} (سقف 15 دقيقة للتأخير، والانصراف المبكر خارج الرصيد). `
          + 'تشغيلها هنا يكتب أرقاماً يناقضها كشف الراتب — استعملي إعادة تشغيل الإغلاقة اليومية بدلاً منها.',
        details: { requestedMonth: ym, newRuleFirstMonth: DailyClosureService.NEW_RULE_FIRST_MONTH },
      });
    }
  }

  constructor(private readonly prisma: PrismaService) {}

  /**
   * يومٌ عليه إجازةُ نصفِ يومٍ معتمدة لا يُولَّد له تعويضٌ تلقائي.
   *
   * الشرطُ يقرأ جدولَ الإجازات مباشرةً ولا يعتمد على حالةِ السجل (`status`)، لأن
   * اعتمادَ نصفِ اليوم على يومٍ فيه بصمةُ دخولٍ — وهي عينُ حالةِ نصفِ اليوم، إذ
   * يداوم الموظفُ نصفَ النهار فيبصم — يكتب `halfDayPeriod` وحدَه ويترك الحالةَ
   * `PRESENT`. فكان اليومُ يبدو دواماً كاملاً، فيُحتسَب خروجُ الموظف ظهراً انصرافاً
   * مبكراً بلا عذر، فيُقدَّم عنه طلبُ إجازةٍ ساعيةٍ تلقائيٌّ يأكل من رصيده الشهري.
   *
   * ولا يُغني عنه إضافةُ `HALF_DAY` إلى قوائم الاستثناء: الحالةُ لا تُكتَب أصلاً.
   *
   * @param alias اسمُ الجدول أو لقبُه داخل الاستعلام — ثابتٌ في الكود، لا مُدخَلَ مستخدم.
   */
  private static halfDayGuard(alias: string): string {
    return `AND NOT EXISTS (
             SELECT 1 FROM leaves.leave_requests hd
             WHERE hd."employeeId" = ${alias}."employeeId"
               AND hd."startDate"::date = ${alias}.date
               AND hd."isHalfDay" = true
               AND hd.status = 'APPROVED'
               AND hd."deletedAt" IS NULL
           )`;
  }

  onModuleInit() {
    this.scheduleNextRun();
    this.scheduleNextTardinessReminder();
  }

  /** Phase 0.7.3: تذكير الموظفين بتأخير غير معوَّض الساعة 4 ظ دمشق (13:00 UTC) */
  private scheduleNextTardinessReminder() {
    const now = new Date();
    const next = new Date(now);
    next.setUTCHours(13, 0, 0, 0);
    if (next.getTime() <= now.getTime()) {
      next.setUTCDate(next.getUTCDate() + 1);
    }
    const delayMs = next.getTime() - now.getTime();
    const MAX_SAFE_TIMEOUT = 6 * 60 * 60 * 1000;

    if (delayMs > MAX_SAFE_TIMEOUT) {
      setTimeout(() => this.scheduleNextTardinessReminder(), MAX_SAFE_TIMEOUT);
      return;
    }

    this.logger.log(`Tardiness reminder scheduled in ${Math.round(delayMs / 60000)} minutes (at ${next.toISOString()})`);

    setTimeout(async () => {
      const dateStr = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString().split('T')[0];
      try {
        await this.remindUncompensatedTardiness(dateStr);
      } catch (err) {
        this.logger.error(`Tardiness reminder failed: ${(err as any)?.message}`);
      }
      this.scheduleNextTardinessReminder();
    }, delayMs);
  }

  private async remindUncompensatedTardiness(dateStr: string): Promise<void> {
    try {
      const records = (await this.prisma.$queryRawUnsafe(
        `SELECT ar."employeeId", ar."lateMinutes", e."userId"
         FROM attendance.attendance_records ar
         JOIN users.employees e ON e.id = ar."employeeId"
         WHERE ar.date = $1::date
           AND ar."lateMinutes" > 0
           AND ar."lateCompensatedMinutes" = 0
           AND ar."clockOutTime" IS NULL
           AND ar.status NOT IN ('ON_LEAVE', 'ON_MISSION', 'REMOTE_WORK', 'HOLIDAY', 'WEEKEND', 'PARTIAL_LEAVE', 'HALF_DAY')
           ${DailyClosureService.halfDayGuard('ar')}
           AND e."userId" IS NOT NULL
           AND e."deletedAt" IS NULL`,
        dateStr,
      )) as Array<{ employeeId: string; lateMinutes: number; userId: string }>;

      this.logger.log(`Tardiness reminder: ${records.length} employee(s) with uncompensated tardiness on ${dateStr}`);

      for (const r of records) {
        try {
          await this.prisma.$queryRawUnsafe(
            `INSERT INTO users.notifications
               (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", "isRead", "createdAt")
             VALUES
               (gen_random_uuid(), $1, 'TARDINESS_COMPENSATION_DUE',
                'تذكير: تأخير غير معوَّض', 'Reminder: Uncompensated Tardiness',
                $2, $3, false, NOW())`,
            r.userId,
            `لديك تأخير ${r.lateMinutes} دقيقة غير معوَّض اليوم — لتعويضه البق بعد نهاية الدوام بنفس المدة`,
            `You have ${r.lateMinutes} uncompensated late minutes today — stay ${r.lateMinutes} min past your shift end to compensate`,
          );
        } catch {
          // إشعار فاشل لا يوقف العملية
        }
      }
    } catch (err) {
      this.logger.error(`remindUncompensatedTardiness failed: ${(err as any)?.message}`);
    }
  }

  private scheduleNextRun() {
    const now = new Date();
    const next = new Date(now);
    next.setUTCHours(21, 0, 0, 0);
    if (next.getTime() <= now.getTime()) {
      next.setUTCDate(next.getUTCDate() + 1);
    }
    const delayMs = next.getTime() - now.getTime();
    // setTimeout يستخدم 32-bit integer → نحدّ الانتظار بـ 6 ساعات لتجنب الفيضان
    const MAX_SAFE_TIMEOUT = 6 * 60 * 60 * 1000;

    if (delayMs > MAX_SAFE_TIMEOUT) {
      setTimeout(() => this.scheduleNextRun(), MAX_SAFE_TIMEOUT);
      return;
    }

    this.logger.log(`Daily closure scheduled in ${Math.round(delayMs / 60000)} minutes (at ${next.toISOString()})`);

    setTimeout(async () => {
      const dateStr = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString().split('T')[0];
      this.logger.log(`Daily closure running for date: ${dateStr}`);
      try {
        const result = await this.processDayForAllEmployees(dateStr);
        this.logger.log(`Daily closure done: ${JSON.stringify(result)}`);
      } catch (err) {
        this.logger.error(`Daily closure failed: ${(err as any)?.message}`);
      }
      this.scheduleNextRun();
    }, delayMs);
  }

  async processDayForAllEmployees(dateStr: string): Promise<{
    date: string;
    absentCreated: number;
    missingClockOutAlerts: number;
    onLeaveApplied: number;
    holidayApplied: number;
    orphanNotified: number;
    skipped: number;
  }> {
    const date = new Date(dateStr + 'T00:00:00Z');
    const dayOfWeek = date.getUTCDay();

    // C.1: JOIN users.employees to filter out INACTIVE/TERMINATED employees
    const scheduledEmployees = (await this.prisma.$queryRawUnsafe(
      `SELECT es."employeeId", ws."workDays"
       FROM attendance.employee_schedules es
       JOIN attendance.work_schedules ws ON ws.id = es."scheduleId"
       JOIN users.employees e ON e.id = es."employeeId"
       WHERE es."isActive" = true
         AND e."employmentStatus" = 'ACTIVE'
         AND e."deletedAt" IS NULL
         AND $1::date BETWEEN es."effectiveFrom"::date
             AND COALESCE(es."effectiveTo"::date, '9999-12-31'::date)`,
      dateStr,
    )) as Array<{ employeeId: string; workDays: string }>;

    const workingEmployeeIds = scheduledEmployees
      .filter(emp => {
        try {
          return (JSON.parse(emp.workDays) as number[]).includes(dayOfWeek);
        } catch { return false; }
      })
      .map(emp => emp.employeeId);

    if (workingEmployeeIds.length === 0) {
      return { date: dateStr, absentCreated: 0, missingClockOutAlerts: 0, onLeaveApplied: 0, holidayApplied: 0, orphanNotified: 0, skipped: 0 };
    }

    // C.2: Check if today is an official holiday before processing absences
    const holiday = await this.getHolidayForDate(dateStr);

    if (holiday) {
      let holidayApplied = 0;
      for (const employeeId of workingEmployeeIds) {
        await this.upsertHolidayRecord(employeeId, dateStr, holiday.nameAr);
        holidayApplied++;
      }
      this.logger.log(`Holiday detected (${holiday.nameAr}) for ${dateStr}: ${holidayApplied} records set to HOLIDAY`);
      // C.3: Still check for orphans even on holidays
      const orphanNotified = await this.checkAndNotifyOrphans(dateStr);
      return { date: dateStr, absentCreated: 0, missingClockOutAlerts: 0, onLeaveApplied: 0, holidayApplied, orphanNotified, skipped: 0 };
    }

    const existingRecords = (await this.prisma.$queryRawUnsafe(
      `SELECT "employeeId", "clockInTime", "clockOutTime", status
       FROM attendance.attendance_records
       WHERE date = $1::date AND "employeeId" = ANY($2::text[])`,
      dateStr,
      workingEmployeeIds,
    )) as Array<{ employeeId: string; clockInTime: Date | null; clockOutTime: Date | null; status: string }>;

    const recordMap = new Map(existingRecords.map(r => [r.employeeId, r]));

    // فحص الإجازات المعتمدة لهذا اليوم
    const approvedLeaves = await this.getApprovedLeavesForDate(workingEmployeeIds, dateStr);
    const leaveMap = new Map(approvedLeaves.map(l => [l.employeeId, l]));

    // فحص مهمات العمل المعتمدة لهذا اليوم — لا يُعلَّم صاحبها غائباً
    const approvedMissions = await this.getApprovedMissionsForDate(workingEmployeeIds, dateStr);
    const approvedRemoteWork = await this.getApprovedRemoteWorkForDate(workingEmployeeIds, dateStr);
    const remoteWorkSet = new Set(approvedRemoteWork.map((r) => r.employeeId));
    const missionSet = new Set(approvedMissions.map(m => m.employeeId));

    // إعادة الربط بالراتب تلقائياً للموظفين الذين انتهت فترة عملهم عن بعد
    await this.prisma.$queryRawUnsafe(
      `UPDATE attendance.employee_attendance_configs
       SET "salaryLinked" = true, "remoteWorkUntil" = NULL, "updatedAt" = NOW()
       WHERE "salaryLinked" = false
         AND "remoteWorkUntil" IS NOT NULL
         AND "remoteWorkUntil" < CURRENT_DATE`,
    );

    // Fetch salaryLinked config for all working employees at once
    const configRows = (await this.prisma.$queryRawUnsafe(
      `SELECT "employeeId", "salaryLinked"
       FROM attendance.employee_attendance_configs
       WHERE "employeeId" = ANY($1::text[])`,
      workingEmployeeIds,
    )) as Array<{ employeeId: string; salaryLinked: boolean }>;
    const salaryLinkedMap = new Map(configRows.map(r => [r.employeeId, r.salaryLinked]));

    // إجازةٌ سنويةٌ وافق عليها المديرُ المباشر ولم تَبُتَّ فيها الموارد البشرية بعد:
    // لا يُلاحَق صاحبُها بتنبيه غيابٍ وتبرير، وقد أذِن له مديرُه فعلاً.
    const managerApprovedAnnual = await this.getManagerApprovedAnnualForDate(workingEmployeeIds, dateStr);

    // فحص الأجهزة البيومترية: إذا لم تصل من الجهاز ولا بصمة طوال اليوم المعالَج → لا تنبيهات للموظفين المرتبطين به
    const offlineDeviceIds = await this.getOfflineDeviceIdsForDate(dateStr);
    const employeeDeviceMap = offlineDeviceIds.size > 0
      ? await this.getEmployeeLastDeviceMap(workingEmployeeIds)
      : new Map<string, string>();

    let absentCreated = 0;
    let missingClockOutAlerts = 0;
    let onLeaveApplied = 0;
    let skipped = 0;

    for (const employeeId of workingEmployeeIds) {
      const record = recordMap.get(employeeId);
      const salaryLinked = salaryLinkedMap.get(employeeId) ?? true;

      // موظف عنده إجازة معتمدة → ON_LEAVE أو PARTIAL_LEAVE
      const leave = leaveMap.get(employeeId);
      if (leave) {
        await this.upsertLeaveRecord(employeeId, dateStr, leave);
        onLeaveApplied++;
        continue;
      }

      // موظف عنده مهمة عمل معتمدة → ON_MISSION، ما يُعلَّم غائباً
      if (missionSet.has(employeeId) && !record) {
        await this.upsertMissionRecord(employeeId, dateStr);
        await this.resolveStaleNoStampAlerts(employeeId, dateStr, 'مهمة عمل معتمدة — لا بصمة مطلوبة');
        continue;
      }

      // موظف عنده عمل عن بُعد معتمد → REMOTE_WORK. يشمل سجل غياب قائم بلا بصمة،
      // لأن الموافقة كثيراً ما تأتي بعد الإغلاق اليومي ليوم العمل نفسه.
      if (remoteWorkSet.has(employeeId) && (!record || (!record.clockInTime && record.status === 'ABSENT'))) {
        await this.upsertRemoteWorkRecord(employeeId, dateStr);
        await this.resolveStaleNoStampAlerts(employeeId, dateStr, 'عمل عن بُعد معتمد — لا بصمة مطلوبة');
        continue;
      }

      // غير مرتبط بالراتب (معفي من الحضور) → لا يُعلَّم غائباً ولا تُنشأ له سجلات حضور تلقائية
      if (!salaryLinked) {
        skipped++;
        continue;
      }

      const isDeviceOffline = this.isEmployeeDeviceOffline(employeeId, employeeDeviceMap, offlineDeviceIds);

      if (!record) {
        // 🔑 سجلُّ الغياب يُكتَب كما هو، ويُكتَم التنبيهُ وحدَه. فلو رفضت الموارد
        // البشرية الإجازةَ بعد ذلك بقي اليومُ غياباً على حقيقته، ولو وافقت حوَّله
        // `createOnLeaveAttendanceRecords` إلى إجازة. وعَدُّه إجازةً من الآن كان
        // يَمنح يوماً مدفوعاً لم يُعتمَد، ولا شيءَ يَكشفه إن رُفِض الطلب.
        const hasManagerApprovedAnnual = managerApprovedAnnual.has(employeeId);
        await this.createAbsentRecord(
          employeeId, dateStr, salaryLinked, isDeviceOffline || hasManagerApprovedAnnual,
        );
        absentCreated++;
      } else if (['ON_LEAVE', 'ON_MISSION', 'REMOTE_WORK', 'HOLIDAY', 'WEEKEND', 'ABSENT'].includes(record.status)) {
        skipped++;
      } else if (record.clockInTime && !record.clockOutTime) {
        await this.createMissingClockOutAlert(employeeId, dateStr, salaryLinked, isDeviceOffline);
        missingClockOutAlerts++;
      } else {
        skipped++;
      }
    }

    // C.3: Notify HR about active employees with no schedule assigned
    const orphanNotified = await this.checkAndNotifyOrphans(dateStr);

    // C.4: Process tardiness offsets from hourly leave balance
    await this.processTardinessOffsets(dateStr);

    // C.4b: Create LATE alerts for display and justification (no salary impact)
    await this.createLateAlerts(dateStr);
    await this.createEarlyLeaveAlerts(dateStr);
    await this.createMissingClockInAlerts(dateStr);

    // C.5: Flag employees who exceeded allowed break time
    await this.processBreakOverLimit(dateStr);

    // C.6: Detect anomalous attendance patterns
    await this.processAnomalyDetection(dateStr, workingEmployeeIds, offlineDeviceIds, employeeDeviceMap);

    // C.7: Compute overtime from approved requests (replaces auto-calculated overtime)
    await this.processOvertimeFromRequests(dateStr);

    // C.8: Catch ZKTeco upward corrections — generate missing auto-leaves for any
    // attendance record in the current month that has tardiness/early-leave but no
    // coverage yet (e.g. ZKTeco synced 0→32 min AFTER the previous daily closure ran).
    // Errors are logged but never abort the closure result.
    try {
      const [year, month] = dateStr.split('-').map(Number);
      await this.regenerateMissingAutoLeaves(year, month);
    } catch (err) {
      this.logger.error(`processDayForAllEmployees: regenerateMissingAutoLeaves failed for ${dateStr}: ${(err as any)?.message}`);
    }

    // C.9: الموافقة على العمل عن بُعد تأتي عادةً بعد إغلاق اليوم نفسه، والإغلاق لا يعود
    // إلى الأيام السابقة إطلاقاً — فلولا هذه المراجعة لبقي اليوم غياباً وتنبيهه مفتوحاً
    // رغم الموافقة. الأخطاء تُسجَّل ولا توقف نتيجة الإغلاق.
    try {
      await this.reconcileRecentApprovedRemoteWork();
    } catch (err) {
      this.logger.error(`processDayForAllEmployees: reconcileRecentApprovedRemoteWork failed: ${(err as any)?.message}`);
    }

    return { date: dateStr, absentCreated, missingClockOutAlerts, onLeaveApplied, holidayApplied: 0, orphanNotified, skipped };
  }

  /**
   * C.4b: ينشئ تنبيه LATE لكل موظف سُجِّل تأخيره اليوم ولم يُنشأ له تنبيه بعد.
   * قراءة فقط من attendance_records — لا يعدّل الرواتب أو الخصومات.
   */
  private async createLateAlerts(dateStr: string): Promise<void> {
    try {
      const lateRecords = (await this.prisma.$queryRawUnsafe(
        `SELECT ar.id AS "recordId", ar."employeeId", ar."lateMinutes", e."userId"
         FROM attendance.attendance_records ar
         JOIN users.employees e ON e.id = ar."employeeId"
         WHERE ar.date = $1::date
           AND ar."lateMinutes" > 0
           AND ar.status NOT IN ('ON_LEAVE', 'ON_MISSION', 'REMOTE_WORK', 'HOLIDAY', 'WEEKEND', 'PARTIAL_LEAVE', 'ABSENT')
           AND e."deletedAt" IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM attendance.attendance_alerts aa
             WHERE aa."employeeId" = ar."employeeId"
               AND aa.date = $1::date
               AND aa."alertType" = 'LATE'
           )`,
        dateStr,
      )) as Array<{ recordId: string; employeeId: string; lateMinutes: number; userId: string | null }>;

      for (const r of lateRecords) {
        try {
          await this.prisma.$queryRawUnsafe(
            `INSERT INTO attendance.attendance_alerts
               (id, "employeeId", date, "alertType", "attendanceRecordId", severity,
                message, "messageAr", status, "isAutoGenerated", "createdAt", "updatedAt")
             VALUES
               (gen_random_uuid(), $1, $2::date, 'LATE', $3,
                CASE WHEN $4::int >= 30 THEN 'HIGH' ELSE 'MEDIUM' END,
                $5, $6, 'OPEN', true, NOW(), NOW())`,
            r.employeeId, dateStr, r.recordId, r.lateMinutes,
            `Employee was late by ${r.lateMinutes} minutes on ${dateStr}`,
            `الموظف تأخر ${r.lateMinutes} دقيقة يوم ${dateStr}`,
          );

          if (r.userId) {
            await this.prisma.$queryRawUnsafe(
              `INSERT INTO users.notifications
                 (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", "isRead", "data", "createdAt")
               VALUES
                 (gen_random_uuid(), $1, 'ATTENDANCE_ALERT',
                  'تنبيه تأخر', 'Late Arrival Alert', $2, $3, false, $4::jsonb, NOW())`,
              r.userId,
              `تأخرت ${r.lateMinutes} دقيقة يوم ${dateStr} — يمكنك تقديم تبرير خلال 7 أيام`,
              `You were late ${r.lateMinutes} minutes on ${dateStr} — you can submit a justification within 7 days`,
              JSON.stringify({ alertType: 'LATE', attendanceRecordId: r.recordId, date: dateStr }),
            );
          }
        } catch (err) {
          this.logger.error(`createLateAlerts failed for ${r.employeeId} on ${dateStr}: ${(err as any)?.message}`);
        }
      }

      if (lateRecords.length > 0) {
        this.logger.log(`createLateAlerts: ${lateRecords.length} LATE alert(s) created for ${dateStr}`);
      }
    } catch (err) {
      this.logger.error(`createLateAlerts failed for ${dateStr}: ${(err as any)?.message}`);
    }
  }

  private async createEarlyLeaveAlerts(dateStr: string): Promise<void> {
    try {
      const earlyRecords = (await this.prisma.$queryRawUnsafe(
        `SELECT ar.id AS "recordId", ar."employeeId", ar."earlyLeaveMinutes", e."userId"
         FROM attendance.attendance_records ar
         JOIN users.employees e ON e.id = ar."employeeId"
         WHERE ar.date = $1::date
           AND ar."earlyLeaveMinutes" > 0
           AND ar.status NOT IN ('ON_LEAVE', 'ON_MISSION', 'REMOTE_WORK', 'HOLIDAY', 'WEEKEND', 'PARTIAL_LEAVE', 'ABSENT')
           AND e."deletedAt" IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM attendance.attendance_alerts aa
             WHERE aa."employeeId" = ar."employeeId"
               AND aa.date = $1::date
               AND aa."alertType" = 'EARLY_LEAVE'
           )`,
        dateStr,
      )) as Array<{ recordId: string; employeeId: string; earlyLeaveMinutes: number; userId: string | null }>;

      for (const r of earlyRecords) {
        try {
          await this.prisma.$queryRawUnsafe(
            `INSERT INTO attendance.attendance_alerts
               (id, "employeeId", date, "alertType", "attendanceRecordId", severity,
                message, "messageAr", status, "isAutoGenerated", "createdAt", "updatedAt")
             VALUES
               (gen_random_uuid(), $1, $2::date, 'EARLY_LEAVE', $3,
                CASE WHEN $4::int >= 30 THEN 'HIGH' ELSE 'MEDIUM' END,
                $5, $6, 'OPEN', true, NOW(), NOW())`,
            r.employeeId, dateStr, r.recordId, r.earlyLeaveMinutes,
            `Employee left early by ${r.earlyLeaveMinutes} minutes on ${dateStr}`,
            `الموظف غادر مبكراً بمقدار ${r.earlyLeaveMinutes} دقيقة يوم ${dateStr}`,
          );

          if (r.userId) {
            await this.prisma.$queryRawUnsafe(
              `INSERT INTO users.notifications
                 (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", "isRead", "data", "createdAt")
               VALUES
                 (gen_random_uuid(), $1, 'ATTENDANCE_ALERT',
                  'تنبيه خروج مبكر', 'Early Leave Alert', $2, $3, false, $4::jsonb, NOW())`,
              r.userId,
              `غادرت مبكراً ${r.earlyLeaveMinutes} دقيقة يوم ${dateStr} — يمكنك تقديم تبرير خلال 7 أيام`,
              `You left ${r.earlyLeaveMinutes} minutes early on ${dateStr} — you can submit a justification within 7 days`,
              JSON.stringify({ alertType: 'EARLY_LEAVE', attendanceRecordId: r.recordId, date: dateStr }),
            );
          }
        } catch (err) {
          this.logger.error(`createEarlyLeaveAlerts failed for ${r.employeeId} on ${dateStr}: ${(err as any)?.message}`);
        }
      }

      if (earlyRecords.length > 0) {
        this.logger.log(`createEarlyLeaveAlerts: ${earlyRecords.length} EARLY_LEAVE alert(s) created for ${dateStr}`);
      }
    } catch (err) {
      this.logger.error(`createEarlyLeaveAlerts failed for ${dateStr}: ${(err as any)?.message}`);
    }
  }

  private async createMissingClockInAlerts(dateStr: string): Promise<void> {
    try {
      const records = (await this.prisma.$queryRawUnsafe(
        `SELECT ar.id AS "recordId", ar."employeeId", e."userId"
         FROM attendance.attendance_records ar
         JOIN users.employees e ON e.id = ar."employeeId"
         WHERE ar.date = $1::date
           AND ar."clockInTime" IS NULL
           AND ar."clockOutTime" IS NOT NULL
           AND ar.status NOT IN ('ON_LEAVE', 'ON_MISSION', 'REMOTE_WORK', 'HOLIDAY', 'WEEKEND', 'PARTIAL_LEAVE', 'ABSENT')
           AND e."deletedAt" IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM attendance.attendance_alerts aa
             WHERE aa."employeeId" = ar."employeeId"
               AND aa.date = $1::date
               AND aa."alertType" = 'MISSING_CLOCK_IN'
           )`,
        dateStr,
      )) as Array<{ recordId: string; employeeId: string; userId: string | null }>;

      for (const r of records) {
        try {
          await this.prisma.$queryRawUnsafe(
            `INSERT INTO attendance.attendance_alerts
               (id, "employeeId", date, "alertType", "attendanceRecordId", severity,
                message, "messageAr", status, "isAutoGenerated", "createdAt", "updatedAt")
             VALUES
               (gen_random_uuid(), $1, $2::date, 'MISSING_CLOCK_IN', $3, 'MEDIUM', $4, $5,
                'OPEN', true, NOW(), NOW())`,
            r.employeeId, dateStr, r.recordId,
            `Employee did not clock in on ${dateStr}`,
            `الموظف لم يسجل دخولاً يوم ${dateStr}`,
          );

          if (r.userId) {
            await this.prisma.$queryRawUnsafe(
              `INSERT INTO users.notifications
                 (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", "isRead", "data", "createdAt")
               VALUES
                 (gen_random_uuid(), $1, 'ATTENDANCE_ALERT',
                  'تنبيه: نسيت تسجيل الدخول', 'Reminder: Missing Clock-In',
                  $2, $3, false, $4::jsonb, NOW())`,
              r.userId,
              `لم يتم تسجيل دخولك يوم ${dateStr} — يمكنك تقديم تبرير إذا كان هناك سبب.`,
              `You did not clock in on ${dateStr}. Please submit a justification if needed.`,
              JSON.stringify({ alertType: 'MISSING_CLOCK_IN', attendanceRecordId: r.recordId, date: dateStr }),
            );
          }
        } catch (err) {
          this.logger.error(`createMissingClockInAlerts failed for ${r.employeeId} on ${dateStr}: ${(err as any)?.message}`);
        }
      }

      if (records.length > 0) {
        this.logger.log(`createMissingClockInAlerts: ${records.length} MISSING_CLOCK_IN alert(s) created for ${dateStr}`);
      }
    } catch (err) {
      this.logger.error(`createMissingClockInAlerts failed for ${dateStr}: ${(err as any)?.message}`);
    }
  }

  // C.2: Returns holiday info if the given date is a holiday (exact date or recurring by month/day)
  private async getHolidayForDate(dateStr: string): Promise<{ nameAr: string } | null> {
    try {
      const date = new Date(dateStr + 'T00:00:00Z');
      const month = date.getUTCMonth() + 1;
      const day = date.getUTCDate();

      const rows = await this.prisma.$queryRawUnsafe(
        `SELECT "nameAr" FROM leaves.holidays
         WHERE $1::date BETWEEN date::date AND COALESCE("endDate"::date, date::date)
            OR ("isRecurring" = true
                AND EXTRACT(MONTH FROM date) = $2
                AND EXTRACT(DAY FROM date) = $3)
         LIMIT 1`,
        dateStr, month, day,
      );
      return (rows as any[])[0] || null;
    } catch {
      return null;
    }
  }

  // C.2: Upsert HOLIDAY record — does not override existing clock-in records
  private async upsertHolidayRecord(employeeId: string, dateStr: string, holidayName: string) {
    try {
      await this.prisma.$queryRawUnsafe(
        `INSERT INTO attendance.attendance_records
           (id, "employeeId", date, status, source, "isManualEntry",
            "lateMinutes", "earlyLeaveMinutes", "deductionApplied",
            "salaryLinked", notes, "createdAt", "updatedAt")
         VALUES
           (gen_random_uuid(), $1, $2::date, 'HOLIDAY', 'SYSTEM', false,
            0, 0, false, true, $3, NOW(), NOW())
         ON CONFLICT ("employeeId", date) DO UPDATE SET
           status = CASE
             WHEN attendance_records."clockInTime" IS NOT NULL
                  THEN attendance_records.status
             ELSE 'HOLIDAY'
           END,
           notes = COALESCE(attendance_records.notes, EXCLUDED.notes),
           "updatedAt" = NOW()`,
        employeeId, dateStr, `عطلة رسمية: ${holidayName}`,
      );
    } catch (err) {
      this.logger.error(`Failed to upsert HOLIDAY record for ${employeeId} on ${dateStr}: ${(err as any)?.message}`);
    }
  }

  // C.3: Query active employees with no active schedule and notify HR
  private async checkAndNotifyOrphans(dateStr: string): Promise<number> {
    try {
      const orphans = (await this.prisma.$queryRawUnsafe(
        `SELECT e.id, e."firstNameAr", e."lastNameAr", e."employeeNumber"
         FROM users.employees e
         WHERE e."employmentStatus" = 'ACTIVE'
           AND e."deletedAt" IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM attendance.employee_schedules es
             WHERE es."employeeId" = e.id
               AND (es."isActive" = true OR (es."isActive" = false AND es."effectiveTo" IS NOT NULL))
               AND $1::date BETWEEN es."effectiveFrom"::date
                   AND COALESCE(es."effectiveTo"::date, '9999-12-31'::date)
           )`,
        dateStr,
      )) as Array<{ id: string; firstNameAr: string; lastNameAr: string; employeeNumber: string }>;

      if (orphans.length === 0) return 0;

      await this.notifyHRAboutOrphans(orphans, dateStr);
      return orphans.length;
    } catch (err) {
      this.logger.error(`Orphan check failed for ${dateStr}: ${(err as any)?.message}`);
      return 0;
    }
  }

  private async notifyHRAboutOrphans(
    orphans: Array<{ id: string; firstNameAr: string; lastNameAr: string; employeeNumber: string }>,
    dateStr: string,
  ) {
    try {
      const hrUsers = (await this.prisma.$queryRawUnsafe(
        `SELECT DISTINCT u.id
         FROM users.users u
         INNER JOIN users.user_roles ur ON ur."userId" = u.id
         INNER JOIN users.roles r ON r.id = ur."roleId"
         WHERE r.name IN ('HR', 'HR_Specialist', 'super_admin')
           AND r."deletedAt" IS NULL
           AND u."deletedAt" IS NULL`,
      )) as Array<{ id: string }>;

      if (hrUsers.length === 0) return;

      const names = orphans.map(e => `${e.firstNameAr} ${e.lastNameAr} (${e.employeeNumber})`).join('، ');

      for (const hr of hrUsers) {
        await this.prisma.$queryRawUnsafe(
          `INSERT INTO users.notifications
             (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", "isRead", "createdAt")
           VALUES
             (gen_random_uuid(), $1, 'GENERAL',
              'موظفون بدون جدول دوام',
              'Employees Without Schedule',
              $2, $3,
              false, NOW())`,
          hr.id,
          `يوم ${dateStr}: ${orphans.length} موظف نشط بدون جدول دوام: ${names}`,
          `Date ${dateStr}: ${orphans.length} active employee(s) with no assigned schedule: ${names}`,
        );
      }
    } catch (err) {
      this.logger.error(`Failed to send orphan notifications: ${(err as any)?.message}`);
    }
  }

  /**
   * مَن له إجازةٌ سنويةٌ في هذا اليوم وافق عليها مديرُه المباشر ولم تُبَتَّ بعد.
   *
   * `PENDING_HR` تعني أن المديرَ وافق وأُحيلت إلى الموارد البشرية. وهي وحدَها —
   * `PENDING_MANAGER` لم يأذن فيها أحدٌ بعد، فيبقى صاحبُها مُلاحَقاً بالتنبيه كما
   * تنصّ السياسة.
   *
   * ومقصورةٌ على `ANNUAL` قصداً: السياسةُ نصُّها في السنوية، وتعميمُها على كلِّ
   * الأنواع توسيعٌ لم يُطلَب.
   */
  private async getManagerApprovedAnnualForDate(
    employeeIds: string[],
    dateStr: string,
  ): Promise<Set<string>> {
    if (employeeIds.length === 0) return new Set();
    try {
      const rows = (await this.prisma.$queryRawUnsafe(
        `SELECT DISTINCT lr."employeeId"
         FROM leaves.leave_requests lr
         JOIN leaves.leave_types lt ON lt.id = lr."leaveTypeId"
         WHERE lr."employeeId" = ANY($1::text[])
           AND lr."startDate"::date <= $2::date
           AND lr."endDate"::date   >= $2::date
           AND lr."deletedAt" IS NULL
           AND lt.code = 'ANNUAL'
           AND lr.status = 'PENDING_HR'`,
        employeeIds,
        dateStr,
      )) as Array<{ employeeId: string }>;
      return new Set(rows.map((r) => r.employeeId));
    } catch (err) {
      // الفشلُ يعني «لا أحد» ⇒ تُرسَل التنبيهاتُ كما كانت، وهو الجانبُ الآمن
      this.logger.error(`getManagerApprovedAnnualForDate failed: ${(err as any)?.message}`);
      return new Set();
    }
  }

  private async getApprovedLeavesForDate(
    employeeIds: string[],
    dateStr: string,
  ): Promise<Array<{
    employeeId: string;
    isHourlyLeave: boolean;
    startTime: string | null;
    endTime: string | null;
    durationHours: number | null;
  }>> {
    if (employeeIds.length === 0) return [];
    try {
      return (await this.prisma.$queryRawUnsafe(
        `SELECT "employeeId", "isHourlyLeave", "startTime", "endTime", "durationHours"
         FROM leaves.leave_requests
         WHERE "employeeId" = ANY($1::text[])
           AND "startDate"::date <= $2::date
           AND "endDate"::date >= $2::date
           AND status = 'APPROVED'
           AND "deletedAt" IS NULL
         ORDER BY "createdAt" DESC`,
        employeeIds,
        dateStr,
      )) as Array<{
        employeeId: string;
        isHourlyLeave: boolean;
        startTime: string | null;
        endTime: string | null;
        durationHours: number | null;
      }>;
    } catch (err) {
      this.logger.error(`Failed to fetch approved leaves: ${(err as any)?.message}`);
      return [];
    }
  }

  // موظفون بطلب عمل عن بُعد معتمد يغطي هذا اليوم — يوم عمل فعلي، لا غياب
  private async getApprovedRemoteWorkForDate(
    employeeIds: string[],
    dateStr: string,
  ): Promise<Array<{ employeeId: string }>> {
    if (employeeIds.length === 0) return [];
    try {
      const rows = (await this.prisma.$queryRawUnsafe(
        `SELECT DISTINCT COALESCE(r.details->>'targetEmployeeId', r."employeeId") AS "employeeId"
         FROM requests.requests r
         WHERE r.type = 'REMOTE_WORK'
           AND r.status = 'APPROVED'
           AND r."deletedAt" IS NULL
           AND (r."employeeId" = ANY($1::text[]) OR (r.details->>'targetEmployeeId') = ANY($1::text[]))
           AND (r.details->>'startDate')::date <= $2::date
           AND (r.details->>'endDate')::date >= $2::date`,
        employeeIds,
        dateStr,
      )) as Array<{ employeeId: string }>;
      return rows;
    } catch (err) {
      this.logger.error(`Failed to fetch approved remote work: ${(err as any)?.message}`);
      return [];
    }
  }

  // بعكس المهمة، يُطبَّق أيضاً على سجل غياب قائم بلا بصمة: الموافقة على العمل عن بُعد
  // تأتي عادةً بعد الإغلاق اليومي، فلو اشترطنا غياب السجل لبقي الموظف غائباً رغم الموافقة.
  private async upsertRemoteWorkRecord(employeeId: string, dateStr: string) {
    try {
      await this.prisma.$queryRawUnsafe(
        `INSERT INTO attendance.attendance_records
           (id, "employeeId", date, status, source, "isManualEntry",
            "lateMinutes", "earlyLeaveMinutes", "deductionApplied",
            "salaryLinked", "createdAt", "updatedAt")
         VALUES
           (gen_random_uuid(), $1, $2::date, 'REMOTE_WORK', 'SYSTEM', false,
            0, 0, false, false, NOW(), NOW())
         ON CONFLICT ("employeeId", date) DO UPDATE SET
           status = CASE
             WHEN attendance_records."clockInTime" IS NOT NULL THEN attendance_records.status
             ELSE 'REMOTE_WORK'
           END,
           "lateMinutes" = CASE WHEN attendance_records."clockInTime" IS NOT NULL THEN attendance_records."lateMinutes" ELSE 0 END,
           "earlyLeaveMinutes" = CASE WHEN attendance_records."clockInTime" IS NOT NULL THEN attendance_records."earlyLeaveMinutes" ELSE 0 END,
           "updatedAt" = NOW()`,
        employeeId, dateStr,
      );

      await this.auditLog(null, employeeId, dateStr, 'REMOTE_WORK_APPLIED', 'DAILY_CLOSURE',
        'طلب عمل عن بُعد معتمد تم تطبيقه تلقائياً');
    } catch (err) {
      this.logger.error(`Failed to upsert remote-work record for ${employeeId} on ${dateStr}: ${(err as any)?.message}`);
    }
  }

  // يوم عمل عن بُعد أو مهمة معتمدة بلا بصمة: أي تنبيه «لا بصمة / غياب» أُنشئ قبل ورود
  // الموافقة يصير كاذباً ويطالب الموظف بتبرير يوم موافَق عليه أصلاً. الموافقة تأتي عادةً
  // بعد الإغلاق اليومي، فالامتناع عن إنشاء تنبيه جديد وحده لا يكفي — لا بد من إقفال القديم.
  //
  // إقفال فقط: تتغيّر الحالة إلى RESOLVED مع سبب مكتوب، ولا يُحذف أي سطر. ومحصور
  // بالتنبيهات المفتوحة وبأنواع غياب البصمة دون LATE/EARLY_LEAVE — فيوم فيه بصمة لا يُمسّ.
  private async resolveStaleNoStampAlerts(employeeId: string, dateStr: string, reasonAr: string): Promise<void> {
    try {
      const closed = await this.prisma.$executeRawUnsafe(
        `UPDATE attendance.attendance_alerts
         SET status = 'RESOLVED',
             "resolvedAt" = NOW(),
             "resolutionNotes" = $3,
             "updatedAt" = NOW()
         WHERE "employeeId" = $1
           AND date = $2::date
           AND status = 'OPEN'
           AND "alertType" IN ('ANOMALY_NO_STAMP', 'ABSENT', 'MISSING_CLOCK_IN', 'MISSING_CLOCK_OUT')`,
        employeeId, dateStr, reasonAr,
      );
      if (closed > 0) {
        this.logger.log(`Closed ${closed} stale no-stamp alert(s) for ${employeeId} on ${dateStr}: ${reasonAr}`);
      }
    } catch (err) {
      this.logger.error(`Failed to close stale alerts for ${employeeId} on ${dateStr}: ${(err as any)?.message}`);
    }
  }

  // يراجع آخر أيام مضت عن أيام عُلِّمت غياباً ثم صدرت عليها موافقة عمل عن بُعد لاحقاً.
  //
  // حدود صارمة مقصودة: يعمل فقط على **سجل قائم** حالته ABSENT وبلا بصمة دخول —
  // فلا يُنشئ سجلاً جديداً ليوم لا سجل له (عطلة/يوم غير دوام)، ولا يلمس يوماً فيه
  // بصمة، ولا يغيّر أي حالة أخرى. المهمات خارج نطاقه عمداً لأن قاعدتها الحالية
  // (تُطبَّق فقط عند غياب السجل) سلوك قائم لم يُطلب تغييره.
  private async reconcileRecentApprovedRemoteWork(days = 14): Promise<void> {
    let candidates: Array<{ employeeId: string; date: string }> = [];
    try {
      candidates = (await this.prisma.$queryRawUnsafe(
        `SELECT DISTINCT ar."employeeId", to_char(ar.date, 'YYYY-MM-DD') AS date
         FROM attendance.attendance_records ar
         JOIN requests.requests r
           ON r.type = 'REMOTE_WORK'
          AND r.status = 'APPROVED'
          AND r."deletedAt" IS NULL
          AND COALESCE(r.details->>'targetEmployeeId', r."employeeId") = ar."employeeId"
          AND r.details->>'startDate' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'
          AND r.details->>'endDate' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'
          AND (r.details->>'startDate')::date <= ar.date
          AND (r.details->>'endDate')::date >= ar.date
         WHERE ar.date >= (CURRENT_DATE - $1::int)
           AND ar.status = 'ABSENT'
           AND ar."clockInTime" IS NULL`,
        days,
      )) as Array<{ employeeId: string; date: string }>;
    } catch (err) {
      this.logger.error(`reconcileRecentApprovedRemoteWork query failed: ${(err as any)?.message}`);
      return;
    }

    if (candidates.length === 0) return;
    this.logger.log(`Reconciling ${candidates.length} absent day(s) now covered by an approved remote-work request`);

    for (const c of candidates) {
      await this.upsertRemoteWorkRecord(c.employeeId, c.date);
      await this.resolveStaleNoStampAlerts(c.employeeId, c.date, 'عمل عن بُعد معتمد — لا بصمة مطلوبة');
    }
  }

  // موظفون بمهمة عمل معتمدة (requests.requests) تغطي هذا اليوم — لا يُعلَّمون غائبين
  private async getApprovedMissionsForDate(
    employeeIds: string[],
    dateStr: string,
  ): Promise<Array<{ employeeId: string }>> {
    if (employeeIds.length === 0) return [];
    try {
      const rows = (await this.prisma.$queryRawUnsafe(
        `SELECT DISTINCT COALESCE(r.details->>'targetEmployeeId', r."employeeId") AS "employeeId"
         FROM requests.requests r
         WHERE r.type = 'BUSINESS_MISSION'
           AND r.status = 'APPROVED'
           AND r."deletedAt" IS NULL
           AND (r."employeeId" = ANY($1::text[]) OR (r.details->>'targetEmployeeId') = ANY($1::text[]))
           AND (r.details->>'startDate')::date <= $2::date
           AND (r.details->>'endDate')::date >= $2::date`,
        employeeIds,
        dateStr,
      )) as Array<{ employeeId: string }>;
      return rows;
    } catch (err) {
      this.logger.error(`Failed to fetch approved missions: ${(err as any)?.message}`);
      return [];
    }
  }

  private async upsertMissionRecord(employeeId: string, dateStr: string) {
    try {
      await this.prisma.$queryRawUnsafe(
        `INSERT INTO attendance.attendance_records
           (id, "employeeId", date, status, source, "isManualEntry",
            "lateMinutes", "earlyLeaveMinutes", "deductionApplied",
            "salaryLinked", "createdAt", "updatedAt")
         VALUES
           (gen_random_uuid(), $1, $2::date, 'ON_MISSION', 'SYSTEM', false,
            0, 0, false, false, NOW(), NOW())
         ON CONFLICT ("employeeId", date) DO UPDATE SET
           status = CASE
             WHEN attendance_records."clockInTime" IS NOT NULL THEN attendance_records.status
             ELSE 'ON_MISSION'
           END,
           "updatedAt" = NOW()`,
        employeeId, dateStr,
      );

      await this.auditLog(null, employeeId, dateStr, 'MISSION_APPLIED', 'DAILY_CLOSURE',
        'سجل مهمة عمل معتمدة تم تطبيقه تلقائياً');
    } catch (err) {
      this.logger.error(`Failed to upsert mission record for ${employeeId} on ${dateStr}: ${(err as any)?.message}`);
    }
  }

  private async upsertLeaveRecord(
    employeeId: string,
    dateStr: string,
    leave: { isHourlyLeave: boolean; startTime: string | null; endTime: string | null; durationHours: number | null },
  ) {
    try {
      const status = leave.isHourlyLeave ? 'PARTIAL_LEAVE' : 'ON_LEAVE';
      const hourlyLeaveMinutes = leave.durationHours ? Math.floor(leave.durationHours * 60) : 0;
      // وقت الإجازة مكتوب بتوقيتنا (+03:00). بدون الإزاحة كان السيرفر (UTC) يخزّنه متأخراً
      // 3 ساعات، فتتقاطع إجازة 09:00–11:00 مع عمل 12:00–14:00 وتُطرح من صافي العمل.
      const leaveStartTs = leave.startTime ? new Date(`${dateStr}T${leave.startTime}:00+03:00`) : null;
      const leaveEndTs = leave.endTime ? new Date(`${dateStr}T${leave.endTime}:00+03:00`) : null;

      await this.prisma.$queryRawUnsafe(
        `INSERT INTO attendance.attendance_records
           (id, "employeeId", date, status, source, "isManualEntry",
            "lateMinutes", "earlyLeaveMinutes", "deductionApplied",
            "hourlyLeaveMinutes", "leaveStartTime", "leaveEndTime",
            "salaryLinked", "createdAt", "updatedAt")
         VALUES
           (gen_random_uuid(), $1, $2::date, $3, 'SYSTEM', false,
            0, 0, false, $4, $5, $6, false, NOW(), NOW())
         ON CONFLICT ("employeeId", date) DO UPDATE SET
           status = CASE
             WHEN attendance_records."clockInTime" IS NOT NULL THEN 'PARTIAL_LEAVE'
             ELSE EXCLUDED.status
           END,
           "leaveStartTime"      = EXCLUDED."leaveStartTime",
           "leaveEndTime"        = EXCLUDED."leaveEndTime",
           "hourlyLeaveMinutes"  = EXCLUDED."hourlyLeaveMinutes",
           "updatedAt"           = NOW()`,
        employeeId, dateStr, status, hourlyLeaveMinutes, leaveStartTs, leaveEndTs,
      );

      await this.auditLog(null, employeeId, dateStr, 'LEAVE_APPLIED', 'DAILY_CLOSURE',
        `سجل إجازة ${leave.isHourlyLeave ? 'ساعية' : 'كاملة'} تم تطبيقه تلقائياً`);
    } catch (err) {
      this.logger.error(`Failed to upsert leave record for ${employeeId} on ${dateStr}: ${(err as any)?.message}`);
    }
  }

  private async createAbsentRecord(employeeId: string, dateStr: string, salaryLinked = true, skipAlert = false) {
    try {
      await this.prisma.$queryRawUnsafe(
        `INSERT INTO attendance.attendance_records
           (id, "employeeId", date, status, source,
            "isManualEntry", "lateMinutes", "earlyLeaveMinutes", "deductionApplied",
            "createdAt", "updatedAt")
         VALUES
           (gen_random_uuid(), $1, $2::date, 'ABSENT', 'SYSTEM',
            false, 0, 0, false, NOW(), NOW())
         ON CONFLICT ("employeeId", date) DO NOTHING`,
        employeeId, dateStr,
      );

      // Only create alert if attendance is linked to salary and device was not offline
      if (salaryLinked && !skipAlert) {
        await this.prisma.$queryRawUnsafe(
          `INSERT INTO attendance.attendance_alerts
             (id, "employeeId", date, "alertType", severity, message, "messageAr",
              status, "isAutoGenerated", "createdAt", "updatedAt")
           VALUES
             (gen_random_uuid(), $1, $2::date, 'ABSENT', 'HIGH', $3, $4,
              'OPEN', true, NOW(), NOW())
           ON CONFLICT DO NOTHING`,
          employeeId, dateStr,
          `Employee was absent on ${dateStr}`,
          `الموظف غائب يوم ${dateStr}`,
        );

        // إشعار للموظف نفسه
        const empRows = (await this.prisma.$queryRawUnsafe(
          `SELECT "userId" FROM users.employees WHERE id = $1 AND "userId" IS NOT NULL AND "deletedAt" IS NULL LIMIT 1`,
          employeeId,
        )) as Array<{ userId: string }>;

        if (empRows[0]?.userId) {
          await this.prisma.$queryRawUnsafe(
            `INSERT INTO users.notifications
               (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", "isRead", "data", "createdAt")
             VALUES
               (gen_random_uuid(), $1, 'ATTENDANCE_ALERT',
                'تنبيه غياب', 'Absence Alert', $2, $3, false, $4::jsonb, NOW())`,
            empRows[0].userId,
            `تم تسجيلك غائباً يوم ${dateStr} — يمكنك تقديم تبرير خلال 7 أيام`,
            `You were marked absent on ${dateStr} — you can submit a justification within 7 days`,
            JSON.stringify({ alertType: 'ABSENT', date: dateStr }),
          ).catch(() => {});
        }
      }

      await this.auditLog(null, employeeId, dateStr, 'ABSENT_CREATED', 'DAILY_CLOSURE',
        `تم إنشاء سجل غياب تلقائي ليوم ${dateStr}`);
    } catch (err) {
      this.logger.error(`Failed to create ABSENT for ${employeeId} on ${dateStr}: ${(err as any)?.message}`);
    }
  }

  private async createMissingClockOutAlert(employeeId: string, dateStr: string, salaryLinked = true, skipAlert = false) {
    if (!salaryLinked || skipAlert) return; // exempt employees and device-offline cases don't get alerts

    try {
      const existing = (await this.prisma.$queryRawUnsafe(
        `SELECT id FROM attendance.attendance_alerts
         WHERE "employeeId" = $1 AND date = $2::date AND "alertType" = 'MISSING_CLOCK_OUT'
         LIMIT 1`,
        employeeId, dateStr,
      )) as Array<{ id: string }>;

      if (existing.length > 0) return;

      const recRows = (await this.prisma.$queryRawUnsafe(
        `SELECT id FROM attendance.attendance_records WHERE "employeeId" = $1 AND date = $2::date LIMIT 1`,
        employeeId, dateStr,
      )) as Array<{ id: string }>;
      const attendanceRecordId = recRows[0]?.id ?? null;

      await this.prisma.$queryRawUnsafe(
        `INSERT INTO attendance.attendance_alerts
           (id, "employeeId", date, "alertType", "attendanceRecordId", severity, message, "messageAr",
            status, "isAutoGenerated", "createdAt", "updatedAt")
         VALUES
           (gen_random_uuid(), $1, $2::date, 'MISSING_CLOCK_OUT', $3, 'MEDIUM', $4, $5,
            'OPEN', true, NOW(), NOW())`,
        employeeId, dateStr, attendanceRecordId,
        `Employee did not clock out on ${dateStr}`,
        `الموظف لم يسجل خروجاً يوم ${dateStr}`,
      );

      // إشعار للموظف نفسه
      const empRows = (await this.prisma.$queryRawUnsafe(
        `SELECT "userId" FROM users.employees WHERE id = $1 AND "userId" IS NOT NULL AND "deletedAt" IS NULL LIMIT 1`,
        employeeId,
      )) as Array<{ userId: string }>;

      if (empRows[0]?.userId) {
        await this.prisma.$queryRawUnsafe(
          `INSERT INTO users.notifications
             (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", "isRead", "data", "createdAt")
           VALUES
             (gen_random_uuid(), $1, 'ATTENDANCE_ALERT',
              'تذكير: نسيت تسجيل الخروج', 'Reminder: Missing Clock-Out',
              $2, $3, false, $4::jsonb, NOW())`,
          empRows[0].userId,
          `لم يتم تسجيل خروجك يوم ${dateStr} — يرجى مراجعة قسم الموارد البشرية إذا كان هناك سبب.`,
          `You did not clock out on ${dateStr}. Please contact HR if needed.`,
          JSON.stringify({ alertType: 'MISSING_CLOCK_OUT', attendanceRecordId, date: dateStr }),
        );
      }

      await this.auditLog(null, employeeId, dateStr, 'MISSING_CLOCK_OUT_ALERT', 'DAILY_CLOSURE',
        `تم إنشاء تنبيه خروج مفقود ليوم ${dateStr}`);
    } catch (err) {
      this.logger.error(`Failed to create MISSING_CLOCK_OUT for ${employeeId} on ${dateStr}: ${(err as any)?.message}`);
    }
  }

  /**
   * بعد إغلاق اليوم: لكل موظف عنده تأخير و/أو انصراف مبكر غير معوَّض → اخصم من رصيد HOURLY_PAID
   * (التأخير والانصراف المبكر يشتركان بنفس الرصيد الشهري — التأخير يُستهلك أولاً، ثم الانصراف المبكر بالباقي)
   * إذا تجاوز الرصيد → سجّل "tardinessPendingDeductionMinutes" / "earlyLeavePendingDeductionMinutes" للحسم من الراتب
   */
  private async processTardinessOffsets(dateStr: string): Promise<void> {
    try {
      const records = (await this.prisma.$queryRawUnsafe(
        `SELECT id, "employeeId", "lateMinutes", "lateCompensatedMinutes",
                "earlyLeaveMinutes", "earlyLeaveCompensatedMinutes"
         FROM attendance.attendance_records
         WHERE date = $1::date
           AND ("lateMinutes" > "lateCompensatedMinutes" OR "earlyLeaveMinutes" > "earlyLeaveCompensatedMinutes")
           AND status NOT IN ('ON_LEAVE', 'ON_MISSION', 'REMOTE_WORK', 'HOLIDAY', 'WEEKEND', 'PARTIAL_LEAVE', 'ABSENT')
           ${DailyClosureService.halfDayGuard('attendance_records')}`,
        dateStr,
      )) as Array<{
        id: string; employeeId: string;
        lateMinutes: number; lateCompensatedMinutes: number;
        earlyLeaveMinutes: number; earlyLeaveCompensatedMinutes: number;
      }>;

      if (records.length === 0) return;

      const hourlyTypes = (await this.prisma.$queryRawUnsafe(
        `SELECT id, "maxHoursPerMonth" FROM leaves.leave_types
         WHERE code = 'HOURLY' AND "isActive" = true LIMIT 1`,
      )) as Array<{ id: string; maxHoursPerMonth: number }>;

      if (!hourlyTypes[0]) {
        this.logger.warn('processTardinessOffsets: HOURLY leave type not found — skipping');
        return;
      }

      const leaveTypeId = hourlyTypes[0].id;
      const maxMonthlyMinutes = (hourlyTypes[0].maxHoursPerMonth ?? 2) * 60;
      const year = new Date(dateStr).getFullYear();

      const monthStart = new Date(dateStr);
      monthStart.setUTCDate(1);
      monthStart.setUTCHours(0, 0, 0, 0);

      for (const record of records) {
        try {
          const uncompensatedLate = Math.max(0, record.lateMinutes - record.lateCompensatedMinutes);
          const uncompensatedEarly = Math.max(0, record.earlyLeaveMinutes - record.earlyLeaveCompensatedMinutes);
          const totalUncompensated = uncompensatedLate + uncompensatedEarly;
          if (totalUncompensated <= 0) continue;

          // إذا كان للسجل تبرير HR_APPROVED، تُطرح دقائقه قبل استهلاك الرصيد
          // هذا يمنع إنشاء TARDINESS_AUTO لتأخير تمت الموافقة على تبريره
          const justifRows = (await this.prisma.$queryRawUnsafe(
            `SELECT COALESCE(SUM(CASE WHEN "deductionMinutes" IS NULL THEN $2::int ELSE "deductionMinutes" END), 0)::int AS justified_minutes
             FROM attendance.attendance_justifications
             WHERE "attendanceRecordId" = $1 AND status = 'HR_APPROVED'`,
            record.id, record.lateMinutes,
          )) as Array<{ justified_minutes: number }>;
          const justifiedByApproval = Math.min(justifRows[0]?.justified_minutes ?? 0, uncompensatedLate);
          const effectiveLate = Math.max(0, uncompensatedLate - justifiedByApproval);
          const effectiveTotalUncompensated = effectiveLate + uncompensatedEarly;
          if (effectiveTotalUncompensated <= 0) continue;

          const usedRows = (await this.prisma.$queryRawUnsafe(
            `SELECT COALESCE(SUM("durationHours" * 60), 0)::int AS used
             FROM leaves.leave_requests
             WHERE "employeeId" = $1
               AND "isHourlyLeave" = true
               AND status = 'APPROVED'
               AND "startDate" >= $2
               AND "startDate" <= $4::date
               AND "leaveTypeId" = $3
               AND "deletedAt" IS NULL`,
            record.employeeId, monthStart, leaveTypeId, dateStr,
          )) as Array<{ used: number }>;

          const usedMinutes = usedRows[0]?.used ?? 0;
          const remainingBalance = Math.max(0, maxMonthlyMinutes - usedMinutes);

          // قرارُ الإدارة 2026-12-07: الرصيدُ الشهريُّ لا يَستر إلا **أول ربع ساعةٍ من
          // تأخير كلِّ يوم**، ولا يَستر الانصرافَ المبكر إطلاقاً.
          //
          // فما زاد عن الربع ساعة، وكلُّ الانصراف المبكر، يصير تنبيهاً يُبرِّره صاحبُه؛
          // فإن لم يُبرَّر أو رُفض تبريرُه حُسِم من الراتب دقيقةً بدقيقة.
          //
          // ⚠️ السقفُ نفسُه مكتوبٌ مرّتين: هنا، وفي `payroll.service.ts` حيث يُعاد
          // حسابُ الرصيد آخرَ الشهر من سجلات الحضور. وتغييرُ أحدِهما دون الآخر يَجعل
          // الشاشةَ تقول رقماً والكشفَ يقول غيرَه — فليُغيَّرا معاً دائماً.
          const poolEligibleLate = Math.min(effectiveLate, DailyClosureService.DAILY_LATE_POOL_CAP);
          const toConsume = Math.min(poolEligibleLate, remainingBalance);
          const consumedLate = toConsume;
          const consumedEarly = 0;

          if (toConsume > 0) {
            const durationHours = toConsume / 60;

            if (consumedLate > 0) {
              await this.prisma.$queryRawUnsafe(
                `INSERT INTO leaves.leave_requests
                   (id, "employeeId", "leaveTypeId", "startDate", "endDate", "totalDays",
                    "isHourlyLeave", "durationHours", status, reason, source, "isAutoGenerated",
                    "createdAt", "updatedAt")
                 VALUES
                   (gen_random_uuid(), $1, $2, $3::date, $3::date, 0,
                    true, $4, 'APPROVED', $5, 'TARDINESS_AUTO', true, NOW(), NOW())`,
                record.employeeId, leaveTypeId, dateStr, consumedLate / 60,
                `تعويض تأخير ${consumedLate} دقيقة بتاريخ ${dateStr}`,
              );
            }

            // لم يَعُد يُنشَأ سطرُ `EARLY_LEAVE_AUTO`: الانصرافُ المبكر لا يَأكل من
            // الرصيد بعد قرار 2026-12-07، فكلُّ دقائقه تَذهب إلى المعلَّق للحسم.
            // والسطورُ القديمةُ من هذا المصدر تبقى كما هي — لا يُمَسُّ ماضٍ.

            await this.prisma.$queryRawUnsafe(
              `UPDATE leaves.leave_balances
               SET "usedHours" = "usedHours" + $1, "updatedAt" = NOW()
               WHERE "employeeId" = $2 AND "leaveTypeId" = $3 AND year = $4`,
              durationHours, record.employeeId, leaveTypeId, year,
            );

            await this.sendTardinessNotification(record.employeeId, 'TARDINESS_BALANCE_USED',
              `خُصم ${toConsume} دقيقة من رصيد إجازتك الساعية بسبب تأخير اليوم`,
              `Deducted ${toConsume} min from your hourly leave balance for today's tardiness`,
            );

            const newRemaining = remainingBalance - toConsume;
            if (newRemaining === 0) {
              await this.sendTardinessNotification(record.employeeId, 'TARDINESS_BALANCE_DEPLETED',
                'استنفدت رصيدك الشهري — أي تأخير قادم سيُحسم من راتبك',
                'Monthly balance depleted — future tardiness will be deducted from salary',
              );
              await this.notifyManager(record.employeeId, 'TARDINESS_BALANCE_DEPLETED',
                'استنفاد رصيد الإجازة الساعية',
                'Hourly Leave Balance Depleted',
              );
            } else if (newRemaining <= 30) {
              await this.sendTardinessNotification(record.employeeId, 'TARDINESS_BALANCE_LOW',
                `رصيدك الشهري قارب على النفاد (${newRemaining} دقيقة متبقية)`,
                `Your monthly balance is low (${newRemaining} min remaining)`,
              );
              await this.notifyManager(record.employeeId, 'TARDINESS_BALANCE_LOW',
                'رصيد الإجازة الساعية منخفض',
                'Hourly Leave Balance Low',
              );
            }
          }

          // لقطةُ ما ستره الرصيدُ تُكتَب دائماً، ولو كانت صفراً — وكانت تُكتَب فقط
          // حين يُستهلَك منه شيء. فسجلٌّ عولِج بالقاعدة القديمة ثم أُعيدت معالجتُه
          // كان يَبقى حاملاً رقمَ انصرافٍ مبكرٍ «مستور» لم تَعُد القاعدةُ تُنتِجه.
          await this.prisma.$queryRawUnsafe(
            `UPDATE attendance.attendance_records
             SET "tardinessOffsetMinutes" = $1, "earlyLeaveOffsetMinutes" = $2, "updatedAt" = NOW()
             WHERE id = $3`,
            consumedLate, consumedEarly, record.id,
          );

          const pendingLateDeduction = effectiveLate - consumedLate;
          const pendingEarlyDeduction = uncompensatedEarly - consumedEarly;
          // وكذلك المعلَّقُ للحسم يُكتَب دائماً — فيومٌ صار مستوراً بعد أن كان
          // معلَّقاً يَلزم أن يَسقط رقمُه، لا أن يَبقى فيُحسَم بلا سبب
          await this.prisma.$queryRawUnsafe(
            `UPDATE attendance.attendance_records
             SET "tardinessPendingDeductionMinutes" = $1, "earlyLeavePendingDeductionMinutes" = $2, "updatedAt" = NOW()
             WHERE id = $3`,
            pendingLateDeduction, pendingEarlyDeduction, record.id,
          );

          if (pendingLateDeduction > 0 || pendingEarlyDeduction > 0) {
            const pendingTotal = pendingLateDeduction + pendingEarlyDeduction;
            await this.sendTardinessNotification(record.employeeId, 'TARDINESS_DEDUCTION_PENDING',
              `سيُحسم ${pendingTotal} دقيقة من راتبك نهاية الشهر`,
              `${pendingTotal} min will be deducted from your salary at month-end`,
            );
          }
        } catch (err) {
          this.logger.error(
            `processTardinessOffsets failed for employee ${record.employeeId} on ${dateStr}: ${(err as any)?.message}`,
          );
        }
      }
    } catch (err) {
      this.logger.error(`processTardinessOffsets failed for ${dateStr}: ${(err as any)?.message}`);
    }
  }

  /**
   * سكريبت تعويضي (one-off): يعالج أيام شهر ماضٍ كانت أُقفلت قبل إضافة آلية "الرصيد المشترك"
   * بين التأخير والانصراف المبكر. يلمس فقط حقول الانصراف المبكر الجديدة (earlyLeaveOffsetMinutes /
   * earlyLeavePendingDeductionMinutes) ويُنشئ طلبات إجازة ساعية تعويضية من نوع EARLY_LEAVE_AUTO
   * عند توفر رصيد — لا يلمس أي حقل آخر (lateMinutes، status، clockIn/clockOut، إلخ) ولا يعيد حساب
   * أي شيء غير ذلك. لا يُعالج سجلات سبق ومرّت بهذا المنطق (earlyLeaveOffsetMinutes أو
   * earlyLeavePendingDeductionMinutes > 0) لتجنّب التكرار.
   */
  async backfillEarlyLeaveOffsets(year: number, month: number): Promise<{
    year: number; month: number; recordsProcessed: number;
    totalMinutesConsumed: number; totalMinutesPendingDeduction: number; errors: number;
  }> {
    this.assertLegacyMonth(year, month, 'معالجة الانصراف المبكر التعويضية');
    let recordsProcessed = 0;
    let totalMinutesConsumed = 0;
    let totalMinutesPendingDeduction = 0;
    let errors = 0;

    const monthStart = new Date(Date.UTC(year, month - 1, 1));
    const monthEnd = new Date(Date.UTC(year, month, 0)); // آخر يوم من الشهر
    const todayStr = new Date().toISOString().split('T')[0];

    const hourlyTypes = (await this.prisma.$queryRawUnsafe(
      `SELECT id, "maxHoursPerMonth" FROM leaves.leave_types
       WHERE code = 'HOURLY' AND "isActive" = true LIMIT 1`,
    )) as Array<{ id: string; maxHoursPerMonth: number }>;
    if (!hourlyTypes[0]) {
      this.logger.warn('backfillEarlyLeaveOffsets: HOURLY leave type not found — aborting');
      return { year, month, recordsProcessed: 0, totalMinutesConsumed: 0, totalMinutesPendingDeduction: 0, errors: 0 };
    }
    const leaveTypeId = hourlyTypes[0].id;
    const maxMonthlyMinutes = (hourlyTypes[0].maxHoursPerMonth ?? 2) * 60;

    const records = (await this.prisma.$queryRawUnsafe(
      `SELECT id, "employeeId", date, "earlyLeaveMinutes", "earlyLeaveCompensatedMinutes"
       FROM attendance.attendance_records
       WHERE date >= $1::date AND date <= $2::date
         AND "earlyLeaveMinutes" > "earlyLeaveCompensatedMinutes"
         AND "earlyLeaveOffsetMinutes" = 0
         AND "earlyLeavePendingDeductionMinutes" = 0
         AND status NOT IN ('ON_LEAVE', 'ON_MISSION', 'REMOTE_WORK', 'HOLIDAY', 'WEEKEND', 'PARTIAL_LEAVE', 'ABSENT')
         ${DailyClosureService.halfDayGuard('attendance_records')}
       ORDER BY "employeeId" ASC, date ASC`,
      monthStart, monthEnd,
    )) as Array<{ id: string; employeeId: string; date: Date; earlyLeaveMinutes: number; earlyLeaveCompensatedMinutes: number }>;

    for (const record of records) {
      const dateStr = record.date.toISOString().split('T')[0];
      if (dateStr > todayStr) continue; // أمان إضافي — لا نعالج أيام لم تأتِ بعد

      try {
        const uncompensatedEarly = Math.max(0, record.earlyLeaveMinutes - record.earlyLeaveCompensatedMinutes);
        if (uncompensatedEarly <= 0) continue;

        const usedRows = (await this.prisma.$queryRawUnsafe(
          `SELECT COALESCE(SUM("durationHours" * 60), 0)::int AS used
           FROM leaves.leave_requests
           WHERE "employeeId" = $1
             AND "isHourlyLeave" = true
             AND status = 'APPROVED'
             AND "startDate" >= $2
             AND "startDate" <= $4::date
             AND "leaveTypeId" = $3
             AND "deletedAt" IS NULL`,
          record.employeeId, monthStart, leaveTypeId, dateStr,
        )) as Array<{ used: number }>;
        const usedMinutes = usedRows[0]?.used ?? 0;
        const remainingBalance = Math.max(0, maxMonthlyMinutes - usedMinutes);
        const toConsume = Math.min(uncompensatedEarly, remainingBalance);

        if (toConsume > 0) {
          await this.prisma.$queryRawUnsafe(
            `INSERT INTO leaves.leave_requests
               (id, "employeeId", "leaveTypeId", "startDate", "endDate", "totalDays",
                "isHourlyLeave", "durationHours", status, reason, source, "isAutoGenerated",
                "createdAt", "updatedAt")
             VALUES
               (gen_random_uuid(), $1, $2, $3::date, $3::date, 0,
                true, $4, 'APPROVED', $5, 'EARLY_LEAVE_AUTO', true, NOW(), NOW())`,
            record.employeeId, leaveTypeId, dateStr, toConsume / 60,
            `تعويض انصراف مبكر ${toConsume} دقيقة بتاريخ ${dateStr} (معالجة تعويضية)`,
          );
          await this.prisma.$queryRawUnsafe(
            `UPDATE leaves.leave_balances
             SET "usedHours" = "usedHours" + $1, "updatedAt" = NOW()
             WHERE "employeeId" = $2 AND "leaveTypeId" = $3 AND year = $4`,
            toConsume / 60, record.employeeId, leaveTypeId, year,
          );
        }

        const pendingDeduction = uncompensatedEarly - toConsume;
        await this.prisma.$queryRawUnsafe(
          `UPDATE attendance.attendance_records
           SET "earlyLeaveOffsetMinutes" = $1, "earlyLeavePendingDeductionMinutes" = $2, "updatedAt" = NOW()
           WHERE id = $3`,
          toConsume, pendingDeduction, record.id,
        );

        recordsProcessed++;
        totalMinutesConsumed += toConsume;
        totalMinutesPendingDeduction += pendingDeduction;
      } catch (err) {
        errors++;
        this.logger.error(
          `backfillEarlyLeaveOffsets failed for employee ${record.employeeId} on ${dateStr}: ${(err as any)?.message}`,
        );
      }
    }

    return { year, month, recordsProcessed, totalMinutesConsumed, totalMinutesPendingDeduction, errors };
  }

  /**
   * سكريبت تعويضي (one-off): يعالج أيام شهر ماضٍ كانت أُقفلت قبل إضافة آلية "الرصيد المشترك"
   * للتأخير. يلمس فقط حقول التأخير (tardinessOffsetMinutes / tardinessPendingDeductionMinutes)
   * ولا يلمس أي حقل آخر — لا الانصراف المبكر، لا status، لا clockIn/clockOut. لا يُعالج سجلات
   * سبق ومرّت بهذا المنطق (tardinessOffsetMinutes أو tardinessPendingDeductionMinutes > 0)
   * لتجنّب التكرار أو الاستهلاك المضاعف للرصيد.
   */
  async backfillTardinessOffsets(year: number, month: number): Promise<{
    year: number; month: number; recordsProcessed: number;
    totalMinutesConsumed: number; totalMinutesPendingDeduction: number; errors: number;
  }> {
    this.assertLegacyMonth(year, month, 'معالجة التأخير التعويضية');
    let recordsProcessed = 0;
    let totalMinutesConsumed = 0;
    let totalMinutesPendingDeduction = 0;
    let errors = 0;

    const monthStart = new Date(Date.UTC(year, month - 1, 1));
    const monthEnd = new Date(Date.UTC(year, month, 0));
    const todayStr = new Date().toISOString().split('T')[0];

    const hourlyTypes = (await this.prisma.$queryRawUnsafe(
      `SELECT id, "maxHoursPerMonth" FROM leaves.leave_types
       WHERE code = 'HOURLY' AND "isActive" = true LIMIT 1`,
    )) as Array<{ id: string; maxHoursPerMonth: number }>;
    if (!hourlyTypes[0]) {
      this.logger.warn('backfillTardinessOffsets: HOURLY leave type not found — aborting');
      return { year, month, recordsProcessed: 0, totalMinutesConsumed: 0, totalMinutesPendingDeduction: 0, errors: 0 };
    }
    const leaveTypeId = hourlyTypes[0].id;
    const maxMonthlyMinutes = (hourlyTypes[0].maxHoursPerMonth ?? 2) * 60;

    const records = (await this.prisma.$queryRawUnsafe(
      `SELECT id, "employeeId", date, "lateMinutes", "lateCompensatedMinutes"
       FROM attendance.attendance_records
       WHERE date >= $1::date AND date <= $2::date
         AND "lateMinutes" > "lateCompensatedMinutes"
         AND "tardinessOffsetMinutes" = 0
         AND "tardinessPendingDeductionMinutes" = 0
         AND status NOT IN ('ON_LEAVE', 'ON_MISSION', 'REMOTE_WORK', 'HOLIDAY', 'WEEKEND', 'PARTIAL_LEAVE', 'ABSENT')
         ${DailyClosureService.halfDayGuard('attendance_records')}
       ORDER BY "employeeId" ASC, date ASC`,
      monthStart, monthEnd,
    )) as Array<{ id: string; employeeId: string; date: Date; lateMinutes: number; lateCompensatedMinutes: number }>;

    for (const record of records) {
      const dateStr = record.date.toISOString().split('T')[0];
      if (dateStr > todayStr) continue; // أمان إضافي — لا نعالج أيام لم تأتِ بعد
      if (dateStr === todayStr) continue; // أمان إضافي — لا نعالج اليوم الحالي قبل إقفاله

      try {
        const uncompensatedLate = Math.max(0, record.lateMinutes - record.lateCompensatedMinutes);
        if (uncompensatedLate <= 0) continue;

        const usedRows = (await this.prisma.$queryRawUnsafe(
          `SELECT COALESCE(SUM("durationHours" * 60), 0)::int AS used
           FROM leaves.leave_requests
           WHERE "employeeId" = $1
             AND "isHourlyLeave" = true
             AND status = 'APPROVED'
             AND "startDate" >= $2
             AND "startDate" <= $4::date
             AND "leaveTypeId" = $3
             AND "deletedAt" IS NULL`,
          record.employeeId, monthStart, leaveTypeId, dateStr,
        )) as Array<{ used: number }>;
        const usedMinutes = usedRows[0]?.used ?? 0;
        const remainingBalance = Math.max(0, maxMonthlyMinutes - usedMinutes);
        const toConsume = Math.min(uncompensatedLate, remainingBalance);

        if (toConsume > 0) {
          await this.prisma.$queryRawUnsafe(
            `INSERT INTO leaves.leave_requests
               (id, "employeeId", "leaveTypeId", "startDate", "endDate", "totalDays",
                "isHourlyLeave", "durationHours", status, reason, source, "isAutoGenerated",
                "createdAt", "updatedAt")
             VALUES
               (gen_random_uuid(), $1, $2, $3::date, $3::date, 0,
                true, $4, 'APPROVED', $5, 'TARDINESS_AUTO', true, NOW(), NOW())`,
            record.employeeId, leaveTypeId, dateStr, toConsume / 60,
            `تعويض تأخير ${toConsume} دقيقة بتاريخ ${dateStr} (معالجة تعويضية)`,
          );
          await this.prisma.$queryRawUnsafe(
            `UPDATE leaves.leave_balances
             SET "usedHours" = "usedHours" + $1, "updatedAt" = NOW()
             WHERE "employeeId" = $2 AND "leaveTypeId" = $3 AND year = $4`,
            toConsume / 60, record.employeeId, leaveTypeId, year,
          );
        }

        const pendingDeduction = uncompensatedLate - toConsume;
        await this.prisma.$queryRawUnsafe(
          `UPDATE attendance.attendance_records
           SET "tardinessOffsetMinutes" = $1, "tardinessPendingDeductionMinutes" = $2, "updatedAt" = NOW()
           WHERE id = $3`,
          toConsume, pendingDeduction, record.id,
        );

        recordsProcessed++;
        totalMinutesConsumed += toConsume;
        totalMinutesPendingDeduction += pendingDeduction;
      } catch (err) {
        errors++;
        this.logger.error(
          `backfillTardinessOffsets failed for employee ${record.employeeId} on ${dateStr}: ${(err as any)?.message}`,
        );
      }
    }

    return { year, month, recordsProcessed, totalMinutesConsumed, totalMinutesPendingDeduction, errors };
  }

  /**
   * تدقيق (قراءة فقط — لا يكتب أو يعدّل أي شيء بقاعدة البيانات): يعيد محاكاة منطق "الرصيد المشترك"
   * (تأخير + انصراف مبكر يستهلكان نفس رصيد الإجازة الساعية الشهرية، بالترتيب الزمني، التأخير أولاً)
   * من الصفر لكل موظف عبر الشهر، ويقارن الناتج المتوقع مع القيم المخزّنة فعلياً بقاعدة البيانات.
   * يرجّع فقط السجلات التي فيها فرق، مع التأثير التقريبي على الراتب (دقيقة الراتب = الراتب الأساسي/30/8/60).
   */
  async auditOffsets(year: number, month: number): Promise<{
    year: number; month: number; recordsChecked: number;
    discrepanciesFound: number; discrepancies: any[];
  }> {
    const monthStart = new Date(Date.UTC(year, month - 1, 1));
    const monthEnd = new Date(Date.UTC(year, month, 0));

    const hourlyTypes = (await this.prisma.$queryRawUnsafe(
      `SELECT id, "maxHoursPerMonth" FROM leaves.leave_types
       WHERE code = 'HOURLY' AND "isActive" = true LIMIT 1`,
    )) as Array<{ id: string; maxHoursPerMonth: number }>;
    if (!hourlyTypes[0]) {
      return { year, month, recordsChecked: 0, discrepanciesFound: 0, discrepancies: [] };
    }
    const leaveTypeId = hourlyTypes[0].id;
    const maxMonthlyMinutes = (hourlyTypes[0].maxHoursPerMonth ?? 2) * 60;

    // فقط الطلبات الشخصية الحقيقية (نستثني TARDINESS_AUTO / EARLY_LEAVE_AUTO لأنها نتيجة وليست مُدخَل)
    const personalRequests = (await this.prisma.$queryRawUnsafe(
      `SELECT "employeeId", "startDate", ("durationHours" * 60)::int AS minutes
       FROM leaves.leave_requests
       WHERE "isHourlyLeave" = true AND status = 'APPROVED'
         AND ("source" IS NULL OR "source" = 'EMPLOYEE_REQUEST')
         AND "leaveTypeId" = $1 AND "startDate" >= $2 AND "startDate" <= $3
         AND "deletedAt" IS NULL
       ORDER BY "employeeId" ASC, "startDate" ASC`,
      leaveTypeId, monthStart, monthEnd,
    )) as Array<{ employeeId: string; startDate: Date; minutes: number }>;

    const personalByEmployee = new Map<string, Array<{ date: Date; minutes: number }>>();
    for (const p of personalRequests) {
      if (!personalByEmployee.has(p.employeeId)) personalByEmployee.set(p.employeeId, []);
      personalByEmployee.get(p.employeeId)!.push({ date: p.startDate, minutes: p.minutes });
    }

    const records = (await this.prisma.$queryRawUnsafe(
      `SELECT id, "employeeId", date, "lateMinutes", "lateCompensatedMinutes",
              "earlyLeaveMinutes", "earlyLeaveCompensatedMinutes",
              "tardinessPendingDeductionMinutes", "earlyLeavePendingDeductionMinutes"
       FROM attendance.attendance_records
       WHERE date >= $1::date AND date <= $2::date
         AND status NOT IN ('ON_LEAVE', 'ON_MISSION', 'REMOTE_WORK', 'HOLIDAY', 'WEEKEND', 'PARTIAL_LEAVE', 'ABSENT')
         AND ("lateMinutes" > "lateCompensatedMinutes" OR "earlyLeaveMinutes" > "earlyLeaveCompensatedMinutes")
       ORDER BY "employeeId" ASC, date ASC`,
      monthStart, monthEnd,
    )) as Array<{
      id: string; employeeId: string; date: Date;
      lateMinutes: number; lateCompensatedMinutes: number;
      earlyLeaveMinutes: number; earlyLeaveCompensatedMinutes: number;
      tardinessPendingDeductionMinutes: number; earlyLeavePendingDeductionMinutes: number;
    }>;

    const consumedSoFar = new Map<string, number>();
    const discrepancies: any[] = [];

    for (const r of records) {
      const uncompLate = Math.max(0, r.lateMinutes - r.lateCompensatedMinutes);
      const uncompEarly = Math.max(0, r.earlyLeaveMinutes - r.earlyLeaveCompensatedMinutes);
      const totalUncomp = uncompLate + uncompEarly;
      if (totalUncomp <= 0) continue;

      const personalUsed = (personalByEmployee.get(r.employeeId) || [])
        .filter((p) => p.date <= r.date)
        .reduce((s, p) => s + p.minutes, 0);
      const autoUsedSoFar = consumedSoFar.get(r.employeeId) || 0;
      const usedMinutes = personalUsed + autoUsedSoFar;
      const remainingBalance = Math.max(0, maxMonthlyMinutes - usedMinutes);
      const toConsume = Math.min(totalUncomp, remainingBalance);
      const consumedLate = Math.min(uncompLate, toConsume);
      const consumedEarly = toConsume - consumedLate;

      consumedSoFar.set(r.employeeId, autoUsedSoFar + toConsume);

      const expectedPendingLate = uncompLate - consumedLate;
      const expectedPendingEarly = uncompEarly - consumedEarly;
      const actualPendingLate = r.tardinessPendingDeductionMinutes || 0;
      const actualPendingEarly = r.earlyLeavePendingDeductionMinutes || 0;

      if (expectedPendingLate !== actualPendingLate || expectedPendingEarly !== actualPendingEarly) {
        discrepancies.push({
          employeeId: r.employeeId,
          date: r.date.toISOString().split('T')[0],
          expectedPendingLate, actualPendingLate, diffLateMinutes: expectedPendingLate - actualPendingLate,
          expectedPendingEarly, actualPendingEarly, diffEarlyMinutes: expectedPendingEarly - actualPendingEarly,
        });
      }
    }

    // إثراء الفروقات بالأثر التقريبي على الراتب (راتب أساسي فقط، بدون بدلات — تقريبي)
    if (discrepancies.length > 0) {
      const employeeIds = [...new Set(discrepancies.map((d) => d.employeeId))];
      const salaries = (await this.prisma.$queryRawUnsafe(
        `SELECT e.id AS "employeeId", e."basicSalary", u."fullName"
         FROM users.employees e
         LEFT JOIN users.users u ON u.id = e."userId"
         WHERE e.id = ANY($1::text[])`,
        employeeIds,
      )) as Array<{ employeeId: string; basicSalary: string | null; fullName: string | null }>;
      const salaryMap = new Map(salaries.map((s) => [s.employeeId, s]));

      for (const d of discrepancies) {
        const s = salaryMap.get(d.employeeId);
        const basicSalary = s?.basicSalary ? parseFloat(s.basicSalary) : 0;
        const minuteRate = basicSalary / 30 / 8 / 60;
        const totalDiffMinutes = d.diffLateMinutes + d.diffEarlyMinutes;
        d.employeeName = s?.fullName ?? null;
        d.approxAmountImpact = parseFloat((totalDiffMinutes * minuteRate).toFixed(2));
      }
    }

    return { year, month, recordsChecked: records.length, discrepanciesFound: discrepancies.length, discrepancies };
  }

  /**
   * إعادة توليد الإجازات التلقائية المفقودة (TARDINESS_AUTO / EARLY_LEAVE_AUTO) لشهر كامل.
   * آمن تماماً: لا يحذف أي بيانات، لا يلمس clockIn/clockOut/status/lateMinutes.
   * يتحقق من وجود إجازة تلقائية في leave_requests لكل يوم قبل إنشاء أي جديدة (يمنع التكرار).
   * يعالج السجلات بالترتيب الزمني لكل موظف لحساب الرصيد بشكل صحيح.
   */
  async regenerateMissingAutoLeaves(year: number, month: number): Promise<{
    year: number; month: number; recordsProcessed: number;
    tardinessCoveredMinutes: number; earlyCoveredMinutes: number; errors: number;
  }> {
    this.assertLegacyMonth(year, month, 'إعادة توليد الإجازات التلقائية');
    let recordsProcessed = 0;
    let tardinessCoveredMinutes = 0;
    let earlyCoveredMinutes = 0;
    let errors = 0;

    const monthStart = new Date(Date.UTC(year, month - 1, 1));
    const monthEnd = new Date(Date.UTC(year, month, 0));
    const todayStr = new Date().toISOString().split('T')[0];

    const hourlyTypes = (await this.prisma.$queryRawUnsafe(
      `SELECT id, "maxHoursPerMonth" FROM leaves.leave_types
       WHERE code = 'HOURLY' AND "isActive" = true LIMIT 1`,
    )) as Array<{ id: string; maxHoursPerMonth: number }>;

    if (!hourlyTypes[0]) {
      this.logger.warn('regenerateMissingAutoLeaves: HOURLY leave type not found — aborting');
      return { year, month, recordsProcessed: 0, tardinessCoveredMinutes: 0, earlyCoveredMinutes: 0, errors: 0 };
    }

    const leaveTypeId = hourlyTypes[0].id;
    const maxMonthlyMinutes = (hourlyTypes[0].maxHoursPerMonth ?? 2) * 60;

    const records = (await this.prisma.$queryRawUnsafe(
      `SELECT ar.id, ar."employeeId", ar.date,
              ar."lateMinutes", ar."earlyLeaveMinutes",
              ar."lateCompensatedMinutes", ar."earlyLeaveCompensatedMinutes",
              ar."tardinessOffsetMinutes", ar."earlyLeaveOffsetMinutes"
       FROM attendance.attendance_records ar
       WHERE ar.date >= $1::date AND ar.date <= $2::date
         AND (ar."lateMinutes" > 0 OR ar."earlyLeaveMinutes" > 0)
         AND ar.status NOT IN ('ON_LEAVE', 'ON_MISSION', 'REMOTE_WORK', 'HOLIDAY', 'WEEKEND', 'PARTIAL_LEAVE', 'ABSENT')
         ${DailyClosureService.halfDayGuard('ar')}
       ORDER BY ar."employeeId" ASC, ar.date ASC`,
      monthStart, monthEnd,
    )) as Array<{
      id: string; employeeId: string; date: Date;
      lateMinutes: number; earlyLeaveMinutes: number;
      lateCompensatedMinutes: number; earlyLeaveCompensatedMinutes: number;
      tardinessOffsetMinutes: number; earlyLeaveOffsetMinutes: number;
    }>;

    for (const record of records) {
      const dateStr = record.date.toISOString().split('T')[0];
      if (dateStr >= todayStr) continue;

      try {
        // ما الموجود فعلاً من إجازات تلقائية لهذا اليوم
        const existingRows = (await this.prisma.$queryRawUnsafe(
          `SELECT
             COALESCE(SUM(CASE WHEN source = 'TARDINESS_AUTO'  THEN ("durationHours" * 60)::int ELSE 0 END), 0) AS tardiness_covered,
             COALESCE(SUM(CASE WHEN source = 'EARLY_LEAVE_AUTO' THEN ("durationHours" * 60)::int ELSE 0 END), 0) AS early_covered
           FROM leaves.leave_requests
           WHERE "employeeId" = $1
             AND "startDate" = $2::date
             AND "isHourlyLeave" = true
             AND status = 'APPROVED'
             AND "deletedAt" IS NULL`,
          record.employeeId, dateStr,
        )) as Array<{ tardiness_covered: number; early_covered: number }>;

        const existingTardiness = Number(existingRows[0]?.tardiness_covered ?? 0);
        const existingEarly     = Number(existingRows[0]?.early_covered     ?? 0);

        // ما يحتاج تغطية إضافية بعد طرح المعوَّض يدوياً والمولَّد تلقائياً مسبقاً
        const stillNeedLate  = Math.max(0, record.lateMinutes  - record.lateCompensatedMinutes  - existingTardiness);
        const stillNeedEarly = Math.max(0, record.earlyLeaveMinutes - record.earlyLeaveCompensatedMinutes - existingEarly);

        if (stillNeedLate <= 0 && stillNeedEarly <= 0) continue;

        // رصيد الشهر المتبقي حتى هذا اليوم (بعد احتساب كل الإجازات الساعية المعتمدة)
        const usedRows = (await this.prisma.$queryRawUnsafe(
          `SELECT COALESCE(SUM("durationHours" * 60), 0)::int AS used
           FROM leaves.leave_requests
           WHERE "employeeId" = $1
             AND "isHourlyLeave" = true
             AND status = 'APPROVED'
             AND "startDate" >= $2
             AND "startDate" <= $3::date
             AND "leaveTypeId" = $4
             AND "deletedAt" IS NULL`,
          record.employeeId, monthStart, dateStr, leaveTypeId,
        )) as Array<{ used: number }>;

        const usedMinutes      = Number(usedRows[0]?.used ?? 0);
        const remainingBalance = Math.max(0, maxMonthlyMinutes - usedMinutes);

        const totalStillNeeded = stillNeedLate + stillNeedEarly;
        const toConsume        = Math.min(totalStillNeeded, remainingBalance);

        if (toConsume <= 0) continue;

        // التأخير يستهلك أولاً ثم الانصراف المبكر بما تبقى
        const consumedLate  = Math.min(stillNeedLate, toConsume);
        const consumedEarly = toConsume - consumedLate;

        if (consumedLate > 0) {
          await this.prisma.$queryRawUnsafe(
            `INSERT INTO leaves.leave_requests
               (id, "employeeId", "leaveTypeId", "startDate", "endDate", "totalDays",
                "isHourlyLeave", "durationHours", status, reason, source, "isAutoGenerated",
                "createdAt", "updatedAt")
             VALUES
               (gen_random_uuid(), $1, $2, $3::date, $3::date, 0,
                true, $4, 'APPROVED', $5, 'TARDINESS_AUTO', true, NOW(), NOW())`,
            record.employeeId, leaveTypeId, dateStr, consumedLate / 60,
            `تعويض تأخير ${consumedLate} دقيقة بتاريخ ${dateStr} (إعادة معالجة)`,
          );
          tardinessCoveredMinutes += consumedLate;
        }

        if (consumedEarly > 0) {
          await this.prisma.$queryRawUnsafe(
            `INSERT INTO leaves.leave_requests
               (id, "employeeId", "leaveTypeId", "startDate", "endDate", "totalDays",
                "isHourlyLeave", "durationHours", status, reason, source, "isAutoGenerated",
                "createdAt", "updatedAt")
             VALUES
               (gen_random_uuid(), $1, $2, $3::date, $3::date, 0,
                true, $4, 'APPROVED', $5, 'EARLY_LEAVE_AUTO', true, NOW(), NOW())`,
            record.employeeId, leaveTypeId, dateStr, consumedEarly / 60,
            `تعويض انصراف مبكر ${consumedEarly} دقيقة بتاريخ ${dateStr} (إعادة معالجة)`,
          );
          earlyCoveredMinutes += consumedEarly;
        }

        // تحديث رصيد الإجازة الساعية
        await this.prisma.$queryRawUnsafe(
          `UPDATE leaves.leave_balances
           SET "usedHours" = "usedHours" + $1, "updatedAt" = NOW()
           WHERE "employeeId" = $2 AND "leaveTypeId" = $3 AND year = $4`,
          toConsume / 60, record.employeeId, leaveTypeId, year,
        );

        // تحديث أعمدة الإزاحة والمعلق في سجل الحضور
        const newTardinessOffset = existingTardiness + consumedLate;
        const newEarlyOffset     = existingEarly     + consumedEarly;
        const newPendingLate  = Math.max(0, record.lateMinutes  - record.lateCompensatedMinutes  - newTardinessOffset);
        const newPendingEarly = Math.max(0, record.earlyLeaveMinutes - record.earlyLeaveCompensatedMinutes - newEarlyOffset);

        await this.prisma.$queryRawUnsafe(
          `UPDATE attendance.attendance_records
           SET "tardinessOffsetMinutes" = $1, "tardinessPendingDeductionMinutes" = $2,
               "earlyLeaveOffsetMinutes" = $3, "earlyLeavePendingDeductionMinutes" = $4,
               "updatedAt" = NOW()
           WHERE id = $5`,
          newTardinessOffset, newPendingLate, newEarlyOffset, newPendingEarly, record.id,
        );

        recordsProcessed++;
      } catch (err) {
        errors++;
        this.logger.error(
          `regenerateMissingAutoLeaves failed for employee ${record.employeeId} on ${dateStr}: ${(err as any)?.message}`,
        );
      }
    }

    return { year, month, recordsProcessed, tardinessCoveredMinutes, earlyCoveredMinutes, errors };
  }

  private async sendTardinessNotification(
    employeeId: string,
    type: string,
    messageAr: string,
    messageEn: string,
  ): Promise<void> {
    try {
      const userRow = (await this.prisma.$queryRawUnsafe(
        `SELECT "userId" FROM users.employees WHERE id = $1 AND "deletedAt" IS NULL LIMIT 1`,
        employeeId,
      )) as Array<{ userId: string | null }>;

      const userId = userRow[0]?.userId;
      if (!userId) return;

      await this.prisma.$queryRawUnsafe(
        `INSERT INTO users.notifications
           (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", "isRead", "createdAt")
         VALUES
           (gen_random_uuid(), $1, $2, $3, $4, $5, $6, false, NOW())`,
        userId, type,
        messageAr, messageEn,
        messageAr, messageEn,
      );
    } catch {
      // إشعار فاشل لا يوقف العملية
    }
  }

  private async notifyManager(
    employeeId: string,
    type: string,
    titleAr: string,
    titleEn: string,
  ): Promise<void> {
    try {
      const managerRow = (await this.prisma.$queryRawUnsafe(
        `SELECT e."firstNameAr", e."lastNameAr", m."userId" as "managerUserId"
         FROM users.employees e
         JOIN users.employees m ON m.id = e."managerId"
         WHERE e.id = $1 AND e."deletedAt" IS NULL AND m."deletedAt" IS NULL LIMIT 1`,
        employeeId,
      )) as Array<{ firstNameAr: string; lastNameAr: string; managerUserId: string }>;

      if (!managerRow[0]?.managerUserId) return;

      const empName = `${managerRow[0].firstNameAr} ${managerRow[0].lastNameAr}`;

      await this.prisma.$queryRawUnsafe(
        `INSERT INTO users.notifications
           (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", "isRead", "createdAt")
         VALUES
           (gen_random_uuid(), $1, $2, $3, $4, $5, $6, false, NOW())`,
        managerRow[0].managerUserId, type,
        titleAr, titleEn,
        `${titleAr} — ${empName}`,
        `${titleEn} — ${empName}`,
      );
    } catch {
      // إشعار فاشل لا يوقف العملية
    }
  }

  /** Phase 4.2: تحديد تجاوز وقت الاستراحة المسموح به
   * يطرح تقاطع الاستراحات مع (الإجازة الساعية + نصف اليوم) قبل مقارنتها بالحد المسموح
   */
  private async processBreakOverLimit(dateStr: string): Promise<void> {
    try {
      const records = (await this.prisma.$queryRawUnsafe(
        `WITH break_stats AS (
           SELECT ar.id, ar."employeeId", ar."totalBreakMinutes", ws."allowedBreakMinutes",
                  -- تقاطع مع الإجازة الساعية الصريحة
                  COALESCE(SUM(
                    GREATEST(0, EXTRACT(EPOCH FROM (
                      LEAST(ab."breakIn", ar."leaveEndTime") -
                      GREATEST(ab."breakOut", ar."leaveStartTime")
                    )) / 60)::int
                  ) FILTER (
                    WHERE ab.id IS NOT NULL
                      AND ar."leaveStartTime" IS NOT NULL AND ar."leaveEndTime" IS NOT NULL
                      AND ab."breakIn" IS NOT NULL
                  ), 0)::int AS "leaveOverlap",
                  -- تقاطع مع فترة نصف اليوم (AM → الصباح معذور، PM → المساء معذور)
                  COALESCE(SUM(
                    GREATEST(0, EXTRACT(EPOCH FROM (
                      LEAST(ab."breakIn",
                        CASE
                          WHEN ar."halfDayPeriod" = 'AM' THEN
                            (ar.date::date)::timestamp + make_interval(mins =>
                              (SPLIT_PART(wsh."workStartTime",':',1)::int*60 + SPLIT_PART(wsh."workStartTime",':',2)::int +
                               SPLIT_PART(wsh."workEndTime",':',1)::int*60   + SPLIT_PART(wsh."workEndTime",':',2)::int
                              ) / 2 - 180)
                          WHEN ar."halfDayPeriod" = 'PM' THEN
                            (ar.date::date)::timestamp + make_interval(mins =>
                               SPLIT_PART(wsh."workEndTime",':',1)::int*60 + SPLIT_PART(wsh."workEndTime",':',2)::int - 180)
                          ELSE NULL
                        END
                      ) -
                      GREATEST(ab."breakOut",
                        CASE
                          WHEN ar."halfDayPeriod" = 'AM' THEN
                            (ar.date::date)::timestamp + make_interval(mins =>
                               SPLIT_PART(wsh."workStartTime",':',1)::int*60 + SPLIT_PART(wsh."workStartTime",':',2)::int - 180)
                          WHEN ar."halfDayPeriod" = 'PM' THEN
                            (ar.date::date)::timestamp + make_interval(mins =>
                              (SPLIT_PART(wsh."workStartTime",':',1)::int*60 + SPLIT_PART(wsh."workStartTime",':',2)::int +
                               SPLIT_PART(wsh."workEndTime",':',1)::int*60   + SPLIT_PART(wsh."workEndTime",':',2)::int
                              ) / 2 - 180)
                          ELSE NULL
                        END
                      )
                    )) / 60)::int
                  ) FILTER (
                    WHERE ab.id IS NOT NULL AND ar."halfDayPeriod" IS NOT NULL
                      AND wsh."workStartTime" IS NOT NULL AND wsh."workEndTime" IS NOT NULL
                      AND ab."breakIn" IS NOT NULL
                  ), 0)::int AS "halfDayOverlap"
           FROM attendance.attendance_records ar
           JOIN attendance.employee_schedules es
             ON es."employeeId" = ar."employeeId"
             AND $1::date BETWEEN es."effectiveFrom"::date
                 AND COALESCE(es."effectiveTo"::date, '9999-12-31'::date)
             AND es."isActive" = true
           JOIN attendance.work_schedules ws ON ws.id = es."scheduleId"
           JOIN attendance.work_schedule_time_history wsh
             ON wsh."scheduleId" = ws.id
             AND $1::date >= wsh."effectiveFrom"::date
             AND ($1::date < wsh."effectiveTo"::date OR wsh."effectiveTo" IS NULL)
           LEFT JOIN attendance.attendance_breaks ab ON ab."attendanceRecordId" = ar.id
           WHERE ar.date = $1::date
             AND ar.status NOT IN ('ON_LEAVE', 'ON_MISSION', 'REMOTE_WORK', 'HOLIDAY', 'WEEKEND', 'PARTIAL_LEAVE', 'ABSENT')
           GROUP BY ar.id, ar."employeeId", ar."totalBreakMinutes", ws."allowedBreakMinutes",
                    ar."leaveStartTime", ar."leaveEndTime", ar."halfDayPeriod",
                    wsh."workStartTime", wsh."workEndTime"
         )
         SELECT id, "employeeId", "totalBreakMinutes", "allowedBreakMinutes",
                ("leaveOverlap" + "halfDayOverlap") AS "leaveBreakOverlapMinutes"
         FROM break_stats
         WHERE ("totalBreakMinutes" - ("leaveOverlap" + "halfDayOverlap")) > "allowedBreakMinutes"`,
        dateStr,
      )) as Array<{
        id: string; employeeId: string;
        totalBreakMinutes: number; allowedBreakMinutes: number;
        leaveBreakOverlapMinutes: number;
      }>;

      for (const record of records) {
        const effectiveBreak = record.totalBreakMinutes - record.leaveBreakOverlapMinutes;
        const overMinutes = effectiveBreak - record.allowedBreakMinutes;
        try {
          await this.prisma.$queryRawUnsafe(
            `UPDATE attendance.attendance_records
             SET "breakOverLimitMinutes" = $1, "updatedAt" = NOW()
             WHERE id = $2`,
            overMinutes, record.id,
          );

          // تنبيه BREAK_GAP في attendance_alerts (مرة واحدة باليوم)
          await this.prisma.$queryRawUnsafe(
            `INSERT INTO attendance.attendance_alerts
               (id, "employeeId", date, "alertType", severity, message, "messageAr",
                status, "isAutoGenerated", "createdAt", "updatedAt")
             SELECT gen_random_uuid(), $1, $2::date, 'BREAK_GAP',
               CASE WHEN $3::int > 30 THEN 'HIGH' ELSE 'MEDIUM' END,
               $4, $5, 'OPEN', true, NOW(), NOW()
             WHERE NOT EXISTS (
               SELECT 1 FROM attendance.attendance_alerts
               WHERE "employeeId" = $1 AND date = $2::date AND "alertType" = 'BREAK_GAP'
             )`,
            record.employeeId, dateStr, overMinutes,
            `Break over limit by ${overMinutes} minutes on ${dateStr}`,
            `تجاوز وقت الاستراحة بـ ${overMinutes} دقيقة يوم ${dateStr}`,
          );

          // إشعار الموظف
          await this.sendTardinessNotification(
            record.employeeId, 'BREAK_EXCEEDED',
            `تجاوزت وقت الاستراحة المسموح به بـ ${overMinutes} دقيقة اليوم`,
            `You exceeded the allowed break time by ${overMinutes} minutes today`,
          );

          // إشعار المدير المباشر
          await this.notifyManager(record.employeeId, 'BREAK_EXCEEDED',
            'تجاوز وقت الاستراحة', 'Break Over Limit',
          );

          // إشعار HR
          await this.notifyHRBreakGap(record.employeeId, dateStr, overMinutes);

        } catch (err) {
          this.logger.error(`processBreakOverLimit failed for ${record.employeeId}: ${(err as any)?.message}`);
        }
      }
    } catch (err) {
      this.logger.error(`processBreakOverLimit failed for ${dateStr}: ${(err as any)?.message}`);
    }
  }

  private async notifyHRBreakGap(employeeId: string, dateStr: string, overMinutes: number): Promise<void> {
    try {
      const empRow = (await this.prisma.$queryRawUnsafe(
        `SELECT e."firstNameAr", e."lastNameAr"
         FROM users.employees e WHERE e.id = $1 AND e."deletedAt" IS NULL LIMIT 1`,
        employeeId,
      )) as Array<{ firstNameAr: string; lastNameAr: string }>;
      if (!empRow[0]) return;
      const empName = `${empRow[0].firstNameAr} ${empRow[0].lastNameAr}`;

      const hrUsers = (await this.prisma.$queryRawUnsafe(
        `SELECT DISTINCT u.id
         FROM users.users u
         INNER JOIN users.user_roles ur ON ur."userId" = u.id
         INNER JOIN users.roles r ON r.id = ur."roleId"
         WHERE r.name IN ('HR', 'HR_Specialist', 'super_admin')
           AND r."deletedAt" IS NULL AND u."deletedAt" IS NULL`,
      )) as Array<{ id: string }>;

      for (const hr of hrUsers) {
        await this.prisma.$queryRawUnsafe(
          `INSERT INTO users.notifications
             (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", "isRead", "createdAt")
           VALUES
             (gen_random_uuid(), $1, 'BREAK_EXCEEDED',
              'تجاوز وقت الاستراحة', 'Break Over Limit', $2, $3, false, NOW())`,
          hr.id,
          `الموظف ${empName} تجاوز وقت الاستراحة بـ ${overMinutes} دقيقة يوم ${dateStr}`,
          `Employee ${empName} exceeded break time by ${overMinutes} min on ${dateStr}`,
        );
      }
    } catch {
      // إشعار فاشل لا يوقف العملية
    }
  }

  /** Phase 7.4: كشف السلوك الشاذ — عمل زائد > 4h، بصمات كثيرة > 8، لا بصمة ولا إجازة */
  private async processAnomalyDetection(dateStr: string, workingEmployeeIds: string[], offlineDeviceIds = new Set<string>(), employeeDeviceMap = new Map<string, string>()): Promise<void> {
    try {
      // 7.4-a: workedMinutes > scheduledMinutes + 4h
      const overtimeAnomalies = (await this.prisma.$queryRawUnsafe(
        `WITH sched AS (
           SELECT ar.id, ar."employeeId", ar."workedMinutes",
                  CASE
                    WHEN wsh."workStartTime" IS NOT NULL AND wsh."workEndTime" IS NOT NULL THEN
                      GREATEST(240,
                        EXTRACT(EPOCH FROM (
                          CASE WHEN wsh."workEndTime"::time >= wsh."workStartTime"::time
                            THEN wsh."workEndTime"::time - wsh."workStartTime"::time
                            ELSE wsh."workEndTime"::time - wsh."workStartTime"::time + interval '24 hours'
                          END
                        ))::int / 60 - COALESCE(ws."breakDurationMin", 0)
                      )
                    ELSE 480
                  END AS "scheduledMinutes"
           FROM attendance.attendance_records ar
           JOIN attendance.employee_schedules es
             ON es."employeeId" = ar."employeeId"
             AND $1::date BETWEEN es."effectiveFrom"::date
                 AND COALESCE(es."effectiveTo"::date, '9999-12-31'::date)
             AND es."isActive" = true
           JOIN attendance.work_schedules ws ON ws.id = es."scheduleId"
           JOIN attendance.work_schedule_time_history wsh
             ON wsh."scheduleId" = ws.id
             AND $1::date >= wsh."effectiveFrom"::date
             AND ($1::date < wsh."effectiveTo"::date OR wsh."effectiveTo" IS NULL)
           WHERE ar.date = $1::date
             AND ar."workedMinutes" IS NOT NULL
             AND ar.status NOT IN ('ON_LEAVE', 'ON_MISSION', 'REMOTE_WORK', 'HOLIDAY', 'WEEKEND', 'PARTIAL_LEAVE', 'ABSENT')
         )
         SELECT id, "employeeId", "workedMinutes", "scheduledMinutes"
         FROM sched
         WHERE "workedMinutes" > "scheduledMinutes" + 240`,
        dateStr,
      )) as Array<{ id: string; employeeId: string; workedMinutes: number; scheduledMinutes: number }>;

      for (const r of overtimeAnomalies) {
        const extraMinutes = r.workedMinutes - r.scheduledMinutes;
        await this.prisma.$queryRawUnsafe(
          `INSERT INTO attendance.attendance_alerts
             (id, "employeeId", date, "alertType", severity, message, "messageAr",
              status, "isAutoGenerated", "createdAt", "updatedAt")
           VALUES
             (gen_random_uuid(), $1, $2::date, 'ANOMALY_OVERTIME', 'MEDIUM', $3, $4,
              'OPEN', true, NOW(), NOW())
           ON CONFLICT DO NOTHING`,
          r.employeeId, dateStr,
          `Worked ${r.workedMinutes} min — ${extraMinutes} min over schedule (+4h threshold exceeded)`,
          `عمل ${r.workedMinutes} دقيقة — تجاوز الجدول بـ ${extraMinutes} دقيقة (يتجاوز حد 4 ساعات)`,
        ).catch(() => {});
      }

      // 7.4-b: عدد بصمات > 8
      const manyStamps = (await this.prisma.$queryRawUnsafe(
        `SELECT ar."employeeId", COUNT(ral.id)::int AS stamp_count
         FROM attendance.attendance_records ar
         JOIN biometric.raw_attendance_logs ral
           ON ral."employeeId" = ar."employeeId"
           AND ral.timestamp >= $1::date
           AND ral.timestamp < $1::date + INTERVAL '30 hours'
         WHERE ar.date = $1::date
           AND ar.status NOT IN ('ON_LEAVE', 'ON_MISSION', 'REMOTE_WORK', 'HOLIDAY', 'WEEKEND', 'ABSENT')
         GROUP BY ar."employeeId"
         HAVING COUNT(ral.id) > 8`,
        dateStr,
      )) as Array<{ employeeId: string; stamp_count: number }>;

      for (const r of manyStamps) {
        await this.prisma.$queryRawUnsafe(
          `INSERT INTO attendance.attendance_alerts
             (id, "employeeId", date, "alertType", severity, message, "messageAr",
              status, "isAutoGenerated", "createdAt", "updatedAt")
           VALUES
             (gen_random_uuid(), $1, $2::date, 'ANOMALY_MANY_STAMPS', 'LOW', $3, $4,
              'OPEN', true, NOW(), NOW())
           ON CONFLICT DO NOTHING`,
          r.employeeId, dateStr,
          `Unusual number of stamps: ${r.stamp_count} (threshold: 8)`,
          `عدد بصمات غير معتاد: ${r.stamp_count} (الحد المسموح: 8)`,
        ).catch(() => {});
      }

      // 7.4-c: لا بصمة + لا إجازة (موظف مجدول لكن لا حضور ولا بصمة في biometric).
      // لازم يقتصر الفحص على workingEmployeeIds (المحسوبة فوق حسب workDays كل موظف) —
      // قبل هالتعديل كان بيعيد جلب كل موظف عنده جدول فعّال بدون فلترة أيام الدوام، فبمجرد
      // ما يصير موظف واحد بس مجدول فعلاً يشتغل هاليوم، كان يفحص الشركة كلها حتى الموظفين
      // اللي هاليوم عطلتهم الأسبوعية الشخصية
      const scheduledEmployees = workingEmployeeIds.length
        ? ((await this.prisma.$queryRawUnsafe(
            `SELECT es."employeeId", e."userId"
             FROM attendance.employee_schedules es
             JOIN attendance.work_schedules ws ON ws.id = es."scheduleId"
             JOIN users.employees e ON e.id = es."employeeId"
             WHERE es."isActive" = true
               AND e."employmentStatus" = 'ACTIVE'
               AND e."deletedAt" IS NULL
               AND es."employeeId" = ANY($2::text[])
               AND $1::date BETWEEN es."effectiveFrom"::date
                   AND COALESCE(es."effectiveTo"::date, '9999-12-31'::date)`,
            dateStr,
            workingEmployeeIds,
          )) as Array<{ employeeId: string; userId: string | null }>)
        : [];

      if (scheduledEmployees.length > 0) {
        const empIds = scheduledEmployees.map(e => e.employeeId);
        const userIdByEmployee = new Map(scheduledEmployees.map(e => [e.employeeId, e.userId]));
        const withStamps = (await this.prisma.$queryRawUnsafe(
          `SELECT DISTINCT "employeeId"
           FROM biometric.raw_attendance_logs
           WHERE "employeeId" = ANY($1::text[])
             AND timestamp >= $2::date
             AND timestamp < $2::date + INTERVAL '30 hours'`,
          empIds, dateStr,
        )) as Array<{ employeeId: string }>;

        const withLeave = (await this.prisma.$queryRawUnsafe(
          `SELECT DISTINCT "employeeId"
           FROM leaves.leave_requests
           WHERE "employeeId" = ANY($1::text[])
             AND "startDate"::date <= $2::date
             AND "endDate"::date >= $2::date
             AND status = 'APPROVED'
             AND "deletedAt" IS NULL`,
          empIds, dateStr,
        )) as Array<{ employeeId: string }>;

        const stampSet = new Set(withStamps.map(r => r.employeeId));
        const leaveSet = new Set(withLeave.map(r => r.employeeId));

        // المعفيّون من الحضور (غير مرتبطين بالراتب): حلقة الغياب تتخطّاهم، وهذه لم تكن
        // تفعل — فكانوا يأخذون كل يوم دوام تنبيهاً وإشعاراً يطالبهم بتبرير لا معنى له
        // (102 تنبيه على 5 موظفين خلال شهر ونصف). ولا تظهر لهم بشاشة التنبيهات، فكان
        // الخلل صامتاً.
        //
        // ويوم سُجِّل غياباً لا تُضاف عليه «بصمة مفقودة»: تنبيه الغياب يغطّيه، فكان
        // الموظف يأخذ تنبيهين بنفس الثانية ويُطالَب بتبريرين عن يوم واحد. وهذا يشمل
        // من كُتم تنبيه غيابه عمداً (إجازة سنوية وافق عليها مديره بانتظار الموارد
        // البشرية) — لا يُلاحَق بالتنبيه الآخر بدلاً منه.
        const [exemptRows, absentRows] = await Promise.all([
          this.prisma.$queryRawUnsafe(
            `SELECT "employeeId" FROM attendance.employee_attendance_configs
             WHERE "employeeId" = ANY($1::text[]) AND "salaryLinked" = false`,
            empIds,
          ) as Promise<Array<{ employeeId: string }>>,
          this.prisma.$queryRawUnsafe(
            `SELECT "employeeId" FROM attendance.attendance_records
             WHERE "employeeId" = ANY($1::text[]) AND date = $2::date AND status = 'ABSENT'`,
            empIds, dateStr,
          ) as Promise<Array<{ employeeId: string }>>,
        ]);
        const exemptSet = new Set(exemptRows.map(r => r.employeeId));
        const absentSet = new Set(absentRows.map(r => r.employeeId));

        // العمل عن بُعد والمهمة يومان عمل بلا بصمة — تنبيه «لا بصمة ولا إجازة» عليهما كاذب،
        // ويطالب الموظف بتبرير يوم موافَق عليه أصلاً. (ظهر على علا راشد في 3 أيام عمل عن بُعد.)
        const [remoteRows, missionRows] = await Promise.all([
          this.getApprovedRemoteWorkForDate(empIds, dateStr),
          this.getApprovedMissionsForDate(empIds, dateStr),
        ]);
        const excusedSet = new Set([
          ...remoteRows.map(r => r.employeeId),
          ...missionRows.map(r => r.employeeId),
        ]);

        // المدير التنفيذي (صلاحية requests:ceo-approve) ما بده يستلم إشعار تنبيه غياب البصمة
        // شخصياً — السجل بجدول attendance_alerts بيضل يُنشأ عادي (يبقى ظاهر لـHR بتقاريرهم)،
        // بس الإشعار المباشر لصندوقه بتم تخطّيه فقط
        const userIds = scheduledEmployees.map(e => e.userId).filter((id): id is string => !!id);
        const ceoUserIds = userIds.length
          ? new Set(
              (await this.prisma.$queryRawUnsafe(
                `SELECT DISTINCT ur."userId"
                 FROM users.user_roles ur
                 JOIN users.role_permissions rp ON rp."roleId" = ur."roleId"
                 JOIN users.permissions p ON p.id = rp."permissionId"
                 WHERE p.name = 'requests:ceo-approve'
                   AND ur."userId" = ANY($1::text[])`,
                userIds,
              ) as Array<{ userId: string }>).map(r => r.userId),
            )
          : new Set<string>();

        for (const emp of empIds) {
          if (!stampSet.has(emp) && !leaveSet.has(emp) && !excusedSet.has(emp)) {
            if (exemptSet.has(emp) || absentSet.has(emp)) continue;
            if (this.isEmployeeDeviceOffline(emp, employeeDeviceMap, offlineDeviceIds)) continue;
            await this.prisma.$queryRawUnsafe(
              `INSERT INTO attendance.attendance_alerts
                 (id, "employeeId", date, "alertType", severity, message, "messageAr",
                  status, "isAutoGenerated", "createdAt", "updatedAt")
               VALUES
                 (gen_random_uuid(), $1, $2::date, 'ANOMALY_NO_STAMP', 'HIGH', $3, $4,
                  'OPEN', true, NOW(), NOW())
               ON CONFLICT DO NOTHING`,
              emp, dateStr,
              `No biometric stamp and no approved leave on ${dateStr}`,
              `لا توجد بصمة بيومترية ولا إجازة معتمدة بتاريخ ${dateStr}`,
            ).catch(() => {});

            const notifyUserId = userIdByEmployee.get(emp);
            if (notifyUserId && !ceoUserIds.has(notifyUserId)) {
              await this.prisma.$queryRawUnsafe(
                `INSERT INTO users.notifications
                   (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", "isRead", "data", "createdAt")
                 VALUES
                   (gen_random_uuid(), $1, 'ATTENDANCE_ALERT',
                    'تنبيه غياب بصمة', 'Missing Stamp Alert', $2, $3, false, $4::jsonb, NOW())`,
                notifyUserId,
                `لا توجد بصمة بيومترية ولا إجازة معتمدة بتاريخ ${dateStr} — يمكنك تقديم تبرير خلال 7 أيام`,
                `No biometric stamp and no approved leave on ${dateStr} — you can submit a justification within 7 days`,
                JSON.stringify({ alertType: 'ANOMALY_NO_STAMP', date: dateStr }),
              ).catch(() => {});
            }
          }
        }
      }

      if (overtimeAnomalies.length + manyStamps.length > 0) {
        this.logger.log(
          `Anomaly detection for ${dateStr}: ${overtimeAnomalies.length} overtime, ${manyStamps.length} many-stamps`,
        );
      }
    } catch (err) {
      this.logger.error(`processAnomalyDetection failed for ${dateStr}: ${(err as any)?.message}`);
    }
  }

  /**
   * C.7: حساب الإضافي من طلبات التكليف المعتمدة فقط (Section 1-ج)
   * يُصفَّر الإضافي إذا لا يوجد طلب معتمد يغطي الموظف واليوم.
   */
  private async processOvertimeFromRequests(dateStr: string): Promise<void> {
    try {
      const records = (await this.prisma.$queryRawUnsafe(
        `SELECT ar.id, ar."employeeId", ar."clockInTime", ar."clockOutTime",
                ar."workedMinutes",
                COALESCE(wsh."workStartTime", '') AS "workStartTime",
                COALESCE(wsh."workEndTime", '')   AS "workEndTime",
                COALESCE(ws."shiftType", 'DAY')  AS "shiftType",
                ws."minimumWorkMinutes",
                ws."workDays"
         FROM attendance.attendance_records ar
         LEFT JOIN attendance.employee_schedules es ON es."employeeId" = ar."employeeId"
           AND $1::date BETWEEN es."effectiveFrom"::date
               AND COALESCE(es."effectiveTo"::date, '9999-12-31'::date)
           AND es."isActive" = true
         LEFT JOIN attendance.work_schedules ws ON ws.id = es."scheduleId"
         LEFT JOIN attendance.work_schedule_time_history wsh
           ON wsh."scheduleId" = ws.id
           AND $1::date >= wsh."effectiveFrom"::date
           AND ($1::date < wsh."effectiveTo"::date OR wsh."effectiveTo" IS NULL)
         WHERE ar.date = $1::date
           AND ar."clockInTime" IS NOT NULL
           AND ar."clockOutTime" IS NOT NULL
           AND ar.status NOT IN ('ABSENT', 'ON_LEAVE', 'ON_MISSION', 'REMOTE_WORK')`,
        dateStr,
      )) as Array<{
        id: string; employeeId: string;
        clockInTime: Date; clockOutTime: Date; workedMinutes: number | null;
        workStartTime: string; workEndTime: string;
        shiftType: string; minimumWorkMinutes: number | null;
        workDays: string | null;
      }>;

      const holiday = await this.getHolidayForDate(dateStr);
      const dow = new Date(dateStr + 'T00:00:00Z').getUTCDay();
      // يوم العطلة يُحدَّد من أيام دوام الموظف نفسه (workDays بجدوله)، لا بافتراض ثابت أن الجمعة
      // والسبت عطلة — فالسبت يوم دوام رسمي هنا. مؤكَّد بحالة حقيقية: موظف دوامه [0,1,2,3,4,6]
      // اشتغل إضافي يوم سبت، فاحتُسب "إضافي عطلة" بضعف الأجر وبدوامه الكامل كأساس بدل الساعات
      // خارج الدوام فقط. العطل الرسمية من جدول العطل تبقى كما هي.
      const isOffDayFor = (workDaysJson: string | null): boolean => {
        if (holiday) return true;
        let workDays: number[] = [0, 1, 2, 3, 4];
        try { if (workDaysJson) workDays = JSON.parse(workDaysJson); } catch { /* القيمة الافتراضية */ }
        if (!Array.isArray(workDays) || workDays.length === 0) return dow === 5 || dow === 6;
        return !workDays.includes(dow);
      };

      for (const rec of records) {
        try {
          const reqs = (await this.prisma.$queryRawUnsafe(
            `SELECT id, type, details FROM requests.requests
             WHERE status = 'APPROVED' AND "deletedAt" IS NULL
               AND (
                 (type = 'OVERTIME_EMPLOYEE'
                   AND "employeeId" = $1
                   AND (details->>'overtimeDate')::date = $2::date)
                 OR
                 (type = 'OVERTIME_MANAGER'
                   AND (details->'employeeIds')::jsonb @> to_jsonb($1::text)
                   AND (details->>'startDate')::date <= $2::date
                   AND (details->>'endDate')::date >= $2::date)
               )`,
            rec.employeeId, dateStr,
          )) as Array<{ id: string; type: string; details: any }>;

          if (reqs.length === 0) {
            await this.prisma.$queryRawUnsafe(
              `UPDATE attendance.attendance_records
               SET "overtimeWorkdayMinutes" = 0, "overtimeHolidayMinutes" = 0,
                   "overtimeMinutes" = 0, "overtimeRequestId" = NULL, "updatedAt" = NOW()
               WHERE id = $1`,
              rec.id,
            );
            continue;
          }

          const totalCapMin = reqs.reduce((s, r) => s + (parseFloat(r.details?.totalHours ?? '0') || 0) * 60, 0);
          const firstReqId = reqs[0].id;
          let overtimeWorkday = 0;
          let overtimeHoliday = 0;

          if (isOffDayFor(rec.workDays)) {
            overtimeHoliday = Math.min(rec.workedMinutes ?? 0, totalCapMin);
          } else if (rec.shiftType === 'FLEXIBLE') {
            const aboveMin = Math.max(0, (rec.workedMinutes ?? 0) - (rec.minimumWorkMinutes ?? 480));
            let intersectTotal = 0;
            for (const r of reqs) {
              const cap = (parseFloat(r.details?.totalHours ?? '0') || 0) * 60;
              intersectTotal += Math.min(this.calcWindowIntersect(rec.clockInTime, rec.clockOutTime, dateStr, r.details?.startTime, r.details?.endTime), cap);
            }
            overtimeWorkday = Math.min(aboveMin, Math.min(intersectTotal, totalCapMin));
          } else if (rec.workStartTime && rec.workEndTime) {
            const [sH, sM] = rec.workStartTime.split(':').map(Number);
            const [eH, eM] = rec.workEndTime.split(':').map(Number);
            const base = new Date(dateStr + 'T00:00:00Z');
            const shiftStart = new Date(base); shiftStart.setUTCHours(sH - 3, sM, 0, 0);
            const shiftEnd = new Date(base);   shiftEnd.setUTCHours(eH - 3, eM, 0, 0);
            if (shiftEnd <= shiftStart) shiftEnd.setUTCDate(shiftEnd.getUTCDate() + 1);

            const preShift  = Math.max(0, Math.floor((Math.min(rec.clockOutTime.getTime(), shiftStart.getTime()) - rec.clockInTime.getTime()) / 60000));
            const postShift = Math.max(0, Math.floor((rec.clockOutTime.getTime() - Math.max(rec.clockInTime.getTime(), shiftEnd.getTime())) / 60000));
            const outsideShift = preShift + postShift;

            let intersectTotal = 0;
            for (const r of reqs) {
              const cap = (parseFloat(r.details?.totalHours ?? '0') || 0) * 60;
              const windowIntersect = this.calcWindowIntersect(rec.clockInTime, rec.clockOutTime, dateStr, r.details?.startTime, r.details?.endTime);
              intersectTotal += Math.min(Math.min(windowIntersect, outsideShift), cap);
            }
            overtimeWorkday = Math.min(intersectTotal, totalCapMin);
          }

          await this.prisma.$queryRawUnsafe(
            `UPDATE attendance.attendance_records
             SET "overtimeWorkdayMinutes" = $1, "overtimeHolidayMinutes" = $2,
                 "overtimeMinutes" = $3, "overtimeRequestId" = $4, "updatedAt" = NOW()
             WHERE id = $5`,
            overtimeWorkday, overtimeHoliday, overtimeWorkday + overtimeHoliday, firstReqId, rec.id,
          );
        } catch (err) {
          this.logger.error(`Overtime calc failed for ${rec.employeeId} on ${dateStr}: ${(err as any)?.message}`);
        }
      }
    } catch (err) {
      this.logger.error(`processOvertimeFromRequests failed for ${dateStr}: ${(err as any)?.message}`);
    }
  }

  /** Intersection in minutes between [clockIn, clockOut] and the request time window on a given date (times in Asia/Riyadh format "HH:mm") */
  private calcWindowIntersect(clockIn: Date, clockOut: Date, dateStr: string, windowStart?: string, windowEnd?: string): number {
    if (!windowStart || !windowEnd) return 0;
    const [wsH, wsM] = windowStart.split(':').map(Number);
    const [weH, weM] = windowEnd.split(':').map(Number);
    const base = new Date(dateStr + 'T00:00:00Z');
    const wStart = new Date(base); wStart.setUTCHours(wsH - 3, wsM, 0, 0);
    const wEnd   = new Date(base); wEnd.setUTCHours(weH - 3, weM, 0, 0);
    if (wEnd <= wStart) wEnd.setUTCDate(wEnd.getUTCDate() + 1);
    const start = Math.max(clockIn.getTime(), wStart.getTime());
    const end   = Math.min(clockOut.getTime(), wEnd.getTime());
    return Math.max(0, Math.floor((end - start) / 60000));
  }

  /**
   * جهازٌ يُحسب فاصلاً في يومٍ بعينه إذا لم تَصِل منه ولا بصمةٌ واحدة طوالَ ذلك اليوم.
   *
   * المعيارُ السابق كان «هل زامَن خلالَ آخرِ 4 ساعاتٍ من لحظةِ التشغيل؟»، والإغلاقُ
   * يعمل منتصفَ الليل بدمشق بينما آخرُ موظفٍ ينصرف نحوَ السادسة مساءً. و`lastSyncAt`
   * لا يتحرَّك إلا عند handshake أو رفعِ بصماتٍ فعلية — ونداءُ الجهازِ الدوريُّ كلَّ
   * عشرِ ثوانٍ (`GET /iclock/getrequest`) يرجع `OK` بلا أن يَمَسَّه — فكان كلُّ جهازٍ
   * سليمٍ يُحسب «فاصلاً» كلَّ ليلة، فتُكتَم كلُّ تنبيهاتِ الغياب بصمت.
   *
   * ويُقاس بعمود `timestamp` (وقتُ البصمةِ نفسِها، مخزَّنٌ UTC) لا بوقتِ وصولها، فجهازٌ
   * احتجزَ بصماتِه ورفعَها متأخّراً يبقى محسوباً شغّالاً في اليوم الذي عملَ فيه.
   * والمقصدُ الأصليُّ محفوظٌ كما هو: جهازٌ ميتٌ طوالَ اليوم لا تُبنى على صمتِه اتهاماتُ غياب.
   */
  private async getOfflineDeviceIdsForDate(dateStr: string): Promise<Set<string>> {
    try {
      const rows = (await this.prisma.$queryRawUnsafe(
        `SELECT d.id
         FROM biometric.biometric_devices d
         WHERE d."isActive" = true
           AND NOT EXISTS (
             SELECT 1 FROM biometric.raw_attendance_logs l
             WHERE l."deviceId" = d.id
               AND l.timestamp >= $1::date - INTERVAL '3 hours'
               AND l.timestamp <  $1::date + INTERVAL '21 hours'
           )`,
        dateStr,
      )) as Array<{ id: string }>;

      const offlineIds = new Set<string>(rows.map(r => r.id));
      if (offlineIds.size > 0) {
        this.logger.warn(`getOfflineDeviceIdsForDate(${dateStr}): ${offlineIds.size} device(s) sent no punch at all that day`);
      }
      return offlineIds;
    } catch {
      // الفشلُ يعني «لا جهازَ فاصل» ⇒ التنبيهاتُ تُرسَل، وهو الجانبُ الآمن
      return new Set<string>();
    }
  }

  private async getEmployeeLastDeviceMap(employeeIds: string[]): Promise<Map<string, string>> {
    if (employeeIds.length === 0) return new Map();
    try {
      const rows = (await this.prisma.$queryRawUnsafe(
        `SELECT DISTINCT ON ("employeeId") "employeeId", "deviceId"
         FROM biometric.raw_attendance_logs
         WHERE "employeeId" = ANY($1::text[])
         ORDER BY "employeeId", "createdAt" DESC`,
        employeeIds,
      )) as Array<{ employeeId: string; deviceId: string }>;
      return new Map(rows.map(r => [r.employeeId, r.deviceId]));
    } catch {
      return new Map();
    }
  }

  private isEmployeeDeviceOffline(
    employeeId: string,
    employeeDeviceMap: Map<string, string>,
    offlineDeviceIds: Set<string>,
  ): boolean {
    if (offlineDeviceIds.size === 0) return false;
    const deviceId = employeeDeviceMap.get(employeeId);
    if (!deviceId) return false; // لا يوجد جهاز معروف للموظف → نفترض الجهاز شغال ونبعت التنبيه
    return offlineDeviceIds.has(deviceId);
  }

  async auditLog(
    attendanceRecordId: string | null,
    employeeId: string,
    dateStr: string,
    action: string,
    source: string,
    notes: string,
    changedFields?: Record<string, { from: unknown; to: unknown }>,
  ) {
    try {
      await this.prisma.$queryRawUnsafe(
        `INSERT INTO attendance.attendance_computation_logs
           (id, "attendanceRecordId", "employeeId", date, action, source,
            "changedFields", "performedBy", notes, "createdAt")
         VALUES
           (gen_random_uuid(), $1, $2, $3::date, $4, $5, $6, 'SYSTEM', $7, NOW())`,
        attendanceRecordId ?? null,
        employeeId,
        dateStr,
        action,
        source,
        changedFields ? JSON.stringify(changedFields) : null,
        notes,
      );
    } catch {
      // audit log failure لا يوقف العملية الأساسية
    }
  }
}
