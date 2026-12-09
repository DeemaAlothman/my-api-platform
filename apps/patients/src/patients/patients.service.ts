import { Injectable, Logger, NotFoundException, BadRequestException, ConflictException } from '@nestjs/common';
import type { Response } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import { CreatePatientDto } from './dto/create-patient.dto';
import { UpdatePatientDto } from './dto/update-patient.dto';
import { ListPatientsQueryDto } from './dto/list-patients.query.dto';
import { CreateConsentDto } from './dto/create-consent.dto';
import { CreateLinkDto } from './dto/create-link.dto';
import { sendExcel } from '../common/utils/excel.util';

const INTERNAL_TOKEN = process.env.INTERNAL_SERVICE_TOKEN || '';
const PHYSIO_URL = process.env.PHYSIO_SERVICE_URL || 'http://clinical-physio:4012';
const PROSTHETICS_URL = process.env.PROSTHETICS_SERVICE_URL || 'http://clinical-prosthetics:4011';
const APPOINTMENTS_URL = process.env.APPOINTMENTS_SERVICE_URL || 'http://appointments:4013';

/**
 * توحيدُ الاسم قبل المقارنة — تُكتَب الهمزاتُ والتاءُ المربوطةُ والألفُ المقصورةُ
 * بصورٍ شتّى لنفس الاسم، فمقارنةٌ حرفيةٌ تُمرِّر «أحمد» و«احمد» كشخصين.
 *
 * والتوحيدُ للمقارنة وحدَها: الاسمُ يُخزَّن ويُعرَض كما كتبه صاحبُه، ولا يُعدَّل.
 *
 * `$ALIAS$` يُستبدَل بتعبير العمود عند الاستعمال.
 */
const NORMALIZED_NAME_SQL = `
  TRIM(REGEXP_REPLACE(
    REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(
      REGEXP_REPLACE(LOWER($ALIAS$), '[أإآٱ]', 'ا', 'g'),
    'ة', 'ه'), 'ى', 'ي'), 'ؤ', 'و'), 'ئ', 'ي'), 'ـ', ''),
    '\\s+', ' ', 'g'))`;

/**
 * توحيدُ الهاتف: تُنزَع كلُّ علامةٍ غيرِ رقمية، ثم تُؤخذ آخرُ تسعِ خاناتٍ —
 * فيَستوي `0912345678` و`+963912345678` و`00963 912 345 678`.
 *
 * وتسعُ خاناتٍ هي ما يَبقى بعد رمز الدولة والصفر في الأرقام السورية، جوّالاً
 * كان أو أرضياً.
 */
const NORMALIZED_PHONE_SQL = `RIGHT(REGEXP_REPLACE(COALESCE($ALIAS$, ''), '[^0-9]', '', 'g'), 9)`;

const sqlFor = (template: string, alias: string) => template.split('$ALIAS$').join(alias);

/** نافذةُ منعِ الحفظ المكرَّر — دقيقةٌ واحدة. */
const DUPLICATE_WINDOW_MS = 60_000;

@Injectable()
export class PatientsService {
  // استعلاما التشابه مغلَّفان بـ`catch` يُرجِع فارغاً — وفارغٌ يُقرَأ «لا شبيه»
  // لا «تعذَّر السؤال». فكلُّ فشلٍ يُكتَب هنا بنصِّه، وإلا عَمِل المنعُ على لا شيء
  // ولم يَشكُ أحد.
  private readonly logger = new Logger(PatientsService.name);

  constructor(private prisma: PrismaService) {}

