import {
  Injectable, NotFoundException, BadRequestException, ForbiddenException, OnModuleInit,
} from '@nestjs/common';
import type { Response } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateAppointmentDto, UpdateAppointmentDto, UpdateStatusDto,
  RescheduleDto, ListAppointmentsQueryDto, CalendarQueryDto, SlotsQueryDto,
  StatisticsQueryDto, CreateInternalMeetingDto, UpdateInternalMeetingDto,
  CancelInternalMeetingDto,
} from './dto/appointment.dto';

// تسمية نوع الاجتماع/النشاط بالعربي — مشتركة بين الإنشاء والتعديل والإلغاء
const MEETING_TYPE_AR: Record<string, string> = {
  MEETING: 'اجتماع',
  TRAINING: 'تدريب',
  PHOTOGRAPHY: 'تصوير',
  LECTURE: 'محاضرة',
  EVENT: 'فعالية',
  EXTERNAL_MISSION: 'مهمة خارجية',
  VISIT: 'زيارة',
};
function meetingTypeAr(meetingType: string, meetingTypeOther?: string | null): string {
  if (meetingType === 'OTHER') return meetingTypeOther || 'نشاط آخر';
  return MEETING_TYPE_AR[meetingType] ?? 'اجتماع';
}
import { sendExcel } from '../common/utils/excel.util';

// تسميات عربية لنوع الخدمة — تُستخدم بتقرير الإحصائيات
const SERVICE_TYPE_AR: Record<string, string> = {
  ASSESSMENT: 'تقييم سريري',
  FITTING: 'تركيب',
  SESSION: 'جلسة',
  FOLLOW_UP: 'متابعة',
  COMMITTEE: 'لجنة',
  EXAMINATION: 'معاينة',
  REHABILITATION: 'تأهيل',
  COMPANY_EXAMINATION: 'معاينة شركة',
  REFERRAL_EXAMINATION: 'معاينة إحالة',
  TRIAL_DELIVERY: 'تسليم تجريبي',
  FINAL_DELIVERY: 'تسليم نهائي',
  REVIEW: 'مراجعة',
  IMPRESSION_TAKING: 'أخذ طبعة',
  MEASUREMENT_TAKING: 'أخذ قياس',
  WHEELCHAIR_DELIVERY: 'تسليم كرسي متحرك',
  WARRANTY_DELIVERY: 'تسليم كفالة',
  COSMETIC_DELIVERY: 'تسليم تجميلي',
  ANALYSIS: 'تحليل قدم',
  INSTALLATION: 'تركيب ضبان',
  ORTHOPEDIC_EXAMINATION: 'معاينة عظمية',
  FOOT_ANALYSIS_EXAMINATION: 'تحليل قدم',
  LIMB_PATIENT_EXAMINATION: 'معاينة مريض طرف',
  ORTHOTICS: 'مقومات',
};

// "مراجعة" و"معاينة" بحاجة شرط إضافي (نوع الحالة المرتبطة / القسم) لتحديد الاسم الدقيق،
// بعكس باقي الأنواع اللي اسمها ثابت دايماً — راجع resolveServiceTypeAr أدناه
function resolveServiceTypeAr(
  appointmentType: string,
  caseType: string | null | undefined,
  departmentNameAr: string | undefined,
  isPodiatryLinked: boolean,
): string {
  if (appointmentType === 'REVIEW' && caseType === 'PROSTHETICS') return 'مراجعة أطراف صناعية';
  if (appointmentType === 'REVIEW' && isPodiatryLinked) return 'مراجعة طب أقدام';
  if (appointmentType === 'EXAMINATION' && departmentNameAr === 'الإدارة الطبية') return 'معاينة تحليل قدم';
  return SERVICE_TYPE_AR[appointmentType] ?? appointmentType;
}

// توقيت العيادة — Asia/Damascus ثابت بدون توقيت صيفي حالياً (قابل للتهيئة لو تغيّر لاحقاً)
const CLINIC_TZ_OFFSET_HOURS = parseInt(process.env.CLINIC_TZ_OFFSET_HOURS || '3', 10);

// منطقةُ العيادة الزمنية بالاسم. الاسمُ يحمل معه تاريخَ إزاحاته كلِّها، فلا يَنزح الحسابُ
// ساعةً لو تبدّلت الإزاحةُ يوماً — بخلاف رقمٍ ثابتٍ يبقى على حاله بعد أن يتغيّر الواقع.
const CLINIC_TZ = process.env.CLINIC_TZ || 'Asia/Damascus';

/** "HH:MM" ⟵ دقائقُ من منتصف الليل، وبالعكس. */
function parseHhmm(value: string, fallbackMinutes: number): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value?.trim() ?? '');
  if (!m) return fallbackMinutes;
  const h = parseInt(m[1], 10);
  const min = parseInt(m[2], 10);
  if (!Number.isFinite(h) || !Number.isFinite(min) || h > 23 || min > 59) return fallbackMinutes;
  return h * 60 + min;
}
function hhmm(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

// ساعاتُ دوام العيادة بالتوقيت المحلّي. تبدّلت من 10:00–18:00 إلى 09:00–17:00 في
// 15 تشرين الثاني 2026 ولم يَلحَق بها هذا الملفُّ، فكان موعدُ التاسعة والربع يُرفَض.
const CLINIC_WORK_START_MIN = parseHhmm(process.env.CLINIC_WORK_START || '', 9 * 60);
const CLINIC_WORK_END_MIN   = parseHhmm(process.env.CLINIC_WORK_END   || '', 17 * 60);

// الموعدُ المفتوح النهاية يحجز هذا القدرَ ريثما تُحدَّد نهايتُه
const OPEN_ENDED_HOLD_MINUTES = 15;

/**
 * الساعةُ الحائطية لِلحظةٍ زمنيةٍ كما يراها مَن في منطقة العيادة: اليومُ التقويمي
 * ودقائقُه من منتصف الليل. `hourCycle: 'h23'` لا `hour12: false`، لأن الثانيةَ
 * تُخرِج "24" لمنتصف الليل في بعض البيئات فيُحسَب يومٌ تالٍ خطأً.
 */
function clinicWallClock(d: Date): { dayKey: string; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: CLINIC_TZ,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(d);

  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';

  return {
    dayKey: `${get('year')}-${get('month')}-${get('day')}`,
    minutes: parseInt(get('hour'), 10) * 60 + parseInt(get('minute'), 10),
  };
}

// حدود يوم تقويمي كامل بتوقيت العيادة لـ"YYYY-MM-DD"، معبّرة كـ UTC instants
// مثال: '2026-10-22' → من 2026-10-21T21:00:00Z لـ 2026-10-22T21:00:00Z
function clinicDayRange(dateStr: string): { start: Date; end: Date } {
  const start = new Date(`${dateStr}T00:00:00.000Z`);
  start.setUTCHours(start.getUTCHours() - CLINIC_TZ_OFFSET_HOURS);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end };
}

const BARE_DATE = /^\d{4}-\d{2}-\d{2}$/;

// أنواع المواعيد المسموح بها لكل قسم
const DEPT_ALLOWED_TYPES: Record<string, string[]> = {
  '5ca66156-0a88-423f-adc9-aa915901c160': [ // قسم الأطراف الصناعية وطب الأقدام
    'COMPANY_EXAMINATION', 'REFERRAL_EXAMINATION', 'TRIAL_DELIVERY', 'FINAL_DELIVERY',
    'REVIEW', 'IMPRESSION_TAKING', 'MEASUREMENT_TAKING', 'WHEELCHAIR_DELIVERY',
    'WARRANTY_DELIVERY', 'COSMETIC_DELIVERY', 'ANALYSIS', 'INSTALLATION', 'REHABILITATION',
  ],
  'dd6fe59f-6b38-44b7-8e13-4df9f6a69701': [ // الإدارة الطبية (المعاينات العظمية)
    'ORTHOPEDIC_EXAMINATION', 'FOOT_ANALYSIS_EXAMINATION', 'LIMB_PATIENT_EXAMINATION',
  ],
  '8893e27d-3581-42b6-8111-0fb743ca2403': [ // قسم العلاج الفيزيائي
    'SESSION', 'ASSESSMENT', 'FOLLOW_UP',
  ],
};

@Injectable()
export class AppointmentsService implements OnModuleInit {
  constructor(private readonly prisma: PrismaService) {}

  onModuleInit() {
    // فحص كل 15 دقيقة للمواعيد القادمة خلال ساعة
    setInterval(() => this.sendReminderNotifications().catch(() => {}), 15 * 60 * 1000);
    // فحص كل 15 دقيقة للمواعيد التي انتهت منذ 30-45 دقيقة ولم تُحدَّث
    setInterval(() => this.sendPostAppointmentReminders().catch(() => {}), 15 * 60 * 1000);
  }

  // ── Notifications ───────────────────────────────────────────────────────────

  private async insertNotif(userId: string, data: object, titleAr: string, messageAr: string) {
    await this.prisma.$queryRawUnsafe(
      `INSERT INTO users.notifications (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", data, "createdAt")
       VALUES (gen_random_uuid()::text, $1, 'GENERAL'::"users"."NotificationType", $2, $2, $3, $3, $4::jsonb, NOW())`,
      userId, titleAr, messageAr, JSON.stringify(data),
    ).catch(() => {});
  }

  // يومُ الموعد كما يُكتَب في الرابط: بتوقيت العمل (+3 ثابتة، وهي عينُ توقيت دمشق
  // بعد أن أُلغي فيه التوقيت الصيفي). يُبنى من أجزاء التاريخ لا من صيغةٍ محلّية،
  // فلا يقلبه اختلافُ ترتيبِ اليوم والشهر.
  private businessDayKey(d: Date): string {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(d);
    const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    return `${part('year')}-${part('month')}-${part('day')}`;
  }

