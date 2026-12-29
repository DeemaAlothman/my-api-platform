import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { Response } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import { GeneratePayrollDto } from './dto/generate-payroll.dto';
import { sendExcel } from '../common/utils/excel.util';

@Injectable()
export class PayrollService {
  /**
   * أقصى ما يَستره الرصيدُ الشهريُّ من تأخيرِ يومٍ واحد — قرارُ الإدارة 2026-12-07.
   *
   * وهو نفسُ `GRACE_PERIOD_MINUTES` الذي يُمحى به التأخيرُ بالبقاء بعد الدوام، عن
   * قصد: ما يُمحى بالعمل هو ما يُستَر بالرصيد. وبقيا ثابتين منفصلين لأنهما قاعدتان
   * مختلفتان قد تَفترقان يوماً، فلا يُغيَّر أحدُهما ظنّاً أنه الآخر.
   *
   * ⚠️ مكتوبٌ مرّتين — هنا، وفي `daily-closure.service.ts` حيث يُستهلَك الرصيدُ
   * يومياً. فليُغيَّرا معاً، وإلا اختلفت الشاشةُ عن كشف الراتب.
   */
  private static readonly DAILY_LATE_POOL_CAP = 15;

  constructor(private prisma: PrismaService) {}

  // ==================== Generate ====================

  async generate(dto: GeneratePayrollDto) {
    const { year, month, departmentId, policyId } = dto;

    // جيب كل الموظفين (بما فيهم غير الفاعلين — لإظهار سطر صفر للمستقيلين)
    const empSql = departmentId
      ? `SELECT e.id, e."employeeNumber", e."departmentId", e."employmentStatus", e."dailyWage", e."separationDate"
         FROM users.employees e
         WHERE e."deletedAt" IS NULL AND e."departmentId" = $1`
      : `SELECT e.id, e."employeeNumber", e."departmentId", e."employmentStatus", e."dailyWage", e."separationDate"
         FROM users.employees e
         WHERE e."deletedAt" IS NULL`;
    const employees = (await this.prisma.$queryRawUnsafe(empSql, ...(departmentId ? [departmentId] : []))) as Array<{
      id: string; employeeNumber: string; departmentId: string;
      employmentStatus: string; dailyWage: string | null; separationDate: Date | null;
    }>;

    // جيب السياسة المحددة أو الافتراضية
    let policy: any = null;
    if (policyId) {
      policy = await this.prisma.deductionPolicy.findUnique({ where: { id: policyId } });
      if (!policy) throw new NotFoundException('سياسة الحسم غير موجودة');
    } else {
      policy = await this.prisma.deductionPolicy.findFirst({
        where: { isDefault: true, isActive: true },
      });
    }

    // نطاق الشهر
    const startDate = new Date(year, month - 1, 1);
    const endDate = new Date(year, month, 0);

    let generated = 0;
    let skipped = 0;
    let errors = 0;
    const results: any[] = [];

    for (const emp of employees) {
      try {
        // الموظف اللي انفكّ قبل بداية هذا الشهر ما يتولّدلو كشف أبداً. سابقاً كان يتولّدلو سطر
        // صفري بملاحظة "مستقيل" كل شهر للأبد، فيضل يظهر بجدول الرواتب وبملف الإكسل.
        // المستقيل خلال نفس شهر الكشف يبقى يتولّدلو كشف عادي.
        if (emp.employmentStatus !== 'ACTIVE' && emp.separationDate) {
          const sep = new Date(emp.separationDate);
          const sepKey = sep.getUTCFullYear() * 100 + (sep.getUTCMonth() + 1);
          if (sepKey < year * 100 + month) {
            results.push({ employeeId: emp.id, status: 'skipped', message: 'منفكّ قبل بداية هذا الشهر' });
            skipped++;
            continue;
          }
        }

        const existing = await this.prisma.monthlyPayroll.findUnique({
          where: { employeeId_year_month: { employeeId: emp.id, year, month } },
          select: { id: true, status: true },
        });

        if (existing?.status === 'CONFIRMED') {
          results.push({ employeeId: emp.id, status: 'skipped', message: 'Payroll already confirmed', payrollId: existing.id });
          skipped++;
          continue;
        }

        const result = await this.generateForEmployee(
          emp.id, year, month, startDate, endDate, policy,
          emp.employmentStatus, emp.dailyWage,
        );
        results.push({ employeeId: emp.id, status: 'ok', payrollId: result.id });
        generated++;
      } catch (err) {
        errors++;
        results.push({ employeeId: emp.id, status: 'error', message: (err as any).message });
      }
    }

    return { year, month, generated, skipped, errors, results };
  }

