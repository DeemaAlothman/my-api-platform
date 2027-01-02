import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export type ApproverRole = 'FINANCE_OFFICER' | 'CEO' | 'REQUESTER' | 'ACCOUNTANT' | 'RECIPIENT' | 'REVISION';
export type ApprovalKind = 'DISBURSEMENT' | 'CANCELLATION';

export const CEO_APPROVE_PERMISSION = 'cashbox.ceo-approve';

/**
 * مسمَّى المسؤول المالي والمحاسب — بالرمز لا بالاسم ولا بمعرِّف الشخص: من يَشغل
 * المنصبَ يُوقِّع، فإن تبدَّل شاغلُه مشى المسارُ بلا تعديلِ كودٍ ولا نشرة.
 *
 * ويُقرَآن من البيئة بقيمتين افتراضيتين هما الرمزان القائمان: فإن أُعيد ترقيمُ
 * المسمَّيات يوماً كُتِب المتغيِّرُ في `docker-compose` وأُعيد تشغيلُ الخدمة، ولا
 * يُنتظَر بناءُ صورةٍ جديدةٍ لأجلِ سطرٍ من نص.
 */
const FINANCE_OFFICER_JOB_CODE = process.env.CASHBOX_FINANCE_OFFICER_JOB_CODE || 'VTX-JTL-000009';
const ACCOUNTANT_JOB_CODE = process.env.CASHBOX_ACCOUNTANT_JOB_CODE || 'VTX-JTL-000046';

const JOB_CODE_BY_ROLE: Partial<Record<ApproverRole, string>> = {
  FINANCE_OFFICER: FINANCE_OFFICER_JOB_CODE,
  ACCOUNTANT: ACCOUNTANT_JOB_CODE,
};

const ROLE_LABEL_AR: Record<ApproverRole, string> = {
  FINANCE_OFFICER: 'المسؤول المالي',
  CEO: 'المدير التنفيذي',
  REQUESTER: 'طالب أمر الصرف',
  ACCOUNTANT: 'المحاسب',
  RECIPIENT: 'الموظف المستلم',
  REVISION: 'منشئ أمر الصرف',
};

/**
 * ترتيبُ المسار كما طُلِب: المسؤولُ المالي، ثم المديرُ التنفيذي، ثم يَرجع إلى
 * طالبِ الأمر، ثم المحاسب. والمسارُ واحدٌ للموافقة على الأمر وللموافقة على
 * إلغائه: «نفس البروسس».
 *
 * ولا تُقفَز خطوةٌ لأن صاحبَها هو الطالبُ نفسُه: من جَمَع منصبين يُوقِّع مرتين،
 * وقفزُ توقيعٍ يُخفي أن المنصبَين في يدٍ واحدة — وذلك عينُ ما يُراجَع لاحقاً.
 */
export const APPROVAL_CHAIN: ReadonlyArray<{ stepOrder: number; approverRole: ApproverRole }> = [
  { stepOrder: 1, approverRole: 'FINANCE_OFFICER' },
  { stepOrder: 2, approverRole: 'CEO' },
  { stepOrder: 3, approverRole: 'REQUESTER' },
  { stepOrder: 4, approverRole: 'ACCOUNTANT' },
];

export const LAST_STEP_ORDER = APPROVAL_CHAIN[APPROVAL_CHAIN.length - 1].stepOrder;

@Injectable()
export class ApprovalChainService {
  // استعلامُ الأهليةِ فشلُه يُرجِع «لا أحد»، و«لا أحد» يُقرَأ منصباً فاضياً لا
  // عُطلاً — فالمسارُ يَقف ولا يَشكو. فيُكتَب كلُّ فشلٍ هنا بنصِّه: من يَفتح
  // سجلَّ الخدمة يَجد السببَ مكتوباً، لا يُخمِّنه.
  private readonly logger = new Logger(ApprovalChainService.name);

  constructor(private readonly prisma: PrismaService) {}

