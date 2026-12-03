-- القطع غير المعرّفة — إضافة فقط: نوع وجدول جديدان. لا يلمس أي جدول موجود.

-- CreateEnum
CREATE TYPE "warehouse"."UnidentifiedPartStatus" AS ENUM ('PENDING', 'LINKED', 'CREATED', 'REJECTED', 'CANCELLED');

-- CreateTable
CREATE TABLE "warehouse"."unidentified_parts" (
    "id" TEXT NOT NULL,
    "department" TEXT NOT NULL,
    "componentId" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "patientId" TEXT,
    "partCode" TEXT NOT NULL,
    "partName" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "note" TEXT,
    "supplier" TEXT,
    "requestedByUserId" TEXT NOT NULL,
    "status" "warehouse"."UnidentifiedPartStatus" NOT NULL DEFAULT 'PENDING',
    "rejectReason" TEXT,
    "warehouseItemId" TEXT,
    "materialRequestId" TEXT,
    "resolvedByUserId" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "legacyInventoryRequestId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "unidentified_parts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "unidentified_parts_status_idx" ON "warehouse"."unidentified_parts"("status");

-- CreateIndex
CREATE INDEX "unidentified_parts_caseId_idx" ON "warehouse"."unidentified_parts"("caseId");

-- CreateIndex
CREATE UNIQUE INDEX "unidentified_parts_department_componentId_key" ON "warehouse"."unidentified_parts"("department", "componentId");

