import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { EvaluationWorkflowService } from './evaluation-workflow.service';

const CHECK_EVERY_MS = 10 * 60 * 1000;

// يُبلغ الموارد البشرية مرةً واحدة حين تنتهي مهلة الزملاء وفي القائمة من لم يقيّم
@Injectable()
export class PeerDeadlineService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PeerDeadlineService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly workflow: EvaluationWorkflowService,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.run(), CHECK_EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async run(now = new Date()) {
    try {
      const overdue = await this.prisma.evaluationForm.findMany({
        where: {
          status: 'PEER_EVALUATION',
          peerDeadline: { lte: now },
          peerOverdueNotifiedAt: null,
          period: { status: 'OPEN' },
        },
        select: {
          id: true,
          employeeId: true,
          _count: { select: { peerAssignments: true, peerEvaluations: true } },
        },
      });
      for (const f of overdue) {
        // الحجز أولاً: نسختان من الخدمة لا ترسلان الإشعار مرتين
        const { count } = await this.prisma.evaluationForm.updateMany({
          where: { id: f.id, status: 'PEER_EVALUATION', peerOverdueNotifiedAt: null },
          data: { peerOverdueNotifiedAt: now },
        });
        if (count === 0) continue;
        try {
          await this.workflow.notifyPeerOverdue(
            f.id,
            f.employeeId,
            f._count.peerEvaluations,
            f._count.peerAssignments,
          );
        } catch (e) {
          await this.prisma.evaluationForm.update({
            where: { id: f.id },
            data: { peerOverdueNotifiedAt: null },
          });
          throw e;
        }
      }
    } catch (e) {
      this.logger.error(`peer deadline check failed: ${(e as Error)?.message ?? e}`);
    }
  }
}
