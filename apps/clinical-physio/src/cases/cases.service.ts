import {
  Injectable, NotFoundException, BadRequestException,
  ConflictException, ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PERMISSIONS } from '@shared';
import {
  CreatePhysioCaseDto, UpdatePhysioCaseDto, UpdatePhysioStatusDto, ListPhysioCasesQueryDto,
  ComplaintDto, EvaluationDto, PainMapDto, MedicalHistoryDto, SurgeryDto, ReplaceSurgeriesDto, TreatmentGoalsDto,
  PosturalAssessmentDto, TreatmentPlanDto, SupervisorReviewDto, DoctorReviewDto, PlanSignDto,
  PhysioSessionDto, UpdateSessionDto, FinalSummaryDto,
  PhysioFollowUpDto, UpdateFollowUpDto, CaseType,
} from './dto/physio-case.dto';

// B11: خريطة الانتقالات المسموحة لحالة الملف
// الترتيب: استقبال → شكوى → خريطة الألم → التاريخ الطبي → أهداف العلاج →
// خطة العلاج (Assessment) → خطة العلاج (Treatment) → التقييم → الجلسات العلاجية →
// رأي رئيس القسم → مكتمل. (أُلغي التوقيع/DOCTOR_SIGN نهائياً.)
// معاينة الطبيب: الشكوى ← خريطة الألم ← التاريخ الطبي، ويمكن إنهاؤها أو إلغاؤها من أي مرحلة.
// (التحويل لعلاج فيزيائي convert-to-physio لا يعتمد على المرحلة)
const DOCTOR_EXAM_TRANSITIONS: Record<string, string[]> = {
  INTAKE:          ['COMPLAINT', 'CANCELLED', 'DISCHARGED'],
  COMPLAINT:       ['PAIN_MAP', 'COMPLETED', 'CANCELLED', 'DISCHARGED'],
  PAIN_MAP:        ['MEDICAL_HISTORY', 'COMPLETED', 'CANCELLED', 'DISCHARGED'],
  MEDICAL_HISTORY: ['COMPLETED', 'CANCELLED', 'DISCHARGED'],
  COMPLETED: ['DISCHARGED'],
  CANCELLED: [],
};

const STATUS_TRANSITIONS: Record<string, string[]> = {
  INTAKE:              ['COMPLAINT', 'CANCELLED', 'DISCHARGED'],
  COMPLAINT:           ['PAIN_MAP', 'CANCELLED', 'DISCHARGED'],
  PAIN_MAP:            ['MEDICAL_HISTORY', 'CANCELLED', 'DISCHARGED'],
  MEDICAL_HISTORY:     ['GOALS', 'CANCELLED', 'DISCHARGED'],
  GOALS:               ['POSTURAL_ASSESSMENT', 'CANCELLED', 'DISCHARGED'],
  POSTURAL_ASSESSMENT: ['TREATMENT_PLAN', 'CANCELLED', 'DISCHARGED'], // خطة العلاج (Assessment)
  TREATMENT_PLAN:      ['EVALUATION', 'CANCELLED', 'DISCHARGED'],      // خطة العلاج (Treatment)
  EVALUATION:          ['ACTIVE_TREATMENT', 'CANCELLED', 'DISCHARGED'], // التقييم
  ACTIVE_TREATMENT:    ['SUPERVISOR_REVIEW', 'CANCELLED', 'DISCHARGED'], // الجلسات العلاجية
  SUPERVISOR_REVIEW:   ['DOCTOR_REVIEW', 'CANCELLED', 'DISCHARGED'],     // رأي رئيس القسم
  DOCTOR_REVIEW:       ['COMPLETED', 'CANCELLED', 'DISCHARGED'],         // رأي الطبيب
  COMPLETED:           ['DISCHARGED'],                     // مكتمل
  DISCHARGED:          [],
  CANCELLED:           [],
  // DOCTOR_SIGN: مُلغى — لم يعد جزءاً من المسار
};

const PATIENTS_URL = process.env.PATIENTS_SERVICE_URL || 'http://localhost:4010';
const PATIENT_APP_URL = process.env.PATIENT_APP_SERVICE_URL || 'http://patient-app:4017';
const PROSTHETICS_URL = process.env.PROSTHETICS_SERVICE_URL || 'http://clinical-prosthetics:4011';
const PODIATRY_URL = process.env.PODIATRY_SERVICE_URL || 'http://podiatry:4015';
const ORTHOTICS_URL = process.env.ORTHOTICS_SERVICE_URL || 'http://orthotics:4019';
const INTERNAL_TOKEN = process.env.INTERNAL_SERVICE_TOKEN || '';

@Injectable()
export class CasesService {
  constructor(private readonly prisma: PrismaService) {}

  // B12: تحقق من وجود المريض عبر خدمة المرضى (نقطة داخلية)
  private async assertPatientExists(patientId: string): Promise<void> {
    try {
      const res = await fetch(`${PATIENTS_URL}/api/v1/patients/internal/${patientId}/exists`, {
        method: 'GET',
        headers: { 'x-internal-token': INTERNAL_TOKEN },
      });
      if (res.ok) {
        const json: any = await res.json();
        const exists = json?.data?.exists ?? json?.exists;
        if (exists) return;
      }
    } catch {
      // فشل الاتصال → نعامله كعدم وجود (فشل مغلق)
    }
    throw new BadRequestException({ code: 'PATIENT_NOT_FOUND', message: 'Patient not found' });
  }

  // إنشاء حساب تطبيق المريض تلقائياً عند أول تحويل لعلاج فيزيائي — فشل الاتصال لا يكسر عملية التحويل
  private async autoCreatePatientAppAccount(patientId: string): Promise<void> {
    try {
      const nameMap = await this.resolvePatientNames([patientId]);
      const info = nameMap[patientId];
      if (!info) return;
      await fetch(`${PATIENT_APP_URL}/api/v1/patient-app/internal/accounts/auto-create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-internal-token': INTERNAL_TOKEN },
        body: JSON.stringify({
          erpPatientId: patientId,
          firstName: info.firstName,
          lastName: info.lastName,
          patientNumber: info.patientNumber,
        }),
      });
    } catch {
      // لا يكسر عملية التحويل — الحساب ممكن يُنشأ يدوياً لاحقاً من لوحة التحكم
    }
  }

  private async findCaseOrThrow(id: string) {
    const c = await this.prisma.physioCase.findFirst({ where: { id, deletedAt: null } });
    if (!c) throw new NotFoundException('Physio case not found');
    return c;
  }

  // جلب أسماء المرضى بالجملة من خدمة المرضى (فشل الاتصال لا يكسر الاستجابة)
  private async resolvePatientNames(
    patientIds: Array<string | null | undefined>,
  ): Promise<Record<string, { firstName: string; lastName: string; patientNumber: string; idNumber: string }>> {
    const ids = [...new Set(patientIds.filter(Boolean) as string[])];
    if (ids.length === 0) return {};
    try {
      const res = await fetch(`${PATIENTS_URL}/api/v1/patients/internal/find-by-ids`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-internal-token': INTERNAL_TOKEN },
        body: JSON.stringify({ patientIds: ids }),
      });
      if (!res.ok) return {};
      const json: any = await res.json();
      const list: any[] = Array.isArray(json) ? json : (json?.data ?? []);
      const map: Record<string, any> = {};
      for (const p of list) {
        if (p?.id) {
          map[p.id] = {
            firstName: p.firstName,
            lastName: p.lastName,
            patientNumber: p.patientNumber,
            idNumber: p.idNumber,
          };
        }
      }
      return map;
    } catch {
      return {};
    }
  }

  // ── Cases CRUD ────────────────────────────────────────────────────────────

  async create(dto: CreatePhysioCaseDto, userId: string) {
    // B12: تأكد من وجود المريض قبل إنشاء الحالة
    await this.assertPatientExists(dto.patientId);

    // إنشاء حالة PHYSIO مباشرة ممنوع — يجب المرور عبر معاينة طبيب ثم convert-to-physio
    if (!dto.caseType || dto.caseType === CaseType.PHYSIO) {
      throw new BadRequestException(
        'لإنشاء حالة علاج فيزيائي يجب البدء بمعاينة طبيب ثم اختيار التحويل',
      );
    }

    // B15: توليد caseNumber آمن داخل transaction مع advisory lock يمنع التكرار عند التزامن
    const caseTypeValue = dto.caseType;
    const prefix = caseTypeValue === CaseType.DOCTOR_EXAM ? 'DE' : 'PT';

    return this.prisma.$transaction(async (tx) => {
      const year = new Date().getFullYear();
      await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock($1)', year);

      const last = await tx.physioCase.findFirst({
        where: { caseNumber: { startsWith: `${prefix}-${year}-` } },
        orderBy: { caseNumber: 'desc' },
        select: { caseNumber: true },
      });
      const lastSeq = last ? parseInt(last.caseNumber.split('-')[2], 10) : 0;
      const caseNumber = `${prefix}-${year}-${String(lastSeq + 1).padStart(4, '0')}`;

      return tx.physioCase.create({
        data: {
          caseNumber,
          caseType: caseTypeValue as any,
          patientId: dto.patientId,
          majorComplaint: dto.majorComplaint,
          symptoms: dto.symptoms,
          currentJob: dto.currentJob,
          lifeType: dto.lifeType as any,
          complaintStartDate: dto.complaintStartDate,
          possibleCause: dto.possibleCause,
          previousDoctorSeen: dto.previousDoctorSeen,
          previousTreatment: dto.previousTreatment,
          hadPreviousPT: dto.hadPreviousPT ?? false,
          hadPreviousInjury: dto.hadPreviousInjury,
          painStartDate: dto.painStartDate ? new Date(dto.painStartDate) : undefined,
          painLevel: dto.painLevel as any,
          painDuration: dto.painDuration as any,
          painProgression: dto.painProgression,
          bestTimeOfDay: dto.bestTimeOfDay,
          worstTimeOfDay: dto.worstTimeOfDay,
          painTypes: (dto.painTypes ?? []) as any,
          aggravatingFactors: (dto.aggravatingFactors ?? []) as any,
          aggravatingOther: dto.aggravatingOther,
          alleviatingFactors: (dto.alleviatingFactors ?? []) as any,
          alleviatingOther: dto.alleviatingOther,
          physiotherapistId: dto.physiotherapistId,
          supervisingDoctorId: dto.supervisingDoctorId,
          caseManagerId: dto.caseManagerId,
          treatmentFrom: dto.treatmentFrom,
          treatmentTo: dto.treatmentTo,
          anticipatedVisits: dto.anticipatedVisits,
          createdBy: userId,
        },
      });
    });
  }

  /**
   * رأيُ الطبيب على خطة العلاج غائب. «فارغ» هنا يَشمل الفراغَ المحض، فنصٌّ
   * كلُّه مسافاتٌ ليس رأياً.
   */
  static isDoctorReviewPending(plan: { doctorGaze?: string | null } | null | undefined): boolean {
    return !plan?.doctorGaze || plan.doctorGaze.trim() === '';
  }

  /**
   * معرِّفاتُ الحالات التي ينقصها رأيُ الطبيب — بـ`btrim` ليُطابِق
   * `isDoctorReviewPending` حرفاً بحرف، فلا تَختلف العلامةُ عن الفلتر.
   * والحالةُ بلا خطةِ علاجٍ أصلاً منتظِرةٌ كذلك.
   */
  private async pendingDoctorReviewIds(): Promise<string[]> {
    const rows = await this.prisma.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT c.id
       FROM clinic_physio.physio_cases c
       LEFT JOIN clinic_physio.physio_treatment_plans p ON p."caseId" = c.id
       WHERE c."deletedAt" IS NULL
         AND c.status <> 'CANCELLED'
         AND btrim(COALESCE(p."doctorGaze", '')) = ''`,
    ).catch(() => []);
    return rows.map((r) => r.id);
  }

  async findAll(query: ListPhysioCasesQueryDto) {
    const { page = 1, limit = 20, patientId, status, caseType, physiotherapistId, awaitingAssignment } = query;
    const skip = (page - 1) * limit;
    const where: any = { deletedAt: null };
    if (patientId) where.patientId = patientId;
    if (status) where.status = status;
    // افتراضياً يُظهر حالات العلاج الفيزيائي فقط — المعاينات تحتاج caseType=DOCTOR_EXAM صريح
    where.caseType = caseType ?? 'PHYSIO';
    // المعالجُ قد يكون الأساسيَّ وقد يكون واحداً من المُضافين بعده، فيُطابَق الاثنان.
    // طلبُ حالاتِ معالجٍ بعينه يُرجِع ما هو مسؤولٌ عنه، لا ما كان أوَّلَ من عُيِّن فيه
    // وحدَه — وإلا بقي من أُضيف لاحقاً يأخذ إشعاراً بحالةٍ لا يجدها في قائمته.
    // إضافةٌ محضة إلى نتيجة الفلتر: ما كان يظهر قبلُ يظهر كما هو.
    if (physiotherapistId) {
      where.OR = [
        { physiotherapistId },
        { physiotherapistIds: { has: physiotherapistId } },
      ];
    }
    if (awaitingAssignment !== undefined) where.awaitingAssignment = awaitingAssignment;

    // «بانتظار رأي الطبيب»: الشرطُ يدخل الاستعلامَ نفسَه لا يُرشَّح بعده، فيبقى
    // الترقيمُ صحيحاً و`total` صادقاً. والمعرِّفاتُ تُجمَع بـSQL خام لأن «مسافاتٌ
    // فقط» لا يُعبَّر عنها في Prisma: `btrim` لا مقابلَ له، فمطابقةُ `''` وحدَها
    // كانت تُخرِج صفّاً فيه فراغٌ من الفلتر بينما تُظهِره العلامةُ منتظِراً.
    if ((query as any).pendingDoctorReview === true) {
      where.AND = [
        ...(where.AND ?? []),
        { id: { in: await this.pendingDoctorReviewIds() } },
        { status: { not: 'CANCELLED' } },
      ];
    }

    const [items, total] = await Promise.all([
      this.prisma.physioCase.findMany({
        where, skip, take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          treatmentPlan: { select: { id: true, status: true, doctorGaze: true } },
          _count: { select: { sessions: true } },
        },
      }),
      this.prisma.physioCase.count({ where }),
    ]);
    const nameMap = await this.resolvePatientNames(items.map((i) => i.patientId));
    const enriched = items.map((i) => ({
      ...i,
      patient: nameMap[i.patientId] ?? null,
      pendingDoctorReview: CasesService.isDoctorReviewPending(i.treatmentPlan),
    }));
    return { items: enriched, total, page, limit };
  }

