-- صلاحيات شكاوى المرضى: أربعة صفوف جديدة وربطها بـ super_admin.
-- إضافة محضة، ويُعاد تشغيلها بلا أثر.

INSERT INTO users.permissions (id, name, "displayName", description, module, "createdAt", "updatedAt")
SELECT gen_random_uuid(), v.name, v.display, v.descr, 'quality', NOW(), NOW()
FROM (VALUES
  ('quality.complaints.create', 'تسجيل شكوى مريض',             'تسجيل شكوى جديدة ومتابعة الشكاوى التي سجّلها بنفسه'),
  ('quality.complaints.manage', 'شكاوى المرضى — خدمة العملاء', 'رؤية كل الشكاوى، التواصل مع المريض، التحويل للقسم، والإغلاق بعد التبرير. يصله إشعار بكل شكوى جديدة'),
  ('quality.complaints.review', 'شكاوى المرضى — الجودة',       'رؤية الشكاوى المحوّلة للأقسام وكتابة ملاحظات عليها. يصله إشعار عند التحويل'),
  ('quality.complaints.close',  'إغلاق شكوى فيها استدعاء',     'إغلاق الشكوى بعد استدعاء المريض — للشخص المخوّل فقط')
) AS v(name, display, descr)
ON CONFLICT (name) DO NOTHING;

INSERT INTO users.role_permissions ("roleId", "permissionId", "assignedAt")
SELECT r.id, p.id, NOW()
FROM users.roles r, users.permissions p
WHERE r.name = 'super_admin' AND r."deletedAt" IS NULL
  AND p.name LIKE 'quality.complaints.%'
  AND NOT EXISTS (
    SELECT 1 FROM users.role_permissions rp
    WHERE rp."roleId" = r.id AND rp."permissionId" = p.id
  );
