import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { SaveSelfEvaluationDto } from './dto/save-self-evaluation.dto';
import { SaveManagerEvaluationDto } from './dto/save-manager-evaluation.dto';
import { HRReviewDto } from './dto/hr-review.dto';
import { GMApprovalDto } from './dto/gm-approval.dto';
import { CreateEvaluationFormDto } from './dto/create-evaluation-form.dto';
import type { CurrentUser } from '@shared/auth';
import { Prisma } from '@prisma/client';
import {
  EvaluationStep,
  EvaluationWorkflowService,
  PERM_CEO,
  PERM_HR_REVIEW,
  PERM_VIEW_ALL,
} from '../evaluation-workflow/evaluation-workflow.service';
import {
  ScoringSnapshot,
  computeCategoryScores,
  computeFinal,
  computePeerTotal,
  computeTotal,
  ratingOf,
} from '../evaluation-workflow/scoring';
import { toAnonymousPeer } from '../peer-evaluations/anonymous-peer';

const FORM_INCLUDE = {
  period: { include: { snapshot: true } },
  sections: {
    include: { criteria: true },
    orderBy: { criteria: { displayOrder: 'asc' } },
  },
  goals: true,
  peerEvaluations: { orderBy: { id: 'asc' } }, // لا بترتيب الإرسال: الترتيب يدلّ على صاحبه
  peerAssignments: true,
} satisfies Prisma.EvaluationFormInclude;

type FullForm = Prisma.EvaluationFormGetPayload<{ include: typeof FORM_INCLUDE }>;

const HIDDEN_MANAGER = {
  managerScore: null,
  totalManagerScore: null,
  managerComments: null,
  managerStrengths: null,
  managerWeaknesses: null,
  managerRecommendations: null,
};

const HIDDEN_RESULTS = {
  totalPeerScore: null,
  hrScore: null,
  hrReviewedBy: null,
  hrReviewedAt: null,
  hrComments: null,
  hrRecommendation: null,
  gmApprovedBy: null,
  gmApprovedAt: null,
  gmStatus: null,
  gmComments: null,
  finalScore: null,
  finalRating: null,
};

@Injectable()
export class EvaluationFormsService {
  constructor(
    private prisma: PrismaService,
    private workflow: EvaluationWorkflowService,
  ) {}

  async create(dto: CreateEvaluationFormDto) {
    // Check if period exists
    const period = await this.prisma.evaluationPeriod.findUnique({
      where: { id: dto.periodId },
    });

    if (!period) {
      throw new NotFoundException(`Period with ID ${dto.periodId} not found`);
    }

    // Check if form already exists for this employee in this period
    const existingForm = await this.prisma.evaluationForm.findUnique({
      where: {
        periodId_employeeId: {
          periodId: dto.periodId,
          employeeId: dto.employeeId,
        },
      },
    });

    if (existingForm) {
      throw new BadRequestException(
        `Evaluation form already exists for this employee in this period`,
      );
    }

    const criteriaIds = await this.workflow.criteriaIdsForNewForm(dto.periodId);
    let evaluatorId: string | null | undefined = dto.evaluatorId;
    if (period.type === 'MANAGER_ONLY') {
      evaluatorId = await this.workflow.resolveManagerUserId(this.prisma, {
        employeeId: dto.employeeId,
        evaluatorId: null,
      });
      if (!evaluatorId) throw new BadRequestException('لا يوجد لهذا الموظف مدير مباشر بحساب فعّال');
    }

    const form = await this.prisma.evaluationForm.create({
      data: {
        periodId: dto.periodId,
        employeeId: dto.employeeId,
        evaluatorId,
        ...this.workflow.initialStage(period.type),
        sections: {
          create: criteriaIds.map((criteriaId) => ({ criteriaId })),
        },
      },
      include: {
        period: true,
        sections: {
          include: {
            criteria: true,
          },
        },
      },
    });

    await this.workflow.notifyFormsCreated([form.id]);
    return form;
  }

