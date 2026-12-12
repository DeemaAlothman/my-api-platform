-- مرفقات فواتير الشراء — جدولٌ جديدٌ بالكامل.
-- ولا سطر من جدولٍ قائمٍ يُقرأ ولا يُكتَب ولا يُفحَص هنا.

CREATE TABLE IF NOT EXISTS "warehouse"."purchase_invoice_attachments" (
    "id"                TEXT NOT NULL,
    "purchaseInvoiceId" TEXT NOT NULL,
    "filePath"          TEXT NOT NULL,
    "fileName"          TEXT NOT NULL,
    "fileSize"          INTEGER NOT NULL,
    "mimeType"          TEXT NOT NULL,
    "uploadedByUserId"  TEXT NOT NULL,
    "uploadedAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "purchase_invoice_attachments_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "purchase_invoice_attachments_purchaseInvoiceId_idx"
    ON "warehouse"."purchase_invoice_attachments" ("purchaseInvoiceId");

-- المفتاحُ الأجنبيُّ يُضاف مرةً واحدةً فقط — وإعادةُ التشغيل لا تَفشل.
DO $$
BEGIN
    ALTER TABLE "warehouse"."purchase_invoice_attachments"
        ADD CONSTRAINT "purchase_invoice_attachments_purchaseInvoiceId_fkey"
        FOREIGN KEY ("purchaseInvoiceId")
        REFERENCES "warehouse"."purchase_invoices"("id")
        ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;
