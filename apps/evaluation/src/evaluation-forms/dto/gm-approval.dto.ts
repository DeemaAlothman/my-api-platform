import { IsDefined, IsIn, IsOptional, IsString, Matches } from 'class-validator';

export class GMApprovalDto {
  // لم تعد هناك موافقة أو رفض. تُقبل APPROVED وحدها ريثما تتوقف الواجهة عن إرسالها:
  // قبولُ REJECTED بصمت كان سيُكمل تقييماً أراد صاحبُه رفضه
  @IsOptional()
  @IsIn(['APPROVED'], { message: 'لم يعد الرفض متاحاً، أرسل التوصية في comments' })
  status?: string;

  @IsDefined({ message: 'توصية المدير التنفيذي (comments) إجبارية' })
  @IsString({ message: 'توصية المدير التنفيذي (comments) إجبارية' })
  @Matches(/\S/, { message: 'توصية المدير التنفيذي (comments) إجبارية' })
  comments: string;
}
