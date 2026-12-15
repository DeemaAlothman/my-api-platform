import { AnswerValue, RoundType } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayUnique, IsArray, IsEnum, IsOptional, IsString, IsUUID, MaxLength, ValidateNested,
} from 'class-validator';
import { PageQueryDto, TrimToUndefined } from '../core/dto';

export class RoundAnswerDto {
  @IsString() itemCode: string;
  @IsOptional() @IsEnum(AnswerValue) answer?: AnswerValue;
  // لبند «الأشخاص غير الملتزمين» فقط
  @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(200) @IsUUID('all', { each: true }) employeeIds?: string[];
}

export class CreateRoundDto {
  @IsEnum(RoundType) type: RoundType;
  // إجباري للجولة التخصصية
  @TrimToUndefined() @IsOptional() @IsString() sectionCode?: string;
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => RoundAnswerDto) answers: RoundAnswerDto[];

  // الملاحظة اختيارية، وإن كُتبت تُنشئ سطراً في سجل الملاحظات
  @TrimToUndefined() @IsOptional() @IsString() @MaxLength(5000) note?: string;
  // اختياريان، ولا معنى لهما بلا ملاحظة. يمكن تعبئتهما لاحقاً من السجل
  @TrimToUndefined() @IsOptional() @IsString() noteSectionCode?: string;
  @TrimToUndefined() @IsOptional() @IsUUID() noteResponsibleEmployeeId?: string;
}

export class RoundsQueryDto extends PageQueryDto {
  @TrimToUndefined() @IsOptional() @IsEnum(RoundType) type?: RoundType;
  @TrimToUndefined() @IsOptional() @IsString() sectionCode?: string;
}

export class ChecklistQueryDto {
  @IsEnum(RoundType) type: RoundType;
  @TrimToUndefined() @IsOptional() @IsString() sectionCode?: string;
}
