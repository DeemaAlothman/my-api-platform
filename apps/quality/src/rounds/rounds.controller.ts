import {
  Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query, Res, UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { createReadStream, existsSync } from 'fs';
import { JwtAuthGuard, User } from '@shared/auth';
import { Permission, PERMISSIONS, PermissionsGuard } from '@shared';
import { filePath, roundAttachmentOptions } from './round-files.config';
import { ChecklistQueryDto, CreateRoundDto, RoundsQueryDto } from './rounds.dto';
import { RoundsService } from './rounds.service';
import { PageQueryDto } from '../core/dto';

const Q = PERMISSIONS.QUALITY;

@Controller('quality/rounds')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class RoundsController {
  constructor(private readonly service: RoundsService) {}

  // المسارات الثابتة قبل ‎:id
  @Get('checklist')
  @Permission(Q.ROUNDS_CREATE)
  checklist(@Query() q: ChecklistQueryDto) {
    return this.service.checklist(q);
  }

  @Get('specialized-sections')
  @Permission(Q.ROUNDS_READ, Q.ROUNDS_CREATE)
  specializedSections() {
    return this.service.specializedSections();
  }

  // سطر لكل موظف اختير ببند «الأشخاص غير الملتزمين» بأي جولة
  @Get('non-compliant')
  @Permission(Q.ROUNDS_READ)
  nonCompliant(@Query() q: PageQueryDto) {
    return this.service.nonCompliant(q);
  }

  @Get()
  @Permission(Q.ROUNDS_READ)
  list(@Query() q: RoundsQueryDto) {
    return this.service.list(q);
  }

  @Post()
  @Permission(Q.ROUNDS_CREATE)
  create(@Body() dto: CreateRoundDto, @User() user: any) {
    return this.service.create(dto, user);
  }

  @Get(':id')
  @Permission(Q.ROUNDS_READ)
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.findOne(id);
  }

  @Post(':id/attachments')
  @Permission(Q.ROUNDS_CREATE)
  @UseInterceptors(FileInterceptor('file', roundAttachmentOptions))
  addAttachment(@Param('id') id: string, @UploadedFile() file: Express.Multer.File, @User() user: any) {
    return this.service.addAttachment(id, file, user);
  }

  @Get(':id/attachments/:attachmentId/download')
  @Permission(Q.ROUNDS_READ)
  async download(@Param('id') id: string, @Param('attachmentId') attachmentId: string, @Res() res: Response) {
    const att = await this.service.attachment(id, attachmentId);
    const path = filePath(att.storedName);
    if (!existsSync(path)) throw new NotFoundException({ code: 'FILE_MISSING', message: 'الملف غير موجود على الخادم' });
    res.set({
      'Content-Type': att.mimeType,
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(att.fileName)}`,
      'X-Content-Type-Options': 'nosniff',
    });
    createReadStream(path).pipe(res);
  }
}
