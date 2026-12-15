import { Controller, Get, Post, Patch, Body, Param, UseGuards } from '@nestjs/common';
import { CurrenciesService } from './currencies.service';
import { CreateCurrencyDto, UpdateCurrencyDto } from './dto/currency.dto';
import { JwtAuthGuard } from '@shared/auth';
import { User } from '@shared/auth/decorators/current-user.decorator';
import { PermissionsGuard } from '@shared';
import { Permission } from '@shared';
import { PERMISSIONS } from '@shared/constants/permissions.constants';

@Controller('cashbox/currencies')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class CurrenciesController {
  constructor(private readonly service: CurrenciesService) {}

  // قائمةُ العملات مرجعٌ تحتاجه نوافذُ الحركات، فلا تُحجَب عمّن يُسجِّل حركةً وهو
  // لا يَقرأ الصناديق: حَجبُها كان يُعطِّل نافذةً يملك صاحبُها حقَّ فتحِها.
  // وهي أسماءُ عملاتٍ ورموزُها — لا رصيدَ فيها ولا مبلغ.
  @Get()
  @Permission(
    PERMISSIONS.CASHBOX.BOXES_READ,
    PERMISSIONS.CASHBOX.TRANSACTIONS_DEPOSIT,
    PERMISSIONS.CASHBOX.TRANSACTIONS_CREATE,
  )
  list() {
    return this.service.listCurrencies();
  }

  // للنوافذ خارج الصندوق (كمعالجة طلب الصيانة): يكفي تسجيلُ الدخول، وعمداً بلا
  // @Permission — فصلاحيةُ صندوقٍ تُظهر لصاحبها تاباتِ الصندوق كلَّها.
  // ولذلك لا تُرجِع إلا الاسمَ والرمز: لا حدَّ موافقةٍ ولا رصيد.
  @Get('options')
  options() {
    return this.service.listCurrencyOptions();
  }

  @Post()
  @Permission(PERMISSIONS.CASHBOX.BOXES_MANAGE)
  create(@Body() dto: CreateCurrencyDto) {
    return this.service.createCurrency(dto.code, dto.name);
  }

  // حدُّ موافقة المدير التنفيذي لهذه العملة. `null` يرفع الحدّ.
  @Patch(':id')
  @Permission(PERMISSIONS.CASHBOX.BOXES_MANAGE)
  update(@Param('id') id: string, @Body() dto: UpdateCurrencyDto, @User() user: any) {
    return this.service.setCeoApprovalThreshold(id, dto.ceoApprovalThreshold ?? null, user?.userId);
  }
}