  // الإشعارُ يُفتَح على صفحةِ قارئِه: صاحبُ الموعد في «مواعيدي» والمشرفُ في مواعيد
  // المركز. ورابطٌ واحدٌ للاثنين كان يقصد صفحةً لا وجودَ لها، فيقع القارئُ على 404.
  private appointmentLink(appt: { id: string; startTime: Date }, forSupervisor: boolean): string {
    const page = forSupervisor ? '/clinic/appointments' : '/clinic/my-appointments';
    return `${page}?date=${this.businessDayKey(appt.startTime)}&appointmentId=${appt.id}`;
  }

  // لا نبلّغ الشخص نفسه بإجراء هو من نفّذه (حجز/إلغاء/تعديل الحالة)
  private async notifyPractitioner(
    appt: { id: string; practitionerId: string; physiotherapistId?: string | null; therapistIds?: string[]; patientId: string; startTime: Date },
    titleAr: string,
    messageAr: string,
    excludeUserId?: string,
    dataType?: string,
    skipUserIds?: Set<string>,
  ) {
    const targets = new Set<string>([appt.practitionerId]);
    if (appt.physiotherapistId) targets.add(appt.physiotherapistId);
    for (const tid of appt.therapistIds ?? []) targets.add(tid);
    if (excludeUserId) targets.delete(excludeUserId);
    // من يُبلَّغ بصفةٍ أخرى لا يُبلَّغ هنا مرةً ثانية برابطٍ آخر
    for (const skip of skipUserIds ?? []) targets.delete(skip);
    // الرابط يجعل الإشعار يفتح موعده عند الضغط، كبقية إشعارات النظام
    const payload = {
      ...(dataType ? { type: dataType } : {}),
      appointmentId: appt.id,
      patientId: appt.patientId,
      link: this.appointmentLink(appt, false),
    };
    for (const userId of targets) {
      await this.insertNotif(userId, payload, titleAr, messageAr);
    }
  }

  private async sendReminderNotifications() {
    const now = new Date();
    const in60 = new Date(now.getTime() + 60 * 60 * 1000);
    const appointments = await this.prisma.appointment.findMany({
      where: {
        status: { in: ['SCHEDULED', 'CONFIRMED'] as any[] },
        startTime: { gte: now, lte: in60 },
        reminderSentAt: null,
      },
    });
    for (const appt of appointments) {
      const timeStr = appt.startTime.toLocaleTimeString('en-GB', { timeZone: 'Asia/Riyadh', hour: '2-digit', minute: '2-digit' });
      await this.notifyPractitioner(
        appt as any,
        'تذكير بموعد قادم',
        `لديك موعد في الساعة ${timeStr}`,
      );
      await this.prisma.appointment.update({
        where: { id: appt.id },
        data: { reminderSentAt: new Date() },
      });
    }
  }

  private async sendPostAppointmentReminders() {
    const now = new Date();
    const ago30 = new Date(now.getTime() - 30 * 60 * 1000);
    const ago45 = new Date(now.getTime() - 45 * 60 * 1000);
    const appointments = await this.prisma.appointment.findMany({
      where: {
        status: { in: ['SCHEDULED', 'CONFIRMED'] as any[] },
        endTime: { gte: ago45, lte: ago30 },
      },
    });
    for (const appt of appointments) {
      await this.notifyPractitioner(
        appt as any,
        'تحديث حالة الموعد مطلوب',
        `انتهى الموعد مع المريض — يرجى تحديث الحالة (مكتمل أو تغيّب)`,
      );
    }
  }

  // أصحاب المسمى الوظيفي فعلياً + أي بديل بتفويض نشط حالياً عن حامل هالمسمى (إجازة مع بديل معتمد)
  private async getUserIdsByJobTitle(code: string): Promise<string[]> {
    const rows = await this.prisma.$queryRawUnsafe<Array<{ userId: string }>>(
      `SELECT e."userId" FROM users.employees e
       JOIN users.job_titles jt ON jt.id = e."jobTitleId"
       WHERE jt.code = $1 AND e."deletedAt" IS NULL
       UNION
       SELECT de."userId" FROM users.delegations d
       JOIN users.employees de ON de.id = d."delegateId"
       JOIN users.employees dr ON dr.id = d."delegatorId"
       JOIN users.job_titles jt2 ON jt2.id = dr."jobTitleId"
       WHERE jt2.code = $1
         AND d.status = 'ACTIVE' AND d."fromDate" <= NOW() AND d."toDate" >= NOW()
         AND de."deletedAt" IS NULL AND dr."deletedAt" IS NULL`,
      code,
    ).catch(() => [] as Array<{ userId: string }>);
    return rows.map(r => r.userId).filter(Boolean);
  }

  // تقييد تعديل/إلغاء/تغيير حالة المواعيد بأصحابها: منشئ الموعد، المعالج الأساسي،
  // مشرف المركز (VTX-JTL-000011)، أو super_admin — بالإضافة لصلاحيات create/update_status/cancel
  // الموجودة أصلاً (الصلاحيات تضل شرط، بس ما عادت كافية لحالها)
  private isOwner(appt: { createdBy: string; practitionerId: string }, userId: string): boolean {
    return appt.createdBy === userId || appt.practitionerId === userId;
  }

  // معالج إضافي (therapistIds) — يُسمح له بتغيير الحالة فقط (حضر/تغيّب/متأخر)، مش التعديل/الإلغاء/التأجيل
  private isSecondaryTherapist(appt: { therapistIds?: string[] }, userId: string): boolean {
    return (appt.therapistIds ?? []).includes(userId);
  }

  // يشمل تلقائياً أي بديل بتفويض نشط عن مشرف مركز (getUserIdsByJobTitle بتضيفه)
  private async isSupervisorUser(userId: string): Promise<boolean> {
    const ids = await this.getUserIdsByJobTitle('VTX-JTL-000011');
    return ids.includes(userId);
  }

  private async isSuperAdminUser(userId: string): Promise<boolean> {
    const rows = await this.prisma.$queryRawUnsafe<Array<{ ok: boolean }>>(
      `SELECT EXISTS (
         SELECT 1 FROM users.user_roles ur
         JOIN users.roles r ON r.id = ur."roleId"
         WHERE ur."userId" = $1 AND r.name = 'super_admin'
       ) as ok`,
      userId,
    ).catch(() => [{ ok: false }]);
    return !!rows[0]?.ok;
  }

  private async canBypassOwnership(userId: string): Promise<boolean> {
    const [isSupervisor, isAdmin] = await Promise.all([
      this.isSupervisorUser(userId),
      this.isSuperAdminUser(userId),
    ]);
    return isSupervisor || isAdmin;
  }

  private async assertCanModify(appt: { createdBy: string; practitionerId: string }, userId: string): Promise<void> {
    if (this.isOwner(appt, userId)) return;
    if (await this.canBypassOwnership(userId)) return;
    throw new ForbiddenException({ code: 'AUTH_INSUFFICIENT_PERMISSIONS', message: 'لا يمكنك تعديل موعد لست صاحبه' });
  }

  // نفس أصحاب الموعد + المعالجون الإضافيون — لتغيير الحالة فقط (updateStatus، باستثناء CANCELLED)
  private async assertCanChangeStatus(
    appt: { createdBy: string; practitionerId: string; therapistIds?: string[] },
    userId: string,
  ): Promise<void> {
    if (this.isOwner(appt, userId) || this.isSecondaryTherapist(appt, userId)) return;
    if (await this.canBypassOwnership(userId)) return;
    throw new ForbiddenException({ code: 'AUTH_INSUFFICIENT_PERMISSIONS', message: 'لا يمكنك تعديل موعد لست صاحبه' });
  }

  private async attachCanModify<T extends { createdBy: string; practitionerId: string; therapistIds?: string[] }>(
    items: T[],
    userId?: string,
  ): Promise<(T & { canModify: boolean; canChangeStatus: boolean })[]> {
    if (!userId) return items.map(i => ({ ...i, canModify: false, canChangeStatus: false }));
    const bypass = await this.canBypassOwnership(userId);
    return items.map(i => {
      const owner = bypass || this.isOwner(i, userId);
      return { ...i, canModify: owner, canChangeStatus: owner || this.isSecondaryTherapist(i, userId) };
    });
  }

  private async notifySupervisors(
    appt: { id: string; patientId: string; startTime: Date },
    msg: string,
    titleAr = 'إلغاء موعد',
    dataType?: string,
    excludeUserId?: string,
  ) {
    const supervisorIds = await this.getUserIdsByJobTitle('VTX-JTL-000011');
    for (const userId of supervisorIds) {
      if (userId === excludeUserId) continue;
      await this.insertNotif(
        userId,
        {
          ...(dataType ? { type: dataType } : {}),
          appointmentId: appt.id,
          patientId: appt.patientId,
          link: this.appointmentLink(appt, true),
        },
        titleAr,
        msg,
      );
    }
  }

  // الإلغاءُ والاعتذارُ يُبلَّغ بهما أصحابُ الموعد ومشرفو المركز، ولكلٍّ صفحتُه.
  // ومن كان صاحبَ الموعد ومشرفاً في آنٍ يأخذ إشعارَ المشرف وحدَه: إشعاران
  // برابطين عن حادثةٍ واحدة بلاغٌ مكرَّر لا بلاغان.
  private async notifyAppointmentEnded(
    appt: { id: string; practitionerId: string; physiotherapistId?: string | null; therapistIds?: string[]; patientId: string; startTime: Date },
    titleAr: string,
    practitionerMsg: string,
    supervisorMsg: string,
    dataType: string,
    performedBy?: string,
  ) {
    const supervisorIds = new Set(await this.getUserIdsByJobTitle('VTX-JTL-000011'));
    await this.notifyPractitioner(appt, titleAr, practitionerMsg, performedBy, dataType, supervisorIds);
    await this.notifySupervisors(appt, supervisorMsg, titleAr, dataType, performedBy);
  }

