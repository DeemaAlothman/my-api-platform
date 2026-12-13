/**
 * حدودُ الشهر بتوقيت الشركة لا بتوقيت الحاوية.
 *
 * الحاويةُ تعمل بـUTC والعملُ يجري بدمشق، فـ`new Date(y, m, 1)` يُعطي منتصفَ
 * ليلِ غرينتش، وهو الثالثةُ فجراً بدمشق. فكلُّ ما يقع في أوّل ثلاث ساعاتٍ من
 * أوّل يومٍ في الشهر كان يُحسَب على الشهر السابق.
 *
 * والإزاحةُ تُقرأ من المنطقة الزمنية عند ذلك التاريخ عبر `Intl`، لا من رقمٍ
 * مكتوبٍ بالكود، فلا ينزح الحسابُ لو أُقرَّ توقيتٌ صيفيٌّ يوماً.
 */
const COMPANY_TZ = process.env.COMPANY_TZ || 'Asia/Damascus';

/** إزاحةُ المنطقة الزمنية بالملّي ثانية عند لحظةٍ بعينها (موجبةٌ شرقَ غرينتش). */
function tzOffsetMs(at: Date, tz: string): number {
  // التنسيقُ لا يُخرج الملّي ثانية، فنَحسب على ثوانٍ صحيحةٍ كيلا تَنقص الإزاحةُ كسراً.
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
    // لا تُبتلَع صامتةً: منطقةٌ مجهولةٌ تعني حدوداً منزاحةً ثلاثَ ساعات.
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
function zonedWallTimeToUtc(y: number, m: number, d: number, tz: string): Date {
  const naive = Date.UTC(y, m - 1, d, 0, 0, 0, 0);
  const firstPass = naive - tzOffsetMs(new Date(naive), tz);
  // تمريرةٌ ثانيةٌ تُصحِّح الحدَّ لو وقع على تبديلِ إزاحة.
  return new Date(naive - tzOffsetMs(new Date(firstPass), tz));
}

/** السنةُ والشهرُ (1-12) الجاريان بتوقيت الشركة. */
export function currentYearMonthInCompanyTz(now = new Date()): { year: number; month: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: COMPANY_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const num = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { year: num('year'), month: num('month') };
}

/**
 * بدايةُ الشهر بتوقيت الشركة، بإزاحةٍ بعددٍ من الأشهر عن الشهر الجاري.
 * `monthOffset = 0` الشهرُ الجاري، `-1` السابق، `1` التالي.
 */
export function companyMonthStart(monthOffset = 0, now = new Date()): Date {
  const { year, month } = currentYearMonthInCompanyTz(now);
  // `Date.UTC` يَستوعب شهراً صفراً أو ثالثَ عشر فيَنقل السنةَ وحدَه.
  const shifted = new Date(Date.UTC(year, month - 1 + monthOffset, 1));
  return zonedWallTimeToUtc(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, 1, COMPANY_TZ);
}
