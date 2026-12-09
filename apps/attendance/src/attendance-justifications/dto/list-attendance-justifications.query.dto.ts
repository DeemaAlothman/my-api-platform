import { IsOptional, IsInt, Min, Max, IsUUID, IsString, IsDateString, IsArray, IsIn } from 'class-validator';
import { Type, Transform } from 'class-transformer';

/** أنواعُ التنبيهات التي يُقبَل عليها تبرير. */
export const JUSTIFIABLE_ALERT_TYPES = [
  'LATE', 'EARLY_LEAVE', 'ABSENT',
  'MISSING_CLOCK_IN', 'MISSING_CLOCK_OUT',
  'BREAK_GAP', 'ANOMALY_NO_STAMP',
] as const;

export class ListAttendanceJustificationsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 10;

  @IsOptional()
  @IsUUID()
  employeeId?: string;

  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsDateString()
  dateFrom?: string;

  @IsOptional()
  @IsDateString()
  dateTo?: string;

  /**
   * نوعُ التنبيه الذي بُرِّر — قيمةٌ أو عدةُ قيمٍ مفصولةٍ بفاصلة:
   * `?alertType=LATE` · `?alertType=LATE,EARLY_LEAVE`
   *
   * وقيمةٌ غيرُ معروفةٍ تُرَدّ ولا تُهمَل: فلترةٌ مُهمَلةٌ بصمتٍ تُرجِع كلَّ شيءٍ
   * فيَحسَبها القارئُ نتيجةَ فلترته — وهو أسوأُ من خطأٍ ظاهر.
   */
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string'
      ? value.split(',').map((v) => v.trim()).filter(Boolean)
      : value,
  )
  @IsArray()
  @IsIn(JUSTIFIABLE_ALERT_TYPES as unknown as string[], { each: true })
  alertType?: string[];
}
