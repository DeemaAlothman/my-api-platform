import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { SurveysService } from './surveys.service';

type Dept = 'PROSTHETICS' | 'PODIATRY' | 'PHYSIO' | 'ORTHOTICS';

// من يستلم إشعار «استبيان رضا مطلوب»، ومتى، وعن أي أقسام
const AUDIENCES: Array<{ audience: string; jobTitle: string; delayHours: number; departments: Dept[] }> = [
  // مشرفة المركز — بعد 24 ساعة، بالأقسام الأربعة
  { audience: 'CENTER_SUPERVISOR', jobTitle: 'VTX-JTL-000011', delayHours: 24,
    departments: ['PROSTHETICS', 'PODIATRY', 'PHYSIO', 'ORTHOTICS'] },
  // مندوبة المبيعات — فور التخريج (الفيزيائي، بدل الجلسة الثانية) والتسليم (المقومات).
  // الأطراف وفيتافوت تبقى إشعاراتهما للمندوبة من خدمتيهما كما كانت.
  { audience: 'SALES_REP', jobTitle: 'VTX-JTL-000024', delayHours: 0,
    departments: ['PHYSIO', 'ORTHOTICS'] },
];
// علامة «التشغيل الأول تم» لكل جهة: قبلها تُسجَّل الحالات القديمة بلا إشعار
const BASELINE = { department: '__BASELINE__', refId: 'v1' };
const DEPT_AR: Record<Dept, string> = {
  PROSTHETICS: 'الأطراف الصناعية',
  PODIATRY: 'فيتافوت',
  PHYSIO: 'العلاج الفيزيائي',
  ORTHOTICS: 'المقومات',
};
const KEY_OF: Record<Dept, 'prosthetics' | 'podiatry' | 'physio' | 'orthotics'> = {
  PROSTHETICS: 'prosthetics', PODIATRY: 'podiatry', PHYSIO: 'physio', ORTHOTICS: 'orthotics',
};
const MINUTE = 60_000;

/**
 * إشعار «استبيان رضا مطلوب» لكل جهة بحسب AUDIENCES.
 * كل حالة يُرسل عنها مرة وحدة لكل جهة: سطرها بجدول survey_reminders (فريد على
 * الجهة + القسم + الحالة) يُنشأ قبل الإرسال، فلا يتكرر الإشعار.
 * أول تشغيل لكل جهة يسجّل الحالات المستحقة القديمة بلا إشعار (silent)، حتى لا يصل سيل.
 */
