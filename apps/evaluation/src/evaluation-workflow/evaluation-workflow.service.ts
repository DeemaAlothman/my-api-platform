import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  CategoryWeights,
  FINAL_WEIGHTS,
  SCORED_CATEGORIES,
  SUSPENDED_CATEGORY,
  ScoringSnapshot,
  PeriodType,
  CATEGORY_LABELS,
  findEmptyWeightedCategories,
  parseCategoryWeights,
} from './scoring';

type Tx = Prisma.TransactionClient;

export type EvaluationStep = 'SELF' | 'MANAGER' | 'PEER' | 'HR' | 'CEO';

export interface EmployeeSummary {
  id: string;
  firstNameAr: string;
  lastNameAr: string;
  firstNameEn: string | null;
  lastNameEn: string | null;
  employeeNumber: string;
}

export const PERM_HR_REVIEW = 'evaluation:forms:hr-review';
export const PERM_CEO = 'evaluation:forms:gm-approval';
export const PERM_VIEW_ALL = 'evaluation:forms:view-all';

// حالات المسار السابق لتقييم لم يكتمل
const LEGACY_IN_PROGRESS = [
  'SELF_SUBMITTED',
  'PENDING_MANAGER',
  'MANAGER_SUBMITTED',
  'PENDING_HR_REVIEW',
  'HR_REVIEWED',
  'PENDING_GM_APPROVAL',
] as const;

@Injectable()
export class EvaluationWorkflowService {
  private readonly logger = new Logger(EvaluationWorkflowService.name);

  constructor(private readonly prisma: PrismaService) {}

  // ─── القفل والتحقق من الفترة ─────────────────────────────────────────────

