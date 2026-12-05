import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { BaileysClientService } from './baileys-client.service';

interface PendingNotification {
  id: string;
  userId: string;
  titleAr: string | null;
  messageAr: string | null;
}

@Injectable()
export class NotificationWatcherCron {
  private readonly logger = new Logger(NotificationWatcherCron.name);

  // نقطة بداية ثابتة لحظة إقلاع الخدمة — أي إشعار قديم اتسجّل قبلها (كل الأرشيف التاريخي)
  // ما بينبعت إطلاقاً، حتى ما تنطلق دفعة ضخمة من الرسائل فجأة أول ما نربط الرقم (خطر حظر
  // حقيقي). أول مرة نشتغل بعد الربط، بيبلّش الإرسال بس من هالنقطة وطالع
  private readonly startedAt = new Date();

  /**
   * أقلُّ فاصلٍ بين رسالةٍ وأخرى. الرسائلُ تُرسَل واحدةً واحدةً في طابور، لا دفعةً
   * واحدة: دفعةٌ متلاحقةٌ من عشرات الرسائل تُعرِّض الرقمَ للحظر.
   */
  private readonly minGapMs =
    Math.max(0, Number(process.env.WHATSAPP_MIN_GAP_SECONDS ?? 60)) * 1000;

  /**
   * لحظةُ آخرِ محاولةِ إرسال. تُقرَأ من السجل مرةً واحدةً عند أول دورةٍ بعد الإقلاع،
   * فلا تنطلق دفعةٌ متسارعةٌ لمجرَّد إعادةِ تشغيل الخدمة — وإلا ضاع الفاصلُ كلَّما
   * أُعيد تشغيلها.
   */
  private lastAttemptAt: number | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly baileys: BaileysClientService,
  ) {}

  // كل 20 ثانية — يفحص أي إشعار جديد بجدول users.notifications (من أي خدمة بالنظام) لسا
  // ما انبعت عبر واتساب، وبيبعته لمين عنده رقم هاتف مسجَّل. قراءة من users.notifications
  // بس (صفر تعديل عليه)، وكتابة بجدول whatsapp.whatsapp_logs الجديد فقط
  @Cron('*/20 * * * * *')
  async pollAndSend() {
    const status = this.baileys.getStatus();
    if (!status.connected) return; // ما في اتصال واتساب فعّال — نحاول بالدورة الجاية

    // أولُ دورةٍ بعد الإقلاع: نستعيد لحظةَ آخرِ إرسالٍ من السجل بدل أن نبدأ من الصفر
    if (this.lastAttemptAt === null) {
      const rows = await this.prisma
        .$queryRawUnsafe<Array<{ last: Date | null }>>(
          `SELECT MAX("sentAt") AS last FROM whatsapp.whatsapp_logs WHERE status = 'SENT'`,
        )
        .catch(() => [] as Array<{ last: Date | null }>);
      this.lastAttemptAt = rows[0]?.last ? new Date(rows[0].last).getTime() : 0;
    }

    let pending: PendingNotification[];
    try {
      pending = await this.prisma.$queryRawUnsafe<PendingNotification[]>(
        `SELECT n.id, n."userId", n."titleAr", n."messageAr"
         FROM users.notifications n
         WHERE n."createdAt" >= $1
           AND NOT EXISTS (
             SELECT 1 FROM whatsapp.whatsapp_logs wl WHERE wl."notificationId" = n.id
           )
         ORDER BY n."createdAt" ASC
         LIMIT 50`,
        this.startedAt,
      );
    } catch (err) {
      this.logger.error(`fetch pending notifications failed: ${(err as any)?.message}`);
      return;
    }
    if (!pending.length) return;

    const userIds = [...new Set(pending.map((p) => p.userId))];
    const employees = await this.prisma.$queryRawUnsafe<Array<{ userId: string; phone: string | null }>>(
      `SELECT "userId", phone FROM users.employees WHERE "userId" = ANY($1::text[]) AND "deletedAt" IS NULL`,
      userIds,
    );
    const phoneMap = new Map(employees.map((e) => [e.userId, e.phone]));

    for (const n of pending) {
      // انقطع الاتصال أثناء الدفعة: نتوقف بلا تسجيل، فتُعاد المحاولة بالدورة التالية.
      // تسجيل الفشل هنا كان يستهلك الإشعار نهائياً (شرط NOT EXISTS يمنع إعادة
      // المحاولة)، فضاعت 109 إشعارات لمجرد انقطاع مؤقت.
      if (!this.baileys.getStatus().connected) {
        this.logger.warn('WhatsApp disconnected mid-batch — remaining notifications retry next cycle');
        break;
      }

      const phone = phoneMap.get(n.userId);

      // من لا رقمَ له لا رسالةَ له: يُسجَّل ويُمَرّ عليه فوراً، فلا يَستهلك الفاصلَ
      // ولا يؤخِّر مَن بعده دقيقةً بلا سبب.
      if (!phone) {
        await this.prisma.whatsAppLog
          .create({
            data: { notificationId: n.id, userId: n.userId, phone: null, status: 'SKIPPED_NO_PHONE' },
          })
          .catch(() => {
            /* سباق نادر — الصف الفريد موجود أصلاً */
          });
        continue;
      }

      // رسالةٌ فعلية: واحدةٌ في كلِّ دورة، ولا تُرسَل قبل انقضاء الفاصل منذ سابقتها.
      // وما بقي من الدفعة يبقى بلا سجل، فتلتقطه الدورةُ التالية بدوره.
      if (Date.now() - (this.lastAttemptAt ?? 0) < this.minGapMs) break;

      try {
        // يُحتسب الفاصلُ من لحظةِ المحاولة لا من نجاحها: المحاولةُ الفاشلة نداءٌ
        // وصل واتساب أيضاً، فتُباعَد عمّا بعدها كما تُباعَد الناجحة.
        this.lastAttemptAt = Date.now();

        const text = [n.titleAr, n.messageAr].filter(Boolean).join('\n');
        await this.baileys.sendText(phone, text);
        await this.prisma.whatsAppLog.create({
          data: { notificationId: n.id, userId: n.userId, phone, status: 'SENT', sentAt: new Date() },
        });
      } catch (err) {
        // نفس المبدأ: خطأ اتصال عابر لا يُستهلك به الإشعار — يُترك بلا سجل ليُعاد
        // إرساله، بعكس الفشل الحقيقي (رقم غير صالح أو غير مسجَّل) الذي يُسجَّل.
        const msg = (err as any)?.message ?? '';
        if (!this.baileys.getStatus().connected || /Connection Closed|غير متصل/.test(msg)) {
          this.logger.warn(`transient send failure, will retry: ${msg}`);
          break;
        }
        await this.prisma.whatsAppLog
          .create({
            data: {
              notificationId: n.id,
              userId: n.userId,
              phone: phone ?? null,
              status: 'FAILED',
              errorMessage: (err as any)?.message ?? 'unknown error',
            },
          })
          .catch(() => {
            /* سباق نادر (دورتين بنفس الوقت) — تجاهل، الصف الفريد موجود أصلاً */
          });
      }

      // رسالةٌ واحدةٌ في كلِّ دورة. والباقي ينتظر دورَه — وهو عينُ المقصود:
      // طابورٌ متباعِد، لا دفعةٌ متلاحقة.
      break;
    }
  }
}
