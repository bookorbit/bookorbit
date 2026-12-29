import { PathService } from '../path/path.service';
import { BookChangesService } from '../../common/book-changes/book-changes.service';
import { libraryFilePolicy, readOnlyLibraryError } from '../../common/services/library-file-policy';
import { ReadingAttemptEventsService } from '../user-book-status/reading-attempt-events.service';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { lstat, mkdtemp, rm, stat, rename } from 'fs/promises';
import { and, inArray, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import { MAX_BOOK_QUERY_OFFSET_ROWS, isBookQueryOffsetWithinLimit } from '../../common/constants/pagination.constants';
import { audiobookLayout, chapterProvenance, normalizeAudiobookChapters, playbackChapters } from '../../common/utils/audiobook-chapters.utils';
import { coverFetchInputs, resolveIsAudiobook, resolveSearchMediaKind } from '../../common/utils/book-media.utils';
import { issueDateColumns, toBookIssue } from '../../common/utils/published-date-precision.utils';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { isUniqueViolation } from '../../common/utils/db-error.utils';
import { pathsReferToSameEntry } from '../../common/utils/path-identity.utils';
import { chunk, mapWithConcurrency } from '../../common/utils/batch.utils';
import { ConcurrencyLimiter } from '../../common/utils/concurrency-limiter';
import { currentRequestSignal } from '../../common/utils/request-abort.utils';
import { ratingColumns } from '../../common/utils/rating.utils';
import type { CawpileInput } from '../../common/utils/cawpile.utils';
import { SelfWriteRegistry } from '../../common/services/self-write-registry.service';
import { FileLockService, bookOperationLockKey } from '../../common/services/file-lock.service';
import { selectPrimaryFile } from '../../common/utils/primary-file-selection.utils';
import { normalizeMetadataText, normalizeMetadataTextKey } from '../../common/utils/metadata-text-normalize.utils';
import { compareBookFilePaths } from '../../common/utils/audio-track-order.utils';
import { isOriginalPublishedYear, normalizePublishedDate, publishedYearFromDateKey } from '../../common/utils/published-date.utils';
import { buildPatternTokens } from '../../common/utils/pattern-tokens.utils';
import { SeriesExpectedCountService } from '../../common/services/series-expected-count.service';
import { SeriesMembershipService } from '../../common/services/series-membership.service';
import { isDateKey, resolveTimeZone, toDateKeyInTimeZone, toTimeZoneStartOfDay } from '../../common/utils/timezone.utils';
import { extractEpubMetadata } from '../metadata/lib/epub';
import { extractAudioMetadata } from '../metadata/extractors/audio.extractor';
import { extractCbzMetadata, extractCbrMetadata, extractCb7Metadata } from '../metadata/lib/cbz-metadata';
import { parseFb2File } from '../metadata/lib/fb2-parser';
import { parseMobiFile } from '../metadata/lib/mobi-parser';
import { parsePdfFile, type PdfParseWarning } from '../metadata/lib/pdf-parser';
import { basename, dirname, extname, join, relative } from 'path';
import { tmpdir } from 'os';

import {
  BOOK_FILTER_FORMATS,
  BOOK_MERGED_ERROR_CODE,
  BOOK_METADATA_LOCK_FIELDS,
  DEFAULT_DOWNLOAD_PATTERN,
  DEFAULT_TITLE_ORDER_MODE,
  COVER_MEDIA,
  DEFAULT_FORMAT_PRIORITY,
  MetadataProviderKey,
  Permission,
  cawpileScore,
  cawpileStars,
  customSortFieldIds,
  hasCollectionScopedSort,
  isAudioFormat,
  isMetadataProviderKeySyntax,
  isSortField,
  jumpRailStrategyForSort,
  resolveUploadPath,
} from '@bookorbit/types';
import type {
  AccessLevel,
  AudiobookChapter,
  AudiobookChapterSource,
  AudioCoverEmbedResult,
  BookCard,
  BookCommunityRating,
  BookDetailReadAloudSyncDeferral,
  BookKoboState,
  BookListingRef,
  BookMetadataRefreshPreviewFields,
  BookMetadataRefreshPreviewResponse,
  MetadataCacheUsage,
  BookMetadataLockField,
  BookDeletionAuditMeta,
  BookQuery,
  BookWriteAndRenameResult,
  BooksPage,
  CustomMetadataFieldTypeMap,
  CoverImageSize,
  CoverMedium,
  FileRenameResult,
  GroupRule,
  JumpBucketsResponse,
  JumpBucketsQuery,
  LibraryBookFacets,
  MetadataFetchDiagnostics,
  ReadStatus,
  ReadAloudProgressSync,
  ReadAloudProgressSyncMode,
  SortSpec,
  UserBookStatus,
  WriteResult,
  EpubMediaOverlayCapability,
  TitleOrderMode,
} from '@bookorbit/types';
import type { BookIsbnCandidates, ContentFilterRules, LinkedBookSummary } from '@bookorbit/types';
import { assembleBookCards, assembleCollapsedBookCards } from './utils/assemble-book-cards';
import { isCacheableJumpSort, JumpBucketsCache, thinJumpBuckets } from './jump-buckets-cache.service';
import type { RequestUser } from '../../common/types/request-user';
import { UpdateBookFileDto } from './dto/update-book-file.dto';
import { AppSettingsService } from '../app-settings/app-settings.service';
import { BookEmbedderService } from '../embedding/book-embedder.service';
import { UserPreferencesService } from '../user-preferences/user-preferences.service';
import { sortTitleGenerationLanguage } from '../../db/book-sort-title';
import { MetadataService } from '../metadata/metadata.service';
import { MetadataExtractionService } from '../metadata/metadata-extraction.service';
import { MetadataScoreService } from '../metadata-score/metadata-score.service';
import { LibraryService } from '../library/library.service';
import { books } from '../../db/schema';
import { MetadataFetchPipeline, ResolvedMetadataFields, type ExistingMetadataFields } from '../metadata-fetch/metadata-fetch-pipeline';
import type { CacheDirective } from '../../common/provider-cache/provider-cache-spec';
import { splitMetadataIsbn } from '../../common/text-match/isbn-normalize';
import type { MetadataSearchParams } from '../metadata-fetch/providers/metadata-search-params';
import { isExternalProviderIdKey, ProviderIdStore } from '../metadata-fetch/provider-ids/provider-id.store';
import { ProviderRegistry } from '../metadata-fetch/provider-registry';
import { FileRenameService, RENAME_RELEVANT_FIELDS } from '../file-write/file-rename.service';
import { FileWriteService } from '../file-write/file-write.service';
import { NarratorService } from '../narrator/narrator.service';
import { UserBookNoteService } from '../user-book-note/user-book-note.service';
import { UserBookStatusService, type AutoReadingActivity } from '../user-book-status/user-book-status.service';
import {
  ACHIEVEMENT_EVENT_BOOK_HARDCOVER_EDITION_CHANGED,
  ACHIEVEMENT_EVENT_BOOK_RATING_CHANGED,
  AUDIOBOOK_PROGRESS_CHANGED_EVENT,
  AchievementEventsService,
} from '../achievement/achievement-events.service';
import { BookMetadataLockService } from '../book-metadata-lock/book-metadata-lock.service';
import { BookCoverStore, type CoverReadOptions } from '../book-cover-store/book-cover-store.service';
import { selectEmbeddedCoverSources } from '../book-cover-store/cover-sources';
import { CoverSlotReconciler } from '../metadata/cover-slot-reconciler.service';
import { AudiobookChaptersService } from '../audiobook-chapters/audiobook-chapters.service';
import { BookQueryBuilder } from './book-query-builder.service';
import { AudiobookEbookProgressSyncService } from './audiobook-ebook-progress-sync.service';
import type { DeliveryArtifact } from './delivery-artifact.service';
import { DeliverySelectionService } from './delivery-selection.service';
import { AudiolessEpubService } from './audioless-epub.service';
import { attachCardGuides } from './book-card-guides';
import { attachCardLinks } from './book-card-links';
import { BookLinkMembersRepository, toLinkedBookSummary } from './book-link-members.repository';
import { BookListingRegistry, type BookListingQuery, type ResolvedBookListing } from './book-listing.registry';
import { BookRepository } from './book.repository';
import { ComicMetadataRepository } from '../metadata/comic-metadata.repository';
import { CustomMetadataService } from '../custom-metadata/custom-metadata.service';
import { BookDetailDto } from './dto/book-detail.dto';
import type { BulkMetadataField } from './dto/bulk-set-metadata.dto';
import type { BulkEditFieldsDto } from './dto/bulk-edit-metadata.dto';
import type { BulkQuerySelectionDto, BulkSelectionDto } from '../../common/dto/bulk-selection.dto';
import type { MetadataExportDto, MetadataExportFormat, MetadataExportViewType } from './dto/metadata-export.dto';
import type { MetadataExportColumnMode } from './dto/metadata-export-options.dto';
import { SaveProgressDto } from './dto/save-progress.dto';
import { UpsertAudioProgressDto } from './dto/upsert-audio-progress.dto';
import { UpdateBookMetadataDto } from './dto/update-book-metadata.dto';
import { UpdateBookAddedAtDto } from './dto/update-book-added-at.dto';
import { UpdatePersonalNoteDto } from './dto/update-personal-note.dto';
import type { UpdateBookMetadataAndLocksDto } from './dto/update-book-metadata-and-locks.dto';
import { buildBookDetailSupplementalFields } from './utils/build-book-detail-supplemental-fields';
import { validateGroupRule } from './utils/group-rule.validator';
import type { SetStatusDto } from '../user-book-status/dto/set-status.dto';
import { READING_DATE_ERROR_CODES } from '../user-book-status/user-book-status.constants';
import { readEpubAudioTimelineSeconds } from '../reader/epub/epub-audio-timeline';
import { inspectEpubMediaOverlayFields, mediaOverlayCapabilityFromFields } from '../reader/epub/epub-media-overlay-capability';
import { readAloudDurationsMatch } from '../reader/epub/epub-media-overlay-timeline';
import type { AudioSyncFile } from './read-aloud-source-timeline';
import { computeFileHash } from '../scanner/lib/hash';
import { compareCfi } from '../position-converter/cfi.utils';
import { PositionConverterService } from '../position-converter/position-converter.service';
import { BookAliasService } from '../book-alias/book-alias.service';

type SeriesCollapseQueryOptions = {
  seriesSelectionFilter: GroupRule | undefined;
};

type BookQueryExecutionOptions = Partial<SeriesCollapseQueryOptions> & {
  defaultCollectionId?: number;
  /** Who the cards are for. When set, each card lists the linked books this user can see. */
  viewer?: RequestUser;
  /** The where clause names its books, so the query is cheap and does not wait behind whole listings. */
  namesBooks?: boolean;
};

const METADATA_UPDATE_FAILPOINTS = [
  'afterScalarUpdate',
  'afterSeriesMembershipsReplace',
  'afterComicMetadataUpsert',
  'afterAuthorsReplace',
  'afterNarratorsReplace',
  'afterGenresReplace',
  'afterTagsReplace',
  'beforeTransactionCommit',
] as const;

/** An explicit single-book refresh goes live; a provider that fails may still answer from the cache. */
const EXPLICIT_REFRESH_DIRECTIVE: CacheDirective = { policy: 'refresh', allowFallback: true };
/** The most ids one `IN` list takes on the bulk paths. */
const BOOK_ID_QUERY_CHUNK = 1000;
/** Asked of a letter or category rail to get it whole; real rails hold a few dozen buckets. */
const JUMP_RAIL_WHOLE_MAX_BUCKETS = 1000;
const LISTING_CONCURRENCY = 4;
const JUMP_RAIL_KEY_DIALECT = new PgDialect();

/** Why one book of a bulk run was passed over without being worked on. */
export type BulkBookSkipCode = 'not-found' | 'no-access';

export type BulkRefreshMetadataItem =
  { status: 'success'; detail: BookDetailDto } | { status: 'failed'; error: string } | { status: 'skipped'; code: BulkBookSkipCode };

/** `attempted`: at least one unlocked slot had an embedded source. `no-source` and `locked` write nothing. */
export type BulkReExtractCoverItem =
  { status: 'attempted'; updated: boolean } | { status: 'no-source' } | { status: 'locked' } | { status: 'skipped'; code: BulkBookSkipCode };

export type BulkEmbedAudioCoverItem =
  AudioCoverEmbedResult | { status: 'skipped'; code: BulkBookSkipCode; fieldsWritten: string[]; durationMs: number; reason: string };

export type MetadataUpdateFailpoint = (typeof METADATA_UPDATE_FAILPOINTS)[number];
export type ExportScope = 'primary' | 'all' | 'audio';

const NARRATION_PERCENT_TOLERANCE = 5;

/** All a smart scope can ask about progress, so a page turn within a stage changes no count. */
function progressStage(percentage: number | null | undefined): 'unread' | 'inProgress' | 'finished' {
  if (!percentage) return 'unread';
  return percentage < 100 ? 'inProgress' : 'finished';
}

export type BulkEditFieldResult = { updated: number; skippedLocked: number };
export type BulkEditMetadataResult = {
  updatedBooks: number;
  fields: Record<string, BulkEditFieldResult>;
};
const BULK_METADATA_LOCK_FIELD_BY_FIELD: Record<BulkMetadataField, BookMetadataLockField> = {
  seriesName: 'seriesName',
  publisher: 'publisher',
  language: 'language',
  publishedYear: 'publishedYear',
  editionName: 'editionName',
  originalPublishedYear: 'originalPublishedYear',
  authors: 'authors',
  genres: 'genres',
  tags: 'tags',
  narrators: 'narrators',
};

const EXPORT_LIMITS = {
  MAX_BOOKS: 250,
  MAX_FILES: 2000,
  MAX_PROJECTED_BYTES: 8 * 1024 * 1024 * 1024,
  MAX_CONCURRENT_PER_USER: 2,
} as const;

const MAX_DELETION_AUDIT_BOOKS = 25;
const BOOK_DELETION_CONCURRENCY = 8;

type ExportCandidateFile = {
  bookId: number;
  absolutePath: string;
  format: string | null;
  sizeBytes: number | null;
  sortOrder?: number;
  mediaOverlayAvailable: boolean;
};

export type ExportPlan = {
  files: { absolutePath: string; zipPath: string; sizeBytes: number }[];
  projectedBytes: number;
  bookCount: number;
  scope: ExportScope;
  archiveFilename: string;
};

const METADATA_EXPORT_SCHEMA_VERSION = 1 as const;

const METADATA_EXPORT_LIMITS = {
  MAX_ROWS: 100_000,
  MAX_ESTIMATED_BYTES: 120 * 1024 * 1024,
} as const;

const METADATA_EXPORT_EMPTY_MESSAGE = 'No books matched export selection';

type MetadataExportSizeCategory = 'small' | 'medium' | 'large';

type MetadataExportResolvedOptions = {
  includePersonalData: boolean;
  includeFilePaths: boolean;
  includeContextMeta: boolean;
  columnsMode: MetadataExportColumnMode;
  visibleColumns: string[];
  viewType: MetadataExportViewType;
};

type MetadataExportSelectionScope = 'selected' | 'all-matching';

type MetadataExportPreflight = {
  schemaVersion: number;
  rowCount: number;
  estimatedBytes: number;
  sizeCategory: MetadataExportSizeCategory;
  fileName: string;
  scope: MetadataExportSelectionScope;
  format: MetadataExportFormat;
};

type MetadataExportContextMeta = {
  exportedAt: string;
  exportedByUserId: number;
  viewType: MetadataExportViewType;
  scope: MetadataExportSelectionScope;
  format: MetadataExportFormat;
  rowCount: number;
  options: MetadataExportResolvedOptions;
  query?: {
    listing?: BookListingRef;
    libraryId?: number;
    q?: string;
    sort?: { field: string; dir: string }[];
    filterApplied: boolean;
  };
};

type MetadataExportBuildResult = {
  preflight: MetadataExportPreflight;
  content: string;
  contentType: string;
  fileName: string;
};

type MetadataSaveResult = {
  book: BookDetailDto;
  write: WriteResult | null;
  libraryAutoWriteEnabled: boolean;
  rename?: FileRenameResult;
};

type LibraryWriteSettings = {
  readOnly?: boolean;
  fileWriteEnabled: boolean;
  fileRenameEnabled: boolean;
};

type LibraryWriteSettingsLookupResult = {
  settings: LibraryWriteSettings | null;
  writeFailure: WriteResult | null;
};

type PostMetadataSaveMode = 'sync' | 'schedule';

export type ProgressStatusFileContext = {
  bookId: number;
  libraryId: number;
};

/**
 * Format facets are counted disjunctively: without the root-level "format includes any of" rules the
 * chips write, so choosing one format still shows how many books the others hold. Any other format
 * rule, such as an exclusion built in the filter panel, keeps applying. That is only sound when the
 * root joins with AND; under OR, dropping a branch would widen the result rather than relax one
 * dimension.
 */
function withoutRootFormatRules(filter: GroupRule | undefined): GroupRule | undefined {
  if (!filter || filter.join !== 'AND') return filter;
  const rules = filter.rules.filter((rule) => rule.type !== 'rule' || rule.field !== 'format' || rule.operator !== 'includesAny');
  if (rules.length === filter.rules.length) return filter;
  return rules.length > 0 ? { ...filter, rules } : undefined;
}

@Injectable()
export class BookService {
  private readonly logger = new Logger(BookService.name);
  private readonly appDataPath: string;
  private embeddingRun: Promise<void> | null = null;
  private metadataUpdateFailpoint: MetadataUpdateFailpoint | null = null;
  private readonly activeExportCounts = new Map<number, number>();
  /**
   * Shared by every reader's listings and jump rails. Each one sorts the whole matching set, and
   * scrolling sends them in bursts: left unbounded, one reader takes every pooled connection and
   * enough database memory to bring it down.
   */
  private readonly listingLimiter = new ConcurrencyLimiter(LISTING_CONCURRENCY);

  constructor(
    private readonly paths: PathService,
    private readonly bookRepo: BookRepository,
    private readonly libraryService: LibraryService,
    private readonly queryBuilder: BookQueryBuilder,
    private readonly metadataService: MetadataService,
    private readonly scoreService: MetadataScoreService,
    private readonly pipeline: MetadataFetchPipeline,
    private readonly config: ConfigService,
    private readonly appSettings: AppSettingsService,
    private readonly userBookStatusService: UserBookStatusService,
    private readonly userBookNoteService: UserBookNoteService,
    private readonly narratorService: NarratorService,
    private readonly comicMetadataService: ComicMetadataRepository,
    private readonly customMetadataService: CustomMetadataService,
    private readonly bookMetadataLockService: BookMetadataLockService,
    private readonly coverStore: BookCoverStore,
    private readonly selfWriteRegistry: SelfWriteRegistry,
    private readonly fileLocks: FileLockService,
    @Optional() private readonly embedder: BookEmbedderService,
    @Optional() private readonly fileWriteService: FileWriteService,
    @Optional() private readonly fileRenameService: FileRenameService,
    @Optional() private readonly achievementEvents: AchievementEventsService,
    @Optional() private readonly seriesMemberships?: SeriesMembershipService,
    @Optional() private readonly seriesExpectedCount?: SeriesExpectedCountService,
    @Optional() private readonly audiobookEbookProgressSync?: AudiobookEbookProgressSyncService,
    @Optional() private readonly audiolessEpubService?: AudiolessEpubService,
    @Optional() private readonly coverReconciler?: CoverSlotReconciler,
    @Optional() private readonly readingAttemptEvents?: ReadingAttemptEventsService,
    @Optional() private readonly deliverySelection?: DeliverySelectionService,
    @Optional() private readonly metadataExtraction?: MetadataExtractionService,
    @Optional() private readonly positionConverter?: PositionConverterService,
    @Optional() private readonly audiobookChapters?: AudiobookChaptersService,
    @Optional() private readonly providerIdStore?: ProviderIdStore,
    @Optional() private readonly providerRegistry?: ProviderRegistry,
    @Optional() private readonly bookAlias?: BookAliasService,
    @Optional() private readonly linkMembers?: BookLinkMembersRepository,
    @Optional() private readonly bookChanges?: BookChangesService,
    @Optional() private readonly jumpBucketsCache?: JumpBucketsCache,
    @Optional() private readonly userPreferences?: UserPreferencesService,
    @Optional() private readonly listings?: BookListingRegistry,
  ) {
    this.appDataPath = this.config.get<string>('storage.appDataPath')!;
  }

  private isSuperuser(user: RequestUser): boolean {
    return user.isSuperuser;
  }

  private contentFiltersFor(user: RequestUser): ContentFilterRules | undefined {
    return this.isSuperuser(user) ? undefined : user.contentFilters;
  }

  private hasPermission(user: RequestUser, permissionName: Permission): boolean {
    return user.isSuperuser || user.permissions.includes(permissionName);
  }

  private async checkBookPassesContentFilters(bookId: number, contentFilters: ContentFilterRules): Promise<boolean> {
    return this.bookRepo.checkBookPassesContentFilters(bookId, contentFilters);
  }

  private isMissingFilesystemEntry(err: unknown): boolean {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    return code === 'ENOENT' || code === 'ENOTDIR';
  }

  private async verifyLibraryAccessForBookIds(
    bookIds: number[],
    user: RequestUser,
    required: AccessLevel = 'viewer',
    contentFilters: ContentFilterRules | undefined = this.contentFiltersFor(user),
  ): Promise<{ id: number; libraryId: number }[]> {
    const uniqueBookIds = [...new Set(bookIds)];
    const rows: { id: number; libraryId: number }[] = [];
    for (const ids of chunk(uniqueBookIds, BOOK_ID_QUERY_CHUNK)) {
      rows.push(
        ...(contentFilters ? await this.bookRepo.findLibraryIdsByBookIds(ids, contentFilters) : await this.bookRepo.findLibraryIdsByBookIds(ids)),
      );
    }
    if (rows.length !== uniqueBookIds.length) {
      throw new NotFoundException('One or more books were not found');
    }
    await this.verifyLibraryAccessLevels(
      rows.map((row) => row.libraryId),
      user,
      required,
    );
    return rows;
  }

  private async verifyLibraryAccessLevels(libraryIds: number[], user: RequestUser, required: AccessLevel): Promise<void> {
    await mapWithConcurrency([...new Set(libraryIds)], 8, (libraryId) =>
      required === 'viewer' ? this.libraryService.verifyAccess(user, libraryId) : this.libraryService.verifyAccessLevel(user, libraryId, required),
    );
  }

  private collectExistingProviderIds(meta: {
    googleBooksId?: string | null;
    goodreadsId?: string | null;
    amazonId?: string | null;
    hardcoverId?: string | null;
    hardcoverEditionId?: string | null;
    openLibraryId?: string | null;
    itunesId?: string | null;
    audibleId?: string | null;
    librofmId?: string | null;
    koboId?: string | null;
    comicvineId?: string | null;
    ranobedbId?: string | null;
    lubimyczytacId?: string | null;
    aladinId?: string | null;
  }): Partial<Record<MetadataProviderKey, string>> {
    const providerIds: Partial<Record<MetadataProviderKey, string>> = {};
    if (meta.googleBooksId) providerIds[MetadataProviderKey.GOOGLE] = meta.googleBooksId;
    if (meta.goodreadsId) providerIds[MetadataProviderKey.GOODREADS] = meta.goodreadsId;
    if (meta.amazonId) providerIds[MetadataProviderKey.AMAZON] = meta.amazonId;
    if (meta.hardcoverId) providerIds[MetadataProviderKey.HARDCOVER] = meta.hardcoverId;
    if (meta.openLibraryId) providerIds[MetadataProviderKey.OPEN_LIBRARY] = meta.openLibraryId;
    if (meta.itunesId) providerIds[MetadataProviderKey.ITUNES] = meta.itunesId;
    if (meta.audibleId) providerIds[MetadataProviderKey.AUDIBLE] = meta.audibleId;
    if (meta.librofmId) providerIds[MetadataProviderKey.LIBROFM] = meta.librofmId;
    if (meta.koboId) providerIds[MetadataProviderKey.KOBO] = meta.koboId;
    if (meta.comicvineId) providerIds[MetadataProviderKey.COMICVINE] = meta.comicvineId;
    if (meta.ranobedbId) providerIds[MetadataProviderKey.RANOBEDB] = meta.ranobedbId;
    if (meta.lubimyczytacId) providerIds[MetadataProviderKey.LUBIMYCZYTAC] = meta.lubimyczytacId;
    if (meta.aladinId) providerIds[MetadataProviderKey.ALADIN] = meta.aladinId;
    return providerIds;
  }

  private applyResolvedProviderIds(
    dto: Pick<
      UpdateBookMetadataDto,
      | 'googleBooksId'
      | 'goodreadsId'
      | 'amazonId'
      | 'hardcoverId'
      | 'hardcoverEditionId'
      | 'openLibraryId'
      | 'itunesId'
      | 'audibleId'
      | 'librofmId'
      | 'koboId'
      | 'comicvineId'
      | 'ranobedbId'
      | 'lubimyczytacId'
      | 'aladinId'
      | 'externalProviderIds'
    >,
    providerIds: Partial<Record<MetadataProviderKey, string>>,
  ): void {
    const external = Object.entries(providerIds).filter(([key, value]) => value && isExternalProviderIdKey(key));
    if (external.length > 0) dto.externalProviderIds = { ...dto.externalProviderIds, ...Object.fromEntries(external) };
    if (providerIds[MetadataProviderKey.GOOGLE]) dto.googleBooksId = providerIds[MetadataProviderKey.GOOGLE];
    if (providerIds[MetadataProviderKey.GOODREADS]) dto.goodreadsId = providerIds[MetadataProviderKey.GOODREADS];
    if (providerIds[MetadataProviderKey.AMAZON]) dto.amazonId = providerIds[MetadataProviderKey.AMAZON];
    if (providerIds[MetadataProviderKey.HARDCOVER]) dto.hardcoverId = providerIds[MetadataProviderKey.HARDCOVER];
    if (providerIds[MetadataProviderKey.OPEN_LIBRARY]) dto.openLibraryId = providerIds[MetadataProviderKey.OPEN_LIBRARY];
    if (providerIds[MetadataProviderKey.ITUNES]) dto.itunesId = providerIds[MetadataProviderKey.ITUNES];
    if (providerIds[MetadataProviderKey.AUDIBLE]) dto.audibleId = providerIds[MetadataProviderKey.AUDIBLE];
    if (providerIds[MetadataProviderKey.LIBROFM]) dto.librofmId = providerIds[MetadataProviderKey.LIBROFM];
    if (providerIds[MetadataProviderKey.KOBO]) dto.koboId = providerIds[MetadataProviderKey.KOBO];
    if (providerIds[MetadataProviderKey.COMICVINE]) dto.comicvineId = providerIds[MetadataProviderKey.COMICVINE];
    if (providerIds[MetadataProviderKey.RANOBEDB]) dto.ranobedbId = providerIds[MetadataProviderKey.RANOBEDB];
    if (providerIds[MetadataProviderKey.LUBIMYCZYTAC]) dto.lubimyczytacId = providerIds[MetadataProviderKey.LUBIMYCZYTAC];
    if (providerIds[MetadataProviderKey.ALADIN]) dto.aladinId = providerIds[MetadataProviderKey.ALADIN];
  }

  private buildMetadataRefreshPreview(
    resolved: ResolvedMetadataFields,
    providerIds: Partial<Record<MetadataProviderKey, string>>,
  ): BookMetadataRefreshPreviewFields {
    const r = resolved as Record<string, unknown>;
    const preview: BookMetadataRefreshPreviewFields = {};

    if (r.title !== undefined) preview.title = r.title as string | null;
    if (r.subtitle !== undefined) preview.subtitle = r.subtitle as string | null;
    if (r.description !== undefined) preview.description = r.description as string | null;
    if (r.authors !== undefined) preview.authors = r.authors as string[];
    if (r.genres !== undefined) preview.genres = r.genres as string[];
    if (r.publisher !== undefined) preview.publisher = r.publisher as string | null;
    if (r.publishedDate !== undefined) preview.publishedDate = r.publishedDate as string | null;
    if (r.publishedYear !== undefined) preview.publishedYear = r.publishedYear as number | null;
    if (r.originalPublishedYear !== undefined) preview.originalPublishedYear = r.originalPublishedYear as number | null;
    if (r.language !== undefined) preview.language = r.language as string | null;
    if (r.pageCount !== undefined) preview.pageCount = r.pageCount as number | null;
    if (r.isbn10 !== undefined) preview.isbn10 = r.isbn10 as string;
    if (r.isbn13 !== undefined) preview.isbn13 = r.isbn13 as string;
    if (r.communityRatings !== undefined) preview.communityRatings = r.communityRatings as BookCommunityRating[];
    if (r.seriesName !== undefined) preview.seriesName = r.seriesName as string | null;
    if (r.seriesIndex !== undefined) preview.seriesIndex = r.seriesIndex as string | null;
    if (r.seriesMemberships !== undefined) preview.seriesMemberships = r.seriesMemberships as BookMetadataRefreshPreviewFields['seriesMemberships'];
    if (r.coverUrl !== undefined) preview.coverUrl = r.coverUrl as string;
    if (r.audioCoverUrl !== undefined) preview.audioCoverUrl = r.audioCoverUrl as string;
    if (r.hardcoverEditionId !== undefined) preview.hardcoverEditionId = r.hardcoverEditionId as string | null;
    if (r.comicMetadata !== undefined) preview.comicMetadata = r.comicMetadata as BookMetadataRefreshPreviewFields['comicMetadata'];

    if (r.narrators !== undefined || r.duration !== undefined || r.abridged !== undefined || r.chapters !== undefined) {
      preview.audioMetadata = {};
      if (r.narrators !== undefined) preview.audioMetadata.narrators = r.narrators as string[];
      if (r.duration !== undefined) preview.audioMetadata.durationSeconds = r.duration as number | null;
      if (r.abridged !== undefined) preview.audioMetadata.abridged = r.abridged as boolean | null;
      if (r.chapters !== undefined) preview.audioMetadata.chapters = r.chapters as AudiobookChapter[];
    }

    this.applyResolvedProviderIds(preview, providerIds);
    return preview;
  }

  private buildMetadataRefreshPreviewDiagnostics(
    metadata: BookMetadataRefreshPreviewFields,
    diagnostics?: MetadataFetchDiagnostics,
  ): MetadataFetchDiagnostics {
    const resolvedFieldCount = Object.keys(metadata).length;
    const base = diagnostics ?? this.emptyMetadataFetchDiagnostics();
    return {
      ...base,
      resolvedFieldCount,
      reason: resolvedFieldCount > 0 ? null : base.reason,
    };
  }

  private emptyMetadataFetchDiagnostics(): MetadataFetchDiagnostics {
    return {
      reason: 'no_active_providers',
      activeProviders: [],
      fieldRuleProviders: [],
      disabledFieldRuleProviders: [],
      enabledUnreferencedProviders: [],
      throttledProviders: [],
      candidateProviders: [],
      candidateCount: 0,
      resolvedFieldCount: 0,
    };
  }

  /** The page an external id was applied from, else the provider's own URL template. */
  private externalProviderLinks(
    stored: { ids: Partial<Record<string, string>>; links: Partial<Record<string, string>> } | undefined,
  ): Partial<Record<string, string>> {
    const links: Partial<Record<string, string>> = {};
    for (const [key, externalId] of Object.entries(stored?.ids ?? {})) {
      const link = stored?.links[key] ?? (externalId ? this.providerRegistry?.find(key)?.bookUrl?.(externalId) : undefined);
      if (link) links[key] = link;
    }
    return links;
  }

  /**
   * External ids are accepted only for providers registered now. Clearing one is always allowed, so
   * an id left by a provider removed since the editor loaded can still be deleted.
   */
  private externalIdsToWrite(
    dto: UpdateBookMetadataDto,
  ): { ids: Partial<Record<string, string | null>>; links: Partial<Record<string, string | null>> } | null {
    if (!dto.externalProviderIds) return null;
    for (const [key, value] of Object.entries(dto.externalProviderIds)) {
      if (value !== null && !this.providerRegistry?.isExternal(key)) {
        throw new BadRequestException({ message: `Unknown metadata provider: ${key}`, errorCode: 'METADATA_PROVIDER_UNKNOWN' });
      }
    }
    return { ids: dto.externalProviderIds, links: dto.externalProviderLinks ?? {} };
  }

  private normalizeCommunityRatingInputs(
    ratings: UpdateBookMetadataDto['communityRatings'],
  ): Array<{ provider: MetadataProviderKey; rating: number; ratingCount: number | null }> | undefined {
    if (ratings === undefined) return undefined;
    if (!ratings?.length) return [];

    const byProvider = new Map<MetadataProviderKey, { provider: MetadataProviderKey; rating: number; ratingCount: number | null }>();
    for (const item of ratings) {
      if (!isMetadataProviderKeySyntax(item.provider)) continue;
      if (!Number.isFinite(item.rating) || item.rating < 0 || item.rating > 5) continue;

      const ratingCount =
        typeof item.ratingCount === 'number' && Number.isInteger(item.ratingCount) && item.ratingCount >= 0 ? item.ratingCount : null;
      byProvider.set(item.provider, { provider: item.provider, rating: item.rating, ratingCount });
    }

    return [...byProvider.values()];
  }

  private mapCommunityRatingRows(
    rows: readonly { provider: string; rating: number; ratingCount: number | null; updatedAt: Date | null }[],
  ): BookCommunityRating[] {
    return rows
      .filter((row): row is { provider: MetadataProviderKey; rating: number; ratingCount: number | null; updatedAt: Date | null } =>
        isMetadataProviderKeySyntax(row.provider),
      )
      .map((row) => ({
        provider: row.provider,
        rating: row.rating,
        ratingCount: row.ratingCount,
        updatedAt: row.updatedAt?.toISOString() ?? null,
      }));
  }

  private normalizeUpdatePublishedDate(value: string | null | undefined): string | null {
    const normalized = normalizePublishedDate(value);
    if (normalized === undefined) return null;
    if (normalized === null && value !== null && value !== undefined && value.trim() !== '') {
      throw new BadRequestException('Invalid publishedDate value');
    }
    return normalized;
  }

  async verifyBookAccess(bookId: number, user: RequestUser, required: AccessLevel = 'viewer'): Promise<void> {
    const libraryId = await this.bookRepo.findLibraryIdByBookId(bookId);
    if (libraryId === null) throw await this.missingBookError(bookId, user);
    if (!(await this.canSeeBook(bookId, libraryId, user))) throw new NotFoundException(`Book ${bookId} not found`);
    if (required !== 'viewer') await this.libraryService.verifyAccessLevel(user, libraryId, required);
  }

  /**
   * Not found, rather than forbidden. A 403 tells the caller the book exists, and book ids are
   * sequential integers, so the id space can be walked to learn which books a server holds. The
   * upload session routes already answer 404 for another account's session, and the content filter
   * check already answers 404, so a forbidden library is the one denial reason that was disclosing
   * existence. Measured as F-013.
   */
  private async canSeeBook(bookId: number, libraryId: number, user: RequestUser): Promise<boolean> {
    try {
      await this.libraryService.verifyAccess(user, libraryId);
    } catch (error) {
      if (error instanceof ForbiddenException) return false;
      throw error;
    }
    if (!this.isSuperuser(user) && user.contentFilters) {
      return this.checkBookPassesContentFilters(bookId, user.contentFilters);
    }
    return true;
  }

  /**
   * A merged-away id names the book it was merged into, so a client can follow it. Only to a caller
   * who can see that book; anyone else gets the plain 404, which says nothing about either book.
   */
  private async missingBookError(bookId: number, user: RequestUser): Promise<NotFoundException> {
    const targetBookId = (await this.bookAlias?.resolveOne(bookId)) ?? null;
    if (targetBookId !== null) {
      const targetLibraryId = await this.bookRepo.findLibraryIdByBookId(targetBookId);
      if (targetLibraryId !== null && (await this.canSeeBook(targetBookId, targetLibraryId, user))) {
        return new NotFoundException({
          message: 'Book was merged into another book',
          errorCode: BOOK_MERGED_ERROR_CODE,
          errorMeta: { targetBookId },
        });
      }
    }
    return new NotFoundException(`Book ${bookId} not found`);
  }

  setHardcoverEditionIdIfEmpty(bookId: number, hardcoverEditionId: string): Promise<boolean> {
    return this.bookRepo.setHardcoverEditionIdIfEmpty(bookId, hardcoverEditionId);
  }

  async verifyFileAccess(fileId: number, user: RequestUser): Promise<NonNullable<Awaited<ReturnType<BookRepository['findFileById']>>>> {
    const file = await this.bookRepo.findFileById(fileId);
    if (!file) throw new NotFoundException(`No file with id ${fileId}`);
    await this.libraryService.verifyAccess(user, file.libraryId);

    if (!this.isSuperuser(user) && user.contentFilters) {
      const passes = await this.checkBookPassesContentFilters(file.bookId, user.contentFilters);
      if (!passes) throw new NotFoundException(`No file with id ${fileId}`);
    }

    return file;
  }

  async resolveSelectionToIds(dto: BulkSelectionDto, user: RequestUser, required: AccessLevel = 'viewer'): Promise<number[]> {
    if (dto.bookIds && dto.query) {
      throw new BadRequestException('bookIds and query are mutually exclusive');
    }
    if (dto.bookIds) {
      await this.verifyLibraryAccessForBookIds(dto.bookIds, user, required);
      return dto.bookIds;
    }
    if (dto.query) {
      let accessibleLibraryIds = await this.libraryService.findAccessibleLibraryIds(user);
      const timeZone = this.resolveUserTimeZone(user);
      if (dto.query.libraryId !== undefined) {
        if (!accessibleLibraryIds.includes(dto.query.libraryId)) {
          throw new ForbiddenException(`Library ${dto.query.libraryId} is not accessible`);
        }
        accessibleLibraryIds = [dto.query.libraryId];
      }
      const where = this.queryBuilder.buildWhere(dto.query.filter, {
        accessibleLibraryIds,
        implicitLibraryId: dto.query.libraryId,
        userId: user.id,
        q: dto.query.q,
        timeZone,
        contentFilters: this.isSuperuser(user) ? undefined : user.contentFilters,
      });
      if (required !== 'viewer' && !this.isSuperuser(user)) {
        await this.verifyLibraryAccessLevels(await this.bookRepo.findDistinctLibraryIdsByWhere(where), user, required);
      }
      return this.bookRepo.findIdsByWhere(where, dto.query.collapseLinked === true ? { collapseLinkedForUserId: user.id } : {});
    }
    throw new BadRequestException('Either bookIds or query must be provided');
  }

  async verifySelectedBooks(bookIds: number[], user: RequestUser): Promise<void> {
    try {
      await this.verifyLibraryAccessForBookIds(bookIds, user, 'viewer', this.isSuperuser(user) ? undefined : user.contentFilters);
    } catch (error) {
      if (error instanceof ForbiddenException) throw new NotFoundException('One or more books were not found');
      throw error;
    }
  }

  async visibleBookTitles(bookIds: number[], user: RequestUser): Promise<Map<number, string | null>> {
    if (bookIds.length === 0) return new Map();
    const rows = await this.bookRepo.findTitlesByIds(bookIds, await this.accessibleBooksWhere(user));
    return new Map(rows.map(({ id, title }) => [id, title]));
  }

  acquireExportSlot(userId: number): () => void {
    const current = this.activeExportCounts.get(userId) ?? 0;
    if (current >= EXPORT_LIMITS.MAX_CONCURRENT_PER_USER) {
      throw new HttpException(
        `Too many concurrent exports. Limit is ${EXPORT_LIMITS.MAX_CONCURRENT_PER_USER} active exports per user.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    this.activeExportCounts.set(userId, current + 1);
    let released = false;

    return () => {
      if (released) return;
      released = true;
      const next = (this.activeExportCounts.get(userId) ?? 1) - 1;
      if (next <= 0) {
        this.activeExportCounts.delete(userId);
      } else {
        this.activeExportCounts.set(userId, next);
      }
    };
  }

  private resolveMetadataExportOptions(dto: MetadataExportDto): MetadataExportResolvedOptions {
    return {
      includePersonalData: dto.options?.includePersonalData ?? false,
      includeFilePaths: dto.options?.includeFilePaths ?? false,
      includeContextMeta: dto.options?.includeContextMeta ?? true,
      columnsMode: dto.options?.columnsMode ?? 'canonical',
      visibleColumns: dto.options?.visibleColumns ?? [],
      viewType: dto.listing?.kind ?? dto.viewType ?? 'library',
    };
  }

  private resolveMetadataExportScope(dto: BulkSelectionDto): MetadataExportSelectionScope {
    return dto.query ? 'all-matching' : 'selected';
  }

  private resolveMetadataExportFileName(viewType: MetadataExportViewType, scope: MetadataExportSelectionScope, format: MetadataExportFormat): string {
    const date = new Date().toISOString().slice(0, 10);
    return `bookorbit-${viewType}-${scope}-${date}.${format}`;
  }

  private estimateMetadataExportBytes(rowCount: number, format: MetadataExportFormat, options: MetadataExportResolvedOptions): number {
    const basePerRow = format === 'json' ? 1150 : 520;
    const personalExtra = options.includePersonalData ? 160 : 0;
    const pathExtra = options.includeFilePaths ? 260 : 0;
    const contextExtra = options.includeContextMeta ? 2200 : 0;
    return Math.max(0, rowCount * (basePerRow + personalExtra + pathExtra) + contextExtra);
  }

  private resolveMetadataExportSizeCategory(estimatedBytes: number): MetadataExportSizeCategory {
    if (estimatedBytes < 5 * 1024 * 1024) return 'small';
    if (estimatedBytes < 25 * 1024 * 1024) return 'medium';
    return 'large';
  }

  private normalizeExportSort(sort: unknown): BookQuery['sort'] {
    if (!Array.isArray(sort)) return [];
    return sort
      .map((entry) => {
        const rawField = (entry as { field?: unknown })?.field;
        const field = typeof rawField === 'string' && isSortField(rawField) ? rawField : null;
        const dir =
          typeof (entry as { dir?: unknown })?.dir === 'string' ? ((entry as { dir: string }).dir as BookQuery['sort'][number]['dir']) : null;
        if (!field || !dir) return null;
        if (dir !== 'asc' && dir !== 'desc') return null;
        return { field, dir };
      })
      .filter((entry): entry is BookQuery['sort'][number] => entry !== null);
  }

  private async resolveListing(ref: BookListingRef, user: RequestUser, query: BookListingQuery): Promise<ResolvedBookListing | null> {
    if (!this.listings) throw new Error('Book listings are not available');
    return this.listings.resolve(ref, user, query);
  }

  /** Which books an all-matching export covers: those of the page it was asked from, else every one the reader can open. */
  private async resolveAllMatchingExport(
    query: BulkQuerySelectionDto,
    listing: BookListingRef | undefined,
    user: RequestUser,
  ): Promise<Omit<ResolvedBookListing, 'where'> & { where: SQL | undefined }> {
    const sort = this.normalizeExportSort(query.sort);
    if (listing) {
      if (query.libraryId !== undefined) throw new BadRequestException('query.libraryId cannot be combined with a listing');
      const resolved = await this.resolveListing(listing, user, { filter: validateGroupRule(query.filter) ?? undefined, q: query.q, sort });
      if (!resolved) throw new BadRequestException(METADATA_EXPORT_EMPTY_MESSAGE);
      return resolved;
    }

    let accessibleLibraryIds = await this.libraryService.findAccessibleLibraryIds(user);
    if (query.libraryId !== undefined) {
      if (!accessibleLibraryIds.includes(query.libraryId)) {
        throw new ForbiddenException(`Library ${query.libraryId} is not accessible`);
      }
      accessibleLibraryIds = [query.libraryId];
    }
    const where = this.queryBuilder.buildWhere(query.filter, {
      accessibleLibraryIds,
      implicitLibraryId: query.libraryId,
      userId: user.id,
      q: query.q,
      timeZone: this.resolveUserTimeZone(user),
      contentFilters: this.contentFiltersFor(user),
    });
    return { where, sort };
  }

  private async resolveMetadataExportRows(
    dto: MetadataExportDto,
    user: RequestUser,
  ): Promise<{
    rows: BooksPage['items'];
    rowCount: number;
    scope: MetadataExportSelectionScope;
    queryMeta?: MetadataExportContextMeta['query'];
  }> {
    if (dto.query) {
      const { where, sort, defaultCollectionId } = await this.resolveAllMatchingExport(dto.query, dto.listing, user);
      const rowCount = await this.bookRepo.countWhere(where);
      if (rowCount === 0) throw new BadRequestException(METADATA_EXPORT_EMPTY_MESSAGE);
      if (rowCount > METADATA_EXPORT_LIMITS.MAX_ROWS) {
        throw new BadRequestException(`Too many rows selected for metadata export. Limit is ${METADATA_EXPORT_LIMITS.MAX_ROWS}.`);
      }
      const page = await this.executeBooksQuery(
        user.id,
        where,
        {
          filter: dto.query.filter,
          sort,
          pagination: { page: 0, size: rowCount },
          q: dto.query.q,
        },
        { defaultCollectionId },
      );
      return {
        rows: page.items,
        rowCount,
        scope: 'all-matching',
        queryMeta: {
          listing: dto.listing,
          libraryId: dto.query.libraryId,
          q: dto.query.q,
          sort: sort.map((spec) => ({ field: spec.field, dir: spec.dir })),
          filterApplied: !!dto.query.filter,
        },
      };
    }

    const uniqueIds = [...new Set(dto.bookIds ?? [])];
    if (uniqueIds.length === 0) throw new BadRequestException('No books selected for metadata export');
    if (uniqueIds.length > METADATA_EXPORT_LIMITS.MAX_ROWS) {
      throw new BadRequestException(`Too many rows selected for metadata export. Limit is ${METADATA_EXPORT_LIMITS.MAX_ROWS}.`);
    }
    const rows = await this.verifyLibraryAccessForBookIds(uniqueIds, user);
    const foundIds = new Set(rows.map((row) => row.id));
    const missingIds = uniqueIds.filter((id) => !foundIds.has(id));
    if (missingIds.length > 0) {
      throw new BadRequestException(`Some selected books were not found: ${missingIds.join(', ')}`);
    }

    const sort = this.normalizeExportSort(dto.sort);
    // Only a collection's own order needs to know which page the books were picked on.
    const listing = dto.listing && hasCollectionScopedSort(sort) ? await this.resolveListing(dto.listing, user, { sort }) : null;
    const page = await this.executeBooksQuery(
      user.id,
      inArray(books.id, uniqueIds),
      {
        filter: undefined,
        sort,
        pagination: { page: 0, size: uniqueIds.length },
      },
      { defaultCollectionId: listing?.defaultCollectionId, namesBooks: true },
    );
    return {
      rows: page.items,
      rowCount: page.items.length,
      scope: 'selected',
    };
  }

  private async resolveMetadataExportSelectionCount(
    dto: MetadataExportDto,
    user: RequestUser,
  ): Promise<{
    rowCount: number;
    scope: MetadataExportSelectionScope;
  }> {
    if (dto.query) {
      const { where } = await this.resolveAllMatchingExport(dto.query, dto.listing, user);
      const rowCount = await this.bookRepo.countWhere(where);
      if (rowCount === 0) throw new BadRequestException(METADATA_EXPORT_EMPTY_MESSAGE);
      return { rowCount, scope: 'all-matching' };
    }

    const uniqueIds = [...new Set(dto.bookIds ?? [])];
    if (uniqueIds.length === 0) throw new BadRequestException('No books selected for metadata export');
    await this.verifyLibraryAccessForBookIds(uniqueIds, user);
    const rows = await this.bookRepo.findLibraryIdsByBookIds(uniqueIds);
    const foundIds = new Set(rows.map((row) => row.id));
    const missingIds = uniqueIds.filter((id) => !foundIds.has(id));
    if (missingIds.length > 0) {
      throw new BadRequestException(`Some selected books were not found: ${missingIds.join(', ')}`);
    }
    return { rowCount: uniqueIds.length, scope: 'selected' };
  }

  private resolveVisibleExportKeys(visibleColumns: string[], options: MetadataExportResolvedOptions): string[] {
    const keyMap: Record<string, string[]> = {
      title: ['title'],
      subtitle: ['subtitle'],
      authors: ['authors'],
      seriesName: ['seriesName'],
      seriesIndex: ['seriesIndex'],
      publishedDate: ['publishedDate'],
      publishedYear: ['publishedYear'],
      language: ['language'],
      genres: ['genres'],
      tags: ['tags'],
      narrators: ['narrators'],
      publisher: ['publisher'],
      pageCount: ['pageCount'],
      isbn13: ['isbn13'],
      metadataScore: ['metadataScore'],
      addedAt: ['addedAt'],
      updatedAt: ['updatedAt'],
      format: ['primaryFormat', 'formats'],
      fileSize: ['totalFileSizeBytes'],
      rating: ['rating'],
      readingProgress: ['readProgress'],
      finishedAt: ['readFinishedAt'],
      readStatus: ['readStatus'],
    };
    const required = ['bookId', 'libraryId', 'libraryName'];
    const resolved = new Set<string>(required);
    for (const columnId of visibleColumns) {
      for (const key of keyMap[columnId] ?? []) {
        resolved.add(key);
      }
    }
    if (options.includeFilePaths) {
      resolved.add('folderPath');
      resolved.add('filePaths');
    }
    return [...resolved];
  }

  private resolveCanonicalExportKeys(options: MetadataExportResolvedOptions, customKeys: string[] = []): string[] {
    const keys = [
      'bookId',
      'libraryId',
      'libraryName',
      'status',
      'title',
      'subtitle',
      'authors',
      'seriesName',
      'seriesIndex',
      'publishedDate',
      'publishedYear',
      'language',
      'publisher',
      'pageCount',
      'isbn13',
      'hardcoverId',
      'hardcoverEditionId',
      'genres',
      'tags',
      'narrators',
      'metadataScore',
      'hasCover',
      'hasMetadataLocks',
      'lockedFields',
      'addedAt',
      'updatedAt',
      'fileCount',
      'primaryFormat',
      'formats',
      'totalFileSizeBytes',
      'rating',
      'readProgress',
      'readStatus',
      'readStartedAt',
      'readFinishedAt',
      'readUpdatedAt',
      ...customKeys,
    ];
    if (!options.includePersonalData) {
      // Keep schema stable by retaining personal-data fields but emitting null values.
    }
    if (options.includeFilePaths) {
      keys.push('folderPath', 'filePaths');
    }
    return keys;
  }

  private csvCell(value: string | number | boolean | null | undefined): string {
    if (value === null || value === undefined) return '';
    const text = String(value);
    if (!/[",\n]/.test(text)) return text;
    return `"${text.replace(/"/g, '""')}"`;
  }

  private projectExportRow(record: Record<string, unknown>, keys: string[]): Record<string, unknown> {
    const projected: Record<string, unknown> = {};
    for (const key of keys) projected[key] = record[key];
    return projected;
  }

  private serializeCsvRows(rows: Record<string, unknown>[], keys: string[], meta: MetadataExportContextMeta, includeContextMeta: boolean): string {
    const lines: string[] = ['\uFEFF'];
    if (includeContextMeta) {
      lines.push(`# schemaVersion=${METADATA_EXPORT_SCHEMA_VERSION}`);
      lines.push(`# exportedAt=${meta.exportedAt}`);
      lines.push(`# viewType=${meta.viewType}`);
      lines.push(`# scope=${meta.scope}`);
      lines.push(`# rowCount=${meta.rowCount}`);
    }
    lines.push(keys.join(','));
    for (const row of rows) {
      const values = keys.map((key) => {
        const value = row[key];
        if (Array.isArray(value)) return this.csvCell(value.join('; '));
        if (value !== null && typeof value === 'object') return this.csvCell(JSON.stringify(value));
        return this.csvCell(value as string | number | boolean | null | undefined);
      });
      lines.push(values.join(','));
    }
    return lines.join('\n');
  }

  async getMetadataExportPreflight(dto: MetadataExportDto, user: RequestUser): Promise<MetadataExportPreflight> {
    const options = this.resolveMetadataExportOptions(dto);
    const { rowCount, scope } = await this.resolveMetadataExportSelectionCount(dto, user);
    if (rowCount > METADATA_EXPORT_LIMITS.MAX_ROWS) {
      throw new BadRequestException(`Too many rows selected for metadata export. Limit is ${METADATA_EXPORT_LIMITS.MAX_ROWS}.`);
    }
    const estimatedBytes = this.estimateMetadataExportBytes(rowCount, dto.format, options);
    if (estimatedBytes > METADATA_EXPORT_LIMITS.MAX_ESTIMATED_BYTES) {
      throw new BadRequestException(
        `Metadata export is too large. Estimated size exceeds ${METADATA_EXPORT_LIMITS.MAX_ESTIMATED_BYTES} bytes. Refine your filters.`,
      );
    }
    return {
      schemaVersion: METADATA_EXPORT_SCHEMA_VERSION,
      rowCount,
      estimatedBytes,
      sizeCategory: this.resolveMetadataExportSizeCategory(estimatedBytes),
      fileName: this.resolveMetadataExportFileName(options.viewType, scope, dto.format),
      scope,
      format: dto.format,
    };
  }

  async buildMetadataExport(dto: MetadataExportDto, user: RequestUser): Promise<MetadataExportBuildResult> {
    const options = this.resolveMetadataExportOptions(dto);
    const { rows, rowCount, scope, queryMeta } = await this.resolveMetadataExportRows(dto, user);
    const estimatedBytes = this.estimateMetadataExportBytes(rowCount, dto.format, options);
    if (estimatedBytes > METADATA_EXPORT_LIMITS.MAX_ESTIMATED_BYTES) {
      throw new BadRequestException(
        `Metadata export is too large. Estimated size exceeds ${METADATA_EXPORT_LIMITS.MAX_ESTIMATED_BYTES} bytes. Refine your filters.`,
      );
    }
    const preflight: MetadataExportPreflight = {
      schemaVersion: METADATA_EXPORT_SCHEMA_VERSION,
      rowCount,
      estimatedBytes,
      sizeCategory: this.resolveMetadataExportSizeCategory(estimatedBytes),
      fileName: this.resolveMetadataExportFileName(options.viewType, scope, dto.format),
      scope,
      format: dto.format,
    };
    const bookIds = rows.map((row) => row.id);
    const [libraryRows, libraries, filePathRows, customValuesByBookId] = await Promise.all([
      this.bookRepo.findLibraryIdsByBookIds(bookIds),
      this.libraryService.findAll(user),
      options.includeFilePaths ? this.bookRepo.findAllFilesByBookIds(bookIds) : Promise.resolve([]),
      this.customMetadataService.getExportValues(bookIds),
    ]);

    const libraryIdByBookId = new Map(libraryRows.map((row) => [row.id, row.libraryId]));
    const libraryNameById = new Map(libraries.map((library) => [library.id, library.name]));
    const filePathsByBookId = new Map<number, string[]>();
    for (const file of filePathRows) {
      const byBook = filePathsByBookId.get(file.bookId) ?? [];
      byBook.push(file.absolutePath);
      filePathsByBookId.set(file.bookId, byBook);
    }

    const records = rows.map((row) => {
      const libraryId = libraryIdByBookId.get(row.id) ?? null;
      const primaryFile = row.files.find((file) => file.role === 'primary') ?? row.files[0] ?? null;
      const formats = [...new Set(row.files.map((file) => file.format).filter((format): format is string => !!format))];
      const totalFileSizeBytes = row.files.reduce((sum, file) => sum + (file.sizeBytes ?? 0), 0);
      const readStatus = options.includePersonalData ? (row.readStatus?.status ?? null) : null;
      const readStartedAt = options.includePersonalData ? (row.readStatus?.startedAt ?? null) : null;
      const readFinishedAt = options.includePersonalData ? (row.readStatus?.finishedAt ?? null) : null;
      const readUpdatedAt = options.includePersonalData ? (row.readStatus?.updatedAt ?? null) : null;
      const rating = options.includePersonalData ? (row.rating ?? null) : null;
      const readProgress = options.includePersonalData ? (row.readingProgress ?? null) : null;
      const filePaths = options.includeFilePaths ? (filePathsByBookId.get(row.id) ?? []) : [];
      const folderPath = options.includeFilePaths && filePaths.length > 0 ? dirname(filePaths[0]!) : null;
      const customValues = customValuesByBookId.get(row.id) ?? {};

      return {
        bookId: row.id,
        libraryId,
        libraryName: libraryId !== null ? (libraryNameById.get(libraryId) ?? null) : null,
        status: row.status,
        title: row.title,
        subtitle: row.subtitle,
        authors: row.authors,
        seriesName: row.seriesName,
        seriesIndex: row.seriesIndex,
        publishedDate: row.publishedDate,
        publishedYear: row.publishedYear,
        language: row.language,
        publisher: row.publisher,
        pageCount: row.pageCount,
        isbn13: row.isbn13,
        hardcoverId: row.hardcoverId ?? null,
        hardcoverEditionId: row.hardcoverEditionId ?? null,
        genres: row.genres,
        tags: row.tags,
        narrators: row.narrators,
        metadataScore: row.metadataScore,
        hasCover: row.hasCover,
        hasMetadataLocks: row.hasMetadataLocks,
        lockedFields: row.lockedFields,
        addedAt: row.addedAt,
        updatedAt: row.updatedAt,
        fileCount: row.files.length,
        primaryFormat: primaryFile?.format ?? null,
        formats,
        totalFileSizeBytes,
        rating,
        readProgress,
        readStatus,
        readStartedAt,
        readFinishedAt,
        readUpdatedAt,
        folderPath,
        filePaths,
        files: row.files.map((file) => ({
          id: file.id,
          format: file.format,
          role: file.role,
          sizeBytes: file.sizeBytes,
        })),
        ...customValues,
      } as Record<string, unknown>;
    });

    const customExportKeys = [...new Set(records.flatMap((record) => Object.keys(record).filter((key) => key.startsWith('custom.'))))].sort();
    const exportKeys =
      options.columnsMode === 'visible'
        ? this.resolveVisibleExportKeys(options.visibleColumns, options)
        : this.resolveCanonicalExportKeys(options, customExportKeys);
    const projected = records.map((record) => this.projectExportRow(record, exportKeys));
    const contextMeta: MetadataExportContextMeta = {
      exportedAt: new Date().toISOString(),
      exportedByUserId: user.id,
      viewType: options.viewType,
      scope,
      format: dto.format,
      rowCount,
      options,
      query: queryMeta,
    };

    if (dto.format === 'json') {
      const payload: { schemaVersion: number; items: Record<string, unknown>[]; meta?: MetadataExportContextMeta } = {
        schemaVersion: METADATA_EXPORT_SCHEMA_VERSION,
        items: projected,
      };
      if (options.includeContextMeta) {
        payload.meta = contextMeta;
      }
      const content = JSON.stringify(payload, null, 2);
      return {
        preflight,
        content,
        contentType: 'application/json; charset=utf-8',
        fileName: preflight.fileName,
      };
    }

    const content = this.serializeCsvRows(projected, exportKeys, contextMeta, options.includeContextMeta);
    return {
      preflight,
      content,
      contentType: 'text/csv; charset=utf-8',
      fileName: preflight.fileName,
    };
  }

  private assertPaginationWindow(page: number, size: number): void {
    if (!isBookQueryOffsetWithinLimit(page * size)) {
      throw new BadRequestException(`pagination window is too deep; page * size must be <= ${MAX_BOOK_QUERY_OFFSET_ROWS}`);
    }
  }

  async queryForLibrary(user: RequestUser, libraryId: number, query: BookQuery): Promise<BooksPage> {
    this.assertPaginationWindow(query.pagination.page, query.pagination.size);
    await this.libraryService.verifyAccess(user, libraryId);
    const timeZone = this.resolveUserTimeZone(user);
    const where = this.queryBuilder.buildWhere(query.filter, {
      accessibleLibraryIds: [libraryId],
      implicitLibraryId: libraryId,
      userId: user.id,
      q: query.q,
      timeZone,
      contentFilters: this.isSuperuser(user) ? undefined : user.contentFilters,
    });
    return this.executeBooksQuery(user.id, where, query, { viewer: user });
  }

  /** Browse-header counts from the listing's own where clause; sort, paging and collapse are ignored. */
  async facetsForLibrary(user: RequestUser, libraryId: number, query: BookQuery): Promise<LibraryBookFacets> {
    await this.libraryService.verifyAccess(user, libraryId);
    const start = Date.now();
    const scope = {
      accessibleLibraryIds: [libraryId],
      implicitLibraryId: libraryId,
      userId: user.id,
      timeZone: this.resolveUserTimeZone(user),
      contentFilters: this.isSuperuser(user) ? undefined : user.contentFilters,
    };
    const where = this.queryBuilder.buildWhere(query.filter, { ...scope, q: query.q });
    const formatFilter = withoutRootFormatRules(query.filter);
    const formatWhere = formatFilter === query.filter ? where : this.queryBuilder.buildWhere(formatFilter, { ...scope, q: query.q });
    const hasQuery = Boolean(query.q?.trim());
    const narrowed = Boolean(query.filter) || hasQuery;

    const [matching, wholeLibrary, formatCounts] = await Promise.all([
      this.bookRepo.countBooksAndWorks(where),
      narrowed ? this.bookRepo.countBooksAndWorks(this.queryBuilder.buildWhere(undefined, scope)) : null,
      this.bookRepo.countFormatFacets(formatWhere, BOOK_FILTER_FORMATS),
    ]);
    const formats = formatCounts
      .filter((facet) => facet.count > 0)
      .sort((a, b) => b.workCount - a.workCount || b.count - a.count || a.format.localeCompare(b.format));

    const durationMs = Date.now() - start;
    if (durationMs >= 500) {
      this.logger.warn(
        `[book.facets_query] [end] userId=${user.id} libraryId=${libraryId} filterCount=${query.filter?.rules?.length ?? 0} hasQuery=${hasQuery} total=${matching.bookCount} formatCount=${formats.length} durationMs=${durationMs} - slow query`,
      );
    }
    const library = wholeLibrary ?? matching;
    return {
      total: matching.bookCount,
      libraryTotal: library.bookCount,
      workTotal: matching.workCount,
      libraryWorkTotal: library.workCount,
      formats,
    };
  }

  async globalQuery(user: RequestUser, query: BookQuery, matchAllTerms = false): Promise<BooksPage> {
    this.assertPaginationWindow(query.pagination.page, query.pagination.size);
    const accessibleLibraryIds = await this.libraryService.findAccessibleLibraryIds(user);
    const timeZone = this.resolveUserTimeZone(user);
    const where = this.queryBuilder.buildWhere(query.filter, {
      accessibleLibraryIds,
      userId: user.id,
      q: query.q,
      ...(matchAllTerms ? { matchAllTerms } : {}),
      timeZone,
      contentFilters: this.isSuperuser(user) ? undefined : user.contentFilters,
    });
    return this.executeBooksQuery(user.id, where, query, { viewer: user });
  }

  /** Every book this user may see: their libraries and, unless a superuser, their content filters. */
  async accessibleBooksWhere(user: RequestUser): Promise<SQL | undefined> {
    const accessibleLibraryIds = await this.libraryService.findAccessibleLibraryIds(user);
    return this.queryBuilder.buildWhere(undefined, {
      accessibleLibraryIds,
      userId: user.id,
      timeZone: this.resolveUserTimeZone(user),
      contentFilters: this.isSuperuser(user) ? undefined : user.contentFilters,
    });
  }

  /** Cards for these books in the order given, without any this user may not see. */
  async findCardsByIds(user: RequestUser, ids: number[]): Promise<BookCard[]> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return [];
    const where = and(await this.accessibleBooksWhere(user), inArray(books.id, unique));
    const page = await this.executeBooksQuery(
      user.id,
      where,
      {
        sort: [{ field: 'title', dir: 'asc' }],
        pagination: { page: 0, size: unique.length },
      },
      { viewer: user, namesBooks: true },
    );
    const byId = new Map(page.items.map((card) => [card.id, card]));
    return unique.flatMap((id) => byId.get(id) ?? []);
  }

  /**
   * Custom metadata sort tiers reference a field id; the value column depends on the
   * field's type, so resolve it here. Only hit the database when a sort actually uses one.
   */
  private async resolveCustomSortFieldTypes(sort: SortSpec[]): Promise<CustomMetadataFieldTypeMap | undefined> {
    const fieldIds = customSortFieldIds(sort);
    if (fieldIds.length === 0) return undefined;
    return this.customMetadataService.getActiveFieldTypes(fieldIds);
  }

  async executeBooksQuery(userId: number, where: SQL | undefined, query: BookQuery, options?: BookQueryExecutionOptions): Promise<BooksPage> {
    const start = Date.now();
    const { page, size } = query.pagination;
    if (hasCollectionScopedSort(query.sort) && options?.defaultCollectionId === undefined) {
      throw new BadRequestException('This sort is only available inside a collection');
    }
    // An absent key means "fall back to the query filter"; a present key set to undefined means the
    // caller resolved the selection filter to nothing, which is not the same thing.
    const seriesSelectionFilter = options && 'seriesSelectionFilter' in options ? options.seriesSelectionFilter : query.filter;
    const shouldCollapse = query.collapseSeries === true && !BookQueryBuilder.hasSeriesSelectionFilter(seriesSelectionFilter);
    const collapseLinked = await this.shouldCollapseLinks(query, where);
    const reportsBookTotal = query.collapseSeries === true || query.collapseLinked === true;

    const customFieldTypes = await this.resolveCustomSortFieldTypes(query.sort);
    const titleOrder = await this.resolveTitleOrder(userId);

    let queuedMs = 0;
    const inTurn = <T>(run: (cancellation: { signal?: AbortSignal }) => Promise<T>): Promise<T> => {
      if (options?.namesBooks) return run({});
      const signal = currentRequestSignal();
      const queuedAt = Date.now();
      return this.listingLimiter.run(() => {
        queuedMs = Date.now() - queuedAt;
        return run(signal ? { signal } : {});
      }, signal);
    };

    if (shouldCollapse) {
      const {
        rows,
        authorRows,
        fileRows,
        genreRows,
        tagRows,
        progressRows,
        statusRows,
        narratorRows,
        seriesMembershipRows,
        total,
        workTotal,
        bookTotal,
      } = await inTurn((cancellation) =>
        this.bookRepo.findCardsCollapsed({
          ...cancellation,
          where,
          sort: query.sort,
          limit: size,
          offset: page * size,
          userId,
          customFieldTypes,
          titleOrder,
          ...(options?.defaultCollectionId !== undefined ? { defaultCollectionId: options.defaultCollectionId } : {}),
          ...(query.randomSeed !== undefined ? { randomSeed: query.randomSeed } : {}),
          ...(collapseLinked ? { collapseLinked: true } : {}),
        }),
      );
      // Collapsed rows render BookTableCollapsedSeriesCell which does not display custom metadata.
      const cards = assembleCollapsedBookCards(
        rows,
        authorRows,
        fileRows,
        genreRows,
        progressRows,
        statusRows,
        narratorRows,
        tagRows,
        seriesMembershipRows,
      );
      await this.coverStore.enrichCardFaces(cards);
      await this.attachCardLinks(cards, options?.viewer);
      await attachCardGuides(this.bookRepo, cards);
      const result: BooksPage = {
        items: cards,
        total,
        page,
        size,
        bookTotal: bookTotal ?? total,
        ...(query.collapseLinked === true ? { workTotal } : {}),
      };
      const durationMs = Date.now() - start;
      if (durationMs >= 500) {
        this.logger.warn(
          `[book.list_query] [end] userId=${userId} page=${page} size=${size} filterCount=${query.filter?.rules?.length ?? 0} sortFields=${query.sort?.length ?? 0} collapseSeries=true collapseLinked=${collapseLinked} resultCount=${result.items.length} queuedMs=${queuedMs} durationMs=${durationMs} - slow query`,
        );
      }
      return result;
    }

    const orderBy = this.queryBuilder.buildOrderBy(query.sort, userId, customFieldTypes, {
      titleOrder,
      ...(options?.defaultCollectionId !== undefined ? { defaultCollectionId: options.defaultCollectionId } : {}),
      ...(query.randomSeed !== undefined ? { randomSeed: query.randomSeed } : {}),
      ...(query.q !== undefined ? { query: query.q } : {}),
    });
    const cardQuery = { where, orderBy, limit: size, offset: page * size, userId };
    let bookTotal: number | undefined;
    let cardPage: Awaited<ReturnType<BookRepository['findCards']>>;
    if (collapseLinked) {
      const sortByRepresentative = query.sort.some(({ field }) => field === 'lastReadAt');
      const folded = await inTurn((cancellation) =>
        this.bookRepo.findCardsLinkCollapsed({ ...cardQuery, ...cancellation, ...(sortByRepresentative ? { sortByRepresentative } : {}) }),
      );
      cardPage = folded;
      bookTotal = folded.bookTotal;
    } else {
      cardPage = await inTurn((cancellation) => this.bookRepo.findCards({ ...cardQuery, ...cancellation }));
    }
    const { rows, authorRows, fileRows, genreRows, tagRows, progressRows, statusRows, narratorRows, seriesMembershipRows, total } = cardPage;
    const bookIds = rows.map((r) => r.id);
    const customMetadataRows = await this.customMetadataService.getCardValues(bookIds);
    const cards = assembleBookCards(
      rows,
      authorRows,
      fileRows,
      genreRows,
      progressRows,
      statusRows,
      narratorRows,
      tagRows,
      seriesMembershipRows,
      customMetadataRows,
    );
    await this.coverStore.enrichCardFaces(cards);
    await this.attachCardLinks(cards, options?.viewer);
    await attachCardGuides(this.bookRepo, cards);
    const result: BooksPage = {
      items: cards,
      total,
      page,
      size,
      ...(reportsBookTotal ? { bookTotal: bookTotal ?? total } : {}),
      ...(query.collapseLinked === true ? { workTotal: total } : {}),
    };
    const durationMs = Date.now() - start;
    if (durationMs >= 500) {
      this.logger.warn(
        `[book.list_query] [end] userId=${userId} page=${page} size=${size} filterCount=${query.filter?.rules?.length ?? 0} sortFields=${query.sort?.length ?? 0} collapseSeries=false collapseLinked=${collapseLinked} resultCount=${result.items.length} queuedMs=${queuedMs} durationMs=${durationMs} - slow query`,
      );
    }
    return result;
  }

  /** The reader's title order, resolved once per request; Library Order where none is stored. */
  async resolveTitleOrder(userId: number): Promise<TitleOrderMode> {
    return (await this.userPreferences?.getTitleOrderMode(userId)) ?? DEFAULT_TITLE_ORDER_MODE;
  }

  /**
   * Folding linked books is opt-in (`collapseLinked`, never sent by released clients) and costs one
   * probe. Where no link group has two members in the listing, the plain query runs unchanged.
   */
  private async shouldCollapseLinks(query: BookQuery, where: SQL | undefined): Promise<boolean> {
    return query.collapseLinked === true && (await this.bookRepo.hasCollapsibleLinks(where));
  }

  private async attachCardLinks(cards: BookCard[], viewer: RequestUser | undefined): Promise<void> {
    if (!viewer) return;
    await attachCardLinks(this.bookRepo, cards, () => this.accessibleBooksWhere(viewer));
  }

  async executeBookIdsQuery(
    userId: number,
    where: SQL | undefined,
    query: BookQuery,
    options?: Pick<BookQueryExecutionOptions, 'defaultCollectionId'>,
  ): Promise<number[]> {
    const customFieldTypes = await this.resolveCustomSortFieldTypes(query.sort);
    const orderBy = this.queryBuilder.buildOrderBy(query.sort, userId, customFieldTypes, {
      titleOrder: await this.resolveTitleOrder(userId),
      ...(options?.defaultCollectionId !== undefined ? { defaultCollectionId: options.defaultCollectionId } : {}),
      ...(query.randomSeed !== undefined ? { randomSeed: query.randomSeed } : {}),
    });
    return this.bookRepo.findCardIds({
      where,
      orderBy,
      limit: query.pagination.size,
      offset: query.pagination.page * query.pagination.size,
      userId,
    });
  }

  async queryJumpBucketsForLibrary(user: RequestUser, libraryId: number, query: JumpBucketsQuery): Promise<JumpBucketsResponse> {
    await this.libraryService.verifyAccess(user, libraryId);
    const timeZone = this.resolveUserTimeZone(user);
    const where = this.queryBuilder.buildWhere(query.filter, {
      accessibleLibraryIds: [libraryId],
      implicitLibraryId: libraryId,
      userId: user.id,
      q: query.q,
      timeZone,
      contentFilters: this.isSuperuser(user) ? undefined : user.contentFilters,
    });
    return this.executeJumpBucketsQuery(user.id, where, query, timeZone);
  }

  /**
   * A listing's jump rail. Letter and category rails are cached whole per reader and listing and
   * thinned to the rail's height, so a resize or a return to the listing costs no query; a temporal
   * rail picks its unit from the height, so it is cached per height.
   */
  async executeJumpBucketsQuery(
    userId: number,
    where: SQL | undefined,
    query: JumpBucketsQuery,
    timeZone = 'UTC',
    collapseOptions?: SeriesCollapseQueryOptions,
  ): Promise<JumpBucketsResponse> {
    const strategy = jumpRailStrategyForSort(query.sort);
    if (!strategy) throw new BadRequestException('jump buckets are not available for this sort');
    const titleOrder = await this.resolveTitleOrder(userId);
    // Waits its turn with the listings but never on the request's signal: other requests share a cached rail.
    const compute = (asked: JumpBucketsQuery) =>
      this.listingLimiter.run(() => this.computeJumpBuckets(userId, where, asked, titleOrder, timeZone, collapseOptions));
    if (!this.jumpBucketsCache || !isCacheableJumpSort(query.sort)) return compute(query);

    const whole = strategy.kind !== 'temporal';
    const asked: JumpBucketsQuery = whole ? { ...query, maxBuckets: JUMP_RAIL_WHOLE_MAX_BUCKETS } : query;
    const key = JSON.stringify({
      where: where ? JUMP_RAIL_KEY_DIALECT.sqlToQuery(where) : null,
      listing: { ...asked, pagination: undefined },
      titleOrder,
      timeZone,
      seriesSelectionFilter: collapseOptions ? (collapseOptions.seriesSelectionFilter ?? null) : 'query',
    });
    const response = await this.jumpBucketsCache.get(userId, key, () => compute(asked));
    if (!whole) return response;
    // A rail too long to hold whole came back already thinned, which a second thinning would not reproduce.
    if (response.buckets.length >= JUMP_RAIL_WHOLE_MAX_BUCKETS) return compute(query);
    return { ...response, buckets: thinJumpBuckets(response.buckets, query.maxBuckets) };
  }

  private async computeJumpBuckets(
    userId: number,
    where: SQL | undefined,
    query: JumpBucketsQuery,
    titleOrder: TitleOrderMode,
    timeZone: string,
    collapseOptions?: SeriesCollapseQueryOptions,
  ): Promise<JumpBucketsResponse> {
    const event = 'book.jump_buckets';
    const strategy = jumpRailStrategyForSort(query.sort);
    const kind = strategy?.kind ?? null;
    const primary = query.sort[0] ?? { field: 'title' as const, dir: 'asc' as const };
    const seriesSelectionFilter = collapseOptions ? collapseOptions.seriesSelectionFilter : query.filter;
    const shouldCollapse = query.collapseSeries === true && !BookQueryBuilder.hasSeriesSelectionFilter(seriesSelectionFilter);
    if (!strategy) throw new BadRequestException('jump buckets are not available for this sort');

    const start = Date.now();
    let collapseLinked = false;
    try {
      collapseLinked = await this.shouldCollapseLinks(query, where);
      const sortByRepresentative = query.sort.some(({ field }) => field === 'lastReadAt');
      const randomSeedOption = query.randomSeed !== undefined ? { randomSeed: query.randomSeed } : {};
      let response: JumpBucketsResponse;
      if (strategy.kind === 'temporal') {
        const temporalOpts = {
          where,
          field: primary.field,
          direction: primary.dir,
          precision: strategy.precision,
          userId,
          timeZone,
          maxBuckets: query.maxBuckets,
        };
        if (shouldCollapse) {
          response = await this.bookRepo.findTemporalJumpBucketsCollapsed({ ...temporalOpts, ...(collapseLinked ? { collapseLinked: true } : {}) });
        } else {
          let linkCollapseOrderBy: SQL[] | null | undefined;
          if (collapseLinked) {
            linkCollapseOrderBy = sortByRepresentative
              ? null
              : this.queryBuilder.buildOrderBy(query.sort, userId, await this.resolveCustomSortFieldTypes(query.sort), {
                  titleOrder,
                  ...randomSeedOption,
                  ...(query.q !== undefined ? { query: query.q } : {}),
                });
          }
          response = await this.bookRepo.findTemporalJumpBuckets({
            ...temporalOpts,
            ...(linkCollapseOrderBy !== undefined ? { linkCollapseOrderBy } : {}),
          });
        }
      } else {
        const discreteOpts = {
          where,
          field: primary.field,
          kind: strategy.kind,
          userId,
          maxBuckets: query.maxBuckets,
          titleOrder,
        };
        // The primary sort decides bucket boundaries, but secondary tiers still order
        // rows inside a bucket, so they can reference custom fields. The temporal path
        // never applies the full sort, which is why this only matters here.
        const customFieldTypes = await this.resolveCustomSortFieldTypes(query.sort);
        const linkOption = collapseLinked ? { collapseLinked: true } : {};
        response = shouldCollapse
          ? await this.bookRepo.findJumpBucketsCollapsed({ ...discreteOpts, sort: query.sort, customFieldTypes, ...randomSeedOption, ...linkOption })
          : await this.bookRepo.findJumpBuckets({
              ...discreteOpts,
              orderBy: this.queryBuilder.buildOrderBy(query.sort, userId, customFieldTypes, {
                titleOrder,
                ...randomSeedOption,
                ...(query.q !== undefined ? { query: query.q } : {}),
              }),
              ...linkOption,
              ...(collapseLinked && sortByRepresentative ? { sortByRepresentative } : {}),
            });
      }
      this.logger.log(
        `[${event}] [end] userId=${userId} kind=${kind} collapse=${shouldCollapse} collapseLinked=${collapseLinked} maxBuckets=${query.maxBuckets} durationMs=${Date.now() - start} bucketCount=${response.buckets.length} total=${response.total} - jump buckets computed`,
      );
      return response;
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] userId=${userId} kind=${kind} collapse=${shouldCollapse} collapseLinked=${collapseLinked} durationMs=${Date.now() - start} errorClass=${errorClass} error="${errorMessage}" - jump buckets failed`,
      );
      throw err;
    }
  }

  async getCoverPath(
    id: number,
    user: RequestUser,
    options: { medium?: CoverMedium; strict?: boolean; size?: CoverImageSize } = {},
  ): Promise<string | null> {
    await this.verifyBookAccess(id, user);
    const { size, ...resolveOptions } = options;
    return this.coverStore.resolve(id, { variant: size === 'display' ? 'display' : 'cover', ...resolveOptions });
  }

  async getThumbnailPath(id: number, user: RequestUser, options: CoverReadOptions = {}): Promise<string | null> {
    await this.verifyBookAccess(id, user);
    return this.coverStore.resolve(id, { variant: 'thumbnail', ...options });
  }

  private sanitizeFilenameSegment(raw: string, fallback = 'download'): string {
    const fallbackSafe =
      fallback
        .replace(/[/\\:*?"<>|\0]/g, '_')
        .trim()
        .slice(0, 255) || 'download';
    const cleaned = raw
      .replace(/[/\\:*?"<>|\0]/g, '_')
      .trim()
      .slice(0, 255);
    if (!cleaned || cleaned === '.' || cleaned === '..') return fallbackSafe;
    return cleaned;
  }

  private sanitizeZipPath(rawPath: string, fallbackFilename: string): string {
    const segments = rawPath
      .replace(/\\/g, '/')
      .split('/')
      .filter(Boolean)
      .map((segment) => this.sanitizeFilenameSegment(segment));
    if (segments.length === 0) return this.sanitizeFilenameSegment(fallbackFilename);
    return segments.join('/');
  }

  private withSuffix(path: string, suffix: number): string {
    const slash = path.lastIndexOf('/');
    const dir = slash >= 0 ? path.slice(0, slash + 1) : '';
    const name = slash >= 0 ? path.slice(slash + 1) : path;
    const dot = name.lastIndexOf('.');
    if (dot > 0) return `${dir}${name.slice(0, dot)} (${suffix})${name.slice(dot)}`;
    return `${dir}${name} (${suffix})`;
  }

  private makeUniqueZipPath(path: string, used: Set<string>): string {
    if (!used.has(path)) {
      used.add(path);
      return path;
    }
    let suffix = 2;
    let candidate = this.withSuffix(path, suffix);
    while (used.has(candidate)) {
      suffix += 1;
      candidate = this.withSuffix(path, suffix);
    }
    used.add(candidate);
    return candidate;
  }

  private resolveExportArchiveFilename(
    bookCount: number,
    orderedFiles: ExportCandidateFile[],
    metadataByBookId: Map<number, Awaited<ReturnType<BookRepository['findPatternMetadataByBookIds']>>[number]>,
    pattern: string,
  ): string {
    if (bookCount !== 1) return 'books.zip';

    const firstFile = orderedFiles[0];
    if (!firstFile) return 'books.zip';

    const originalStem = basename(firstFile.absolutePath, extname(firstFile.absolutePath)).trim() || 'book';
    const fallback = this.sanitizeFilenameSegment(`${originalStem}.zip`, 'book.zip');
    const meta = metadataByBookId.get(firstFile.bookId);
    const tokens = {
      ...this.buildDownloadPatternTokens(firstFile.absolutePath, firstFile.format, false, meta),
      originalFilename: meta?.title?.trim() || originalStem,
      extension: 'zip',
    };
    const resolvedPath = resolveUploadPath(pattern || DEFAULT_DOWNLOAD_PATTERN, tokens, 'zip');
    const resolvedName = resolvedPath?.split('/').filter(Boolean).pop() ?? null;
    return this.sanitizeFilenameSegment(resolvedName ?? fallback, fallback);
  }

  private withDownloadFilenameLabel(filename: string, label: string, extension: string): string {
    const dot = filename.lastIndexOf('.');
    if (dot > 0) return `${filename.slice(0, dot)}${label}.${extension}`;
    return `${filename}${label}.${extension}`;
  }

  private buildDownloadPatternTokens(
    absolutePath: string,
    format: string | null,
    mediaOverlayAvailable: boolean,
    meta?: Awaited<ReturnType<BookRepository['findPatternMetadataByBookIds']>>[number],
  ): Record<string, string> {
    const pathExtension = extname(absolutePath).toLowerCase().slice(1);
    const extension = pathExtension || (format && format !== 'unknown' ? format : 'bin');
    const stem = basename(absolutePath, extname(absolutePath));

    return buildPatternTokens({
      metadata: meta ?? {},
      authors: meta?.authors,
      narrators: meta?.narrators,
      originalStem: stem,
      format: extension,
      libraryName: meta?.libraryName,
      mediaOverlayAvailable,
    });
  }

  private async resolveDownloadFilenameForFile(file: {
    bookId: number;
    absolutePath: string;
    format: string | null;
    mediaOverlayAvailable: boolean;
  }): Promise<string> {
    const originalFilename = basename(file.absolutePath);
    try {
      const [pattern, metaRows] = await Promise.all([
        this.appSettings.getDownloadPattern(),
        this.bookRepo.findPatternMetadataByBookIds([file.bookId]),
      ]);
      const tokens = this.buildDownloadPatternTokens(file.absolutePath, file.format, file.mediaOverlayAvailable, metaRows[0]);
      const resolvedPath = resolveUploadPath(pattern || DEFAULT_DOWNLOAD_PATTERN, tokens, tokens.extension);
      const resolvedName = resolvedPath?.split('/').filter(Boolean).pop() ?? null;
      return this.sanitizeFilenameSegment(resolvedName ?? originalFilename, originalFilename);
    } catch (err) {
      const event = 'book.resolve_download_filename';
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] bookId=${file.bookId} errorClass=${errorClass} error="${errorMessage}" - download filename pattern resolution failed`,
      );
      return this.sanitizeFilenameSegment(originalFilename, originalFilename);
    }
  }

  async getFileInfo(
    fileId: number,
    user: RequestUser,
  ): Promise<{
    path: string;
    size: number;
    mtimeMs: number;
    format: string;
    bookId: number;
    originalFilename: string;
    mediaOverlayAvailable: boolean;
  }> {
    const file = await this.verifyFileAccess(fileId, user);
    let size: number;
    let mtimeMs: number;
    try {
      ({ size, mtimeMs } = await stat(file.absolutePath));
    } catch (err) {
      if (this.isMissingFilesystemEntry(err)) {
        throw new NotFoundException(`File ${fileId} not found on disk`);
      }
      throw err;
    }
    const originalFilename = basename(file.absolutePath);
    return {
      path: file.absolutePath,
      size,
      mtimeMs,
      format: file.format ?? 'unknown',
      bookId: file.bookId,
      originalFilename,
      mediaOverlayAvailable: file.mediaOverlayAvailable,
    };
  }

  async resolveDownloadFilename(file: {
    bookId: number;
    absolutePath: string;
    format: string | null;
    mediaOverlayAvailable: boolean;
  }): Promise<string> {
    return this.resolveDownloadFilenameForFile(file);
  }

  async createAudiolessEpubDownload(
    fileId: number,
    user: RequestUser,
    options: { linkKoreaderHash?: boolean } = {},
  ): Promise<{
    path: string;
    size: number;
    filename: string;
    bookId: number;
    removedEntries: number | null;
    sanitizedEntries: number | null;
    artifact?: DeliveryArtifact;
    koreaderHash: string;
    cleanup: () => Promise<void>;
  }> {
    if (!this.audiolessEpubService) throw new InternalServerErrorException('Audioless EPUB service unavailable');
    const file = await this.verifyFileAccess(fileId, user);
    if (file.format?.toLowerCase() !== 'epub') throw new BadRequestException('Audioless export is only available for EPUB files');

    const filename = this.withDownloadFilenameLabel(await this.resolveDownloadFilenameForFile(file), ' - Text Only', 'epub');
    if (this.deliverySelection) {
      const artifact = await this.deliverySelection.prepare(user.id, 'web', file, 'audioless_epub');
      return {
        path: artifact.path,
        size: artifact.sizeBytes,
        artifact,
        filename,
        bookId: file.bookId,
        removedEntries: artifact.actualVariant === 'audioless_epub' ? null : 0,
        sanitizedEntries: artifact.actualVariant === 'audioless_epub' ? null : 0,
        koreaderHash: artifact.fileHash,
        cleanup: artifact.release,
      };
    }
    const tempDir = await mkdtemp(join(tmpdir(), 'bookorbit-koreader-epub-'));
    const tempPath = join(tempDir, 'download.epub');
    try {
      const result = await this.audiolessEpubService.writeArchive(file.absolutePath, tempPath);
      const [{ size }, koreaderHash] = await Promise.all([stat(tempPath), computeFileHash(tempPath)]);
      if (options.linkKoreaderHash) {
        await this.bookRepo.recordFileHashHistory(file.id, koreaderHash);
      }

      return {
        path: tempPath,
        size,
        filename,
        bookId: file.bookId,
        removedEntries: result.removedEntries,
        sanitizedEntries: result.sanitizedEntries,
        koreaderHash,
        cleanup: () => rm(tempDir, { recursive: true, force: true }),
      };
    } catch (err) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
      throw err;
    }
  }

  async updateReadAloudSyncMode(bookId: number, mode: ReadAloudProgressSyncMode, user: RequestUser): Promise<BookDetailDto> {
    await this.verifyBookAccess(bookId, user);
    await this.bookRepo.upsertReadAloudSyncMode(user.id, bookId, mode);
    return this.getDetail(bookId, user);
  }

  async renameFile(fileId: number, dto: UpdateBookFileDto, user: RequestUser): Promise<void> {
    const event = 'book.rename_file';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] fileId=${fileId} userId=${user.id} - rename file started`);
    try {
      const file = await this.verifyFileAccess(fileId, user);
      await this.libraryService.verifyAccessLevel(user, file.libraryId, 'editor');

      let bookKeyMoved = false;
      if (dto.filename && dto.filename !== basename(file.absolutePath)) {
        const safeFilename = basename(dto.filename);
        if (
          safeFilename !== dto.filename ||
          safeFilename === '.' ||
          safeFilename === '..' ||
          safeFilename.includes('\\') ||
          safeFilename.includes('\0') ||
          Buffer.byteLength(safeFilename, 'utf8') > 255
        ) {
          throw new BadRequestException('Filename is invalid');
        }
        // The same lock as every other operation that moves a book's files, so none of them
        // interleave with this one.
        bookKeyMoved = await this.fileLocks.withLock(bookOperationLockKey(file.bookId), () => this.renameBookFileInPlace(file, safeFilename));
      }

      this.logger.log(`[${event}] [end] fileId=${fileId} durationMs=${Date.now() - startedAt} bookKeyMoved=${bookKeyMoved} - rename file completed`);
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] fileId=${fileId} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - rename file failed`,
      );
      throw err;
    }
  }

  /**
   * A book filed under its own file's path (every book in a book-per-file library, and loose files
   * at a library root) is keyed by that path, so the key moves with the file. Left behind, the next
   * scan would import the renamed file as a new book and mark this one missing.
   * Returns whether the book's key moved.
   */
  private async renameBookFileInPlace(checked: Awaited<ReturnType<BookService['verifyFileAccess']>>, filename: string): Promise<boolean> {
    // Read again under the lock: the file may have been moved, or merged into another book, while
    // this waited, and access was checked against the book and library it had then.
    const file = await this.bookRepo.findFileById(checked.id);
    if (!file) throw new NotFoundException(`No file with id ${checked.id}`);
    if (file.bookId !== checked.bookId || file.libraryId !== checked.libraryId) {
      throw new ConflictException('The file changed while it was being renamed. Try again.');
    }
    using _write = libraryFilePolicy.beginWrite(file.libraryId, file.readOnly);
    const newAbsolutePath = join(dirname(file.absolutePath), filename);
    if (newAbsolutePath === file.absolutePath) return false;

    using _paths = await this.paths.beginFileWrites([file.absolutePath, newAbsolutePath], [file.libraryId]);
    const book = await this.bookRepo.findBookBase(file.bookId);
    if (!book) throw new NotFoundException(`No file with id ${file.id}`);
    const oldBookKey = book.folderPath === file.absolutePath ? { bookId: book.id, folderPath: book.folderPath } : null;
    const newBookKey = oldBookKey ? { bookId: book.id, folderPath: newAbsolutePath } : null;

    if (await this.bookRepo.isFilePathTaken(newAbsolutePath)) {
      throw new ConflictException('Another file already uses this name');
    }
    if (newBookKey) {
      const keyOwner = await this.bookRepo.findBookIdAtFolderPath(file.libraryId, newBookKey.folderPath);
      if (keyOwner !== null && keyOwner !== book.id) throw new ConflictException('Another book is already filed under this name');
    }
    // rename() replaces an existing target silently. A case-only rename on a case-insensitive
    // filesystem finds the file itself here, which is not a collision.
    // codeql[js/path-injection] basename constrains the user-provided value to one validated filename segment.
    const existingTarget = await lstat(newAbsolutePath).catch(() => null);
    if (existingTarget && !(await pathsReferToSameEntry(file.absolutePath, newAbsolutePath))) {
      throw new ConflictException('A file with this name already exists');
    }

    // The records change before the file does, and the watcher holds its events for both paths
    // until both are done, so it never sees a renamed file that no record accounts for.
    await this.selfWriteRegistry.track([file.absolutePath, newAbsolutePath], async () => {
      try {
        await this.bookRepo.moveBookFilePath(
          file.id,
          { absolutePath: newAbsolutePath, relPath: relative(file.libraryFolderPath, newAbsolutePath) },
          newBookKey,
        );
      } catch (err) {
        if (isUniqueViolation(err)) throw new ConflictException('Another file or book already uses this name');
        throw err;
      }

      try {
        // codeql[js/path-injection] basename constrains the user-provided value to one validated filename segment.
        await rename(file.absolutePath, newAbsolutePath);
      } catch (err) {
        await this.bookRepo
          .moveBookFilePath(file.id, { absolutePath: file.absolutePath, relPath: file.relPath }, oldBookKey)
          .catch((rollbackErr: unknown) => {
            const errorClass = rollbackErr instanceof Error ? rollbackErr.name : 'Error';
            const errorMessage = sanitizeLogValue(rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr));
            this.logger.error(
              `[book.rename_file.rollback] [fail] fileId=${file.id} bookId=${file.bookId} errorClass=${errorClass} error="${errorMessage}" - record rollback after failed disk rename failed`,
            );
          });
        throw new BadRequestException(`Failed to rename file on disk: ${err instanceof Error ? err.message : String(err)}`);
      }
    });

    return newBookKey !== null;
  }

  async deleteFile(fileId: number, user: RequestUser): Promise<void> {
    const event = 'book.delete_file';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] fileId=${fileId} userId=${user.id} - delete file started`);
    try {
      const file = await this.verifyFileAccess(fileId, user);
      await this.libraryService.verifyAccessLevel(user, file.libraryId, 'editor');

      using _write = libraryFilePolicy.beginWrite(file.libraryId, file.readOnly);
      using _paths = await this.paths.beginFileWrites([file.absolutePath], [file.libraryId]);
      try {
        await rm(file.absolutePath, { force: true });
      } catch {
        throw new InternalServerErrorException('Failed to delete file from disk');
      }

      const book = await this.bookRepo.findBookBase(file.bookId);
      const wasPrimary = book?.primaryFileId === fileId;

      await this.bookRepo.deleteBookFile(fileId);

      const allFiles = await this.bookRepo.findFilesForBook(file.bookId);
      // deleteBookFile already removes it, but just in case
      const remaining = allFiles.filter((f) => f.id !== fileId);
      if (remaining.length === 0) {
        // mark book as missing if no files left
        await this.bookRepo.updateBookPrimaryFile(file.bookId, null);
      } else if (wasPrimary) {
        const contentFiles = remaining.filter((candidate) => candidate.role === 'content');
        const library = await this.libraryService.findOne(file.libraryId);
        const newPrimary = selectPrimaryFile(contentFiles, library.formatPriority ?? DEFAULT_FORMAT_PRIORITY, { allowZeroByteFallback: true });
        await this.bookRepo.updateBookPrimaryFile(file.bookId, newPrimary?.id ?? null);
      }
      void this.coverReconciler?.enqueue([file.bookId], { filesChanged: true });
      this.bookChanges?.notify({ bookIds: [file.bookId] });

      this.logger.log(`[${event}] [end] fileId=${fileId} durationMs=${Date.now() - startedAt} - delete file completed`);
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] fileId=${fileId} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - delete file failed`,
      );
      throw err;
    }
  }

  async searchAcrossLibraries(q: string, limit: number, user: RequestUser) {
    const libraryIds = await this.libraryService.findAccessibleLibraryIds(user);
    const contentFilters = this.isSuperuser(user) ? undefined : user.contentFilters;
    return this.bookRepo.searchAcrossLibraries(libraryIds, q, limit, contentFilters, await this.resolveTitleOrder(user.id));
  }

  async deleteBooks(bookIds: number[], user: RequestUser): Promise<BookDeletionAuditMeta> {
    const event = 'book.delete_books';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] count=${bookIds.length} userId=${user.id} - delete books started`);
    try {
      if (bookIds.length === 0) {
        this.logger.log(`[${event}] [end] count=0 durationMs=${Date.now() - startedAt} deletedBooks=0 deletedFiles=0 - delete books completed`);
        return { total: 0, books: [], omitted: 0 };
      }
      const rows = await this.verifyLibraryAccessForBookIds(bookIds, user, 'editor');
      const rowIds = new Set(rows.map((row) => row.id));
      const deletedBookIds = [...new Set(bookIds)].filter((bookId) => rowIds.has(bookId));
      const auditedBookIds = deletedBookIds.slice(0, MAX_DELETION_AUDIT_BOOKS);
      const auditRows = await this.bookRepo.findDeletionAuditBooksByIds(auditedBookIds);
      const auditRowsById = new Map(auditRows.map((row) => [row.id, row]));
      const auditBooks = auditedBookIds.flatMap((bookId) => {
        const row = auditRowsById.get(bookId);
        return row ? [row] : [];
      });
      const files = await this.bookRepo.findDeletionFiles(deletedBookIds);
      using writes = new DisposableStack();
      const writableFiles = new Map<number, string[]>();
      for (const file of files) {
        if (libraryFilePolicy.keepFilesOnDelete(file.libraryId, file.readOnly)) continue;
        const paths = writableFiles.get(file.libraryId);
        if (paths) paths.push(file.absolutePath);
        else {
          writes.use(libraryFilePolicy.beginWrite(file.libraryId, file.readOnly));
          writableFiles.set(file.libraryId, [file.absolutePath]);
        }
      }
      for (const [id, paths] of writableFiles) writes.use(await this.paths.beginFileWrites(paths, [id]));
      const removeTarget = (path: string) => this.removeDeletionTarget(path, 'bookFile', event, user, startedAt);
      const paths = [...new Set([...writableFiles.values()].flat())];
      // Defer watcher reconciliation until the records reflect the intentional removal.
      await this.selfWriteRegistry.track(paths, async () => {
        const fileResults = await mapWithConcurrency(paths, BOOK_DELETION_CONCURRENCY, removeTarget);
        if (fileResults.some((removed) => !removed)) {
          throw new InternalServerErrorException(
            "Could not delete all book files. Book records were kept, but some files may already be removed. Check the server's library permissions or read-only mounts, then retry.",
          );
        }

        await this.bookRepo.deleteByIdsAndInvalidateScanState(deletedBookIds);
        this.readingAttemptEvents?.notifyChanged(null);
      });
      // Cover cleanup cannot resurrect a book and must not turn a committed deletion into a
      // failure. Leave covers alone until the database transaction has succeeded.
      const failedDeletes = await this.removeCoverCacheDirs(deletedBookIds, event, user, startedAt);
      this.logger.log(
        `[${event}] [end] count=${bookIds.length} durationMs=${Date.now() - startedAt} deletedBooks=${rows.length} deletedFiles=${paths.length} failedDeletes=${failedDeletes} - delete books completed`,
      );
      return {
        total: rows.length,
        books: auditBooks,
        omitted: Math.max(0, rows.length - auditBooks.length),
      };
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] count=${bookIds.length} userId=${user.id} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - delete books failed`,
      );
      throw err;
    }
  }

  /**
   * Removes the records of books a scan marked missing and leaves the library alone. A missing book
   * can still own files that exist, such as a cover or OPF beside the vanished content, or content a
   * remounted share brought back, so nothing on disk is deleted except BookOrbit's own cover cache.
   * A book that is no longer missing by the time the delete runs is kept.
   */
  async deleteMissingBookRecords(bookIds: number[], user: RequestUser): Promise<BookDeletionAuditMeta> {
    const event = 'book.delete_missing_records';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] count=${bookIds.length} userId=${user.id} - missing book record deletion started`);
    try {
      if (bookIds.length === 0) {
        this.logger.log(`[${event}] [end] count=0 durationMs=${Date.now() - startedAt} deletedBooks=0 - missing book record deletion completed`);
        return { total: 0, books: [], omitted: 0 };
      }
      const rows = await this.verifyLibraryAccessForBookIds(bookIds, user, 'editor');
      const rowIds = new Set(rows.map((row) => row.id));
      const candidateIds = [...new Set(bookIds)].filter((bookId) => rowIds.has(bookId));
      // Audit titles are read first: the rows are gone once the delete commits.
      const auditRows = await this.bookRepo.findDeletionAuditBooksByIds(candidateIds.slice(0, MAX_DELETION_AUDIT_BOOKS));
      const deletedBookIds = await this.bookRepo.deleteByIdsAndInvalidateScanState(candidateIds, { onlyMissing: true });
      if (deletedBookIds.length > 0) this.readingAttemptEvents?.notifyChanged(null);
      const failedDeletes = await this.removeCoverCacheDirs(deletedBookIds, event, user, startedAt);

      const auditRowsById = new Map(auditRows.map((row) => [row.id, row]));
      const auditBooks = deletedBookIds.flatMap((bookId) => {
        const row = auditRowsById.get(bookId);
        return row ? [row] : [];
      });
      this.logger.log(
        `[${event}] [end] count=${bookIds.length} durationMs=${Date.now() - startedAt} deletedBooks=${deletedBookIds.length} keptBooks=${candidateIds.length - deletedBookIds.length} failedDeletes=${failedDeletes} - missing book record deletion completed`,
      );
      return {
        total: deletedBookIds.length,
        books: auditBooks,
        omitted: Math.max(0, deletedBookIds.length - auditBooks.length),
      };
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] count=${bookIds.length} userId=${user.id} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - missing book record deletion failed`,
      );
      throw err;
    }
  }

  /** Returns how many cover cache folders could not be removed; a leftover folder never fails the deletion. */
  private async removeCoverCacheDirs(bookIds: number[], event: string, user: RequestUser, startedAt: number): Promise<number> {
    const results = await mapWithConcurrency(bookIds, BOOK_DELETION_CONCURRENCY, (bookId) =>
      this.removeDeletionTarget(join(this.appDataPath, 'covers', String(bookId)), 'coverDir', event, user, startedAt),
    );
    return results.filter((removed) => !removed).length;
  }

  private async removeDeletionTarget(
    path: string,
    kind: 'bookFile' | 'coverDir',
    event: string,
    user: RequestUser,
    startedAt: number,
  ): Promise<boolean> {
    try {
      await rm(path, kind === 'coverDir' ? { recursive: true, force: true } : { force: true });
      return true;
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] userId=${user.id} path="${sanitizeLogValue(path)}" kind=${kind} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - delete books cleanup target failed`,
      );
      return false;
    }
  }

  async updateMetadata(
    id: number,
    dto: UpdateBookMetadataDto,
    user: RequestUser,
    options: { postSaveMode?: PostMetadataSaveMode; chaptersSource?: AudiobookChapterSource } = {},
  ): Promise<MetadataSaveResult> {
    const event = 'book.update_metadata';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] bookId=${id} userId=${user.id} - metadata update started`);
    try {
      await this.verifyBookAccess(id, user, 'editor');
      await this.bookMetadataLockService.assertManualUpdateAllowed(id, dto);
      const { detail, scalarFieldCount, write, libraryAutoWriteEnabled, rename } = await this.persistMetadataUpdate(id, dto, user, {
        postSaveMode: options.postSaveMode ?? 'schedule',
        chaptersSource: options.chaptersSource,
      });
      this.logger.log(
        `[${event}] [end] bookId=${id} durationMs=${Date.now() - startedAt} scalarFields=${scalarFieldCount} authorsUpdated=${dto.authors !== undefined} narratorsUpdated=${dto.audioMetadata?.narrators !== undefined} genresUpdated=${dto.genres !== undefined} tagsUpdated=${dto.tags !== undefined} audioMetadataUpdated=${dto.audioMetadata !== undefined} comicMetadataUpdated=${dto.comicMetadata !== undefined} customMetadataUpdated=${dto.customMetadata !== undefined} - metadata update completed`,
      );
      return { book: detail, write, libraryAutoWriteEnabled, ...(rename && { rename }) };
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] bookId=${id} userId=${user.id} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - metadata update failed`,
      );
      throw err;
    }
  }

  async updateAddedAt(id: number, dto: UpdateBookAddedAtDto, user: RequestUser): Promise<BookDetailDto> {
    await this.verifyBookAccess(id, user, 'editor');
    const timeZone = this.resolveUserTimeZone(user);
    if (!isDateKey(dto.addedAt)) throw new BadRequestException('addedAt must be a valid date');
    if (dto.addedAt > toDateKeyInTimeZone(new Date(), timeZone)) throw new BadRequestException('addedAt cannot be in the future');
    await this.bookRepo.updateAddedAt(id, toTimeZoneStartOfDay(dto.addedAt, timeZone));
    return this.getEditedDetail(id, user);
  }

  async updateMetadataAndLocks(
    id: number,
    dto: UpdateBookMetadataAndLocksDto,
    user: RequestUser,
    options: { postSaveMode?: PostMetadataSaveMode } = {},
  ): Promise<MetadataSaveResult> {
    const event = 'book.update_metadata_and_locks';
    const startedAt = Date.now();
    const metadata = dto.metadata ?? {};
    this.logger.log(
      `[${event}] [start] bookId=${id} userId=${user.id} metadataFields=${Object.keys(metadata).length} lockFields=${dto.lockedFields.length} - metadata and lock update started`,
    );
    try {
      await this.verifyBookAccess(id, user, 'editor');
      // No lock guard here: this endpoint sets metadata and locks together from one explicit manual
      // request, so a field carried in the payload is always an intentional edit (the editor disables
      // locked inputs). Guarding on the final lock state would reject the legitimate unlock -> edit ->
      // re-lock flow (issue #328). Automated writes are filtered separately via filterAutomatedBookUpdate.
      const { detail, scalarFieldCount, normalizedLockedFields, write, libraryAutoWriteEnabled, rename } = await this.persistMetadataUpdate(
        id,
        metadata,
        user,
        {
          lockedFields: dto.lockedFields,
          postSaveMode: options.postSaveMode ?? 'schedule',
        },
      );
      this.logger.log(
        `[${event}] [end] bookId=${id} durationMs=${Date.now() - startedAt} scalarFields=${scalarFieldCount} customMetadataUpdated=${metadata.customMetadata !== undefined} lockFields=${normalizedLockedFields?.length ?? 0} - metadata and lock update completed`,
      );
      return { book: detail, write, libraryAutoWriteEnabled, ...(rename && { rename }) };
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] bookId=${id} userId=${user.id} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - metadata and lock update failed`,
      );
      throw err;
    }
  }

  private async persistMetadataUpdate(
    id: number,
    dto: UpdateBookMetadataDto,
    user: RequestUser,
    options: { lockedFields?: readonly string[]; postSaveMode?: PostMetadataSaveMode; chaptersSource?: AudiobookChapterSource } = {},
  ): Promise<{
    detail: BookDetailDto;
    scalarFieldCount: number;
    normalizedLockedFields?: BookMetadataLockField[];
    write: WriteResult | null;
    libraryAutoWriteEnabled: boolean;
    rename?: FileRenameResult;
  }> {
    const externalIds = this.externalIdsToWrite(dto);
    const scalarFields: Parameters<BookRepository['updateMetadataFields']>[1] = {};
    if (dto.title !== undefined) scalarFields.title = dto.title ?? null;
    if (dto.subtitle !== undefined) scalarFields.subtitle = dto.subtitle ?? null;
    if (dto.description !== undefined) scalarFields.description = dto.description ?? null;
    if (dto.publisher !== undefined) scalarFields.publisher = normalizeMetadataText(dto.publisher);
    if (dto.issueDate !== undefined) {
      Object.assign(scalarFields, issueDateColumns(dto.issueDate));
    } else if (dto.publishedDate !== undefined) {
      const publishedDate = this.normalizeUpdatePublishedDate(dto.publishedDate);
      scalarFields.publishedDate = publishedDate;
      if (publishedDate !== null) {
        scalarFields.publishedYear = publishedYearFromDateKey(publishedDate);
      } else if (dto.publishedYear !== undefined) {
        scalarFields.publishedYear = dto.publishedYear ?? null;
      }
    } else if (dto.publishedYear !== undefined) {
      scalarFields.publishedDate = null;
      scalarFields.publishedYear = dto.publishedYear ?? null;
    }
    if (dto.editionName !== undefined) scalarFields.editionName = normalizeMetadataText(dto.editionName);
    if (dto.originalPublishedYear !== undefined) scalarFields.originalPublishedYear = dto.originalPublishedYear ?? null;
    if (dto.language !== undefined) scalarFields.language = dto.language ?? null;
    if (dto.pageCount !== undefined) scalarFields.pageCount = dto.pageCount ?? null;
    if (dto.seriesMemberships === undefined) {
      if (dto.seriesName !== undefined) scalarFields.seriesName = normalizeMetadataText(dto.seriesName);
      if (dto.seriesIndex !== undefined) scalarFields.seriesIndex = dto.seriesIndex ?? null;
    }
    if (dto.isbn10 !== undefined) scalarFields.isbn10 = dto.isbn10 ?? null;
    if (dto.isbn13 !== undefined) scalarFields.isbn13 = dto.isbn13 ?? null;
    if (dto.googleBooksId !== undefined) scalarFields.googleBooksId = dto.googleBooksId ?? null;
    if (dto.goodreadsId !== undefined) scalarFields.goodreadsId = dto.goodreadsId ?? null;
    if (dto.amazonId !== undefined) scalarFields.amazonId = dto.amazonId ?? null;
    if (dto.hardcoverId !== undefined) scalarFields.hardcoverId = dto.hardcoverId ?? null;
    if (dto.hardcoverEditionId !== undefined) scalarFields.hardcoverEditionId = dto.hardcoverEditionId ?? null;
    if (dto.openLibraryId !== undefined) scalarFields.openLibraryId = dto.openLibraryId ?? null;
    if (dto.itunesId !== undefined) scalarFields.itunesId = dto.itunesId ?? null;
    if (dto.audibleId !== undefined) scalarFields.audibleId = dto.audibleId ?? null;
    if (dto.librofmId !== undefined) scalarFields.librofmId = dto.librofmId ?? null;
    if (dto.koboId !== undefined) scalarFields.koboId = dto.koboId ?? null;
    if (dto.comicvineId !== undefined) scalarFields.comicvineId = dto.comicvineId ?? null;
    if (dto.ranobedbId !== undefined) scalarFields.ranobedbId = dto.ranobedbId ?? null;
    if (dto.lubimyczytacId !== undefined) scalarFields.lubimyczytacId = dto.lubimyczytacId ?? null;
    if (dto.aladinId !== undefined) scalarFields.aladinId = dto.aladinId ?? null;
    if (dto.rating !== undefined) scalarFields.rating = dto.rating ?? null;
    if (dto.audioMetadata) {
      if (dto.audioMetadata.durationSeconds !== undefined) scalarFields.durationSeconds = dto.audioMetadata.durationSeconds ?? null;
      if (dto.audioMetadata.abridged !== undefined) scalarFields.abridged = dto.audioMetadata.abridged ?? false;
      if (dto.audioMetadata.chapters !== undefined) {
        // Cleaned rather than rejected: this field shipped without ordering or title rules, and
        // released clients must keep getting a 200 for a body that used to be accepted.
        const chapters = dto.audioMetadata.chapters?.length ? normalizeAudiobookChapters(dto.audioMetadata.chapters) : null;
        scalarFields.chapters = chapters;
        Object.assign(scalarFields, chapterProvenance(chapters, options.chaptersSource ?? 'manual', user.id));
        await this.audiobookChapters?.recordCurrentRevision(id);
      }
    }

    const communityRatings = this.normalizeCommunityRatingInputs(dto.communityRatings);
    const scalarFieldCount = Object.keys(scalarFields).length;
    // Scalar edits and series memberships already move updatedAt; these lists replace rows in their own tables.
    const touchesUpdatedAt =
      scalarFieldCount === 0 &&
      (dto.authors !== undefined ||
        dto.genres !== undefined ||
        dto.tags !== undefined ||
        dto.audioMetadata?.narrators !== undefined ||
        dto.sortTitle !== undefined);
    const hasFileMetadataUpdate = Object.entries(dto).some(([field, value]) => field !== 'sortTitle' && value !== undefined);
    const customMetadataLibraryId = dto.customMetadata !== undefined ? await this.bookRepo.findLibraryIdByBookId(id) : null;
    if (dto.customMetadata !== undefined && customMetadataLibraryId === null) throw new NotFoundException(`Book ${id} not found`);
    let replacedAuthorIds: number[] = [];
    let normalizedLockedFields: BookMetadataLockField[] | undefined;
    let write: WriteResult | null = null;
    let libraryAutoWriteEnabled = false;
    let rename: FileRenameResult | undefined;

    await this.bookRepo.withTransaction(async (tx) => {
      if (scalarFieldCount > 0) {
        scalarFields.updatedAt = new Date();
        await this.bookRepo.updateMetadataFields(id, scalarFields, tx);
      }
      this.throwIfMetadataUpdateFailpoint('afterScalarUpdate');

      // After the scalar update, so a title written in the same save is what a reset regenerates from.
      if (dto.sortTitle !== undefined) {
        await this.bookRepo.setSortTitleOverride(id, dto.sortTitle, tx);
      }

      if (communityRatings !== undefined) {
        await this.bookRepo.replaceCommunityRatings(id, communityRatings, tx);
      }

      if (dto.seriesMemberships !== undefined) {
        const previous = (await this.seriesMemberships?.findByBookId(id, tx)) ?? [];
        const totalOptions = { previousSeriesIds: new Set(previous.map((membership) => membership.seriesId)) };
        await this.seriesMemberships?.replaceForBook(id, dto.seriesMemberships, tx, { joinMagazines: true });
        // After replaceForBook, because it is what creates any series row the editor named.
        for (const membership of dto.seriesMemberships ?? []) {
          if (membership.expectedBookCount === undefined || membership.kind === 'periodical') continue;
          await this.seriesExpectedCount?.setManual(membership.seriesName, membership.expectedBookCount ?? null, tx, totalOptions);
        }
      }
      this.throwIfMetadataUpdateFailpoint('afterSeriesMembershipsReplace');

      if (dto.comicMetadata) {
        await this.comicMetadataService.upsert(id, dto.comicMetadata, tx);
      }
      this.throwIfMetadataUpdateFailpoint('afterComicMetadataUpsert');

      if (dto.authors !== undefined) {
        replacedAuthorIds = await this.metadataService.replaceAuthors(
          id,
          dto.authors.map((name) => ({ name, sortName: null })),
          { executor: tx, emitEvent: false },
        );
      }
      this.throwIfMetadataUpdateFailpoint('afterAuthorsReplace');

      if (dto.audioMetadata?.narrators !== undefined) {
        await this.narratorService.replaceForBook(id, dto.audioMetadata.narrators, { executor: tx });
      }
      this.throwIfMetadataUpdateFailpoint('afterNarratorsReplace');

      if (dto.genres !== undefined) {
        await this.metadataService.replaceGenres(id, dto.genres, { executor: tx });
      }
      this.throwIfMetadataUpdateFailpoint('afterGenresReplace');

      if (dto.tags !== undefined) {
        await this.metadataService.replaceTags(id, dto.tags, { executor: tx });
      }
      this.throwIfMetadataUpdateFailpoint('afterTagsReplace');

      if (dto.customMetadata !== undefined) {
        await this.customMetadataService.updateBookValues(id, customMetadataLibraryId!, dto.customMetadata, tx);
      }

      if (options.lockedFields !== undefined) {
        normalizedLockedFields = await this.bookMetadataLockService.replaceLockedFields(id, options.lockedFields, tx);
      }

      // Last, so the books row is locked after the metadata rows, the order every scalar edit takes.
      if (touchesUpdatedAt) {
        await this.bookRepo.touchUpdatedAt([id], tx);
      }

      this.throwIfMetadataUpdateFailpoint('beforeTransactionCommit');
    });

    if (externalIds) await this.providerIdStore?.write(id, externalIds.ids, externalIds.links);

    if (dto.authors !== undefined) {
      this.metadataService.emitAuthorsReplaced(id, replacedAuthorIds);
    }

    if (dto.rating !== undefined) {
      await this.writePersonalRatings([id], dto.rating, user.id);
    }

    // Clearing is intentionally not propagated, so it can't disrupt an unrelated active sync.
    if (dto.hardcoverEditionId != null) {
      this.achievementEvents?.emit(ACHIEVEMENT_EVENT_BOOK_HARDCOVER_EDITION_CHANGED, {
        userId: user.id,
        bookId: id,
        hardcoverEditionId: dto.hardcoverEditionId,
      });
    }

    if (hasFileMetadataUpdate) {
      this.embedder?.embedBook(id).catch((err: Error) => this.logger.warn(`Embedding failed for book ${id}: ${err.message}`));
      const hasRenameRelevantField =
        dto.seriesMemberships !== undefined ||
        Array.from(RENAME_RELEVANT_FIELDS).some((field) => (dto as Record<string, unknown>)[field] !== undefined);
      const postSaveMode = options.postSaveMode ?? 'schedule';
      if (postSaveMode === 'sync') {
        const settingsResult = await this.findLibraryWriteSettingsAfterSave(id);
        const settings = settingsResult.settings;
        write = settingsResult.writeFailure;
        libraryAutoWriteEnabled = !settings?.readOnly && (settings?.fileWriteEnabled ?? false);
        this.fileWriteService?.cancelPendingWrite(id);
        this.fileRenameService?.cancelPendingRename(id);

        if (libraryAutoWriteEnabled) {
          write = await this.writeMetadataToFileAfterSave(id, user);
        }

        const syncWriteFailed = write?.status === 'failed';
        if (hasRenameRelevantField && !settings?.readOnly && settings?.fileRenameEnabled && !syncWriteFailed) {
          rename = await this.renameFileAfterSave(id, user);
        }
      } else {
        this.fileWriteService?.scheduleWrite(id, 'auto', user.id);
        if (hasRenameRelevantField) {
          this.fileRenameService?.scheduleRename(id, user.id);
        }
      }
      await this.scoreService.calculateAndSave(id);
    } else if (normalizedLockedFields !== undefined || dto.sortTitle !== undefined) {
      this.bookChanges?.notify({ bookIds: [id] });
    }

    const detail = await this.getEditedDetail(id, user);
    return { detail, scalarFieldCount, normalizedLockedFields, write, libraryAutoWriteEnabled, rename };
  }

  private async findLibraryWriteSettingsAfterSave(bookId: number): Promise<LibraryWriteSettingsLookupResult> {
    const startedAt = Date.now();
    try {
      return {
        settings: (await this.fileWriteService?.findLibraryWriteSettingsForBook(bookId)) ?? null,
        writeFailure: null,
      };
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[book.update_metadata_file_write_settings] [fail] bookId=${bookId} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - post-save file write settings lookup failed`,
      );
      return {
        settings: null,
        writeFailure: {
          status: 'failed',
          fieldsWritten: [],
          durationMs: Date.now() - startedAt,
          reason: 'file write settings unavailable',
        },
      };
    }
  }

  private async writeMetadataToFileAfterSave(bookId: number, user: RequestUser): Promise<WriteResult> {
    try {
      return (
        (await this.fileWriteService?.writeToFile(bookId, 'sync', user.id, false, false, true)) ?? {
          status: 'skipped',
          fieldsWritten: [],
          durationMs: 0,
          reason: 'file write service unavailable',
        }
      );
    } catch (err) {
      return {
        status: 'failed',
        fieldsWritten: [],
        durationMs: 0,
        reason: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async renameFileAfterSave(bookId: number, user: RequestUser): Promise<FileRenameResult | undefined> {
    const startedAt = Date.now();
    try {
      const rename = await this.fileRenameService?.performRename(bookId, user.id, false, true);
      // The save answers without a rename outcome on screen in most clients, and this one needs the user to act.
      if (rename?.code !== 'target_folder_has_copy') return undefined;
      await this.fileRenameService.notifyRenameSkipped(user.id, bookId, rename.reason!);
      return rename;
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[book.update_metadata_rename] [fail] bookId=${bookId} userId=${user.id} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - post-save file rename failed`,
      );
    }
  }

  async updateMetadataLocks(id: number, lockedFields: string[], user: RequestUser): Promise<BookDetailDto> {
    const event = 'book.update_metadata_locks';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] bookId=${id} userId=${user.id} - metadata lock update started`);
    try {
      await this.verifyBookAccess(id, user, 'editor');
      const normalizedLockedFields = await this.bookMetadataLockService.replaceLockedFields(id, lockedFields);
      this.bookChanges?.notify({ bookIds: [id] });
      const detail = await this.getEditedDetail(id, user);
      this.logger.log(
        `[${event}] [end] bookId=${id} durationMs=${Date.now() - startedAt} lockedFields=${normalizedLockedFields.length} - metadata lock update completed`,
      );
      return detail;
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] bookId=${id} userId=${user.id} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - metadata lock update failed`,
      );
      throw err;
    }
  }

  setMetadataUpdateFailpointForTests(failpoint: MetadataUpdateFailpoint | null): void {
    if (failpoint !== null && !METADATA_UPDATE_FAILPOINTS.includes(failpoint)) {
      throw new InternalServerErrorException(`Unknown metadata update failpoint: ${failpoint}`);
    }
    this.metadataUpdateFailpoint = failpoint;
  }

  clearMetadataUpdateFailpointForTests(): void {
    this.metadataUpdateFailpoint = null;
  }

  private throwIfMetadataUpdateFailpoint(stage: MetadataUpdateFailpoint): void {
    if (this.metadataUpdateFailpoint !== stage) return;
    this.metadataUpdateFailpoint = null;
    throw new InternalServerErrorException(`Metadata update failpoint triggered: ${stage}`);
  }

  async embedAll(): Promise<{ queued: number }> {
    const event = 'book.embed_all';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] - embed all started`);
    try {
      if (!this.embedder) {
        this.logger.log(`[${event}] [end] durationMs=${Date.now() - startedAt} queued=0 runStarted=false - embed all completed`);
        return { queued: 0 };
      }
      if (this.embeddingRun) {
        this.logger.log(`[${event}] [end] durationMs=${Date.now() - startedAt} queued=0 runStarted=false alreadyRunning=true - embed all completed`);
        return { queued: 0 };
      }
      const bookIds = await this.bookRepo.findAllIds();
      this.embeddingRun = this.runEmbeddings(bookIds).finally(() => {
        this.embeddingRun = null;
      });
      this.logger.log(`[${event}] [end] durationMs=${Date.now() - startedAt} queued=${bookIds.length} runStarted=true - embed all completed`);
      return { queued: bookIds.length };
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(`[${event}] [fail] durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - embed all failed`);
      throw err;
    }
  }

  private async runEmbeddings(bookIds: number[]): Promise<void> {
    const event = 'book.run_embeddings';
    const startedAt = Date.now();
    const batch = 10;
    this.logger.log(`[${event}] [start] totalBooks=${bookIds.length} batchSize=${batch} - embeddings run started`);
    if (!this.embedder) {
      this.logger.log(
        `[${event}] [end] totalBooks=${bookIds.length} durationMs=${Date.now() - startedAt} processed=0 failed=0 - embeddings run completed`,
      );
      return;
    }
    let processed = 0;
    let failed = 0;
    for (let i = 0; i < bookIds.length; i += batch) {
      const currentBatch = bookIds.slice(i, i + batch);
      const results = await Promise.allSettled(currentBatch.map((id) => this.embedder!.embedBook(id)));
      for (let batchIndex = 0; batchIndex < results.length; batchIndex += 1) {
        const result = results[batchIndex]!;
        const bookId = currentBatch[batchIndex]!;
        if (result.status === 'fulfilled') {
          processed += 1;
          continue;
        }
        failed += 1;
        const reason = result.reason;
        const errorClass = reason instanceof Error ? reason.name : 'Error';
        const errorMessage = sanitizeLogValue(reason instanceof Error ? reason.message : String(reason));
        this.logger.warn(
          `[${event}] [fail] bookId=${bookId} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - embedding run item failed`,
        );
      }
    }
    this.logger.log(
      `[${event}] [end] totalBooks=${bookIds.length} durationMs=${Date.now() - startedAt} processed=${processed} failed=${failed} - embeddings run completed`,
    );
  }

  async getProgress(userId: number, fileId: number, user: RequestUser) {
    await this.verifyFileAccess(fileId, user);
    return this.bookRepo.findProgress(userId, fileId);
  }

  async getBookProgress(userId: number, bookId: number, user: RequestUser) {
    await this.verifyBookAccess(bookId, user);
    const rows = await this.bookRepo.findProgressByBook(userId, bookId);
    return rows.map((row) => ({
      fileId: row.fileId,
      cfi: row.cfi ?? null,
      pageNumber: row.pageNumber ?? null,
      positionSeconds: row.positionSeconds ?? null,
      mediaOverlayFragment: row.mediaOverlayFragment ?? null,
      mediaOverlaySectionIndex: row.mediaOverlaySectionIndex ?? null,
      percentage: row.percentage ?? 0,
      koboLocationSource: row.koboLocationSource ?? null,
      koboLocationType: row.koboLocationType ?? null,
      koboLocationValue: row.koboLocationValue ?? null,
      koboContentSourceProgressPercent: row.koboContentSourceProgressPercent ?? null,
      koreaderProgress: row.koreaderProgress ?? null,
      updatedAt: row.updatedAt ?? null,
      textUpdatedAt: row.textUpdatedAt ?? null,
    }));
  }

  async getAudioProgress(userId: number, bookId: number, user: RequestUser) {
    await this.verifyBookAccess(bookId, user);
    return this.bookRepo.findAudioProgress(userId, bookId);
  }

  async saveAudioProgress(userId: number, bookId: number, dto: UpsertAudioProgressDto, user: RequestUser, savedFrom: string | null = null) {
    const libraryId = await this.bookRepo.findLibraryIdByBookId(bookId);
    if (libraryId === null) throw new NotFoundException(`Book ${bookId} not found`);
    await this.libraryService.verifyAccess(user, libraryId);
    const currentFile = await this.verifyFileAccess(dto.currentFileId, user);
    if (currentFile.bookId !== bookId) {
      throw new BadRequestException(`currentFileId ${dto.currentFileId} does not belong to book ${bookId}`);
    }
    const previous = await this.bookRepo.findAudioProgress(userId, bookId);
    const saved = await this.bookRepo.upsertAudioProgress(userId, bookId, dto.currentFileId, dto.positionSeconds, dto.percentage);
    if (!saved) return;
    await this.audiobookEbookProgressSync?.syncFromAudioProgress({
      userId,
      bookId,
      currentFileId: dto.currentFileId,
      positionSeconds: dto.positionSeconds,
      percentage: dto.percentage,
      syncKobo: this.hasPermission(user, Permission.KoboSync),
      sourceUpdatedAt: saved.capturedAt,
      savedFrom,
    });
    const strongRereadEvidence = previous != null && previous.percentage - dto.percentage >= 10;
    await this.autoUpdateReadStatusForProgress(userId, { bookId, libraryId }, dto.percentage, {
      origin: 'bookorbit',
      timeZone: this.resolveUserTimeZone(user),
      strongRereadEvidence,
    });
    if (!previous || Math.round(previous.percentage) !== Math.round(saved.percentage)) {
      this.achievementEvents?.emit(AUDIOBOOK_PROGRESS_CHANGED_EVENT, { userId, bookId });
    }
  }

  async syncEbookProgressForAudiobookPlayback(
    user: RequestUser,
    bookId: number,
    currentFileId: number,
    positionSeconds: number,
    percentage: number,
    sourceUpdatedAt: Date,
    savedFrom: string | null = null,
  ): Promise<void> {
    await this.audiobookEbookProgressSync?.syncFromAudioProgress({
      userId: user.id,
      bookId,
      currentFileId,
      positionSeconds,
      percentage,
      syncKobo: this.hasPermission(user, Permission.KoboSync),
      sourceUpdatedAt,
      savedFrom,
    });
  }

  async autoUpdateReadStatusForProgress(
    userId: number,
    file: ProgressStatusFileContext,
    percentage: number,
    activity: AutoReadingActivity = {},
  ): Promise<void> {
    const startedAt = Date.now();
    try {
      const library = await this.libraryService.findOne(file.libraryId);
      await this.userBookStatusService.autoUpdate(
        userId,
        file.bookId,
        percentage,
        library.readingThreshold,
        library.markAsFinishedPercentComplete,
        activity,
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        `[book.progress_status_update] [fail] userId=${userId} bookId=${file.bookId} libraryId=${file.libraryId} durationMs=${Date.now() - startedAt} errorClass=${err.constructor.name} error="${sanitizeLogValue(err.message)}" - auto status update failed`,
      );
    }
  }

  /**
   * Advances the Kobo bookmark for progress reported by non-web readers (KOReader).
   * Percent-only: the precise KoboSpan Location is computed at delivery time by the
   * Kobo reading-state pull path.
   */
  async syncKoboReadingStateForExternalProgress(userId: number, fileId: number, percentage: number): Promise<void> {
    if (!(await this.bookRepo.isKoboTwoWayProgressSyncEnabled(userId))) return;
    await this.bookRepo.syncKoboReadingStateFromProgress(userId, fileId, percentage, null, null, null, null);
  }

  /**
   * Where a write leaves the file's text position.
   *
   * A text write speaks for it outright, backwards included, because turning back is reading. A
   * narration write only ever carries it forward: the narration marker and the page a reader
   * reached are different places, and a read-along that resumes behind the page must not drag the
   * page back to it. The audiobook-to-ebook sync deliberately does not come through here, since
   * moving the text position is that feature's whole purpose and it has its own setting.
   */
  private async resolveTextPosition(
    fileId: number,
    dto: SaveProgressDto,
    previous: { percentage: number; cfi: string | null; pageNumber: number | null } | null,
  ) {
    if (dto.source !== 'narration') {
      return { percentage: dto.percentage, cfi: dto.cfi ?? null, pageNumber: dto.pageNumber ?? null, moved: true };
    }
    const stored = previous?.percentage ?? 0;
    // The sentence being narrated is where a listener is, to the sentence. A narration percentage is
    // too coarse to tell (it can hold still across a page or more) and the page a client reports is
    // its own page start, so a phone, a Kobo or KOReader opened pages behind what was heard.
    const sentence = await this.narratedSentenceCfi(fileId, dto);
    const order = sentence && previous?.cfi ? compareCfi(sentence, previous.cfi) : sentence ? 1 : null;
    if (sentence && order !== null) {
      return order > 0
        ? { percentage: Math.max(stored, dto.percentage), cfi: sentence, pageNumber: previous?.pageNumber ?? null, moved: true }
        : { percentage: stored, cfi: previous?.cfi ?? null, pageNumber: previous?.pageNumber ?? null, moved: false };
    }
    if (dto.percentage > stored) {
      return { percentage: dto.percentage, cfi: dto.cfi ?? previous?.cfi ?? null, pageNumber: previous?.pageNumber ?? null, moved: true };
    }
    return { percentage: stored, cfi: previous?.cfi ?? null, pageNumber: previous?.pageNumber ?? null, moved: false };
  }

  private async narratedSentenceCfi(fileId: number, dto: SaveProgressDto): Promise<string | null> {
    const fragment = dto.mediaOverlayFragment?.slice(dto.mediaOverlayFragment.lastIndexOf('#') + 1);
    if (!this.positionConverter || !fragment || typeof dto.mediaOverlaySectionIndex !== 'number') return null;
    try {
      const outcome = await this.positionConverter.fragmentToPositions({ bookFileId: fileId, chapterIndex: dto.mediaOverlaySectionIndex, fragment });
      return outcome.status === 'failed' ? null : (outcome.cfi ?? null);
    } catch {
      return null;
    }
  }

  /**
   * A narration write's percentage, checked against where its position sits in the narration. The
   * iOS store keeps its percentage forward-only beside the player, so a phone listening from the
   * start after a reset sent its old 85% with it, and every device showed 85%. A client's figure
   * within a few points stands, since its total for the narration can differ a little from ours.
   */
  private withNarrationPercentage(
    file: { mediaOverlayAvailable?: boolean | null; mediaOverlayDurationSeconds?: number | null },
    dto: SaveProgressDto,
  ): SaveProgressDto {
    const total = file.mediaOverlayDurationSeconds;
    const position = dto.positionSeconds;
    if (dto.source !== 'narration' || file.mediaOverlayAvailable !== true || typeof position !== 'number' || !Number.isFinite(position)) return dto;
    if (typeof total !== 'number' || !Number.isFinite(total) || total <= 0) return dto;
    const narrated = Math.min(100, Math.max(0, (position / total) * 100));
    return Math.abs(narrated - dto.percentage) > NARRATION_PERCENT_TOLERANCE ? { ...dto, percentage: narrated } : dto;
  }

  async saveProgress(
    userId: number,
    fileId: number,
    request: SaveProgressDto,
    user: RequestUser,
    editedAt?: Date,
    savedFrom: string | null = null,
  ): Promise<boolean> {
    const file = await this.verifyFileAccess(fileId, user);
    const dto = this.withNarrationPercentage(file, request);
    const previous = await this.bookRepo.findProgress(userId, fileId);
    const now = new Date();
    const text = await this.resolveTextPosition(fileId, dto, previous ?? null);
    const saved = await this.bookRepo.upsertProgress(
      userId,
      fileId,
      text.cfi,
      text.pageNumber,
      text.percentage,
      // Omitted, these keep the narration marker the file holds; only an explicit null clears it.
      dto.positionSeconds,
      dto.mediaOverlayFragment,
      dto.mediaOverlaySectionIndex,
      dto.koboLocationSource ?? null,
      dto.koboLocationType ?? null,
      dto.koboLocationValue ?? null,
      dto.koboContentSourceProgressPercent ?? null,
      dto.koreaderProgress ?? null,
      dto.source === 'narration' ? { percentage: dto.percentage, updatedAt: now } : null,
      text.moved ? now : null,
      editedAt,
      savedFrom,
    );
    if (!saved) return false;
    if (progressStage(previous?.percentage) !== progressStage(text.percentage)) this.bookChanges?.notify({ userId });
    // Everything downstream reads the position the file now holds, not the one the client sent.
    // A narration write that did not move the text position must not move a Kobo bookmark, an
    // audiobook position, or a read status either.
    if (
      (file.format === 'epub' || file.format === 'kepub') &&
      this.hasPermission(user, Permission.KoboSync) &&
      (await this.bookRepo.isKoboTwoWayProgressSyncEnabled(userId))
    ) {
      await this.bookRepo.syncKoboReadingStateFromProgress(
        userId,
        fileId,
        text.percentage,
        dto.koboLocationSource ?? null,
        dto.koboLocationType ?? null,
        dto.koboLocationValue ?? null,
        dto.koboContentSourceProgressPercent ?? null,
      );
    }
    await this.audiobookEbookProgressSync?.syncFromEbookProgress({
      userId,
      bookId: file.bookId,
      bookFileId: fileId,
      percentage: text.percentage,
      cfi: text.cfi,
      koreaderProgress: dto.koreaderProgress ?? null,
      positionSeconds: dto.source === 'text' ? null : (dto.positionSeconds ?? null),
      mediaOverlayFragment: dto.source === 'text' ? null : (dto.mediaOverlayFragment ?? null),
      mediaOverlaySectionIndex: dto.source === 'text' ? null : (dto.mediaOverlaySectionIndex ?? null),
      sourceUpdatedAt: now,
      syncSiblingEpubs: text.moved,
      savedFrom,
    });
    if (dto.source !== 'narration') {
      await this.audiobookEbookProgressSync?.advanceNarrationToText({
        userId,
        bookId: file.bookId,
        bookFileId: fileId,
        percentage: text.percentage,
        cfi: text.cfi,
        koreaderProgress: text.cfi ? null : (dto.koreaderProgress ?? null),
        sourceUpdatedAt: now,
      });
    }
    // A file position can be replayed by another client without any new reading.
    await this.autoUpdateReadStatusForProgress(userId, file, text.percentage, {
      origin: 'bookorbit',
      timeZone: this.resolveUserTimeZone(user),
    });
    return true;
  }

  async syncAudioProgressForExternalEbookProgress(
    userId: number,
    bookId: number,
    bookFileId: number,
    percentage: number,
    locators: {
      cfi?: string | null;
      koreaderProgress?: string | null;
      positionSeconds?: number | null;
      mediaOverlayFragment?: string | null;
      mediaOverlaySectionIndex?: number | null;
      sourceUpdatedAt?: Date;
      syncSiblingEpubs?: boolean;
      savedFrom?: string | null;
    } = {},
  ): Promise<void> {
    await this.audiobookEbookProgressSync?.syncFromEbookProgress({
      userId,
      bookId,
      bookFileId,
      percentage,
      cfi: locators.cfi ?? null,
      koreaderProgress: locators.koreaderProgress ?? null,
      positionSeconds: locators.positionSeconds ?? null,
      mediaOverlayFragment: locators.mediaOverlayFragment ?? null,
      mediaOverlaySectionIndex: locators.mediaOverlaySectionIndex ?? null,
      sourceUpdatedAt: locators.sourceUpdatedAt,
      syncSiblingEpubs: locators.syncSiblingEpubs,
      savedFrom: locators.savedFrom,
    });
    await this.audiobookEbookProgressSync?.advanceNarrationToText({
      userId,
      bookId,
      bookFileId,
      percentage,
      cfi: locators.cfi ?? null,
      koreaderProgress: locators.koreaderProgress ?? null,
      sourceUpdatedAt: locators.sourceUpdatedAt,
    });
  }

  async clearFileProgress(userId: number, fileId: number, user: RequestUser): Promise<void> {
    const file = await this.verifyFileAccess(fileId, user);
    const resetAt = new Date();
    await this.bookRepo.clearFileProgress(userId, fileId);
    this.bookChanges?.notify({ userId });
    await this.audiobookEbookProgressSync?.startNarrationAfterReset({ userId, bookId: file.bookId, fileIds: [fileId], resetAt });
  }

  async clearBookProgressForReread(userId: number, bookId: number, user: RequestUser): Promise<void> {
    await this.verifyBookAccess(bookId, user);
    const resetAt = new Date();
    await this.bookRepo.clearBookProgress(userId, bookId);
    this.bookChanges?.notify({ userId });
    await this.audiobookEbookProgressSync?.startNarrationAfterReset({ userId, bookId, resetAt });
  }

  async setReadStatus(bookId: number, dto: SetStatusDto, user: RequestUser): Promise<UserBookStatus> {
    await this.verifyBookAccess(bookId, user);
    const hasStatus = dto.status !== undefined;
    const hasStartedAt = dto.startedAt !== undefined;
    const hasFinishedAt = dto.finishedAt !== undefined;
    if (!hasStatus && !hasStartedAt && !hasFinishedAt) {
      throw new BadRequestException('At least one of status, startedAt, or finishedAt is required');
    }

    const timeZone = this.resolveUserTimeZone(user);
    const patch: { status?: ReadStatus; startedAt?: Date | null; finishedAt?: Date | null } = {};

    let startedKey: string | null | undefined;
    if (hasStartedAt) {
      if (dto.startedAt === null) {
        patch.startedAt = null;
        startedKey = null;
      } else {
        const normalized = this.parseManualReadDateInput(dto.startedAt, 'startedAt', timeZone);
        patch.startedAt = normalized.date;
        startedKey = normalized.dateKey;
      }
    }

    let finishedKey: string | null | undefined;
    if (hasFinishedAt) {
      if (dto.finishedAt === null) {
        patch.finishedAt = null;
        finishedKey = null;
      } else {
        const normalized = this.parseManualReadDateInput(dto.finishedAt, 'finishedAt', timeZone);
        patch.finishedAt = normalized.date;
        finishedKey = normalized.dateKey;
      }
    }

    if (hasStatus && dto.status !== undefined) {
      patch.status = dto.status;
    }

    const dateKeys = {
      ...(startedKey ? { startedOn: startedKey } : {}),
      ...(finishedKey ? { endedOn: finishedKey } : {}),
    };
    const updated =
      Object.keys(dateKeys).length > 0
        ? await this.userBookStatusService.updateManual(user.id, bookId, patch, dateKeys)
        : await this.userBookStatusService.updateManual(user.id, bookId, patch);
    return this.toDateOnlyReadStatus(updated, timeZone);
  }

  private resolveUserTimeZone(user: RequestUser): string {
    const timezoneValue = (user.settings as { timezone?: unknown } | undefined)?.timezone;
    return resolveTimeZone(timezoneValue, 'UTC');
  }

  private parseManualReadDateInput(
    value: string | null | undefined,
    field: 'startedAt' | 'finishedAt',
    timeZone: string,
  ): { dateKey: string; date: Date } {
    if (typeof value !== 'string') {
      throw new BadRequestException(`${field} must be a date string or null`);
    }
    const trimmed = value.trim();
    if (!trimmed) {
      throw new BadRequestException(`${field} must be a non-empty date string`);
    }

    const dateKey = this.normalizeInputToDateKey(trimmed, field, timeZone);
    const todayKey = toDateKeyInTimeZone(new Date(), timeZone);
    if (dateKey > todayKey) {
      throw new BadRequestException({
        message: `${field} cannot be in the future`,
        errorCode: field === 'startedAt' ? READING_DATE_ERROR_CODES.startedInFuture : READING_DATE_ERROR_CODES.finishedInFuture,
      });
    }
    return {
      dateKey,
      date: toTimeZoneStartOfDay(dateKey, timeZone),
    };
  }

  private normalizeInputToDateKey(value: string, field: 'startedAt' | 'finishedAt', timeZone: string): string {
    if (isDateKey(value)) {
      return value;
    }
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException(`${field} must be a valid date`);
    }
    return toDateKeyInTimeZone(parsed, timeZone);
  }

  private normalizeStoredStatusDateKey(value: string | null, timeZone: string): string | null {
    if (!value) return null;
    if (isDateKey(value)) return value;
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return null;
    return toDateKeyInTimeZone(parsed, timeZone);
  }

  private toDateOnlyReadStatus(status: UserBookStatus, timeZone: string): UserBookStatus {
    return {
      ...status,
      startedAt: this.normalizeStoredStatusDateKey(status.startedAt, timeZone),
      finishedAt: this.normalizeStoredStatusDateKey(status.finishedAt, timeZone),
    };
  }

  async bulkSetStatus(bookIds: number[], dto: Pick<SetStatusDto, 'status' | 'startedAt' | 'finishedAt'>, user: RequestUser): Promise<void> {
    if (dto.status === undefined) throw new BadRequestException('status is required');
    const status = dto.status;
    const event = 'book.bulk.set_status';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] userId=${user.id} count=${bookIds.length} status=${status} - bulk set status started`);
    await this.verifyLibraryAccessForBookIds(bookIds, user);
    const timeZone = this.resolveUserTimeZone(user);
    const datePatch: { startedAt?: Date | null; finishedAt?: Date | null } = {};
    const dateKeys: { startedOn?: string | null; endedOn?: string | null } = {};

    if (dto.startedAt !== undefined) {
      if (dto.startedAt === null) {
        datePatch.startedAt = null;
        dateKeys.startedOn = null;
      } else {
        const normalized = this.parseManualReadDateInput(dto.startedAt, 'startedAt', timeZone);
        datePatch.startedAt = normalized.date;
        dateKeys.startedOn = normalized.dateKey;
      }
    }
    if (dto.finishedAt !== undefined) {
      if (dto.finishedAt === null) {
        datePatch.finishedAt = null;
        dateKeys.endedOn = null;
      } else {
        const normalized = this.parseManualReadDateInput(dto.finishedAt, 'finishedAt', timeZone);
        datePatch.finishedAt = normalized.date;
        dateKeys.endedOn = normalized.dateKey;
      }
    }

    await this.userBookStatusService.bulkSetManual(user.id, bookIds, status, datePatch, dateKeys, timeZone);
    this.logger.log(
      `[${event}] [end] userId=${user.id} count=${bookIds.length} status=${status} durationMs=${Date.now() - startedAt} - bulk set status completed`,
    );
  }

  /** Books whose `rating` is locked are skipped. A CAWPILE rating is stored beside the stars it set. */
  async bulkSetRating(bookIds: number[], rating: number | null, user: RequestUser, cawpile?: CawpileInput): Promise<void> {
    const event = 'book.bulk.set_rating';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] userId=${user.id} count=${bookIds.length} rating=${rating ?? 'null'} - bulk set rating started`);
    const { uniqueIds, updatableIds } = await this.ratingWritableBookIds(bookIds, user);
    if (updatableIds.length > 0) await this.writePersonalRatings(updatableIds, rating, user.id, cawpile);
    this.logger.log(
      `[${event}] [end] userId=${user.id} count=${uniqueIds.length} rating=${rating ?? 'null'} updated=${updatableIds.length} skippedLocked=${uniqueIds.length - updatableIds.length} durationMs=${Date.now() - startedAt} - bulk set rating completed`,
    );
  }

  /** Removes CAWPILE scores and keeps the stars. Books whose `rating` is locked are skipped. */
  async bulkClearCawpile(bookIds: number[], user: RequestUser): Promise<void> {
    const { updatableIds } = await this.ratingWritableBookIds(bookIds, user);
    if (updatableIds.length > 0) await this.bookRepo.bulkClearCawpile(updatableIds, user.id);
  }

  private async ratingWritableBookIds(bookIds: number[], user: RequestUser): Promise<{ uniqueIds: number[]; updatableIds: number[] }> {
    const uniqueIds = [...new Set(bookIds)];
    await this.verifyLibraryAccessForBookIds(uniqueIds, user, 'viewer', this.isSuperuser(user) ? undefined : user.contentFilters);
    const updatableIds: number[] = [];
    for (const ids of chunk(uniqueIds, BOOK_ID_QUERY_CHUNK)) {
      const lockedIds = await this.bookMetadataLockService.getBookIdsWithLockedField(ids, 'rating');
      updatableIds.push(...ids.filter((id) => !lockedIds.has(id)));
    }
    return { uniqueIds, updatableIds };
  }

  private async writePersonalRatings(bookIds: number[], rating: number | null, userId: number, cawpile?: CawpileInput): Promise<void> {
    await this.bookRepo.bulkSetRating(bookIds, rating, userId, cawpile);
    this.achievementEvents?.emit(ACHIEVEMENT_EVENT_BOOK_RATING_CHANGED, { userId, bookIds, rating });
  }

  private parseBulkOriginalPublishedYear(value: string | number | string[] | null | undefined): number | null {
    if (value === null || value === undefined) return null;
    const year = typeof value === 'number' ? value : Array.isArray(value) ? Number.NaN : Number(value);
    if (!isOriginalPublishedYear(year)) throw new BadRequestException('originalPublishedYear must be a whole year from 1 to 2200');
    return year;
  }

  async bulkSetMetadata(bookIds: number[], field: BulkMetadataField, value: string | number | string[] | null, user: RequestUser): Promise<void> {
    const event = 'book.bulk.set_metadata';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] userId=${user.id} count=${bookIds.length} field=${field} - bulk set metadata started`);
    await this.verifyLibraryAccessForBookIds(bookIds, user, 'editor');
    const lockField = BULK_METADATA_LOCK_FIELD_BY_FIELD[field];
    const lockedIds = await this.bookMetadataLockService.getBookIdsWithLockedField(bookIds, lockField);
    const updatableIds = bookIds.filter((bookId) => !lockedIds.has(bookId));
    if (updatableIds.length > 0) {
      const normalizeListValue = (raw: string | number | string[] | null, collapseWhitespace = false): string[] => {
        const values = Array.isArray(raw) ? raw.map(String) : raw === null ? [] : [String(raw)];
        return collapseWhitespace ? this.normalizePersonNameListValues(values) : this.normalizeListValues(values);
      };
      if (field === 'originalPublishedYear') {
        await this.bookRepo.bulkUpdateMetadataFields(updatableIds, {
          originalPublishedYear: this.parseBulkOriginalPublishedYear(value),
          updatedAt: new Date(),
        });
      } else if (field === 'seriesName' || field === 'publisher' || field === 'language' || field === 'publishedYear' || field === 'editionName') {
        if (field === 'publishedYear') {
          const year = value === null ? null : typeof value === 'number' ? value : Number(value);
          if (year !== null && (!Number.isFinite(year) || !Number.isInteger(year))) {
            throw new BadRequestException('Invalid publishedYear value');
          }
          await this.bookRepo.bulkUpdateMetadataFields(updatableIds, { publishedDate: null, publishedYear: year, updatedAt: new Date() });
        } else {
          const textValue =
            field === 'language'
              ? value === null
                ? null
                : String(value).trim() || null
              : value === null
                ? null
                : normalizeMetadataText(String(value));
          await this.bookRepo.bulkUpdateMetadataFields(updatableIds, { [field]: textValue?.length ? textValue : null, updatedAt: new Date() });
        }
      } else {
        const names = normalizeListValue(value, field === 'authors' || field === 'narrators');
        await this.bookRepo.withTransaction(async (tx) => {
          for (const bookId of updatableIds) {
            if (field === 'authors') {
              await this.metadataService.replaceAuthors(
                bookId,
                names.map((name) => ({ name, sortName: null })),
                { executor: tx },
              );
              continue;
            }
            if (field === 'genres') {
              await this.metadataService.replaceGenres(bookId, names, { executor: tx });
              continue;
            }
            if (field === 'tags') {
              await this.metadataService.replaceTags(bookId, names, { executor: tx });
              continue;
            }
            await this.narratorService.replaceForBook(bookId, names, { executor: tx });
          }
          await this.bookRepo.touchUpdatedAt(updatableIds, tx);
        });
      }
      await this.triggerPostMetadataUpdateEffects(updatableIds, user.id);
    }
    this.logger.log(
      `[${event}] [end] userId=${user.id} count=${bookIds.length} field=${field} updated=${updatableIds.length} skippedLocked=${lockedIds.size} durationMs=${Date.now() - startedAt} - bulk set metadata completed`,
    );
  }

  async bulkUpdateTags(bookIds: number[], mode: 'add' | 'remove' | 'replace', tags: string[], user: RequestUser): Promise<void> {
    const event = 'book.bulk.update_tags';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] userId=${user.id} count=${bookIds.length} mode=${mode} tagCount=${tags.length} - bulk update tags started`);
    await this.verifyLibraryAccessForBookIds(bookIds, user, 'editor');
    await this.bookRepo.withTransaction(async (tx) => {
      if (mode === 'replace') {
        for (const bookId of bookIds) {
          await this.metadataService.replaceTags(bookId, tags, { executor: tx });
        }
      } else {
        const currentTagsMap = await this.bookRepo.findTagsByBookIds(bookIds, tx);
        for (const bookId of bookIds) {
          const current = currentTagsMap.get(bookId) ?? [];
          const next = mode === 'add' ? [...new Set([...current, ...tags])] : current.filter((t) => !tags.includes(t));
          await this.metadataService.replaceTags(bookId, next, { executor: tx });
        }
      }
      await this.bookRepo.touchUpdatedAt(bookIds, tx);
    });
    await this.triggerPostMetadataUpdateEffects(bookIds, user.id);

    this.logger.log(
      `[${event}] [end] userId=${user.id} count=${bookIds.length} mode=${mode} tagCount=${tags.length} durationMs=${Date.now() - startedAt} - bulk update tags completed`,
    );
  }

  async bulkSetMetadataLock(bookIds: number[], locked: boolean, user: RequestUser): Promise<void> {
    const event = 'book.bulk.set_metadata_lock';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] userId=${user.id} count=${bookIds.length} locked=${locked} - bulk set metadata lock started`);
    await this.verifyLibraryAccessForBookIds(bookIds, user, 'editor');
    const fields: BookMetadataLockField[] = locked ? [...BOOK_METADATA_LOCK_FIELDS] : [];
    await this.bookMetadataLockService.bulkReplaceLockedFields(bookIds, fields);
    this.bookChanges?.notify({ bookIds });
    this.logger.log(
      `[${event}] [end] userId=${user.id} count=${bookIds.length} locked=${locked} durationMs=${Date.now() - startedAt} - bulk set metadata lock completed`,
    );
  }

  async bulkEditMetadata(bookIds: number[], fields: BulkEditFieldsDto, user: RequestUser): Promise<BulkEditMetadataResult> {
    const event = 'book.bulk.edit_metadata';
    const startedAt = Date.now();
    const fieldNames = Object.keys(fields).filter((k) => (fields as unknown as Record<string, unknown>)[k] !== undefined);
    this.logger.log(`[${event}] [start] userId=${user.id} count=${bookIds.length} fields=${fieldNames.join(',')} - bulk edit metadata started`);

    if (!fields.hasAtLeastOneField()) {
      throw new BadRequestException('fields must contain at least one editable field');
    }
    if (!fields.hasValidArrayValues()) {
      throw new BadRequestException('array fields with add or remove mode must have a non-empty values array');
    }
    const originalPublishedYear = fields.originalPublishedYear ? this.parseBulkOriginalPublishedYear(fields.originalPublishedYear.value) : undefined;

    await this.verifyLibraryAccessForBookIds(bookIds, user, 'editor');

    const locksMap = await this.bookMetadataLockService.getLockedFieldsMap(bookIds);
    const fieldResults: Record<string, BulkEditFieldResult> = {};
    const allUpdatedBookIds = new Set<number>();

    const getUpdatableIds = (lockField: BookMetadataLockField): number[] => {
      return bookIds.filter((id) => {
        const locked = locksMap.get(id) ?? [];
        return !locked.includes(lockField);
      });
    };

    const getSeriesUpdatableIds = (): number[] => {
      return bookIds.filter((id) => {
        const locked = locksMap.get(id) ?? [];
        return !locked.includes('seriesName') && !locked.includes('seriesIndex');
      });
    };

    const recordResult = (fieldName: string, updatableIds: number[]) => {
      const skippedLocked = bookIds.length - updatableIds.length;
      fieldResults[fieldName] = { updated: updatableIds.length, skippedLocked };
      for (const id of updatableIds) allUpdatedBookIds.add(id);
    };

    const listEditedBookIds = new Set<number>();
    const recordListResult = (fieldName: string, updatableIds: number[]) => {
      recordResult(fieldName, updatableIds);
      for (const id of updatableIds) listEditedBookIds.add(id);
    };

    try {
      await this.bookRepo.withTransaction(async (tx) => {
        for (const fieldName of ['seriesName', 'publisher', 'language', 'editionName'] as const) {
          if (!fields[fieldName]) continue;
          const ids = getUpdatableIds(BULK_METADATA_LOCK_FIELD_BY_FIELD[fieldName]);
          recordResult(fieldName, ids);
          if (ids.length === 0) continue;
          const val = fields[fieldName].value;
          const textValue = fieldName === 'language' ? (val === null ? null : String(val).trim() || null) : normalizeMetadataText(val);
          await this.bookRepo.bulkUpdateMetadataFields(ids, { [fieldName]: textValue, updatedAt: new Date() }, tx);
        }

        if (fields.seriesMemberships !== undefined) {
          const ids = getSeriesUpdatableIds();
          recordResult('seriesMemberships', ids);
          for (const bookId of ids) {
            await this.seriesMemberships?.replaceForBook(bookId, fields.seriesMemberships, tx, { joinMagazines: true });
          }
        }

        if (fields.publishedYear) {
          const ids = getUpdatableIds('publishedYear');
          recordResult('publishedYear', ids);
          if (ids.length > 0) {
            const val = fields.publishedYear.value;
            if (val !== null && (!Number.isFinite(val) || !Number.isInteger(val))) {
              throw new BadRequestException('Invalid publishedYear value');
            }
            await this.bookRepo.bulkUpdateMetadataFields(ids, { publishedDate: null, publishedYear: val, updatedAt: new Date() }, tx);
          }
        }

        if (originalPublishedYear !== undefined) {
          const ids = getUpdatableIds('originalPublishedYear');
          recordResult('originalPublishedYear', ids);
          if (ids.length > 0) {
            await this.bookRepo.bulkUpdateMetadataFields(ids, { originalPublishedYear, updatedAt: new Date() }, tx);
          }
        }

        if (fields.authors) {
          const ids = getUpdatableIds('authors');
          recordListResult('authors', ids);
          if (ids.length > 0) {
            const names = this.normalizePersonNameListValues(fields.authors.values);
            if (fields.authors.mode === 'replace') {
              for (const bookId of ids) {
                await this.metadataService.replaceAuthors(
                  bookId,
                  names.map((name) => ({ name, sortName: null })),
                  { executor: tx },
                );
              }
            } else {
              const currentMap = await this.bookRepo.findAuthorsByBookIds(ids, tx);
              for (const bookId of ids) {
                const current = currentMap.get(bookId) ?? [];
                const merged =
                  fields.authors!.mode === 'add'
                    ? this.normalizePersonNameListValues([...current, ...names])
                    : this.removePersonNameValues(current, names);
                await this.metadataService.replaceAuthors(
                  bookId,
                  merged.map((name) => ({ name, sortName: null })),
                  { executor: tx },
                );
              }
            }
          }
        }

        if (fields.genres) {
          const ids = getUpdatableIds('genres');
          recordListResult('genres', ids);
          if (ids.length > 0) {
            const names = this.normalizeListValues(fields.genres.values);
            if (fields.genres.mode === 'replace') {
              for (const bookId of ids) {
                await this.metadataService.replaceGenres(bookId, names, { executor: tx });
              }
            } else {
              const currentMap = await this.bookRepo.findGenresByBookIds(ids, tx);
              for (const bookId of ids) {
                const current = currentMap.get(bookId) ?? [];
                const merged = fields.genres!.mode === 'add' ? [...new Set([...current, ...names])] : current.filter((n) => !names.includes(n));
                await this.metadataService.replaceGenres(bookId, merged, { executor: tx });
              }
            }
          }
        }

        if (fields.tags) {
          const ids = getUpdatableIds('tags');
          recordListResult('tags', ids);
          if (ids.length > 0) {
            const names = this.normalizeListValues(fields.tags.values);
            if (fields.tags.mode === 'replace') {
              for (const bookId of ids) {
                await this.metadataService.replaceTags(bookId, names, { executor: tx });
              }
            } else {
              const currentMap = await this.bookRepo.findTagsByBookIds(ids, tx);
              for (const bookId of ids) {
                const current = currentMap.get(bookId) ?? [];
                const merged = fields.tags!.mode === 'add' ? [...new Set([...current, ...names])] : current.filter((n) => !names.includes(n));
                await this.metadataService.replaceTags(bookId, merged, { executor: tx });
              }
            }
          }
        }

        if (fields.narrators) {
          const ids = getUpdatableIds('narrators');
          recordListResult('narrators', ids);
          if (ids.length > 0) {
            const names = this.normalizePersonNameListValues(fields.narrators.values);
            if (fields.narrators.mode === 'replace') {
              for (const bookId of ids) {
                await this.narratorService.replaceForBook(bookId, names, { executor: tx });
              }
            } else {
              const currentMap = await this.bookRepo.findNarratorsByBookIds(ids, tx);
              for (const bookId of ids) {
                const current = currentMap.get(bookId) ?? [];
                const merged =
                  fields.narrators!.mode === 'add'
                    ? this.normalizePersonNameListValues([...current, ...names])
                    : this.removePersonNameValues(current, names);
                await this.narratorService.replaceForBook(bookId, merged, { executor: tx });
              }
            }
          }
        }

        if (listEditedBookIds.size > 0) await this.bookRepo.touchUpdatedAt([...listEditedBookIds], tx);
      });
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      const errorClass = error instanceof Error ? error.constructor.name : 'UnknownError';
      const errorMessage = error instanceof Error ? sanitizeLogValue(error.message) : 'unknown';
      this.logger.error(
        `[${event}] [fail] userId=${user.id} count=${bookIds.length} durationMs=${durationMs} errorClass=${errorClass} error="${errorMessage}" - bulk edit metadata failed`,
      );
      throw error;
    }

    if (allUpdatedBookIds.size > 0) {
      await this.triggerPostMetadataUpdateEffects([...allUpdatedBookIds], user.id);
    }

    const result: BulkEditMetadataResult = {
      updatedBooks: allUpdatedBookIds.size,
      fields: fieldResults,
    };

    this.logger.log(
      `[${event}] [end] userId=${user.id} count=${bookIds.length} updatedBooks=${allUpdatedBookIds.size} fieldCount=${fieldNames.length} durationMs=${Date.now() - startedAt} - bulk edit metadata completed`,
    );

    return result;
  }

  private normalizeListValues(values: string[]): string[] {
    return [...new Set(values.map((v) => v.trim()).filter((v) => v.length > 0))];
  }

  private normalizePersonNameListValues(values: string[]): string[] {
    const names: string[] = [];
    const seen = new Set<string>();
    for (const value of values) {
      const name = normalizeMetadataText(value);
      const key = normalizeMetadataTextKey(name);
      if (!name || !key || seen.has(key)) continue;
      seen.add(key);
      names.push(name);
    }
    return names;
  }

  private removePersonNameValues(current: string[], namesToRemove: string[]): string[] {
    const removeKeys = new Set(namesToRemove.map((name) => normalizeMetadataTextKey(name)).filter((key): key is string => key !== null));
    return this.normalizePersonNameListValues(current).filter((name) => {
      const key = normalizeMetadataTextKey(name);
      return key ? !removeKeys.has(key) : false;
    });
  }

  async getKoboState(id: number, user: RequestUser): Promise<BookKoboState> {
    await this.verifyBookAccess(id, user);

    if (!this.hasPermission(user, Permission.KoboSync)) {
      return {
        eligibleForKoboSync: false,
        syncCollections: [],
        readingState: null,
        snapshots: [],
      };
    }

    const [readingStateRow, snapshotRows, syncCollections] = await Promise.all([
      this.bookRepo.findKoboReadingState(user.id, id),
      this.bookRepo.findKoboSnapshotStates(user.id, id),
      this.bookRepo.findKoboSyncCollectionNamesForBook(user.id, id),
    ]);

    const currentBookmark = (readingStateRow?.currentBookmark ?? null) as Record<string, unknown> | null;
    const statusInfo = (readingStateRow?.statusInfo ?? null) as Record<string, unknown> | null;

    const progressCandidate = currentBookmark?.ProgressPercent;
    const progressPercent = typeof progressCandidate === 'number' ? Math.max(0, Math.min(100, progressCandidate)) : null;
    const status = typeof statusInfo?.Status === 'string' ? statusInfo.Status : null;

    return {
      eligibleForKoboSync: syncCollections.length > 0,
      syncCollections,
      readingState: readingStateRow
        ? {
            status,
            progressPercent,
            createdAtKobo: readingStateRow.createdAtKobo ?? null,
            lastModifiedKobo: readingStateRow.lastModifiedKobo ?? null,
            priorityTimestamp: readingStateRow.priorityTimestamp ?? null,
            updatedAt: readingStateRow.updatedAt.toISOString(),
          }
        : null,
      snapshots: snapshotRows.map((snapshotRow) => ({
        deviceId: snapshotRow.deviceId,
        deviceName: snapshotRow.deviceName,
        snapshotId: snapshotRow.snapshotId,
        snapshotUpdatedAt: snapshotRow.snapshotUpdatedAt.toISOString(),
        inSnapshot: snapshotRow.synced !== null,
        synced: snapshotRow.synced ?? null,
        pendingDelete: snapshotRow.pendingDelete ?? null,
        isNew: snapshotRow.isNew ?? null,
        removedByDevice: snapshotRow.removedByDevice ?? null,
        fileHash: snapshotRow.fileHash ?? null,
        metadataHash: snapshotRow.metadataHash ?? null,
      })),
    };
  }

  /**
   * An explicit refresh goes live (a provider that fails may still answer from the cache, and the
   * response says which did); the bulk refresh passes its own directive so it can use the cache.
   */
  async refreshMetadata(
    id: number,
    preview: boolean,
    user: RequestUser,
    options?: { cacheDirective?: CacheDirective },
  ): Promise<(BookDetailDto & { metadataCache?: MetadataCacheUsage }) | BookMetadataRefreshPreviewResponse> {
    const event = 'book.refresh_metadata';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] bookId=${id} userId=${user.id} preview=${preview} - refresh metadata started`);
    try {
      const found = await this.bookRepo.findById(id);
      if (!found) throw new NotFoundException(`Book ${id} not found`);

      const { book, authorRows, genreRows, communityRatingRows, fileRows, narratorRows } = found;
      await this.libraryService.verifyAccessLevel(user, book.books.libraryId, 'editor');
      const meta = book.book_metadata;

      const providerIds = { ...this.collectExistingProviderIds(meta ?? {}), ...(await this.providerIdStore?.read(id)) };

      const isAudiobook = resolveIsAudiobook(fileRows, meta, book.books.primaryFileId);
      const searchParams: MetadataSearchParams = {
        title: meta?.title ?? undefined,
        author: authorRows[0]?.name ?? undefined,
        isbn: meta?.isbn13?.trim() || meta?.isbn10?.trim() || undefined,
        seriesName: meta?.seriesName ?? undefined,
        seriesIndex: meta?.seriesIndex ?? undefined,
        existingProviderIds: providerIds,
        hardcoverEditionId: meta?.hardcoverEditionId ?? undefined,
        isAudiobook,
        mediaKind: resolveSearchMediaKind(fileRows, isAudiobook, book.books.primaryFileId),
        maxCandidatesPerProvider: 1,
      };

      const existingFields: ExistingMetadataFields = {
        title: meta?.title,
        subtitle: meta?.subtitle,
        description: meta?.description,
        authors: authorRows.map((a) => a.name),
        publisher: meta?.publisher,
        publishedYear: meta?.publishedYear,
        originalPublishedYear: meta?.originalPublishedYear,
        language: meta?.language,
        pageCount: meta?.pageCount,
        isbn10: meta?.isbn10,
        isbn13: meta?.isbn13,
        communityRating: communityRatingRows,
        seriesName: meta?.seriesName,
        seriesIndex: meta?.seriesIndex,
        genres: genreRows.map((g) => g.name),
        duration: meta?.durationSeconds ?? undefined,
        abridged: meta?.abridged ?? undefined,
        // Without these a fill-missing narrators rule saw none and wrote over the book's own narrators
        // and chapters, which the queued fetch never did because it always passed them.
        narrators: narratorRows.map((narrator) => narrator.name),
        chapters: meta?.chapters ?? undefined,
      };
      if (meta?.lockedFields?.length) existingFields.lockedFields = meta.lockedFields;
      const coverState = await this.coverStore.fetchState(id);
      if (!coverState) throw new NotFoundException(`Book ${id} not found`);
      const coverInputs = coverFetchInputs(coverState);
      Object.assign(existingFields, coverInputs.existing);

      const {
        resolved,
        providerIds: resolvedProviderIds,
        diagnostics,
        cache,
      } = await this.pipeline.runWithSources(searchParams, existingFields, book.books.libraryId, {
        ...coverInputs.options,
        cacheDirective: options?.cacheDirective ?? EXPLICIT_REFRESH_DIRECTIVE,
      });

      if (preview) {
        const previewResult = this.buildMetadataRefreshPreview(resolved, resolvedProviderIds);
        const previewDiagnostics = this.buildMetadataRefreshPreviewDiagnostics(previewResult, diagnostics);
        this.logger.log(
          `[${event}] [end] bookId=${id} preview=true durationMs=${Date.now() - startedAt} resolvedFields=${previewDiagnostics.resolvedFieldCount} emptyReason=${previewDiagnostics.reason ?? 'none'} - refresh metadata completed`,
        );
        return { metadata: previewResult, diagnostics: previewDiagnostics };
      }

      const {
        resolved: filteredResolved,
        providerIds: filteredProviderIds,
        skippedFields,
      } = await this.bookMetadataLockService.filterResolvedMetadata(id, resolved, resolvedProviderIds);

      const r = filteredResolved as Record<string, unknown>;
      const dto: UpdateBookMetadataDto = {};
      if (r.title !== undefined) dto.title = r.title as string | null;
      if (r.subtitle !== undefined) dto.subtitle = r.subtitle as string | null;
      if (r.description !== undefined) dto.description = r.description as string | null;
      if (r.authors !== undefined) dto.authors = r.authors as string[];
      if (r.genres !== undefined) dto.genres = r.genres as string[];
      if (r.publisher !== undefined) dto.publisher = r.publisher as string | null;
      if (r.publishedDate !== undefined) dto.publishedDate = r.publishedDate as string | null;
      if (r.publishedYear !== undefined) dto.publishedYear = r.publishedYear as number | null;
      if (r.originalPublishedYear !== undefined) dto.originalPublishedYear = r.originalPublishedYear as number | null;
      if (r.language !== undefined) dto.language = r.language as string | null;
      if (r.pageCount !== undefined) dto.pageCount = r.pageCount as number | null;
      if (r.isbn10 !== undefined) dto.isbn10 = r.isbn10 as string;
      if (r.isbn13 !== undefined) dto.isbn13 = r.isbn13 as string;
      if (r.communityRatings !== undefined) dto.communityRatings = r.communityRatings as UpdateBookMetadataDto['communityRatings'];
      if (r.seriesName !== undefined) dto.seriesName = r.seriesName as string | null;
      if (r.seriesIndex !== undefined) dto.seriesIndex = r.seriesIndex as string | null;
      if (r.seriesMemberships !== undefined) dto.seriesMemberships = r.seriesMemberships as UpdateBookMetadataDto['seriesMemberships'];
      if (r.hardcoverEditionId !== undefined) dto.hardcoverEditionId = r.hardcoverEditionId as string | null;
      if (r.narrators !== undefined || r.duration !== undefined || r.abridged !== undefined || r.chapters !== undefined) {
        dto.audioMetadata = {};
        if (r.narrators !== undefined) dto.audioMetadata.narrators = r.narrators as string[];
        if (r.duration !== undefined) dto.audioMetadata.durationSeconds = r.duration as number | null;
        if (r.abridged !== undefined) dto.audioMetadata.abridged = r.abridged as boolean | null;
        if (r.chapters !== undefined) dto.audioMetadata.chapters = r.chapters as NonNullable<typeof dto.audioMetadata.chapters>;
      }
      if (r.comicMetadata !== undefined) dto.comicMetadata = r.comicMetadata as UpdateBookMetadataDto['comicMetadata'];
      this.applyResolvedProviderIds(dto, filteredProviderIds);

      const updatedFields = Object.keys(dto).length;
      let detail: BookDetailDto | undefined;
      if (updatedFields > 0) {
        const saveResult = await this.updateMetadata(id, dto, user, { postSaveMode: 'schedule', chaptersSource: 'provider' });
        detail = saveResult.book;
      }

      // Mark successful non-preview provider refreshes so freshness analytics are accurate,
      // even when no scalar field changed after reconciliation.
      await this.bookRepo.updateMetadataFields(id, { lastMetadataFetchAt: new Date(), updatedAt: new Date() });

      let coverDownloaded = false;
      for (const { medium, url, choices } of [
        { medium: 'ebook' as const, url: filteredResolved.coverUrl, choices: filteredResolved.coverChoices },
        { medium: 'audio' as const, url: filteredResolved.audioCoverUrl, choices: filteredResolved.audioCoverChoices },
      ]) {
        if (!url) continue;
        if (await this.metadataService.downloadAndSaveCover(choices ?? [{ url }], id, medium)) coverDownloaded = true;
      }
      if (coverDownloaded) detail = await this.getEditedDetail(id, user);

      const result = detail ?? (await this.getEditedDetail(id, user));
      const fallbackProviders = cache.servedProviders.filter((provider) => provider.source === 'fallback');
      this.logger.log(
        `[${event}] [end] bookId=${id} preview=false durationMs=${Date.now() - startedAt} updatedFields=${updatedFields} skippedLockedFields=${skippedFields.join('|') || 'none'} coverDownloaded=${coverDownloaded} cacheServed=${cache.servedProviders.length} cacheFallbacks=${fallbackProviders.length} - refresh metadata completed`,
      );
      return fallbackProviders.length > 0 ? { ...result, metadataCache: { fallbackProviders } } : result;
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] bookId=${id} userId=${user.id} preview=${preview} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - refresh metadata failed`,
      );
      throw err;
    }
  }

  /**
   * Whether one book of a bulk run may still be worked on by `user` as an editor. A run checks each
   * book as it reaches it, so a book deleted or moved out of reach while the run waited is passed
   * over instead of failing the whole selection.
   */
  async bulkItemAccess(bookId: number, user: RequestUser): Promise<'ok' | BulkBookSkipCode> {
    const libraryId = await this.bookRepo.findLibraryIdByBookId(bookId);
    if (libraryId === null) return 'not-found';
    try {
      await this.libraryService.verifyAccessLevel(user, libraryId, 'editor');
      return 'ok';
    } catch (error) {
      if (error instanceof ForbiddenException) return 'no-access';
      if (error instanceof NotFoundException) return 'not-found';
      throw error;
    }
  }

  /** One book of a bulk metadata refresh; a provider or write failure is a failed item, never a throw. */
  async refreshMetadataBulkItem(id: number, user: RequestUser, options?: { ignoreCache?: boolean }): Promise<BulkRefreshMetadataItem> {
    const access = await this.bulkItemAccess(id, user);
    if (access !== 'ok') return { status: 'skipped', code: access };
    const cacheDirective: CacheDirective = { policy: options?.ignoreCache ? 'refresh' : 'default', allowFallback: true };
    try {
      const detail = (await this.refreshMetadata(id, false, user, { cacheDirective })) as BookDetailDto;
      return { status: 'success', detail };
    } catch (err) {
      if (err instanceof NotFoundException) return { status: 'skipped', code: 'not-found' };
      this.logger.warn(
        `[book.bulk_refresh_metadata] [fail] bookId=${id} userId=${user.id} errorClass=${err instanceof Error ? err.name : 'Error'} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - bulk refresh metadata item failed`,
      );
      return { status: 'failed', error: err instanceof Error ? err.message : String(err) };
    }
  }

  async bulkReExtractCover(
    bookIds: number[],
    user: RequestUser,
    onProgress?: (bookId: number) => void,
    options?: { isCancelled?: () => boolean; medium?: CoverMedium; onSkippedLocked?: (bookId: number) => void },
  ): Promise<{ processed: number; updated: number }> {
    const event = 'book.bulk_reextract_cover';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] count=${bookIds.length} userId=${user.id} - bulk re-extract cover started`);
    try {
      if (bookIds.length === 0) {
        this.logger.log(`[${event}] [end] count=0 durationMs=${Date.now() - startedAt} processed=0 updated=0 - bulk re-extract cover completed`);
        return { processed: 0, updated: 0 };
      }
      await this.verifyLibraryAccessForBookIds(bookIds, user, 'editor');

      let processed = 0;
      let updated = 0;
      let skipped = 0;
      let callbackInterrupted = false;
      let cancelled = false;
      for (const id of bookIds) {
        if (options?.isCancelled?.()) {
          cancelled = true;
          break;
        }
        const item = await this.reExtractCoverItem(id, options?.medium);
        if (item.status === 'no-source') continue;
        if (item.status === 'locked') {
          skipped++;
          options?.onSkippedLocked?.(id);
          continue;
        }
        processed++;
        if (item.updated) updated++;
        try {
          onProgress?.(id);
        } catch {
          callbackInterrupted = true;
          break;
        }
      }
      this.logger.log(
        `[${event}] [end] count=${bookIds.length} durationMs=${Date.now() - startedAt} processed=${processed} updated=${updated} skippedLocked=${skipped} callbackInterrupted=${callbackInterrupted} cancelled=${cancelled} - bulk re-extract cover completed`,
      );
      return { processed, updated };
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] count=${bookIds.length} userId=${user.id} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - bulk re-extract cover failed`,
      );
      throw err;
    }
  }

  /** One book of a bulk cover re-extraction, checked for access as the run reaches it. */
  async reExtractCoverBulkItem(id: number, user: RequestUser): Promise<BulkReExtractCoverItem> {
    const access = await this.bulkItemAccess(id, user);
    if (access !== 'ok') return { status: 'skipped', code: access };
    return this.reExtractCoverItem(id);
  }

  /**
   * Re-extracts one book's cover slots from its own files, reading only that book's files and locks.
   * The caller has checked access. A locked slot is left alone; with no medium named, the book is
   * queued for cover reconciliation once a slot was attempted.
   */
  private async reExtractCoverItem(
    id: number,
    medium?: CoverMedium,
    replaceCustom = false,
  ): Promise<Exclude<BulkReExtractCoverItem, { status: 'skipped' }>> {
    const [files, coverLocked, audioCoverLocked] = await Promise.all([
      this.bookRepo.findCoverSourceFilesByBookIds([id]),
      this.bookMetadataLockService.getCoverLockedBookIds([id]),
      this.bookMetadataLockService.getBookIdsWithLockedField([id], 'audioCover'),
    ]);
    const candidateFiles = files.filter((file) => file.bookId === id);
    const sources = selectEmbeddedCoverSources(candidateFiles, candidateFiles[0]?.formatPriority ?? DEFAULT_FORMAT_PRIORITY);
    const media: readonly CoverMedium[] = medium ? [medium] : COVER_MEDIA;
    const targets = media.flatMap((entry) => {
      const source = sources[entry];
      return source ? [{ medium: entry, source }] : [];
    });
    if (targets.length === 0) return { status: 'no-source' };
    const unlocked = targets.filter((target) => !(target.medium === 'audio' ? audioCoverLocked : coverLocked).has(id));
    if (unlocked.length === 0) return { status: 'locked' };
    let saved = false;
    for (const { medium: slot, source } of unlocked) {
      const params = [id, source.absolutePath, source.format ?? '', slot] as const;
      const updated = replaceCustom
        ? await this.metadataService.refreshCoverForBook(...params, { replaceCustom: true })
        : await this.metadataService.refreshCoverForBook(...params);
      saved ||= updated;
    }
    if (!medium) await this.coverReconciler?.enqueue([id]);
    return { status: 'attempted', updated: saved };
  }

  /**
   * Re-extracts one book's cover. When every slot it would write is locked it answers 409, as the
   * other cover writes do, rather than `{ processed: 0, updated: 0 }`, which a client cannot tell
   * from a file with no art. Nothing is written in that case, so the check can follow the run.
   */
  async reExtractCover(id: number, user: RequestUser, medium?: CoverMedium, replaceCustom = false): Promise<{ processed: number; updated: number }> {
    if (!replaceCustom) {
      let skippedLocked = false;
      const result = await this.bulkReExtractCover([id], user, undefined, {
        medium,
        onSkippedLocked: () => {
          skippedLocked = true;
        },
      });
      if (skippedLocked) {
        await this.bookMetadataLockService.assertFieldsUnlocked(id, medium ? [medium === 'audio' ? 'audioCover' : 'cover'] : ['cover', 'audioCover']);
      }
      return result;
    }

    await this.verifyLibraryAccessForBookIds([id], user, 'editor');
    const target = medium ?? (await this.coverStore.faceMediumFor(id, { convertLegacy: true }));
    const item = await this.reExtractCoverItem(id, target, true);
    if (item.status === 'locked') {
      await this.bookMetadataLockService.assertFieldsUnlocked(id, [target === 'audio' ? 'audioCover' : 'cover']);
    }
    return item.status === 'attempted' ? { processed: 1, updated: Number(item.updated) } : { processed: 0, updated: 0 };
  }

  private async resolveExportFileSize(file: ExportCandidateFile): Promise<number> {
    if (typeof file.sizeBytes === 'number' && Number.isFinite(file.sizeBytes) && file.sizeBytes >= 0) {
      return file.sizeBytes;
    }

    try {
      const { size } = await stat(file.absolutePath);
      return size;
    } catch (err) {
      if (this.isMissingFilesystemEntry(err)) {
        throw new NotFoundException(`File for book ${file.bookId} is missing on disk`);
      }
      throw err;
    }
  }

  async getExportFiles(bookIds: number[], user: RequestUser, scope: ExportScope): Promise<ExportPlan> {
    const event = 'book.get_export_files';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] count=${bookIds.length} userId=${user.id} scope=${scope} - get export files started`);
    try {
      const uniqueBookIds = [...new Set(bookIds)];
      if (uniqueBookIds.length === 0) throw new BadRequestException('No books selected');
      if (uniqueBookIds.length > EXPORT_LIMITS.MAX_BOOKS) {
        throw new BadRequestException(`Too many books selected. Limit is ${EXPORT_LIMITS.MAX_BOOKS}.`);
      }

      const contentFilters = this.contentFiltersFor(user);
      const rows = contentFilters
        ? await this.bookRepo.findLibraryIdsByBookIds(uniqueBookIds, contentFilters)
        : await this.bookRepo.findLibraryIdsByBookIds(uniqueBookIds);
      const foundBookIds = new Set(rows.map((row) => row.id));
      const missingBookIds = uniqueBookIds.filter((id) => !foundBookIds.has(id));
      if (missingBookIds.length > 0) {
        throw new BadRequestException(`Some selected books were not found: ${missingBookIds.join(', ')}`);
      }

      const uniqueLibraryIds = [...new Set(rows.map((row) => row.libraryId))];
      await Promise.all(uniqueLibraryIds.map((libraryId) => this.libraryService.verifyAccess(user, libraryId)));

      const bookOrder = new Map(uniqueBookIds.map((id, index) => [id, index]));
      const fetchedFiles: ExportCandidateFile[] =
        scope === 'primary' ? await this.bookRepo.findPrimaryFilesByBookIds(uniqueBookIds) : await this.bookRepo.findAllFilesByBookIds(uniqueBookIds);
      const files = scope === 'audio' ? fetchedFiles.filter((file) => !!file.format && isAudioFormat(file.format)) : fetchedFiles;

      const booksWithFiles = new Set(files.map((file) => file.bookId));
      const booksWithoutExportFiles = uniqueBookIds.filter((id) => !booksWithFiles.has(id));
      if (booksWithoutExportFiles.length > 0) {
        throw new BadRequestException(`Some selected books have no exportable files: ${booksWithoutExportFiles.join(', ')}`);
      }
      if (files.length > EXPORT_LIMITS.MAX_FILES) {
        throw new BadRequestException(`Too many files selected for export. Limit is ${EXPORT_LIMITS.MAX_FILES}.`);
      }

      const orderedFiles = files.sort((a, b) => {
        const aOrder = bookOrder.get(a.bookId) ?? Number.MAX_SAFE_INTEGER;
        const bOrder = bookOrder.get(b.bookId) ?? Number.MAX_SAFE_INTEGER;
        if (aOrder !== bOrder) return aOrder - bOrder;
        const aSortOrder = a.sortOrder ?? 0;
        const bSortOrder = b.sortOrder ?? 0;
        if (aSortOrder !== bSortOrder) return aSortOrder - bSortOrder;
        return a.absolutePath.localeCompare(b.absolutePath);
      });
      const [pattern, metadataRows] = await Promise.all([
        this.appSettings.getDownloadPattern(),
        this.bookRepo.findPatternMetadataByBookIds([...new Set(orderedFiles.map((f) => f.bookId))]),
      ]);
      const metadataByBookId = new Map(metadataRows.map((row) => [row.bookId, row]));
      const archiveFilename = this.resolveExportArchiveFilename(uniqueBookIds.length, orderedFiles, metadataByBookId, pattern);
      const usedPaths = new Set<string>();
      let projectedBytes = 0;

      const result: ExportPlan['files'] = [];
      for (const file of orderedFiles) {
        const sizeBytes = await this.resolveExportFileSize(file);
        projectedBytes += sizeBytes;
        if (projectedBytes > EXPORT_LIMITS.MAX_PROJECTED_BYTES) {
          throw new BadRequestException(`Export exceeds projected size limit of ${EXPORT_LIMITS.MAX_PROJECTED_BYTES} bytes.`);
        }

        const tokens = this.buildDownloadPatternTokens(file.absolutePath, file.format, file.mediaOverlayAvailable, metadataByBookId.get(file.bookId));
        const resolvedPath = resolveUploadPath(pattern || DEFAULT_DOWNLOAD_PATTERN, tokens, tokens.extension);
        const fallbackFilename = basename(file.absolutePath);
        const rawZipPath = resolvedPath ?? fallbackFilename;
        const safeZipPath = this.sanitizeZipPath(rawZipPath, fallbackFilename);
        const zipPath = this.makeUniqueZipPath(safeZipPath, usedPaths);
        result.push({ absolutePath: file.absolutePath, zipPath, sizeBytes });
      }

      this.logger.log(
        `[${event}] [end] count=${uniqueBookIds.length} durationMs=${Date.now() - startedAt} files=${result.length} projectedBytes=${projectedBytes} scope=${scope} - get export files completed`,
      );
      return {
        files: result,
        projectedBytes,
        bookCount: uniqueBookIds.length,
        scope,
        archiveFilename,
      };
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] count=${bookIds.length} userId=${user.id} scope=${scope} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - get export files failed`,
      );
      throw err;
    }
  }

  /**
   * The book as an edit answers with it. An edit leaves the files alone, so whether a read-along
   * EPUB lines up with the audiobook is left to its own read: working that out parses every
   * narrated sentence in the EPUB, which holds up the whole server for many seconds on a long book.
   */
  private getEditedDetail(id: number, user: RequestUser): Promise<BookDetailDto & BookDetailReadAloudSyncDeferral> {
    return this.getDetail(id, user, { deferReadAloudSync: true });
  }

  async getDetail(
    id: number,
    user: RequestUser,
    options?: { deferReadAloudSync?: boolean },
  ): Promise<BookDetailDto & BookDetailReadAloudSyncDeferral> {
    await this.verifyBookAccess(id, user);
    const [result, personalRating, cawpile, personalNote, readStatus, comicMeta, collectionRows, readAloudSyncMode, coverContext, linked] =
      await Promise.all([
        this.bookRepo.findById(id),
        this.bookRepo.findRatingByBookAndUser(id, user.id),
        this.bookRepo.findCawpileByBookAndUser(id, user.id),
        this.userBookNoteService.findOne(user.id, id),
        this.userBookStatusService.findOne(user.id, id),
        this.comicMetadataService.findByBookId(id),
        this.bookRepo.findCollectionsByBookId(id, user.id),
        this.bookRepo.findReadAloudSyncMode(user.id, id),
        this.coverStore.contextFor(id),
        this.findLinkedBooks(id, user),
      ]);
    if (!result || !coverContext) throw new NotFoundException(`Book ${id} not found`);

    const { book, authorRows, genreRows, tagRows, fileRows, narratorRows, seriesMembershipRows, communityRatingRows } = result;
    const meta = book.book_metadata;
    const magazine = seriesMembershipRows.find((membership) => membership.kind === 'periodical');
    const customMetadata = await this.customMetadataService.getBookValues(id, book.books.libraryId);
    const externalProviderIds = (await this.providerIdStore?.readMany([id]))?.get(id);
    const hasAudioFiles = fileRows.some((f) => f.format && isAudioFormat(f.format));
    const orderedFileRows = hasAudioFiles ? [...fileRows].sort((a, b) => compareBookFilePaths(a.absolutePath, b.absolutePath)) : fileRows;
    const storedChapters = meta?.chapters as AudiobookChapter[] | null | undefined;
    const layout = audiobookLayout(orderedFileRows);
    const resolvedChapters = playbackChapters(storedChapters, layout);
    const staleDuration =
      layout.preferred && !meta?.lockedFields?.includes('durationSeconds') && meta?.durationSeconds === this.sumPositiveDurations(layout.files);
    const chapters = resolvedChapters ? normalizeAudiobookChapters(resolvedChapters) : null;
    const hasStoredChapters = (storedChapters?.length ?? 0) > 0;
    const supplementalFields = buildBookDetailSupplementalFields({
      readStatus,
      hasAudioFiles,
      narratorRows,
      audioMeta: {
        durationSeconds: staleDuration ? layout.preferred!.durationSeconds : meta?.durationSeconds,
        abridged: meta?.abridged,
        chaptersSource: hasStoredChapters ? (meta?.chaptersSource ?? null) : chapters?.length ? 'tracks' : null,
        chaptersUpdatedAt: hasStoredChapters ? (meta?.chaptersUpdatedAt ?? null) : null,
      },
      chapters,
      comicMeta,
      collections: collectionRows,
    });
    const mediaOverlayByFileId = await this.resolveMediaOverlayCapabilities(fileRows);
    const overlayFile = this.selectReadAloudOverlay(fileRows, mediaOverlayByFileId, book.books.primaryFileId);
    const readAloudSyncDeferred = options?.deferReadAloudSync === true && overlayFile != null && hasAudioFiles && readAloudSyncMode !== 'disabled';
    const readAloudSync = readAloudSyncDeferred
      ? this.buildReadAloudProgressSync(fileRows, overlayFile, null, readAloudSyncMode)
      : await this.resolveReadAloudProgressSync(id, fileRows, overlayFile, readAloudSyncMode, book.books.primaryFileId);

    return {
      id: book.books.id,
      libraryId: book.books.libraryId,
      libraryReadOnly: book.libraries?.readOnly ?? false,
      libraryName: book.libraries?.name ?? '',
      status: book.books.status,
      folderPath: book.books.folderPath,
      addedAt: book.books.addedAt,
      updatedAt: book.books.updatedAt ?? null,
      title: meta?.title ?? null,
      sortTitle: meta?.sortTitle ?? meta?.title ?? null,
      sortTitleSource: meta?.sortTitleSource ?? 'auto',
      sortTitleLanguage: sortTitleGenerationLanguage(meta?.sortTitleSource ?? 'auto', meta?.language),
      subtitle: meta?.subtitle ?? null,
      description: meta?.description ?? null,
      isbn10: meta?.isbn10 ?? null,
      isbn13: meta?.isbn13 ?? null,
      publisher: meta?.publisher ?? null,
      publishedDate: meta?.publishedDate ?? null,
      publishedYear: meta?.publishedYear ?? null,
      editionName: meta?.editionName ?? null,
      originalPublishedYear: meta?.originalPublishedYear ?? null,
      language: meta?.language ?? null,
      pageCount: meta?.pageCount ?? null,
      seriesId: meta?.seriesId ?? null,
      seriesName: meta?.seriesName ?? null,
      seriesIndex: meta?.seriesIndex ?? null,
      seriesMemberships: seriesMembershipRows,
      ...(meta && magazine ? { issue: toBookIssue({ ...meta, seriesIndex: magazine.seriesIndex, seriesVolumeIndex: magazine.volumeIndex }) } : {}),
      ...ratingColumns(personalRating),
      cawpile,
      personalNote: personalNote?.note ?? null,
      personalNoteUpdatedAt: personalNote ? new Date(personalNote.updatedAt) : null,
      communityRatings: this.mapCommunityRatingRows(communityRatingRows),
      coverSource: (meta?.coverSource as 'extracted' | 'custom' | null) ?? null,
      coverMedia: [...(coverContext.media.hasEbook ? (['ebook'] as const) : []), ...(coverContext.media.hasAudio ? (['audio'] as const) : [])],
      covers: this.coverStore.slotDtos(coverContext),
      ...this.coverStore.faceForContext(coverContext, (meta?.coverUpdatedAt ?? book.books.updatedAt ?? book.books.addedAt).toISOString()),
      hardcoverEditionId: meta?.hardcoverEditionId ?? null,
      lockedFields: this.bookMetadataLockService.normalizeLockedFields(meta?.lockedFields),
      providerIds: {
        [MetadataProviderKey.GOOGLE]: meta?.googleBooksId ?? null,
        [MetadataProviderKey.GOODREADS]: meta?.goodreadsId ?? null,
        [MetadataProviderKey.AMAZON]: meta?.amazonId ?? null,
        [MetadataProviderKey.HARDCOVER]: meta?.hardcoverId ?? null,
        [MetadataProviderKey.OPEN_LIBRARY]: meta?.openLibraryId ?? null,
        [MetadataProviderKey.ITUNES]: meta?.itunesId ?? null,
        [MetadataProviderKey.AUDIBLE]: meta?.audibleId ?? null,
        [MetadataProviderKey.LIBROFM]: meta?.librofmId ?? null,
        [MetadataProviderKey.KOBO]: meta?.koboId ?? null,
        [MetadataProviderKey.COMICVINE]: meta?.comicvineId ?? null,
        [MetadataProviderKey.RANOBEDB]: meta?.ranobedbId ?? null,
        [MetadataProviderKey.LUBIMYCZYTAC]: meta?.lubimyczytacId ?? null,
        [MetadataProviderKey.ALADIN]: meta?.aladinId ?? null,
        ...externalProviderIds?.ids,
      },
      providerLinks: this.externalProviderLinks(externalProviderIds),
      authors: authorRows,
      genres: genreRows.map((g) => g.name),
      tags: tagRows.map((t) => t.name),
      genreRefs: genreRows.map((g) => ({ id: g.id, name: g.name })),
      tagRefs: tagRows.map((t) => ({ id: t.id, name: t.name })),
      files: orderedFileRows.map((f) => ({
        id: f.id,
        format: f.format,
        role: f.id === book.books.primaryFileId ? 'primary' : f.role,
        sizeBytes: f.sizeBytes,
        absolutePath: f.absolutePath,
        createdAt: f.createdAt,
        filename: basename(f.absolutePath),
        fileHash: f.fileHash,
        contentVersion: f.updatedAt.toISOString(),
        durationSeconds: f.durationSeconds,
        mediaOverlay: mediaOverlayByFileId.get(f.id) ?? null,
      })),
      lastWrittenAt: meta?.lastWrittenAt ?? null,
      metadataScore: meta?.metadataScore ?? null,
      readAloudSync,
      ...(readAloudSyncDeferred ? { readAloudSyncDeferred: true as const } : {}),
      formatPriority: (book.libraries?.formatPriority as string[] | null) ?? [],
      customMetadata,
      fileWriteStatus: this.fileWriteService?.resolveBookFileWriteStatus(
        book.libraries,
        // An EPUB inspected for the first time just above has a fresh read-along answer the row lacks.
        orderedFileRows.map((file) => ({
          ...file,
          mediaOverlayAvailable: mediaOverlayByFileId.get(file.id)?.available ?? file.mediaOverlayAvailable,
        })),
        book.books.primaryFileId,
      ) ?? {
        enabled: false,
        reason: 'library_disabled',
        writableFormats: [],
        writableFields: [],
      },
      ...supplementalFields,
      linkedBooks: linked.books,
      linkGroupId: linked.groupId,
      linkIsLead: linked.isLead,
      linkSelf: linked.self,
    };
  }

  async getReadAloudSync(bookId: number, user: RequestUser): Promise<ReadAloudProgressSync> {
    await this.verifyBookAccess(bookId, user);
    const [book, mode] = await Promise.all([
      this.bookRepo.findAudioEbookProgressSyncFiles(bookId),
      this.bookRepo.findReadAloudSyncMode(user.id, bookId),
    ]);
    if (!book) throw new NotFoundException(`Book ${bookId} not found`);
    const capabilities = await this.resolveMediaOverlayCapabilities(book.files);
    const overlayFile = this.selectReadAloudOverlay(book.files, capabilities, book.primaryFileId);
    return this.resolveReadAloudProgressSync(bookId, book.files, overlayFile, mode, book.primaryFileId);
  }

  /** Other books shown as this one, only those this user may see. Empty when it is not linked. */
  async findLinkedBooks(
    bookId: number,
    user: RequestUser,
  ): Promise<{ groupId: number | null; books: LinkedBookSummary[]; isLead: boolean; self: LinkedBookSummary | null }> {
    if (!this.linkMembers) return { groupId: null, books: [], isLead: false, self: null };
    const groupId = await this.linkMembers.findGroupId(bookId);
    if (groupId === null) return { groupId: null, books: [], isLead: false, self: null };
    return this.linkMembers.findLinkedBooks(bookId, groupId, await this.accessibleBooksWhere(user), user.id);
  }

  /** The members of a link group this user may see, lead first. Empty when fewer than two remain. */
  async findLinkGroupMembers(groupId: number, user: RequestUser): Promise<LinkedBookSummary[]> {
    if (!this.linkMembers) return [];
    const members = await this.linkMembers.findMembers([groupId], await this.accessibleBooksWhere(user), user.id);
    return members.map(toLinkedBookSummary);
  }

  private async resolveMediaOverlayCapabilities(
    fileRows: Array<{
      id: number;
      format: string | null;
      absolutePath: string;
      mediaOverlayAvailable?: boolean | null;
      mediaOverlayDurationSeconds?: number | null;
      mediaOverlayCheckedAt: Date | null;
    }>,
  ): Promise<Map<number, EpubMediaOverlayCapability | null>> {
    const entries = await Promise.all(
      fileRows.map(async (file) => {
        if (file.format?.toLowerCase() !== 'epub') return [file.id, null] as const;

        if (file.mediaOverlayCheckedAt) return [file.id, mediaOverlayCapabilityFromFields(file)] as const;

        const fields = await inspectEpubMediaOverlayFields(file.absolutePath, file.format, (err) => {
          const error = err instanceof Error ? err : new Error(String(err));
          this.logger.warn(
            `[book.media_overlay_capability] [fail] fileId=${file.id} errorClass=${error.constructor.name} error="${sanitizeLogValue(error.message)}" - EPUB media-overlay inspection failed`,
          );
        });
        await this.bookRepo.updateBookFile(file.id, fields);
        return [file.id, mediaOverlayCapabilityFromFields({ ...file, ...fields })] as const;
      }),
    );
    return new Map(entries);
  }

  private selectReadAloudOverlay<T extends { id: number; format: string | null }>(
    fileRows: T[],
    mediaOverlayByFileId: Map<number, EpubMediaOverlayCapability | null>,
    primaryFileId: number | null,
  ): T | null {
    const overlayFiles = fileRows.filter((file) => file.format?.toLowerCase() === 'epub' && mediaOverlayByFileId.get(file.id)?.available === true);
    return overlayFiles.find((file) => file.id === primaryFileId) ?? overlayFiles[0] ?? null;
  }

  private async resolveReadAloudProgressSync(
    bookId: number,
    fileRows: AudioSyncFile[],
    overlayFile: AudioSyncFile | null,
    mode: ReadAloudProgressSyncMode,
    primaryFileId: number | null,
  ): Promise<ReadAloudProgressSync> {
    const hasAudio = fileRows.some((file) => file.format && isAudioFormat(file.format));
    if (!hasAudio) return this.buildReadAloudProgressSync(fileRows, overlayFile, null, mode);

    const [timelineSeconds, generatedSync] =
      overlayFile && mode !== 'disabled'
        ? await Promise.all([
            this.measureReadAloudTimeline(overlayFile),
            this.audiobookEbookProgressSync?.supportsGeneratedSync(bookId, overlayFile, fileRows).catch(() => false),
          ])
        : [null, undefined];
    const readAlong = this.buildReadAloudProgressSync(fileRows, overlayFile, timelineSeconds, mode, generatedSync);
    if (readAlong.state === 'enabled' || (overlayFile && mode === 'disabled')) return readAlong;

    // Timings saved on their own take over where a read-along is missing or cannot place the audio.
    const alignment = await this.findAlignmentStatus(bookId, fileRows, primaryFileId);
    if (!alignment || (overlayFile && !alignment.current)) return readAlong;
    const base = { ...readAlong, source: 'alignment' as const };
    if (mode === 'disabled') return base;
    return alignment.current
      ? { ...base, state: 'enabled', unavailableReason: null }
      : { ...base, state: 'unavailable', unavailableReason: 'source_changed' };
  }

  /** The book page still opens when this cannot be told; it then says no more than the read-along alone would. */
  private async findAlignmentStatus(bookId: number, fileRows: AudioSyncFile[], primaryFileId: number | null) {
    try {
      return (await this.audiobookEbookProgressSync?.alignmentStatus(bookId, fileRows, primaryFileId)) ?? null;
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.logger.warn(
        `[book.read_aloud_alignment] [fail] bookId=${bookId} errorClass=${error.constructor.name} error="${sanitizeLogValue(error.message)}" - saved alignment could not be checked`,
      );
      return null;
    }
  }

  /**
   * Measuring parses every media overlay document of a read-along EPUB, which takes seconds for a
   * long book, so the answer is stored per file version and survives restarts.
   */
  private async measureReadAloudTimeline(overlayFile: { id: number; absolutePath: string }): Promise<number | null> {
    try {
      const [{ size, mtimeMs }, stored] = await Promise.all([stat(overlayFile.absolutePath), this.bookRepo.findAudioTimeline(overlayFile.id)]);
      if (stored && stored.sizeBytes === size && stored.mtimeMs === mtimeMs) return stored.totalSeconds;
      const totalSeconds = await readEpubAudioTimelineSeconds(overlayFile.absolutePath);
      await this.bookRepo.saveAudioTimeline({ fileId: overlayFile.id, sizeBytes: size, mtimeMs, totalSeconds }).catch((err: unknown) => {
        const error = err instanceof Error ? err : new Error(String(err));
        this.logger.warn(
          `[book.read_aloud_timeline] [fail] fileId=${overlayFile.id} errorClass=${error.constructor.name} error="${sanitizeLogValue(error.message)}" - read-aloud EPUB audio timeline could not be stored`,
        );
      });
      return totalSeconds;
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.logger.warn(
        `[book.read_aloud_timeline] [fail] fileId=${overlayFile.id} errorClass=${error.constructor.name} error="${sanitizeLogValue(error.message)}" - read-aloud EPUB audio timeline could not be measured`,
      );
      return null;
    }
  }

  private buildReadAloudProgressSync(
    fileRows: AudioSyncFile[],
    overlayFile: { id: number } | null,
    overlayDurationSeconds: number | null,
    mode: ReadAloudProgressSyncMode,
    generatedSync?: boolean,
  ): ReadAloudProgressSync {
    const audioFiles = audiobookLayout(fileRows).tracks;
    const audioDurationSeconds = this.sumPositiveDurations(audioFiles);
    const durationDifferenceSeconds =
      audioDurationSeconds != null && overlayDurationSeconds != null ? Math.abs(audioDurationSeconds - overlayDurationSeconds) : null;
    const durationDifferenceRatio =
      durationDifferenceSeconds != null && overlayDurationSeconds != null && overlayDurationSeconds > 0
        ? durationDifferenceSeconds / overlayDurationSeconds
        : null;

    const base: Omit<ReadAloudProgressSync, 'state' | 'unavailableReason'> = {
      mode,
      overlayFileId: overlayFile?.id ?? null,
      audioDurationSeconds,
      overlayDurationSeconds,
      durationDifferenceSeconds,
      durationDifferenceRatio,
      koreaderDownloadAvailable: overlayFile != null,
      source: overlayFile ? 'read_along' : null,
    };

    if (mode === 'disabled') {
      return { ...base, state: 'disabled', unavailableReason: null };
    }
    if (!overlayFile) {
      return { ...base, state: 'unavailable', unavailableReason: 'no_media_overlay_epub' };
    }
    if (audioFiles.length === 0) {
      return { ...base, state: 'unavailable', unavailableReason: 'no_audio_files' };
    }
    if (generatedSync === true) return { ...base, state: 'enabled', unavailableReason: null };
    if (generatedSync === false) {
      return { ...base, state: 'unavailable', unavailableReason: audioDurationSeconds == null ? 'missing_duration' : 'source_changed' };
    }

    if (audioDurationSeconds == null || overlayDurationSeconds == null || overlayDurationSeconds <= 0) {
      return { ...base, state: 'unavailable', unavailableReason: 'missing_duration' };
    }

    if (!readAloudDurationsMatch(audioDurationSeconds, overlayDurationSeconds)) {
      return { ...base, state: 'unavailable', unavailableReason: 'duration_mismatch' };
    }

    return { ...base, state: 'enabled', unavailableReason: null };
  }

  private sumPositiveDurations(files: Array<{ durationSeconds: number | null }>): number | null {
    let total = 0;
    for (const file of files) {
      if (typeof file.durationSeconds !== 'number' || !Number.isFinite(file.durationSeconds) || file.durationSeconds <= 0) return null;
      total += file.durationSeconds;
    }
    return total > 0 ? total : null;
  }

  async writeAndRename(bookId: number, user: RequestUser): Promise<BookWriteAndRenameResult> {
    await this.verifyBookAccess(bookId, user, 'editor');

    this.fileWriteService?.cancelPendingWrite(bookId);
    this.fileRenameService?.cancelPendingRename(bookId);

    const settings = (await this.fileWriteService?.findLibraryWriteSettingsForBook(bookId)) ?? null;

    if (settings?.readOnly) throw readOnlyLibraryError();
    let write: WriteResult;
    try {
      write = (await this.fileWriteService?.writeToFile(bookId, 'sync', user.id, false, true, true)) ?? {
        status: 'skipped',
        fieldsWritten: [],
        durationMs: 0,
        reason: 'file write service unavailable',
      };
    } catch (err) {
      write = {
        status: 'failed',
        fieldsWritten: [],
        durationMs: 0,
        reason: err instanceof Error ? err.message : String(err),
      };
    }

    let rename: FileRenameResult;
    try {
      rename = (await this.fileRenameService?.performRename(bookId, user.id, true, true)) ?? {
        status: 'skipped',
        durationMs: 0,
        reason: 'file rename service unavailable',
      };
    } catch (err) {
      rename = {
        status: 'failed',
        durationMs: 0,
        reason: err instanceof Error ? err.message : String(err),
      };
    }

    return {
      write,
      rename,
      libraryAutoWriteEnabled: settings?.fileWriteEnabled ?? false,
      libraryAutoRenameEnabled: settings?.fileRenameEnabled ?? false,
    };
  }

  async embedAudioCover(bookId: number, user: RequestUser): Promise<AudioCoverEmbedResult> {
    await this.verifyBookAccess(bookId, user, 'editor');
    return (
      (await this.fileWriteService?.embedAudioCover(bookId, user.id)) ?? {
        status: 'skipped',
        code: 'unsupported',
        fieldsWritten: [],
        durationMs: 0,
        reason: 'file write service unavailable',
      }
    );
  }

  /**
   * The books among `bookIds` that hold a read-along EPUB, read in bounded chunks. A bulk embed visits
   * only these; the rest count as skipped without a visit, which keeps a whole-library selection cheap.
   */
  async findReadAlongBookIds(bookIds: readonly number[]): Promise<Set<number>> {
    const found = new Set<number>();
    if (!this.fileWriteService) return found;
    for (const ids of chunk(bookIds, BOOK_ID_QUERY_CHUNK)) {
      for (const id of await this.fileWriteService.findBookIdsWithReadAlongFiles(ids)) found.add(id);
    }
    return found;
  }

  /**
   * One book of a bulk audiobook cover embed. Books are embedded one at a time so the rewrites of
   * files that run to hundreds of megabytes never overlap; an unexpected error is a failed item.
   */
  async embedAudioCoverBulkItem(id: number, user: RequestUser): Promise<BulkEmbedAudioCoverItem> {
    const access = await this.bulkItemAccess(id, user);
    if (access !== 'ok')
      return { status: 'skipped', code: access, fieldsWritten: [], durationMs: 0, reason: access === 'not-found' ? 'book not found' : 'no access' };
    try {
      return await this.embedAudioCover(id, user);
    } catch (err) {
      if (err instanceof NotFoundException)
        return { status: 'skipped', code: 'not-found', fieldsWritten: [], durationMs: 0, reason: 'book not found' };
      this.logger.warn(
        `[book.bulk_embed_audio_cover] [fail] bookId=${id} userId=${user.id} errorClass=${err instanceof Error ? err.name : 'Error'} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - bulk audio cover embed item failed`,
      );
      return { status: 'failed', code: 'failed', fieldsWritten: [], durationMs: 0, reason: 'unexpected error' };
    }
  }

  async getPersonalNote(id: number, user: RequestUser): Promise<Pick<BookDetailDto, 'personalNote'>> {
    await this.verifyBookAccess(id, user);
    const note = await this.userBookNoteService.findOne(user.id, id);
    return { personalNote: note?.note ?? null };
  }

  async updatePersonalNote(id: number, dto: UpdatePersonalNoteDto, user: RequestUser): Promise<BookDetailDto> {
    await this.verifyBookAccess(id, user);
    // A body without `note` leaves the note alone, as an omitted key does on the other partial
    // routes; `null` clears it. The web and every iOS build send the key, null included.
    if (dto.note !== undefined) await this.userBookNoteService.setNote(user.id, id, dto.note);
    return this.getEditedDetail(id, user);
  }

  async updatePersonalRating(id: number, rating: number | null, user: RequestUser): Promise<BookDetailDto> {
    await this.verifyBookAccess(id, user);
    await this.bookMetadataLockService.assertFieldsUnlocked(id, ['rating']);
    await this.writePersonalRatings([id], rating, user.id);
    return this.getEditedDetail(id, user);
  }

  /** Stores a CAWPILE rating and sets the stars it gives, the way a star click does. */
  async saveCawpile(id: number, input: CawpileInput, user: RequestUser): Promise<BookDetailDto> {
    await this.verifyBookAccess(id, user);
    await this.bookMetadataLockService.assertFieldsUnlocked(id, ['rating']);
    await this.writePersonalRatings([id], cawpileStars(cawpileScore(input.scores)), user.id, input);
    return this.getEditedDetail(id, user);
  }

  /** Removes the CAWPILE scores; the stars stay. */
  async removeCawpile(id: number, user: RequestUser): Promise<BookDetailDto> {
    await this.verifyBookAccess(id, user);
    await this.bookMetadataLockService.assertFieldsUnlocked(id, ['rating']);
    await this.bookRepo.bulkClearCawpile([id], user.id);
    return this.getEditedDetail(id, user);
  }

  async getIsbnCandidates(id: number, user: RequestUser): Promise<BookIsbnCandidates> {
    await this.verifyBookAccess(id, user);
    const file = await this.bookRepo.findPrimaryFile(id);
    if (!file) throw new NotFoundException(`Book ${id} has no primary file`);
    if (!file.format || !this.metadataExtraction) return { readable: false, candidates: [] };
    return this.metadataExtraction.findIsbnCandidates(file.absolutePath, file.format);
  }

  async getMetadataFromFile(id: number, user: RequestUser): Promise<Record<string, unknown>> {
    await this.verifyBookAccess(id, user);
    const file = await this.bookRepo.findPrimaryFile(id);
    if (!file) throw new NotFoundException(`Book ${id} has no primary file`);

    const { absolutePath, format } = file;
    if (!format) return {};

    switch (format) {
      case 'djvu': {
        const parsed = await this.metadataExtraction?.extractDjvuDetails(absolutePath);
        if (!parsed) return {};
        return { title: parsed.title, publishedYear: parsed.publishedYear, pageCount: parsed.pageCount };
      }
      case 'epub': {
        const parsed = await extractEpubMetadata(absolutePath);
        if (!parsed) return {};
        const customMetadata = await this.customMetadataService.parseFileValuesForBook(id, parsed.customMetadata);
        return {
          title: parsed.title,
          subtitle: parsed.subtitle,
          description: parsed.description,
          publisher: parsed.publisher,
          publishedDate: parsed.publishedDate,
          publishedYear: parsed.publishedYear,
          language: parsed.language,
          pageCount: parsed.pageCount,
          isbn10: parsed.isbn10,
          isbn13: parsed.isbn13,
          seriesName: parsed.seriesName,
          seriesIndex: parsed.seriesIndex,
          googleBooksId: parsed.googleBooksId,
          goodreadsId: parsed.goodreadsId,
          amazonId: parsed.amazonId,
          hardcoverId: parsed.hardcoverId,
          hardcoverEditionId: parsed.hardcoverEditionId,
          openLibraryId: parsed.openLibraryId,
          itunesId: parsed.itunesId,
          koboId: parsed.koboId,
          ranobedbId: parsed.ranobedbId,
          lubimyczytacId: parsed.lubimyczytacId,
          aladinId: parsed.aladinId,
          customMetadata: customMetadata.length > 0 ? customMetadata : undefined,
          authors: parsed.authors.length > 0 ? parsed.authors.map((a) => a.name) : undefined,
          genres: parsed.genres.length > 0 ? parsed.genres : undefined,
        };
      }
      case 'pdf': {
        const parsed = await parsePdfFile(absolutePath, {
          extractCover: false,
          onWarning: (warning) => this.logPdfFileMetadataWarning(warning),
        });
        if (!parsed) return {};
        return {
          title: parsed.title,
          subtitle: parsed.subtitle,
          description: parsed.description,
          publisher: parsed.publisher,
          publishedDate: parsed.publishedDate,
          publishedYear: parsed.publishedYear,
          language: parsed.language,
          pageCount: parsed.pageCount,
          isbn10: parsed.isbn10,
          isbn13: parsed.isbn13,
          seriesName: parsed.seriesName,
          seriesIndex: parsed.seriesIndex,
          googleBooksId: parsed.googleBooksId,
          goodreadsId: parsed.goodreadsId,
          amazonId: parsed.amazonId,
          hardcoverId: parsed.hardcoverId,
          hardcoverEditionId: parsed.hardcoverEditionId,
          openLibraryId: parsed.openLibraryId,
          itunesId: parsed.itunesId,
          koboId: parsed.koboId,
          ranobedbId: parsed.ranobedbId,
          lubimyczytacId: parsed.lubimyczytacId,
          aladinId: parsed.aladinId,
          authors: parsed.authors.length > 0 ? parsed.authors.map((a) => a.name) : undefined,
          genres: parsed.genres.length > 0 ? parsed.genres : undefined,
        };
      }
      case 'mobi':
      case 'azw3':
      case 'azw': {
        const parsed = await parseMobiFile(absolutePath);
        if (!parsed) return {};
        const publishedDate = normalizePublishedDate(parsed.publishedDate ?? undefined) ?? undefined;
        const year = publishedDate ? publishedYearFromDateKey(publishedDate) : undefined;
        return {
          title: parsed.title,
          description: parsed.description,
          publisher: parsed.publisher,
          publishedDate,
          publishedYear: year,
          language: parsed.language,
          ...splitMetadataIsbn(parsed.isbn),
          authors: parsed.authors.length > 0 ? parsed.authors : undefined,
          genres: parsed.tags.length > 0 ? parsed.tags : undefined,
        };
      }
      case 'cbz':
      case 'cbr':
      case 'cb7': {
        const extractor = format === 'cbz' ? extractCbzMetadata : format === 'cbr' ? extractCbrMetadata : extractCb7Metadata;
        const parsed = await extractor(absolutePath);
        if (!parsed) return {};
        const cbzGenres = parsed.genres.length > 0 ? parsed.genres : parsed.tags;
        return {
          title: parsed.title,
          subtitle: parsed.subtitle,
          description: parsed.description,
          publisher: parsed.publisher,
          publishedDate: parsed.publishedDate,
          publishedYear: parsed.publishedYear,
          language: parsed.language,
          pageCount: parsed.pageCount,
          isbn10: parsed.isbn10,
          isbn13: parsed.isbn13,
          seriesName: parsed.seriesName,
          seriesIndex: parsed.seriesIndex,
          googleBooksId: parsed.googleBooksId,
          goodreadsId: parsed.goodreadsId,
          amazonId: parsed.amazonId,
          hardcoverId: parsed.hardcoverId,
          hardcoverEditionId: parsed.hardcoverEditionId,
          openLibraryId: parsed.openLibraryId,
          itunesId: parsed.itunesId,
          koboId: parsed.koboId,
          ranobedbId: parsed.ranobedbId,
          lubimyczytacId: parsed.lubimyczytacId,
          aladinId: parsed.aladinId,
          authors: parsed.authors.length > 0 ? parsed.authors.map((a) => a.name) : undefined,
          genres: cbzGenres.length > 0 ? cbzGenres : undefined,
          comicMetadata: parsed.comicMetadata ?? undefined,
        };
      }
      case 'fb2': {
        const parsed = await parseFb2File(absolutePath);
        if (!parsed) return {};
        return {
          title: parsed.title,
          description: parsed.description,
          publishedDate: parsed.publishedDate,
          publishedYear: parsed.publishedYear,
          language: parsed.language,
          seriesName: parsed.seriesName,
          seriesIndex: parsed.seriesIndex,
          authors: parsed.authors.length > 0 ? parsed.authors.map((a) => a.name) : undefined,
          genres: parsed.genres.length > 0 ? parsed.genres : undefined,
        };
      }
      default: {
        if (isAudioFormat(format)) {
          const parsed = await extractAudioMetadata(absolutePath);
          if (!parsed) return {};
          const result: Record<string, unknown> = {};
          if (parsed.title !== null) result.title = parsed.title;
          if (parsed.subtitle !== null) result.subtitle = parsed.subtitle;
          if (parsed.description !== null) result.description = parsed.description;
          if (parsed.publisher !== null) result.publisher = parsed.publisher;
          if (parsed.publishedDate !== null) result.publishedDate = parsed.publishedDate;
          if (parsed.publishedYear !== null) result.publishedYear = parsed.publishedYear;
          if (parsed.language !== null) result.language = parsed.language;
          if (parsed.seriesName !== null) result.seriesName = parsed.seriesName;
          if (parsed.seriesIndex !== null) result.seriesIndex = parsed.seriesIndex;
          if (parsed.audibleId !== null) result.audibleId = parsed.audibleId;
          if (parsed.librofmId !== null) result.librofmId = parsed.librofmId;
          if (parsed.durationSeconds !== null) result.durationSeconds = parsed.durationSeconds;
          if (parsed.authors.length > 0) result.authors = parsed.authors.map((a) => a.name);
          if (parsed.genres.length > 0) result.genres = parsed.genres;
          if (parsed.narrators.length > 0) result.narrators = parsed.narrators;
          return result;
        }
        return {};
      }
    }
  }

  private logPdfFileMetadataWarning(warning: PdfParseWarning): void {
    const pathValue = sanitizeLogValue(warning.absolutePath);
    const errorMessage = sanitizeLogValue(warning.errorMessage);
    this.logger.warn(
      `[book.file_metadata_pdf] [fail] path="${pathValue}" code=${warning.code} errorClass=${warning.errorClass} error="${errorMessage}" - pdf file metadata warning emitted`,
    );
  }

  /** For edits another module wrote itself: file write-back, renames and scores follow as after any edit, without holding up the answer. */
  followMetadataEdit(bookIds: number[], userId: number): void {
    void this.triggerPostMetadataUpdateEffects(bookIds, userId).catch((error: unknown) => {
      const { name, message } = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        `[book.follow_metadata_edit] [fail] userId=${userId} count=${bookIds.length} errorClass=${name} error="${sanitizeLogValue(message)}" - follow-up work after an edit failed`,
      );
    });
  }

  private async triggerPostMetadataUpdateEffects(bookIds: number[], userId: number): Promise<void> {
    for (const bookId of bookIds) {
      this.fileWriteService?.scheduleWrite(bookId, 'auto', userId);
      this.fileRenameService?.scheduleRename(bookId, userId);
    }

    await this.scoreService.calculateAndSaveMany(bookIds);
  }
}
