import { Module } from '@nestjs/common';
import { CaseWritableGuard } from '../common/guards/case-writable.guard';
import { CasesController, CasesInternalController } from './cases.controller';
import { SessionsStatsController } from './sessions-stats.controller';
import { CasesService } from './cases.service';
import { PdfService } from './pdf.service';
import { PrismaService } from '../prisma/prisma.service';

@Module({
  controllers: [CasesController, CasesInternalController, SessionsStatsController],
  providers: [CasesService, PdfService, PrismaService, CaseWritableGuard],
})
export class CasesModule {}
