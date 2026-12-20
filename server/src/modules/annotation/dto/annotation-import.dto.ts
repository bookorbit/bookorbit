import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsHexColor,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { ANNOTATION_IMPORT_MAX_BOOK_ROWS, ANNOTATION_IMPORT_MAX_TEXT_LENGTH } from '@bookorbit/types';

import { ANNOTATION_STYLES } from '../annotation.constants';

export class AnnotationImportQuoteDto {
  @IsString()
  @Matches(/\S/, { message: 'text should not be empty' })
  @MaxLength(ANNOTATION_IMPORT_MAX_TEXT_LENGTH)
  text!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  cfi?: string | null;
}

export class AnnotationImportRowDto extends AnnotationImportQuoteDto {
  @IsOptional()
  @IsString()
  @MaxLength(ANNOTATION_IMPORT_MAX_TEXT_LENGTH)
  note?: string | null;

  @IsOptional()
  @IsHexColor()
  @MaxLength(7)
  color?: string | null;

  @IsOptional()
  @IsIn(ANNOTATION_STYLES)
  style?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  chapter?: string | null;

  @IsOptional()
  @IsISO8601({ strict: true })
  highlightedAt?: string | null;
}

export class AnnotationImportCheckDto {
  @IsInt()
  @Min(1)
  bookId!: number;

  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(ANNOTATION_IMPORT_MAX_BOOK_ROWS)
  @ValidateNested({ each: true })
  @Type(() => AnnotationImportQuoteDto)
  rows!: AnnotationImportQuoteDto[];
}

export class AnnotationImportDto {
  @IsInt()
  @Min(1)
  bookId!: number;

  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(ANNOTATION_IMPORT_MAX_BOOK_ROWS)
  @ValidateNested({ each: true })
  @Type(() => AnnotationImportRowDto)
  rows!: AnnotationImportRowDto[];

  @IsOptional()
  @IsBoolean()
  restoreDeleted?: boolean;
}

export class AnnotationImportBooksQueryDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  q!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  author?: string;
}
