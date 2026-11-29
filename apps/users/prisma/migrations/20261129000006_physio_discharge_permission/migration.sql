-- صلاحيةُ تخريج مريض العلاج الفيزيائي.
--
-- تَحرس فعلاً، بخلاف صلاحيات إظهار الأزرار: الانتقالُ إلى `DISCHARGED` يُقفِل
-- الحالةَ عن التعديل، فمن لا يَملكها يُرَدّ بـ403 ولا يُهمَل طلبُه بصمت.
--
-- والمعرِّفُ UUID: شاشةُ الإسناد تَشترطه.
INSERT INTO users.permissions (id, name, "displayName", description, module, "createdAt", "updatedAt")
VALUES (
  gen_random_uuid(),
  'clinic.physio.discharge',
  'تخريج مريض العلاج الفيزيائي',
  'إنهاء علاج المريض ونقل الحالة إلى «تم التخريج» — وتُقفَل الحالة عن التعديل بعدها',
  'clinic_physio',
  NOW(), NOW()
)
ON CONFLICT (name) DO NOTHING;

INSERT INTO users.role_permissions ("roleId", "permissionId", "assignedAt")
SELECT r.id, p.id, NOW()
FROM users.roles r, users.permissions p
WHERE r.name = 'super_admin' AND r."deletedAt" IS NULL
  AND p.name = 'clinic.physio.discharge'
  AND NOT EXISTS (
    SELECT 1 FROM users.role_permissions rp
    WHERE rp."roleId" = r.id AND rp."permissionId" = p.id
  );
