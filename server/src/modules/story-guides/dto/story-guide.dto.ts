import { Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  Equals,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import {
  AI_JOB_KINDS,
  AI_SLOT_EFFORTS,
  STORY_GUIDE_IMPORT_GROUPS,
  STORY_GUIDE_IMPORT_PAGE_MAX,
  STORY_GUIDE_LIST_DIRECTIONS,
  STORY_GUIDE_LIST_MAX_LIMIT,
  STORY_GUIDE_LIST_MAX_QUERY,
  STORY_GUIDE_LIST_SORTS,
  type AiSlotEffort,
  type StoryGuideListDirection,
  type StoryGuideListSort,
  type StoryGuideBuildKind,
  type StoryGuideBuildRequest,
  type StoryGuideCopiesChoice,
  type StoryGuideDeleteAllRequest,
  type StoryGuideExportFixes,
  type StoryGuideFileRequest,
  type StoryGuideFixesChoice,
  type StoryGuideImportBookRequest,
  type StoryGuideImportDecideAllRequest,
  type StoryGuideImportDecision,
  type StoryGuideImportGroup,
  type StoryGuideMatchRequest,
  type StoryGuideRestoreRequest,
  type StoryGuideSpeedResetRequest,
} from '@bookorbit/types';

import { BulkQuerySelectionDto, type BulkSelectionDto } from '../../../common/dto/bulk-selection.dto';

const MAX_ID = 2_147_483_647;
const MAX_OFFSET = 1_000_000;
const FIXES_CHOICES: readonly StoryGuideFixesChoice[] = ['keep', 'delete'];
const COPIES_CHOICES: readonly StoryGuideCopiesChoice[] = ['all', 'this'];

/** `?fileId=` on status and delete: the book file the guide is for; absent picks the book's first. */
export class StoryGuideFileQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_ID)
  fileId?: number;
}

export class StoryGuideDeleteQueryDto extends StoryGuideFileQueryDto {
  /** Fixes managers made to this guide: kept for a rebuild, or deleted with it. */
  @IsOptional()
  @IsIn(FIXES_CHOICES)
  fixes?: StoryGuideFixesChoice;

  /** Every copy that has the guide, unless only this one is meant. */
  @IsOptional()
  @IsIn(COPIES_CHOICES)
  copies?: StoryGuideCopiesChoice;
}

export class StoryGuideFileDto implements StoryGuideFileRequest {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_ID)
  fileId?: number;
}

export class StoryGuideBuildDto extends StoryGuideFileDto implements StoryGuideBuildRequest {
  @IsIn(AI_JOB_KINDS)
  kind!: StoryGuideBuildKind;
}

/** The answer to a guide the status offers. */
export class StoryGuideMatchDto extends StoryGuideFileDto implements StoryGuideMatchRequest {
  @IsBoolean()
  use!: boolean;
}

export class StoryGuideDeleteAllDto implements StoryGuideDeleteAllRequest {
  @IsIn(FIXES_CHOICES)
  fixes!: StoryGuideFixesChoice;

  @IsInt()
  @Min(0)
  @Max(MAX_ID)
  count!: number;
}

/** `?format=1` or `?format=1,2`: the payload formats the caller reads. */
export class StoryGuideContentQueryDto {
  /** The payload formats the caller reads; absent means 1. */
  @IsOptional()
  @Matches(/^[1-9][0-9]{0,2}(,[1-9][0-9]{0,2}){0,9}$/, { message: 'format must list payload format numbers, such as 1 or 1,2' })
  format?: string;
}

export class StoryGuideSpeedResetDto implements StoryGuideSpeedResetRequest {
  @IsInt()
  @Min(1)
  @Max(MAX_ID)
  connectionId!: number;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  model!: string;

  @IsOptional()
  @IsIn(AI_SLOT_EFFORTS)
  effort?: AiSlotEffort;
}

/** `GET admin/ai/features/story-guides/guides`: a page of stored guides, newest first unless asked otherwise. */
export class StoryGuideListQueryDto {
  /** Part of a book title. */
  @IsOptional()
  @IsString()
  @MaxLength(STORY_GUIDE_LIST_MAX_QUERY)
  q?: string;

  @IsOptional()
  @IsIn(STORY_GUIDE_LIST_SORTS)
  sort?: StoryGuideListSort = 'built';

  @IsOptional()
  @IsIn(STORY_GUIDE_LIST_DIRECTIONS)
  direction?: StoryGuideListDirection = 'desc';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_OFFSET)
  offset?: number = 0;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(STORY_GUIDE_LIST_MAX_LIMIT)
  limit?: number = 50;
}

const EXPORT_FIXES: readonly StoryGuideExportFixes[] = ['include', 'skip'];
/** The hash of a stored guide. */
const TAG = /^[0-9a-f]{64}$/;

export class StoryGuideExportQueryDto extends StoryGuideFileQueryDto {
  /** The guide's fixes for everyone go with it unless they are left out. */
  @IsOptional()
  @IsIn(EXPORT_FIXES)
  fixes?: StoryGuideExportFixes;
}

export class StoryGuideRestoreDto extends StoryGuideFileDto implements StoryGuideRestoreRequest {
  @Matches(TAG)
  tag!: string;
}

/** `?bookId=&fileId=` on an upload: the book the guide is for, or none for whichever it fits. With files sent together, `batchId` and how many. */
export class StoryGuideImportQueryDto extends StoryGuideFileQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_ID)
  bookId?: number;

  /** Any new UUID, the same for each of the files. */
  @IsOptional()
  @IsUUID()
  batchId?: string;

  @ValidateIf((dto: StoryGuideImportQueryDto) => dto.batchId !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_OFFSET)
  files?: number;
}

export class StoryGuideImportListQueryDto {
  /** Absent, only the numbers are answered. */
  @IsOptional()
  @IsIn(STORY_GUIDE_IMPORT_GROUPS)
  group?: StoryGuideImportGroup;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_OFFSET)
  offset?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(STORY_GUIDE_IMPORT_PAGE_MAX)
  limit?: number;
}

export class StoryGuideImportGroupDto {
  @IsIn(STORY_GUIDE_IMPORT_GROUPS)
  group!: StoryGuideImportGroup;
}

export class StoryGuideImportDecideAllDto implements StoryGuideImportDecideAllRequest {
  @IsBoolean()
  use!: boolean;

  @IsISO8601({ strict: true })
  asOf!: string;
}

/** The guides of some books, chosen as `BulkSelectionDto` chooses them, or with `all` every guide. */
export class StoryGuideExportManyDto implements BulkSelectionDto {
  @ValidateIf((dto: StoryGuideExportManyDto) => !dto.query && !dto.all)
  @IsArray()
  @ArrayNotEmpty()
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(MAX_ID, { each: true })
  bookIds?: number[];

  @IsOptional()
  @ValidateNested()
  @Type(() => BulkQuerySelectionDto)
  query?: BulkQuerySelectionDto;

  @IsOptional()
  @Equals(true)
  all?: true;

  @IsOptional()
  @IsIn(EXPORT_FIXES)
  fixes?: StoryGuideExportFixes;
}

export class StoryGuideImportBookDto extends StoryGuideFileDto implements StoryGuideImportBookRequest {
  @IsInt()
  @Min(1)
  @Max(MAX_ID)
  bookId!: number;
}

export class StoryGuideImportDecisionDto implements StoryGuideImportDecision {
  @IsBoolean()
  use!: boolean;

  /** The guide that was compared, or null when the book had none. */
  @ValidateIf((dto: StoryGuideImportDecisionDto) => dto.tag !== null)
  @Matches(TAG)
  tag!: string | null;
}
