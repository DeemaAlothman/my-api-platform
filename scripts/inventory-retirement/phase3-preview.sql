-- المرحلة ٣ — معاينة فقط (قراءة). لا يكتب شيئاً.
-- أ) قطع أطراف قديمة طلبُها غير معلّق وكودها يطابق صنف مستودع تماماً ← ستُربط بالصنف
-- ب) طلبات معلّقة بالمخزون الطبي ← ستتحوّل «قطعاً غير معرّفة» PENDING

\echo '== أ) القطع التي ستُربط بصنف المستودع (العدد)'
SELECT count(*) AS to_link
FROM clinic_prosthetics.prosthesis_components c
JOIN clinic_prosthetics.prosthetics_cases pc ON pc.id = c."caseId" AND pc."deletedAt" IS NULL
JOIN clinic_inventory.inventory_items i ON i.id = c."inventoryItemId"
JOIN warehouse.items w ON w."partCode" = c."partCode" AND w."isActive" = true AND w."deletedAt" IS NULL
WHERE c."warehouseItemId" IS NULL AND (i.status IS NULL OR i.status::text <> 'PENDING');

\echo '== أ) عيّنة (حتى 30)'
SELECT pc."caseNumber", c."partCode", c."partName", COALESCE(w."nameAr", w.name) AS warehouse_item, COALESCE(i.status::text, 'صنف حقيقي') AS old_status
FROM clinic_prosthetics.prosthesis_components c
JOIN clinic_prosthetics.prosthetics_cases pc ON pc.id = c."caseId" AND pc."deletedAt" IS NULL
JOIN clinic_inventory.inventory_items i ON i.id = c."inventoryItemId"
JOIN warehouse.items w ON w."partCode" = c."partCode" AND w."isActive" = true AND w."deletedAt" IS NULL
WHERE c."warehouseItemId" IS NULL AND (i.status IS NULL OR i.status::text <> 'PENDING')
ORDER BY pc."caseNumber" LIMIT 30;

\echo '== أ) قطع قديمة بلا تطابق — تبقى كما هي باسمها وكودها (العدد)'
SELECT count(*) AS stay_as_is
FROM clinic_prosthetics.prosthesis_components c
JOIN clinic_prosthetics.prosthetics_cases pc ON pc.id = c."caseId" AND pc."deletedAt" IS NULL
LEFT JOIN clinic_inventory.inventory_items i ON i.id = c."inventoryItemId"
WHERE c."inventoryItemId" IS NOT NULL AND c."warehouseItemId" IS NULL
  AND (i.status IS NULL OR i.status::text <> 'PENDING')
  AND NOT EXISTS (SELECT 1 FROM warehouse.items w WHERE w."partCode" = c."partCode" AND w."isActive" = true AND w."deletedAt" IS NULL);

\echo '== ب) الطلبات المعلّقة التي ستتحوّل (العدد)'
SELECT count(*) AS to_convert
FROM clinic_inventory.inventory_items i
JOIN clinic_prosthetics.prosthesis_components c ON c."inventoryItemId" = i.id
JOIN clinic_prosthetics.prosthetics_cases pc ON pc.id = c."caseId" AND pc."deletedAt" IS NULL
WHERE i.status::text = 'PENDING' AND c."warehouseItemId" IS NULL
  AND NOT EXISTS (SELECT 1 FROM warehouse.unidentified_parts u WHERE u.department = 'PROSTHETICS' AND u."componentId" = c.id);

\echo '== ب) عيّنة (حتى 30)'
SELECT pc."caseNumber", c."partCode", c."partName", i."createdAt"::date AS requested_on
FROM clinic_inventory.inventory_items i
JOIN clinic_prosthetics.prosthesis_components c ON c."inventoryItemId" = i.id
JOIN clinic_prosthetics.prosthetics_cases pc ON pc.id = c."caseId" AND pc."deletedAt" IS NULL
WHERE i.status::text = 'PENDING' AND c."warehouseItemId" IS NULL
ORDER BY i."createdAt" LIMIT 30;

\echo '== ب) طلبات معلّقة بلا قطعة بالحالة (قطعتها حُذفت) — لا تتحوّل، تبقى بالأرشيف (العدد)'
SELECT count(*) AS orphan_pending
FROM clinic_inventory.inventory_items i
WHERE i.status::text = 'PENDING'
  AND NOT EXISTS (
    SELECT 1 FROM clinic_prosthetics.prosthesis_components c
    JOIN clinic_prosthetics.prosthetics_cases pc ON pc.id = c."caseId" AND pc."deletedAt" IS NULL
    WHERE c."inventoryItemId" = i.id);