  async findDoctorExamPending(page: number, limit: number, status?: string, includeConverted = false) {
    const skip = (page - 1) * limit;
    // كل الحالات اللي ممكن توصلها معاينة الطبيب حسب DOCTOR_EXAM_TRANSITIONS.
    // سابقاً كانت PAIN_MAP و MEDICAL_HISTORY ناقصة من اللائحة، فكان الفلتر يُهمَل بصمت
    // وترجع كل المراحل بدون أي إشارة للمستدعي — صار يرمي 400 بدل التجاهل.
    const VALID_STATUSES = ['INTAKE', 'COMPLAINT', 'PAIN_MAP', 'MEDICAL_HISTORY', 'COMPLETED', 'CANCELLED'];
    if (status && !VALID_STATUSES.includes(status)) {
      throw new BadRequestException({
        code: 'INVALID_STATUS',
        message: `حالة غير صالحة لمعاينة الطبيب: ${status}`,
        details: [{ status, allowed: VALID_STATUSES }],
      });
    }
    const statusClause = status
      ? `AND e.status = '${status}'::"clinic_physio"."PhysioStatus"`
      : '';
    // المعاينة المحوَّلة لعلاج فيزيائي مستبعدة افتراضياً لأن القائمة قائمة معاينات قيد المعالجة.
    // لكن كل معاينة توصل COMPLETED عن طريق التحويل تحديداً، فكان status=COMPLETED يرجّع صفراً
    // دائماً رغم وجود الحالات. includeConverted=true تُظهرها، والافتراضي يبقى كما كان.
    const convertedClause = includeConverted ? '' : 'AND e."convertedToCaseId" IS NULL';

    const baseWhere = `
      e."deletedAt" IS NULL
      ${convertedClause}
      AND (
        e."caseType" = 'DOCTOR_EXAM'::"clinic_physio"."CaseType"
        OR (e."caseType" IS NULL AND e."caseNumber" LIKE 'DE-%')
      )
      ${statusClause}
    `;

    const [items, countRows] = await Promise.all([
      this.prisma.$queryRawUnsafe<any[]>(`
        SELECT e.id, e."caseNumber", e."caseType"::text, e.status::text, e."patientId",
               e."majorComplaint", e."createdAt", e."physiotherapistId", e."supervisingDoctorId",
               e."convertedToCaseId", c."caseNumber" AS "convertedToCaseNumber"
        FROM clinic_physio.physio_cases e
        LEFT JOIN clinic_physio.physio_cases c ON c.id = e."convertedToCaseId"
        WHERE ${baseWhere}
        ORDER BY e."createdAt" DESC
        LIMIT ${limit} OFFSET ${skip}
      `),
      this.prisma.$queryRawUnsafe<[{ count: bigint }]>(`
        SELECT COUNT(*)::int AS count
        FROM clinic_physio.physio_cases e
        WHERE ${baseWhere}
      `),
    ]);

    const total = Number(countRows[0]?.count ?? 0);
    const nameMap = await this.resolvePatientNames(items.map((i: any) => i.patientId));
    const enriched = items.map((i: any) => ({ ...i, patient: nameMap[i.patientId] ?? null }));
    return { items: enriched, total, page, limit };
  }

  // اسم الموظف صاحب حساب — لعرض "مين كتب الرأي فعلاً" (رأي رئيس القسم / رأي الطبيب)
  private async resolveUserNames(userIds: Array<string | null | undefined>): Promise<Record<string, string>> {
    const ids = [...new Set(userIds.filter(Boolean) as string[])];
    if (ids.length === 0) return {};
    const rows = await this.prisma.$queryRawUnsafe<Array<{ userId: string; firstNameAr: string | null; lastNameAr: string | null }>>(
      `SELECT "userId", "firstNameAr", "lastNameAr" FROM users.employees WHERE "userId" = ANY($1::text[]) AND "deletedAt" IS NULL`,
      ids,
    );
    const map: Record<string, string> = {};
    for (const r of rows) {
      const name = `${r.firstNameAr ?? ''} ${r.lastNameAr ?? ''}`.trim();
      if (name) map[r.userId] = name;
    }
    return map;
  }

  async findOne(id: string) {
    const c = await this.prisma.physioCase.findFirst({
      where: { id, deletedAt: null },
      include: {
        painMap: true,
        medicalHistory: { include: { surgeries: { orderBy: { order: 'asc' } } } },
        treatmentGoals: true,
        posturalAssessment: true,
        treatmentPlan: true,
        sessions: { orderBy: { sessionDate: 'asc' } },
      },
    });
    if (!c) throw new NotFoundException('Physio case not found');
    const nameMap = await this.resolvePatientNames([c.patientId]);
    // التقييم مخزّن على الحالة — نرجّعه ككائن evaluation (نفس الشكل السابق)
    const evaluation = {
      modalities: c.evalModalities,
      otherModality: c.evalOtherModality,
      notes: c.evalNotes,
      evaluation: c.evalSummary,
    };
    let treatmentPlan: any = c.treatmentPlan;
    if (treatmentPlan) {
      const reviewerNames = await this.resolveUserNames([treatmentPlan.supervisorId, treatmentPlan.doctorId]);
      treatmentPlan = {
        ...treatmentPlan,
        supervisorGazeByName: treatmentPlan.supervisorId ? reviewerNames[treatmentPlan.supervisorId] ?? null : null,
        supervisorGazeAt: treatmentPlan.supervisorReviewedAt,
        doctorGazeByName: treatmentPlan.doctorId ? reviewerNames[treatmentPlan.doctorId] ?? null : null,
        doctorGazeAt: treatmentPlan.doctorReviewedAt,
      };
    }
    // أسماء المعالجين مع معرّفاتهم: القائمة وحدها معرّفات لا تُقرأ، فكانت الواجهة
    // تضطرّ لجلب كل الموظفين لتسميتها. الأساسي أولاً، ثم البقية بترتيب إسنادهم.
    const therapistIds: string[] = [...new Set([
      ...(c.physiotherapistId ? [c.physiotherapistId] : []),
      ...((c.physiotherapistIds ?? []) as string[]),
    ])];
    let physiotherapists: Array<{ id: string; name: string | null }> = [];
    if (therapistIds.length > 0) {
      const rows = await this.prisma.$queryRawUnsafe<Array<{
        id: string; firstNameAr: string | null; lastNameAr: string | null;
      }>>(
        `SELECT id, "firstNameAr", "lastNameAr" FROM users.employees
         WHERE id = ANY($1::text[]) AND "deletedAt" IS NULL`,
        therapistIds,
      ).catch(() => [] as Array<{ id: string; firstNameAr: string | null; lastNameAr: string | null }>);
      physiotherapists = therapistIds.map((tid) => {
        const r = rows.find((x) => x.id === tid);
        return { id: tid, name: r ? `${r.firstNameAr ?? ''} ${r.lastNameAr ?? ''}`.trim() || null : null };
      });
    }

    return {
      ...c,
      evaluation,
      treatmentPlan,
      patient: nameMap[c.patientId] ?? null,
      physiotherapists,
      physiotherapistNames: physiotherapists.map((t) => t.name).filter(Boolean) as string[],
      pendingDoctorReview: CasesService.isDoctorReviewPending(treatmentPlan as any),
    };
  }

  async update(id: string, dto: UpdatePhysioCaseDto) {
    await this.findCaseOrThrow(id);
    return this.prisma.physioCase.update({
      where: { id },
      data: {
        currentJob: dto.currentJob,
        lifeType: dto.lifeType as any,
        majorComplaint: dto.majorComplaint,
        symptoms: dto.symptoms,
        possibleCause: dto.possibleCause,
        complaintStartDate: dto.complaintStartDate,
        physiotherapistId: dto.physiotherapistId,
        supervisingDoctorId: dto.supervisingDoctorId,
        caseManagerId: dto.caseManagerId,
        treatmentFrom: dto.treatmentFrom,
        treatmentTo: dto.treatmentTo,
        anticipatedVisits: dto.anticipatedVisits,
        finalNotes: dto.finalNotes,
        hadPreviousInjury: dto.hadPreviousInjury,
        painProgression: dto.painProgression,
      },
    });
  }

