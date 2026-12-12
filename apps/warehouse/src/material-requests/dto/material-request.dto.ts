import { IsString, IsNotEmpty, IsOptional, IsArray, ValidateNested, IsNumber, Min } from 'class-validator';
import { Type } from 'class-transformer';

export class MaterialRequestItemInputDto {
  @IsString() @IsNotEmpty() itemId: string;
  @Type(() => Number) @IsNumber() @Min(0.001) requestedQty: number;
}

export class CreateMaterialRequestDto {
  /**
   * اختياريٌّ: الموظفُ يَطلب المادة ولا يَعرف من أيِّ مستودعٍ تُصرَف، وأمينُ
   * المستودع يُحدِّده عند الاعتماد. وكان إلزامُه يَجعل الطالبَ يُخمِّن.
   */
  @IsOptional() @IsString() @IsNotEmpty() warehouseId?: string;
  @IsOptional() @IsString() referenceType?: string; // افتراضياً MANUAL — PROSTHETICS_CASE لاحقاً
  @IsOptional() @IsString() referenceId?: string;
  @IsOptional() @IsString() departmentId?: string;
  @IsOptional() @IsString() notes?: string;

  /**
   * البنودُ اختياريةٌ متى كانت الملاحظاتُ مكتوبة.
   *
   * فمن لا يَعرف اسمَ المادة في الكتالوج يَصفها بالكلام، ويُحوِّلها أمينُ
   * المستودع إلى أصنافٍ عند تصحيح الطلب. وكان يُرَدُّ طلبُه قبلُ فيَترك المحاولة
   * أو يُسجِّل صنفاً خاطئاً ليَمُرّ.
   *
   * والشرطُ يُفحَص في الخدمة لا هنا، ليَذكر أيُّهما نقص.
   */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MaterialRequestItemInputDto)
  items?: MaterialRequestItemInputDto[];
}

export class ApproveItemInputDto {
  @IsString() @IsNotEmpty() itemId: string;
  @Type(() => Number) @IsNumber() @Min(0) approvedQty: number;
}

export class ApproveMaterialRequestDto {
  /**
   * مستودعُ الصرف — يُحدِّده أمينُ المستودع عند الاعتماد.
   *
   * إلزاميٌّ متى كان الطلبُ بلا مستودع، ويُحفَظ على الطلب **قبل** أيِّ حجز:
   * فالحجزُ والصرفُ من مستودعٍ غيرِ مكتوبٍ على الطلب لا يُراجَع بعدها.
   */
  @IsOptional() @IsString() @IsNotEmpty() warehouseId?: string;

  // إذا لم تُرسل items، يُعتمد كامل requestedQty لكل بند (مقيَّد بالمتاح فعلياً)
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ApproveItemInputDto)
  items?: ApproveItemInputDto[];
}

export class RejectMaterialRequestDto {
  @IsOptional() @IsString() reason?: string;
}

// ── تصحيح أمين المستودع ─────────────────────────────────────────────────────
//
// 🔴 لا حقلَ للحذف هنا، ولن يُضاف: بندٌ طلبه الموظفُ يبقى في طلبه. والمنعُ
// بغياب الحقل لا بشرطٍ يُفحَص — فلا سبيلَ إلى حذفٍ أصلاً.
//
// ولا كميةَ في `updates`: الكميةُ تبقى كما طلبها صاحبُ الطلب. يُصحَّح الصنفُ
// وحدَه، وما نقص يُضاف بنداً جديداً بكميته.

export class ReviseItemInputDto {
  /** معرِّفُ سطرِ الطلب (`MaterialRequestItem.id`) لا معرِّفُ الصنف. */
  @IsString() @IsNotEmpty() lineId: string;
  /** الصنفُ الصحيح من الكتالوج. */
  @IsString() @IsNotEmpty() itemId: string;
}

export class ReviseAdditionInputDto {
  @IsString() @IsNotEmpty() itemId: string;
  @Type(() => Number) @IsNumber() @Min(0.001) requestedQty: number;
}

export class ReviseMaterialRequestDto {
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ReviseItemInputDto)
  updates?: ReviseItemInputDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ReviseAdditionInputDto)
  additions?: ReviseAdditionInputDto[];
}

export class IssueItemInputDto {
  @IsString() @IsNotEmpty() itemId: string;
  @Type(() => Number) @IsNumber() @Min(0.001) issuedQty: number;
}

export class IssueMaterialRequestDto {
  // إذا لم تُرسل items، يُصرف كامل المتبقي من approvedQty لكل بند
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => IssueItemInputDto)
  items?: IssueItemInputDto[];
}

// نداء خدمة-لخدمة (مثلاً من الأطراف الصناعية) — يبحث عن الصنف بـpartCode بدل itemId
// لأن الخدمة المستدعية غالباً ما تعرف معرّف المستودع الداخلي للصنف
export class CreateFromPartCodeDto {
  @IsString() @IsNotEmpty() partCode: string;
  @Type(() => Number) @IsNumber() @Min(0.001) quantity: number;
  @IsOptional() @IsString() warehouseId?: string; // إذا لم يُرسل، يُختار أول مستودع رئيسي فعّال
  @IsString() @IsNotEmpty() referenceType: string; // PROSTHETICS_CASE مثلاً
  @IsOptional() @IsString() referenceId?: string;
  @IsString() @IsNotEmpty() requestedByUserId: string;
  @IsOptional() @IsString() notes?: string;
}

// رفضُ صاحبِ الطلب للاعتماد الجزئي — السببُ اختياريٌّ ويُحفَظ في `rejectionReason`
export class DeclineMaterialRequestDto {
  @IsOptional() @IsString() reason?: string;
}
