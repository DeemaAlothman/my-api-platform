import { IsOptional, IsInt, Min, Max, IsUUID, IsString, IsDateString } from 'class-validator';
import { Type } from 'class-transformer';

export class ListAttendanceRecordsQueryDto {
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
  @IsDateString()
  dateFrom?: string;

  @IsOptional()
  @IsDateString()
  dateTo?: string;

  @IsOptional()
  @IsString()
  status?: string;

  /**
   * بحث بـOR وبلا حساسية أحرف: الاسم الأول والأخير بالعربي والإنكليزي، والاسم الكامل،
   * والرقم الوظيفي — بنفس منطق GET /attendance-alerts/my-team. كان يُرَدّ بـ400 لأنه
   * غير معرَّف هنا والواجهة تُرسله.
   */
  @IsOptional()
  @IsString()
  search?: string;
}
