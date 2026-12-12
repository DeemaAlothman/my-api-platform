import { Injectable, Logger, NotFoundException, BadRequestException, ForbiddenException, ConflictException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { buildDateRangeFilter } from '../common/date-range';
import { InventoryCountsService } from '../inventory-counts/inventory-counts.service';
import {
  CreateMaterialRequestDto, ApproveMaterialRequestDto, RejectMaterialRequestDto, IssueMaterialRequestDto,
  CreateFromPartCodeDto, ReviseMaterialRequestDto,
} from './dto/material-request.dto';

// رابطُ صفحة الطلب في الواجهة — يُنقَر من الإشعار فيَصل صاحبُه إلى طلبه.
const materialRequestLink = (id: string) => `/warehouse/material-requests/${id}`;

// تسمياتُ الحالات بالعربية، لنصِّ الإشعار: «صار: معتمد جزئياً» أوضحُ من رمزٍ إنكليزي.
const MATERIAL_REQUEST_STATUS_AR: Record<string, string> = {
  SUBMITTED: 'مُقدَّم',
  APPROVED: 'معتمَد',
  PARTIALLY_APPROVED: 'معتمَد جزئياً',
  REJECTED: 'مرفوض',
  PARTIALLY_ISSUED: 'مُسلَّم جزئياً',
  ISSUED: 'مُسلَّم',
  RECEIVED: 'أُكِّد الاستلام',
  CANCELLED: 'ملغى',
};

@Injectable()
export class MaterialRequestsService {
  private readonly logger = new Logger(MaterialRequestsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly inventoryCounts: InventoryCountsService,
  ) {}

  private async generateDocumentNo(): Promise<string> {
    const last = await this.prisma.materialRequest.findFirst({
      where: { documentNo: { startsWith: 'VTX-MRQ-' } },
      orderBy: { documentNo: 'desc' },
      select: { documentNo: true },
    });
    const n = last ? parseInt(last.documentNo.replace('VTX-MRQ-', ''), 10) : 0;
    return `VTX-MRQ-${String(n + 1).padStart(6, '0')}`;
  }

  /**
   * قوائمُ نموذج الطلب — المستودعاتُ وأصنافُها، بأسمائها وحدَها.
   *
   * ومن يَطلب مادةً يحتاج أن يَرى ما يَطلبه، وكان ذلك يُلزِمه صلاحياتِ قراءةِ
   * المستودعات والأصناف والأرصدة — وهي تَفتح له تبويباتِ المستودع كلَّها. فصار
   * له بابٌ واحدٌ يُعطيه الأسماءَ ولا يُعطيه غيرَها.
   *
   * 🔴 **ولا كميةَ هنا ولا سعرَ ولا تكلفة.** وذلك عمدٌ لا سهو: هذا البابُ مفتوحٌ
   * لمن يَملك إنشاءَ طلبٍ فحسب، فما يَخرج منه يَخرج لكلِّ هؤلاء.
   *
   * والأصنافُ لا تُرَدُّ إلا مع مستودعٍ بعينه: قائمةُ الأصناف كلِّها بلا مستودعٍ
   * لا تُفيد طالباً، وتُثقِل النداءَ بلا حاجة.
   */
  /**
   * إقرارُ صاحبِ الطلب بالاستلام — آخرُ المسار.
   *
   * والصرفُ وحدَه لا يَعني أن المادةَ بلغت يدَ طالبها: سُجِّل الصرفُ وبقيت على
   * الرفّ، أو أُخِذت غيرُ ما طُلِب. فيبقى الطلبُ مفتوحاً حتى يُقِرَّ صاحبُه.
   *
   * ولصاحبِ الطلب وحدَه: إقرارُ غيرِه بالاستلام ليس إقراراً.
   */
  async confirmReceipt(id: string, userId: string) {
    const request = await this.findOne(id);
    if (request.requestedByUserId !== userId) {
      throw new ForbiddenException({
        code: 'NOT_REQUESTER', message: 'تأكيد الاستلام لصاحب الطلب فقط',
      });
    }
    if (request.status !== 'ISSUED') {
      throw new ConflictException({
        code: 'REQUEST_NOT_ISSUED',
        message: `لا يُؤكَّد استلام طلب حالته ${request.status} — التأكيد بعد الصرف الكامل فقط`,
      });
    }

    // مشروطٌ بالحالة في جملة التحديث نفسِها: نقرتان متزامنتان لا تُنفَّذ منهما
    // إلا الأولى، فلا يُسجَّل إقرارانِ على استلامٍ واحد
    const updated = await this.prisma.materialRequest.updateMany({
      where: { id, status: 'ISSUED' },
      data: { status: 'RECEIVED', receivedAt: new Date() },
    });
    if (updated.count !== 1) {
      throw new ConflictException({
        code: 'REQUEST_NOT_ISSUED', message: 'تبدّلت حالة الطلب للتوّ — راجعها',
      });
    }

    await this.notifyApprovers(
      request, 'تأكيد استلام مواد',
      `أكّد صاحب الطلب (${request.documentNo}) استلام ما صُرِف له`,
      'MATERIAL_REQUEST_RECEIVED', userId,
    );
    return this.findOne(id);
  }

  /**
   * رفضُ صاحبِ الطلب للاعتماد الجزئي.
   *
   * طلبَ عشراً فاعتُمدت ثلاث، وثلاثٌ لا تَنفعه. فبدل أن تبقى محجوزةً لا تُصرَف
   * ولا تُتاح لغيره، يَرفضها فتُفَكُّ حجوزُها وتَعود متاحةً كما كانت.
   *
   * 🔴 وفكُّ الحجز هو جوهرُ العملية: إلغاءٌ بلا فكٍّ يَترك كمياتٍ محجوزةً لطلبٍ
   * ملغى، فتَظهر غيرَ متاحةٍ لأحدٍ ولا يُعرَف لمن حُجِزت.
   */
  async decline(id: string, reason: string | undefined, userId: string) {
    const request = await this.findOne(id);
    if (request.requestedByUserId !== userId) {
      throw new ForbiddenException({
        code: 'NOT_REQUESTER', message: 'رفض الاعتماد الجزئي لصاحب الطلب فقط',
      });
    }
    if (request.status !== 'PARTIALLY_APPROVED') {
      throw new ConflictException({
        code: 'REQUEST_NOT_PARTIALLY_APPROVED',
        message: `لا يُرفَض طلب حالته ${request.status} — الرفض للاعتماد الجزئي فقط`,
      });
    }
    const warehouseId = request.warehouseId;
    if (!warehouseId) {
      throw new ConflictException({
        code: 'WAREHOUSE_MISSING', message: 'الطلب بلا مستودع — تعذّر فكّ الحجز',
      });
    }

    await this.prisma.$transaction(async (tx) => {
      // الحالةُ أولاً ومشروطةً: من ظفر بها يُكمِل، ولا يُفَكُّ حجزٌ مرتين
      const closed = await tx.materialRequest.updateMany({
        where: { id, status: 'PARTIALLY_APPROVED' },
        data: { status: 'CANCELLED', rejectionReason: reason?.trim() || 'رفض صاحب الطلب الاعتماد الجزئي' },
      });
      if (closed.count !== 1) {
        throw new ConflictException({
          code: 'REQUEST_NOT_PARTIALLY_APPROVED', message: 'تبدّلت حالة الطلب للتوّ — راجعها',
        });
      }

      for (const line of request.items as any[]) {
        // المحجوزُ هو المعتمَدُ ناقصاً ما صُرِف منه فعلاً
        const held = Number(line.approvedQty) - Number(line.issuedQty);
        if (held <= 0) continue;

        const updated = await tx.$queryRawUnsafe<Array<{ onHandQty: string }>>(
          `UPDATE warehouse.stock_balances
           SET "reservedQty" = GREATEST(0, "reservedQty" - $3), "updatedAt" = NOW()
           WHERE "warehouseId" = $1 AND "itemId" = $2
           RETURNING "onHandQty"`,
          warehouseId, line.itemId, held,
        );
        if (!updated.length) continue;

        await tx.stockMovement.create({
          data: {
            itemId: line.itemId,
            warehouseId,
            movementType: 'RESERVE',
            onHandDelta: 0,
            reservedDelta: -held,            // سالبٌ = فكُّ حجز
            balanceAfter: updated[0].onHandQty,
            documentType: 'MATERIAL_REQUEST',
            documentId: id,
            referenceType: request.referenceType,
            referenceId: request.referenceId,
            performedByUserId: userId,
          },
        });

        // المعتمَدُ يُردُّ إلى ما صُرِف: ما لم يُصرَف لم يَعُد معتمَداً
        await tx.materialRequestItem.update({
          where: { id: line.id },
          data: { approvedQty: line.issuedQty },
        });
      }
    });

    await this.notifyApprovers(
      request, 'رُفض اعتماد جزئي',
      `رفض صاحب الطلب (${request.documentNo}) الاعتماد الجزئي`
        + (reason?.trim() ? `. السبب: ${reason.trim()}` : '')
        + ' — فُكّت الحجوزات وعادت الكميات متاحة',
      'MATERIAL_REQUEST_DECLINED', userId,
    );
    return this.findOne(id);
  }

  // ── الإشعارات ─────────────────────────────────────────────────────────────

  /**
   * الرابطُ يَحمل رقمَ الطلب المقروءَ لا معرِّفَه وحدَه: من يَنقُر يَصل إلى طلبه،
   * ومن يَقرأ الإشعارَ على هاتفه يَعرف عن أيِّ طلبٍ الكلامُ قبل أن يَفتح شيئاً.
   */
  private async notify(userId: string, titleAr: string, messageAr: string, data: object) {
    await this.prisma.$executeRawUnsafe(
      `INSERT INTO users.notifications (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", data, "createdAt")
       VALUES (gen_random_uuid()::text, $1, 'GENERAL'::"users"."NotificationType", $2, $2, $3, $3, $4::jsonb, NOW())`,
      userId, titleAr, messageAr, JSON.stringify(data),
    ).catch((e) => {
      this.logger.error(`إشعار طلب المواد فشل للمستخدم ${userId}: ${e?.message ?? e}`);
    });
  }

  /** خبرٌ لأصحابِ الاعتماد عن فعلِ صاحبِ الطلب — ولا يُخبَر الفاعلُ بفعله. */
  private async notifyApprovers(
    request: { id: string; documentNo: string },
    titleAr: string, messageAr: string, type: string, actorUserId: string,
  ): Promise<void> {
    for (const userId of await this.approverUserIds()) {
      if (userId === actorUserId) continue;
      await this.notify(userId, titleAr, messageAr, {
        type,
        materialRequestId: request.id,
        documentNo: request.documentNo,
        link: materialRequestLink(request.id),
        detailLink: materialRequestLink(request.id),
      });
    }
  }

  /** أصحابُ صلاحيةِ الاعتماد — هم من يُنتظَر منهم النظرُ في الطلب. */
  private async approverUserIds(): Promise<string[]> {
    const rows = await this.prisma.$queryRawUnsafe<Array<{ userId: string }>>(
      `SELECT DISTINCT u.id AS "userId"
       FROM users.users u
       JOIN users.user_roles ur       ON ur."userId" = u.id
       JOIN users.role_permissions rp ON rp."roleId" = ur."roleId"
       JOIN users.roles r             ON r.id = ur."roleId" AND r."deletedAt" IS NULL
       JOIN users.permissions p       ON p.id = rp."permissionId"
       WHERE p.name = 'warehouse.material_requests.approve' AND u."deletedAt" IS NULL`,
    ).catch((e) => {
      this.logger.error(`جلب أصحاب صلاحية اعتماد طلبات المواد فشل: ${e?.message ?? e}`);
      return [] as Array<{ userId: string }>;
    });
    return rows.map((r) => r.userId).filter(Boolean);
  }

  /**
   * «وصلك طلبُ مواد» — لأصحاب صلاحية الاعتماد.
   *
   * ويُستثنى مُقدِّمُ الطلب إن كان منهم: لا يُشعَر أحدٌ بطلبٍ قدَّمه هو.
   */
  private async notifySubmitted(request: { id: string; documentNo: string }, requesterUserId: string) {
    const approvers = await this.approverUserIds();
    for (const userId of approvers) {
      if (userId === requesterUserId) continue;
      await this.notify(
        userId,
        'طلب مواد بانتظار نظرك',
        `طلب مواد جديد (${request.documentNo}) بانتظار الاعتماد`,
        { type: 'MATERIAL_REQUEST_SUBMITTED', materialRequestId: request.id, documentNo: request.documentNo, link: materialRequestLink(request.id), detailLink: materialRequestLink(request.id) },
      );
    }
  }

  /** «تغيّرت حالةُ طلبك» — لصاحب الطلب وحدَه، ولا يُشعَر إن كان هو من غيَّرها. */
  private async notifyStatusChanged(
    request: { id: string; documentNo: string; requestedByUserId: string },
    status: string,
    actorUserId: string,
    extra?: string,
  ) {
    if (!request.requestedByUserId || request.requestedByUserId === actorUserId) return;
    const label = MATERIAL_REQUEST_STATUS_AR[status] ?? status;
    await this.notify(
      request.requestedByUserId,
      'تغيّرت حالة طلب المواد',
      `طلبك (${request.documentNo}) صار: ${label}${extra ? ` — ${extra}` : ''}`,
      { type: 'MATERIAL_REQUEST_STATUS_CHANGED', materialRequestId: request.id, documentNo: request.documentNo, status, link: materialRequestLink(request.id), detailLink: materialRequestLink(request.id) },
    );
  }

  async options(warehouseId?: string) {
    const warehouses = await this.prisma.warehouse.findMany({
      where: { isActive: true },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });

    // الصنفُ يُعرَض وإن كان رصيدُه صفراً: الطلبُ قد يَنتظر توريداً، ومنعُه لأن
    // الرفَّ فارغٌ اليومَ يَمنع التخطيطَ لا السرقة.
    //
    // وبلا مستودعٍ تُرَدُّ الأصنافُ كلُّها: الطالبُ لا يَختار مستودعاً أصلاً،
    // يَختار تصنيفاً ثم مادة، وأمينُ المستودع يُحدِّد من أين تُصرَف.
    const items = await this.prisma.item.findMany({
      where: {
        isActive: true,
        deletedAt: null,
        ...(warehouseId ? { balances: { some: { warehouseId } } } : {}),
      },
      select: {
        id: true, name: true, nameAr: true, sku: true, partCode: true,
        // التصنيفُ والوحدةُ ليسا كميةً ولا سعراً: بهما يُفرَز الاختيارُ ويُفهَم
        // «٣» أهي ثلاثُ حبّاتٍ أم ثلاثُ علب
        categoryId: true,
        category: { select: { id: true, name: true, nameAr: true } },
        unitId: true,
        unit: { select: { id: true, name: true, symbol: true } },
      },
      orderBy: [{ nameAr: 'asc' }, { name: 'asc' }],
    });

    return { warehouses, items };
  }

  async findOne(id: string) {
    const request = await this.prisma.materialRequest.findUnique({
      where: { id },
      include: { items: { include: { item: { include: { unit: true } } } }, warehouse: true },
    });
    if (!request) throw new NotFoundException({ code: 'MATERIAL_REQUEST_NOT_FOUND', message: 'طلب المواد غير موجود' });
    return request;
  }

  async list(query: {
    status?: string; warehouseId?: string;
    dateFrom?: string; dateTo?: string;
    page?: number; limit?: number;
  }) {
    const page = Math.max(1, query.page || 1);
    const limit = Math.min(100, Math.max(1, query.limit || 20));
    const where: any = {};
    if (query.status) where.status = query.status;
    if (query.warehouseId) where.warehouseId = query.warehouseId;
    // تاريخ الطلب = تاريخ تقديمه (createdAt) ، والمدى مغلَق الطرفين بتوقيت الشركة.
    const createdRange = buildDateRangeFilter(query.dateFrom, query.dateTo);
    if (createdRange) where.createdAt = createdRange;

    const [items, total] = await Promise.all([
      this.prisma.materialRequest.findMany({
        where,
        include: { items: { include: { item: true } } },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.materialRequest.count({ where }),
    ]);
    return { items, page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
  }

  async listMine(userId: string) {
    return this.prisma.materialRequest.findMany({
      where: { requestedByUserId: userId },
      include: { items: { include: { item: true } } },
      orderBy: { createdAt: 'desc' },
    });
  }

  // 1) تقديم طلب مواد → SUBMITTED (بدون أي حجز بعد)
  async create(dto: CreateMaterialRequestDto, userId: string) {
    // المستودعُ اختياريٌّ عند الطلب: يُحدِّده أمينُ المستودع عند الاعتماد.
    // وإن أُرسِل فُحِص، فمعرِّفٌ خاطئٌ يُرَدّ هنا لا بعد الاعتماد.
    if (dto.warehouseId) {
      const warehouse = await this.prisma.warehouse.findUnique({ where: { id: dto.warehouseId } });
      if (!warehouse) throw new NotFoundException({ code: 'WAREHOUSE_NOT_FOUND', message: 'المستودع غير موجود' });
    }
    // بندٌ واحدٌ على الأقل، أو ملاحظةٌ تَصف المطلوب بالكلام. ومن لا يَعرف اسمَ
    // المادة في الكتالوج يَكتبها، ويُحوِّلها أمينُ المستودع أصنافاً عند التصحيح.
    const hasItems = !!dto.items?.length;
    const hasNotes = !!dto.notes?.trim();
    if (!hasItems && !hasNotes) {
      throw new BadRequestException({
        code: 'ITEMS_OR_NOTES_REQUIRED',
        message: 'لازم بند واحد على الأقل، أو اكتب في الملاحظات وصف المطلوب',
      });
    }

    for (const it of dto.items ?? []) {
      const item = await this.prisma.item.findFirst({ where: { id: it.itemId, deletedAt: null } });
      if (!item) throw new BadRequestException({ code: 'ITEM_NOT_FOUND', message: `الصنف غير موجود: ${it.itemId}` });
    }

    for (let attempt = 0; attempt < 5; attempt++) {
      const documentNo = await this.generateDocumentNo();
      try {
        const request = await this.prisma.materialRequest.create({
          data: {
            documentNo,
            warehouseId: dto.warehouseId,
            referenceType: dto.referenceType ?? 'MANUAL',
            referenceId: dto.referenceId,
            departmentId: dto.departmentId,
            requestedByUserId: userId,
            notes: dto.notes,
            items: { create: (dto.items ?? []).map((it) => ({ itemId: it.itemId, requestedQty: it.requestedQty })) },
          },
          include: { items: { include: { item: true } } },
        });
        // الإشعارُ بعد الحفظ ولا يُبطِله فشلُه: طلبٌ محفوظٌ بلا إشعارٍ أهونُ من
        // طلبٍ يُرَدُّ لأن الإشعارَ تعذَّر
        await this.notifySubmitted(request, userId);
        return request;
      } catch (err: any) {
        if (err?.code === 'P2002' && err?.meta?.target?.includes('documentNo')) continue;
        throw err;
      }
    }
    throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'فشل توليد رقم الطلب' });
  }

  /**
   * تصحيحُ أمينِ المستودع للطلب قبل اعتماده.
   *
   * الموظفُ يَطلب بالاسم الذي يَعرفه، والمادةُ في الكتالوج باسمٍ آخر. فيُصحَّح
   * الصنفُ بدل أن يُرَدَّ الطلبُ ويُعاد تقديمُه — ويُضاف ما نقص بنداً جديداً.
   *
   * 🔴 ولا حذف: بندٌ طلبه الموظفُ يبقى في طلبه. والمنعُ بأن الحقلَ غيرُ موجودٍ
   * في الطلب أصلاً، لا بشرطٍ يُفحَص فيُنسى يوماً.
   *
   * 🔴 ولا تُمَسُّ الكمية: تبقى كما طلبها صاحبُها. يُصحَّح الصنفُ وحدَه.
   *
   * وقبل الاعتماد وحدَه — فلا حجزَ وقع بعد، ولا كميةَ تتحرَّك بهذا التصحيح.
   */
  async revise(id: string, dto: ReviseMaterialRequestDto, performedByUserId: string) {
    const request = await this.findOne(id);
    if (request.status !== 'SUBMITTED') {
      throw new BadRequestException({
        code: 'REQUEST_NOT_EDITABLE',
        message: 'التصحيح قبل الاعتماد فقط — الطلب حالته ' + request.status,
      });
    }

    const updates = dto.updates ?? [];
    const additions = dto.additions ?? [];
    if (!updates.length && !additions.length) {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'ما في شي للتصحيح' });
    }

    // كلُّ صنفٍ يُفحَص قبل أيِّ كتابة، فلا يُصحَّح بندٌ ثم يَسقط الذي بعده
    const itemIds = [...new Set([...updates.map((u) => u.itemId), ...additions.map((a) => a.itemId)])];
    const items = await this.prisma.item.findMany({
      where: { id: { in: itemIds }, deletedAt: null },
      select: { id: true, name: true, nameAr: true },
    });
    const itemById = new Map(items.map((i) => [i.id, i]));
    for (const wanted of itemIds) {
      if (!itemById.has(wanted)) {
        throw new BadRequestException({ code: 'ITEM_NOT_FOUND', message: `الصنف غير موجود: ${wanted}` });
      }
    }

    const lineById = new Map(request.items.map((l: any) => [l.id, l]));
    for (const u of updates) {
      if (!lineById.has(u.lineId)) {
        throw new BadRequestException({
          code: 'LINE_NOT_FOUND', message: `سطر الطلب غير موجود: ${u.lineId}`,
        });
      }
    }

    const changes: any[] = [];

    await this.prisma.$transaction(async (tx) => {
      for (const u of updates) {
        const line: any = lineById.get(u.lineId);
        if (line.itemId === u.itemId) continue; // لا تصحيحَ إلى نفسه

        const oldItem: any = line.item;
        const oldName = oldItem?.nameAr || oldItem?.name || null;

        await tx.materialRequestItem.update({
          where: { id: line.id },
          data: {
            itemId: u.itemId,
            // يُكتَب مرةً واحدةً عند أول تصحيح: تصحيحٌ ثانٍ لا يَمحو ما طلبه الموظف
            ...(line.originalItemId ? {} : {
              originalItemId: line.itemId,
              originalItemName: oldName,
            }),
          },
        });

        const newItem = itemById.get(u.itemId)!;
        changes.push({
          type: 'ITEM_CORRECTED',
          lineId: line.id,
          fromItemId: line.itemId, fromItemName: oldName,
          toItemId: u.itemId, toItemName: newItem.nameAr || newItem.name,
          requestedQty: String(line.requestedQty),
        });
      }

      for (const a of additions) {
        const added = await tx.materialRequestItem.create({
          data: {
            materialRequestId: id,
            itemId: a.itemId,
            requestedQty: a.requestedQty,
            addedByUserId: performedByUserId,
          },
        });
        const it = itemById.get(a.itemId)!;
        changes.push({
          type: 'ITEM_ADDED',
          lineId: added.id,
          toItemId: a.itemId, toItemName: it.nameAr || it.name,
          requestedQty: String(a.requestedQty),
        });
      }

      if (changes.length) {
        await tx.materialRequest.update({
          where: { id },
          data: { editedByUserId: performedByUserId, editedAt: new Date() },
        });
      }
    });

    // الأثرُ بقيمتَيه — من ماذا إلى ماذا. والمُعترِضُ القائمُ يُسجِّل ما أُرسِل
    // لا ما كان، فلا يُغني عن هذا: بعد شهرٍ يُسأل «ماذا طلب الموظفُ أصلاً».
    if (changes.length) {
      await this.prisma.$executeRawUnsafe(
        `INSERT INTO public.audit_logs
           ("userId", username, action, resource, "resourceId", method, path, metadata, "targetName", "createdAt")
         VALUES ($1, NULL, 'MATERIAL_REQUEST_REVISED', 'warehouse', $2, 'PATCH', $3, $4::jsonb, $5, NOW())`,
        performedByUserId, id,
        `/api/v1/warehouse/material-requests/${id}/revise`,
        JSON.stringify({ documentNo: request.documentNo, changes }),
        request.documentNo,
      ).catch((e) => {
        this.logger.error(`تسجيل تصحيح الطلب ${request.documentNo} فشل: ${e?.message ?? e}`);
      });
    }

    return this.findOne(id);
  }

  // 2) اعتماد المسؤول اللوجستي/المستودع → يحجز فوراً بقدر المتاح (كامل أو جزئي)
  async approve(id: string, dto: ApproveMaterialRequestDto, performedByUserId: string) {
    const request = await this.findOne(id);
    if (request.status !== 'SUBMITTED') {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'الطلب ليس بانتظار الاعتماد' });
    }
    // مستودعُ الصرف: المحفوظُ على الطلب، أو الذي يُحدِّده أمينُ المستودع الآن.
    // وبلا واحدٍ منهما لا حجزَ ولا صرف — ولا يُخمَّن مستودعٌ نيابةً عن أحد.
    const warehouseId = request.warehouseId ?? dto.warehouseId;
    if (!warehouseId) {
      throw new BadRequestException({
        code: 'WAREHOUSE_REQUIRED_FOR_APPROVAL',
        message: 'هذا الطلب بلا مستودع — حدّد مستودع الصرف لاعتماده',
      });
    }
    if (!request.warehouseId) {
      const wh = await this.prisma.warehouse.findFirst({ where: { id: warehouseId, isActive: true } });
      if (!wh) {
        throw new BadRequestException({ code: 'WAREHOUSE_NOT_FOUND', message: 'المستودع غير موجود أو غير فعّال' });
      }
      // يُحفَظ **قبل** أيِّ حجز: حجزٌ من مستودعٍ غيرِ مكتوبٍ على الطلب لا يُراجَع بعدها
      await this.prisma.materialRequest.update({ where: { id }, data: { warehouseId } });
      request.warehouseId = warehouseId;
    }

    await this.inventoryCounts.assertWarehouseNotFrozen(warehouseId);

    const overrideMap = new Map((dto.items ?? []).map((i) => [i.itemId, i.approvedQty]));

    let finalStatus: string = request.status;
    let anyApprovedOutside = false;

    const result = await this.prisma.$transaction(async (tx) => {
      let allFull = true;
      let anyApproved = false;

      for (const line of request.items) {
        const requestedQty = Number(line.requestedQty);
        const desiredQty = overrideMap.has(line.itemId) ? Math.min(overrideMap.get(line.itemId)!, requestedQty) : requestedQty;
        if (desiredQty <= 0) { allFull = false; continue; }

        // قفل صف الرصيد لمنع أي تعارض تزامن أثناء حساب "المتاح"
        const balRows = await tx.$queryRawUnsafe<Array<{ onHandQty: string; reservedQty: string }>>(
          `SELECT "onHandQty", "reservedQty" FROM warehouse.stock_balances
           WHERE "warehouseId" = $1 AND "itemId" = $2 FOR UPDATE`,
          warehouseId, line.itemId,
        );
        const onHand = balRows.length ? parseFloat(balRows[0].onHandQty) : 0;
        const reserved = balRows.length ? parseFloat(balRows[0].reservedQty) : 0;
        const available = Math.max(0, onHand - reserved);
        const grantQty = Math.min(desiredQty, available);

        if (grantQty <= 0) { allFull = false; continue; }
        if (grantQty < requestedQty) allFull = false;
        anyApproved = true;

        const updated = await tx.$queryRawUnsafe<Array<{ onHandQty: string; reservedQty: string }>>(
          `UPDATE warehouse.stock_balances
           SET "reservedQty" = "reservedQty" + $3, "updatedAt" = NOW()
           WHERE "warehouseId" = $1 AND "itemId" = $2
           RETURNING "onHandQty", "reservedQty"`,
          warehouseId, line.itemId, grantQty,
        );

        await tx.stockMovement.create({
          data: {
            itemId: line.itemId,
            warehouseId: warehouseId,
            movementType: 'RESERVE',
            onHandDelta: 0,
            reservedDelta: grantQty,
            balanceAfter: updated[0].onHandQty,
            documentType: 'MATERIAL_REQUEST',
            documentId: request.id,
            referenceType: request.referenceType,
            referenceId: request.referenceId,
            performedByUserId,
          },
        });

        await tx.materialRequestItem.update({ where: { id: line.id }, data: { approvedQty: grantQty } });
      }

      const status = !anyApproved ? 'PARTIALLY_APPROVED' : allFull ? 'APPROVED' : 'PARTIALLY_APPROVED';
      await tx.materialRequest.update({ where: { id }, data: { status } });
      finalStatus = status;
      anyApprovedOutside = anyApproved;
      return tx.materialRequest.findUnique({ where: { id }, include: { items: { include: { item: true } } } });
    });

    // بعد المعاملة لا داخلَها: إشعارٌ يُرسَل ثم تَفشل المعاملةُ يُخبِر بما لم يقع
    await this.notifyStatusChanged(
      request, finalStatus, performedByUserId,
      anyApprovedOutside ? undefined : 'لم يتوفّر شيء من المطلوب',
    );
    return result;
  }

  // رفض — فقط قبل أي اعتماد/حجز (بدون حاجة لتحرير حجز لأنو ما صار حجز بعد)
  async reject(id: string, dto: RejectMaterialRequestDto, performedByUserId: string) {
    const request = await this.findOne(id);
    if (request.status !== 'SUBMITTED') {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'لا يمكن رفض طلب تم اعتماده جزئياً أو كلياً' });
    }
    const updated = await this.prisma.materialRequest.update({
      where: { id },
      data: { status: 'REJECTED', rejectionReason: dto.reason },
    });
    await this.notifyStatusChanged(request, 'REJECTED', performedByUserId, dto.reason?.trim() || undefined);
    return updated;
  }

  // 3) الصرف الفعلي — ينقل الكمية من "محجوز" إلى "مصروف" فعلياً (يخصم On Hand)
  async issue(id: string, dto: IssueMaterialRequestDto, performedByUserId: string) {
    const request = await this.findOne(id);
    if (!['APPROVED', 'PARTIALLY_APPROVED', 'PARTIALLY_ISSUED'].includes(request.status)) {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'الطلب ليس بحالة يمكن الصرف منها' });
    }
    // لا يُصرَف من طلبٍ بلا مستودع. ولا يقع عملياً — الاعتمادُ يُلزِمه — لكنه
    // يُفحَص بدل أن يُفترَض: المفترَضُ يَسقط يوماً بلا إنذار.
    const issueWarehouseId = request.warehouseId;
    if (!issueWarehouseId) {
      throw new BadRequestException({
        code: 'WAREHOUSE_REQUIRED_FOR_ISSUE',
        message: 'هذا الطلب بلا مستودع — لا يمكن الصرف منه',
      });
    }

    await this.inventoryCounts.assertWarehouseNotFrozen(issueWarehouseId);

    const overrideMap = new Map((dto.items ?? []).map((i) => [i.itemId, i.issuedQty]));

    let finalStatus: string = request.status;

    const result = await this.prisma.$transaction(async (tx) => {
      let allIssued = true;
      let anyIssued = false;

      for (const line of request.items) {
        const approvedQty = Number(line.approvedQty);
        const alreadyIssued = Number(line.issuedQty);
        const remaining = approvedQty - alreadyIssued;
        if (remaining <= 0) continue;

        const requestedNow = overrideMap.has(line.itemId) ? Math.min(overrideMap.get(line.itemId)!, remaining) : remaining;
        if (requestedNow <= 0) { allIssued = false; continue; }

        const updated = await tx.$queryRawUnsafe<Array<{ onHandQty: string; reservedQty: string }>>(
          `UPDATE warehouse.stock_balances
           SET "onHandQty" = "onHandQty" - $3, "reservedQty" = "reservedQty" - $3, "updatedAt" = NOW()
           WHERE "warehouseId" = $1 AND "itemId" = $2 AND "reservedQty" >= $3
           RETURNING "onHandQty", "reservedQty"`,
          issueWarehouseId, line.itemId, requestedNow,
        );
        if (updated.length === 0) {
          // لا يفترض حدوثه إطلاقاً (الكمية محجوزة أصلاً بخطوة الاعتماد) — نتوقف بدل ما نكمل بحالة غير متسقة
          throw new BadRequestException({ code: 'RESERVATION_MISMATCH', message: 'تعارض غير متوقع بين المحجوز والمصروف — لم يتم صرف أي شيء' });
        }

        await tx.stockMovement.create({
          data: {
            itemId: line.itemId,
            warehouseId: issueWarehouseId,
            movementType: 'ISSUE',
            onHandDelta: -requestedNow,
            reservedDelta: -requestedNow,
            balanceAfter: updated[0].onHandQty,
            documentType: 'MATERIAL_REQUEST',
            documentId: request.id,
            referenceType: request.referenceType,
            referenceId: request.referenceId,
            performedByUserId,
          },
        });

        const newIssuedQty = alreadyIssued + requestedNow;
        await tx.materialRequestItem.update({ where: { id: line.id }, data: { issuedQty: newIssuedQty } });
        anyIssued = true;
        if (newIssuedQty < approvedQty) allIssued = false;
      }

      const status = allIssued && anyIssued ? 'ISSUED' : anyIssued ? 'PARTIALLY_ISSUED' : request.status;
      await tx.materialRequest.update({ where: { id }, data: { status } });
      finalStatus = status;
      return tx.materialRequest.findUnique({ where: { id }, include: { items: { include: { item: true } } } });
    });

    // لا يُشعَر إن لم تتبدَّل الحالةُ فعلاً — تسليمٌ لم يُسلِّم شيئاً ليس خبراً
    if (finalStatus !== request.status) {
      await this.notifyStatusChanged(request, finalStatus, performedByUserId);
    }
    return result;
  }

  // ── نداءات خدمة-لخدمة (InternalAuthGuard) — لربط خدمات خارجية مثل الأطراف الصناعية ──

  // ينشئ الطلب فقط إذا كان الصنف موجوداً فعلاً بكتالوج المستودع بنفس partCode.
  // إذا لم يوجد، يرجع matched:false بدون أي خطأ — القرار بعدها للخدمة المستدعية (كما بالنظام القديم matchedInInventory)
  async createFromPartCode(dto: CreateFromPartCodeDto) {
    let warehouseId = dto.warehouseId;
    if (warehouseId) {
      const wh = await this.prisma.warehouse.findUnique({ where: { id: warehouseId } });
      if (!wh) throw new NotFoundException({ code: 'WAREHOUSE_NOT_FOUND', message: 'المستودع غير موجود' });
    } else {
      const wh = await this.prisma.warehouse.findFirst({ where: { isActive: true, type: 'MAIN' }, orderBy: { createdAt: 'asc' } });
      if (!wh) return { matched: false, reason: 'NO_WAREHOUSE_CONFIGURED' };
      warehouseId = wh.id;
    }

    const item = await this.prisma.item.findFirst({ where: { partCode: dto.partCode, isActive: true, deletedAt: null } });
    if (!item) return { matched: false, reason: 'ITEM_NOT_FOUND' };

    const request = await this.create(
      {
        warehouseId,
        referenceType: dto.referenceType,
        referenceId: dto.referenceId,
        notes: dto.notes,
        items: [{ itemId: item.id, requestedQty: dto.quantity }],
      },
      dto.requestedByUserId,
    );

    return { matched: true, materialRequestId: request.id, documentNo: request.documentNo, itemId: item.id, status: request.status };
  }

  async getStatusInternal(id: string) {
    const request = await this.prisma.materialRequest.findUnique({
      where: { id },
      include: { items: true },
    });
    if (!request) throw new NotFoundException({ code: 'MATERIAL_REQUEST_NOT_FOUND', message: 'طلب المواد غير موجود' });
    return {
      id: request.id,
      documentNo: request.documentNo,
      status: request.status,
      rejectionReason: request.rejectionReason,
      items: request.items.map((i) => ({
        itemId: i.itemId,
        requestedQty: i.requestedQty,
        approvedQty: i.approvedQty,
        issuedQty: i.issuedQty,
      })),
    };
  }
}
