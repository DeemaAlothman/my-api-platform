import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard, User } from '@shared/auth';
import { Permission, PERMISSIONS, PermissionsGuard } from '@shared';
import { DashboardQueryDto } from './dashboard.dto';
import { DashboardService } from './dashboard.service';

// كل جزء يرجع فقط لمن يملك صلاحية قراءته، وإلا null
@Controller('quality/dashboard')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class DashboardController {
  constructor(private readonly service: DashboardService) {}

  @Get()
  @Permission(PERMISSIONS.QUALITY.DASHBOARD_READ)
  get(@Query() q: DashboardQueryDto, @User() user: any) {
    return this.service.get(q, user);
  }
}
