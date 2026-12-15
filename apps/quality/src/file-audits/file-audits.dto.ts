import { AuditDepartment, FileAuditStatus } from '@prisma/client';
import { IsEnum, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { PageQueryDto, TrimToUndefined } from '../core/dto';

export class FileAuditsQueryDto extends PageQueryDto {
  @IsEnum(AuditDepartment) department: AuditDepartment;
  // NOT_REVIEWED = ملف ناقص لم تضع الجودة عليه حالة بعد
  @TrimToUndefined() @IsOptional() @IsIn(['NOT_REVIEWED', ...Object.values(FileAuditStatus)]) status?: string;
}

export class ReviewFileDto {
  @IsEnum(FileAuditStatus) status: FileAuditStatus;
  // إجبارية مع الحالة NOTE. وكلما كُتبت تُنشئ سطراً في سجل الملاحظات
  @TrimToUndefined() @IsOptional() @IsString() @MaxLength(4500) note?: string;
  @TrimToUndefined() @IsOptional() @IsUUID() responsibleEmployeeId?: string;
}
