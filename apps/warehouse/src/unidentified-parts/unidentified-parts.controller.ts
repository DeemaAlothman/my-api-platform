import { BadRequestException, Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '@shared/auth';
import { PermissionsGuard, Permission, InternalAuthGuard } from '@shared';
import { User } from '@shared/auth/decorators/current-user.decorator';
import { PERMISSIONS } from '@shared/constants/permissions.constants';
import { UnidentifiedPartsService } from './unidentified-parts.service';
import {
  CreateItemFromUnidentifiedPartDto, CreateUnidentifiedPartDto, LinkUnidentifiedPartDto,
  RejectUnidentifiedPartDto, UNIDENTIFIED_DEPARTMENTS,
} from './dto/unidentified-parts.dto';

const STATUSES = ['PENDING', 'LINKED', 'CREATED', 'REJECTED', 'CANCELLED'];

// خدمة-لخدمة (الأطراف، المقومات) — قبل المسار العام حتى لا يُبلَع «internal» كمعرّف
@Controller('warehouse/unidentified-parts/internal')
export class UnidentifiedPartsInternalController {
  constructor(private readonly service: UnidentifiedPartsService) {}

  @Post()
  @UseGuards(InternalAuthGuard)
  create(@Body() dto: CreateUnidentifiedPartDto) {
    return this.service.createInternal(dto);
  }
}

@Controller('warehouse/unidentified-parts')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class UnidentifiedPartsController {
  constructor(private readonly service: UnidentifiedPartsService) {}

  @Get()
  @Permission(PERMISSIONS.WAREHOUSE.UNIDENTIFIED_PARTS_MANAGE)
  list(
    @Query('status') status?: string,
    @Query('department') department?: string,
    @Query('search') search?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    if (status && !STATUSES.includes(status)) {
      throw new BadRequestException({ code: 'INVALID_STATUS', message: `الحالة يجب أن تكون: ${STATUSES.join('، ')}` });
    }
    if (department && !UNIDENTIFIED_DEPARTMENTS.includes(department)) {
      throw new BadRequestException({ code: 'INVALID_DEPARTMENT', message: 'القسم يجب أن يكون PROSTHETICS أو ORTHOTICS' });
    }
    return this.service.list({
      status, department, search,
      page: page ? parseInt(page, 10) : undefined,
      limit: limit ? parseInt(limit, 10) : undefined,
    });
  }

  @Get(':id')
  @Permission(PERMISSIONS.WAREHOUSE.UNIDENTIFIED_PARTS_MANAGE)
  findOne(@Param('id') id: string) {
    return this.service.findOne(id);
  }

  @Post(':id/link')
  @Permission(PERMISSIONS.WAREHOUSE.UNIDENTIFIED_PARTS_MANAGE)
  link(@Param('id') id: string, @Body() dto: LinkUnidentifiedPartDto, @User() user: any) {
    return this.service.link(id, dto, user.userId);
  }

  @Post(':id/create-item')
  @Permission(PERMISSIONS.WAREHOUSE.UNIDENTIFIED_PARTS_MANAGE)
  createItem(@Param('id') id: string, @Body() dto: CreateItemFromUnidentifiedPartDto, @User() user: any) {
    return this.service.createItem(id, dto, user.userId);
  }

  @Post(':id/reject')
  @Permission(PERMISSIONS.WAREHOUSE.UNIDENTIFIED_PARTS_MANAGE)
  reject(@Param('id') id: string, @Body() dto: RejectUnidentifiedPartDto, @User() user: any) {
    return this.service.reject(id, dto.reason, user.userId);
  }
}
