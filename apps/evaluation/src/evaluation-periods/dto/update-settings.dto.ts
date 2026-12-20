import { IsDefined, IsInt, Max, Min } from 'class-validator';

const MESSAGE = 'peerStageDays يجب أن يكون عدداً صحيحاً من 1 إلى 60';

export class UpdateSettingsDto {
  @IsDefined({ message: MESSAGE })
  @IsInt({ message: MESSAGE })
  @Min(1, { message: MESSAGE })
  @Max(60, { message: MESSAGE })
  peerStageDays: number;
}
