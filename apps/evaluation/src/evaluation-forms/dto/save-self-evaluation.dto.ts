import {
  IsArray,
  IsString,
  IsOptional,
  ValidateNested,
  IsInt,
  Min,
  IsDefined,
} from 'class-validator';
import { Type } from 'class-transformer';

export class SectionScoreDto {
  @IsDefined()
  @IsString()
  criteriaId: string;

  @IsDefined()
  @IsInt()
  @Min(0)
  score: number;

  @IsString()
  @IsOptional()
  comments?: string;
}

export class SaveSelfEvaluationDto {
  @IsDefined()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SectionScoreDto)
  sections: SectionScoreDto[];

  @IsString()
  @IsOptional()
  comments?: string;
}
