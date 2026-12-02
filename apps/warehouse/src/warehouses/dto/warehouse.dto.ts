import { IsString, IsOptional, IsEnum, IsBoolean, IsNotEmpty } from 'class-validator';

export enum WarehouseTypeEnum {
  MAIN = 'MAIN',
  QUARANTINE = 'QUARANTINE',
  OTHER = 'OTHER',
}

export class CreateWarehouseDto {
  /** اختياري: إن لم يُرسَل (أو أُرسِل فارغاً) وُلِّد تلقائياً على نسق `VTX-WH-000001`. */
  @IsOptional() @IsString() code?: string;
  @IsString() @IsNotEmpty() name: string;
  @IsOptional() @IsEnum(WarehouseTypeEnum) type?: WarehouseTypeEnum;
  @IsOptional() @IsString() location?: string;
  @IsOptional() @IsString() managerEmployeeId?: string;
}

export class UpdateWarehouseDto {
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsEnum(WarehouseTypeEnum) type?: WarehouseTypeEnum;
  @IsOptional() @IsString() location?: string;
  @IsOptional() @IsString() managerEmployeeId?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