  // ─── العرض ───────────────────────────────────────────────────────────────

  /**
   * بلا periodId: كل نماذج الموظف مصفوفةً، الأحدث أولاً، و[] إن لم يوجد شيء.
   * مع periodId: نموذج تلك الفترة كائناً كما كان، و404 إن لم يوجد.
   */
  async getMyForm(user: CurrentUser, periodId?: string) {
    const employeeId = await this.workflow.employeeIdOf(user.userId);
    if (!employeeId) {
      if (!periodId) return [];
      throw new NotFoundException('No employee record found for your account');
    }

    // الدوري لا يظهر لصاحبه قبل اكتماله
    const where: Prisma.EvaluationFormWhereInput = {
      employeeId,
      ...(periodId ? { periodId } : {}),
      NOT: { period: { type: 'MANAGER_ONLY' }, status: { not: 'COMPLETED' } },
    };
    if (!periodId) {
      const forms = await this.prisma.evaluationForm.findMany({
        where, include: FORM_INCLUDE, orderBy: { createdAt: 'desc' },
      });
      return Promise.all(forms.map((f) => this.present(f, user, employeeId)));
    }
    const newest = { include: FORM_INCLUDE, orderBy: { createdAt: 'desc' } } as const;
    // قد تتزامن الفترات: ما ينتظر تقييم الموظف لنفسه يسبق نتيجةً دورية أحدث منه
    const form =
      (await this.prisma.evaluationForm.findFirst({
        where: { AND: [where, { status: 'PENDING_SELF', period: { status: 'OPEN' } }] },
        ...newest,
      })) ?? (await this.prisma.evaluationForm.findFirst({ where, ...newest }));

    if (!form) {
      throw new NotFoundException('No evaluation form found for you');
    }

    return this.present(form, user, employeeId);
  }

