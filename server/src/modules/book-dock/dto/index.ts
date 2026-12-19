import {
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
  type ValidationArguments,
  registerDecorator,
  type ValidationOptions,
  type ValidatorConstraintInterface,
  ValidatorConstraint,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  BOOK_SORT_TITLE_MAX_LENGTH,
  MAX_EXTERNAL_PROVIDER_LINK_LENGTH,
  SERIES_INDEX_MAX_LENGTH,
  SERIES_INDEX_PATTERN,
  type MetadataProviderKey,
  type SeriesIndex,
} from '@bookorbit/types';
import { IsExternalProviderMap } from '../../../common/decorators/is-external-provider-map.decorator';
import { IsMetadataProviderKey } from '../../../common/decorators/is-metadata-provider-key.decorator';
import { NormalizeIdentifier } from '../../../common/decorators/normalize-identifier.decorator';
import { IsBookDockFilter, IsBookDockHoldFilter } from './book-dock-filter';

@ValidatorConstraint({ name: 'hasCompleteDefaultDestination', async: false })
class HasCompleteDefaultDestinationConstraint implements ValidatorConstraintInterface {
  validate(_: unknown, args?: ValidationArguments): boolean {
    const dto = args?.object as FinalizeBookDockDto | undefined;
    if (!dto) return false;
    return (dto.defaultLibraryId === undefined) === (dto.defaultFolderId === undefined);
  }

  defaultMessage(): string {
    return 'defaultLibraryId and defaultFolderId must either both be provided or both be omitted';
  }
}

function HasCompleteDefaultDestination(options?: ValidationOptions) {
  return function (constructor: new (...args: unknown[]) => unknown) {
    registerDecorator({
      name: 'hasCompleteDefaultDestination',
      target: constructor,
      propertyName: '',
      options,
      constraints: [],
      validator: HasCompleteDefaultDestinationConstraint,
    });
  };
}

@ValidatorConstraint({ name: 'hasFinalizeSelection', async: false })
class HasFinalizeSelectionConstraint implements ValidatorConstraintInterface {
  validate(_: unknown, args?: ValidationArguments): boolean {
    const dto = args?.object as FinalizeBookDockDto | undefined;
    if (!dto) return false;
    return dto.selectAll === true || (dto.fileIds?.length ?? 0) > 0;
  }

  defaultMessage(): string {
    return 'fileIds must contain at least one id, or selectAll must be true';
  }
}

/**
 * A finalize request naming no files used to answer 200 with an empty result, which reads as
 * "nothing was ready to file" rather than "nothing was asked for". Rejecting it keeps the two apart.
 */
function HasFinalizeSelection(options?: ValidationOptions) {
  return function (constructor: new (...args: unknown[]) => unknown) {
    registerDecorator({
      name: 'hasFinalizeSelection',
      target: constructor,
      propertyName: '',
      options,
      constraints: [],
      validator: HasFinalizeSelectionConstraint,
    });
  };
}

class BookDockAudiobookChapterDto {
  @IsString() title!: string;
  @IsInt() @Min(0) startMs!: number;
  @IsOptional() @IsInt() @Min(0) durationMs?: number | null;
}

class BookDockSeriesMembershipDto {
  @IsString() @MaxLength(500) seriesName!: string;
  @IsOptional() @IsString() @MaxLength(SERIES_INDEX_MAX_LENGTH) @Matches(SERIES_INDEX_PATTERN) seriesIndex?: SeriesIndex | null;
}

class BookDockCommunityRatingDto {
  @IsMetadataProviderKey() provider!: MetadataProviderKey;
  @IsNumber() @Min(0) @Max(5) rating!: number;
  @IsOptional() @IsInt() @Min(0) ratingCount?: number | null;
}

class BookDockComicMetadataDto {
  @IsOptional() @IsString() @MaxLength(50) issueNumber?: string;
  @IsOptional() @IsString() @MaxLength(500) volumeName?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) pencillers?: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) inkers?: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) colorists?: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) letterers?: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) coverArtists?: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) characters?: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) teams?: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) locations?: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) storyArcs?: string[];
}

export class BookDockMetadataFieldsDto {
  @IsOptional() @IsString() @MaxLength(BOOK_SORT_TITLE_MAX_LENGTH) sortTitle?: string | null;

