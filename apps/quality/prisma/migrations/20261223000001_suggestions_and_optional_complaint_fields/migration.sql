-- 1) حقلا الشكوى صارا اختياريين: إسقاط NOT NULL فقط، ولا مساس بأي قيمة قائمة.
ALTER TABLE "quality"."complaints" ALTER COLUMN "source" DROP NOT NULL;
ALTER TABLE "quality"."complaints" ALTER COLUMN "description" DROP NOT NULL;

-- 2) المقترحات: نوع وجدول جديدان فقط.
CREATE TYPE "quality"."SuggestionStatus" AS ENUM ('UNDER_STUDY', 'IMPLEMENTED');

CREATE TABLE "quality"."suggestions" (
    "id" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "employeeId" TEXT,
    "employeeName" TEXT,
    "createdBy" TEXT NOT NULL,
    "problem" TEXT NOT NULL,
    "proposal" TEXT NOT NULL,
    "qualityNote" TEXT,
    "status" "quality"."SuggestionStatus" NOT NULL DEFAULT 'UNDER_STUDY',
    "reviewedBy" TEXT,
    "reviewedByName" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "suggestions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "suggestions_number_key" ON "quality"."suggestions"("number");
CREATE INDEX "suggestions_status_idx" ON "quality"."suggestions"("status");
CREATE INDEX "suggestions_createdAt_idx" ON "quality"."suggestions"("createdAt");
CREATE INDEX "suggestions_createdBy_idx" ON "quality"."suggestions"("createdBy");
