import { Body, Controller, Get, Param, ParseEnumPipe, ParseUUIDPipe, Put, Query, UseGuards } from '@nestjs/common';
import { AuditDepartment } from '@prisma/client';
import { JwtAuthGuard, User } from '@shared/auth';
import { Permission, PERMISSIONS, PermissionsGuard } from '@shared';
import { FileAuditsQueryDto, ReviewFileDto } from './file-audits.dto';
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

  @Get()
  @Permission(Q.FILE_AUDITS_READ)
  list(@Query() q: FileAuditsQueryDto) {
    return this.service.list(q);
  }

  @Get(':department/:fileId')
  @Permission(Q.FILE_AUDITS_READ)
  findOne(
    @Param('department', new ParseEnumPipe(AuditDepartment)) department: AuditDepartment,
    @Param('fileId', ParseUUIDPipe) fileId: string,
  ) {
    return this.service.findOne(department, fileId);
  }

  @Put(':department/:fileId')
  @Permission(Q.FILE_AUDITS_MANAGE)
  review(
    @Param('department', new ParseEnumPipe(AuditDepartment)) department: AuditDepartment,
    @Param('fileId', ParseUUIDPipe) fileId: string,
    @Body() dto: ReviewFileDto,
    @User() user: any,
  ) {
    return this.service.review(department, fileId, dto, user);
  }
}
