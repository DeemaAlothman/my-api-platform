import { Controller, Get, Post, Patch, Body, Param, Query, UseGuards } from '@nestjs/common';
import { MaterialRequestsService } from './material-requests.service';
import {
  CreateMaterialRequestDto, ApproveMaterialRequestDto, RejectMaterialRequestDto, IssueMaterialRequestDto,
  CreateFromPartCodeDto, ReviseMaterialRequestDto,
} from './dto/material-request.dto';
import { JwtAuthGuard } from '@shared/auth';
import { PermissionsGuard, InternalAuthGuard } from '@shared';
import { Permission } from '@shared';
import { User } from '@shared/auth/decorators/current-user.decorator';
import { PERMISSIONS } from '@shared/constants/permissions.constants';

// نقطة داخلية (خدمة-لخدمة): لربط خدمات خارجية مثل الأطراف الصناعية بدون أي أثر على مسارات المستخدمين
@Controller('warehouse/material-requests/internal')
export class MaterialRequestsInternalController {
  constructor(private readonly service: MaterialRequestsService) {}

  @Post('from-part-code')
  @UseGuards(InternalAuthGuard)
  createFromPartCode(@Body() dto: CreateFromPartCodeDto) {
    return this.service.createFromPartCode(dto);
  }

  @Get(':id')
  @UseGuards(InternalAuthGuard)
  getStatus(@Param('id') id: string) {
    return this.service.getStatusInternal(id);
  }
}

@Controller('warehouse/material-requests')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class MaterialRequestsController {
  constructor(private readonly service: MaterialRequestsService) {}

  // طلباتي أنا فقط — قبل :id لتفادي التقاطها كمعرّف
  @Get('my')
  @Permission(PERMISSIONS.WAREHOUSE.MATERIAL_REQUESTS_READ_OWN)
  listMine(@User() user: any) {
    return this.service.listMine(user.userId);
  }

  // قوائمُ نموذج الطلب — أسماءُ المستودعات والأصناف وحدَها.
  //
  // 🔴 قبل `@Get(':id')` وإلا قُرئ «options» معرِّفَ طلبٍ ولم يُنادَ أبداً.
  //
  // والصلاحيةُ صلاحيةُ الطلب لا صلاحيةُ المستودع: من يُنشئ طلباً يحتاج أن يَرى
  // ما يَطلبه، ولا يُفتَح له المستودعُ كلُّه لأجل ذلك. ومعها صلاحيةُ الاعتماد،
  // فأمينُ المستودع يحتاج القوائمَ نفسَها حين يُصحِّح الطلب.
  @Get('options')
  @Permission(
    PERMISSIONS.WAREHOUSE.MATERIAL_REQUESTS_CREATE,
    PERMISSIONS.WAREHOUSE.MATERIAL_REQUESTS_APPROVE,
  )
  options(@Query('warehouseId') warehouseId?: string) {
    return this.service.options(warehouseId);
  }

  @Get()
  @Permission(PERMISSIONS.WAREHOUSE.MATERIAL_REQUESTS_READ)
  list(
    @Query('status') status?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.service.list({
      status, warehouseId,
      page: page ? parseInt(page, 10) : undefined,
      limit: limit ? parseInt(limit, 10) : undefined,
    });
  }

  @Get(':id')
  @Permission(PERMISSIONS.WAREHOUSE.MATERIAL_REQUESTS_READ, PERMISSIONS.WAREHOUSE.MATERIAL_REQUESTS_READ_OWN)
  findOne(@Param('id') id: string) {
    return this.service.findOne(id);
  }

  @Post()
  @Permission(PERMISSIONS.WAREHOUSE.MATERIAL_REQUESTS_CREATE)
  create(@Body() dto: CreateMaterialRequestDto, @User() user: any) {
    return this.service.create(dto, user.userId);
  }

  // تصحيحُ الصنف قبل الاعتماد — لأمين المستودع، بصلاحية الاعتماد نفسِها.
  // ولا حذفَ فيه ولا مساسَ بالكميات المطلوبة.
  @Patch(':id/revise')
  @Permission(PERMISSIONS.WAREHOUSE.MATERIAL_REQUESTS_APPROVE)
  revise(@Param('id') id: string, @Body() dto: ReviseMaterialRequestDto, @User() user: any) {
    return this.service.revise(id, dto, user.userId);
  }

  @Post(':id/approve')
  @Permission(PERMISSIONS.WAREHOUSE.MATERIAL_REQUESTS_APPROVE)
  approve(@Param('id') id: string, @Body() dto: ApproveMaterialRequestDto, @User() user: any) {
    return this.service.approve(id, dto, user.userId);
  }

  @Post(':id/reject')
  @Permission(PERMISSIONS.WAREHOUSE.MATERIAL_REQUESTS_APPROVE)
  reject(@Param('id') id: string, @Body() dto: RejectMaterialRequestDto, @User() user: any) {
    return this.service.reject(id, dto, user.userId);
  }

  @Post(':id/issue')
  @Permission(PERMISSIONS.WAREHOUSE.MATERIAL_REQUESTS_APPROVE)
  issue(@Param('id') id: string, @Body() dto: IssueMaterialRequestDto, @User() user: any) {
    return this.service.issue(id, dto, user.userId);
  }
}
