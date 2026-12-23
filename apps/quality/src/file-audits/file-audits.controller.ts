import { Body, Controller, Get, Param, ParseEnumPipe, ParseUUIDPipe, Put, Query, UseGuards } from '@nestjs/common';
import { AuditDepartment } from '@prisma/client';
import { JwtAuthGuard, User } from '@shared/auth';
import { Permission, PERMISSIONS, PermissionsGuard } from '@shared';
import { APPOINTMENT_TYPES } from './appointment-types';
import { FileAuditsQueryDto, ReviewFileDto, ReviewsQueryDto } from './file-audits.dto';
import { FileAuditsService } from './file-audits.service';

const Q = PERMISSIONS.QUALITY;

@Controller('quality/file-audits')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class FileAuditsController {
  constructor(private readonly service: FileAuditsService) {}

  @Get('departments')
  @Permission(Q.FILE_AUDITS_READ)
  departments() {
    return this.service.departments();
  }

  @Get('appointment-types')
  @Permission(Q.FILE_AUDITS_READ)
  appointmentTypes() {
    return Object.entries(APPOINTMENT_TYPES).map(([code, nameAr]) => ({ code, nameAr }));
  }

  // تبويب المراجعات: سطر لكل مريض بعدد مواعيد «مراجعة» وآخرها
  @Get('reviews')
  @Permission(Q.FILE_AUDITS_READ)
  reviews(@Query() q: ReviewsQueryDto) {
    return this.service.reviews(q);
  }

  @Get()
  @Permission(Q.FILE_AUDITS_READ)
  list(@Query() q: FileAuditsQueryDto) {
    return this.service.list(q);
  }

  // fileId = معرّف الموعد. والقسم المعتمد يُحسب من الموعد نفسه، لا من المسار
  @Get(':department/:fileId')
  @Permission(Q.FILE_AUDITS_READ)
  findOne(
    @Param('department', new ParseEnumPipe(AuditDepartment)) _department: AuditDepartment,
    @Param('fileId', ParseUUIDPipe) fileId: string,
  ) {
    return this.service.findOne(fileId);
  }

  @Put(':department/:fileId')
  @Permission(Q.FILE_AUDITS_MANAGE)
  review(
    @Param('department', new ParseEnumPipe(AuditDepartment)) _department: AuditDepartment,
    @Param('fileId', ParseUUIDPipe) fileId: string,
    @Body() dto: ReviewFileDto,
    @User() user: any,
  ) {
    return this.service.review(fileId, dto, user);
  }
}
