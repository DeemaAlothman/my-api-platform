import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreatePeriodDto } from './dto/create-period.dto';
import { UpdatePeriodDto } from './dto/update-period.dto';

@Injectable()
export class EvaluationPeriodsService {
  constructor(private prisma: PrismaService) {}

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
      const count = await this.prisma.evaluationPeriod.count();
      createPeriodDto.code = `VTX-EVL-${String(count + 1).padStart(6, '0')}`;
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

    return this.prisma.evaluationPeriod.create({
      data: {
        ...createPeriodDto,
        code: createPeriodDto.code!,
        startDate: new Date(createPeriodDto.startDate),
        endDate: new Date(createPeriodDto.endDate),
      },
    });
  }

  async update(id: string, updatePeriodDto: UpdatePeriodDto) {
    await this.findOne(id);

    const data: any = { ...updatePeriodDto };

    if (updatePeriodDto.startDate) {
      data.startDate = new Date(updatePeriodDto.startDate);
    }

    if (updatePeriodDto.endDate) {
      data.endDate = new Date(updatePeriodDto.endDate);
    }

    return this.prisma.evaluationPeriod.update({
      where: { id },
      data,
    });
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

    return this.prisma.evaluationPeriod.update({
      where: { id },
      data: { status: 'OPEN' },
    });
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

  // من تُنشأ لهم النماذج: إما موظفون مختارون وإما الكل، ولا يُستنتج «الكل» من اختيار فارغ
  // أو من حقل بغير اسمه، فإنشاء نماذج للشركة كلها لا يُتراجع عنه من الواجهة.
  // والطلب بلا جسم يبقى بمعنى «الكل» لأن الواجهة الحالية ترسله هكذا.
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

    if (!Array.isArray(employeeIds) || employeeIds.length === 0) {
      throw bad('اختر موظفاً واحداً على الأقل، أو اختر الكل');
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

    // Get active criteria
    const criteria = await this.prisma.evaluationCriteria.findMany({
      where: { isActive: true },
      orderBy: { displayOrder: 'asc' },
    });

    const results = {
      created: 0,
      skipped: 0,
      errors: [] as string[],
    };

    for (const employeeId of targetEmployeeIds) {
      if (!eligible.has(employeeId)) {
        results.errors.push(`الموظف ${employeeId} غير موجود أو ليس على رأس عمله`);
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
          results.skipped++;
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
        const evaluatorId = managerRows.length > 0 ? managerRows[0].evaluatorId : null;

        // Create form with sections
        await this.prisma.evaluationForm.create({
          data: {
            periodId: id,
            employeeId,
            evaluatorId,
            sections: {
              create: criteria.map((c) => ({
                criteriaId: c.id,
              })),
            },
          },
        });

        results.created++;
      } catch (error) {
        results.errors.push(`Failed to create form for employee ${employeeId}: ${error.message}`);
      }
    }

    return {
      periodId: id,
      ...results,
      total: targetEmployeeIds.length,
    };
  }
}