  private async generateForEmployee(
    employeeId: string,
    year: number,
    month: number,
    startDate: Date,
    endDate: Date,
    policy: any,
    employmentStatus: string,
    dailyWageRaw: string | null,
  ) {
    // B: كشف صفري للموظف غير الفاعل
    if (employmentStatus !== 'ACTIVE') {
      const zeroData: any = {
        employeeId, year, month,
        workingDays: 0, presentDays: 0, absentDays: 0, absentUnjustified: 0,
        lateDays: 0, totalLateMinutes: 0, earlyLeaveDays: 0, totalEarlyLeaveMinutes: 0,
        breakOverLimitMinutes: 0, overtimeMinutes: 0, totalWorkedMinutes: 0, netWorkedMinutes: 0,
        lateDeductionMinutes: 0, earlyLeaveDeductionMinutes: 0, breakDeductionMinutes: 0,
        absenceDeductionDays: 0, repeatLatePenaltyDays: 0, totalDeductionMinutes: 0,
        salaryLinked: false, status: 'DRAFT', generatedAt: new Date(),
        basicSalary: 0, allowancesTotal: 0, allowancesBreakdown: '{}',
        overtimePay: 0, deductionAmount: 0, absenceDeductionAmount: 0,
        bonusAmount: 0, penaltyAmount: 0, grossSalary: 0, netSalary: 0,
        roundedNetSalary: 0, currency: 'USD',
        dailyRate: 0, minuteRate: 0, overtimeRateMultiplier: 1.5,
        deductibleBaseSalary: 0, excludedAllowancesAmount: 0,
        totalLateMinutesGross: 0, totalLateMinutesEffective: 0, totalCompensationMinutes: 0,
        workingDaysInMonth: 0, employeeWorkingDays: 0, proRationFactor: 0,
        paidLeaveDays: 0, unpaidLeaveDays: 0, unpaidLeaveAmount: 0,
        sickLeaveDays: 0, hourlyLeaveMinutes: 0, hourlyLeaveAmount: 0,
        overtimeWorkdayMinutes: 0, overtimeWorkdayPay: 0,
        overtimeHolidayMinutes: 0, overtimeHolidayPay: 0,
        internalMissionDays: 0, internalMissionAmount: 0,
        externalMissionDays: 0, externalMissionAmount: 0,
        commissionAmount: 0, advanceDeduction: 0,
        otherDeductionAmount: 0, otherDeductionNotes: null,
        employmentStatusAtGenTime: employmentStatus,
        notes: 'مستقيل',
      };
      return this.prisma.monthlyPayroll.upsert({
        where: { employeeId_year_month: { employeeId, year, month } },
        create: zeroData,
        update: { employmentStatusAtGenTime: employmentStatus, notes: 'مستقيل' },
      });
    }

    // I: احفظ الخصومات اليدوية من مسودة موجودة
    const existingPayroll = await this.prisma.monthlyPayroll.findUnique({
      where: { employeeId_year_month: { employeeId, year, month } },
      select: { otherDeductionAmount: true, otherDeductionNotes: true, status: true },
    });
    const otherDeductionAmount = existingPayroll?.status === 'DRAFT'
      ? Number(existingPayroll.otherDeductionAmount ?? 0)
      : 0;
    const otherDeductionNotes = existingPayroll?.status === 'DRAFT'
      ? existingPayroll.otherDeductionNotes ?? null
      : null;

    // إعدادات الحضور-راتب
    const config = await this.prisma.employeeAttendanceConfig.findUnique({
      where: { employeeId },
    });
    const salaryLinked = config?.salaryLinked ?? true;
    const allowedBreakMinutes = config?.allowedBreakMinutes ?? 60;

    // سجلات الحضور للشهر
    const records = await this.prisma.attendanceRecord.findMany({
      where: {
        employeeId,
        date: { gte: startDate, lte: endDate },
      },
      include: { breaks: true },
    });

    // أيام العمل من الجدول الزمني
    const {
      count: workingDays, workDaysArray, dailyWorkMinutes,
      workStartTime: scheduleWorkStartTime, workEndTime: scheduleWorkEndTime,
      lateToleranceMin: scheduleLateToleranceMin, shiftType: scheduleShiftType,
      minimumWorkMinutes: scheduleMinimumWorkMinutes,
      scheduleEffectiveFrom,
      scheduleTimeHistory,
      scheduleAssignments,
    } = await this.getWorkingDaysInfo(employeeId, startDate, endDate);

    // الوردية السارية في يومٍ بعينه. قبل هذا كان الشهر كله يُقاس بالإسناد النشط
    // وحده، فمن تبدّلت ورديته في منتصف الشهر قيست أيامه الأولى بوردية لاحقة لا
    // تنتمي إليها. بإسنادٍ واحد يُرجَع هو نفسه لكل يوم يشمله، فنتيجة من لم تتبدّل
    // ورديته لا تتغيّر بشيء.
    //
    // يوم لا يشمله أي إسناد (ما قبل التعيين، أو تاريخ أُزيل) يُرجِع null فلا
    // يُحاسَب بوردية ليست له — وهو ما كان يفعله الشرط السابق على scheduleEffectiveFrom.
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

    // كتلة إعادة حساب الوردية الثابتة تعمل متى كان في الشهر يومٌ على وردية ثابتة،
    // لا متى كان الإسناد النشط ثابتاً — فالشهر المختلط فيه النوعان معاً.
    const hasFixedAssignment = scheduleAssignments.some(
      (a) => a.shiftType !== 'FLEXIBLE' && a.workStartTime && a.workEndTime,
    );
    // الوردية المرنة التزامٌ كبقية الورديات، حدُّه عددُ ساعات لا وقتُ حضور. فالنقص
    // عنه يدخل الرصيد المشترك ويُخصَم ما تجاوزه — وإلا كان صاحبُها وحده بلا حسم
    // مهما نقص، بينما يُخصَم من زميله على الدقيقة.
    const hasFlexibleAssignment = scheduleAssignments.some(
      (a) => a.shiftType === 'FLEXIBLE' && !!a.minimumWorkMinutes,
    );
    const unifiedPoolActive = salaryLinked && (
      (scheduleShiftType !== 'FLEXIBLE' && !!scheduleWorkStartTime && !!scheduleWorkEndTime)
      || hasFixedAssignment || hasFlexibleAssignment
    );

    // إجماليات مصحَّحة ومتّسقة (نفس معادلة صفحة سجل الحضور بالضبط) — تُستخدم لاستبدال حقلي
    // totalLateMinutesEffective/totalEarlyLeaveMinutes القديمين وقت الحفظ، عشان يطابق الإكسل
    // ما يظهر بصفحة العرض تماماً. تُملأ لاحقاً بالكتلتين المخصَّصتين للتأخير والانصراف المبكر.
    const payrollCorrections: { correctedTotalLateMinutes?: number; correctedTotalEarlyLeaveMinutes?: number } = {};

    // D: جلب الإجازات المعتمدة مع نوعها (يحل محل استعلامَي approvedLeaves و unpaidDailyLeaves القديمَيْن)
    const leavesWithType = await this.prisma.$queryRawUnsafe(`
      SELECT lr."startDate", lr."endDate", lr."totalDays",
             lr."isHourlyLeave", lr."durationHours", lr."deductionInfo",
             lr."startTime", lr."endTime", lr."isHalfDay",
             lt.code as "typeCode", lt."isPaid", lt."nameAr" as "typeName",
             lt."maxHoursPerMonth",
             COALESCE(lr.source, 'EMPLOYEE_REQUEST') as source
      FROM leaves.leave_requests lr
      JOIN leaves.leave_types lt ON lt.id = lr."leaveTypeId"
      WHERE lr."employeeId" = $1 AND lr.status = 'APPROVED'
        AND lr."deletedAt" IS NULL
        AND lr."startDate" <= $2 AND lr."endDate" >= $3
      ORDER BY lr."startDate" ASC
    `, employeeId, endDate, startDate) as Array<{
      startDate: Date; endDate: Date; totalDays: number;
      isHourlyLeave: boolean; durationHours: number | null;
      deductionInfo: { overLimitHours?: number } | null;
      startTime: string | null; endTime: string | null; isHalfDay: boolean | null;
      typeCode: string; isPaid: boolean; typeName: string;
      maxHoursPerMonth: number | null; source: string;
    }>;

    // بناء مجموعة أيام الإجازات (للاستثناء من الغياب) + تصنيف الإجازات
    const approvedLeaveDates = new Set<string>();
    // أيام إجازة يوم كامل معتمدة (بلا نصف اليوم) — اليوم فيها مغطّى بالإجازة مهما كانت البصمة
    const fullDayLeaveDates = new Set<string>();
    let paidLeaveDays = 0;
    let unpaidLeaveDays = 0;
    let sickLeaveDays = 0;
    // إجازة ساعية مدفوعة بطلب موظف (لا تُحسم)
    let paidHourlyLeaveMinutes = 0;
    // إجازة ساعية غير مدفوعة (تُحسم)
    let unpaidHourlyLeaveMinutes = 0;
    // تعويض تأخير تلقائي من الرصيد (لا تُحسم — مدفوعة)
    let tardinessOffsetMinutesPayroll = 0;
    // دقائق الإجازة التلقائية التي تجاوزت الحد الشهري (تُحسم وتظهر في W)
    let autoLeaveOverLimitMinutes = 0;
    let totalUnpaidDailyDays = 0;
    // الدقائق المجانية من TARDINESS_AUTO فقط (لحساب الفجوة غير المحسومة لاحقاً)
    let tardinessAutoFreeMinutes = 0;
    // دقائق TARDINESS_AUTO التي تجاوزت الحد (موجودة أصلاً في autoLeaveOverLimitMinutes)
    let tardinessAutoOverLimitMinutes = 0;
    // دقائق EARLY_LEAVE_AUTO التي تجاوزت الحد (موجودة أصلاً في autoLeaveOverLimitMinutes)
    let earlyLeaveAutoOverLimitMinutes = 0;

    // تتبع الساعات المستخدمة لكل نوع إجازة ساعية لحساب الزيادة عن الحد الشهري ديناميكياً
    // hourlyUsedByType: للإجازات اليدوية من نوع غير HOURLY فقط — autoHourlyUsedByType: للإجازات
    // التلقائية (تأخير/خروج مبكر). إجازات نوع HOURLY اليدوية تُجمَّع بمصفوفة منفصلة (تحت) لتُستهلك
    // من نفس الرصيد المشترك مع التأخير/الخروج المبكر بترتيب زمني موحّد — بدل رصيد مستقل مضاعَف
    // (مؤكَّد بحالة حقيقية: موظفة عندها إجازة ساعية يدوية بمنتصف اليوم + تأخير حقيقي بنفس الشهر،
    // كانت كل حالة تاخذ رصيد 120 دقيقة لحالها، بمجموع 240 دقيقة بدل 120 المفروضة)
    const hourlyUsedByType     = new Map<string, number>();
    const autoHourlyUsedByType = new Map<string, number>();
    const manualHourlyPoolEvents: Array<{ date: Date; minutes: number }> = [];

    // عدد أيام الإجازة التي تقع فعلاً داخل فترة الراتب (لإصلاح إجازات تمتد عبر شهرين)
    const calcOverlapDays = (ls: Date, le: Date): number => {
      const s = ls < startDate ? startDate : ls;
      const e = le > endDate ? endDate : le;
      if (s > e) return 0;
      let n = 0;
      const d = new Date(s);
      while (d <= e) { n++; d.setDate(d.getDate() + 1); }
      return n;
    };

    // التبريرات المعتمدة بالكامل (HR_APPROVED / MANAGER_APPROVED) على تأخير أو انصراف مبكر —
    // أيام عليها هيك تبرير يجب أن تُستثنى تماماً من حساب رصيد الساعتين الشهري المشترك (لا تُحسب
    // كمستهلكة ولا كمتجاوزة)، لأن التبرير المعتمد يعني صفر أثر لهذا اليوم إطلاقاً — بما فيه استهلاك
    // الرصيد الذي يفترض أن يبقى متاحاً كاملاً لأيام أخرى غير مبررة بنفس الشهر
    const justifiedAutoLeaveDates = new Set<string>();
    if (salaryLinked) {
      const justifiedIncidents: Array<{ date: Date; alertType: string }> = await this.prisma.$queryRawUnsafe(`
        SELECT aa.date, aa."alertType"
        FROM attendance.attendance_justifications aj
        JOIN attendance.attendance_alerts aa ON aa.id = aj."alertId"
        WHERE aj."employeeId" = $1
          AND (
            aj.status IN ('HR_APPROVED', 'MANAGER_APPROVED')
            -- موافقةٌ مع خصمٍ من رصيد السنوية/المرضية: الرصيدُ بديلٌ عن الراتب (hrReview)
            OR (aj.status = 'HR_APPROVED_WITH_DEDUCTION' AND EXISTS (
                  SELECT 1 FROM public.audit_logs l
                  WHERE l.resource = 'attendance_justification' AND l."resourceId" = aj.id
                    AND l.action IN ('ANNUAL_LEAVE_DEDUCTED', 'SICK_LEAVE_DEDUCTED')))
          )
          AND aa."alertType" IN ('LATE', 'EARLY_LEAVE')
          AND aa.date >= $2 AND aa.date <= $3
      `, employeeId, startDate, endDate);
      for (const inc of justifiedIncidents) {
        const dateKey: string = new Date(inc.date).toISOString().split('T')[0];
        justifiedAutoLeaveDates.add(`${dateKey}|${inc.alertType}`);
      }
    }

    for (const leave of leavesWithType) {
      if (!leave.isHourlyLeave) {
        const d = new Date(leave.startDate);
        const end = new Date(leave.endDate);
        while (d <= end) {
          if (d >= startDate && d <= endDate) {
            approvedLeaveDates.add(d.toISOString().split('T')[0]);
            if (!leave.isHalfDay) fullDayLeaveDates.add(d.toISOString().split('T')[0]);
          }
          d.setDate(d.getDate() + 1);
        }
      }

      if (leave.isHourlyLeave) {
        if (leave.source === 'EARLY_LEAVE_AUTO' || leave.source === 'TARDINESS_AUTO') {
          // كلا المصدرين (تأخير وانصراف مبكر تلقائي) مبنيّان على lateMinutes/earlyLeaveMinutes
          // الخام من محرك الحضور الأساسي — خلل توقيت مؤكَّد (فحص فاطمة الخلف) يجعلها غير موثوقة
          // وغير متّسقة عبر الأيام لنفس الموظف. نستثنيهما بالكامل هنا، ونعيد حساب التأخير
          // والانصراف المبكر بأكملهما (بما فيها استهلاك الرصيد المشترك) بشكل مستقل ومتّسق أدناه،
          // من وقت البصمة الخام مباشرة، بقاعدة سماحية موحّدة (تعويض بحد أقصى) لكلا الجانبين.
          continue;
        }
        const minutes = Math.round((leave.durationHours || 0) * 60);
        // كل إجازة يدوية من نوع HOURLY (نفس النوع اللي منه رصيد التأخير/الخروج المبكر) — سواء
        // بأول الدوام أو آخره أو منتصفه — تُجمَّع هون فقط، وتُستهلك لاحقاً من **رصيد واحد مشترك**
        // بترتيب زمني موحّد (أدناه) مع التأخير والخروج المبكر. الحد الشهري (ساعتان) واحد للجميع.
        //
        // ملاحظة: لا يوجد حساب مزدوج مع "التغطية" (إلغاء تأخير/خروج اليوم نفسه بإجازة تلامس حدود
        // الدوام)، لأن التغطية لا تستهلك الرصيد — هي فقط تُصفّر دقائق الحادثة الخام، والإجازة
        // تستهلك مدتها من الرصيد مرة واحدة. مثال: إجازة 60 دقيقة بنهاية الدوام + خروج فعلي قبل
        // 100 دقيقة ⇒ تغطية تترك 40 دقيقة خروج مبكر، والرصيد يتحمّل 60 + 40 = 100 دقيقة، وهي
        // بالضبط مدة الغياب الفعلية.
        //
        // الشرط الوحيد: أن يكون رصيد التأخير/الخروج المبكر المشترك سيُحسب أصلاً لهذا الموظف
        // (نفس شرط الكتلة الموحّدة تماماً)؛ غير ذلك (وردية مرنة أو موظف غير مرتبط براتب) تبقى
        // الإجازة على المسار القديم المستقل أدناه حتى لا تُفقد معالجتها.
        if (
          leave.typeCode === 'HOURLY' && leave.isPaid && unifiedPoolActive
        ) {
          manualHourlyPoolEvents.push({ date: new Date(leave.startDate), minutes });
          continue;
        }
        // حساب الزيادة عن الحد الشهري ديناميكياً (يتجاوز deductionInfo المخزونة إذا كانت null)
        const maxHoursPerMonth = leave.maxHoursPerMonth ?? null;
        let overLimitMinutes = 0;
        if (leave.isPaid && maxHoursPerMonth !== null && maxHoursPerMonth > 0) {
          // الإجازات التلقائية (تأخير/خروج مبكر) تُتابَع في رصيد منفصل لئلا تستهلك من حصة الإجازات اليدوية
          const isAutoLeave = leave.source === 'TARDINESS_AUTO' || leave.source === 'EARLY_LEAVE_AUTO';
          const trackingMap = isAutoLeave ? autoHourlyUsedByType : hourlyUsedByType;
          const usedHours = trackingMap.get(leave.typeCode) ?? 0;
          const maxMinutes = maxHoursPerMonth * 60;
          const usedMinutes = usedHours * 60;
          if (usedMinutes >= maxMinutes) {
            overLimitMinutes = minutes;
          } else if (usedMinutes + minutes > maxMinutes) {
            overLimitMinutes = (usedMinutes + minutes) - maxMinutes;
          }
          trackingMap.set(leave.typeCode, usedHours + (leave.durationHours || 0));
        } else if (!leave.isPaid) {
          overLimitMinutes = minutes;
        }
        const freeMinutes = minutes - overLimitMinutes;
        if (leave.source === 'TARDINESS_AUTO' || leave.source === 'EARLY_LEAVE_AUTO') {
          tardinessOffsetMinutesPayroll += freeMinutes;   // ضمن الحد — بدون حسم
          autoLeaveOverLimitMinutes += overLimitMinutes;  // تجاوز الحد — يُحسم ويظهر في W
          if (leave.source === 'TARDINESS_AUTO') {
            tardinessAutoFreeMinutes += freeMinutes;
            tardinessAutoOverLimitMinutes += overLimitMinutes;
          } else {
            earlyLeaveAutoOverLimitMinutes += overLimitMinutes;
          }
        } else if (leave.isPaid) {
          paidHourlyLeaveMinutes += freeMinutes;
          unpaidHourlyLeaveMinutes += overLimitMinutes;
        } else {
          unpaidHourlyLeaveMinutes += minutes;
        }
        continue;
      }
      if (leave.typeCode === 'SICK') {
        sickLeaveDays += calcOverlapDays(new Date(leave.startDate), new Date(leave.endDate));
        continue;
      }
      if (leave.typeCode === 'UNPAID_DAILY') {
        totalUnpaidDailyDays += await this.unpaidLeaveDaysInPeriod(leave, startDate, endDate, workDaysArray);
        continue;
      }
      if (leave.typeCode === 'UNPAID' || !leave.isPaid) {
        unpaidLeaveDays += await this.unpaidLeaveDaysInPeriod(leave, startDate, endDate, workDaysArray);
        continue;
      }
      if (leave.typeName === 'إجازة سنوية') continue; // السنوية لها عمود منفصل
      paidLeaveDays += calcOverlapDays(new Date(leave.startDate), new Date(leave.endDate));
    }
    // إعادة حساب التأخير والانصراف المبكر بأكملهما بشكل مستقل ومتّسق (حلقة واحدة موحّدة) — استبدال
    // كامل لما كان يعتمد على lateMinutes/earlyLeaveMinutes وكل الحقول المشتقة منها المخزَّنة بمحرك
    // الحضور الأساسي (tardinessPendingDeductionMinutes، earlyLeavePendingDeductionMinutes،
    // TARDINESS_AUTO/EARLY_LEAVE_AUTO) — غير موثوقة بسبب خلل توقيت مؤكَّد (فحص شامل لسجل فاطمة
    // الخلف: نفس الأيام أعطت نتائج مختلفة عبر الوقت لنفس البيانات).
    //
    // القاعدة (بطلب صريح): سماحية موحّدة (GRACE_PERIOD_MINUTES) تُستخدم كـ"حد أقصى" للتعويض بين
    // وقت الدخول والخروج — لا تعويض غير محدود. مثال: جا متأخر 60 دقيقة وبقي بعد الدوام 60 دقيقة →
    // ينسامح منها 15 دقيقة بس (الحد الأقصى)، والباقي (45) يُحسم. نفس القاعدة بالضبط للانصراف
    // المبكر (الحضور المبكر يعوّض بحد أقصى GRACE_PERIOD_MINUTES دقيقة). بعد هذا السقف، الباقي
    // يُستهلك من رصيد الساعتين الشهري المشترك (التأخير أولاً، ثم الانصراف المبكر بالباقي)، ويُحسم
    // فقط ما تجاوز الرصيد. صفر تعديل على أي بيانات مخزَّنة — حساب بالذاكرة وقت التوليد فقط، يؤثر
    // على كشوف DRAFT حصراً.
    // تبريرات أيام البصمة الواحدة — تُقرأ قبل كتلة إعادة الحساب لأن التأخير فيها
    // يتوقف على اعتماد التبرير
    const singlePunchRecordIds = records
      .filter(r => {
        if (['ABSENT', 'WEEKEND', 'HOLIDAY', 'ON_LEAVE', 'ON_MISSION', 'REMOTE_WORK'].includes(r.status)) return false;
        if (!(r as any).clockInTime || (r as any).clockOutTime) return false;
        return Math.floor((Date.now() - new Date(r.date).getTime()) / 86400000) >= 2;
      })
      .map(r => r.id);
    const singlePunchJustifiedIds = new Set<string>();
    if (singlePunchRecordIds.length > 0) {
      const spJustifications: Array<{ attendanceRecordId: string }> = await this.prisma.$queryRawUnsafe(`
        SELECT aj."attendanceRecordId"
        FROM attendance.attendance_justifications aj
        WHERE aj."attendanceRecordId" = ANY($1::text[])
          AND (
            aj.status IN ('HR_APPROVED', 'MANAGER_APPROVED')
            -- موافقةٌ مع خصمٍ من رصيد السنوية/المرضية: الرصيدُ بديلٌ عن الراتب (hrReview)
            OR (aj.status = 'HR_APPROVED_WITH_DEDUCTION' AND EXISTS (
                  SELECT 1 FROM public.audit_logs l
                  WHERE l.resource = 'attendance_justification' AND l."resourceId" = aj.id
                    AND l.action IN ('ANNUAL_LEAVE_DEDUCTED', 'SICK_LEAVE_DEDUCTED')))
          )
      `, singlePunchRecordIds);
      spJustifications.forEach(j => singlePunchJustifiedIds.add(j.attendanceRecordId));
    }

    if (unifiedPoolActive) {
      const GRACE_PERIOD_MINUTES = 15;
      const BUSINESS_UTC_OFFSET_HOURS = 3; // خادم الحاوية UTC صافٍ، بينما أوقات الجدول محلية (UTC+3) — مؤكَّد
      const excludedStatusesForAttendanceRecalc = new Set(['ABSENT', 'WEEKEND', 'HOLIDAY', 'ON_LEAVE', 'ON_MISSION', 'REMOTE_WORK']);
      // أوقات مرجعية عامة للشهر. قد يكون الإسناد النشط وردية مرنة بلا أوقات بينما
      // أيام الشهر الأولى على وردية ثابتة، فتُؤخذ أوقات أول إسناد ثابت في الشهر.
      const fixedRef = scheduleAssignments.find(
        (a) => a.shiftType !== 'FLEXIBLE' && a.workStartTime && a.workEndTime,
      );
      const refStartTime = scheduleWorkStartTime ?? fixedRef?.workStartTime ?? '09:00';
      const refEndTime = scheduleWorkEndTime ?? fixedRef?.workEndTime ?? '17:00';
      const [schedStartH, schedStartM] = refStartTime.split(':').map(Number);
      const [schedEndH, schedEndM] = refEndTime.split(':').map(Number);

      // أوقات وردية اليوم المطلوب: أولاً وردِيّته هو (لا وردية آخر الشهر)، ثم
      // الفترة الزمنية السارية فيه من تاريخ أوقات تلك الوردية.
      //
      // تُرجِع null في ثلاث حالات لا تُحاسَب فيها: لا إسناد يشمل اليوم، أو إسنادُه
      // وردية مرنة (لها كتلتها الخاصة أدناه)، أو لا أوقات مسجَّلة لها إطلاقاً.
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
        // بلا فترة تشمل اليوم: أحدث فترة تسبقه، وإلا أقدم فترة مسجَّلة
        if (!chosen) {
          chosen = [...usable].reverse().find((h) => new Date(h.effectiveFrom).getTime() <= t) ?? usable[0];
        }
        // لا يُلجأ إلى القيمة الحيّة في work_schedules: تعديل وقت الوردية لاحقاً
        // يسري حينها بأثر رجعي على رواتب مضت. وبلا تاريخ أوقات مسجَّل لا يُحاسَب
        // اليوم إطلاقاً — وهو ما كان يجري قبل هذا الإصلاح حرفياً.
        const startStr = chosen?.workStartTime ?? null;
        const endStr = chosen?.workEndTime ?? null;
        if (!startStr || !endStr) return null;
        const [sh, sm] = startStr.split(':').map(Number);
        const [eh, em] = endStr.split(':').map(Number);
        return { sh, sm, eh, em };
      };

      const hourlyTypeRows = await this.prisma.$queryRawUnsafe(`
        SELECT "maxHoursPerMonth" FROM leaves.leave_types
        WHERE code = 'HOURLY' AND "isActive" = true LIMIT 1
      `) as Array<{ maxHoursPerMonth: number | null }>;
      const maxHoursPerMonth = Number(hourlyTypeRows[0]?.maxHoursPerMonth ?? 2);
      let remainingPoolMinutes = maxHoursPerMonth * 60;

      // إجازة ساعية يدوية معتمدة (طلبها الموظف بنفسه) تُغطّي بداية أو نهاية الدوام الرسمي بالضبط —
      // تُطرح كاملة من التأخير/الخروج المبكر الخام قبل أي حساب، لأنها غياب معتمد رسمياً وليست
      // "خروج مبكر" أو "تأخير" حقيقي. مؤكَّد بحالة حقيقية: إجازة ساعية 16:00-18:00 (تطابق نهاية
      // الدوام 18:00) اعتُبرت خطأً 109 دقيقة "خروج مبكر" قبل هذا الإصلاح.
      const manualHourlyLeaveRows: Array<{ date: Date; startTime: string; endTime: string; durationHours: number }> =
        await this.prisma.$queryRawUnsafe(`
          SELECT lr."startDate" as date, lr."startTime", lr."endTime", lr."durationHours"
          FROM leaves.leave_requests lr
          WHERE lr."employeeId" = $1 AND lr.status = 'APPROVED' AND lr."isHourlyLeave" = true
            AND (lr.source IS NULL OR lr.source = 'EMPLOYEE_REQUEST')
            AND lr."startDate" >= $2 AND lr."startDate" <= $3
            AND lr."startTime" IS NOT NULL AND lr."endTime" IS NOT NULL
        `, employeeId, startDate, endDate);
      // تُدمج شرائح نفس اليوم المتتالية (بدون فجوة) كوحدة واحدة قبل مقارنتها بحدود الدوام —
      // لأن الموظف قد يقدّم الفترة نفسها على أكثر من طلب. مؤكَّد بحالة حقيقية: طلبان 16:00-17:00
      // و17:00-18:00 لدوام ينتهي 18:00؛ الأول وحده لا يلامس النهاية فكان يُهمَل من التغطية،
      // بينما مجموعهما 16:00-18:00 يغطّي نهاية الدوام بالكامل.
      const morningCoverageByDate = new Map<string, number>();
      const eveningCoverageByDate = new Map<string, number>();
      const slotsByDate = new Map<string, Array<{ start: string; end: string; minutes: number }>>();
      for (const leave of manualHourlyLeaveRows) {
        const dk = new Date(leave.date).toISOString().split('T')[0];
        if (!slotsByDate.has(dk)) slotsByDate.set(dk, []);
        slotsByDate.get(dk)!.push({
          start: leave.startTime,
          end: leave.endTime,
          minutes: Math.round((leave.durationHours || 0) * 60),
        });
      }
      for (const [dk, slots] of slotsByDate) {
        const sorted = [...slots].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
        const blocks: Array<{ start: string; end: string; minutes: number }> = [];
        for (const slot of sorted) {
          const current = blocks[blocks.length - 1];
          // متتالية أو متداخلة ⇒ تُضَم للكتلة الحالية
          if (current && slot.start <= current.end) {
            if (slot.end > current.end) current.end = slot.end;
            current.minutes += slot.minutes;
          } else {
            blocks.push({ ...slot });
          }
        }
        for (const block of blocks) {
          if (block.start <= refStartTime) {
            morningCoverageByDate.set(dk, (morningCoverageByDate.get(dk) ?? 0) + block.minutes);
          }
          if (block.end >= refEndTime) {
            eveningCoverageByDate.set(dk, (eveningCoverageByDate.get(dk) ?? 0) + block.minutes);
          }
        }
      }

      // إجازة نصف يوم معتمدة (صبح أو بعد الظهر): نص الدوام المطلوب لهذا اليوم يصير حتى منتصف
      // الدوام فقط، مش الوقت الكامل — لأنها إجازة معتمدة رسمياً على النصف الثاني. مؤكَّد بحالة
      // حقيقية: موظفة عندها إجازة نصف يوم بعد الظهر اعتُبر خروجها بعد إنهاء الصبح "خروج مبكر"
      // بمقارنته بنهاية الدوام الكامل (256 دقيقة) بدل منتصف الدوام (~30 دقيقة فقط).
      const halfDayLeaveByDate = new Map<string, 'MORNING' | 'AFTERNOON'>();
      const halfDayLeaveRows: Array<{ date: Date; halfDayPeriod: 'MORNING' | 'AFTERNOON' }> =
        await this.prisma.$queryRawUnsafe(`
          SELECT lr."startDate" as date, lr."halfDayPeriod"
          FROM leaves.leave_requests lr
          WHERE lr."employeeId" = $1 AND lr.status = 'APPROVED' AND lr."isHalfDay" = true
            AND lr."halfDayPeriod" IS NOT NULL
            AND lr."startDate" >= $2 AND lr."startDate" <= $3
        `, employeeId, startDate, endDate);
      for (const leave of halfDayLeaveRows) {
        const dk = new Date(leave.date).toISOString().split('T')[0];
        halfDayLeaveByDate.set(dk, leave.halfDayPeriod);
      }
      const midShiftTotalMin = Math.floor(((schedStartH * 60 + schedStartM) + (schedEndH * 60 + schedEndM)) / 2);
      const midShiftH = Math.floor(midShiftTotalMin / 60);
      const midShiftM = midShiftTotalMin % 60;

      const sortedRecords = [...records].sort(
        (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime(),
      );

      let correctedTotalLateMinutes = 0;
      let correctedTotalEarlyLeaveMinutes = 0;
      let lateOverLimitMinutes = 0;
      let earlyLeaveOverLimitMinutes = 0;
      // كل أحداث استهلاك الرصيد المشترك (تأخير + انصراف مبكر + إجازة ساعية يدوية من نوع HOURLY)
      // تُجمَّع هون أولاً، وتُستهلك لاحقاً بمسار زمني واحد — بدل رصيد منفصل لكل نوع
      const poolEvents: Array<{ date: Date; type: 'LATE' | 'EARLY' | 'MANUAL'; minutes: number }> = [];

      for (const r of sortedRecords) {
        if (!(r as any).clockInTime) continue;
        if (excludedStatusesForAttendanceRecalc.has(r.status)) continue;
        const recDate = new Date(r.date);
        // أوقات وردية هذا اليوم تحديداً. null تعني أن اليوم لا يُحاسَب هنا: لا
        // إسناد يشمله، أو وردِيّته مرنة فتُعالَج بكتلتها.
        const dayTimes = timesForDate(recDate);
        if (!dayTimes) continue;
        let schedStart = new Date(Date.UTC(
          recDate.getUTCFullYear(), recDate.getUTCMonth(), recDate.getUTCDate(),
          dayTimes.sh - BUSINESS_UTC_OFFSET_HOURS, dayTimes.sm, 0, 0,
        ));
        let schedEnd = new Date(Date.UTC(
          recDate.getUTCFullYear(), recDate.getUTCMonth(), recDate.getUTCDate(),
          dayTimes.eh - BUSINESS_UTC_OFFSET_HOURS, dayTimes.em, 0, 0,
        ));
        if (schedEnd <= schedStart) schedEnd = new Date(schedEnd.getTime() + 24 * 60 * 60 * 1000);

        const dateKey = recDate.toISOString().split('T')[0];
        // يوم عليه إجازة يومية كاملة معتمدة (غير ساعية وغير نصف يوم): لا تأخير ولا انصراف مبكر
        // إطلاقاً، فالموظف أصلاً غير مطالَب بالدوام. يُفحص بالإجازة نفسها لا بحالة السجل، لأن
        // البصمة الفعلية تحوّل الحالة إلى PARTIAL_LEAVE بدل ON_LEAVE فتفلت من قائمة الاستثناء.
        // مؤكَّد بحالة حقيقية: موظف بإجازة سنوية يوم كامل داوم جزءاً من اليوم ثم غادر، فاحتُسبت
        // عليه 106 دقائق انصراف مبكر. نصف اليوم يبقى على معالجته (منتصف الدوام) أدناه.
        if (approvedLeaveDates.has(dateKey) && !halfDayLeaveByDate.has(dateKey)) continue;

        const dayMidTotalMin = Math.floor(((dayTimes.sh * 60 + dayTimes.sm) + (dayTimes.eh * 60 + dayTimes.em)) / 2);
        const dayMidH = Math.floor(dayMidTotalMin / 60);
        const dayMidM = dayMidTotalMin % 60;

        const halfDayPeriod = halfDayLeaveByDate.get(dateKey);
        if (halfDayPeriod === 'AFTERNOON') {
          // إجازة بعد الظهر معتمدة: الدوام المطلوب ينتهي عند منتصف الدوام
          schedEnd = new Date(Date.UTC(
            recDate.getUTCFullYear(), recDate.getUTCMonth(), recDate.getUTCDate(),
            dayMidH - BUSINESS_UTC_OFFSET_HOURS, dayMidM, 0, 0,
          ));
        } else if (halfDayPeriod === 'MORNING') {
          // إجازة صبح معتمدة: الدوام المطلوب يبدأ من منتصف الدوام
          schedStart = new Date(Date.UTC(
            recDate.getUTCFullYear(), recDate.getUTCMonth(), recDate.getUTCDate(),
            dayMidH - BUSINESS_UTC_OFFSET_HOURS, dayMidM, 0, 0,
          ));
        }

        const clockIn = new Date((r as any).clockInTime);
        const clockOutRaw = (r as any).clockOutTime;
        const clockOut = clockOutRaw ? new Date(clockOutRaw) : null;

        // يوم ببصمة واحدة: البصمة الوحيدة تُخزَّن في خانة الدخول مهما كان وقتها،
        // فبصمةُ خروجٍ نُسي الدخول معها تُقرأ وصولاً متأخراً بمئات الدقائق.
        if (!clockOut) {
          // غيرُ المبرَّر محسوبٌ غياباً في الكتلة الرئيسية، فقياسُه هنا يعاقب عليه مرتين.
          //
          // أما المبرَّر فيومُ حضورٍ كامل، وتأخيرُ وصوله يُحسب كأي يوم آخر: السماحية
          // شهرية (الرصيد المشترك) لا يومية، فلا تُسقَط دقائقه هنا. ولا انصراف مبكر
          // عليه لأن وقت خروجه غير معلوم أصلاً.
          // بصمةٌ وحيدةٌ بعد منتصف الدوام هي بصمةُ خروجٍ نُسي دخولُها (أو العكس)، وإن
          // خُزِّنت في خانة الدخول — فلا يُقاس منها تأخير (فراس المحمود: بصمة 17:04
          // مع تبريرٍ مقبولٍ بلا خصم حُسبت تأخيرَ 485 دقيقة).
          const isExitPunch = clockIn.getTime() >= (schedStart.getTime() + schedEnd.getTime()) / 2;
          if (singlePunchJustifiedIds.has(r.id) && !isExitPunch) {
            const spRawLate = Math.max(
              0,
              Math.round((clockIn.getTime() - schedStart.getTime()) / 60000)
                - (morningCoverageByDate.get(dateKey) ?? 0),
            );
            const spChargeableLate = justifiedAutoLeaveDates.has(`${dateKey}|LATE`) ? 0 : spRawLate;
            if (spChargeableLate > 0) {
              correctedTotalLateMinutes += spChargeableLate;
              poolEvents.push({ date: recDate, type: 'LATE', minutes: spChargeableLate });
            }
          }
          continue;
        }

        const rawLateBeforeLeave = Math.max(0, Math.round((clockIn.getTime() - schedStart.getTime()) / 60000));
        const excessAtEnd = clockOut ? Math.max(0, Math.round((clockOut.getTime() - schedEnd.getTime()) / 60000)) : 0;
        const rawEarlyLeaveBeforeLeave = clockOut ? Math.max(0, Math.round((schedEnd.getTime() - clockOut.getTime()) / 60000)) : 0;

        // طرح الإجازة الساعية اليدوية المعتمدة المطابقة لبداية/نهاية الدوام (غياب معتمد رسمياً)
        const rawLate = Math.max(0, rawLateBeforeLeave - (morningCoverageByDate.get(dateKey) ?? 0));
        const rawEarlyLeave = Math.max(0, rawEarlyLeaveBeforeLeave - (eveningCoverageByDate.get(dateKey) ?? 0));

        const isJustifiedLateDay = justifiedAutoLeaveDates.has(`${dateKey}|LATE`);
        const isJustifiedEarlyLeaveDay = justifiedAutoLeaveDates.has(`${dateKey}|EARLY_LEAVE`);

        // التأخير: يُسامح منه بحد أقصى GRACE_PERIOD_MINUTES دقيقة إذا بقي بعد الدوام بهذا القدر أو أكثر
        const lateForgiven = Math.min(excessAtEnd, GRACE_PERIOD_MINUTES);
        const chargeableLate = isJustifiedLateDay ? 0 : Math.max(0, rawLate - lateForgiven);
        correctedTotalLateMinutes += chargeableLate;

        // الانصرافُ المبكر: لم يَعد الحضورُ المبكر يُسامِح فيه (قرارُ الإدارة
        // 2026-11-30). ومسامحةُ التأخير بالبقاء بعد الدوام أعلاه باقيةٌ كما هي.
        const chargeableEarlyLeave = isJustifiedEarlyLeaveDay ? 0 : rawEarlyLeave;
        correctedTotalEarlyLeaveMinutes += chargeableEarlyLeave;

        // يُجمَّع الحدث هون فقط؛ الاستهلاك الفعلي من الرصيد المشترك يصير أدناه بترتيب زمني واحد
        // يشمل أيضاً الإجازة الساعية اليدوية (نفس اليوم أو أيام أخرى بنفس الشهر)
        if (chargeableLate > 0) poolEvents.push({ date: recDate, type: 'LATE', minutes: chargeableLate });
        if (chargeableEarlyLeave > 0) poolEvents.push({ date: recDate, type: 'EARLY', minutes: chargeableEarlyLeave });
      }

      // دمج أحداث التأخير/الانصراف المبكر مع أحداث الإجازة الساعية اليدوية، وترتيبها زمنياً
      // (بنفس اليوم: تأخير ثم انصراف مبكر ثم إجازة يدوية — نفس ترتيب الاستهلاك السابق)، ثم
      // استهلاك رصيد واحد مشترك (2 ساعة تقريباً) بمسار واحد بدل رصيد مستقل لكل نوع
      // أيام الوردية المرنة في هذا الشهر: نقصُها عن الحدّ الأدنى يدخل الرصيد المشترك
      // كبقية الانصراف المبكر. كان يُحتسب في حلقةٍ تالية لهذه الكتلة، فيظهر في الكشف
      // ولا يمرّ بالرصيد قطّ — فلا يُخصَم منه شيء مهما بلغ، بينما زميلُه ذو الوردية
      // الثابتة يُخصَم منه ما تجاوز الساعتين.
      //
      // الحساب هنا للرصيد وحده؛ إظهاره في الكشف يبقى في موضعه أدناه فلا ازدواج.
      for (const r of sortedRecords) {
        if (!(r as any).clockInTime || !(r as any).clockOutTime) continue;
        if (excludedStatusesForAttendanceRecalc.has(r.status)) continue;
        const flexAssign = assignmentForDate(new Date(r.date));
        if (flexAssign?.shiftType !== 'FLEXIBLE' || !flexAssign.minimumWorkMinutes) continue;
        const flexDate = new Date(r.date);
        const flexKey = flexDate.toISOString().split('T')[0];
        // يوم بإجازة كاملة معتمدة لا يُطالَب بحدٍّ أدنى أصلاً
        if (approvedLeaveDates.has(flexKey) && !halfDayLeaveByDate.has(flexKey)) continue;
        // يومٌ بُرِّر انصرافُه المبكر واعتُمد التبرير: الوردية الثابتة تُعفيه منذ البداية،
        // والمرنة كانت تتجاهل التبرير فتُحمّله نقصاً أعفته منه الموارد البشرية صراحةً.
        if (justifiedAutoLeaveDates.has(`${flexKey}|EARLY_LEAVE`)) continue;
        const flexRequired = Math.max(
          0,
          flexAssign.minimumWorkMinutes - ((r as any).hourlyLeaveMinutes ?? 0),
        );
        const flexWorked = r.netWorkedMinutes ?? r.workedMinutes ?? 0;
        const flexShortfall = Math.max(0, flexRequired - flexWorked);
        if (flexShortfall > 0) poolEvents.push({ date: flexDate, type: 'EARLY', minutes: flexShortfall });
      }

      const typePriority: Record<'LATE' | 'EARLY' | 'MANUAL', number> = { LATE: 0, EARLY: 1, MANUAL: 2 };
      for (const ev of manualHourlyPoolEvents) {
        poolEvents.push({ date: ev.date, type: 'MANUAL', minutes: ev.minutes });
      }
      poolEvents.sort((a, b) => {
        const dateDiff = a.date.getTime() - b.date.getTime();
        return dateDiff !== 0 ? dateDiff : typePriority[a.type] - typePriority[b.type];
      });

      for (const ev of poolEvents) {
        // قرارُ الإدارة 2026-12-07: ما يَستره الرصيدُ من حدثٍ واحد —
        //   • تأخيرٌ: أول ربع ساعةٍ من يومه فحسب (حدثُ التأخير واحدٌ لكل يوم)
        //   • انصرافٌ مبكر: لا شيءَ إطلاقاً، ويَشمل نقصَ الوردية المرنة عن حدِّها الأدنى
        //   • إجازةٌ ساعيةٌ يدوية: كلُّها، بلا تغيير
        //
        // والفائضُ عن ذلك يَخرج إلى `*OverLimitMinutes` فيُحسَم دقيقةً بدقيقة —
        // وهو عينُ ما تُبرِّره الموارد البشرية، فإن اعتُمد تبريرُه صُفِّر اليومُ كلُّه
        // قبل الوصول إلى هنا عبر `justifiedAutoLeaveDates`.
        //
        // ⚠️ السقفُ نفسُه مكتوبٌ في `daily-closure.service.ts` حيث يُستهلَك الرصيدُ
        // يومياً. فليُغيَّرا معاً، وإلا اختلفت الشاشةُ عن كشف الراتب.
        const poolEligible = ev.type === 'LATE'
          ? Math.min(ev.minutes, PayrollService.DAILY_LATE_POOL_CAP)
          : ev.type === 'EARLY'
            ? 0
            : ev.minutes;
        const consumed = Math.min(poolEligible, remainingPoolMinutes);
        remainingPoolMinutes -= consumed;
        const overflow = ev.minutes - consumed;
        if (ev.type === 'LATE') {
          lateOverLimitMinutes += overflow;
        } else if (ev.type === 'EARLY') {
          earlyLeaveOverLimitMinutes += overflow;
        } else {
          paidHourlyLeaveMinutes += consumed;
          unpaidHourlyLeaveMinutes += overflow;
        }
      }

      autoLeaveOverLimitMinutes += lateOverLimitMinutes + earlyLeaveOverLimitMinutes;
      payrollCorrections.correctedTotalLateMinutes = correctedTotalLateMinutes;
      payrollCorrections.correctedTotalEarlyLeaveMinutes = correctedTotalEarlyLeaveMinutes;
    } else {
      // الشرط أعلاه لم يتحقق (وردية مرنة أو موظف غير مرتبط براتب) — الإجازة الساعية اليدوية من
      // نوع HOURLY لم تُؤجَّل للتجميع المشترك أصلاً (نفس الشرط بالأعلى)، فلا حاجة لمعالجتها هون
    }

    // المجموع الإجمالي للإجازة الساعية (للعرض)
    const hourlyLeaveMinutes = paidHourlyLeaveMinutes + unpaidHourlyLeaveMinutes + tardinessOffsetMinutesPayroll;

    // خريطة تغطية الإجازات لكل يوم — تحدد دقائق التأخير/الخروج المبكر المبررة بإجازة معتمدة
    const dateTardinessCoverageMinutes = new Map<string, number>();
    const dateEarlyLeaveCoverageMinutes = new Map<string, number>();
    for (const leave of leavesWithType) {
      if (leave.isHourlyLeave) {
        const dk = new Date(leave.startDate).toISOString().split('T')[0];
        const mins = Math.round((leave.durationHours || 0) * 60);
        dateTardinessCoverageMinutes.set(dk, (dateTardinessCoverageMinutes.get(dk) ?? 0) + mins);
        dateEarlyLeaveCoverageMinutes.set(dk, (dateEarlyLeaveCoverageMinutes.get(dk) ?? 0) + mins);
      } else {
        const d = new Date(leave.startDate);
        const end = new Date(leave.endDate);
        while (d <= end) {
          const dk = d.toISOString().split('T')[0];
          dateTardinessCoverageMinutes.set(dk, Number.POSITIVE_INFINITY);
          dateEarlyLeaveCoverageMinutes.set(dk, Number.POSITIVE_INFINITY);
          d.setDate(d.getDate() + 1);
        }
      }
    }

    // العطل الرسمية
    const holidays = await this.prisma.$queryRawUnsafe(
      `SELECT date::date as date FROM leaves.holidays WHERE date >= $1 AND date <= $2`,
      startDate, endDate,
    ) as Array<{ date: Date }>;
    const holidayDates = new Set(holidays.map(h => new Date(h.date).toISOString().split('T')[0]));

    // إحصاء الأيام من السجلات
    let presentDays = 0;
    let absentDays = 0;
    let absentUnjustified = 0;
    let lateDays = 0;
    let totalLateMinutes = 0;
    let earlyLeaveDays = 0;
    let totalEarlyLeaveMinutes = 0;
    let breakOverLimitMinutes = 0;
    let overtimeMinutes = 0;
    let overtimeWorkdayMinutes = 0; // E: جديد
    let overtimeHolidayMinutes = 0; // E: جديد
    let totalWorkedMinutes = 0;
    let netWorkedMinutes = 0;

    const recordedDates = new Set(records.map(r => r.date.toISOString().split('T')[0]));

    // التبريرات المقبولة للغياب
    const absentRecordIds = records.filter(r => r.status === 'ABSENT').map(r => r.id);
    const justifiedIds = new Set<string>();
    if (absentRecordIds.length > 0) {
      const justifications = await this.prisma.attendanceJustification.findMany({
        where: { attendanceRecordId: { in: absentRecordIds }, status: { in: ['HR_APPROVED', 'MANAGER_APPROVED'] } },
        select: { attendanceRecordId: true },
      });
      justifications.forEach(j => justifiedIds.add(j.attendanceRecordId));
    }
    // تنبيه الغياب يُنشأ بلا attendanceRecordId، فتبريره المعتمد لا يحمل رقم السجل ولا
    // يطابقه البحث أعلاه — فكان كل غيابٍ مبرَّرٍ معتمَد يُخصَم كأنه غير مبرَّر. يُطابَق
    // هنا بتاريخ التنبيه (نفس طريقة justifiedIncidents للتأخير والانصراف المبكر).
    const justifiedAbsenceDates = new Set<string>();
    {
      const absenceJustifications: Array<{ date: Date }> = await this.prisma.$queryRawUnsafe(`
        SELECT aa.date
        FROM attendance.attendance_justifications aj
        JOIN attendance.attendance_alerts aa ON aa.id = aj."alertId"
        WHERE aj."employeeId" = $1
          AND (
            aj.status IN ('HR_APPROVED', 'MANAGER_APPROVED')
            -- موافقةٌ مع خصمٍ من رصيد السنوية/المرضية: الرصيدُ بديلٌ عن الراتب
            -- (hrReview)، فلا يُخصَم اليومُ مرّةً ثانيةً كغيابٍ غير مبرَّر.
            OR (aj.status = 'HR_APPROVED_WITH_DEDUCTION' AND EXISTS (
                  SELECT 1 FROM public.audit_logs l
                  WHERE l.resource = 'attendance_justification' AND l."resourceId" = aj.id
                    AND l.action IN ('ANNUAL_LEAVE_DEDUCTED', 'SICK_LEAVE_DEDUCTED')))
          )
          AND aa."alertType" IN ('ABSENT', 'ANOMALY_NO_STAMP')
          AND aa.date >= $2 AND aa.date <= $3
      `, employeeId, startDate, endDate);
      for (const j of absenceJustifications) {
        justifiedAbsenceDates.add(new Date(j.date).toISOString().split('T')[0]);
      }
    }

    // التبريرات لسجلات البصمة الوحيدة (دخول بدون خروج بعد يومين)

    // التبريرات المقبولة للتأخير
    const lateRecordIds = records.filter(r => r.lateMinutes > 0).map(r => r.id);
    let justifiedLateMinutes = 0;
    if (lateRecordIds.length > 0) {
      const lateJustifications = await this.prisma.attendanceJustification.findMany({
        where: {
          attendanceRecordId: { in: lateRecordIds },
          status: { in: ['HR_APPROVED', 'MANAGER_APPROVED'] },
        },
        select: { deductionMinutes: true, attendanceRecordId: true },
      });
      // deductionMinutes=NULL يعني مبرر كلياً → نستخدم كامل دقائق تأخير ذلك اليوم
      const lateMinutesMap = new Map(records.filter(r => r.lateMinutes > 0).map(r => [r.id, r.lateMinutes]));
      justifiedLateMinutes = lateJustifications.reduce((sum, j) => {
        const fullLate = lateMinutesMap.get(j.attendanceRecordId) ?? 0;
        return sum + (j.deductionMinutes ?? fullLate);
      }, 0);
    }

    for (const r of records) {
      if (r.status === 'ABSENT') {
        absentDays++;
        if (!justifiedIds.has(r.id) && !justifiedAbsenceDates.has(r.date.toISOString().split('T')[0])) absentUnjustified++;
        continue;
      }
      if (['WEEKEND', 'HOLIDAY', 'ON_LEAVE', 'ON_MISSION', 'REMOTE_WORK'].includes(r.status)) continue;

      if ((r as any).clockInTime && !(r as any).clockOutTime) {
        // بصمة دخول ثم إجازة يوم كامل معتمدة لنفس اليوم (موظف بصم ثم خرج لعزاء مثلاً):
        // اليوم مغطّى بالإجازة ومحسوب ضمن أيامها، فلا يُعدّ غياباً — كان يُحسَب غياباً
        // غير مبرَّر فوق الإجازة المدفوعة نفسها.
        if (fullDayLeaveDates.has(r.date.toISOString().split('T')[0])) continue;
        // يومُ عطلةٍ في وردية الموظف (جاء الجمعةَ وبصم دخولاً فقط): لا يُعدّ غياباً —
        // اليومُ بلا سجلٍّ يُفحَص على workDaysArray في حلقة الأيام الناقصة، وهذا مثله.
        if (!workDaysArray.includes(r.date.getUTCDay())) continue;
        const daysSince = Math.floor((Date.now() - new Date(r.date).getTime()) / 86400000);
        if (daysSince < 2) continue;
        if (!singlePunchJustifiedIds.has(r.id)) {
          absentDays++;
          absentUnjustified++;
          continue;
        }
        presentDays++;
        totalWorkedMinutes += dailyWorkMinutes;
        netWorkedMinutes += dailyWorkMinutes;
        if (r.lateMinutes > 0) { lateDays++; totalLateMinutes += r.lateMinutes; }
        continue;
      }

      presentDays++;
      totalWorkedMinutes += r.workedMinutes || 0;
      netWorkedMinutes += r.netWorkedMinutes || r.workedMinutes || 0;
      overtimeMinutes += r.overtimeMinutes || 0;
      // E: إضافي مقسوم
      overtimeWorkdayMinutes += (r as any).overtimeWorkdayMinutes || 0;
      overtimeHolidayMinutes += (r as any).overtimeHolidayMinutes || 0;

      if (r.lateMinutes > 0) { lateDays++; totalLateMinutes += r.lateMinutes; }
      if (r.earlyLeaveMinutes > 0) { earlyLeaveDays++; totalEarlyLeaveMinutes += r.earlyLeaveMinutes; }

      // وردية مرنة: لا وقت بداية ولا نهاية، والالتزام الوحيد حدٌّ أدنى من دقائق
      // العمل. النقص عنه كان يُرصَد بالحالة EARLY_LEAVE وحدها بلا دقائق، فلا يظهر
      // في الكشف ولا يُخصَم. يُحتسب هنا بالدقائق ليُعامَل كبقية الانصراف المبكر.
      //
      // الإجازة الساعية المعتمدة تخفّض المطلوب — تماماً كما في محرّك حساب الحضور —
      // فلا يُحاسَب الموظف على غيابٍ مأذون به.
      //
      // يُشترط وجود بصمتَي دخول وخروج: اليوم ذو البصمة المفردة له معالجته أعلاه
      // (غياب أو مبرَّر)، فلا يُحتسب هنا مرة ثانية. و r.earlyLeaveMinutes تساوي صفراً
      // دائماً في الوردية المرنة فلا ازدواج مع السطر أعلاه.
      // وردية هذا اليوم هي المرجع، لا وردية آخر الشهر: اليوم الذي لا يشمله إسناد
      // لا يُحاسَب، والذي كانت ورديته ثابتة تعالجه الكتلة أعلاه.
      const dayAssignment = assignmentForDate(new Date(r.date));
      if (
        dayAssignment?.shiftType === 'FLEXIBLE' &&
        dayAssignment.minimumWorkMinutes &&
        (r as any).clockInTime && (r as any).clockOutTime
      ) {
        const flexDateKey = new Date(r.date).toISOString().split('T')[0];
        // تبرير الانصراف المبكر المعتمد يُعفي اليوم كاملاً — كما في الوردية الثابتة.
        // اعتماد التبرير يُصفّر دقائق السجل ويلغي الإجازة التعويضية، فإعادةُ حسابها
        // هنا من أوقات البصم كانت تُعيد النقص الذي أسقطته الموارد البشرية.
        const justifiedFlexDay = justifiedAutoLeaveDates.has(`${flexDateKey}|EARLY_LEAVE`);
        const requiredMinutes = Math.max(
          0,
          dayAssignment.minimumWorkMinutes - ((r as any).hourlyLeaveMinutes ?? 0),
        );
        const workedForMinimum = r.netWorkedMinutes ?? r.workedMinutes ?? 0;
        const shortfallMinutes = justifiedFlexDay
          ? 0
          : Math.max(0, requiredMinutes - workedForMinimum);
        // النقص المحسوب هنا هو المرجع، لا ما سجّله محرّك الحضور: السجل يُحسَب لحظة بصمة
        // الخروج، فإن اعتُمدت إجازة ساعية بعدها بقي فيه نقصٌ لا يطرح الإجازة (130 بدل 10).
        // وهذا الرقم نفسه هو ما يُحسَم عبر الرصيد المشترك أعلاه، فالعرض يطابق الحسم.
        // يُستبدل ما أضافه السطر العام من السجل بالمحسوب، فلا يتضاعف ولا يبقى القديم.
        const alreadyCounted = r.earlyLeaveMinutes || 0;
        if (alreadyCounted > 0) {
          earlyLeaveDays--;
          totalEarlyLeaveMinutes -= alreadyCounted;
        }
        if (shortfallMinutes > 0) {
          earlyLeaveDays++;
          totalEarlyLeaveMinutes += shortfallMinutes;
        }

        // الإجمالي المصحَّح يُبنى في كتلة الوردية الثابتة من أيامها وحدها، ثم يحلّ
        // محلّ الإجمالي الخام عند الحفظ والعرض. فيُضاف إليه نقصُ هذا اليوم المحسوب.
        const dayShortfall = shortfallMinutes;
        if (dayShortfall > 0 && payrollCorrections.correctedTotalEarlyLeaveMinutes !== undefined) {
          payrollCorrections.correctedTotalEarlyLeaveMinutes += dayShortfall;
        }
      }

      const totalBreak = r.totalBreakMinutes || 0;
      if (totalBreak > allowedBreakMinutes) breakOverLimitMinutes += totalBreak - allowedBreakMinutes;
    }

    // أيام العمل بدون سجل حضور → غياب — يستثني أي يوم لم يأتِ بعد (مثل توليد الكشف قبل انتهاء الشهر)
    const todayStr = new Date().toISOString().split('T')[0];
    const current = new Date(startDate);
    while (current <= endDate) {
      const dateStr = current.toISOString().split('T')[0];
      if (dateStr > todayStr) { current.setDate(current.getDate() + 1); continue; }
      if (workDaysArray.includes(current.getDay()) && !recordedDates.has(dateStr)) {
        if (!approvedLeaveDates.has(dateStr) && !holidayDates.has(dateStr)) {
          absentDays++;
          if (!justifiedAbsenceDates.has(dateStr)) absentUnjustified++;
        }
      }
      current.setDate(current.getDate() + 1);
    }

    // تطبيق سياسة الحسم
    let lateDeductionMinutes = 0;
    let earlyLeaveDeductionMinutes = 0;
    let breakDeductionMinutes = 0;
    let absenceDeductionDaysCalc = 0;
    let repeatLatePenaltyDaysCalc = 0;

    if (salaryLinked && policy) {
      const effectiveLateMinutes = Math.max(0, totalLateMinutes - (policy.lateToleranceMinutes * lateDays));
      lateDeductionMinutes = this.calcDeduction(
        effectiveLateMinutes,
        policy.lateDeductionType,
        policy.lateDeductionTiers,
      );

      const effectiveEarlyMinutes = Math.max(0, totalEarlyLeaveMinutes - ((policy.earlyLeaveToleranceMinutes ?? 0) * earlyLeaveDays));
      earlyLeaveDeductionMinutes = this.calcDeduction(
        effectiveEarlyMinutes,
        policy.earlyLeaveDeductionType,
        policy.earlyLeaveDeductionTiers ?? null,
      );

      absenceDeductionDaysCalc = absentUnjustified * policy.absenceDeductionDays;

      // تجاوز الاستراحة لا يُخصم من الراتب
      breakDeductionMinutes = 0;

      if (policy.repeatLateThreshold && lateDays > policy.repeatLateThreshold) {
        repeatLatePenaltyDaysCalc = policy.repeatLatePenaltyDays || 0;
      }
    }

    const totalDeductionMinutes = lateDeductionMinutes + earlyLeaveDeductionMinutes + breakDeductionMinutes;

    // === الحسابات المالية ===
    const empFinancial = await this.prisma.$queryRaw<Array<{
      basicSalary: string | null;
      salaryCurrency: string | null;
      hireDate: Date | null;
    }>>`
      SELECT "basicSalary", "salaryCurrency", "hireDate"
      FROM users.employees
      WHERE id = ${employeeId} AND "deletedAt" IS NULL
    `;

    const basicSalary = empFinancial[0]?.basicSalary ? parseFloat(empFinancial[0].basicSalary) : 0;
    const currency = 'USD';
    const hireDate = empFinancial[0]?.hireDate ? new Date(empFinancial[0].hireDate) : null;

    // C: منطق الأجر اليومي
    const dailyWage = dailyWageRaw ? parseFloat(String(dailyWageRaw)) : 0;
    let effectiveBasicSalary = basicSalary;
    let isDailyWageEmployee = false;
    if (dailyWage > 0) {
      effectiveBasicSalary = dailyWage * presentDays;
      isDailyWageEmployee = true;
    }

    const allowancesRaw = await this.prisma.$queryRaw<Array<{ type: string; amount: string }>>`
      SELECT type, amount FROM users.employee_allowances
      WHERE "employeeId" = ${employeeId}
    `;

    const allowancesBreakdownMap: Record<string, number> = {};
    let allowancesTotal = 0;
    for (const a of allowancesRaw) {
      allowancesBreakdownMap[a.type] = parseFloat(a.amount);
      allowancesTotal += parseFloat(a.amount);
    }

    // استثناء البدلات المحددة في السياسة
    let excludedTypes: string[] = ['FOOD'];
    if (policy?.excludedAllowanceTypes) {
      try {
        const parsed = typeof policy.excludedAllowanceTypes === 'string'
          ? JSON.parse(policy.excludedAllowanceTypes)
          : policy.excludedAllowanceTypes;
        if (Array.isArray(parsed)) excludedTypes = parsed;
      } catch {}
    }
    let excludedAllowancesAmount = 0;
    for (const a of allowancesRaw) {
      if (excludedTypes.includes(a.type)) excludedAllowancesAmount += parseFloat(a.amount);
    }
    const deductibleBase = effectiveBasicSalary + allowancesTotal - excludedAllowancesAmount;

    // Pro-rating للموظف الجديد — proRationFactor يضل يُستخدم لـgrossSalary بالأسفل (الراتب
    // الفعلي المستحق عن الشهر الجزئي، صح يبقى متناسب). بس معدلات الساعة/اليوم/الدقيقة هلأ
    // دايماً على أساس الشهر كامل، بغض النظر متى انتسب الموظف — هاي المعدلات مرجع ثابت
    // لحساب الإضافي والخصومات (تأخير/غياب/إجازة)، مش مبلغ مستحق فعلي بحد ذاتها
    const effectiveStart = hireDate && hireDate > startDate ? hireDate : startDate;
    const employeeWorkingDays = this.countWorkingDaysInRange(effectiveStart, endDate, workDaysArray);
    const proRationFactor = workingDays > 0 ? Math.min(1, employeeWorkingDays / workingDays) : 1.0;

    // معدلات الدقيقة واليوم والساعة (القاعدة: Salary / 30 / 8) — على كامل الشهر دايماً
    const dailyRate   = deductibleBase / 30;
    const hourlyRate  = dailyRate / 8;
    const minuteRate  = hourlyRate / 60;

    // E: حساب الإضافي المقسوم
    const overtimeWorkdayPay = overtimeWorkdayMinutes * minuteRate * 1.5;
    const overtimeHolidayPay = overtimeHolidayMinutes * minuteRate *
      Number(policy?.holidayOvertimeMultiplier ?? 2.0);
    const overtimePay = overtimeWorkdayPay + overtimeHolidayPay;

    // D: مبالغ الإجازات — الإجازة الساعية المدفوعة وتعويض التأخير لا يُحسمان
    const unpaidLeaveAmount = unpaidLeaveDays * dailyRate;


    const hourlyLeaveAmount = salaryLinked ? (unpaidHourlyLeaveMinutes + autoLeaveOverLimitMinutes) * minuteRate : 0;
    const unpaidDailyDeductionAmount = totalUnpaidDailyDays * dailyRate;

    const totalCompensationMinutes = records.reduce((sum, r) => sum + (r.lateCompensatedMinutes ?? 0), 0);
    // القيمة المصحَّحة (نفس معادلة صفحة سجل الحضور) تُستخدم إذا توفّرت — تطابق تصدير الإكسل مع
    // الصفحة تماماً. الحساب القديم (طرح المبرَّر فقط، بلا تعويض بالبقاء) يبقى fallback فقط
    // لموظفي الوردية المرنة أو حين لا يتوفر جدول دوام واضح.
    const totalLateMinutesEffective = payrollCorrections.correctedTotalLateMinutes !== undefined
      ? payrollCorrections.correctedTotalLateMinutes
      : Math.max(0, totalLateMinutes - justifiedLateMinutes);

    // الشرائح اليومية مُعطَّلة — التأخير والخروج المبكر يُحسمان حصراً عبر autoLeaveOverLimitMinutes (دقيقة بدقيقة)
    lateDeductionMinutes = 0;
    const lateDeductionDaysFromTiers = 0;
    const deductibleLateMinutes = 0;
    const lateDeductionAmount = 0;

    earlyLeaveDeductionMinutes = 0;
    const earlyLeaveDeductionDaysFromTiers = 0;

    if (!salaryLinked) {
      lateDeductionMinutes = 0;
      earlyLeaveDeductionMinutes = 0;
    }
    const earlyLeaveDeductionAmount = (earlyLeaveDeductionMinutes * minuteRate) + (earlyLeaveDeductionDaysFromTiers * dailyRate);
    const deductionAmount = lateDeductionAmount + earlyLeaveDeductionAmount + (breakDeductionMinutes * minuteRate);
    const absenceDeductionAmount = absenceDeductionDaysCalc * dailyRate;
    const repeatLatePenaltyAmount = repeatLatePenaltyDaysCalc * dailyRate;

    // خصم الإجازة المرضية حسب deductionInfo
    const sickLeaveRequests = await this.prisma.$queryRaw<Array<{ id: string; deductionInfo: any }>>`
      SELECT lr.id, lr."deductionInfo"
      FROM leaves.leave_requests lr
      JOIN leaves.leave_types lt ON lt.id = lr."leaveTypeId"
      WHERE lr."employeeId" = ${employeeId}
        AND lt.code = 'SICK'
        AND lr.status = 'APPROVED'
        AND lr."deductionInfo" IS NOT NULL
        AND lr."startDate" <= ${endDate}
        AND lr."endDate" >= ${startDate}
        AND lr."deletedAt" IS NULL
    `;

    let sickLeaveDeductionAmount = 0;
    const sickLeaveDetails: Array<{ requestId: string; fromDay: number; toDay: number; days: number; percent: number; amount: number }> = [];

    for (const leave of sickLeaveRequests) {
      const segments = leave.deductionInfo as Array<{ fromDay: number; toDay: number; days: number; deductionPercent: number }>;
      if (!segments || !Array.isArray(segments)) continue;
      for (const seg of segments) {
        const segAmount = (deductibleBase / 30) * seg.days * (seg.deductionPercent / 100);
        sickLeaveDeductionAmount += segAmount;
        sickLeaveDetails.push({
          requestId: leave.id,
          fromDay: seg.fromDay,
          toDay: seg.toDay,
          days: seg.days,
          percent: seg.deductionPercent,
          amount: parseFloat(segAmount.toFixed(2)),
        });
      }
    }

    // إجمالي خصومات الحضور (التأخير + المرضية + UNPAID_DAILY)
    const totalDeductionAmount = deductionAmount + sickLeaveDeductionAmount + unpaidDailyDeductionAmount;

    // === مكافآت وجزاءات مادية من users.employee_rewards_penalties ===
    // المعنوية (MORAL) مستثناة — لا أثر مالي لها
    let bonusAmount = 0;
    let penaltyAmount = 0;
    const bonusDetailsList: Array<{ requestId: string; amount: number; reason: string }> = [];
    const penaltyDetailsList: Array<{ requestId: string; amount: number; description: string }> = [];

    try {
      const rewardRecords = await this.prisma.$queryRawUnsafe(
        `SELECT id, amount, reason, "requestId"
         FROM users.employee_rewards_penalties
         WHERE "employeeId" = $1
           AND kind = 'REWARD' AND category = 'MATERIAL' AND status = 'ACTIVE'
           -- المقارنة بالتاريخ المحلي (UTC+3) لا بالتوقيت الخام: حدّا الفترة هما منتصف ليل اليوم
           -- الأول ومنتصف ليل اليوم الأخير بـUTC، فكانت مكافأة اليوم الأخير بعد منتصف الليل تسقط
           -- من الشهرين معاً. مؤكَّد بحالة حقيقية: مكافأة 50 مخزَّنة 2026-09-30 23:19 UTC (أي
           -- 1 تشرين الأول محلياً كما تعرضها الواجهة) لم تُحتسب لا في أيلول ولا في تشرين الأول
           AND ("effectiveDate" + interval '3 hours')::date BETWEEN $2::date AND $3::date`,
        employeeId, startDate, endDate,
      ) as Array<{ id: string; amount: string | null; reason: string | null; requestId: string | null }>;

      for (const rec of rewardRecords) {
        const amt = parseFloat(rec.amount ?? '0') || 0;
        if (amt > 0) {
          bonusAmount += amt;
          bonusDetailsList.push({ requestId: rec.requestId ?? rec.id, amount: amt, reason: rec.reason ?? '' });
        }
      }

      const penaltyRecords = await this.prisma.$queryRawUnsafe(
        `SELECT id, "penaltyDays", reason, "requestId"
         FROM users.employee_rewards_penalties
         WHERE "employeeId" = $1
           AND kind = 'PENALTY' AND category = 'MATERIAL' AND status = 'ACTIVE'
           -- نفس تصحيح المكافآت أعلاه: المقارنة بالتاريخ المحلي (UTC+3)
           AND ("effectiveDate" + interval '3 hours')::date BETWEEN $2::date AND $3::date`,
        employeeId, startDate, endDate,
      ) as Array<{ id: string; penaltyDays: string | null; reason: string | null; requestId: string | null }>;

      for (const rec of penaltyRecords) {
        const days = parseFloat(String(rec.penaltyDays ?? '0')) || 0;
        if (days > 0) {
          const deductAmt = parseFloat((days * dailyRate).toFixed(2));
          penaltyAmount += deductAmt;
          penaltyDetailsList.push({ requestId: rec.requestId ?? rec.id, amount: deductAmt, description: rec.reason ?? '' });
        }
      }
    } catch (err) {
      console.error(`[payroll] reward/penalty load failed for ${employeeId}:`, (err as any)?.message);
    }

    // F: المهمات
    let internalMissionDays = 0;
    let externalMissionDays = 0;
    const internalRate = Number(policy?.internalMissionDailyRate ?? 0);
    const externalRate = Number(policy?.externalMissionDailyRate ?? 0);

    try {
      const missionRequests = await this.prisma.$queryRawUnsafe(`
        SELECT id, details FROM requests.requests
        WHERE type = 'BUSINESS_MISSION' AND status = 'APPROVED'
          AND "deletedAt" IS NULL
          AND ("employeeId" = $1 OR (details->>'targetEmployeeId') = $1)
          AND (details->>'startDate')::date <= $2
          AND (details->>'endDate')::date >= $3
      `, employeeId, endDate, startDate) as Array<{ id: string; details: any }>;

      for (const m of missionRequests) {
        const days = parseFloat(m.details?.totalDays ?? '0') || 0;
        if (m.details?.missionType === 'INTERNAL') internalMissionDays += days;
        else if (m.details?.missionType === 'EXTERNAL') externalMissionDays += days;
      }
    } catch (err) {
      console.error(`[payroll] missions load failed for ${employeeId}:`, (err as any)?.message);
    }

    const internalMissionAmount = internalMissionDays * internalRate;
    const externalMissionAmount = externalMissionDays * externalRate;

    // G: عمولات المبيعات المعتمدة لهذا الشهر بالذات (لا عمولات ثابتة متكررة)
    let commissionAmount = 0;
    try {
      const commissions = await this.prisma.$queryRawUnsafe(`
        SELECT COALESCE(SUM(amount::numeric), 0) as total
        FROM users.sales_commissions
        WHERE "employeeId" = $1 AND year = $2 AND month = $3
          AND status = 'CONFIRMED' AND "deletedAt" IS NULL
      `, employeeId, year, month) as Array<{ total: string }>;
      commissionAmount += parseFloat(commissions[0]?.total ?? '0') || 0;
    } catch (err) {
      console.error(`[payroll] commissions load failed for ${employeeId}:`, (err as any)?.message);
    }

    // H: السلف — اقرأ الأقساط المستحقة (التطبيق في transaction أدناه)
    let advanceDeduction = 0;
    const installmentsToCreate: Array<{ advanceId: string; amount: number }> = [];

    try {
      // قسط هذا الشهر نفسه — إن كان الكشف قد وُلِّد من قبل — يُعاد إلى الرصيد قبل
      // القراءة. فالعكس الفعلي يجري في آخر العملية، وقراءةُ الرصيد قبله ترى سلفةً
      // مسدَّدة فلا تقتطع شيئاً، ثم يُعاد القسط إلى الرصيد وتعود السلفة نشطة —
      // فيخسر الشهر حسمَه ويلتقطه الشهر التالي.
      //
      // حدث ذلك فعلاً: سلفة 500 اقتُطعت في تشرين الأول وظهرت في كشفه، ثم أُعيد
      // توليد الشهر فاختفت منه واقتُطعت في تشرين الثاني — فلو صُرف الشهران لاقتُطع
      // منه ضعف ما استلف.
      const activeAdvances = await this.prisma.$queryRawUnsafe(`
        SELECT a.id,
               a."installmentAmount",
               (a."remainingBalance" + COALESCE(prev.amt, 0))::text AS "remainingBalance",
               a."totalInstallments", a."paidInstallments"
        FROM users.salary_advances a
        LEFT JOIN (
          SELECT "advanceId", SUM(amount) AS amt
          FROM users.salary_advance_installments
          WHERE year = $2 AND month = $3
          GROUP BY "advanceId"
        ) prev ON prev."advanceId" = a.id
        WHERE a."employeeId" = $1 AND a."deletedAt" IS NULL
          AND (a.status = 'ACTIVE' OR prev.amt IS NOT NULL)
          -- السلفة تُقتطع في أشهرها هي: من شهر بدايتها وبعدد أقساطها، لا في كل
          -- شهر تالٍ حتى يُسدَّد الرصيد. فشهرٌ لم يُولَّد كشفُه في حينه لا يُلقي
          -- قسطَه على شهرٍ لاحق فيُفاجأ الموظف بقسطين في راتب واحد.
          AND ((($2 - a."startYear") * 12 + ($3 - a."startMonth"))
                 BETWEEN 0 AND a."totalInstallments" - 1)
          AND (a."remainingBalance" + COALESCE(prev.amt, 0)) > 0
      `, employeeId, year, month) as Array<{
        id: string; installmentAmount: string; remainingBalance: string;
        totalInstallments: number; paidInstallments: number;
      }>;

      for (const adv of activeAdvances) {
        const installment = Math.min(
          parseFloat(adv.installmentAmount),
          parseFloat(adv.remainingBalance),
        );
        if (installment > 0) {
          advanceDeduction += installment;
          installmentsToCreate.push({ advanceId: adv.id, amount: installment });
        }
      }
    } catch (err) {
      console.error(`[payroll] advances load failed for ${employeeId}:`, (err as any)?.message);
    }

    // J: حساب الإجمالي والصافي المحدّث
    const grossSalary = (effectiveBasicSalary + allowancesTotal) * proRationFactor
      + overtimePay
      + internalMissionAmount + externalMissionAmount;

    const netSalaryRaw = Math.max(
      0,
      grossSalary + bonusAmount + commissionAmount
        - totalDeductionAmount    // التأخير + المرضية + UNPAID_DAILY
        - absenceDeductionAmount  // الغياب
        - repeatLatePenaltyAmount // عقوبة التكرار
        - unpaidLeaveAmount       // إجازة بدون راتب (UNPAID)
        - hourlyLeaveAmount       // إجازة ساعية
        - advanceDeduction        // قسط السلفة
        - otherDeductionAmount    // خصم يدوي
        - penaltyAmount,          // جزاء
    );
    const netSalary = parseFloat(netSalaryRaw.toFixed(2));
    const roundedNetSalary = Math.round(netSalary);

    // بناء كائن البيانات
    const data: any = {
      employeeId,
      year,
      month,
      workingDays,
      presentDays,
      absentDays,
      absentUnjustified,
      lateDays,
      // القيمة المحفوظة تعكس الحساب المصحَّح (يطابق صفحة سجل الحضور) حين يتوفر، بدل الرقم الخام
      // القديم (غير موثوق بسبب خلل التوقيت بمحرك الحضور الأساسي) — هذا الحقل يُقرأ مباشرة بتصدير
      // الإكسل. المتغيّر الخام totalLateMinutes يبقى بلا تغيير بباقي الحسابات الداخلية.
      totalLateMinutes: payrollCorrections.correctedTotalLateMinutes ?? totalLateMinutes,
      earlyLeaveDays,
      // نفس المنطق: القيمة المحفوظة تعكس الحساب المصحَّح بدل الرقم الخام. المتغيّر الخام
      // totalEarlyLeaveMinutes يبقى بلا تغيير بباقي الحسابات الداخلية.
      totalEarlyLeaveMinutes: payrollCorrections.correctedTotalEarlyLeaveMinutes ?? totalEarlyLeaveMinutes,
      breakOverLimitMinutes,
      overtimeMinutes,
      totalWorkedMinutes,
      netWorkedMinutes,
      lateDeductionMinutes,
      earlyLeaveDeductionMinutes,
      breakDeductionMinutes,
      absenceDeductionDays: absenceDeductionDaysCalc,
      repeatLatePenaltyDays: repeatLatePenaltyDaysCalc,
      totalDeductionMinutes,
      salaryLinked,
      policyId: policy?.id || null,
      status: 'DRAFT',
      generatedAt: new Date(),
      // مالية
      basicSalary: effectiveBasicSalary,
      dailyWageSnapshot: dailyWage > 0 ? dailyWage : null,
      hourlyRate: parseFloat(hourlyRate.toFixed(6)),
      allowancesTotal,
      allowancesBreakdown: JSON.stringify(allowancesBreakdownMap),
      overtimePay: parseFloat(overtimePay.toFixed(2)),
      overtimeWorkdayMinutes,
      overtimeWorkdayPay: parseFloat(overtimeWorkdayPay.toFixed(2)),
      overtimeHolidayMinutes,
      overtimeHolidayPay: parseFloat(overtimeHolidayPay.toFixed(2)),
      deductionAmount: parseFloat(totalDeductionAmount.toFixed(2)),
      absenceDeductionAmount: parseFloat(absenceDeductionAmount.toFixed(2)),
      bonusAmount: parseFloat(bonusAmount.toFixed(2)),
      penaltyAmount: parseFloat(penaltyAmount.toFixed(2)),
      bonusDetails: bonusDetailsList.length > 0 ? JSON.stringify(bonusDetailsList) : null,
      penaltyDetails: penaltyDetailsList.length > 0 ? JSON.stringify(penaltyDetailsList) : null,
      grossSalary: parseFloat(grossSalary.toFixed(2)),
      netSalary,
      roundedNetSalary,
      currency,
      dailyRate: parseFloat(dailyRate.toFixed(4)),
      minuteRate: parseFloat(minuteRate.toFixed(6)),
      overtimeRateMultiplier: 1.5,
      deductibleBaseSalary: parseFloat(deductibleBase.toFixed(2)),
      excludedAllowancesAmount: parseFloat(excludedAllowancesAmount.toFixed(2)),
      totalLateMinutesGross: totalLateMinutes,
      totalLateMinutesEffective,
      totalCompensationMinutes,
      workingDaysInMonth: workingDays,
      employeeWorkingDays,
      proRationFactor: parseFloat(proRationFactor.toFixed(4)),
      // إجازات مفصّلة
      paidLeaveDays,
      unpaidLeaveDays,
      unpaidLeaveAmount: parseFloat(unpaidLeaveAmount.toFixed(2)),
      sickLeaveDays,
      hourlyLeaveMinutes,
      hourlyLeaveAmount: parseFloat(hourlyLeaveAmount.toFixed(2)),
      // تفاصيل التأخير والإجازة الساعية
      paidHourlyLeaveMinutes,
      unpaidHourlyLeaveMinutes,
      tardinessOffsetMinutes: tardinessOffsetMinutesPayroll,
      tardinessCompensatedMinutes: totalCompensationMinutes,
      tardinessUncompensatedMinutes: Math.max(0, totalLateMinutes - totalCompensationMinutes - justifiedLateMinutes - tardinessOffsetMinutesPayroll),
      tardinessJustifiedMinutes: justifiedLateMinutes,
      tardinessDeductionAmount: parseFloat(lateDeductionAmount.toFixed(2)),
      hourlyBalanceUsedTotal: (paidHourlyLeaveMinutes + tardinessOffsetMinutesPayroll) / 60,
      hourlyBalanceRemaining: 0, // يُحسب لاحقاً إذا لزم
      // مهمات
      internalMissionDays,
      internalMissionAmount: parseFloat(internalMissionAmount.toFixed(2)),
      externalMissionDays,
      externalMissionAmount: parseFloat(externalMissionAmount.toFixed(2)),
      // عمولات وسلف وخصومات أخرى
      commissionAmount: parseFloat(commissionAmount.toFixed(2)),
      advanceDeduction: parseFloat(advanceDeduction.toFixed(2)),
      otherDeductionAmount: parseFloat(otherDeductionAmount.toFixed(2)),
      otherDeductionNotes,
      employmentStatusAtGenTime: employmentStatus,
      notes: isDailyWageEmployee
        ? `أجر يومي = ${dailyWage}$ × ${presentDays} يوم`
        : null,
      deductionBreakdown: {
        tardiness: {
          // نفس منطق الحقل المحفوظ بالأعلى: الرقم المصحَّح حين يتوفر، بدل الرقم الخام —
          // عشان يطابق الإكسل وصفحة سجل الحضور تماماً
          totalMinutes: payrollCorrections.correctedTotalLateMinutes ?? totalLateMinutes,
          compensatedByWork: totalCompensationMinutes,
          justified: justifiedLateMinutes,
          coveredByHourlyBalance: tardinessOffsetMinutesPayroll,
          deductibleMinutes: deductibleLateMinutes,
          deductedAsDays: lateDeductionDaysFromTiers,
          deductedAsMinutes: lateDeductionMinutes,
          amount: parseFloat(lateDeductionAmount.toFixed(2)),
        },
        earlyLeave: {
          totalMinutes: payrollCorrections.correctedTotalEarlyLeaveMinutes ?? totalEarlyLeaveMinutes,
          deductibleMinutes: earlyLeaveDeductionMinutes,
          deductedAsDays: earlyLeaveDeductionDaysFromTiers,
          amount: parseFloat(earlyLeaveDeductionAmount.toFixed(2)),
        },
        breakOverLimit: {
          totalMinutes: breakOverLimitMinutes,
          deductibleMinutes: breakDeductionMinutes,
          amount: parseFloat((breakDeductionMinutes * minuteRate).toFixed(2)),
        },
        absence: {
          days: absenceDeductionDaysCalc,
          amount: parseFloat(absenceDeductionAmount.toFixed(2)),
        },
        hourlyLeave: {
          paidMinutes: paidHourlyLeaveMinutes,
          unpaidMinutes: unpaidHourlyLeaveMinutes,
          tardinessOffsetMinutes: tardinessOffsetMinutesPayroll,
          autoOverLimitMinutes: autoLeaveOverLimitMinutes,
          autoOverLimitAmount: parseFloat((autoLeaveOverLimitMinutes * minuteRate).toFixed(2)),
          deductionAmount: parseFloat(hourlyLeaveAmount.toFixed(2)),
        },
        sickLeave: {
          total: parseFloat(sickLeaveDeductionAmount.toFixed(2)),
          details: sickLeaveDetails,
        },
        unpaidDailyLeave: {
          total: parseFloat(unpaidDailyDeductionAmount.toFixed(2)),
          days: parseFloat(totalUnpaidDailyDays.toFixed(1)),
        },
        unpaidLeave: parseFloat(unpaidLeaveAmount.toFixed(2)),
        advance: parseFloat(advanceDeduction.toFixed(2)),
        other: parseFloat(otherDeductionAmount.toFixed(2)),
        totalDeduction: parseFloat((
          totalDeductionAmount + absenceDeductionAmount + repeatLatePenaltyAmount
          + unpaidLeaveAmount + hourlyLeaveAmount + advanceDeduction
          + otherDeductionAmount + penaltyAmount
        ).toFixed(2)),
      },
      // K: appliedPolicySnapshot موسّع
      appliedPolicySnapshot: policy ? {
        policyId: policy.id,
        nameAr: policy.nameAr,
        lateToleranceMinutes: policy.lateToleranceMinutes,
        lateDeductionType: policy.lateDeductionType,
        lateDeductionTiers: policy.lateDeductionTiers,
        earlyLeaveDeductionType: policy.earlyLeaveDeductionType,
        earlyLeaveToleranceMinutes: policy.earlyLeaveToleranceMinutes,
        earlyLeaveDeductionTiers: policy.earlyLeaveDeductionTiers,
        absenceDeductionDays: policy.absenceDeductionDays,
        repeatLateThreshold: policy.repeatLateThreshold,
        repeatLatePenaltyDays: policy.repeatLatePenaltyDays,
        breakOverLimitDeduction: policy.breakOverLimitDeduction,
        monthlyLateToleranceMinutes: policy.monthlyLateToleranceMinutes ?? 120,
        excludedAllowanceTypes: excludedTypes,
        holidayOvertimeMultiplier: policy.holidayOvertimeMultiplier ?? 2.0,
        internalMissionDailyRate: policy.internalMissionDailyRate ?? 0,
        externalMissionDailyRate: policy.externalMissionDailyRate ?? 0,
        effectiveFrom: policy.effectiveFrom ?? null,
      } : null,
    };

    // H: Transaction — نظّف السلف القديمة، upsert الكشف، أنشئ الأقساط الجديدة
    return this.prisma.$transaction(async (tx) => {
      // احذف installments القديمة لنفس الموظف/الشهر (حالة إعادة التوليد)
      const existingInstallments = await tx.$queryRawUnsafe(`
        SELECT id, "advanceId", amount FROM users.salary_advance_installments
        WHERE year = $1 AND month = $2 AND "advanceId" IN (
          SELECT id FROM users.salary_advances WHERE "employeeId" = $3
        )
      `, year, month, employeeId) as Array<{ id: string; advanceId: string; amount: string }>;

      for (const ei of existingInstallments) {
        await tx.$executeRawUnsafe(`
          UPDATE users.salary_advances
          SET "remainingBalance" = "remainingBalance" + $1,
              "paidInstallments" = GREATEST(0, "paidInstallments" - 1),
              status = CASE WHEN status = 'COMPLETED' THEN 'ACTIVE' ELSE status END
          WHERE id = $2
        `, ei.amount, ei.advanceId);
      }
      await tx.$executeRawUnsafe(`
        DELETE FROM users.salary_advance_installments
        WHERE year = $1 AND month = $2 AND "advanceId" IN (
          SELECT id FROM users.salary_advances WHERE "employeeId" = $3
        )
      `, year, month, employeeId);

      // upsert الكشف
      const payroll = await tx.monthlyPayroll.upsert({
        where: { employeeId_year_month: { employeeId, year, month } },
        create: data,
        update: { ...data, confirmedBy: null, confirmedAt: null },
      });

      // أنشئ الأقساط الجديدة وحدّث رصيد السلف
      for (const inst of installmentsToCreate) {
        await tx.$executeRawUnsafe(`
          INSERT INTO users.salary_advance_installments
          ("id", "advanceId", year, month, amount, "payrollId")
          VALUES (gen_random_uuid(), $1, $2, $3, $4, $5)
        `, inst.advanceId, year, month, inst.amount, payroll.id);

        await tx.$executeRawUnsafe(`
          UPDATE users.salary_advances
          SET "remainingBalance" = "remainingBalance" - $1,
              "paidInstallments" = "paidInstallments" + 1,
              status = CASE
                WHEN ("remainingBalance" - $1) <= 0.01 THEN 'COMPLETED'
                ELSE status
              END
          WHERE id = $2
        `, inst.amount, inst.advanceId);
      }

      return payroll;
    });
  }

