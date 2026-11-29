import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';
import { PrismaService } from '../prisma/prisma.service';

/** كلُّ خمسِ دقائق — المهلةُ التي وافق عليها فريقُ الواجهة. */
const POLL_INTERVAL_MS = 5 * 60 * 1000;

/** سقفُ الصفحات في التعبئة الأولى، حتى لا تدور الحلقةُ أبداً إن شذَّ ردُّ الخادم. */
const SEED_MAX_PAGES = 50;
const PAGE_SIZE = 100;

/**
 * إشعارُ الموارد البشرية بورود طلبِ توظيفٍ جديد.
 *
 * طلباتُ التوظيف ليست في قاعدة بياناتنا: فورمُ التقديم العام على الموقع، والطلباتُ
 * تُخزَّن في النظام الخارجي (`VITASYR_API_URL`)، وخدمةُ jobs تقرؤها عبر HTTP. فلا
 * توجد في الخادم لحظةُ «وصلَ طلب» نُعلِّق عليها الإشعار — ولا `POST /job-applications`
 * أصلاً. فالسحبُ الدوريُّ هو السبيلُ الوحيد ما لم يُضِف الموقعُ webhook.
 *
 * والمقارنةُ تجري على جدولٍ محلّيٍّ (`jobs.notified_applications`) لا على تاريخٍ
 * مخزَّن: فلا يتكرَّر الإشعارُ عن طلبٍ واحدٍ كلَّ دورة، ولا بعد إعادة التشغيل.
 */
@Injectable()
export class NewApplicationNotifierService implements OnModuleInit {
  private readonly logger = new Logger(NewApplicationNotifierService.name);
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private running = false;

  constructor(
    private readonly http: HttpService,
    private readonly prisma: PrismaService,
  ) {
    this.baseUrl = process.env.VITASYR_API_URL || 'https://vitaxirpro.com/api/external';
    this.apiKey = process.env.VITASYR_API_KEY || '';
  }

  onModuleInit() {
    this.scheduleNext();
    this.logger.log(`New-application notifier registered (every ${POLL_INTERVAL_MS / 60000} minutes)`);
  }

  /**
   * جدولةٌ بـsetTimeout متجدِّد لا بـsetInterval: الدورةُ التالية لا تبدأ إلا بعد
   * انتهاء السابقة، فلا تتراكم دورتان على خادمٍ خارجيٍّ بطيء.
   */
  private scheduleNext() {
    setTimeout(async () => {
      try {
        await this.run();
      } catch (err) {
        this.logger.error(`NewApplicationNotifier failed: ${(err as any)?.message}`);
      }
      this.scheduleNext();
    }, POLL_INTERVAL_MS);
  }

  async run(): Promise<{ seeded: number; notified: number }> {
    if (this.running) return { seeded: 0, notified: 0 };
    this.running = true;
    try {
      if (!this.apiKey) {
        this.logger.warn('VITASYR_API_KEY is not set — skipping poll');
        return { seeded: 0, notified: 0 };
      }

      // التعبئةُ الصامتة: أولُ تشغيلٍ يرى كلَّ الطلبات القديمة «جديدة». تُسجَّل كلُّها
      // بلا إشعار، وإلا انفجرت مئاتُ الإشعارات على كلِّ مستلِمٍ دفعةً واحدة.
      const seeded = await this.seedIfEmpty();
      if (seeded > 0) return { seeded, notified: 0 };

      const notified = await this.notifyNew();
      return { seeded: 0, notified };
    } finally {
      this.running = false;
    }
  }

  private async seedIfEmpty(): Promise<number> {
    const rows = (await this.prisma.$queryRawUnsafe(
      `SELECT COUNT(*)::int AS c FROM jobs.notified_applications`,
    )) as Array<{ c: number }>;
    if (Number(rows[0]?.c ?? 0) > 0) return 0;

    const ids: string[] = [];
    for (let page = 1; page <= SEED_MAX_PAGES; page++) {
      const batch = await this.fetchPage(page);
      ids.push(...batch.map((a) => a?.id).filter(Boolean));
      if (batch.length < PAGE_SIZE) break;
    }

    for (const id of ids) await this.markNotified(id);
    this.logger.log(`Seeded ${ids.length} existing application(s) silently — no notifications sent`);
    return ids.length;
  }

