-- صلاحيةُ فلترةِ حالات الأطراف المنتظِرة للاعتمادات. لا تَحرس نقطةَ وصولٍ في
-- الخادم — الفلترُ متاحٌ لمن يَملك عرضَ الحالات أصلاً — بل تُعرَّف لتُسنَد للأدوار
-- فتَقرأ الواجهةُ منها مَن يَظهر له زرُّ الفلتر.
--
-- والمعرِّفُ يُولَّد UUID: شاشةُ إسناد الصلاحيات تَشترطه، وصلاحيةٌ بمعرِّفٍ نصّيٍّ
-- تبقى موجودةً ولا تُسنَد لأحدٍ أبداً.
INSERT INTO users.permissions (id, name, "displayName", description, module, "createdAt", "updatedAt")
VALUES (
  gen_random_uuid(),
  'clinic.prosthetics.filter_pending_approvals',
  'فلترة الحالات بانتظار الاعتمادات',
  'إظهار زرّ فلترة حالات الأطراف الصناعية التي ينقصها رأي الطبيب في اللجنة، أو رأي رئيس القسم، أو اعتماد المدير الطبي',
  'clinic_prosthetics',
  NOW(), NOW()
)
ON CONFLICT (name) DO NOTHING;

-- تُربَط بـ super_admin لتَظهر في قائمة صلاحياته على الشاشة: ما لا يَظهر هناك
-- يُحسَب غيرَ ممنوح، وإن كان يَملكه فعلياً بتحميل كلِّ الصلاحيات عند الدخول.
INSERT INTO users.role_permissions ("roleId", "permissionId", "assignedAt")
SELECT r.id, p.id, NOW()
FROM users.roles r, users.permissions p
WHERE r.name = 'super_admin' AND r."deletedAt" IS NULL
  AND p.name = 'clinic.prosthetics.filter_pending_approvals'
  AND NOT EXISTS (
    SELECT 1 FROM users.role_permissions rp
    WHERE rp."roleId" = r.id AND rp."permissionId" = p.id
  );
