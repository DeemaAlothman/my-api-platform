-- صلاحيات قسم إدارة الجودة: ستة صفوف جديدة وربطها بـ super_admin.
-- إضافة محضة، ويُعاد تشغيلها بلا أثر.

INSERT INTO users.permissions (id, name, "displayName", description, module, "createdAt", "updatedAt")
SELECT gen_random_uuid(), v.name, v.display, v.descr, 'quality', NOW(), NOW()
FROM (VALUES
  ('quality.rounds.read',         'عرض جولات الجودة',          'عرض الجولات الصباحية والمسائية والتخصصية ومرفقاتها'),
  ('quality.rounds.create',       'تسجيل جولة جودة',           'تسجيل جولة جديدة وإرفاق ملف بها'),
  ('quality.observations.read',   'عرض سجل ملاحظات الجودة',    'عرض الملاحظات وسجل متابعاتها'),
  ('quality.observations.manage', 'إدارة سجل ملاحظات الجودة',  'إضافة ملاحظة وتعديلها ومتابعتها وإغلاقها وإعادة فتحها'),
  ('quality.file_audits.read',    'عرض سجل تدقيق الملفات',     'عرض ملفات المرضى الناقصة: اسم المريض وسبب الظهور وحالة التدقيق'),
  ('quality.file_audits.manage',  'تدقيق ملفات المرضى',        'وضع حالة أو ملاحظة على ملف في سجل التدقيق، دون تعديل الملف نفسه')
) AS v(name, display, descr)
ON CONFLICT (name) DO NOTHING;

INSERT INTO users.role_permissions ("roleId", "permissionId", "assignedAt")
SELECT r.id, p.id, NOW()
FROM users.roles r, users.permissions p
WHERE r.name = 'super_admin' AND r."deletedAt" IS NULL
  AND p.module = 'quality'
  AND NOT EXISTS (
    SELECT 1 FROM users.role_permissions rp
    WHERE rp."roleId" = r.id AND rp."permissionId" = p.id
  );
