-- المرحلة ٣ — التنفيذ. يُشغَّل كمعاملة واحدة (psql -1): ينجح كله أو لا يتغيّر شيء.
-- قابل لإعادة التشغيل بلا أثر: كل خطوة تلمس ما لم يُعالَج بعد فقط.
-- لا يحذف ولا يعدّل أي سطر بالمخزون الطبي (clinic_inventory) — يبقى أرشيفاً كما هو.
-- الكتابة الوحيدة على قطع الأطراف: "warehouseItemId" حين يكون فارغاً. inventoryItemId يبقى.

-- أ) ربط القطع القديمة (طلبها غير معلّق) بصنف المستودع ذي الكود المطابق تماماً
WITH cand AS (
  SELECT c.id, c."partCode", c."inventoryItemId", w.id AS wid
  FROM clinic_prosthetics.prosthesis_components c
  JOIN clinic_prosthetics.prosthetics_cases pc ON pc.id = c."caseId" AND pc."deletedAt" IS NULL
  JOIN clinic_inventory.inventory_items i ON i.id = c."inventoryItemId"
  JOIN warehouse.items w ON w."partCode" = c."partCode" AND w."isActive" = true AND w."deletedAt" IS NULL
  WHERE c."warehouseItemId" IS NULL AND (i.status IS NULL OR i.status::text <> 'PENDING')
), upd AS (
  UPDATE clinic_prosthetics.prosthesis_components c
     SET "warehouseItemId" = cand.wid
    FROM cand
   WHERE c.id = cand.id AND c."warehouseItemId" IS NULL
  RETURNING c.id, cand."partCode", cand.wid, cand."inventoryItemId"
)
INSERT INTO public.audit_logs ("userId", username, action, resource, "resourceId", method, path, ip, metadata, "createdAt")
SELECT NULL, NULL, 'PROSTHETICS_COMPONENT_LINKED_TO_WAREHOUSE', 'prosthesis_components', upd.id, 'SYSTEM',
       '/scripts/inventory-retirement/phase3-apply.sql', NULL,
       jsonb_build_object('partCode', upd."partCode", 'warehouseItemId', upd.wid,
                          'inventoryItemId', upd."inventoryItemId", 'trigger', 'INVENTORY_RETIREMENT_PHASE3'),
       NOW()
FROM upd;

-- ب) الطلبات المعلّقة ← «قطع غير معرّفة» PENDING عند أمين المستودع (بتاريخ الطلب الأصلي)
WITH src AS (
  SELECT i.id AS req_id, i."requestedByUserId", i."createdAt" AS requested_at,
         c.id AS comp_id, c."caseId", pc."patientId", c."partCode", c."partName", c.reason, c.supplier, c."addedBy"
  FROM clinic_inventory.inventory_items i
  JOIN clinic_prosthetics.prosthesis_components c ON c."inventoryItemId" = i.id
  JOIN clinic_prosthetics.prosthetics_cases pc ON pc.id = c."caseId" AND pc."deletedAt" IS NULL
  WHERE i.status::text = 'PENDING' AND c."warehouseItemId" IS NULL
), ins AS (
  INSERT INTO warehouse.unidentified_parts
    (id, department, "componentId", "caseId", "patientId", "partCode", "partName", quantity, note, supplier,
     "requestedByUserId", status, "legacyInventoryRequestId", "createdAt", "updatedAt")
  SELECT gen_random_uuid()::text, 'PROSTHETICS', comp_id, "caseId", "patientId", "partCode", "partName", 1, reason, supplier,
         COALESCE("requestedByUserId", "addedBy"), 'PENDING', req_id, requested_at, NOW()
  FROM src
  ON CONFLICT (department, "componentId") DO NOTHING
  RETURNING id, "componentId", "legacyInventoryRequestId"
)
INSERT INTO public.audit_logs ("userId", username, action, resource, "resourceId", method, path, ip, metadata, "createdAt")
SELECT NULL, NULL, 'UNIDENTIFIED_PART_FROM_LEGACY_REQUEST', 'unidentified_parts', ins.id, 'SYSTEM',
       '/scripts/inventory-retirement/phase3-apply.sql', NULL,
       jsonb_build_object('componentId', ins."componentId", 'legacyInventoryRequestId', ins."legacyInventoryRequestId",
                          'trigger', 'INVENTORY_RETIREMENT_PHASE3'),
       NOW()
FROM ins;
