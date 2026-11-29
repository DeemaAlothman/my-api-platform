import {
  Controller, Get, Post, Put, Patch, Delete, Body, Param, Query,
  UseGuards, Req, Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { CasesService } from './cases.service';
import { CaseWritableGuard } from '../common/guards/case-writable.guard';
import { PdfService } from './pdf.service';
import {
  CreatePhysioCaseDto, UpdatePhysioCaseDto, UpdatePhysioStatusDto, ListPhysioCasesQueryDto,
  ComplaintDto, EvaluationDto, PainMapDto, MedicalHistoryDto, SurgeryDto, ReplaceSurgeriesDto, TreatmentGoalsDto,
  PosturalAssessmentDto, TreatmentPlanDto, SupervisorReviewDto, DoctorReviewDto, PlanSignDto,
  PhysioSessionDto, UpdateSessionDto, FinalSummaryDto,
  PhysioFollowUpDto, UpdateFollowUpDto, AssignTherapistDto,
} from './dto/physio-case.dto';
import { JwtAuthGuard } from '@shared/auth';
import { PermissionsGuard } from '@shared/guards/permissions.guard';
import { Permission } from '@shared/decorators/permission.decorator';
import { PERMISSIONS } from '@shared/constants/permissions.constants';
import { User } from '@shared/auth/decorators/current-user.decorator';
import { InternalAuthGuard } from '@shared';

// نقطة داخلية (خدمة-لخدمة): حذف حالات العلاج الفيزيائي عند حذف مريض — محمية بـ InternalAuthGuard فقط
@Controller('physio/cases/internal')
export class CasesInternalController {
  constructor(private readonly service: CasesService) {}

  @Delete('by-patient/:patientId')
  @UseGuards(InternalAuthGuard)
  deleteByPatient(@Param('patientId') patientId: string) {
    return this.service.deleteByPatientInternal(patientId);
  }

  @Get('sessions/:sessionId')
  @UseGuards(InternalAuthGuard)
  getSessionById(@Param('sessionId') sessionId: string) {
    return this.service.getSessionByIdInternal(sessionId);
  }

  @Get('patient/:patientId/responsible-therapist')
  @UseGuards(InternalAuthGuard)
  getResponsibleTherapist(@Param('patientId') patientId: string) {
    return this.service.getResponsibleTherapistInternal(patientId);
  }

  @Get('patient/:patientId/sessions')
  @UseGuards(InternalAuthGuard)
  getPatientSessions(@Param('patientId') patientId: string) {
    return this.service.getPatientSessionsInternal(patientId);
  }
}

@Controller('physio/cases')
// CaseWritableGuard: يمنع أيَّ كتابةٍ على حالةٍ خُرِّجت — حارسٌ واحدٌ بدل شرطٍ
// مكرَّرٍ في عشرات الدوال، على نمط حارس الأطراف الصناعية.
@UseGuards(JwtAuthGuard, PermissionsGuard, CaseWritableGuard)
export class CasesController {
  constructor(
    private readonly service: CasesService,
    private readonly pdfService: PdfService,
  ) {}

  // ── Cases ─────────────────────────────────────────────────────────────────

  @Post()
  @Permission(PERMISSIONS.CLINIC_PHYSIO.CASE_CREATE)
  create(@Body() dto: CreatePhysioCaseDto, @User() user: any) {
    return this.service.create(dto, user.userId);
  }

  @Get()
  @Permission(PERMISSIONS.CLINIC_PHYSIO.CASE_VIEW)
  findAll(@Query() query: ListPhysioCasesQueryDto, @User() user: any) {
    // الفلترُ لمن يَملك صلاحيتَه. ومن أرسله بلا أن يَملكها يُهمَل وسيطُه فيرى
    // القائمةَ كاملة — لا 403: لا يَكشف الوسيطُ شيئاً لم يكن يراه أصلاً
    // (القائمةُ محروسةٌ بـCASE_VIEW)، ورفضُ الطلب يُعطِّل شاشةً تعمل.
    const allowed = Array.isArray(user?.permissions)
      && user.permissions.includes(PERMISSIONS.CLINIC_PHYSIO.FILTER_PENDING_DOCTOR_REVIEW);
    if (!allowed) delete (query as any).pendingDoctorReview;
    return this.service.findAll(query);
  }

  @Get('by-patient/:patientId')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.CASE_VIEW)
  findByPatient(@Param('patientId') patientId: string, @Query('caseType') caseType?: string) {
    return this.service.findByPatient(patientId, caseType);
  }

  // قائمة أنواع الألم المرجعية (النوع + الاسم + اللون) — لخريطة الألم
  @Get('pain-types')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.CASE_VIEW)
  getPainTypes() {
    return this.service.getPainTypes();
  }

  @Get('doctor-exam')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.CASE_VIEW)
  findDoctorExamPending(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('status') status?: string,
    @Query('includeConverted') includeConverted?: string,
  ) {
    return this.service.findDoctorExamPending(
      Math.max(1, parseInt(page ?? '1', 10) || 1),
      Math.min(100, Math.max(1, parseInt(limit ?? '20', 10) || 20)),
      status,
      includeConverted === 'true',
    );
  }

  @Get(':id')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.CASE_VIEW)
  findOne(@Param('id') id: string) {
    return this.service.findOne(id);
  }

  @Put(':id')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.CASE_CREATE)
  update(@Param('id') id: string, @Body() dto: UpdatePhysioCaseDto) {
    return this.service.update(id, dto);
  }

  @Put(':id/status')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.CASE_CREATE)
  updateStatus(@Param('id') id: string, @Body() dto: UpdatePhysioStatusDto, @User() user: any) {
    return this.service.updateStatus(id, dto, user?.userId, user?.permissions ?? []);
  }

  // ── الشكوى المرضية (Medical Complaint) ──────────────────────────────────────

  @Post(':id/complaint')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.ASSESSMENT_CREATE)
  upsertComplaint(@Param('id') id: string, @Body() dto: ComplaintDto) {
    return this.service.upsertComplaint(id, dto);
  }

  @Put(':id/complaint')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.ASSESSMENT_CREATE)
  updateComplaint(@Param('id') id: string, @Body() dto: ComplaintDto) {
    return this.service.upsertComplaint(id, dto);
  }

  // ── Pain Map ──────────────────────────────────────────────────────────────

  @Post(':id/pain-map')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.ASSESSMENT_CREATE)
  upsertPainMap(@Param('id') id: string, @Body() dto: PainMapDto) {
    return this.service.upsertPainMap(id, dto);
  }

  @Put(':id/pain-map')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.ASSESSMENT_CREATE)
  updatePainMap(@Param('id') id: string, @Body() dto: PainMapDto) {
    return this.service.upsertPainMap(id, dto);
  }

  // ── Medical History ───────────────────────────────────────────────────────

  @Post(':id/medical-history')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.ASSESSMENT_CREATE)
  upsertMedicalHistory(@Param('id') id: string, @Body() dto: MedicalHistoryDto) {
    return this.service.upsertMedicalHistory(id, dto);
  }

  @Post(':id/medical-history/surgeries')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.ASSESSMENT_CREATE)
  addSurgery(@Param('id') id: string, @Body() dto: SurgeryDto) {
    return this.service.addSurgery(id, dto);
  }

  // استبدالُ القائمة كلِّها — السبيلُ الوحيد للتعديل والحذف. `[]` تُفرِغ القائمة.
  @Put(':id/medical-history/surgeries')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.ASSESSMENT_CREATE)
  replaceSurgeries(@Param('id') id: string, @Body() dto: ReplaceSurgeriesDto, @User() user: any) {
    return this.service.replaceSurgeries(id, dto, user);
  }

  // ── الملاحظات والتقييم (Notes & Evaluation) ──────────────────────────────────

  @Post(':id/evaluation')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.ASSESSMENT_CREATE)
  upsertEvaluation(@Param('id') id: string, @Body() dto: EvaluationDto) {
    return this.service.upsertEvaluation(id, dto);
  }

  @Put(':id/evaluation')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.ASSESSMENT_CREATE)
  updateEvaluation(@Param('id') id: string, @Body() dto: EvaluationDto) {
    return this.service.upsertEvaluation(id, dto);
  }

  // ── Treatment Goals ───────────────────────────────────────────────────────

  @Post(':id/goals')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.ASSESSMENT_CREATE)
  upsertGoals(@Param('id') id: string, @Body() dto: TreatmentGoalsDto) {
    return this.service.upsertTreatmentGoals(id, dto);
  }

  // ── Postural Assessment ───────────────────────────────────────────────────

  @Post(':id/postural-assessment')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.ASSESSMENT_CREATE)
  upsertPostural(@Param('id') id: string, @Body() dto: PosturalAssessmentDto) {
    return this.service.upsertPosturalAssessment(id, dto);
  }

  // ── Treatment Plan ────────────────────────────────────────────────────────

  @Post(':id/treatment-plan')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.ASSESSMENT_CREATE)
  upsertPlan(@Param('id') id: string, @Body() dto: TreatmentPlanDto, @User() user: any) {
    return this.service.upsertTreatmentPlan(id, dto, user?.userId);
  }

  @Put(':id/treatment-plan')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.ASSESSMENT_CREATE)
  updatePlan(@Param('id') id: string, @Body() dto: TreatmentPlanDto, @User() user: any) {
    return this.service.upsertTreatmentPlan(id, dto, user?.userId);
  }

  @Put(':id/treatment-plan/supervisor-review')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.SUPERVISOR_REVIEW)
  supervisorReview(@Param('id') id: string, @Body() dto: SupervisorReviewDto, @User() user: any) {
    return this.service.supervisorReview(id, dto, user.userId);
  }

  @Put(':id/treatment-plan/doctor-review')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.DOCTOR_REVIEW)
  doctorReview(@Param('id') id: string, @Body() dto: DoctorReviewDto, @User() user: any) {
    return this.service.doctorReview(id, dto, user.userId);
  }

  @Post(':id/treatment-plan/doctor-sign')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.PLAN_SIGN)
  planSign(@Param('id') id: string, @Body() dto: PlanSignDto, @User() user: any, @Req() req: any) {
    const ip = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.ip || '';
    return this.service.planSign(id, dto, user.userId, ip);
  }

  // ── Sessions ──────────────────────────────────────────────────────────────

  @Post(':id/sessions')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.SESSIONS_CREATE)
  addSession(@Param('id') id: string, @Body() dto: PhysioSessionDto) {
    return this.service.addSession(id, dto);
  }

  @Get(':id/sessions')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.CASE_VIEW)
  getSessions(@Param('id') id: string) {
    return this.service.getSessions(id);
  }

  @Put(':id/sessions/:sessionId')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.SESSIONS_CREATE)
  updateSession(@Param('id') id: string, @Param('sessionId') sessionId: string, @Body() dto: UpdateSessionDto) {
    return this.service.updateSession(id, sessionId, dto);
  }

  @Delete(':id/sessions/:sessionId')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.SESSIONS_CREATE)
  deleteSession(@Param('id') id: string, @Param('sessionId') sessionId: string) {
    return this.service.deleteSession(id, sessionId);
  }

  // ── Convert Doctor Exam → Physio ─────────────────────────────────────────

  @Post(':id/convert-to-physio')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.CASE_CREATE)
  convertToPhysio(@Param('id') id: string, @Body() body: { physiotherapistId?: string }, @User() user: any) {
    return this.service.convertToPhysio(id, user.userId, body?.physiotherapistId);
  }

  // رئيس قسم العلاج الفيزيائي / مشرف المركز / super_admin — تعيين أو إعادة تعيين معالج
  @Patch(':id/assign')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.CASE_ASSIGN)
  assignTherapist(@Param('id') id: string, @Body() dto: AssignTherapistDto, @User() user: any) {
    return this.service.assignTherapist(id, dto.physiotherapistId, user.userId);
  }

  @Post(':id/notify-incomplete-form')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.NOTIFY_INCOMPLETE_FORM)
  notifyIncompleteForm(@Param('id') id: string) {
    return this.service.notifyIncompleteForm(id);
  }

  @Post(':id/convert-to-prosthetics')
  @Permission(PERMISSIONS.CLINIC_PROSTHETICS.CASE_CREATE)
  convertToProsthetics(@Param('id') id: string, @Body() body: { prosthetistId?: string }) {
    return this.service.convertToProsthetics(id, body?.prosthetistId);
  }

  @Post(':id/convert-to-podiatry')
  @Permission(PERMISSIONS.CLINIC_PODIATRY.RECEPTION_CREATE)
  convertToPodiatry(@Param('id') id: string, @Body() body: { podiatristId?: string }) {
    return this.service.convertToPodiatry(id, body?.podiatristId);
  }

  @Post(':id/convert-to-orthotics')
  @Permission(PERMISSIONS.CLINIC_ORTHOTICS.CREATE)
  convertToOrthotics(@Param('id') id: string, @Body() body: { specialistId?: string }) {
    return this.service.convertToOrthotics(id, body?.specialistId);
  }

  // ── Follow-ups ────────────────────────────────────────────────────────────

  @Post(':id/follow-ups')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.SESSIONS_CREATE)
  addFollowUp(@Param('id') id: string, @Body() dto: PhysioFollowUpDto) {
    return this.service.addFollowUp(id, dto);
  }

  @Get(':id/follow-ups')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.CASE_VIEW)
  getFollowUps(@Param('id') id: string) {
    return this.service.getFollowUps(id);
  }

  @Put(':id/follow-ups/:followUpId')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.SESSIONS_CREATE)
  updateFollowUp(@Param('id') id: string, @Param('followUpId') followUpId: string, @Body() dto: UpdateFollowUpDto) {
    return this.service.updateFollowUp(id, followUpId, dto);
  }

  @Delete(':id/follow-ups/:followUpId')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.SESSIONS_CREATE)
  deleteFollowUp(@Param('id') id: string, @Param('followUpId') followUpId: string) {
    return this.service.deleteFollowUp(id, followUpId);
  }

  // ── الملخص النهائي (Final Summary) ──────────────────────────────────────────

  @Post(':id/final-summary')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.ASSESSMENT_CREATE)
  upsertFinalSummary(@Param('id') id: string, @Body() dto: FinalSummaryDto) {
    return this.service.upsertFinalSummary(id, dto);
  }

  @Put(':id/final-summary')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.ASSESSMENT_CREATE)
  updateFinalSummary(@Param('id') id: string, @Body() dto: FinalSummaryDto) {
    return this.service.upsertFinalSummary(id, dto);
  }

  @Get(':id/final-summary/pdf')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.CASE_VIEW)
  async getFinalSummaryPdf(@Param('id') id: string, @Res() res: Response) {
    const caseData = await this.service.findOne(id);
    const buffer = await this.pdfService.generateFinalSummaryReport(caseData);
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="final-summary-${(caseData as any).caseNumber}.pdf"`,
      'Content-Length': buffer.length,
    });
    res.end(buffer);
  }

  // ── Timeline ──────────────────────────────────────────────────────────────

  @Get(':id/timeline')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.CASE_VIEW)
  getTimeline(@Param('id') id: string) {
    return this.service.getTimeline(id);
  }

  // ── PDF Report ────────────────────────────────────────────────────────────

  @Get(':id/pdf')
  @Permission(PERMISSIONS.CLINIC_PHYSIO.CASE_VIEW)
  async getCasePdf(@Param('id') id: string, @Res() res: Response) {
    const caseData = await this.service.findOne(id);
    const buffer = await this.pdfService.generateCaseReport(caseData);
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="case-${(caseData as any).caseNumber}.pdf"`,
      'Content-Length': buffer.length,
    });
    res.end(buffer);
  }
}
