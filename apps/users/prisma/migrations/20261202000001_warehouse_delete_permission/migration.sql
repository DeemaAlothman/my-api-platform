-- صلاحيةُ حذف المستودعات. صفٌّ واحدٌ جديدٌ في `permissions` وربطُه بـ`super_admin` —
-- لا يُمَسّ جدولٌ قائم، ولا عمودٌ، ولا صفٌّ موجود. إضافةٌ محضة، ويُعاد تشغيلُها بلا أثر.

INSERT INTO users.permissions (id, name, "displayName", description, module, "createdAt", "updatedAt")
VALUES (
  gen_random_uuid(),
  'warehouse.warehouses.delete',
  'حذف مستودع',
  'حذف مستودع فارغ تماماً. ولا يُحذف مستودع عليه أي رصيد أو حركة أو فاتورة — يُعطَّل بدل ذلك',
  'warehouse',
  NOW(), NOW()
)
ON CONFLICT (name) DO NOTHING;

INSERT INTO users.role_permissions ("roleId", "permissionId", "assignedAt")
SELECT r.id, p.id, NOW()
FROM users.roles r, users.permissions p
WHERE r.name = 'super_admin' AND r."deletedAt" IS NULL
  AND p.name = 'warehouse.warehouses.delete'
  AND NOT EXISTS (
    SELECT 1 FROM users.role_permissions rp
    WHERE rp."roleId" = r.id AND rp."permissionId" = p.id
  );
