-- إنذاراتُ الموظفين. جدولٌ جديدٌ فقط وصلاحيةٌ جديدة — لا يُمَسّ جدولٌ قائم،
-- ولا عمودٌ، ولا صفّ. إضافةٌ محضة، ويُعاد تشغيلُها بلا أثر.
--
-- ولا مفاتيحَ أجنبيةً على `employees` عمداً، كما في `employee_rewards_penalties`
-- و`employee_history_events`: الإضبارةُ تُقرَأ بـemployeeId، فحذفُ موظفٍ أو نقلُه
-- لا يَجرّ معه سجلَّه.

CREATE TABLE IF NOT EXISTS "users"."employee_warnings" (
    "id"           TEXT NOT NULL,
    "employeeId"   TEXT NOT NULL,
    "reason"       TEXT NOT NULL,
    "source"       TEXT NOT NULL,
    "relatedDate"  DATE,
    "issuedBy"     TEXT,
    "status"       TEXT NOT NULL DEFAULT 'ACTIVE',
    "cancelledBy"  TEXT,
    "cancelledAt"  TIMESTAMP(3),
    "cancelReason" TEXT,
    "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "employee_warnings_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "employee_warnings_employeeId_idx"
  ON "users"."employee_warnings"("employeeId");
CREATE INDEX IF NOT EXISTS "employee_warnings_employeeId_status_idx"
  ON "users"."employee_warnings"("employeeId", "status");

-- صلاحيةُ تسجيل الإنذارات — للموارد البشرية.
INSERT INTO users.permissions (id, name, "displayName", description, module, "createdAt", "updatedAt")
VALUES (
  gen_random_uuid(),
  'hr.warnings.issue',
  'تسجيل إنذار للموظف',
  'تسجيل إنذار على موظف وإلغاؤه، وعرض إنذارات الموظف. وكل ثلاثة إنذارات تُسجَّل في إضبارته',
  'hr',
  NOW(), NOW()
)
ON CONFLICT (name) DO NOTHING;

INSERT INTO users.role_permissions ("roleId", "permissionId", "assignedAt")
SELECT r.id, p.id, NOW()
FROM users.roles r, users.permissions p
WHERE r.name = 'super_admin' AND r."deletedAt" IS NULL
  AND p.name = 'hr.warnings.issue'
  AND NOT EXISTS (
    SELECT 1 FROM users.role_permissions rp
    WHERE rp."roleId" = r.id AND rp."permissionId" = p.id
  );