  @IsOptional() @IsString() @MaxLength(1000) title?: string | null;
  @IsOptional() @IsString() @MaxLength(1000) subtitle?: string | null;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsString() @MaxLength(500) publisher?: string | null;
  @IsOptional() @IsString() @MaxLength(100) language?: string | null;
  @NormalizeIdentifier() @IsOptional() @IsString() @MaxLength(10) isbn10?: string | null;
  @NormalizeIdentifier() @IsOptional() @IsString() @MaxLength(13) isbn13?: string | null;
  @IsOptional() @IsString() @MaxLength(500) seriesName?: string | null;
  @IsOptional() @IsString() coverUrl?: string;
  @IsOptional() @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) publishedDate?: string | null;
  @IsOptional() @IsInt() @Min(1000) @Max(2200) publishedYear?: number | null;
  @IsOptional() @IsInt() @Min(1000) @Max(2200) originalPublishedYear?: number | null;
  @IsOptional() @IsInt() @Min(0) pageCount?: number | null;
  @IsOptional() @IsString() @MaxLength(SERIES_INDEX_MAX_LENGTH) @Matches(SERIES_INDEX_PATTERN) seriesIndex?: SeriesIndex | null;
  @IsOptional() @IsArray() @IsString({ each: true }) authors?: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) genres?: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) tags?: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) narrators?: string[];
  @IsOptional() @IsInt() @Min(0) durationSeconds?: number | null;
  @IsOptional() @IsBoolean() abridged?: boolean | null;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => BookDockAudiobookChapterDto) chapters?: BookDockAudiobookChapterDto[] | null;
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BookDockSeriesMembershipDto)
  seriesMemberships?: BookDockSeriesMembershipDto[] | null;
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BookDockCommunityRatingDto)
  communityRatings?: BookDockCommunityRatingDto[] | null;
  @NormalizeIdentifier() @IsOptional() @IsString() @MaxLength(50) googleBooksId?: string | null;
  @NormalizeIdentifier() @IsOptional() @IsString() @MaxLength(50) goodreadsId?: string | null;
  @NormalizeIdentifier() @IsOptional() @IsString() @MaxLength(20) amazonId?: string | null;
  @NormalizeIdentifier() @IsOptional() @IsString() @MaxLength(255) hardcoverId?: string | null;
  @NormalizeIdentifier() @IsOptional() @IsString() @MaxLength(50) hardcoverEditionId?: string | null;
  @NormalizeIdentifier() @IsOptional() @IsString() @MaxLength(50) openLibraryId?: string | null;
  @NormalizeIdentifier() @IsOptional() @IsString() @MaxLength(50) itunesId?: string | null;
  @NormalizeIdentifier() @IsOptional() @IsString() @MaxLength(20) audibleId?: string | null;
  @NormalizeIdentifier() @IsOptional() @IsString() @MaxLength(50) librofmId?: string | null;
  @NormalizeIdentifier() @IsOptional() @IsString() @MaxLength(255) koboId?: string | null;
  @NormalizeIdentifier() @IsOptional() @IsString() @MaxLength(50) comicvineId?: string | null;
  @NormalizeIdentifier() @IsOptional() @IsString() @MaxLength(50) ranobedbId?: string | null;
  @NormalizeIdentifier() @IsOptional() @IsString() @MaxLength(512) lubimyczytacId?: string | null;
  @NormalizeIdentifier() @IsOptional() @IsString() @MaxLength(20) aladinId?: string | null;
  @IsOptional() @IsExternalProviderMap(512) externalProviderIds?: Record<string, string> | null;
  @IsOptional() @IsExternalProviderMap(MAX_EXTERNAL_PROVIDER_LINK_LENGTH) externalProviderLinks?: Record<string, string> | null;
  @IsOptional() @ValidateNested() @Type(() => BookDockComicMetadataDto) comicMetadata?: BookDockComicMetadataDto | null;
}

export class UpdateBookDockFileDto {
  @IsOptional()
  @ValidateNested()
  @Type(() => BookDockMetadataFieldsDto)
  selectedMetadata?: BookDockMetadataFieldsDto;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  targetLibraryId?: number | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  targetFolderId?: number | null;
}

class FinalizeJoinBookDto {
  @IsInt()
  @Min(1)
  bookId!: number;
}

class FinalizeOverrideDto {
  @IsInt()
  fileId: number;

  @IsOptional()
  @IsInt()
  libraryId?: number;

