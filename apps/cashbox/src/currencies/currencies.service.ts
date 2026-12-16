import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

// لا عمودَ للرمز بالجدول، فيُشتقّ من الكود. وعملةٌ خارج القائمة رمزُها null.
const CURRENCY_SYMBOLS: Record<string, string> = {
  USD: '$',
  EUR: '€',
  SYP: 'ل.س',
  SYD: 'ل.س', // كودُ الليرة السورية كما هو مسجَّلٌ في الصندوق
  TRY: '₺',
};

@Injectable()
export class CurrenciesService {
  constructor(private readonly prisma: PrismaService) {}

  listCurrencies() {
    return this.prisma.currency.findMany({ orderBy: { code: 'asc' } });
  }

  /** قائمةٌ لأيِّ مستخدمٍ مسجَّل: الحقولُ تُنتقى بالاسم، فعمودٌ يُضاف لاحقاً لا يتسرَّب. */
  async listCurrencyOptions() {
    const rows = await this.prisma.currency.findMany({
      select: { id: true, code: true, name: true },
      orderBy: { code: 'asc' },
    });
    return rows.map((c) => ({
      id: c.id,
      code: c.code,
      name: c.name,
      symbol: CURRENCY_SYMBOLS[c.code.trim().toUpperCase()] ?? null,
    }));
  }

  async createCurrency(code: string, name: string) {
    const existing = await this.prisma.currency.findUnique({ where: { code } });
    if (existing) throw new BadRequestException({ code: 'DUPLICATE_CODE', message: 'يوجد عملة بنفس الكود مسبقاً' });
    return this.prisma.currency.create({ data: { code, name } });
  }

  /**
   * تعديلُ حدِّ موافقة المدير التنفيذي لعملةٍ بعينها. `null` يرفع الحدَّ.
   *
   * ويُسجَّل التغييرُ في سجل التدقيق بقيمتَيه: مَن غيَّر، ومن كم إلى كم. فحدٌّ
   * يَرتفع أو يَنخفض يُبدِّل ما يمرّ بلا موافقةٍ وما يقف — وهو سؤالٌ يُسأل بعد
   * شهرٍ ولا جوابَ له إن لم يُكتَب حينه.
   */
  async setCeoApprovalThreshold(
    id: string,
    threshold: number | null,
    userId: string,
  ) {
    const current = await this.prisma.currency.findUnique({ where: { id } });
    if (!current) {
      throw new NotFoundException({ code: 'CURRENCY_NOT_FOUND', message: 'العملة غير موجودة' });
    }
    if (threshold !== null && threshold < 0) {
      throw new BadRequestException({
        code: 'INVALID_THRESHOLD',
        message: 'الحد لا يكون سالباً — أرسل رقماً موجباً أو null لرفع الحد',
      });
    }

    const before = current.ceoApprovalThreshold === null ? null : Number(current.ceoApprovalThreshold);

    const updated = await this.prisma.currency.update({
      where: { id },
      data: { ceoApprovalThreshold: threshold },
    });

    await this.prisma.$executeRawUnsafe(
      `INSERT INTO public.audit_logs
         ("userId", username, action, resource, "resourceId", method, path, metadata, "targetName", "createdAt")
       VALUES ($1, NULL, 'CASHBOX_CEO_THRESHOLD_CHANGED', 'cashbox', $2, 'PATCH', $3, $4::jsonb, $5, NOW())`,
      userId,
      id,
      `/api/v1/cashbox/currencies/${id}`,
      JSON.stringify({ currencyCode: current.code, before, after: threshold }),
      current.code,
    ).catch(() => {
      /* سجلُّ التدقيق لا يُبطِل التعديل، والفشلُ فيه نادرٌ ومحدود */
    });

    return updated;
  }
}
