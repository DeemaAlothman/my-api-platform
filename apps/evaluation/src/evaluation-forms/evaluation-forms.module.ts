import { Module } from '@nestjs/common';
import { EvaluationFormsController } from './evaluation-forms.controller';
import { EvaluationFormsService } from './evaluation-forms.service';
import { EvaluationWorkflowModule } from '../evaluation-workflow/evaluation-workflow.module';

@Module({
  imports: [EvaluationWorkflowModule],
  controllers: [EvaluationFormsController],
  providers: [EvaluationFormsService],
  exports: [EvaluationFormsService],
})
export class EvaluationFormsModule {}
