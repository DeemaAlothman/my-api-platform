import {
  Controller, Get, Post, Put, Patch, Delete, HttpCode, Body, Param, Query,
  UseGuards, UploadedFile, UseInterceptors, Req, Res, NotFoundException,
} from '@nestjs/common';
import type { Response } from 'express';
import { createReadStream, existsSync } from 'fs';
import { FileInterceptor } from '@nestjs/platform-express';
import { PatientsService } from './patients.service';
import { SurveysService } from '../surveys/surveys.service';
import { CreateSurveyDto } from '../surveys/dto/create-survey.dto';
import { SurveyFollowUpDto, SurveySentimentDto } from '../surveys/dto/follow-up.dto';
import { SurveyFollowUpService } from '../surveys/survey-follow-up.service';
import { patientDocumentMulterOptions } from './patient-files.config';
import { CreatePatientDto } from './dto/create-patient.dto';
import { UpdatePatientDto } from './dto/update-patient.dto';
import { ListPatientsQueryDto } from './dto/list-patients.query.dto';
import { CreateConsentDto } from './dto/create-consent.dto';
import { CreateLinkDto } from './dto/create-link.dto';
import { JwtAuthGuard } from '@shared/auth';
import { PermissionsGuard } from '@shared/guards/permissions.guard';
import { Permission } from '@shared/decorators/permission.decorator';
import { PERMISSIONS } from '@shared/constants/permissions.constants';
import { User } from '@shared/auth/decorators/current-user.decorator';
import { InternalAuthGuard } from '@shared';

// نقطة داخلية (خدمة-لخدمة): تحقق وجود مريض — محمية بـ InternalAuthGuard فقط
@Controller('patients/internal')
export class PatientsInternalController {
  constructor(private readonly service: PatientsService) {}

  @Get(':id/exists')
  @UseGuards(InternalAuthGuard)
  exists(@Param('id') id: string) {
    return this.service.existsInternal(id);
  }

  @Post('find-by-ids')
  @UseGuards(InternalAuthGuard)
  findByIds(@Body() body: { patientIds: string[] }) {
    return this.service.findByIdsInternal(body?.patientIds ?? []);
  }

  @Get('find-by-phone')
  @UseGuards(InternalAuthGuard)
  findByPhone(@Query('phone') phone: string) {
    return this.service.findByPhoneInternal(phone);
  }

  @Get('search')
  @UseGuards(InternalAuthGuard)
  search(@Query('q') q: string) {
    return this.service.searchInternal(q);
  }
}

