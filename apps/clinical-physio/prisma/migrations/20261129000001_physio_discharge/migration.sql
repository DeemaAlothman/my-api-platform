-- تخريجُ مريض العلاج الفيزيائي: مَن خرَّجه ومتى.
--
-- عمودان جديدان يَقبلان NULL. لا يُحذَف شيءٌ ولا يُعدَّل، وكلُّ صفٍّ قائمٍ يأخذ
-- NULL بلا أن يُمَسّ. و`DISCHARGED` موجودةٌ في تعداد الحالات من قبلُ، فلا تُمَسّ
-- بنيةُ التعداد.
--
-- و`IF NOT EXISTS` تجعله قابلاً لإعادة التشغيل بلا أثر.
ALTER TABLE "clinic_physio"."physio_cases"
  ADD COLUMN IF NOT EXISTS "dischargedBy" TEXT,
  ADD COLUMN IF NOT EXISTS "dischargedAt" TIMESTAMP(3);
