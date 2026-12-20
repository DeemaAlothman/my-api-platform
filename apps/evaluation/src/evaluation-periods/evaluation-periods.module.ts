import { Module } from '@nestjs/common';
import { EvaluationPeriodsController } from './evaluation-periods.controller';
import { EvaluationPeriodsService } from './evaluation-periods.service';
import { EvaluationWorkflowModule } from '../evaluation-workflow/evaluation-workflow.module';

@Module({
  imports: [EvaluationWorkflowModule],
  controllers: [EvaluationPeriodsController],
  providers: [EvaluationPeriodsService],
  exports: [EvaluationPeriodsService],
})
export class EvaluationPeriodsModule {}
