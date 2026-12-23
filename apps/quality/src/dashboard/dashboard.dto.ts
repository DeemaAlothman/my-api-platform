import { IsIn, IsOptional, Matches } from 'class-validator';
import { TrimToUndefined } from '../core/dto';

export const CLINIC_DEPARTMENTS = ['PROSTHETICS', 'PODIATRY', 'PHYSIO', 'ORTHOTICS'] as const;

export class DashboardQueryDto {
  // YYYY-MM-DD، وبدونهما آخر 30 يوماً
  @TrimToUndefined() @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from بصيغة YYYY-MM-DD' }) from?: string;
  @TrimToUndefined() @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to بصيغة YYYY-MM-DD' }) to?: string;
  @TrimToUndefined() @IsOptional() @IsIn(CLINIC_DEPARTMENTS as unknown as string[]) department?: string;
}
