-- تدقيق الملفات صار حسب المواعيد ولكل الأقسام، فتُضاف الإدارة الطبية (المعاينات العظمية).
-- إضافة محضة: قيمة enum وقسم بقائمة الأقسام.

ALTER TYPE "quality"."AuditDepartment" ADD VALUE IF NOT EXISTS 'MEDICAL';

INSERT INTO "quality"."sections" ("code", "nameAr", "position") VALUES ('MEDICAL', 'الإدارة الطبية', 50)
ON CONFLICT DO NOTHING;
