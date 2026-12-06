-- مسارُ الموافقة على أمر الصرف: أربعُ خطواتٍ على التوالي.
--
-- إضافةٌ محضة: ثلاثةُ أنواعٍ جديدة، وجدولٌ جديد، وخمسةُ أعمدةٍ nullable على
-- `cash_transactions`. لا عمودٌ قائمٌ يُعدَّل، ولا صفٌّ يُحدَّث، ولا قيدٌ يُضاف على
-- بياناتٍ موجودة. والأعمدةُ كلُّها بلا DEFAULT وبلا NOT NULL فلا تُعاد كتابةُ
-- الجدول ولا تُقرَأ صفوفُه: الأمرُ تغييرُ وصفٍ لحظيٌّ في الكتالوج.
--
-- وما سبق هذا الترحيلَ من أوامرِ صرفٍ يبقى كما هو: `approvalKind` و
-- `currentStepOrder` فارغان، فلا مسارَ مفتوحٌ عليه، ولا تتبدَّل حالتُه ولا رصيدُه.
--
-- ويُعاد تشغيلُه بلا أثر: الأنواعُ بـEXCEPTION على التكرار، والجدولُ والأعمدةُ
-- بـIF NOT EXISTS.

-- ── الأنواع ───────────────────────────────────────────────────────────────
-- CREATE TYPE لا يَقبل IF NOT EXISTS، فيُلتقَط خطأُ التكرار ويُهمَل.

DO $$ BEGIN
  CREATE TYPE "cashbox"."CashApproverRole" AS ENUM ('FINANCE_OFFICER', 'CEO', 'REQUESTER', 'ACCOUNTANT');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "cashbox"."CashApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "cashbox"."CashApprovalKind" AS ENUM ('DISBURSEMENT', 'CANCELLATION');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ── أعمدةُ المسار على الحركة ──────────────────────────────────────────────

ALTER TABLE "cashbox"."cash_transactions"
  ADD COLUMN IF NOT EXISTS "approvalKind"            "cashbox"."CashApprovalKind",
  ADD COLUMN IF NOT EXISTS "approvalAttempt"         INTEGER,
  ADD COLUMN IF NOT EXISTS "currentStepOrder"        INTEGER,
  ADD COLUMN IF NOT EXISTS "cancelReason"            TEXT,
  ADD COLUMN IF NOT EXISTS "cancelRequestedByUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "cancelRequestedAt"       TIMESTAMP(3);

-- ── جدولُ الخطوات ─────────────────────────────────────────────────────────
--
-- onDelete: Cascade — خطوةٌ بلا أمرِها لا معنى لها. والأوامرُ لا تُحذَف في
-- النظام (الحركةُ غيرُ قابلةٍ للتعديل أصلاً)، فهو احتياطٌ لا سلوكٌ متوقَّع.

CREATE TABLE IF NOT EXISTS "cashbox"."cash_approval_steps" (
  "id"            TEXT NOT NULL,
  "transactionId" TEXT NOT NULL,
  "kind"          "cashbox"."CashApprovalKind" NOT NULL,
  "attempt"       INTEGER NOT NULL DEFAULT 1,
  "stepOrder"     INTEGER NOT NULL,
  "approverRole"  "cashbox"."CashApproverRole" NOT NULL,
  "status"        "cashbox"."CashApprovalStatus" NOT NULL DEFAULT 'PENDING',
  "reviewedBy"    TEXT,
  "reviewedAt"    TIMESTAMP(3),
  "notes"         TEXT,
  "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "cash_approval_steps_pkey" PRIMARY KEY ("id")
);

-- خطوةٌ واحدةٌ لكل (أمرٍ، مسارٍ، محاولةٍ، ترتيب): طلبانِ متزامنانِ لفتحِ المسار
-- لا يُنشِئان خطوتين بنفس الرتبة فيُوقَّع عليها مرتين. والمحاولةُ في المفتاح
-- لتُفتَح محاولةٌ ثانيةٌ بعد رفضٍ بلا أن يُحذَف سطرٌ أو يُعاد كتابتُه.
CREATE UNIQUE INDEX IF NOT EXISTS "cash_approval_steps_transactionId_kind_attempt_stepOrder_key"
  ON "cashbox"."cash_approval_steps" ("transactionId", "kind", "attempt", "stepOrder");

CREATE INDEX IF NOT EXISTS "cash_approval_steps_transactionId_idx"
  ON "cashbox"."cash_approval_steps" ("transactionId");

-- المفتاحُ الأجنبيُّ يُضاف إن لم يكن — وإضافتُه على جدولٍ فارغٍ لا تَفحص صفوفاً.
DO $$ BEGIN
  ALTER TABLE "cashbox"."cash_approval_steps"
    ADD CONSTRAINT "cash_approval_steps_transactionId_fkey"
    FOREIGN KEY ("transactionId") REFERENCES "cashbox"."cash_transactions"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
