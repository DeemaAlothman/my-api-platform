-- صلاحية إشعار تحويل الاستبيان لخدمة العملاء: صف جديد وربطه بـ super_admin. إضافة محضة، وإعادة التشغيل بلا أثر.

INSERT INTO users.permissions (id, name, "displayName", description, module, "createdAt", "updatedAt")
VALUES (
  gen_random_uuid(),
  'clinic.patients.surveys.customer_service',
  'إشعار تحويل الاستبيان لخدمة العملاء',
  'يصل لصاحبها إشعار كلما تحوّل استبيان رضا لخدمة العملاء، فيه اسم العميل والقسم وملاحظة التحويل',
  'clinic', NOW(), NOW()
)
ON CONFLICT (name) DO NOTHING;

INSERT INTO users.role_permissions ("roleId", "permissionId", "assignedAt")
SELECT r.id, p.id, NOW()
FROM users.roles r, users.permissions p
WHERE r.name = 'super_admin' AND r."deletedAt" IS NULL
  AND p.name = 'clinic.patients.surveys.customer_service'
  AND NOT EXISTS (
    SELECT 1 FROM users.role_permissions rp WHERE rp."roleId" = r.id AND rp."permissionId" = p.id
  );
