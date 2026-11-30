import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/** كلُّ هذا العددِ من الإنذارات يُسجَّل حدثٌ في إضبارة الموظف. */
const WARNINGS_PER_RECORD = 3;

@Injectable()
export class WarningsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * تسجيلُ إنذار.
   *
   * ثم — إن بلغ عددُ الإنذارات الفعّالة مضاعَفاً للثلاثة — يُسجَّل حدثٌ في إضبارة
   * الموظف يَذكر الإنذاراتِ الثلاثةَ التي سبَّبته بأعيانها، فيبقى القرارُ
   * مراجَعاً بعد سنة لا رقماً مجرَّداً.
   *
   * ولا عدّادَ يُخزَّن ولا يُصفَّر: العددُ يُحسَب من الصفوف الفعّالة في كلِّ مرة.
   * فإلغاءُ إنذارٍ أُصدِر خطأً يُصحِّح العدَّ من تلقائه، ولا يَترك عدّاداً
   * يُخالِف ما في الجدول.
   */
  async issue(dto: {
    employeeId: string; reason: string;
    source?: string; relatedDate?: string;
  }, issuedBy?: string) {
    const employee = await this.prisma.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT id FROM users.employees WHERE id = $1 AND "deletedAt" IS NULL LIMIT 1`,
      dto.employeeId,
    );
    if (!employee[0]) throw new NotFoundException('الموظف غير موجود');

    const reason = (dto.reason ?? '').trim();
    if (!reason) throw new BadRequestException('سبب الإنذار مطلوب');

    const warning = await this.prisma.employeeWarning.create({
      data: {
        employeeId:  dto.employeeId,
        reason,
        source:      dto.source ?? 'MANUAL',
        relatedDate: dto.relatedDate ? new Date(dto.relatedDate) : null,
        issuedBy:    issuedBy ?? null,
      },
    });

    const milestone = await this.recordMilestoneIfDue(dto.employeeId, issuedBy);
    return { ...warning, milestoneRecorded: milestone };
  }

  /** إنذاراتُ الموظف — الفعّالةُ والملغاةُ معاً، والعددُ الفعّال. */
  async listForEmployee(employeeId: string) {
    const items = await this.prisma.employeeWarning.findMany({
      where: { employeeId },
      orderBy: { createdAt: 'desc' },
    });
    const activeCount = items.filter((w) => w.status === 'ACTIVE').length;
    return {
      items,
      activeCount,
      // كم إنذاراً يَفصله عن الحدث التالي في الإضبارة
      untilNextRecord: (WARNINGS_PER_RECORD - (activeCount % WARNINGS_PER_RECORD)) % WARNINGS_PER_RECORD,
    };
  }

  /** الإلغاءُ لا يَحذف: الصفُّ يبقى بحاله ويَخرج من العدّ، فيبقى الأثرُ مقروءاً. */
  async cancel(id: string, reason: string, cancelledBy?: string) {
    const existing = await this.prisma.employeeWarning.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('الإنذار غير موجود');
    if (existing.status === 'CANCELLED') throw new BadRequestException('الإنذار ملغى مسبقاً');

    return this.prisma.employeeWarning.update({
      where: { id },
      data: {
        status: 'CANCELLED',
        cancelledBy: cancelledBy ?? null,
        cancelledAt: new Date(),
        cancelReason: (reason ?? '').trim() || null,
      },
    });
  }

  /**
   * يُسجَّل الحدثُ في الإضبارة متى صار العددُ الفعّال مضاعَفاً للثلاثة بالضبط.
   *
   * وفشلُه لا يُبطِل الإنذار: الإنذارُ محفوظٌ والعددُ يُحسَب منه، فيَنزل الحدثُ
   * عند الإصدار التالي. ابتلاعُ الفشلِ هنا أهونُ من رفضِ إنذارٍ قرَّرته الموارد
   * البشرية لأن سطراً ثانوياً تعذَّر.
   */
  private async recordMilestoneIfDue(employeeId: string, performedBy?: string): Promise<boolean> {
    try {
      const active = await this.prisma.employeeWarning.findMany({
        where: { employeeId, status: 'ACTIVE' },
        orderBy: { createdAt: 'asc' },
        select: { id: true, reason: true, createdAt: true },
      });
      if (active.length === 0 || active.length % WARNINGS_PER_RECORD !== 0) return false;

      const group = active.slice(-WARNINGS_PER_RECORD);
      await this.prisma.$executeRawUnsafe(
        `INSERT INTO users.employee_history_events
           (id, "employeeId", "eventType", "toValue", note, "effectiveDate", "performedBy", "createdAt")
         VALUES (gen_random_uuid(), $1, 'WARNINGS_THRESHOLD', $2::jsonb, $3, NOW(), $4, NOW())`,
        employeeId,
        JSON.stringify({
          totalActiveWarnings: active.length,
          warnings: group.map((w) => ({ id: w.id, reason: w.reason, at: w.createdAt })),
        }),
        `بلغ الموظف ${active.length} إنذارات`,
        performedBy ?? null,
      );
      return true;
    } catch {
      return false;
    }
  }
}