  // وصفُ الموعد كما يُقرأ في إشعار: اسم المريض ويومه وساعته بتوقيت العمل
  private describeAppointment(appt: { patientName?: string | null; startTime: Date }) {
    const name = (appt.patientName ?? '').trim() || 'المريض';
    const date = appt.startTime.toLocaleDateString('en-GB', { timeZone: 'Asia/Riyadh' });
    const time = appt.startTime.toLocaleTimeString('en-GB', {
      timeZone: 'Asia/Riyadh', hour: '2-digit', minute: '2-digit',
    });
    return { name, date, time };
  }

  // الموعد أنشأه معالج مش مشرف مركز — تنبيه كل مشرفي المركز (بما فيهم أي بديل بتفويض نشط)
  private async notifySupervisorsOfTherapistBooking(appointmentId: string, creatorUserId: string, startTime: Date) {
    try {
      const supervisorIds = await this.getUserIdsByJobTitle('VTX-JTL-000011');
      if (supervisorIds.length === 0) return;
      const nameRows = await this.prisma.$queryRawUnsafe<Array<{ firstNameAr: string; lastNameAr: string }>>(
        `SELECT "firstNameAr", "lastNameAr" FROM users.employees WHERE "userId" = $1 AND "deletedAt" IS NULL LIMIT 1`,
        creatorUserId,
      );
      const therapistName = nameRows[0] ? `${nameRows[0].firstNameAr} ${nameRows[0].lastNameAr}`.trim() : 'معالج';
      for (const supervisorUserId of supervisorIds) {
        await this.insertNotif(
          supervisorUserId,
          {
            type: 'APPOINTMENT_CREATED_BY_THERAPIST',
            appointmentId,
            link: this.appointmentLink({ id: appointmentId, startTime }, true),
          },
          'موعد جديد من معالج',
          `قام ${therapistName} بإنشاء موعد جديد — يرجى المراجعة`,
        );
      }
    } catch {
      // لا يكسر إنشاء الموعد
    }
  }

  private async getDeptManagerUserId(deptCode: string): Promise<string | null> {
    const rows = await this.prisma.$queryRawUnsafe<Array<{ userId: string }>>(
      `SELECT e."userId" FROM users.departments d
       JOIN users.employees e ON e.id = d."managerId"
       WHERE d.code = $1 AND d."deletedAt" IS NULL
       LIMIT 1`,
      deptCode,
    ).catch(() => [] as Array<{ userId: string }>);
    return rows[0]?.userId ?? null;
  }

  private async notifyExaminationDeptHeads(appt: { id: string }, role: string, msg: string) {
    const isPhysio     = role === 'PHYSIOTHERAPIST';
    const isProsthetics = ['PROSTHETIST', 'PODIATRIST'].includes(role);

    const codes: string[] = [];
    if (isPhysio || isProsthetics) codes.push('VTX-DEP-000007', 'VTX-DEP-000016');
    if (isProsthetics)              codes.push('VTX-DEP-000015');

    const userIds = await Promise.all(codes.map(c => this.getDeptManagerUserId(c)));
    const unique = [...new Set(userIds.filter(Boolean))] as string[];
    for (const userId of unique) {
      await this.insertNotif(userId, { appointmentId: appt.id }, 'موعد معاينة جديد', msg);
    }
  }

  // ── Leave & Conflict checks ─────────────────────────────────────────────────

  private async checkLeaveOverlap(practitionerId: string, startTime: Date, endTime: Date): Promise<boolean> {
    const url = `${process.env.LEAVE_SERVICE_URL || 'http://leave:4003'}/api/v1/leave-requests/internal/check-overlap`;
    const token = process.env.INTERNAL_SERVICE_TOKEN || '';
    try {
      const params = new URLSearchParams({
        userId: practitionerId,
        from: startTime.toISOString(),
        to: endTime.toISOString(),
      });
      const res = await fetch(`${url}?${params}`, {
        headers: { 'x-internal-token': token },
      });
      if (!res.ok) {
        throw new BadRequestException('تعذّر التحقق من إجازات الموظف — لا يمكن إتمام الحجز حالياً');
      }
      const data = await res.json() as any;
      return data?.data?.hasOverlap ?? false;
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      throw new BadRequestException('تعذّر الاتصال بخدمة الإجازات — لا يمكن إتمام الحجز حالياً');
    }
  }

  private async checkConflict(
    practitionerId: string,
    startTime: Date,
    endTime: Date,
    excludeId?: string,
    therapistIds?: string[],
    physiotherapistId?: string | null,
  ) {
    const timeWhere: any = {
      status: { notIn: ['CANCELLED', 'NO_SHOW', 'APOLOGIZED'] },
      AND: [
        { startTime: { lt: endTime } },
        { endTime: { gt: startTime } },
      ],
    };
    if (excludeId) timeWhere.id = { not: excludeId };

    // المعالجون الفعليون أولاً (therapistIds ثم physiotherapistId) — practitionerId هو حساب
    // موظف الاستقبال اللي سجّل الموعد، مش المعالج بالضرورة، فبيُستخدم فقط إذا ما في معالج محدد
    if (therapistIds && therapistIds.length > 0) {
      return this.prisma.appointment.findFirst({
        where: { ...timeWhere, therapistIds: { hasSome: therapistIds } },
      });
    }
    if (physiotherapistId) {
      return this.prisma.appointment.findFirst({
        where: { ...timeWhere, OR: [{ physiotherapistId }, { therapistIds: { has: physiotherapistId } }] },
      });
    }

    return this.prisma.appointment.findFirst({
      where: { ...timeWhere, practitionerId },
    });
  }

  // بناء رسالة خطأ تفصيلية عند تعارض موعد — بالاسم والوقت ومعرّف الموعد المتعارض، للسماح
  // للواجهة بتلوين/تحديد الموعد المتعارض مباشرة بدون أي تخمين
  private async buildConflictError(conflict: {
    id: string; practitionerId: string; physiotherapistId: string | null; therapistIds: string[];
    startTime: Date; endTime: Date;
  }): Promise<BadRequestException> {
    const ids = [...new Set([conflict.practitionerId, conflict.physiotherapistId, ...(conflict.therapistIds ?? [])].filter((v): v is string => !!v))];
    const employees = ids.length
      ? await this.prisma.$queryRawUnsafe<Array<{ userId: string; firstNameAr: string; lastNameAr: string }>>(
          `SELECT "userId", "firstNameAr", "lastNameAr" FROM users.employees WHERE "userId" = ANY($1::text[])`,
          ids,
        ).catch(() => [] as Array<{ userId: string; firstNameAr: string; lastNameAr: string }>)
      : [];
    const nameByUserId = new Map(employees.map((e) => [e.userId, `${e.firstNameAr} ${e.lastNameAr}`]));
    const responsibleIds = conflict.therapistIds?.length
      ? conflict.therapistIds
      : [conflict.physiotherapistId ?? conflict.practitionerId];
    const names = responsibleIds.filter(Boolean).map((id) => nameByUserId.get(id as string) ?? id);

    const tz = { timeZone: 'Asia/Damascus' };
    const dateStr = new Date(conflict.startTime).toLocaleDateString('en-GB', tz);
    const startStr = new Date(conflict.startTime).toLocaleTimeString('en-GB', { ...tz, hour: '2-digit', minute: '2-digit' });
    const endStr = new Date(conflict.endTime).toLocaleTimeString('en-GB', { ...tz, hour: '2-digit', minute: '2-digit' });

    return new BadRequestException({
      code: 'CONFLICTING_APPOINTMENT',
      message: `يوجد تعارض مع موعد آخر لـ${names.join('، ')} بتاريخ ${dateStr} من ${startStr} إلى ${endStr}`,
      details: { conflictingAppointmentIds: [conflict.id] },
    });
  }

  /**
   * يرفض أي موعدٍ بدايتُه أو نهايتُه خارجَ ساعات دوام العيادة، أو يمتدُّ إلى يومٍ تقويميٍّ آخر.
   *
   * الساعاتُ تُقاس على **الساعة الحائطية في منطقة العيادة الزمنية**، لا بإزاحةِ ساعاتٍ
   * ثابتةٍ عن UTC: `Intl` يقرأ التاريخَ والساعةَ كما يراهما مَن في دمشق، فلو تبدّلت
   * الإزاحةُ يوماً (توقيتٌ صيفيٌّ أو قرارٌ رسمي) لم ينزح الفحصُ ساعةً كما كان يحدث.
   *
   * وقراءةُ الساعة المحلّية من لحظةٍ زمنيةٍ اتجاهٌ دقيقٌ لا لَبسَ فيه — بخلاف بناءِ لحظةٍ
   * زمنيةٍ من ساعةٍ محلّية، وهو ما لا يحتاجه هذا الفحص.
   */
  private assertWithinWorkingHours(startTime: Date, endTime: Date, isOpenEnded = false) {
    const s = clinicWallClock(startTime);
    const e = clinicWallClock(endTime);

    // الموعدُ المفتوح يحجز ربعَ ساعة، فآخرُ بدايةٍ ممكنةٍ له هي نهايةُ الدوام ناقصَ ذلك.
    // ويُفحَص على حدةٍ ليقولَ للمستخدم السببَ صراحةً بدل رسالةٍ عامّةٍ تُحيّره.
    if (isOpenEnded) {
      const latestStart = CLINIC_WORK_END_MIN - OPEN_ENDED_HOLD_MINUTES;
      if (s.minutes < CLINIC_WORK_START_MIN || s.minutes > latestStart) {
        throw new BadRequestException({
          code: 'OUTSIDE_WORKING_HOURS',
          message: `الموعد المفتوح يحجز ${OPEN_ENDED_HOLD_MINUTES} دقيقة، فيجب أن يبدأ بين ${hhmm(CLINIC_WORK_START_MIN)} و${hhmm(latestStart)} (ساعات الدوام ${hhmm(CLINIC_WORK_START_MIN)} – ${hhmm(CLINIC_WORK_END_MIN)})`,
        });
      }
    }

    const outside =
      s.dayKey !== e.dayKey ||
      s.minutes < CLINIC_WORK_START_MIN || s.minutes > CLINIC_WORK_END_MIN ||
      e.minutes < CLINIC_WORK_START_MIN || e.minutes > CLINIC_WORK_END_MIN;

    if (outside) {
      throw new BadRequestException({
        code: 'OUTSIDE_WORKING_HOURS',
        message: `الموعد خارج ساعات الدوام (${hhmm(CLINIC_WORK_START_MIN)} – ${hhmm(CLINIC_WORK_END_MIN)})`,
      });
    }
  }

