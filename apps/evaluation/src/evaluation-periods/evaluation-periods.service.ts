import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreatePeriodDto } from './dto/create-period.dto';
import { UpdatePeriodDto } from './dto/update-period.dto';
import { EvaluationWorkflowService } from '../evaluation-workflow/evaluation-workflow.service';
import { CategoryWeights, SCORED_CATEGORIES, parseCategoryWeights } from '../evaluation-workflow/scoring';

@Injectable()
export class EvaluationPeriodsService {
  constructor(
    private prisma: PrismaService,
    private workflow: EvaluationWorkflowService,
  ) {}

  private async parseWeights(input: unknown): Promise<CategoryWeights> {
    const weights = parseCategoryWeights(input);
    if (typeof weights === 'string') throw new BadRequestException(weights);
    await this.workflow.assertWeightsMatchCriteria(this.prisma, weights);
    return weights;
  }

  async getSettings() {
    return { peerStageDays: await this.workflow.peerStageDays() };
  }

  /** يسري على مراحل الزملاء التي تبدأ بعده، والمهل الجارية تبقى كما حُدّدت. */
  async updateSettings(peerStageDays: number) {
    await this.prisma.evaluationSettings.upsert({
      where: { id: 1 },
      update: { peerStageDays },
      create: { id: 1, peerStageDays },
    });
    return this.getSettings();
  }

  async findAll(filters?: { status?: string; page?: number | string; limit?: number | string }) {
    const where: any = {};
    if (filters?.status) where.status = filters.status;

    const page = Math.max(1, Number(filters?.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(filters?.limit) || 10));
    const skip = (page - 1) * limit;

    const [items, total] = await Promise.all([
      this.prisma.evaluationPeriod.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.evaluationPeriod.count({ where }),
    ]);

    return { items, page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
  }

  async findOne(id: string) {
    const period = await this.prisma.evaluationPeriod.findUnique({
      where: { id },
      include: {
        forms: {
          select: {
            id: true,
            status: true,
          },
        },
      },
    });

    if (!period) {
      throw new NotFoundException(`Evaluation period with ID ${id} not found`);
    }

    return period;
  }

  async create(createPeriodDto: CreatePeriodDto) {
    if (!createPeriodDto.code) {
      // العدّ وحده يعيد رمزاً مستعملاً إن حُذفت فترة سابقة
      let n = await this.prisma.evaluationPeriod.count();
      do {
        createPeriodDto.code = `VTX-EVL-${String(++n).padStart(6, '0')}`;
      } while (await this.prisma.evaluationPeriod.findUnique({ where: { code: createPeriodDto.code } }));
    }
    // Check if code already exists
    const existing = await this.prisma.evaluationPeriod.findUnique({
      where: { code: createPeriodDto.code },
    });

    if (existing) {
      throw new BadRequestException(
        `Period with code ${createPeriodDto.code} already exists`,
      );
    }

    const { categoryWeights, ...fields } = createPeriodDto;
    const weights = categoryWeights != null ? await this.parseWeights(categoryWeights) : undefined;

    return this.prisma.evaluationPeriod.create({
      data: {
        ...fields,
        ...(weights ? { categoryWeights: weights } : {}),
        code: createPeriodDto.code!,
        startDate: new Date(createPeriodDto.startDate),
        endDate: new Date(createPeriodDto.endDate),
      },
    });
  }

  async update(id: string, updatePeriodDto: UpdatePeriodDto) {
    const period = await this.findOne(id);

    const { categoryWeights, type, ...fields } = updatePeriodDto;
    if (type && type !== period.type) {
      throw new BadRequestException('لا يمكن تغيير نوع الفترة بعد إنشائها');
    }
    const data: any = { ...fields };

    let activates = false;
    if (categoryWeights != null) {
      const weights = await this.parseWeights(categoryWeights);
      const current = period.categoryWeights as CategoryWeights | null;
      const same = current !== null && SCORED_CATEGORIES.every((c) => current[c] === weights[c]);
      if (!same) {
        const snapshot = await this.prisma.evaluationPeriodSnapshot.findUnique({ where: { periodId: id } });
        if (snapshot) {
          throw new BadRequestException('لا يمكن تعديل أوزان الفئات بعد فتح الفترة');
        }
        data.categoryWeights = weights;
        // فترة فُتحت قبل وجود الأوزان: تُعطى أوزانها مرة واحدة فتتفعّل
        activates = period.status === 'OPEN';
      }
    }

    if (updatePeriodDto.startDate) {
      data.startDate = new Date(updatePeriodDto.startDate);
    }

    if (updatePeriodDto.endDate) {
      data.endDate = new Date(updatePeriodDto.endDate);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.evaluationPeriod.update({ where: { id }, data });
      if (activates) await this.workflow.ensureSnapshot(tx, id);
      return row;
    });
    if (activates) await this.workflow.notifyPeriodStarted(id);
    return updated;
  }