  private async notifyNew(): Promise<number> {
    // الطلبُ الجديد يَرِد بحالة PENDING ويبقى عليها حتى تُحرِّكه الموارد البشرية.
    const items = await this.fetchPage(1, 'PENDING');
    if (items.length === 0) return 0;

    const recipients = await this.notifyUserIds();
    let notified = 0;

    for (const app of items) {
      const id: string = app?.id;
      if (!id) continue;
      if (await this.alreadyNotified(id)) continue;

      const name = app.fullName || 'متقدّم';
      const spec = app.specialization || 'وظيفة';

      for (const userId of recipients) {
        try {
          await this.prisma.$queryRawUnsafe(
            `INSERT INTO users.notifications
               (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", data, "isRead", "createdAt")
             VALUES
               (gen_random_uuid(), $1, 'JOB_APPLICATION_SUBMITTED',
                'طلب توظيف جديد', 'New Job Application',
                $2, $3, $4::jsonb, false, NOW())`,
            userId,
            `تقدّم ${name} لوظيفة ${spec}`,
            `${name} applied for ${spec}`,
            JSON.stringify({ applicationId: id, applicantName: name, specialization: spec }),
          );
        } catch (err) {
          this.logger.error(`notify ${userId} for ${id} failed: ${(err as any)?.message}`);
        }
      }

      // يُعلَّم بعد الإرسال: لو انقطعت الخدمةُ في المنتصف أُعيد الإشعارُ في الدورة
      // التالية — وتكرارُ إشعارٍ أهونُ من ضياع طلبٍ لا يَعلم به أحد.
      await this.markNotified(id);
      notified++;
    }

    if (notified > 0) {
      this.logger.log(`Notified ${recipients.length} user(s) about ${notified} new application(s)`);
    }
    return notified;
  }

  private async fetchPage(page: number, status?: string): Promise<any[]> {
    try {
      const params: any = { page: String(page), limit: String(PAGE_SIZE) };
      if (status) params.status = status;
      const res = await firstValueFrom(
        this.http.get(`${this.baseUrl}/job-applications`, {
          headers: { 'x-api-key': this.apiKey, 'Content-Type': 'application/json' },
          params,
        }),
      );
      const data = res.data?.data;
      return Array.isArray(data) ? data : [];
    } catch (err) {
      this.logger.error(`fetch page ${page} failed: ${(err as any)?.message}`);
      return [];
    }
  }

  private async alreadyNotified(id: string): Promise<boolean> {
    const rows = (await this.prisma.$queryRawUnsafe(
      `SELECT 1 FROM jobs.notified_applications WHERE "applicationId" = $1 LIMIT 1`,
      id,
    )) as any[];
    return rows.length > 0;
  }

  private async markNotified(id: string): Promise<void> {
    await this.prisma.$queryRawUnsafe(
      `INSERT INTO jobs.notified_applications ("applicationId", "notifiedAt")
       VALUES ($1, NOW()) ON CONFLICT ("applicationId") DO NOTHING`,
      id,
    );
  }

  /**
   * صلاحيةٌ مستقلّة لا `job-applications:read`: الأخيرةُ تُسنَد لمن يحتاج رؤيةَ
   * الطلبات فحسب، ولا يَصحّ أن يصلَه إشعارٌ عن كلِّ طلب.
   */
  private async notifyUserIds(): Promise<string[]> {
    try {
      const rows = (await this.prisma.$queryRawUnsafe(
        `SELECT DISTINCT ur."userId"
         FROM users.user_roles ur
         JOIN users.role_permissions rp ON rp."roleId" = ur."roleId"
         JOIN users.permissions p ON p.id = rp."permissionId"
         JOIN users.users u ON u.id = ur."userId"
         WHERE p.name = 'job-applications:notify-new' AND u."deletedAt" IS NULL`,
      )) as Array<{ userId: string }>;
      return rows.map((r) => r.userId);
    } catch (err) {
      this.logger.error(`notifyUserIds failed: ${(err as any)?.message}`);
      return [];
    }
  }
}
