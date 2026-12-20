-- مسار التقييم بخمس مراحل: أعمدة وجداول جديدة، ولا حذف لأي بيانات.

ALTER TABLE "evaluation"."EvaluationPeriod" ADD COLUMN "categoryWeights" JSONB;

ALTER TABLE "evaluation"."EvaluationForm"
  ADD COLUMN "totalPeerScore"        DOUBLE PRECISION,
  ADD COLUMN "hrScore"               INTEGER,
  ADD COLUMN "peerDeadline"          TIMESTAMP(3),
  ADD COLUMN "peerClosedAt"          TIMESTAMP(3),
  ADD COLUMN "peerOverdueNotifiedAt" TIMESTAMP(3);

ALTER TABLE "evaluation"."PeerEvaluation" ADD COLUMN "score" INTEGER;
ALTER TABLE "evaluation"."PeerEvaluation" ALTER COLUMN "rating" DROP NOT NULL;

-- التقدير القديم يبقى في عموده، والعلامة تُشتق منه
UPDATE "evaluation"."PeerEvaluation" SET "score" = CASE "rating"::text
  WHEN 'EXCELLENT' THEN 10
  WHEN 'VERY_GOOD' THEN 8
  WHEN 'GOOD' THEN 6
  WHEN 'SATISFACTORY' THEN 4
  WHEN 'NEEDS_IMPROVEMENT' THEN 2
END
WHERE "score" IS NULL;

CREATE TABLE "evaluation"."EvaluationPeriodSnapshot" (
  "periodId"        TEXT NOT NULL,
  "categoryWeights" JSONB NOT NULL,
  "criteria"        JSONB NOT NULL,
  "finalWeights"    JSONB NOT NULL,
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EvaluationPeriodSnapshot_pkey" PRIMARY KEY ("periodId"),
  CONSTRAINT "EvaluationPeriodSnapshot_periodId_fkey" FOREIGN KEY ("periodId")
    REFERENCES "evaluation"."EvaluationPeriod"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "evaluation"."EvaluationPeerAssignment" (
  "id"        TEXT NOT NULL,
  "formId"    TEXT NOT NULL,
  "userId"    TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EvaluationPeerAssignment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "EvaluationPeerAssignment_formId_fkey" FOREIGN KEY ("formId")
    REFERENCES "evaluation"."EvaluationForm"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "EvaluationPeerAssignment_formId_userId_key" ON "evaluation"."EvaluationPeerAssignment"("formId", "userId");
CREATE INDEX "EvaluationPeerAssignment_userId_idx" ON "evaluation"."EvaluationPeerAssignment"("userId");

CREATE TABLE "evaluation"."EvaluationSettings" (
  "id"            INTEGER NOT NULL DEFAULT 1,
  "peerStageDays" INTEGER NOT NULL DEFAULT 7,
  "updatedAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EvaluationSettings_pkey" PRIMARY KEY ("id")
);
INSERT INTO "evaluation"."EvaluationSettings" ("id") VALUES (1);

-- «تحقيق الأهداف» وحده: الأهداف معلّقة ولا تدخل في الحساب
UPDATE "evaluation"."EvaluationCriteria" SET "category" = 'GOALS'
WHERE "code" = 'ACH_001' AND "category"::text = 'ACHIEVEMENT';