  private calcDeduction(minutes: number, type: string, tiersJson: string | null): number {
    if (minutes <= 0) return 0;
    if (type === 'MINUTE_BY_MINUTE') return minutes;
    if (type === 'TIERED' && tiersJson) {
      try {
        const tiers: Array<{ from: number; to: number; deductMinutes: number }> = JSON.parse(tiersJson);
        for (const tier of tiers) {
          if (minutes >= tier.from && minutes < tier.to) {
            return tier.deductMinutes;
          }
        }
        const last = tiers[tiers.length - 1];
        if (last && minutes >= last.from) return last.deductMinutes;
      } catch {}
    }
    return minutes;
  }

  /**
   * أيامُ الإجازة غير المدفوعة الواقعةُ في فترة الكشف وحدها.
   *
   * كانت تُؤخذ `totalDays` الطلبِ كلِّه، والإجازاتُ تُجلَب بشرط التقاطع مع الشهر —
   * فإجازةٌ من 25 كانون الأول إلى 5 كانون الثاني تُخصَم كاملةً في الشهرين.
   * الطلبُ الواقعُ كلُّه في الفترة يبقى على `totalDays` كما كان (ومنه نصفُ اليوم)،
   * والممتدُّ خارجها يُعَدُّ منه ما في الفترة من أيام الدوام غيرِ العطل الرسمية —
   * بقاعدة `calculateLeaveDays` نفسها في خدمة الإجازات.
   */
  private async unpaidLeaveDaysInPeriod(
    leave: { startDate: Date; endDate: Date; totalDays: number },
    periodStart: Date, periodEnd: Date, workDaysArray: number[],
  ): Promise<number> {
    const ls = new Date(leave.startDate);
    const le = new Date(leave.endDate);
    if (ls >= periodStart && le <= periodEnd) return Number(leave.totalDays) || 0;
    const s = ls < periodStart ? periodStart : ls;
    const e = le > periodEnd ? periodEnd : le;
    if (s > e) return 0;
    const sKey = s.toISOString().split('T')[0];
    const eKey = e.toISOString().split('T')[0];
    const hol = (await this.prisma.$queryRawUnsafe(
      `SELECT date::date AS d, COALESCE("endDate", date)::date AS e
       FROM leaves.holidays WHERE date::date <= $2::date AND COALESCE("endDate", date)::date >= $1::date`,
      sKey, eKey,
    )) as Array<{ d: Date; e: Date }>;
    const holidaySet = new Set<string>();
    for (const h of hol) {
      const d = new Date(h.d);
      while (d <= new Date(h.e)) { holidaySet.add(d.toISOString().split('T')[0]); d.setUTCDate(d.getUTCDate() + 1); }
    }
    let n = 0;
    const d = new Date(`${sKey}T00:00:00.000Z`);
    const end = new Date(`${eKey}T00:00:00.000Z`);
    while (d <= end) {
      const k = d.toISOString().split('T')[0];
      if (workDaysArray.includes(d.getUTCDay()) && !holidaySet.has(k)) n++;
      d.setUTCDate(d.getUTCDate() + 1);
    }
    return n;
  }

