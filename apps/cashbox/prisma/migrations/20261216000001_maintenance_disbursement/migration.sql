-- ربطُ أمر الصرف بطلب الصيانة الذي صُرف لأجله.
--
-- إضافةٌ محضة: عمودٌ nullable بلا DEFAULT، فلا يُعاد كتابةُ الجدول ولا يتغيّر صفٌّ
-- قائم، والحركاتُ السابقةُ كلُّها تبقى بلا رابط. ويُعاد تشغيلُه بلا أثر.
ALTER TABLE "cashbox"."cash_transactions"
  ADD COLUMN IF NOT EXISTS "maintenanceRequestId" TEXT;

-- أمرُ صرفٍ قائمٌ واحدٌ لكل طلب: نقرتان متزامنتان لا تَسحبان المبلغَ مرتين. والمرفوضُ
-- والملغيُّ خارجَ القيد، فيُعاد الصرفُ بعدهما بأمرٍ جديد ويبقى القديمُ مكتوباً.
CREATE UNIQUE INDEX IF NOT EXISTS "cash_transactions_maintenance_open_key"
  ON "cashbox"."cash_transactions" ("maintenanceRequestId")
  WHERE "maintenanceRequestId" IS NOT NULL AND status IN ('COMPLETED', 'PENDING_CEO_APPROVAL');
