import {
  IsString, IsNotEmpty, IsOptional, IsBoolean, IsEnum, IsDateString,
  IsInt, Min, Max, IsNumber, IsArray, Matches,
} from 'class-validator';
import { Type, Transform } from 'class-transformer';

const toArray = ({ value }: { value: unknown }) =>
  Array.isArray(value) ? value : value !== undefined && value !== null ? [value] : value;

export enum AmputationTypeEnum  { UPPER = 'UPPER', LOWER = 'LOWER' }
export enum AmputationSideEnum  { RIGHT = 'RIGHT', LEFT = 'LEFT', BILATERAL = 'BILATERAL' }
export enum AmputationCauseEnum {
  WAR_INJURY = 'WAR_INJURY',
  TRAFFIC_ACCIDENT = 'TRAFFIC_ACCIDENT',
  DIABETES = 'DIABETES',
  VASCULAR_DISEASE = 'VASCULAR_DISEASE',
  CONGENITAL = 'CONGENITAL',
  INFECTION = 'INFECTION',
  TUMOR = 'TUMOR',
  WORK_INJURY = 'WORK_INJURY',
  OTHER = 'OTHER',
}
export enum AmputationLevelEnum { PH='PH', WD='WD', TR='TR', ED='ED', TH='TH', SD='SD', PF='PF', CHOPART='CHOPART', TT='TT', KD='KD', TF='TF', HD='HD' }
// APPROVED و GAIT_TRAINING مهجورتان: لا تعيّنهما الواجهة ولا ينقل إليهما STATUS_ORDER،
// وعدد الحالات الحيّة بهما صفر. أُسقطتا من قيم التحقق فلا يَقبلهما تغيير المرحلة بعد الآن،
// وتبقيان في enum قاعدة البيانات خاملتين (حالتان محذوفتان ما زالتا تحملان GAIT_TRAINING).
export enum CaseStatusEnum      { INTAKE='INTAKE', ASSESSMENT='ASSESSMENT', COMMITTEE_REVIEW='COMMITTEE_REVIEW', FITTING='FITTING', SOCKET_TRIAL='SOCKET_TRIAL', FINAL_REVIEW='FINAL_REVIEW', DELIVERED='DELIVERED', FOLLOW_UP='FOLLOW_UP', CANCELLED='CANCELLED' }
export enum ProsthesisTypeEnum  { BIONIC='BIONIC', MYOBOCK='MYOBOCK', MECHANIC='MECHANIC', COSMETIC_COVER='COSMETIC_COVER', OTHER='OTHER' }

// إعادة فتح حالة مسلَّمة — السبب إجباري ليبقى القرار موثَّقاً
export class ReopenCaseDto {
  @IsString() @IsNotEmpty()
  reason: string;
}

// إعادة القفل — force يتجاوز وجود حقول ناقصة، ويلزمه سبب
export class RelockCaseDto {
  @IsOptional() @IsBoolean()
  force?: boolean;

  @IsOptional() @IsString()
  reason?: string;
}

export class CreateCaseDto {
  @IsString()
  patientId: string;

  @IsOptional() @IsDateString()
  amputationDate?: string;

  @IsOptional() @IsEnum(AmputationCauseEnum)
  amputationCause?: string;

  // يُعبّى فقط إذا amputationCause = OTHER
  @IsOptional() @IsString()
  amputationCauseOtherDetail?: string;

  @IsOptional() @IsInt() @Min(1) @Max(4) @Type(() => Number)
  amputationCount?: number;

  // مصفوفة — يمكن إرسال UPPER وLOWER سوا لنفس الحالة
  @IsOptional() @Transform(toArray) @IsArray() @IsEnum(AmputationTypeEnum, { each: true })
  amputationType?: string[];

  @IsOptional() @IsEnum(AmputationSideEnum)
  amputationSide?: string;

  @IsOptional() @Transform(toArray) @IsArray() @IsEnum(AmputationLevelEnum, { each: true })
  amputationLevel?: string[];

  // الجانب الأكثر تأثراً والذي يجري رصده وعلاجه — فقط عند amputationSide = BILATERAL (RIGHT أو LEFT)
  @IsOptional() @IsEnum(AmputationSideEnum)
  moreAffectedSide?: string;

  @IsOptional() @IsBoolean()
  hasPreviousProsthesis?: boolean;

  @IsOptional() @IsString()
  previousProsthesisDetails?: string;

  @IsOptional() @IsString()
  previousProsthesisWhen?: string;

