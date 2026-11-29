-- تفصيلُ القوة العضلية لكلِّ مجموعةٍ على كلِّ جانب، على نمطِ `muscleToneDetails`
-- و`sensationDetails`.
--
-- عمودٌ واحدٌ جديدٌ يَقبل NULL. لا يُحذَف شيءٌ ولا يُعدَّل: الحقولُ الأربعةُ
-- القديمة (`thighMuscleStrength` وأخواتُها) تبقى كما هي للقراءة في الاستقبالات
-- السابقة، وإن لم تَعد الواجهةُ تُرسلها.
--
-- و`IF NOT EXISTS` تجعله قابلاً لإعادة التشغيل بلا أثر.
ALTER TABLE "clinic_orthotics"."orthotics_receptions"
  ADD COLUMN IF NOT EXISTS "muscleStrengthDetails" JSONB;
