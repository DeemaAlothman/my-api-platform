/**
 * Centralized permission constants for all services.
 * Format: module:resource:action
 */
export const PERMISSIONS = {
  // ── Users ──────────────────────────────────────────────────────────
  USERS: {
    READ:         'users:read',
    CREATE:       'users:create',
    UPDATE:       'users:update',
    DELETE:       'users:delete',
    ASSIGN_ROLES: 'users:assign_roles',
  },
  EMPLOYEES: {
    READ:                 'employees:read',
    CREATE:               'employees:create',
    UPDATE:               'employees:update',
    DELETE:               'employees:delete',
    PROBATION_REPORT_READ:'employees:probation-report:read',
    CONTRACT_REPORT_READ: 'employees:contract-report:read',
    MANAGER_NOTES_READ:   'employees:manager-notes:read',
    MANAGER_NOTES_WRITE:  'employees:manager-notes:write',
  },
  DEPARTMENTS: {
    READ:   'departments:read',
    CREATE: 'departments:create',
    UPDATE: 'departments:update',
    DELETE: 'departments:delete',
  },
  ROLES: {
    READ:   'roles:read',
    CREATE: 'roles:create',
    UPDATE: 'roles:update',
    DELETE: 'roles:delete',
  },
  JOB_TITLES: {
    READ:   'job-titles:read',
    CREATE: 'job-titles:create',
    UPDATE: 'job-titles:update',
    DELETE: 'job-titles:delete',
  },
  JOB_GRADES: {
    READ:   'job-grades:read',
    CREATE: 'job-grades:create',
    UPDATE: 'job-grades:update',
    DELETE: 'job-grades:delete',
  },

  // ── Leave ──────────────────────────────────────────────────────────
  LEAVE_TYPES: {
    READ:   'leave_types:read',
    CREATE: 'leave_types:create',
    UPDATE: 'leave_types:update',
    DELETE: 'leave_types:delete',
  },
  LEAVE_REQUESTS: {
    READ:             'leave_requests:read',
    READ_ALL:         'leave_requests:read_all',
    CREATE:           'leave_requests:create',
    UPDATE:           'leave_requests:update',
    DELETE:           'leave_requests:delete',
    SUBMIT:           'leave_requests:submit',
    APPROVE_MANAGER:  'leave_requests:approve_manager',
    APPROVE_HR:       'leave_requests:approve_hr',
    CANCEL:           'leave_requests:cancel',
  },
  LEAVE_BALANCES: {
    READ:        'leave_balances:read',
    READ_ALL:    'leave_balances:read_all',
    CREATE:      'leave_balances:create',
    ADJUST:      'leave_balances:adjust',
    INITIALIZE:  'leave_balances:initialize',
    DELETE:      'leave_balances:delete',
    CARRY_OVER:  'leave_balances:carry_over',
  },
  HOLIDAYS: {
    READ:   'holidays:read',
    CREATE: 'holidays:create',
    UPDATE: 'holidays:update',
    DELETE: 'holidays:delete',
  },

  // ── Attendance ─────────────────────────────────────────────────────
  WORK_SCHEDULES: {
    READ:   'attendance.work-schedules.read',
    CREATE: 'attendance.work-schedules.create',
    UPDATE: 'attendance.work-schedules.update',
    DELETE: 'attendance.work-schedules.delete',
  },
  ATTENDANCE_RECORDS: {
    READ:          'attendance.records.read',
    READ_OWN:      'attendance.records.read-own',
    READ_TEAM:     'attendance.records.read-team',
    CREATE:        'attendance.records.create',
    CREATE_MANUAL: 'attendance.records.create-manual',
    UPDATE:        'attendance.records.update',
    UPDATE_MANUAL: 'attendance.records.update-manual',
    DELETE:        'attendance.records.delete',
    CHECK_IN:      'attendance.records.check-in',
    CHECK_OUT:     'attendance.records.check-out',
    DEVICE:        'attendance.records.device',
  },
  DEDUCTION_POLICIES: {
    READ:   'attendance.policies.read',
    CREATE: 'attendance.policies.create',
    UPDATE: 'attendance.policies.update',
    DELETE: 'attendance.policies.delete',
  },
  ATTENDANCE_CONFIG: {
    READ:   'attendance.config.read',
    CREATE: 'attendance.config.create',
    UPDATE: 'attendance.config.update',
  },
  EMPLOYEE_SCHEDULES: {
    READ:   'attendance.employee-schedules.read',
    CREATE: 'attendance.employee-schedules.create',
    UPDATE: 'attendance.employee-schedules.update',
    DELETE: 'attendance.employee-schedules.delete',
  },
  ATTENDANCE_PAYROLL: {
    READ:                 'attendance.payroll.read',
    GENERATE:             'attendance.payroll.generate',
    CONFIRM:              'attendance.payroll.confirm',
    EXPORT:               'attendance.payroll.export',
    EXPORT_XLSX:          'attendance.payroll.export-xlsx',
    EDIT_OTHER_DEDUCTION: 'attendance.payroll.edit-other-deduction',
    EDIT_NOTES:           'attendance.payroll.edit-notes',
  },
  PAYROLL_ADVANCES: {
    READ:   'payroll.advances.read',
    CREATE: 'payroll.advances.create',
    UPDATE: 'payroll.advances.update',
    CANCEL: 'payroll.advances.cancel',
    DELETE: 'payroll.advances.delete',
  },
  PAYROLL_COMMISSIONS: {
    READ:    'payroll.commissions.read',
    CREATE:  'payroll.commissions.create',
    UPDATE:  'payroll.commissions.update',
    CONFIRM: 'payroll.commissions.confirm',
    DELETE:  'payroll.commissions.delete',
  },
  ATTENDANCE_ALERTS: {
    READ:     'attendance.alerts.read',
    READ_OWN: 'attendance.alerts.read-own',
    CREATE:   'attendance.alerts.create',
    UPDATE:   'attendance.alerts.update',
    DELETE:   'attendance.alerts.delete',
    RESOLVE:  'attendance.alerts.resolve',
  },
  ATTENDANCE_JUSTIFICATIONS: {
    READ:            'attendance.justifications.read',
    READ_OWN:        'attendance.justifications.read-own',
    CREATE_OWN:      'attendance.justifications.create-own',
    MANAGER_REVIEW:  'attendance.justifications.manager-review',
    HR_REVIEW:       'attendance.justifications.hr-review',
  },
  ATTENDANCE_REPORTS: {
    READ: 'attendance.reports.read',
  },

  // ── Evaluation ─────────────────────────────────────────────────────
  EVALUATION_PERIODS: {
    READ:   'evaluation:periods:read',
    CREATE: 'evaluation:periods:create',
    UPDATE: 'evaluation:periods:update',
    DELETE: 'evaluation:periods:delete',
    MANAGE: 'evaluation:periods:manage',
  },
  EVALUATION_CRITERIA: {
    READ:   'evaluation:criteria:read',
    CREATE: 'evaluation:criteria:create',
    UPDATE: 'evaluation:criteria:update',
    DELETE: 'evaluation:criteria:delete',
  },
  EVALUATION_FORMS: {
    VIEW_OWN:         'evaluation:forms:view-own',
    VIEW_ALL:         'evaluation:forms:view-all',
    SELF_EVALUATE:    'evaluation:forms:self-evaluate',
    MANAGER_EVALUATE: 'evaluation:forms:manager-evaluate',
    HR_REVIEW:        'evaluation:forms:hr-review',
    GM_APPROVAL:      'evaluation:forms:gm-approval',
  },
  EVALUATION_PEERS: {
    SUBMIT: 'evaluation:peer:submit',
  },
  EVALUATION_GOALS: {
    MANAGE: 'evaluation:goals:manage',
  },

  // ── Biometric ──────────────────────────────────────────────────────────
  BIOMETRIC_DEVICES: {
    READ:   'biometric.devices.read',
    CREATE: 'biometric.devices.create',
    UPDATE: 'biometric.devices.update',
    DELETE: 'biometric.devices.delete',
  },
  BIOMETRIC_MAPPINGS: {
    READ:   'biometric.mappings.read',
    CREATE: 'biometric.mappings.create',
    UPDATE: 'biometric.mappings.update',
    DELETE: 'biometric.mappings.delete',
  },

  // ── Onboarding ─────────────────────────────────────────────────────
  ONBOARDING: {
    MANAGE:      'onboarding.manage',
    VIEW:        'onboarding.view',
    UPDATE_TASK: 'onboarding.update_task',
  },

  // ── Jobs ───────────────────────────────────────────────────────────────
  JOB_APPLICATIONS: {
    READ:        'job-applications:read',
    UPDATE:      'job-applications:update',
    CEO_APPROVE: 'job-applications:ceo-approve', // الموافقة على التوظيف — تنقل الطلب إلى HIRED
    CEO_RETURN:  'job-applications:ceo-return',  // إعادة الطلب إلى الموارد البشرية مع سبب — منفصلة عن الموافقة
  },

  // ── Custodies ──────────────────────────────────────────────────────
  CUSTODIES: {
    READ:   'custodies:read',
    CREATE: 'custodies:create',
    UPDATE: 'custodies:update',
    DELETE: 'custodies:delete',
  },

  // ── Requests ───────────────────────────────────────────────────────
  // ── Mail ──────────────────────────────────────────────────────────────────
  MAIL: {
    READ_OWN: 'mail:read_own',
    SEND:     'mail:send',
    DRAFT:    'mail:draft',
    UPDATE:   'mail:update',
    DELETE:   'mail:delete',
  },

  REQUESTS: {
    READ:             'requests:read',
    MANAGER_APPROVE:  'requests:manager-approve',
    MANAGER_REJECT:   'requests:manager-reject',
    HR_APPROVE:       'requests:hr-approve',
    HR_REJECT:        'requests:hr-reject',
    // Dynamic approval system
    APPROVE:          'requests:approve',
    REJECT:           'requests:reject',
    CEO_APPROVE:      'requests:ceo-approve',
    CFO_APPROVE:      'requests:cfo-approve',
    READ_ALL_STEPS:   'requests:read-all-steps',
    MANAGE_WORKFLOWS: 'requests:manage-workflows',
    HIRING_COMPLETE:  'requests:hiring:complete',
  },

  // ── Clinic ─────────────────────────────────────────────────────────
  CLINIC_PATIENTS: {
    VIEW:             'clinic.patients.view',
    CREATE:           'clinic.patients.create',
    EDIT:             'clinic.patients.edit',
    DELETE:           'clinic.patients.delete',
    VIEW_DOCUMENTS:   'clinic.patients.view_documents',
    UPLOAD_DOCUMENTS: 'clinic.patients.upload_documents',
    VIEW_CONSENTS:    'clinic.patients.view_consents',
    CREATE_CONSENTS:  'clinic.patients.create_consents',
    CREATE_NOTES:     'clinic.patients.create_notes',
    SURVEYS_CREATE:   'clinic.patients.surveys.create',
    SURVEYS_VIEW:     'clinic.patients.surveys.view',
    SURVEYS_FOLLOW_UP: 'clinic.patients.surveys.follow_up', // إجراء المتابعة وتصحيح تصنيف الملاحظة
    SURVEYS_CUSTOMER_SERVICE: 'clinic.patients.surveys.customer_service', // يصله إشعار كلما تحوّل استبيان لخدمة العملاء
  },
  CLINIC_PROSTHETICS: {
    CASE_VIEW:         'clinic.prosthetics.case.view',
    CASE_CREATE:       'clinic.prosthetics.case.create',
    ASSESSMENT_CREATE: 'clinic.prosthetics.assessment.create',
    COMMITTEE_OPINION: 'clinic.prosthetics.committee.opinion',
    COMMITTEE_DECIDE:  'clinic.prosthetics.committee.decide',
    COMMITTEE_SIGN:    'clinic.prosthetics.committee.sign',
    COMPONENTS_ADD:    'clinic.prosthetics.components.add',
    GAIT_CREATE:       'clinic.prosthetics.gait.create',
    DELIVERY_CREATE:   'clinic.prosthetics.delivery.create',
    DELIVERY_APPROVE:  'clinic.prosthetics.delivery.approve',
    // تنبيه رئيس القسم بخصوص استمارة غير مكتملة لحالة معيّنة
    NOTIFY_INCOMPLETE_FORM: 'clinic.prosthetics.notify_incomplete_form',
    // إعادة فتح حالة مسلَّمة لاستكمال النواقص، وإعادة قفلها
    REOPEN: 'clinic.prosthetics.reopen',
    // تعديل رقم الحالة يدوياً — مستقلة عن تعديل الحالة نفسها، لأن الرقم مرجع
    // أرشيفي تتبعه المراسلات والملفات الورقية
    CASE_NUMBER_UPDATE: 'clinic.prosthetics.case.number.update',
  },
  HR_WARNINGS: {
    ISSUE: 'hr.warnings.issue', // تسجيل إنذار للموظف وإلغاؤه وعرض إنذاراته
  },
  CLINIC_PHYSIO: {
    CASE_VIEW:         'clinic.physio.case.view',
    CASE_CREATE:       'clinic.physio.case.create',
    ASSESSMENT_CREATE: 'clinic.physio.assessment.create',
    SUPERVISOR_REVIEW: 'clinic.physio.supervisor_review',
    DOCTOR_REVIEW:     'clinic.physio.doctor_review', // كتابة رأي الطبيب — منفصلة عن رأي رئيس القسم وعن التوقيع
    PLAN_SIGN:         'clinic.physio.plan.sign',
    SESSIONS_CREATE:   'clinic.physio.sessions.create',
    NOTIFY_INCOMPLETE_FORM: 'clinic.physio.notify_incomplete_form',
    CASE_ASSIGN: 'clinic.physio.case.assign', // رئيس القسم / مشرف المركز — تعيين معالج لحالة بانتظار التعيين
    FILTER_PENDING_DOCTOR_REVIEW: 'clinic.physio.filter_pending_doctor_review', // إظهار فلتر «بانتظار رأي الطبيب» — لا تحرس نقطة وصول
    DISCHARGE: 'clinic.physio.discharge', // تخريج المريض — ينقل الحالة إلى DISCHARGED ويقفلها
  },
  CLINIC_PODIATRY: {
    RECEPTION_VIEW:   'clinic.podiatry.reception.view',
    RECEPTION_CREATE: 'clinic.podiatry.reception.create',
    RECEPTION_EDIT:   'clinic.podiatry.reception.edit',
    SESSION_CREATE:   'clinic.podiatry.session.create',
    SESSION_EDIT:     'clinic.podiatry.session.edit',
    SESSION_ARCHIVE:  'clinic.podiatry.session.archive',
    // تكلفة الضبان بصفحة مبيعات فيتافوت — قراءة وتعديل منفصلتين عن clinic.referrals.view
    SALES_VIEW_COST:   'clinic.podiatry.sales.view-cost',
    SALES_UPDATE_COST: 'clinic.podiatry.sales.update-cost',
    NOTIFY_INCOMPLETE_FORM: 'clinic.podiatry.notify_incomplete_form',
  },
  CLINIC_ORTHOTICS: {
    VIEW:   'clinic.orthotics.view',
    CREATE: 'clinic.orthotics.create',
    EDIT:   'clinic.orthotics.edit',
    DELETE: 'clinic.orthotics.delete',
    DOCTOR_ASSESSMENT_EDIT:   'clinic.orthotics.doctor_assessment.edit',
    PHYSIO_ASSESSMENT_EDIT:   'clinic.orthotics.physio_assessment.edit',
    PROSTHETIST_OPINION_EDIT: 'clinic.orthotics.prosthetist_opinion.edit',
    VIEW_ATTACHMENTS:   'clinic.orthotics.view_attachments',
    UPLOAD_ATTACHMENTS: 'clinic.orthotics.upload_attachments',
    MEASUREMENT_CREATE: 'clinic.orthotics.measurement.create',
    DELIVER: 'clinic.orthotics.deliver',
  },
  CLINIC_APPOINTMENTS: {
    VIEW:             'clinic.appointments.view',
    VIEW_OWN:         'clinic.appointments.view_own',
    CREATE:           'clinic.appointments.create',
    UPDATE_STATUS:    'clinic.appointments.update_status',
    CANCEL:           'clinic.appointments.cancel',
    VIEW_ALL_PATIENTS: 'clinic.appointments.view-all-patients',
    STATISTICS_VIEW:  'clinic.appointments.statistics_view',
    INTERNAL_MEETINGS_CREATE:   'clinic.appointments.internal_meetings.create',
    INTERNAL_MEETINGS_VIEW:     'clinic.appointments.internal_meetings.view',
    INTERNAL_MEETINGS_VIEW_OWN: 'clinic.appointments.internal_meetings.view_own',
    INTERNAL_MEETINGS_UPDATE:   'clinic.appointments.internal_meetings.update',
    INTERNAL_MEETINGS_CANCEL:   'clinic.appointments.internal_meetings.cancel',
  },
  CLINIC_WAITING_LIST: {
    VIEW:   'clinic.waiting_list.view',
    CREATE: 'clinic.waiting_list.create',
    EDIT:   'clinic.waiting_list.edit',
    DELETE: 'clinic.waiting_list.delete',
  },
  CLINIC_POTENTIAL_CLIENTS: {
    VIEW:   'clinic.potential_clients.view',
    CREATE: 'clinic.potential_clients.create',
    EDIT:   'clinic.potential_clients.edit',
    DELETE: 'clinic.potential_clients.delete',
    VIEW_ATTACHMENTS:   'clinic.potential_clients.view_attachments',
    UPLOAD_ATTACHMENTS: 'clinic.potential_clients.upload_attachments',
  },
  CLINIC_INVENTORY: {
    VIEW:   'clinic.inventory.view',
    MANAGE: 'clinic.inventory.manage',
    ISSUE:  'clinic.inventory.issue',
  },
  WAREHOUSE: {
    WAREHOUSES_READ:   'warehouse.warehouses.read',
    WAREHOUSES_CREATE: 'warehouse.warehouses.create',
    WAREHOUSES_UPDATE: 'warehouse.warehouses.update',
    WAREHOUSES_DELETE: 'warehouse.warehouses.delete',
    ITEMS_READ:        'warehouse.items.read',
    ITEMS_CREATE:      'warehouse.items.create',
    ITEMS_UPDATE:      'warehouse.items.update',
    UNITS_READ:        'warehouse.units.read',
    UNITS_CREATE:      'warehouse.units.create',
    UNITS_UPDATE:      'warehouse.units.update',
    SUPPLIERS_READ:    'warehouse.suppliers.read',
    SUPPLIERS_CREATE:  'warehouse.suppliers.create',
    SUPPLIERS_UPDATE:  'warehouse.suppliers.update',
    MANUFACTURERS_READ:   'warehouse.manufacturers.read',
    MANUFACTURERS_CREATE: 'warehouse.manufacturers.create',
    MANUFACTURERS_UPDATE: 'warehouse.manufacturers.update',
    MANUFACTURERS_DELETE: 'warehouse.manufacturers.delete',
    STOCK_READ:        'warehouse.stock.read',
    STOCK_ADJUST:      'warehouse.stock.adjust',
    MATERIAL_REQUESTS_READ:     'warehouse.material_requests.read',
    MATERIAL_REQUESTS_READ_OWN: 'warehouse.material_requests.read_own',
    MATERIAL_REQUESTS_CREATE:   'warehouse.material_requests.create',
    MATERIAL_REQUESTS_APPROVE:  'warehouse.material_requests.approve',
    CURRENCIES_READ:            'warehouse.currencies.read',
    CURRENCIES_MANAGE:          'warehouse.currencies.manage',
    PURCHASE_INVOICES_READ:     'warehouse.purchase_invoices.read',
    PURCHASE_INVOICES_CREATE:   'warehouse.purchase_invoices.create',
    PURCHASE_INVOICES_APPROVE:  'warehouse.purchase_invoices.approve',
    PURCHASE_INVOICES_POST:     'warehouse.purchase_invoices.post',
    PURCHASE_PRICES_VIEW:       'warehouse.purchase_prices.view',
    TRANSFERS_READ:    'warehouse.transfers.read',
    TRANSFERS_CREATE:  'warehouse.transfers.create',
    TRANSFERS_RECEIVE: 'warehouse.transfers.receive',
    RETURNS_READ:      'warehouse.returns.read',
    RETURNS_CREATE:    'warehouse.returns.create',
    COUNTS_READ:    'warehouse.counts.read',
    COUNTS_CREATE:  'warehouse.counts.create',
    COUNTS_APPROVE: 'warehouse.counts.approve',
    QUOTATIONS_READ:         'warehouse.quotations.read',
    QUOTATIONS_CREATE:       'warehouse.quotations.create',
    QUOTATIONS_APPROVE:      'warehouse.quotations.approve',
    QUOTATIONS_APPROVE_DISCOUNT: 'warehouse.quotations.approve_discount', // المدير التنفيذي فقط
    QUOTATIONS_EDIT_PRICES:  'warehouse.quotations.edit_prices',
    QUOTATIONS_VIEW_PRICES:  'warehouse.quotations.view_prices',
    SALES_INVOICES_READ:    'warehouse.sales_invoices.read',
    SALES_INVOICES_CREATE:  'warehouse.sales_invoices.create',
    SALES_INVOICES_APPROVE: 'warehouse.sales_invoices.approve',
    REPORTS_READ: 'warehouse.reports.read',
    PRICING_PROSTHETICS_VIEW:   'warehouse.pricing.prosthetics.view',
    PRICING_PROSTHETICS_MANAGE: 'warehouse.pricing.prosthetics.manage',
    // أمين المستودع: القطع غير المعرّفة من الأطراف والمقومات (ربط/تعريف/رفض) + إشعارها
    UNIDENTIFIED_PARTS_MANAGE: 'warehouse.unidentified_parts.manage',
  },
  CLINIC_REPORTS: {
    VIEW_CLINICAL: 'clinic.reports.view_clinical',
    VIEW_DONOR:    'clinic.reports.view_donor',
  },
  CLINIC_REFERRALS: {
    VIEW:       'clinic.referrals.view',       // عرض المصادر والزيارات
    MANAGE:     'clinic.referrals.manage',     // إضافة/تعديل/حذف المصادر
    VISITS_ADD: 'clinic.referrals.visits.add', // تسجيل زيارة
    STATS_VIEW: 'clinic.referrals.stats.view', // عرض الإحصائيات
  },
  SALES_CUSTOMERS: {
    VIEW:   'sales.customers.view',   // عرض عملاء المبيعات
    MANAGE: 'sales.customers.manage', // إضافة/تعديل/حذف عملاء المبيعات
  },
  CLINIC_PATIENT_APP: {
    ACCOUNT_MANAGE:     'clinic.patient_app.account.manage',      // إنشاء/تعديل حساب تطبيق المريض
    TAXONOMY_MANAGE:    'clinic.patient_app.taxonomy.manage',     // إدارة تصنيف التمارين
    EXERCISE_LIBRARY_MANAGE: 'clinic.patient_app.exercise_library.manage', // إدارة مكتبة التمارين
    ASSIGNMENT_CREATE:  'clinic.patient_app.assignment.create',   // إسناد تمرين لجلسة
    ASSIGNMENT_EDIT:    'clinic.patient_app.assignment.edit',     // تعديل تمرين مُسند
    ASSIGNMENT_CANCEL:  'clinic.patient_app.assignment.cancel',   // إلغاء تمرين مُسند
    EXECUTION_VIEW:     'clinic.patient_app.execution.view',      // عرض تنفيذ التمارين بالداشبورد
    CHAT_USE:           'clinic.patient_app.chat.use',            // محادثة المريض (كمعالج مسؤول)
    RATINGS_VIEW:       'clinic.patient_app.ratings.view',        // عرض تقييمات المعالجين السرية — حصراً رئيس قسم الفيزيو
  },
  DELEGATIONS: {
    MANAGE: 'delegations.manage', // عرض كل التفويضات (GET /delegations) وإلغاء تفويض يدوياً (POST /delegations/:id/revoke)
  },
  STAR_OF_MONTH: {
    VIEW:             'star_of_month.view',             // مقيّد لـsuper_admin وHR/HR_Specialist حالياً (راجعي migration 20261110000002)
    VOTE:             'star_of_month.vote',              // تصويت الزملاء — مقيّد لـsuper_admin وHR/HR_Specialist حالياً
    NOMINATE:         'star_of_month.nominate',          // إضافة مرشح HR
    MANAGER_VOTE:     'star_of_month.manager_vote',      // تصويت المدير الإداري
    CEO_VOTE:         'star_of_month.ceo_vote',          // تصويت المدير التنفيذي + حسم التعادل
    REWARD:           'star_of_month.reward',            // اختيار نوع المكافأة
    MODERATE_COMMENTS:'star_of_month.moderate_comments', // حذف تعليق — HR
  },
  CASHBOX: {
    BOXES_READ:        'cashbox.boxes.read',        // عرض الصناديق وأرصدتها
    MY_BOX_READ:       'cashbox.my_box.read',        // عرض الصندوق الذي هو أمينه وحده — لا غير
    BOXES_MANAGE:      'cashbox.boxes.manage',       // إنشاء/تعديل صندوق، تعيين الرئيسي، إدارة العملات
    TRANSACTIONS_READ:   'cashbox.transactions.read',   // عرض حركات الصندوق
    TRANSACTIONS_CREATE: 'cashbox.transactions.create', // صرف/قبض/تسليم/تعبئة
    TRANSACTIONS_DEPOSIT: 'cashbox.transactions.deposit', // إيداع/رصيد افتتاحي — المدير المالي فقط
    CEO_APPROVE:       'cashbox.ceo-approve',          // الموافقة على أمر صرف أو رفضه — المدير التنفيذي
    COUNTS_READ:   'cashbox.counts.read',   // عرض الجرد
    COUNTS_CREATE: 'cashbox.counts.create', // تسجيل جرد جديد
  },
  QUALITY: {
    ROUNDS_READ:         'quality.rounds.read',         // عرض الجولات ومرفقاتها
    ROUNDS_CREATE:       'quality.rounds.create',       // تسجيل جولة وإرفاق ملف بها
    OBSERVATIONS_READ:   'quality.observations.read',   // عرض سجل الملاحظات والمتابعات
    OBSERVATIONS_MANAGE: 'quality.observations.manage', // إضافة/تعديل ملاحظة، متابعة، إغلاق، إعادة فتح
    FILE_AUDITS_READ:    'quality.file_audits.read',    // عرض سجل تدقيق الملفات
    FILE_AUDITS_MANAGE:  'quality.file_audits.manage',  // وضع حالة أو ملاحظة على ملف
    COMPLAINTS_CREATE:   'quality.complaints.create',   // تسجيل شكوى مريض ورؤية ما سجّله
    COMPLAINTS_MANAGE:   'quality.complaints.manage',   // خدمة العملاء: رؤية الكل، تواصل، تحويل، إغلاق بعد التبرير
    COMPLAINTS_REVIEW:   'quality.complaints.review',   // الجودة: رؤية المحوّلة وكتابة ملاحظات
    COMPLAINTS_CLOSE:    'quality.complaints.close',    // إغلاق شكوى فيها استدعاء — للشخص المخوّل
    SUGGESTIONS_CREATE:  'quality.suggestions.create',  // تقديم مقترح ورؤية ما قدّمه
    SUGGESTIONS_READ:    'quality.suggestions.read',    // عرض كل المقترحات
    SUGGESTIONS_MANAGE:  'quality.suggestions.manage',  // ملاحظة الجودة وتغيير حالة المقترح
    DASHBOARD_READ:      'quality.dashboard.read',      // فتح لوحة مؤشرات الجودة (كل جزء بصلاحية قراءته)
  },
  WHATSAPP: {
    MANAGE: 'whatsapp.manage', // عرض حالة الاتصال/QR وتسجيل الخروج — super_admin فقط حالياً
  },
} as const;

// ── Type Helpers ──────────────────────────────────────────────────────────────

type ExtractValues<T> = T extends Record<string, infer U>
  ? U extends string ? U : ExtractValues<U>
  : never;

/** Union type of every valid permission string */
export type PermissionName = ExtractValues<typeof PERMISSIONS>;

/** Returns all permission strings as an array */
export function getAllPermissions(): PermissionName[] {
  const result: string[] = [];
  function traverse(obj: any) {
    for (const key in obj) {
      if (typeof obj[key] === 'string') result.push(obj[key]);
      else if (typeof obj[key] === 'object') traverse(obj[key]);
    }
  }
  traverse(PERMISSIONS);
  return result as PermissionName[];
}

export const PERMISSION_MODULES = {
  USERS:       'users',
  EMPLOYEES:   'employees',
  DEPARTMENTS: 'departments',
  ROLES:       'roles',
  LEAVES:      'leaves',
  ATTENDANCE:  'attendance',
  EVALUATION:  'evaluation',
  REQUESTS:    'requests',
  JOBS:        'jobs',
  CUSTODIES:   'custodies',
  CLINIC:      'clinic',
} as const;