  /** نفسُ التوحيد المطبَّق في SQL، لتوليد قيمةِ المقارنة من المُدخَل. */
  private static normalizeName(firstName?: string, lastName?: string): string {
    return `${firstName ?? ''} ${lastName ?? ''}`
      .toLowerCase()
      .replace(/[أإآٱ]/g, 'ا')
      .replace(/ة/g, 'ه')
      .replace(/ى/g, 'ي')
      .replace(/ؤ/g, 'و')
      .replace(/ئ/g, 'ي')
      .replace(/ـ/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private static normalizePhone(phone?: string): string {
    return (phone ?? '').replace(/[^0-9]/g, '').slice(-9);
  }

  // إشعار خدمات العلاج الفيزيائي والأطراف الصناعية بحذف المريض لحذف حالاتهم المرتبطة (حذف ناعم)
  private async cascadeDeleteRelatedCases(patientId: string): Promise<void> {
    const calls = [
      { url: `${PHYSIO_URL}/api/v1/physio/cases/internal/by-patient/${patientId}` },
      { url: `${PROSTHETICS_URL}/api/v1/prosthetics/cases/internal/by-patient/${patientId}` },
    ];
    await Promise.all(calls.map(({ url }) =>
      fetch(url, { method: 'DELETE', headers: { 'x-internal-token': INTERNAL_TOKEN } }).catch(() => {}),
    ));
  }

  private async generatePatientNumber(): Promise<string> {
    const year = new Date().getFullYear();
    const last = await this.prisma.patient.findFirst({
      where: { patientNumber: { startsWith: `P-${year}-` } },
      orderBy: { patientNumber: 'desc' },
    });
    const seq = last
      ? parseInt(last.patientNumber.split('-')[2], 10) + 1
      : 1;
    return `P-${year}-${String(seq).padStart(4, '0')}`;
  }

  /**
   * حمايةٌ من الحفظ مرتين: نقرةٌ مزدوجةٌ أو شبكةٌ بطيئةٌ تُرسِل الطلبَ نفسَه مرّتين،
   * فيُنشَأ مريضان بنفس الاسم والهاتف لا يُفرَّق بينهما إلا بالرقم.
   *
   * والشرطُ ضيِّقٌ عمداً — **نفسُ المستخدِم، ونفسُ الاسم الكامل، ونفسُ الهاتف،
   * خلال دقيقة**. فتوأمان أو أخَوان على هاتف الأهل يَختلفان في الاسم، ومريضان
   * بنفس الاسم تماماً يُسجَّلان على مهلٍ أطولَ من دقيقة.
   *
   * ولو وقع المنعُ خطأً فلا شيءَ يُفقَد: الطلبُ يُرَدُّ بمعرِّف المريض الذي
   * أُنشئ قبل لحظة، فتَفتحه الواجهةُ بدل أن تُنشئ ثانياً.
   */
  private async assertNotJustCreated(dto: CreatePatientDto, userId: string) {
    const normName = PatientsService.normalizeName(dto.firstName, dto.lastName);
    const normPhone = PatientsService.normalizePhone(dto.phone);
    if (!normName) return;

    const rows = (await this.prisma.$queryRawUnsafe<Array<{ id: string; patientNumber: string }>>(
      `SELECT p.id, p."patientNumber"
       FROM clinic_patients.patients p
       WHERE p."deletedAt" IS NULL
         AND p."createdBy" = $1
         AND p."createdAt" >= $2
         AND ${sqlFor(NORMALIZED_NAME_SQL, `p."firstName" || ' ' || p."lastName"`)} = $3
         AND ${sqlFor(NORMALIZED_PHONE_SQL, 'p.phone')} = $4
       ORDER BY p."createdAt" DESC
       LIMIT 1`,
      userId, new Date(Date.now() - DUPLICATE_WINDOW_MS), normName, normPhone,
    ).catch((e) => {
      this.logger.error(`فحص التكرار خلال دقيقة فشل — المنع لم يُطبَّق: ${e?.message ?? e}`);
      return [];
    })) as Array<{ id: string; patientNumber: string }>;

    if (rows[0]) {
      throw new ConflictException({
        code: 'DUPLICATE_PATIENT',
        message: 'تم إنشاء هذا المريض قبل قليل',
        patientId: rows[0].id,
        patientNumber: rows[0].patientNumber,
      });
    }
  }

  async create(dto: CreatePatientDto, userId: string) {
    if (dto.idNumber) {
      const existing = await this.prisma.patient.findFirst({
        where: { idNumber: dto.idNumber, deletedAt: null },
      });
      if (existing) {
        throw new ConflictException('مريض بهذا رقم الهوية موجود مسبقاً');
      }
    }

    await this.assertNotJustCreated(dto, userId);

    if (dto.cityId) {
      const city = await this.prisma.city.findUnique({ where: { id: dto.cityId } });
      if (!city) throw new BadRequestException('المدينة غير موجودة');
    }

    const patientNumber = await this.generatePatientNumber();
    const bmi = dto.heightCm && dto.weightKg
      ? Math.round((dto.weightKg / Math.pow(dto.heightCm / 100, 2)) * 10) / 10
      : null;

    const { consentDecision, consentSignedByPatient, consentSignatureBase64, consentSignedAt, ...patientData } = dto;

    const patient = await this.prisma.patient.create({
      data: {
        ...patientData,
        patientNumber,
        bmi,
        dateOfBirth: new Date(dto.dateOfBirth),
        createdBy: userId,
        ...(consentDecision && {
          consents: {
            create: {
              type: 'DOCUMENTATION',
              decision: consentDecision,
              signedByPatient: consentSignedByPatient ?? `${dto.firstName} ${dto.lastName}`,
              signatureBase64: consentSignatureBase64,
              signedAt: consentSignedAt ? new Date(consentSignedAt) : new Date(),
            },
          },
        }),
      },
      include: { city: true, consents: true },
    });

    // ربط تلقائي للمواعيد المفتوحة بنفس اسم المريض (fire-and-forget)
    fetch(`${APPOINTMENTS_URL}/api/v1/appointments/internal/link-by-name`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-internal-token': INTERNAL_TOKEN },
      body: JSON.stringify({ patientId: patient.id, firstName: dto.firstName, lastName: dto.lastName }),
    }).catch(() => {});

    return patient;
  }

  private async getPatientIdsByCaseType(caseType: string): Promise<string[]> {
    if (caseType === 'physio') {
      const r = await this.prisma.$queryRaw<{ patientId: string }[]>`
        SELECT DISTINCT "patientId" FROM clinic_physio.physio_cases
        WHERE "deletedAt" IS NULL AND "caseType" = 'PHYSIO'::"clinic_physio"."CaseType"
      `;
      return r.map(x => x.patientId);
    }
    if (caseType === 'doctor_exam') {
      const r = await this.prisma.$queryRaw<{ patientId: string }[]>`
        SELECT DISTINCT "patientId" FROM clinic_physio.physio_cases
        WHERE "deletedAt" IS NULL
          AND ("caseType" = 'DOCTOR_EXAM'::"clinic_physio"."CaseType"
            OR ("caseType" IS NULL AND "caseNumber" LIKE 'DE-%'))
      `;
      return r.map(x => x.patientId);
    }
    if (caseType === 'prosthetics') {
      const r = await this.prisma.$queryRaw<{ patientId: string }[]>`
        SELECT DISTINCT "patientId" FROM clinic_prosthetics.prosthetics_cases WHERE "deletedAt" IS NULL
      `;
      return r.map(x => x.patientId);
    }
    if (caseType === 'podiatry') {
      const r = await this.prisma.$queryRaw<{ patientId: string }[]>`
        SELECT DISTINCT "patientId" FROM clinic_podiatry.podiatry_receptions
      `;
      return r.map(x => x.patientId);
    }
    throw new BadRequestException(`Unknown caseType: ${caseType}`);
  }

  private async getPatientIdsByDepartment(department: string): Promise<string[]> {
    const rows: { patientId: string }[] = [];

    if (department === 'physio') {
      const r = await this.prisma.$queryRaw<{ patientId: string }[]>`
        SELECT DISTINCT "patientId" FROM clinic_physio.physio_cases WHERE "deletedAt" IS NULL
      `;
      rows.push(...r);
    } else if (department === 'prosthetics') {
      const [r1, r2] = await Promise.all([
        this.prisma.$queryRaw<{ patientId: string }[]>`
          SELECT DISTINCT "patientId" FROM clinic_prosthetics.prosthetics_cases WHERE "deletedAt" IS NULL
        `,
        this.prisma.$queryRaw<{ patientId: string }[]>`
          SELECT DISTINCT "patientId" FROM clinic_podiatry.podiatry_receptions
        `,
      ]);
      rows.push(...r1, ...r2);
    }

    return [...new Set(rows.map(r => r.patientId))];
  }

  async findAll(query: ListPatientsQueryDto) {
    const page = Math.max(1, query.page || 1);
    const limit = Math.min(100, Math.max(1, query.limit || 20));
    const skip = (page - 1) * limit;

    const where: any = { deletedAt: null };

    if (query.search) {
      const parts = query.search.trim().split(/\s+/);
      if (parts.length > 1) {
        where.AND = parts.map((part: string) => ({
          OR: [
            { firstName: { contains: part, mode: 'insensitive' } },
            { lastName: { contains: part, mode: 'insensitive' } },
          ],
        }));
      } else {
        where.OR = [
          { firstName: { contains: query.search, mode: 'insensitive' } },
          { lastName: { contains: query.search, mode: 'insensitive' } },
          { phone: { contains: query.search } },
          { patientNumber: { contains: query.search, mode: 'insensitive' } },
          { idNumber: { contains: query.search } },
        ];
      }
    }
    if (query.cityId) where.cityId = query.cityId;
    if (query.gender) where.gender = query.gender;
    if (query.educationLevel) where.educationLevel = query.educationLevel;
    if (query.referralSource) where.referralSource = query.referralSource;
    if (query.governorate) where.city = { governorate: query.governorate };
    if (query.documentConsent) where.documentConsent = query.documentConsent;
    if (query.isCompanyPatient !== undefined) where.isCompanyPatient = query.isCompanyPatient;
    if (query.consentDecision) {
      where.consents = query.consentDecision === 'NONE'
        ? { none: {} }
        : { some: { decision: query.consentDecision } };
    }
    let filteredIds: string[] | null = null;
    if (query.department) {
      filteredIds = await this.getPatientIdsByDepartment(query.department);
    }
    if (query.caseType) {
      const ids = await this.getPatientIdsByCaseType(query.caseType);
      filteredIds = filteredIds !== null
        ? filteredIds.filter(id => ids.includes(id))
        : ids;
    }
    if (filteredIds !== null) {
      where.id = { in: filteredIds };
    }

    const [items, total] = await Promise.all([
      this.prisma.patient.findMany({
        where,
        include: { city: true },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.patient.count({ where }),
    ]);

    return { items, page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
  }

  // تصدير قائمة المرضى إلى Excel — كل المرضى إذا لم يُحدَّد مدى تاريخ، أو ضمن مدى تاريخ إنشاء (from/to) عند تحديده
  async exportXlsx(range: { from?: string; to?: string }, res: Response) {
    const where: any = { deletedAt: null };
    if (range.from || range.to) {
      where.createdAt = {};
      if (range.from) where.createdAt.gte = new Date(range.from);
      if (range.to) where.createdAt.lte = new Date(`${range.to}T23:59:59.999Z`);
    }

    const patients = await this.prisma.patient.findMany({
      where,
      include: { city: true },
      orderBy: { createdAt: 'desc' },
    });

    const calcAge = (dob: Date): number => {
      const now = new Date();
      let age = now.getFullYear() - dob.getFullYear();
      const beforeBirthdayThisYear =
        now.getMonth() < dob.getMonth() ||
        (now.getMonth() === dob.getMonth() && now.getDate() < dob.getDate());
      if (beforeBirthdayThisYear) age--;
      return age;
    };

    const rows = patients.map((p) => [
      p.patientNumber,
      `${p.firstName} ${p.lastName}`,
      p.gender === 'MALE' ? 'ذكر' : 'أنثى',
      calcAge(p.dateOfBirth),
      p.phone,
      p.city?.nameAr ?? '',
      p.createdAt,
    ]);

    await sendExcel(
      res,
      'المرضى',
      ['رقم المريض', 'الاسم', 'الجنس', 'العمر', 'الهاتف', 'المدينة', 'تاريخ الإنشاء'],
      rows,
    );
  }

  async findOne(id: string) {
    const patient = await this.prisma.patient.findFirst({
      where: { id, deletedAt: null },
      include: {
        city: true,
        documents: { orderBy: { uploadedAt: 'desc' } },
        consents: { orderBy: { createdAt: 'desc' } },
        notes: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!patient) throw new NotFoundException('المريض غير موجود');
    return patient;
  }

  async update(id: string, dto: UpdatePatientDto) {
    const patient = await this.prisma.patient.findFirst({ where: { id, deletedAt: null } });
    if (!patient) throw new NotFoundException('المريض غير موجود');

    if (dto.idNumber && dto.idNumber !== patient.idNumber) {
      const dup = await this.prisma.patient.findFirst({
        where: { idNumber: dto.idNumber, deletedAt: null, id: { not: id } },
      });
      if (dup) throw new ConflictException('رقم الهوية مستخدم من مريض آخر');
    }

    const bmi = (dto.heightCm || patient.heightCm) && (dto.weightKg || patient.weightKg)
      ? Math.round(((dto.weightKg || patient.weightKg)! / Math.pow(((dto.heightCm || patient.heightCm)! / 100), 2)) * 10) / 10
      : patient.bmi;

    const { cityId, ...rest } = dto;

    return this.prisma.patient.update({
      where: { id },
      data: {
        ...rest,
        bmi,
        ...(cityId ? { city: { connect: { id: cityId } } } : {}),
        ...(dto.dateOfBirth ? { dateOfBirth: new Date(dto.dateOfBirth) } : {}),
      },
      include: { city: true },
    });
  }

  async remove(id: string) {
    const patient = await this.prisma.patient.findFirst({ where: { id, deletedAt: null } });
    if (!patient) throw new NotFoundException('المريض غير موجود');
    await this.prisma.patient.update({ where: { id }, data: { deletedAt: new Date() } });
    await this.cascadeDeleteRelatedCases(id);
    return { message: 'تم حذف المريض بنجاح' };
  }

  async existsInternal(id: string): Promise<{ exists: boolean }> {
    const patient = await this.prisma.patient.findFirst({
      where: { id, deletedAt: null },
      select: { id: true },
    });
    return { exists: !!patient };
  }

  // نقطة داخلية (خدمة-لخدمة): جلب أسماء عدّة مرضى بالجملة عبر معرّفاتهم.
  // تُستخدم من خدمتَي الفيزياء/الأطراف لعرض اسم المريض في القوائم.
  async findByIdsInternal(ids: string[]) {
    const uniqueIds = [...new Set((ids ?? []).filter(Boolean))];
    if (uniqueIds.length === 0) return [];
    return this.prisma.patient.findMany({
      where: { id: { in: uniqueIds }, deletedAt: null },
      select: {
        id: true,
        patientNumber: true,
        firstName: true,
        lastName: true,
        phone: true,
        idNumber: true,
      },
    });
  }

  // نقطة داخلية (خدمة-لخدمة): بحث نصي عن مرضى (اسم/هاتف/رقم مريض) — لدعم بحث عبر خدمات تانية (patient-app)
  async searchInternal(q: string) {
    const search = (q ?? '').trim();
    if (!search) return [];
    const parts = search.split(/\s+/);
    const where: any = { deletedAt: null };
    if (parts.length > 1) {
      where.AND = parts.map((part: string) => ({
        OR: [
          { firstName: { contains: part, mode: 'insensitive' } },
          { lastName: { contains: part, mode: 'insensitive' } },
        ],
      }));
    } else {
      where.OR = [
        { firstName: { contains: search, mode: 'insensitive' } },
        { lastName: { contains: search, mode: 'insensitive' } },
        { phone: { contains: search } },
        { patientNumber: { contains: search, mode: 'insensitive' } },
        { idNumber: { contains: search } },
      ];
    }
    return this.prisma.patient.findMany({
      where,
      take: 100,
      select: { id: true, patientNumber: true, firstName: true, lastName: true, phone: true, idNumber: true },
    });
  }

  // نقطة داخلية (خدمة-لخدمة): البحث عن مريض برقم الهاتف — تُستخدم لتسجيل حساب تطبيق المريض
  async findByPhoneInternal(phone: string) {
    if (!phone) return [];
    return this.prisma.patient.findMany({
      where: { phone, deletedAt: null },
      select: {
        id: true,
        patientNumber: true,
        firstName: true,
        lastName: true,
        phone: true,
        gender: true,
      },
      take: 5,
    });
  }

  /**
   * فحصُ المريض المشابه قبل الحفظ — **تنبيهٌ لا مَنع**.
   *
   * فقد يَتشابه اسمان حقّاً، وقد يَشترك إخوةٌ في هاتف الأهل. والقرارُ لمن
   * يُسجِّل: يَفتح الموجودَ أو يُنشئ جديداً. ولذلك لا يُرَدُّ خطأٌ هنا أبداً.
   *
   * والمطابقةُ بعد توحيدِ الهمزات والتاء المربوطة والمسافات، وبعد نزعِ رمزِ
   * الدولة والصفر من الهاتف.
   *
   * ويَبقى حقلُ `patient` في الردِّ كما كان — فواجهةٌ تَقرأه اليوم تبقى عاملة.
   */
  async checkDuplicate(params: {
    idNumber?: string;
    firstName?: string;
    lastName?: string;
    phone?: string;
  }) {
    const byId = params.idNumber
      ? await this.prisma.patient.findFirst({
          where: { idNumber: params.idNumber, deletedAt: null },
          select: {
            id: true, patientNumber: true, firstName: true, lastName: true,
            phone: true, dateOfBirth: true,
          },
        })
      : null;

    const normName = PatientsService.normalizeName(params.firstName, params.lastName);
    const normPhone = PatientsService.normalizePhone(params.phone);

    // الاسمُ يُطابَق كاملاً لا جزءاً: اسمٌ أولُ وحدَه يُخرِج عشراتٍ لا تُفيد
    const wantName = !!(params.firstName && params.lastName && normName);
    const wantPhone = normPhone.length >= 6;

    let matches: any[] = [];
    if (wantName || wantPhone) {
      const conds: string[] = [];
      const args: any[] = [];
      if (wantName) {
        args.push(normName);
        conds.push(`${sqlFor(NORMALIZED_NAME_SQL, `p."firstName" || ' ' || p."lastName"`)} = $${args.length}`);
      }
      if (wantPhone) {
        args.push(normPhone);
        conds.push(`${sqlFor(NORMALIZED_PHONE_SQL, 'p.phone')} = $${args.length}`);
      }

      matches = (await this.prisma.$queryRawUnsafe(
        `SELECT p.id, p."patientNumber",
                TRIM(p."firstName" || ' ' || p."lastName") AS "fullName",
                p.phone, p."dateOfBirth",
                ${wantName ? `(${sqlFor(NORMALIZED_NAME_SQL, `p."firstName" || ' ' || p."lastName"`)} = $1)` : 'false'} AS "nameMatch",
                ${wantPhone ? `(${sqlFor(NORMALIZED_PHONE_SQL, 'p.phone')} = $${args.length})` : 'false'} AS "phoneMatch"
         FROM clinic_patients.patients p
         WHERE p."deletedAt" IS NULL AND (${conds.join(' OR ')})
         ORDER BY p."createdAt" DESC
         LIMIT 20`,
        ...args,
      ).catch((e) => {
        this.logger.error(`فحص المريض المشابه فشل — رُدَّت نتيجةٌ فارغة: ${e?.message ?? e}`);
        return [];
      })) as any[];
    }

    // المطابَقُ برقم الهوية يُقدَّم ولا يُكرَّر
    if (byId && !matches.some((m) => m.id === byId.id)) {
      matches.unshift({
        id: byId.id,
        patientNumber: byId.patientNumber,
        fullName: `${byId.firstName} ${byId.lastName}`.trim(),
        phone: byId.phone,
        dateOfBirth: byId.dateOfBirth,
        nameMatch: false,
        phoneMatch: false,
        idMatch: true,
      });
    }

    return {
      exists: matches.length > 0 || !!byId,
      matches,
      // الشكلُ القديم، يبقى لمن يقرؤه
      patient: byId
        ? { id: byId.id, patientNumber: byId.patientNumber, firstName: byId.firstName, lastName: byId.lastName }
        : null,
    };
  }

  // ── Documents ─────────────────────────────────────────────────────

  async addDocument(patientId: string, file: Express.Multer.File, type: string, userId: string) {
    if (!file) throw new BadRequestException('لم يتم رفع أي ملف');
    const patient = await this.prisma.patient.findFirst({ where: { id: patientId, deletedAt: null } });
    if (!patient) throw new NotFoundException('المريض غير موجود');

    return this.prisma.patientDocument.create({
      data: {
        patientId,
        type: type as any,
        fileName: file.originalname,
        filePath: (file as any).path, // المسار الفعلي على القرص من diskStorage
        fileSize: file.size,
        mimeType: file.mimetype,
        uploadedBy: userId,
      },
    });
  }

  async getDocumentForDownload(patientId: string, docId: string) {
    const doc = await this.prisma.patientDocument.findFirst({
      where: { id: docId, patientId },
    });
    if (!doc) throw new NotFoundException('الوثيقة غير موجودة');
    return doc;
  }

  async getDocuments(patientId: string) {
    const patient = await this.prisma.patient.findFirst({ where: { id: patientId, deletedAt: null } });
    if (!patient) throw new NotFoundException('المريض غير موجود');
    return this.prisma.patientDocument.findMany({
      where: { patientId },
      orderBy: { uploadedAt: 'desc' },
    });
  }

  async deleteDocument(patientId: string, docId: string) {
    const doc = await this.prisma.patientDocument.findFirst({ where: { id: docId, patientId } });
    if (!doc) throw new NotFoundException('الوثيقة غير موجودة');
    await this.prisma.patientDocument.delete({ where: { id: docId } });
    return { message: 'تم حذف الوثيقة' };
  }

  // ── Links ─────────────────────────────────────────────────────────
  // نفس مبدأ المستندات، بدون رفع ملف — رابط خارجي فقط (title + url)

  async addLink(patientId: string, dto: CreateLinkDto, userId: string) {
    const patient = await this.prisma.patient.findFirst({ where: { id: patientId, deletedAt: null } });
    if (!patient) throw new NotFoundException('المريض غير موجود');

    return this.prisma.patientLink.create({
      data: {
        patientId,
        title: dto.title,
        url: dto.url,
        addedBy: userId,
      },
    });
  }

  async getLinks(patientId: string) {
    const patient = await this.prisma.patient.findFirst({ where: { id: patientId, deletedAt: null } });
    if (!patient) throw new NotFoundException('المريض غير موجود');
    return this.prisma.patientLink.findMany({
      where: { patientId },
      orderBy: { addedAt: 'desc' },
    });
  }

  async deleteLink(patientId: string, linkId: string) {
    const link = await this.prisma.patientLink.findFirst({ where: { id: linkId, patientId } });
    if (!link) throw new NotFoundException('الرابط غير موجود');
    await this.prisma.patientLink.delete({ where: { id: linkId } });
    return { message: 'تم حذف الرابط' };
  }

  // ── Consents ──────────────────────────────────────────────────────

  async addConsent(patientId: string, dto: CreateConsentDto, userId: string, ip: string) {
    const patient = await this.prisma.patient.findFirst({ where: { id: patientId, deletedAt: null } });
    if (!patient) throw new NotFoundException('المريض غير موجود');

    return this.prisma.consent.create({
      data: {
        patientId,
        type: dto.type as any,
        decision: dto.decision as any,
        signedByPatient: dto.signedByPatient,
        signatureBase64: dto.signatureBase64,
        witnessUserId: dto.witnessUserId || userId,
        ipAddress: ip,
        signedAt: new Date(),
      },
    });
  }

  async getConsents(patientId: string) {
    const patient = await this.prisma.patient.findFirst({ where: { id: patientId, deletedAt: null } });
    if (!patient) throw new NotFoundException('المريض غير موجود');
    return this.prisma.consent.findMany({
      where: { patientId },
      orderBy: { createdAt: 'desc' },
    });
  }

  // ── Notes ─────────────────────────────────────────────────────────

  async addNote(patientId: string, body: string, userId: string) {
    const patient = await this.prisma.patient.findFirst({ where: { id: patientId, deletedAt: null } });
    if (!patient) throw new NotFoundException('المريض غير موجود');
    return this.prisma.patientNote.create({ data: { patientId, body, authorId: userId } });
  }

  async getNotes(patientId: string) {
    const patient = await this.prisma.patient.findFirst({ where: { id: patientId, deletedAt: null } });
    if (!patient) throw new NotFoundException('المريض غير موجود');
    return this.prisma.patientNote.findMany({
      where: { patientId },
      orderBy: { createdAt: 'desc' },
    });
  }
}
