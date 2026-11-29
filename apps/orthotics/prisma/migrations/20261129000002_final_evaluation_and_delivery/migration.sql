-- التقييمُ النهائي والتسليمُ النهائي لاستقبالات المقومات.
--
-- جدولان جديدان فقط. لا يُمَسّ جدولٌ قائمٌ ولا عمود، ولا تُحذَف بيانةٌ ولا تُعدَّل:
-- إضافةٌ محضة، ويُعاد تشغيلُها بلا أثرٍ بفضل `IF NOT EXISTS`.
--
-- وعليهما تتوقّف مرحلتا `FINAL_REVIEW` و`DELIVERED`، وكانتا معرَّفتين وخاملتين.

CREATE TABLE IF NOT EXISTS "clinic_orthotics"."orthotics_final_evaluations" (
    "id"                      TEXT NOT NULL,
    "receptionId"             TEXT NOT NULL,

    "physioOpinion"           TEXT,
    "physioOpinionBy"         TEXT,
    "physioOpinionAt"         TIMESTAMP(3),

    "departmentHeadOpinion"   TEXT,
    "departmentHeadOpinionBy" TEXT,
    "departmentHeadOpinionAt" TIMESTAMP(3),

    "prosthetistOpinion"      TEXT,
    "prosthetistOpinionBy"    TEXT,
    "prosthetistOpinionAt"    TIMESTAMP(3),

    "expertOpinion"           TEXT,
    "expertOpinionBy"         TEXT,
    "expertOpinionAt"         TIMESTAMP(3),

    -- ثلاثيةٌ عمداً: NULL تعني «لم يُحسَم»، وهي غير FALSE
    "readyForDelivery"        BOOLEAN,
    "needsFollowUp"           BOOLEAN,
    "patientFileComplete"     BOOLEAN,

    "followUpPlan"            TEXT,
    "medicalDirectorNotes"    TEXT,
    "managerNotes"            TEXT,

    "createdBy"               TEXT,
    "updatedBy"               TEXT,
    "createdAt"               TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"               TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "orthotics_final_evaluations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "orthotics_final_evaluations_receptionId_key"
  ON "clinic_orthotics"."orthotics_final_evaluations"("receptionId");

CREATE TABLE IF NOT EXISTS "clinic_orthotics"."orthotics_final_deliveries" (
    "id"             TEXT NOT NULL,
    "receptionId"    TEXT NOT NULL,
    "exitDate"       DATE,
    "deliveredCount" INTEGER,
    "technicianId"   TEXT,
    "createdBy"      TEXT,
    "updatedBy"      TEXT,
    "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "orthotics_final_deliveries_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "orthotics_final_deliveries_receptionId_key"
  ON "clinic_orthotics"."orthotics_final_deliveries"("receptionId");

-- المفاتيحُ الأجنبية تُضاف بكتلةٍ شرطية: `ADD CONSTRAINT` لا يقبل IF NOT EXISTS،
-- فتكرارُ التشغيل بغيرها يَفشل.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orthotics_final_evaluations_receptionId_fkey') THEN
    ALTER TABLE "clinic_orthotics"."orthotics_final_evaluations"
      ADD CONSTRAINT "orthotics_final_evaluations_receptionId_fkey"
      FOREIGN KEY ("receptionId") REFERENCES "clinic_orthotics"."orthotics_receptions"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orthotics_final_deliveries_receptionId_fkey') THEN
    ALTER TABLE "clinic_orthotics"."orthotics_final_deliveries"
      ADD CONSTRAINT "orthotics_final_deliveries_receptionId_fkey"
      FOREIGN KEY ("receptionId") REFERENCES "clinic_orthotics"."orthotics_receptions"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;
