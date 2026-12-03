import { IsIn, IsInt, IsNotEmpty, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { CreateItemDto } from '../../catalog/dto/catalog.dto';

export const UNIDENTIFIED_DEPARTMENTS = ['PROSTHETICS', 'ORTHOTICS'];

// خدمة-لخدمة: الأطراف أو المقومات تبلّغ عن قطعة يدوية لا يطابق كودُها صنفاً
export class CreateUnidentifiedPartDto {
  @IsIn(UNIDENTIFIED_DEPARTMENTS) department: string;
  @IsString() @IsNotEmpty() componentId: string;
  @IsString() @IsNotEmpty() caseId: string;
  @IsOptional() @IsString() patientId?: string;
  @IsString() @IsNotEmpty() partCode: string;
  @IsString() @IsNotEmpty() partName: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) quantity?: number;
  @IsOptional() @IsString() note?: string;
  @IsOptional() @IsString() supplier?: string;
  @IsString() @IsNotEmpty() requestedByUserId: string;
}

export class LinkUnidentifiedPartDto {
  @IsString() @IsNotEmpty() warehouseItemId: string;
  // المستودع الذي يُفتح عليه طلب المواد — افتراضياً المستودع الرئيسي
  @IsOptional() @IsString() warehouseId?: string;
}

// نفس حقول POST /warehouse/items، مع المستودع الاختياري لطلب المواد
export class CreateItemFromUnidentifiedPartDto extends CreateItemDto {
  @IsOptional() @IsString() warehouseId?: string;
}

export class RejectUnidentifiedPartDto {
  @IsString() @IsNotEmpty() @MaxLength(1000) reason: string;
}
