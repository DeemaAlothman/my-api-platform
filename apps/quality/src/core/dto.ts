import { Transform, Type } from 'class-transformer';
import { IsDateString, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

/** يقصّ الفراغات، والنص الفارغ يصير undefined كأنه لم يُرسَل. */
export const TrimToUndefined = () =>
  Transform(({ value }) => (value === null ? undefined : typeof value === 'string' ? value.trim() || undefined : value));

export class PageQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page: number = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit: number = 20;
  @TrimToUndefined() @IsOptional() @IsString() @MaxLength(200) search?: string;
  // YYYY-MM-DD
  @TrimToUndefined() @IsOptional() @IsDateString() from?: string;
  @TrimToUndefined() @IsOptional() @IsDateString() to?: string;
}

/** حدود اليوم بتوقيت دمشق (+03 ثابت منذ 2022)، واليوم الأخير مشمول. */
export function dateRange(from?: string, to?: string) {
  if (!from && !to) return undefined;
  const start = (d: string) => new Date(`${d.slice(0, 10)}T00:00:00+03:00`);
  return {
    ...(from && { gte: start(from) }),
    ...(to && { lt: new Date(start(to).getTime() + 86_400_000) }),
  };
}

export const paged = <T>(items: T[], total: number, q: PageQueryDto) => ({
  items, total, page: q.page, limit: q.limit, totalPages: Math.ceil(total / q.limit),
});