  @IsOptional() @IsString()
  previousProsthesisWhere?: string;

  @IsOptional() @IsString()
  previousProsthesisType?: string;

  @IsOptional() @IsBoolean()
  hasRevisionSurgery?: boolean;

  @IsOptional() @IsString()
  revisionDetails?: string;

  @IsOptional() @IsBoolean()
  hasPhysicalTherapy?: boolean;

  @IsOptional() @IsString()
  physicalTherapyDetails?: string;

  @IsOptional() @IsBoolean()
  hasChronicDiseases?: boolean;

  @IsOptional() @IsString()
  chronicDiseases?: string;

  // القصة السريرية (نص حر)
  @IsOptional() @IsString()
  clinicalHistory?: string;

  // من استمارة التقييم السريري — سؤال واحد للحالة، لا يتكرر حسب الطرف
  @IsOptional() @IsBoolean()
  currentlyUsingProsthesis?: boolean;

  @IsOptional() @IsBoolean()
  previouslyUsedProsthesis?: boolean;

  // يُعبّى فقط إذا previouslyUsedProsthesis = true
  @IsOptional() @IsString()
  previousProsthesisSystemDetail?: string;

  @IsOptional() @IsString()
  prosthetistId?: string;

  @IsOptional() @IsString()
  physiotherapistId?: string;

  @IsOptional() @IsString()
  supervisingDoctorId?: string;

  @IsOptional() @IsString()
  workshopSupervisorId?: string;

  @IsOptional() @IsEnum(ProsthesisTypeEnum)
  prosthesisType?: string;

  // الطرف الصناعي مكتمل التجميع
  @IsOptional() @IsBoolean()
  prosthesisCompleted?: boolean;
}

export class UpdateCaseDto {
  @IsOptional() @IsDateString()
  amputationDate?: string;

  @IsOptional() @IsEnum(AmputationCauseEnum)
  amputationCause?: string;

  // يُعبّى فقط إذا amputationCause = OTHER
  @IsOptional() @IsString()
  amputationCauseOtherDetail?: string;

  @IsOptional() @IsInt() @Min(1) @Max(4) @Type(() => Number)
  amputationCount?: number;

  // مصفوفة — يمكن إرسال UPPER وLOWER سوا لنفس الحالة
  @IsOptional() @Transform(toArray) @IsArray() @IsEnum(AmputationTypeEnum, { each: true })
  amputationType?: string[];

  @IsOptional() @IsEnum(AmputationSideEnum)
  amputationSide?: string;

  @IsOptional() @Transform(toArray) @IsArray() @IsEnum(AmputationLevelEnum, { each: true })
  amputationLevel?: string[];

  // الجانب الأكثر تأثراً والذي يجري رصده وعلاجه — فقط عند amputationSide = BILATERAL (RIGHT أو LEFT)
  @IsOptional() @IsEnum(AmputationSideEnum)
  moreAffectedSide?: string;

  // من استمارة التقييم السريري — سؤال واحد للحالة، لا يتكرر حسب الطرف
  @IsOptional() @IsBoolean()
  currentlyUsingProsthesis?: boolean;

  @IsOptional() @IsBoolean()
  previouslyUsedProsthesis?: boolean;

  // يُعبّى فقط إذا previouslyUsedProsthesis = true
  @IsOptional() @IsString()
  previousProsthesisSystemDetail?: string;

  @IsOptional() @IsBoolean()
  hasPreviousProsthesis?: boolean;

  @IsOptional() @IsString()
  previousProsthesisDetails?: string;

  @IsOptional() @IsString()
  previousProsthesisWhen?: string;

  @IsOptional() @IsString()
  previousProsthesisWhere?: string;

  @IsOptional() @IsString()
  previousProsthesisType?: string;

  @IsOptional() @IsBoolean()
  hasRevisionSurgery?: boolean;

  @IsOptional() @IsString()
  revisionDetails?: string;

  @IsOptional() @IsBoolean()
  hasPhysicalTherapy?: boolean;

  @IsOptional() @IsString()
  physicalTherapyDetails?: string;

  @IsOptional() @IsBoolean()
  hasChronicDiseases?: boolean;

  @IsOptional() @IsString()
  chronicDiseases?: string;

  // القصة السريرية (نص حر)
  @IsOptional() @IsString()
  clinicalHistory?: string;

  @IsOptional() @IsString()
  prosthetistId?: string;

  @IsOptional() @IsString()
  physiotherapistId?: string;

