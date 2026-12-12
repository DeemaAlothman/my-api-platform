import { IsOptional, IsInt, Min, Max, IsUUID, IsString, IsDateString } from 'class-validator';
import { Type } from 'class-transformer';

export class ListAttendanceAlertsQueryDto {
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
  type?: string;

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
   * بحثٌ حرٌّ بلا تمييزٍ لحالة الأحرف، يُطابِق أيَّ واحدٍ من:
   * اسمِ الموظف (عربيّه وإنكليزيّه) ورقمِه الوظيفي، أو نصِّ التنبيه.
   *
   * وكان يُرَدُّ بـ400 لأنه غيرُ معرَّفٍ هنا — والواجهةُ تُرسله.
   */
  @IsOptional()
  @IsString()
  search?: string;
}