  async delete(id: string) {
    await this.findOne(id);

    // Check if period has forms
    const formsCount = await this.prisma.evaluationForm.count({
      where: { periodId: id },
    });

    if (formsCount > 0) {
      throw new BadRequestException(
        'Cannot delete period with existing evaluation forms',
      );
    }

    return this.prisma.evaluationPeriod.delete({
      where: { id },
    });
  }

  async openPeriod(id: string) {
    const period = await this.findOne(id);

    if (period.status === 'OPEN') {
      throw new BadRequestException('Period is already open');
    }

    const reopened = period.status === 'CLOSED';
    const opened = await this.prisma.$transaction(async (tx) => {
      await this.workflow.ensureSnapshot(tx, id);
      return tx.evaluationPeriod.update({ where: { id }, data: { status: 'OPEN' } });
    });
    // إعادة الفتح ليست بداية جديدة، فلا يُعاد إشعار الجميع
    if (!reopened) await this.workflow.notifyPeriodStarted(id);
    return opened;
  }

  async closePeriod(id: string) {
    const period = await this.findOne(id);

    if (period.status === 'CLOSED') {
      throw new BadRequestException('Period is already closed');
    }

    return this.prisma.evaluationPeriod.update({
      where: { id },
      data: { status: 'CLOSED' },
    });
  }

  // من تُنشأ لهم النماذج: موظفون مختارون أو الكل. و«الكل» في الواجهة هو employeeIds فارغة
  // (أو all: true، أو طلب بلا جسم). وما عدا ذلك يُرفض: حقلٌ بغير اسمه كان سيُنشئ نماذج
  // للشركة كلها، ولا يُتراجع عن ذلك من الواجهة.
  private resolveSelection(body: unknown): string[] | 'ALL' {
    const bad = (message: string) =>
      new BadRequestException({ code: 'VALIDATION_ERROR', message, details: [] });

    if (body === undefined || body === null) return 'ALL';
    if (typeof body !== 'object' || Array.isArray(body)) {
      throw bad('أرسل employeeIds للموظفين المختارين أو all: true للكل');
    }

    const { employeeIds, all } = body as { employeeIds?: unknown; all?: unknown };
    if (all !== undefined && typeof all !== 'boolean') throw bad('all يجب أن تكون true أو false');

    if (all === true) {
      if (Array.isArray(employeeIds) ? employeeIds.length > 0 : employeeIds != null) {
        throw bad('اختر إما الكل وإما موظفين محددين، لا الاثنين معاً');
      }
      return 'ALL';
    }
    if (employeeIds === undefined && all === undefined && Object.keys(body).length === 0) return 'ALL';

    if (!Array.isArray(employeeIds)) {
      throw bad('أرسل employeeIds للموظفين المختارين، أو قائمة فارغة للكل');
    }
    if (employeeIds.length === 0) {
      if (all === false) throw bad('اختر موظفاً واحداً على الأقل، أو اختر الكل');
      return 'ALL';
    }
    if (!employeeIds.every((e) => typeof e === 'string' && e.trim() !== '')) {
      throw bad('employeeIds يجب أن تكون قائمة معرّفات موظفين');
    }
    return [...new Set((employeeIds as string[]).map((e) => e.trim()))];
  }

