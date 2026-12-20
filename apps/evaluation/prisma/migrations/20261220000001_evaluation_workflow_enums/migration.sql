-- قيم جديدة فقط، ولا تُحذف ولا تُعاد تسمية أي قيمة قديمة.
-- في ترحيل مستقل لأن Postgres لا يسمح باستعمال القيمة في المعاملة التي أضافتها.
ALTER TYPE "evaluation"."EvaluationStatus" ADD VALUE IF NOT EXISTS 'MANAGER_EVALUATION';
ALTER TYPE "evaluation"."EvaluationStatus" ADD VALUE IF NOT EXISTS 'PEER_EVALUATION';
ALTER TYPE "evaluation"."EvaluationStatus" ADD VALUE IF NOT EXISTS 'HR_REVIEW';
ALTER TYPE "evaluation"."EvaluationStatus" ADD VALUE IF NOT EXISTS 'GM_APPROVAL';
ALTER TYPE "evaluation"."CriteriaCategory" ADD VALUE IF NOT EXISTS 'GOALS';
