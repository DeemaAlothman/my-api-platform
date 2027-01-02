import { ArrayNotEmpty, ArrayUnique, IsArray, IsString, IsNotEmpty, IsOptional, IsNumber, Min, IsBoolean, IsIn, Matches } from 'class-validator';
import { Type, Transform } from 'class-transformer';

export const CASH_TRANSACTION_STATUSES = [
  'COMPLETED', 'PENDING_CEO_APPROVAL', 'PENDING_RECEIPT', 'REJECTED', 'CANCELLED',
] as const;

// الحقل الفردي يبقى للطلبات القديمة. تفحص الخدمة وجهة الصرف المرسلة.
export class DisbursementDto {
  @IsString() @IsNotEmpty() cashBoxId: string;
  @IsOptional() @IsString() @IsNotEmpty() targetEmployeeId?: string;
  @IsOptional() @IsArray() @ArrayNotEmpty() @ArrayUnique()
  @IsString({ each: true }) @IsNotEmpty({ each: true })
  targetEmployeeIds?: string[];
  @IsOptional() @IsString() @IsNotEmpty() customerId?: string;

  @IsOptional()
  @Transform(({ value }) => (value === 'true' ? true : value === 'false' ? false : value))
  @IsBoolean()
  isGeneralExpense?: boolean;

  @Type(() => Number) @IsNumber() @Min(0.01) amount: number;
  @IsString() @IsNotEmpty() currencyId: string;
  @IsString() @IsNotEmpty() reason: string;

  // غيابُه تنفيذٌ فوري كما كان قبل هذا الحقل، فلا يتبدَّل سلوكُ ما لا يُرسِله.
  // ولا يُسقِط الحدَّ: ما بلغ الحدَّ ينتظر الموافقةَ وإن لم تُطلَب.
  @IsOptional()
  @Transform(({ value }) => (value === 'true' ? true : value === 'false' ? false : value))
  @IsBoolean()
  requiresCeoApproval?: boolean;

  @IsOptional() @IsString() attachmentUrl?: string;
}

export class ApproveWithChangesDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString() @IsNotEmpty() notes: string;
}

export class ReviseDisbursementDto {
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 4 }) @Min(0.01) amount: number;
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString() @IsNotEmpty() reason: string;
  @IsOptional() @IsString() @IsNotEmpty() targetEmployeeId?: string;
  @IsOptional() @IsArray() @ArrayNotEmpty() @ArrayUnique()
  @IsString({ each: true }) @IsNotEmpty({ each: true })
  targetEmployeeIds?: string[];
}

// صرفُ مبلغ طلب صيانة: المبلغُ والعملةُ من الطلب نفسِه لا من المُرسِل. والصندوقُ
// يُرسَل حين يكون للمستخدم أكثرُ من واحد، وإلا أُخذ صندوقُه الوحيد.
export class MaintenanceDisbursementDto {
  @IsOptional() @IsString() @IsNotEmpty() cashBoxId?: string;
  @IsOptional() @IsString() notes?: string;
}

// سببُ الرفض إلزامي: رفضٌ بلا سببٍ لا يُفيد من يُراجعه بعد شهر
export class RejectDto {
  @IsString() @IsNotEmpty() reason: string;
}

// من مريض أو زبون — بالضبط واحد منهم
export class ReceiptDto {
  @IsString() @IsNotEmpty() cashBoxId: string;
  @IsOptional() @IsString() @IsNotEmpty() patientId?: string;
  @IsOptional() @IsString() @IsNotEmpty() customerId?: string;
  @Type(() => Number) @IsNumber() @Min(0.01) amount: number;
  @IsString() @IsNotEmpty() currencyId: string;
  @IsString() @IsNotEmpty() reason: string;
  @IsOptional() @IsString() attachmentUrl?: string;
}

// تسليم من صندوق فرعي للرئيسي — الصندوق الرئيسي يُحدَّد تلقائياً (واحد بس دايماً)
export class HandoverDto {
  @IsString() @IsNotEmpty() cashBoxId: string;
  @Type(() => Number) @IsNumber() @Min(0.01) amount: number;
  @IsString() @IsNotEmpty() currencyId: string;
  @IsOptional() @IsString() reason?: string;
  @IsOptional() @IsString() attachmentUrl?: string;
}

// تعبئة صندوق فرعي من الرئيسي — الصندوق الرئيسي يُحدَّد تلقائياً
export class RefillDto {
  @IsString() @IsNotEmpty() cashBoxId: string;
  @Type(() => Number) @IsNumber() @Min(0.01) amount: number;
  @IsString() @IsNotEmpty() currencyId: string;
  @IsOptional() @IsString() reason?: string;
  @IsOptional() @IsString() attachmentUrl?: string;
}

// إيداع/رصيد افتتاحي — رأس مال خارجي بدون مريض أو زبون، صلاحية خاصة (cashbox.transactions.deposit)
export class DepositDto {
  @IsString() @IsNotEmpty() cashBoxId: string;
  @Type(() => Number) @IsNumber() @Min(0.01) amount: number;
  @IsString() @IsNotEmpty() currencyId: string;
  @IsString() @IsNotEmpty() reason: string;
  @IsOptional() @IsString() attachmentUrl?: string;
}

export class ListTransactionsQueryDto {
  @IsOptional() @IsString() cashBoxId?: string;
  /** جزءٌ من السبب، بلا تمييزٍ بين كبير الأحرف وصغيرها: «عهدة» تُخرِج «تسليم عهدة». */
  @IsOptional() @IsString() reason?: string;
  @IsOptional() @IsString() transactionType?: string;
  // حالةٌ غير معروفة تُرفَض ولا تُهمَل: فلترةٌ مُهمَلةٌ بصمتٍ تُرجِع كلَّ شيء
  // فيَحسَبها القارئُ نتيجةً صحيحة
  @IsOptional() @IsIn(CASH_TRANSACTION_STATUSES as unknown as string[]) status?: string;

  // يومٌ بصيغة YYYY-MM-DD، والطرفان داخلان. والصيغةُ تُفحَص هنا لا تُمرَّر كما جاءت:
  // نصٌّ ليس تاريخاً يصنع مدىً غيرَ صالحٍ يَرفضه المحرِّكُ برسالةٍ لا تَدلُّ على سببه.
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'dateFrom لازم تكون بصيغة YYYY-MM-DD' })
  dateFrom?: string;

  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'dateTo لازم تكون بصيغة YYYY-MM-DD' })
  dateTo?: string;

  // بحثٌ بالرقم المرجعي، كاملاً أو جزءاً منه، بلا حساسيةٍ لحالة الأحرف
  @IsOptional() @IsString() search?: string;

  @IsOptional() @Type(() => Number) page?: number;
  @IsOptional() @Type(() => Number) limit?: number;
}
