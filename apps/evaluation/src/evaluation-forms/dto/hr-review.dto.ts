import { IsEnum, IsString, IsOptional, IsInt, Min, Max, IsDefined } from 'class-validator';

export enum HRRecommendation {
  PROMOTION = 'PROMOTION',
  SALARY_INCREASE = 'SALARY_INCREASE',
  BONUS = 'BONUS',
  TRAINING = 'TRAINING',
  WARNING = 'WARNING',
  TERMINATION = 'TERMINATION',
  NO_ACTION = 'NO_ACTION',
}

export class HRReviewDto {
  // IsDefined لازمة: الفحص العام يتخطى الحقول الغائبة (skipMissingProperties)
  @IsDefined({ message: 'علامة الموارد البشرية (score) إجبارية' })
  @IsInt({ message: 'score يجب أن يكون رقماً صحيحاً من 1 إلى 10' })
  @Min(1, { message: 'score يجب أن يكون رقماً صحيحاً من 1 إلى 10' })
  @Max(10, { message: 'score يجب أن يكون رقماً صحيحاً من 1 إلى 10' })
  score: number;

  @IsDefined({ message: 'recommendation إجبارية' })
  @IsEnum(HRRecommendation)
  recommendation: HRRecommendation;

  @IsString()
  @IsOptional()
  comments?: string;
}