  async updateStatus(id: string, dto: UpdatePhysioStatusDto, userId?: string, userPermissions: string[] = []) {
    const current = await this.findCaseOrThrow(id);
    const from = current.status as string;
    const to = dto.status as string;

    // التخريجُ حقٌّ مستقلّ: من يَملك تعديلَ الحالة لا يَملك بالضرورة إنهاءَ
    // علاجِ مريض. و403 هنا بطلبِ الواجهة صراحةً، بخلاف فلتر العرض الذي يُهمَل
    // وسيطُه — هذا فعلٌ يُغيِّر الحالةَ ويُقفِلها، فلا يُمرَّر بصمت.
    if (to === 'DISCHARGED' && !userPermissions.includes(PERMISSIONS.CLINIC_PHYSIO.DISCHARGE)) {
      throw new ForbiddenException({
        code: 'DISCHARGE_FORBIDDEN',
        message: 'لا تملك صلاحية تخريج مريض العلاج الفيزيائي',
      });
    }

    // B11: تحقق أن الانتقال مسموح ضمن آلة الحالات
    const transitionMap = (current as any).caseType === 'DOCTOR_EXAM'
      ? DOCTOR_EXAM_TRANSITIONS
      : STATUS_TRANSITIONS;
    const allowed = transitionMap[from] ?? [];
    if (!allowed.includes(to)) {
      throw new BadRequestException({
        code: 'INVALID_TRANSITION',
        message: `Transition from ${from} to ${to} is not allowed`,
        details: [{ from, to, allowed }],
      });
    }

    // أُلغي اشتراط توقيع الطبيب نهائياً — لا قيود توقيع على بدء العلاج

    return this.prisma.physioCase.update({
      where: { id },
      data: {
        status: to as any,
        ...(to === 'CANCELLED' && dto.cancellationReason
          ? { cancellationReason: dto.cancellationReason }
          : {}),
        // من خرَّج المريض ومتى. تُكتَب مرّةً واحدة: الحالةُ تُقفَل بعدها،
        // ولا انتقالَ من `DISCHARGED` إلى شيء، فلا تُدهَس قيمتُها.
        ...(to === 'DISCHARGED' ? { dischargedBy: userId ?? null, dischargedAt: new Date() } : {}),
      },
    });
  }

  async findByPatient(patientId: string, caseType?: string) {
    const items = await this.prisma.physioCase.findMany({
      where: { patientId, deletedAt: null, caseType: (caseType ?? 'PHYSIO') as any },
      orderBy: { createdAt: 'desc' },
      include: {
        treatmentPlan: { select: { status: true } },
        _count: { select: { sessions: true } },
      },
    });
    const nameMap = await this.resolvePatientNames([patientId]);
    return items.map((i) => ({ ...i, patient: nameMap[patientId] ?? null }));
  }

