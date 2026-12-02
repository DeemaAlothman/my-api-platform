import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateWarehouseDto, UpdateWarehouseDto } from './dto/warehouse.dto';

@Injectable()
export class WarehousesService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll() {
    return this.prisma.warehouse.findMany({ orderBy: { name: 'asc' } });
  }

  async findOne(id: string) {
    const warehouse = await this.prisma.warehouse.findUnique({ where: { id } });
    if (!warehouse) throw new NotFoundException({ code: 'WAREHOUSE_NOT_FOUND', message: 'المستودع غير موجود' });
    return warehouse;
  }

  /**
   * كودٌ تلقائي على نسق بقيّة وثائق المستودعات (`VTX-ITM`, `VTX-INV`, `VTX-TRF` …):
   * `VTX-WH-000001`.
   *
   * الترتيبُ نصيٌّ كما في سائر المولّدات، وهو يطابق الترتيبَ العددي ما دام الحشوُ ستَّ
   * خاناتٍ دائماً. والأكوادُ اليدويةُ القائمة (`WH-MAIN` وأخواتها) خارجَ النسق فلا تدخل
   * في العدّ — ولهذا يُفحَص كلُّ مرشَّحٍ قبل استعماله بدل الاكتفاء بالأخير: فكودٌ يدويٌّ
   * صادفَ النسقَ لا يُسبِّب تصادماً، وقيدُ التفرّد على العمود هو الضمانةُ الأخيرة تحته.
   */
  private async generateCode(): Promise<string> {
    const last = await this.prisma.warehouse.findFirst({
      where: { code: { startsWith: 'VTX-WH-' } },
      orderBy: { code: 'desc' },
      select: { code: true },
    });

    const parsed = last ? parseInt(last.code.replace('VTX-WH-', ''), 10) : 0;
    const start = Number.isFinite(parsed) ? parsed : 0;

    for (let i = 1; i <= 50; i++) {
      const candidate = `VTX-WH-${String(start + i).padStart(6, '0')}`;
      const taken = await this.prisma.warehouse.findUnique({
        where: { code: candidate },
        select: { id: true },
      });
      if (!taken) return candidate;
    }

    throw new BadRequestException({
      code: 'CODE_GENERATION_FAILED',
      message: 'تعذّر توليد كود مستودع جديد — يرجى إرسال الكود يدوياً',
    });
  }

  async create(dto: CreateWarehouseDto) {
    const code = dto.code?.trim() || (await this.generateCode());

    const existing = await this.prisma.warehouse.findUnique({ where: { code } });
    if (existing) throw new BadRequestException({ code: 'DUPLICATE_CODE', message: 'يوجد مستودع بنفس الكود مسبقاً' });

    return this.prisma.warehouse.create({ data: { ...dto, code } as any });
  }

  async update(id: string, dto: UpdateWarehouseDto) {
    await this.findOne(id);
    return this.prisma.warehouse.update({ where: { id }, data: dto as any });
  }

  /**
   * ما هو مرتبطٌ بالمستودع من بياناتٍ قائمة، مُعَدّاً صنفاً صنفاً.
   *
   * العلاقاتُ العشرُ كلُّها بلا `onDelete`، أي `RESTRICT` ⇒ قاعدةُ البيانات نفسُها ترفض
   * حذفَ مستودعٍ عليه أيُّ صفّ. وهذا العَدُّ فوقها ليُعطيَ رسالةً مفهومةً تُسمّي ما يمنع
   * الحذفَ بدل خطأِ مفتاحٍ أجنبيٍّ غامض — لا ليحلَّ محلَّها.
   */
  private async countAttached(id: string): Promise<Record<string, number>> {
    const [
      balances, movements, materialRequests, purchaseInvoices,
      transfersFrom, transfersTo, returns, returnItems, itemSettings, inventoryCounts,
    ] = await Promise.all([
      this.prisma.stockBalance.count({ where: { warehouseId: id } }),
      this.prisma.stockMovement.count({ where: { warehouseId: id } }),
      this.prisma.materialRequest.count({ where: { warehouseId: id } }),
      this.prisma.purchaseInvoice.count({ where: { warehouseId: id } }),
      this.prisma.stockTransfer.count({ where: { fromWarehouseId: id } }),
      this.prisma.stockTransfer.count({ where: { toWarehouseId: id } }),
      this.prisma.return.count({ where: { warehouseId: id } }),
      this.prisma.returnItem.count({ where: { postedWarehouseId: id } }),
      this.prisma.itemWarehouseSetting.count({ where: { warehouseId: id } }),
      this.prisma.inventoryCount.count({ where: { warehouseId: id } }),
    ]);

    const pairs: Array<[string, number]> = [
      ['أرصدة مخزون', balances],
      ['حركات مخزون', movements],
      ['طلبات مواد', materialRequests],
      ['فواتير شراء', purchaseInvoices],
      ['تحويلات صادرة', transfersFrom],
      ['تحويلات واردة', transfersTo],
      ['مرتجعات', returns],
      ['بنود مرتجعات', returnItems],
      ['إعدادات أصناف', itemSettings],
      ['عمليات جرد', inventoryCounts],
    ];

    const attached: Record<string, number> = {};
    for (const [label, n] of pairs) if (n > 0) attached[label] = n;
    return attached;
  }

  /** ما يمنع حذفَ المستودع، للعرض قبل الضغط على زرّ الحذف. */
  async deletionPreview(id: string) {
    const warehouse = await this.findOne(id);
    const attached = await this.countAttached(id);
    return {
      id: warehouse.id,
      code: warehouse.code,
      name: warehouse.name,
      canDelete: Object.keys(attached).length === 0,
      attached,
    };
  }

  /**
   * حذفُ مستودعٍ فارغٍ تماماً، لا غير.
   *
   * مستودعٌ عليه حركةٌ أو رصيدٌ أو فاتورة لا يُحذَف: حذفُه يعني فقدانَ تاريخه، والصواب
   * تعطيلُه بـ`isActive = false` فيخرج من الاستعمال ويبقى تاريخُه كما هو.
   */
  async remove(id: string) {
    const warehouse = await this.findOne(id);
    const attached = await this.countAttached(id);

    if (Object.keys(attached).length > 0) {
      const detail = Object.entries(attached).map(([k, v]) => `${k}: ${v}`).join('، ');
      throw new BadRequestException({
        code: 'WAREHOUSE_NOT_EMPTY',
        message: `لا يمكن حذف المستودع «${warehouse.name}» لأن عليه بيانات (${detail}). يمكن تعطيله بدل حذفه.`,
        attached,
      });
    }

    await this.prisma.warehouse.delete({ where: { id } });
    return { deleted: true, id, code: warehouse.code, name: warehouse.name };
  }
}
