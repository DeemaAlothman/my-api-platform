import { IsEnum, IsNotEmpty, IsOptional, IsString, IsBoolean, IsIn, IsNumber } from 'class-validator';

export class HrReviewDto {
  @IsEnum(['APPROVE', 'APPROVE_WITH_DEDUCTION', 'REJECT'])
  @IsNotEmpty()
  decision: string;

  /**
   * من أين يُخصَم، مع `APPROVE_WITH_DEDUCTION` وحدَه.
   * `SALARY` هو السلوكُ القائم (خصمُ وقتٍ يترجمه الراتب)، وهو الافتراضُ حين
   * يُغفَل الحقل — فالطلباتُ القديمة تبقى على ما كانت.
   */
  @IsOptional() @IsIn(['SALARY', 'ANNUAL_LEAVE'])
  deductFrom?: 'SALARY' | 'ANNUAL_LEAVE';

  /** يومٌ أو نصفُ يوم — مع `ANNUAL_LEAVE` وحدَه */
  @IsOptional() @IsNumber() @IsIn([0.5, 1])
  leaveDays?: number;

  /** هل يُسجَّل إنذارٌ مع هذا القرار — يُسأل عنه بعد اختيار الخصم */
  @IsOptional() @IsBoolean()
  issueWarning?: boolean;

  @IsOptional() @IsString()
  warningReason?: string;

  @IsString() @IsOptional()
  notesAr?: string;

  @IsString() @IsOptional()
  notes?: string;
}
