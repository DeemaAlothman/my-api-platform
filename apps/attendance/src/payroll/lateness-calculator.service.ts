import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/**
 * حاسبةُ التأخير والانصراف المبكر يوماً بيوم — نسخةٌ حرفيةٌ من منطق كشف الراتب
 * (payroll.service.ts → generateForEmployee، كتلة `unifiedPoolActive`)، بلا أي تعديلٍ
 * على ملف الرواتب نفسه.
 *
 * الغاية: أن تقول شاشةُ «تفصيل اليوم» والتنبيهُ الرقمَ نفسَه الذي يخصمه الراتب.
 * الكشفُ يحسب مجاميعَ الشهر فقط؛ هذه تُرجِع الشيءَ نفسَه موزَّعاً على الأيام.
 *
 * قراءةٌ فقط: لا تكتب في قاعدة البيانات شيئاً.
 *
 * ⚠️ أيُّ تعديلٍ على قواعد التأخير في الكشف يجب أن يُنقَل إلى هنا. والفحصُ
 * `GET /payroll/lateness-check` يقارن مجاميع هذه بالكشوف المحفوظة فيكشف أيَّ افتراق.
 */

const GRACE_PERIOD_MINUTES = 15;
// السقفُ نفسُه في PayrollService.DAILY_LATE_POOL_CAP — قرارُ الإدارة 2026-12-07
const DAILY_LATE_POOL_CAP = 15;
const BUSINESS_UTC_OFFSET_HOURS = 3;
const EXCLUDED_STATUSES = new Set(['ABSENT', 'WEEKEND', 'HOLIDAY', 'ON_LEAVE', 'ON_MISSION', 'REMOTE_WORK']);

export interface LatenessDay {
  date: string;
  recordId: string;
  /** التأخير من بداية الدوام (أو من منتصفه بإجازة نصف يوم صباحية) */
  lateMinutes: number;
  /** ما غطّته إجازةٌ ساعيةٌ يدويةٌ تبدأ مع الدوام */
  lateCoveredByLeave: number;
  /** التعويض بالبقاء بعد الدوام (حدُّه 15) */
  compensatedMinutes: number;
  /** ما ستره الرصيد الشهري من التأخير (حدُّه 15 باليوم) */
  balanceCoveredMinutes: number;
  /** ما سيُخصَم من التأخير */
  lateDeductibleMinutes: number;
  earlyLeaveMinutes: number;
  /** ما سيُخصَم من الانصراف المبكر — الرصيد لا يستره */
  earlyDeductibleMinutes: number;
  /** نقصُ الوردية المرنة عن حدّها الأدنى — يُعامَل انصرافاً مبكراً */
  flexShortfallMinutes: number;
  lateJustified: boolean;
  earlyJustified: boolean;
  /** المجموع الذي سيُخصَم عن اليوم */
  deductibleMinutes: number;
}

export interface LatenessMonth {
  active: boolean;
  poolMinutes: number;
  poolRemaining: number;
  days: LatenessDay[];
  totals: {
    correctedLateMinutes: number;
    correctedEarlyLeaveMinutes: number;
    lateOverLimitMinutes: number;
    earlyOverLimitMinutes: number;
    manualConsumedMinutes: number;
    manualOverflowMinutes: number;
  };
}

@Injectable()
export class LatenessCalculatorService {
  constructor(private prisma: PrismaService) {}

