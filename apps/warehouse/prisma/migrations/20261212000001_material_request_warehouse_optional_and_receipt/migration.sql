-- طلبُ المواد بلا مستودع، وتأكيدُ الاستلام من صاحب الطلب.
--
-- ثلاثُ عملياتٍ كلُّها وصفيةٌ أو إضافية، ولا واحدةٌ منها تُعيد كتابةَ الجدول
-- ولا تَقرأ صفوفَه ولا تُغيِّر قيمةً قائمة:
--
--   1) `DROP NOT NULL` — تخفيفُ قيدٍ لا تشديدُه، فلا صفَّ يُفحَص ولا يُرفَض.
--      والطلباتُ القائمةُ كلُّها تحتفظ بمستودعها كما هو.
--   2) `ADD VALUE` على النوع — إضافةُ قيمةٍ لا حذفُ ولا إعادةُ ترتيب، وما
--      كُتِب بالقيم القديمة يبقى صالحاً.
--   3) `ADD COLUMN` فارغٌ مسموحٌ بلا DEFAULT — سطرٌ في الكتالوج فحسب.
--
-- ولا `UPDATE` ولا `DELETE` ولا `DROP` في الملف كلِّه، ويُعاد تشغيلُه بلا أثر.

-- 1) المستودع اختياريٌّ عند الطلب — يُحدِّده أمينُ المستودع عند الاعتماد
ALTER TABLE "warehouse"."material_requests"
  ALTER COLUMN "warehouseId" DROP NOT NULL;

-- 2) حالةُ «استُلم» — آخرُ المسار بعد الصرف
-- (IF NOT EXISTS متاحٌ في PostgreSQL 12 فصاعداً، ويجعل إعادةَ التشغيل بلا أثر)
ALTER TYPE "warehouse"."MaterialRequestStatus" ADD VALUE IF NOT EXISTS 'RECEIVED';

-- 3) لحظةُ إقرارِ صاحبِ الطلب بالاستلام
ALTER TABLE "warehouse"."material_requests"
  ADD COLUMN IF NOT EXISTS "receivedAt" TIMESTAMP(3);