  // نقطة داخلية (خدمة-لخدمة): حذف ناعم لكل حالات العلاج الفيزيائي لمريض محذوف
  async deleteByPatientInternal(patientId: string) {
    const result = await this.prisma.physioCase.updateMany({
      where: { patientId, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    return { deletedCount: result.count };
  }

  // physiotherapistId بالحالات/الجلسات هو معرّف موظف (users.employees.id)، مش معرّف مستخدم — نفس القاعدة
  // المعتمدة أصلاً بـsendNotifToEmployee بالأسفل. خدمة patient-app (والمقارنات مع JWT المستخدم المسجل دخول)
  // بتحتاج userId فعلي، فلازم نترجم هون قبل ما نرجّع physiotherapistId/erpTherapistId لأي خدمة تانية.
  private async employeeIdToUserId(employeeId: string | null | undefined): Promise<string | null> {
    if (!employeeId) return null;
    const rows = await this.prisma.$queryRawUnsafe<Array<{ userId: string | null }>>(
      `SELECT "userId" FROM users.employees WHERE id = $1 AND "deletedAt" IS NULL LIMIT 1`,
      employeeId,
    ).catch(() => [] as Array<{ userId: string | null }>);
    return rows[0]?.userId ?? null;
  }

  private async employeeIdsToUserIds(employeeIds: (string | null | undefined)[]): Promise<Map<string, string>> {
    const uniqueIds = [...new Set(employeeIds.filter((id): id is string => !!id))];
    if (uniqueIds.length === 0) return new Map();
    const rows = await this.prisma.$queryRawUnsafe<Array<{ id: string; userId: string | null }>>(
      `SELECT id, "userId" FROM users.employees WHERE id = ANY($1::text[]) AND "deletedAt" IS NULL`,
      uniqueIds,
    ).catch(() => [] as Array<{ id: string; userId: string | null }>);
    const map = new Map<string, string>();
    for (const r of rows) if (r.userId) map.set(r.id, r.userId);
    return map;
  }

  // نقطة داخلية (خدمة-لخدمة): كل جلسات مريض عبر حالاته الفيزيائية — لخدمة patient-app (بند 9/15 بالتوصيف)
  async getPatientSessionsInternal(patientId: string) {
    const cases = await this.prisma.physioCase.findMany({
      where: { patientId, deletedAt: null, caseType: 'PHYSIO' as any },
      select: { id: true, physiotherapistId: true },
    });
    if (cases.length === 0) return [];

    const sessions = await this.prisma.physioSession.findMany({
      where: { caseId: { in: cases.map((c) => c.id) } },
      orderBy: { sessionDate: 'desc' },
      select: {
        id: true, caseId: true, sessionNumber: true, sessionDate: true,
        attendanceConfirmed: true, physiotherapistId: true, appointmentId: true,
      },
    });
    const therapistByCase = new Map(cases.map((c) => [c.id, c.physiotherapistId]));
    const userIdByEmployeeId = await this.employeeIdsToUserIds([
      ...cases.map((c) => c.physiotherapistId),
      ...sessions.map((s) => s.physiotherapistId),
    ]);
    return sessions.map((s) => {
      const employeeId = s.physiotherapistId ?? therapistByCase.get(s.caseId) ?? null;
      return { ...s, physiotherapistId: employeeId ? (userIdByEmployeeId.get(employeeId) ?? null) : null };
    });
  }

  // نقطة داخلية (خدمة-لخدمة): جلب المعالج المسؤول الحالي عن مريض (لخدمة patient-app — Chat)
  async getResponsibleTherapistInternal(patientId: string) {
    const activeCase = await this.prisma.physioCase.findFirst({
      where: { patientId, deletedAt: null, caseType: 'PHYSIO' as any },
      orderBy: { createdAt: 'desc' },
      select: { id: true, physiotherapistId: true },
    });
    if (!activeCase || !activeCase.physiotherapistId) return { exists: false };
    const userId = await this.employeeIdToUserId(activeCase.physiotherapistId);
    if (!userId) return { exists: false }; // المعالج غير مربوط بحساب مستخدم فعّال — لا يوجد طرف يقدر يستقبل محادثة/إشعار
    return { exists: true, caseId: activeCase.id, erpTherapistId: userId };
  }

  // نقطة داخلية (خدمة-لخدمة): جلب جلسة علاج فيزيائي واحدة + هوية المريض والمعالج (لخدمة patient-app)
  async getSessionByIdInternal(sessionId: string) {
    const session = await this.prisma.physioSession.findUnique({
      where: { id: sessionId },
      include: { case: { select: { patientId: true, physiotherapistId: true, status: true, deletedAt: true } } },
    });
    if (!session || session.case.deletedAt) return { exists: false };
    const employeeId = session.physiotherapistId ?? session.case.physiotherapistId ?? null;
    const userId = await this.employeeIdToUserId(employeeId);
    return {
      exists: true,
      id: session.id,
      caseId: session.caseId,
      patientId: session.case.patientId,
      physiotherapistId: userId,
      sessionNumber: session.sessionNumber,
      sessionDate: session.sessionDate,
      attendanceConfirmed: session.attendanceConfirmed,
      appointmentId: session.appointmentId,
      caseStatus: session.case.status,
    };
  }

  // ── الشكوى المرضية (Medical Complaint) ──────────────────────────────────────

  async upsertComplaint(caseId: string, dto: ComplaintDto) {
    await this.findCaseOrThrow(caseId);
    // نمرّر فقط الحقول المُرسلة (undefined لا يغيّر القيمة الحالية)
    const data: any = {
      majorComplaint: dto.majorComplaint,
      symptoms: dto.symptoms,
      currentJob: dto.currentJob,
      lifeType: dto.lifeType,
      complaintStartDate: dto.complaintStartDate,
      possibleCause: dto.possibleCause,
      complaintType: dto.complaintType,
      painLocation: dto.painLocation,
      complaintDuration: dto.complaintDuration,
      complaintNotes: dto.complaintNotes,
      painLevel: dto.painLevel,
      painDuration: dto.painDuration,
      painProgression: dto.painProgression,
      hadPreviousInjury: dto.hadPreviousInjury,
      bestTimeOfDay: dto.bestTimeOfDay,
      worstTimeOfDay: dto.worstTimeOfDay,
      hasChronicDiseases: dto.hasChronicDiseases,
      // التفصيل يُمسح إذا كان الجواب "لا"
      chronicDiseasesDetail: dto.hasChronicDiseases === false ? null : dto.chronicDiseasesDetail,
      visitedSpecialist: dto.visitedSpecialist,
      // سؤالان مستقلان: «زار طبيباً سابقاً بسبب الشكوى» و«العلاج السابق للشكوى».
      // كانا يُمسحان لمجرد وصول visitedSpecialist/hadPreviousPT = false، فتضيع قيمة
      // أُرسلت في نفس الطلب (الحالة DE-2026-0079). لا يُمسحان بعد اليوم إطلاقاً.
      previousDoctorSeen: dto.previousDoctorSeen,
      // التفصيل التابع يُمسح عند الجواب «لا» — كما chronicDiseasesDetail و surgeryDetail
      specialistReason: dto.visitedSpecialist === false ? null : dto.specialistReason,
      hadPreviousPT: dto.hadPreviousPT,
      previousTreatment: dto.previousTreatment,
      previousPTDetail: dto.hadPreviousPT === false ? null : dto.previousPTDetail,
      hadSurgery: dto.hadSurgery,
      surgeryDetail: dto.hadSurgery === false ? null : dto.surgeryDetail,
    };
    Object.keys(data).forEach((k) => data[k] === undefined && delete data[k]);
    return this.prisma.physioCase.update({ where: { id: caseId }, data });
  }

  // أنواع الألم المرجعية (النوع + الاسم + اللون). "أخرى" بدون لون — الفرونت يحدّده.
  getPainTypes() {
    return [
      { type: 'NORMAL',         name: 'عادي',      color: '#F44336' }, // أحمر
      { type: 'NUMBNESS',       name: 'خدر',       color: '#4CAF50' }, // أخضر
      { type: 'DULL_ACHE',      name: 'ألم خفيف',  color: '#FF9800' }, // برتقالي
      { type: 'HOT_BURNING',    name: 'حارق',      color: '#E91E63' }, // زهري
      { type: 'SHARP_STABBING', name: 'حاد',       color: '#9C27B0' }, // موف
      { type: 'PINS',           name: 'واخز',      color: '#FFEB3B' }, // أصفر
      { type: 'OTHER',          name: 'أخرى',      color: null, custom: true }, // الفرونت يحدّد الاسم واللون
    ];
  }

  // ── Pain Map ──────────────────────────────────────────────────────────────

  async upsertPainMap(caseId: string, dto: PainMapDto) {
    await this.findCaseOrThrow(caseId);

    // أنواع الألم والعوامل المحرّضة/المخفّفة مُخزّنة على الحالة نفسها
    const caseData: any = {
      painTypes: dto.painTypes as any,
      painTypeOther: dto.painTypeOther,
      painTypeOtherColor: dto.painTypeOtherColor,
      customPainTypes: dto.customPainTypes !== undefined ? dto.customPainTypes : undefined,
      aggravatingFactors: dto.aggravatingFactors as any,
      aggravatingOther: dto.aggravatingOther,
      alleviatingFactors: dto.alleviatingFactors as any,
      alleviatingOther: dto.alleviatingOther,
    };
    Object.keys(caseData).forEach((k) => caseData[k] === undefined && delete caseData[k]);
    if (Object.keys(caseData).length > 0) {
      await this.prisma.physioCase.update({ where: { id: caseId }, data: caseData });
    }

    return this.prisma.painMap.upsert({
      where: { caseId },
      create: { caseId, regions: (dto.regions ?? []) as any, notes: dto.notes },
      update: {
        ...(dto.regions !== undefined ? { regions: dto.regions as any } : {}),
        ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
      },
    });
  }

  // ── Medical History ───────────────────────────────────────────────────────

  async upsertMedicalHistory(caseId: string, dto: MedicalHistoryDto) {
    await this.findCaseOrThrow(caseId);

    // 1) نمط الحياة مُخزّن على الحالة نفسها
    if (dto.lifeType !== undefined) {
      await this.prisma.physioCase.update({
        where: { id: caseId },
        data: { lifeType: dto.lifeType as any },
      });
    }

    const data: any = {
      smokes: dto.smokes ?? false,
      hasSmokedBefore: dto.hasSmokedBefore ?? false,
      smokingFrequency: dto.smokingFrequency,
      hasPacemaker: dto.hasPacemaker ?? false,
      pacemakerDetail: dto.hasPacemaker === false ? null : dto.pacemakerDetail,
      allergies: dto.allergies,
      adhesiveAllergy: dto.adhesiveAllergy ?? false,
      adhesiveAllergyDetail: dto.adhesiveAllergy === false ? null : dto.adhesiveAllergyDetail,
      currentMedications: dto.currentMedications,
      prescriptionDrugs: dto.prescriptionDrugs ?? false,
      herbalSupplements: dto.herbalSupplements ?? false,
      supplementsList: dto.supplementsList,
      isPregnant: dto.isPregnant ?? false,
      maritalStatus: dto.maritalStatus,
      lastMenstrualPeriod: dto.lastMenstrualPeriod,
      previousDiagnoses: dto.previousDiagnoses,
      chronicConditions: (dto.chronicConditions ?? []) as any,
      otherConditions: dto.otherConditions,
      chronicConditionsOther: dto.chronicConditionsOther,
      hasOtherHealthProblems: dto.hasOtherHealthProblems ?? false,
      hasDoctorRestrictions: dto.hasDoctorRestrictions ?? false,
      doctorRestrictions: dto.hasDoctorRestrictions === false ? null : dto.doctorRestrictions,
      previousComplaintsSurgeries: dto.previousComplaintsSurgeries,
      hadSurgeries: dto.hadSurgeries ?? false,
      surgeriesDetail: dto.hadSurgeries === false ? null : dto.surgeriesDetail,
      hadPTSameProblem: dto.hadPTSameProblem ?? false,
      ptSameProblemDetail: dto.hadPTSameProblem === false ? null : dto.ptSameProblemDetail,
      receivingOtherTreatment: dto.receivingOtherTreatment ?? false,
      otherTreatmentDetail: dto.receivingOtherTreatment === false ? null : dto.otherTreatmentDetail,
      testsHad: (dto.testsHad ?? []) as any,
      testsOther: dto.testsOther,
      testResults: dto.testResults,
      newAnalysis: dto.newAnalysis,
      newAnalysisDate: dto.newAnalysisDate,
      newAnalysisAttachment: dto.newAnalysisAttachment,
      oldAnalysis: dto.oldAnalysis,
      oldAnalysisDate: dto.oldAnalysisDate,
      oldAnalysisAttachment: dto.oldAnalysisAttachment,
      boneDensityTest: dto.boneDensityTest ?? false,
      boneDensityDetail: dto.boneDensityTest === false ? null : dto.boneDensityDetail,
      hospitalizedLastYear: dto.hospitalizedLastYear ?? false,
      hospitalizedDetail: dto.hospitalizedLastYear === false ? null : dto.hospitalizedDetail,
      diagnosis: dto.diagnosis,
      imagingProcedures: dto.imagingProcedures !== undefined ? (dto.imagingProcedures as any) : undefined,
    };
    return this.prisma.medicalHistory.upsert({
      where: { caseId },
      create: { caseId, ...data },
      update: data,
      include: { surgeries: true },
    });
  }

  // ── الملاحظات والتقييم (Notes & Evaluation) ─────────────────────────────────

  async upsertEvaluation(caseId: string, dto: EvaluationDto) {
    await this.findCaseOrThrow(caseId);
    // مخزّنة على الحالة نفسها (مثل الشكوى) — مربوطة بالمريض عبر حالته
    const updated = await this.prisma.physioCase.update({
      where: { id: caseId },
      data: {
        evalModalities: (dto.modalities ?? []) as any,
        evalOtherModality: dto.otherModality,
        evalNotes: dto.notes,
        evalSummary: dto.evaluation,
      },
    });
    return {
      caseId,
      modalities: updated.evalModalities,
      otherModality: updated.evalOtherModality,
      notes: updated.evalNotes,
      evaluation: updated.evalSummary,
    };
  }

  async addSurgery(caseId: string, dto: SurgeryDto) {
    await this.findCaseOrThrow(caseId);
    let history = await this.prisma.medicalHistory.findUnique({ where: { caseId } });
    if (!history) history = await this.prisma.medicalHistory.create({ data: { caseId } });
    return this.prisma.surgery.create({
      data: {
        historyId: history.id,
        name: dto.name,
        date: dto.date,
        type: dto.type,
        order: dto.order,
      },
    });
  }

  /**
   * استبدالُ قائمةِ العمليات كلِّها. السبيلُ الوحيد للتعديل والحذف: لم يكن ثمّةَ
   * إلا إضافةُ عمليةٍ واحدة، فكان تصحيحُ المستخدم يضيع.
   *
   * وهو يَحذف أسطراً محفوظةً حذفاً فعلياً — فلا `deletedAt` في `Surgery` — فتُكتَب
   * القائمةُ السابقة في سجلِّ التدقيق **قبل** الحذف. وإن تعذَّر تسجيلُها لم يُحذَف
   * شيء: لا تُمحى بيانةٌ لا نَملك أثرَها. ومُعترِضُ التدقيق يُسجِّل الجسمَ المرسَل
   * (القائمةَ الجديدة) في سطرٍ آخر، فيجتمع «قبل» و«بعد».
   *
   * والكلُّ في معاملةٍ واحدة: إمّا تمَّ الاستبدالُ كلُّه، وإمّا بقي المحفوظُ كما هو.
   */
  async replaceSurgeries(caseId: string, dto: ReplaceSurgeriesDto, user?: any) {
    await this.findCaseOrThrow(caseId);
    let history = await this.prisma.medicalHistory.findUnique({ where: { caseId } });
    if (!history) history = await this.prisma.medicalHistory.create({ data: { caseId } });
    const historyId = history.id;
    const incoming = dto.surgeries ?? [];

    await this.prisma.$transaction(async (tx) => {
      const previous = await tx.surgery.findMany({
        where: { historyId },
        orderBy: { order: 'asc' },
        select: { id: true, name: true, date: true, type: true, order: true },
      });

      // لا `catch` هنا عن عمد: فشلُ التسجيل يُفشِل الاستبدالَ كلَّه فيبقى المحفوظ
      if (previous.length > 0) {
        await tx.$executeRawUnsafe(
          `INSERT INTO public.audit_logs
             ("userId", username, action, resource, "resourceId", method, path, metadata, "createdAt")
           VALUES ($1, $2, 'SURGERIES_REPLACED', 'physio-medical-history', $3, 'PUT', $4, $5::jsonb, NOW())`,
          user?.userId ?? null,
          user?.username ?? null,
          caseId,
          `/physio/cases/${caseId}/medical-history/surgeries`,
          JSON.stringify({ previousSurgeries: previous, newCount: incoming.length }),
        );
      }

      await tx.surgery.deleteMany({ where: { historyId } });
      if (incoming.length > 0) {
        await tx.surgery.createMany({
          data: incoming.map((s, i) => ({
            historyId,
            name: s.name,
            date: s.date,
            type: s.type,
            // الترتيبُ المرسَل يُحترَم، وموضعُه في القائمة بديلٌ عند غيابه
            order: s.order ?? i + 1,
          })),
        });
      }
    });

    return this.prisma.surgery.findMany({
      where: { historyId },
      orderBy: { order: 'asc' },
    });
  }

  // ── Treatment Goals ───────────────────────────────────────────────────────

  async upsertTreatmentGoals(caseId: string, dto: TreatmentGoalsDto) {
    await this.findCaseOrThrow(caseId);
    const data: any = {
      goals: { set: dto.goals ?? [] },
      customGoal: dto.customGoal,
      decreasePain: dto.decreasePain ?? false,
      improveStrength: dto.improveStrength ?? false,
      lessDifficultyWork: dto.lessDifficultyWork ?? false,
      standLonger: dto.standLonger,
      sleepLonger: dto.sleepLonger,
      sitLonger: dto.sitLonger,
      improveMovement: dto.improveMovement ?? false,
      otherGoals: dto.otherGoals,
    };
    return this.prisma.treatmentGoals.upsert({
      where: { caseId },
      create: { caseId, ...data },
      update: data,
    });
  }

  // ── Postural Assessment ───────────────────────────────────────────────────

  async upsertPosturalAssessment(caseId: string, dto: PosturalAssessmentDto) {
    await this.findCaseOrThrow(caseId);
    const data: any = {
      seatedPosition: dto.seatedPosition,
      trunkControl: dto.trunkControl,
      head: dto.head ?? {},
      shoulders: dto.shoulders ?? {},
      elbow: dto.elbow ?? {},
      ribCage: dto.ribCage ?? {},
      spine: dto.spine ?? {},
      pelvis: dto.pelvis ?? {},
      hips: dto.hips ?? {},
      knees: dto.knees ?? {},
      feet: dto.feet ?? {},
      spasticityNotes: dto.spasticityNotes,
      generalNotes: dto.generalNotes,
      diagnosis: dto.diagnosis,
    };
    return this.prisma.posturalAssessment.upsert({
      where: { caseId },
      create: { caseId, ...data },
      update: data,
    });
  }

  // إشعارُ من أُضيف معالجاً من خطة العلاج وتسجيلُه، بنفس نصّ التعيين من الزرّ
  // وبنفس جدول سجلّ التعيينات — فمن يقرأ تاريخ الحالة يرى البابين سواء.
  private async logPlanAssignments(
    caseId: string,
    caseBefore: any,
    therapistIds: string[],
    userId?: string,
  ) {
    const names = await this.prisma.$queryRawUnsafe<Array<{
      id: string; firstNameAr: string | null; lastNameAr: string | null;
    }>>(
      `SELECT id, "firstNameAr", "lastNameAr" FROM users.employees
       WHERE id = ANY($1::text[]) AND "deletedAt" IS NULL`,
      therapistIds,
    ).catch(() => [] as Array<{ id: string; firstNameAr: string | null; lastNameAr: string | null }>);
    const nameOf = (id: string) => {
      const r = names.find((n) => n.id === id);
      return r ? `${r.firstNameAr ?? ''} ${r.lastNameAr ?? ''}`.trim() || null : null;
    };

    let assignerName: string | null = null;
    if (userId) {
      const rows = await this.prisma.$queryRawUnsafe<Array<{
        firstNameAr: string | null; lastNameAr: string | null;
      }>>(
        `SELECT "firstNameAr", "lastNameAr" FROM users.employees
         WHERE "userId" = $1 AND "deletedAt" IS NULL LIMIT 1`,
        userId,
      ).catch(() => [] as Array<{ firstNameAr: string | null; lastNameAr: string | null }>);
      assignerName = rows[0]
        ? `${rows[0].firstNameAr ?? ''} ${rows[0].lastNameAr ?? ''}`.trim() || null
        : null;
    }

    const caseNumber = (caseBefore as any)?.caseNumber ?? caseId;
    for (const therapistId of therapistIds) {
      const therapistName = nameOf(therapistId);
      await this.prisma.assignmentLog.create({
        data: {
          caseId,
          assignedByUserId: userId ?? null,
          assignedByName: assignerName,
          therapistId,
          therapistName,
          note: `عيّنها ${assignerName ?? 'مستخدم'} للمعالج ${therapistName ?? therapistId} من خطة العلاج`,
        },
      }).catch(() => {});
      await this.sendNotifToEmployee(
        therapistId,
        'تم تعيينك على حالة',
        `تم تعيينك على حالة علاج فيزيائي — رقم الحالة: ${caseNumber}`,
        { type: 'PHYSIO_CASE_ASSIGNED', caseId, caseNumber, link: `/clinic/physio/${caseId}` },
      ).catch(() => {});
    }
  }

  // عدد الجلسات المطبَّقة وعدد المرضى والحالات التي جرت عليها، في مدى تاريخي
  // اختياري. الطرفان داخلان، ويومُ النهاية يمتد إلى آخر لحظة فيه بتوقيت العمل
  // (UTC+3): التاريخ وحده يعني منتصف ليله، فكان يومُه كلّه يسقط.
  //
  // جلسات الحالات المحذوفة لا تُحسب. أما الملغاة فجلساتها جرت فعلاً فتُحسب.
  async getSessionsStats(query: { dateFrom?: string; dateTo?: string }) {
    const BUSINESS_UTC_OFFSET = '+03:00';
    const where: any = { case: { deletedAt: null } };
    if (query.dateFrom || query.dateTo) {
      where.sessionDate = {};
      if (query.dateFrom) {
        where.sessionDate.gte = new Date(`${query.dateFrom}T00:00:00.000${BUSINESS_UTC_OFFSET}`);
      }
      if (query.dateTo) {
        where.sessionDate.lte = new Date(`${query.dateTo}T23:59:59.999${BUSINESS_UTC_OFFSET}`);
      }
    }

    // المريض محفوظ على الحالة لا على الجلسة، فيُقرأ معها. والعدّ على المميَّز منه
    // لا على السطور، فالمريض ذو الجلسات العشر يُعدّ واحداً.
    const [totalSessions, rows] = await Promise.all([
      this.prisma.physioSession.count({ where }),
      this.prisma.physioSession.findMany({
        where,
        select: { caseId: true, case: { select: { patientId: true } } },
      }),
    ]);

    const patients = new Set<string>();
    const cases = new Set<string>();
    for (const r of rows) {
      cases.add(r.caseId);
      const pid = (r as any).case?.patientId;
      if (pid) patients.add(pid);
    }

    return { totalSessions, patients: patients.size, cases: cases.size };
  }

  // ── Treatment Plan ────────────────────────────────────────────────────────

  async upsertTreatmentPlan(caseId: string, dto: TreatmentPlanDto, userId?: string) {
    const caseBefore = await this.findCaseOrThrow(caseId);

    // حقول رأس الفورم مخزّنة على الحالة — نحدّث المُرسل فقط (لا نمسح القيم الحالية)
    const caseData: any = {
      treatmentFrom: dto.treatmentFrom,
      treatmentTo: dto.treatmentTo,
      anticipatedVisits: dto.anticipatedVisits,
      physiotherapistId: dto.physiotherapistId,
      caseManagerId: dto.caseManagerId,
    };
    // اختيار متعدد للأخصائيين — نخزّن القائمة ونضبط الأخصائي الأساسي = أول عنصر (للتوافق/الفلترة)
    //
    // واختيار معالجٍ هنا تعيينٌ للحالة كالتعيين من زرّها: كانت الحالة تبقى «بانتظار
    // تعيين معالج» رغم أن لها معالجاً، لأن awaitingAssignment لم يكن يُفَكّ إلا من الزر.
    const newlyAssignedIds: string[] = [];
    if (dto.physiotherapistIds !== undefined) {
      caseData.physiotherapistIds = dto.physiotherapistIds;
      if (dto.physiotherapistId === undefined && dto.physiotherapistIds.length > 0) {
        caseData.physiotherapistId = dto.physiotherapistIds[0];
      }
      if (dto.physiotherapistIds.length > 0) {
        caseData.awaitingAssignment = false;
        const before: string[] = ((caseBefore as any).physiotherapistIds ?? []) as string[];
        newlyAssignedIds.push(...dto.physiotherapistIds.filter((t) => !before.includes(t)));
      }
    }
    Object.keys(caseData).forEach((k) => caseData[k] === undefined && delete caseData[k]);
    if (Object.keys(caseData).length > 0) {
      await this.prisma.physioCase.update({ where: { id: caseId }, data: caseData });
    }

    // المعالج المُضاف من الخطة يُشعَر ويُسجَّل كما لو عُيِّن من زرّ التعيين، فلا يفترق
    // أثرُ البابين. وفشلُ الإشعار لا يُسقط حفظ الخطة.
    if (newlyAssignedIds.length > 0) {
      await this.logPlanAssignments(caseId, caseBefore, newlyAssignedIds, userId).catch(() => {});
    }

    // تحديث الخطة — المُرسل فقط (حتى لا يُمحى ما لم يُرسل، مثل modalities عند حفظ الرأس وحده)
    const planUpdate: any = {};
    if (dto.modalities !== undefined) planUpdate.modalities = dto.modalities as any;
    if (dto.otherModality !== undefined) planUpdate.otherModality = dto.otherModality;
    if (dto.remarks !== undefined) planUpdate.remarks = dto.remarks;
    if (dto.observation !== undefined) planUpdate.observation = dto.observation;
    if (dto.status !== undefined) planUpdate.status = dto.status as any;

    return this.prisma.physioTreatmentPlan.upsert({
      where: { caseId },
      create: {
        caseId,
        modalities: (dto.modalities ?? []) as any,
        otherModality: dto.otherModality,
        remarks: dto.remarks,
        observation: dto.observation,
        ...(dto.status !== undefined ? { status: dto.status as any } : {}),
      },
      update: planUpdate,
    });
  }

  async supervisorReview(caseId: string, dto: SupervisorReviewDto, userId: string) {
    const c = await this.findCaseOrThrow(caseId);
    const plan = await this.prisma.physioTreatmentPlan.findUnique({ where: { caseId } });
    if (!plan) {
      throw new NotFoundException({
        code: 'TREATMENT_PLAN_NOT_FOUND',
        message: 'لا توجد خطة علاج لهذه الحالة بعد — يجب أن يحفظ المعالج الفيزيائي نموذج خطة العلاج أولاً',
      });
    }

    // خزّن رأي رئيس القسم — وانقل الحالة ACTIVE_TREATMENT → SUPERVISOR_REVIEW (بعد الجلسات)
    const [updatedPlan] = await this.prisma.$transaction([
      this.prisma.physioTreatmentPlan.update({
        where: { caseId },
        data: {
          supervisorGaze: dto.supervisorGaze,
          supervisorId: userId,
          supervisorReviewedAt: new Date(),
        },
      }),
      this.prisma.physioCase.update({
        where: { id: caseId },
        data: c.status === 'ACTIVE_TREATMENT' ? { status: 'SUPERVISOR_REVIEW' as any } : {},
      }),
    ]);
    return updatedPlan;
  }

  // رأي الطبيب — بعد رأي رئيس القسم (بدون توقيع)
  async doctorReview(caseId: string, dto: DoctorReviewDto, userId: string) {
    const c = await this.findCaseOrThrow(caseId);
    const plan = await this.prisma.physioTreatmentPlan.findUnique({ where: { caseId } });
    if (!plan) {
      throw new NotFoundException({
        code: 'TREATMENT_PLAN_NOT_FOUND',
        message: 'لا توجد خطة علاج لهذه الحالة بعد — يجب أن يحفظ المعالج الفيزيائي نموذج خطة العلاج أولاً',
      });
    }

    // خزّن رأي الطبيب — وانقل الحالة SUPERVISOR_REVIEW → DOCTOR_REVIEW
    const [updatedPlan] = await this.prisma.$transaction([
      this.prisma.physioTreatmentPlan.update({
        where: { caseId },
        data: {
          doctorGaze: dto.doctorGaze,
          doctorId: userId,
          doctorReviewedAt: new Date(),
        },
      }),
      this.prisma.physioCase.update({
        where: { id: caseId },
        data: c.status === 'SUPERVISOR_REVIEW' ? { status: 'DOCTOR_REVIEW' as any } : {},
      }),
    ]);
    return updatedPlan;
  }

  async planSign(caseId: string, dto: PlanSignDto, userId: string, ip?: string) {
    const c = await this.findCaseOrThrow(caseId);
    const plan = await this.prisma.physioTreatmentPlan.findUnique({ where: { caseId } });
    if (!plan) {
      throw new NotFoundException({
        code: 'TREATMENT_PLAN_NOT_FOUND',
        message: 'لا توجد خطة علاج لهذه الحالة بعد — يجب أن يحفظ المعالج الفيزيائي نموذج خطة العلاج أولاً',
      });
    }

    // B6.1: منع الاستبدال — لا توقيع فوق توقيع قائم
    if (plan.doctorSignatureBase64) {
      throw new ConflictException({ code: 'ALREADY_SIGNED', message: 'Treatment plan is already signed' });
    }

    // B6.2: تحقق الهوية — الموقّع يجب أن يكون الطبيب المُشرف المعيّن للحالة
    if (c.supervisingDoctorId && c.supervisingDoctorId !== userId) {
      throw new ForbiddenException({ code: 'NOT_ASSIGNED_SIGNER', message: 'Only the assigned supervising doctor may sign' });
    }

    // B6.3: ثبّت التوقيع مع IP وختم زمني، وانقل الحالة SUPERVISOR_REVIEW → DOCTOR_SIGN
    const [updatedPlan] = await this.prisma.$transaction([
      this.prisma.physioTreatmentPlan.update({
        where: { caseId },
        data: {
          doctorSignatureBase64: dto.signatureBase64,
          doctorId: userId,
          doctorReviewedAt: new Date(),
          doctorSignedAt: new Date(),
          doctorSignatureIp: ip ?? null,
          doctorGaze: dto.doctorGaze,
        },
      }),
      this.prisma.physioCase.update({
        where: { id: caseId },
        data: c.status === 'SUPERVISOR_REVIEW' ? { status: 'DOCTOR_SIGN' as any } : {},
      }),
    ]);
    return updatedPlan;
  }

  // ── Sessions ──────────────────────────────────────────────────────────────

  async addSession(caseId: string, dto: PhysioSessionDto) {
    const physioCase = await this.findCaseOrThrow(caseId);
    // رقم الجلسة تلقائي تسلسلي لكل حالة (داخل transaction لمنع التكرار عند التزامن)
    const session = await this.prisma.$transaction(async (tx) => {
      const last = await tx.physioSession.findFirst({
        where: { caseId },
        orderBy: { sessionNumber: 'desc' },
        select: { sessionNumber: true },
      });
      // الجلسات تُنشأ دائماً بدون قيود (غير مربوطة بمراحل الحالة ولا بالجلسة السابقة)
      const sessionNumber = (last?.sessionNumber ?? 0) + 1;
      return tx.physioSession.create({
        data: {
          caseId,
          sessionNumber,
          sessionDate: new Date(dto.sessionDate),
          sessionTime: dto.sessionTime,
          notes: dto.notes,
          supervisorOpinion: dto.supervisorOpinion,
          doctorDecision: dto.doctorDecision,
          // يُعبّأ تلقائياً من أخصائي الحالة (لم يعد يُرسل من الفرونت)
          physiotherapistId: physioCase.physiotherapistId ?? null,
        },
      });
    });

    // عند بلوغ الجلسة الثانية بالضبط — إشعار مندوبي المبيعات لتعبئة استبيان الرضا (مرة واحدة فقط)
    if (session.sessionNumber === 2) {
      this.notifySalesRepsForSurvey(physioCase.patientId, caseId).catch(() => {});
    }

    return session;
  }

  async getSessions(caseId: string) {
    await this.findCaseOrThrow(caseId);
    return this.prisma.physioSession.findMany({
      where: { caseId },
      orderBy: { sessionNumber: 'asc' },
    });
  }

  async updateSession(caseId: string, sessionId: string, dto: UpdateSessionDto) {
    await this.findCaseOrThrow(caseId);
    const session = await this.prisma.physioSession.findFirst({ where: { id: sessionId, caseId } });
    if (!session) throw new NotFoundException('Session not found');
    return this.prisma.physioSession.update({
      where: { id: sessionId },
      data: {
        ...(dto.sessionDate !== undefined ? { sessionDate: new Date(dto.sessionDate) } : {}),
        ...(dto.sessionTime !== undefined ? { sessionTime: dto.sessionTime } : {}),
        ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
        ...(dto.supervisorOpinion !== undefined ? { supervisorOpinion: dto.supervisorOpinion } : {}),
        ...(dto.doctorDecision !== undefined ? { doctorDecision: dto.doctorDecision } : {}),
      },
    });
  }

  // ── الملخص النهائي (Final Summary) ──────────────────────────────────────────

  async upsertFinalSummary(caseId: string, dto: FinalSummaryDto) {
    await this.findCaseOrThrow(caseId);
    const updated = await this.prisma.physioCase.update({
      where: { id: caseId },
      data: { finalSummary: dto.finalSummary },
    });
    return { caseId, finalSummary: updated.finalSummary };
  }

  async deleteSession(caseId: string, sessionId: string) {
    await this.findCaseOrThrow(caseId);
    const session = await this.prisma.physioSession.findFirst({ where: { id: sessionId, caseId } });
    if (!session) throw new NotFoundException('Session not found');
    return this.prisma.physioSession.delete({ where: { id: sessionId } });
  }

  // ── Convert Doctor Exam → Physio ─────────────────────────────────────────

  // إشعار مندوبي المبيعات (مسمى وظيفي VTX-JTL-000024) لتعبئة استبيان رضا العميل
  private async notifySalesRepsForSurvey(patientId: string, caseId: string) {
    try {
      const reps = await this.prisma.$queryRawUnsafe<Array<{ userId: string }>>(
        `SELECT e."userId" FROM users.employees e
         JOIN users.job_titles jt ON jt.id = e."jobTitleId"
         WHERE jt.code = 'VTX-JTL-000024' AND e."deletedAt" IS NULL AND e."userId" IS NOT NULL
         UNION
         SELECT de."userId" FROM users.delegations d
         JOIN users.employees de ON de.id = d."delegateId"
         JOIN users.employees dr ON dr.id = d."delegatorId"
         JOIN users.job_titles jt2 ON jt2.id = dr."jobTitleId"
         WHERE jt2.code = 'VTX-JTL-000024'
           AND d.status = 'ACTIVE' AND d."fromDate" <= NOW() AND d."toDate" >= NOW()
           AND de."deletedAt" IS NULL AND dr."deletedAt" IS NULL`,
      );
      if (reps.length === 0) return;
      const patientRows = await this.prisma.$queryRawUnsafe<Array<{ firstName: string; lastName: string }>>(
        `SELECT "firstName", "lastName" FROM clinic_patients.patients WHERE id = $1`,
        patientId,
      );
      const patientName = patientRows[0] ? `${patientRows[0].firstName} ${patientRows[0].lastName}` : 'المريض';
      const msgAr = `يرجى تعبئة استبيان رضا العميل للمريض ${patientName} (قسم العلاج الفيزيائي)`;
      const data = JSON.stringify({ patientId, department: 'PHYSIO', caseId });
      for (const rep of reps) {
        await this.prisma.$queryRawUnsafe(
          `INSERT INTO users.notifications (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", data, "createdAt")
           VALUES (gen_random_uuid()::text, $1, 'PATIENT_SURVEY_REQUIRED'::"users"."NotificationType", $2, $2, $3, $3, $4::jsonb, NOW())`,
          rep.userId, 'استبيان رضا مطلوب', msgAr, data,
        ).catch(() => {});
      }
    } catch (_) {}
  }

  private async sendNotifToEmployee(employeeId: string, titleAr: string, messageAr: string, data: object) {
    const rows = await this.prisma.$queryRawUnsafe<Array<{ userId: string }>>(
      `SELECT "userId" FROM users.employees WHERE id = $1 AND "deletedAt" IS NULL LIMIT 1`,
      employeeId,
    ).catch(() => [] as Array<{ userId: string }>);
    const targetUserId = rows[0]?.userId;
    if (!targetUserId) return;
    await this.prisma.$queryRawUnsafe(
      `INSERT INTO users.notifications (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", data, "createdAt")
       VALUES (gen_random_uuid()::text, $1, 'GENERAL'::"users"."NotificationType", $2, $2, $3, $3, $4::jsonb, NOW())`,
      targetUserId, titleAr, messageAr, JSON.stringify(data),
    ).catch(() => {});
  }

  // تنبيه "استمارة غير مكتملة" — بيروح لمدير قسم العلاج الفيزيائي (users.departments.managerId)
  async notifyIncompleteForm(caseId: string) {
    const physioCase = await this.findCaseOrThrow(caseId);
    const nameMap = await this.resolvePatientNames([physioCase.patientId]);
    const info = nameMap[physioCase.patientId];
    const patientName = info ? `${info.firstName} ${info.lastName}` : 'غير معروف';

    const rows = await this.prisma.$queryRawUnsafe<Array<{ userId: string }>>(
      `SELECT e."userId" FROM users.departments d
       JOIN users.employees e ON e.id = d."managerId"
       WHERE d.code = 'VTX-DEP-000016' AND d."deletedAt" IS NULL AND e."deletedAt" IS NULL
       LIMIT 1`,
    ).catch(() => [] as Array<{ userId: string }>);
    const targetUserId = rows[0]?.userId;
    if (!targetUserId) return { sent: false };

    await this.prisma.$queryRawUnsafe(
      `INSERT INTO users.notifications (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", data, "createdAt")
       VALUES (gen_random_uuid()::text, $1, 'GENERAL'::"users"."NotificationType", $2, $2, $3, $3, $4::jsonb, NOW())`,
      targetUserId,
      'تنبيه بخصوص استمارة غير مكتملة',
      `قام المدير الطبي بإرسال تنبيه بخصوص استمارة المريض (${patientName}). الرجاء توجيه الموظف المستلم للحالة لإكمال الاستمارة خلال 24 ساعة.`,
      JSON.stringify({ type: 'INCOMPLETE_FORM_ALERT', caseId, link: `/clinic/physio/${caseId}` }),
    ).catch(() => {});
    return { sent: true };
  }

  // عنوان القسم بالعربي — لرسالة الخطأ عند محاولة تحويل حالة محوّلة مسبقاً لقسم مختلف
  private caseTypeLabel(type: string): string {
    const labels: Record<string, string> = {
      PHYSIO: 'العلاج الفيزيائي',
      PROSTHETICS: 'الأطراف الصناعية',
      PODIATRY: 'طب الأقدام',
      ORTHOTICS: 'المقومات',
    };
    return labels[type] ?? type;
  }

  // physiotherapistId ما عاد مقبول هون — التعيين صار حصراً عبر PATCH /physio/cases/:id/assign
  async convertToPhysio(examCaseId: string, userId: string, physiotherapistId?: string) {
    if (physiotherapistId) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'ما عاد ممكن تحديد المعالج وقت التحويل — الحالة بتنفتح بانتظار التعيين، وتُعيَّن عبر PATCH /physio/cases/:id/assign',
      });
    }

    const examCase = await this.findCaseOrThrow(examCaseId);
    if ((examCase as any).caseType !== 'DOCTOR_EXAM') {
      throw new BadRequestException('الحالة ليست معاينة طبيب');
    }
    if ((examCase as any).convertedToCaseType && (examCase as any).convertedToCaseType !== 'PHYSIO') {
      throw new BadRequestException(
        `الحالة محوّلة مسبقاً إلى قسم آخر (${this.caseTypeLabel((examCase as any).convertedToCaseType)}) — لا يمكن تحويل حالة معاينة لأكثر من قسم`,
      );
    }

    // idempotent: لو سبق التحويل، نرجع الحالة الموجودة بدون أي تعديل إضافي — التعيين عبر /assign فقط
    if ((examCase as any).convertedToCaseId) {
      const existing = await this.prisma.physioCase.findFirst({
        where: { id: (examCase as any).convertedToCaseId },
        select: { id: true, caseNumber: true },
      });
      if (existing) {
        return { convertedCaseId: existing.id, caseNumber: existing.caseNumber };
      }
    }

    // جلب خريطة الألم والتاريخ الطبي من حالة المعاينة
    const [painMap, medHistory] = await Promise.all([
      this.prisma.painMap.findUnique({ where: { caseId: examCaseId } }),
      this.prisma.medicalHistory.findUnique({ where: { caseId: examCaseId } }),
    ]);

    return this.prisma.$transaction(async (tx) => {
      const year = new Date().getFullYear();
      await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock($1)', year + 1000);

      const last = await tx.physioCase.findFirst({
        where: { caseNumber: { startsWith: `PT-${year}-` } },
        orderBy: { caseNumber: 'desc' },
        select: { caseNumber: true },
      });
      const lastSeq = last ? parseInt(last.caseNumber.split('-')[2], 10) : 0;
      const caseNumber = `PT-${year}-${String(lastSeq + 1).padStart(4, '0')}`;

      // إنشاء حالة physio جديدة بنفس بيانات المعاينة
      // status = MEDICAL_HISTORY لأن الشكوى + الألم + التاريخ الطبي انتقلوا معها
      const newCase = await tx.physioCase.create({
        data: {
          caseNumber,
          caseType: 'PHYSIO' as any,
          status: 'MEDICAL_HISTORY' as any,
          awaitingAssignment: true,
          patientId: examCase.patientId,
          majorComplaint: examCase.majorComplaint,
          symptoms: examCase.symptoms,
          currentJob: examCase.currentJob ?? undefined,
          lifeType: examCase.lifeType ?? undefined,
          complaintStartDate: examCase.complaintStartDate ?? undefined,
          possibleCause: examCase.possibleCause ?? undefined,
          previousDoctorSeen: examCase.previousDoctorSeen ?? undefined,
          previousTreatment: examCase.previousTreatment ?? undefined,
          specialistReason: examCase.specialistReason ?? undefined,
          previousPTDetail: examCase.previousPTDetail ?? undefined,
          hadPreviousPT: examCase.hadPreviousPT,
          hadPreviousInjury: examCase.hadPreviousInjury ?? undefined,
          complaintType: examCase.complaintType ?? undefined,
          painLocation: examCase.painLocation ?? undefined,
          complaintDuration: examCase.complaintDuration ?? undefined,
          complaintNotes: examCase.complaintNotes ?? undefined,
          hasChronicDiseases: examCase.hasChronicDiseases,
          visitedSpecialist: examCase.visitedSpecialist,
          hadSurgery: examCase.hadSurgery,
          painLevel: examCase.painLevel ?? undefined,
          painDuration: examCase.painDuration ?? undefined,
          painProgression: examCase.painProgression ?? undefined,
          bestTimeOfDay: examCase.bestTimeOfDay ?? undefined,
          worstTimeOfDay: examCase.worstTimeOfDay ?? undefined,
          painTypes: examCase.painTypes as any,
          aggravatingFactors: examCase.aggravatingFactors as any,
          alleviatingFactors: examCase.alleviatingFactors as any,
          customPainTypes: examCase.customPainTypes as any,
          createdBy: userId,
        },
      });

      // نسخ خريطة الألم إن وُجدت
      if (painMap) {
        await tx.painMap.create({
          data: {
            caseId: newCase.id,
            regions: painMap.regions as any,
            notes: painMap.notes ?? undefined,
          },
        });
      }

      // نسخ التاريخ الطبي إن وُجد (بدون العمليات الجراحية للتبسيط)
      if (medHistory) {
        await tx.medicalHistory.create({
          data: {
            caseId: newCase.id,
            smokes: medHistory.smokes,
            hasSmokedBefore: medHistory.hasSmokedBefore,
            smokingFrequency: medHistory.smokingFrequency ?? undefined,
            hasPacemaker: medHistory.hasPacemaker,
            pacemakerDetail: medHistory.pacemakerDetail ?? undefined,
            allergies: medHistory.allergies ?? undefined,
            adhesiveAllergy: medHistory.adhesiveAllergy,
            adhesiveAllergyDetail: medHistory.adhesiveAllergyDetail ?? undefined,
            currentMedications: medHistory.currentMedications ?? undefined,
            prescriptionDrugs: medHistory.prescriptionDrugs,
            herbalSupplements: medHistory.herbalSupplements,
            supplementsList: medHistory.supplementsList ?? undefined,
            isPregnant: medHistory.isPregnant,
            maritalStatus: medHistory.maritalStatus ?? undefined,
            lastMenstrualPeriod: medHistory.lastMenstrualPeriod ?? undefined,
            previousDiagnoses: medHistory.previousDiagnoses ?? undefined,
            chronicConditions: medHistory.chronicConditions as any,
            otherConditions: medHistory.otherConditions ?? undefined,
            hasOtherHealthProblems: medHistory.hasOtherHealthProblems,
            hasDoctorRestrictions: medHistory.hasDoctorRestrictions,
            doctorRestrictions: medHistory.doctorRestrictions ?? undefined,
            hadSurgeries: medHistory.hadSurgeries,
            surgeriesDetail: medHistory.surgeriesDetail ?? undefined,
            hadPTSameProblem: medHistory.hadPTSameProblem,
            ptSameProblemDetail: medHistory.ptSameProblemDetail ?? undefined,
            receivingOtherTreatment: medHistory.receivingOtherTreatment,
            otherTreatmentDetail: medHistory.otherTreatmentDetail ?? undefined,
            testsHad: medHistory.testsHad as any,
            testsOther: medHistory.testsOther ?? undefined,
            testResults: medHistory.testResults ?? undefined,
            newAnalysis: medHistory.newAnalysis ?? undefined,
            newAnalysisDate: medHistory.newAnalysisDate ?? undefined,
            oldAnalysis: medHistory.oldAnalysis ?? undefined,
            oldAnalysisDate: medHistory.oldAnalysisDate ?? undefined,
            boneDensityTest: medHistory.boneDensityTest,
            boneDensityDetail: medHistory.boneDensityDetail ?? undefined,
            hospitalizedLastYear: medHistory.hospitalizedLastYear,
            hospitalizedDetail: medHistory.hospitalizedDetail ?? undefined,
            diagnosis: medHistory.diagnosis ?? undefined,
            imagingProcedures: medHistory.imagingProcedures ?? undefined,
          },
        });
      }

      // تحديث حالة المعاينة: COMPLETED + تخزين ID الحالة المُنشأة (idempotency)
      await tx.physioCase.update({
        where: { id: examCaseId },
        data: {
          status: 'COMPLETED' as any,
          convertedToCaseId: newCase.id,
          convertedToCaseType: 'PHYSIO',
          finalNotes: `تم التحويل إلى حالة علاج فيزيائي: ${newCase.caseNumber}`,
        },
      });

      return { convertedCaseId: newCase.id, caseNumber: newCase.caseNumber };
    }).then(async (result) => {
      await this.notifyAwaitingAssignment(result.convertedCaseId, result.caseNumber);
      this.autoCreatePatientAppAccount(examCase.patientId).catch(() => {});
      return result;
    });
  }

