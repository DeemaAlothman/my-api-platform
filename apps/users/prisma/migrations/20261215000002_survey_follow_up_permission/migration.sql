-- صلاحية متابعة استبيانات الرضا: صف جديد وربطه بـ super_admin. إضافة محضة، وإعادة التشغيل بلا أثر.

INSERT INTO users.permissions (id, name, "displayName", description, module, "createdAt", "updatedAt")
VALUES (
  gen_random_uuid(),
  'clinic.patients.surveys.follow_up',
  'متابعة استبيانات رضا العملاء',
  'تحديد من يحتاج تواصلاً وتحويله لخدمة العملاء وتسجيل التواصل، وتصحيح تصنيف الملاحظة. وصاحبها يصله إشعار عند التحويل لخدمة العملاء',
  'clinic', NOW(), NOW()
)
ON CONFLICT (name) DO NOTHING;

INSERT INTO users.role_permissions ("roleId", "permissionId", "assignedAt")
SELECT r.id, p.id, NOW()
FROM users.roles r, users.permissions p
WHERE r.name = 'super_admin' AND r."deletedAt" IS NULL
  AND p.name = 'clinic.patients.surveys.follow_up'
  AND NOT EXISTS (
    SELECT 1 FROM users.role_permissions rp WHERE rp."roleId" = r.id AND rp."permissionId" = p.id
  );
