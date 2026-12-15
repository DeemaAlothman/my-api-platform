-- استبيانات الرضا: تصنيف الملاحظة وإجراء المتابعة.
-- إضافة فقط: أعمدة جديدة فارغة وجدول جديد. لا يُعدَّل أي استبيان موجود، وإعادة التشغيل بلا أثر.

ALTER TABLE "clinic_patients"."patient_surveys"
  ADD COLUMN IF NOT EXISTS "sentiment"          TEXT,
  ADD COLUMN IF NOT EXISTS "sentimentSource"    TEXT,
  ADD COLUMN IF NOT EXISTS "sentimentCheckedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "sentimentAttempts"  INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "sentimentRetryAt"   TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "followUpStatus"     TEXT,
  ADD COLUMN IF NOT EXISTS "followUpNote"       TEXT;

CREATE TABLE IF NOT EXISTS "clinic_patients"."survey_follow_ups" (
    "id"       TEXT NOT NULL,
    "surveyId" TEXT NOT NULL,
    "status"   TEXT NOT NULL,
    "note"     TEXT,
    "byUserId" TEXT NOT NULL,
    "at"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "survey_follow_ups_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "survey_follow_ups_surveyId_fkey" FOREIGN KEY ("surveyId")
      REFERENCES "clinic_patients"."patient_surveys"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "survey_follow_ups_surveyId_at_idx"
  ON "clinic_patients"."survey_follow_ups"("surveyId", "at");