  roleLabel(role: ApproverRole | string): string {
    return ROLE_LABEL_AR[role as ApproverRole] ?? String(role);
  }

  kindLabel(kind: ApprovalKind | string): string {
    return kind === 'CANCELLATION' ? 'إلغاء أمر الصرف' : 'أمر الصرف';
  }

  /** أصحابُ صلاحيةٍ ما — يُستعمَل للمدير التنفيذي، ولفحص الصلاحية الإدارية. */
  async usersWithPermission(permission: string): Promise<string[]> {
    const rows = await this.prisma.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT DISTINCT u.id
       FROM users.users u
       JOIN users.user_roles ur       ON ur."userId" = u.id
       JOIN users.role_permissions rp ON rp."roleId" = ur."roleId"
       JOIN users.roles r             ON r.id = ur."roleId" AND r."deletedAt" IS NULL
       JOIN users.permissions p       ON p.id = rp."permissionId"
       WHERE p.name = $1 AND u."deletedAt" IS NULL`,
      permission,
    ).catch((e) => {
      this.logger.error(`فشل استعلام أصحاب الصلاحية ${permission}: ${e?.message ?? e}`);
      return [] as Array<{ id: string }>;
    });
    return rows.map((r) => r.id);
  }

  /** حاملو دور CEO الفعلي والمؤهلون لفتح إشعار الاطلاع. */
  async ceoUserIds(): Promise<string[]> {
    const rows = await this.prisma.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT DISTINCT u.id
       FROM users.users u
       JOIN users.user_roles ur ON ur."userId" = u.id
       JOIN users.roles r ON r.id = ur."roleId" AND r."deletedAt" IS NULL
       WHERE r.name = 'CEO' AND u."deletedAt" IS NULL AND u.status::text = 'ACTIVE'
         AND EXISTS (
           SELECT 1
           FROM users.user_roles allowed
           JOIN users.roles ar ON ar.id = allowed."roleId" AND ar."deletedAt" IS NULL
           JOIN users.role_permissions rp ON rp."roleId" = ar.id
           JOIN users.permissions p ON p.id = rp."permissionId"
           WHERE allowed."userId" = u.id AND p.name = $1
         )`,
      CEO_APPROVE_PERMISSION,
    );
    return rows.map((r) => r.id);
  }

  async resolveRecipientEmployees(employeeIds: string[]): Promise<Array<{
    employeeId: string; userId: string | null; isCeo: boolean;
  }>> {
    if (!employeeIds.length) return [];
    return this.prisma.$queryRawUnsafe<Array<{
      employeeId: string; userId: string | null; isCeo: boolean;
    }>>(
      `SELECT e.id AS "employeeId", u.id AS "userId", EXISTS (
         SELECT 1
         FROM users.user_roles ur
         JOIN users.roles r ON r.id = ur."roleId" AND r."deletedAt" IS NULL
         WHERE ur."userId" = u.id AND r.name = 'CEO'
       ) AS "isCeo"
       FROM users.employees e
       LEFT JOIN users.users u ON u.id = e."userId" AND u."deletedAt" IS NULL
         AND u.status::text = 'ACTIVE'
         AND e."employmentStatus"::text NOT IN ('TERMINATED', 'INACTIVE', 'SUSPENDED')
       WHERE e.id = ANY($1::text[]) AND e."deletedAt" IS NULL`,
      employeeIds,
    );
  }

  /**
   * أصحابُ مسمَّى وظيفيٍّ بعينه، بمعرِّفِ المستخدم لا الموظف: الإشعارُ يُرسَل
   * للمستخدم، ومن لا حسابَ له لا يُشعَر ولا يُوقِّع.
   *
   * ويُستثنى المنتهيةُ خدمتُهم والموقوفون والمعطَّلون — توقيعُهم ليس توقيعَ
   * المنصب.
   *
   * والاستثناءُ بالاسم لا بالقائمة البيضاء، و`::text` لا مقارنةً بالنوع: النوعُ
   * في قاعدة البيانات أربعُ قيمٍ فقط ('ACTIVE','INACTIVE','SUSPENDED',
   * 'TERMINATED')، وملفُّ المخطَّط يَذكُر خامسةً لم يُضِفها ترحيلٌ قطّ. فمقارنةُ
   * قيمةٍ ليست في النوع تَرفع خطأً يَبتلعه `catch` فيَرجع فارغاً — فيَقف المسارُ
   * عند أولِ خطوةٍ ويُقال إن المنصبَ فاضٍ وهو مشغول. والقالبُ إلى نصٍّ يَجعلها
   * مقارنةَ نصٍّ بنصٍّ لا يَفحصها المحرِّك، فلا تَنكسر وإن تبدَّل النوعُ يوماً.
   *
   * والاستثناءُ بالاسم كذلك يَجعل أيَّ حالةٍ تُستحدَث لاحقاً (كإجازةٍ) مؤهَّلةً
   * بالأصل: من في إجازةٍ يبقى شاغلَ منصبه، وحجبُه يَحبِس المالَ أسبوعاً بلا
   * سببٍ ظاهرٍ لأحد.
   */
  private async usersWithJobTitleCode(code: string): Promise<string[]> {
    const rows = await this.prisma.$queryRawUnsafe<Array<{ userId: string }>>(
      `SELECT DISTINCT e."userId"
       FROM users.employees e
       JOIN users.job_titles jt ON jt.id = e."jobTitleId" AND jt."deletedAt" IS NULL
       JOIN users.users u       ON u.id = e."userId" AND u."deletedAt" IS NULL
       WHERE jt.code = $1
         AND e."deletedAt" IS NULL
         AND e."userId" IS NOT NULL
         AND e."employmentStatus"::text NOT IN ('TERMINATED', 'INACTIVE', 'SUSPENDED')`,
      code,
    ).catch((e) => {
      this.logger.error(`فشل استعلام شاغلي المسمى ${code}: ${e?.message ?? e}`);
      return [] as Array<{ userId: string }>;
    });
    return rows.map((r) => r.userId).filter(Boolean);
  }

  /**
   * من يحقُّ له البتُّ في خطوةٍ بهذا الدور. والطالبُ واحدٌ بعينه، والباقون
   * جماعةٌ: أيُّ واحدٍ منهم يُوقِّع عن منصبه، ولا يُنتظَر شخصٌ محدَّدٌ منهم.
   */
  async eligibleUserIds(
    role: ApproverRole, requesterUserId: string, assigneeUserId?: string | null,
  ): Promise<string[]> {
    if (role === 'REQUESTER' || role === 'REVISION') return requesterUserId ? [requesterUserId] : [];
    if (role === 'RECIPIENT') return assigneeUserId ? [assigneeUserId] : [];
    if (role === 'CEO') return this.usersWithPermission(CEO_APPROVE_PERMISSION);
    const code = JOB_CODE_BY_ROLE[role];
    return code ? this.usersWithJobTitleCode(code) : [];
  }

  async isEligible(
    role: ApproverRole, userId: string, requesterUserId: string, assigneeUserId?: string | null,
  ): Promise<boolean> {
    if (!userId) return false;
    const ids = await this.eligibleUserIds(role, requesterUserId, assigneeUserId);
    return ids.includes(userId);
  }

  /**
   * هل هذا المستخدمُ طرفٌ في المسار أصلاً — بأيِّ دورٍ من أدواره الأربعة؟
   *
   * ويُستعمَل لإذنِ القراءة: المحاسبُ يَفتح الأمرَ قبل أن يَصل دورُه ليَرى ما
   * قادمٌ عليه، ولا يُطلَب لذلك أن يُمنَح قراءةَ حركاتِ الصناديق كلِّها.
   */
  async isAnyChainRole(userId: string, requesterUserId: string): Promise<boolean> {
    if (!userId) return false;
    for (const { approverRole } of APPROVAL_CHAIN) {
      if (await this.isEligible(approverRole, userId, requesterUserId)) return true;
    }
    return false;
  }

  /**
   * الرمزُ الذي يُعرَف به كلُّ دورٍ — يُذكَر في رسالة الخطأ وفي سجل التدقيق،
   * ليُعرَف لماذا لم يُشعَر أحدٌ بخطوةٍ إن خلا منصبُها.
   */
  describeRoleSource(role: ApproverRole): string {
    if (role === 'REQUESTER' || role === 'REVISION') return 'طالب الأمر';
    if (role === 'RECIPIENT') return 'الموظف المحدد في خطوة الاستلام';
    if (role === 'CEO') return `صلاحية ${CEO_APPROVE_PERMISSION}`;
    return `المسمى الوظيفي ${JOB_CODE_BY_ROLE[role]}`;
  }

  /**
   * فتحُ المسار: تُنشَأ خطواتُه الأربعُ دفعةً واحدة بحالة PENDING.
   *
   * ويُستدعى داخل معاملةِ إنشاءِ الأمر نفسِها، فأمرٌ أُنشئ بلا خطوات لا يَقع:
   * كان سيَصير طلباً معلَّقاً لا يَقدر أحدٌ على البتِّ فيه ولا على إلغائه.
   *
   * و`skipDuplicates` لأن القيدَ الفريدَ على (الأمر، المسار، المحاولة، الرتبة)
   * يَرفض التكرار: فتحٌ ثانٍ للمحاولة نفسِها لا يُنشِئ خطواتٍ موازيةً تُوقَّع مرتين.
   */
  async createSteps(
    tx: { cashApprovalStep: any },
    transactionId: string,
    kind: ApprovalKind,
    attempt: number,
    // خطوةُ المدير التنفيذي تُولَد موقَّعةً حين يكون قد وافق على المبلغ نفسِه في طلب
    // الصيانة: تُحتسَب موافقتُه باسمه وتاريخها، فلا يُسأل مرتين ولا يَختفي توقيعُه
    ceoApproval?: { reviewedBy: string; reviewedAt: Date; notes: string },
  ) {
    await tx.cashApprovalStep.createMany({
      data: APPROVAL_CHAIN.map((s) => ({
        transactionId,
        kind,
        attempt,
        stepOrder: s.stepOrder,
        approverRole: s.approverRole,
        status: 'PENDING' as const,
        ...(ceoApproval && s.approverRole === 'CEO' ? { ...ceoApproval, status: 'APPROVED' as const } : {}),
      })),
      skipDuplicates: true,
    });
  }

  /**
   * رقمُ المحاولة التالية لمسارٍ على أمرٍ بعينه — واحدٌ إن لم يُفتَح قبلَها شيء.
   *
   * ويُقرأ من الخطوات نفسِها لا من عدّادٍ على الأمر: الخطواتُ هي الحقيقةُ، وعدّادٌ
   * موازٍ قد يَتخلَّف عنها فتُفتَح محاولةٌ برقمٍ مأخوذٍ فيُرفَض إنشاؤها بصمت.
   */
  async nextAttempt(transactionId: string, kind: ApprovalKind): Promise<number> {
    const last = await this.prisma.cashApprovalStep.aggregate({
      where: { transactionId, kind },
      _max: { attempt: true },
    });
    return (last?._max?.attempt ?? 0) + 1;
  }

  /** خطواتُ صفحةٍ كاملةٍ من الأوامر دفعةً واحدة، لا استعلاماً لكل سطر. */
  async stepsByTransaction(transactionIds: string[]): Promise<Map<string, any[]>> {
    const byTx = new Map<string, any[]>();
    if (!transactionIds.length) return byTx;
    const rows = await this.prisma.cashApprovalStep.findMany({
      where: { transactionId: { in: transactionIds } },
      orderBy: [{ kind: 'asc' }, { attempt: 'asc' }, { stepOrder: 'asc' }],
    });
    for (const r of rows) {
      const list = byTx.get(r.transactionId) ?? [];
      list.push(r);
      byTx.set(r.transactionId, list);
    }
    return byTx;
  }
}
