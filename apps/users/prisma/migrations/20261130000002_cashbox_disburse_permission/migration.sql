-- صلاحيةُ أمين الصندوق الرئيسي في مسار طلبات الصيانة.
--
-- لا مسمّى وظيفيٌّ لهذا الدور، فيُعرَّف صاحبُه بالصلاحية لا بالمسمّى: تُسنَد من
-- شاشة الأدوار، ويُغيَّر الشخصُ متى شاءت الإدارةُ بلا تعديلِ كودٍ ولا مساسٍ
-- بملفِّ موظف.
INSERT INTO users.permissions (id, name, "displayName", description, module, "createdAt", "updatedAt")
VALUES (
  gen_random_uuid(),
  'requests:cashbox-disburse',
  'صرف طلبات الصيانة وإقفالها',
  'صرف مبلغ طلب الصيانة بعد اعتماده، ورفع المرفق النهائي لإقفاله بعد إنجازه',
  'requests',
  NOW(), NOW()
)
ON CONFLICT (name) DO NOTHING;

INSERT INTO users.role_permissions ("roleId", "permissionId", "assignedAt")
SELECT r.id, p.id, NOW()
FROM users.roles r, users.permissions p
WHERE r.name = 'super_admin' AND r."deletedAt" IS NULL
  AND p.name = 'requests:cashbox-disburse'
  AND NOT EXISTS (
    SELECT 1 FROM users.role_permissions rp
    WHERE rp."roleId" = r.id AND rp."permissionId" = p.id
  );
