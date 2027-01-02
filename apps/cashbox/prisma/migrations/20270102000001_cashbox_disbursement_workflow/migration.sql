-- إضافة حقول الاطلاع والتعديل وإثبات الاستلام. تظل الحركات القديمة على مسارها
-- الحالي بقيم افتراضية، ولا يُعاد حساب الأرصدة أو تحديث أي حركة.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TYPE "cashbox"."CashApproverRole" ADD VALUE IF NOT EXISTS 'RECIPIENT';
ALTER TYPE "cashbox"."CashApproverRole" ADD VALUE IF NOT EXISTS 'REVISION';

ALTER TABLE "cashbox"."cash_transactions"
  ADD COLUMN IF NOT EXISTS "targetEmployeeIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "needsCeoReview" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS "ceoSeenAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "ceoSeenByUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "recipientWorkflow" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS "revisionNote" TEXT;

ALTER TABLE "cashbox"."cash_approval_steps"
  ADD COLUMN IF NOT EXISTS "assigneeUserId" TEXT;

CREATE TABLE IF NOT EXISTS "cashbox"."cash_disbursement_revisions" (
  "id" TEXT NOT NULL,
  "transactionId" TEXT NOT NULL,
  "oldAmount" DECIMAL(18,4) NOT NULL,
  "newAmount" DECIMAL(18,4) NOT NULL,
  "oldReason" TEXT,
  "newReason" TEXT NOT NULL,
  "oldTargetEmployeeIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "newTargetEmployeeIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "oldCustomerId" TEXT,
  "newCustomerId" TEXT,
  "revisedByUserId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "cash_disbursement_revisions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "cash_disbursement_revisions_transactionId_fkey"
    FOREIGN KEY ("transactionId") REFERENCES "cashbox"."cash_transactions"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "cash_disbursement_revisions_transactionId_createdAt_idx"
  ON "cashbox"."cash_disbursement_revisions" ("transactionId", "createdAt");

COMMIT;
