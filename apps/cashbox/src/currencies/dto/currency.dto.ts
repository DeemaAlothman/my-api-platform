import { IsString, IsNotEmpty, IsOptional, IsNumber, Min, ValidateIf } from 'class-validator';
import { Type } from 'class-transformer';

export class CreateCurrencyDto {
  @IsString() @IsNotEmpty() code: string;
  @IsString() @IsNotEmpty() name: string;
}

export class UpdateCurrencyDto {
  /**
   * حدُّ موافقة المدير التنفيذي على الصرف بهذه العملة.
   *
   * `null` صريحةٌ ترفع الحدَّ، ولذلك يُتخطّى فحصُ الرقم عندها بـ`ValidateIf`:
   * بغيره تُرَدُّ `null` كأنها قيمةٌ غيرُ صالحة، فلا يبقى سبيلٌ إلى رفع الحدّ.
   */
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  ceoApprovalThreshold?: number | null;
}
