import { Module } from '@nestjs/common';
import { PeerEvaluationsController } from './peer-evaluations.controller';
import { PeerEvaluationsService } from './peer-evaluations.service';
import { EvaluationWorkflowModule } from '../evaluation-workflow/evaluation-workflow.module';
import { EvaluationFormsModule } from '../evaluation-forms/evaluation-forms.module';

@Module({
  imports: [EvaluationWorkflowModule, EvaluationFormsModule],
  controllers: [PeerEvaluationsController],
  providers: [PeerEvaluationsService],
  exports: [PeerEvaluationsService],
})
export class PeerEvaluationsModule {}
