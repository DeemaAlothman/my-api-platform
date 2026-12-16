-- نوع التمرين: عمود اختياري جديد فقط. يُعاد تشغيله بلا أثر (الخدمة بلا ترحيل تلقائي).
DO $$ BEGIN
  CREATE TYPE "patient_app"."ExerciseType" AS ENUM ('ACTIVE', 'ACTIVE_ASSISTED', 'ACTIVE_RESISTED', 'PASSIVE', 'ISOMETRIC', 'ISOTONIC');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "patient_app"."exercises" ADD COLUMN IF NOT EXISTS "exerciseType" "patient_app"."ExerciseType";
