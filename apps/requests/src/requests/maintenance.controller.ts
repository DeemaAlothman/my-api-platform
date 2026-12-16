import { Controller, Get, Post, Body, Param, UseGuards, Headers } from '@nestjs/common';
import { MaintenanceService } from './maintenance.service';
import { JwtAuthGuard } from '@shared/auth';
import { PermissionsGuard } from '@shared';
import { Permission } from '@shared';
import { User } from '@shared/auth';
import { CreateMaintenanceDto, LogisticsDecisionDto, MaintenanceDecisionDto, MaintenanceCostsDto, MaintenanceCloseDto, CorrectMaintenanceAmountDto, MaintenanceDisburseDto } from './dto/maintenance.dto';

@Controller('requests/maintenance')
export class MaintenanceController {
  constructor(private readonly maintenance: MaintenanceService) {}

  // أي موظف يقدّم طلب صيانة
  @UseGuards(JwtAuthGuard)
  @Post()
  create(@User() user: any, @Body() dto: CreateMaintenanceDto) {
    return this.maintenance.create(dto, user.userId);
  }

  // مهام الصيانة المعيَّنة عليّ (الموظف المكلَّف)
  @UseGuards(JwtAuthGuard)
  @Get('my-tasks')
  myTasks(@User() user: any) {
    return this.maintenance.myTasks(user.userId);
  }

  // سجل الصيانة — كل الطلبات بكل حالاتها، للوجستي أو لأمين الصندوق (تكفي إحداهما).
  // قراءةٌ فقط: كلُّ إجراءٍ أدناه يبقى بصلاحيته وحدَها.
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permission('requests:lo-approve', 'requests:cashbox-disburse')
  @Get('log')
  maintenanceLog() {
    return this.maintenance.maintenanceLog();
  }

  // المدير المباشر: موافقة — الـ service يتحقق من canApprove بدون permission guard
  @UseGuards(JwtAuthGuard)
  @Post(':id/manager-approve')
  managerApprove(@User() user: any, @Param('id') id: string, @Body() dto: MaintenanceDecisionDto) {
    return this.maintenance.managerApprove(id, user.userId, true, dto?.notes);
  }

  // المدير المباشر: رفض
  @UseGuards(JwtAuthGuard)
  @Post(':id/manager-reject')
  managerReject(@User() user: any, @Param('id') id: string, @Body() dto: MaintenanceDecisionDto) {
    return this.maintenance.managerApprove(id, user.userId, false, dto?.notes);
  }

  // المسؤول اللوجستي: قرار + تعيين
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permission('requests:lo-approve')
  @Post(':id/logistics')
  logistics(@User() user: any, @Param('id') id: string, @Body() dto: LogisticsDecisionDto) {
    return this.maintenance.logisticsDecision(id, user.userId, dto);
  }

  // المدير التنفيذي: موافقة
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permission('requests:ceo-approve')
  @Post(':id/executive-approve')
  executiveApprove(@User() user: any, @Param('id') id: string, @Body() dto: MaintenanceDecisionDto) {
    return this.maintenance.executiveApprove(id, user.userId, true, dto?.notes);
  }

  // المدير التنفيذي: رفض
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permission('requests:ceo-approve')
  @Post(':id/executive-reject')
  executiveReject(@User() user: any, @Param('id') id: string, @Body() dto: MaintenanceDecisionDto) {
    return this.maintenance.executiveApprove(id, user.userId, false, dto?.notes);
  }

  // اللوجستي: تصحيح مبلغ الطلب وعملته قبل الصرف (للطلبات القديمة بلا عملة، أو لمبلغ خاطئ)
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permission('requests:lo-approve')
  @Post(':id/amount')
  correctAmount(@User() user: any, @Param('id') id: string, @Body() dto: CorrectMaintenanceAmountDto) {
    return this.maintenance.correctAmount(id, user.userId, dto);
  }

  // ── مسار الصرف والإنجاز ────────────────────────────────────────

  // أمين الصندوق: صرف المبلغ من صندوقه — يُنشئ أمر الصرف في الصندوق ويسحب المبلغ
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permission('requests:cashbox-disburse')
  @Post(':id/cashbox-disburse')
  cashboxDisburse(
    @User() user: any, @Param('id') id: string, @Headers('authorization') authorization: string,
    @Body() dto?: MaintenanceDisburseDto,
  ) {
    return this.maintenance.cashboxDisburse(id, user.userId, authorization, dto);
  }

  // اللوجستي: تأكيد استلام المبلغ ← قيد التنفيذ
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permission('requests:lo-approve')
  @Post(':id/confirm-receipt')
  confirmReceipt(@User() user: any, @Param('id') id: string) {
    return this.maintenance.confirmReceipt(id, user.userId);
  }

  // اللوجستي: الكلفة الحقيقية وكلفة الإنجاز ← منجز
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permission('requests:lo-approve')
  @Post(':id/costs')
  setCosts(@User() user: any, @Param('id') id: string, @Body() dto: MaintenanceCostsDto) {
    return this.maintenance.setCosts(id, user.userId, dto);
  }

  // أمين الصندوق: رفع المرفق النهائي ← مكتملة
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permission('requests:cashbox-disburse')
  @Post(':id/cashbox-complete')
  cashboxComplete(@User() user: any, @Param('id') id: string, @Body() dto: MaintenanceCloseDto) {
    return this.maintenance.cashboxComplete(id, user.userId, dto);
  }

  // المسار القديم — يبقى للطلبات التي هي الآن في ASSIGNED
  // الموظف المكلَّف: تم التنفيذ
  @UseGuards(JwtAuthGuard)
  @Post(':id/complete')
  complete(@User() user: any, @Param('id') id: string) {
    return this.maintenance.complete(id, user.userId);
  }
}
