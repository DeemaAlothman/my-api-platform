import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CashBoxesController, MyCashBoxesController } from './cashboxes.controller';
import { CashBoxesService } from './cashboxes.service';

@Module({
  controllers: [CashBoxesController, MyCashBoxesController],
  providers: [CashBoxesService, PrismaService],
  exports: [CashBoxesService],
})
export class CashBoxesModule {}