  // إشعار رئيس قسم العلاج الفيزيائي (VTX-JTL-000034) بحالة بانتظار التعيين، مع التفويضات
  // الفعّالة. لو ما في حدا بهالمسمى، الإشعار بيروح لمشرف المركز (VTX-JTL-000011) بدالو
  private async notifyAwaitingAssignment(caseId: string, caseNumber: string) {
    try {
      const heads = await this.prisma.$queryRawUnsafe<Array<{ userId: string }>>(
        `SELECT e."userId" FROM users.employees e
         JOIN users.job_titles jt ON jt.id = e."jobTitleId"
         WHERE jt.code = 'VTX-JTL-000034' AND e."deletedAt" IS NULL AND e."userId" IS NOT NULL
         UNION
         SELECT de."userId" FROM users.delegations d
         JOIN users.employees de ON de.id = d."delegateId"
         JOIN users.employees dr ON dr.id = d."delegatorId"
         JOIN users.job_titles jt2 ON jt2.id = dr."jobTitleId"
         WHERE jt2.code = 'VTX-JTL-000034'
           AND d.status = 'ACTIVE' AND d."fromDate" <= NOW() AND d."toDate" >= NOW()
           AND de."deletedAt" IS NULL AND dr."deletedAt" IS NULL`,
      );
      let targets = heads;
      if (targets.length === 0) {
        targets = await this.prisma.$queryRawUnsafe<Array<{ userId: string }>>(
          `SELECT e."userId" FROM users.employees e
           JOIN users.job_titles jt ON jt.id = e."jobTitleId"
           WHERE jt.code = 'VTX-JTL-000011' AND e."deletedAt" IS NULL AND e."userId" IS NOT NULL`,
        );
      }
      for (const t of targets) {
        await this.prisma.$queryRawUnsafe(
          `INSERT INTO users.notifications (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", data, "createdAt")
           VALUES (gen_random_uuid()::text, $1, 'GENERAL'::"users"."NotificationType", $2, $2, $3, $3, $4::jsonb, NOW())`,
          t.userId,
          'حالة علاج فيزيائي بانتظار التعيين',
          `حالة علاج فيزيائي جديدة (${caseNumber}) بانتظار تعيين معالج`,
          JSON.stringify({ type: 'PHYSIO_CASE_AWAITING_ASSIGNMENT', caseId, caseNumber, link: `/clinic/physio/${caseId}` }),
        ).catch(() => {});
      }
    } catch {
      // الإشعار لا يكسر عملية التحويل
    }
  }

