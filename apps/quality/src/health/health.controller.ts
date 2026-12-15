import { Controller, Get } from '@nestjs/common';
import { PrismaService } from '../core/prisma.service';

@Controller('quality/health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('ping')
  async ping() {
    await this.prisma.$queryRaw`SELECT 1`;
    return { status: 'ok', service: 'quality' };
  }
}
