-- صلاحية لوحة مؤشرات الجودة: صف جديد وربطه بـ super_admin. إضافة محضة، وإعادة التشغيل بلا أثر.

INSERT INTO users.permissions (id, name, "displayName", description, module, "createdAt", "updatedAt")
VALUES (
  gen_random_uuid(),
  'quality.dashboard.read',
  'لوحة مؤشرات الجودة',
  'فتح صفحة مؤشرات الجودة. كل جزء من الصفحة يظهر فقط إن كان معه صلاحية قراءته (الجولات، تدقيق الملفات، الملاحظات، الشكاوى، المقترحات، الاستبيانات)',
  'quality', NOW(), NOW()
)
ON CONFLICT (name) DO NOTHING;

INSERT INTO users.role_permissions ("roleId", "permissionId", "assignedAt")
SELECT r.id, p.id, NOW()
FROM users.roles r, users.permissions p
WHERE r.name = 'super_admin' AND r."deletedAt" IS NULL
  AND p.name = 'quality.dashboard.read'
  AND NOT EXISTS (
    SELECT 1 FROM users.role_permissions rp WHERE rp."roleId" = r.id AND rp."permissionId" = p.id
  );