  // تعيين (أو إعادة تعيين) معالج لحالة علاج فيزيائي — رئيس القسم/مشرف المركز/super_admin فقط
  // (مضبوط بصلاحية clinic.physio.case.assign على مستوى الـcontroller)
  async assignTherapist(caseId: string, therapistId: string, userId: string) {
    const physioCase = await this.findCaseOrThrow(caseId);
    if ((physioCase as any).caseType !== 'PHYSIO') {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'التعيين متاح فقط لحالات العلاج الفيزيائي' });
    }

    const therapistRows = await this.prisma.$queryRawUnsafe<Array<{ id: string; employmentStatus: string; deptCode: string | null; firstNameAr: string | null; lastNameAr: string | null }>>(
      `SELECT e.id, e."employmentStatus", d.code as "deptCode", e."firstNameAr", e."lastNameAr"
       FROM users.employees e
       LEFT JOIN users.departments d ON d.id = e."departmentId"
       WHERE e.id = $1 AND e."deletedAt" IS NULL`,
      therapistId,
    );
    const therapist = therapistRows[0];
    if (!therapist) throw new BadRequestException({ code: 'EMPLOYEE_NOT_FOUND', message: 'الموظف غير موجود' });
    if (therapist.employmentStatus !== 'ACTIVE') {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'الموظف غير فعّال' });
    }
    if (therapist.deptCode !== 'VTX-DEP-000016') {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'الموظف ليس من قسم العلاج الفيزيائي' });
    }

    const assignerRows = await this.prisma.$queryRawUnsafe<Array<{ firstNameAr: string | null; lastNameAr: string | null }>>(
      `SELECT "firstNameAr", "lastNameAr" FROM users.employees WHERE "userId" = $1 AND "deletedAt" IS NULL LIMIT 1`,
      userId,
    );
    const assignerName = assignerRows[0] ? `${assignerRows[0].firstNameAr ?? ''} ${assignerRows[0].lastNameAr ?? ''}`.trim() || null : null;
    const therapistName = `${therapist.firstNameAr ?? ''} ${therapist.lastNameAr ?? ''}`.trim() || null;

    // الحالة قد يعمل عليها أكثر من معالج معاً، فالتعيين يُضيف إلى القائمة ولا
    // يستبدلها: كتابة [therapistId] وحده كانت تمحو من عُيِّنوا من خطة العلاج.
    //
    // والأساسي يبقى أوّل من عُيِّن — تعتمد عليه شاشات كثيرة في الفلترة — فلا
    // يتبدّل لمجرّد إضافة زميل إليه.
    const existingTherapistIds: string[] = ((physioCase as any).physiotherapistIds ?? []) as string[];
    const alreadyAssigned = existingTherapistIds.includes(therapistId);
    const nextTherapistIds = alreadyAssigned
      ? existingTherapistIds
      : [...existingTherapistIds, therapistId];
    const nextPrimaryId = (physioCase as any).physiotherapistId ?? therapistId;

    const updated = await this.prisma.$transaction(async (tx) => {
      const c = await tx.physioCase.update({
        where: { id: caseId },
        data: {
          physiotherapistId: nextPrimaryId,
          physiotherapistIds: nextTherapistIds,
          awaitingAssignment: false,
        },
      });
      await tx.assignmentLog.create({
        data: {
          caseId,
          assignedByUserId: userId,
          assignedByName: assignerName,
          therapistId,
          therapistName,
          note: `عيّنها ${assignerName ?? 'مستخدم'} للمعالج ${therapistName ?? therapistId}`,
        },
      });
      return c;
    });

    // المعيَّن سابقاً لا يُزعج بإشعارٍ عن تعيينٍ يعرفه
    if (!alreadyAssigned) {
      await this.sendNotifToEmployee(
        therapistId,
        'تم تعيينك على حالة',
        `تم تعيينك على حالة علاج فيزيائي — رقم الحالة: ${updated.caseNumber}`,
        { type: 'PHYSIO_CASE_ASSIGNED', caseId, caseNumber: updated.caseNumber, link: `/clinic/physio/${caseId}` },
      );
    }

    return updated;
  }

  // تحقق مشترك قبل أي تحويل: الحالة لازم تكون معاينة طبيب، وما تكون محوَّلة مسبقاً لقسم مختلف
  private async checkConvertible(examCaseId: string, targetType: string) {
    const examCase = await this.findCaseOrThrow(examCaseId);
    if ((examCase as any).caseType !== 'DOCTOR_EXAM') {
      throw new BadRequestException('الحالة ليست معاينة طبيب');
    }
    if ((examCase as any).convertedToCaseType && (examCase as any).convertedToCaseType !== targetType) {
      throw new BadRequestException(
        `الحالة محوّلة مسبقاً إلى قسم آخر (${this.caseTypeLabel((examCase as any).convertedToCaseType)}) — لا يمكن تحويل حالة معاينة لأكثر من قسم`,
      );
    }
    return examCase;
  }

  async convertToProsthetics(examCaseId: string, prosthetistId?: string) {
    const examCase = await this.checkConvertible(examCaseId, 'PROSTHETICS');

    // idempotent: إعادة الاستدعاء على نفس القسم تُعيد إشعاراً فقط — بدون إنشاء حالة أطراف جديدة
    if ((examCase as any).convertedToCaseId && (examCase as any).convertedToCaseType === 'PROSTHETICS') {
      const existingId = (examCase as any).convertedToCaseId;
      if (prosthetistId) {
        await this.sendNotifToEmployee(
          prosthetistId, 'تم تحويل حالة إليك', 'تم تحويل حالة أطراف صناعية إليك',
          { type: 'PROSTHETICS_CASE_ASSIGNED', caseId: existingId, link: `/clinic/prosthetics/${existingId}` },
        );
      }
      return { convertedCaseId: existingId };
    }

    let created: { id: string; caseNumber?: string };
    try {
      const res = await fetch(`${PROSTHETICS_URL}/api/v1/prosthetics/cases/internal/from-exam`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-internal-token': INTERNAL_TOKEN },
        body: JSON.stringify({ patientId: examCase.patientId, prosthetistId }),
      });
      if (!res.ok) throw new Error(`prosthetics service responded ${res.status}`);
      created = await res.json();
    } catch {
      throw new BadRequestException('فشل إنشاء حالة الأطراف الصناعية — حاول مرة أخرى');
    }

    await this.prisma.physioCase.update({
      where: { id: examCaseId },
      data: {
        status: 'COMPLETED' as any,
        convertedToCaseId: created.id,
        convertedToCaseType: 'PROSTHETICS',
        finalNotes: `تم التحويل إلى حالة أطراف صناعية: ${created.caseNumber ?? created.id}`,
      },
    });

    if (prosthetistId) {
      await this.sendNotifToEmployee(
        prosthetistId, 'تم تحويل حالة إليك',
        `تم تحويل حالة أطراف صناعية جديدة إليك${created.caseNumber ? ' — رقم الحالة: ' + created.caseNumber : ''}`,
        { type: 'PROSTHETICS_CASE_ASSIGNED', caseId: created.id, caseNumber: created.caseNumber, link: `/clinic/prosthetics/${created.id}` },
      );
    }
    this.autoCreatePatientAppAccount(examCase.patientId).catch(() => {});
    return { convertedCaseId: created.id, caseNumber: created.caseNumber };
  }

  async convertToPodiatry(examCaseId: string, podiatristId?: string) {
    const examCase = await this.checkConvertible(examCaseId, 'PODIATRY');

    if ((examCase as any).convertedToCaseId && (examCase as any).convertedToCaseType === 'PODIATRY') {
      const existingId = (examCase as any).convertedToCaseId;
      if (podiatristId) {
        await this.sendNotifToEmployee(
          podiatristId, 'تم تحويل حالة إليك', 'تم تحويل حالة طب أقدام إليك',
          { type: 'PODIATRY_RECEPTION_ASSIGNED', receptionId: existingId, link: `/clinic/podiatry/${existingId}` },
        );
      }
      return { convertedCaseId: existingId };
    }

    let created: { id: string };
    try {
      const res = await fetch(`${PODIATRY_URL}/api/v1/podiatry/receptions/internal/from-exam`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-internal-token': INTERNAL_TOKEN },
        body: JSON.stringify({ patientId: examCase.patientId, podiatristId }),
      });
      if (!res.ok) throw new Error(`podiatry service responded ${res.status}`);
      created = await res.json();
    } catch {
      throw new BadRequestException('فشل إنشاء استقبال طب الأقدام — حاول مرة أخرى');
    }

    await this.prisma.physioCase.update({
      where: { id: examCaseId },
      data: {
        status: 'COMPLETED' as any,
        convertedToCaseId: created.id,
        convertedToCaseType: 'PODIATRY',
        finalNotes: `تم التحويل إلى استقبال طب الأقدام: ${created.id}`,
      },
    });

    if (podiatristId) {
      await this.sendNotifToEmployee(
        podiatristId, 'تم تحويل حالة إليك', 'تم تحويل حالة طب أقدام جديدة إليك',
        { type: 'PODIATRY_RECEPTION_ASSIGNED', receptionId: created.id, link: `/clinic/podiatry/${created.id}` },
      );
    }
    this.autoCreatePatientAppAccount(examCase.patientId).catch(() => {});
    return { convertedCaseId: created.id };
  }

  async convertToOrthotics(examCaseId: string, specialistId?: string) {
    const examCase = await this.checkConvertible(examCaseId, 'ORTHOTICS');

    if ((examCase as any).convertedToCaseId && (examCase as any).convertedToCaseType === 'ORTHOTICS') {
      const existingId = (examCase as any).convertedToCaseId;
      if (specialistId) {
        await this.sendNotifToEmployee(
          specialistId, 'تم تحويل حالة إليك', 'تم تحويل حالة مقومات إليك',
          { type: 'ORTHOTICS_RECEPTION_ASSIGNED', receptionId: existingId, link: `/clinic/orthotics/${existingId}` },
        );
      }
      return { convertedCaseId: existingId };
    }

    let created: { id: string };
    try {
      const res = await fetch(`${ORTHOTICS_URL}/api/v1/orthotics/receptions/internal/from-exam`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-internal-token': INTERNAL_TOKEN },
        body: JSON.stringify({ patientId: examCase.patientId, specialistId }),
      });
      if (!res.ok) throw new Error(`orthotics service responded ${res.status}`);
      created = await res.json();
    } catch {
      throw new BadRequestException('فشل إنشاء استقبال المقومات — حاول مرة أخرى');
    }

    await this.prisma.physioCase.update({
      where: { id: examCaseId },
      data: {
        status: 'COMPLETED' as any,
        convertedToCaseId: created.id,
        convertedToCaseType: 'ORTHOTICS',
        finalNotes: `تم التحويل إلى استقبال مقومات: ${created.id}`,
      },
    });

    if (specialistId) {
      await this.sendNotifToEmployee(
        specialistId, 'تم تحويل حالة إليك', 'تم تحويل حالة مقومات جديدة إليك',
        { type: 'ORTHOTICS_RECEPTION_ASSIGNED', receptionId: created.id, link: `/clinic/orthotics/${created.id}` },
      );
    }
    this.autoCreatePatientAppAccount(examCase.patientId).catch(() => {});
    return { convertedCaseId: created.id };
  }

  // ── Follow-ups ────────────────────────────────────────────────────────────

  async addFollowUp(caseId: string, dto: PhysioFollowUpDto) {
    const physioCase = await this.findCaseOrThrow(caseId);
    return this.prisma.$transaction(async (tx) => {
      const last = await tx.physioFollowUp.findFirst({
        where: { caseId },
        orderBy: { followUpNumber: 'desc' },
        select: { followUpNumber: true },
      });
      const followUpNumber = (last?.followUpNumber ?? 0) + 1;
      return tx.physioFollowUp.create({
        data: {
          caseId,
          followUpNumber,
          sessionDate: new Date(dto.sessionDate),
          sessionTime: dto.sessionTime,
          notes: dto.notes,
          supervisorOpinion: dto.supervisorOpinion,
          doctorDecision: dto.doctorDecision,
          physiotherapistId: physioCase.physiotherapistId ?? null,
        },
      });
    });
  }

  async getFollowUps(caseId: string) {
    await this.findCaseOrThrow(caseId);
    return this.prisma.physioFollowUp.findMany({
      where: { caseId },
      orderBy: { followUpNumber: 'asc' },
    });
  }

  async updateFollowUp(caseId: string, followUpId: string, dto: UpdateFollowUpDto) {
    await this.findCaseOrThrow(caseId);
    const followUp = await this.prisma.physioFollowUp.findFirst({ where: { id: followUpId, caseId } });
    if (!followUp) throw new NotFoundException('Follow-up not found');
    return this.prisma.physioFollowUp.update({
      where: { id: followUpId },
      data: {
        ...(dto.sessionDate !== undefined ? { sessionDate: new Date(dto.sessionDate) } : {}),
        ...(dto.sessionTime !== undefined ? { sessionTime: dto.sessionTime } : {}),
        ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
        ...(dto.supervisorOpinion !== undefined ? { supervisorOpinion: dto.supervisorOpinion } : {}),
        ...(dto.doctorDecision !== undefined ? { doctorDecision: dto.doctorDecision } : {}),
      },
    });
  }

  async deleteFollowUp(caseId: string, followUpId: string) {
    await this.findCaseOrThrow(caseId);
    const followUp = await this.prisma.physioFollowUp.findFirst({ where: { id: followUpId, caseId } });
    if (!followUp) throw new NotFoundException('Follow-up not found');
    return this.prisma.physioFollowUp.delete({ where: { id: followUpId } });
  }

  // ── Timeline ──────────────────────────────────────────────────────────────

  async getTimeline(caseId: string) {
    const c = await this.prisma.physioCase.findFirst({
      where: { id: caseId, deletedAt: null },
      include: {
        treatmentPlan: { select: { supervisorReviewedAt: true, doctorReviewedAt: true } },
        sessions: {
          select: { sessionDate: true, painLevel: true, notes: true },
          orderBy: { sessionDate: 'asc' },
        },
      },
    });
    if (!c) throw new NotFoundException('Physio case not found');

    const events: Array<{ date: Date; type: string; title: string; description?: string }> = [];
    const add = (date: Date | null | undefined, type: string, title: string, description?: string) => {
      if (date) events.push({ date, type, title, description });
    };

    add(c.createdAt, 'case_created', 'تم إنشاء الملف');
    add((c as any).dischargedAt, 'discharged', 'تم تخريج المريض');

    if (c.treatmentPlan) {
      add(c.treatmentPlan.supervisorReviewedAt, 'supervisor_review', 'مراجعة المشرف لخطة العلاج');
      add(c.treatmentPlan.doctorReviewedAt,     'plan_signed',       'توقيع الطبيب على خطة العلاج');
    }

    for (const s of c.sessions) {
      const desc = s.painLevel != null ? `مستوى الألم: ${s.painLevel}` : (s.notes ?? undefined);
      add(s.sessionDate, 'session', 'جلسة علاج طبيعي', desc);
    }

    events.sort((a, b) => a.date.getTime() - b.date.getTime());
    return { caseId, caseNumber: c.caseNumber, timeline: events };
  }
}
