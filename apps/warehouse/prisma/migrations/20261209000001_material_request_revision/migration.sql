-- تصحيحُ أمينِ المستودع لطلب المواد قبل اعتماده.
--
-- إضافةٌ محضة: خمسةُ أعمدةٍ **كلُّها nullable وبلا DEFAULT**، فلا تُعاد كتابةُ
-- الجدول ولا تُقرَأ صفوفُه — الأمرُ تغييرُ وصفٍ لحظيٌّ في الكتالوج مهما بلغ حجمُ
-- الجدول.
--
-- ولا عمودٌ قائمٌ يُعدَّل، ولا صفٌّ يُحدَّث، ولا قيدٌ يُضاف على بياناتٍ موجودة،
-- ولا مفتاحٌ أجنبيٌّ جديد.
--
-- والطلباتُ القائمةُ كلُّها تصير: `editedAt` فارغ، `originalItemId` فارغ،
-- `addedByUserId` فارغ — أي «لم يُمَسّ»، وهو الحقّ فيها.
--
-- ويُعاد تشغيلُه بلا أثر (IF NOT EXISTS).

ALTER TABLE "warehouse"."material_requests"
  ADD COLUMN IF NOT EXISTS "editedByUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "editedAt"       TIMESTAMP(3);

ALTER TABLE "warehouse"."material_request_items"
  ADD COLUMN IF NOT EXISTS "originalItemId"   TEXT,
  ADD COLUMN IF NOT EXISTS "originalItemName" TEXT,
  ADD COLUMN IF NOT EXISTS "addedByUserId"    TEXT;
