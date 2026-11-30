import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { PassportModule } from '@nestjs/passport';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { PrismaService } from './prisma/prisma.service';
import { UsersModule } from './users/users.module';
import { EmployeesModule } from './employees/employees.module';
import { DepartmentsModule } from './departments/departments.module';
import { RolesModule } from './roles/roles.module';
import { JobTitlesModule } from './job-titles/job-titles.module';
import { JobGradesModule } from './job-grades/job-grades.module';
import { CustodiesModule } from './custodies/custodies.module';
import { NotificationsModule } from './notifications/notifications.module';
import { OnboardingModule } from './onboarding/onboarding.module';
import { DocumentsModule } from './documents/documents.module';
import { HrReportsModule } from './hr-reports/hr-reports.module';
import { AuditLogsModule } from './audit-logs/audit-logs.module';
import { DashboardDataModule } from './dashboard/dashboard-data.module';
import { SalaryAdvancesModule } from './salary-advances/salary-advances.module';
import { SalesCommissionsModule } from './sales-commissions/sales-commissions.module';
import { DelegationsModule } from './delegations/delegations.module';
import { WarningsModule } from './warnings/warnings.module';
import { JwtStrategy, PRISMA_FOR_JWT } from '@shared/auth';
import { AuditInterceptor } from './common/interceptors/audit.interceptor';

@Module({
  imports: [
    // طلبات كل الموظفين بتوصل عبر الـ gateway بنفس IP الداخلي، فهاد الحد فعلياً مشترك للشركة كلها وليس لكل مستخدم
    ThrottlerModule.forRoot([
      { name: 'hour', ttl: 3600000, limit: 30000 },
    ]),
    ScheduleModule.forRoot(),
    PassportModule,
    JwtModule.register({
      secret: process.env.JWT_ACCESS_SECRET!,
      signOptions: { expiresIn: '15m' },
    }),
    UsersModule,
    EmployeesModule,
    DepartmentsModule,
    RolesModule,
    JobTitlesModule,
    JobGradesModule,
    CustodiesModule,
    NotificationsModule,
    OnboardingModule,
    DocumentsModule,
    HrReportsModule,
    AuditLogsModule,
    DashboardDataModule,
    SalaryAdvancesModule,
    SalesCommissionsModule,
    DelegationsModule,
    WarningsModule,
  ],
  providers: [
    PrismaService,
    JwtStrategy,
    { provide: PRISMA_FOR_JWT, useExisting: PrismaService },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
  ],
})
export class AppModule {}
