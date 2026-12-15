import { ObservationSource, ObservationStatus } from '@prisma/client';
import { IsEnum, IsOptional, IsString, IsUUID, MaxLength, MinLength, ValidateIf } from 'class-validator';
import { PageQueryDto, TrimToUndefined } from '../core/dto';

export class CreateObservationDto {
  @IsEnum(ObservationSource) source: ObservationSource;
  @IsString() sectionCode: string;
  @TrimToUndefined() @IsString() @MinLength(2) @MaxLength(5000) description: string;
  @TrimToUndefined() @IsOptional() @IsUUID() responsibleEmployeeId?: string;
}

// الرقم والتاريخ والمصدر لا تُعدَّل
export class UpdateObservationDto {
  @TrimToUndefined() @IsOptional() @IsString() sectionCode?: string;
  @TrimToUndefined() @IsOptional() @IsString() @MinLength(2) @MaxLength(5000) description?: string;
  // null = إزالة المسؤول
  @ValidateIf((o) => o.responsibleEmployeeId !== undefined && o.responsibleEmployeeId !== null)
  @IsUUID() responsibleEmployeeId?: string | null;
}

export class FollowUpDto {
  @TrimToUndefined() @IsString() @MinLength(2) @MaxLength(5000) note: string;
}

export class StatusChangeDto {
  @TrimToUndefined() @IsOptional() @IsString() @MaxLength(5000) note?: string;
}

export class ObservationsQueryDto extends PageQueryDto {
  @TrimToUndefined() @IsOptional() @IsEnum(ObservationStatus) status?: ObservationStatus;
  @TrimToUndefined() @IsOptional() @IsEnum(ObservationSource) source?: ObservationSource;
  @TrimToUndefined() @IsOptional() @IsString() sectionCode?: string;
  @TrimToUndefined() @IsOptional() @IsUUID() responsibleEmployeeId?: string;
}