  private countWorkingDaysInRange(from: Date, to: Date, workDaysArray: number[]): number {
    let count = 0;
    const current = new Date(from);
    while (current <= to) {
      if (workDaysArray.includes(current.getDay())) count++;
      current.setDate(current.getDate() + 1);
    }
    return count;
  }

  private async getWorkingDaysInfo(employeeId: string, startDate: Date, endDate: Date): Promise<{
    count: number; workDaysArray: number[]; dailyWorkMinutes: number;
    workStartTime: string | null; workEndTime: string | null;
    lateToleranceMin: number; shiftType: string;
    // الحد الأدنى لدقائق العمل — للوردية المرنة وحدها
    minimumWorkMinutes: number | null;
    // تاريخ سريان إسناد الوردية للموظف. إسناد الوردية لا يحفظ تاريخاً: تغييرها
    // يستبدل السطر بدل أن يُغلقه، فلا تُعرف وردية الأيام السابقة لهذا التاريخ.
    scheduleEffectiveFrom: Date | null;
    // فترات أوقات الوردية المتقاطعة مع الشهر — لازمة كي يُحسب كل يوم بوقته
    scheduleTimeHistory: Array<{
      workStartTime: string | null; workEndTime: string | null;
      effectiveFrom: Date; effectiveTo: Date | null;
    }>;
    // إسنادات الوردية المتقاطعة مع الشهر — بما فيها المؤرشفة — لا الإسناد النشط
    // وحده: الموظف الذي تبدّلت ورديته داخل الشهر لكل قسم من أيامه وردية أخرى.
    scheduleAssignments: Array<{
      effectiveFrom: Date; effectiveTo: Date | null;
      scheduleId: string; shiftType: string;
      minimumWorkMinutes: number | null;
      workStartTime: string | null; workEndTime: string | null;
      timeHistory: Array<{
        workStartTime: string | null; workEndTime: string | null;
        effectiveFrom: Date; effectiveTo: Date | null;
      }>;
    }>;
  }> {
    const schedule = await this.prisma.employeeSchedule.findFirst({
      where: {
        employeeId,
        isActive: true,
        effectiveFrom: { lte: endDate },
        OR: [{ effectiveTo: null }, { effectiveTo: { gte: startDate } }],
      },
      include: { schedule: true },
    });

    let workDaysArray: number[] = [0, 1, 2, 3, 4];
    if (schedule?.schedule?.workDays) {
      try { workDaysArray = JSON.parse(schedule.schedule.workDays); } catch {}
    }

    // وقت البداية/النهاية يُؤخذ من النسخة التاريخية الفعّالة بتاريخ نهاية فترة الراتب
    // (work_schedule_time_history)، لا من القيمة الحية الحالية لـwork_schedules — حتى تعديل
    // لاحق على وقت الوردية ما يأثر بأثر رجعي على رواتب فترات سابقة
    let resolvedWorkStartTime: string | null = null;
    let resolvedWorkEndTime: string | null = null;
    // كل فترات أوقات الوردية المتقاطعة مع الشهر، لا فترة واحدة: الوردية قد تتغيّر
    // في منتصف الشهر، وسؤالُها عن آخر يوم وحده يطبّق الوقت الجديد بأثر رجعي على
    // أيام مضت — فيظهر الموظف متأخراً كل يوم قبل التغيير.
    let scheduleTimeHistory: Array<{
      workStartTime: string | null; workEndTime: string | null;
      effectiveFrom: Date; effectiveTo: Date | null;
    }> = [];
    if (schedule?.scheduleId) {
      const startDateStr = startDate.toISOString().split('T')[0];
      const endDateStr = endDate.toISOString().split('T')[0];
      scheduleTimeHistory = (await this.prisma.$queryRawUnsafe(
        `SELECT "workStartTime", "workEndTime", "effectiveFrom", "effectiveTo"
         FROM attendance.work_schedule_time_history
         WHERE "scheduleId" = $1
           AND "effectiveFrom"::date <= $3::date
           AND ("effectiveTo" IS NULL OR "effectiveTo"::date > $2::date)
         ORDER BY "effectiveFrom" ASC`,
        schedule.scheduleId, startDateStr, endDateStr,
      )) as typeof scheduleTimeHistory;

      // الفترة السارية آخر الشهر تبقى المرجع العام (طول الدوام اليومي، منتصف الوردية…)
      const atEnd = [...scheduleTimeHistory].reverse().find(
        (h) => new Date(h.effectiveFrom) <= endDate,
      ) ?? scheduleTimeHistory[scheduleTimeHistory.length - 1];
      resolvedWorkStartTime = atEnd?.workStartTime ?? null;
      resolvedWorkEndTime = atEnd?.workEndTime ?? null;
    }

    // كل إسنادات الوردية المتقاطعة مع الشهر، والمؤرشفة منها داخلة: بها يُحسب كل
    // يوم بالوردية التي كانت سارية فيه فعلاً. الاستعلام أعلاه يأخذ الإسناد النشط
    // وحده ويبقى كما هو — فهو مرجع الشهر العام (أيام العمل، طول الدوام).
    const assignmentRows = await this.prisma.employeeSchedule.findMany({
      where: {
        employeeId,
        effectiveFrom: { lte: endDate },
        OR: [{ effectiveTo: null }, { effectiveTo: { gte: startDate } }],
      },
      include: { schedule: true },
      orderBy: { effectiveFrom: 'asc' },
    });

    const assignmentScheduleIds = [...new Set(assignmentRows.map((a: any) => a.scheduleId as string))];
    type TimeRow = {
      scheduleId: string; workStartTime: string | null; workEndTime: string | null;
      effectiveFrom: Date; effectiveTo: Date | null;
    };
    const assignmentTimeRows: TimeRow[] = assignmentScheduleIds.length
      ? ((await this.prisma.$queryRawUnsafe(
          `SELECT "scheduleId", "workStartTime", "workEndTime", "effectiveFrom", "effectiveTo"
           FROM attendance.work_schedule_time_history
           WHERE "scheduleId"::text = ANY($1::text[])
           ORDER BY "effectiveFrom" ASC`,
          assignmentScheduleIds,
        )) as TimeRow[])
      : [];

    const scheduleAssignments = assignmentRows.map((a: any) => ({
      effectiveFrom: a.effectiveFrom as Date,
      effectiveTo: (a.effectiveTo ?? null) as Date | null,
      scheduleId: a.scheduleId as string,
      shiftType: ((a.schedule as any)?.shiftType ?? 'DAY') as string,
      minimumWorkMinutes: ((a.schedule as any)?.minimumWorkMinutes ?? null) as number | null,
      workStartTime: ((a.schedule as any)?.workStartTime ?? null) as string | null,
      workEndTime: ((a.schedule as any)?.workEndTime ?? null) as string | null,
      timeHistory: assignmentTimeRows.filter((h) => h.scheduleId === a.scheduleId),
    }));

    let dailyWorkMinutes = 480;
    if (resolvedWorkStartTime && resolvedWorkEndTime) {
      const [sh, sm] = resolvedWorkStartTime.split(':').map(Number);
      const [eh, em] = resolvedWorkEndTime.split(':').map(Number);
      const computed = (eh * 60 + em) - (sh * 60 + sm);
      if (computed > 0) dailyWorkMinutes = computed;
    }

    let count = 0;
    const current = new Date(startDate);
    while (current <= endDate) {
      if (workDaysArray.includes(current.getDay())) count++;
      current.setDate(current.getDate() + 1);
    }
    return {
      count, workDaysArray, dailyWorkMinutes,
      workStartTime: resolvedWorkStartTime,
      workEndTime: resolvedWorkEndTime,
      scheduleTimeHistory,
      lateToleranceMin: schedule?.schedule?.lateToleranceMin ?? 0,
      shiftType: (schedule?.schedule as any)?.shiftType ?? 'DAY',
      minimumWorkMinutes: (schedule?.schedule as any)?.minimumWorkMinutes ?? null,
      scheduleEffectiveFrom: schedule?.effectiveFrom ?? null,
      scheduleAssignments,
    };
  }

