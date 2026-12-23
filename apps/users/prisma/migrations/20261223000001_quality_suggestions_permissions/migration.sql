-- صلاحيات مقترحات الجودة: ثلاثة صفوف جديدة وربطها بـ super_admin.
-- إضافة محضة، ويُعاد تشغيلها بلا أثر.

INSERT INTO users.permissions (id, name, "displayName", description, module, "createdAt", "updatedAt")
SELECT gen_random_uuid(), v.name, v.display, v.descr, 'quality', NOW(), NOW()
FROM (VALUES
  ('quality.suggestions.create', 'تقديم مقترح',          'إضافة مقترح لحل مشكلة ورؤية المقترحات التي قدّمها بنفسه'),
  ('quality.suggestions.read',   'عرض كل المقترحات',     'عرض كل مقترحات الموظفين وحالتها وملاحظة الجودة عليها'),
  ('quality.suggestions.manage', 'إدارة المقترحات',      'كتابة ملاحظة الجودة على المقترح وتغيير حالته (قيد الدراسة / تم التنفيذ)')
) AS v(name, display, descr)
ON CONFLICT (name) DO NOTHING;

INSERT INTO users.role_permissions ("roleId", "permissionId", "assignedAt")
SELECT r.id, p.id, NOW()
FROM users.roles r, users.permissions p
WHERE r.name = 'super_admin' AND r."deletedAt" IS NULL
  AND p.name LIKE 'quality.suggestions.%'
  AND NOT EXISTS (
    SELECT 1 FROM users.role_permissions rp
    WHERE rp."roleId" = r.id AND rp."permissionId" = p.id
  );
