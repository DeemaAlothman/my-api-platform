-- صلاحية أمين المستودع للقطع غير المعرّفة — إضافة فقط، لا أثر على أي صلاحية أو دور موجود.
INSERT INTO permissions (id, name, "displayName", description, module, "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, v.name, v."displayName", v.description, 'warehouse', NOW(), NOW()
FROM (VALUES
  ('warehouse.unidentified_parts.manage', 'إدارة القطع غير المعرّفة', 'Manage unidentified parts (link, create item, reject)')
) AS v(name, "displayName", description)
WHERE NOT EXISTS (SELECT 1 FROM permissions p WHERE p.name = v.name);