  // ==================== Read ====================

  /**
   * يرجّع شهر الانفكاك (بصيغة سنة*100+شهر) لكل موظف منفكّ عندو تاريخ انفكاك مسجَّل.
   * الموظف الفاعل، أو المنفكّ بلا تاريخ مسجَّل، ما يرجع بالخريطة إطلاقاً فما يتأثر.
   * قراءة فقط — ما بتحذف ولا بتعدّل أي سطر بقاعدة البيانات.
   */
  private async getSeparationMonthKeys(employeeIds: string[]): Promise<Map<string, number>> {
    const sepKeyById = new Map<string, number>();
    const empIds = [...new Set(employeeIds)];
    if (empIds.length === 0) return sepKeyById;
    const sepRows = (await this.prisma.$queryRawUnsafe(`
      SELECT e.id, e."separationDate"
      FROM users.employees e
      WHERE e.id = ANY($1::text[])
        AND e."employmentStatus" <> 'ACTIVE'
        AND e."separationDate" IS NOT NULL
    `, empIds)) as Array<{ id: string; separationDate: Date }>;
    for (const r of sepRows) {
      const d = new Date(r.separationDate);
      sepKeyById.set(r.id, d.getUTCFullYear() * 100 + (d.getUTCMonth() + 1));
    }
    return sepKeyById;
  }

