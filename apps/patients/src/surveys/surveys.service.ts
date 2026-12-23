import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateSurveyDto } from './dto/create-survey.dto';
import { SurveySentimentService } from './survey-sentiment.service';

// سجل المتابعة يُقرأ مع الاستبيان نفسه
const WITH_FOLLOW_UPS = { followUps: { orderBy: { at: 'asc' as const } } };

interface PodiatryRatings {
  department: string;
  insoleComfortRating: number | null;
  staffExplanationRating: number | null;
  specialistCareRating: number | null;
  waitingAreaRating: number | null;
  waitingDurationRating: number | null;
  overallCompanyRating: number | null;
  medicalRecommendationRating: number | null;
}

@Injectable()
export class SurveysService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sentiment: SurveySentimentService,
  ) {}

  // شكل الاستبيان في كل الردود: نسب التقييم واسم من عبّأه وسجل المتابعة، بلا حقول التصنيف الداخلية
  private async present(surveys: any[]): Promise<any[]> {
    // استعلام واحد لكل الأسماء بدل استعلام لكل سطر
    const names = await this.resolveUserNames(
      surveys.flatMap((s) => [s.createdByUserId, ...s.followUps.map((f: any) => f.byUserId)]),
    );
    return surveys.map(({ followUps, sentimentCheckedAt, sentimentAttempts, sentimentRetryAt, ...s }) =>
      this.attachRatingPercents({
        ...s,
        podiatryWeightedScore: this.computePodiatryWeightedScore(s),
        createdByName: names[s.createdByUserId] ?? null,
        followUpHistory: followUps.map((f: any) => ({
          status: f.status, note: f.note, byUserId: f.byUserId, byName: names[f.byUserId] ?? null, at: f.at,
        })),
      }),
    );
  }

  // يجيب آخر حالة غير محذوفة للمريض بهداك القسم + قائمة المعالجين المسؤولين عنها حالياً.
  // لو ما في حالة أصلاً، بيرجع قائمة فاضية بدون أي خطأ — الاستبيان لازم ينحفظ بكل الأحوال.
  private async resolveCaseAndPractitioners(
    patientId: string,
    department: string,
  ): Promise<{ caseId: string | null; practitionerIds: string[] }> {
    try {
      if (department === 'PROSTHETICS') {
        const rows = await this.prisma.$queryRawUnsafe<Array<{
          id: string; prosthetistIds: string[]; physiotherapistIds: string[]; supervisingDoctorIds: string[];
        }>>(
          `SELECT id, "prosthetistIds", "physiotherapistIds", "supervisingDoctorIds"
           FROM clinic_prosthetics.prosthetics_cases
           WHERE "patientId" = $1 AND "deletedAt" IS NULL
           ORDER BY "createdAt" DESC LIMIT 1`,
          patientId,
        );
        const c = rows[0];
        if (!c) return { caseId: null, practitionerIds: [] };
        const ids = [...new Set([...(c.prosthetistIds ?? []), ...(c.physiotherapistIds ?? []), ...(c.supervisingDoctorIds ?? [])])];
        return { caseId: c.id, practitionerIds: ids };
      }

      if (department === 'PHYSIO') {
        const rows = await this.prisma.$queryRawUnsafe<Array<{ id: string; physiotherapistIds: string[] }>>(
          `SELECT id, "physiotherapistIds"
           FROM clinic_physio.physio_cases
           WHERE "patientId" = $1 AND "deletedAt" IS NULL
           ORDER BY "createdAt" DESC LIMIT 1`,
          patientId,
        );
        const c = rows[0];
        if (!c) return { caseId: null, practitionerIds: [] };
        return { caseId: c.id, practitionerIds: [...new Set(c.physiotherapistIds ?? [])] };
      }

      if (department === 'PODIATRY') {
        const rows = await this.prisma.$queryRawUnsafe<Array<{ id: string; practitionerIds: string[] }>>(
          `SELECT id, "practitionerIds"
           FROM clinic_podiatry.podiatry_receptions
           WHERE "patientId" = $1
           ORDER BY "createdAt" DESC LIMIT 1`,
          patientId,
        );
        const c = rows[0];
        if (!c) return { caseId: null, practitionerIds: [] };
        return { caseId: c.id, practitionerIds: [...new Set(c.practitionerIds ?? [])] };
      }

      if (department === 'ORTHOTICS') {
        const rows = await this.prisma.$queryRawUnsafe<Array<{ id: string; practitionerIds: string[] }>>(
          `SELECT id, "practitionerIds"
           FROM clinic_orthotics.orthotics_receptions
           WHERE "patientId" = $1 AND "deletedAt" IS NULL
           ORDER BY "createdAt" DESC LIMIT 1`,
          patientId,
        );
        const c = rows[0];
        if (!c) return { caseId: null, practitionerIds: [] };
        return { caseId: c.id, practitionerIds: [...new Set(c.practitionerIds ?? [])] };
      }

      return { caseId: null, practitionerIds: [] };
    } catch {
      // فشل الاستعلام العابر للخدمة لا يوقف حفظ الاستبيان — يُحفظ بدون ربط بدل ما يفشل كامل
      return { caseId: null, practitionerIds: [] };
    }
  }

  // تحويل تقييم نجوم (1-5) لنسبة مئوية — النجوم ÷ 5 × 100: 1=20%، 2=40%، 3=60%، 4=80%، 5=100%
  // نفس معادلة podiatryWeightedScore.percent وsatisfactionPercent بالضبط (طلب الفرونت 2026-11-14
  // بعد ما لاحظوا تضارب: جنب كل سؤال كانت تطلع بمعادلة مختلفة عن النسبة النهائية)
  private toRatingPercent(rating: number | null | undefined): number | null {
    if (rating == null) return null;
    return Math.round((rating / 5) * 1000) / 10;
  }

  // أسماء حقول التقييم (نجوم) الموجودة بالاستبيان — لإضافة حقل Percent جنب كل وحدة منهن
  private readonly RATING_FIELDS = [
    'staffExplanationRating', 'specialistCareRating', 'waitingAreaRating', 'waitingDurationRating',
    'overallCompanyRating', 'measurementAccuracyRating', 'movementEaseRating',
    'medicalRecommendationRating', 'insoleComfortRating', 'exerciseQualityRating', 'mobilityImprovementRating',
  ] as const;

  // بيضيف حقل <field>Percent جنب كل حقل نجوم موجود بالاستبيان — بدون ما يلمس أو يحذف
  // الحقل الأصلي (الرقم من 1-5 يضل موجود متل ما هو، النسبة تنضاف جنبه فقط)
  private attachRatingPercents<T extends Record<string, any>>(survey: T): T {
    const extra: Record<string, number | null> = {};
    for (const field of this.RATING_FIELDS) {
      extra[`${field}Percent`] = this.toRatingPercent(survey[field]);
    }
    return { ...survey, ...extra };
  }

  // اسم الموظف الذي عبّأ الاستبيان. قراءة فقط من users.employees عبر userId —
  // الاسم يُركَّب عند العرض ولا يُخزَّن على الاستبيان، فلا يتجمّد لو تغيّر الاسم لاحقاً.
  //
  // بلا شرط deletedAt عمداً: موظف غادر لاحقاً يجب أن يظهر اسمه على استبيان عبّأه
  // وهو على رأس عمله. وفشل القراءة لا يكسر الاستجابة — يعود الاسم null فحسب.
  private async resolveUserNames(
    userIds: Array<string | null | undefined>,
  ): Promise<Record<string, string>> {
    const ids = [...new Set(userIds.filter(Boolean) as string[])];
    if (ids.length === 0) return {};
    try {
      const rows = await this.prisma.$queryRawUnsafe<Array<{ userId: string; name: string }>>(
        `SELECT e."userId", e."firstNameAr" || ' ' || e."lastNameAr" AS name
         FROM users.employees e
         WHERE e."userId" = ANY($1::text[])`,
        ids,
      );
      return Object.fromEntries(rows.map((r) => [r.userId, r.name]));
    } catch {
      return {};
    }
  }

  // نسبة رضى مُرجَّحة خاصة بفيتافوت (تركيب ضبان) — 50% لسؤال "ملاءمة الضبان لراحة قدمك"
  // (insoleComfortRating) + 50% لمتوسط باقي أسئلة استبيان الفيتافوت. حساب عرض فقط — لا
  // يلمس ولا يغيّر أي درجة مخزَّنة. ترجع null لو مش فيتافوت أو ما في insoleComfortRating
  // (مثلاً ANALYSIS_ONLY — السؤال أصلاً ما بينطبق)
  private computePodiatryWeightedScore(survey: PodiatryRatings): { score: number; percent: number } | null {
    const otherRatings = this.podiatryOtherRatings(survey);
    if (!otherRatings) return null;

    const otherAvg = otherRatings.reduce((s, v) => s + v, 0) / otherRatings.length;
    const score = 0.5 * survey.insoleComfortRating! + 0.5 * otherAvg;
    const percent = Math.round((score / 5) * 1000) / 10;
    return { score: Math.round(score * 100) / 100, percent };
  }

  /** أسئلةُ فيتافوت عدا راحة الضبان، أو null حين لا تنطبق النسبة المُرجَّحة على الاستبيان. */
  private podiatryOtherRatings(survey: PodiatryRatings): number[] | null {
    if (survey.department !== 'PODIATRY' || survey.insoleComfortRating == null) return null;
    const ratings = [
      survey.staffExplanationRating,
      survey.specialistCareRating,
      survey.waitingAreaRating,
      survey.waitingDurationRating,
      survey.overallCompanyRating,
      survey.medicalRecommendationRating,
    ].filter((v): v is number => v != null);
    return ratings.length ? ratings : null;
  }

  /**
   * شرطُ «النسبة المعروضة أقل تماماً من N»، على القيمة قبل التقريب.
   *
   * المعروضُ هو النسبة المُرجَّحة في فيتافوت حين توجد، والتقييم العام فيما عداها. والمُرجَّحة
   * تُحسَب عند القراءة ولا عمودَ لها، فتُحدَّد استبياناتُها بمعرِّفاتها داخل الشرط نفسِه —
   * فيبقى total وتقسيمُ الصفحات صحيحين.
   */
  private async displayedPercentBelow(below: number) {
    const podiatry = await this.prisma.patientSurvey.findMany({
      where: { department: 'PODIATRY', insoleComfortRating: { not: null } },
      select: {
        id: true, department: true, insoleComfortRating: true, staffExplanationRating: true,
        specialistCareRating: true, waitingAreaRating: true, waitingDurationRating: true,
        overallCompanyRating: true, medicalRecommendationRating: true,
      },
    });
    const weighted: string[] = [];
    const weightedBelow: string[] = [];
    for (const s of podiatry) {
      const others = this.podiatryOtherRatings(s);
      if (!others) continue;
      weighted.push(s.id);
      // النسبة = 10 × (الراحة + مجموع الباقي ÷ عدده)، مضروبةً بالعدد: أعدادٌ صحيحة بلا خطأ كسور
      const n = others.length;
      const sum = others.reduce((a, v) => a + v, 0);
      if (10 * (s.insoleComfortRating! * n + sum) < below * n) weightedBelow.push(s.id);
    }
    return {
      OR: [
        { id: { in: weightedBelow } },
        // (التقييم ÷ 5 × 100) < N ⇔ التقييم < N ÷ 20، والتقييم عدد صحيح
        { id: { notIn: weighted }, overallCompanyRating: { lt: Math.ceil(below / 20) } },
      ],
    };
  }

  async create(dto: CreateSurveyDto, userId: string) {
    const patient = await this.prisma.patient.findFirst({ where: { id: dto.patientId } });
    if (!patient) throw new NotFoundException({ code: 'PATIENT_NOT_FOUND', message: 'المريض غير موجود' });

    if (dto.podiatryServiceType === 'ANALYSIS_AND_FITTING' && dto.noFittingReason !== undefined) {
      throw new BadRequestException({ code: 'INVALID_FIELD', message: 'noFittingReason لا يُرسل مع ANALYSIS_AND_FITTING' });
    }
    if (dto.podiatryServiceType === 'ANALYSIS_ONLY' && dto.insoleComfortRating !== undefined) {
      throw new BadRequestException({ code: 'INVALID_FIELD', message: 'insoleComfortRating لا يُرسل مع ANALYSIS_ONLY' });
    }

    const { caseId, practitionerIds } = await this.resolveCaseAndPractitioners(dto.patientId, dto.department);

    const created = await this.prisma.patientSurvey.create({
      data: {
        patientId: dto.patientId,
        department: dto.department as any,
        caseId,
        practitionerIds,
        customerName: dto.customerName,
        gender: dto.gender as any,
        ageGroup: dto.ageGroup as any,
        staffExplanationRating: dto.staffExplanationRating,
        specialistCareRating: dto.specialistCareRating,
        waitingAreaRating: dto.waitingAreaRating,
        waitingDurationRating: dto.waitingDurationRating,
        overallCompanyRating: dto.overallCompanyRating,
        measurementAccuracyRating: dto.measurementAccuracyRating,
        movementEaseRating: dto.movementEaseRating,
        complaintStage: dto.complaintStage as any,
        podiatryServiceType: dto.podiatryServiceType as any,
        medicalRecommendationRating: dto.medicalRecommendationRating,
        noFittingReason: dto.noFittingReason as any,
        noFittingReasonOther: dto.noFittingReasonOther,
        insoleComfortRating: dto.insoleComfortRating,
        exerciseQualityRating: dto.exerciseQualityRating,
        mobilityImprovementRating: dto.mobilityImprovementRating,
        additionalNotes: dto.additionalNotes,
        createdByUserId: userId,
      },
      include: WITH_FOLLOW_UPS,
    });
    // بالخلفية: الحفظ لا ينتظر التصنيف
    if (created.additionalNotes?.trim()) this.sentiment.kick();
    return (await this.present([created]))[0];
  }

  async findOne(id: string) {
    const survey = await this.prisma.patientSurvey.findFirst({ where: { id }, include: WITH_FOLLOW_UPS });
    if (!survey) throw new NotFoundException({ code: 'SURVEY_NOT_FOUND', message: 'الاستبيان غير موجود' });
    return (await this.present([survey]))[0];
  }

  // أسماء حقول التقييم — مصدر واحد تُبنى منه إحصائية كل سؤال، فلا يُنسى حقلٌ
  // جديد عند إضافته.
  private static readonly RATING_FIELDS = [
    'overallCompanyRating',
    'staffExplanationRating',
    'specialistCareRating',
    'waitingAreaRating',
    'waitingDurationRating',
    'measurementAccuracyRating',
    'movementEaseRating',
    'medicalRecommendationRating',
    'insoleComfortRating',
    'exerciseQualityRating',
    'mobilityImprovementRating',
  ] as const;

  // مدى تاريخ الإنشاء، مقروءاً بتوقيت العمل لا بتوقيت الخادم. اليوم عند المستخدم
  // يبدأ 00:00 بدمشق (UTC+3) وينتهي 23:59:59.999، أي 21:00 من اليوم السابق حتى
  // 20:59:59.999 بتوقيت UTC. وقراءتُه بتوقيت الخادم كانت تُسقط آخر ثلاث ساعات من
  // يومه وتضمّ ثلاثاً من اليوم الذي قبله.
  //
  // الطرفان داخلان: dateTo يمتد إلى آخر لحظة في يومه، وإلا سقط ذلك اليوم كله لأن
  // التاريخ وحده يعني منتصف ليله.
  private buildCreatedAtRange(dateFrom?: string, dateTo?: string) {
    if (!dateFrom && !dateTo) return undefined;
    const BUSINESS_UTC_OFFSET = '+03:00';
    const range: { gte?: Date; lte?: Date } = {};
    if (dateFrom) range.gte = new Date(`${dateFrom}T00:00:00.000${BUSINESS_UTC_OFFSET}`);
    if (dateTo) range.lte = new Date(`${dateTo}T23:59:59.999${BUSINESS_UTC_OFFSET}`);
    return range;
  }

  // NONE = بلا قيمة. وقيمة مجهولة تُرفض بدل أن ترجع قائمة فارغة بلا سبب ظاهر
  private filterValue(field: string, value: string, allowed: string[]): string | null {
    if (value === 'NONE') return null;
    if (allowed.includes(value)) return value;
    throw new BadRequestException({
      code: 'INVALID_FILTER', message: `${field} يجب أن يكون واحداً من: ${[...allowed, 'NONE'].join('، ')}`,
    });
  }

  async findAll(query: {
    patientId?: string;
    department?: string;
    search?: string;
    dateFrom?: string;
    dateTo?: string;
    sentiment?: string;
    overallPercentBelow?: string;
    followUpStatus?: string;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(1, query.page || 1);
    const limit = Math.min(100, Math.max(1, query.limit || 20));
    const where: any = {};
    if (query.patientId) where.patientId = query.patientId;
    if (query.department) where.department = query.department;
    const createdAtRange = this.buildCreatedAtRange(query.dateFrom, query.dateTo);
    if (createdAtRange) where.createdAt = createdAtRange;
    if (query.sentiment) {
      where.sentiment = this.filterValue('sentiment', query.sentiment, ['POSITIVE', 'NEGATIVE']);
    }
    if (query.followUpStatus) {
      where.followUpStatus = this.filterValue(
        'followUpStatus', query.followUpStatus, ['NEEDS_CONTACT', 'CUSTOMER_SERVICE', 'CONTACTED', 'REVIEWED'],
      );
    }
    if (query.overallPercentBelow) {
      const below = Number(query.overallPercentBelow);
      if (!(below > 0 && below <= 100)) {
        throw new BadRequestException({ code: 'INVALID_FILTER', message: 'overallPercentBelow يجب أن يكون بين 1 و100' });
      }
      Object.assign(where, await this.displayedPercentBelow(below));
    }

    // بحث باسم المريض أو رقمه أو هاتفه. كل كلمة في عبارة البحث يجب أن تُطابق أحد
    // الحقول (AND بين الكلمات، OR بين الحقول) — فـ«جوان مصطفى» تُطابق الاسم الأول
    // واسم العائلة معاً، ولا تتعطّل بمسافة زائدة في الاسم المخزَّن على الاستبيان.
    //
    // customerName مجمَّد وقت الإنشاء بينما اسم المريض قد يُعدَّل لاحقاً، فنبحث في
    // الاثنين حتى لا تختفي استبيانات مريض أُعيدت تسمية ملفه.
    const words = (query.search ?? '').trim().split(/\s+/).filter(Boolean);
    if (words.length) {
      where.AND = words.map((w) => ({
        OR: [
          { customerName: { contains: w, mode: 'insensitive' } },
          { patient: { firstName: { contains: w, mode: 'insensitive' } } },
          { patient: { lastName: { contains: w, mode: 'insensitive' } } },
          { patient: { patientNumber: { contains: w, mode: 'insensitive' } } },
          { patient: { phone: { contains: w } } },
          { patient: { whatsapp: { contains: w } } },
        ],
      }));
    }

    const [items, total] = await Promise.all([
      this.prisma.patientSurvey.findMany({
        where, skip: (page - 1) * limit, take: limit,
        orderBy: { createdAt: 'desc' },
        include: WITH_FOLLOW_UPS,
      }),
      this.prisma.patientSurvey.count({ where }),
    ]);
    return { items: await this.present(items), page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
  }

  // ── متابعة الاستبيانات ────────────────────────────────────────────────────
  // حالة تحتاج استبيان رضا بعد 24 ساعة من حدثها، بالأقسام الأربعة:
  //   الأطراف: التسليم · فيتافوت: تحديد «ركّب» أو «لم يركّب» · الفيزيائي: التخريج
  //   المقومات: التسليم
  // وتخرج من القائمة إذا وُجد للمريض استبيان من نفس القسم مربوط بالحالة نفسها،
  // أو أُنشئ بعد الحدث.
  static readonly SURVEY_DELAY_HOURS = 24;

  // delayHours: 24 لقائمة التقييمات وإشعار المشرفة، و0 لإشعار مندوبة المبيعات فور الحدث
  async collectDueSurveys(delayHours = SurveysService.SURVEY_DELAY_HOURS): Promise<{
    prosthetics: Array<{ refId: string; patientId: string; eventAt: Date }>;
    podiatry: Array<{
      refId: string; patientId: string; eventAt: Date;
      sessionId: string; sessionDate: Date; installStatus: 'INSTALLED' | 'NOT_INSTALLED';
    }>;
    physio: Array<{ refId: string; patientId: string; eventAt: Date }>;
    orthotics: Array<{ refId: string; patientId: string; eventAt: Date }>;
  }> {
    const cutoff = Date.now() - delayHours * 3600_000;

    const prostheticsRows = await this.prisma.$queryRawUnsafe<Array<{ refId: string; patientId: string; eventAt: Date }>>(
      `WITH last_delivered AS (
         SELECT DISTINCT ON (csh."caseId") csh."caseId", csh."changedAt" AS "deliveredAt"
         FROM clinic_prosthetics.case_stage_history csh
         WHERE csh."toStatus" = 'DELIVERED'
         ORDER BY csh."caseId", csh."changedAt" DESC
       )
       SELECT pc.id AS "refId", pc."patientId", ld."deliveredAt" AS "eventAt"
       FROM clinic_prosthetics.prosthetics_cases pc
       JOIN last_delivered ld ON ld."caseId" = pc.id
       WHERE pc.status = 'DELIVERED' AND pc."deletedAt" IS NULL`,
    ).catch(() => []);

    // فيتافوت: آخر نموذج تقرّر فيه «ركّب» أو «لم يركّب» لكل استقبال. «غير محدد» لا يُحسب.
    // النماذج القديمة قبل حقل الحالة: installedAt وحده يعني «ركّب».
    const podiatrySessions = await this.prisma.$queryRawUnsafe<Array<{
      sessionId: string; receptionId: string; patientId: string; sessionDate: Date;
      installedAt: Date | null; installStatus: 'INSTALLED' | 'NOT_INSTALLED';
    }>>(
      `SELECT DISTINCT ON (s."receptionId")
              s.id AS "sessionId", s."receptionId", r."patientId", s."sessionDate", s."installedAt",
              CASE WHEN s."installStatus" = 'INSTALLED' OR s."installedAt" IS NOT NULL
                   THEN 'INSTALLED' ELSE 'NOT_INSTALLED' END AS "installStatus"
       FROM clinic_podiatry.podiatry_sessions s
       JOIN clinic_podiatry.podiatry_receptions r ON r.id = s."receptionId"
       WHERE s."archivedAt" IS NULL
         AND (s."installStatus" IN ('INSTALLED', 'NOT_INSTALLED') OR s."installedAt" IS NOT NULL)
       ORDER BY s."receptionId", s."sessionDate" DESC`,
    ).catch(() => []);

    // تاريخ «لم يركّب» غير محفوظ بالنموذج — يُقرأ من سجل تغيّرات حالة التركيب، وإلا تاريخ النموذج
    const notInstalledIds = podiatrySessions.filter((s) => s.installStatus === 'NOT_INSTALLED').map((s) => s.sessionId);
    const decidedAt: Record<string, Date> = {};
    if (notInstalledIds.length) {
      const rows = await this.prisma.$queryRawUnsafe<Array<{ sessionId: string; at: Date }>>(
        `SELECT a."resourceId" AS "sessionId", MAX(a."createdAt") AS at
         FROM public.audit_logs a
         WHERE a.resource = 'podiatry' AND a."resourceId" = ANY($1::text[])
           AND a.action = 'PODIATRY_INSTALL_STATUS_CHANGED' AND a.metadata->>'to' = 'NOT_INSTALLED'
         GROUP BY a."resourceId"`,
        notInstalledIds,
      ).catch(() => []);
      for (const r of rows) decidedAt[r.sessionId] = r.at;
    }
    const podiatryRows = podiatrySessions.map((s) => ({
      refId: s.receptionId,
      patientId: s.patientId,
      eventAt: s.installStatus === 'INSTALLED'
        ? (s.installedAt ?? s.sessionDate)
        : (decidedAt[s.sessionId] ?? s.sessionDate),
      sessionId: s.sessionId,
      sessionDate: s.sessionDate,
      installStatus: s.installStatus,
    }));

    const physioRows = await this.prisma.$queryRawUnsafe<Array<{ refId: string; patientId: string; eventAt: Date }>>(
      `SELECT pc.id AS "refId", pc."patientId", COALESCE(pc."dischargedAt", pc."updatedAt") AS "eventAt"
       FROM clinic_physio.physio_cases pc
       WHERE pc.status::text = 'DISCHARGED' AND pc."deletedAt" IS NULL`,
    ).catch(() => []);

    const orthoticsRows = await this.prisma.$queryRawUnsafe<Array<{ refId: string; patientId: string; eventAt: Date }>>(
      `SELECT r.id AS "refId", r."patientId", COALESCE(r."deliveredAt", r."updatedAt") AS "eventAt"
       FROM clinic_orthotics.orthotics_receptions r
       WHERE r.status = 'DELIVERED' AND r."deletedAt" IS NULL`,
    ).catch(() => []);

    // الاستبيانات الموجودة لمرضى هالحالات — استعلام واحد للأقسام الأربعة
    const all = [
      ...prostheticsRows.map((r) => ({ ...r, dept: 'PROSTHETICS' })),
      ...podiatryRows.map((r) => ({ ...r, dept: 'PODIATRY' })),
      ...physioRows.map((r) => ({ ...r, dept: 'PHYSIO' })),
      ...orthoticsRows.map((r) => ({ ...r, dept: 'ORTHOTICS' })),
    ];
    const patientIds = [...new Set(all.map((r) => r.patientId))];
    const surveys = patientIds.length
      ? await this.prisma.patientSurvey.findMany({
          where: { patientId: { in: patientIds } },
          select: { department: true, caseId: true, patientId: true, createdAt: true },
        })
      : [];
    const surveyed = (dept: string, r: { refId: string; patientId: string; eventAt: Date }) =>
      surveys.some((s) =>
        (s.department as string) === dept &&
        (s.caseId === r.refId || (s.patientId === r.patientId && s.createdAt >= new Date(r.eventAt))),
      );
    const due = <T extends { refId: string; patientId: string; eventAt: Date }>(dept: string, rows: T[]) =>
      rows.filter((r) => r.eventAt && new Date(r.eventAt).getTime() <= cutoff && !surveyed(dept, r));

    return {
      prosthetics: due('PROSTHETICS', prostheticsRows),
      podiatry: due('PODIATRY', podiatryRows),
      physio: due('PHYSIO', physioRows),
      orthotics: due('ORTHOTICS', orthoticsRows),
    };
  }

  // podiatryInstallStatus: INSTALLED («ركّب») أو NOT_INSTALLED («لم يركّب») — يفلتر مصفوفة
  // فيتافوت وحدها، وغيابه يعرض الاتنين. podiatryCounts دائماً عن الكل، لعدّادات التبويبين.
  async getPendingFollowUps(podiatryInstallStatus?: string) {
    if (podiatryInstallStatus && !['INSTALLED', 'NOT_INSTALLED'].includes(podiatryInstallStatus)) {
      throw new BadRequestException({
        code: 'INVALID_INSTALL_STATUS',
        message: 'podiatryInstallStatus يجب أن يكون INSTALLED أو NOT_INSTALLED',
      });
    }
    const d = await this.collectDueSurveys();
    const podiatryCounts = {
      installed: d.podiatry.filter((r) => r.installStatus === 'INSTALLED').length,
      notInstalled: d.podiatry.filter((r) => r.installStatus === 'NOT_INSTALLED').length,
    };
    if (podiatryInstallStatus) d.podiatry = d.podiatry.filter((r) => r.installStatus === podiatryInstallStatus);
    const patientIds = [...new Set([...d.prosthetics, ...d.podiatry, ...d.physio, ...d.orthotics].map((r) => r.patientId))];
    const patients = patientIds.length
      ? await this.prisma.patient.findMany({
          where: { id: { in: patientIds } },
          select: { id: true, patientNumber: true, firstName: true, lastName: true, phone: true },
        })
      : [];
    const patientMap = Object.fromEntries(patients.map((p) => [p.id, p]));
    const daysSince = (x: Date) => Math.floor((Date.now() - new Date(x).getTime()) / 86400000);

    return {
      prosthetics: d.prosthetics.map((r) => ({
        caseId: r.refId,
        patientId: r.patientId,
        patient: patientMap[r.patientId] ?? null,
        deliveredAt: r.eventAt,
        daysSinceDelivered: daysSince(r.eventAt),
      })),
      podiatry: d.podiatry.map((r) => ({
        receptionId: r.refId,
        patientId: r.patientId,
        patient: patientMap[r.patientId] ?? null,
        sessionId: r.sessionId,
        sessionDate: r.sessionDate,
        daysSinceSession: daysSince(r.sessionDate),
        installStatus: r.installStatus,
        decidedAt: r.eventAt,
        daysSinceDecided: daysSince(r.eventAt),
      })),
      physio: d.physio.map((r) => ({
        caseId: r.refId,
        patientId: r.patientId,
        patient: patientMap[r.patientId] ?? null,
        dischargedAt: r.eventAt,
        daysSinceDischarged: daysSince(r.eventAt),
      })),
      orthotics: d.orthotics.map((r) => ({
        receptionId: r.refId,
        patientId: r.patientId,
        patient: patientMap[r.patientId] ?? null,
        deliveredAt: r.eventAt,
        daysSinceDelivered: daysSince(r.eventAt),
      })),
      podiatryCounts,
    };
  }

  // عدد الاستبيانات لكل قسم + نسبة رضى عامة محسوبة من تجميع overallCompanyRating لكل الاستبيانات
  // (مش من استبيان واحد لحاله) — overallCompanyRating من 1 إلى 5، النسبة = المعدل ÷ 5 × 100
  async getStats(query?: { department?: string; dateFrom?: string; dateTo?: string }) {
    // نفس فلاتر القائمة تماماً، فالأرقام تطابق ما يراه المستخدم أمامه
    const where: any = {};
    if (query?.department) where.department = query.department;
    const createdAtRange = this.buildCreatedAtRange(query?.dateFrom, query?.dateTo);
    if (createdAtRange) where.createdAt = createdAtRange;

    // _count على حقلٍ بعينه يعدّ غير الفارغ منه وحده، فسؤالٌ لم يُجَب عليه لا
    // يجرّ متوسطه إلى الأسفل ولا يُحسب ضمن عدد المجيبين.
    const perQuestionSelect = Object.fromEntries(
      SurveysService.RATING_FIELDS.map((f) => [f, true]),
    ) as Record<string, true>;

    const [byDept, agg, perQuestion] = await Promise.all([
      this.prisma.patientSurvey.groupBy({ by: ['department'], where, _count: { id: true } }),
      this.prisma.patientSurvey.aggregate({
        where,
        _avg: { overallCompanyRating: true },
        _count: { id: true },
      }),
      this.prisma.patientSurvey.aggregate({
        where,
        _avg: perQuestionSelect as any,
        _count: perQuestionSelect as any,
      }),
    ]);

    const byQuestion: Record<string, {
      count: number; averageRating: number; satisfactionPercent: number;
    }> = {};
    for (const field of SurveysService.RATING_FIELDS) {
      const count = (perQuestion._count as any)?.[field] ?? 0;
      if (!count) continue; // سؤال لم يُجَب عليه أحد يُحذف بدل أن يظهر بأصفار
      const average = (perQuestion._avg as any)?.[field] ?? 0;
      byQuestion[field] = {
        count,
        averageRating: Math.round(average * 100) / 100,
        satisfactionPercent: Math.round((average / 5) * 1000) / 10,
      };
    }

    const byDepartment = { prosthetics: 0, podiatry: 0, physio: 0, orthotics: 0 };
    for (const r of byDept) {
      if (r.department === 'PROSTHETICS') byDepartment.prosthetics = r._count.id;
      else if (r.department === 'PODIATRY') byDepartment.podiatry = r._count.id;
      else if (r.department === 'PHYSIO') byDepartment.physio = r._count.id;
      else if ((r.department as string) === 'ORTHOTICS') byDepartment.orthotics = r._count.id;
    }

    const avgRating = agg._avg.overallCompanyRating ?? 0;
    const satisfactionPercent = Math.round((avgRating / 5) * 1000) / 10;

    // نسبة رضى فيتافوت المُرجَّحة — متوسط podiatryWeightedScore لكل استبيانات الفيتافوت
    // يلي فيها insoleComfortRating (نفس حساب computePodiatryWeightedScore، إجمالاً فقط)
    const podiatrySurveys = await this.prisma.patientSurvey.findMany({
      where: { ...where, department: 'PODIATRY', insoleComfortRating: { not: null } },
      select: {
        department: true, insoleComfortRating: true, staffExplanationRating: true,
        specialistCareRating: true, waitingAreaRating: true, waitingDurationRating: true,
        overallCompanyRating: true, medicalRecommendationRating: true,
      },
    });
    const podiatryScores = podiatrySurveys
      .map((s) => this.computePodiatryWeightedScore(s)?.percent)
      .filter((v): v is number => v != null);
    const podiatryWeightedSatisfactionPercent = podiatryScores.length
      ? Math.round((podiatryScores.reduce((sum, v) => sum + v, 0) / podiatryScores.length) * 10) / 10
      : null;

    return {
      total: agg._count.id,
      byDepartment,
      averageRating: avgRating ? Math.round(avgRating * 10) / 10 : 0,
      satisfactionPercent,
      podiatryWeightedSatisfactionPercent,
      byQuestion,
    };
  }
}