  async computeMonth(employeeId: string, year: number, month: number): Promise<LatenessMonth> {
    // نفس حدود الكشف حرفياً (payroll.service.ts → generate)
    const startDate = new Date(year, month - 1, 1);
    const endDate = new Date(year, month, 0);

    const empty: LatenessMonth = {
      active: false, poolMinutes: 0, poolRemaining: 0, days: [],
      totals: { correctedLateMinutes: 0, correctedEarlyLeaveMinutes: 0, lateOverLimitMinutes: 0, earlyOverLimitMinutes: 0, manualConsumedMinutes: 0, manualOverflowMinutes: 0 },
    };

    // الكشفُ يُصدر لغير الفاعل (مستقيل/موقوف) كشفاً صفرياً بلا أي حسم — فلا يُحسب له
    // تأخيرٌ هنا أيضاً، وإلا قالت الشاشةُ خصماً لا يقع (روان حموي، كانون الأول 2026).
    const empRows = (await this.prisma.$queryRawUnsafe(
      `SELECT "employmentStatus"::text AS status FROM users.employees WHERE id::text = $1 LIMIT 1`,
      employeeId,
    )) as Array<{ status: string }>;
    if (empRows[0] && empRows[0].status !== 'ACTIVE') return empty;

    const config = await (this.prisma as any).employeeAttendanceConfig.findUnique({ where: { employeeId } });
    const salaryLinked = config?.salaryLinked ?? true;

    const records: any[] = await (this.prisma as any).attendanceRecord.findMany({
      where: { employeeId, date: { gte: startDate, lte: endDate } },
    });

    const { scheduleAssignments, workStartTime: scheduleWorkStartTime, workEndTime: scheduleWorkEndTime, shiftType: scheduleShiftType } =
      await this.getAssignments(employeeId, startDate, endDate);

    const assignmentForDate = (d: Date) => {
      const t = new Date(d).getTime();
      for (let i = scheduleAssignments.length - 1; i >= 0; i--) {
        const a = scheduleAssignments[i];
        const from = new Date(a.effectiveFrom).getTime();
        const to = a.effectiveTo ? new Date(a.effectiveTo).getTime() : Infinity;
        if (t >= from && t <= to) return a;
      }
      return null;
    };

    const hasFixedAssignment = scheduleAssignments.some((a) => a.shiftType !== 'FLEXIBLE' && a.workStartTime && a.workEndTime);
    const hasFlexibleAssignment = scheduleAssignments.some((a) => a.shiftType === 'FLEXIBLE' && !!a.minimumWorkMinutes);
    const unifiedPoolActive = salaryLinked && (
      (scheduleShiftType !== 'FLEXIBLE' && !!scheduleWorkStartTime && !!scheduleWorkEndTime)
      || hasFixedAssignment || hasFlexibleAssignment
    );

    if (!unifiedPoolActive) return empty;

    const leavesWithType = await this.prisma.$queryRawUnsafe(`
      SELECT lr."startDate", lr."endDate", lr."isHourlyLeave", lr."durationHours", lr."isHalfDay",
             lt.code as "typeCode", lt."isPaid", COALESCE(lr.source, 'EMPLOYEE_REQUEST') as source
      FROM leaves.leave_requests lr
      JOIN leaves.leave_types lt ON lt.id = lr."leaveTypeId"
      WHERE lr."employeeId" = $1 AND lr.status = 'APPROVED'
        AND lr."deletedAt" IS NULL
        AND lr."startDate" <= $2 AND lr."endDate" >= $3
      ORDER BY lr."startDate" ASC
    `, employeeId, endDate, startDate) as Array<any>;

    const approvedLeaveDates = new Set<string>();
    const manualHourlyPoolEvents: Array<{ date: Date; minutes: number }> = [];
    for (const leave of leavesWithType) {
      if (!leave.isHourlyLeave) {
        const d = new Date(leave.startDate);
        const end = new Date(leave.endDate);
        while (d <= end) {
          if (d >= startDate && d <= endDate) approvedLeaveDates.add(d.toISOString().split('T')[0]);
          d.setDate(d.getDate() + 1);
        }
        continue;
      }
      if (leave.source === 'EARLY_LEAVE_AUTO' || leave.source === 'TARDINESS_AUTO') continue;
      if (leave.typeCode === 'HOURLY' && leave.isPaid) {
        manualHourlyPoolEvents.push({ date: new Date(leave.startDate), minutes: Math.round((leave.durationHours || 0) * 60) });
      }
    }

    const justifiedAutoLeaveDates = new Set<string>();
    const justifiedIncidents: Array<{ date: Date; alertType: string }> = await this.prisma.$queryRawUnsafe(`
      SELECT aa.date, aa."alertType"
      FROM attendance.attendance_justifications aj
      JOIN attendance.attendance_alerts aa ON aa.id = aj."alertId"
      WHERE aj."employeeId" = $1
        AND (
          aj.status IN ('HR_APPROVED', 'MANAGER_APPROVED')
          OR (aj.status = 'HR_APPROVED_WITH_DEDUCTION' AND EXISTS (
                SELECT 1 FROM public.audit_logs l
                WHERE l.resource = 'attendance_justification' AND l."resourceId" = aj.id
                  AND l.action IN ('ANNUAL_LEAVE_DEDUCTED', 'SICK_LEAVE_DEDUCTED')))
        )
        AND aa."alertType" IN ('LATE', 'EARLY_LEAVE')
        AND aa.date >= $2 AND aa.date <= $3
    `, employeeId, startDate, endDate);
    for (const inc of justifiedIncidents) {
      justifiedAutoLeaveDates.add(`${new Date(inc.date).toISOString().split('T')[0]}|${inc.alertType}`);
    }

    const singlePunchRecordIds = records
      .filter((r) => {
        if (EXCLUDED_STATUSES.has(r.status)) return false;
        if (!r.clockInTime || r.clockOutTime) return false;
        return Math.floor((Date.now() - new Date(r.date).getTime()) / 86400000) >= 2;
      })
      .map((r) => r.id);
    const singlePunchJustifiedIds = new Set<string>();
    if (singlePunchRecordIds.length > 0) {
      const sp: Array<{ attendanceRecordId: string }> = await this.prisma.$queryRawUnsafe(`
        SELECT aj."attendanceRecordId"
        FROM attendance.attendance_justifications aj
        WHERE aj."attendanceRecordId" = ANY($1::text[])
          AND (
            aj.status IN ('HR_APPROVED', 'MANAGER_APPROVED')
            OR (aj.status = 'HR_APPROVED_WITH_DEDUCTION' AND EXISTS (
                  SELECT 1 FROM public.audit_logs l
                  WHERE l.resource = 'attendance_justification' AND l."resourceId" = aj.id
                    AND l.action IN ('ANNUAL_LEAVE_DEDUCTED', 'SICK_LEAVE_DEDUCTED')))
          )
      `, singlePunchRecordIds);
      sp.forEach((j) => singlePunchJustifiedIds.add(j.attendanceRecordId));
    }

    const fixedRef = scheduleAssignments.find((a) => a.shiftType !== 'FLEXIBLE' && a.workStartTime && a.workEndTime);
    const refStartTime = scheduleWorkStartTime ?? fixedRef?.workStartTime ?? '09:00';
    const refEndTime = scheduleWorkEndTime ?? fixedRef?.workEndTime ?? '17:00';

    const timesForDate = (d: Date): { sh: number; sm: number; eh: number; em: number } | null => {
      const a = assignmentForDate(d);
      if (!a || a.shiftType === 'FLEXIBLE') return null;
      const t = new Date(d).getTime();
      const usable = a.timeHistory.filter((h) => h.workStartTime && h.workEndTime);
      let chosen = usable.find((h) => {
        const from = new Date(h.effectiveFrom).getTime();
        const to = h.effectiveTo ? new Date(h.effectiveTo).getTime() : Infinity;
        return t >= from && t < to;
      });
      if (!chosen) chosen = [...usable].reverse().find((h) => new Date(h.effectiveFrom).getTime() <= t) ?? usable[0];
      const startStr = chosen?.workStartTime ?? null;
      const endStr = chosen?.workEndTime ?? null;
      if (!startStr || !endStr) return null;
      const [sh, sm] = startStr.split(':').map(Number);
      const [eh, em] = endStr.split(':').map(Number);
      return { sh, sm, eh, em };
    };

    const hourlyTypeRows = await this.prisma.$queryRawUnsafe(`
      SELECT "maxHoursPerMonth" FROM leaves.leave_types WHERE code = 'HOURLY' AND "isActive" = true LIMIT 1
    `) as Array<{ maxHoursPerMonth: number | null }>;
    const poolMinutes = Number(hourlyTypeRows[0]?.maxHoursPerMonth ?? 2) * 60;
    let remainingPoolMinutes = poolMinutes;

    const manualHourlyLeaveRows: Array<{ date: Date; startTime: string; endTime: string; durationHours: number }> =
      await this.prisma.$queryRawUnsafe(`
        SELECT lr."startDate" as date, lr."startTime", lr."endTime", lr."durationHours"
        FROM leaves.leave_requests lr
        WHERE lr."employeeId" = $1 AND lr.status = 'APPROVED' AND lr."isHourlyLeave" = true
          AND (lr.source IS NULL OR lr.source = 'EMPLOYEE_REQUEST')
          AND lr."startDate" >= $2 AND lr."startDate" <= $3
          AND lr."startTime" IS NOT NULL AND lr."endTime" IS NOT NULL
      `, employeeId, startDate, endDate);
    const morningCoverageByDate = new Map<string, number>();
    const eveningCoverageByDate = new Map<string, number>();
    const slotsByDate = new Map<string, Array<{ start: string; end: string; minutes: number }>>();
    for (const leave of manualHourlyLeaveRows) {
      const dk = new Date(leave.date).toISOString().split('T')[0];
      if (!slotsByDate.has(dk)) slotsByDate.set(dk, []);
      slotsByDate.get(dk)!.push({ start: leave.startTime, end: leave.endTime, minutes: Math.round((leave.durationHours || 0) * 60) });
    }
    for (const [dk, slots] of slotsByDate) {
      const sorted = [...slots].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
      const blocks: Array<{ start: string; end: string; minutes: number }> = [];
      for (const slot of sorted) {
        const current = blocks[blocks.length - 1];
        if (current && slot.start <= current.end) {
          if (slot.end > current.end) current.end = slot.end;
          current.minutes += slot.minutes;
        } else {
          blocks.push({ ...slot });
        }
      }
      for (const block of blocks) {
        if (block.start <= refStartTime) morningCoverageByDate.set(dk, (morningCoverageByDate.get(dk) ?? 0) + block.minutes);
        if (block.end >= refEndTime) eveningCoverageByDate.set(dk, (eveningCoverageByDate.get(dk) ?? 0) + block.minutes);
      }
    }

    const halfDayLeaveByDate = new Map<string, 'MORNING' | 'AFTERNOON'>();
    const halfDayLeaveRows: Array<{ date: Date; halfDayPeriod: 'MORNING' | 'AFTERNOON' }> = await this.prisma.$queryRawUnsafe(`
      SELECT lr."startDate" as date, lr."halfDayPeriod"
      FROM leaves.leave_requests lr
      WHERE lr."employeeId" = $1 AND lr.status = 'APPROVED' AND lr."isHalfDay" = true
        AND lr."halfDayPeriod" IS NOT NULL
        AND lr."startDate" >= $2 AND lr."startDate" <= $3
    `, employeeId, startDate, endDate);
    for (const leave of halfDayLeaveRows) {
      halfDayLeaveByDate.set(new Date(leave.date).toISOString().split('T')[0], leave.halfDayPeriod);
    }

    const sortedRecords = [...records].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

    const dayMap = new Map<string, LatenessDay>();
    const dayOf = (r: any, dateKey: string): LatenessDay => {
      let d = dayMap.get(dateKey);
      if (!d) {
        d = {
          date: dateKey, recordId: r.id, lateMinutes: 0, lateCoveredByLeave: 0, compensatedMinutes: 0,
          balanceCoveredMinutes: 0, lateDeductibleMinutes: 0, earlyLeaveMinutes: 0, earlyDeductibleMinutes: 0,
          flexShortfallMinutes: 0, lateJustified: false, earlyJustified: false, deductibleMinutes: 0,
        };
        dayMap.set(dateKey, d);
      }
      return d;
    };

    type Ev = { date: Date; type: 'LATE' | 'EARLY' | 'MANUAL'; minutes: number; day?: LatenessDay };
    const poolEvents: Ev[] = [];
    let correctedLate = 0;
    let correctedEarly = 0;

    for (const r of sortedRecords) {
      if (!r.clockInTime) continue;
      if (EXCLUDED_STATUSES.has(r.status)) continue;
      const recDate = new Date(r.date);
      const dayTimes = timesForDate(recDate);
      if (!dayTimes) continue;
      let schedStart = new Date(Date.UTC(recDate.getUTCFullYear(), recDate.getUTCMonth(), recDate.getUTCDate(), dayTimes.sh - BUSINESS_UTC_OFFSET_HOURS, dayTimes.sm, 0, 0));
      let schedEnd = new Date(Date.UTC(recDate.getUTCFullYear(), recDate.getUTCMonth(), recDate.getUTCDate(), dayTimes.eh - BUSINESS_UTC_OFFSET_HOURS, dayTimes.em, 0, 0));
      if (schedEnd <= schedStart) schedEnd = new Date(schedEnd.getTime() + 24 * 60 * 60 * 1000);

      const dateKey = recDate.toISOString().split('T')[0];
      if (approvedLeaveDates.has(dateKey) && !halfDayLeaveByDate.has(dateKey)) continue;

      const dayMidTotalMin = Math.floor(((dayTimes.sh * 60 + dayTimes.sm) + (dayTimes.eh * 60 + dayTimes.em)) / 2);
      const dayMidH = Math.floor(dayMidTotalMin / 60);
      const dayMidM = dayMidTotalMin % 60;
      const halfDayPeriod = halfDayLeaveByDate.get(dateKey);
      if (halfDayPeriod === 'AFTERNOON') {
        schedEnd = new Date(Date.UTC(recDate.getUTCFullYear(), recDate.getUTCMonth(), recDate.getUTCDate(), dayMidH - BUSINESS_UTC_OFFSET_HOURS, dayMidM, 0, 0));
      } else if (halfDayPeriod === 'MORNING') {
        schedStart = new Date(Date.UTC(recDate.getUTCFullYear(), recDate.getUTCMonth(), recDate.getUTCDate(), dayMidH - BUSINESS_UTC_OFFSET_HOURS, dayMidM, 0, 0));
      }

      const clockIn = new Date(r.clockInTime);
      const clockOut = r.clockOutTime ? new Date(r.clockOutTime) : null;
      const morningCov = morningCoverageByDate.get(dateKey) ?? 0;

      if (!clockOut) {
        // بصمةٌ وحيدةٌ بعد منتصف الدوام بصمةُ خروج — لا تأخيرَ منها (كما في الكشف)
        const isExitPunch = clockIn.getTime() >= (schedStart.getTime() + schedEnd.getTime()) / 2;
        if (singlePunchJustifiedIds.has(r.id) && !isExitPunch) {
          const rawBefore = Math.round((clockIn.getTime() - schedStart.getTime()) / 60000);
          const spRawLate = Math.max(0, rawBefore - morningCov);
          const lateJustified = justifiedAutoLeaveDates.has(`${dateKey}|LATE`);
          const spChargeableLate = lateJustified ? 0 : spRawLate;
          const day = dayOf(r, dateKey);
          day.lateMinutes = Math.max(0, rawBefore);
          day.lateCoveredByLeave = Math.min(Math.max(0, rawBefore), morningCov);
          day.lateJustified = lateJustified;
          if (spChargeableLate > 0) {
            correctedLate += spChargeableLate;
            poolEvents.push({ date: recDate, type: 'LATE', minutes: spChargeableLate, day });
          }
        }
        continue;
      }

      const rawLateBeforeLeave = Math.max(0, Math.round((clockIn.getTime() - schedStart.getTime()) / 60000));
      const excessAtEnd = Math.max(0, Math.round((clockOut.getTime() - schedEnd.getTime()) / 60000));
      const rawEarlyLeaveBeforeLeave = Math.max(0, Math.round((schedEnd.getTime() - clockOut.getTime()) / 60000));
      const rawLate = Math.max(0, rawLateBeforeLeave - morningCov);
      const rawEarlyLeave = Math.max(0, rawEarlyLeaveBeforeLeave - (eveningCoverageByDate.get(dateKey) ?? 0));
      const isJustifiedLateDay = justifiedAutoLeaveDates.has(`${dateKey}|LATE`);
      const isJustifiedEarlyLeaveDay = justifiedAutoLeaveDates.has(`${dateKey}|EARLY_LEAVE`);
      const lateForgiven = Math.min(excessAtEnd, GRACE_PERIOD_MINUTES);
      const chargeableLate = isJustifiedLateDay ? 0 : Math.max(0, rawLate - lateForgiven);
      const chargeableEarlyLeave = isJustifiedEarlyLeaveDay ? 0 : rawEarlyLeave;
      correctedLate += chargeableLate;
      correctedEarly += chargeableEarlyLeave;

      if (rawLateBeforeLeave > 0 || rawEarlyLeaveBeforeLeave > 0) {
        const day = dayOf(r, dateKey);
        day.lateMinutes = rawLateBeforeLeave;
        day.lateCoveredByLeave = rawLateBeforeLeave - rawLate;
        day.compensatedMinutes = isJustifiedLateDay ? 0 : Math.min(rawLate, lateForgiven);
        day.earlyLeaveMinutes = rawEarlyLeave;
        day.lateJustified = isJustifiedLateDay;
        day.earlyJustified = isJustifiedEarlyLeaveDay;
        if (chargeableLate > 0) poolEvents.push({ date: recDate, type: 'LATE', minutes: chargeableLate, day });
        if (chargeableEarlyLeave > 0) poolEvents.push({ date: recDate, type: 'EARLY', minutes: chargeableEarlyLeave, day });
      }
    }

    for (const r of sortedRecords) {
      if (!r.clockInTime || !r.clockOutTime) continue;
      if (EXCLUDED_STATUSES.has(r.status)) continue;
      const flexAssign = assignmentForDate(new Date(r.date));
      if (flexAssign?.shiftType !== 'FLEXIBLE' || !flexAssign.minimumWorkMinutes) continue;
      const flexDate = new Date(r.date);
      const flexKey = flexDate.toISOString().split('T')[0];
      if (approvedLeaveDates.has(flexKey) && !halfDayLeaveByDate.has(flexKey)) continue;
      if (justifiedAutoLeaveDates.has(`${flexKey}|EARLY_LEAVE`)) continue;
      const flexRequired = Math.max(0, flexAssign.minimumWorkMinutes - (r.hourlyLeaveMinutes ?? 0));
      const flexWorked = r.netWorkedMinutes ?? r.workedMinutes ?? 0;
      const flexShortfall = Math.max(0, flexRequired - flexWorked);
      if (flexShortfall > 0) {
        const day = dayOf(r, flexKey);
        day.flexShortfallMinutes = flexShortfall;
        poolEvents.push({ date: flexDate, type: 'EARLY', minutes: flexShortfall, day });
      }
    }

    const typePriority: Record<'LATE' | 'EARLY' | 'MANUAL', number> = { LATE: 0, EARLY: 1, MANUAL: 2 };
    for (const ev of manualHourlyPoolEvents) poolEvents.push({ date: ev.date, type: 'MANUAL', minutes: ev.minutes });
    poolEvents.sort((a, b) => {
      const dateDiff = a.date.getTime() - b.date.getTime();
      return dateDiff !== 0 ? dateDiff : typePriority[a.type] - typePriority[b.type];
    });

    let lateOver = 0;
    let earlyOver = 0;
    let manualConsumed = 0;
    let manualOverflow = 0;
    for (const ev of poolEvents) {
      const poolEligible = ev.type === 'LATE' ? Math.min(ev.minutes, DAILY_LATE_POOL_CAP) : ev.type === 'EARLY' ? 0 : ev.minutes;
      const consumed = Math.min(poolEligible, remainingPoolMinutes);
      remainingPoolMinutes -= consumed;
      const overflow = ev.minutes - consumed;
      if (ev.type === 'LATE') {
        lateOver += overflow;
        if (ev.day) { ev.day.balanceCoveredMinutes += consumed; ev.day.lateDeductibleMinutes += overflow; }
      } else if (ev.type === 'EARLY') {
        earlyOver += overflow;
        if (ev.day) ev.day.earlyDeductibleMinutes += overflow;
      } else {
        manualConsumed += consumed;
        manualOverflow += overflow;
      }
    }

    const days = [...dayMap.values()]
      .map((d) => ({ ...d, deductibleMinutes: d.lateDeductibleMinutes + d.earlyDeductibleMinutes }))
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

    return {
      active: true,
      poolMinutes,
      poolRemaining: remainingPoolMinutes,
      days,
      totals: {
        correctedLateMinutes: correctedLate,
        correctedEarlyLeaveMinutes: correctedEarly,
        lateOverLimitMinutes: lateOver,
        earlyOverLimitMinutes: earlyOver,
        manualConsumedMinutes: manualConsumed,
        manualOverflowMinutes: manualOverflow,
      },
    };
  }