@Injectable()
export class SurveyReminderService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SurveyReminderService.name);
  private timers: NodeJS.Timeout[] = [];
  private running = false;

  constructor(private readonly prisma: PrismaService, private readonly surveys: SurveysService) {}

  onModuleInit() {
    // أول تشغيل بعد دقيقتين من الإقلاع، ثم كل 15 دقيقة (إشعار المندوبة «فور» الحدث)
    this.timers.push(setTimeout(() => this.run(), 2 * MINUTE));
    this.timers.push(setInterval(() => this.run(), 15 * MINUTE));
  }

  onModuleDestroy() {
    for (const t of this.timers) clearTimeout(t);
  }

  async run(): Promise<Record<string, { baseline?: number; notified?: number; waiting?: number }> | { skipped: string }> {
    if (this.running) return { skipped: 'already running' };
    this.running = true;
    try {
      const result: Record<string, { baseline?: number; notified?: number; waiting?: number }> = {};
      for (const a of AUDIENCES) result[a.audience] = await this.runAudience(a);
      return result;
    } catch (e: any) {
      this.logger.error(`Survey reminder run failed: ${e?.message}`);
      return { skipped: 'error' };
    } finally {
      this.running = false;
    }
  }

  private async runAudience(a: (typeof AUDIENCES)[number]) {
    const due = await this.surveys.collectDueSurveys(a.delayHours);
    const items = a.departments.flatMap((d) =>
      (due[KEY_OF[d]] as Array<{ refId: string; patientId: string; eventAt: Date }>).map((r) => ({ ...r, department: d })),
    );

    const sent = await this.prisma.surveyReminder.findMany({
      where: { audience: a.audience, refId: { in: items.map((i) => i.refId).concat(BASELINE.refId) } },
      select: { department: true, refId: true },
    });
    const sentKeys = new Set(sent.map((s) => `${s.department}:${s.refId}`));
    const fresh = items.filter((i) => !sentKeys.has(`${i.department}:${i.refId}`));

    // التشغيل الأول لهذه الجهة: الحالات المستحقة حالياً تُسجَّل بلا إشعار
    if (!sentKeys.has(`${BASELINE.department}:${BASELINE.refId}`)) {
      await this.prisma.surveyReminder.createMany({
        data: fresh.map((i) => ({
          audience: a.audience, department: i.department, refId: i.refId,
          patientId: i.patientId, eventAt: new Date(i.eventAt), silent: true,
        })),
        skipDuplicates: true,
      });
      await this.prisma.surveyReminder.create({ data: { audience: a.audience, ...BASELINE, silent: true } });
      this.logger.log(`[${a.audience}] baseline: ${fresh.length} existing case(s) recorded without notification`);
      return { baseline: fresh.length };
    }
    if (fresh.length === 0) return { notified: 0 };

    const recipients = await this.userIdsByJobTitle(a.jobTitle);
    if (recipients.length === 0) {
      // بلا تسجيل: تُرسل لاحقاً حين يوجد من يستلمها، فلا تضيع
      this.logger.warn(`[${a.audience}] nobody holds ${a.jobTitle} — ${fresh.length} reminder(s) waiting`);
      return { notified: 0, waiting: fresh.length };
    }

    const patients = await this.prisma.patient.findMany({
      where: { id: { in: [...new Set(fresh.map((i) => i.patientId))] } },
      select: { id: true, firstName: true, lastName: true },
    });
    const names = Object.fromEntries(patients.map((p) => [p.id, `${p.firstName} ${p.lastName}`]));

    let notified = 0;
    for (const i of fresh) {
      // السطر أولاً — إن وُجد مسبقاً فقد أُرسل الإشعار، فلا يُكرَّر
      try {
        await this.prisma.surveyReminder.create({
          data: {
            audience: a.audience, department: i.department, refId: i.refId,
            patientId: i.patientId, eventAt: new Date(i.eventAt),
          },
        });
      } catch {
        continue;
      }
      const msgAr = `يرجى تعبئة استبيان رضا العميل للمريض ${names[i.patientId] ?? 'المريض'} (قسم ${DEPT_AR[i.department]})`;
      const data = JSON.stringify({ patientId: i.patientId, department: i.department, caseId: i.refId });
      for (const userId of recipients) {
        await this.prisma.$executeRawUnsafe(
          `INSERT INTO users.notifications
             (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", "isRead", "data", "createdAt")
           VALUES
             (gen_random_uuid(), $1, 'PATIENT_SURVEY_REQUIRED', 'استبيان رضا مطلوب', 'Patient survey required', $2, $2, false, $3::jsonb, NOW())`,
          userId, msgAr, data,
        ).catch((e) => this.logger.error(`notification insert failed: ${e?.message}`));
      }
      notified++;
    }
    if (notified) this.logger.log(`[${a.audience}] reminders sent for ${notified} case(s) to ${recipients.length} user(s)`);
    return { notified };
  }

  // أصحاب المسمى الوظيفي + من ينوب عنهم بتفويض نشط
  private async userIdsByJobTitle(jobTitle: string): Promise<string[]> {
    const rows = await this.prisma.$queryRawUnsafe<Array<{ userId: string }>>(
      `SELECT e."userId" FROM users.employees e
       JOIN users.job_titles jt ON jt.id = e."jobTitleId"
       WHERE jt.code = $1 AND e."deletedAt" IS NULL AND e."userId" IS NOT NULL
       UNION
       SELECT de."userId" FROM users.delegations d
       JOIN users.employees de ON de.id = d."delegateId"
       JOIN users.employees dr ON dr.id = d."delegatorId"
       JOIN users.job_titles jt2 ON jt2.id = dr."jobTitleId"
       WHERE jt2.code = $1
         AND d.status = 'ACTIVE' AND d."fromDate" <= NOW() AND d."toDate" >= NOW()
         AND de."deletedAt" IS NULL AND dr."deletedAt" IS NULL AND de."userId" IS NOT NULL`,
      jobTitle,
    ).catch(() => [] as Array<{ userId: string }>);
    return [...new Set(rows.map((r) => r.userId))];
  }
}
