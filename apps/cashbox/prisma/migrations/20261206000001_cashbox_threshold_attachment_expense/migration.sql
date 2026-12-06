-- ثلاثةُ أعمدةٍ جديدةٍ على الصندوق: حدُّ موافقة المدير التنفيذي لكلِّ عملة،
-- ومرفقٌ اختياريٌّ على الحركة، ووجهةُ «مصروف عام» لأمر الصرف.
--
-- كلُّها إضافةٌ محضة: لا يُحذَف عمودٌ ولا صفّ، ولا يتغيّر صفٌّ قائم. والحدُّ يبدأ
-- NULL فلا يتبدّل سلوكُ الصرف حتى تُحدِّده الإدارةُ من الواجهة، و`isGeneralExpense`
-- يبدأ `false` وهو وصفٌ صادقٌ لكلِّ حركةٍ سابقة. ويُعاد تشغيلُها بلا أثر.

ALTER TABLE "cashbox"."currencies"
  ADD COLUMN IF NOT EXISTS "ceoApprovalThreshold" DECIMAL(18,4);

ALTER TABLE "cashbox"."cash_transactions"
  ADD COLUMN IF NOT EXISTS "attachmentUrl" TEXT;

ALTER TABLE "cashbox"."cash_transactions"
  ADD COLUMN IF NOT EXISTS "isGeneralExpense" BOOLEAN NOT NULL DEFAULT false;