  /** هل يظهر كشف هذا الشهر للموظف؟ يختفي فقط إذا انفكّ قبل بداية شهر الكشف. */
  private isVisibleAfterSeparation(sepKeyById: Map<string, number>, employeeId: string, year: number, month: number): boolean {
    const sepKey = sepKeyById.get(employeeId);
    if (sepKey === undefined) return true;
    return sepKey >= year * 100 + month;
  }

  async findAll(query: { year?: number; month?: number; departmentId?: string; status?: string }) {
    const where: any = {};
    if (query.year) where.year = query.year;
    if (query.month) where.month = query.month;
    if (query.status) where.status = query.status;

    const allPayrolls = await this.prisma.monthlyPayroll.findMany({
      where,
      include: { policy: { select: { nameAr: true, nameEn: true } } },
      orderBy: [{ year: 'desc' }, { month: 'desc' }, { employeeId: 'asc' }],
    });

    // المستقيل يظهر بكشف شهر انفكاكه وما قبله فقط، ومن الشهر التالي ما يظهر بالجدول
    const sepKeyById = await this.getSeparationMonthKeys(allPayrolls.map(p => p.employeeId));
    const payrolls = allPayrolls.filter(p => this.isVisibleAfterSeparation(sepKeyById, p.employeeId, p.year, p.month));

    if (query.departmentId) {
      const empIds = (await this.prisma.$queryRawUnsafe(
        `SELECT id FROM users.employees WHERE "departmentId" = $1 AND "deletedAt" IS NULL`,
        query.departmentId,
      ) as Array<{ id: string }>).map(e => e.id);
      return payrolls.filter(p => empIds.includes(p.employeeId));
    }

    return payrolls;
  }