  /** يقفل النموذج حتى نهاية المعاملة: لا تتداخل خطوتان متزامنتان على التقييم نفسه. */
  async lockForm(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT id FROM evaluation."EvaluationForm" WHERE id = ${id} FOR UPDATE`;
    const form = await tx.evaluationForm.findUnique({
      where: { id },
      include: { period: { include: { snapshot: true } } },
    });
    if (!form) throw new NotFoundException('التقييم غير موجود');
    return form;
  }

  /** يُرجع نسخة الأوزان المحفوظة، ويرفض إن لم تكن الفترة مفتوحة ومفعَّلة. */
  requireOpenPeriod(period: { status: string; snapshot: unknown }): ScoringSnapshot {
    if (period.status === 'DRAFT') throw new BadRequestException('فترة التقييم لم تُفتح بعد');
    if (period.status === 'CLOSED') throw new BadRequestException('فترة التقييم مغلقة');
    if (!period.snapshot) {
      throw new BadRequestException('فترة التقييم بانتظار تحديد أوزان الفئات من الموارد البشرية');
    }
    return period.snapshot as ScoringSnapshot;
  }

  /** خطوات المسار الكامل لا وجود لها في التقييم الدوري. */
  assertFull360(period: { type: string }) {
    if (period.type === 'MANAGER_ONLY') {
      throw new BadRequestException('هذا تقييم دوري يقيّم فيه المدير المباشر فقط، وهذه الخطوة ليست جزءاً منه');
    }
  }

  // ─── تفعيل الفترة ────────────────────────────────────────────────────────

  async assertWeightsMatchCriteria(tx: Tx, weights: CategoryWeights) {
    const criteria = await tx.evaluationCriteria.findMany({ where: { isActive: true } });
    const empty = findEmptyWeightedCategories(weights, criteria);
    if (empty.length > 0) {
      throw new BadRequestException(
        `لا معايير في فئة ${empty.map((c) => CATEGORY_LABELS[c]).join('، ')}، فيجب أن يكون وزنها 0`,
      );
    }
    return criteria;
  }

  /**
   * يحفظ نسخة ثابتة من الأوزان والمعايير. فترةٌ لها نسخة تبقى عليها ولو أُعيد فتحها،
   * وإلا تغيّرت نتائجُ من قُيِّم قبل الإغلاق.
   */
  async ensureSnapshot(tx: Tx, periodId: string) {
    const period = await tx.evaluationPeriod.findUniqueOrThrow({
      where: { id: periodId },
      include: { snapshot: true },
    });
    if (period.snapshot) return;

    if (!period.categoryWeights) {
      throw new BadRequestException('حدّد أوزان الفئات (categoryWeights) قبل فتح الفترة');
    }
    const weights = parseCategoryWeights(period.categoryWeights);
    if (typeof weights === 'string') throw new BadRequestException(weights);

    const criteria = await this.assertWeightsMatchCriteria(tx, weights);

    // معيارٌ خارج الفئات المعتمدة كان سيسقط من الحساب بصمت
    const accepted: string[] = [...SCORED_CATEGORIES, SUSPENDED_CATEGORY];
    const unclassified = criteria.filter((c) => !accepted.includes(c.category));
    if (unclassified.length > 0) {
      throw new BadRequestException(
        `صنّف هذه المعايير ضمن الأداء أو المهارات أو السلوك أو الأهداف، أو عطّلها: ${unclassified
          .map((c) => c.nameAr)
          .join('، ')}`,
      );
    }

    const legacy = await tx.evaluationForm.count({
      where: { periodId, status: { in: [...LEGACY_IN_PROGRESS] } },
    });
    if (legacy > 0) {
      throw new BadRequestException(
        `في هذه الفترة ${legacy} تقييم بدأ على المسار القديم ولم يكتمل، ويلزم معالجته قبل تفعيل المسار الجديد`,
      );
    }

    const scored = criteria.filter((c) => (SCORED_CATEGORIES as readonly string[]).includes(c.category));
    await tx.evaluationPeriodSnapshot.create({
      data: {
        periodId,
        categoryWeights: { ...weights },
        criteria: scored.map((c) => ({
          id: c.id,
          category: c.category,
          weight: c.weight,
          maxScore: c.maxScore,
        })),
        finalWeights: { ...FINAL_WEIGHTS[period.type] },
      },
    });

    // نماذج أُنشئت قبل إضافة معيار: تُكمَل أقسامها، ولا يُحذف منها شيء
    const forms = await tx.evaluationForm.findMany({
      where: { periodId, status: { in: ['PENDING_SELF', 'MANAGER_EVALUATION'] } },
      select: { id: true },
    });
    if (forms.length > 0) {
      await tx.evaluationSection.createMany({
        data: forms.flatMap((f) => scored.map((c) => ({ formId: f.id, criteriaId: c.id }))),
        skipDuplicates: true,
      });
    }
  }

  /** الحقول الأولى لنموذج جديد حسب نوع الفترة. */
  initialStage(type: PeriodType) {
    return { status: type === 'MANAGER_ONLY' ? ('MANAGER_EVALUATION' as const) : ('PENDING_SELF' as const) };
  }

  /** معايير نموذج جديد: من نسخة الفترة إن وُجدت، وإلا المعايير الفعّالة. */
  async criteriaIdsForNewForm(periodId: string): Promise<string[]> {
    const snapshot = await this.prisma.evaluationPeriodSnapshot.findUnique({ where: { periodId } });
    if (snapshot) return (snapshot as unknown as ScoringSnapshot).criteria.map((c) => c.id);
    const criteria = await this.prisma.evaluationCriteria.findMany({
      where: { isActive: true },
      orderBy: { displayOrder: 'asc' },
      select: { id: true },
    });
    return criteria.map((c) => c.id);
  }

  // ─── الأشخاص ─────────────────────────────────────────────────────────────

  async employeeIdOf(userId: string): Promise<string | null> {
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM users.employees WHERE "userId" = ${userId} AND "deletedAt" IS NULL LIMIT 1`;
    return rows[0]?.id ?? null;
  }

