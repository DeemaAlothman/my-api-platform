-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "quality";

-- CreateEnum
CREATE TYPE "quality"."RoundType" AS ENUM ('MORNING', 'EVENING', 'SPECIALIZED');

-- CreateEnum
CREATE TYPE "quality"."ItemInput" AS ENUM ('ANSWER', 'EMPLOYEES');

-- CreateEnum
CREATE TYPE "quality"."AnswerValue" AS ENUM ('COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT');

-- CreateEnum
CREATE TYPE "quality"."ObservationSource" AS ENUM ('FIELD', 'FILE_AUDIT');

-- CreateEnum
CREATE TYPE "quality"."ObservationStatus" AS ENUM ('IN_FOLLOW_UP', 'CLOSED');

-- CreateEnum
CREATE TYPE "quality"."FollowUpKind" AS ENUM ('NOTE', 'CLOSED', 'REOPENED');

-- CreateEnum
CREATE TYPE "quality"."AuditDepartment" AS ENUM ('PODIATRY', 'PROSTHETICS', 'PHYSIO', 'ORTHOTICS');

-- CreateEnum
CREATE TYPE "quality"."FileAuditStatus" AS ENUM ('NOTE', 'COMPLETED', 'INCOMPLETE');

-- CreateTable
CREATE TABLE "quality"."sections" (
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 100,
    "isActive" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "sections_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "quality"."checklist_items" (
    "code" TEXT NOT NULL,
    "roundType" "quality"."RoundType" NOT NULL,
    "sectionCode" TEXT,
    "text" TEXT NOT NULL,
    "inputType" "quality"."ItemInput" NOT NULL DEFAULT 'ANSWER',
    "options" "quality"."AnswerValue"[],
    "showWhenItem" TEXT,
    "showWhenAnswers" "quality"."AnswerValue"[],
    "position" INTEGER NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "checklist_items_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "quality"."rounds" (
    "id" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "type" "quality"."RoundType" NOT NULL,
    "sectionCode" TEXT,
    "note" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rounds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quality"."round_answers" (
    "id" TEXT NOT NULL,
    "roundId" TEXT NOT NULL,
    "itemCode" TEXT NOT NULL,
    "itemText" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "answer" "quality"."AnswerValue",
    "employees" JSONB,

    CONSTRAINT "round_answers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quality"."round_attachments" (
    "id" TEXT NOT NULL,
    "roundId" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "storedName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "uploadedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "round_attachments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quality"."observations" (
    "id" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "source" "quality"."ObservationSource" NOT NULL,
    "sectionCode" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "responsibleEmployeeId" TEXT,
    "responsibleName" TEXT,
    "status" "quality"."ObservationStatus" NOT NULL DEFAULT 'IN_FOLLOW_UP',
    "closedAt" TIMESTAMP(3),
    "closedBy" TEXT,
    "closedByName" TEXT,
    "roundId" TEXT,
    "fileAuditId" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "observations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quality"."observation_follow_ups" (
    "id" TEXT NOT NULL,
    "observationId" TEXT NOT NULL,
    "kind" "quality"."FollowUpKind" NOT NULL DEFAULT 'NOTE',
    "note" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "observation_follow_ups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quality"."file_audits" (
    "id" TEXT NOT NULL,
    "department" "quality"."AuditDepartment" NOT NULL,
    "fileId" TEXT NOT NULL,
    "fileNumber" TEXT,
    "patientName" TEXT,
    "status" "quality"."FileAuditStatus" NOT NULL,
    "note" TEXT,
    "reviewedBy" TEXT NOT NULL,
    "reviewedByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "file_audits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quality"."counters" (
    "key" TEXT NOT NULL,
    "last" INTEGER NOT NULL,

    CONSTRAINT "counters_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "sections_nameAr_key" ON "quality"."sections"("nameAr");

-- CreateIndex
CREATE INDEX "checklist_items_roundType_sectionCode_idx" ON "quality"."checklist_items"("roundType", "sectionCode");

-- CreateIndex
CREATE UNIQUE INDEX "rounds_number_key" ON "quality"."rounds"("number");

-- CreateIndex
CREATE INDEX "rounds_createdAt_idx" ON "quality"."rounds"("createdAt");

-- CreateIndex
CREATE INDEX "rounds_type_idx" ON "quality"."rounds"("type");

-- CreateIndex
CREATE UNIQUE INDEX "round_answers_roundId_itemCode_key" ON "quality"."round_answers"("roundId", "itemCode");

-- CreateIndex
CREATE INDEX "round_attachments_roundId_idx" ON "quality"."round_attachments"("roundId");

-- CreateIndex
CREATE UNIQUE INDEX "observations_number_key" ON "quality"."observations"("number");

-- CreateIndex
CREATE INDEX "observations_status_idx" ON "quality"."observations"("status");

-- CreateIndex
CREATE INDEX "observations_createdAt_idx" ON "quality"."observations"("createdAt");

-- CreateIndex
CREATE INDEX "observations_roundId_idx" ON "quality"."observations"("roundId");

-- CreateIndex
CREATE INDEX "observations_fileAuditId_idx" ON "quality"."observations"("fileAuditId");

-- CreateIndex
CREATE INDEX "observation_follow_ups_observationId_createdAt_idx" ON "quality"."observation_follow_ups"("observationId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "file_audits_department_fileId_key" ON "quality"."file_audits"("department", "fileId");

-- AddForeignKey
ALTER TABLE "quality"."checklist_items" ADD CONSTRAINT "checklist_items_sectionCode_fkey" FOREIGN KEY ("sectionCode") REFERENCES "quality"."sections"("code") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quality"."rounds" ADD CONSTRAINT "rounds_sectionCode_fkey" FOREIGN KEY ("sectionCode") REFERENCES "quality"."sections"("code") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quality"."round_answers" ADD CONSTRAINT "round_answers_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "quality"."rounds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quality"."round_attachments" ADD CONSTRAINT "round_attachments_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "quality"."rounds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quality"."observations" ADD CONSTRAINT "observations_sectionCode_fkey" FOREIGN KEY ("sectionCode") REFERENCES "quality"."sections"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quality"."observations" ADD CONSTRAINT "observations_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "quality"."rounds"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quality"."observations" ADD CONSTRAINT "observations_fileAuditId_fkey" FOREIGN KEY ("fileAuditId") REFERENCES "quality"."file_audits"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quality"."observation_follow_ups" ADD CONSTRAINT "observation_follow_ups_observationId_fkey" FOREIGN KEY ("observationId") REFERENCES "quality"."observations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- البنود منقولة من فورمي الجودة، ومنطق الظهور (صباحي/مسائي/القسم/الشرط) كما هو فيهما.
-- رقم البند في الكود = رقمه في الفورم: D = اليومية، S = التخصصية.
INSERT INTO "quality"."sections" ("code", "nameAr", "position") VALUES
  ('RECEPTION', 'الاستقبال', 1),
  ('WORKSHOP', 'الورشة', 2),
  ('PHYSIO', 'العلاج الفيزيائي', 3),
  ('KITCHEN', 'المطبخ', 4),
  ('GARDEN', 'الحديقة', 5),
  ('WAREHOUSE', 'المستودع', 6),
  ('PODIATRY', 'طب الأقدام', 7),
  ('PROSTHETICS', 'الأطراف الصناعية', 8),
  ('ORTHOTICS', 'المقومات', 9),
  ('GENERAL', 'عام', 10);

INSERT INTO "quality"."checklist_items"
  ("code", "roundType", "sectionCode", "text", "inputType", "options", "showWhenItem", "showWhenAnswers", "position") VALUES
  ('D02', 'MORNING', NULL, 'نظافة وترتيب الممرات الرئيسية وصالات الانتظار', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 2),
  ('D03', 'MORNING', NULL, 'التزام الموظفين باللباس الرسمي والبطاقة التعريفية', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 3),
  ('D04', 'MORNING', NULL, 'الاشخاص غير الملتزمين', 'EMPLOYEES', ARRAY[]::"quality"."AnswerValue"[], 'D03', ARRAY['NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], 4),
  ('D05', 'MORNING', NULL, 'توفر الكمامات والقفازات في غرف المعاينات', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 5),
  ('D06', 'MORNING', NULL, 'توفر المناديل الورقية في اماكنها المخصصة', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 6),
  ('D08', 'MORNING', NULL, 'لا توجد مخاطر ظاهرة (اسلاك، انسكابات، مواد خطرة)', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 8),
  ('D09', 'MORNING', NULL, 'عدم وجود مخلفات او نفايات اليوم السابق', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 9),
  ('D10', 'MORNING', NULL, 'نظافة وخلو الارضيات من معوقات الحركة او الانزلاق', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 10),
  ('D11', 'MORNING', NULL, 'عمل اجهزة التكييف والاضاءة والتهوية بالشكل المطلوب', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 11),
  ('D12', 'MORNING', NULL, 'صندوق الاسعافات الاولية متاح وجاهز للاستخدام', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 12),
  ('D07', 'EVENING', NULL, 'اعادة جميع الادوات والمعدات الى اماكنها المخصصة', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 7),
  ('D13', 'EVENING', NULL, 'التأكد من اخلاء الممرات وغرف المعاينات من أي مخلفات او مواد غير مستخدمة', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 13),
  ('D14', 'EVENING', NULL, 'التأكد من اطفاء الاجهزة التي يجب ايقافها بعد انتهاء العمل', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 14),
  ('D15', 'EVENING', NULL, 'التأكد من التخلص من النفايات الطبية والعادية بالطريقة الصحيحة', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 15),
  ('S03', 'SPECIALIZED', 'RECEPTION', 'التعامل الاحترافي مع الاتصالات الهاتفية واستفسارات المراجعين', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 3),
  ('S06', 'SPECIALIZED', 'RECEPTION', 'سلامة مقاعد الانتظار وخلوها من التكسير او العيوب', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 6),
  ('S07', 'SPECIALIZED', 'RECEPTION', 'نظافة وترتيب مكتب الاستقبال وخلوه من المأكولات والمشروبات والاوراق الزائدة', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 7),
  ('S08', 'SPECIALIZED', 'RECEPTION', 'بشاشة موظفي الاستقبال والالتزام ببرتوكول الترحيب المعتمد بالمركز', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 8),
  ('S09', 'SPECIALIZED', 'RECEPTION', 'سرعة انهاء اجراءات تسجيل المرضى وتوجيههم للاقسام دون تأخير', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 9),
  ('S04', 'SPECIALIZED', 'PHYSIO', 'تعقيم اسرة العلاج الفيزيائي وتغيير الاغطية', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 4),
  ('S05', 'SPECIALIZED', 'PHYSIO', 'نظافة وجاهزية اجهزة العلاج الكهربائي والحراري والموجات', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 5),
  ('S10', 'SPECIALIZED', 'PHYSIO', 'ترتيب ادوات التأهيل (الكرات، الاثقال، الحبال) في اماكنها المخصصة', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 10),
  ('S11', 'SPECIALIZED', 'PHYSIO', 'توفر معقمات الايدي والمحارم الورقية عند كل محطة علاجية', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 11),
  ('S12', 'SPECIALIZED', 'PHYSIO', 'التأكد من خلو ارضية غرفة العلاج من الكابلات الممتدة والجل او السوائل المنسكبة واي عوائق قد تشكل خطرا على المرضى او العاملين', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 12),
  ('S02', 'SPECIALIZED', 'GARDEN', 'نظافة المداخل الخارجية، الارصفة، الشلال وخلوها من النفايات او الاتربة المتراكمة', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 2),
  ('S13', 'SPECIALIZED', 'GARDEN', 'ري النباتات والمحافظة على المظهر الجمالي العام للحديقة', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 13),
  ('S14', 'SPECIALIZED', 'GARDEN', 'خلو الممرات الخارجية من اي عوائق قد تعطل حركة الكراسي المتحركة', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 14),
  ('S15', 'SPECIALIZED', 'PODIATRY', 'ارتداء القفازات اثناء التعامل مع المرضى', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 15),
  ('S16', 'SPECIALIZED', 'PODIATRY', 'ترتيب الضبانات والادوات والمعدات داخل اماكنها المخصصة', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 16),
  ('S17', 'SPECIALIZED', 'PODIATRY', 'اطفاء فرن تشكيل الضبانات والاجهزة بعد الانتهاء من الاستخدام', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 17),
  ('S18', 'SPECIALIZED', 'PODIATRY', 'التأكد من خلو منطقة الفرن من اي مواد قابلة للاشتعال', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 18),
  ('S19', 'SPECIALIZED', 'PODIATRY', 'تعقيم الادوات وجهاز الـ foot balance بشكل دوري', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 19),
  ('S20', 'SPECIALIZED', 'WAREHOUSE', 'ترتيب المواد على الرفوف بآلية واضحة مع وجود بطاقات تعريفية لكل صنف', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 20),
  ('S21', 'SPECIALIZED', 'WAREHOUSE', 'مراقبة تواريخ انتهاء الصلاحية للمواد الطبية', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 21),
  ('S22', 'SPECIALIZED', 'WAREHOUSE', 'فحص التزام الاقسام برفع طلبات الشراء قبل يوم ٢٣ من الشهر', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 22),
  ('S23', 'SPECIALIZED', 'WAREHOUSE', 'ضبط درجة حرارة ورطوبة المستودع بما يتناسب مع شروط تخزين المواد الطبية', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 23),
  ('S24', 'SPECIALIZED', 'WAREHOUSE', 'توفر مطفأة حريق عند مدخل المستودع وخلو الممرات من تكدس الكراتين', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 24),
  ('S25', 'SPECIALIZED', 'WORKSHOP', 'خلو ارضيات الورشة من مخلفات التصنيع والجبس وتراكم الاتربة', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 25),
  ('S26', 'SPECIALIZED', 'WORKSHOP', 'نظافة طاولات العمل واعادة الادوات لاماكنها المخصصة', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 26),
  ('S27', 'SPECIALIZED', 'WORKSHOP', 'التزام جميع الفنيين بارتداء معدات الوقاية الشخصية الكاملة (PPE)', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 27),
  ('S28', 'SPECIALIZED', 'WORKSHOP', 'تخزين المواد الكيميائية والراتنجات والمواد القابلة للاشتعال بامان', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 28),
  ('S29', 'SPECIALIZED', 'WORKSHOP', 'كفاءة نظام شفط الغبار والتهوية المركزية داخل الورشة', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 29),
  ('S30', 'SPECIALIZED', 'WORKSHOP', 'الالتزام بارتداء القفازات اثناء العمل في غرفة الجبص', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 30),
  ('S31', 'SPECIALIZED', 'WORKSHOP', 'سلامة حواجز الماكينات وجاهزية ازرار الطوارئ', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 31),
  ('S32', 'SPECIALIZED', 'KITCHEN', 'نظافة وتعقيم اسطح اعداد الطعام، الاواني والسكاكين وفصلها حسب الصنف', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 32),
  ('S33', 'SPECIALIZED', 'KITCHEN', 'مراقبة درجات حرارة الثلاجات والمجمدات يوميا', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 33),
  ('S34', 'SPECIALIZED', 'KITCHEN', 'تخزين المواد الغذائية فوق ارفف مرتفعة عن الارض', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 34),
  ('S35', 'SPECIALIZED', 'KITCHEN', 'التخلص الفوري والامن من بقايا الاطعمة', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 35),
  ('S36', 'SPECIALIZED', 'KITCHEN', 'الالتزام بالنظافة الشخصية لجميع عاملي المطبخ', 'ANSWER', ARRAY['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT']::"quality"."AnswerValue"[], NULL, ARRAY[]::"quality"."AnswerValue"[], 36);
