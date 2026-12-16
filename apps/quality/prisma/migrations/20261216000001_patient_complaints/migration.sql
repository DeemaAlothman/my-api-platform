-- سجل شكاوى المرضى: جدولان جديدان فقط، ولا مساس بأي جدول قائم.

CREATE TYPE "quality"."ComplaintStatus" AS ENUM ('NEW', 'RESOLVED', 'REFERRED', 'JUSTIFIED', 'SUMMONED', 'CLOSED');

CREATE TYPE "quality"."ComplaintEventKind" AS ENUM ('CREATED', 'CONTACTED', 'REFERRED', 'JUSTIFIED', 'SUMMONED', 'APPOINTMENT', 'RETURNED', 'QUALITY_NOTE', 'CLOSED');

CREATE TABLE "quality"."complaints" (
    "id" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "complaintDate" DATE NOT NULL,
    "source" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "patientId" TEXT,
    "patientNumber" TEXT,
    "patientName" TEXT NOT NULL,
    "patientPhone" TEXT NOT NULL,
    "departmentId" TEXT,
    "departmentName" TEXT,
    "employeeId" TEXT,
    "employeeName" TEXT,
    "status" "quality"."ComplaintStatus" NOT NULL DEFAULT 'NEW',
    "referredAt" TIMESTAMP(3),
    "summonedAt" TIMESTAMP(3),
    "appointmentAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "closedBy" TEXT,
    "closedByName" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "complaints_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "quality"."complaint_events" (
    "id" TEXT NOT NULL,
    "complaintId" TEXT NOT NULL,
    "kind" "quality"."ComplaintEventKind" NOT NULL,
    "note" TEXT,
    "target" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "complaint_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "complaints_number_key" ON "quality"."complaints"("number");
CREATE INDEX "complaints_status_idx" ON "quality"."complaints"("status");
CREATE INDEX "complaints_createdAt_idx" ON "quality"."complaints"("createdAt");
CREATE INDEX "complaints_departmentId_idx" ON "quality"."complaints"("departmentId");
CREATE INDEX "complaints_employeeId_idx" ON "quality"."complaints"("employeeId");
CREATE INDEX "complaints_createdBy_idx" ON "quality"."complaints"("createdBy");
CREATE INDEX "complaint_events_complaintId_createdAt_idx" ON "quality"."complaint_events"("complaintId", "createdAt");

ALTER TABLE "quality"."complaint_events" ADD CONSTRAINT "complaint_events_complaintId_fkey" FOREIGN KEY ("complaintId") REFERENCES "quality"."complaints"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