  async findOne(employeeId: string, year: number, month: number) {
    const payroll = await this.prisma.monthlyPayroll.findUnique({
      where: { employeeId_year_month: { employeeId, year, month } },
      include: { policy: true },
    });
    if (!payroll) throw new NotFoundException('كشف الراتب غير موجود');
    return payroll;
  }

  // ==================== Confirm ====================

  async confirm(id: string, confirmedBy: string) {
    const payroll = await this.prisma.monthlyPayroll.findUnique({ where: { id } });
    if (!payroll) throw new NotFoundException('كشف الراتب غير موجود');
    return this.prisma.monthlyPayroll.update({
      where: { id },
      data: { status: 'CONFIRMED', confirmedBy, confirmedAt: new Date() },
    });
  }

  // ==================== Payslip ====================

  async getPayslip(employeeId: string, year: number, month: number) {
    const payroll = await this.prisma.monthlyPayroll.findUnique({
      where: { employeeId_year_month: { employeeId, year, month } },
      include: { policy: { select: { nameAr: true, nameEn: true } } },
    });
    if (!payroll) throw new NotFoundException('كشف الراتب غير موجود');

    const empData = await this.prisma.$queryRaw<Array<{
      employeeNumber: string;
      firstNameAr: string;
      lastNameAr: string;
      firstNameEn: string | null;
      lastNameEn: string | null;
      jobTitle: string | null;
      departmentName: string | null;
      hireDate: Date | null;
    }>>`
      SELECT e."employeeNumber", e."firstNameAr", e."lastNameAr", e."firstNameEn", e."lastNameEn",
             jt."nameAr" as "jobTitle", d."nameAr" as "departmentName", e."hireDate"
      FROM users.employees e
      LEFT JOIN users.job_titles jt ON e."jobTitleId" = jt.id
      LEFT JOIN users.departments d ON e."departmentId" = d.id
      WHERE e.id = ${employeeId}
    `;

    const emp = empData[0] as typeof empData[0] | undefined;
    const allowancesBreakdown = payroll.allowancesBreakdown
      ? JSON.parse(payroll.allowancesBreakdown)
      : {};

    const monthNames = ['يناير','فبراير','مارس','أبريل','مايو','يونيو',
                        'يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'];

    return {
      payrollId: payroll.id,
      period: { year, month, monthName: monthNames[month - 1] },
      employee: {
        id: employeeId,
        employeeNumber: emp?.employeeNumber,
        firstNameAr: emp?.firstNameAr,
        lastNameAr: emp?.lastNameAr,
        firstNameEn: emp?.firstNameEn,
        lastNameEn: emp?.lastNameEn,
        fullNameAr: emp ? `${emp.firstNameAr} ${emp.lastNameAr}` : undefined,
        fullNameEn: emp?.firstNameEn ? `${emp.firstNameEn} ${emp.lastNameEn ?? ''}`.trim() : undefined,
        jobTitle: emp?.jobTitle,
        department: emp?.departmentName,
        hireDate: emp?.hireDate,
      },
      attendance: {
        workingDays: payroll.workingDays,
        presentDays: payroll.presentDays,
        absentDays: payroll.absentDays,
        absentUnjustified: payroll.absentUnjustified,
        lateDays: payroll.lateDays,
        totalLateMinutes: payroll.totalLateMinutes,
        overtimeMinutes: payroll.overtimeMinutes,
        overtimeWorkdayMinutes: (payroll as any).overtimeWorkdayMinutes ?? 0,
        overtimeHolidayMinutes: (payroll as any).overtimeHolidayMinutes ?? 0,
      },
      leaves: {
        paidLeaveDays: (payroll as any).paidLeaveDays ?? 0,
        unpaidLeaveDays: (payroll as any).unpaidLeaveDays ?? 0,
        sickLeaveDays: (payroll as any).sickLeaveDays ?? 0,
        hourlyLeaveMinutes: (payroll as any).hourlyLeaveMinutes ?? 0,
      },
      missions: {
        internalMissionDays: (payroll as any).internalMissionDays ?? 0,
        internalMissionAmount: Number((payroll as any).internalMissionAmount ?? 0),
        externalMissionDays: (payroll as any).externalMissionDays ?? 0,
        externalMissionAmount: Number((payroll as any).externalMissionAmount ?? 0),
      },
      salary: {
        currency: payroll.currency || 'USD',
        basicSalary: payroll.basicSalary ? Number(payroll.basicSalary) : 0,
        dailyWageSnapshot: (payroll as any).dailyWageSnapshot ? Number((payroll as any).dailyWageSnapshot) : null,
        hourlyRate: Number((payroll as any).hourlyRate ?? 0),
        allowances: {
          total: payroll.allowancesTotal ? Number(payroll.allowancesTotal) : 0,
          breakdown: allowancesBreakdown,
        },
        overtimePay: payroll.overtimePay ? Number(payroll.overtimePay) : 0,
        overtimeWorkdayPay: Number((payroll as any).overtimeWorkdayPay ?? 0),
        overtimeHolidayPay: Number((payroll as any).overtimeHolidayPay ?? 0),
        commissionAmount: Number((payroll as any).commissionAmount ?? 0),
        grossSalary: payroll.grossSalary ? Number(payroll.grossSalary) : 0,
        bonusAmount: payroll.bonusAmount ? Number(payroll.bonusAmount) : 0,
        bonusDetails: payroll.bonusDetails ? JSON.parse(payroll.bonusDetails) : [],
        penaltyAmount: payroll.penaltyAmount ? Number(payroll.penaltyAmount) : 0,
        penaltyDetails: payroll.penaltyDetails ? JSON.parse(payroll.penaltyDetails) : [],
        deductions: {
          attendanceDeduction: payroll.deductionAmount ? Number(payroll.deductionAmount) : 0,
          absenceDeduction: payroll.absenceDeductionAmount ? Number(payroll.absenceDeductionAmount) : 0,
          unpaidLeaveAmount: Number((payroll as any).unpaidLeaveAmount ?? 0),
          hourlyLeaveAmount: Number((payroll as any).hourlyLeaveAmount ?? 0),
          advanceDeduction: Number((payroll as any).advanceDeduction ?? 0),
          otherDeductionAmount: Number((payroll as any).otherDeductionAmount ?? 0),
          otherDeductionNotes: (payroll as any).otherDeductionNotes ?? null,
          totalDeduction: payroll.deductionBreakdown
            ? (payroll.deductionBreakdown as any).totalDeduction ?? 0
            : (payroll.deductionAmount ? Number(payroll.deductionAmount) : 0)
              + (payroll.absenceDeductionAmount ? Number(payroll.absenceDeductionAmount) : 0),
        },
        netSalary: payroll.netSalary ? Number(payroll.netSalary) : 0,
        roundedNetSalary: (payroll as any).roundedNetSalary ?? Math.round(payroll.netSalary ? Number(payroll.netSalary) : 0),
      },
      status: payroll.status,
      employmentStatusAtGenTime: (payroll as any).employmentStatusAtGenTime ?? null,
      notes: (payroll as any).notes ?? null,
      policy: payroll.policy,
      generatedAt: payroll.generatedAt,
      confirmedBy: payroll.confirmedBy,
      confirmedAt: payroll.confirmedAt,
    };
  }

  // ==================== Export ====================

  async exportMonth(year: number, month: number) {
    const payrolls = await this.prisma.monthlyPayroll.findMany({
      where: { year, month, status: 'CONFIRMED' },
    });

    const summary = payrolls.map(p => ({
      employeeId: p.employeeId,
      year: p.year,
      month: p.month,
      currency: p.currency,
      basicSalary: p.basicSalary ? Number(p.basicSalary) : 0,
      allowancesTotal: p.allowancesTotal ? Number(p.allowancesTotal) : 0,
      overtimePay: p.overtimePay ? Number(p.overtimePay) : 0,
      grossSalary: p.grossSalary ? Number(p.grossSalary) : 0,
      totalDeductions: (p.deductionBreakdown as any)?.totalDeduction
        ?? ((p.deductionAmount ? Number(p.deductionAmount) : 0)
          + (p.absenceDeductionAmount ? Number(p.absenceDeductionAmount) : 0)),
      netSalary: p.netSalary ? Number(p.netSalary) : 0,
      roundedNetSalary: (p as any).roundedNetSalary ?? Math.round(p.netSalary ? Number(p.netSalary) : 0),
    }));

    const totalNet = summary.reduce((sum, p) => sum + p.roundedNetSalary, 0);

    await this.prisma.monthlyPayroll.updateMany({
      where: { year, month, status: 'CONFIRMED' },
      data: { status: 'EXPORTED' },
    });

    return {
      year,
      month,
      exportedCount: payrolls.length,
      totalNetSalary: parseFloat(totalNet.toFixed(2)),
      payrolls: summary,
    };
  }

  // ==================== XLSX Export ====================

