import { IsString, IsDateString, IsOptional, IsBoolean, IsIn, Allow } from 'class-validator';
import { PERIOD_TYPES } from './create-period.dto';

export class UpdatePeriodDto {
  @IsString()
  @IsOptional()
  nameAr?: string;

  @IsString()
  @IsOptional()
  nameEn?: string;

  @IsDateString()
  @IsOptional()
  startDate?: string;

  @IsDateString()
  @IsOptional()
  endDate?: string;

  // مقبول إن طابق النوع الحالي، لأن الواجهة قد ترسل الفترة كاملة
  @IsIn(PERIOD_TYPES, { message: 'type يجب أن يكون FULL_360 أو MANAGER_ONLY' })
  @IsOptional()
  type?: (typeof PERIOD_TYPES)[number];

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;

  // { PERFORMANCE, SKILLS, BEHAVIOR } ومجموعها 100 — يُفحص المضمون في الخدمة
  @Allow()
  categoryWeights?: Record<string, number>;
}
