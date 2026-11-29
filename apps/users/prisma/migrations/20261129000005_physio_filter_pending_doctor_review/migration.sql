-- صلاحيةُ فلترة حالات العلاج الفيزيائي المنتظِرة لرأي الطبيب.
--
-- لا تَحرس نقطةَ وصول: القائمةُ محروسةٌ بـ`clinic.physio.case.view`، وهذه
-- تُسنَد لتُظهِر زرَّ الفلتر. ومن أرسل الوسيطَ بلا أن يَملكها يُهمَل وسيطُه
-- فيرى القائمةَ كاملةً — لا 403: الوسيطُ لا يَكشف شيئاً لم يكن يراه أصلاً،
-- ورفضُ الطلب كلِّه يُعطِّل شاشةً تعمل بسبب زرٍّ لا يَملكه.
--
-- والمعرِّفُ UUID: شاشةُ الإسناد تَشترطه، وصلاحيةٌ بمعرِّفٍ نصّيٍّ تبقى موجودةً
-- ولا تُسنَد لأحدٍ أبداً.
INSERT INTO users.permissions (id, name, "displayName", description, module, "createdAt", "updatedAt")
VALUES (
  gen_random_uuid(),
  'clinic.physio.filter_pending_doctor_review',
  'فلترة الحالات بانتظار رأي الطبيب',
  'إظهار زرّ فلترة حالات العلاج الفيزيائي التي لم يُكتب فيها رأي الطبيب على خطة العلاج',
  'clinic_physio',
  NOW(), NOW()
)
ON CONFLICT (name) DO NOTHING;

INSERT INTO users.role_permissions ("roleId", "permissionId", "assignedAt")
SELECT r.id, p.id, NOW()
FROM users.roles r, users.permissions p
WHERE r.name = 'super_admin' AND r."deletedAt" IS NULL
  AND p.name = 'clinic.physio.filter_pending_doctor_review'
  AND NOT EXISTS (
    SELECT 1 FROM users.role_permissions rp
    WHERE rp."roleId" = r.id AND rp."permissionId" = p.id
  );