@Controller('patients')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class PatientsController {
  constructor(
    private readonly service: PatientsService,
    private readonly surveys: SurveysService,
    private readonly surveyFollowUps: SurveyFollowUpService,
  ) {}

  // ── Patients ──────────────────────────────────────────────────────

  // فحصُ المريض المشابه قبل الحفظ — تنبيهٌ لا مَنع. والمعاييرُ كلُّها اختيارية،
  // وتُجمَع بـOR: مطابقةُ الاسم الكامل، أو الهاتف، أو رقم الهوية.
  @Get('check-duplicate')
  @Permission(PERMISSIONS.CLINIC_PATIENTS.VIEW)
  checkDuplicate(
    @Query('idNumber') idNumber?: string,
    @Query('firstName') firstName?: string,
    @Query('lastName') lastName?: string,
    @Query('phone') phone?: string,
  ) {
    return this.service.checkDuplicate({ idNumber, firstName, lastName, phone });
  }

  // تصدير قائمة المرضى إلى Excel — كل المرضى، أو ضمن مدى تاريخ إنشاء محدد (from/to اختياريان)
  @Get('export-xlsx')
  @Permission(PERMISSIONS.CLINIC_PATIENTS.VIEW)
  exportXlsx(
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
    @Res() res: Response,
  ) {
    return this.service.exportXlsx({ from, to }, res);
  }

  @Get()
  @Permission(PERMISSIONS.CLINIC_PATIENTS.VIEW)
  findAll(@Query() query: ListPatientsQueryDto) {
    return this.service.findAll(query);
  }

  @Post()
  @Permission(PERMISSIONS.CLINIC_PATIENTS.CREATE)
  create(@Body() dto: CreatePatientDto, @User() user: any) {
    return this.service.create(dto, user.userId);
  }

  // ── Surveys (لازم تنحط قبل :id عشان ما تنبلع كمعرّف مريض) ────────────
  @Post('surveys')
  @Permission(PERMISSIONS.CLINIC_PATIENTS.SURVEYS_CREATE)
  createSurvey(@Body() dto: CreateSurveyDto, @User() user: any) {
    return this.surveys.create(dto, user.userId);
  }

  @Get('surveys')
  @Permission(PERMISSIONS.CLINIC_PATIENTS.SURVEYS_VIEW)
  findAllSurveys(
    @Query('patientId') patientId?: string,
    @Query('department') department?: string,
    @Query('search') search?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('sentiment') sentiment?: string,
    @Query('overallPercentBelow') overallPercentBelow?: string,
    @Query('followUpStatus') followUpStatus?: string,
  ) {
    return this.surveys.findAll({
      patientId, department, search, dateFrom, dateTo, sentiment, overallPercentBelow, followUpStatus,
      page: page ? parseInt(page, 10) : undefined,
      limit: limit ? parseInt(limit, 10) : undefined,
    });
  }

  @Get('surveys/stats')
  @Permission(PERMISSIONS.CLINIC_PATIENTS.SURVEYS_VIEW)
  getSurveysStats(
    @Query('department') department?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
  ) {
    return this.surveys.getStats({ department, dateFrom, dateTo });
  }

  // مرضى بحاجة استبيان رضا بعد 24 ساعة من الحدث (أطراف ومقومات: التسليم، فيتافوت: ركّب أو
  // لم يركّب، فيزيائي: التخريج) ولسا ما تقيّموا — لازم تكون قبل :id حتى ما تتصادم المسارات
  @Get('surveys/pending-followups')
  @Permission(PERMISSIONS.CLINIC_PATIENTS.SURVEYS_VIEW)
  getPendingFollowUps(@Query('podiatryInstallStatus') podiatryInstallStatus?: string) {
    return this.surveys.getPendingFollowUps(podiatryInstallStatus);
  }

  @Get('surveys/:id')
  @Permission(PERMISSIONS.CLINIC_PATIENTS.SURVEYS_VIEW)
  findOneSurvey(@Param('id') id: string) {
    return this.surveys.findOne(id);
  }

  @Post('surveys/:id/follow-up')
  @HttpCode(200)
  @Permission(PERMISSIONS.CLINIC_PATIENTS.SURVEYS_FOLLOW_UP)
  async followUpSurvey(@Param('id') id: string, @Body() dto: SurveyFollowUpDto, @User() user: any) {
    await this.surveyFollowUps.advance(id, dto, user.userId);
    return this.surveys.findOne(id);
  }

  @Patch('surveys/:id/sentiment')
  @Permission(PERMISSIONS.CLINIC_PATIENTS.SURVEYS_FOLLOW_UP)
  async correctSurveySentiment(@Param('id') id: string, @Body() dto: SurveySentimentDto) {
    await this.surveyFollowUps.setSentiment(id, dto);
    return this.surveys.findOne(id);
  }

  @Get(':id')
  @Permission(PERMISSIONS.CLINIC_PATIENTS.VIEW)
  findOne(@Param('id') id: string) {
    return this.service.findOne(id);
  }

  @Put(':id')
  @Permission(PERMISSIONS.CLINIC_PATIENTS.EDIT)
  update(@Param('id') id: string, @Body() dto: UpdatePatientDto) {
    return this.service.update(id, dto);
  }

  @Delete(':id')
  @Permission(PERMISSIONS.CLINIC_PATIENTS.DELETE)
  remove(@Param('id') id: string) {
    return this.service.remove(id);
  }

  // ── Documents ─────────────────────────────────────────────────────

  @Post(':id/documents')
  @Permission(PERMISSIONS.CLINIC_PATIENTS.UPLOAD_DOCUMENTS)
  @UseInterceptors(FileInterceptor('file', patientDocumentMulterOptions))
  uploadDocument(
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File,
    @Body('type') type: string,
    @User() user: any,
  ) {
    return this.service.addDocument(id, file, type, user.userId);
  }

  @Get(':id/documents')
  @Permission(PERMISSIONS.CLINIC_PATIENTS.VIEW_DOCUMENTS)
  getDocuments(@Param('id') id: string) {
    return this.service.getDocuments(id);
  }

  @Get(':id/documents/:docId/download')
  @Permission(PERMISSIONS.CLINIC_PATIENTS.VIEW_DOCUMENTS)
  async downloadDocument(
    @Param('id') id: string,
    @Param('docId') docId: string,
    @Res() res: Response,
  ) {
    const doc = await this.service.getDocumentForDownload(id, docId);
    if (!existsSync(doc.filePath)) {
      throw new NotFoundException('ملف الوثيقة غير موجود على الخادم');
    }
    res.set({
      'Content-Type': doc.mimeType || 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${encodeURIComponent(doc.fileName)}"`,
    });
    createReadStream(doc.filePath).pipe(res);
  }

  @Delete(':id/documents/:docId')
  @Permission(PERMISSIONS.CLINIC_PATIENTS.UPLOAD_DOCUMENTS)
  deleteDocument(@Param('id') id: string, @Param('docId') docId: string) {
    return this.service.deleteDocument(id, docId);
  }

  // ── Links ─────────────────────────────────────────────────────────
  // نفس مبدأ المستندات، بدون رفع ملف — رابط خارجي فقط (title + url)

  @Post(':id/links')
  @Permission(PERMISSIONS.CLINIC_PATIENTS.UPLOAD_DOCUMENTS)
  addLink(@Param('id') id: string, @Body() dto: CreateLinkDto, @User() user: any) {
    return this.service.addLink(id, dto, user.userId);
  }

  @Get(':id/links')
  @Permission(PERMISSIONS.CLINIC_PATIENTS.VIEW_DOCUMENTS)
  getLinks(@Param('id') id: string) {
    return this.service.getLinks(id);
  }

  @Delete(':id/links/:linkId')
  @Permission(PERMISSIONS.CLINIC_PATIENTS.UPLOAD_DOCUMENTS)
  deleteLink(@Param('id') id: string, @Param('linkId') linkId: string) {
    return this.service.deleteLink(id, linkId);
  }

  // ── Consents ──────────────────────────────────────────────────────

  @Post(':id/consents')
  @Permission(PERMISSIONS.CLINIC_PATIENTS.CREATE_CONSENTS)
  addConsent(
    @Param('id') id: string,
    @Body() dto: CreateConsentDto,
    @User() user: any,
    @Req() req: any,
  ) {
    const ip = req.ip || req.headers['x-forwarded-for'] || '';
    return this.service.addConsent(id, dto, user.userId, ip);
  }

  @Get(':id/consents')
  @Permission(PERMISSIONS.CLINIC_PATIENTS.VIEW_CONSENTS)
  getConsents(@Param('id') id: string) {
    return this.service.getConsents(id);
  }

  // ── Notes ─────────────────────────────────────────────────────────

  @Post(':id/notes')
  @Permission(PERMISSIONS.CLINIC_PATIENTS.CREATE_NOTES)
  addNote(
    @Param('id') id: string,
    @Body('body') body: string,
    @User() user: any,
  ) {
    return this.service.addNote(id, body, user.userId);
  }

  @Get(':id/notes')
  @Permission(PERMISSIONS.CLINIC_PATIENTS.VIEW)
  getNotes(@Param('id') id: string) {
    return this.service.getNotes(id);
  }
}