  async exportXlsx(year: number, month: number, res: Response) {
    const allPayrolls = await this.prisma.monthlyPayroll.findMany({
      where: { year, month },
      orderBy: { createdAt: 'asc' },
    });

    // نفس قاعدة الجدول: المستقيل يبقى بإكسل شهر انفكاكه، ومن الشهر التالي ما يطلع
    const sepKeyById = await this.getSeparationMonthKeys(allPayrolls.map(p => p.employeeId));
    const payrolls = allPayrolls.filter(p => this.isVisibleAfterSeparation(sepKeyById, p.employeeId, p.year, p.month));

    const empIds = payrolls.map(p => p.employeeId);
    let employees: any[] = [];
    if (empIds.length > 0) {
      employees = await this.prisma.$queryRawUnsafe(`
        SELECT e.id, e."firstNameAr", e."lastNameAr", e."workType", e."hireDate",
               e."employmentStatus",
               jt."nameAr" as "jobTitleAr"
        FROM users.employees e
        LEFT JOIN users.job_titles jt ON jt.id = e."jobTitleId"
        WHERE e.id = ANY($1::text[])
      `, empIds) as any[];
    }
    const empMap = new Map(employees.map(e => [e.id, e]));

    // تفصيل الإجازات اليومية حسب نوع الإجازة (يستثني الساعية والتعويضية التلقائية — لها أعمدتها الخاصة)
    const monthStart = new Date(Date.UTC(year, month - 1, 1));
    const monthEnd = new Date(Date.UTC(year, month, 0));
    let leaveTypeRows: Array<{ employeeId: string; typeName: string; isPaid: boolean; days: number }> = [];
    if (empIds.length > 0) {
      leaveTypeRows = await this.prisma.$queryRawUnsafe(`
        SELECT lr."employeeId", lt."nameAr" as "typeName", lt."isPaid",
               SUM(
                 CASE
                   WHEN lr."startDate"::date = lr."endDate"::date THEN
                     -- طلب يوم واحد (يشمل نصف اليوم) — استخدام totalDays المخزَّن مباشرة (0.5 أو 1)
                     -- بدل حساب تاريخ النهاية-البداية+1 اللي كان يتجاهل isHalfDay ويحسب أي يوم كيوم كامل
                     CASE WHEN lr."startDate"::date BETWEEN $2::date AND $3::date THEN lr."totalDays" ELSE 0 END
                   WHEN lr."startDate"::date >= $2::date AND lr."endDate"::date <= $3::date THEN
                     -- طلب متعدد الأيام واقع كاملاً ضمن الشهر: totalDays المخزَّن هو عدد أيام العمل
                     -- الفعلية (يستثني الجُمع والعطل)، بينما فرق التقويم كان يعدّها كأيام إجازة.
                     -- مؤكَّد بحالة حقيقية: طلب 10-13/9 مسجَّل 3 أيام (10، 12، 13) وكان يظهر بالإكسل 4
                     -- أيام لأنه عدّ الجمعة 11/9 معها.
                     lr."totalDays"
                   ELSE
                     -- طلب عابر لحدود الشهر فقط: يبقى على تداخل التقويم القديم بدون تغيير، لأن
                     -- totalDays يخص الطلب كاملاً ولا يمكن اشتقاق حصة هذا الشهر منه
                     GREATEST((LEAST(lr."endDate"::date, $3::date) - GREATEST(lr."startDate"::date, $2::date) + 1)::float, 0)
                 END
               ) as days
        FROM leaves.leave_requests lr
        JOIN leaves.leave_types lt ON lt.id = lr."leaveTypeId"
        WHERE lr."employeeId" = ANY($1::text[])
          AND lr.status = 'APPROVED'
          AND lr."deletedAt" IS NULL
          AND lr."isHourlyLeave" = false
          AND (lr.source IS NULL OR lr.source = 'EMPLOYEE_REQUEST')
          AND lr."startDate" <= $3 AND lr."endDate" >= $2
        GROUP BY lr."employeeId", lt."nameAr", lt."isPaid"
      `, empIds, monthStart, monthEnd) as any[];
    }
    // أيام خُصمت من الرصيد السنوي عبر قرار HR على تبرير («موافقة مع خصم من السنوية»):
    // لا تُنشئ طلب إجازة، فلم تكن تظهر في عمود الإجازة السنوية. تُنسب لشهر يوم التنبيه.
    const annualFromJustification = new Map<string, number>();
    if (empIds.length > 0) {
      const justDeductRows = await this.prisma.$queryRawUnsafe(`
        SELECT j."employeeId", SUM((l.metadata->>'deductedDays')::float) AS days
        FROM public.audit_logs l
        JOIN attendance.attendance_justifications j ON j.id = l."resourceId"
        JOIN attendance.attendance_alerts aa ON aa.id = j."alertId"
        WHERE l.action = 'ANNUAL_LEAVE_DEDUCTED' AND l.resource = 'attendance_justification'
          AND j."employeeId" = ANY($1::text[])
          AND aa.date >= $2::date AND aa.date <= $3::date
        GROUP BY j."employeeId"
      `, empIds, monthStart, monthEnd).catch((err: any) => {
        console.error(`[payroll export] annual-from-justification query failed: ${err?.message}`);
        return [];
      }) as Array<{ employeeId: string; days: number }>;
      for (const row of justDeductRows) {
        if (Number(row.days) > 0) annualFromJustification.set(row.employeeId, Number(row.days));
      }
    }

    const leaveTypeNames = [...new Set([
      ...leaveTypeRows.map(r => r.typeName),
      ...(annualFromJustification.size > 0 ? ['إجازة سنوية'] : []),
    ])].sort();
    const leaveTypeByEmployee = new Map<string, Map<string, number>>();
    for (const row of leaveTypeRows) {
      if (!leaveTypeByEmployee.has(row.employeeId)) leaveTypeByEmployee.set(row.employeeId, new Map());
      leaveTypeByEmployee.get(row.employeeId)!.set(row.typeName, Number(row.days));
    }

    // عدد أيام نصف اليوم "غير المدفوعة" لكل موظف خلال الشهر — مرتبطة بطلب إجازة نصف يوم معتمد
    // من نوع غير مدفوع (isPaid=false) تحديداً. سابقاً كان يُحسب أي سجل حضور فيه halfDayPeriod
    // بغض النظر عن السبب، فكان يحتسب حتى أنصاف الأيام المرتبطة بإجازة سنوية مدفوعة (خلل، مؤكَّد
    // على فاطمة الخلف: يومين إجازة سنوية نصفية كانوا يُحسبوا هنا كـ"نصف يوم غير مدفوع" بالغلط).
    const halfDayByEmployee = new Map<string, number>();
    if (empIds.length > 0) {
      const halfDayRows = await this.prisma.$queryRawUnsafe(`
        SELECT ar."employeeId", COUNT(*)::int as count
        FROM attendance.attendance_records ar
        JOIN leaves.leave_requests lr
          ON lr."employeeId" = ar."employeeId"
          AND lr."isHalfDay" = true
          AND lr.status = 'APPROVED'
          AND lr."deletedAt" IS NULL
          AND lr."startDate"::date = ar.date::date
        JOIN leaves.leave_types lt ON lt.id = lr."leaveTypeId" AND lt."isPaid" = false
        WHERE ar."employeeId" = ANY($1::text[])
          AND ar."halfDayPeriod" IS NOT NULL
          AND ar.date >= $2 AND ar.date <= $3
        GROUP BY ar."employeeId"
      `, empIds, monthStart, monthEnd) as Array<{ employeeId: string; count: number }>;
      for (const row of halfDayRows) {
        halfDayByEmployee.set(row.employeeId, Number(row.count));
      }
    }

    const workTypeAr = (wt: string | null): string => {
      switch (wt) {
        case 'FULL_TIME': return 'كامل';
        case 'PART_TIME': return 'جزئي';
        case 'REMOTE': return 'أونلاين';
        default: return '—';
      }
    };

    // جمع أنواع البدلات الموجودة فعلاً في بيانات الشهر — ديناميكي
    const allowanceArNames: Record<string, string> = {
      FOOD: 'بدل طعام',
      PREVIOUS_EXPERIENCE: 'بدل خبرة سابقة',
      ACADEMIC_DEGREE: 'بدل شهادة أكاديمية',
      WORK_NATURE: 'بدل طبيعة عمل',
      RESPONSIBILITY: 'بدل مسؤولية',
      RESIDENCE: 'بدل سكن',
      ACTING_POSITION: 'بدل شغل منصب آخر',
    };
    const allAllowanceKeys = new Set<string>();
    for (const p of payrolls) {
      const ab = p.allowancesBreakdown ? JSON.parse(p.allowancesBreakdown as string) : {};
      for (const k of Object.keys(ab)) { if (Number(ab[k]) > 0) allAllowanceKeys.add(k); }
    }
    const allowanceKeys = [...allAllowanceKeys].sort();

    // الأنواع المدمجة في إجازات بأجر (مدفوعة فقط، ما عدا السنوية والمرضية)
    const paidLeaveTypeNamesSet = new Set(
      leaveTypeRows.filter(r => r.isPaid).map(r => r.typeName),
    );
    if (annualFromJustification.size > 0) paidLeaveTypeNamesSet.add('إجازة سنوية');
    // الأنواع غير المدفوعة المسمّاة (عمرة مثلاً) — لتوضيح خلية «إجازات بلا راتب»
    const unpaidLeaveTypeNamesSet = new Set(
      leaveTypeRows.filter(r => !r.isPaid).map(r => r.typeName)
        .filter(n => n !== 'إجازة بدون راتب' && n !== 'إجازة نصف يوم / يوم غير مدفوعة'),
    );
    const HIDE_FROM_INDIVIDUAL = ['إجازة وفاة'];
    const individualLeaveNames = leaveTypeNames.filter(n =>
      !HIDE_FROM_INDIVIDUAL.includes(n) && paidLeaveTypeNamesSet.has(n),
    );
    const PAID_LEAVE_EXCLUDE = new Set(['إجازة سنوية', 'إجازة مرضية']);

    // بناء أعمدة أنواع الإجازات مع حقن قيمة استقطاع الإجازة المرضية بعد إجازة مرضية مباشرة
    const leaveHeaders: string[] = [];
    let sickLeaveHeaderInserted = false;
    for (const name of individualLeaveNames) {
      leaveHeaders.push(name === 'إجازة سنوية' ? 'إجازة سنوية (إجازة إدارية)' : name);
      if (name === 'إجازة مرضية') {
        leaveHeaders.push('$ قيمة استقطاع الإجازة المرضية');
        sickLeaveHeaderInserted = true;
      }
    }
    if (!sickLeaveHeaderInserted) leaveHeaders.push('$ قيمة استقطاع الإجازة المرضية');

    const headers = [
      'اسم الموظف', 'تاريخ التعيين', 'المسمى الوظيفي', 'نوع الدوام', '$ الراتب الأساسي',
      ...allowanceKeys.map(k => '$ ' + (allowanceArNames[k] ?? k)),
      '$ الأجر الساعي', 'إجازات بأجر', ...leaveHeaders, 'إجازات بلا راتب',
      '$ قيمة الإجازات بلا راتب', 'إجازة نصف يوم (بلا راتب)', '$ قيمة خصم إجازة نصف يوم',
      'إجمالي دقائق التأخير', 'إجمالي دقائق الخروج المبكر',
      'الإجازة الساعية التلقائية', '$ قيمة الإجازات الساعية', 'الإجازة الساعية اليدوية', '$ قيمة خصم الساعية اليدوية',
      'أيام الغياب', '$ قيمة استقطاع الغياب',
      'إضافي أيام عادية (س)', '$ قيمة إضافي عادي',
      'إضافي أيام عطل (س)', '$ قيمة إضافي عطل',
      'أيام مهمة داخلية', '$ قيمة المهمات الداخلية',
      'أيام مهمة خارجية', '$ قيمة المهمات الخارجية',
      '$ مكافآت', '$ عقوبات مادية',
      '$ عمولة مبيعات', '$ سلف', '$ خصومات أخرى', '$ إضافات أخرى',
      '$ الراتب الصافي', '$ تقريب', 'ملاحظات',
    ];

    const rows = payrolls.filter(p => {
      const emp = empMap.get(p.employeeId);
      return emp?.employmentStatus === 'ACTIVE';
    }).map(p => {
      const emp = empMap.get(p.employeeId);
      const allowances = p.allowancesBreakdown ? JSON.parse(p.allowancesBreakdown as string) : {};
      const bd = p.deductionBreakdown as any;
      const empLeaveTypes = leaveTypeByEmployee.get(p.employeeId);
      const leaveValuesWithSick: number[] = [];
      let sickLeaveValueInserted = false;
      for (const name of individualLeaveNames) {
        leaveValuesWithSick.push(
          (empLeaveTypes?.get(name) ?? 0)
          + (name === 'إجازة سنوية' ? (annualFromJustification.get(p.employeeId) ?? 0) : 0),
        );
        if (name === 'إجازة مرضية') {
          leaveValuesWithSick.push(Number(bd?.sickLeave?.total ?? 0));
          sickLeaveValueInserted = true;
        }
      }
      if (!sickLeaveValueInserted) leaveValuesWithSick.push(Number(bd?.sickLeave?.total ?? 0));

      // خلية إجازات بأجر: مجموعُ أيام الأنواع المسمّاة نفسِها (وفاة/حج/…) من طلبات الإجازة.
      // كانت `paidLeaveDays` المخزَّنة ناقصَ السنوية — والكشفُ أصلاً لا يُدخل السنوية فيها،
      // فتُطرح مرّتين: موظفٌ بإجازة وفاة يومٍ وسنويةٍ يومين ظهر صفراً بلا ذكرٍ للوفاة.
      const paidTypeEntries = [...(empLeaveTypes?.entries() ?? [])]
        .filter(([name, days]) => paidLeaveTypeNamesSet.has(name) && !PAID_LEAVE_EXCLUDE.has(name) && days > 0);
      const paidTypeLabels = paidTypeEntries.map(([name]) => name);
      const paidDaysTotal = paidTypeEntries.reduce((sum, [, days]) => sum + Number(days), 0);
      const paidLeaveCell = paidDaysTotal > 0 && paidTypeLabels.length > 0
        ? `${paidDaysTotal} (${paidTypeLabels.join('/')})`
        : paidDaysTotal;

      // خلية إجازات بلا راتب: يُسمّى النوعُ بين قوسين كخلية «إجازات بأجر» (مثلاً «11 (إجازة عمرة)»)
      // — للعرض وحده، والرقمُ نفسُه بلا تغيير. «بدون راتب» العامة لا تُسمّى (اسمُ العمود يكفي)،
      // ونصفُ اليوم غيرُ المدفوع له عمودُه.
      const unpaidDaysTotal = Number((p as any).unpaidLeaveDays ?? 0);
      const unpaidTypeLabels = [...(empLeaveTypes?.entries() ?? [])]
        .filter(([name, days]) => unpaidLeaveTypeNamesSet.has(name) && days > 0)
        .map(([name]) => name);
      const unpaidLeaveCell = unpaidDaysTotal > 0 && unpaidTypeLabels.length > 0
        ? `${unpaidDaysTotal} (${unpaidTypeLabels.join('/')})`
        : unpaidDaysTotal;

      return [
        `${emp?.firstNameAr ?? ''} ${emp?.lastNameAr ?? ''}`.trim() || '—',
        emp?.hireDate ? new Date(emp.hireDate).toISOString().split('T')[0] : '—',
        emp?.jobTitleAr ?? '—',
        workTypeAr(emp?.workType),
        Number(p.basicSalary ?? 0),
        ...allowanceKeys.map(k => Number(allowances[k] ?? 0)),
        Number((p as any).hourlyRate ?? 0),
        paidLeaveCell,
        ...leaveValuesWithSick,
        unpaidLeaveCell,
        Number((p as any).unpaidLeaveAmount ?? 0),
        halfDayByEmployee.get(p.employeeId) ?? 0,
        // قيمة خصم أنصاف الأيام غير المدفوعة = عدد الأنصاف × نصف يوم × الأجر اليومي.
        // عمود إيضاحي فقط: الإجازة النصفية غير المدفوعة محسوبة أصلاً ضمن unpaidLeaveDays
        // بقيمة 0.5 يوم، وقيمتها داخلة بعمود "$ قيمة الإجازات بلا راتب" — مو خصم إضافي.
        parseFloat(((halfDayByEmployee.get(p.employeeId) ?? 0) * 0.5 * Number((p as any).dailyRate ?? 0)).toFixed(2)),
        Number((p as any).totalLateMinutesEffective ?? 0),
        Number((p as any).totalEarlyLeaveMinutes ?? 0),
        parseFloat(((Number((p as any).tardinessOffsetMinutes ?? 0) + Number((p as any).lateDeductionMinutes ?? 0) + Number((p as any).earlyLeaveDeductionMinutes ?? 0) + Number(bd?.hourlyLeave?.autoOverLimitMinutes ?? 0)) / 60).toFixed(2)),
        Number(bd?.hourlyLeave?.autoOverLimitAmount ?? 0),
        parseFloat(((Number((p as any).paidHourlyLeaveMinutes ?? 0) + Number((p as any).unpaidHourlyLeaveMinutes ?? 0)) / 60).toFixed(2)),
        parseFloat((Number((p as any).unpaidHourlyLeaveMinutes ?? 0) * Number((p as any).minuteRate ?? 0)).toFixed(2)),
        Number((p as any).absentUnjustified ?? 0),
        Number(bd?.absence?.amount ?? (p as any).absenceDeductionAmount ?? 0),
        parseFloat((Number((p as any).overtimeWorkdayMinutes ?? 0) / 60).toFixed(2)),
        Number((p as any).overtimeWorkdayPay ?? 0),
        parseFloat((Number((p as any).overtimeHolidayMinutes ?? 0) / 60).toFixed(2)),
        Number((p as any).overtimeHolidayPay ?? 0),
        Number((p as any).internalMissionDays ?? 0),
        Number((p as any).internalMissionAmount ?? 0),
        Number((p as any).externalMissionDays ?? 0),
        Number((p as any).externalMissionAmount ?? 0),
        Number(p.bonusAmount ?? 0),
        Number((p as any).penaltyAmount ?? 0),
        Number((p as any).commissionAmount ?? 0),
        Number((p as any).advanceDeduction ?? 0),
        Number((p as any).otherDeductionAmount ?? 0),
        Number((p as any).otherAdditionAmount ?? 0),
        Number(p.netSalary ?? 0),
        Number((p as any).roundedNetSalary ?? Math.round(Number(p.netSalary ?? 0))),
        (p as any).notes ?? '',
      ];
    });

    // صف الإجمالي — يُبنى ديناميكياً بطول الأعمدة لتجنب أخطاء العدّ اليدوي عند إضافة أعمدة جديدة
    const totalNet = payrolls.reduce((s, p) => s + Number((p as any).roundedNetSalary ?? Math.round(Number(p.netSalary ?? 0))), 0);
    const totalRow = new Array(headers.length).fill('');
    totalRow[0] = 'إجمالي كتلة الرواتب';
    totalRow[headers.length - 2] = totalNet; // عمود 'تقريب'
    rows.push(totalRow);

    const monthNames = ['','يناير','فبراير','مارس','أبريل','مايو','يونيو',
                        'يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'];

    await sendExcel(res, `رواتب-${monthNames[month]}-${year}`, headers, rows);
  }

  // ==================== Phase 7 — endpoints إضافية ====================

  async updateOtherDeduction(id: string, amount: number, notes?: string) {
    const payroll = await this.prisma.monthlyPayroll.findUnique({ where: { id } });
    if (!payroll) throw new NotFoundException('الكشف غير موجود');
    if (payroll.status !== 'DRAFT')
      throw new BadRequestException('لا يمكن تعديل كشف معتمد — اطلب إعادة فتحه');

    const newNet = Math.max(0,
      Number(payroll.netSalary) + Number((payroll as any).otherDeductionAmount ?? 0) - amount,
    );

    return this.prisma.monthlyPayroll.update({
      where: { id },
      data: {
        otherDeductionAmount: amount,
        otherDeductionNotes: notes ?? null,
        netSalary: newNet,
        roundedNetSalary: Math.round(newNet),
      } as any,
    });
  }

  async updateNote(id: string, notes: string) {
    const payroll = await this.prisma.monthlyPayroll.findUnique({ where: { id } });
    if (!payroll) throw new NotFoundException('الكشف غير موجود');
    return this.prisma.monthlyPayroll.update({
      where: { id },
      data: { notes } as any,
    });
  }

  async resetMonth(year: number, month: number) {
    const draftPayrolls = await this.prisma.monthlyPayroll.findMany({
      where: { year, month, status: 'DRAFT' },
      select: { id: true, employeeId: true },
    });

    return this.prisma.$transaction(async (tx) => {
      for (const p of draftPayrolls) {
        const installments = await tx.$queryRawUnsafe(`
          SELECT id, "advanceId", amount FROM users.salary_advance_installments
          WHERE year = $1 AND month = $2 AND "payrollId" = $3
        `, year, month, p.id) as Array<{ id: string; advanceId: string; amount: string }>;

        for (const i of installments) {
          await tx.$executeRawUnsafe(`
            UPDATE users.salary_advances
            SET "remainingBalance" = "remainingBalance" + $1,
                "paidInstallments" = GREATEST(0, "paidInstallments" - 1),
                status = CASE WHEN status = 'COMPLETED' THEN 'ACTIVE' ELSE status END
            WHERE id = $2
          `, i.amount, i.advanceId);
        }
        await tx.$executeRawUnsafe(`
          DELETE FROM users.salary_advance_installments WHERE "payrollId" = $1
        `, p.id);
      }

      const deleted = await tx.monthlyPayroll.deleteMany({
        where: { year, month, status: 'DRAFT' },
      });

      return { deletedPayrolls: deleted.count, year, month };
    });
  }
}
