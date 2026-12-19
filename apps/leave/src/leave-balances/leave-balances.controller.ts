import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { LeaveBalancesService } from './leave-balances.service';
import { JwtAuthGuard } from '@shared/auth';
import { PermissionsGuard } from '@shared';
import { Permission } from '@shared';
import { EmployeeId } from '@shared/auth';
import { EmployeeInterceptor } from '../common/interceptors/employee.interceptor';

@Controller('leave-balances')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@UseInterceptors(EmployeeInterceptor)
export class LeaveBalancesController {
  constructor(private readonly leaveBalancesService: LeaveBalancesService) { }

  // الحصول على جميع الأرصدة (HR/Admin)
  @Get()
  @Permission('leave_balances:read_all')
  findAll(@Query('year') year?: string) {
    const yearNum = year ? parseInt(year, 10) : undefined;
    return this.leaveBalancesService.findAll(yearNum);
  }

  // الحصول على رصيد الموظف الحالي
  @Get('my')
  @Permission('leave_balances:read')
  findMy(@EmployeeId() employeeId: string, @Query('year') year?: string) {
    const yearNum = year ? parseInt(year, 10) : undefined;
    return this.leaveBalancesService.findByEmployee(employeeId, yearNum);
  }

  // أرصدة المرؤوسين المباشرين للمستخدم الحالي — المدير مفروض من التوكن، ومن ليس مديراً ترجع له قائمة فارغة
  @Get('my-team')
  @Permission('leave_balances:read')
  findMyTeam(
    @EmployeeId() managerEmployeeId: string,
    @Query('year') year?: string,
    @Query('search') search?: string,
  ) {
    const yearNum = year ? parseInt(year, 10) : undefined;
    return this.leaveBalancesService.findByManager(managerEmployeeId, yearNum, search);
  }

  // الحصول على رصيد موظف معين (HR فقط)
  @Get('employee/:employeeId')
  @Permission('leave_balances:read_all')
  findByEmployee(@Param('employeeId') employeeId: string, @Query('year') year?: string) {
    const yearNum = year ? parseInt(year, 10) : undefined;
    return this.leaveBalancesService.findByEmployee(employeeId, yearNum);
  }

  // ملخص الإجازة السنوية لموظف معين: المستحق مقابل المأخوذ بسنة محددة
  @Get('employee/:employeeId/annual-summary')
  @Permission('leave_balances:read_all')
  getAnnualSummary(@Param('employeeId') employeeId: string, @Query('year') year?: string) {
    const yearNum = year ? parseInt(year, 10) : undefined;
    return this.leaveBalancesService.getAnnualSummary(employeeId, yearNum);
  }

  // تفاصيل رصيد HOURLY_PAID الشهري — الطلبات مقابل التأخيرات
  @Get(':employeeId/hourly-monthly')
  @Permission('leave_balances:read_all')
  getHourlyMonthly(
    @Param('employeeId') employeeId: string,
    @Query('year') year?: string,
    @Query('month') month?: string,
  ) {
    const yearNum = year ? parseInt(year, 10) : undefined;
    const monthNum = month ? parseInt(month, 10) : undefined;
    return this.leaveBalancesService.getHourlyMonthly(employeeId, yearNum, monthNum);
  }

  // الحصول على رصيد محدد
  @Get(':id')
  @Permission('leave_balances:read')
  findOne(@Param('id') id: string) {
    return this.leaveBalancesService.findOne(id);
  }

  // إنشاء رصيد جديد (HR فقط)
  @Post()
  @Permission('leave_balances:create')
  create(
    @Body()
    body: {
      employeeId: string;
      leaveTypeId: string;
      year: number;
      totalDays: number;
    },
  ) {
    return this.leaveBalancesService.create(
      body.employeeId,
      body.leaveTypeId,
      body.year,
      body.totalDays,
    );
  }

  // تعديل رصيد (HR فقط)
  @Post(':id/adjust')
  @Permission('leave_balances:adjust')
  adjust(
    @Param('id') id: string,
    @Body() body: { adjustmentDays: number; adjustmentReason: string },
  ) {
    return this.leaveBalancesService.adjust(id, body.adjustmentDays, body.adjustmentReason);
  }

  // ترحيل أرصدة موظف (HR فقط)
  @Post('employee/:employeeId/carry-over')
  @Permission('leave_balances:carry_over')
  carryOver(
    @Param('employeeId') employeeId: string,
    @Body() body: { fromYear: number; toYear: number },
  ) {
    return this.leaveBalancesService.carryOver(employeeId, body.fromYear, body.toYear);
  }

  // تهيئة أرصدة موظف جديد (HR فقط)
  @Post('employee/:employeeId/initialize')
  @Permission('leave_balances:initialize')
  initialize(@Param('employeeId') employeeId: string, @Query('year') year?: string) {
    const yearNum = year ? parseInt(year, 10) : undefined;
    return this.leaveBalancesService.initializeForEmployee(employeeId, yearNum);
  }

  // حذف رصيد (HR فقط)
  @Delete(':id')
  @Permission('leave_balances:delete')
  remove(@Param('id') id: string) {
    return this.leaveBalancesService.remove(id);
  }
}
