import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { TransactionsController } from './transactions.controller';
import { TransactionsService } from './transactions.service';
import { CashBoxesModule } from '../cashboxes/cashboxes.module';
import { ApprovalChainService } from './approval-chain.service';
import { MaintenanceLinkService } from './maintenance-link.service';

@Module({
  imports: [CashBoxesModule],
  controllers: [TransactionsController],
  providers: [TransactionsService, ApprovalChainService, MaintenanceLinkService, PrismaService],
})
export class TransactionsModule {}