  @IsOptional()
  @IsInt()
  folderId?: number;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  targetFileName?: string;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => FinalizeJoinBookDto)
  joinBook?: FinalizeJoinBookDto;
}

@HasCompleteDefaultDestination()
@HasFinalizeSelection()
export class FinalizeBookDockDto {
  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  fileIds?: number[];

  @IsOptional()
  @IsBoolean()
  selectAll?: boolean;

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  excludedIds?: number[];

  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsBoolean()
  needsReview?: boolean;

  @IsOptional()
  @IsBoolean()
  readyToFile?: boolean;

  @IsBookDockFilter()
  dock?: string;

  @IsBookDockHoldFilter()
  hold?: string;

  @IsOptional()
  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  defaultLibraryId?: number;

  @IsOptional()
  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  defaultFolderId?: number;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => FinalizeOverrideDto)
  overrides?: FinalizeOverrideDto[];
}

export class BulkDiscardDto {
  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  fileIds?: number[];

  @IsOptional()
  @IsBoolean()
  selectAll?: boolean;

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  excludedIds?: number[];

  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsBoolean()
  needsReview?: boolean;

  @IsOptional()
  @IsBoolean()
  readyToFile?: boolean;

  @IsBookDockFilter()
  dock?: string;

  @IsBookDockHoldFilter()
  hold?: string;
}

export class PreviewNamesDto {
  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  fileIds?: number[];

  @IsOptional()
  @IsBoolean()
  selectAll?: boolean;

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  excludedIds?: number[];

  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsBoolean()
  needsReview?: boolean;

  @IsOptional()
  @IsBoolean()
  readyToFile?: boolean;

  @IsBookDockFilter()
  dock?: string;

  @IsBookDockHoldFilter()
  hold?: string;

  @IsOptional()
  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  defaultLibraryId?: number;
}

export class BulkRetryFetchDto {
  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  fileIds?: number[];

  @IsOptional()
  @IsBoolean()
  selectAll?: boolean;

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  excludedIds?: number[];

  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsBoolean()
  needsReview?: boolean;

  @IsOptional()
  @IsBoolean()
  readyToFile?: boolean;

  @IsBookDockFilter()
  dock?: string;

  @IsBookDockHoldFilter()
  hold?: string;
}

export class BulkApplyFetchedDto {
  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  fileIds?: number[];

  @IsOptional()
  @IsBoolean()
  selectAll?: boolean;

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  excludedIds?: number[];

  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsBoolean()
  needsReview?: boolean;

  @IsOptional()
  @IsBoolean()
  readyToFile?: boolean;

  @IsBookDockFilter()
  dock?: string;

  @IsBookDockHoldFilter()
  hold?: string;
}

export class BulkSetTargetDto {
  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  fileIds?: number[];

  @IsOptional()
  @IsBoolean()
  selectAll?: boolean;

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  excludedIds?: number[];

  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsBoolean()
  needsReview?: boolean;

  @IsOptional()
  @IsBoolean()
  readyToFile?: boolean;

  @IsBookDockFilter()
  dock?: string;

  @IsBookDockHoldFilter()
  hold?: string;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  targetLibraryId?: number | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  targetFolderId?: number | null;
}

export class SelectionSummaryDto {
  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  fileIds?: number[];

  @IsOptional()
  @IsBoolean()
  selectAll?: boolean;

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  excludedIds?: number[];

  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsBoolean()
  needsReview?: boolean;

  @IsOptional()
  @IsBoolean()
  readyToFile?: boolean;

  @IsBookDockFilter()
  dock?: string;

  @IsBookDockHoldFilter()
  hold?: string;
}

export class BulkEditBookDockDto {
  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  fileIds?: number[];

  @IsOptional()
  @IsBoolean()
  selectAll?: boolean;

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  excludedIds?: number[];

  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsBoolean()
  needsReview?: boolean;

  @IsOptional()
  @IsBoolean()
  readyToFile?: boolean;

  @IsBookDockFilter()
  dock?: string;

  @IsBookDockHoldFilter()
  hold?: string;

  @ValidateNested()
  @IsObject()
  @Type(() => BookDockMetadataFieldsDto)
  fields: BookDockMetadataFieldsDto;

  @IsArray()
  @IsString({ each: true })
  enabledFields: string[];

  @IsBoolean()
  mergeArrays: boolean;
}