  async employeesByIds(ids: string[]): Promise<Map<string, EmployeeSummary>> {
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.$queryRaw<EmployeeSummary[]>`
      SELECT id, "firstNameAr", "lastNameAr", "firstNameEn", "lastNameEn", "employeeNumber"
      FROM users.employees WHERE id = ANY(${[...new Set(ids)]}::text[])`;
    return new Map(rows.map((r) => [r.id, r]));
  }

  async employeeName(employeeId: string): Promise<string> {
    const e = (await this.employeesByIds([employeeId])).get(employeeId);
    return e ? `${e.firstNameAr} ${e.lastNameAr}`.replace(/\s+/g, ' ').trim() : 'الموظف';
  }

  /** المقيّم المسجَّل على النموذج إن كان حسابه فعّالاً، وإلا المدير المباشر الحالي. */
  async resolveManagerUserId(
    tx: Tx | PrismaService,
    form: { employeeId: string; evaluatorId: string | null },
  ): Promise<string | null> {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT u.id FROM users.users u
      LEFT JOIN users.employees m ON m."userId" = u.id AND m."deletedAt" IS NULL
      WHERE u.status::text = 'ACTIVE' AND u."deletedAt" IS NULL
        AND (
          u.id = ${form.evaluatorId}
          OR m.id = (SELECT e."managerId" FROM users.employees e WHERE e.id = ${form.employeeId})
        )
        AND u.id IS DISTINCT FROM (SELECT e."userId" FROM users.employees e WHERE e.id = ${form.employeeId})
      ORDER BY (u.id IS NOT DISTINCT FROM ${form.evaluatorId}) DESC
      LIMIT 1`;
    return rows[0]?.id ?? null;
  }

  /** الزملاء: الموظفون النشطون تحت المدير المباشر نفسه، ومعهم المدير الذي قيّم. */
  async resolvePeerUserIds(tx: Tx, employeeId: string, managerUserId: string): Promise<string[]> {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT u.id
      FROM users.employees e
      JOIN users.users u ON u.id = e."userId"
      WHERE e."managerId" = (SELECT x."managerId" FROM users.employees x WHERE x.id = ${employeeId})
        AND e.id <> ${employeeId}
        AND e."deletedAt" IS NULL
        AND e."employmentStatus"::text = 'ACTIVE'
        AND u.status::text = 'ACTIVE' AND u."deletedAt" IS NULL`;
    return [...new Set([...rows.map((r) => r.id), managerUserId])];
  }

  async peerStageDays(tx: Tx | PrismaService = this.prisma): Promise<number> {
    const s = await tx.evaluationSettings.findUnique({ where: { id: 1 } });
    return s?.peerStageDays ?? 7;
  }

  // ─── الإشعارات ───────────────────────────────────────────────────────────

