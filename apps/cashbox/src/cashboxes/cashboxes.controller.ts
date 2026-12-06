import { Controller, Get, Post, Patch, Body, Param, UseGuards } from '@nestjs/common';
import { CashBoxesService } from './cashboxes.service';
import { CreateCashBoxDto, UpdateCashBoxDto } from './dto/cashbox.dto';
import { JwtAuthGuard } from '@shared/auth';
import { PermissionsGuard } from '@shared';
import { Permission } from '@shared';
import { User } from '@shared/auth/decorators/current-user.decorator';
import { PERMISSIONS } from '@shared/constants/permissions.constants';

@Controller('cashbox/boxes')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class CashBoxesController {
  constructor(private readonly service: CashBoxesService) {}

  @Get()
  @Permission(PERMISSIONS.CASHBOX.BOXES_READ)
  list() {
    return this.service.list();
  }

  // 🔴 قبل `:id` ضرورةً: المسارُ يُطابَق بترتيب التعريف، فلو تأخَّر لالتقطته `:id`
  // وصار «names» معرِّفَ صندوق.
  //
  // ومفتوحٌ لكلِّ من يُسجِّل حركةً أو جرداً أو يقرؤهما: الاسمُ والنوعُ والتفعيلُ
  // مرجعٌ تَحتاجه نوافذُهم، وحَجبُه خلف قراءة الصناديق كان يُعطِّل نافذةً يملك
  // صاحبُها حقَّ فتحِها.
  @Get('names')
  @Permission(
    PERMISSIONS.CASHBOX.BOXES_READ,
    PERMISSIONS.CASHBOX.TRANSACTIONS_READ,
    PERMISSIONS.CASHBOX.TRANSACTIONS_CREATE,
    PERMISSIONS.CASHBOX.TRANSACTIONS_DEPOSIT,
    PERMISSIONS.CASHBOX.COUNTS_READ,
    PERMISSIONS.CASHBOX.COUNTS_CREATE,
  )
  listNames() {
    return this.service.listNames();
  }

  @Get(':id')
  @Permission(PERMISSIONS.CASHBOX.BOXES_READ, PERMISSIONS.CASHBOX.MY_BOX_READ)
  async findOne(@Param('id') id: string, @User() user: any) {
    await this.service.assertCanReadBox(user, id, PERMISSIONS.CASHBOX.BOXES_READ);
    return this.service.findOne(id);
  }

  @Get(':id/balances')
  @Permission(PERMISSIONS.CASHBOX.BOXES_READ, PERMISSIONS.CASHBOX.MY_BOX_READ)
  async getBalances(@Param('id') id: string, @User() user: any) {
    await this.service.assertCanReadBox(user, id, PERMISSIONS.CASHBOX.BOXES_READ);
    return this.service.getBalances(id);
  }

  // المعلَّق يُعرَض إلى جانب الرصيد لا داخله: «بانتظار الاستلام» ما ينتظر إقرارَ
  // هذا الصندوق فيَدخله، و«قيد التسليم» ما خرج منه ينتظر إقرارَ غيره
  @Get(':id/pending')
  @Permission(PERMISSIONS.CASHBOX.BOXES_READ, PERMISSIONS.CASHBOX.MY_BOX_READ)
  async getPending(@Param('id') id: string, @User() user: any) {
    await this.service.assertCanReadBox(user, id, PERMISSIONS.CASHBOX.BOXES_READ);
    return this.service.getPendingTotals(id);
  }

  @Post()
  @Permission(PERMISSIONS.CASHBOX.BOXES_MANAGE)
  create(@Body() dto: CreateCashBoxDto) {
    return this.service.create(dto);
  }

  @Patch(':id')
  @Permission(PERMISSIONS.CASHBOX.BOXES_MANAGE)
  update(@Param('id') id: string, @Body() dto: UpdateCashBoxDto) {
    return this.service.update(id, dto);
  }

  @Post(':id/set-main')
  @Permission(PERMISSIONS.CASHBOX.BOXES_MANAGE)
  setMain(@Param('id') id: string) {
    return this.service.setMain(id);
  }
}

/**
 * `/cashbox/my-boxes` — صناديقُ المستخدم الحالي.
 *
 * في صفٍّ مستقلٍّ لأن بادئةَ الصناديق `cashbox/boxes`، ووضعُه هناك كان يجعله
 * `/cashbox/boxes/my-boxes` لا `/cashbox/my-boxes`. وهو خارجَ تلك البادئة فلا
 * تلتقطه `:id` أصلاً.
 */
@Controller('cashbox')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class MyCashBoxesController {
  constructor(private readonly service: CashBoxesService) {}

  @Get('my-boxes')
  @Permission(PERMISSIONS.CASHBOX.MY_BOX_READ)
  listMine(@User() user: any) {
    return this.service.listMine(user?.userId);
  }

  // الأسماءُ وحدَها — لقوائم الاختيار. ولمن يقرأ الصناديقَ عامةً أيضاً، فصناديقُه
  // التي هو أمينُها لا تَحتاج صلاحيةً أضيقَ ممّا يملك.
  @Get('my-boxes/names')
  @Permission(PERMISSIONS.CASHBOX.MY_BOX_READ, PERMISSIONS.CASHBOX.BOXES_READ)
  listMineNames(@User() user: any) {
    return this.service.listMineNames(user?.userId);
  }
}
