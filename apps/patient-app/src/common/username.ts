// مطابقة اسم المستخدم بتسامح — لا يُعدَّل الاسم المخزَّن، تُوحَّد صيغتُه عند المقارنة فقط.
//
// الأسماء التلقائية تُبنى من اسم المريض بملفه، وكثير منها فيه مسافتان بين الاسم
// والكنية أو مسافة بالأطراف (18 من 24 حساباً تلقائياً حتى 6 كانون الأول 2026)،
// ولوحة مفاتيح الجوال تكتب مسافة واحدة، وقد تبدّل «ي» بـ«ى» أو تُدخل محارف اتجاه
// غير مرئية. فكانت المطابقة الحرفية تفشل دائماً.
//
// خطوات التوحيد (بالترتيب نفسه في TS وفي SQL):
//   1. حذف محارف الاتجاه/العرض الصفري غير المرئية، والتطويل، والتشكيل
//   2. توحيد الحروف المتقاربة: ى→ي، ة→ه، أ/إ/آ→ا، ؤ→و، ئ→ي
//   3. أي تتابع مسافات (ومنها المسافة غير المنكسرة) ← مسافة واحدة، وقصّ الأطراف
//   4. أحرف صغيرة (للأسماء اللاتينية)

// المحذوف: محارف الاتجاه والعرض الصفري + التطويل + التشكيل العربي
const STRIP_CHARS =
  '​‌‍‎‏‪‫‬‭‮⁦⁧⁨⁩﻿' +
  'ـ' +
  'ًٌٍَُِّْ';
const FROM_CHARS = 'ىةأإآؤئ';
const TO_CHARS = 'يهاااوي';

export function normalizeUsername(input: string): string {
  let s = (input ?? '').replace(new RegExp(`[${STRIP_CHARS}]`, 'g'), '');
  s = s.replace(/[ىةأإآؤئ]/g, (c) => TO_CHARS[FROM_CHARS.indexOf(c)]);
  s = s.replace(/[\s ]+/g, ' ').trim();
  return s.toLowerCase();
}

/**
 * تعبير SQL يوحّد عمود username بالخطوات نفسها. المعاملات تُمرَّر بالترتيب:
 * [STRIP_PATTERN, FROM_CHARS, TO_CHARS] ابتداءً من رقم المعامل `first`.
 */
export function normalizedUsernameSql(column: string, first: number): string {
  return `lower(btrim(regexp_replace(translate(regexp_replace(${column}, $${first}, '', 'g'), $${first + 1}, $${first + 2}), '[[:space:] ]+', ' ', 'g')))`;
}

export const NORMALIZE_SQL_PARAMS = [`[${STRIP_CHARS}]`, FROM_CHARS, TO_CHARS];

/** الحسابات غير المحذوفة التي يطابق اسمُها الموحَّد الاسمَ المُدخَل الموحَّد */
export async function findAccountsByUsername(
  prisma: { $queryRawUnsafe: <T>(sql: string, ...values: any[]) => Promise<T> },
  username: string,
): Promise<Array<{ id: string; erpPatientId: string; username: string; passwordHash: string; status: string }>> {
  const target = normalizeUsername(username);
  if (!target) return [];
  return prisma.$queryRawUnsafe(
    `SELECT id, "erpPatientId", username, "passwordHash", status::text AS status
     FROM patient_app.patient_accounts
     WHERE "deletedAt" IS NULL AND ${normalizedUsernameSql('username', 2)} = $1`,
    target, ...NORMALIZE_SQL_PARAMS,
  );
}
