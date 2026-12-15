import { Body, ConflictException, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { IsString, Length } from 'class-validator';
import { randomUUID } from 'crypto';
import { JwtAuthGuard } from '@shared/auth';
import { Permission, PERMISSIONS, PermissionsGuard } from '@shared';
import { DirectoryService } from './directory.service';
import { PrismaService } from './prisma.service';
import { TrimToUndefined } from './dto';

const Q = PERMISSIONS.QUALITY;

class CreateSectionDto {
  @TrimToUndefined() @IsString() @Length(2, 100) nameAr: string;
}

// قوائم الاختيار: أسماء فقط، كي لا يحتاج موظف الجودة صلاحية على شؤون الموظفين
@Controller('quality')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class LookupsController {
  constructor(private readonly directory: DirectoryService, private readonly prisma: PrismaService) {}

  @Get('sections')
  @Permission(Q.ROUNDS_READ, Q.ROUNDS_CREATE, Q.OBSERVATIONS_READ, Q.OBSERVATIONS_MANAGE, Q.FILE_AUDITS_READ, Q.FILE_AUDITS_MANAGE)
  sections() {
    return this.prisma.section.findMany({
      where: { isActive: true },
      orderBy: [{ position: 'asc' }, { nameAr: 'asc' }],
      select: { code: true, nameAr: true },
    });
  }

  @Post('sections')
  @Permission(Q.OBSERVATIONS_MANAGE)
  async addSection(@Body() dto: CreateSectionDto) {
    const exists = await this.prisma.section.findUnique({ where: { nameAr: dto.nameAr } });
    if (exists) throw new ConflictException({ code: 'SECTION_EXISTS', message: 'القسم موجود مسبقاً' });
    return this.prisma.section.create({
      data: { code: `S_${randomUUID().slice(0, 8)}`, nameAr: dto.nameAr },
      select: { code: true, nameAr: true },
    });
  }

  @Get('employees')
  @Permission(Q.ROUNDS_CREATE, Q.OBSERVATIONS_MANAGE, Q.FILE_AUDITS_MANAGE)
  employees(@Query('search') search?: string) {
    return this.directory.listEmployees(search);
  }
}
