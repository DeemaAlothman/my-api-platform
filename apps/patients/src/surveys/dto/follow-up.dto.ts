import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export class SurveyFollowUpDto {
  @IsIn(['NEEDS_CONTACT', 'CUSTOMER_SERVICE', 'CONTACTED'])
  status: 'NEEDS_CONTACT' | 'CUSTOMER_SERVICE' | 'CONTACTED';

  // إجبارية مع CONTACTED. والفراغات وحدها ليست ملاحظة
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() || undefined : value ?? undefined))
  @IsOptional() @IsString() @MaxLength(5000)
  note?: string;
}

export class SurveySentimentDto {
  @IsIn(['POSITIVE', 'NEGATIVE'])
  sentiment: 'POSITIVE' | 'NEGATIVE';
}