  // فحص تعارض المريض: نفس المريض لا يمكن أن يكون في موعدين متزامنين
  private async checkPatientConflict(
    patientId: string,
    startTime: Date,
    endTime: Date,
    excludeId?: string,
  ) {
    const where: any = {
      patientId,
      status: { notIn: ['CANCELLED', 'NO_SHOW', 'APOLOGIZED'] },
      AND: [
        { startTime: { lt: endTime } },
        { endTime: { gt: startTime } },
      ],
    };
    if (excludeId) where.id = { not: excludeId };
    return this.prisma.appointment.findFirst({ where, select: { id: true, caseType: true, startTime: true } });
  }

  // ── CRUD ────────────────────────────────────────────────────────────────────

  async create(dto: CreateAppointmentDto, userId: string) {
    if (dto.departmentId) {
      const allowedTypes = DEPT_ALLOWED_TYPES[dto.departmentId];
      if (allowedTypes && !allowedTypes.includes(dto.appointmentType)) {
        throw new BadRequestException(`نوع الموعد غير مسموح به لهذا القسم. الأنواع المتاحة: ${allowedTypes.join(', ')}`);
      }
    }

    const startTime = new Date(dto.startTime);
    const endTime = dto.isOpenEnded
      ? new Date(startTime.getTime() + OPEN_ENDED_HOLD_MINUTES * 60 * 1000)
      : new Date(dto.endTime!);

    if (!dto.isOpenEnded && endTime <= startTime) throw new BadRequestException('endTime must be after startTime');
    this.assertWithinWorkingHours(startTime, endTime, !!dto.isOpenEnded);

    const conflict = await this.checkConflict(dto.practitionerId, startTime, endTime, undefined, dto.therapistIds, dto.physiotherapistId);
    if (conflict) throw await this.buildConflictError(conflict as any);

    if (dto.patientId) {
      const patientConflict = await this.checkPatientConflict(dto.patientId, startTime, endTime);
      if (patientConflict) throw new BadRequestException('المريض لديه موعد آخر خلال هذا الوقت — لا يمكن حجز موعدين متزامنين لنفس المريض');
    }

    const onLeave = await this.checkLeaveOverlap(dto.practitionerId, startTime, endTime);
    if (onLeave) throw new BadRequestException('Practitioner is on approved leave during this time');

    // لربط الموعد بسجل قائمة انتظار (اختياري) — يُتحقّق منه قبل أي كتابة، ويُطبَّق بنفس معاملة الإنشاء
    if (dto.waitingListEntryId) {
      const waitingRows = await this.prisma.$queryRawUnsafe<Array<{ id: string; appointmentId: string | null }>>(
        `SELECT id, "appointmentId" FROM clinic_appointments.waiting_list_entries WHERE id = $1`,
        dto.waitingListEntryId,
      );
      const waitingEntry = waitingRows[0];
      if (!waitingEntry) throw new NotFoundException('سجل قائمة الانتظار غير موجود');
      if (waitingEntry.appointmentId) throw new BadRequestException('سجل قائمة الانتظار مرتبط بموعد آخر مسبقاً');
    }

    const createdBySupervisor = await this.isSupervisorUser(userId);

    const appt = await this.prisma.$transaction(async (tx) => {
      const created = await tx.appointment.create({
        data: {
          patientId:         dto.patientId ?? null,
          patientName:       dto.patientId ? null : (dto.patientName ?? null),
          contactNumber:     dto.patientId ? null : (dto.contactNumber ?? null),
          caseId:            dto.caseId,
          caseType:          dto.caseType as any,
          practitionerId:    dto.practitionerId,
          practitionerRole:  dto.practitionerRole ?? null,
          departmentId:      dto.departmentId ?? null,
          physiotherapistId: dto.physiotherapistId ?? null,
          therapistIds:      dto.therapistIds ?? [],
          appointmentType:   dto.appointmentType as any,
          startTime,
          endTime,
          isOpenEnded:       dto.isOpenEnded ?? false,
          durationMinutes:   dto.durationMinutes ?? 60,
          notes:             dto.notes,
          createdBy:         userId,
          createdBySupervisor,
        },
      });

      if (dto.waitingListEntryId) {
        await tx.waitingListEntry.update({
          where: { id: dto.waitingListEntryId },
          data: { appointmentId: created.id, status: 'SCHEDULED' as any },
        });
      }

      return created;
    });

    const tz = { timeZone: 'Asia/Riyadh' };
    const dateStr = startTime.toLocaleDateString('en-GB', tz);
    const timeStr = startTime.toLocaleTimeString('en-GB', { ...tz, hour: '2-digit', minute: '2-digit' });
    const msg = `تم حجز موعد جديد بتاريخ ${dateStr} الساعة ${timeStr}`;

    if (dto.appointmentType === 'EXAMINATION') {
      await this.notifyExaminationDeptHeads(appt, dto.practitionerRole, msg);
    } else {
      await this.notifyPractitioner(appt as any, 'موعد جديد', msg, userId);
    }

    // رسالة داخلية للممارس وكل المعالجين
    const mailRecipients = [...new Set([
      dto.practitionerId,
      ...(dto.physiotherapistId ? [dto.physiotherapistId] : []),
      ...(dto.therapistIds ?? []),
    ])];
    fetch(`${process.env.MAIL_SERVICE_URL || 'http://mail:4005'}/api/v1/mail/internal/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-internal-token': process.env.INTERNAL_SERVICE_TOKEN || '' },
      body: JSON.stringify({ senderId: userId, recipientUserIds: mailRecipients, subject: 'موعد جديد', body: msg, data: { appointmentId: appt.id } }),
    }).catch(() => {});

    // إشعار تطبيق المريض بموعد جديد (بند 9/10-ج بتوصيف patient-app) — best-effort، لا يفشل إنشاء الموعد إن فشل
    if (dto.patientId) {
      fetch(`${process.env.PATIENT_APP_SERVICE_URL || 'http://patient-app:4017'}/api/v1/patient-app/internal/notify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-internal-token': process.env.INTERNAL_SERVICE_TOKEN || '' },
        body: JSON.stringify({
          erpPatientId: dto.patientId,
          type: 'APPOINTMENT_CREATED',
          titleAr: 'موعد جديد', titleEn: 'New appointment',
          bodyAr: msg, bodyEn: `A new appointment has been booked on ${dateStr} at ${timeStr}.`,
          entityId: appt.id,
        }),
      }).catch(() => {});
    }

    // المنشئ مش مشرف مركز → تنبيه كل مشرفي المركز (بما فيهم أي بديل بتفويض نشط) للمراجعة
    if (!createdBySupervisor) {
      await this.notifySupervisorsOfTherapistBooking(appt.id, userId, appt.startTime);
    }

    return appt;
  }

  private async attachPatientNames<T extends { patientId: string | null; patientName?: string | null }>(items: T[]): Promise<(T & { patientName: string; patientNumber: string; phone: string })[]> {
    if (items.length === 0) return items.map(i => ({ ...i, patientName: i.patientName ?? '', patientNumber: '', phone: '' }));
    const ids = [...new Set(items.map(i => i.patientId).filter((id): id is string => !!id))];
    const map = new Map<string, { name: string; number: string; phone: string }>();
    if (ids.length > 0) {
      const placeholders = ids.map((_, i) => `$${i + 1}`).join(',');
      const patients = await this.prisma.$queryRawUnsafe<Array<{ id: string; firstName: string; lastName: string; patientNumber: string; phone: string; whatsapp: string | null }>>(
        `SELECT id, "firstName", "lastName", "patientNumber", "phone", "whatsapp" FROM clinic_patients.patients WHERE id IN (${placeholders})`,
        ...ids,
      );
      for (const p of patients) map.set(p.id, { name: `${p.firstName} ${p.lastName}`, number: p.patientNumber, phone: p.whatsapp || p.phone || '' });
    }
    return items.map(i => ({
      ...i,
      patientName: i.patientId ? (map.get(i.patientId)?.name ?? '') : (i.patientName ?? ''),
      patientNumber: i.patientId ? (map.get(i.patientId)?.number ?? '') : '',
      phone: i.patientId ? (map.get(i.patientId)?.phone ?? '') : '',
    }));
  }

  // بناء صفوف تقرير الإحصائيات (مواعيد + أسماء مرضى/فنيين/أقسام + أعمدة الحالة)
  private async buildStatisticsRows(query: StatisticsQueryDto) {
    const from = BARE_DATE.test(query.dateFrom) ? clinicDayRange(query.dateFrom).start : new Date(query.dateFrom);
    const to = BARE_DATE.test(query.dateTo) ? clinicDayRange(query.dateTo).end : new Date(query.dateTo);

    const where: any = { startTime: { gte: from, lt: to } };
    if (query.departmentId) where.departmentId = query.departmentId;

    const raw = await this.prisma.appointment.findMany({ where, orderBy: { startTime: 'asc' } });
    const withPatientNames = await this.attachPatientNames(raw);
    const patientNameByIndex = withPatientNames.map(p => p.patientName || '');

    // المعالج المسؤول فعلياً عن الحالة: therapistIds هو الحقل الصحيح (تأكدنا بالبيانات الفعلية
    // إنو practitionerId=createdBy دائماً، أي موظف الاستقبال اللي سجّل الموعد، مش المعالج).
    const responsibleIds = (a: (typeof raw)[number]): string[] =>
      a.therapistIds?.length ? a.therapistIds : (a.physiotherapistId ? [a.physiotherapistId] : (a.practitionerId ? [a.practitionerId] : []));
    const practitionerIds = [...new Set(raw.flatMap(responsibleIds))];
    const departmentIds = [...new Set(raw.map(a => a.departmentId).filter((id): id is string => !!id))];
    // مواعيد "مراجعة" يلي ربما مرتبطة بطب الأقدام — عبر caseId (استقبال طب أقدام) أو عبر
    // المعالج المسؤول (ظهر قبل كمعالج بأي استقبال طب أقدام)، لأن caseType ما فيه قيمة لطب الأقدام
    const reviewCaseIds = [...new Set(
      raw.filter(a => a.appointmentType === 'REVIEW' && (a as any).caseId).map(a => (a as any).caseId as string),
    )];

    const [employees, departments, podiatryCaseRows, podiatryPractitionerRows] = await Promise.all([
      practitionerIds.length
        ? this.prisma.$queryRawUnsafe<Array<{ userId: string; firstNameAr: string; lastNameAr: string }>>(
            `SELECT "userId", "firstNameAr", "lastNameAr" FROM users.employees WHERE "userId" = ANY($1::text[])`,
            practitionerIds,
          )
        : Promise.resolve([]),
      departmentIds.length
        ? this.prisma.$queryRawUnsafe<Array<{ id: string; nameAr: string }>>(
            `SELECT id, "nameAr" FROM users.departments WHERE id = ANY($1::text[])`,
            departmentIds,
          )
        : Promise.resolve([]),
      reviewCaseIds.length
        ? this.prisma.$queryRawUnsafe<Array<{ id: string }>>(
            `SELECT id FROM clinic_podiatry.podiatry_receptions WHERE id = ANY($1::text[])`,
            reviewCaseIds,
          ).catch(() => [] as Array<{ id: string }>)
        : Promise.resolve([] as Array<{ id: string }>),
      practitionerIds.length
        ? this.prisma.$queryRawUnsafe<Array<{ practitionerIds: string[] }>>(
            `SELECT "practitionerIds" FROM clinic_podiatry.podiatry_receptions WHERE "practitionerIds" && $1::text[]`,
            practitionerIds,
          ).catch(() => [] as Array<{ practitionerIds: string[] }>)
        : Promise.resolve([] as Array<{ practitionerIds: string[] }>),
    ]);
    const employeeMap = new Map(employees.map(e => [e.userId, `${e.firstNameAr} ${e.lastNameAr}`]));
    const departmentMap = new Map(departments.map(d => [d.id, d.nameAr]));
    const podiatryCaseIdSet = new Set(podiatryCaseRows.map(r => r.id));
    const podiatryPractitionerIdSet = new Set(podiatryPractitionerRows.flatMap(r => r.practitionerIds ?? []));

    const rows = raw.map((a, idx) => {
      const isPodiatryLinked = a.appointmentType === 'REVIEW' && (
        ((a as any).caseId && podiatryCaseIdSet.has((a as any).caseId)) ||
        responsibleIds(a).some(id => podiatryPractitionerIdSet.has(id))
      );
      return {
      patientName: patientNameByIndex[idx] ?? '',
      department: a.departmentId ? (departmentMap.get(a.departmentId) ?? '') : '',
      serviceType: resolveServiceTypeAr(
        a.appointmentType as string,
        (a as any).caseType,
        a.departmentId ? departmentMap.get(a.departmentId) : undefined,
        isPodiatryLinked,
      ),
      practitionerName: responsibleIds(a).map(id => employeeMap.get(id)).filter(Boolean).join('، '),
      visitDate: a.startTime,
      attended: a.status === 'COMPLETED',
      cancelled: a.status === 'CANCELLED',
      postponed: a.status === 'RESCHEDULED',
      noShow: a.status === 'NO_SHOW',
      apologized: a.status === 'APOLOGIZED',
      cancelledReason: a.cancelledReason ?? '',
      };
    });

    const totals = rows.reduce(
      (acc, r) => ({
        attended: acc.attended + (r.attended ? 1 : 0),
        cancelled: acc.cancelled + (r.cancelled ? 1 : 0),
        postponed: acc.postponed + (r.postponed ? 1 : 0),
        noShow: acc.noShow + (r.noShow ? 1 : 0),
        apologized: acc.apologized + (r.apologized ? 1 : 0),
      }),
      { attended: 0, cancelled: 0, postponed: 0, noShow: 0, apologized: 0 },
    );

    return { rows, totals, total: rows.length };
  }

  async getStatistics(query: StatisticsQueryDto) {
    return this.buildStatisticsRows(query);
  }

  async exportStatisticsXlsx(query: StatisticsQueryDto, res: Response) {
    const { rows, totals } = await this.buildStatisticsRows(query);
    const check = (v: boolean) => (v ? '✓' : '');

    const excelRows = rows.map(r => [
      r.patientName,
      r.department,
      r.serviceType,
      r.practitionerName,
      r.visitDate,
      check(r.attended),
      check(r.cancelled),
      check(r.postponed),
      check(r.noShow),
      check(r.apologized),
      r.cancelledReason,
    ]);
    excelRows.push(['العدد الكلي', '', '', '', '', totals.attended, totals.cancelled, totals.postponed, totals.noShow, totals.apologized, '']);

    await sendExcel(
      res,
      'إحصائيات المواعيد',
      ['اسم المريض', 'القسم', 'نوع الخدمة', 'اسم الفني', 'تاريخ الزيارة', 'تم الحضور', 'ملغاة', 'تم التأجيل', 'تغيّب', 'اعتذر', 'سبب الإلغاء'],
      excelRows as any,
    );
  }

  async findAll(query: ListAppointmentsQueryDto, userId?: string) {
    const { page = 1, limit = 50, patientId, practitionerId, departmentId, status, date } = query;
    const skip = (page - 1) * limit;
    const where: any = {};
    if (patientId) where.patientId = patientId;
    if (practitionerId) where.practitionerId = practitionerId;
    if (departmentId) where.departmentId = departmentId;
    if (status) where.status = status;
    if (date) {
      if (BARE_DATE.test(date)) {
        const { start, end } = clinicDayRange(date);
        where.startTime = { gte: start, lt: end };
      } else {
        const d = new Date(date);
        const next = new Date(d);
        next.setDate(next.getDate() + 1);
        where.startTime = { gte: d, lt: next };
      }
    }

    const [raw, total] = await Promise.all([
      this.prisma.appointment.findMany({ where, skip, take: limit, orderBy: { startTime: 'asc' } }),
      this.prisma.appointment.count({ where }),
    ]);
    const withNames = await this.attachPatientNames(raw);
    const items = await this.attachCanModify(withNames as any, userId);
    return { items, total, page, limit };
  }

  async getCalendar(query: CalendarQueryDto) {
    const from = BARE_DATE.test(query.from) ? clinicDayRange(query.from).start : new Date(query.from);
    const to = BARE_DATE.test(query.to) ? clinicDayRange(query.to).end : new Date(query.to);
    const where: any = {
      startTime: { gte: from },
      endTime: { lte: to },
      status: { notIn: ['CANCELLED'] },
    };
    if (query.practitionerId) where.practitionerId = query.practitionerId;
    const raw = await this.prisma.appointment.findMany({ where, orderBy: { startTime: 'asc' } });
    return this.attachPatientNames(raw);
  }

  async findPatientsByPractitioner(practitionerId: string | null, canViewAll: boolean) {
    const where: any = { status: { not: 'CANCELLED' as any } };
    if (!canViewAll) {
      if (!practitionerId) return [];
      where.OR = [
        { practitionerId },
        { physiotherapistId: practitionerId },
      ];
    }
    const rows = await this.prisma.appointment.findMany({
      where,
      select: { patientId: true },
      distinct: ['patientId'],
    });
    return rows.map(r => r.patientId).filter(Boolean);
  }

  private async getWorkHours(practitionerId: string, dateStr: string): Promise<{ start: number; end: number; isWorkDay: boolean }> {
    const fallback = { start: 8, end: 17, isWorkDay: true };
    try {
      const url = `${process.env.ATTENDANCE_SERVICE_URL || 'http://attendance:4004'}/api/v1/employee-schedules/internal/${practitionerId}/for-date?date=${dateStr}`;
      const res = await fetch(url, { headers: { 'x-internal-token': process.env.INTERNAL_SERVICE_TOKEN || '' } });
      if (!res.ok) return fallback;
      const json = await res.json() as any;
      const d = json?.data ?? json;
      if (!d?.found) return fallback;
      const parseHour = (t: string | null, def: number) => {
        if (!t) return def;
        const h = parseInt(String(t).split(':')[0], 10);
        return Number.isFinite(h) ? h : def;
      };
      return {
        start: parseHour(d.workStartTime, 8),
        end: parseHour(d.workEndTime, 17),
        isWorkDay: d.isWorkDay !== false,
      };
    } catch {
      return fallback;
    }
  }

  async getAvailableSlots(practitionerId: string, query: SlotsQueryDto) {
    const date = new Date(query.date);
    const slotDuration = query.slotDurationMinutes ?? 60;

    const dateStr = date.toISOString().split('T')[0];
    const wh = await this.getWorkHours(practitionerId, dateStr);
    if (!wh.isWorkDay) return [];

    const dayStart = new Date(date);
    dayStart.setHours(wh.start, 0, 0, 0);
    const dayEnd = new Date(date);
    dayEnd.setHours(wh.end, 0, 0, 0);

    const booked = await this.prisma.appointment.findMany({
      where: {
        practitionerId,
        status: { notIn: ['CANCELLED', 'NO_SHOW', 'APOLOGIZED'] },
        startTime: { gte: dayStart, lt: dayEnd },
      },
      select: { startTime: true, endTime: true },
    });

    const slots: { startTime: string; endTime: string; available: boolean }[] = [];
    let cursor = new Date(dayStart);
    while (cursor < dayEnd) {
      const slotEnd = new Date(cursor.getTime() + slotDuration * 60000);
      const isBooked = booked.some(b => b.startTime < slotEnd && b.endTime > cursor);
      slots.push({
        startTime: cursor.toISOString(),
        endTime: slotEnd.toISOString(),
        available: !isBooked,
      });
      cursor = slotEnd;
    }
    return slots;
  }

  async findMyAppointments(
    userId: string,
    query: { status?: string; date?: string; dateFrom?: string; dateTo?: string; page?: number; limit?: number },
  ) {
    const { page = 1, limit = 50, status, date, dateFrom, dateTo } = query;
    const skip = (page - 1) * limit;
    const where: any = {
      OR: [
        { practitionerId: userId },
        { physiotherapistId: userId },
        { therapistIds: { has: userId } },
      ],
    };
    if (status) where.status = status;
    if (dateFrom || dateTo) {
      // فترة (من-إلى) — نفس منطق clinicDayRange المستخدم بباقي فلاتر التاريخ بهالملف
      where.startTime = {};
      if (dateFrom) {
        where.startTime.gte = BARE_DATE.test(dateFrom) ? clinicDayRange(dateFrom).start : new Date(dateFrom);
      }
      if (dateTo) {
        where.startTime.lt = BARE_DATE.test(dateTo) ? clinicDayRange(dateTo).end : new Date(dateTo);
      }
    } else if (date) {
      if (BARE_DATE.test(date)) {
        const { start, end } = clinicDayRange(date);
        where.startTime = { gte: start, lt: end };
      } else {
        const d = new Date(date);
        const next = new Date(d);
        next.setDate(next.getDate() + 1);
        where.startTime = { gte: d, lt: next };
      }
    }
    const [raw, total] = await Promise.all([
      this.prisma.appointment.findMany({ where, skip, take: limit, orderBy: { startTime: 'asc' } }),
      this.prisma.appointment.count({ where }),
    ]);
    const items = await this.attachPatientNames(raw);
    return { items, total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) };
  }

  async findOne(id: string, userId?: string) {
    const a = await this.prisma.appointment.findUnique({ where: { id } });
    if (!a) throw new NotFoundException('Appointment not found');
    const [withName] = await this.attachPatientNames([a]);
    if (!userId) return withName;
    const [withCanModify] = await this.attachCanModify([withName as any], userId);
    return withCanModify;
  }

  async update(id: string, dto: UpdateAppointmentDto, userId: string) {
    const existing = await this.findOne(id);
    await this.assertCanModify(existing as any, userId);
    const data: any = {};
    if (dto.startTime && dto.endTime) {
      const startTime = new Date(dto.startTime);
      const endTime = new Date(dto.endTime);
      this.assertWithinWorkingHours(startTime, endTime);
      const conflict = await this.checkConflict(
        existing.practitionerId, startTime, endTime, id,
        dto.therapistIds ?? (existing as any).therapistIds,
        dto.physiotherapistId ?? (existing as any).physiotherapistId,
      );
      if (conflict) throw await this.buildConflictError(conflict as any);
      if (existing.patientId) {
        const patientConflict2 = await this.checkPatientConflict(existing.patientId, startTime, endTime, id);
        if (patientConflict2) throw new BadRequestException('المريض لديه موعد آخر خلال هذا الوقت — لا يمكن حجز موعدين متزامنين لنفس المريض');
      }
      data.startTime = startTime;
      data.endTime = endTime;
    } else if (dto.startTime) {
      data.startTime = new Date(dto.startTime);
    } else if (dto.endTime) {
      data.endTime = new Date(dto.endTime);
    }
    if (dto.notes !== undefined) data.notes = dto.notes;
    if (dto.appointmentType) data.appointmentType = dto.appointmentType as any;
    if (dto.departmentId !== undefined) data.departmentId = dto.departmentId;
    if (dto.physiotherapistId !== undefined) data.physiotherapistId = dto.physiotherapistId;
    if (dto.therapistIds !== undefined) {
      data.therapistIds = dto.therapistIds;
      const prevIds: string[] = (existing as any).therapistIds ?? [];
      const newIds = dto.therapistIds.filter(t => !prevIds.includes(t));
      if (newIds.length > 0) {
        const apptTime = existing.startTime;
        const tz = { timeZone: 'Asia/Riyadh' };
        const dateStr = apptTime.toLocaleDateString('en-GB', tz);
        const timeStr = apptTime.toLocaleTimeString('en-GB', { ...tz, hour: '2-digit', minute: '2-digit' });
        for (const tid of newIds) {
          await this.insertNotif(tid, { appointmentId: id }, 'تعيين موعد', `تم تعيينك معالجاً في موعد بتاريخ ${dateStr} الساعة ${timeStr}`);
        }
      }
    }
    return this.prisma.appointment.update({ where: { id }, data });
  }

  async linkPatient(id: string, patientId: string) {
    await this.findOne(id);
    const patients = await this.prisma.$queryRawUnsafe<Array<{ id: string; firstName: string; lastName: string; phone: string; whatsapp: string | null }>>(
      `SELECT id, "firstName", "lastName", "phone", "whatsapp" FROM clinic_patients.patients WHERE id = $1 AND "deletedAt" IS NULL LIMIT 1`,
      patientId,
    );
    if (patients.length === 0) throw new NotFoundException('Patient not found');
    const p = patients[0];
    const updated = await this.prisma.appointment.update({
      where: { id },
      data: { patientId, patientName: `${p.firstName} ${p.lastName}` } as any,
    });
    return { ...updated, patientNumber: '', phone: p.whatsapp || p.phone || '' };
  }

  // نقطة داخلية (خدمة-لخدمة): مواعيد مريض قادمة/حديثة — لخدمة patient-app (بند 9/15 بالتوصيف)
  async getPatientAppointmentsInternal(patientId: string) {
    return this.prisma.appointment.findMany({
      where: { patientId, status: { notIn: ['CANCELLED'] } },
      orderBy: { startTime: 'desc' },
      take: 50,
      select: {
        id: true, appointmentType: true, startTime: true, endTime: true,
        status: true, physiotherapistId: true, practitionerId: true, notes: true,
      },
    });
  }

  async linkByName(patientId: string, firstName: string, lastName: string) {
    const fullName = `${firstName} ${lastName}`.replace(/\s+/g, ' ').trim();
    await this.prisma.$executeRawUnsafe(
      `UPDATE clinic_appointments.appointments
       SET "patientId" = $1, "patientName" = $2
       WHERE "patientId" IS NULL
         AND REGEXP_REPLACE(LOWER(TRIM("patientName")), '\\s+', ' ', 'g') = REGEXP_REPLACE(LOWER($2), '\\s+', ' ', 'g')`,
      patientId,
      fullName,
    );
  }

  async cancel(id: string, reason?: string, performedBy?: string) {
    const appt = await this.findOne(id);
    if (performedBy) await this.assertCanModify(appt as any, performedBy);
    const updated = await this.prisma.appointment.update({
      where: { id },
      data: { status: 'CANCELLED' as any, cancelledReason: reason },
    });
    const msg = reason ? `تم إلغاء موعدك. السبب: ${reason}` : 'تم إلغاء موعدك';
    const supervisorMsg = reason ? `تم إلغاء موعد للمريض. السبب: ${reason}` : 'تم إلغاء موعد للمريض';
    await Promise.all([
      this.notifyAppointmentEnded(appt as any, 'تم إلغاء الموعد', msg, supervisorMsg, 'APPOINTMENT_CANCELLED', performedBy),
      this.unlinkWaitingListEntryOnCancel(id),
    ]);
    return updated;
  }

  // الموعد الملغى كان مربوط بسجل قائمة انتظار → يرجع السجل WAITING وينفك الربط
  private async unlinkWaitingListEntryOnCancel(appointmentId: string) {
    try {
      await this.prisma.$executeRawUnsafe(
        `UPDATE clinic_appointments.waiting_list_entries
         SET status = 'WAITING', "appointmentId" = NULL, "updatedAt" = NOW()
         WHERE "appointmentId" = $1`,
        appointmentId,
      );
    } catch {
      // لا يكسر إلغاء الموعد
    }
  }

  async reschedule(id: string, dto: RescheduleDto, userId?: string) {
    const appt = await this.findOne(id);
    if (userId) await this.assertCanModify(appt as any, userId);
    const startTime = new Date(dto.startTime);
    const endTime = dto.isOpenEnded
      ? new Date(startTime.getTime() + OPEN_ENDED_HOLD_MINUTES * 60 * 1000)
      : new Date(dto.endTime!);
    this.assertWithinWorkingHours(startTime, endTime, !!dto.isOpenEnded);
    const conflict = await this.checkConflict(appt.practitionerId, startTime, endTime, id, (appt as any).therapistIds, (appt as any).physiotherapistId);
    if (conflict) throw await this.buildConflictError(conflict as any);
    if (appt.patientId) {
      const patientConflict3 = await this.checkPatientConflict(appt.patientId, startTime, endTime, id);
      if (patientConflict3) throw new BadRequestException('المريض لديه موعد آخر خلال هذا الوقت — لا يمكن حجز موعدين متزامنين لنفس المريض');
    }
    return this.prisma.appointment.update({
      where: { id },
      data: { startTime, endTime, isOpenEnded: dto.isOpenEnded ?? false, status: 'RESCHEDULED' as any, notes: dto.notes },
    });
  }

  async updateStatus(id: string, dto: UpdateStatusDto, performedBy?: string) {
    const appt = await this.findOne(id);
    if (performedBy) {
      // الإلغاء عبر تغيير الحالة يبقى لأصحاب الموعد فقط — المعالج الإضافي مسموح له بباقي الحالات بس
      if (dto.status === 'CANCELLED') {
        await this.assertCanModify(appt as any, performedBy);
      } else {
        await this.assertCanChangeStatus(appt as any, performedBy);
      }
    }
    // الملاحظة تُحفظ مع الإلغاء والاعتذار معاً: الحالتان تُنهيان الموعد ويحتاج من
    // يقرؤه لاحقاً أن يعرف السبب. وتُمحى عند الانتقال إلى حالة أخرى، وإلا بقي سبب
    // اعتذارٍ معروضاً على موعدٍ صار مؤكَّداً.
    const statusKeepsReason = dto.status === 'CANCELLED' || dto.status === 'APOLOGIZED';
    const updated = await this.prisma.appointment.update({
      where: { id },
      data: {
        status: dto.status as any,
        cancelledReason: statusKeepsReason ? (dto.cancelledReason ?? null) : null,
      },
    });
    if (dto.status === 'CANCELLED') {
      const msg = dto.cancelledReason ? `تم إلغاء موعدك. السبب: ${dto.cancelledReason}` : 'تم إلغاء موعدك';
      const supervisorMsg = dto.cancelledReason ? `تم إلغاء موعد للمريض. السبب: ${dto.cancelledReason}` : 'تم إلغاء موعد للمريض';
      await Promise.all([
        this.notifyAppointmentEnded(appt as any, 'تم إلغاء الموعد', msg, supervisorMsg, 'APPOINTMENT_CANCELLED', performedBy),
        this.unlinkWaitingListEntryOnCancel(id),
      ]);
    }

    // الاعتذار ينهي الموعد كالإلغاء، فيُبلَّغ به أصحابُه أنفسهم. ويُذكر فيه اسم
    // المريض ويومه وساعته لأن المعالج قد يكون له عدة مواعيد في اليوم نفسه،
    // فالإشعار المجرّد لا يدلّه على أيّها.
    if (dto.status === 'APOLOGIZED') {
      const { name, date, time } = this.describeAppointment(appt as any);
      const reasonSuffix = dto.cancelledReason ? ` السبب: ${dto.cancelledReason}` : '';
      const msg = `اعتذر ${name} عن موعده يوم ${date} الساعة ${time}.${reasonSuffix}`;
      await this.notifyAppointmentEnded(
        appt as any, 'اعتذار عن موعد', msg, msg, 'APPOINTMENT_APOLOGIZED', performedBy,
      );
    }

    if (dto.status === 'CONFIRMED' && (appt as any).caseType === 'PROSTHETICS' && (appt as any).caseId) {
      const url = `${process.env.PROSTHETICS_SERVICE_URL || 'http://clinical-prosthetics:4011'}/api/v1/prosthetics/cases/internal/treatment-program-from-appointment`;
      const sessionTime = appt.startTime.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Riyadh' });
      fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-internal-token': process.env.INTERNAL_SERVICE_TOKEN || '',
        },
        body: JSON.stringify({
          caseId: (appt as any).caseId,
          sessionDate: appt.startTime.toISOString(),
          sessionTime,
          appointmentType: appt.appointmentType,
          appointmentId: appt.id,
        }),
      }).catch(() => {});
    }

    // إنجاز الموعد: وقت الخروج للجلسة المرتبطة (خدمة الأطراف تكتبه فقط إن بدأت الجلسة ولم يُدخَل يدوياً)
    if (dto.status === 'COMPLETED' && (appt as any).caseType === 'PROSTHETICS' && (appt as any).caseId) {
      const url = `${process.env.PROSTHETICS_SERVICE_URL || 'http://clinical-prosthetics:4011'}/api/v1/prosthetics/cases/internal/treatment-program-end-from-appointment`;
      const sessionEndTime = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Riyadh' });
      fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-internal-token': process.env.INTERNAL_SERVICE_TOKEN || '',
        },
        body: JSON.stringify({ appointmentId: appt.id, sessionEndTime }),
      }).catch(() => {});
    }

    return updated;
  }

  // ── الاجتماعات/التدريبات الداخلية ──────────────────────────────────────────
  // attendeeIds هون userId (نفس اتفاقية practitionerId/therapistIds بهاي الخدمة).
  // التحقق من التعارض بتم على مصدرين: جدول المواعيد نفسه (أطراف/فيزيائي/عام)،
  // وجلسات طب الأقدام (خدمة منفصلة كلياً بلا تكامل حالي، عبر employeeId).

  async createInternalMeeting(dto: CreateInternalMeetingDto, userId: string) {
    const startTime = new Date(dto.startTime);
    const endTime = new Date(dto.endTime);
    if (endTime <= startTime) {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'وقت النهاية يجب أن يكون بعد وقت البداية' });
    }

    const attendeeIds = [...new Set(dto.attendeeIds)];

    const employees = await this.prisma.$queryRawUnsafe<Array<{ userId: string; id: string; firstNameAr: string; lastNameAr: string }>>(
      `SELECT "userId", id, "firstNameAr", "lastNameAr" FROM users.employees WHERE "userId" = ANY($1::text[])`,
      attendeeIds,
    );
    const nameByUserId = new Map(employees.map((e) => [e.userId, `${e.firstNameAr} ${e.lastNameAr}`]));
    const employeeIdByUserId = new Map(employees.map((e) => [e.userId, e.id]));

    const clashingAppointments = await this.prisma.appointment.findMany({
      where: {
        status: { notIn: ['CANCELLED', 'NO_SHOW', 'APOLOGIZED'] as any[] },
        startTime: { lt: endTime },
        endTime: { gt: startTime },
        OR: [
          { practitionerId: { in: attendeeIds } },
          { physiotherapistId: { in: attendeeIds } },
          { therapistIds: { hasSome: attendeeIds } },
        ],
      },
      select: { practitionerId: true, physiotherapistId: true, therapistIds: true },
    });

    const conflictedUserIds = new Set<string>();
    for (const a of clashingAppointments) {
      for (const id of [a.practitionerId, a.physiotherapistId, ...(a.therapistIds ?? [])]) {
        if (id && attendeeIds.includes(id)) conflictedUserIds.add(id);
      }
    }

    const attendeeEmployeeIds = attendeeIds.map((uid) => employeeIdByUserId.get(uid)).filter((v): v is string => !!v);
    if (attendeeEmployeeIds.length) {
      const podiatryClashes = await this.prisma.$queryRawUnsafe<Array<{ practitionerIds: string[] }>>(
        `SELECT r."practitionerIds"
         FROM clinic_podiatry."podiatry_receptions" r
         JOIN clinic_podiatry."podiatry_sessions" s ON s."receptionId" = r.id
         WHERE s."sessionDate" >= $1 AND s."sessionDate" < $2
           AND r."practitionerIds" && $3::text[]`,
        startTime, endTime, attendeeEmployeeIds,
      ).catch(() => [] as Array<{ practitionerIds: string[] }>);

      for (const row of podiatryClashes) {
        for (const empId of row.practitionerIds ?? []) {
          const uid = attendeeIds.find((u) => employeeIdByUserId.get(u) === empId);
          if (uid) conflictedUserIds.add(uid);
        }
      }
    }

    if (conflictedUserIds.size > 0) {
      const names = [...conflictedUserIds].map((uid) => nameByUserId.get(uid) ?? uid);
      throw new BadRequestException({
        code: 'ATTENDEE_NOT_AVAILABLE',
        message: `الموعد غير متاح — لدى ${names.join('، ')} جلسة علاج بنفس هذا الوقت`,
        details: { conflictedUserIds: [...conflictedUserIds] },
      });
    }

    const meeting = await this.prisma.internalMeeting.create({
      data: {
        title: dto.title,
        meetingType: dto.meetingType as any,
        meetingTypeOther: dto.meetingTypeOther,
        attendeeIds,
        startTime,
        endTime,
        notes: dto.notes,
        createdBy: userId,
      },
    });

    const timeStr = this.meetingTimeStr(startTime);
    const typeAr = meetingTypeAr(dto.meetingType, dto.meetingTypeOther);
    for (const uid of attendeeIds) {
      if (uid === userId) continue;
      await this.insertNotif(uid, { internalMeetingId: meeting.id }, `${typeAr} جديد: ${dto.title}`, `لديك ${typeAr} بعنوان "${dto.title}" الساعة ${timeStr}`);
    }

    return meeting;
  }

  async listInternalMeetings(query: { dateFrom?: string; dateTo?: string; attendeeId?: string; status?: string }) {
    const where: any = {};
    if (query.dateFrom || query.dateTo) {
      where.startTime = {};
      if (query.dateFrom) where.startTime.gte = new Date(query.dateFrom);
      if (query.dateTo) where.startTime.lte = new Date(query.dateTo);
    }
    if (query.attendeeId) where.attendeeIds = { has: query.attendeeId };
    // بدون الفلتر تُرجع كل الاجتماعات بما فيها الملغاة، كل واحد بحالته
    if (query.status) where.status = query.status as any;

    return this.prisma.internalMeeting.findMany({ where, orderBy: { startTime: 'asc' } });
  }

  async findInternalMeeting(id: string) {
    const meeting = await this.prisma.internalMeeting.findUnique({ where: { id } });
    if (!meeting) {
      throw new NotFoundException({ code: 'MEETING_NOT_FOUND', message: 'الاجتماع غير موجود' });
    }
    return meeting;
  }

  private meetingTimeStr(d: Date) {
    return d.toLocaleTimeString('en-GB', { timeZone: 'Asia/Riyadh', hour: '2-digit', minute: '2-digit' });
  }

  /**
   * مين مسموح له يعدّل أو يلغي اجتماعاً: صاحبه دائماً، وغيره فقط إن كان يملك الصلاحية.
   * الحارس على المتحكم يسمح بالمرور لمن يملك أياً من الصلاحيتين، وهنا يُحسم الفرق.
   */
  private assertCanManageMeeting(meeting: { createdBy: string }, user: any, requiredPermission: string) {
    const perms: string[] = user?.permissions ?? [];
    if (meeting.createdBy === user?.userId) return;
    if (perms.includes(requiredPermission)) return;
    throw new ForbiddenException({
      code: 'AUTH_INSUFFICIENT_PERMISSIONS',
      message: 'هذا الاجتماع أنشأه موظف آخر — تحتاج صلاحية إضافية للتعديل عليه',
      details: { required: [requiredPermission] },
    });
  }

  /**
   * فحص تعارض الحضور مع جلسات المرضى وجلسات طب الأقدام ضمن نفس الوقت.
   * نفس الفحص المستعمل عند الإنشاء — استُخرج ليُعاد استعماله عند التعديل.
   */
  private async assertAttendeesAvailable(attendeeIds: string[], startTime: Date, endTime: Date) {
    if (attendeeIds.length === 0) return;

    const employees = await this.prisma.$queryRawUnsafe<Array<{ userId: string; id: string; firstNameAr: string; lastNameAr: string }>>(
      `SELECT "userId", id, "firstNameAr", "lastNameAr" FROM users.employees WHERE "userId" = ANY($1::text[])`,
      attendeeIds,
    );
    const nameByUserId = new Map(employees.map((e) => [e.userId, `${e.firstNameAr} ${e.lastNameAr}`]));
    const employeeIdByUserId = new Map(employees.map((e) => [e.userId, e.id]));

    const clashingAppointments = await this.prisma.appointment.findMany({
      where: {
        status: { notIn: ['CANCELLED', 'NO_SHOW', 'APOLOGIZED'] as any[] },
        startTime: { lt: endTime },
        endTime: { gt: startTime },
        OR: [
          { practitionerId: { in: attendeeIds } },
          { physiotherapistId: { in: attendeeIds } },
          { therapistIds: { hasSome: attendeeIds } },
        ],
      },
      select: { practitionerId: true, physiotherapistId: true, therapistIds: true },
    });

    const conflictedUserIds = new Set<string>();
    for (const a of clashingAppointments) {
      for (const id of [a.practitionerId, a.physiotherapistId, ...(a.therapistIds ?? [])]) {
        if (id && attendeeIds.includes(id)) conflictedUserIds.add(id);
      }
    }

    const attendeeEmployeeIds = attendeeIds.map((uid) => employeeIdByUserId.get(uid)).filter((v): v is string => !!v);
    if (attendeeEmployeeIds.length) {
      const podiatryClashes = await this.prisma.$queryRawUnsafe<Array<{ practitionerIds: string[] }>>(
        `SELECT r."practitionerIds"
         FROM clinic_podiatry."podiatry_receptions" r
         JOIN clinic_podiatry."podiatry_sessions" s ON s."receptionId" = r.id
         WHERE s."sessionDate" >= $1 AND s."sessionDate" < $2
           AND r."practitionerIds" && $3::text[]`,
        startTime, endTime, attendeeEmployeeIds,
      ).catch(() => [] as Array<{ practitionerIds: string[] }>);

      for (const row of podiatryClashes) {
        for (const empId of row.practitionerIds ?? []) {
          const uid = attendeeIds.find((u) => employeeIdByUserId.get(u) === empId);
          if (uid) conflictedUserIds.add(uid);
        }
      }
    }

    if (conflictedUserIds.size > 0) {
      const names = [...conflictedUserIds].map((uid) => nameByUserId.get(uid) ?? uid);
      throw new BadRequestException({
        code: 'ATTENDEE_NOT_AVAILABLE',
        message: `الموعد غير متاح — لدى ${names.join('، ')} جلسة علاج بنفس هذا الوقت`,
        details: { conflictedUserIds: [...conflictedUserIds] },
      });
    }
  }

  async updateInternalMeeting(id: string, dto: UpdateInternalMeetingDto, user: any) {
    const meeting = await this.findInternalMeeting(id);
    this.assertCanManageMeeting(meeting, user, 'clinic.appointments.internal_meetings.update');

    if (meeting.status === 'CANCELLED') {
      throw new BadRequestException({ code: 'MEETING_CANCELLED', message: 'لا يمكن تعديل اجتماع ملغى' });
    }
    // الاجتماع المنتهي يبقى قابلاً للتعديل عمداً: تصحيح الحضور الفعلي والملاحظات
    // والوقت الفعلي لا يحدث إلا بعد انتهائه. الملغى وحده يبقى محظوراً أعلاه.

    const startTime = dto.startTime ? new Date(dto.startTime) : meeting.startTime;
    const endTime = dto.endTime ? new Date(dto.endTime) : meeting.endTime;
    if (endTime <= startTime) {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'وقت النهاية يجب أن يكون بعد وقت البداية' });
    }

    const oldAttendeeIds = meeting.attendeeIds ?? [];
    const newAttendeeIds = dto.attendeeIds ? [...new Set(dto.attendeeIds)] : oldAttendeeIds;

    // يُعاد فحص التعارض فقط إذا تغيّر الوقت أو الحضور — تعديل العنوان وحده لا يستدعيه
    const timeChanged = startTime.getTime() !== meeting.startTime.getTime()
      || endTime.getTime() !== meeting.endTime.getTime();
    const attendeesChanged = dto.attendeeIds !== undefined
      && (newAttendeeIds.length !== oldAttendeeIds.length
        || newAttendeeIds.some((u) => !oldAttendeeIds.includes(u)));
    if (timeChanged || attendeesChanged) {
      await this.assertAttendeesAvailable(newAttendeeIds, startTime, endTime);
    }

    const updated = await this.prisma.internalMeeting.update({
      where: { id },
      data: {
        ...(dto.title !== undefined && { title: dto.title }),
        ...(dto.meetingType !== undefined && { meetingType: dto.meetingType as any }),
        ...(dto.meetingTypeOther !== undefined && { meetingTypeOther: dto.meetingTypeOther }),
        ...(dto.attendeeIds !== undefined && { attendeeIds: newAttendeeIds }),
        ...(dto.startTime !== undefined && { startTime }),
        ...(dto.endTime !== undefined && { endTime }),
        ...(dto.notes !== undefined && { notes: dto.notes }),
        updatedBy: user?.userId ?? null,
      },
    });

    const typeAr = meetingTypeAr(updated.meetingType, updated.meetingTypeOther);
    const timeStr = this.meetingTimeStr(updated.startTime);
    const actorId = user?.userId;

    const stayed = newAttendeeIds.filter((u) => oldAttendeeIds.includes(u));
    const removed = oldAttendeeIds.filter((u) => !newAttendeeIds.includes(u));
    const added = newAttendeeIds.filter((u) => !oldAttendeeIds.includes(u));

    for (const uid of stayed) {
      if (uid === actorId) continue;
      await this.insertNotif(uid, { internalMeetingId: updated.id },
        `تعديل ${typeAr}: ${updated.title}`,
        `تم تعديل "${updated.title}" — الموعد الآن الساعة ${timeStr}`);
    }
    for (const uid of removed) {
      if (uid === actorId) continue;
      await this.insertNotif(uid, { internalMeetingId: updated.id },
        `إلغاء دعوتك: ${updated.title}`,
        `لم تعد مدعواً إلى "${updated.title}"`);
    }
    for (const uid of added) {
      if (uid === actorId) continue;
      await this.insertNotif(uid, { internalMeetingId: updated.id },
        `${typeAr} جديد: ${updated.title}`,
        `لديك ${typeAr} بعنوان "${updated.title}" الساعة ${timeStr}`);
    }

    return updated;
  }

  async cancelInternalMeeting(id: string, dto: CancelInternalMeetingDto, user: any) {
    const meeting = await this.findInternalMeeting(id);
    this.assertCanManageMeeting(meeting, user, 'clinic.appointments.internal_meetings.cancel');

    if (meeting.status === 'CANCELLED') {
      throw new BadRequestException({ code: 'MEETING_CANCELLED', message: 'الاجتماع ملغى مسبقاً' });
    }

    // لا حذف فعلي — الاجتماع يبقى ويُرجَع بحالة CANCELLED
    const cancelled = await this.prisma.internalMeeting.update({
      where: { id },
      data: {
        status: 'CANCELLED' as any,
        cancelledReason: dto.reason ?? null,
        cancelledBy: user?.userId ?? null,
        cancelledAt: new Date(),
      },
    });

    const typeAr = meetingTypeAr(cancelled.meetingType, cancelled.meetingTypeOther);
    const timeStr = this.meetingTimeStr(cancelled.startTime);
    for (const uid of cancelled.attendeeIds ?? []) {
      if (uid === user?.userId) continue;
      await this.insertNotif(uid, { internalMeetingId: cancelled.id },
        `إلغاء ${typeAr}: ${cancelled.title}`,
        dto.reason
          ? `أُلغي "${cancelled.title}" (الساعة ${timeStr}) — السبب: ${dto.reason}`
          : `أُلغي "${cancelled.title}" الساعة ${timeStr}`);
    }

    return cancelled;
  }
}
