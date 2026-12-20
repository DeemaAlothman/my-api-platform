import { IsString, IsOptional, IsBoolean, IsInt, Min, Max, IsDefined } from 'class-validator';

const SCORE_MESSAGE = 'score يجب أن يكون رقماً صحيحاً من 1 إلى 10';

export class CreatePeerEvaluationDto {
  // IsDefined لازمة: الفحص العام يتخطى الحقول الغائبة (skipMissingProperties)
  @IsDefined({ message: 'العلامة (score) إجبارية' })
  @IsInt({ message: SCORE_MESSAGE })
  @Min(1, { message: SCORE_MESSAGE })
  @Max(10, { message: SCORE_MESSAGE })
  score: number;

  @IsString()
  @IsOptional()
  strengths?: string;

  @IsString()
  @IsOptional()
  improvements?: string;

  @IsString()
  @IsOptional()
  comments?: string;

  // مقبول كي لا يُرفض الطلب، ومُهمَل: التقييم مجهول دائماً
  @IsBoolean()
  @IsOptional()
  isAnonymous?: boolean;
}
