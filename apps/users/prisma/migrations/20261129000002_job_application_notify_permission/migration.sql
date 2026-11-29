-- صلاحيةُ استلام إشعارِ طلبات التوظيف الجديدة.
--
-- مستقلّةٌ عن `job-applications:read` بطلبٍ صريح من فريق الواجهة: القراءةُ تُسنَد
-- لأدوارٍ تحتاج رؤيةَ الطلبات فحسب — المديرُ التنفيذي للاعتماد، ومَن يُجري
-- المقابلات — ولا يَصحّ أن يصلَهم إشعارٌ عن كلِّ طلبٍ يَرِد.
--
-- والمعرِّفُ يُولَّد UUID ولا يُكتَب نصّاً: شاشةُ إسناد الصلاحيات تَشترط ذلك،
-- فصلاحيةٌ بمعرِّفٍ نصّيٍّ تبقى موجودةً ولا تُسنَد لأحدٍ أبداً (وقع مع صلاحيتَي
-- تقييم 360 وصُحِّح في 2026-11-26). والتعارضُ على الاسم لا على المعرِّف.
INSERT INTO users.permissions (id, name, "displayName", description, module, "createdAt", "updatedAt")
VALUES (
  gen_random_uuid(),
  'job-applications:notify-new',
  'استلام إشعار بطلبات التوظيف الجديدة',
  'يستلم صاحبُها إشعاراً داخلياً عند ورود كلِّ طلبِ توظيفٍ جديد من فورم التقديم العام',
  'jobs',
  NOW(), NOW()
)
ON CONFLICT (name) DO NOTHING;

-- تُربَط بـ super_admin لتَظهر في قائمة صلاحياته على الشاشة. وهو يَملكها فعلياً
-- بلا هذا السطر، إذ تُحمَّل له كلُّ الصلاحيات عند الدخول — لكنَّ استعلامَ
-- المستلِمين يقرأ `role_permissions`، فما لم يُربَط هنا لا يَصله الإشعار.
INSERT INTO users.role_permissions ("roleId", "permissionId", "assignedAt")
SELECT r.id, p.id, NOW()
FROM users.roles r, users.permissions p
WHERE r.name = 'super_admin' AND r."deletedAt" IS NULL
  AND p.name = 'job-applications:notify-new'
  AND NOT EXISTS (
    SELECT 1 FROM users.role_permissions rp
    WHERE rp."roleId" = r.id AND rp."permissionId" = p.id
  );
