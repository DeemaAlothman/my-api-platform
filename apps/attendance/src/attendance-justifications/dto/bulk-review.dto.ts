import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsEnum, IsOptional, IsString, IsUUID } from 'class-validator';

/**
 * القرارُ الجماعيُّ على عدة تبريرات.
 *
 * ولا `issueWarning` فيه ولا خصمٌ من رصيدِ إجازة — عن قصد، وهو ما اقترحه
 * الفرونت. فالإنذارُ قرارٌ على شخصٍ بعينه يُنظَر فيه إلى تاريخه، والخصمُ من
 * رصيدٍ يَفترض رصيداً يَكفي لكلِّ واحدٍ منهم. وجَمعُهما في دفعةٍ يَجعل قراراً
 * ثقيلاً يُتَّخذ بنقرةٍ على عشرين سطراً.
 *
 * فالخصمُ هنا من الراتب وحدَه، وما احتاج غيرَه فُتِح على حدة.
 */
export class BulkHrReviewDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(100, { message: 'لا يُبَتُّ في أكثر من 100 تبرير بالدفعة الواحدة' })
  @IsUUID('all', { each: true })
  ids: string[];

  @IsEnum(['APPROVE', 'APPROVE_WITH_DEDUCTION', 'REJECT'])
  decision: string;

  @IsOptional() @IsString()
  notesAr?: string;

  @IsOptional() @IsString()
  notes?: string;
}

export class BulkManagerReviewDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(100, { message: 'لا يُبَتُّ في أكثر من 100 تبرير بالدفعة الواحدة' })
  @IsUUID('all', { each: true })
  ids: string[];

  @IsEnum(['APPROVE', 'REJECT'])
  decision: string;

  @IsOptional() @IsString()
  notesAr?: string;

  @IsOptional() @IsString()
  notes?: string;
}
