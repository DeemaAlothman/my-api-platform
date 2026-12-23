import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { AuditInterceptor } from './common/interceptors/audit.interceptor';
import { CoreModule } from './core/core.module';
import { HealthController } from './health/health.controller';
import { RoundsController } from './rounds/rounds.controller';
import { RoundsService } from './rounds/rounds.service';
import { ObservationsController } from './observations/observations.controller';
import { ObservationsService } from './observations/observations.service';
import { FileAuditsController } from './file-audits/file-audits.controller';
import { FileAuditsService } from './file-audits/file-audits.service';
import { LookupsController } from './core/lookups.controller';
import { ComplaintsController } from './complaints/complaints.controller';
import { ComplaintsDirectory } from './complaints/complaints.directory';
import { ComplaintsService } from './complaints/complaints.service';
import { SuggestionsController } from './suggestions/suggestions.controller';
import { SuggestionsService } from './suggestions/suggestions.service';
import { DashboardController } from './dashboard/dashboard.controller';
import { DashboardService } from './dashboard/dashboard.service';

@Module({
  imports: [CoreModule],
  controllers: [HealthController, LookupsController, RoundsController, ObservationsController, FileAuditsController, ComplaintsController, SuggestionsController, DashboardController],
  providers: [
    RoundsService,
    ObservationsService,
    FileAuditsService,
    ComplaintsService,
    ComplaintsDirectory,
    SuggestionsService,
    DashboardService,
    { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
  ],
})
export class AppModule {}
