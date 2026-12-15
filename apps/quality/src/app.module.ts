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

@Module({
  imports: [CoreModule],
  controllers: [HealthController, LookupsController, RoundsController, ObservationsController, FileAuditsController],
  providers: [
    RoundsService,
    ObservationsService,
    FileAuditsService,
    { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
  ],
})
export class AppModule {}
