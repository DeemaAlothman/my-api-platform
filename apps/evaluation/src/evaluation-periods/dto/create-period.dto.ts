import { IsString, IsDateString, IsOptional, IsBoolean, IsIn, Allow } from 'class-validator';

export const PERIOD_TYPES = ['FULL_360', 'MANAGER_ONLY'] as const;

export class CreatePeriodDto {
  @Allow()
  code?: string;

  @IsString()
  nameAr: string;

  @IsString()
  @IsOptional()
  nameEn?: string;

  @IsDateString()
  startDate: string;

  @IsDateString()
  endDate: string;

  // يُثبَّت عند الإنشاء ولا يتغيّر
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
