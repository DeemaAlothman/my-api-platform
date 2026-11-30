import { Body, Controller, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { WarningsService } from './warnings.service';
import { JwtAuthGuard, User } from '@shared/auth';
import { PermissionsGuard, Permission, PERMISSIONS } from '@shared';
import { IssueWarningDto, CancelWarningDto } from './dto/warning.dto';

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('employee-warnings')
export class WarningsController {
  constructor(private readonly service: WarningsService) {}

  // إنذارات موظف + العدد الفعّال + كم يفصله عن الحدث التالي بالإضبارة
  @Get(':employeeId')
  @Permission(PERMISSIONS.HR_WARNINGS.ISSUE)
  listForEmployee(@Param('employeeId') employeeId: string) {
    return this.service.listForEmployee(employeeId);
  }

  @Post()
  @Permission(PERMISSIONS.HR_WARNINGS.ISSUE)
  issue(@Body() dto: IssueWarningDto, @User() user: any) {
    return this.service.issue(dto, user?.userId);
  }

  // الإلغاء لا يحذف — الصفّ يبقى ويخرج من العدّ
  @Patch(':id/cancel')
  @Permission(PERMISSIONS.HR_WARNINGS.ISSUE)
  cancel(@Param('id') id: string, @Body() dto: CancelWarningDto, @User() user: any) {
    return this.service.cancel(id, dto.reason, user?.userId);
  }
}
