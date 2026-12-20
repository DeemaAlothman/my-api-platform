import { IsString, IsDateString, IsOptional, IsBoolean, Allow } from 'class-validator';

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

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;

  // { PERFORMANCE, SKILLS, BEHAVIOR } ومجموعها 100 — يُفحص المضمون في الخدمة
  @Allow()
  categoryWeights?: Record<string, number>;
}
