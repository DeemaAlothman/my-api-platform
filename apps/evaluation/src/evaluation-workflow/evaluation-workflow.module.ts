import { Module } from '@nestjs/common';
import { EvaluationWorkflowService } from './evaluation-workflow.service';
import { PeerDeadlineService } from './peer-deadline.service';

@Module({
  providers: [EvaluationWorkflowService, PeerDeadlineService],
  exports: [EvaluationWorkflowService, PeerDeadlineService],
})
export class EvaluationWorkflowModule {}
