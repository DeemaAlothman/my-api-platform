import { AuditDepartment, FileAuditStatus } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsEnum, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { PageQueryDto, TrimToUndefined } from '../core/dto';
import { APPOINTMENT_TYPES } from './appointment-types';

export class FileAuditsQueryDto extends PageQueryDto {
  // بدونه كل الأقسام
  @TrimToUndefined() @IsOptional() @IsEnum(AuditDepartment) department?: AuditDepartment;
  @TrimToUndefined() @IsOptional() @IsIn(Object.keys(APPOINTMENT_TYPES)) appointmentType?: string;
  // NOT_REVIEWED = موعد لم تضع الجودة عليه حالة بعد
  @TrimToUndefined() @IsOptional() @IsIn(['NOT_REVIEWED', ...Object.values(FileAuditStatus)]) status?: string;
  // true = بلا مواعيد «مراجعة» (لها تبويبها الخاص). بدونه كل شيء كما كان
  @IsOptional() @Transform(({ value }) => (value === 'true' || value === true ? true : value === 'false' || value === false ? false : value))
  @IsBoolean() excludeReviews?: boolean;
}

export class ReviewsQueryDto extends PageQueryDto {
  // اختياري: بدونه كل الأقسام
  @TrimToUndefined() @IsOptional() @IsEnum(AuditDepartment) department?: AuditDepartment;
  // أقل عدد مراجعات للمريض
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000) minReviews?: number;
}

export class ReviewFileDto {
  @IsEnum(FileAuditStatus) status: FileAuditStatus;
  // إجبارية مع الحالة NOTE. وكلما كُتبت تُنشئ سطراً في سجل الملاحظات
  @TrimToUndefined() @IsOptional() @IsString() @MaxLength(4500) note?: string;
  @TrimToUndefined() @IsOptional() @IsUUID() responsibleEmployeeId?: string;
}