  @IsOptional() @IsString()
  supervisingDoctorId?: string;

  @IsOptional() @IsString()
  workshopSupervisorId?: string;

  // فريق عمل متعدد الأعضاء — إذا أُرسلت، تُستبدل بها القيمة المفردة المقابلة (أول عنصر). [] = إلغاء التعيين
  @IsOptional() @Transform(toArray) @IsArray() @IsString({ each: true })
  prosthetistIds?: string[];

  @IsOptional() @Transform(toArray) @IsArray() @IsString({ each: true })
  physiotherapistIds?: string[];

  @IsOptional() @Transform(toArray) @IsArray() @IsString({ each: true })
  supervisingDoctorIds?: string[];

  @IsOptional() @IsEnum(ProsthesisTypeEnum)
  prosthesisType?: string;

  // ملاءمة الطرف ونوعه المقترح (قرار اللجنة)
  @IsOptional() @IsBoolean()
  prosthesisSuitable?: boolean;

  @IsOptional() @IsString()
  proposedProsthesisType?: string;

  // الطرف الصناعي مكتمل التجميع
  @IsOptional() @IsBoolean()
  prosthesisCompleted?: boolean;
}

export class UpdateStatusDto {
  @IsEnum(CaseStatusEnum)
  status: string;

  @IsOptional() @IsString()
  note?: string;

  /** سبب تغيير المرحلة (خاصة عند الرجوع لمرحلة سابقة) — يُحفظ بتاريخ المراحل */
  @IsOptional() @IsString()
  reason?: string;
}

/** فلاتر السجل الزمني — كلها اختيارية */
export class TimelineQueryDto {
  @IsOptional() @IsString()
  stage?: string;

  @IsOptional() @IsString()
  type?: string;

  @IsOptional() @IsString()
  actorId?: string;

  /** YYYY-MM-DD (بداية اليوم بتوقيت سوريا) أو تاريخ ISO كامل */
  @IsOptional() @IsString()
  from?: string;

  /** YYYY-MM-DD (شاملاً آخر اليوم بتوقيت سوريا) أو تاريخ ISO كامل */
  @IsOptional() @IsString()
  to?: string;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page?: number = 1;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200)
  limit?: number = 50;
}

export class ListCasesQueryDto {
  @IsOptional() @IsString()
  patientId?: string;

  @IsOptional() @IsString()
  status?: string;

  @IsOptional() @IsString()
  amputationType?: string;

  @IsOptional() @IsString()
  prosthetistId?: string;

  // فلترة بتاريخ الخروج المسجّل بالتسليم النهائي (inspectionDate)، YYYY-MM-DD، شاملة للطرفين
  @IsOptional() @IsDateString()
  deliveredFrom?: string;

  @IsOptional() @IsDateString()
  deliveredTo?: string;

  // عدد الأطراف المسلَّمة في التسليم النهائي — مطابقة تامة
  @IsOptional() @IsInt() @Min(0)
  @Transform(({ value }) => (value === undefined || value === '' ? undefined : Number(value)))
  deliveredLimbsCount?: number;

  // true: الحالات الناقصة فقط | false: المكتملة فقط | غائب: الكل
  @IsOptional() @IsBoolean()
  @Transform(({ value }) => value === true || value === 'true')
  hasMissingFields?: boolean;

  // true: الحالات التي ينقصها اعتماد فقط | غائب أو false: بلا هذا الفلتر.
  // (لا معنى لـfalse هنا: «المعتمَدة بالكامل» ليست طلباً، فتُهمَل كغيابه)
  @IsOptional() @IsBoolean()
  @Transform(({ value }) => value === true || value === 'true')
  pendingApprovals?: boolean;

  @IsOptional() @IsInt() @Min(1) @Type(() => Number)
  page?: number = 1;

  @IsOptional() @IsInt() @Min(1) @Max(100) @Type(() => Number)
  limit?: number = 20;
}

/**
 * تعديل رقم الحالة يدوياً. الصيغة إلزامية ولا تُترك حرّة: مولّد الأرقام يقرأ
 * الأرقام الموجودة ليكمل منها، فرقمٌ بصيغة أخرى يُربك التسلسل.
 */
export class UpdateCaseNumberDto {
  @IsString()
  @IsNotEmpty({ message: 'رقم الحالة مطلوب' })
  @Matches(/^PR-\d{4}-\d{4}$/, { message: 'صيغة الرقم يجب أن تكون PR-YYYY-NNNN مثل PR-2026-0088' })
  caseNumber: string;
}
