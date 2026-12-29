import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  registerDecorator,
  ValidateNested,
} from 'class-validator';

import {
  ISSUE_DATE_EDIT_LIMIT,
  ISSUE_DATE_SCOPES,
  ISSUE_LABEL_MAX_LENGTH,
  ISSUE_NAME_SHAPES,
  ISSUE_SHAPE_ANSWERS,
  type IssueDateScope,
  type IssueNameShape,
  type IssueNaming,
  SERIES_INDEX_MAX_LENGTH,
  SERIES_INDEX_PATTERN,
} from '@bookorbit/types';

import { IssueDateDto } from '../../../common/dto/issue-date.dto';

export class SeriesYearsDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  libraryId?: number;

  /** Count linked editions of one issue once, as the issue list does with the same setting. */
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  collapseLinked?: boolean;
}

export class ListIssueDatesDto {
  @IsOptional()
  @IsIn(ISSUE_DATE_SCOPES)
  scope?: IssueDateScope = 'undated';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  page?: number = 0;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  size?: number = 100;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  libraryId?: number;
}

function isIssueNaming(value: unknown): value is IssueNaming {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.entries(value).every(
      ([shape, answer]) =>
        (ISSUE_NAME_SHAPES as readonly string[]).includes(shape) &&
        (ISSUE_SHAPE_ANSWERS[shape as IssueNameShape] as readonly unknown[]).includes(answer),
    )
  );
}

function IsIssueNaming(): PropertyDecorator {
  return (target, propertyName) =>
    registerDecorator({
      name: 'isIssueNaming',
      target: target.constructor,
      propertyName: String(propertyName),
      options: { message: 'answers must name a known file name shape with one of its answers' },
      validator: { validate: isIssueNaming },
    });
}

export class IssueDateEditDto {
  @IsInt()
  @Min(1)
  bookId!: number;

  @IsOptional()
  @ValidateNested()
  @Type(() => IssueDateDto)
  date?: IssueDateDto | null;

  @IsOptional()
  @IsString()
  @MaxLength(SERIES_INDEX_MAX_LENGTH)
  @Matches(SERIES_INDEX_PATTERN)
  number?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(SERIES_INDEX_MAX_LENGTH)
  @Matches(SERIES_INDEX_PATTERN)
  numberEnd?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(ISSUE_LABEL_MAX_LENGTH)
  label?: string | null;

  @IsOptional()
  @IsBoolean()
  special?: boolean;
}

export class UpdateIssueDatesDto {
  @IsOptional()
  @IsObject()
  @IsIssueNaming()
  answers?: IssueNaming;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(ISSUE_DATE_EDIT_LIMIT)
  @ArrayUnique((edit: IssueDateEditDto) => edit.bookId, { message: 'edits must name each book once' })
  @ValidateNested({ each: true })
  @Type(() => IssueDateEditDto)
  edits?: IssueDateEditDto[];
}
