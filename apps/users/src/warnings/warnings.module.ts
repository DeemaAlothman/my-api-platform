import { Module } from '@nestjs/common';
import { WarningsController } from './warnings.controller';
import { WarningsService } from './warnings.service';
import { PrismaService } from '../prisma/prisma.service';

@Module({
  controllers: [WarningsController],
  providers: [WarningsService, PrismaService],
  exports: [WarningsService],
})
export class WarningsModule {}