  /**
   * كل نماذج الموظف، الأحدث أولاً، وتُفتح كل واحدة بـ /my?periodId= أو /:id.
   * بنفس قاعدة /my: الدوري لا يظهر قبل اكتماله، والنتيجة لا تظهر قبل الاكتمال.
   */
  async getMyForms(user: CurrentUser) {
    const employeeId = await this.workflow.employeeIdOf(user.userId);
    if (!employeeId) return [];

    const forms = await this.prisma.evaluationForm.findMany({
      where: {
        employeeId,
        NOT: { period: { type: 'MANAGER_ONLY' }, status: { not: 'COMPLETED' } },
      },
      select: {
        id: true, periodId: true, status: true, createdAt: true,
        finalScore: true, finalRating: true, managerSubmittedAt: true, gmApprovedAt: true,
        period: {
          select: { id: true, code: true, nameAr: true, type: true, status: true, startDate: true, endDate: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return forms.map(({ finalScore, finalRating, managerSubmittedAt, gmApprovedAt, ...f }) => {
      const completed = f.status === 'COMPLETED';
      const completedAt = f.period.type === 'MANAGER_ONLY' ? managerSubmittedAt : gmApprovedAt;
      return {
        ...f,
        finalScore: completed ? finalScore : null,
        finalRating: completed ? finalRating : null,
        completedAt: completed ? completedAt : null,
      };
    });
  }

  async findAll(
    user: CurrentUser,
    filters?: {
      periodId?: string;
      status?: string;
      employeeId?: string;
      page?: number | string;
      limit?: number | string;
    },
  ) {
    // Only HR can view all forms
    if (!user.permissions.includes(PERM_VIEW_ALL)) {
      throw new ForbiddenException('You do not have permission to view all forms');
    }

    const where: any = {};
    if (filters?.periodId) where.periodId = filters.periodId;
    if (filters?.status) where.status = filters.status;
    if (filters?.employeeId) where.employeeId = filters.employeeId;

    const page = Math.max(1, Number(filters?.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(filters?.limit) || 10));
    const skip = (page - 1) * limit;

    const [forms, total, myEmployeeId] = await Promise.all([
      this.prisma.evaluationForm.findMany({
        where,
        include: { period: true },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.evaluationForm.count({ where }),
      this.workflow.employeeIdOf(user.userId),
    ]);

    const employees = await this.workflow.employeesByIds(forms.map((f) => f.employeeId));
    const items = forms.map((f) => {
      const own = f.employeeId === myEmployeeId && f.status !== 'COMPLETED';
      return {
        ...this.withTotals(f, !own),
        ...(own && f.period.type === 'MANAGER_ONLY' ? HIDDEN_MANAGER : {}),
        employee: employees.get(f.employeeId) ?? null,
      };
    });

    return { items, page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
  }

  async findOne(id: string, user: CurrentUser) {
    const form = await this.prisma.evaluationForm.findUnique({ where: { id }, include: FORM_INCLUDE });
    if (!form) {
      throw new NotFoundException(`Form with ID ${id} not found`);
    }
    return this.present(form, user, await this.workflow.employeeIdOf(user.userId));
  }

  /**
   * الإجمالي بالاسمين (selfScore القديم وtotalSelfScore الجديد). ونتائج المراحل اللاحقة
   * لا تظهر لصاحب التقييم ولا لمديره قبل اكتماله.
   */
  private withTotals<T extends { selfScore: number | null; managerScore: number | null }>(
    form: T,
    showResults: boolean,
  ) {
    return {
      ...form,
      totalSelfScore: form.selfScore,
      totalManagerScore: form.managerScore,
      ...(showResults ? {} : HIDDEN_RESULTS),
    };
  }

  private myAction(form: FullForm, user: CurrentUser, myEmployeeId: string | null): EvaluationStep | null {
    if (form.period.status !== 'OPEN' || !form.period.snapshot) return null;
    const can = (p: string) => user.permissions.includes(p);
    switch (form.status) {
      case 'PENDING_SELF':
        return form.employeeId === myEmployeeId ? 'SELF' : null;
      case 'MANAGER_EVALUATION':
        return form.evaluatorId === user.userId ? 'MANAGER' : null;
      case 'PEER_EVALUATION':
        return this.isPendingPeer(form, user.userId) ? 'PEER' : null;
      case 'HR_REVIEW':
        return can(PERM_HR_REVIEW) ? 'HR' : null;
      case 'GM_APPROVAL':
        return can(PERM_CEO) ? 'CEO' : null;
      default:
        return null;
    }
  }

  private isPendingPeer(form: FullForm, userId: string): boolean {
    return (
      form.peerAssignments.some((a) => a.userId === userId) &&
      !form.peerEvaluations.some((p) => p.peerId === userId)
    );
  }

  private async present(form: FullForm, user: CurrentUser, myEmployeeId: string | null) {
    const isOwner = myEmployeeId !== null && form.employeeId === myEmployeeId;
    const isEvaluator = form.evaluatorId === user.userId;
    const isReviewer = [PERM_VIEW_ALL, PERM_HR_REVIEW, PERM_CEO].some((p) => user.permissions.includes(p));
    const isPeer = form.peerAssignments.some((a) => a.userId === user.userId);

    if (!isOwner && !isEvaluator && !isReviewer && !isPeer) {
      throw new ForbiddenException('You do not have access to this form');
    }
    const periodic = form.period.type === 'MANAGER_ONLY';
    // ولو كان من الموارد البشرية: لا يرى أحدٌ تقييمه الدوري قبل اكتماله
    if (periodic && isOwner && form.status !== 'COMPLETED') {
      throw new ForbiddenException('تقييمك الدوري لم يكتمل بعد');
    }

    const { peerAssignments, peerEvaluations, sections, goals, period: fullPeriod, ...fields } = form;
    const { snapshot: rawSnapshot, ...period } = fullPeriod;
    const snapshot = rawSnapshot as unknown as ScoringSnapshot | null;
    const employee = (await this.workflow.employeesByIds([form.employeeId])).get(form.employeeId) ?? null;
    const common = {
      period,
      employee,
      myAction: this.myAction(form, user, myEmployeeId),
      peerProgress: peerAssignments.length
        ? { done: peerEvaluations.length, total: peerAssignments.length }
        : null,
      peerDeadline: form.peerDeadline,
    };

    // الزميل لا يرى علامات الذاتي والمدير ولا تقييمات باقي الزملاء
    if (!isOwner && !isEvaluator && !isReviewer) {
      return {
        id: form.id,
        periodId: form.periodId,
        employeeId: form.employeeId,
        status: form.status,
        createdAt: form.createdAt,
        sections: [],
        goals: [],
        peerEvaluations: [],
        categoryScores: [],
        ...common,
      };
    }

    const completed = form.status === 'COMPLETED';
    const showResults = completed || (isReviewer && !isOwner);
    // من عليه تقييم زميل لا يرى تقييمات غيره قبل أن يقدّم تقييمه، ولو كان من الموارد البشرية.
    // والمدير زميلٌ أيضاً، فلا تظهر له التفاصيل ما لم يكن من المراجعين.
    const stillOwesPeer = form.status === 'PEER_EVALUATION' && this.isPendingPeer(form, user.userId);
    const showPeers = showResults && (isOwner || (isReviewer && !stillOwesPeer));

    const frozen = new Map((snapshot?.criteria ?? []).map((c) => [c.id, c]));
    const visibleSections = snapshot
      ? sections
          .filter((s) => frozen.has(s.criteriaId))
          .map((s) => {
            const { category, weight, maxScore } = frozen.get(s.criteriaId)!;
            return { ...s, criteria: { ...s.criteria, category, weight, maxScore } };
          })
      : sections;

    const scoresOf = (field: 'selfScore' | 'managerScore') =>
      new Map(sections.map((s) => [s.criteriaId, s[field]]));
    const managerScores = snapshot ? computeCategoryScores(snapshot, scoresOf('managerScore')) : [];
    const categoryScores = snapshot
      ? computeCategoryScores(snapshot, scoresOf('selfScore')).map((c, i) => ({
          category: c.category,
          weight: c.weight,
          selfScore: periodic ? null : c.score,
          managerScore: managerScores[i].score,
        }))
      : [];

    return {
      ...this.withTotals(fields, showResults),
      ...common,
      sections: visibleSections,
      goals: snapshot ? [] : goals,
      peerEvaluations: showPeers ? peerEvaluations.map(toAnonymousPeer) : [],
      categoryScores,
    };
  }

  async getPendingMyReview(user: CurrentUser) {
    const myEmployeeId = await this.workflow.employeeIdOf(user.userId);
    const or: Prisma.EvaluationFormWhereInput[] = [
      { status: 'MANAGER_EVALUATION', evaluatorId: user.userId },
      {
        status: 'PEER_EVALUATION',
        peerAssignments: { some: { userId: user.userId } },
        peerEvaluations: { none: { peerId: user.userId } },
      },
    ];
    if (myEmployeeId) or.push({ status: 'PENDING_SELF', employeeId: myEmployeeId });
    if (user.permissions.includes(PERM_HR_REVIEW)) or.push({ status: 'HR_REVIEW' });
    if (user.permissions.includes(PERM_CEO)) or.push({ status: 'GM_APPROVAL' });

    const forms = await this.prisma.evaluationForm.findMany({
      where: { OR: or, period: { status: 'OPEN', snapshot: { isNot: null } } },
      include: FORM_INCLUDE,
      orderBy: { updatedAt: 'asc' },
    });

    return Promise.all(forms.map((f) => this.present(f, user, myEmployeeId)));
  }

  // ─── 1) التقييم الذاتي ───────────────────────────────────────────────────

  private async assertOwner(form: { employeeId: string }, user: CurrentUser) {
    const myEmployeeId = await this.workflow.employeeIdOf(user.userId);
    if (!myEmployeeId || form.employeeId !== myEmployeeId) {
      throw new ForbiddenException('التقييم الذاتي لصاحبه فقط');
    }
  }

  private assertScores(snapshot: ScoringSnapshot, sections: Array<{ criteriaId: string; score: number }>) {
    const criteria = new Map(snapshot.criteria.map((c) => [c.id, c]));
    for (const s of sections) {
      const c = criteria.get(s.criteriaId);
      if (!c) throw new BadRequestException(`المعيار ${s.criteriaId} ليس ضمن معايير هذه الفترة`);
      if (s.score > c.maxScore) {
        throw new BadRequestException(`العلامة ${s.score} أكبر من الحد الأعلى للمعيار (${c.maxScore})`);
      }
    }
  }

  private async totalOf(
    tx: Prisma.TransactionClient,
    formId: string,
    snapshot: ScoringSnapshot,
    field: 'selfScore' | 'managerScore',
  ): Promise<number> {
    const sections = await tx.evaluationSection.findMany({ where: { formId } });
    const total = computeTotal(
      computeCategoryScores(snapshot, new Map(sections.map((s) => [s.criteriaId, s[field]]))),
    );
    if (total === null) {
      throw new BadRequestException('أكمل علامات كل المعايير قبل الإرسال');
    }
    return total;
  }

  async saveSelfEvaluation(id: string, dto: SaveSelfEvaluationDto, user: CurrentUser) {
    await this.prisma.$transaction(async (tx) => {
      const form = await this.workflow.lockForm(tx, id);
      this.workflow.assertFull360(form.period);
      await this.assertOwner(form, user);
      if (form.status !== 'PENDING_SELF') {
        throw new BadRequestException('انتهت مرحلة التقييم الذاتي لهذا التقييم');
      }
      this.assertScores(this.workflow.requireOpenPeriod(form.period), dto.sections);

      for (const section of dto.sections) {
        const data = { selfScore: section.score, selfComments: section.comments };
        await tx.evaluationSection.upsert({
          where: { formId_criteriaId: { formId: id, criteriaId: section.criteriaId } },
          update: data,
          create: { formId: id, criteriaId: section.criteriaId, ...data },
        });
      }
      await tx.evaluationForm.update({
        where: { id },
        data: { selfStatus: 'IN_PROGRESS', selfComments: dto.comments },
      });
    });
    return this.findOne(id, user);
  }

  async submitSelfEvaluation(id: string, user: CurrentUser) {
    const { employeeId, managerUserId } = await this.prisma.$transaction(async (tx) => {
      const form = await this.workflow.lockForm(tx, id);
      this.workflow.assertFull360(form.period);
      await this.assertOwner(form, user);
      if (form.status !== 'PENDING_SELF') {
        throw new BadRequestException('أُرسل التقييم الذاتي من قبل');
      }
      const snapshot = this.workflow.requireOpenPeriod(form.period);
      const selfScore = await this.totalOf(tx, id, snapshot, 'selfScore');

      // بلا مدير يقف التقييم بلا صاحب، فيُرفض هنا حيث يمكن التصحيح
      const managerUserId = await this.workflow.resolveManagerUserId(tx, form);
      if (!managerUserId) {
        throw new BadRequestException(
          'لا يوجد لك مدير مباشر بحساب فعّال. راجع الموارد البشرية لتحديده ثم أعد الإرسال',
        );
      }

      await tx.evaluationForm.update({
        where: { id },
        data: {
          selfStatus: 'SUBMITTED',
          selfScore,
          selfSubmittedAt: new Date(),
          evaluatorId: managerUserId,
          status: 'MANAGER_EVALUATION',
        },
      });
      return { employeeId: form.employeeId, managerUserId };
    });
    await this.workflow.notifyManager(id, employeeId, managerUserId);
    return this.findOne(id, user);
  }

  // ─── 2) المدير المباشر ───────────────────────────────────────────────────

  private assertManagerStage(form: { status: string; evaluatorId: string | null }, user: CurrentUser) {
    if (form.evaluatorId !== user.userId) {
      throw new ForbiddenException('هذه المرحلة للمدير المباشر للموظف فقط');
    }
    if (form.status !== 'MANAGER_EVALUATION') {
      throw new BadRequestException('التقييم ليس في مرحلة المدير المباشر');
    }
  }

  async saveManagerEvaluation(id: string, dto: SaveManagerEvaluationDto, user: CurrentUser) {
    await this.prisma.$transaction(async (tx) => {
      const form = await this.workflow.lockForm(tx, id);
      this.assertManagerStage(form, user);
      this.assertScores(this.workflow.requireOpenPeriod(form.period), dto.sections);

      for (const section of dto.sections) {
        const data = { managerScore: section.score, managerComments: section.comments };
        await tx.evaluationSection.upsert({
          where: { formId_criteriaId: { formId: id, criteriaId: section.criteriaId } },
          update: data,
          create: { formId: id, criteriaId: section.criteriaId, ...data },
        });
      }
      await tx.evaluationForm.update({
        where: { id },
        data: {
          managerStatus: 'IN_PROGRESS',
          managerComments: dto.comments,
          managerStrengths: dto.strengths,
          managerWeaknesses: dto.weaknesses,
          managerRecommendations: dto.recommendations,
        },
      });
    });
    return this.findOne(id, user);
  }

  async submitManagerEvaluation(id: string, user: CurrentUser) {
    const { employeeId, peers, completed } = await this.prisma.$transaction(async (tx) => {
      const form = await this.workflow.lockForm(tx, id);
      this.assertManagerStage(form, user);
      const snapshot = this.workflow.requireOpenPeriod(form.period);
      const managerScore = await this.totalOf(tx, id, snapshot, 'managerScore');

      // الدوري ينتهي هنا، ودرجة المدير هي النتيجة كاملة
      if (form.period.type === 'MANAGER_ONLY') {
        await tx.evaluationForm.update({
          where: { id },
          data: {
            managerStatus: 'SUBMITTED',
            managerScore,
            managerSubmittedAt: new Date(),
            finalScore: managerScore,
            finalRating: ratingOf(managerScore),
            status: 'COMPLETED',
          },
        });
        return { employeeId: form.employeeId, peers: [], completed: true };
      }

      const peers = await this.workflow.resolvePeerUserIds(tx, form.employeeId, user.userId);
      await tx.evaluationPeerAssignment.createMany({
        data: peers.map((userId) => ({ formId: id, userId })),
        skipDuplicates: true,
      });
      const now = new Date();
      const days = await this.workflow.peerStageDays(tx);
      await tx.evaluationForm.update({
        where: { id },
        data: {
          managerStatus: 'SUBMITTED',
          managerScore,
          managerSubmittedAt: now,
          peerDeadline: new Date(now.getTime() + days * 24 * 60 * 60 * 1000),
          status: 'PEER_EVALUATION',
        },
      });
      return { employeeId: form.employeeId, peers, completed: false };
    });
    if (completed) await this.workflow.notifyPeriodicCompleted(id, employeeId);
    else await this.workflow.notifyPeers(id, employeeId, peers);
    return this.findOne(id, user);
  }

  // ─── 3) الزملاء: ما تفعله الموارد البشرية بعد انتهاء المهلة ───────────────

  private assertPeerStageOverdue(form: { status: string; peerDeadline: Date | null }) {
    if (form.status !== 'PEER_EVALUATION') {
      throw new BadRequestException('التقييم ليس في مرحلة الزملاء');
    }
    if (form.peerDeadline && form.peerDeadline.getTime() > Date.now()) {
      throw new BadRequestException('مهلة الزملاء لم تنتهِ بعد');
    }
  }

  async remindPeers(id: string) {
    const form = await this.prisma.evaluationForm.findUnique({ where: { id }, include: FORM_INCLUDE });
    if (!form) throw new NotFoundException('التقييم غير موجود');
    this.workflow.assertFull360(form.period);
    this.workflow.requireOpenPeriod(form.period);
    this.assertPeerStageOverdue(form);
    const pending = form.peerAssignments
      .map((a) => a.userId)
      .filter((userId) => this.isPendingPeer(form, userId));
    await this.workflow.notifyPeers(id, form.employeeId, pending, true);
    return { formId: id, reminded: pending.length };
  }

  async closePeers(id: string, user: CurrentUser) {
    const employeeId = await this.prisma.$transaction(async (tx) => {
      const form = await this.workflow.lockForm(tx, id);
      this.workflow.assertFull360(form.period);
      this.workflow.requireOpenPeriod(form.period);
      this.assertPeerStageOverdue(form);
      await this.finishPeerStage(tx, id);
      return form.employeeId;
    });
    await this.workflow.notifyHr(id, employeeId);
    return this.findOne(id, user);
  }

  /** يحسب المتوسط وينقل التقييم إلى الموارد البشرية. يُستدعى والنموذج مقفل. */
  async finishPeerStage(tx: Prisma.TransactionClient, id: string) {
    const peers = await tx.peerEvaluation.findMany({ where: { formId: id, score: { not: null } } });
    if (peers.length === 0) {
      throw new BadRequestException('لا يمكن إقفال المرحلة قبل وصول تقييم زميل واحد على الأقل');
    }
    await tx.evaluationForm.update({
      where: { id },
      data: {
        totalPeerScore: computePeerTotal(peers.map((p) => p.score!)),
        peerClosedAt: new Date(),
        status: 'HR_REVIEW',
      },
    });
  }

  // ─── 4) الموارد البشرية ──────────────────────────────────────────────────

  async hrReview(id: string, dto: HRReviewDto, user: CurrentUser) {
    const employeeId = await this.prisma.$transaction(async (tx) => {
      const form = await this.workflow.lockForm(tx, id);
      this.workflow.assertFull360(form.period);
      if (form.status !== 'HR_REVIEW') {
        throw new BadRequestException('التقييم ليس في مرحلة الموارد البشرية');
      }
      const snapshot = this.workflow.requireOpenPeriod(form.period);
      if (form.selfScore === null || form.managerScore === null || form.totalPeerScore === null) {
        throw new BadRequestException('علامات المراحل السابقة غير مكتملة');
      }
      const finalScore = computeFinal(snapshot.finalWeights, {
        self: form.selfScore,
        manager: form.managerScore,
        peer: form.totalPeerScore,
        hrScore: dto.score,
      });
      await tx.evaluationForm.update({
        where: { id },
        data: {
          hrScore: dto.score,
          hrReviewedBy: user.userId,
          hrReviewedAt: new Date(),
          hrComments: dto.comments,
          hrRecommendation: dto.recommendation,
          finalScore,
          finalRating: ratingOf(finalScore),
          status: 'GM_APPROVAL',
        },
      });
      return form.employeeId;
    });
    await this.workflow.notifyCeo(id, employeeId);
    return this.findOne(id, user);
  }

  // ─── 5) توصية المدير التنفيذي ────────────────────────────────────────────

  async gmApproval(id: string, dto: GMApprovalDto, user: CurrentUser) {
    const employeeId = await this.prisma.$transaction(async (tx) => {
      const form = await this.workflow.lockForm(tx, id);
      this.workflow.assertFull360(form.period);
      if (form.status !== 'GM_APPROVAL') {
        throw new BadRequestException('التقييم ليس في مرحلة المدير التنفيذي');
      }
      this.workflow.requireOpenPeriod(form.period);
      await tx.evaluationForm.update({
        where: { id },
        data: {
          gmApprovedBy: user.userId,
          gmApprovedAt: new Date(),
          gmComments: dto.comments,
          status: 'COMPLETED',
        },
      });
      return form.employeeId;
    });
    await this.workflow.notifyCompleted(id, employeeId, dto.comments);
    return this.findOne(id, user);
  }
}
