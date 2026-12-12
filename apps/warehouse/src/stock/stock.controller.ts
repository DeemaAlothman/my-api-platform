import { Controller, Get, Post, Body, Query, UseGuards } from '@nestjs/common';
import { StockService } from './stock.service';
import { AdjustStockDto, SetMinStockDto } from './dto/stock.dto';
import { JwtAuthGuard } from '@shared/auth';
import { PermissionsGuard } from '@shared';
import { Permission } from '@shared';
import { User } from '@shared/auth/decorators/current-user.decorator';
import { PERMISSIONS } from '@shared/constants/permissions.constants';

// أكثر من مستودع: ?warehouseId=a&warehouseId=b (أو ?warehouseId=a,b). الغياب = كل المستودعات
const toIdList = (v?: string | string[]): string[] =>
  (Array.isArray(v) ? v : v ? [v] : [])
    .flatMap((x) => String(x).split(','))
    .map((x) => x.trim())
    .filter(Boolean);

@Controller('warehouse/stock')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class StockController {
  constructor(private readonly service: StockService) {}

  @Get('balances')
  @Permission(PERMISSIONS.WAREHOUSE.STOCK_READ)
  listBalances(@Query('warehouseId') warehouseId?: string, @Query('itemId') itemId?: string) {
    return this.service.listBalances({ warehouseId, itemId });
  }

  @Get('movements')
  @Permission(PERMISSIONS.WAREHOUSE.STOCK_READ)
  listMovements(
    @Query('warehouseId') warehouseId?: string | string[],
    @Query('itemId') itemId?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.service.listMovements({
      warehouseIds: toIdList(warehouseId),
      itemId,
      dateFrom,
      dateTo,
      page: page ? parseInt(page, 10) : undefined,
      limit: limit ? parseInt(limit, 10) : undefined,
    });
  }

  @Post('adjust')
  @Permission(PERMISSIONS.WAREHOUSE.STOCK_ADJUST)
  adjust(@Body() dto: AdjustStockDto, @User() user: any) {
    return this.service.adjust(dto, user.userId);
  }

  @Get('low-stock')
  @Permission(PERMISSIONS.WAREHOUSE.STOCK_READ)
  lowStock(@Query('warehouseId') warehouseId?: string | string[]) {
    return this.service.lowStock(toIdList(warehouseId));
  }

  @Post('min-stock')
  @Permission(PERMISSIONS.WAREHOUSE.STOCK_ADJUST)
  setMinStock(@Body() dto: SetMinStockDto) {
    return this.service.setMinStock(dto.warehouseId, dto.itemId, dto.minStock);
  }
}
