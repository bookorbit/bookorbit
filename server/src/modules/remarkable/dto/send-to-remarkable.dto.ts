import { IsIn, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { Transform } from 'class-transformer';

export class SendToRemarkableDto {
  @IsInt()
  @Min(1)
  bookId!: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  fileId?: number;

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(255)
  targetFolder?: string;

  @IsOptional()
  @IsIn(['cloud', 'ssh'])
  transportMode?: 'cloud' | 'ssh';
}
