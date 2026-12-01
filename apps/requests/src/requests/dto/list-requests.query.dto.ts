import { IsEnum, IsInt, IsOptional, IsString, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { RequestType } from './create-request.dto';

export enum RequestStatus {
  DRAFT = 'DRAFT',
  IN_APPROVAL = 'IN_APPROVAL',
  PENDING_MANAGER = 'PENDING_MANAGER',
  PENDING_HR = 'PENDING_HR',
  PENDING_LOGISTICS = 'PENDING_LOGISTICS',
  PENDING_LOGISTICS_EXTERNAL = 'PENDING_LOGISTICS_EXTERNAL',
  PENDING_EXECUTIVE = 'PENDING_EXECUTIVE',
  ASSIGNED = 'ASSIGNED',
  DONE = 'DONE',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
  CANCELLED = 'CANCELLED',
  // مسارُ الصيانة بعد الموافقات. يُعرَّف هنا كذلك لأن هذا التعدادَ نسخةٌ
  // مستقلّةٌ عن تعداد قاعدة البيانات، فإضافةُ قيمةٍ هناك لا تَبلغه — وكان
  // فلترُ  يَرفض الحالاتِ الجديدةَ بـ400 لهذا السبب.
  PENDING_CASHBOX = 'PENDING_CASHBOX',
  PENDING_RECEIPT = 'PENDING_RECEIPT',
  IN_PROGRESS = 'IN_PROGRESS',
  COMPLETED = 'COMPLETED',
}

export class ListRequestsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit?: number;

  @IsOptional()
  @IsEnum(RequestType)
  type?: RequestType;

  @IsOptional()
  @IsEnum(RequestStatus)
  status?: RequestStatus;

  @IsOptional()
  @IsString()
  employeeId?: string;
}
