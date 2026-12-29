import {
  BOOK_GENERATION_MAX,
  READ_ALOUD_LANGUAGES,
  READ_ALOUD_OUTPUTS,
  type ReadAloudGranularity,
  type ReadAloudLanguage,
  type ReadAloudOutput,
} from '@bookorbit/types';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';

export class BookGenerationDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BOOK_GENERATION_MAX)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(2147483647, { each: true })
  bookIds!: number[];
}

export class ReadAloudBatchDto extends BookGenerationDto {
  @IsOptional()
  @IsIn(READ_ALOUD_LANGUAGES)
  language?: ReadAloudLanguage;

  @IsOptional()
  @IsIn(READ_ALOUD_LANGUAGES)
  fallbackLanguage?: ReadAloudLanguage | null;

  @IsOptional()
  @IsIn(['sentence', 'word'])
  granularity?: ReadAloudGranularity;

  @IsOptional()
  @IsIn(READ_ALOUD_OUTPUTS)
  output?: ReadAloudOutput;
}
