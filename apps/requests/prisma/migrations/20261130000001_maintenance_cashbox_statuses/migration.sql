-- حالاتُ مسار الصيانة بعد الموافقات: الصرفُ ثم الاستلامُ ثم التنفيذُ ثم الإقفال.
--
-- في ملفٍ وحدَه عمداً: بوستجريس لا يسمح باستعمال قيمةِ enum جديدةٍ في المعاملة
-- التي أضافتها، وبريزما تُشغِّل كلَّ ملفِ ترحيلٍ في معاملةٍ واحدة.
--
-- إضافةُ قيمٍ إلى تعدادٍ قائم: لا تُحذَف قيمةٌ ولا تُعدَّل، ولا يُمَسّ طلبٌ واحد.
-- والطلباتُ الجاريةُ تبقى على حالاتها، و`ASSIGNED` تبقى كما هي لِما هو فيها الآن.
SET search_path TO requests;

ALTER TYPE "RequestStatus" ADD VALUE IF NOT EXISTS 'PENDING_CASHBOX';
ALTER TYPE "RequestStatus" ADD VALUE IF NOT EXISTS 'PENDING_RECEIPT';
ALTER TYPE "RequestStatus" ADD VALUE IF NOT EXISTS 'IN_PROGRESS';
ALTER TYPE "RequestStatus" ADD VALUE IF NOT EXISTS 'COMPLETED';
