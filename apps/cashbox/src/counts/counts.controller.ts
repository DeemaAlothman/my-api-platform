import { Controller, Get, Post, Body, Query, UseGuards } from '@nestjs/common';
import { CountsService } from './counts.service';
import { CashBoxesService } from '../cashboxes/cashboxes.service';
import { CreateCashCountDto, ListCashCountsQueryDto } from './dto/count.dto';
import { JwtAuthGuard } from '@shared/auth';
import { PermissionsGuard } from '@shared';
import { Permission } from '@shared';
import { User } from '@shared/auth/decorators/current-user.decorator';
import { PERMISSIONS } from '@shared/constants/permissions.constants';

@Controller('cashbox/counts')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class CountsController {
  constructor(
    private readonly service: CountsService,
    private readonly cashBoxes: CashBoxesService,
  ) {}

  // كما في الحركات: صاحبُ «صندوقي» لا يَقرأ الجردَ إلا مفلتراً على صندوقه.
  @Get()
  @Permission(PERMISSIONS.CASHBOX.COUNTS_READ, PERMISSIONS.CASHBOX.MY_BOX_READ)
  async list(@Query() query: ListCashCountsQueryDto, @User() user: any) {
    await this.cashBoxes.assertCanReadBox(user, query.cashBoxId, PERMISSIONS.CASHBOX.COUNTS_READ);
    return this.service.list(query);
  }

  @Post()
  @Permission(PERMISSIONS.CASHBOX.COUNTS_CREATE)
  create(@Body() dto: CreateCashCountDto, @User() user: any) {
    return this.service.create(dto, user.userId);
  }
}
