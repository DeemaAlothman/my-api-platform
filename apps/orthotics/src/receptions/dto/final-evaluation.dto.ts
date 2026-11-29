import { IsOptional, IsString, IsBoolean, IsInt, IsDateString, Min } from 'class-validator';

/**
 * التقييمُ النهائي — تعديلٌ جزئي.
 *
 * كلُّ حقلٍ اختياريٌّ ويَقبل `null`، والتمييزُ بينهما مقصود: الحقلُ **الغائب** لا
 * يُمَسّ، و`null` **المرسَل** يُفرِّغه. فالواجهةُ تحفظ كلَّ قسمٍ وحدَه بلا أن
 * تَمحو ما كتبه غيرُها في الأقسام الأخرى — وهي العلّةُ عينُها التي أوقعت خدمةَ
 * الفيزيو حين كان حفظُ قسمٍ يُصفِّر قيمةً أُرسلت في الطلب نفسِه.
 */
export class FinalEvaluationDto {
  @IsOptional() @IsString()
  physioOpinion?: string | null;

  @IsOptional() @IsString()
  departmentHeadOpinion?: string | null;

  @IsOptional() @IsString()
  prosthetistOpinion?: string | null;

  @IsOptional() @IsString()
  expertOpinion?: string | null;

  @IsOptional() @IsBoolean()
  readyForDelivery?: boolean | null;

  @IsOptional() @IsBoolean()
  needsFollowUp?: boolean | null;

  @IsOptional() @IsBoolean()
  patientFileComplete?: boolean | null;

  @IsOptional() @IsString()
  followUpPlan?: string | null;

  @IsOptional() @IsString()
  medicalDirectorNotes?: string | null;

  @IsOptional() @IsString()
  managerNotes?: string | null;
}

export class FinalDeliveryDto {
  // تاريخُ خروجٍ بلا وقت (YYYY-MM-DD)
  @IsOptional() @IsDateString()
  exitDate?: string | null;

  @IsOptional() @IsInt() @Min(0)
  deliveredCount?: number | null;

  @IsOptional() @IsString()
  technicianId?: string | null;
}