  /** نسخةٌ من getWorkingDaysInfo في الكشف — ما يلزم الحاسبةَ منها فقط */
  private async getAssignments(employeeId: string, startDate: Date, endDate: Date) {
    const schedule = await (this.prisma as any).employeeSchedule.findFirst({
      where: {
        employeeId, isActive: true, effectiveFrom: { lte: endDate },
        OR: [{ effectiveTo: null }, { effectiveTo: { gte: startDate } }],
      },
      include: { schedule: true },
    });

    let workStartTime: string | null = null;
    let workEndTime: string | null = null;
    if (schedule?.scheduleId) {
      const startDateStr = startDate.toISOString().split('T')[0];
      const endDateStr = endDate.toISOString().split('T')[0];
      const hist = (await this.prisma.$queryRawUnsafe(
        `SELECT "workStartTime", "workEndTime", "effectiveFrom", "effectiveTo"
         FROM attendance.work_schedule_time_history
         WHERE "scheduleId" = $1
           AND "effectiveFrom"::date <= $3::date
           AND ("effectiveTo" IS NULL OR "effectiveTo"::date > $2::date)
         ORDER BY "effectiveFrom" ASC`,
        schedule.scheduleId, startDateStr, endDateStr,
      )) as Array<{ workStartTime: string | null; workEndTime: string | null; effectiveFrom: Date }>;
      const atEnd = [...hist].reverse().find((h) => new Date(h.effectiveFrom) <= endDate) ?? hist[hist.length - 1];
      workStartTime = atEnd?.workStartTime ?? null;
      workEndTime = atEnd?.workEndTime ?? null;
    }

    const assignmentRows = await (this.prisma as any).employeeSchedule.findMany({
      where: {
        employeeId, effectiveFrom: { lte: endDate },
        OR: [{ effectiveTo: null }, { effectiveTo: { gte: startDate } }],
      },
      include: { schedule: true },
      orderBy: { effectiveFrom: 'asc' },
    });
    const ids = [...new Set(assignmentRows.map((a: any) => a.scheduleId as string))];
    type TimeRow = { scheduleId: string; workStartTime: string | null; workEndTime: string | null; effectiveFrom: Date; effectiveTo: Date | null };
    const timeRows: TimeRow[] = ids.length
      ? ((await this.prisma.$queryRawUnsafe(
          `SELECT "scheduleId", "workStartTime", "workEndTime", "effectiveFrom", "effectiveTo"
           FROM attendance.work_schedule_time_history
           WHERE "scheduleId"::text = ANY($1::text[])
           ORDER BY "effectiveFrom" ASC`,
          ids,
        )) as TimeRow[])
      : [];
    const scheduleAssignments = assignmentRows.map((a: any) => ({
      effectiveFrom: a.effectiveFrom as Date,
      effectiveTo: (a.effectiveTo ?? null) as Date | null,
      scheduleId: a.scheduleId as string,
      shiftType: (a.schedule?.shiftType ?? 'DAY') as string,
      minimumWorkMinutes: (a.schedule?.minimumWorkMinutes ?? null) as number | null,
      workStartTime: (a.schedule?.workStartTime ?? null) as string | null,
      workEndTime: (a.schedule?.workEndTime ?? null) as string | null,
      timeHistory: timeRows.filter((h) => h.scheduleId === a.scheduleId),
    }));
    return { scheduleAssignments, workStartTime, workEndTime, shiftType: (schedule?.schedule?.shiftType ?? 'DAY') as string };
  }

