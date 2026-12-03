import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { MaterialRequestsService } from '../material-requests/material-requests.service';
import { CatalogService } from '../catalog/catalog.service';
import {
  CreateItemFromUnidentifiedPartDto, CreateUnidentifiedPartDto, LinkUnidentifiedPartDto,
} from './dto/unidentified-parts.dto';

const MANAGE_PERMISSION = 'warehouse.unidentified_parts.manage';
const LIST_LINK = '/warehouse/unidentified-parts';

// جدول القطعة في خدمتها — الكتابة الوحيدة خارج مخطط المستودع: تثبيت الصنف وطلب المواد
// على القطعة نفسها بعد البتّ، كما لو اختارها الفني من المستودع.
const COMPONENT_TABLE: Record<string, { table: string; hasUpdatedAt: boolean }> = {
  PROSTHETICS: { table: 'clinic_prosthetics.prosthesis_components', hasUpdatedAt: false },
  ORTHOTICS: { table: 'clinic_orthotics.orthotics_components', hasUpdatedAt: true },
};
const caseLink = (department: string, caseId: string) =>
  department === 'PROSTHETICS' ? `/clinic/prosthetics/${caseId}` : `/clinic/orthotics/${caseId}`;

type Part = Awaited<ReturnType<PrismaService['unidentifiedPart']['findUnique']>> & {};

@Injectable()
export class UnidentifiedPartsService {
  private readonly logger = new Logger(UnidentifiedPartsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly materialRequests: MaterialRequestsService,
    private readonly catalog: CatalogService,
  ) {}

  // ── خدمة-لخدمة ───────────────────────────────────────────────────────

  /** تسجيل قطعة غير معرّفة — مرة واحدة لكل قطعة (فريد على القسم + القطعة) */
  async createInternal(dto: CreateUnidentifiedPartDto) {
    const existing = await this.prisma.unidentifiedPart.findUnique({
      where: { department_componentId: { department: dto.department, componentId: dto.componentId } },
    });
    if (existing) return existing;

    const part = await this.prisma.unidentifiedPart.create({
      data: {
        department: dto.department,
        componentId: dto.componentId,
        caseId: dto.caseId,
        patientId: dto.patientId ?? null,
        partCode: dto.partCode,
        partName: dto.partName,
        quantity: dto.quantity ?? 1,
        note: dto.note ?? null,
        supplier: dto.supplier ?? null,
        requestedByUserId: dto.requestedByUserId,
      },
    });
    await this.notifyManagers(part);
    return part;
  }

  // ── القائمة ──────────────────────────────────────────────────────────