  private async usersWithPermission(permission: string): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT DISTINCT u.id FROM users.users u
      JOIN users.user_roles ur ON ur."userId" = u.id
      JOIN users.role_permissions rp ON rp."roleId" = ur."roleId"
      JOIN users.permissions p ON p.id = rp."permissionId"
      WHERE p.name = ${permission} AND u.status::text = 'ACTIVE' AND u."deletedAt" IS NULL`;
    return rows.map((r) => r.id);
  }

  // النوع GENERAL والتمييز في data.type، كباقي إشعارات النظام: قيمةٌ جديدة في نوع
  // الإشعار بقاعدة users تكسر قراءة الإشعارات كلها حتى تُحدَّث تلك الخدمة.
  private async insert(
    rows: Array<{ userId: string; formId: string | null }>,
    step: EvaluationStep | 'MANAGER_EVALUATION' | 'COMPLETED',
    title: string,
    message: string,
  ): Promise<void> {
    if (rows.length === 0) return;
    await this.prisma.$executeRaw`
      INSERT INTO users.notifications
        (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", data, "isRead", "createdAt")
      SELECT gen_random_uuid()::text, t.user_id, 'GENERAL'::users."NotificationType",
             ${title}, ${title}, ${message}, ${message},
             jsonb_build_object('type', 'EVALUATION_STEP', 'formId', NULLIF(t.form_id, ''), 'step', ${step}::text),
             false, NOW()
      FROM unnest(${rows.map((r) => r.userId)}::text[], ${rows.map((r) => r.formId ?? '')}::text[]) AS t(user_id, form_id)`;
  }

  /** فشل الإشعار لا يُبطل خطوةً حُفظت، لكنه يُسجَّل. */
  private async safely(job: () => Promise<void>): Promise<void> {
    try {
      await job();
    } catch (e) {
      this.logger.error(`evaluation notification failed: ${(e as Error)?.message ?? e}`);
    }
  }

  /** «قيّم نفسك» لأصحاب النماذج التي تنتظر التقييم الذاتي. */
  async notifySelf(where: { periodId?: string; formIds?: string[] }) {
    await this.safely(async () => {
      const forms = await this.prisma.evaluationForm.findMany({
        where: {
          status: 'PENDING_SELF',
          period: { status: 'OPEN', snapshot: { isNot: null } },
          ...(where.periodId ? { periodId: where.periodId } : {}),
          ...(where.formIds ? { id: { in: where.formIds } } : {}),
        },
        select: { id: true, employeeId: true },
      });
      if (forms.length === 0) return;
      const users = await this.prisma.$queryRaw<Array<{ id: string; userId: string }>>`
        SELECT e.id, e."userId" FROM users.employees e
        JOIN users.users u ON u.id = e."userId"
        WHERE e.id = ANY(${forms.map((f) => f.employeeId)}::text[])
          AND e."deletedAt" IS NULL AND e."employmentStatus"::text NOT IN ('TERMINATED', 'INACTIVE')
          AND u.status::text = 'ACTIVE' AND u."deletedAt" IS NULL`;
      const userOf = new Map(users.map((u) => [u.id, u.userId]));
      const rows = forms.flatMap((f) => {
        const userId = userOf.get(f.employeeId);
        return userId ? [{ userId, formId: f.id }] : [];
      });
      await this.insert(rows, 'SELF', 'تقييم الأداء', 'بدأت فترة التقييم: قيّم نفسك');
    });
  }

  /** الفترة بدأت (أو تفعّلت): يُبلَّغ من عليه الخطوة الأولى حسب نوعها. */
  async notifyPeriodStarted(periodId: string) {
    await this.notifySelf({ periodId });
    await this.notifyPeriodicManagers({ periodId });
  }

  /** نماذج أُضيفت إلى فترة، ولا يُبلَّغ أحد إن لم تكن مفتوحة ومفعَّلة. */
  async notifyFormsCreated(formIds: string[]) {
    await this.notifySelf({ formIds });
    await this.notifyPeriodicManagers({ formIds });
  }

  /** الدوري: إشعار واحد لكل مدير بعدد موظفيه، لا إشعار عن كل موظف. */
  private async notifyPeriodicManagers(where: { periodId?: string; formIds?: string[] }) {
    await this.safely(async () => {
      const forms = await this.prisma.evaluationForm.findMany({
        where: {
          status: 'MANAGER_EVALUATION',
          evaluatorId: { not: null },
          period: { type: 'MANAGER_ONLY', status: 'OPEN', snapshot: { isNot: null } },
          ...(where.periodId ? { periodId: where.periodId } : {}),
          ...(where.formIds ? { id: { in: where.formIds } } : {}),
        },
        select: { evaluatorId: true, period: { select: { nameAr: true } } },
      });
      const counts = new Map<string, number>();
      for (const f of forms) counts.set(f.evaluatorId!, (counts.get(f.evaluatorId!) ?? 0) + 1);
      for (const [userId, count] of counts) {
        await this.insert(
          [{ userId, formId: null }],
          'MANAGER_EVALUATION',
          'التقييم الدوري لموظفيك',
          `${forms[0].period.nameAr}: عدد الموظفين المطلوب منك تقييمهم ${count}`,
        );
      }
    });
  }

  /** الدوري اكتمل: الموارد البشرية للاطلاع، والموظف لأن نتيجته صارت متاحة. */
  async notifyPeriodicCompleted(formId: string, employeeId: string) {
    await this.safely(async () => {
      const name = await this.employeeName(employeeId);
      const hr = await this.usersWithPermission(PERM_HR_REVIEW);
      const owner = await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT u.id FROM users.employees e JOIN users.users u ON u.id = e."userId"
        WHERE e.id = ${employeeId} AND e."deletedAt" IS NULL
          AND u.status::text = 'ACTIVE' AND u."deletedAt" IS NULL`;
      const ownerId = owner[0]?.id;
      await this.insert(
        hr.filter((userId) => userId !== ownerId).map((userId) => ({ userId, formId })),
        'COMPLETED',
        'اكتمل تقييم دوري',
        `أنهى المدير المباشر التقييم الدوري للموظف ${name}`,
      );
      await this.insert(
        ownerId ? [{ userId: ownerId, formId }] : [],
        'COMPLETED',
        'نتيجة تقييمك الدوري',
        'نتيجة تقييمك الدوري متاحة الآن',
      );
    });
  }

  async notifyManager(formId: string, employeeId: string, managerUserId: string) {
    await this.safely(async () => {
      const name = await this.employeeName(employeeId);
      await this.insert([{ userId: managerUserId, formId }], 'MANAGER', 'تقييم موظف', `قيّم الموظف ${name}`);
    });
  }

  async notifyPeers(formId: string, employeeId: string, userIds: string[], reminder = false) {
    await this.safely(async () => {
      const name = await this.employeeName(employeeId);
      await this.insert(
        userIds.map((userId) => ({ userId, formId })),
        'PEER',
        reminder ? 'تذكير: تقييم زميل' : 'تقييم زميل',
        reminder ? `تذكير: لم تقيّم زميلك ${name} بعد` : `قيّم زميلك ${name}`,
      );
    });
  }

  async notifyHr(formId: string, employeeId: string) {
    await this.safely(async () => {
      const name = await this.employeeName(employeeId);
      const users = await this.usersWithPermission(PERM_HR_REVIEW);
      await this.insert(
        users.map((userId) => ({ userId, formId })),
        'HR',
        'تقييم بانتظار الموارد البشرية',
        `قيّم الموظف ${name}`,
      );
    });
  }

  async notifyCeo(formId: string, employeeId: string) {
    await this.safely(async () => {
      const name = await this.employeeName(employeeId);
      const users = await this.usersWithPermission(PERM_CEO);
      await this.insert(
        users.map((userId) => ({ userId, formId })),
        'CEO',
        'تقييم بانتظار توصيتك',
        `اكتب توصيتك على تقييم الموظف ${name}`,
      );
    });
  }

  async notifyCompleted(formId: string, employeeId: string, recommendation: string) {
    await this.safely(async () => {
      const name = await this.employeeName(employeeId);
      const users = await this.usersWithPermission(PERM_HR_REVIEW);
      await this.insert(
        users.map((userId) => ({ userId, formId })),
        'COMPLETED',
        'اكتمل تقييم موظف',
        `اكتمل تقييم ${name}. توصية المدير التنفيذي: ${recommendation}. يرجى اتخاذ الإجراء اللازم`,
      );
    });
  }

  async notifyPeerOverdue(formId: string, employeeId: string, done: number, total: number) {
    const name = await this.employeeName(employeeId);
    const users = await this.usersWithPermission(PERM_HR_REVIEW);
    await this.insert(
      users.map((userId) => ({ userId, formId })),
      'PEER',
      'انتهت مهلة تقييم الزملاء',
      `انتهت مهلة تقييم زملاء ${name}، وقيّم ${done} من ${total}. يمكنك تذكيرهم أو إقفال المرحلة`,
    );
  }
}