  /**
   * فحصٌ للقراءة فقط: يقارن مجاميعَ الحاسبة بالكشوف المحفوظة للشهر.
   * الكشفُ المولَّد قبل آخر تعديلٍ على بيانات الموظف قد يختلف لأنه قديم لا لأن الحاسبة خاطئة —
   * فيُرجَع وقتُ التوليد مع كل سطر.
   */
  async checkAgainstPayroll(year: number, month: number) {
    const payrolls: any[] = await (this.prisma as any).monthlyPayroll.findMany({
      where: { year, month },
      select: { employeeId: true, generatedAt: true, status: true, deductionBreakdown: true, salaryLinked: true, totalLateMinutesEffective: true },
    });
    const rows: any[] = [];
    for (const p of payrolls) {
      const bd = (p.deductionBreakdown ?? {}) as any;
      const stored = Number(bd?.hourlyLeave?.autoOverLimitMinutes ?? 0);
      const calc = await this.computeMonth(p.employeeId, year, month);
      const calcOver = calc.totals.lateOverLimitMinutes + calc.totals.earlyOverLimitMinutes;
      const daysSum = calc.days.reduce((s, d) => s + d.deductibleMinutes, 0);
      rows.push({
        employeeId: p.employeeId,
        generatedAt: p.generatedAt,
        active: calc.active,
        payrollOverLimitMinutes: stored,
        calculatorOverLimitMinutes: calcOver,
        perDaySum: daysSum,
        match: !calc.active || stored === calcOver,
        daysConsistent: daysSum === calcOver,
      });
    }
    const checked = rows.filter((r) => r.active);
    return {
      year, month,
      employees: rows.length,
      checked: checked.length,
      matched: checked.filter((r) => r.match).length,
      mismatched: checked.filter((r) => !r.match),
      perDayInconsistent: checked.filter((r) => !r.daysConsistent),
    };
  }
}
