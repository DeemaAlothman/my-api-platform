import { Injectable, BadRequestException, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreatePeerEvaluationDto } from './dto/create-peer-evaluation.dto';
import { EvaluationFormsService } from '../evaluation-forms/evaluation-forms.service';
import { EvaluationWorkflowService } from '../evaluation-workflow/evaluation-workflow.service';
import { toAnonymousPeer } from './anonymous-peer';
import type { CurrentUser } from '@shared/auth';

@Injectable()
export class PeerEvaluationsService {
  constructor(
    private prisma: PrismaService,
    private forms: EvaluationFormsService,
    private workflow: EvaluationWorkflowService,
  ) {}

  async create(formId: string, dto: CreatePeerEvaluationDto, user: CurrentUser) {
    const result = await this.prisma.$transaction(async (tx) => {
      const form = await this.workflow.lockForm(tx, formId);
      this.workflow.assertFull360(form.period);

      // القائمة أولاً: من ليس فيها لا يُخبَر بحال التقييم
      const assigned = await tx.evaluationPeerAssignment.findUnique({
        where: { formId_userId: { formId, userId: user.userId } },
      });
      if (!assigned) throw new ForbiddenException('لست ضمن الزملاء المطلوب منهم تقييم هذا الموظف');
      if (form.status !== 'PEER_EVALUATION') {
        throw new BadRequestException('التقييم ليس في مرحلة الزملاء');
      }
      this.workflow.requireOpenPeriod(form.period);

      const existing = await tx.peerEvaluation.findUnique({
        where: { formId_peerId: { formId, peerId: user.userId } },
      });
      if (existing) throw new BadRequestException('قيّمت هذا الزميل من قبل');

      const created = await tx.peerEvaluation.create({
        data: {
          formId,
          peerId: user.userId,
          score: dto.score,
          strengths: dto.strengths,
          improvements: dto.improvements,
          comments: dto.comments,
          isAnonymous: true,
        },
      });

      const done = await tx.peerEvaluation.count({ where: { formId } });
      const total = await tx.evaluationPeerAssignment.count({ where: { formId } });
      const finished = done >= total;
      if (finished) await this.forms.finishPeerStage(tx, formId);
      return { created, finished, employeeId: form.employeeId };
    });

    if (result.finished) await this.workflow.notifyHr(formId, result.employeeId);
    return toAnonymousPeer(result.created);
  }

  async findByForm(formId: string, user: CurrentUser) {
    // نفس قواعد العرض في GET /evaluation-forms/:id، من مكان واحد
    const form = await this.forms.findOne(formId, user);
    return form.peerEvaluations;
  }
}
