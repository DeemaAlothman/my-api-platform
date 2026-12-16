import {
  Injectable, BadRequestException, ConflictException, ForbiddenException, HttpException, Logger, NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ApprovalResolverService } from './approval-resolver.service';
import { CreateMaintenanceDto, LogisticsDecisionDto, RepairOption, CorrectMaintenanceAmountDto, MaintenanceDisburseDto } from './dto/maintenance.dto';

/** عملةٌ من عملات الصندوق، كما تُحفَظ في details.currency */
type MaintenanceCurrency = { id: string; code: string; name: string };

/**
 * طلب الصيانة — مسار معزول تماماً عن باقي أنواع الطلبات.
 * المسار: مقدّم الطلب → المسؤول اللوجستي → (حسب الخيار) → المدير التنفيذي → الموظف المكلَّف → DONE
 * (لم يعد المدير المباشر جزءاً من المسار — الطلب يذهب مباشرة للمسؤول اللوجستي)
 */
@Injectable()
export class MaintenanceService {
  private readonly logger = new Logger(MaintenanceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly resolver: ApprovalResolverService,
  ) {}

  // ── Helpers ────────────────────────────────────────────────────────────────

  private async empId(userId: string): Promise<string> {
    const id = await this.resolver.getEmployeeIdByUserId(userId);
    if (!id) {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'No employee record for this user', details: [] });
    }
    return id;
  }

  private async getMaintenance(id: string): Promise<any> {
    const req = await this.prisma.request.findFirst({
      where: { id, type: 'MAINTENANCE' as any, deletedAt: null },
    });
    if (!req) throw new NotFoundException({ code: 'RESOURCE_NOT_FOUND', message: 'Maintenance request not found', details: [] });
    return MaintenanceService.withCurrency(req);
  }

  /**
   * details.currency دائماً موجودٌ بالرد: العملةُ أو null. الطلباتُ التي سبقت حقلَ العملة
   * لا تُعدَّل في القاعدة، وتُرجَع بـ null حتى تُصحَّح.
   */
  private static withCurrency<T extends { details?: any }>(req: T): T {
    const details = (req.details ?? {}) as any;
    if (details.currency !== undefined) return req;
    return { ...req, details: { ...details, currency: null } };
  }

  // ── العملة ─────────────────────────────────────────────────────────────────

  /** عملةٌ من عملات الصندوق، مع حدِّ موافقة المدير التنفيذي عليها */
  private async getCurrency(currencyId: string): Promise<MaintenanceCurrency & { ceoApprovalThreshold: number | null }> {
    const rows = await this.prisma.$queryRawUnsafe<Array<{ id: string; code: string; name: string; threshold: string | null }>>(
      `SELECT id, code, name, "ceoApprovalThreshold"::text AS threshold FROM cashbox.currencies WHERE id = $1 LIMIT 1`,
      currencyId,
    );
    const c = rows[0];
    if (!c) {
      throw new BadRequestException({
        code: 'CURRENCY_NOT_FOUND', message: 'العملة غير موجودة في عملات الصندوق', details: [{ field: 'currencyId' }],
      });
    }
    return { id: c.id, code: c.code, name: c.name, ceoApprovalThreshold: c.threshold === null ? null : Number(c.threshold) };
  }

  /**
   * هل يحتاج المبلغُ موافقةَ المدير التنفيذي؟ بقاعدة الصندوق نفسها: المبلغ ≥ حدِّ عملته
   * (ceoApprovalThreshold)، ولا حدَّ = لا موافقة. كان الحدُّ 100 ثابتة بلا عملة، فكانت
   * 100 ليرة تُعامَل كـ100 دولار.
   */
  private static overCeoThreshold(amount: number | null | undefined, threshold: number | null): boolean {
    return amount !== null && amount !== undefined && amount > 0 && threshold !== null && amount >= threshold;
  }

  private static currencySnapshot(c: MaintenanceCurrency): MaintenanceCurrency {
    return { id: c.id, code: c.code, name: c.name };
  }

  /**
   * يَكتب على الطلب بشرط ألّا يكون تبدَّل منذ قُرئ: خدمةُ الصندوق تَكتب عليه كذلك، فلا
   * تَمحو كتابةٌ هنا رابطَ أمرِ صرفٍ أُنشئ في اللحظة نفسِها.
   */
  private async updateUnchanged(req: any, data: { status: string; details: any }) {
    const res = await this.prisma.request.updateMany({
      where: { id: req.id, status: req.status, updatedAt: req.updatedAt },
      data: data as any,
    });
    if (res.count !== 1) {
      throw new ConflictException({
        code: 'REQUEST_CHANGED', message: 'تبدّل الطلب للتوّ — حدّث الصفحة وأعد المحاولة', details: [],
      });
    }
  }

  private async generateNumber(): Promise<string> {
    const last = await this.prisma.request.findFirst({
      where: { requestNumber: { startsWith: 'VTX-MNT-' } },
      orderBy: { requestNumber: 'desc' },
      select: { requestNumber: true },
    });
    const n = last ? parseInt(last.requestNumber.replace('VTX-MNT-', ''), 10) : 0;
    return `VTX-MNT-${String(n + 1).padStart(6, '0')}`;
  }

  private async addHistory(requestId: string, action: string, fromStatus: string | null, toStatus: string, performedBy: string, notes?: string) {
    await this.prisma.requestHistory.create({
      data: { requestId, action, fromStatus: fromStatus ?? undefined, toStatus, performedBy, notes: notes ?? undefined },
    });
  }

  private async employeeExists(employeeId: string): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<Array<{ ok: number }>>`
      SELECT 1 AS ok FROM users.employees WHERE id = ${employeeId} AND "deletedAt" IS NULL LIMIT 1
    `;
    return rows.length > 0;
  }

  /**
   * إشعارُ خطوةٍ من مسار الصيانة.
   *
   * نوعُ الإشعار في العمود يبقى `GENERAL`: تمييزُ الخطوات يُحمَل في
   * `data.type` بطلب فريق الواجهة، فلا يُمَسّ تعدادُ أنواع الإشعارات ولا
   * يحتاج ترحيلاً كلَّما أُضيفت خطوة.
   *
   * و`data.link` وجهةُ الضغط على الإشعار: صفحةُ «بانتظار موافقتك» لأصحاب
   * الخطوات، وصفحةُ الطلب نفسِه لمقدِّمه.
   */
  private async insertNotif(
    userId: string, requestId: string, titleAr: string, messageAr: string,
    dataType?: string, link?: string,
  ) {
    await this.prisma.$queryRawUnsafe(
      `INSERT INTO users.notifications (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", data, "createdAt")
       VALUES (gen_random_uuid()::text, $1, 'GENERAL'::"users"."NotificationType", $2, $2, $3, $3, $4::jsonb, NOW())`,
      userId, titleAr, messageAr,
      JSON.stringify({
        requestId,
        requestType: 'MAINTENANCE',
        ...(dataType ? { type: dataType } : {}),
        ...(link ? { link } : {}),
      }),
    ).catch(() => { /* الإشعار لا يكسر العملية */ });
  }

  /** وجهةُ أصحاب الخطوات — صفحةُ «بانتظار موافقتك». */
  private static readonly STEP_LINK = '/requests/pending-manager';

  private async notifyEmployee(employeeId: string, requestId: string, titleAr: string, messageAr: string, dataType?: string, link?: string) {
    const rows = await this.prisma.$queryRaw<Array<{ userId: string | null }>>`
      SELECT "userId" FROM users.employees WHERE id = ${employeeId} AND "userId" IS NOT NULL AND "deletedAt" IS NULL LIMIT 1
    `;
    const userId = rows[0]?.userId;
    if (userId) await this.insertNotif(userId, requestId, titleAr, messageAr, dataType, link);
  }

  private async notifyManagerOf(employeeId: string, requestId: string, titleAr: string, messageAr: string) {
    const rows = await this.prisma.$queryRaw<Array<{ managerId: string | null }>>`
      SELECT "managerId" FROM users.employees WHERE id = ${employeeId} AND "deletedAt" IS NULL LIMIT 1
    `;
    const managerId = rows[0]?.managerId;
    if (managerId) await this.notifyEmployee(managerId, requestId, titleAr, messageAr);
  }

  private async notifyRole(permissionName: string, requestId: string, titleAr: string, messageAr: string, excludeUserId?: string, dataType?: string, link?: string) {
    const rows = await this.prisma.$queryRaw<Array<{ userId: string }>>`
      SELECT DISTINCT u.id AS "userId"
      FROM users.users u
      JOIN users.user_roles ur ON ur."userId" = u.id
      JOIN users.role_permissions rp ON rp."roleId" = ur."roleId"
      JOIN users.permissions p ON p.id = rp."permissionId"
      WHERE p.name = ${permissionName} AND u.status = 'ACTIVE'
    `;
    for (const r of rows) {
      if (excludeUserId && r.userId === excludeUserId) continue;
      await this.insertNotif(r.userId, requestId, titleAr, messageAr, dataType, link);
    }
  }

  // ── Flow ───────────────────────────────────────────────────────────────────

  // 1) أي موظف يقدّم طلب صيانة → PENDING_LOGISTICS مباشرة (تم إلغاء مرحلة المدير المباشر)
  async create(dto: CreateMaintenanceDto, userId: string) {
    const employeeId = await this.empId(userId);
    const details = {
      workLocation: dto.workLocation,
      assetType: dto.assetType,
      assetNumber: dto.assetNumber ?? null,
      brandModel: dto.brandModel ?? null,
      faultDescription: dto.faultDescription,
      priority: dto.priority,
    };

    for (let attempt = 0; attempt < 5; attempt++) {
      const requestNumber = await this.generateNumber();
      try {
        const req = await this.prisma.request.create({
          data: {
            requestNumber,
            employeeId,
            type: 'MAINTENANCE' as any,
            status: 'PENDING_LOGISTICS' as any,
            details,
          },
        });
        await this.addHistory(req.id, 'SUBMIT', null, 'PENDING_LOGISTICS', employeeId, 'تقديم طلب صيانة');
        await this.notifyRole('requests:lo-approve', req.id, 'طلب صيانة جديد', 'طلب صيانة بانتظار قرار المسؤول اللوجستي');
        return req;
      } catch (err: any) {
        if (err?.code === 'P2002' && err?.meta?.target?.includes('requestNumber')) continue;
        throw err;
      }
    }
    throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'فشل توليد رقم الطلب', details: [] });
  }

  // 2) المدير المباشر يوافق → PENDING_LOGISTICS
  async managerApprove(id: string, userId: string, approve: boolean, notes?: string) {
    const req = await this.getMaintenance(id);
    if (req.status !== 'PENDING_MANAGER') {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'الطلب ليس بانتظار موافقة المدير', details: [] });
    }
    const canApprove = await this.resolver.canApprove(userId, req.employeeId, 'DIRECT_MANAGER');
    if (!canApprove) {
      throw new ForbiddenException({ code: 'AUTH_INSUFFICIENT_PERMISSIONS', message: 'لست المدير المباشر لمقدّم الطلب', details: [] });
    }
    if (!approve) return this.doReject(req, userId, 'MANAGER', notes);

    const details = { ...(req.details as any), managerApprovedBy: userId, managerApprovedAt: new Date().toISOString() };
    await this.prisma.request.update({ where: { id }, data: { status: 'PENDING_LOGISTICS' as any, details } });
    await this.addHistory(id, 'MANAGER_APPROVE', 'PENDING_MANAGER', 'PENDING_LOGISTICS', userId, notes);
    await this.notifyRole('requests:lo-approve', id, 'طلب صيانة بانتظار اللوجستي', 'طلب صيانة بانتظار قرار المسؤول اللوجستي', userId);
    return this.getMaintenance(id);
  }

  // 3) المسؤول اللوجستي: توصيف الحالة + اختيار الخيار + تعيين الموظف
  async logisticsDecision(id: string, userId: string, dto: LogisticsDecisionDto) {
    let req = await this.getMaintenance(id);

    // دمج: لو الطلب بانتظار المدير وهاد المستخدم هو المدير المباشر → موافقة تلقائية
    if (req.status === 'PENDING_MANAGER') {
      const isDM = await this.resolver.canApprove(userId, req.employeeId, 'DIRECT_MANAGER');
      if (!isDM) {
        throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'الطلب ليس بانتظار المسؤول اللوجستي', details: [] });
      }
      const autoDetails = { ...(req.details as any), managerApprovedBy: userId, managerApprovedAt: new Date().toISOString(), managerAutoApproved: true };
      await this.prisma.request.update({ where: { id }, data: { status: 'PENDING_LOGISTICS' as any, details: autoDetails } });
      await this.addHistory(id, 'MANAGER_AUTO_APPROVE', 'PENDING_MANAGER', 'PENDING_LOGISTICS', userId, 'موافقة تلقائية (المدير المباشر هو المسؤول اللوجستي)');
      req = await this.getMaintenance(id);
    }

    if (req.status !== 'PENDING_LOGISTICS') {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'الطلب ليس بانتظار المسؤول اللوجستي', details: [] });
    }
    if (!(await this.employeeExists(dto.assignedEmployeeId))) {
      throw new BadRequestException({ code: 'RESOURCE_NOT_FOUND', message: 'الموظف المعيَّن غير موجود', details: [{ field: 'assignedEmployeeId' }] });
    }

    // العملةُ إجباريةٌ مع أيِّ مبلغٍ أكبر من صفر — مبلغٌ بلا عملة لا يُصرَف ولا يُقارَن بحد
    const hasAmount = dto.amount !== undefined && dto.amount !== null && dto.amount > 0;
    if (hasAmount && !dto.currencyId) {
      throw new BadRequestException({
        code: 'CURRENCY_REQUIRED', message: 'حدّد عملة المبلغ', details: [{ field: 'currencyId' }],
      });
    }
    const currency = dto.currencyId ? await this.getCurrency(dto.currencyId) : null;

    const baseDetails = {
      ...(req.details as any),
      situationDescription: dto.situationDescription ?? null,
      repairOption: dto.repairOption,
      amount: dto.amount ?? null,
      currencyId: currency?.id ?? null,
      currency: currency ? MaintenanceService.currencySnapshot(currency) : null,
      logisticsBy: userId,
      logisticsAt: new Date().toISOString(),
    };

    // المدير التنفيذي يُقرَّر بالمبلغ وحده، لكل الخيارات (داخلي/قطع/ورشة):
    // المبلغ ≥ حدِّ عملته ⇒ PENDING_EXECUTIVE، وإلا ⇒ PENDING_CASHBOX.
    // ولم يعد يُتخطّى لأن مديرَ مقدِّم الطلب المباشر هو المدير التنفيذي — فلا مرحلةَ
    // مديرٍ مباشر في الصيانة أصلاً تُغني عن موافقته (قرار 14 كانون الأول 2026).
    const needsExecutive = MaintenanceService.overCeoThreshold(dto.amount, currency?.ceoApprovalThreshold ?? null);

    if (!needsExecutive) {
      const isInternal = dto.repairOption === RepairOption.INTERNAL;
      const details = {
        ...baseDetails,
        ...(isInternal ? {} : { executiveSkipped: true, executiveSkipReason: 'BELOW_THRESHOLD' }),
        assignedAt: new Date().toISOString(),
      };
      await this.prisma.request.update({
        where: { id },
        data: { status: 'PENDING_CASHBOX' as any, targetEmployeeId: dto.assignedEmployeeId, details },
      });
      await this.addHistory(id, isInternal ? 'LOGISTICS_INTERNAL' : 'LOGISTICS_EXTERNAL_AUTO',
        'PENDING_LOGISTICS', 'PENDING_CASHBOX', userId, dto.situationDescription);
    await this.notifyRole('requests:cashbox-disburse', id,
      'طلب صيانة بانتظار الصرف', `طلب صيانة ${req.requestNumber} بانتظار صرف المبلغ`,
      undefined, 'MAINTENANCE_PENDING_CASHBOX', MaintenanceService.STEP_LINK);
      await this.notifyEmployee(dto.assignedEmployeeId, id, 'مهمة صيانة جديدة', 'تم تكليفك بمهمة صيانة');
      return this.getMaintenance(id);
    }

    // المبلغ ≥ حدِّ عملته → يذهب للمدير التنفيذي
    await this.prisma.request.update({
      where: { id },
      data: { status: 'PENDING_EXECUTIVE' as any, targetEmployeeId: dto.assignedEmployeeId, details: baseDetails },
    });
    await this.addHistory(id, dto.repairOption === RepairOption.INTERNAL ? 'LOGISTICS_INTERNAL' : 'LOGISTICS_EXTERNAL',
      'PENDING_LOGISTICS', 'PENDING_EXECUTIVE', userId, dto.situationDescription);
    await this.notifyRole('requests:ceo-approve', id, 'طلب صيانة بانتظار التنفيذي',
      `طلب صيانة ${req.requestNumber} بمبلغ ${dto.amount} ${currency?.code ?? ''} بانتظار موافقة المدير التنفيذي`);
    return this.getMaintenance(id);
  }

  // 4) المدير التنفيذي يوافق → إشعار CFO + ASSIGNED
  async executiveApprove(id: string, userId: string, approve: boolean, notes?: string) {
    const req = await this.getMaintenance(id);
    if (req.status !== 'PENDING_EXECUTIVE') {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'الطلب ليس بانتظار المدير التنفيذي', details: [] });
    }
    const isCeo = await this.resolver.hasPermission(userId, 'requests:ceo-approve');
    if (!isCeo) {
      throw new ForbiddenException({ code: 'AUTH_INSUFFICIENT_PERMISSIONS', message: 'لست المدير التنفيذي', details: [] });
    }
    if (!approve) return this.doReject(req, userId, 'EXECUTIVE', notes);

    const details = { ...(req.details as any), executiveApprovedBy: userId, executiveApprovedAt: new Date().toISOString(), assignedAt: new Date().toISOString() };
    await this.prisma.request.update({ where: { id }, data: { status: 'PENDING_CASHBOX' as any, details } });
    await this.addHistory(id, 'EXECUTIVE_APPROVE', 'PENDING_EXECUTIVE', 'PENDING_CASHBOX', userId, notes);
    await this.notifyRole('requests:cashbox-disburse', id,
      'طلب صيانة بانتظار الصرف', `طلب صيانة ${req.requestNumber} بانتظار صرف المبلغ`,
      undefined, 'MAINTENANCE_PENDING_CASHBOX', MaintenanceService.STEP_LINK);
    await this.notifyRole('requests:cfo-approve', id, 'موافقة المدير التنفيذي', 'وافق المدير التنفيذي على طلب صيانة (قطع/ورشة)');
    if (req.targetEmployeeId) await this.notifyEmployee(req.targetEmployeeId, id, 'مهمة صيانة جديدة', 'تم تكليفك بمهمة صيانة');
    return this.getMaintenance(id);
  }

  // 5) الموظف المكلَّف ينفّذ → DONE
  // ── مسارُ الصرف والإنجاز ─────────────────────────────────────────────────
  //
  // بعد الموافقات: أمينُ الصندوق يَصرف ⇒ اللوجستيُّ يؤكِّد الاستلام ⇒ يُدخِل
  // الكلفتين ⇒ أمينُ الصندوق يَرفع المرفقَ فيُقفَل الطلب.
  //
  // والموظفُ المكلَّف يَصله إشعارٌ فقط ولا يُقرُّ شيئاً، فلا خطوةَ له هنا.
  //
  // وكلُّ ما يُكتَب يذهب إلى `details` كما يفعل الملفُّ أصلاً مع
  // `managerApprovedBy` و`assignedAt` وغيرِها — فلا عمودَ جديد ولا ترحيلَ بنية.

  /**
   * إنشاءُ أمر الصرف في خدمة الصندوق، بتوكن أمين الصندوق نفسِه. والخدمةُ تَكتب الحركةَ
   * وتُحرِّك الطلبَ في معاملةٍ واحدة، فلا يُكتَب هنا شيءٌ بعدها.
   */
  private async disburseFromCashbox(id: string, authorization: string, dto?: MaintenanceDisburseDto) {
    const url = process.env.CASHBOX_SERVICE_URL || 'http://cashbox:4020';
    let res: Response;
    try {
      res = await fetch(`${url}/api/v1/cashbox/transactions/maintenance/${encodeURIComponent(id)}/disburse`, {
        method: 'POST',
        headers: { authorization, 'content-type': 'application/json' },
        body: JSON.stringify({ cashBoxId: dto?.cashBoxId || undefined, notes: dto?.notes }),
        signal: AbortSignal.timeout(20000),
      });
    } catch (e: any) {
      this.logger.error(`تعذّر الوصول لخدمة الصندوق لصرف ${id}: ${e?.message ?? e}`);
      throw new ServiceUnavailableException({
        code: 'CASHBOX_UNAVAILABLE',
        message: 'تعذّر الوصول لخدمة الصندوق — حدّث الصفحة وتأكد من حالة الطلب قبل إعادة المحاولة',
        details: [],
      });
    }
    if (!res.ok) {
      const body: any = await res.json().catch(() => ({}));
      if (res.status >= 500) this.logger.error(`خدمة الصندوق ردّت ${res.status} لصرف ${id}`);
      throw new HttpException({
        code: body.code ?? 'CASHBOX_ERROR',
        message: body.message ?? 'تعذّر الصرف من الصندوق',
        details: body.details ?? [],
      }, res.status);
    }
  }

  /**
   * أمينُ الصندوق يَصرف المبلغ من صندوقه: يُنشَأ أمرُ الصرف ويُسحَب المبلغ.
   *
   * دون حدِّ العملة يُسحَب فوراً وينتقل الطلبُ لتأكيد اللوجستي. ومن الحدِّ فما فوق يبقى
   * الطلبُ مكانَه (details.cashDisbursement.status = PENDING_APPROVAL) حتى تَكتمل تواقيعُ
   * أمر الصرف، ولا يُسأل المديرُ التنفيذي ثانيةً إن كان وافق على الطلب.
   */
  async cashboxDisburse(id: string, userId: string, authorization: string, dto?: MaintenanceDisburseDto) {
    const notes = dto?.notes;
    const req = await this.getMaintenance(id);
    if (req.status !== 'PENDING_CASHBOX') {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR', message: 'الطلب ليس بانتظار الصرف', details: [],
      });
    }
    // مبلغٌ بلا عملة لا يُصرَف — الطلباتُ التي سبقت حقلَ العملة تُصحَّح أولاً (POST :id/amount)
    const d = req.details as any;
    if (d?.amount && Number(d.amount) > 0 && !d?.currencyId) {
      throw new BadRequestException({
        code: 'CURRENCY_REQUIRED',
        message: 'مبلغ الطلب بلا عملة — صحّحوا المبلغ والعملة قبل الصرف',
        details: [{ field: 'currencyId' }],
      });
    }
    if (Number(d?.amount) > 0) {
      await this.disburseFromCashbox(id, authorization, dto);
      return this.getMaintenance(id);
    }

    // بلا مبلغ: لا شيءَ يُسحَب، فيَمشي الطلبُ كما كان
    const details = {
      ...(req.details as any),
      disbursedBy: userId,
      disbursedAt: new Date().toISOString(),
      ...(notes ? { disburseNotes: notes } : {}),
    };
    await this.prisma.request.update({
      where: { id }, data: { status: 'PENDING_RECEIPT' as any, details },
    });
    await this.addHistory(id, 'CASHBOX_DISBURSE', 'PENDING_CASHBOX', 'PENDING_RECEIPT', userId, notes);
    await this.notifyRole('requests:lo-approve', id,
      'صُرف مبلغ طلب صيانة', `صُرف مبلغ طلب الصيانة ${req.requestNumber} — أكّد استلامه`,
      undefined, 'MAINTENANCE_PENDING_RECEIPT', MaintenanceService.STEP_LINK);
    return this.getMaintenance(id);
  }

  /**
   * تصحيحُ مبلغ الطلب وعملته قبل الصرف — للطلبات التي سبقت حقلَ العملة، أو لمبلغٍ كُتب خطأً.
   *
   * مسموحٌ قبل الصرف فقط (بانتظار المدير التنفيذي أو بانتظار الصرف). ويُحفَظ القديمُ والجديد
   * في details.amountCorrections وفي سجلّ الطلب، فلا يُمحى ما كان.
   *
   * وإن صار المبلغُ المصحَّح بالغاً حدَّ عملته والطلبُ بانتظار الصرف، يرجع للمدير التنفيذي
   * ليوافق — وإلا مرَّ مبلغٌ كبيرٌ بلا موافقته بمجرّد تصحيح.
   */
  async correctAmount(id: string, userId: string, dto: CorrectMaintenanceAmountDto) {
    const req = await this.getMaintenance(id);
    if (!['PENDING_EXECUTIVE', 'PENDING_CASHBOX'].includes(req.status)) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR', message: 'تصحيح المبلغ مسموح قبل الصرف فقط', details: [],
      });
    }
    if ((req.details as any)?.cashDisbursement?.status === 'PENDING_APPROVAL') {
      throw new ConflictException({
        code: 'DISBURSEMENT_ALREADY_OPEN',
        message: 'أمر الصرف مُنشأ وينتظر التواقيع — يُسحب أو يُرفض قبل تصحيح المبلغ',
        details: [],
      });
    }
    const currency = await this.getCurrency(dto.currencyId);
    const before = req.details as any;
    const correction: any = {
      from: { amount: before?.amount ?? null, currency: before?.currency ?? null },
      to: { amount: dto.amount, currency: MaintenanceService.currencySnapshot(currency) },
      by: userId,
      at: new Date().toISOString(),
      ...(dto.notes ? { notes: dto.notes } : {}),
    };
    const details: any = {
      ...before,
      amount: dto.amount,
      currencyId: currency.id,
      currency: MaintenanceService.currencySnapshot(currency),
      amountCorrections: [...(Array.isArray(before?.amountCorrections) ? before.amountCorrections : []), correction],
    };

    // هل يلزمه المدير التنفيذي الآن؟ بالمبلغ وحده: طلبٌ بانتظار الصرف بلغ مبلغُه المصحَّح
    // حدَّ عملته يرجع للمدير التنفيذي دائماً، مهما كان سببُ تخطّيه سابقاً.
    // وإن كان قد وافق من قبل، فموافقتُه على المبلغ الذي رآه: لا يُعاد إليه إلا إذا
    // زاد المبلغ أو تغيّرت العملة — فلا تمرّ زيادةٌ بموافقةٍ أُعطيت لمبلغٍ أصغر.
    let nextStatus = req.status;
    const approvedBefore = !!before?.executiveApprovedBy;
    const raisedSinceApproval =
      before?.currencyId !== currency.id || Number(dto.amount) > Number(before?.amount ?? 0);
    if (
      req.status === 'PENDING_CASHBOX' &&
      MaintenanceService.overCeoThreshold(dto.amount, currency.ceoApprovalThreshold) &&
      (!approvedBefore || raisedSinceApproval)
    ) {
      nextStatus = 'PENDING_EXECUTIVE';
      details.executiveSkipped = false;
      delete details.executiveSkipReason;
      if (approvedBefore) {
        correction.previousExecutiveApproval = {
          by: before.executiveApprovedBy, at: before.executiveApprovedAt ?? null,
        };
        details.executiveApprovedBy = null;
        details.executiveApprovedAt = null;
      }
    }

    await this.updateUnchanged(req, { status: nextStatus, details });
    const note = `تصحيح المبلغ: ${before?.amount ?? '—'} ${before?.currency?.code ?? 'بلا عملة'} ← ${dto.amount} ${currency.code}` +
      (dto.notes ? ` — ${dto.notes}` : '');
    await this.addHistory(id, 'AMOUNT_CORRECTED', req.status, nextStatus, userId, note);
    if (nextStatus === 'PENDING_EXECUTIVE') {
      await this.notifyRole('requests:ceo-approve', id, 'طلب صيانة بانتظار التنفيذي',
        `طلب صيانة ${req.requestNumber} بمبلغ ${dto.amount} ${currency.code} بانتظار موافقة المدير التنفيذي`);
    }
    return this.getMaintenance(id);
  }

  /** اللوجستيُّ يؤكِّد استلامَ المبلغ ⇒ قيد التنفيذ، ويبقى الطلبُ عنده. */
  async confirmReceipt(id: string, userId: string) {
    const req = await this.getMaintenance(id);
    if (req.status !== 'PENDING_RECEIPT') {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR', message: 'الطلب ليس بانتظار تأكيد الاستلام', details: [],
      });
    }
    if ((req.details as any)?.cashDisbursement?.status === 'CANCELLATION_PENDING') {
      throw new ConflictException({
        code: 'DISBURSEMENT_CANCELLATION_PENDING',
        message: 'طُلب إلغاء أمر الصرف — يُحسم الإلغاء قبل تأكيد الاستلام',
        details: [],
      });
    }
    const details = {
      ...(req.details as any),
      receivedBy: userId,
      receivedAt: new Date().toISOString(),
    };
    await this.updateUnchanged(req, { status: 'IN_PROGRESS', details });
    await this.addHistory(id, 'LOGISTICS_RECEIVED', 'PENDING_RECEIPT', 'IN_PROGRESS', userId, 'تم استلام المبلغ');
    return this.getMaintenance(id);
  }

  /**
   * اللوجستيُّ يُدخِل الكلفةَ الحقيقية وكلفةَ الإنجاز ⇒ منجَز.
   *
   * الحقلان مستقلّان ولا يُفرَض على أحدِهما معنى: الكلفةُ التقديرية محفوظةٌ من
   * خطوة اللوجستي الأولى، فتُقرَأ الثلاثةُ معاً وتَبين المقارنةُ من نفسها.
   */
  async setCosts(id: string, userId: string, dto: { actualCost: number; completionCost: number; notes?: string }) {
    const req = await this.getMaintenance(id);
    if (req.status !== 'IN_PROGRESS') {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR', message: 'الطلب ليس قيد التنفيذ', details: [],
      });
    }
    const details = {
      ...(req.details as any),
      actualCost: dto.actualCost,
      completionCost: dto.completionCost,
      costsEnteredBy: userId,
      costsEnteredAt: new Date().toISOString(),
      ...(dto.notes ? { completionNotes: dto.notes } : {}),
    };
    await this.prisma.request.update({
      where: { id }, data: { status: 'DONE' as any, details },
    });
    await this.addHistory(id, 'LOGISTICS_COSTS', 'IN_PROGRESS', 'DONE', userId, dto.notes);
    await this.notifyRole('requests:cashbox-disburse', id,
      'طلب صيانة منجز', `طلب الصيانة ${req.requestNumber} منجز — بانتظار الإقفال بمرفق`,
      undefined, 'MAINTENANCE_PENDING_CLOSE', MaintenanceService.STEP_LINK);
    await this.notifyEmployee(req.employeeId, id, 'تم تنفيذ طلب الصيانة', 'تم إنجاز طلب الصيانة الخاص بك');
    return this.getMaintenance(id);
  }

  /** أمينُ الصندوق يَرفع المرفقَ النهائي ⇒ مكتملة. */
  async cashboxComplete(id: string, userId: string, dto: { attachmentUrl: string; notes?: string }) {
    const req = await this.getMaintenance(id);
    if (req.status !== 'DONE') {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR', message: 'الطلب ليس منجزاً بعد', details: [],
      });
    }
    const url = (dto.attachmentUrl ?? '').trim();
    if (!url) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR', message: 'المرفق مطلوب لإقفال الطلب', details: [{ field: 'attachmentUrl' }],
      });
    }
    const details = {
      ...(req.details as any),
      cashboxAttachmentUrl: url,
      closedBy: userId,
      closedAt: new Date().toISOString(),
      ...(dto.notes ? { closeNotes: dto.notes } : {}),
    };
    await this.prisma.request.update({
      where: { id }, data: { status: 'COMPLETED' as any, details },
    });
    await this.addHistory(id, 'CASHBOX_COMPLETE', 'DONE', 'COMPLETED', userId, dto.notes);
    await this.notifyEmployee(req.employeeId, id,
      'اكتمل طلب الصيانة', `تم إنجاز وإقفال طلب الصيانة ${req.requestNumber}`,
      'MAINTENANCE_COMPLETED', `/requests/${id}`);
    return this.getMaintenance(id);
  }

  /**
   * الإنجازُ بيدِ الموظف المكلَّف — المسارُ القديم.
   *
   * يبقى عاملاً للطلبات التي هي الآن في `ASSIGNED`، وهي حالةٌ لم تَعد تُبلَغ منذ
   * هذا التعديل. إزالتُه كانت ستُعلِّق كلَّ طلبٍ جارٍ بلا مخرج.
   */
  async complete(id: string, userId: string) {
    const req = await this.getMaintenance(id);
    if (req.status !== 'ASSIGNED') {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'الطلب ليس قيد التنفيذ', details: [] });
    }
    const employeeId = await this.empId(userId);
    if (req.targetEmployeeId !== employeeId) {
      throw new ForbiddenException({ code: 'AUTH_INSUFFICIENT_PERMISSIONS', message: 'هذه المهمة ليست معيَّنة لك', details: [] });
    }
    const details = { ...(req.details as any), executedAt: new Date().toISOString() };
    await this.prisma.request.update({ where: { id }, data: { status: 'DONE' as any, details } });
    await this.addHistory(id, 'COMPLETED', 'ASSIGNED', 'DONE', employeeId, 'تم تنفيذ المهمة');
    await this.notifyEmployee(req.employeeId, id, 'تم تنفيذ طلب الصيانة', 'تم إنجاز طلب الصيانة الخاص بك');
    return this.getMaintenance(id);
  }

  async reject(id: string, userId: string, notes?: string) {
    const req = await this.getMaintenance(id);
    if (!['PENDING_MANAGER', 'PENDING_EXECUTIVE'].includes(req.status)) {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'لا يمكن رفض الطلب في حالته الحالية', details: [] });
    }
    // التحقق من صلاحية الرافض حسب المرحلة
    if (req.status === 'PENDING_MANAGER') {
      const can = await this.resolver.canApprove(userId, req.employeeId, 'DIRECT_MANAGER');
      if (!can) throw new ForbiddenException({ code: 'AUTH_INSUFFICIENT_PERMISSIONS', message: 'لست المدير المباشر', details: [] });
      return this.doReject(req, userId, 'MANAGER', notes);
    }
    const isCeo = await this.resolver.hasPermission(userId, 'requests:ceo-approve');
    if (!isCeo) throw new ForbiddenException({ code: 'AUTH_INSUFFICIENT_PERMISSIONS', message: 'لست المدير التنفيذي', details: [] });
    return this.doReject(req, userId, 'EXECUTIVE', notes);
  }

  private async doReject(req: any, userId: string, by: string, notes?: string) {
    const details = { ...(req.details as any), rejectedBy: by, rejectedByUser: userId, rejectedAt: new Date().toISOString(), rejectNotes: notes ?? null };
    await this.prisma.request.update({ where: { id: req.id }, data: { status: 'REJECTED' as any, details } });
    await this.addHistory(req.id, 'REJECT', req.status, 'REJECTED', userId, notes);
    await this.notifyEmployee(req.employeeId, req.id, 'تم رفض طلب الصيانة', notes || 'تم رفض طلب الصيانة الخاص بك');
    return this.getMaintenance(req.id);
  }

  // مهام الصيانة المعيَّنة على الموظف الحالي
  async myTasks(userId: string) {
    const employeeId = await this.empId(userId);
    const items = await this.prisma.request.findMany({
      where: { type: 'MAINTENANCE' as any, targetEmployeeId: employeeId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    return items.map((i) => MaintenanceService.withCurrency(i));
  }

  // سجل الصيانة — كل طلبات الصيانة بكل حالاتها، متاح لكل الأشخاص التابعين للقسم اللوجستي
  // (يشمل المنجز والقيد التنفيذ والمرفوض، عشان الكل يشوف شو تم إنجازه وشو لسا قيد المعالجة)
  async maintenanceLog() {
    const items = await this.prisma.request.findMany({
      where: { type: 'MAINTENANCE' as any, deletedAt: null },
      orderBy: { createdAt: 'desc' },
    });

    const employeeIds = [...new Set([
      ...items.map(i => i.employeeId),
      ...items.map(i => i.targetEmployeeId).filter((id): id is string => !!id),
    ])];
    if (employeeIds.length === 0) return items.map((i) => MaintenanceService.withCurrency(i));

    const placeholders = employeeIds.map((_, i) => `$${i + 1}`).join(', ');
    const employees = await this.prisma.$queryRawUnsafe<Array<{ id: string; firstNameAr: string; lastNameAr: string }>>(
      `SELECT id, "firstNameAr", "lastNameAr" FROM users.employees WHERE id IN (${placeholders})`,
      ...employeeIds,
    );
    const nameMap = new Map(employees.map(e => [e.id, `${e.firstNameAr} ${e.lastNameAr}`]));

    return items.map(i => ({
      ...MaintenanceService.withCurrency(i),
      submittedByName: nameMap.get(i.employeeId) ?? '',
      assignedToName: i.targetEmployeeId ? (nameMap.get(i.targetEmployeeId) ?? '') : null,
    }));
  }
}
