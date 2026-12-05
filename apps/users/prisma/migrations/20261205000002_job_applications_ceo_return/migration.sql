-- فصلُ «إعادة الطلب إلى الموارد البشرية» عن «الموافقة على التوظيف».
--
-- الصلاحيةُ الجديدة تُمنَح لكلِّ دورٍ يملك `job-applications:ceo-approve` اليوم،
-- فلا يَفقد أحدٌ زرَّ الإعادة لحظةَ النشر. ومَن لا يُراد له أن يُعيد تُنزَع منه
-- لاحقاً من شاشة الأدوار — نزعُ صلاحيةٍ قرارٌ إداري لا يُتَّخذ في ترحيل.
--
-- `INSERT` فقط: لا يُحذَف صفّ، ولا تُنتزَع صلاحيةٌ من أحد، ولا يُمَسّ عمودٌ ولا
-- جدولٌ قائم. ويُعاد تشغيلُها بلا أثر.

INSERT INTO users.permissions (id, name, "displayName", description, module, "createdAt", "updatedAt")
VALUES (
  gen_random_uuid(),
  'job-applications:ceo-return',
  'إعادة طلب التوظيف للموارد البشرية',
  'إعادة طلب التوظيف إلى الموارد البشرية مع ذكر السبب. منفصلة عن الموافقة على التوظيف',
  'jobs',
  NOW(), NOW()
)
ON CONFLICT (name) DO NOTHING;

-- كلُّ دورٍ يملك الموافقةَ اليومَ يملك الإعادةَ أيضاً — حتى لا يتغيّر على أحدٍ
-- شيءٌ لحظةَ النشر. والأدوارُ المحذوفةُ تُستثنى.
INSERT INTO users.role_permissions ("roleId", "permissionId", "assignedAt")
SELECT rp."roleId", new_p.id, NOW()
FROM users.role_permissions rp
JOIN users.permissions old_p ON old_p.id = rp."permissionId"
JOIN users.roles r          ON r.id = rp."roleId" AND r."deletedAt" IS NULL
CROSS JOIN users.permissions new_p
WHERE old_p.name = 'job-applications:ceo-approve'
  AND new_p.name = 'job-applications:ceo-return'
  AND NOT EXISTS (
    SELECT 1 FROM users.role_permissions x
    WHERE x."roleId" = rp."roleId" AND x."permissionId" = new_p.id
  );

-- وsuper_admin احتياطاً، إن لم يكن ضمن مَن سبق
INSERT INTO users.role_permissions ("roleId", "permissionId", "assignedAt")
SELECT r.id, p.id, NOW()
FROM users.roles r, users.permissions p
WHERE r.name = 'super_admin' AND r."deletedAt" IS NULL
  AND p.name = 'job-applications:ceo-return'
  AND NOT EXISTS (
    SELECT 1 FROM users.role_permissions rp
    WHERE rp."roleId" = r.id AND rp."permissionId" = p.id
  );
