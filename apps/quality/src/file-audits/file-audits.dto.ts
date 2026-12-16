import { AuditDepartment, FileAuditStatus } from '@prisma/client';
import { IsEnum, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { PageQueryDto, TrimToUndefined } from '../core/dto';
import { APPOINTMENT_TYPES } from './appointment-types';

export class FileAuditsQueryDto extends PageQueryDto {
  // بدونه كل الأقسام
  @TrimToUndefined() @IsOptional() @IsEnum(AuditDepartment) department?: AuditDepartment;
  @TrimToUndefined() @IsOptional() @IsIn(Object.keys(APPOINTMENT_TYPES)) appointmentType?: string;
  // NOT_REVIEWED = موعد لم تضع الجودة عليه حالة بعد
  @TrimToUndefined() @IsOptional() @IsIn(['NOT_REVIEWED', ...Object.values(FileAuditStatus)]) status?: string;
}

export class ReviewFileDto {
  @IsEnum(FileAuditStatus) status: FileAuditStatus;
  // إجبارية مع الحالة NOTE. وكلما كُتبت تُنشئ سطراً في سجل الملاحظات
  @TrimToUndefined() @IsOptional() @IsString() @MaxLength(4500) note?: string;
  @TrimToUndefined() @IsOptional() @IsUUID() responsibleEmployeeId?: string;
}
