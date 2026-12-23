import { SuggestionStatus } from '@prisma/client';
import { IsEnum, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { PageQueryDto, TrimToUndefined } from '../core/dto';

export class CreateSuggestionDto {
  @TrimToUndefined() @IsString() @MinLength(2) @MaxLength(5000) problem: string;
  @TrimToUndefined() @IsString() @MinLength(2) @MaxLength(5000) proposal: string;
  // للجودة فقط (quality.suggestions.manage)
  @TrimToUndefined() @IsOptional() @IsString() @MaxLength(5000) qualityNote?: string;
}

export class UpdateSuggestionDto {
  @TrimToUndefined() @IsOptional() @IsString() @MaxLength(5000) qualityNote?: string;
  @TrimToUndefined() @IsOptional() @IsEnum(SuggestionStatus) status?: SuggestionStatus;
}

export class SuggestionsQueryDto extends PageQueryDto {
  @TrimToUndefined() @IsOptional() @IsEnum(SuggestionStatus) status?: SuggestionStatus;
}