  async generateForms(id: string, body?: { employeeIds?: string[]; all?: boolean }) {
    const selection = this.resolveSelection(body);
    const period = await this.findOne(id);

    if (period.status === 'CLOSED') {
      throw new BadRequestException('Cannot generate forms for closed period');
    }

    // من على رأس عمله فقط: لا نموذج لمستقيل ولا لمنتهية خدمته (نفس شرط تقييم 360)
    let eligibleIds: string[];
    try {
      const employees = (await this.prisma.$queryRawUnsafe(
        `SELECT id FROM users.employees
         WHERE "deletedAt" IS NULL
           AND "employmentStatus"::text NOT IN ('TERMINATED', 'INACTIVE')`,
      )) as Array<{ id: string }>;
      eligibleIds = employees.map((e) => e.id);
    } catch (err) {
      console.error('[generateForms] failed to fetch employees:', err?.message);
      throw new BadRequestException(`Failed to fetch employees: ${err?.message}`);
    }
    const eligible = new Set(eligibleIds);
    const targetEmployeeIds = selection === 'ALL' ? eligibleIds : selection;

    const criteriaIds = await this.workflow.criteriaIdsForNewForm(id);
    const createdFormIds: string[] = [];

    const results = {
      created: 0,
      skipped: [] as Array<{
        employeeId: string;
        nameAr: string | null;
        reason: 'ALREADY_EXISTS' | 'NO_DIRECT_MANAGER' | 'NOT_ACTIVE';
      }>,
      errors: [] as string[],
    };
    const names = await this.workflow.employeesByIds(targetEmployeeIds);
    const skip = (employeeId: string, reason: (typeof results.skipped)[number]['reason']) => {
      const e = names.get(employeeId);
      results.skipped.push({
        employeeId,
        nameAr: e ? `${e.firstNameAr} ${e.lastNameAr}`.replace(/\s+/g, ' ').trim() : null,
        reason,
      });
    };

    for (const employeeId of targetEmployeeIds) {
      if (!eligible.has(employeeId)) {
        skip(employeeId, 'NOT_ACTIVE');
        continue;
      }
      try {
        // Check if form already exists
        const existingForm = await this.prisma.evaluationForm.findUnique({
          where: {
            periodId_employeeId: {
              periodId: id,
              employeeId,
            },
          },
        });

        if (existingForm) {
          skip(employeeId, 'ALREADY_EXISTS');
          continue;
        }

        // Resolve evaluatorId: get manager's userId for this employee
        const managerRows = (await this.prisma.$queryRawUnsafe(
          `SELECT u."id" as "evaluatorId"
           FROM users.employees e
           JOIN users.employees m ON m.id = e."managerId"
           JOIN users.users u ON u.id = m."userId"
           WHERE e.id = $1 AND m."deletedAt" IS NULL
           LIMIT 1`,
          employeeId,
        )) as Array<{ evaluatorId: string }>;
        let evaluatorId = managerRows.length > 0 ? managerRows[0].evaluatorId : null;
        if (period.type === 'MANAGER_ONLY') {
          // المدير هو المرحلة الوحيدة، فيلزم أن يكون حسابه فعّالاً
          evaluatorId = await this.workflow.resolveManagerUserId(this.prisma, { employeeId, evaluatorId: null });
          if (!evaluatorId) {
            skip(employeeId, 'NO_DIRECT_MANAGER');
            continue;
          }
        }

        // Create form with sections
        const form = await this.prisma.evaluationForm.create({
          data: {
            periodId: id,
            employeeId,
            evaluatorId,
            ...this.workflow.initialStage(period.type),
            sections: {
              create: criteriaIds.map((criteriaId) => ({ criteriaId })),
            },
          },
        });

        createdFormIds.push(form.id);
        results.created++;
      } catch (error) {
        results.errors.push(`Failed to create form for employee ${employeeId}: ${error.message}`);
      }
    }

    if (createdFormIds.length > 0) await this.workflow.notifyFormsCreated(createdFormIds);

    return {
      periodId: id,
      totalForms: results.created,
      ...results,
      total: targetEmployeeIds.length,
    };
  }
}
