-- استبيانات: قسم المقومات + سجل إشعارات «استبيان رضا مطلوب».
-- إضافة فقط: قيمة جديدة لقائمة الأقسام وجدول جديد. لا يُعدَّل أي استبيان موجود.

ALTER TYPE "clinic_patients"."SurveyDepartment" ADD VALUE IF NOT EXISTS 'ORTHOTICS';

CREATE TABLE IF NOT EXISTS "clinic_patients"."survey_reminders" (
    "id" TEXT NOT NULL,
    "audience" TEXT NOT NULL DEFAULT 'CENTER_SUPERVISOR',
    "department" TEXT NOT NULL,
    "refId" TEXT NOT NULL,
    "patientId" TEXT,
    "eventAt" TIMESTAMP(3),
    "silent" BOOLEAN NOT NULL DEFAULT false,
    "notifiedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "survey_reminders_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "survey_reminders_audience_department_refId_key"
  ON "clinic_patients"."survey_reminders"("audience", "department", "refId");
