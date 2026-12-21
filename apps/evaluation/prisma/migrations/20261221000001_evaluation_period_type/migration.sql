-- نوع الفترة: التقييم الكامل أو الدوري (المدير المباشر فقط). الفترات الموجودة كلها كاملة.
CREATE TYPE "evaluation"."EvaluationPeriodType" AS ENUM ('FULL_360', 'MANAGER_ONLY');
ALTER TABLE "evaluation"."EvaluationPeriod"
  ADD COLUMN "type" "evaluation"."EvaluationPeriodType" NOT NULL DEFAULT 'FULL_360';
