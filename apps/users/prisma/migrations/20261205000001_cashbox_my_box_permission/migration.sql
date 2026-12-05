-- صلاحيةُ «صندوقي»: يرى الموظفُ الصندوقَ الذي هو أمينُه وحدَه.
-- صفٌّ واحدٌ جديدٌ في `permissions` وربطُه بـ`super_admin` — لا يُمَسّ جدولٌ قائم،
-- ولا عمودٌ، ولا صفٌّ موجود، ولا تُنتزَع صلاحيةٌ من أحد. إضافةٌ محضة، ويُعاد
-- تشغيلُها بلا أثر.

INSERT INTO users.permissions (id, name, "displayName", description, module, "createdAt", "updatedAt")
VALUES (
  gen_random_uuid(),
  'cashbox.my_box.read',
  'عرض صندوقي',
  'عرض الصندوق الذي الموظف أمينه وحده: بياناته وأرصدته والمعلَّق وحركاته وجرده. ولا يرى صناديق غيره',
  'cashbox',
  NOW(), NOW()
)
ON CONFLICT (name) DO NOTHING;

INSERT INTO users.role_permissions ("roleId", "permissionId", "assignedAt")
SELECT r.id, p.id, NOW()
FROM users.roles r, users.permissions p
WHERE r.name = 'super_admin' AND r."deletedAt" IS NULL
  AND p.name = 'cashbox.my_box.read'
  AND NOT EXISTS (
    SELECT 1 FROM users.role_permissions rp
    WHERE rp."roleId" = r.id AND rp."permissionId" = p.id
  );