  async list(query: { status?: string; department?: string; search?: string; page?: number; limit?: number }) {
    await this.cancelOrphans();
    const page = Math.max(1, query.page || 1);
    const limit = Math.min(100, Math.max(1, query.limit || 20));
    const where: any = {};
    if (query.status) where.status = query.status;
    if (query.department) where.department = query.department;
    if (query.search?.trim()) {
      const q = query.search.trim();
      where.OR = [
        { partName: { contains: q, mode: 'insensitive' } },
        { partCode: { contains: q, mode: 'insensitive' } },
      ];
    }
    const [rows, total] = await Promise.all([
      this.prisma.unidentifiedPart.findMany({
        where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit,
      }),
      this.prisma.unidentifiedPart.count({ where }),
    ]);
    return {
      items: await this.enrich(rows),
      page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  async findOne(id: string) {
    const part = await this.prisma.unidentifiedPart.findUnique({ where: { id } });
    if (!part) throw new NotFoundException({ code: 'UNIDENTIFIED_PART_NOT_FOUND', message: 'القطعة غير موجودة' });
    return (await this.enrich([part]))[0];
  }

  // ── الإجراءات ────────────────────────────────────────────────────────

  async link(id: string, dto: LinkUnidentifiedPartDto, userId: string) {
    const part = await this.assertActionable(id);
    const item = await this.prisma.item.findFirst({ where: { id: dto.warehouseItemId, isActive: true, deletedAt: null } });
    if (!item) throw new BadRequestException({ code: 'ITEM_NOT_FOUND', message: 'صنف المستودع غير موجود' });
    await this.resolve(part, item.id, 'LINKED', userId, dto.warehouseId);
    return this.findOne(id);
  }

  async createItem(id: string, dto: CreateItemFromUnidentifiedPartDto, userId: string) {
    const part = await this.assertActionable(id);
    const { warehouseId, ...itemDto } = dto;
    // الكود والاسم من القطعة إن لم يُرسَلا — نفس فورم إنشاء الصنف
    const item = await this.catalog.createItem({
      ...itemDto,
      partCode: itemDto.partCode ?? part.partCode,
      nameAr: itemDto.nameAr ?? (itemDto.name ? undefined : part.partName),
    } as any);
    await this.resolve(part, item.id, 'CREATED', userId, warehouseId);
    return this.findOne(id);
  }

  async reject(id: string, reason: string, userId: string) {
    const part = await this.assertActionable(id);
    const res = await this.prisma.unidentifiedPart.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: 'REJECTED', rejectReason: reason.trim(), resolvedByUserId: userId, resolvedAt: new Date() },
    });
    if (res.count === 0) throw new ConflictException({ code: 'ALREADY_RESOLVED', message: 'تم البتّ في هذه القطعة مسبقاً' });
    await this.notifyTechnician({ ...part, status: 'REJECTED', rejectReason: reason.trim() } as any);
    return this.findOne(id);
  }

  // ── داخلي ────────────────────────────────────────────────────────────

  /** القطعة قيد الانتظار، وما زالت موجودة بالحالة */
  private async assertActionable(id: string) {
    const part = await this.prisma.unidentifiedPart.findUnique({ where: { id } });
    if (!part) throw new NotFoundException({ code: 'UNIDENTIFIED_PART_NOT_FOUND', message: 'القطعة غير موجودة' });
    if (part.status !== 'PENDING') {
      throw new ConflictException({ code: 'ALREADY_RESOLVED', message: 'تم البتّ في هذه القطعة مسبقاً' });
    }
    if (!(await this.componentExists(part.department, part.componentId))) {
      await this.prisma.unidentifiedPart.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'CANCELLED' } });
      throw new ConflictException({ code: 'COMPONENT_DELETED', message: 'حُذفت القطعة من الحالة — لم يعد هناك ما يُبتّ فيه' });
    }
    return part;
  }

  private async componentExists(department: string, componentId: string) {
    const t = COMPONENT_TABLE[department];
    if (!t) return false;
    const rows = await this.prisma.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT id FROM ${t.table} WHERE id = $1 LIMIT 1`, componentId,
    );
    return rows.length > 0;
  }

  /** قطع انحذفت من حالتها وهي بالانتظار ← CANCELLED (بجدول المستودع وحده) */
  private async cancelOrphans() {
    for (const [department, t] of Object.entries(COMPONENT_TABLE)) {
      await this.prisma.$executeRawUnsafe(
        `UPDATE warehouse.unidentified_parts u SET status = 'CANCELLED', "updatedAt" = NOW()
         WHERE u.status = 'PENDING' AND u.department = $1
           AND NOT EXISTS (SELECT 1 FROM ${t.table} c WHERE c.id = u."componentId")`,
        department,
      ).catch((e) => this.logger.error(`cancelOrphans(${department}) failed: ${e?.message}`));
    }
  }

  /** الربط أو التعريف: الحالة أولاً (مشروطة بـ PENDING)، ثم طلب المواد، ثم القطعة بالحالة، ثم إشعار الفني */
  private async resolve(part: NonNullable<Part>, itemId: string, status: 'LINKED' | 'CREATED', userId: string, warehouseId?: string) {
    const claimed = await this.prisma.unidentifiedPart.updateMany({
      where: { id: part.id, status: 'PENDING' },
      data: { status, warehouseItemId: itemId, resolvedByUserId: userId, resolvedAt: new Date() },
    });
    if (claimed.count === 0) throw new ConflictException({ code: 'ALREADY_RESOLVED', message: 'تم البتّ في هذه القطعة مسبقاً' });

    // طلب المواد غير حاجب: الربط محفوظ وإن تعذّر فتح الطلب
    let materialRequestId: string | null = null;
    try {
      const whId = warehouseId ?? (await this.prisma.warehouse.findFirst({
        where: { isActive: true, type: 'MAIN' }, orderBy: { createdAt: 'asc' },
      }))?.id;
      if (whId) {
        const request = await this.materialRequests.create({
          warehouseId: whId,
          referenceType: part.department === 'PROSTHETICS' ? 'PROSTHETICS_CASE' : 'ORTHOTICS_RECEPTION',
          referenceId: part.caseId,
          notes: `قطعة غير معرّفة: ${part.partName} (${part.partCode})`,
          items: [{ itemId, requestedQty: part.quantity }],
        } as any, part.requestedByUserId);
        materialRequestId = request.id;
        await this.prisma.unidentifiedPart.update({ where: { id: part.id }, data: { materialRequestId } });
      }
    } catch (e: any) {
      this.logger.error(`material request for unidentified part ${part.id} failed: ${e?.message}`);
    }

    // تثبيت الصنف على القطعة بالحالة — فقط إن لم تكن مربوطة بصنف أصلاً
    const t = COMPONENT_TABLE[part.department];
    await this.prisma.$executeRawUnsafe(
      `UPDATE ${t.table}
       SET "warehouseItemId" = $1, "materialRequestId" = COALESCE($2, "materialRequestId")${t.hasUpdatedAt ? ', "updatedAt" = NOW()' : ''}
       WHERE id = $3 AND "warehouseItemId" IS NULL`,
      itemId, materialRequestId, part.componentId,
    ).catch((e) => this.logger.error(`component write-back ${part.componentId} failed: ${e?.message}`));

    await this.notifyTechnician({ ...part, status, warehouseItemId: itemId, materialRequestId } as any);
  }

  private async notifyManagers(part: NonNullable<Part>) {
    try {
      const rows = await this.prisma.$queryRawUnsafe<Array<{ userId: string }>>(
        `SELECT DISTINCT ur."userId"
         FROM users.user_roles ur
         JOIN users.role_permissions rp ON rp."roleId" = ur."roleId"
         JOIN users.permissions p ON p.id = rp."permissionId"
         JOIN users.users u ON u.id = ur."userId"
         WHERE p.name = $1 AND u."deletedAt" IS NULL`,
        MANAGE_PERMISSION,
      );
      const deptAr = part.department === 'PROSTHETICS' ? 'الأطراف الصناعية' : 'المقومات';
      for (const { userId } of rows) {
        await this.insertNotification(
          userId,
          'قطعة غير معرّفة بانتظارك',
          `قطعة جديدة من ${deptAr}: ${part.partName} (${part.partCode}) — بحاجة ربط بصنف أو تعريف أو رفض`,
          { type: 'WAREHOUSE_UNIDENTIFIED_PART_PENDING', unidentifiedPartId: part.id, department: part.department, caseId: part.caseId, link: LIST_LINK },
        );
      }
    } catch (e: any) {
      this.logger.error(`notifyManagers failed: ${e?.message}`);
    }
  }

  private async notifyTechnician(part: NonNullable<Part>) {
    const msg = part.status === 'REJECTED'
      ? `رُفضت القطعة ${part.partName} (${part.partCode})${part.rejectReason ? ` — السبب: ${part.rejectReason}` : ''}`
      : `تم ${part.status === 'CREATED' ? 'تعريف' : 'ربط'} القطعة ${part.partName} (${part.partCode}) بصنف بالمستودع`;
    await this.insertNotification(
      part.requestedByUserId,
      part.status === 'REJECTED' ? 'رُفضت قطعة طلبتها' : 'تمت معالجة قطعة طلبتها',
      msg,
      {
        type: 'WAREHOUSE_UNIDENTIFIED_PART_RESOLVED', unidentifiedPartId: part.id, status: part.status,
        department: part.department, caseId: part.caseId, link: caseLink(part.department, part.caseId),
      },
    );
  }

  private async insertNotification(userId: string, title: string, message: string, data: object) {
    await this.prisma.$executeRawUnsafe(
      `INSERT INTO users.notifications (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", data, "createdAt")
       VALUES (gen_random_uuid()::text, $1, 'GENERAL'::"users"."NotificationType", $2, $2, $3, $3, $4::jsonb, NOW())`,
      userId, title, message, JSON.stringify(data),
    ).catch((e) => this.logger.error(`notification insert failed: ${e?.message}`));
  }

  /** بيانات العرض: الحالة، المريض، من أضاف، الصنف، طلب المواد — استعلام واحد لكل نوع */
  private async enrich(rows: Array<NonNullable<Part>>) {
    if (rows.length === 0) return [];
    const uniq = (xs: Array<string | null | undefined>) => [...new Set(xs.filter(Boolean) as string[])];
    const q = <T>(sql: string, ids: string[]) =>
      ids.length ? this.prisma.$queryRawUnsafe<T[]>(sql, ids).catch(() => [] as T[]) : Promise.resolve([] as T[]);

    const prosCaseIds = uniq(rows.filter((r) => r.department === 'PROSTHETICS').map((r) => r.caseId));
    const [cases, patients, people, items, requests] = await Promise.all([
      q<{ id: string; caseNumber: string; patientId: string }>(
        `SELECT id, "caseNumber", "patientId" FROM clinic_prosthetics.prosthetics_cases WHERE id = ANY($1::text[])`, prosCaseIds),
      q<{ id: string; firstName: string; lastName: string; patientNumber: string }>(
        `SELECT id, "firstName", "lastName", "patientNumber" FROM clinic_patients.patients WHERE id = ANY($1::text[])`,
        uniq(rows.map((r) => r.patientId))),
      q<{ userId: string; name: string }>(
        `SELECT "userId", TRIM(COALESCE("firstNameAr",'') || ' ' || COALESCE("lastNameAr",'')) AS name
         FROM users.employees WHERE "userId" = ANY($1::text[])`,
        uniq(rows.flatMap((r) => [r.requestedByUserId, r.resolvedByUserId]))),
      this.prisma.item.findMany({
        where: { id: { in: uniq(rows.map((r) => r.warehouseItemId)) } },
        select: { id: true, name: true, nameAr: true, partCode: true, sku: true },
      }),
      this.prisma.materialRequest.findMany({
        where: { id: { in: uniq(rows.map((r) => r.materialRequestId)) } },
        select: { id: true, documentNo: true, status: true },
      }),
    ]);
    const caseMap = new Map(cases.map((c) => [c.id, c]));
    const patientMap = new Map(patients.map((p) => [p.id, p]));
    const nameMap = new Map(people.map((p) => [p.userId, p.name]));
    const itemMap = new Map(items.map((i) => [i.id, i]));
    const requestMap = new Map(requests.map((m) => [m.id, m]));

    return rows.map((r) => {
      const patient = r.patientId ? patientMap.get(r.patientId) : null;
      return {
        id: r.id,
        department: r.department,
        componentId: r.componentId,
        caseId: r.department === 'PROSTHETICS' ? r.caseId : null,
        receptionId: r.department === 'ORTHOTICS' ? r.caseId : null,
        caseNumber: r.department === 'PROSTHETICS' ? caseMap.get(r.caseId)?.caseNumber ?? null : null,
        link: caseLink(r.department, r.caseId),
        patient: patient
          ? { id: patient.id, name: `${patient.firstName} ${patient.lastName}`.trim(), patientNumber: patient.patientNumber }
          : null,
        partCode: r.partCode,
        partName: r.partName,
        quantity: r.quantity,
        note: r.note,
        supplier: r.supplier,
        requestedBy: { userId: r.requestedByUserId, name: nameMap.get(r.requestedByUserId) ?? null },
        requestedAt: r.createdAt,
        status: r.status,
        rejectReason: r.rejectReason,
        warehouseItem: r.warehouseItemId ? itemMap.get(r.warehouseItemId) ?? { id: r.warehouseItemId } : null,
        materialRequest: r.materialRequestId ? requestMap.get(r.materialRequestId) ?? { id: r.materialRequestId } : null,
        resolvedBy: r.resolvedByUserId ? { userId: r.resolvedByUserId, name: nameMap.get(r.resolvedByUserId) ?? null } : null,
        resolvedAt: r.resolvedAt,
        legacyInventoryRequestId: r.legacyInventoryRequestId,
      };
    });
  }
}
