import { IsString, IsNotEmpty, IsOptional, IsIn, IsDateString } from 'class-validator';

export class IssueWarningDto {
  @IsString() @IsNotEmpty()
  employeeId: string;

  @IsString() @IsNotEmpty()
  reason: string;

  // مصدرُ الإنذار — يُفيد في التمييز بين ما سجّلته الموارد البشرية يدوياً وما
  // نشأ عن قرارٍ على تبريرِ حضور أو عن غيابٍ بلا تبرير.
  @IsOptional() @IsIn(['MANUAL', 'JUSTIFICATION', 'ABSENCE'])
  source?: string;

  // اليومُ الذي يخصّه الإنذار، إن كان يخصّ يوماً بعينه
  @IsOptional() @IsDateString()
  relatedDate?: string;
}

export class CancelWarningDto {
  @IsString() @IsNotEmpty()
  reason: string;
}
