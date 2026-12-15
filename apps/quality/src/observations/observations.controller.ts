import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard, User } from '@shared/auth';
import { Permission, PERMISSIONS, PermissionsGuard } from '@shared';
import {
  CreateObservationDto, FollowUpDto, ObservationsQueryDto, StatusChangeDto, UpdateObservationDto,
} from './observations.dto';
import { ObservationsService } from './observations.service';

const Q = PERMISSIONS.QUALITY;

@Controller('quality/observations')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class ObservationsController {
  constructor(private readonly service: ObservationsService) {}

  @Get()
  @Permission(Q.OBSERVATIONS_READ)
  list(@Query() q: ObservationsQueryDto) {
    return this.service.list(q);
  }

  @Post()
  @Permission(Q.OBSERVATIONS_MANAGE)
  create(@Body() dto: CreateObservationDto, @User() user: any) {
    return this.service.create(dto, user);
  }

  @Get(':id')
  @Permission(Q.OBSERVATIONS_READ)
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.findOne(id);
  }

  @Patch(':id')
  @Permission(Q.OBSERVATIONS_MANAGE)
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateObservationDto) {
    return this.service.update(id, dto);
  }

  @Post(':id/follow-ups')
  @Permission(Q.OBSERVATIONS_MANAGE)
  followUp(@Param('id', ParseUUIDPipe) id: string, @Body() dto: FollowUpDto, @User() user: any) {
    return this.service.addFollowUp(id, dto.note, user);
  }

  @Post(':id/close')
  @HttpCode(200)
  @Permission(Q.OBSERVATIONS_MANAGE)
  close(@Param('id', ParseUUIDPipe) id: string, @Body() dto: StatusChangeDto, @User() user: any) {
    return this.service.setStatus(id, 'CLOSED', dto?.note, user);
  }

  @Post(':id/reopen')
  @HttpCode(200)
  @Permission(Q.OBSERVATIONS_MANAGE)
  reopen(@Param('id', ParseUUIDPipe) id: string, @Body() dto: StatusChangeDto, @User() user: any) {
    return this.service.setStatus(id, 'IN_FOLLOW_UP', dto?.note, user);
  }
}
