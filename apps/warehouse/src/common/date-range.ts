import { BadRequestException } from '@nestjs/common';

/**
 * فلترةُ المدى الزمنيّ لقوائم المستودع — طرفاه محسوبان بتوقيت الشركة.
 *
 * الأعمدةُ كلُّها `timestamp` تُخزَّن بـUTC، والحاويةُ تعمل بـUTC، والعملُ يجري
 * بتوقيت دمشق. فلو فلترنا بالتاريخ كما هو لانزاحت الحدودُ ثلاثَ ساعات: طلبٌ
 * قُدِّم الساعةَ الواحدةَ ليلاً بدمشق مكتوبٌ بالقاعدة في اليوم السابق.
 *
 * والإزاحةُ تُقرأ من المنطقة الزمنية لحظةَ ذلك التاريخ عبر `Intl`، لا من رقمٍ
 * مكتوبٍ بالكود، فلا ينزح الحسابُ لو أُقرَّ توقيتٌ صيفيٌّ يوماً.
 */
const COMPANY_TZ = process.env.COMPANY_TZ || 'Asia/Damascus';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** إزاحةُ المنطقة الزمنية بالملّي ثانية عند لحظةٍ بعينها (موجبةٌ شرقَ غرينتش). */
function tzOffsetMs(at: Date, tz: string): number {
  // التنسيق لا يُخرج الملّي ثانية، فلو قارنّا ناتجَه بلحظةٍ فيها كسرُ ثانية
  // لنقصت الإزاحة بقدر ذلك الكسر، فينزاح طرفُ المدى إلى اليوم التالي.
  // وإزاحاتُ المناطق دقائقُ كاملة، فالحساب على ثوانٍ صحيحةٍ دقيقٌ تماماً.
  const atWholeSeconds = at.getTime() - at.getUTCMilliseconds();
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(atWholeSeconds));
  } catch (e) {
    // لا نَبتلعها صامتين: منطقةٌ زمنيةٌ مجهولةٌ تعني فلترةً منزاحةً ثلاثَ ساعات.
    throw new Error(`UNSUPPORTED_TIMEZONE: ${tz} — ${(e as Error).message}`);
  }
  const num = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(
    num('year'), num('month') - 1, num('day'),
    num('hour'), num('minute'), num('second'),
  );
  return asUtc - atWholeSeconds;
}

/** يُحوِّل وقتَ حائطٍ محلّياً إلى اللحظة الزمنية المقابلة بـUTC. */
function zonedWallTimeToUtc(
  y: number, m: number, d: number,
  h: number, mi: number, s: number, ms: number,
  tz: string,
): Date {
  const naive = Date.UTC(y, m - 1, d, h, mi, s, ms);
  const firstPass = naive - tzOffsetMs(new Date(naive), tz);
  // تمريرةٌ ثانيةٌ تُصحِّح الحدَّ لو وقع على تبديلِ إزاحة.
  const secondPass = naive - tzOffsetMs(new Date(firstPass), tz);
  return new Date(secondPass);
}

function parseDateOnly(value: string, field: string): [number, number, number] {
  if (!DATE_ONLY.test(value)) {
    throw new BadRequestException({
      code: 'INVALID_DATE_FORMAT',
      message: `${field} لازم يكون بصيغة yyyy-MM-dd`,
    });
  }
  const [y, m, d] = value.split('-').map(Number);
  // فحصُ وجودِ اليومِ فعلاً: 2026-02-30 تُطابِق النمطَ وما بتوجد.
  const probe = new Date(Date.UTC(y, m - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) {
    throw new BadRequestException({
      code: 'INVALID_DATE_FORMAT',
      message: `${field} تاريخٌ غيرُ موجود`,
    });
  }
  return [y, m, d];
}

/**
 * يَبني شرطَ Prisma لمدىً مُغلَقِ الطرفين بتوقيت الشركة، أو `undefined` إن لم
 * يُرسَل أيُّ طرف — فيَبقى الاستعلامُ كما كان تماماً.
 */
export function buildDateRangeFilter(
  dateFrom?: string,
  dateTo?: string,
): { gte?: Date; lte?: Date } | undefined {
  const from = dateFrom?.trim();
  const to = dateTo?.trim();
  if (!from && !to) return undefined;

  const range: { gte?: Date; lte?: Date } = {};
  if (from) {
    const [y, m, d] = parseDateOnly(from, 'dateFrom');
    range.gte = zonedWallTimeToUtc(y, m, d, 0, 0, 0, 0, COMPANY_TZ);
  }
  if (to) {
    const [y, m, d] = parseDateOnly(to, 'dateTo');
    range.lte = zonedWallTimeToUtc(y, m, d, 23, 59, 59, 999, COMPANY_TZ);
  }
  if (range.gte && range.lte && range.gte > range.lte) {
    throw new BadRequestException({
      code: 'INVALID_DATE_RANGE',
      message: 'dateFrom لازم يكون قبل dateTo أو بنفس اليوم',
    });
  }
  return range;
}
