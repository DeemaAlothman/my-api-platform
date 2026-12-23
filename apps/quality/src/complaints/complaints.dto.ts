import { ComplaintStatus } from '@prisma/client';
import { IsDateString, IsEnum, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, ValidateIf } from 'class-validator';
import { PageQueryDto, TrimToUndefined } from '../core/dto';

export class CreateComplaintDto {
  // الإجباري المريض فقط (مسجّل، أو اسم وهاتف)، والباقي اختياري
  @TrimToUndefined() @IsOptional() @IsString() @MinLength(2) @MaxLength(300) source?: string;
  // YYYY-MM-DD، وبدونه يُعتمد اليوم
  @TrimToUndefined() @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsDateString({ strict: true }) complaintDate?: string;
  @TrimToUndefined() @IsOptional() @IsString() @MinLength(2) @MaxLength(5000) description?: string;

  // مريض مسجَّل، أو اسم وهاتف مكتوبان
  @TrimToUndefined() @IsOptional() @IsUUID() patientId?: string;
  @TrimToUndefined() @ValidateIf((o) => !o.patientId) @IsString() @MinLength(2) @MaxLength(200) patientName?: string;
  @TrimToUndefined() @ValidateIf((o) => !o.patientId) @IsString() @MinLength(6) @MaxLength(30) patientPhone?: string;

  @TrimToUndefined() @IsOptional() @IsUUID() departmentId?: string;
  @TrimToUndefined() @IsOptional() @IsUUID() employeeId?: string;
}

export class NoteDto {
  @TrimToUndefined() @IsString() @MinLength(2) @MaxLength(5000) note: string;
}

// بلا قسم ولا شخص = التحويل للجهة المسجَّلة بالشكوى؛ وإرسال أحدهما يستبدل الاثنين معاً
export class ReferDto {
  @TrimToUndefined() @IsOptional() @IsUUID() departmentId?: string;
  @TrimToUndefined() @IsOptional() @IsUUID() employeeId?: string;
  @TrimToUndefined() @IsOptional() @IsString() @MaxLength(5000) note?: string;
}

export class RespondDto extends NoteDto {
  @IsIn(['JUSTIFICATION', 'SUMMONS']) type: 'JUSTIFICATION' | 'SUMMONS';
}

export class AppointmentDto {
  // المنطقة الزمنية إجبارية (Z أو +03:00)، وإلا حُفظ الموعد بفرق ثلاث ساعات
  @IsDateString({ strict: true }) @Matches(/T.+(Z|[+-]\d{2}:\d{2})$/) appointmentAt: string;
  @TrimToUndefined() @IsOptional() @IsString() @MaxLength(5000) note?: string;
}

export class ComplaintsQueryDto extends PageQueryDto {
  @TrimToUndefined() @IsOptional() @IsEnum(ComplaintStatus) status?: ComplaintStatus;
  @TrimToUndefined() @IsOptional() @IsUUID() departmentId?: string;
  @TrimToUndefined() @IsOptional() @IsUUID() employeeId?: string;
}

export class PatientSearchDto {
  @TrimToUndefined() @IsString() @MinLength(2) @MaxLength(100) search: string;
}
