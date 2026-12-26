import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/**
 * غيابٌ بلا تبريرٍ ولا إجازة ⇒ إنذار.
 *
 * تعمل آخرَ يومٍ من الشهر، بعد أن يكون الموظفُ قد استنفد مهلتَه في التبرير أو
 * تقديم الإجازة. وكلُّ يومِ غيابٍ إنذارٌ على حدة، كما طُلِب.
 *
 * ولا تُعيد إصدارَ إنذارٍ أُصدِر: قبل كلِّ إصدارٍ يُسأل جدولُ الإنذارات عن اليوم
 * نفسِه، فتشغيلُها مرّتين لا يُضاعِف شيئاً — وهو ما يجعلها آمنةً للتشغيل اليدوي
 * ولإعادة التشغيل بعد انقطاع.
 */
@Injectable()
export class AbsenceWarningsService implements OnModuleInit {
  private readonly logger = new Logger(AbsenceWarningsService.name);

  constructor(private readonly prisma: PrismaService) {}

  onModuleInit() {
    this.scheduleNext();
  }

  /** تُفحَص الساعةَ 21:00 بتوقيت دمشق (18:00 UTC) كلَّ يوم، وتعمل في آخر يومٍ منه. */
  private scheduleNext() {
    const now = new Date();
    const next = new Date(now);
    next.setUTCHours(18, 0, 0, 0);
    if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);

    setTimeout(async () => {
      try {
        const d = new Date();
        const tomorrow = new Date(d);
        tomorrow.setUTCDate(d.getUTCDate() + 1);
        // آخرُ يومٍ في الشهر: غدٌ في شهرٍ آخر
        if (tomorrow.getUTCMonth() !== d.getUTCMonth()) {
          await this.run(d.getUTCFullYear(), d.getUTCMonth() + 1);
        }
      } catch (err: any) {
        this.logger.error(`AbsenceWarnings failed: ${err?.message}`);
      }
      this.scheduleNext();
    }, next.getTime() - now.getTime());
  }

  /**
   * أيامُ الغياب غيرِ المبرَّرة في شهرٍ بعينه ⇒ إنذار لكلٍّ منها.
   *
   * يُستثنى: ما له تبريرٌ قائمٌ أو مقبول (المرفوضُ لا يُعفي)، وما يقع في مدى
   * إجازةٍ معتمدة، وما أُصدِر له إنذارٌ من قبل.
   */
  async run(year: number, month: number): Promise<{ issued: number; skipped: number }> {
    const from = `${year}-${String(month).padStart(2, '0')}-01`;
    const to = new Date(Date.UTC(year, month, 0)).toISOString().split('T')[0];

    const rows = await this.prisma.$queryRawUnsafe<Array<{ employeeId: string; date: Date }>>(
      `SELECT ar."employeeId", ar.date
       FROM attendance.attendance_records ar
       WHERE ar.date >= $1::date AND ar.date <= $2::date
         AND ar.status = 'ABSENT'
         -- تبريرٌ قائمٌ أو مقبول يُعفي؛ والمرفوضُ لا يُعفي
         AND NOT EXISTS (
           SELECT 1 FROM attendance.attendance_justifications j
           JOIN attendance.attendance_alerts aa ON aa.id = j."alertId"
           WHERE (j."attendanceRecordId" = ar.id
                  -- تنبيه الغياب يُنشأ بلا رقم سجل، فتبريره لا يحمله: يُطابَق بالتاريخ
                  OR (j."attendanceRecordId" IS NULL AND j."employeeId" = ar."employeeId"
                      AND aa.date = ar.date AND aa."alertType" IN ('ABSENT', 'ANOMALY_NO_STAMP')))
             AND j.status NOT IN ('HR_REJECTED', 'MANAGER_REJECTED', 'AUTO_REJECTED')
         )
         -- إجازةٌ معتمدةٌ تشمل اليوم تُعفي
         AND NOT EXISTS (
           SELECT 1 FROM leaves.leave_requests lr
           WHERE lr."employeeId" = ar."employeeId"
             AND lr.status = 'APPROVED' AND lr."deletedAt" IS NULL
             AND ar.date BETWEEN lr."startDate"::date AND lr."endDate"::date
         )
         -- ولا يُعاد إصدارُ إنذارٍ صدر لليوم نفسِه
         AND NOT EXISTS (
           SELECT 1 FROM users.employee_warnings w
           WHERE w."employeeId" = ar."employeeId"
             AND w."relatedDate" = ar.date
             AND w.source = 'ABSENCE' AND w.status = 'ACTIVE'
         )
       ORDER BY ar."employeeId", ar.date`,
      from, to,
    ).catch((err: any) => {
      this.logger.error(`AbsenceWarnings query failed: ${err?.message}`);
      return [] as Array<{ employeeId: string; date: Date }>;
    });

    let issued = 0;
    let skipped = 0;
    const url = process.env.USERS_SERVICE_URL || 'http://users:4002';

    for (const r of rows) {
      const dateStr = r.date.toISOString().split('T')[0];
      try {
        // عبر خدمة users حتى يبقى منطقُ «كلِّ ثلاثةٍ حدثٌ في الإضبارة» في موضعٍ واحد
        const res = await fetch(`${url}/api/v1/employee-warnings/internal/issue`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-internal-token': process.env.INTERNAL_SERVICE_TOKEN || '',
          },
          body: JSON.stringify({
            employeeId: r.employeeId,
            reason: `غياب بلا تبرير ولا إجازة بتاريخ ${dateStr}`,
            source: 'ABSENCE',
            relatedDate: dateStr,
          }),
        });
        if (res.ok) issued++; else skipped++;
      } catch (err: any) {
        skipped++;
        this.logger.error(`issue absence warning failed (${r.employeeId} ${dateStr}): ${err?.message}`);
      }
    }

    this.logger.log(`AbsenceWarnings ${year}-${month}: issued ${issued}, skipped ${skipped}`);
    return { issued, skipped };
  }
}
