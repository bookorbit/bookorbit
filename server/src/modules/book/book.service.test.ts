import { ReadingAttemptEventsService } from '../user-book-status/reading-attempt-events.service';
import { BadRequestException, ConflictException, ForbiddenException, InternalServerErrorException, Logger, NotFoundException } from '@nestjs/common';
import type { MockedFunction } from 'vitest';
import { rm, stat, rename } from 'fs/promises';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import type { RequestUser } from '../../common/types/request-user';
import { SelfWriteRegistry } from '../../common/services/self-write-registry.service';
import { FileLockService, bookOperationLockKey } from '../../common/services/file-lock.service';
import { FileWatcherService, WATCHER_DEBOUNCE_MS } from '../scanner/file-watcher.service';
import {
  AUDIO_BOOK_FILE_WRITE_FIELDS,
  BOOK_FILTER_FORMATS,
  MetadataProviderKey,
  Permission,
  type BookQuery,
  type GroupRule,
  type MetadataFetchDiagnostics,
} from '@bookorbit/types';
import { extractEpubMetadata } from '../metadata/lib/epub';
import { extractAudioMetadata } from '../metadata/extractors/audio.extractor';
import { extractCbzMetadata, extractCbrMetadata, extractCb7Metadata } from '../metadata/lib/cbz-metadata';
import { parseFb2File } from '../metadata/lib/fb2-parser';
import { parseMobiFile } from '../metadata/lib/mobi-parser';
import { parsePdfFile } from '../metadata/lib/pdf-parser';
import { ACHIEVEMENT_EVENT_BOOK_HARDCOVER_EDITION_CHANGED, ACHIEVEMENT_EVENT_BOOK_RATING_CHANGED } from '../achievement/achievement-events.service';
import { UpdateBookMetadataDto } from './dto/update-book-metadata.dto';
import { BulkEditFieldsDto } from './dto/bulk-edit-metadata.dto';
import { sql } from 'drizzle-orm';

import { BookChangesService } from '../../common/book-changes/book-changes.service';
import { BookQueryBuilder } from './book-query-builder.service';
import { ClientClosedRequestException, runWithRequestSignal } from '../../common/utils/request-abort.utils';
import { BookService } from './book.service';
import { JumpBucketsCache } from './jump-buckets-cache.service';
import { BookMetadataLockService } from '../book-metadata-lock/book-metadata-lock.service';
import { readEpubAudioTimelineSeconds } from '../reader/epub/epub-audio-timeline';
import { inspectEpubMediaOverlayFields } from '../reader/epub/epub-media-overlay-capability';
import { EMPTY_CONTENT_FILTER_RULES } from '@bookorbit/types';

vi.mock('fs/promises', async () => {
  const actual = await vi.importActual('fs/promises');
  return {
    ...actual,
    rm: vi.fn(),
    rename: vi.fn(),
    stat: vi.fn(),
  };
});

vi.mock('../metadata/lib/epub', () => ({
  extractEpubMetadata: vi.fn(),
}));

vi.mock('../metadata/extractors/audio.extractor', () => ({
  extractAudioMetadata: vi.fn(),
}));

vi.mock('../metadata/lib/cbz-metadata', () => ({
  extractCbzMetadata: vi.fn(),
  extractCbrMetadata: vi.fn(),
  extractCb7Metadata: vi.fn(),
}));

vi.mock('../metadata/lib/fb2-parser', () => ({
  parseFb2File: vi.fn(),
}));

vi.mock('../metadata/lib/mobi-parser', () => ({
  parseMobiFile: vi.fn(),
}));

vi.mock('../metadata/lib/pdf-parser', () => ({
  parsePdfFile: vi.fn(),
}));

vi.mock('../reader/epub/epub-audio-timeline', () => ({
  readEpubAudioTimelineSeconds: vi.fn(),
}));

vi.mock('../reader/epub/epub-media-overlay-capability', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../reader/epub/epub-media-overlay-capability')>();
  return { ...actual, inspectEpubMediaOverlayFields: vi.fn(actual.inspectEpubMediaOverlayFields) };
});

const mockRm = rm as MockedFunction<typeof rm>;
const mockStat = stat as MockedFunction<typeof stat>;
const mockExtractEpubMetadata = extractEpubMetadata as MockedFunction<typeof extractEpubMetadata>;
const mockExtractAudioMetadata = extractAudioMetadata as MockedFunction<typeof extractAudioMetadata>;
const mockExtractCbzMetadata = extractCbzMetadata as MockedFunction<typeof extractCbzMetadata>;
const mockExtractCbrMetadata = extractCbrMetadata as MockedFunction<typeof extractCbrMetadata>;
const mockExtractCb7Metadata = extractCb7Metadata as MockedFunction<typeof extractCb7Metadata>;
const mockParseFb2File = parseFb2File as MockedFunction<typeof parseFb2File>;
const mockParseMobiFile = parseMobiFile as MockedFunction<typeof parseMobiFile>;
const mockParsePdfFile = parsePdfFile as MockedFunction<typeof parsePdfFile>;
const mockInspectMediaOverlayFields = vi.mocked(inspectEpubMediaOverlayFields);
const mockReadAudioTimelineSeconds = vi.mocked(readEpubAudioTimelineSeconds);

function makeUser(overrides?: Partial<RequestUser>): RequestUser {
  return {
    id: 1,
    username: 'tester',
    name: 'Tester',
    email: null,
    active: true,
    isSuperuser: false,
    isDefaultPassword: false,
    tokenVersion: 1,
    settings: {},
    avatarUrl: null,
    provisioningMethod: 'local',
    permissions: [],
    ...overrides,

    contentFilters: EMPTY_CONTENT_FILTER_RULES,
  };
}

function makeMetadataFetchDiagnostics(overrides: Partial<MetadataFetchDiagnostics> = {}): MetadataFetchDiagnostics {
  return {
    reason: null,
    activeProviders: [],
    fieldRuleProviders: [],
    disabledFieldRuleProviders: [],
    enabledUnreferencedProviders: [],
    throttledProviders: [],
    candidateProviders: [],
    candidateCount: 0,
    resolvedFieldCount: 0,
    ...overrides,
  };
}

const CAWPILE = { variant: 'fiction' as const, scores: { c: 9, a: 8, w: 9, p: 7, i: 8, l: 8, e: 10 } };
const CAWPILE_RATING = { ...CAWPILE, score: 8.4 };

function makeService(
  overrides: {
    bookMetadataLockService?: unknown;
    appDataPath?: string;
    audiobookEbookProgressSync?: unknown;
    positionConverter?: unknown;
    seriesMemberships?: unknown;
    seriesExpectedCount?: unknown;
    metadataExtraction?: unknown;
    jumpBucketsCache?: unknown;
    listings?: unknown;
  } = {},
) {
  const bookRepo = {
    findCardIds: vi.fn(),
    findCards: vi.fn(),
    countWhere: vi.fn(),
    countBooksAndWorks: vi.fn(),
    countFormatFacets: vi.fn(),
    findPatternMetadataByBookIds: vi.fn(),
    findLibraryIdsByBookIds: vi.fn(),
    findDeletionAuditBooksByIds: vi.fn(),
    findPrimaryFilesByBookIds: vi.fn(),
    findAllFilesByBookIds: vi.fn(),
    findDeletionFiles: vi.fn(),
    findCoverSourceFilesByBookIds: vi.fn().mockResolvedValue([]),
    findTagsByBookIds: vi.fn(),
    findAuthorsByBookIds: vi.fn(),
    findGenresByBookIds: vi.fn(),
    findNarratorsByBookIds: vi.fn(),
    findPrimaryFile: vi.fn(),
    findById: vi.fn(),
    findRatingByBookAndUser: vi.fn().mockResolvedValue(null),
    findCawpileByBookAndUser: vi.fn().mockResolvedValue(null),
    findCollectionsByBookId: vi.fn(),
    findKoboReadingState: vi.fn(),
    findKoboSnapshotStates: vi.fn(),
    findKoboSyncCollectionNamesForBook: vi.fn(),
    findFileById: vi.fn(),
    updateBookFile: vi.fn().mockResolvedValue(undefined),
    isFilePathTaken: vi.fn().mockResolvedValue(false),
    findBookIdAtFolderPath: vi.fn().mockResolvedValue(null),
    moveBookFilePath: vi.fn().mockResolvedValue(undefined),
    findAudioTimeline: vi.fn().mockResolvedValue(null),
    findAudioEbookProgressSyncFiles: vi.fn(),
    saveAudioTimeline: vi.fn().mockResolvedValue(undefined),
    updateBookPrimaryFile: vi.fn().mockResolvedValue(undefined),
    findLibraryIdByBookId: vi.fn(),
    findProgress: vi.fn(),
    findProgressByBook: vi.fn(),
    upsertProgress: vi.fn().mockResolvedValue(true),
    findReadAloudSyncMode: vi.fn().mockResolvedValue('auto'),
    upsertReadAloudSyncMode: vi.fn(),
    syncKoboReadingStateFromProgress: vi.fn(),
    isKoboTwoWayProgressSyncEnabled: vi.fn().mockResolvedValue(false),
    clearFileProgress: vi.fn(),
    findAudioProgress: vi.fn(),
    upsertAudioProgress: vi.fn(),
    bulkSetRating: vi.fn(),
    bulkClearCawpile: vi.fn(),
    bulkUpdateMetadataFields: vi.fn(),
    touchUpdatedAt: vi.fn(),
    updateMetadataFields: vi.fn(),
    setHardcoverEditionIdIfEmpty: vi.fn(),
    updateAddedAt: vi.fn(),
    replaceCommunityRatings: vi.fn(),
    withTransaction: vi.fn(),
    deleteByIds: vi.fn(),
    deleteByIdsAndInvalidateScanState: vi.fn(),
    findAllIds: vi.fn(),
    findIdsByWhere: vi.fn(),
    findDistinctLibraryIdsByWhere: vi.fn(),
    findCardsCollapsed: vi.fn(),
    findCardsLinkCollapsed: vi.fn(),
    hasCollapsibleLinks: vi.fn().mockResolvedValue(false),
    findLinkedBookIds: vi.fn().mockResolvedValue([]),
    findBookIdsWithStoryGuide: vi.fn().mockResolvedValue(new Set<number>()),
    findCardLinks: vi.fn().mockResolvedValue(new Map()),
    findJumpBuckets: vi.fn(),
    findJumpBucketsCollapsed: vi.fn(),
    findTemporalJumpBuckets: vi.fn(),
    findTemporalJumpBucketsCollapsed: vi.fn(),
    checkBookPassesContentFilters: vi.fn().mockResolvedValue(true),
  };
  const libraryService = {
    verifyAccess: vi.fn().mockResolvedValue(undefined),
    verifyAccessLevel: vi.fn().mockResolvedValue(undefined),
    findAll: vi.fn().mockResolvedValue([]),
    findAccessibleLibraryIds: vi.fn().mockResolvedValue([]),
    findOne: vi.fn().mockResolvedValue({ readingThreshold: 1, markAsFinishedPercentComplete: 99 }),
  };
  const queryBuilder = {
    buildWhere: vi.fn(),
    buildOrderBy: vi.fn(),
  };
  const metadataService = {
    replaceAuthors: vi.fn().mockResolvedValue([]),
    replaceGenres: vi.fn().mockResolvedValue(undefined),
    replaceTags: vi.fn().mockResolvedValue(undefined),
    emitAuthorsReplaced: vi.fn(),
    downloadAndSaveCover: vi.fn().mockResolvedValue(true),
    refreshCoverForBook: vi.fn(),
  };
  const pipeline = {
    run: vi.fn(),
    runWithSources: vi.fn(),
  };
  const config = {
    get: vi.fn().mockImplementation((key: string) => (key === 'storage.appDataPath' ? '/tmp/books' : undefined)),
  };
  if (overrides.appDataPath !== undefined) config.get.mockReturnValue(overrides.appDataPath);
  const appSettings = {
    getDownloadPattern: vi.fn().mockResolvedValue('{originalFilename}'),
  };
  const scoreService = {
    calculateAndSave: vi.fn().mockResolvedValue(undefined),
    calculateAndSaveMany: vi.fn(),
  };
  scoreService.calculateAndSaveMany.mockImplementation((bookIds: number[]) =>
    Promise.all(bookIds.map((bookId) => scoreService.calculateAndSave(bookId))).then(() => undefined),
  );
  const embedder = {
    embedBook: vi.fn().mockResolvedValue(undefined),
  };
  const fileWriteService = {
    scheduleWrite: vi.fn(),
    cancelPendingWrite: vi.fn(),
    writeToFile: vi.fn(),
    embedAudioCover: vi.fn(),
    findBookIdsWithReadAlongFiles: vi.fn(),
    findLibraryWriteSettingsForBook: vi.fn().mockResolvedValue({ fileWriteEnabled: false, fileRenameEnabled: false }),
    resolveBookFileWriteStatus: vi.fn().mockReturnValue({ enabled: false, reason: 'library_disabled', writableFormats: [], writableFields: [] }),
  };
  const fileRenameService = {
    scheduleRename: vi.fn(),
    cancelPendingRename: vi.fn(),
    performRename: vi.fn(),
    notifyRenameSkipped: vi.fn(),
  };
  const achievementEvents = {
    emit: vi.fn(),
  };
  const narratorService = {
    replaceForBook: vi.fn().mockResolvedValue(undefined),
  };
  const comicMetadataService = {
    upsert: vi.fn().mockResolvedValue(undefined),
    findByBookId: vi.fn().mockResolvedValue(null),
  };
  const customMetadataService = {
    getActiveFieldTypes: vi.fn().mockResolvedValue(new Map()),
    getBookValues: vi.fn().mockResolvedValue([]),
    getCardValues: vi.fn().mockResolvedValue([]),
    getExportValues: vi.fn().mockResolvedValue(new Map()),
    parseFileValuesForBook: vi.fn().mockResolvedValue([]),
    updateBookValues: vi.fn().mockResolvedValue(undefined),
  };
  const bookMetadataLockService = {
    normalizeLockedFields: vi.fn().mockImplementation((fields: string[] | null | undefined) => fields ?? []),
    isFieldLocked: vi.fn().mockResolvedValue(false),
    assertManualUpdateAllowed: vi.fn().mockResolvedValue(undefined),
    filterResolvedMetadata: vi.fn().mockImplementation((_bookId: number, resolved: unknown, providerIds: unknown) =>
      Promise.resolve({
        resolved,
        providerIds,
        skippedFields: [],
      }),
    ),
    assertFieldsUnlocked: vi.fn().mockResolvedValue(undefined),
    getCoverLockedBookIds: vi.fn().mockResolvedValue(new Set()),
    getBookIdsWithLockedField: vi.fn().mockResolvedValue(new Set()),
    getLockedFieldsMap: vi.fn().mockResolvedValue(new Map()),
    replaceLockedFields: vi.fn().mockResolvedValue([]),
    bulkReplaceLockedFields: vi.fn().mockResolvedValue(undefined),
  };
  const userBookStatusService = {
    autoUpdate: vi.fn().mockResolvedValue(undefined),
    setManual: vi.fn().mockResolvedValue(undefined),
    updateManual: vi.fn().mockResolvedValue({
      status: 'unread',
      source: 'manual',
      startedAt: null,
      finishedAt: null,
      updatedAt: '2026-01-01T00:00:00.000Z',
    }),
    findOne: vi.fn().mockResolvedValue(null),
    findByBookIds: vi.fn().mockResolvedValue(new Map()),
  };
  const userBookNoteService = {
    findOne: vi.fn().mockResolvedValue(null),
    setNote: vi.fn().mockResolvedValue({ note: null, updatedAt: '2026-01-01T00:00:00.000Z' }),
  };
  const coverStore = {
    resolve: vi.fn().mockResolvedValue(null),
    fetchState: vi.fn().mockResolvedValue({ media: { hasEbook: true, hasAudio: false }, filled: { ebook: false, audio: false }, locked: [] }),
    enrichCardFaces: vi.fn().mockResolvedValue(undefined),
    // getDetail refuses a book with no cover context, so the default is one with nothing in it.
    contextFor: vi.fn().mockResolvedValue({
      bookId: 1,
      libraryId: 7,
      coverAspectRatio: '2/3',
      primaryFileId: null,
      coverSource: null,
      coverUpdatedAt: null,
      metadataUpdatedAt: null,
      lockedFields: [],
      media: { hasEbook: true, hasAudio: false },
      files: [],
      slots: [],
    }),
    slotDtos: vi.fn().mockReturnValue({ ebook: null, audio: null }),
    coverVersion: vi.fn((_coverAspectRatio: string, _slots: unknown[], legacyVersion: string) => `legacy:${legacyVersion}`),
    faceForContext: vi.fn((_context: unknown, legacyVersion: string) => ({ coverAspectRatio: '2/3', coverVersion: `legacy:${legacyVersion}` })),
  };

  bookRepo.withTransaction.mockImplementation(async (callback: (tx: unknown) => Promise<unknown>) => callback({}));
  const selfWriteRegistry = new SelfWriteRegistry();
  const fileLocks = new FileLockService();
  const readingEvents = new ReadingAttemptEventsService();
  const bookChanges = { notify: vi.fn() };

  const service = new BookService(
    { beginFileWrites: vi.fn().mockResolvedValue(null) } as never,
    bookRepo as never,
    libraryService as never,
    queryBuilder as never,
    metadataService as never,
    scoreService as never,
    pipeline as never,
    config as never,
    appSettings as never,
    userBookStatusService as never,
    userBookNoteService as never,
    narratorService as never,
    comicMetadataService as never,
    customMetadataService as never,
    (overrides.bookMetadataLockService ?? bookMetadataLockService) as never,
    coverStore as never,
    selfWriteRegistry,
    fileLocks,
    embedder as never,
    fileWriteService as never,
    fileRenameService as never,
    achievementEvents as never,
    overrides.seriesMemberships as never,
    overrides.seriesExpectedCount as never,
    overrides.audiobookEbookProgressSync as never,
    undefined,
    undefined,
    readingEvents,
    undefined,
    overrides.metadataExtraction as never,
    overrides.positionConverter as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    bookChanges as never,
    overrides.jumpBucketsCache as never,
    undefined,
    overrides.listings as never,
  );

  return {
    service,
    bookChanges,
    readingEvents,
    bookRepo,
    libraryService,
    queryBuilder,
    metadataService,
    scoreService,
    pipeline,
    config,
    appSettings,
    userBookStatusService,
    userBookNoteService,
    embedder,
    fileWriteService,
    fileRenameService,
    achievementEvents,
    narratorService,
    comicMetadataService,
    customMetadataService,
    bookMetadataLockService,
    coverStore,
    selfWriteRegistry,
    fileLocks,
  };
}

function metaRow(bookId: number, fields?: Partial<{ title: string | null; authors: string[] }>) {
  return {
    bookId,
    title: fields?.title ?? null,
    subtitle: null,
    publisher: null,
    publishedYear: null,
    language: null,
    seriesName: null,
    seriesIndex: null,
    isbn13: null,
    authors: fields?.authors ?? [],
  };
}

function makeBookCard(id: number, overrides?: Record<string, unknown>) {
  return {
    id,
    status: 'present',
    title: `Book ${id}`,
    subtitle: null,
    authors: ['Author'],
    seriesName: null,
    seriesIndex: null,
    files: [{ id: id * 10, format: 'epub', role: 'primary', sizeBytes: 123 }],
    publishedYear: 2020,
    language: 'en',
    genres: ['Sci-Fi'],
    tags: ['tag1'],
    rating: 4,
    readingProgress: 75,
    readStatus: {
      status: 'reading',
      source: 'manual',
      startedAt: '2026-05-01T00:00:00.000Z',
      finishedAt: null,
      updatedAt: '2026-05-07T00:00:00.000Z',
    },
    addedAt: '2026-04-01T00:00:00.000Z',
    updatedAt: '2026-05-01T00:00:00.000Z',
    metadataScore: 88,
    hasCover: true,
    hasMetadataLocks: false,
    lockedFields: [],
    publisher: 'Pub',
    pageCount: 320,
    isbn13: '9780000000000',
    hardcoverId: 'hardcover-book-slug',
    hardcoverEditionId: '8941973',
    narrators: [],
    ...(overrides ?? {}),
  };
}

const NO_CACHE_USE = { servedProviders: [], outboundRequests: 0 };
const EXPLICIT_REFRESH = { policy: 'refresh', allowFallback: true };

describe('BookService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRm.mockReset();
    mockStat.mockReset();
    mockExtractEpubMetadata.mockReset();
    mockExtractAudioMetadata.mockReset();
    mockExtractCbzMetadata.mockReset();
    mockExtractCbrMetadata.mockReset();
    mockExtractCb7Metadata.mockReset();
    mockParseFb2File.mockReset();
    mockParseMobiFile.mockReset();
    mockParsePdfFile.mockReset();
  });

  describe('findLinkGroupMembers', () => {
    it('returns the members this user may see, as summaries without the group id', async () => {
      const { service } = makeService();
      vi.spyOn(service, 'accessibleBooksWhere').mockResolvedValue('access-where' as never);
      const member = {
        groupId: 9,
        bookId: 1,
        libraryId: 2,
        libraryName: 'Ebooks',
        title: 'Kindred',
        formats: ['epub'],
        mediaKind: 'ebook',
        status: 'present',
        isLead: true,
      };
      const findMembers = vi.fn().mockResolvedValue([member]);
      Object.assign(service, { linkMembers: { findMembers } });

      await expect(service.findLinkGroupMembers(9, makeUser())).resolves.toEqual([
        { bookId: 1, libraryId: 2, libraryName: 'Ebooks', title: 'Kindred', formats: ['epub'], mediaKind: 'ebook', status: 'present', isLead: true },
      ]);
      expect(findMembers).toHaveBeenCalledWith([9], 'access-where', 1);
    });

    it('returns nothing when links are not available', async () => {
      const { service } = makeService();

      await expect(service.findLinkGroupMembers(9, makeUser())).resolves.toEqual([]);
    });
  });

  describe('download naming', () => {
    it('resolves download filename from pattern and metadata', async () => {
      const { service, appSettings, bookRepo } = makeService();
      appSettings.getDownloadPattern.mockResolvedValue('<{authors:first} - >{title}');
      bookRepo.findPatternMetadataByBookIds.mockResolvedValue([metaRow(10, { title: 'Neuromancer', authors: ['William Gibson'] })]);

      const filename = await service.resolveDownloadFilename({
        bookId: 10,
        absolutePath: '/books/original-name.epub',
        format: 'epub',
      });

      expect(filename).toBe('William Gibson - Neuromancer.epub');
    });

    it('falls back to sanitized original filename when pattern resolution fails', async () => {
      const { service, appSettings } = makeService();
      appSettings.getDownloadPattern.mockRejectedValue(new Error('settings unavailable'));

      const filename = await service.resolveDownloadFilename({
        bookId: 10,
        absolutePath: '/books/bad:name?.epub',
        format: 'epub',
      });

      expect(filename).toBe('bad_name_.epub');
    });

    it('prefers file extension from path over unknown format', async () => {
      const { service, appSettings, bookRepo } = makeService();
      appSettings.getDownloadPattern.mockResolvedValue('{title}.{extension}');
      bookRepo.findPatternMetadataByBookIds.mockResolvedValue([metaRow(10, { title: 'Dune' })]);

      const filename = await service.resolveDownloadFilename({
        bookId: 10,
        absolutePath: '/books/dune.PDF',
        format: 'unknown',
      });

      expect(filename).toBe('Dune.pdf');
    });

    it('preserves numeric stem suffix and still appends real extension', async () => {
      const { service, appSettings, bookRepo } = makeService();
      appSettings.getDownloadPattern.mockResolvedValue('{originalFilename}');
      bookRepo.findPatternMetadataByBookIds.mockResolvedValue([metaRow(10, { title: 'Lost in the Cañon' })]);

      const filename = await service.resolveDownloadFilename({
        bookId: 10,
        absolutePath: '/books/Lost in the Cañon.37466.epub',
        format: 'epub',
      });

      expect(filename).toBe('Lost in the Cañon.37466.epub');
    });

    it('enforces actual file extension when pattern specifies a different extension', async () => {
      const { service, appSettings, bookRepo } = makeService();
      appSettings.getDownloadPattern.mockResolvedValue('{title}.pdf');
      bookRepo.findPatternMetadataByBookIds.mockResolvedValue([metaRow(10, { title: 'Dune' })]);

      const filename = await service.resolveDownloadFilename({
        bookId: 10,
        absolutePath: '/books/dune.epub',
        format: 'epub',
      });

      expect(filename).toBe('Dune.pdf.epub');
    });

    it('adds the readaloud marker only to a media-overlay EPUB', async () => {
      const { service, appSettings, bookRepo } = makeService();
      appSettings.getDownloadPattern.mockResolvedValue('{title}< ({readaloud})>');
      bookRepo.findPatternMetadataByBookIds.mockResolvedValue([metaRow(10, { title: 'Dune' })]);

      await expect(
        service.resolveDownloadFilename({
          bookId: 10,
          absolutePath: '/books/read-along.epub',
          format: 'epub',
          mediaOverlayAvailable: true,
        }),
      ).resolves.toBe('Dune (readaloud).epub');
      await expect(
        service.resolveDownloadFilename({
          bookId: 10,
          absolutePath: '/books/plain.epub',
          format: 'epub',
          mediaOverlayAvailable: false,
        }),
      ).resolves.toBe('Dune.epub');
    });
  });

  describe('export files', () => {
    it('throws when export is requested with no books', async () => {
      const { service } = makeService();

      await expect(service.getExportFiles([], makeUser(), 'primary')).rejects.toThrow(BadRequestException);
    });

    it('applies pattern to export zip paths and de-duplicates collisions', async () => {
      const { service, appSettings, bookRepo, libraryService } = makeService();
      const user = makeUser();

      appSettings.getDownloadPattern.mockResolvedValue('{title}');
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([
        { id: 1, libraryId: 77 },
        { id: 2, libraryId: 77 },
      ]);
      bookRepo.findPrimaryFilesByBookIds.mockResolvedValue([
        { bookId: 1, absolutePath: '/books/a.epub', format: 'epub', sizeBytes: 100 },
        { bookId: 2, absolutePath: '/books/b.epub', format: 'epub', sizeBytes: 200 },
      ]);
      bookRepo.findPatternMetadataByBookIds.mockResolvedValue([metaRow(1, { title: 'Duplicate' }), metaRow(2, { title: 'Duplicate' })]);

      const plan = await service.getExportFiles([1, 2], user, 'primary');

      expect(libraryService.verifyAccess).toHaveBeenCalledWith(expect.objectContaining({ id: user.id, isSuperuser: false }), 77);
      expect(plan.projectedBytes).toBe(300);
      expect(plan.files).toEqual([
        { absolutePath: '/books/a.epub', zipPath: 'Duplicate.epub', sizeBytes: 100 },
        { absolutePath: '/books/b.epub', zipPath: 'Duplicate (2).epub', sizeBytes: 200 },
      ]);
      expect(plan.archiveFilename).toBe('books.zip');
    });

    it('uses the download pattern for single-book export archive filenames', async () => {
      const { service, appSettings, bookRepo } = makeService();
      const user = makeUser();

      appSettings.getDownloadPattern.mockResolvedValue('{authors:first} - {title}');
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 1, libraryId: 77 }]);
      bookRepo.findAllFilesByBookIds.mockResolvedValue([
        { bookId: 1, absolutePath: '/books/track-01.mp3', format: 'mp3', sizeBytes: 5, sortOrder: 0 },
        { bookId: 1, absolutePath: '/books/track-02.mp3', format: 'mp3', sizeBytes: 6, sortOrder: 1 },
      ]);
      bookRepo.findPatternMetadataByBookIds.mockResolvedValue([metaRow(1, { title: 'Dune', authors: ['Frank Herbert'] })]);

      const plan = await service.getExportFiles([1], user, 'audio');

      expect(plan.archiveFilename).toBe('Frank Herbert - Dune.zip');
    });

    it('keeps the readaloud marker on an EPUB inside an export but not on the ZIP archive', async () => {
      const { service, appSettings, bookRepo } = makeService();
      const user = makeUser();

      appSettings.getDownloadPattern.mockResolvedValue('{title}< ({readaloud})>');
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 1, libraryId: 77 }]);
      bookRepo.findPrimaryFilesByBookIds.mockResolvedValue([
        {
          bookId: 1,
          absolutePath: '/books/read-aloud.epub',
          format: 'epub',
          sizeBytes: 100,
          mediaOverlayAvailable: true,
        },
      ]);
      bookRepo.findPatternMetadataByBookIds.mockResolvedValue([metaRow(1, { title: 'Dune' })]);

      const plan = await service.getExportFiles([1], user, 'primary');

      expect(plan.archiveFilename).toBe('Dune.zip');
      expect(plan.files).toEqual([{ absolutePath: '/books/read-aloud.epub', zipPath: 'Dune (readaloud).epub', sizeBytes: 100 }]);
    });

    it('uses the book title as originalFilename for single-book audiobook archive filenames', async () => {
      const { service, appSettings, bookRepo } = makeService();
      const user = makeUser();

      appSettings.getDownloadPattern.mockResolvedValue('{originalFilename}');
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 1, libraryId: 77 }]);
      bookRepo.findAllFilesByBookIds.mockResolvedValue([
        { bookId: 1, absolutePath: '/books/CH01 THE DARK LORD ASCENDING.mp3', format: 'mp3', sizeBytes: 5, sortOrder: 0 },
        { bookId: 1, absolutePath: '/books/CH02 IN MEMORIAM.mp3', format: 'mp3', sizeBytes: 6, sortOrder: 1 },
      ]);
      bookRepo.findPatternMetadataByBookIds.mockResolvedValue([metaRow(1, { title: 'Harry Potter and the Deathly Hallows' })]);

      const plan = await service.getExportFiles([1], user, 'audio');

      expect(plan.archiveFilename).toBe('Harry Potter and the Deathly Hallows.zip');
    });

    it('falls back to the original stem when a single-book archive pattern cannot resolve', async () => {
      const { service, appSettings, bookRepo } = makeService();
      const user = makeUser();

      appSettings.getDownloadPattern.mockResolvedValue('{series}');
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 1, libraryId: 77 }]);
      bookRepo.findPrimaryFilesByBookIds.mockResolvedValue([{ bookId: 1, absolutePath: '/books/source.epub', format: 'epub', sizeBytes: 100 }]);
      bookRepo.findPatternMetadataByBookIds.mockResolvedValue([metaRow(1, { title: 'Standalone' })]);

      const plan = await service.getExportFiles([1], user, 'primary');

      expect(plan.archiveFilename).toBe('source.zip');
    });

    it('sanitizes unsafe path segments in generated zip paths', async () => {
      const { service, appSettings, bookRepo } = makeService();
      const user = makeUser();

      appSettings.getDownloadPattern.mockResolvedValue('../{title}/..//bad:name');
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 1, libraryId: 77 }]);
      bookRepo.findPrimaryFilesByBookIds.mockResolvedValue([{ bookId: 1, absolutePath: '/books/source.epub', format: 'epub', sizeBytes: 100 }]);
      bookRepo.findPatternMetadataByBookIds.mockResolvedValue([metaRow(1, { title: '..' })]);

      const plan = await service.getExportFiles([1], user, 'primary');

      const [file] = plan.files;
      expect(file.zipPath).toBe('download/download/download/bad_name.epub');
    });

    it('uses all-files query when allFormats is true', async () => {
      const { service, appSettings, bookRepo } = makeService();
      const user = makeUser();

      appSettings.getDownloadPattern.mockResolvedValue('{title}');
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 1, libraryId: 77 }]);
      bookRepo.findAllFilesByBookIds.mockResolvedValue([{ bookId: 1, absolutePath: '/books/a.epub', format: 'epub', sizeBytes: 1, sortOrder: 0 }]);
      bookRepo.findPatternMetadataByBookIds.mockResolvedValue([metaRow(1, { title: 'One' })]);

      await service.getExportFiles([1], user, 'all');

      expect(bookRepo.findAllFilesByBookIds).toHaveBeenCalledWith([1]);
      expect(bookRepo.findPrimaryFilesByBookIds).not.toHaveBeenCalled();
    });

    it('uses audio-only export scope when requested', async () => {
      const { service, appSettings, bookRepo } = makeService();
      const user = makeUser();
      appSettings.getDownloadPattern.mockResolvedValue('{title}');
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 1, libraryId: 77 }]);
      bookRepo.findAllFilesByBookIds.mockResolvedValue([
        { bookId: 1, absolutePath: '/books/a.mp3', format: 'mp3', sizeBytes: 5, sortOrder: 0 },
        { bookId: 1, absolutePath: '/books/a.epub', format: 'epub', sizeBytes: 10, sortOrder: 1 },
      ]);
      bookRepo.findPatternMetadataByBookIds.mockResolvedValue([metaRow(1, { title: 'One' })]);

      const plan = await service.getExportFiles([1], user, 'audio');

      expect(plan.files).toHaveLength(1);
      expect(plan.files[0]?.absolutePath).toBe('/books/a.mp3');
    });

    it('throws when selected book ids include missing records', async () => {
      const { service, bookRepo } = makeService();
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 1, libraryId: 77 }]);

      await expect(service.getExportFiles([1, 2], makeUser(), 'primary')).rejects.toThrow(BadRequestException);
    });

    it('throws when selected books have no exportable files', async () => {
      const { service, bookRepo } = makeService();
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 1, libraryId: 77 }]);
      bookRepo.findPrimaryFilesByBookIds.mockResolvedValue([]);

      await expect(service.getExportFiles([1], makeUser(), 'primary')).rejects.toThrow(BadRequestException);
    });

    it('throws when selected books exceed configured limit', async () => {
      const { service } = makeService();
      const tooManyBookIds = Array.from({ length: 251 }, (_, i) => i + 1);

      await expect(service.getExportFiles(tooManyBookIds, makeUser(), 'primary')).rejects.toThrow(BadRequestException);
    });

    it('throws when selected export files exceed configured limit', async () => {
      const { service, bookRepo } = makeService();
      const user = makeUser();
      const fileRows = Array.from({ length: 2001 }, (_, i) => ({
        bookId: 1,
        absolutePath: `/books/${i}.epub`,
        format: 'epub',
        sizeBytes: 1,
        sortOrder: i,
      }));

      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 1, libraryId: 77 }]);
      bookRepo.findAllFilesByBookIds.mockResolvedValue(fileRows);

      await expect(service.getExportFiles([1], user, 'all')).rejects.toThrow(BadRequestException);
    });

    it('throws when projected export size exceeds limit', async () => {
      const { service, bookRepo, appSettings } = makeService();
      const user = makeUser();

      appSettings.getDownloadPattern.mockResolvedValue('{title}');
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 1, libraryId: 77 }]);
      bookRepo.findPrimaryFilesByBookIds.mockResolvedValue([{ bookId: 1, absolutePath: '/books/a.epub', format: 'epub', sizeBytes: 9_000_000_000 }]);
      bookRepo.findPatternMetadataByBookIds.mockResolvedValue([metaRow(1, { title: 'Huge' })]);

      await expect(service.getExportFiles([1], user, 'primary')).rejects.toThrow(BadRequestException);
    });
  });

  describe('metadata export', () => {
    describe('from a listing page', () => {
      const SCOPE_WHERE = { listing: 'scope' };
      const filter = { type: 'group', join: 'AND', rules: [{ type: 'rule', field: 'title', operator: 'contains', value: 'dune' }] };

      function makeListingService(resolved: unknown = { where: SCOPE_WHERE, sort: [{ field: 'addedAt', dir: 'desc' }] }) {
        const listings = { resolve: vi.fn().mockResolvedValue(resolved) };
        const made = makeService({ listings });
        made.libraryService.findAccessibleLibraryIds.mockResolvedValue([5]);
        made.libraryService.findAll.mockResolvedValue([{ id: 5, name: 'Main Library' }]);
        made.bookRepo.countWhere.mockResolvedValue(1);
        made.bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 1, libraryId: 5 }]);
        const executeBooksQuery = vi
          .spyOn(made.service, 'executeBooksQuery')
          .mockResolvedValue({ items: [makeBookCard(1)], total: 1, page: 0, size: 1 });
        return { ...made, listings, executeBooksQuery };
      }

      it('counts and exports the books of the listing, never every book the reader can open', async () => {
        const { service, listings, bookRepo, queryBuilder, executeBooksQuery } = makeListingService();
        const user = makeUser({ id: 12 });
        const listing = { kind: 'smartScope', id: 37 };
        const dto = { query: { filter, q: 'dune', sort: [{ field: 'title', dir: 'asc' }] }, listing, format: 'json', viewType: 'library' } as never;

        const preflight = await service.getMetadataExportPreflight(dto, user);
        const exported = await service.buildMetadataExport(dto, user);

        expect(listings.resolve).toHaveBeenCalledTimes(2);
        expect(listings.resolve).toHaveBeenCalledWith(listing, user, { filter, q: 'dune', sort: [{ field: 'title', dir: 'asc' }] });
        expect(queryBuilder.buildWhere).not.toHaveBeenCalled();
        expect(bookRepo.countWhere.mock.calls).toEqual([[SCOPE_WHERE], [SCOPE_WHERE]]);
        expect(executeBooksQuery).toHaveBeenCalledWith(
          12,
          SCOPE_WHERE,
          expect.objectContaining({ sort: [{ field: 'addedAt', dir: 'desc' }], pagination: { page: 0, size: 1 } }),
          { defaultCollectionId: undefined },
        );
        expect(preflight).toMatchObject({ rowCount: 1, scope: 'all-matching' });
        expect(preflight.fileName).toContain('bookorbit-smartScope-all-matching-');
        expect((JSON.parse(exported.content) as { meta: unknown }).meta).toMatchObject({
          viewType: 'smartScope',
          query: { listing, filterApplied: true },
        });
      });

      it("keeps a collection's own order for the whole collection and for selected rows", async () => {
        const sort = [{ field: 'collectionOrder', dir: 'asc' }];
        const { service, executeBooksQuery } = makeListingService({ where: SCOPE_WHERE, sort, defaultCollectionId: 8 });
        const listing = { kind: 'collection', id: 8 };

        await service.buildMetadataExport({ query: { sort }, listing, format: 'csv' } as never, makeUser());
        await service.buildMetadataExport({ bookIds: [1], sort, listing, format: 'csv' } as never, makeUser());

        const calls = executeBooksQuery.mock.calls.map((call) => call.slice(2));
        expect(calls).toEqual([
          [expect.objectContaining({ sort }), { defaultCollectionId: 8 }],
          [expect.objectContaining({ sort }), { defaultCollectionId: 8, namesBooks: true }],
        ]);
        expect(executeBooksQuery).toHaveBeenCalledTimes(2);
      });

      it('does not look the listing up for selected rows in any other order', async () => {
        const { service, listings } = makeListingService();

        await service.buildMetadataExport(
          { bookIds: [1], sort: [{ field: 'title', dir: 'asc' }], listing: { kind: 'genre', id: 3 }, format: 'csv' } as never,
          makeUser(),
        );

        expect(listings.resolve).not.toHaveBeenCalled();
      });

      it('refuses a listing it cannot narrow to, instead of widening the export', async () => {
        const listing = { kind: 'genre', id: 3 };
        const run = (service: BookService, dto: object) =>
          service.getMetadataExportPreflight({ format: 'csv', listing, ...dto } as never, makeUser());

        await expect(run(makeListingService(null).service, { query: {} })).rejects.toThrow('No books matched export selection');
        await expect(run(makeListingService().service, { query: { libraryId: 5 } })).rejects.toThrow(BadRequestException);
        await expect(run(makeListingService().service, { query: { filter: { type: 'group', join: 'AND', rules: [] } } })).rejects.toThrow(
          BadRequestException,
        );
        await expect(run(makeService().service, { query: {} })).rejects.toThrow('Book listings are not available');
      });
    });

    it('builds metadata export preflight for query selection', async () => {
      const { service, libraryService, queryBuilder, bookRepo } = makeService();
      const user = makeUser({ id: 12 });
      libraryService.findAccessibleLibraryIds.mockResolvedValue([5]);
      queryBuilder.buildWhere.mockReturnValue('WHERE_CLAUSE' as never);
      bookRepo.countWhere.mockResolvedValue(42);

      const preflight = await service.getMetadataExportPreflight(
        {
          query: { libraryId: 5, q: 'dune', sort: [{ field: 'title', dir: 'asc' }] },
          format: 'csv',
          viewType: 'library',
        } as never,
        user,
      );

      expect(preflight.rowCount).toBe(42);
      expect(preflight.format).toBe('csv');
      expect(preflight.scope).toBe('all-matching');
      expect(preflight.fileName).toContain('bookorbit-library-all-matching-');
      expect(queryBuilder.buildWhere).toHaveBeenCalledWith(undefined, {
        accessibleLibraryIds: [5],
        implicitLibraryId: 5,
        userId: 12,
        q: 'dune',
        timeZone: 'UTC',
        contentFilters: user.contentFilters,
      });
      expect(bookRepo.countWhere).toHaveBeenCalledWith('WHERE_CLAUSE');
    });

    it('rejects metadata export preflight for inaccessible library query selections', async () => {
      const { service, libraryService } = makeService();
      const user = makeUser({ id: 99 });
      libraryService.findAccessibleLibraryIds.mockResolvedValue([7]);

      await expect(
        service.getMetadataExportPreflight(
          {
            query: { libraryId: 9, q: 'dune' },
            format: 'json',
            viewType: 'library',
          } as never,
          user,
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('builds csv metadata export with context lines and stable machine keys', async () => {
      const { service, libraryService, queryBuilder, bookRepo } = makeService();
      const user = makeUser({ id: 7 });
      libraryService.findAccessibleLibraryIds.mockResolvedValue([5]);
      libraryService.findAll.mockResolvedValue([{ id: 5, name: 'Main Library' }]);
      queryBuilder.buildWhere.mockReturnValue('WHERE_CLAUSE' as never);
      bookRepo.countWhere.mockResolvedValue(1);
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 1, libraryId: 5 }]);
      vi.spyOn(service, 'executeBooksQuery').mockResolvedValue({
        items: [makeBookCard(1)],
        total: 1,
        page: 0,
        size: 1,
      });

      const exported = await service.buildMetadataExport(
        {
          query: { libraryId: 5, sort: [{ field: 'title', dir: 'asc' }] },
          format: 'csv',
          viewType: 'library',
          options: { includePersonalData: false, includeContextMeta: true, columnsMode: 'canonical' },
        } as never,
        user,
      );

      expect(exported.contentType).toBe('text/csv; charset=utf-8');
      expect(exported.fileName).toContain('.csv');
      expect(exported.preflight.rowCount).toBe(1);
      expect(exported.content).toContain('\uFEFF');
      expect(exported.content).toContain('# schemaVersion=1');
      expect(exported.content).toContain('bookId,libraryId,libraryName,status,title');
      expect(exported.content).toContain('isbn13,hardcoverId,hardcoverEditionId,genres');
      expect(exported.content).toContain('9780000000000,hardcover-book-slug,8941973');
      expect(exported.content).toContain('1,5,Main Library,present,Book 1');
    });

    it('builds json metadata export with visible-column projection', async () => {
      const { service, bookRepo, libraryService } = makeService();
      const user = makeUser({ id: 11 });
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 2, libraryId: 8 }]);
      libraryService.findAll.mockResolvedValue([{ id: 8, name: 'Focus' }]);
      vi.spyOn(service, 'executeBooksQuery').mockResolvedValue({
        items: [makeBookCard(2)],
        total: 1,
        page: 0,
        size: 1,
      });

      const exported = await service.buildMetadataExport(
        {
          bookIds: [2],
          sort: [{ field: 'title', dir: 'asc' }],
          format: 'json',
          viewType: 'collection',
          options: { columnsMode: 'visible', visibleColumns: ['title', 'authors', 'format'], includePersonalData: true },
        } as never,
        user,
      );

      expect(exported.contentType).toBe('application/json; charset=utf-8');
      const parsed = JSON.parse(exported.content) as {
        schemaVersion: number;
        meta: { viewType: string; scope: string };
        items: Array<Record<string, unknown>>;
      };
      expect(parsed.schemaVersion).toBe(1);
      expect(parsed.meta.viewType).toBe('collection');
      expect(parsed.meta.scope).toBe('selected');
      expect(parsed.items[0]).toMatchObject({
        bookId: 2,
        libraryId: 8,
        libraryName: 'Focus',
        title: 'Book 2',
      });
      expect(parsed.items[0]).toHaveProperty('authors');
      expect(parsed.items[0]).toHaveProperty('primaryFormat', 'epub');
      expect(parsed.items[0]).toHaveProperty('formats');
      expect(parsed.items[0]).not.toHaveProperty('status');
    });

    it('omits json context metadata when includeContextMeta is disabled', async () => {
      const { service, bookRepo, libraryService } = makeService();
      const user = makeUser({ id: 15 });
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 4, libraryId: 6 }]);
      libraryService.findAll.mockResolvedValue([{ id: 6, name: 'Focus' }]);
      vi.spyOn(service, 'executeBooksQuery').mockResolvedValue({
        items: [makeBookCard(4)],
        total: 1,
        page: 0,
        size: 1,
      });

      const exported = await service.buildMetadataExport(
        {
          bookIds: [4],
          format: 'json',
          viewType: 'smartScope',
          options: { includeContextMeta: false, columnsMode: 'canonical' },
        } as never,
        user,
      );

      const parsed = JSON.parse(exported.content) as Record<string, unknown>;
      expect(parsed).toHaveProperty('schemaVersion', 1);
      expect(parsed).toHaveProperty('items');
      expect(parsed).not.toHaveProperty('meta');
    });

    it('rejects metadata export preflight when projected payload estimate exceeds guardrail', async () => {
      const { service, libraryService, queryBuilder, bookRepo } = makeService();
      const user = makeUser();
      libraryService.findAccessibleLibraryIds.mockResolvedValue([1]);
      queryBuilder.buildWhere.mockReturnValue('WHERE_CLAUSE' as never);
      bookRepo.countWhere.mockResolvedValue(100000);

      await expect(
        service.getMetadataExportPreflight(
          {
            query: { libraryId: 1 },
            format: 'json',
            viewType: 'library',
            options: { includeFilePaths: true, includePersonalData: true },
          } as never,
          user,
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('export concurrency slots', () => {
    it('enforces max concurrent exports per user', () => {
      const { service } = makeService();
      const releaseOne = service.acquireExportSlot(7);
      const releaseTwo = service.acquireExportSlot(7);

      expect(() => service.acquireExportSlot(7)).toThrow();

      releaseOne();
      const releaseThree = service.acquireExportSlot(7);
      releaseTwo();
      releaseThree();
    });
  });

  describe('access + file/cover helpers', () => {
    it('throws NotFoundException when verifying file access for missing file', async () => {
      const { service, bookRepo } = makeService();
      bookRepo.findFileById.mockResolvedValue(null);

      await expect(service.verifyFileAccess(99, makeUser())).rejects.toThrow(NotFoundException);
    });

    it('resolves the cover through the slot store after checking access', async () => {
      const { service, bookRepo, coverStore } = makeService();
      bookRepo.findLibraryIdByBookId.mockResolvedValue(5);
      coverStore.resolve.mockResolvedValue('/tmp/books/covers/9/audio/cover_custom.png');

      await expect(service.getCoverPath(9, makeUser(), { medium: 'audio', strict: true })).resolves.toBe(
        '/tmp/books/covers/9/audio/cover_custom.png',
      );

      expect(coverStore.resolve).toHaveBeenCalledWith(9, { variant: 'cover', medium: 'audio', strict: true });
    });

    it('asks the slot store for the screen-sized copy when the display size is requested', async () => {
      const { service, bookRepo, coverStore } = makeService();
      bookRepo.findLibraryIdByBookId.mockResolvedValue(5);

      await service.getCoverPath(9, makeUser(), { medium: 'ebook', size: 'display' });

      expect(coverStore.resolve).toHaveBeenCalledWith(9, { variant: 'display', medium: 'ebook' });
    });

    it('resolves the thumbnail through the slot store', async () => {
      const { service, bookRepo, coverStore } = makeService();
      bookRepo.findLibraryIdByBookId.mockResolvedValue(5);

      await expect(service.getThumbnailPath(9, makeUser())).resolves.toBeNull();

      expect(coverStore.resolve).toHaveBeenCalledWith(9, { variant: 'thumbnail' });
    });

    it('does not resolve a cover for a book the user cannot access', async () => {
      const { service, bookRepo, libraryService, coverStore } = makeService();
      bookRepo.findLibraryIdByBookId.mockResolvedValue(5);
      libraryService.verifyAccess.mockRejectedValue(new ForbiddenException('no access'));

      await expect(service.getThumbnailPath(9, makeUser())).rejects.toThrow(NotFoundException);

      expect(coverStore.resolve).not.toHaveBeenCalled();
    });

    it('returns file info with unknown format fallback', async () => {
      const { service, bookRepo } = makeService();
      bookRepo.findFileById.mockResolvedValue({ id: 10, absolutePath: '/books/test.book', format: null, bookId: 1, libraryId: 7 });
      mockStat.mockResolvedValue({ size: 1234, mtimeMs: 1_700_000_000_000 } as never);

      const result = await service.getFileInfo(10, makeUser());

      expect(result).toEqual({
        path: '/books/test.book',
        size: 1234,
        mtimeMs: 1_700_000_000_000,
        format: 'unknown',
        bookId: 1,
        originalFilename: 'test.book',
      });
    });

    it('throws NotFoundException when file exists in DB but is missing on disk', async () => {
      const { service, bookRepo } = makeService();
      bookRepo.findFileById.mockResolvedValue({ id: 10, absolutePath: '/books/missing.book', format: null, bookId: 1, libraryId: 7 });
      mockStat.mockRejectedValue(Object.assign(new Error('missing'), { code: 'ENOENT' }));

      await expect(service.getFileInfo(10, makeUser())).rejects.toThrow(NotFoundException);
    });
  });

  describe('metadata refresh + update', () => {
    it('refreshMetadata preview returns resolved fields without mutating metadata', async () => {
      const { service, bookRepo, libraryService, pipeline, metadataService, coverStore } = makeService();
      const user = makeUser();
      bookRepo.findById.mockResolvedValue({
        book: {
          books: { id: 1, libraryId: 7 },
          book_metadata: {
            title: 'Old Title',
            subtitle: null,
            description: null,
            publisher: null,
            publishedYear: null,
            language: null,
            pageCount: null,
            seriesName: null,
            seriesIndex: null,
            coverSource: 'extracted',
            isbn13: '978123',
            isbn10: null,
            googleBooksId: 'g-id',
            goodreadsId: null,
            amazonId: null,
            hardcoverId: null,
            openLibraryId: 'ol-id',
          },
        },
        authorRows: [{ id: 1, name: 'Author One', sortName: null }],
        genreRows: [],
        narratorRows: [],
        communityRatingRows: [],
        fileRows: [{ format: 'epub', role: 'primary', mediaOverlayAvailable: false }],
      });
      pipeline.runWithSources.mockResolvedValue({
        cache: NO_CACHE_USE,
        resolved: { title: 'New Title', isbn10: '0306406152', isbn13: '9780306406157' },
        sources: {},
        providerIds: {},
        diagnostics: makeMetadataFetchDiagnostics({ resolvedFieldCount: 3 }),
      });
      coverStore.fetchState.mockResolvedValue({ media: { hasEbook: true, hasAudio: false }, filled: { ebook: true, audio: false }, locked: [] });
      const updateSpy = vi.spyOn(service, 'updateMetadata');

      const result = await service.refreshMetadata(1, true, user);

      expect(coverStore.fetchState).toHaveBeenCalledWith(1);
      expect(result).toEqual({
        metadata: { title: 'New Title', isbn10: '0306406152', isbn13: '9780306406157' },
        diagnostics: makeMetadataFetchDiagnostics({ resolvedFieldCount: 3 }),
      });
      expect(libraryService.verifyAccessLevel).toHaveBeenCalledWith(expect.objectContaining({ id: user.id, isSuperuser: false }), 7, 'editor');
      expect(pipeline.runWithSources).toHaveBeenCalledWith(
        {
          title: 'Old Title',
          author: 'Author One',
          isbn: '978123',
          existingProviderIds: {
            [MetadataProviderKey.GOOGLE]: 'g-id',
            [MetadataProviderKey.OPEN_LIBRARY]: 'ol-id',
          },
          isAudiobook: false,
          mediaKind: 'ebook',
          maxCandidatesPerProvider: 1,
        },
        {
          title: 'Old Title',
          subtitle: null,
          description: null,
          authors: ['Author One'],
          publisher: null,
          publishedYear: null,
          language: null,
          pageCount: null,
          communityRating: [],
          isbn10: null,
          isbn13: '978123',
          seriesName: null,
          seriesIndex: null,
          genres: [],
          cover: true,
          audioCover: null,
          duration: undefined,
          abridged: undefined,
          narrators: [],
        },
        7,
        { coverMedia: { hasEbook: true, hasAudio: false }, lockedCoverSlots: [], cacheDirective: EXPLICIT_REFRESH },
      );
      expect(updateSpy).not.toHaveBeenCalled();
      expect(metadataService.downloadAndSaveCover).not.toHaveBeenCalled();
    });

    it('refreshMetadata updates mapped fields and downloads cover when provided', async () => {
      const { service, bookRepo, pipeline, metadataService } = makeService();
      const user = makeUser();
      bookRepo.findById.mockResolvedValue({
        book: {
          books: { id: 1, libraryId: 7 },
          book_metadata: { title: 'Old', isbn13: null, isbn10: null },
        },
        narratorRows: [],
        authorRows: [{ id: 1, name: 'Author One', sortName: null }],
        genreRows: [],
      });
      pipeline.runWithSources.mockResolvedValue({
        cache: NO_CACHE_USE,
        resolved: { title: 'Resolved', authors: ['A'], genres: ['G'], isbn10: '0306406152', isbn13: '9780306406157', coverUrl: 'https://img/c.jpg' },
        sources: {},
        providerIds: {},
      });

      const updateSpy = vi.spyOn(service, 'updateMetadata').mockResolvedValue({
        book: { id: 1 },
        write: null,
        libraryAutoWriteEnabled: false,
      } as never);
      const getDetailSpy = vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 1, title: 'Final' } as never);

      const result = await service.refreshMetadata(1, false, user);

      expect(updateSpy).toHaveBeenCalledWith(
        1,
        { title: 'Resolved', authors: ['A'], genres: ['G'], isbn10: '0306406152', isbn13: '9780306406157' },
        user,
        { postSaveMode: 'schedule', chaptersSource: 'provider' },
      );
      expect(metadataService.downloadAndSaveCover).toHaveBeenCalledWith([{ url: 'https://img/c.jpg' }], 1, 'ebook');
      expect(getDetailSpy).toHaveBeenCalledWith(1, user, { deferReadAloudSync: true });
      expect(result).toEqual({ id: 1, title: 'Final' });
    });

    it('refreshMetadata saves each fetched cover into its own slot and passes the slot state to the pipeline', async () => {
      const { service, bookRepo, pipeline, metadataService, coverStore } = makeService();
      const user = makeUser();
      bookRepo.findById.mockResolvedValue({
        book: {
          books: { id: 1, libraryId: 7 },
          book_metadata: { title: 'Old', isbn13: null, isbn10: null, coverSource: null, lockedFields: ['cover'] },
        },
        authorRows: [],
        genreRows: [],
        narratorRows: [],
        fileRows: [
          { format: 'epub', role: 'primary', mediaOverlayAvailable: false },
          { format: 'm4b', role: 'content', mediaOverlayAvailable: false },
        ],
      });
      const audioCoverChoices = [
        { url: 'https://img/a.jpg', provider: MetadataProviderKey.AUDIBLE, fit: 'match' as const },
        { url: 'https://img/b.jpg', provider: MetadataProviderKey.ITUNES, fit: 'match' as const },
      ];
      pipeline.runWithSources.mockResolvedValue({
        cache: NO_CACHE_USE,
        resolved: { audioCoverUrl: 'https://img/a.jpg', audioCoverChoices },
        sources: {},
        providerIds: {},
      });
      coverStore.fetchState.mockResolvedValue({
        media: { hasEbook: true, hasAudio: true },
        filled: { ebook: false, audio: false },
        locked: ['ebook'],
      });
      const getDetailSpy = vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 1 } as never);

      await service.refreshMetadata(1, false, user);

      expect(pipeline.runWithSources).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({ cover: null, audioCover: null }), 7, {
        coverMedia: { hasEbook: true, hasAudio: true },
        lockedCoverSlots: ['ebook'],
        cacheDirective: EXPLICIT_REFRESH,
      });
      expect(metadataService.downloadAndSaveCover).toHaveBeenCalledTimes(1);
      expect(metadataService.downloadAndSaveCover).toHaveBeenCalledWith(audioCoverChoices, 1, 'audio');
      expect(getDetailSpy).toHaveBeenCalledWith(1, user, { deferReadAloudSync: true });
    });

    it('refreshMetadata hands the stored chapters to the pipeline so a fetch only fills a book without any', async () => {
      const { service, bookRepo, pipeline, coverStore } = makeService();
      const chapters = [{ title: 'Stored', startMs: 0 }];
      bookRepo.findById.mockResolvedValue({
        book: { books: { id: 1, libraryId: 7 }, book_metadata: { title: 'Old', chapters } },
        authorRows: [],
        genreRows: [],
        narratorRows: [],
        communityRatingRows: [],
        fileRows: [{ format: 'm4b', role: 'content', mediaOverlayAvailable: false }],
      });
      pipeline.runWithSources.mockResolvedValue({ resolved: {}, sources: {}, providerIds: {} });
      coverStore.fetchState.mockResolvedValue({ media: { hasEbook: false, hasAudio: true }, filled: { ebook: false, audio: true }, locked: [] });

      await service.refreshMetadata(1, true, makeUser());

      expect(pipeline.runWithSources).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({ chapters }), 7, expect.any(Object));
    });

    it('refreshMetadata answers not found when the book disappears before its cover state is read', async () => {
      const { service, bookRepo, pipeline, coverStore } = makeService();
      bookRepo.findById.mockResolvedValue({
        book: { books: { id: 1, libraryId: 7 }, book_metadata: { title: 'Old' } },
        authorRows: [],
        genreRows: [],
        narratorRows: [],
        fileRows: [],
      });
      coverStore.fetchState.mockResolvedValue(null);

      await expect(service.refreshMetadata(1, true, makeUser())).rejects.toThrow(NotFoundException);

      expect(pipeline.runWithSources).not.toHaveBeenCalled();
    });

    it('refreshMetadata preview returns both cover slots', async () => {
      const { service, bookRepo, pipeline } = makeService();
      bookRepo.findById.mockResolvedValue({
        book: { books: { id: 1, libraryId: 7 }, book_metadata: { title: 'Old' } },
        authorRows: [],
        genreRows: [],
        narratorRows: [],
        fileRows: [],
      });
      pipeline.runWithSources.mockResolvedValue({
        cache: NO_CACHE_USE,
        resolved: {
          coverUrl: 'https://img/e.jpg',
          coverChoices: [{ url: 'https://img/e.jpg', provider: MetadataProviderKey.AMAZON, fit: 'match' }],
          audioCoverUrl: 'https://img/a.jpg',
        },
        sources: {},
        providerIds: {},
        diagnostics: makeMetadataFetchDiagnostics({ resolvedFieldCount: 2 }),
      });

      const result = (await service.refreshMetadata(1, true, makeUser())) as { metadata: Record<string, unknown> };

      expect(result.metadata).toEqual({ coverUrl: 'https://img/e.jpg', audioCoverUrl: 'https://img/a.jpg' });
    });

    it('refreshMetadata preview includes provider ids returned by pipeline', async () => {
      const { service, bookRepo, pipeline } = makeService();
      const user = makeUser();
      bookRepo.findById.mockResolvedValue({
        book: {
          books: { id: 1, libraryId: 7 },
          book_metadata: { title: 'Old', isbn13: null, isbn10: null },
        },
        narratorRows: [],
        authorRows: [{ id: 1, name: 'Author One', sortName: null }],
        genreRows: [],
      });
      pipeline.runWithSources.mockResolvedValue({
        cache: NO_CACHE_USE,
        resolved: { title: 'Resolved' },
        sources: {},
        providerIds: {
          [MetadataProviderKey.GOOGLE]: 'g-id',
          [MetadataProviderKey.LIBROFM]: '9781234567890',
          [MetadataProviderKey.OPEN_LIBRARY]: 'ol-id',
        },
        diagnostics: makeMetadataFetchDiagnostics({ resolvedFieldCount: 1 }),
      });

      const result = await service.refreshMetadata(1, true, user);

      expect(result).toEqual({
        metadata: {
          title: 'Resolved',
          googleBooksId: 'g-id',
          librofmId: '9781234567890',
          openLibraryId: 'ol-id',
        },
        diagnostics: makeMetadataFetchDiagnostics({ resolvedFieldCount: 4 }),
      });
    });

    it('refreshMetadata preview includes community rating as an atomic provider bundle', async () => {
      const { service, bookRepo, pipeline } = makeService();
      const user = makeUser();
      bookRepo.findById.mockResolvedValue({
        book: {
          books: { id: 1, libraryId: 7 },
          book_metadata: { title: 'Old', isbn13: null, isbn10: null },
        },
        narratorRows: [],
        authorRows: [{ id: 1, name: 'Author One', sortName: null }],
        genreRows: [],
        communityRatingRows: [],
      });
      pipeline.runWithSources.mockResolvedValue({
        cache: NO_CACHE_USE,
        resolved: {
          communityRatings: [{ provider: MetadataProviderKey.HARDCOVER, rating: 4.25, ratingCount: 12345, updatedAt: '2026-06-25T00:00:00.000Z' }],
        },
        sources: { communityRating: MetadataProviderKey.HARDCOVER },
        providerIds: {},
        diagnostics: makeMetadataFetchDiagnostics({ resolvedFieldCount: 1 }),
      });

      const result = await service.refreshMetadata(1, true, user);

      expect(result).toEqual({
        metadata: {
          communityRatings: [{ provider: MetadataProviderKey.HARDCOVER, rating: 4.25, ratingCount: 12345, updatedAt: '2026-06-25T00:00:00.000Z' }],
        },
        diagnostics: makeMetadataFetchDiagnostics({ resolvedFieldCount: 1 }),
      });
    });

    it('refreshMetadata preview nests audiobook fields under audioMetadata', async () => {
      const { service, bookRepo, pipeline } = makeService();
      const user = makeUser();
      bookRepo.findById.mockResolvedValue({
        book: {
          books: { id: 1, libraryId: 7 },
          book_metadata: { title: 'Old', isbn13: null, isbn10: null },
        },
        narratorRows: [],
        authorRows: [{ id: 1, name: 'Author One', sortName: null }],
        genreRows: [],
      });
      pipeline.runWithSources.mockResolvedValue({
        cache: NO_CACHE_USE,
        resolved: {
          title: 'Resolved',
          narrators: ['Narrator One'],
          duration: 3600,
          abridged: true,
          chapters: [{ title: 'Chapter 1', startMs: 0 }],
        },
        sources: {},
        providerIds: {},
        diagnostics: makeMetadataFetchDiagnostics({ resolvedFieldCount: 5 }),
      });

      const result = await service.refreshMetadata(1, true, user);

      expect(result).toEqual({
        metadata: {
          title: 'Resolved',
          audioMetadata: {
            narrators: ['Narrator One'],
            durationSeconds: 3600,
            abridged: true,
            chapters: [{ title: 'Chapter 1', startMs: 0 }],
          },
        },
        diagnostics: makeMetadataFetchDiagnostics({ resolvedFieldCount: 2 }),
      });
      expect((result.metadata as Record<string, unknown>).narrators).toBeUndefined();
      expect((result.metadata as Record<string, unknown>).duration).toBeUndefined();
      expect((result.metadata as Record<string, unknown>).abridged).toBeUndefined();
      expect((result.metadata as Record<string, unknown>).chapters).toBeUndefined();
    });

    it('refreshMetadata preview includes series memberships', async () => {
      const { service, bookRepo, pipeline } = makeService();
      const user = makeUser();
      bookRepo.findById.mockResolvedValue({
        book: {
          books: { id: 1, libraryId: 7 },
          book_metadata: { title: 'Confessor', isbn13: null, isbn10: null },
        },
        narratorRows: [],
        authorRows: [{ id: 1, name: 'Terry Goodkind', sortName: null }],
        genreRows: [],
      });
      pipeline.runWithSources.mockResolvedValue({
        cache: NO_CACHE_USE,
        resolved: {
          seriesName: 'Sword of Truth',
          seriesIndex: 11,
          seriesMemberships: [
            { seriesName: 'Sword of Truth', seriesIndex: 11 },
            { seriesName: 'Chainfire Trilogy', seriesIndex: 3 },
          ],
        },
        sources: {},
        providerIds: {},
        diagnostics: makeMetadataFetchDiagnostics({ resolvedFieldCount: 3 }),
      });

      const result = await service.refreshMetadata(1, true, user);

      expect(result).toEqual({
        metadata: {
          seriesName: 'Sword of Truth',
          seriesIndex: 11,
          seriesMemberships: [
            { seriesName: 'Sword of Truth', seriesIndex: 11 },
            { seriesName: 'Chainfire Trilogy', seriesIndex: 3 },
          ],
        },
        diagnostics: makeMetadataFetchDiagnostics({ resolvedFieldCount: 3 }),
      });
    });

    it('refreshMetadata reports providers that fell back to the cache', async () => {
      const { service, bookRepo, pipeline } = makeService();
      const user = makeUser();
      bookRepo.findById.mockResolvedValue({
        book: {
          books: { id: 1, libraryId: 7 },
          book_metadata: { title: 'Old', isbn13: null, isbn10: null },
        },
        narratorRows: [],
        authorRows: [],
        genreRows: [],
      });
      const fallback = { provider: MetadataProviderKey.GOODREADS, source: 'fallback' as const, stale: true, cachedAt: '2026-01-01T00:00:00.000Z' };
      pipeline.runWithSources.mockResolvedValue({
        cache: {
          servedProviders: [{ provider: MetadataProviderKey.GOOGLE, source: 'cache', stale: false, cachedAt: '2026-02-01T00:00:00.000Z' }, fallback],
          outboundRequests: 1,
        },
        resolved: { title: 'Resolved' },
        sources: {},
        providerIds: {},
      });
      vi.spyOn(service, 'updateMetadata').mockResolvedValue({ book: { id: 1 }, write: null, libraryAutoWriteEnabled: false } as never);

      const result = await service.refreshMetadata(1, false, user);

      expect(result).toEqual(expect.objectContaining({ id: 1, metadataCache: { fallbackProviders: [fallback] } }));
    });

    it('refreshMetadata persists provider ids returned by pipeline', async () => {
      const { service, bookRepo, pipeline } = makeService();
      const user = makeUser();
      bookRepo.findById.mockResolvedValue({
        book: {
          books: { id: 1, libraryId: 7 },
          book_metadata: { title: 'Old', isbn13: null, isbn10: null },
        },
        narratorRows: [],
        authorRows: [{ id: 1, name: 'Author One', sortName: null }],
        genreRows: [],
      });
      pipeline.runWithSources.mockResolvedValue({
        cache: NO_CACHE_USE,
        resolved: { title: 'Resolved' },
        sources: {},
        providerIds: {
          [MetadataProviderKey.GOOGLE]: 'g-id',
          [MetadataProviderKey.LIBROFM]: '9781234567890',
          [MetadataProviderKey.OPEN_LIBRARY]: 'ol-id',
        },
      });

      const updateSpy = vi.spyOn(service, 'updateMetadata').mockResolvedValue({
        book: { id: 1 },
        write: null,
        libraryAutoWriteEnabled: false,
      } as never);

      await service.refreshMetadata(1, false, user);

      expect(updateSpy).toHaveBeenCalledWith(
        1,
        {
          title: 'Resolved',
          googleBooksId: 'g-id',
          librofmId: '9781234567890',
          openLibraryId: 'ol-id',
        },
        user,
        { postSaveMode: 'schedule', chaptersSource: 'provider' },
      );
    });

    it('refreshMetadata persists Hardcover edition id returned by pipeline', async () => {
      const { service, bookRepo, pipeline } = makeService();
      const user = makeUser();
      bookRepo.findById.mockResolvedValue({
        book: {
          books: { id: 1, libraryId: 7 },
          book_metadata: { title: 'Old', isbn13: '9780756404741', isbn10: null, hardcoverEditionId: null },
        },
        narratorRows: [],
        authorRows: [{ id: 1, name: 'Patrick Rothfuss', sortName: null }],
        genreRows: [],
        communityRatingRows: [],
      });
      pipeline.runWithSources.mockResolvedValue({
        cache: NO_CACHE_USE,
        resolved: { hardcoverEditionId: '8941973' },
        sources: {},
        providerIds: {
          [MetadataProviderKey.HARDCOVER]: 'the-name-of-the-wind',
        },
      });

      const updateSpy = vi.spyOn(service, 'updateMetadata').mockResolvedValue({
        book: { id: 1 },
        write: null,
        libraryAutoWriteEnabled: false,
      } as never);

      await service.refreshMetadata(1, false, user);

      expect(updateSpy).toHaveBeenCalledWith(
        1,
        {
          hardcoverEditionId: '8941973',
          hardcoverId: 'the-name-of-the-wind',
        },
        user,
        { postSaveMode: 'schedule', chaptersSource: 'provider' },
      );
    });

    it("refreshMetadata hands the book's own narrators to the pipeline, so a fill-missing rule keeps them", async () => {
      const { service, bookRepo, pipeline } = makeService();
      bookRepo.findById.mockResolvedValue({
        book: { books: { id: 1, libraryId: 7, primaryFileId: 2 }, book_metadata: { title: 'Dune', chapters: [{ title: 'One', startMs: 0 }] } },
        narratorRows: [{ id: 4, name: 'Simon Vance', sortName: null, displayOrder: 0 }],
        authorRows: [],
        genreRows: [],
        communityRatingRows: [],
        fileRows: [
          { id: 1, format: 'epub', role: 'content' },
          { id: 2, format: 'm4b', role: 'content' },
        ],
      });
      pipeline.runWithSources.mockResolvedValue({ cache: NO_CACHE_USE, resolved: {}, sources: {}, providerIds: {} });

      await service.refreshMetadata(1, true, makeUser());

      const [params, existing] = pipeline.runWithSources.mock.calls[0]!;
      expect(existing).toEqual(expect.objectContaining({ narrators: ['Simon Vance'], chapters: [{ title: 'One', startMs: 0 }] }));
      // The M4B is the primary, so it leads even though the EPUB sorts first by path.
      expect(params).toEqual(expect.objectContaining({ isAudiobook: true }));
    });

    it('refreshMetadata pins the search to a previously chosen Hardcover edition', async () => {
      const { service, bookRepo, pipeline } = makeService();
      const user = makeUser();
      bookRepo.findById.mockResolvedValue({
        book: {
          books: { id: 1, libraryId: 7 },
          book_metadata: { title: 'Old', isbn13: '9780756404741', isbn10: null, hardcoverEditionId: '8941973' },
        },
        narratorRows: [],
        authorRows: [{ id: 1, name: 'Patrick Rothfuss', sortName: null }],
        genreRows: [],
        communityRatingRows: [],
      });
      pipeline.runWithSources.mockResolvedValue({ cache: NO_CACHE_USE, resolved: {}, sources: {}, providerIds: {} });

      await service.refreshMetadata(1, true, user);

      expect(pipeline.runWithSources).toHaveBeenCalledWith(
        expect.objectContaining({ hardcoverEditionId: '8941973' }),
        expect.any(Object),
        7,
        expect.any(Object),
      );
    });

    it('refreshMetadata persists provider-specific community rating rows', async () => {
      const { service, bookRepo, pipeline } = makeService();
      const user = makeUser();
      bookRepo.findById.mockResolvedValue({
        book: {
          books: { id: 1, libraryId: 7 },
          book_metadata: { title: 'Old', isbn13: null, isbn10: null },
        },
        narratorRows: [],
        authorRows: [{ id: 1, name: 'Author One', sortName: null }],
        genreRows: [],
        communityRatingRows: [],
      });
      pipeline.runWithSources.mockResolvedValue({
        cache: NO_CACHE_USE,
        resolved: {
          communityRatings: [{ provider: MetadataProviderKey.HARDCOVER, rating: 4.25, ratingCount: 12345, updatedAt: null }],
        },
        sources: { communityRating: MetadataProviderKey.HARDCOVER },
        providerIds: {},
      });

      const updateSpy = vi.spyOn(service, 'updateMetadata').mockResolvedValue({
        book: { id: 1 },
        write: null,
        libraryAutoWriteEnabled: false,
      } as never);

      await service.refreshMetadata(1, false, user);

      expect(updateSpy).toHaveBeenCalledWith(
        1,
        {
          communityRatings: [{ provider: MetadataProviderKey.HARDCOVER, rating: 4.25, ratingCount: 12345, updatedAt: null }],
        },
        user,
        { postSaveMode: 'schedule', chaptersSource: 'provider' },
      );
    });

    it('refreshMetadata persists series memberships returned by pipeline', async () => {
      const { service, bookRepo, pipeline } = makeService();
      const user = makeUser();
      bookRepo.findById.mockResolvedValue({
        book: {
          books: { id: 1, libraryId: 7 },
          book_metadata: { title: 'Confessor', isbn13: null, isbn10: null },
        },
        narratorRows: [],
        authorRows: [{ id: 1, name: 'Terry Goodkind', sortName: null }],
        genreRows: [],
      });
      pipeline.runWithSources.mockResolvedValue({
        cache: NO_CACHE_USE,
        resolved: {
          seriesName: 'Sword of Truth',
          seriesIndex: 11,
          seriesMemberships: [
            { seriesName: 'Sword of Truth', seriesIndex: 11 },
            { seriesName: 'Chainfire Trilogy', seriesIndex: 3 },
          ],
        },
        sources: {},
        providerIds: {},
      });

      const updateSpy = vi.spyOn(service, 'updateMetadata').mockResolvedValue({
        book: { id: 1 },
        write: null,
        libraryAutoWriteEnabled: false,
      } as never);

      await service.refreshMetadata(1, false, user);

      expect(updateSpy).toHaveBeenCalledWith(
        1,
        {
          seriesName: 'Sword of Truth',
          seriesIndex: 11,
          seriesMemberships: [
            { seriesName: 'Sword of Truth', seriesIndex: 11 },
            { seriesName: 'Chainfire Trilogy', seriesIndex: 3 },
          ],
        },
        user,
        { postSaveMode: 'schedule', chaptersSource: 'provider' },
      );
    });

    it('refreshMetadata persists audiobook fields under audioMetadata', async () => {
      const { service, bookRepo, pipeline } = makeService();
      const user = makeUser();
      bookRepo.findById.mockResolvedValue({
        book: {
          books: { id: 1, libraryId: 7 },
          book_metadata: { title: 'Old', isbn13: null, isbn10: null },
        },
        narratorRows: [],
        authorRows: [{ id: 1, name: 'Author One', sortName: null }],
        genreRows: [],
      });
      pipeline.runWithSources.mockResolvedValue({
        cache: NO_CACHE_USE,
        resolved: {
          title: 'Resolved',
          narrators: ['Narrator One'],
          duration: 3600,
          abridged: false,
          chapters: [{ title: 'Chapter 1', startMs: 0 }],
        },
        sources: {},
        providerIds: {},
      });

      const updateSpy = vi.spyOn(service, 'updateMetadata').mockResolvedValue({
        book: { id: 1 },
        write: null,
        libraryAutoWriteEnabled: false,
      } as never);

      await service.refreshMetadata(1, false, user);

      expect(updateSpy).toHaveBeenCalledWith(
        1,
        {
          title: 'Resolved',
          audioMetadata: {
            narrators: ['Narrator One'],
            durationSeconds: 3600,
            abridged: false,
            chapters: [{ title: 'Chapter 1', startMs: 0 }],
          },
        },
        user,
        { postSaveMode: 'schedule', chaptersSource: 'provider' },
      );
    });

    it('refreshMetadata persists comic metadata returned by pipeline', async () => {
      const { service, bookRepo, pipeline } = makeService();
      const user = makeUser();
      bookRepo.findById.mockResolvedValue({
        book: {
          books: { id: 1, libraryId: 7 },
          book_metadata: { title: 'Old', isbn13: null, isbn10: null },
        },
        narratorRows: [],
        authorRows: [{ id: 1, name: 'Author One', sortName: null }],
        genreRows: [],
      });
      pipeline.runWithSources.mockResolvedValue({
        cache: NO_CACHE_USE,
        resolved: {
          title: 'Resolved',
          comicMetadata: {
            issueNumber: '12',
            volumeName: 'Arkham Asylum',
            pencillers: ['Jock'],
          },
        },
        sources: {},
        providerIds: {},
      });

      const updateSpy = vi.spyOn(service, 'updateMetadata').mockResolvedValue({
        book: { id: 1 },
        write: null,
        libraryAutoWriteEnabled: false,
      } as never);

      await service.refreshMetadata(1, false, user);

      expect(updateSpy).toHaveBeenCalledWith(
        1,
        {
          title: 'Resolved',
          comicMetadata: {
            issueNumber: '12',
            volumeName: 'Arkham Asylum',
            pencillers: ['Jock'],
          },
        },
        user,
        { postSaveMode: 'schedule', chaptersSource: 'provider' },
      );
    });

    it('refreshMetadata skips locked automated fields and cover mutations', async () => {
      const { service, bookRepo, pipeline, metadataService, bookMetadataLockService } = makeService();
      const user = makeUser();
      bookRepo.findById.mockResolvedValue({
        book: {
          books: { id: 1, libraryId: 7 },
          book_metadata: { title: 'Old', isbn13: null, isbn10: null },
        },
        narratorRows: [],
        authorRows: [{ id: 1, name: 'Author One', sortName: null }],
        genreRows: [],
      });
      pipeline.runWithSources.mockResolvedValue({
        cache: NO_CACHE_USE,
        resolved: { title: 'Resolved', authors: ['A'], coverUrl: 'https://img/c.jpg', hardcoverEditionId: '8941973' },
        sources: {},
        providerIds: {
          [MetadataProviderKey.GOOGLE]: 'g-id',
        },
      });
      bookMetadataLockService.filterResolvedMetadata.mockResolvedValue({
        resolved: { authors: ['A'] },
        providerIds: {},
        skippedFields: ['title', 'cover', 'googleBooksId', 'hardcoverEditionId'],
      });

      const updateSpy = vi.spyOn(service, 'updateMetadata').mockResolvedValue({
        book: { id: 1 },
        write: null,
        libraryAutoWriteEnabled: false,
      } as never);

      await service.refreshMetadata(1, false, user);

      expect(updateSpy).toHaveBeenCalledWith(1, { authors: ['A'] }, user, { postSaveMode: 'schedule', chaptersSource: 'provider' });
      expect(metadataService.downloadAndSaveCover).not.toHaveBeenCalled();
    });

    it('updateMetadata writes scalar fields, syncs enabled file write and rename, and triggers embedding', async () => {
      const { service, bookRepo, metadataService, embedder, fileWriteService, fileRenameService } = makeService();
      const user = makeUser();
      const verifySpy = vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      const detailSpy = vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);
      fileWriteService.findLibraryWriteSettingsForBook.mockResolvedValue({ fileWriteEnabled: true, fileRenameEnabled: true });
      fileWriteService.writeToFile.mockResolvedValue({ status: 'success', fieldsWritten: ['title'], durationMs: 12 });
      fileRenameService.performRename.mockResolvedValue({ status: 'success', durationMs: 8, oldPath: '/old', newPath: '/new' });

      const result = await service.updateMetadata(
        5,
        {
          title: null,
          rating: 4,
          authors: ['A1', 'A2'],
          genres: ['Sci-Fi'],
          tags: ['favorite'],
        },
        user,
        { postSaveMode: 'sync' },
      );

      expect(verifySpy).toHaveBeenCalledWith(5, user, 'editor');
      expect(bookRepo.withTransaction).toHaveBeenCalledTimes(1);
      expect(bookRepo.updateMetadataFields).toHaveBeenCalledWith(
        5,
        expect.objectContaining({
          title: null,
          updatedAt: expect.any(Date),
        }),
        expect.anything(),
      );
      expect(bookRepo.bulkSetRating).toHaveBeenCalledWith([5], 4, user.id, undefined);
      expect(metadataService.replaceAuthors).toHaveBeenCalledWith(
        5,
        [
          { name: 'A1', sortName: null },
          { name: 'A2', sortName: null },
        ],
        { executor: expect.anything(), emitEvent: false },
      );
      expect(metadataService.replaceGenres).toHaveBeenCalledWith(5, ['Sci-Fi'], { executor: expect.anything() });
      expect(metadataService.replaceTags).toHaveBeenCalledWith(5, ['favorite'], { executor: expect.anything() });
      expect(metadataService.emitAuthorsReplaced).toHaveBeenCalledWith(5, []);
      expect(fileWriteService.cancelPendingWrite).toHaveBeenCalledWith(5);
      expect(fileRenameService.cancelPendingRename).toHaveBeenCalledWith(5);
      expect(fileWriteService.writeToFile).toHaveBeenCalledWith(5, 'sync', user.id, false, false, true);
      expect(fileRenameService.performRename).toHaveBeenCalledWith(5, user.id, false, true);
      expect(fileWriteService.scheduleWrite).not.toHaveBeenCalled();
      expect(fileRenameService.scheduleRename).not.toHaveBeenCalled();
      expect(embedder.embedBook).toHaveBeenCalledWith(5);
      expect(detailSpy).toHaveBeenCalledWith(5, user, { deferReadAloudSync: true });
      expect(result).toEqual({
        book: { id: 5 },
        write: { status: 'success', fieldsWritten: ['title'], durationMs: 12 },
        libraryAutoWriteEnabled: true,
      });
    });

    it('updateAddedAt stores the selected date in the user timezone and returns updated detail', async () => {
      const { service, bookRepo } = makeService();
      const user = makeUser({ settings: { timezone: 'America/New_York' } });
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5, addedAt: '2020-06-15T04:00:00.000Z' } as never);

      await expect(service.updateAddedAt(5, { addedAt: '2020-06-15' }, user)).resolves.toEqual({
        id: 5,
        addedAt: '2020-06-15T04:00:00.000Z',
      });

      expect(bookRepo.updateAddedAt).toHaveBeenCalledWith(5, new Date('2020-06-15T04:00:00.000Z'));
      expect(service.getDetail).toHaveBeenCalledWith(5, user, { deferReadAloudSync: true });
    });

    it('updateAddedAt rejects invalid and future dates before persistence', async () => {
      const { service, bookRepo } = makeService();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-05-20T12:00:00.000Z'));

      await expect(service.updateAddedAt(5, { addedAt: '2026-02-30' }, makeUser())).rejects.toThrow('addedAt must be a valid date');
      await expect(service.updateAddedAt(5, { addedAt: '2026-05-21' }, makeUser())).rejects.toThrow('addedAt cannot be in the future');
      expect(bookRepo.updateAddedAt).not.toHaveBeenCalled();

      vi.useRealTimers();
    });

    it('updateMetadata replaces community rating rows', async () => {
      const { service, bookRepo } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);

      await service.updateMetadata(
        5,
        {
          communityRatings: [
            { provider: MetadataProviderKey.HARDCOVER, rating: 4.25, ratingCount: 12345 },
            { provider: MetadataProviderKey.AMAZON, rating: 4.8, ratingCount: 104451 },
          ],
        },
        user,
      );

      expect(bookRepo.replaceCommunityRatings).toHaveBeenCalledWith(
        5,
        [
          { provider: MetadataProviderKey.HARDCOVER, rating: 4.25, ratingCount: 12345 },
          { provider: MetadataProviderKey.AMAZON, rating: 4.8, ratingCount: 104451 },
        ],
        expect.anything(),
      );
    });

    it('updateMetadata normalizes publisher and series text before persistence', async () => {
      const { service, bookRepo } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);

      await service.updateMetadata(5, { publisher: '  Ace\t Books  ', seriesName: ' Dune   Chronicles ' }, user);

      expect(bookRepo.updateMetadataFields).toHaveBeenCalledWith(
        5,
        expect.objectContaining({
          publisher: 'Ace Books',
          seriesName: 'Dune Chronicles',
          updatedAt: expect.any(Date),
        }),
        expect.anything(),
      );
    });

    it('updateMetadata normalizes the edition name and sets the first published year without touching the published date', async () => {
      const { service, bookRepo } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);

      await service.updateMetadata(5, { editionName: '  Full\t Cast  ', originalPublishedYear: 1965 }, user);

      const fields = bookRepo.updateMetadataFields.mock.calls[0]![1];
      expect(fields).toEqual(expect.objectContaining({ editionName: 'Full Cast', originalPublishedYear: 1965 }));
      expect(fields).not.toHaveProperty('publishedDate');
      expect(fields).not.toHaveProperty('publishedYear');
    });

    it('updateMetadata clears the edition fields with null and a blank edition name', async () => {
      const { service, bookRepo } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);

      await service.updateMetadata(5, { editionName: '   ', originalPublishedYear: null }, user);

      expect(bookRepo.updateMetadataFields).toHaveBeenCalledWith(
        5,
        expect.objectContaining({ editionName: null, originalPublishedYear: null }),
        expect.anything(),
      );
    });

    it.each([
      [
        'a double month',
        { date: '1928-07-01', precision: 'month' as const, endDate: '1928-08-01' },
        { publishedDate: '1928-07-01', publishedYear: 1928, publishedDatePrecision: 'month', issueEndDate: '1928-08-01' },
      ],
      [
        'a year',
        { date: '1928-01-01', precision: 'year' as const, endDate: null },
        { publishedDate: null, publishedYear: 1928, publishedDatePrecision: 'year', issueEndDate: null },
      ],
      ['no date', null, { publishedDate: null, publishedYear: null, publishedDatePrecision: null, issueEndDate: null }],
    ])('updateMetadata stores an issue date of %s in place of the published date sent beside it', async (_case, issueDate, stored) => {
      const { service, bookRepo } = makeService();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);

      await service.updateMetadata(5, { issueDate, publishedDate: '2001-02-03', publishedYear: 2001 }, makeUser());

      expect(bookRepo.updateMetadataFields).toHaveBeenCalledWith(5, { ...stored, updatedAt: expect.any(Date) }, expect.anything());
    });

    it('updateMetadata says nothing about the precision of a plain published date', async () => {
      const { service, bookRepo } = makeService();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);

      await service.updateMetadata(5, { publishedDate: '1928-07-01' }, makeUser());

      expect(bookRepo.updateMetadataFields).toHaveBeenCalledWith(
        5,
        { publishedDate: '1928-07-01', publishedYear: 1928, updatedAt: expect.any(Date) },
        expect.anything(),
      );
    });

    it('updateMetadata lets a series name a person gives mean a magazine', async () => {
      const seriesMemberships = { findByBookId: vi.fn().mockResolvedValue([]), replaceForBook: vi.fn().mockResolvedValue([]) };
      const { service } = makeService({ seriesMemberships });
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);
      const memberships = [{ seriesName: 'Amazing Stories', seriesIndex: '4' }];

      await service.updateMetadata(5, { seriesMemberships: memberships }, makeUser());

      expect(seriesMemberships.replaceForBook).toHaveBeenCalledWith(5, memberships, expect.anything(), { joinMagazines: true });
    });

    it('follows an edit another module wrote with the same work as its own, and outlives a failure of it', async () => {
      const { service, fileWriteService, scoreService } = makeService();
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      scoreService.calculateAndSaveMany.mockRejectedValueOnce(new Error('score failed'));

      expect(service.followMetadataEdit([7, 9], 11)).toBeUndefined();
      await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining('[book.follow_metadata_edit] [fail] userId=11 count=2')));

      expect(fileWriteService.scheduleWrite.mock.calls).toEqual([
        [7, 'auto', 11],
        [9, 'auto', 11],
      ]);
      expect(scoreService.calculateAndSaveMany).toHaveBeenCalledWith([7, 9]);
      warn.mockRestore();
    });

    it('updateMetadata tells the total writer which series the book was already in before replacing them', async () => {
      const calls: string[] = [];
      const seriesMemberships = {
        findByBookId: vi.fn(() => {
          calls.push('find');
          return Promise.resolve([{ seriesId: 31, seriesName: 'Harry Potter', seriesIndex: '1', displayOrder: 0, expectedBookCount: 7 }]);
        }),
        replaceForBook: vi.fn(() => {
          calls.push('replace');
          return Promise.resolve([]);
        }),
      };
      const seriesExpectedCount = { setManual: vi.fn().mockResolvedValue(true) };
      const { service } = makeService({ seriesMemberships, seriesExpectedCount });
      const user = makeUser();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);

      await service.updateMetadata(
        5,
        {
          seriesMemberships: [
            { seriesName: 'Harry Potter', seriesIndex: '1', expectedBookCount: 7 },
            { seriesName: 'Hogwarts Library', seriesIndex: null, expectedBookCount: null },
          ],
        },
        user,
      );

      expect(calls).toEqual(['find', 'replace']);
      const options = { previousSeriesIds: new Set([31]) };
      expect(seriesExpectedCount.setManual).toHaveBeenNthCalledWith(1, 'Harry Potter', 7, expect.anything(), options);
      expect(seriesExpectedCount.setManual).toHaveBeenNthCalledWith(2, 'Hogwarts Library', null, expect.anything(), options);
    });

    it('updateMetadata cleans chapters instead of rejecting them and records who changed them', async () => {
      const { service, bookRepo } = makeService();
      const user = makeUser();
      const audiobookChapters = { recordCurrentRevision: vi.fn().mockResolvedValue(undefined) };
      Object.assign(service, { audiobookChapters });
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);

      await service.updateMetadata(
        5,
        {
          audioMetadata: {
            chapters: [
              { title: 'Two', startMs: 2_000 },
              { title: '', startMs: 0 },
              { title: 'Again', startMs: 2_000 },
            ],
          },
        },
        user,
      );

      expect(bookRepo.updateMetadataFields).toHaveBeenCalledWith(
        5,
        expect.objectContaining({
          chapters: [
            { title: 'Chapter 1', startMs: 0 },
            { title: 'Two', startMs: 2_000 },
          ],
          chaptersSource: 'manual',
          chaptersUpdatedBy: user.id,
          chaptersUpdatedAt: expect.any(Date),
        }),
        expect.anything(),
      );
      expect(audiobookChapters.recordCurrentRevision).toHaveBeenCalledWith(5);
    });

    it('updateMetadata stores provider chapters without naming a person, and clears the source with the list', async () => {
      const { service, bookRepo } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);

      await service.updateMetadata(5, { audioMetadata: { chapters: [{ title: 'One', startMs: 0 }] } }, user, { chaptersSource: 'provider' });
      await service.updateMetadata(5, { audioMetadata: { chapters: [] } }, user);

      expect(bookRepo.updateMetadataFields).toHaveBeenNthCalledWith(
        1,
        5,
        expect.objectContaining({ chaptersSource: 'provider', chaptersUpdatedBy: null }),
        expect.anything(),
      );
      expect(bookRepo.updateMetadataFields).toHaveBeenNthCalledWith(
        2,
        5,
        expect.objectContaining({ chapters: null, chaptersSource: null, chaptersUpdatedBy: null }),
        expect.anything(),
      );
    });

    it('updateMetadata with empty communityRatings clears all existing ratings', async () => {
      const { service, bookRepo } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);

      await service.updateMetadata(5, { communityRatings: [] }, user);

      expect(bookRepo.replaceCommunityRatings).toHaveBeenCalledWith(5, [], expect.anything());
    });

    it('updateMetadata without communityRatings does not touch community rating rows', async () => {
      const { service, bookRepo } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);

      await service.updateMetadata(5, { title: 'Some Title' }, user);

      expect(bookRepo.replaceCommunityRatings).not.toHaveBeenCalled();
    });

    it('updateMetadata keeps the saved metadata response when sync file write settings lookup fails', async () => {
      const { service, bookRepo, fileWriteService, fileRenameService } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5, title: 'Saved Title' } as never);
      const warnSpy = vi.spyOn((service as unknown as { logger: Logger }).logger, 'warn').mockImplementation(() => undefined);
      fileWriteService.findLibraryWriteSettingsForBook.mockRejectedValue(new Error('settings db unavailable'));

      const result = await service.updateMetadata(5, { title: 'Saved Title' }, user, { postSaveMode: 'sync' });

      expect(bookRepo.updateMetadataFields).toHaveBeenCalledWith(
        5,
        expect.objectContaining({
          title: 'Saved Title',
          updatedAt: expect.any(Date),
        }),
        expect.anything(),
      );
      expect(fileWriteService.cancelPendingWrite).toHaveBeenCalledWith(5);
      expect(fileRenameService.cancelPendingRename).toHaveBeenCalledWith(5);
      expect(fileWriteService.writeToFile).not.toHaveBeenCalled();
      expect(fileRenameService.performRename).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('[book.update_metadata_file_write_settings] [fail] bookId=5'));
      expect(result).toEqual({
        book: { id: 5, title: 'Saved Title' },
        write: expect.objectContaining({
          status: 'failed',
          fieldsWritten: [],
          reason: 'file write settings unavailable',
        }),
        libraryAutoWriteEnabled: false,
      });
      warnSpy.mockRestore();
    });

    it('updateMetadata skips sync rename when file write returns a failed result', async () => {
      const { service, fileWriteService, fileRenameService } = makeService();
      const user = makeUser();
      const failedWrite = {
        status: 'failed',
        fieldsWritten: ['title', 'authors'],
        durationMs: 2200,
        reason: '1 of 14 file writes failed',
      };
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5, title: 'Renamed Title' } as never);
      fileWriteService.findLibraryWriteSettingsForBook.mockResolvedValue({ fileWriteEnabled: true, fileRenameEnabled: true });
      fileWriteService.writeToFile.mockResolvedValue(failedWrite);

      const result = await service.updateMetadata(5, { title: 'Renamed Title', authors: ['A1'] }, user, { postSaveMode: 'sync' });

      expect(fileWriteService.cancelPendingWrite).toHaveBeenCalledWith(5);
      expect(fileRenameService.cancelPendingRename).toHaveBeenCalledWith(5);
      expect(fileWriteService.writeToFile).toHaveBeenCalledWith(5, 'sync', user.id, false, false, true);
      expect(fileRenameService.performRename).not.toHaveBeenCalled();
      expect(fileWriteService.scheduleWrite).not.toHaveBeenCalled();
      expect(fileRenameService.scheduleRename).not.toHaveBeenCalled();
      expect(result).toEqual({
        book: { id: 5, title: 'Renamed Title' },
        write: failedWrite,
        libraryAutoWriteEnabled: true,
      });
    });

    it('updateMetadata skips sync rename when file write throws', async () => {
      const { service, fileWriteService, fileRenameService } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5, title: 'Throwing Write' } as never);
      fileWriteService.findLibraryWriteSettingsForBook.mockResolvedValue({ fileWriteEnabled: true, fileRenameEnabled: true });
      fileWriteService.writeToFile.mockRejectedValue(new Error('ffmpeg exited'));

      const result = await service.updateMetadata(5, { title: 'Throwing Write' }, user, { postSaveMode: 'sync' });

      expect(fileWriteService.writeToFile).toHaveBeenCalledWith(5, 'sync', user.id, false, false, true);
      expect(fileRenameService.performRename).not.toHaveBeenCalled();
      expect(result).toEqual({
        book: { id: 5, title: 'Throwing Write' },
        write: {
          status: 'failed',
          fieldsWritten: [],
          durationMs: 0,
          reason: 'ffmpeg exited',
        },
        libraryAutoWriteEnabled: true,
      });
    });

    it('updateMetadata still runs sync rename when file write is skipped without failure', async () => {
      const { service, fileWriteService, fileRenameService } = makeService();
      const user = makeUser();
      const skippedWrite = {
        status: 'skipped',
        fieldsWritten: [],
        durationMs: 0,
        reason: 'format not supported',
      };
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5, title: 'Rename Only' } as never);
      fileWriteService.findLibraryWriteSettingsForBook.mockResolvedValue({ fileWriteEnabled: true, fileRenameEnabled: true });
      fileWriteService.writeToFile.mockResolvedValue(skippedWrite);
      fileRenameService.performRename.mockResolvedValue({ status: 'success', durationMs: 8, oldPath: '/old', newPath: '/new' });

      const result = await service.updateMetadata(5, { title: 'Rename Only' }, user, { postSaveMode: 'sync' });

      expect(fileWriteService.writeToFile).toHaveBeenCalledWith(5, 'sync', user.id, false, false, true);
      expect(fileRenameService.performRename).toHaveBeenCalledWith(5, user.id, false, true);
      expect(result).toEqual({
        book: { id: 5, title: 'Rename Only' },
        write: skippedWrite,
        libraryAutoWriteEnabled: true,
      });
    });

    it('updateMetadata reports a sync rename held back because another copy uses the folder', async () => {
      const { service, fileWriteService, fileRenameService } = makeService();
      const user = makeUser();
      const rename = { status: 'skipped', code: 'target_folder_has_copy', reason: 'another copy of this book', durationMs: 4 };
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);
      fileWriteService.findLibraryWriteSettingsForBook.mockResolvedValue({ fileWriteEnabled: false, fileRenameEnabled: true });
      fileRenameService.performRename.mockResolvedValue(rename);

      const result = await service.updateMetadata(5, { title: 'Dune' }, user, { postSaveMode: 'sync' });

      expect(fileRenameService.notifyRenameSkipped).toHaveBeenCalledWith(user.id, 5, 'another copy of this book');
      expect(result).toEqual({ book: { id: 5 }, write: null, libraryAutoWriteEnabled: false, rename });
    });

    it('updateMetadata rejects manual writes to locked fields', async () => {
      const { service, bookRepo, bookMetadataLockService } = makeService();
      const user = makeUser();
      const error = new ConflictException('Metadata fields are locked: title');
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      bookMetadataLockService.assertManualUpdateAllowed.mockRejectedValue(error);

      await expect(service.updateMetadata(5, { title: 'Locked Title' }, user)).rejects.toThrow(error);

      expect(bookRepo.withTransaction).not.toHaveBeenCalled();
    });

    it('updateMetadataAndLocks persists edited metadata and final locks in one transaction', async () => {
      const { service, bookRepo, bookMetadataLockService } = makeService();
      const user = makeUser();
      const tx = { id: 'tx-locks' };
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5, lockedFields: ['goodreadsId'] } as never);
      bookRepo.withTransaction.mockImplementation(async (callback: (value: unknown) => Promise<unknown>) => callback(tx));
      bookMetadataLockService.replaceLockedFields.mockResolvedValue(['goodreadsId']);

      const result = await service.updateMetadataAndLocks(
        5,
        {
          metadata: { goodreadsId: 'manual-goodreads-id' },
          lockedFields: ['goodreadsId'],
        },
        user,
      );

      expect(bookRepo.updateMetadataFields).toHaveBeenCalledWith(
        5,
        expect.objectContaining({
          goodreadsId: 'manual-goodreads-id',
          updatedAt: expect.any(Date),
        }),
        tx,
      );
      expect(bookMetadataLockService.replaceLockedFields).toHaveBeenCalledWith(5, ['goodreadsId'], tx);
      expect(result).toEqual({ book: { id: 5, lockedFields: ['goodreadsId'] }, write: null, libraryAutoWriteEnabled: false });
    });

    // Regression for issue #328: a field that is locked BOTH before and after the request must still be
    // written (the unlock -> edit -> re-lock flow). Uses the real lock service so a reintroduced guard fails.
    it('updateMetadataAndLocks writes a field that stays locked across the request', async () => {
      const lockRepo = {
        findLockedFields: vi.fn().mockResolvedValue(['title']),
        findLockedFieldsByBookIds: vi.fn().mockResolvedValue(new Map()),
        replaceLockedFields: vi.fn().mockResolvedValue(undefined),
      };
      const lockService = new BookMetadataLockService(lockRepo as never);
      const { service, bookRepo } = makeService({ bookMetadataLockService: lockService });
      const user = makeUser();
      const tx = { id: 'tx-328' };
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5, lockedFields: ['title'] } as never);
      bookRepo.withTransaction.mockImplementation(async (callback: (value: unknown) => Promise<unknown>) => callback(tx));

      const result = await service.updateMetadataAndLocks(5, { metadata: { title: 'New Title' }, lockedFields: ['title'] }, user);

      expect(bookRepo.updateMetadataFields).toHaveBeenCalledWith(5, expect.objectContaining({ title: 'New Title', updatedAt: expect.any(Date) }), tx);
      expect(lockRepo.replaceLockedFields).toHaveBeenCalledWith(5, ['title'], tx);
      expect(result.book).toEqual({ id: 5, lockedFields: ['title'] });
    });

    it('updateMetadataAndLocks can persist locks without scheduling metadata side effects', async () => {
      const { service, bookRepo, bookMetadataLockService, embedder, fileWriteService, fileRenameService, scoreService } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5, lockedFields: ['title'] } as never);
      bookMetadataLockService.replaceLockedFields.mockResolvedValue(['title']);

      await service.updateMetadataAndLocks(5, { metadata: {}, lockedFields: ['title'] }, user);

      expect(bookRepo.updateMetadataFields).not.toHaveBeenCalled();
      expect(bookMetadataLockService.replaceLockedFields).toHaveBeenCalledWith(5, ['title'], expect.anything());
      expect(embedder.embedBook).not.toHaveBeenCalled();
      expect(fileWriteService.scheduleWrite).not.toHaveBeenCalled();
      expect(fileWriteService.writeToFile).not.toHaveBeenCalled();
      expect(fileRenameService.scheduleRename).not.toHaveBeenCalled();
      expect(fileRenameService.performRename).not.toHaveBeenCalled();
      expect(scoreService.calculateAndSave).not.toHaveBeenCalled();
    });

    it('updateMetadata does not clear omitted scalar fields on transformed dto instances', async () => {
      const { service, bookRepo } = makeService();
      const user = makeUser();
      const dto = new UpdateBookMetadataDto();
      dto.publisher = 'Allowed Publisher';

      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);

      await service.updateMetadata(5, dto, user);

      expect(bookRepo.updateMetadataFields).toHaveBeenCalledWith(
        5,
        expect.objectContaining({
          publisher: 'Allowed Publisher',
          updatedAt: expect.any(Date),
        }),
        expect.anything(),
      );
      expect(bookRepo.updateMetadataFields).not.toHaveBeenCalledWith(
        5,
        expect.objectContaining({
          title: null,
        }),
        expect.anything(),
      );
    });

    it('updateMetadata applies single-field title patch without touching other fields', async () => {
      const { service, bookRepo } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);

      const dto = new UpdateBookMetadataDto();
      dto.title = 'Inline Edit Title';
      await service.updateMetadata(5, dto, user);

      expect(bookRepo.updateMetadataFields).toHaveBeenCalledWith(5, expect.objectContaining({ title: 'Inline Edit Title' }), expect.anything());
      expect(bookRepo.updateMetadataFields).not.toHaveBeenCalledWith(
        5,
        expect.objectContaining({ seriesName: expect.anything() }),
        expect.anything(),
      );
    });

    it('updateMetadata applies single-field seriesName and seriesIndex patch', async () => {
      const { service, bookRepo } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);

      const dto = new UpdateBookMetadataDto();
      dto.seriesName = 'Dune Saga';
      dto.seriesIndex = 2;
      await service.updateMetadata(5, dto, user);

      expect(bookRepo.updateMetadataFields).toHaveBeenCalledWith(
        5,
        expect.objectContaining({ seriesName: 'Dune Saga', seriesIndex: 2 }),
        expect.anything(),
      );
    });

    describe('updatedAt for list edits', () => {
      async function updateWith(patch: Record<string, unknown>) {
        const ctx = makeService();
        const tx = { id: 'tx-updated-at' };
        vi.spyOn(ctx.service, 'verifyBookAccess').mockResolvedValue(undefined);
        vi.spyOn(ctx.service, 'getDetail').mockResolvedValue({ id: 5 } as never);
        ctx.bookRepo.withTransaction.mockImplementation(async (callback: (value: unknown) => Promise<unknown>) => callback(tx));
        await ctx.service.updateMetadata(5, Object.assign(new UpdateBookMetadataDto(), patch), makeUser());
        return { ...ctx, tx };
      }

      it.each([
        ['genres', { genres: ['Fantasy'] }],
        ['tags', { tags: ['to-read'] }],
        ['authors', { authors: ['Frank Herbert'] }],
        ['narrators', { audioMetadata: { narrators: ['Scott Brick'] } }],
        ['genres, once cleared,', { genres: [] }],
      ])('moves updatedAt in the edit transaction when only %s change', async (_name, patch) => {
        const { bookRepo, tx } = await updateWith(patch);

        expect(bookRepo.updateMetadataFields).not.toHaveBeenCalled();
        expect(bookRepo.touchUpdatedAt).toHaveBeenCalledTimes(1);
        expect(bookRepo.touchUpdatedAt).toHaveBeenCalledWith([5], tx);
      });

      it('leaves the move to the scalar write when a plain field changes too', async () => {
        const { bookRepo } = await updateWith({ title: 'Dune', genres: ['Science Fiction'] });

        expect(bookRepo.updateMetadataFields).toHaveBeenCalledWith(5, expect.objectContaining({ updatedAt: expect.any(Date) }), expect.anything());
        expect(bookRepo.touchUpdatedAt).not.toHaveBeenCalled();
      });

      it('does not move updatedAt for edits that change no list', async () => {
        const { bookRepo } = await updateWith({ audioMetadata: { abridged: true } });

        expect(bookRepo.touchUpdatedAt).not.toHaveBeenCalled();
      });

      it('does not move updatedAt when only locks are saved', async () => {
        const { service, bookRepo, bookMetadataLockService } = makeService();
        vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
        vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);
        bookRepo.withTransaction.mockImplementation(async (callback: (value: unknown) => Promise<unknown>) => callback({}));
        bookMetadataLockService.replaceLockedFields.mockResolvedValue(['genres']);

        await service.updateMetadataAndLocks(5, { metadata: {}, lockedFields: ['genres'] }, makeUser());

        expect(bookRepo.touchUpdatedAt).not.toHaveBeenCalled();
      });

      it('locks the books row after every list and lock write', async () => {
        const { service, bookRepo, metadataService, narratorService, bookMetadataLockService } = makeService();
        vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
        vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);
        bookRepo.withTransaction.mockImplementation(async (callback: (value: unknown) => Promise<unknown>) => callback({}));
        bookMetadataLockService.replaceLockedFields.mockResolvedValue(['genres']);

        await service.updateMetadataAndLocks(
          5,
          {
            metadata: Object.assign(new UpdateBookMetadataDto(), { authors: ['A'], genres: ['G'], tags: ['T'], audioMetadata: { narrators: ['N'] } }),
            lockedFields: ['genres'],
          },
          makeUser(),
        );

        const touched = bookRepo.touchUpdatedAt.mock.invocationCallOrder[0]!;
        for (const written of [
          metadataService.replaceAuthors,
          metadataService.replaceGenres,
          metadataService.replaceTags,
          narratorService.replaceForBook,
          bookMetadataLockService.replaceLockedFields,
        ]) {
          expect(written.mock.invocationCallOrder[0]!).toBeLessThan(touched);
        }
      });
    });

    it('updateMetadata applies single-field language patch', async () => {
      const { service, bookRepo } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);

      const dto = new UpdateBookMetadataDto();
      dto.language = 'fr';
      await service.updateMetadata(5, dto, user);

      expect(bookRepo.updateMetadataFields).toHaveBeenCalledWith(5, expect.objectContaining({ language: 'fr' }), expect.anything());
    });

    it('updateMetadata clears rating to null', async () => {
      const { service, bookRepo, achievementEvents } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);

      await service.updateMetadata(5, { rating: null }, user);

      expect(bookRepo.bulkSetRating).toHaveBeenCalledWith([5], null, user.id, undefined);
      expect(achievementEvents.emit).toHaveBeenCalledWith(ACHIEVEMENT_EVENT_BOOK_RATING_CHANGED, {
        userId: user.id,
        bookIds: [5],
        rating: null,
      });
    });

    it('updateMetadata emits rating changed event when rating is updated', async () => {
      const { service, achievementEvents } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);

      await service.updateMetadata(5, { rating: 4 }, user);

      expect(achievementEvents.emit).toHaveBeenCalledWith(ACHIEVEMENT_EVENT_BOOK_RATING_CHANGED, {
        userId: user.id,
        bookIds: [5],
        rating: 4,
      });
    });

    it('updateMetadata emits hardcover edition changed event when hardcoverEditionId is set', async () => {
      const { service, achievementEvents } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);

      await service.updateMetadata(5, { hardcoverEditionId: '200' }, user);

      expect(achievementEvents.emit).toHaveBeenCalledWith(ACHIEVEMENT_EVENT_BOOK_HARDCOVER_EDITION_CHANGED, {
        userId: user.id,
        bookId: 5,
        hardcoverEditionId: '200',
      });
    });

    it('updateMetadata does not emit hardcover edition changed event when hardcoverEditionId is cleared', async () => {
      const { service, achievementEvents } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);

      await service.updateMetadata(5, { hardcoverEditionId: null }, user);

      expect(achievementEvents.emit).not.toHaveBeenCalledWith(ACHIEVEMENT_EVENT_BOOK_HARDCOVER_EDITION_CHANGED, expect.anything());
    });

    it('setHardcoverEditionIdIfEmpty delegates to the repository', async () => {
      const { service, bookRepo } = makeService();
      bookRepo.setHardcoverEditionIdIfEmpty.mockResolvedValue(true);

      await expect(service.setHardcoverEditionIdIfEmpty(5, '200')).resolves.toBe(true);
      expect(bookRepo.setHardcoverEditionIdIfEmpty).toHaveBeenCalledWith(5, '200');
    });

    it('updateMetadata replaces genres array only', async () => {
      const { service, metadataService } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);

      await service.updateMetadata(5, { genres: ['Fantasy', 'Adventure'] }, user);

      expect(metadataService.replaceGenres).toHaveBeenCalledWith(5, ['Fantasy', 'Adventure'], expect.anything());
      expect(metadataService.replaceAuthors).not.toHaveBeenCalled();
      expect(metadataService.replaceTags).not.toHaveBeenCalled();
    });

    it('updateMetadata replaces tags array only', async () => {
      const { service, metadataService } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);

      await service.updateMetadata(5, { tags: ['favorite', 'to-read'] }, user);

      expect(metadataService.replaceTags).toHaveBeenCalledWith(5, ['favorite', 'to-read'], expect.anything());
      expect(metadataService.replaceAuthors).not.toHaveBeenCalled();
      expect(metadataService.replaceGenres).not.toHaveBeenCalled();
    });

    it('updateMetadataLocks replaces lock state and returns updated detail', async () => {
      const { service, bookMetadataLockService, bookChanges } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      const detailSpy = vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5, lockedFields: ['title'] } as never);
      bookMetadataLockService.replaceLockedFields.mockResolvedValue(['title']);

      const result = await service.updateMetadataLocks(5, ['title', 'title'], user);

      expect(bookMetadataLockService.replaceLockedFields).toHaveBeenCalledWith(5, ['title', 'title']);
      expect(detailSpy).toHaveBeenCalledWith(5, user, { deferReadAloudSync: true });
      expect(result).toEqual({ id: 5, lockedFields: ['title'] });
      expect(bookChanges.notify).toHaveBeenCalledExactlyOnceWith({ bookIds: [5] });
    });

    it('bulkSetMetadataLock reports every book as one change', async () => {
      const { service, bookRepo, bookChanges } = makeService();
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([
        { id: 5, libraryId: 1 },
        { id: 6, libraryId: 1 },
      ]);

      await service.bulkSetMetadataLock([5, 6], true, makeUser());

      expect(bookChanges.notify).toHaveBeenCalledExactlyOnceWith({ bookIds: [5, 6] });
    });
  });

  describe('kobo and batch behavior', () => {
    it('returns not-eligible kobo state when user lacks kobo_sync permission', async () => {
      const { service } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);

      const result = await service.getKoboState(10, user);

      expect(result).toEqual({
        eligibleForKoboSync: false,
        syncCollections: [],
        readingState: null,
        snapshots: [],
      });
    });

    it('normalizes kobo provider payload and clamps progress', async () => {
      const { service, bookRepo } = makeService();
      const user = makeUser({ permissions: ['kobo_sync'] } as never);
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      bookRepo.findKoboReadingState.mockResolvedValue({
        currentBookmark: { ProgressPercent: 130 },
        statusInfo: { Status: 'Reading' },
        createdAtKobo: 'created',
        lastModifiedKobo: 'updated',
        priorityTimestamp: 'priority',
        updatedAt: new Date('2026-01-02T00:00:00.000Z'),
      });
      bookRepo.findKoboSnapshotStates.mockResolvedValue([
        {
          deviceId: 99,
          deviceName: 'Libra',
          snapshotId: 99,
          snapshotUpdatedAt: new Date('2026-01-03T00:00:00.000Z'),
          synced: true,
          pendingDelete: false,
          isNew: false,
          removedByDevice: false,
          fileHash: 'fhash',
          metadataHash: 'mhash',
        },
        {
          deviceId: 100,
          deviceName: 'Elipsa',
          snapshotId: 100,
          snapshotUpdatedAt: new Date('2026-01-04T00:00:00.000Z'),
          synced: false,
          pendingDelete: true,
          isNew: false,
          removedByDevice: false,
          fileHash: null,
          metadataHash: null,
        },
      ]);
      bookRepo.findKoboSyncCollectionNamesForBook.mockResolvedValue(['Favorites']);

      const result = await service.getKoboState(10, user);

      expect(result.eligibleForKoboSync).toBe(true);
      expect(result.readingState?.progressPercent).toBe(100);
      expect(result.readingState?.status).toBe('Reading');
      expect(result.snapshots).toEqual([
        expect.objectContaining({ deviceId: 99, deviceName: 'Libra', snapshotId: 99, synced: true, inSnapshot: true }),
        expect.objectContaining({ deviceId: 100, deviceName: 'Elipsa', snapshotId: 100, synced: false, pendingDelete: true, fileHash: null }),
      ]);
    });

    it('ignores source-level Kobo progress in book state summaries', async () => {
      const { service, bookRepo } = makeService();
      const user = makeUser({ permissions: ['kobo_sync'] } as never);
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      bookRepo.findKoboReadingState.mockResolvedValue({
        currentBookmark: { ContentSourceProgressPercent: 75 },
        statusInfo: { Status: 'Reading' },
        createdAtKobo: 'created',
        lastModifiedKobo: 'updated',
        priorityTimestamp: 'priority',
        updatedAt: new Date('2026-01-02T00:00:00.000Z'),
      });
      bookRepo.findKoboSnapshotStates.mockResolvedValue([]);
      bookRepo.findKoboSyncCollectionNamesForBook.mockResolvedValue(['Favorites']);

      const result = await service.getKoboState(10, user);

      expect(result.readingState?.progressPercent).toBeNull();
    });

    it('bulkReExtractCover reports progress for every processed book file, including unchanged covers', async () => {
      const { service, bookRepo, libraryService, metadataService } = makeService();
      const user = makeUser();
      const onProgress = vi.fn();

      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([
        { id: 1, libraryId: 7 },
        { id: 2, libraryId: 7 },
      ]);
      bookRepo.findCoverSourceFilesByBookIds.mockResolvedValue([
        {
          id: 10,
          bookId: 1,
          absolutePath: '/books/1.epub',
          format: 'epub',
          role: 'content',
          sizeBytes: 10,
          mediaOverlayAvailable: false,
          formatPriority: ['epub', 'm4b'],
        },
        {
          id: 20,
          bookId: 2,
          absolutePath: '/books/2.epub',
          format: 'epub',
          role: 'content',
          sizeBytes: 10,
          mediaOverlayAvailable: false,
          formatPriority: ['epub', 'm4b'],
        },
      ]);
      metadataService.refreshCoverForBook.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

      const result = await service.bulkReExtractCover([1, 2], user, onProgress);

      expect(result).toEqual({ processed: 2, updated: 1 });
      expect(libraryService.verifyAccessLevel).toHaveBeenCalledWith(expect.objectContaining({ id: user.id, isSuperuser: false }), 7, 'editor');
      expect(onProgress).toHaveBeenCalledTimes(2);
      expect(onProgress).toHaveBeenNthCalledWith(1, 1);
      expect(onProgress).toHaveBeenNthCalledWith(2, 2);
    });

    it('stops bulk cover extraction when progress callback throws', async () => {
      const { service, bookRepo, metadataService } = makeService();
      const user = makeUser();

      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([
        { id: 1, libraryId: 7 },
        { id: 2, libraryId: 7 },
      ]);
      bookRepo.findCoverSourceFilesByBookIds.mockResolvedValue([
        {
          id: 10,
          bookId: 1,
          absolutePath: '/books/1.epub',
          format: 'epub',
          role: 'content',
          sizeBytes: 10,
          mediaOverlayAvailable: false,
          formatPriority: ['epub', 'm4b'],
        },
        {
          id: 20,
          bookId: 2,
          absolutePath: '/books/2.epub',
          format: 'epub',
          role: 'content',
          sizeBytes: 10,
          mediaOverlayAvailable: false,
          formatPriority: ['epub', 'm4b'],
        },
      ]);
      metadataService.refreshCoverForBook.mockResolvedValue(true);

      const onProgress = vi
        .fn()
        .mockImplementationOnce(() => {
          throw new Error('stream closed');
        })
        .mockImplementation(() => undefined);

      const result = await service.bulkReExtractCover([1, 2], user, onProgress);

      expect(result).toEqual({ processed: 1, updated: 1 });
      expect(metadataService.refreshCoverForBook).toHaveBeenCalledTimes(1);
    });

    it('bulkReExtractCover re-extracts both slots of a book with both media, and one slot when a medium is named', async () => {
      const { service, bookRepo, metadataService } = makeService();
      const user = makeUser();
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 1, libraryId: 7 }]);
      bookRepo.findCoverSourceFilesByBookIds.mockResolvedValue([
        {
          id: 10,
          bookId: 1,
          absolutePath: '/books/1.epub',
          format: 'epub',
          role: 'content',
          sizeBytes: 10,
          mediaOverlayAvailable: false,
          formatPriority: ['epub', 'm4b'],
        },
        {
          id: 11,
          bookId: 1,
          absolutePath: '/books/1.m4b',
          format: 'm4b',
          role: 'content',
          sizeBytes: 10,
          mediaOverlayAvailable: false,
          formatPriority: ['epub', 'm4b'],
        },
      ]);
      metadataService.refreshCoverForBook.mockResolvedValue(true);

      await expect(service.bulkReExtractCover([1], user)).resolves.toEqual({ processed: 1, updated: 1 });
      expect(metadataService.refreshCoverForBook).toHaveBeenNthCalledWith(1, 1, '/books/1.epub', 'epub', 'ebook');
      expect(metadataService.refreshCoverForBook).toHaveBeenNthCalledWith(2, 1, '/books/1.m4b', 'm4b', 'audio');

      metadataService.refreshCoverForBook.mockClear();
      await service.bulkReExtractCover([1], user, undefined, { medium: 'audio' });
      expect(metadataService.refreshCoverForBook).toHaveBeenCalledOnce();
      expect(metadataService.refreshCoverForBook).toHaveBeenCalledWith(1, '/books/1.m4b', 'm4b', 'audio');
    });

    it('bulkReExtractCover leaves a locked audio slot alone while refreshing the book cover', async () => {
      const { service, bookRepo, bookMetadataLockService, metadataService } = makeService();
      const user = makeUser();
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 1, libraryId: 7 }]);
      bookRepo.findCoverSourceFilesByBookIds.mockResolvedValue([
        {
          id: 10,
          bookId: 1,
          absolutePath: '/books/1.epub',
          format: 'epub',
          role: 'content',
          sizeBytes: 10,
          mediaOverlayAvailable: false,
          formatPriority: ['epub', 'm4b'],
        },
        {
          id: 11,
          bookId: 1,
          absolutePath: '/books/1.m4b',
          format: 'm4b',
          role: 'content',
          sizeBytes: 10,
          mediaOverlayAvailable: false,
          formatPriority: ['epub', 'm4b'],
        },
      ]);
      bookMetadataLockService.getBookIdsWithLockedField.mockResolvedValue(new Set([1]));
      metadataService.refreshCoverForBook.mockResolvedValue(true);

      await expect(service.bulkReExtractCover([1], user)).resolves.toEqual({ processed: 1, updated: 1 });
      expect(bookMetadataLockService.getBookIdsWithLockedField).toHaveBeenCalledWith([1], 'audioCover');
      expect(metadataService.refreshCoverForBook).toHaveBeenCalledOnce();
      expect(metadataService.refreshCoverForBook).toHaveBeenCalledWith(1, '/books/1.epub', 'epub', 'ebook');
    });

    it('bulkReExtractCover skips locked cover mutations', async () => {
      const { service, bookRepo, bookMetadataLockService, metadataService } = makeService();
      const user = makeUser();
      const onProgress = vi.fn();

      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 1, libraryId: 7 }]);
      bookRepo.findCoverSourceFilesByBookIds.mockResolvedValue([
        {
          id: 10,
          bookId: 1,
          absolutePath: '/books/1.epub',
          format: 'epub',
          role: 'content',
          sizeBytes: 10,
          mediaOverlayAvailable: false,
          formatPriority: ['epub', 'm4b'],
        },
      ]);
      bookMetadataLockService.getCoverLockedBookIds.mockResolvedValue(new Set([1]));

      await expect(service.bulkReExtractCover([1], user, onProgress)).resolves.toEqual({ processed: 0, updated: 0 });

      expect(bookMetadataLockService.getCoverLockedBookIds).toHaveBeenCalledWith([1]);
      expect(metadataService.refreshCoverForBook).not.toHaveBeenCalled();
      expect(onProgress).not.toHaveBeenCalled();
    });

    it('reExtractCover answers 409 for a locked slot rather than an empty count', async () => {
      const { service, bookRepo, bookMetadataLockService, metadataService } = makeService();
      const user = makeUser();
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 1, libraryId: 7 }]);
      bookRepo.findCoverSourceFilesByBookIds.mockResolvedValue([
        {
          id: 10,
          bookId: 1,
          absolutePath: '/books/1.epub',
          format: 'epub',
          role: 'content',
          sizeBytes: 10,
          mediaOverlayAvailable: false,
          formatPriority: ['epub', 'm4b'],
        },
      ]);
      bookMetadataLockService.getCoverLockedBookIds.mockResolvedValue(new Set([1]));
      bookMetadataLockService.assertFieldsUnlocked.mockRejectedValue(new ConflictException('Metadata fields are locked: cover'));

      await expect(service.reExtractCover(1, user, 'ebook')).rejects.toThrow(ConflictException);

      expect(bookMetadataLockService.assertFieldsUnlocked).toHaveBeenCalledWith(1, ['cover']);
      expect(metadataService.refreshCoverForBook).not.toHaveBeenCalled();
    });

    it('reExtractCover returns the count when nothing it would write is locked', async () => {
      const { service, bookRepo, bookMetadataLockService, metadataService } = makeService();
      const user = makeUser();
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 1, libraryId: 7 }]);
      bookRepo.findCoverSourceFilesByBookIds.mockResolvedValue([
        {
          id: 10,
          bookId: 1,
          absolutePath: '/books/1.epub',
          format: 'epub',
          role: 'content',
          sizeBytes: 10,
          mediaOverlayAvailable: false,
          formatPriority: ['epub', 'm4b'],
        },
      ]);
      metadataService.refreshCoverForBook.mockResolvedValue(false);

      await expect(service.reExtractCover(1, user)).resolves.toEqual({ processed: 1, updated: 0 });

      expect(bookMetadataLockService.assertFieldsUnlocked).not.toHaveBeenCalled();
    });

    describe('bulk run items', () => {
      it('refreshMetadataBulkItem refreshes one book live or from the cache as asked', async () => {
        const { service, bookRepo, libraryService } = makeService();
        const user = makeUser();
        bookRepo.findLibraryIdByBookId.mockResolvedValue(7);
        const refreshSpy = vi.spyOn(service, 'refreshMetadata').mockResolvedValue({ id: 1 } as never);

        await expect(service.refreshMetadataBulkItem(1, user)).resolves.toEqual({ status: 'success', detail: { id: 1 } });
        await service.refreshMetadataBulkItem(1, user, { ignoreCache: true });

        expect(libraryService.verifyAccessLevel).toHaveBeenCalledWith(user, 7, 'editor');
        expect(refreshSpy).toHaveBeenNthCalledWith(1, 1, false, user, { cacheDirective: { policy: 'default', allowFallback: true } });
        expect(refreshSpy).toHaveBeenNthCalledWith(2, 1, false, user, { cacheDirective: { policy: 'refresh', allowFallback: true } });
      });

      it('refreshMetadataBulkItem turns a provider failure into a failed item instead of a throw', async () => {
        const { service, bookRepo } = makeService();
        bookRepo.findLibraryIdByBookId.mockResolvedValue(7);
        vi.spyOn(service, 'refreshMetadata').mockRejectedValue(new Error('provider timeout'));

        await expect(service.refreshMetadataBulkItem(1, makeUser())).resolves.toEqual({ status: 'failed', error: 'provider timeout' });
      });

      it('passes over a book deleted or out of reach since the run was queued', async () => {
        const { service, bookRepo, libraryService } = makeService();
        const user = makeUser();
        const refreshSpy = vi.spyOn(service, 'refreshMetadata');
        bookRepo.findLibraryIdByBookId.mockResolvedValueOnce(null).mockResolvedValueOnce(7);
        libraryService.verifyAccessLevel.mockRejectedValueOnce(new ForbiddenException('Editor access required'));

        await expect(service.refreshMetadataBulkItem(1, user)).resolves.toEqual({ status: 'skipped', code: 'not-found' });
        await expect(service.refreshMetadataBulkItem(2, user)).resolves.toEqual({ status: 'skipped', code: 'no-access' });

        expect(refreshSpy).not.toHaveBeenCalled();
      });

      it('passes over a book deleted between the access check and the refresh', async () => {
        const { service, bookRepo } = makeService();
        bookRepo.findLibraryIdByBookId.mockResolvedValue(7);
        vi.spyOn(service, 'refreshMetadata').mockRejectedValue(new NotFoundException('Book 1 not found'));

        await expect(service.refreshMetadataBulkItem(1, makeUser())).resolves.toEqual({ status: 'skipped', code: 'not-found' });
      });

      it('reExtractCoverBulkItem reads only that book and reports attempted, locked and sourceless books', async () => {
        const { service, bookRepo, bookMetadataLockService, metadataService } = makeService();
        const user = makeUser();
        bookRepo.findLibraryIdByBookId.mockResolvedValue(7);
        bookRepo.findCoverSourceFilesByBookIds.mockImplementation((ids: number[]) =>
          Promise.resolve(
            ids
              .filter((id) => id !== 3)
              .map((id) => ({
                id: id * 10,
                bookId: id,
                absolutePath: `/books/${id}.epub`,
                format: 'epub',
                role: 'content',
                sizeBytes: 10,
                mediaOverlayAvailable: false,
                formatPriority: ['epub', 'm4b'],
              })),
          ),
        );
        bookMetadataLockService.getCoverLockedBookIds.mockImplementation((ids: number[]) => Promise.resolve(new Set(ids.filter((id) => id === 2))));
        metadataService.refreshCoverForBook.mockResolvedValue(true);

        await expect(service.reExtractCoverBulkItem(1, user)).resolves.toEqual({ status: 'attempted', updated: true });
        await expect(service.reExtractCoverBulkItem(2, user)).resolves.toEqual({ status: 'locked' });
        await expect(service.reExtractCoverBulkItem(3, user)).resolves.toEqual({ status: 'no-source' });

        expect(bookRepo.findCoverSourceFilesByBookIds.mock.calls).toEqual([[[1]], [[2]], [[3]]]);
        expect(metadataService.refreshCoverForBook).toHaveBeenCalledOnce();
        expect(metadataService.refreshCoverForBook).toHaveBeenCalledWith(1, '/books/1.epub', 'epub', 'ebook');
      });

      it('reExtractCoverBulkItem passes over a book the actor can no longer edit', async () => {
        const { service, bookRepo, libraryService } = makeService();
        bookRepo.findLibraryIdByBookId.mockResolvedValue(7);
        libraryService.verifyAccessLevel.mockRejectedValue(new ForbiddenException('Editor access required'));

        await expect(service.reExtractCoverBulkItem(1, makeUser())).resolves.toEqual({ status: 'skipped', code: 'no-access' });

        expect(bookRepo.findCoverSourceFilesByBookIds).not.toHaveBeenCalled();
      });

      it('findReadAlongBookIds reads the selection in bounded chunks', async () => {
        const { service, fileWriteService } = makeService();
        const ids = Array.from({ length: 2500 }, (_, index) => index + 1);
        fileWriteService.findBookIdsWithReadAlongFiles.mockImplementation((chunk: number[]) =>
          Promise.resolve(chunk.filter((id) => id % 1000 === 0)),
        );

        await expect(service.findReadAlongBookIds(ids)).resolves.toEqual(new Set([1000, 2000]));

        expect(fileWriteService.findBookIdsWithReadAlongFiles.mock.calls.map(([chunk]) => (chunk as number[]).length)).toEqual([1000, 1000, 500]);
      });
    });

    it('removes only writable files when a deletion spans libraries', async () => {
      const { service, bookRepo } = makeService();
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([
        { id: 3, libraryId: 7 },
        { id: 4, libraryId: 9 },
      ]);
      bookRepo.findDeletionAuditBooksByIds.mockResolvedValue([]);
      bookRepo.findDeletionFiles.mockResolvedValue([
        { libraryId: 7, readOnly: true, absolutePath: '/path/to/library/protected.epub' },
        { libraryId: 9, readOnly: false, absolutePath: '/path/to/library/writable.epub' },
      ]);

      await service.deleteBooks([3, 4], makeUser());
      expect(mockRm).not.toHaveBeenCalledWith('/path/to/library/protected.epub', expect.anything());
      expect(mockRm).toHaveBeenCalledWith('/path/to/library/writable.epub', { force: true });
      expect(bookRepo.deleteByIdsAndInvalidateScanState).toHaveBeenCalledWith([3, 4]);
    });

    it('removes every content file before deleting records, then cleans up covers', async () => {
      const { service, bookRepo, libraryService } = makeService();
      const user = makeUser();

      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([
        { id: 3, libraryId: 7 },
        { id: 4, libraryId: 9 },
      ]);
      bookRepo.findDeletionFiles.mockResolvedValue([
        { bookId: 3, absolutePath: '/tmp/library/book3.epub', format: 'epub' },
        { bookId: 4, absolutePath: '/tmp/library/book4.pdf', format: 'pdf' },
      ]);
      bookRepo.findDeletionAuditBooksByIds.mockResolvedValue([
        { id: 3, title: 'Dune' },
        { id: 4, title: null },
      ]);
      bookRepo.deleteByIdsAndInvalidateScanState.mockResolvedValue(undefined);
      mockRm.mockImplementation((_path, options) => {
        if (options?.recursive) {
          expect(bookRepo.deleteByIdsAndInvalidateScanState).toHaveBeenCalledTimes(1);
        } else {
          expect(bookRepo.deleteByIdsAndInvalidateScanState).not.toHaveBeenCalled();
        }
        return Promise.resolve();
      });
      bookRepo.deleteByIdsAndInvalidateScanState.mockImplementation(() => {
        expect(mockRm).toHaveBeenCalledTimes(2);
        return Promise.resolve();
      });

      const result = await service.deleteBooks([3, 4], user);

      expect(libraryService.verifyAccessLevel).toHaveBeenCalledTimes(2);
      expect(libraryService.verifyAccessLevel).toHaveBeenCalledWith(user, 7, 'editor');
      expect(libraryService.verifyAccessLevel).toHaveBeenCalledWith(user, 9, 'editor');
      expect(bookRepo.deleteByIdsAndInvalidateScanState).toHaveBeenCalledWith([3, 4]);
      expect(mockRm).toHaveBeenCalledWith('/tmp/books/covers/3', { recursive: true, force: true });
      expect(mockRm).toHaveBeenCalledWith('/tmp/books/covers/4', { recursive: true, force: true });
      expect(mockRm).toHaveBeenCalledWith('/tmp/library/book3.epub', { force: true });
      expect(mockRm).toHaveBeenCalledWith('/tmp/library/book4.pdf', { force: true });
      expect(result).toEqual({
        total: 2,
        books: [
          { id: 3, title: 'Dune' },
          { id: 4, title: null },
        ],
        omitted: 0,
      });
    });

    it.each(['EACCES', 'EPERM', 'EROFS'])('keeps records and covers and returns an actionable error when removal fails with %s', async (code) => {
      const { service, bookRepo, selfWriteRegistry } = makeService();
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 3, libraryId: 7 }]);
      bookRepo.findDeletionAuditBooksByIds.mockResolvedValue([{ id: 3, title: 'Dune' }]);
      bookRepo.findDeletionFiles.mockResolvedValue([{ bookId: 3, absolutePath: '/path/to/library/book.epub', format: 'epub' }]);
      let suppressedDuringRemoval = false;
      mockRm.mockImplementation(() => {
        suppressedDuringRemoval = selfWriteRegistry.isSuppressed('/path/to/library/book.epub');
        return Promise.reject(Object.assign(new Error(`denied /path/to/library/book.epub: ${code}`), { code }));
      });

      const error = await service.deleteBooks([3], makeUser()).catch((err: unknown) => err);

      expect(error).toBeInstanceOf(InternalServerErrorException);
      const response = (error as InternalServerErrorException).getResponse();
      expect(response).toMatchObject({ statusCode: 500, message: expect.stringContaining('library permissions or read-only mounts') });
      expect(JSON.stringify(response)).not.toContain('/path/to/library');
      expect(bookRepo.deleteByIdsAndInvalidateScanState).not.toHaveBeenCalled();
      expect(mockRm).toHaveBeenCalledTimes(1);
      expect(mockRm).toHaveBeenCalledWith('/path/to/library/book.epub', { force: true });
      expect(suppressedDuringRemoval).toBe(true);
      expect(selfWriteRegistry.isSuppressed('/path/to/library/book.epub')).toBe(false);
    });

    it.each([
      { delayedStep: 'filesystem', fails: false },
      { delayedStep: 'database', fails: false },
      { delayedStep: 'filesystem', fails: true },
      { delayedStep: 'database', fails: true },
    ])('defers watcher reconciliation during a delayed $delayedStep step (fails=$fails)', async ({ delayedStep, fails }) => {
      vi.useFakeTimers();
      const { service, bookRepo, selfWriteRegistry } = makeService();
      const paths = ['/path/to/library/first.epub', '/path/to/library/second.epub'];
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([
        { id: 3, libraryId: 7 },
        { id: 4, libraryId: 7 },
      ]);
      bookRepo.findDeletionAuditBooksByIds.mockResolvedValue([]);
      bookRepo.findDeletionFiles.mockResolvedValue(paths.map((absolutePath, i) => ({ bookId: i + 3, absolutePath })));
      let recordsExist = true;
      const processor = {
        handleUnlink: vi.fn(() => Promise.resolve(recordsExist ? { type: 'book-missing', libraryId: 7, bookIds: [3] } : { type: 'noop' })),
        handleUnlinkDir: vi.fn().mockResolvedValue({ type: 'noop' }),
      };
      const scanner = {
        ownsPath: vi.fn().mockResolvedValue(true),
        bufferBookMissingEvent: vi.fn(),
        bufferBooksUnavailableNotification: vi.fn(),
      };
      const watcher = new FileWatcherService({} as never, processor as never, {} as never, scanner as never, selfWriteRegistry);
      (watcher as any).subscriptions.set(7, []);
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      let markStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        markStarted = resolve;
      });
      const delay = async () => {
        markStarted();
        await pending;
        if (fails) throw new Error('delayed failure');
      };
      mockRm.mockImplementation(async (path, options) => {
        if (options?.recursive) return;
        if (path === paths[0]) (watcher as any).schedule('delete', path, 7);
        if (path === paths[1] && delayedStep === 'filesystem') await delay();
      });
      bookRepo.deleteByIdsAndInvalidateScanState.mockImplementation(async () => {
        if (delayedStep === 'database') await delay();
        recordsExist = false;
      });
      const deletion = service.deleteBooks([3, 4], makeUser()).catch((error: unknown) => error);
      try {
        await started;
        await vi.advanceTimersByTimeAsync(WATCHER_DEBOUNCE_MS * 2);
        expect(paths.every((path) => selfWriteRegistry.isSuppressed(path))).toBe(true);
        expect(selfWriteRegistry.isSuppressed('/path/to/library/unrelated.epub')).toBe(false);
        expect(processor.handleUnlink).not.toHaveBeenCalled();
        expect(scanner.bufferBooksUnavailableNotification).not.toHaveBeenCalled();

        release();
        const result = await deletion;
        if (fails) {
          expect(result).toBeInstanceOf(Error);
          expect(mockRm.mock.calls.every(([, options]) => !options?.recursive)).toBe(true);
          if (delayedStep === 'filesystem') expect(bookRepo.deleteByIdsAndInvalidateScanState).not.toHaveBeenCalled();
        } else {
          expect(result).toMatchObject({ total: 2 });
        }
        expect(paths.every((path) => !selfWriteRegistry.isSuppressed(path))).toBe(true);

        await vi.advanceTimersByTimeAsync(WATCHER_DEBOUNCE_MS);
        expect(processor.handleUnlink).toHaveBeenCalledExactlyOnceWith(paths[0], 7, undefined);
        if (fails) {
          expect(scanner.bufferBookMissingEvent).toHaveBeenCalledExactlyOnceWith(7, [3]);
          expect(scanner.bufferBooksUnavailableNotification).toHaveBeenCalledExactlyOnceWith(7, [3]);
        } else {
          expect(scanner.bufferBookMissingEvent).not.toHaveBeenCalled();
          expect(scanner.bufferBooksUnavailableNotification).not.toHaveBeenCalled();
        }
      } finally {
        release();
        await deletion;
        await watcher.onModuleDestroy();
        vi.useRealTimers();
      }
    });

    it('waits for all in-flight file removals before reporting a failure', async () => {
      const { service, bookRepo, selfWriteRegistry } = makeService();
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 3, libraryId: 7 }]);
      bookRepo.findDeletionAuditBooksByIds.mockResolvedValue([]);
      bookRepo.findDeletionFiles.mockResolvedValue([
        { bookId: 3, absolutePath: '/path/to/library/blocked.epub' },
        { bookId: 3, absolutePath: '/path/to/library/slow.pdf' },
      ]);
      let finishRemoval!: () => void;
      const slowRemoval = new Promise<void>((resolve) => {
        finishRemoval = resolve;
      });
      let startedRemoval!: () => void;
      const started = new Promise<void>((resolve) => {
        startedRemoval = resolve;
      });
      mockRm.mockImplementation(async (path) => {
        if (path === '/path/to/library/blocked.epub') throw new Error('denied');
        startedRemoval();
        await slowRemoval;
      });
      let settled = false;
      const deletion = service.deleteBooks([3], makeUser()).catch((err: unknown) => {
        settled = true;
        return err;
      });
      await started;
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(settled).toBe(false);
      expect(selfWriteRegistry.isSuppressed('/path/to/library/blocked.epub')).toBe(true);
      expect(selfWriteRegistry.isSuppressed('/path/to/library/slow.pdf')).toBe(true);
      expect(bookRepo.deleteByIdsAndInvalidateScanState).not.toHaveBeenCalled();
      finishRemoval();
      expect(await deletion).toBeInstanceOf(InternalServerErrorException);
      expect(mockRm).toHaveBeenCalledTimes(2);
      expect(bookRepo.deleteByIdsAndInvalidateScanState).not.toHaveBeenCalled();
      expect(selfWriteRegistry.isSuppressed('/path/to/library/blocked.epub')).toBe(false);
      expect(selfWriteRegistry.isSuppressed('/path/to/library/slow.pdf')).toBe(false);
    });

    it('bounds concurrent file and cover removals for large batches', async () => {
      const { service, bookRepo } = makeService();
      const ids = Array.from({ length: 40 }, (_, i) => i + 1);
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue(ids.map((id) => ({ id, libraryId: 7 })));
      bookRepo.findDeletionAuditBooksByIds.mockResolvedValue([]);
      bookRepo.findDeletionFiles.mockResolvedValue(ids.map((bookId) => ({ bookId, absolutePath: `/path/to/library/${bookId}.epub` })));
      let active = 0;
      let peak = 0;
      mockRm.mockImplementation(async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise<void>((resolve) => setImmediate(resolve));
        active -= 1;
      });
      await service.deleteBooks(ids, makeUser());
      expect(peak).toBeGreaterThan(1);
      expect(peak).toBeLessThanOrEqual(8);
      expect(active).toBe(0);
      expect(mockRm).toHaveBeenCalledTimes(80);
    });

    it.each(['filesystem', 'database'])('can retry after partial removal and a %s failure, including files already absent', async (failure) => {
      const fs = await vi.importActual<typeof import('fs/promises')>('fs/promises');
      const root = await fs.mkdtemp(join(tmpdir(), 'book-deletion-'));
      try {
        const { service, bookRepo } = makeService({ appDataPath: root });
        const first = join(root, 'first.epub');
        const second = join(root, 'second.pdf');
        const cover = join(root, 'covers', '3', 'cover.jpg');
        await fs.writeFile(first, 'epub');
        await fs.writeFile(second, 'pdf');
        await fs.mkdir(join(root, 'covers', '3'), { recursive: true });
        await fs.writeFile(cover, 'cover');
        bookRepo.findLibraryIdsByBookIds.mockResolvedValue([
          { id: 3, libraryId: 7 },
          { id: 4, libraryId: 7 },
        ]);
        bookRepo.findDeletionAuditBooksByIds.mockResolvedValue([
          { id: 3, title: 'First' },
          { id: 4, title: 'Second' },
        ]);
        bookRepo.findDeletionFiles.mockResolvedValue([
          { bookId: 3, absolutePath: first },
          { bookId: 4, absolutePath: second },
        ]);
        let fail = true;
        mockRm.mockImplementation(async (path, options) => {
          if (fail && failure === 'filesystem' && path === second) throw Object.assign(new Error('denied'), { code: 'EACCES' });
          await fs.rm(path, options);
        });
        if (failure === 'database') bookRepo.deleteByIdsAndInvalidateScanState.mockRejectedValueOnce(new Error('db down'));

        await expect(service.deleteBooks([3, 4], makeUser())).rejects.toThrow();
        await expect(fs.stat(first)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await fs.readFile(cover, 'utf8')).toBe('cover');
        if (failure === 'filesystem') {
          expect(await fs.readFile(second, 'utf8')).toBe('pdf');
          expect(bookRepo.deleteByIdsAndInvalidateScanState).not.toHaveBeenCalled();
        }

        fail = false;
        await expect(service.deleteBooks([3, 4], makeUser())).resolves.toMatchObject({ total: 2 });
        await expect(fs.stat(second)).rejects.toMatchObject({ code: 'ENOENT' });
        await expect(fs.stat(cover)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(bookRepo.deleteByIdsAndInvalidateScanState).toHaveBeenCalledWith([3, 4]);
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    });

    it('treats cover cleanup as best effort only after a successful database commit', async () => {
      const { service, bookRepo } = makeService({ appDataPath: '/path/to/data' });
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 3, libraryId: 7 }]);
      bookRepo.findDeletionAuditBooksByIds.mockResolvedValue([{ id: 3, title: 'Dune' }]);
      bookRepo.findDeletionFiles.mockResolvedValue([{ bookId: 3, absolutePath: '/path/to/library/book.epub' }]);
      mockRm.mockImplementation((_path, options) => {
        if (options?.recursive) {
          expect(bookRepo.deleteByIdsAndInvalidateScanState).toHaveBeenCalledWith([3]);
          throw new Error('cover cleanup denied');
        }
        return Promise.resolve();
      });
      await expect(service.deleteBooks([3], makeUser())).resolves.toEqual({ total: 1, books: [{ id: 3, title: 'Dune' }], omitted: 0 });
      expect(mockRm).toHaveBeenCalledWith('/path/to/data/covers/3', { recursive: true, force: true });
    });

    it('does not mutate any files or records when one selected library grants viewer access only', async () => {
      const { service, bookRepo, libraryService } = makeService();
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([
        { id: 3, libraryId: 7 },
        { id: 4, libraryId: 9 },
      ]);
      libraryService.verifyAccessLevel.mockImplementation((_user: RequestUser, libraryId: number) =>
        libraryId === 9 ? Promise.reject(new ForbiddenException()) : Promise.resolve(),
      );
      await expect(service.deleteBooks([3, 4], makeUser())).rejects.toBeInstanceOf(ForbiddenException);
      expect(bookRepo.findDeletionFiles).not.toHaveBeenCalled();
      expect(bookRepo.deleteByIdsAndInvalidateScanState).not.toHaveBeenCalled();
      expect(mockRm).not.toHaveBeenCalled();
    });

    it('does not mutate an existing book when another selected book is missing', async () => {
      const { service, bookRepo } = makeService();
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 3, libraryId: 7 }]);
      await expect(service.deleteBooks([3, 4], makeUser())).rejects.toBeInstanceOf(NotFoundException);
      expect(bookRepo.findDeletionFiles).not.toHaveBeenCalled();
      expect(bookRepo.deleteByIdsAndInvalidateScanState).not.toHaveBeenCalled();
      expect(mockRm).not.toHaveBeenCalled();
    });

    it('deduplicates book ids and shared file paths', async () => {
      const { service, bookRepo } = makeService();
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 3, libraryId: 7 }]);
      bookRepo.findDeletionAuditBooksByIds.mockResolvedValue([{ id: 3, title: 'Dune' }]);
      bookRepo.findDeletionFiles.mockResolvedValue([
        { bookId: 3, absolutePath: '/path/to/library/book.epub' },
        { bookId: 3, absolutePath: '/path/to/library/book.epub' },
      ]);
      await expect(service.deleteBooks([3, 3], makeUser())).resolves.toMatchObject({ total: 1 });
      expect(bookRepo.findDeletionFiles).toHaveBeenCalledWith([3]);
      expect(bookRepo.deleteByIdsAndInvalidateScanState).toHaveBeenCalledWith([3]);
      expect(mockRm).toHaveBeenCalledTimes(2);
    });

    it('returns an empty deletion without filesystem or database work', async () => {
      const { service, bookRepo } = makeService();
      await expect(service.deleteBooks([], makeUser())).resolves.toEqual({ total: 0, books: [], omitted: 0 });
      expect(bookRepo.findLibraryIdsByBookIds).not.toHaveBeenCalled();
      expect(bookRepo.deleteByIdsAndInvalidateScanState).not.toHaveBeenCalled();
      expect(mockRm).not.toHaveBeenCalled();
    });

    it('caps deletion audit book details while preserving the deletion count', async () => {
      const { service, bookRepo } = makeService();
      const user = makeUser();
      const bookIds = Array.from({ length: 30 }, (_, index) => index + 1);

      bookRepo.findLibraryIdsByBookIds.mockResolvedValue(bookIds.map((id) => ({ id, libraryId: 7 })));
      bookRepo.findDeletionAuditBooksByIds.mockImplementation((ids: number[]) =>
        Promise.resolve([...ids].reverse().map((id) => ({ id, title: `Book ${id}` }))),
      );
      bookRepo.findDeletionFiles.mockResolvedValue([]);
      bookRepo.deleteByIdsAndInvalidateScanState.mockResolvedValue(undefined);

      const result = await service.deleteBooks(bookIds, user);

      expect(bookRepo.findDeletionAuditBooksByIds).toHaveBeenCalledWith(bookIds.slice(0, 25));
      expect(result.total).toBe(30);
      expect(result.books).toHaveLength(25);
      expect(result.books[0]).toEqual({ id: 1, title: 'Book 1' });
      expect(result.books[24]).toEqual({ id: 25, title: 'Book 25' });
      expect(result.omitted).toBe(5);
    });

    it('deletes books through the scan-state-aware repository transaction', async () => {
      const { service, bookRepo, readingEvents } = makeService();
      const user = makeUser();

      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 3, libraryId: 7 }]);
      bookRepo.findDeletionAuditBooksByIds.mockResolvedValue([{ id: 3, title: 'Dune' }]);
      bookRepo.findDeletionFiles.mockResolvedValue([]);
      bookRepo.deleteByIdsAndInvalidateScanState.mockResolvedValue(undefined);

      const notify = vi.spyOn(readingEvents, 'notifyChanged');
      bookRepo.deleteByIdsAndInvalidateScanState.mockImplementation(() => {
        expect(notify).not.toHaveBeenCalled();
        return Promise.resolve();
      });
      await service.deleteBooks([3], user);
      expect(notify).toHaveBeenCalledExactlyOnceWith(null);

      expect(bookRepo.deleteByIdsAndInvalidateScanState).toHaveBeenCalledWith([3]);
    });

    it('does not commit book deletion when scan state invalidation fails', async () => {
      const { service, bookRepo, readingEvents } = makeService();
      const user = makeUser();
      const warnSpy = vi.spyOn((service as unknown as { logger: { warn: (message: string) => void } }).logger, 'warn').mockImplementation();

      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 3, libraryId: 7 }]);
      bookRepo.findDeletionAuditBooksByIds.mockResolvedValue([{ id: 3, title: 'Dune' }]);
      bookRepo.findDeletionFiles.mockResolvedValue([]);
      bookRepo.deleteByIdsAndInvalidateScanState.mockRejectedValue(new Error('db down'));

      const notify = vi.spyOn(readingEvents, 'notifyChanged');
      await expect(service.deleteBooks([3], user)).rejects.toThrow('db down');
      expect(notify).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalled();
      expect(mockRm).not.toHaveBeenCalled();
    });

    describe('deleteMissingBookRecords', () => {
      it('deletes only records and the cover cache, never library files', async () => {
        const { service, bookRepo, readingEvents } = makeService({ appDataPath: '/path/to/data' });
        bookRepo.findLibraryIdsByBookIds.mockResolvedValue([
          { id: 3, libraryId: 7 },
          { id: 4, libraryId: 7 },
        ]);
        bookRepo.findDeletionAuditBooksByIds.mockResolvedValue([
          { id: 4, title: 'The Salt Road' },
          { id: 3, title: 'Dune' },
        ]);
        bookRepo.deleteByIdsAndInvalidateScanState.mockResolvedValue([3, 4]);
        mockRm.mockResolvedValue(undefined);
        const notify = vi.spyOn(readingEvents, 'notifyChanged');

        const result = await service.deleteMissingBookRecords([4, 3, 4], makeUser());

        expect(bookRepo.deleteByIdsAndInvalidateScanState).toHaveBeenCalledWith([4, 3], { onlyMissing: true });
        expect(bookRepo.findDeletionFiles).not.toHaveBeenCalled();
        expect(mockRm).toHaveBeenCalledTimes(2);
        expect(mockRm).toHaveBeenCalledWith('/path/to/data/covers/3', { recursive: true, force: true });
        expect(mockRm).toHaveBeenCalledWith('/path/to/data/covers/4', { recursive: true, force: true });
        expect(notify).toHaveBeenCalledExactlyOnceWith(null);
        expect(result).toEqual({
          total: 2,
          books: [
            { id: 3, title: 'Dune' },
            { id: 4, title: 'The Salt Road' },
          ],
          omitted: 0,
        });
      });

      it('keeps a book a scan restored before the delete ran', async () => {
        const { service, bookRepo, readingEvents } = makeService({ appDataPath: '/path/to/data' });
        bookRepo.findLibraryIdsByBookIds.mockResolvedValue([
          { id: 3, libraryId: 7 },
          { id: 4, libraryId: 7 },
        ]);
        bookRepo.findDeletionAuditBooksByIds.mockResolvedValue([
          { id: 3, title: 'Dune' },
          { id: 4, title: 'The Glass Harbor' },
        ]);
        bookRepo.deleteByIdsAndInvalidateScanState.mockResolvedValue([3]);
        mockRm.mockResolvedValue(undefined);
        const notify = vi.spyOn(readingEvents, 'notifyChanged');

        const result = await service.deleteMissingBookRecords([3, 4], makeUser());

        expect(result).toEqual({ total: 1, books: [{ id: 3, title: 'Dune' }], omitted: 0 });
        expect(mockRm).toHaveBeenCalledExactlyOnceWith('/path/to/data/covers/3', { recursive: true, force: true });
        expect(notify).toHaveBeenCalledTimes(1);
      });

      it('changes nothing when every book was restored', async () => {
        const { service, bookRepo, readingEvents } = makeService();
        bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 3, libraryId: 7 }]);
        bookRepo.findDeletionAuditBooksByIds.mockResolvedValue([{ id: 3, title: 'Dune' }]);
        bookRepo.deleteByIdsAndInvalidateScanState.mockResolvedValue([]);
        const notify = vi.spyOn(readingEvents, 'notifyChanged');

        await expect(service.deleteMissingBookRecords([3], makeUser())).resolves.toEqual({ total: 0, books: [], omitted: 0 });
        expect(notify).not.toHaveBeenCalled();
        expect(mockRm).not.toHaveBeenCalled();
      });

      it('keeps the deletion when cover cache cleanup fails', async () => {
        const { service, bookRepo } = makeService({ appDataPath: '/path/to/data' });
        bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 3, libraryId: 7 }]);
        bookRepo.findDeletionAuditBooksByIds.mockResolvedValue([{ id: 3, title: 'Dune' }]);
        bookRepo.deleteByIdsAndInvalidateScanState.mockResolvedValue([3]);
        mockRm.mockRejectedValue(Object.assign(new Error('denied'), { code: 'EACCES' }));

        await expect(service.deleteMissingBookRecords([3], makeUser())).resolves.toMatchObject({ total: 1 });
      });

      it('does not delete anything when editor access is denied', async () => {
        const { service, bookRepo, libraryService } = makeService();
        bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 3, libraryId: 7 }]);
        libraryService.verifyAccessLevel.mockRejectedValue(new ForbiddenException());

        await expect(service.deleteMissingBookRecords([3], makeUser())).rejects.toBeInstanceOf(ForbiddenException);
        expect(bookRepo.deleteByIdsAndInvalidateScanState).not.toHaveBeenCalled();
        expect(mockRm).not.toHaveBeenCalled();
      });
    });

    it('returns queued=0 when embed-all is already running', async () => {
      const { service, bookRepo, embedder } = makeService();
      let resolveEmbed: (() => void) | null = null;

      bookRepo.findAllIds.mockResolvedValue([11]);
      embedder.embedBook.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            resolveEmbed = resolve;
          }),
      );

      await expect(service.embedAll()).resolves.toEqual({ queued: 1 });
      await expect(service.embedAll()).resolves.toEqual({ queued: 0 });

      resolveEmbed?.();
      await Promise.resolve();
    });
  });

  describe('getBookProgress', () => {
    it('returns one row per file with defaults for missing progress', async () => {
      const { service, bookRepo } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      bookRepo.findProgressByBook.mockResolvedValue([
        {
          fileId: 10,
          cfi: null,
          pageNumber: null,
          positionSeconds: null,
          mediaOverlayFragment: null,
          mediaOverlaySectionIndex: null,
          percentage: null,
          koboLocationSource: null,
          koboLocationType: null,
          koboLocationValue: null,
          koboContentSourceProgressPercent: null,
          koreaderProgress: null,
          updatedAt: null,
          textUpdatedAt: null,
        },
        {
          fileId: 11,
          cfi: 'epubcfi(/6/4)',
          pageNumber: 12,
          positionSeconds: 84,
          mediaOverlayFragment: 'OEBPS/chapter.xhtml#s4',
          mediaOverlaySectionIndex: 2,
          percentage: 45,
          koboLocationSource: 'OEBPS/chapter.xhtml',
          koboLocationType: 'KoboSpan',
          koboLocationValue: 'kobo.25.1',
          koboContentSourceProgressPercent: 22,
          koreaderProgress: '/body/DocFragment[2]/body/p[1]/text()[1].0',
          updatedAt: new Date('2026-01-04T00:00:00.000Z'),
          textUpdatedAt: new Date('2026-01-05T00:00:00.000Z'),
        },
      ]);

      const result = await service.getBookProgress(user.id, 99, user);

      expect(bookRepo.findProgressByBook).toHaveBeenCalledWith(user.id, 99);
      expect(result).toEqual([
        {
          fileId: 10,
          cfi: null,
          pageNumber: null,
          positionSeconds: null,
          mediaOverlayFragment: null,
          mediaOverlaySectionIndex: null,
          percentage: 0,
          koboLocationSource: null,
          koboLocationType: null,
          koboLocationValue: null,
          koboContentSourceProgressPercent: null,
          koreaderProgress: null,
          updatedAt: null,
          textUpdatedAt: null,
        },
        {
          fileId: 11,
          cfi: 'epubcfi(/6/4)',
          pageNumber: 12,
          positionSeconds: 84,
          mediaOverlayFragment: 'OEBPS/chapter.xhtml#s4',
          mediaOverlaySectionIndex: 2,
          percentage: 45,
          koboLocationSource: 'OEBPS/chapter.xhtml',
          koboLocationType: 'KoboSpan',
          koboLocationValue: 'kobo.25.1',
          koboContentSourceProgressPercent: 22,
          koreaderProgress: '/body/DocFragment[2]/body/p[1]/text()[1].0',
          updatedAt: new Date('2026-01-04T00:00:00.000Z'),
          textUpdatedAt: new Date('2026-01-05T00:00:00.000Z'),
        },
      ]);
    });
  });

  describe('saveProgress - book changes', () => {
    it.each([
      ['the first page', null, 2, true],
      ['a page turn', 40, 41, false],
      ['the last page', 98, 100, true],
      ['starting over', 100, 0, true],
      ['opening an unread book', 0, 0, false],
    ])('reports %s (%s to %s) as a change: %s', async (_label, before, after, reported) => {
      const { service, bookRepo, libraryService, bookChanges } = makeService();
      const user = makeUser();
      bookRepo.findFileById.mockResolvedValue({ id: 7, bookId: 10, libraryId: 1, absolutePath: '/books/a.pdf', format: 'pdf' });
      bookRepo.findProgress.mockResolvedValue(before === null ? null : { percentage: before });
      libraryService.findOne = vi.fn().mockResolvedValue({ readingThreshold: 1, markAsFinishedPercentComplete: 99 });

      await service.saveProgress(user.id, 7, { percentage: after } as never, user);

      expect(bookChanges.notify.mock.calls).toEqual(reported ? [[{ userId: user.id }]] : []);
    });
  });

  describe('saveProgress - positionSeconds', () => {
    it('passes positionSeconds from DTO to repo', async () => {
      const { service, bookRepo, libraryService } = makeService();
      const user = makeUser();

      bookRepo.findFileById.mockResolvedValue({ id: 7, bookId: 10, libraryId: 1, absolutePath: '/books/a.m4b', format: 'm4b' });
      bookRepo.upsertProgress.mockResolvedValue(true);
      libraryService.verifyAccess.mockResolvedValue(undefined);
      libraryService.findOne = vi.fn().mockResolvedValue({ readingThreshold: 1, markAsFinishedPercentComplete: 99 });

      await service.saveProgress(user.id, 7, { percentage: 25, positionSeconds: 900 } as never, user);

      expect(bookRepo.upsertProgress).toHaveBeenCalledWith(
        user.id,
        7,
        null,
        null,
        25,
        900,
        undefined,
        undefined,
        null,
        null,
        null,
        null,
        null,
        null,
        expect.any(Date),
        undefined,
        null,
      );
    });

    it('leaves the narration marker out when the DTO omits it', async () => {
      const { service, bookRepo, libraryService, userBookStatusService } = makeService();
      const user = makeUser();

      bookRepo.findFileById.mockResolvedValue({ id: 8, bookId: 11, libraryId: 2, absolutePath: '/books/b.epub', format: 'epub' });
      bookRepo.upsertProgress.mockResolvedValue(true);
      libraryService.verifyAccess.mockResolvedValue(undefined);
      libraryService.findOne = vi.fn().mockResolvedValue({ readingThreshold: 3, markAsFinishedPercentComplete: 97 });

      await service.saveProgress(user.id, 8, { percentage: 50 } as never, user);

      expect(bookRepo.upsertProgress).toHaveBeenCalledWith(
        user.id,
        8,
        null,
        null,
        50,
        undefined,
        undefined,
        undefined,
        null,
        null,
        null,
        null,
        null,
        null,
        expect.any(Date),
        undefined,
        null,
      );
      expect(libraryService.findOne).toHaveBeenCalledWith(2);
      expect(userBookStatusService.autoUpdate).toHaveBeenCalledWith(user.id, 11, 50, 3, 97, {
        origin: 'bookorbit',
        timeZone: 'UTC',
      });
    });

    it('does not fail progress save when auto status update fails', async () => {
      const { service, bookRepo, libraryService, userBookStatusService } = makeService();
      const user = makeUser();
      const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

      bookRepo.findFileById.mockResolvedValue({ id: 8, bookId: 11, libraryId: 2, absolutePath: '/books/b.epub', format: 'epub' });
      bookRepo.upsertProgress.mockResolvedValue(true);
      libraryService.verifyAccess.mockResolvedValue(undefined);
      libraryService.findOne = vi.fn().mockResolvedValue({ readingThreshold: 3, markAsFinishedPercentComplete: 97 });
      userBookStatusService.autoUpdate.mockRejectedValueOnce(new Error('status update failed'));

      await expect(service.saveProgress(user.id, 8, { percentage: 50 } as never, user)).resolves.toBe(true);

      expect(bookRepo.upsertProgress).toHaveBeenCalledWith(
        user.id,
        8,
        null,
        null,
        50,
        undefined,
        undefined,
        undefined,
        null,
        null,
        null,
        null,
        null,
        null,
        expect.any(Date),
        undefined,
        null,
      );
      expect(userBookStatusService.autoUpdate).toHaveBeenCalledWith(user.id, 11, 50, 3, 97, {
        origin: 'bookorbit',
        timeZone: 'UTC',
      });
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('[book.progress_status_update] [fail] userId=1 bookId=11 libraryId=2'));
      warnSpy.mockRestore();
    });

    it.each(['epub', 'kepub'])('mirrors %s percentage to Kobo state for users with Kobo sync permission', async (format) => {
      const { service, bookRepo, libraryService, userBookStatusService } = makeService();
      const user = makeUser({ permissions: [Permission.KoboSync] });

      bookRepo.findFileById.mockResolvedValue({ id: 8, bookId: 11, libraryId: 2, absolutePath: '/books/b.epub', format });
      bookRepo.upsertProgress.mockResolvedValue(true);
      bookRepo.isKoboTwoWayProgressSyncEnabled.mockResolvedValue(true);
      bookRepo.syncKoboReadingStateFromProgress.mockResolvedValue(true);
      libraryService.verifyAccess.mockResolvedValue(undefined);
      libraryService.findOne = vi.fn().mockResolvedValue({ readingThreshold: 4, markAsFinishedPercentComplete: 90 });

      await service.saveProgress(
        user.id,
        8,
        {
          percentage: 50,
          cfi: 'epubcfi(/6/2)',
          koboLocationSource: 'OEBPS/ch1.xhtml',
          koboLocationType: 'KoboSpan',
          koboLocationValue: 'kobo.25.1',
          koboContentSourceProgressPercent: 25,
        } as never,
        user,
      );

      expect(bookRepo.syncKoboReadingStateFromProgress).toHaveBeenCalledWith(user.id, 8, 50, 'OEBPS/ch1.xhtml', 'KoboSpan', 'kobo.25.1', 25);
      expect(userBookStatusService.autoUpdate).toHaveBeenCalledWith(user.id, 11, 50, 4, 90, {
        origin: 'bookorbit',
        timeZone: 'UTC',
      });
    });

    it.each(['epub', 'kepub'])('does not mirror %s percentage to Kobo state when two-way sync is disabled', async (format) => {
      const { service, bookRepo, libraryService } = makeService();
      const user = makeUser({ permissions: [Permission.KoboSync] });

      bookRepo.findFileById.mockResolvedValue({ id: 8, bookId: 11, libraryId: 2, absolutePath: '/books/b.epub', format });
      bookRepo.upsertProgress.mockResolvedValue(true);
      bookRepo.isKoboTwoWayProgressSyncEnabled.mockResolvedValue(false);
      libraryService.verifyAccess.mockResolvedValue(undefined);
      libraryService.findOne = vi.fn().mockResolvedValue({ readingThreshold: 4, markAsFinishedPercentComplete: 90 });

      await service.saveProgress(user.id, 8, { percentage: 50 } as never, user);

      expect(bookRepo.isKoboTwoWayProgressSyncEnabled).toHaveBeenCalledWith(user.id);
      expect(bookRepo.syncKoboReadingStateFromProgress).not.toHaveBeenCalled();
    });

    describe('narration writes', () => {
      const narrationSetup = (previousPercentage: number | null) => {
        const made = makeService();
        const user = makeUser({ permissions: [Permission.KoboSync] });
        made.bookRepo.findFileById.mockResolvedValue({ id: 8, bookId: 11, libraryId: 2, absolutePath: '/books/b.epub', format: 'epub' });
        made.bookRepo.upsertProgress.mockResolvedValue(true);
        made.bookRepo.isKoboTwoWayProgressSyncEnabled.mockResolvedValue(true);
        made.bookRepo.syncKoboReadingStateFromProgress.mockResolvedValue(true);
        made.bookRepo.findProgress.mockResolvedValue(
          previousPercentage == null ? null : { percentage: previousPercentage, cfi: 'epubcfi(/6/40)', pageNumber: null },
        );
        made.libraryService.verifyAccess.mockResolvedValue(undefined);
        made.libraryService.findOne = vi.fn().mockResolvedValue({ readingThreshold: 4, markAsFinishedPercentComplete: 90 });
        return { ...made, user };
      };

      // The read-along resume that started all this: opening at a narration marker 2% in while
      // the reader had reached 32% by eye.
      it('keeps the stored text position when the narration marker sits behind it', async () => {
        const { service, bookRepo, user } = narrationSetup(32);

        await service.saveProgress(
          user.id,
          8,
          {
            percentage: 2.43,
            source: 'narration',
            positionSeconds: 44.3,
            mediaOverlayFragment: 'split_007.html#s4',
            mediaOverlaySectionIndex: 8,
          } as never,
          user,
        );

        const [, , cfi, , percentage, , , , , , , , , narration, textUpdatedAt] = bookRepo.upsertProgress.mock.calls[0] as unknown[];
        expect(percentage).toBe(32);
        expect(cfi).toBe('epubcfi(/6/40)');
        expect(narration).toEqual({ percentage: 2.43, updatedAt: expect.any(Date) });
        expect(textUpdatedAt).toBeNull();
      });

      it('carries the text position forward when the narration passes it', async () => {
        const { service, bookRepo, user } = narrationSetup(32);

        await service.saveProgress(user.id, 8, { percentage: 55, source: 'narration', positionSeconds: 900 } as never, user);

        const [, , , , percentage, , , , , , , , , narration, textUpdatedAt] = bookRepo.upsertProgress.mock.calls[0] as unknown[];
        expect(percentage).toBe(55);
        expect(narration).toEqual({ percentage: 55, updatedAt: expect.any(Date) });
        expect(textUpdatedAt).toEqual(expect.any(Date));
      });

      it('does not mirror a narration marker that stayed put to Kobo or the read status', async () => {
        const { service, bookRepo, userBookStatusService, user } = narrationSetup(32);

        await service.saveProgress(user.id, 8, { percentage: 2.43, source: 'narration' } as never, user);

        expect(bookRepo.syncKoboReadingStateFromProgress).toHaveBeenCalledWith(user.id, 8, 32, null, null, null, null);
        expect(userBookStatusService.autoUpdate).toHaveBeenCalledWith(user.id, 11, 32, 4, 90, {
          origin: 'bookorbit',
          timeZone: 'UTC',
        });
      });

      it('treats a narration write on a file with no stored position as progress', async () => {
        const { service, bookRepo, user } = narrationSetup(null);

        await service.saveProgress(user.id, 8, { percentage: 3, source: 'narration' } as never, user);

        const [, , , , percentage] = bookRepo.upsertProgress.mock.calls[0] as unknown[];
        expect(percentage).toBe(3);
      });

      const readAlongFile = {
        id: 8,
        bookId: 11,
        libraryId: 2,
        absolutePath: '/books/b.epub',
        format: 'epub',
        mediaOverlayAvailable: true,
        mediaOverlayDurationSeconds: 1000,
      };

      // A phone listening from the start after a reset sent the 85% its store had kept from before.
      it('takes the percentage from the narration position when the client figure is far from it', async () => {
        const { service, bookRepo, user } = narrationSetup(0);
        bookRepo.findFileById.mockResolvedValue(readAlongFile);

        await service.saveProgress(user.id, 8, { percentage: 85.62, source: 'narration', positionSeconds: 8.5 } as never, user);

        const [, , , , percentage, , , , , , , , , narration] = bookRepo.upsertProgress.mock.calls[0] as unknown[];
        expect(percentage).toBeCloseTo(0.85, 5);
        expect(narration).toEqual({ percentage: expect.closeTo(0.85, 5), updatedAt: expect.any(Date) });
        expect(bookRepo.syncKoboReadingStateFromProgress).toHaveBeenCalledWith(user.id, 8, expect.closeTo(0.85, 5), null, null, null, null);
      });

      it('keeps a client figure within a few points of the narration position', async () => {
        const { service, bookRepo, user } = narrationSetup(0);
        bookRepo.findFileById.mockResolvedValue(readAlongFile);

        await service.saveProgress(user.id, 8, { percentage: 52, source: 'narration', positionSeconds: 500 } as never, user);

        const [, , , , percentage] = bookRepo.upsertProgress.mock.calls[0] as unknown[];
        expect(percentage).toBe(52);
      });

      describe('by the narrated sentence', () => {
        const sentenceSetup = (sentenceCfi: string) => {
          const positionConverter = {
            fragmentToPositions: vi.fn().mockResolvedValue({ status: 'exact', cfi: sentenceCfi, chapterIndex: 19 }),
          };
          const audiobookEbookProgressSync = {
            syncFromEbookProgress: vi.fn().mockResolvedValue(false),
            advanceNarrationToText: vi.fn().mockResolvedValue(false),
          };
          const made = makeService({ positionConverter, audiobookEbookProgressSync });
          const user = makeUser({ permissions: [Permission.KoboSync] });
          made.bookRepo.findFileById.mockResolvedValue({ id: 8, bookId: 11, libraryId: 2, absolutePath: '/books/b.epub', format: 'epub' });
          made.bookRepo.upsertProgress.mockResolvedValue(true);
          made.bookRepo.isKoboTwoWayProgressSyncEnabled.mockResolvedValue(false);
          made.bookRepo.findProgress.mockResolvedValue({ percentage: 32, cfi: 'epubcfi(/6/40!/4/20/1:0)', pageNumber: null });
          made.libraryService.verifyAccess.mockResolvedValue(undefined);
          made.libraryService.findOne = vi.fn().mockResolvedValue({ readingThreshold: 4, markAsFinishedPercentComplete: 90 });
          return { ...made, user, positionConverter, audiobookEbookProgressSync };
        };
        const narrated = (percentage: number) =>
          ({
            percentage,
            source: 'narration',
            positionSeconds: 900,
            mediaOverlayFragment: 'split_019.html#s160',
            mediaOverlaySectionIndex: 19,
          }) as never;

        // A narration percentage can hold still across a page or more; the sentence cannot.
        it('moves the page to a sentence past it, even when the percentage has not moved', async () => {
          const { service, bookRepo, user, positionConverter } = sentenceSetup('epubcfi(/6/40!/4/76/18[s160]/1:0)');

          await service.saveProgress(user.id, 8, narrated(30), user);

          expect(positionConverter.fragmentToPositions).toHaveBeenCalledWith({ bookFileId: 8, chapterIndex: 19, fragment: 's160' });
          const [, , cfi, , percentage, , , , , , , , , , textUpdatedAt] = bookRepo.upsertProgress.mock.calls[0] as unknown[];
          expect(cfi).toBe('epubcfi(/6/40!/4/76/18[s160]/1:0)');
          expect(percentage).toBe(32);
          expect(textUpdatedAt).toEqual(expect.any(Date));
        });

        it('keeps the page when the sentence is behind it, even when the percentage is ahead', async () => {
          const { service, bookRepo, user } = sentenceSetup('epubcfi(/6/40!/4/2/1:0)');

          await service.saveProgress(user.id, 8, narrated(40), user);

          const [, , cfi, , percentage, , , , , , , , , , textUpdatedAt] = bookRepo.upsertProgress.mock.calls[0] as unknown[];
          expect(cfi).toBe('epubcfi(/6/40!/4/20/1:0)');
          expect(percentage).toBe(32);
          expect(textUpdatedAt).toBeNull();
        });

        it('carries the narration marker along after a text write, and not after a narration one', async () => {
          const { service, user, audiobookEbookProgressSync } = sentenceSetup('epubcfi(/6/40!/4/2/1:0)');

          await service.saveProgress(user.id, 8, narrated(40), user);
          expect(audiobookEbookProgressSync.advanceNarrationToText).not.toHaveBeenCalled();

          await service.saveProgress(user.id, 8, { percentage: 35, cfi: 'epubcfi(/6/40!/4/30/1:0)', source: 'text' } as never, user);
          expect(audiobookEbookProgressSync.advanceNarrationToText).toHaveBeenCalledWith({
            userId: user.id,
            bookId: 11,
            bookFileId: 8,
            percentage: 35,
            cfi: 'epubcfi(/6/40!/4/30/1:0)',
            koreaderProgress: null,
            sourceUpdatedAt: expect.any(Date),
          });
        });
      });

      // Turning back a page is reading, and the text write is the one that speaks for it.
      it('still lets a text write move the position backwards', async () => {
        const { service, bookRepo, user } = narrationSetup(32);

        await service.saveProgress(user.id, 8, { percentage: 5, cfi: 'epubcfi(/6/8)' } as never, user);

        const [, , cfi, , percentage, , , , , , , , , narration] = bookRepo.upsertProgress.mock.calls[0] as unknown[];
        expect(percentage).toBe(5);
        expect(cfi).toBe('epubcfi(/6/8)');
        expect(narration).toBeNull();
      });
    });

    it.each(['epub', 'kepub'])('does not mirror %s percentage to Kobo state without Kobo sync permission', async (format) => {
      const { service, bookRepo, libraryService } = makeService();
      const user = makeUser();

      bookRepo.findFileById.mockResolvedValue({ id: 8, bookId: 11, libraryId: 2, absolutePath: '/books/b.epub', format });
      bookRepo.upsertProgress.mockResolvedValue(true);
      libraryService.verifyAccess.mockResolvedValue(undefined);
      libraryService.findOne = vi.fn().mockResolvedValue({ readingThreshold: 1, markAsFinishedPercentComplete: 99 });

      await service.saveProgress(user.id, 8, { percentage: 50 } as never, user);

      expect(bookRepo.isKoboTwoWayProgressSyncEnabled).not.toHaveBeenCalled();
      expect(bookRepo.syncKoboReadingStateFromProgress).not.toHaveBeenCalled();
    });
  });

  describe('clearFileProgress', () => {
    it('verifies file access and clears file-scoped progress rows', async () => {
      const { service, bookRepo } = makeService();
      const user = makeUser({ id: 12 });
      vi.spyOn(service, 'verifyFileAccess').mockResolvedValue({
        id: 88,
        absolutePath: '/books/sample.epub',
        format: 'epub',
        bookId: 77,
        libraryId: 5,
      });

      await service.clearFileProgress(user.id, 88, user);

      expect(service.verifyFileAccess).toHaveBeenCalledWith(88, user);
      expect(bookRepo.clearFileProgress).toHaveBeenCalledWith(user.id, 88);
    });

    it('leaves the cleared file narration at its start once the rows are gone', async () => {
      const audiobookEbookProgressSync = { startNarrationAfterReset: vi.fn().mockResolvedValue(undefined) };
      const { service, bookRepo } = makeService({ audiobookEbookProgressSync });
      const user = makeUser({ id: 12 });
      vi.spyOn(service, 'verifyFileAccess').mockResolvedValue({
        id: 88,
        absolutePath: '/books/sample.epub',
        format: 'epub',
        bookId: 77,
        libraryId: 5,
      });

      await service.clearFileProgress(user.id, 88, user);

      expect(audiobookEbookProgressSync.startNarrationAfterReset).toHaveBeenCalledWith({
        userId: 12,
        bookId: 77,
        fileIds: [88],
        resetAt: expect.any(Date),
      });
      expect(bookRepo.clearFileProgress.mock.invocationCallOrder[0]).toBeLessThan(
        audiobookEbookProgressSync.startNarrationAfterReset.mock.invocationCallOrder[0]!,
      );
    });
  });

  describe('clearBookProgressForReread', () => {
    it('leaves every read-along narration at its start once the rows are gone', async () => {
      const audiobookEbookProgressSync = { startNarrationAfterReset: vi.fn().mockResolvedValue(undefined) };
      const { service, bookRepo } = makeService({ audiobookEbookProgressSync });
      Object.assign(bookRepo, { clearBookProgress: vi.fn().mockResolvedValue(undefined) });
      const user = makeUser({ id: 12 });
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined as never);

      await service.clearBookProgressForReread(user.id, 77, user);

      const clearBookProgress = (bookRepo as unknown as { clearBookProgress: ReturnType<typeof vi.fn> }).clearBookProgress;
      expect(clearBookProgress).toHaveBeenCalledWith(12, 77);
      expect(audiobookEbookProgressSync.startNarrationAfterReset).toHaveBeenCalledWith({ userId: 12, bookId: 77, resetAt: expect.any(Date) });
      expect(clearBookProgress.mock.invocationCallOrder[0]).toBeLessThan(
        audiobookEbookProgressSync.startNarrationAfterReset.mock.invocationCallOrder[0]!,
      );
    });
  });

  describe('query, pagination, and read-state delegates', () => {
    it('queryForLibrary verifies access and returns paged cards', async () => {
      const { service, libraryService, queryBuilder, bookRepo } = makeService();
      const user = makeUser({ id: 42 });
      queryBuilder.buildWhere.mockReturnValue('WHERE' as never);
      queryBuilder.buildOrderBy.mockReturnValue(['ORDER'] as never);
      bookRepo.findCards.mockResolvedValue({
        rows: [
          {
            id: 10,
            status: 'present',
            primaryFileId: 1,
            folderPath: '/books/dune',
            addedAt: new Date('2026-01-01T00:00:00.000Z'),
            title: 'Dune',
            seriesName: null,
            seriesIndex: null,
            publishedYear: null,
            language: null,
            rating: null,
          },
        ],
        authorRows: [{ bookId: 10, name: 'Frank Herbert' }],
        fileRows: [{ bookId: 10, id: 1, format: 'epub', role: 'primary' }],
        genreRows: [{ bookId: 10, name: 'Sci-Fi' }],
        progressRows: [{ bookFileId: 1, percentage: 10 }],
        statusRows: [],
        total: 1,
      });

      const result = await service.queryForLibrary(user, 7, {
        filter: null,
        sort: [],
        pagination: { page: 1, size: 5 },
      } as never);

      expect(libraryService.verifyAccess).toHaveBeenCalledWith(expect.objectContaining({ id: 42, isSuperuser: false }), 7);
      expect(bookRepo.findCards).toHaveBeenCalledWith({
        where: 'WHERE',
        orderBy: ['ORDER'],
        limit: 5,
        offset: 5,
        userId: 42,
      });
      expect(result.total).toBe(1);
      expect(result.page).toBe(1);
      expect(result.size).toBe(5);
      expect(result.items).toHaveLength(1);
    });

    it('queryForLibrary routes to findCardsCollapsed when collapseSeries is true', async () => {
      const { service, queryBuilder, bookRepo } = makeService();
      const user = makeUser({ id: 5 });
      queryBuilder.buildWhere.mockReturnValue('WHERE' as never);
      bookRepo.findCardsCollapsed.mockResolvedValue({
        rows: [
          {
            id: 20,
            status: 'present',
            primaryFileId: null,
            folderPath: '/books/series-rep',
            addedAt: new Date('2024-01-01T00:00:00.000Z'),
            title: 'First Book',
            seriesName: 'The Arc',
            seriesIndex: 1,
            publishedYear: null,
            language: null,
            rating: null,
            coverSource: null,
            lockedFields: null,
            bookCount: 3,
            readCount: 1,
            coverBookIds: [20],
            seriesLatestAddedAt: new Date('2024-06-01T00:00:00.000Z'),
          },
        ],
        authorRows: [],
        fileRows: [],
        genreRows: [],
        progressRows: [],
        statusRows: [],
        total: 1,
      });

      const result = await service.queryForLibrary(user, 2, {
        filter: null,
        sort: [{ field: 'title', dir: 'asc' }],
        pagination: { page: 0, size: 20 },
        collapseSeries: true,
      } as never);

      expect(bookRepo.findCardsCollapsed).toHaveBeenCalledWith({
        titleOrder: 'library',
        where: 'WHERE',
        sort: [{ field: 'title', dir: 'asc' }],
        limit: 20,
        offset: 0,
        userId: 5,
      });
      expect(bookRepo.findCards).not.toHaveBeenCalled();
      expect(result.total).toBe(1);
      expect(result.items[0]!.collapsedSeries).toBeDefined();
      expect(result.items[0]!.collapsedSeries!.bookCount).toBe(3);
    });

    it('queryJumpBucketsForLibrary verifies access and delegates to findJumpBuckets', async () => {
      const { service, libraryService, queryBuilder, bookRepo } = makeService();
      const user = makeUser({ id: 42 });
      queryBuilder.buildWhere.mockReturnValue('WHERE' as never);
      queryBuilder.buildOrderBy.mockReturnValue(['ORDER'] as never);
      bookRepo.findJumpBuckets.mockResolvedValue({
        buckets: [{ key: 'A', label: 'A', index: 0 }],
        total: 12,
        kind: 'letter',
        granularity: null,
      });

      const result = await service.queryJumpBucketsForLibrary(user, 7, {
        sort: [{ field: 'title', dir: 'asc' }],
        pagination: { page: 0, size: 50 },
        maxBuckets: 24,
      } as never);

      expect(libraryService.verifyAccess).toHaveBeenCalledWith(expect.objectContaining({ id: 42, isSuperuser: false }), 7);
      expect(queryBuilder.buildOrderBy).toHaveBeenCalledWith([{ field: 'title', dir: 'asc' }], 42, undefined, { titleOrder: 'library' });
      expect(bookRepo.findJumpBuckets).toHaveBeenCalledWith(
        expect.objectContaining({ where: 'WHERE', field: 'title', kind: 'letter', userId: 42, maxBuckets: 24, orderBy: ['ORDER'] }),
      );
      expect(bookRepo.findJumpBucketsCollapsed).not.toHaveBeenCalled();
      expect(result).toEqual({ buckets: [{ key: 'A', label: 'A', index: 0 }], total: 12, kind: 'letter', granularity: null });
    });

    it('executeJumpBucketsQuery rejects ineligible sorts with BadRequestException', async () => {
      const { service, bookRepo } = makeService();

      await expect(
        service.executeJumpBucketsQuery(1, undefined, {
          sort: [{ field: 'rating', dir: 'desc' }],
          pagination: { page: 0, size: 50 },
          maxBuckets: 24,
        } as never),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(bookRepo.findJumpBuckets).not.toHaveBeenCalled();
      expect(bookRepo.findJumpBucketsCollapsed).not.toHaveBeenCalled();
    });

    it('executeJumpBucketsQuery routes letter, category, and temporal sorts to their bounded query paths', async () => {
      const { service, queryBuilder, bookRepo } = makeService();
      queryBuilder.buildOrderBy.mockReturnValue(['ORDER'] as never);
      bookRepo.findJumpBuckets.mockResolvedValue({ buckets: [], total: 0, kind: 'letter', granularity: null });
      bookRepo.findTemporalJumpBuckets.mockResolvedValue({
        buckets: [],
        total: 0,
        kind: 'temporal',
        granularity: null,
      });

      for (const sort of [
        [{ field: 'author', dir: 'desc' }],
        [{ field: 'series', dir: 'asc' }],
        [{ field: 'publisher', dir: 'desc' }],
        [{ field: 'format', dir: 'asc' }],
        [{ field: 'language', dir: 'desc' }],
        [{ field: 'readStatus', dir: 'asc' }],
        [{ field: 'publishedYear', dir: 'asc' }],
        [{ field: 'title', dir: 'desc' }],
        [],
      ]) {
        await service.executeJumpBucketsQuery(1, undefined, { sort, pagination: { page: 0, size: 50 }, maxBuckets: 24 } as never);
      }
      expect(bookRepo.findJumpBuckets).toHaveBeenCalledTimes(8);
      expect(bookRepo.findJumpBuckets).toHaveBeenCalledWith(expect.objectContaining({ field: 'series', kind: 'letter', maxBuckets: 24 }));
      expect(bookRepo.findJumpBuckets).toHaveBeenCalledWith(expect.objectContaining({ field: 'publisher', kind: 'letter', maxBuckets: 24 }));
      expect(bookRepo.findJumpBuckets).toHaveBeenCalledWith(expect.objectContaining({ field: 'format', kind: 'category', maxBuckets: 24 }));
      expect(bookRepo.findJumpBuckets).toHaveBeenCalledWith(expect.objectContaining({ field: 'language', kind: 'category', maxBuckets: 24 }));
      expect(bookRepo.findJumpBuckets).toHaveBeenCalledWith(expect.objectContaining({ field: 'readStatus', kind: 'category', userId: 1 }));
      expect(bookRepo.findTemporalJumpBuckets).toHaveBeenCalledWith(
        expect.objectContaining({ field: 'publishedYear', direction: 'asc', precision: 'year', maxBuckets: 24 }),
      );
    });

    it('executeJumpBucketsQuery routes to the collapsed variant when collapseSeries is set', async () => {
      const { service, bookRepo } = makeService();
      bookRepo.findJumpBucketsCollapsed.mockResolvedValue({ buckets: [], total: 0, kind: 'letter', granularity: null });

      await service.executeJumpBucketsQuery(
        9,
        'WHERE' as never,
        {
          sort: [{ field: 'title', dir: 'asc' }],
          pagination: { page: 0, size: 50 },
          maxBuckets: 24,
          collapseSeries: true,
        } as never,
      );

      expect(bookRepo.findJumpBucketsCollapsed).toHaveBeenCalledWith(
        expect.objectContaining({ where: 'WHERE', sort: [{ field: 'title', dir: 'asc' }], userId: 9 }),
      );
      expect(bookRepo.findJumpBuckets).not.toHaveBeenCalled();
    });

    it('executeJumpBucketsQuery folds links the way the listing does when collapseLinked finds a group', async () => {
      const { service, queryBuilder, bookRepo } = makeService();
      bookRepo.hasCollapsibleLinks.mockResolvedValue(true);
      queryBuilder.buildOrderBy.mockReturnValue(['ORDER'] as never);
      bookRepo.findJumpBuckets.mockResolvedValue({ buckets: [], total: 0, kind: 'letter', granularity: null });
      bookRepo.findTemporalJumpBuckets.mockResolvedValue({ buckets: [], total: 0, kind: 'temporal', granularity: null });
      bookRepo.findJumpBucketsCollapsed.mockResolvedValue({ buckets: [], total: 0, kind: 'letter', granularity: null });

      const base = { pagination: { page: 0, size: 50 }, maxBuckets: 24, collapseLinked: true };
      await service.executeJumpBucketsQuery(9, 'WHERE' as never, { ...base, sort: [{ field: 'title', dir: 'asc' }] } as never);
      await service.executeJumpBucketsQuery(9, 'WHERE' as never, { ...base, sort: [{ field: 'addedAt', dir: 'desc' }] } as never);
      await service.executeJumpBucketsQuery(9, 'WHERE' as never, { ...base, sort: [{ field: 'title', dir: 'asc' }], collapseSeries: true } as never);

      expect(bookRepo.hasCollapsibleLinks).toHaveBeenCalledWith('WHERE');
      expect(bookRepo.findJumpBuckets).toHaveBeenCalledWith(expect.objectContaining({ orderBy: ['ORDER'], collapseLinked: true }));
      expect(bookRepo.findTemporalJumpBuckets).toHaveBeenCalledWith(expect.objectContaining({ linkCollapseOrderBy: ['ORDER'] }));
      expect(bookRepo.findJumpBucketsCollapsed).toHaveBeenCalledWith(expect.objectContaining({ collapseLinked: true }));
    });

    it('executeJumpBucketsQuery ignores collapseSeries when the filter targets a series', async () => {
      const { service, queryBuilder, bookRepo } = makeService();
      queryBuilder.buildOrderBy.mockReturnValue(['ORDER'] as never);
      bookRepo.findJumpBuckets.mockResolvedValue({ buckets: [], total: 0, kind: 'letter', granularity: null });

      await service.executeJumpBucketsQuery(9, undefined, {
        sort: [{ field: 'title', dir: 'asc' }],
        pagination: { page: 0, size: 50 },
        maxBuckets: 24,
        collapseSeries: true,
        filter: { type: 'group', join: 'AND', rules: [{ type: 'rule', field: 'series', operator: 'eq', value: 'Dune' }] },
      } as never);

      expect(bookRepo.findJumpBuckets).toHaveBeenCalled();
      expect(bookRepo.findJumpBucketsCollapsed).not.toHaveBeenCalled();
    });

    describe('with the jump-rail cache', () => {
      const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((key, index) => ({ key, label: key, index: index * 10 }));
      const listing = { sort: [{ field: 'title', dir: 'asc' }], pagination: { page: 0, size: 50 }, collapseSeries: true };

      it('asks for a letter rail once, whole, and thins it to each height', async () => {
        const { service, bookRepo } = makeService({ jumpBucketsCache: new JumpBucketsCache() });
        bookRepo.findJumpBucketsCollapsed.mockResolvedValue({ buckets: letters, total: 260, kind: 'letter', granularity: null });
        const where = sql`library_id = ${4}`;

        const tall = await service.executeJumpBucketsQuery(9, where, { ...listing, maxBuckets: 30 } as never);
        const short = await service.executeJumpBucketsQuery(9, where, { ...listing, maxBuckets: 8, pagination: { page: 3, size: 50 } } as never);

        expect(bookRepo.findJumpBucketsCollapsed).toHaveBeenCalledTimes(1);
        expect(bookRepo.findJumpBucketsCollapsed).toHaveBeenCalledWith(expect.objectContaining({ maxBuckets: 1000 }));
        expect(tall.buckets).toEqual(letters);
        expect(short.buckets.map((bucket) => bucket.key)).toEqual(['A', 'E', 'I', 'M', 'Q', 'U', 'Y', 'Z']);
        expect(short.total).toBe(260);
      });

      it('keeps listings, readers and temporal heights apart', async () => {
        const { service, bookRepo } = makeService({ jumpBucketsCache: new JumpBucketsCache() });
        bookRepo.findJumpBucketsCollapsed.mockResolvedValue({ buckets: letters, total: 260, kind: 'letter', granularity: null });
        bookRepo.findTemporalJumpBucketsCollapsed.mockResolvedValue({ buckets: [], total: 0, kind: 'temporal', granularity: null });

        await service.executeJumpBucketsQuery(9, sql`library_id = ${4}`, { ...listing, maxBuckets: 30 } as never);
        await service.executeJumpBucketsQuery(9, sql`library_id = ${6}`, { ...listing, maxBuckets: 30 } as never);
        await service.executeJumpBucketsQuery(10, sql`library_id = ${4}`, { ...listing, maxBuckets: 30 } as never);
        expect(bookRepo.findJumpBucketsCollapsed).toHaveBeenCalledTimes(3);

        const added = { ...listing, sort: [{ field: 'addedAt', dir: 'desc' }] };
        await service.executeJumpBucketsQuery(9, sql`library_id = ${4}`, { ...added, maxBuckets: 30 } as never);
        await service.executeJumpBucketsQuery(9, sql`library_id = ${4}`, { ...added, maxBuckets: 30 } as never);
        await service.executeJumpBucketsQuery(9, sql`library_id = ${4}`, { ...added, maxBuckets: 40 } as never);
        expect(bookRepo.findTemporalJumpBucketsCollapsed).toHaveBeenCalledTimes(2);
        expect(bookRepo.findTemporalJumpBucketsCollapsed).toHaveBeenCalledWith(expect.objectContaining({ maxBuckets: 40 }));
      });

      it('always computes a rail ordered by something that changes unannounced', async () => {
        const { service, bookRepo } = makeService({ jumpBucketsCache: new JumpBucketsCache() });
        bookRepo.findTemporalJumpBucketsCollapsed.mockResolvedValue({ buckets: [], total: 0, kind: 'temporal', granularity: null });
        const lastRead = { ...listing, sort: [{ field: 'lastReadAt', dir: 'desc' }], maxBuckets: 30 };

        await service.executeJumpBucketsQuery(9, sql`library_id = ${4}`, lastRead as never);
        await service.executeJumpBucketsQuery(9, sql`library_id = ${4}`, lastRead as never);

        expect(bookRepo.findTemporalJumpBucketsCollapsed).toHaveBeenCalledTimes(2);
      });

      it('computes again after a book changes', async () => {
        const bookChanges = new BookChangesService();
        const cache = new JumpBucketsCache(bookChanges);
        cache.onModuleInit();
        const { service, bookRepo } = makeService({ jumpBucketsCache: cache });
        bookRepo.findJumpBucketsCollapsed.mockResolvedValue({ buckets: letters, total: 260, kind: 'letter', granularity: null });
        const ask = () => service.executeJumpBucketsQuery(9, sql`library_id = ${4}`, { ...listing, maxBuckets: 30 } as never);

        await ask();
        bookChanges.notify({ bookIds: [1] });
        await ask();

        expect(bookRepo.findJumpBucketsCollapsed).toHaveBeenCalledTimes(2);
      });
    });

    it('executeJumpBucketsQuery collapses when a series rule belongs to the containing scope', async () => {
      const { service, bookRepo } = makeService();
      const scopeFilter = {
        type: 'group' as const,
        join: 'OR' as const,
        rules: [{ type: 'rule' as const, field: 'series' as const, operator: 'contains' as const, value: 'Batman' }],
      };
      bookRepo.findJumpBucketsCollapsed.mockResolvedValue({ buckets: [], total: 0, kind: 'letter', granularity: null });

      await service.executeJumpBucketsQuery(
        9,
        'WHERE' as never,
        {
          sort: [{ field: 'title', dir: 'asc' }],
          pagination: { page: 0, size: 50 },
          maxBuckets: 24,
          collapseSeries: true,
          filter: scopeFilter,
        },
        'UTC',
        { seriesSelectionFilter: undefined },
      );

      expect(bookRepo.findJumpBucketsCollapsed).toHaveBeenCalledWith(
        expect.objectContaining({ where: 'WHERE', sort: [{ field: 'title', dir: 'asc' }], userId: 9 }),
      );
      expect(bookRepo.findJumpBuckets).not.toHaveBeenCalled();
    });

    it('executeJumpBucketsQuery still expands when a temporary series filter is supplied separately', async () => {
      const { service, queryBuilder, bookRepo } = makeService();
      const temporaryFilter = {
        type: 'group' as const,
        join: 'AND' as const,
        rules: [{ type: 'rule' as const, field: 'series' as const, operator: 'eq' as const, value: 'Batman' }],
      };
      const effectiveFilter = {
        type: 'group' as const,
        join: 'AND' as const,
        rules: [
          {
            type: 'group' as const,
            join: 'AND' as const,
            rules: [{ type: 'rule' as const, field: 'language' as const, operator: 'eq' as const, value: 'en' }],
          },
          temporaryFilter,
        ],
      };
      queryBuilder.buildOrderBy.mockReturnValue(['ORDER'] as never);
      bookRepo.findJumpBuckets.mockResolvedValue({ buckets: [], total: 0, kind: 'letter', granularity: null });

      await service.executeJumpBucketsQuery(
        9,
        'WHERE' as never,
        {
          sort: [{ field: 'title', dir: 'asc' }],
          pagination: { page: 0, size: 50 },
          maxBuckets: 24,
          collapseSeries: true,
          filter: effectiveFilter,
        },
        'UTC',
        { seriesSelectionFilter: temporaryFilter },
      );

      expect(bookRepo.findJumpBuckets).toHaveBeenCalledWith(expect.objectContaining({ where: 'WHERE', orderBy: ['ORDER'], userId: 9 }));
      expect(bookRepo.findJumpBucketsCollapsed).not.toHaveBeenCalled();
    });

    it('executeJumpBucketsQuery keeps collapseSeries for a series presence filter', async () => {
      const { service, bookRepo } = makeService();
      bookRepo.findJumpBucketsCollapsed.mockResolvedValue({ buckets: [], total: 0, kind: 'letter', granularity: null });

      await service.executeJumpBucketsQuery(9, undefined, {
        sort: [{ field: 'title', dir: 'asc' }],
        pagination: { page: 0, size: 50 },
        maxBuckets: 24,
        collapseSeries: true,
        filter: { type: 'group', join: 'AND', rules: [{ type: 'rule', field: 'series', operator: 'isNotEmpty' }] },
      } as never);

      expect(bookRepo.findJumpBucketsCollapsed).toHaveBeenCalled();
      expect(bookRepo.findJumpBuckets).not.toHaveBeenCalled();
    });

    it('queryForLibrary uses normal findCards when collapseSeries is false', async () => {
      const { service, queryBuilder, bookRepo } = makeService();
      queryBuilder.buildWhere.mockReturnValue('WHERE' as never);
      queryBuilder.buildOrderBy.mockReturnValue(['ORDER'] as never);
      bookRepo.findCards.mockResolvedValue({
        rows: [],
        authorRows: [],
        fileRows: [],
        genreRows: [],
        progressRows: [],
        statusRows: [],
        total: 0,
      });

      await service.queryForLibrary(makeUser(), 1, {
        filter: null,
        sort: [],
        pagination: { page: 0, size: 10 },
        collapseSeries: false,
      } as never);

      expect(bookRepo.findCardsCollapsed).not.toHaveBeenCalled();
      expect(bookRepo.findCards).toHaveBeenCalled();
    });

    it('queryForLibrary auto-disables collapse when a series filter is active', async () => {
      const { service, queryBuilder, bookRepo } = makeService();
      queryBuilder.buildWhere.mockReturnValue('WHERE' as never);
      queryBuilder.buildOrderBy.mockReturnValue(['ORDER'] as never);
      bookRepo.findCards.mockResolvedValue({
        rows: [],
        authorRows: [],
        fileRows: [],
        genreRows: [],
        progressRows: [],
        statusRows: [],
        total: 0,
      });

      const filterWithSeries = {
        type: 'group',
        join: 'AND',
        rules: [{ type: 'rule', field: 'series', operator: 'contains', value: 'Dune' }],
      };

      await service.queryForLibrary(makeUser(), 1, {
        filter: filterWithSeries,
        sort: [],
        pagination: { page: 0, size: 10 },
        collapseSeries: true,
      } as never);

      expect(bookRepo.findCardsCollapsed).not.toHaveBeenCalled();
      expect(bookRepo.findCards).toHaveBeenCalled();
    });

    it('globalQuery routes to findCardsCollapsed when collapseSeries is true', async () => {
      const { service, libraryService, queryBuilder, bookRepo } = makeService();
      const user = makeUser({ id: 3 });
      libraryService.findAccessibleLibraryIds.mockResolvedValue([1]);
      queryBuilder.buildWhere.mockReturnValue('GLOBAL_WHERE' as never);
      bookRepo.findCardsCollapsed.mockResolvedValue({
        rows: [],
        authorRows: [],
        fileRows: [],
        genreRows: [],
        progressRows: [],
        statusRows: [],
        total: 0,
      });

      await service.globalQuery(user, {
        filter: null,
        sort: [],
        pagination: { page: 0, size: 10 },
        collapseSeries: true,
      } as never);

      expect(bookRepo.findCardsCollapsed).toHaveBeenCalledWith(expect.objectContaining({ userId: 3 }));
      expect(bookRepo.findCards).not.toHaveBeenCalled();
    });

    it('globalQuery auto-disables collapse when a series filter is active', async () => {
      const { service, libraryService, queryBuilder, bookRepo } = makeService();
      libraryService.findAccessibleLibraryIds.mockResolvedValue([1]);
      queryBuilder.buildWhere.mockReturnValue('WHERE' as never);
      queryBuilder.buildOrderBy.mockReturnValue(['ORDER'] as never);
      bookRepo.findCards.mockResolvedValue({
        rows: [],
        authorRows: [],
        fileRows: [],
        genreRows: [],
        progressRows: [],
        statusRows: [],
        total: 0,
      });

      const filterWithSeries = {
        type: 'group',
        join: 'AND',
        rules: [{ type: 'rule', field: 'series', operator: 'equals', value: 'Mistborn' }],
      };

      await service.globalQuery(makeUser(), {
        filter: filterWithSeries,
        sort: [],
        pagination: { page: 0, size: 10 },
        collapseSeries: true,
      } as never);

      expect(bookRepo.findCardsCollapsed).not.toHaveBeenCalled();
      expect(bookRepo.findCards).toHaveBeenCalled();
    });

    it('globalQuery throws when pagination window exceeds configured limit', async () => {
      const { service } = makeService();

      await expect(
        service.globalQuery(makeUser(), {
          filter: null,
          sort: [],
          pagination: { page: 9_999_999, size: 9_999_999 },
        } as never),
      ).rejects.toThrow(BadRequestException);
    });

    it('globalQuery uses accessible libraries and assembled cards', async () => {
      const { service, libraryService, queryBuilder, bookRepo } = makeService();
      const user = makeUser({ id: 7 });
      libraryService.findAccessibleLibraryIds.mockResolvedValue([3, 4]);
      queryBuilder.buildWhere.mockReturnValue('GLOBAL_WHERE' as never);
      queryBuilder.buildOrderBy.mockReturnValue(['GLOBAL_ORDER'] as never);
      bookRepo.findCards.mockResolvedValue({
        rows: [],
        authorRows: [],
        fileRows: [],
        genreRows: [],
        progressRows: [],
        statusRows: [],
        total: 0,
      });

      await service.globalQuery(user, { filter: null, sort: [], pagination: { page: 0, size: 10 } } as never);

      expect(queryBuilder.buildWhere).toHaveBeenCalledWith(null, {
        accessibleLibraryIds: [3, 4],
        userId: 7,
        timeZone: 'UTC',
        contentFilters: EMPTY_CONTENT_FILTER_RULES,
        q: undefined,
      });
      expect(bookRepo.findCards).toHaveBeenCalledWith({
        where: 'GLOBAL_WHERE',
        orderBy: ['GLOBAL_ORDER'],
        limit: 10,
        offset: 0,
        userId: 7,
      });
    });

    it('delegates getProgress to repository', async () => {
      const { service, bookRepo } = makeService();
      const user = makeUser({ id: 77 });
      vi.spyOn(service, 'verifyFileAccess').mockResolvedValue({ id: 1 } as never);
      bookRepo.findProgress.mockResolvedValue({ percentage: 12 });

      await expect(service.getProgress(user.id, 1, user)).resolves.toEqual({ percentage: 12 });

      expect(bookRepo.findProgress).toHaveBeenCalledWith(77, 1);
    });

    describe('updatePersonalNote', () => {
      it('verifies access, persists the note, and returns the refreshed detail', async () => {
        const { service, userBookNoteService } = makeService();
        const user = makeUser({ id: 77 });
        const accessSpy = vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
        const detailSpy = vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 10, personalNote: 'Loved it.' } as never);
        userBookNoteService.setNote.mockResolvedValue({ note: 'Loved it.', updatedAt: '2026-07-01T00:00:00.000Z' });

        const result = await service.updatePersonalNote(10, { note: 'Loved it.' }, user);

        expect(accessSpy).toHaveBeenCalledWith(10, user);
        expect(userBookNoteService.setNote).toHaveBeenCalledWith(77, 10, 'Loved it.');
        expect(detailSpy).toHaveBeenCalledWith(10, user, { deferReadAloudSync: true });
        expect(result).toEqual({ id: 10, personalNote: 'Loved it.' });
      });

      it('clears the note with an explicit null', async () => {
        const { service, userBookNoteService } = makeService();
        const user = makeUser({ id: 77 });
        vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
        vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 10, personalNote: null } as never);

        await service.updatePersonalNote(10, { note: null }, user);

        expect(userBookNoteService.setNote).toHaveBeenCalledWith(77, 10, null);
      });

      it('leaves the note alone when the body has no note key', async () => {
        const { service, userBookNoteService } = makeService();
        const user = makeUser({ id: 77 });
        const accessSpy = vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
        const detailSpy = vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 10, personalNote: 'Loved it.' } as never);

        const result = await service.updatePersonalNote(10, {}, user);

        expect(accessSpy).toHaveBeenCalledWith(10, user);
        expect(userBookNoteService.setNote).not.toHaveBeenCalled();
        expect(detailSpy).toHaveBeenCalledWith(10, user, { deferReadAloudSync: true });
        expect(result).toEqual({ id: 10, personalNote: 'Loved it.' });
      });
    });

    describe('setReadStatus', () => {
      it('requires at least one updatable field', async () => {
        const { service } = makeService();
        vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);

        await expect(service.setReadStatus(10, {} as never, makeUser())).rejects.toThrow(
          'At least one of status, startedAt, or finishedAt is required',
        );
      });

      it('updates status only and returns canonical date-only payload', async () => {
        const { service, userBookStatusService } = makeService();
        const user = makeUser({ id: 77 });
        vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
        userBookStatusService.updateManual.mockResolvedValue({
          status: 'reading',
          source: 'manual',
          startedAt: '2026-04-10T00:00:00.000Z',
          finishedAt: null,
          updatedAt: '2026-04-11T00:00:00.000Z',
        });

        const result = await service.setReadStatus(10, { status: 'reading' }, user);

        expect(userBookStatusService.updateManual).toHaveBeenCalledWith(77, 10, { status: 'reading' });
        expect(result).toEqual({
          status: 'reading',
          source: 'manual',
          startedAt: '2026-04-10',
          finishedAt: null,
          updatedAt: '2026-04-11T00:00:00.000Z',
        });
      });

      it('ignores omitted date fields materialized as undefined by DTO transformation', async () => {
        const { service, userBookStatusService } = makeService();
        const user = makeUser({ id: 77 });
        vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
        userBookStatusService.updateManual.mockResolvedValue({
          status: 'reading',
          source: 'manual',
          startedAt: null,
          finishedAt: null,
          updatedAt: '2026-04-11T00:00:00.000Z',
        });
        const transformedDto = {
          status: 'reading' as const,
          startedAt: undefined,
          finishedAt: undefined,
        };

        await service.setReadStatus(10, transformedDto, user);

        expect(userBookStatusService.updateManual).toHaveBeenCalledWith(77, 10, { status: 'reading' });
      });

      it('accepts ISO date input, applies timezone normalization, and persists as manual patch dates', async () => {
        const { service, userBookStatusService } = makeService();
        const user = makeUser({ id: 12, settings: { timezone: 'America/New_York' } });
        vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
        userBookStatusService.updateManual.mockImplementation(
          (_userId: number, _bookId: number, patch: { status?: string; startedAt?: Date | null; finishedAt?: Date | null }) => ({
            status: (patch.status as 'reading' | undefined) ?? 'reading',
            source: 'manual',
            startedAt: patch.startedAt instanceof Date ? patch.startedAt.toISOString() : null,
            finishedAt: patch.finishedAt instanceof Date ? patch.finishedAt.toISOString() : null,
            updatedAt: '2026-04-11T00:00:00.000Z',
          }),
        );

        const result = await service.setReadStatus(
          10,
          {
            startedAt: '2026-01-01T02:30:00.000Z',
            finishedAt: '2026-01-15',
          },
          user,
        );

        expect(userBookStatusService.updateManual).toHaveBeenCalledOnce();
        const patch = userBookStatusService.updateManual.mock.calls[0]?.[2];
        expect(patch.startedAt).toBeInstanceOf(Date);
        expect(patch.finishedAt).toBeInstanceOf(Date);
        expect(result.startedAt).toBe('2025-12-31');
        expect(result.finishedAt).toBe('2026-01-15');
      });

      it('rejects future dates', async () => {
        const { service, userBookStatusService } = makeService();
        vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-05-20T12:00:00.000Z'));

        await expect(service.setReadStatus(10, { startedAt: '2026-05-21' }, makeUser())).rejects.toMatchObject({
          response: {
            message: 'startedAt cannot be in the future',
            errorCode: 'READING_DATE_STARTED_IN_FUTURE',
          },
        });
        expect(userBookStatusService.updateManual).not.toHaveBeenCalled();
        vi.useRealTimers();
      });

      it('delegates date ordering against the resolved reading attempt', async () => {
        const { service, userBookStatusService } = makeService();
        vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
        userBookStatusService.findOne.mockResolvedValue({
          status: 'reading',
          source: 'manual',
          startedAt: '2026-01-01T00:00:00.000Z',
          finishedAt: '2026-01-10T00:00:00.000Z',
          updatedAt: '2026-01-10T00:00:00.000Z',
        });
        userBookStatusService.updateManual.mockResolvedValue({
          status: 'rereading',
          source: 'manual',
          startedAt: '2026-01-15',
          finishedAt: null,
          updatedAt: '2026-01-15T00:00:00.000Z',
        });

        await service.setReadStatus(10, { status: 'rereading', startedAt: '2026-01-15' }, makeUser());

        expect(userBookStatusService.findOne).not.toHaveBeenCalled();
        expect(userBookStatusService.updateManual).toHaveBeenCalledWith(
          1,
          10,
          { status: 'rereading', startedAt: expect.any(Date) },
          { startedOn: '2026-01-15' },
        );
      });

      it('falls back to UTC when user timezone is invalid', async () => {
        const { service, userBookStatusService } = makeService();
        vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
        userBookStatusService.updateManual.mockImplementation((_userId: number, _bookId: number, patch: { startedAt?: Date | null }) => ({
          status: 'reading',
          source: 'manual',
          startedAt: patch.startedAt instanceof Date ? patch.startedAt.toISOString() : null,
          finishedAt: null,
          updatedAt: '2026-04-11T00:00:00.000Z',
        }));

        const result = await service.setReadStatus(
          10,
          {
            startedAt: '2026-01-01T00:30:00.000+05:00',
          },
          makeUser({ settings: { timezone: 'Invalid/Zone' } }),
        );

        expect(result.startedAt).toBe('2025-12-31');
      });

      it('supports explicit null clearing for reading dates', async () => {
        const { service, userBookStatusService } = makeService();
        vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
        userBookStatusService.updateManual.mockResolvedValue({
          status: 'reading',
          source: 'manual',
          startedAt: null,
          finishedAt: null,
          updatedAt: '2026-04-11T00:00:00.000Z',
        });

        const result = await service.setReadStatus(10, { startedAt: null, finishedAt: null }, makeUser());

        expect(userBookStatusService.updateManual).toHaveBeenCalledWith(1, 10, { startedAt: null, finishedAt: null });
        expect(result.startedAt).toBeNull();
        expect(result.finishedAt).toBeNull();
      });
    });
  });

  describe('embedding and failpoint behavior', () => {
    it('embedAll returns queued=0 when embedder is unavailable', async () => {
      const { service } = makeService();
      (service as unknown as { embedder?: unknown }).embedder = undefined;

      await expect(service.embedAll()).resolves.toEqual({ queued: 0 });
    });

    it('runEmbeddings logs per-item failures and continues', async () => {
      const { service, embedder } = makeService();
      const warnSpy = vi.spyOn((service as unknown as { logger: { warn: (message: string) => void } }).logger, 'warn').mockImplementation();
      embedder.embedBook.mockRejectedValueOnce(new Error('embedding failed')).mockResolvedValueOnce(undefined);

      await (service as any).runEmbeddings([1, 2]);

      expect(embedder.embedBook).toHaveBeenCalledTimes(2);
      expect(warnSpy).toHaveBeenCalled();
    });

    it('validates and clears metadata failpoints for tests', () => {
      const { service } = makeService();

      expect(() => service.setMetadataUpdateFailpointForTests('not-a-stage' as never)).toThrow('Unknown metadata update failpoint');

      service.setMetadataUpdateFailpointForTests('afterTagsReplace');
      expect(() => (service as any).throwIfMetadataUpdateFailpoint('afterTagsReplace')).toThrow(
        'Metadata update failpoint triggered: afterTagsReplace',
      );

      service.setMetadataUpdateFailpointForTests('afterGenresReplace');
      service.clearMetadataUpdateFailpointForTests();
      expect(() => (service as any).throwIfMetadataUpdateFailpoint('afterGenresReplace')).not.toThrow();
    });
  });

  describe('metadata workflow error branches', () => {
    it('refreshMetadata logs and rethrows provider failures', async () => {
      const { service, bookRepo, pipeline } = makeService();
      const user = makeUser();
      bookRepo.findById.mockResolvedValue({
        book: { books: { id: 1, libraryId: 7 }, book_metadata: { title: 'Old', isbn13: null, isbn10: null } },
        narratorRows: [],
        authorRows: [{ id: 1, name: 'Author', sortName: null }],
        genreRows: [],
      });
      pipeline.runWithSources.mockRejectedValue(new Error('provider timeout'));

      await expect(service.refreshMetadata(1, false, user)).rejects.toThrow('provider timeout');
    });

    it('bulkReExtractCover aborts early when cancellation is requested', async () => {
      const { service, bookRepo } = makeService();
      const user = makeUser();
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 1, libraryId: 7 }]);
      bookRepo.findCoverSourceFilesByBookIds.mockResolvedValue([
        {
          id: 10,
          bookId: 1,
          absolutePath: '/books/1.epub',
          format: 'epub',
          role: 'content',
          sizeBytes: 10,
          mediaOverlayAvailable: false,
          formatPriority: ['epub', 'm4b'],
        },
      ]);

      const result = await service.bulkReExtractCover([1], user, undefined, { isCancelled: () => true });

      expect(result).toEqual({ processed: 0, updated: 0 });
    });

    it('bulkReExtractCover returns zero counts without checking access when no books are requested', async () => {
      const { service, bookRepo } = makeService();

      await expect(service.bulkReExtractCover([], makeUser())).resolves.toEqual({ processed: 0, updated: 0 });

      expect(bookRepo.findLibraryIdsByBookIds).not.toHaveBeenCalled();
    });

    it('bulkReExtractCover logs and rethrows access failures before loading files', async () => {
      const { service } = makeService();
      const warnSpy = vi.spyOn((service as unknown as { logger: { warn: (message: string) => void } }).logger, 'warn').mockImplementation();
      const user = makeUser();
      const accessError = new ForbiddenException('denied');
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockRejectedValue(accessError);

      await expect(service.bulkReExtractCover([1], user)).rejects.toThrow(accessError);

      expect(warnSpy).toHaveBeenCalled();
    });
  });

  describe('CAWPILE ratings', () => {
    it('saveCawpile checks access and the rating lock, then writes the derived stars with the scores through the star path', async () => {
      const { service, bookRepo, bookMetadataLockService, achievementEvents } = makeService();
      const user = makeUser({ id: 42 });
      const access = vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      const detail = vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);

      await expect(service.saveCawpile(5, CAWPILE, user)).resolves.toEqual({ id: 5 });

      expect(access).toHaveBeenCalledWith(5, user);
      expect(bookMetadataLockService.assertFieldsUnlocked).toHaveBeenCalledWith(5, ['rating']);
      expect(bookRepo.bulkSetRating).toHaveBeenCalledWith([5], 4, 42, CAWPILE);
      expect(achievementEvents.emit).toHaveBeenCalledWith(ACHIEVEMENT_EVENT_BOOK_RATING_CHANGED, { userId: 42, bookIds: [5], rating: 4 });
      expect(detail).toHaveBeenCalledWith(5, user, { deferReadAloudSync: true });
    });

    it.each([
      { scores: { c: 10, a: 10, w: 10, p: 10, i: 10, l: 10, e: 10 }, stars: 5 },
      { scores: { c: 10, a: 10, w: 9, p: 9, i: 9, l: 9, e: 7 }, stars: 4.5 },
      { scores: { c: 5, a: 5, w: 5, p: 5, i: 4, l: 4, e: 4 }, stars: 2.5 },
      { scores: { c: 1, a: 1, w: 1, p: 1, i: 1, l: 1, e: 1 }, stars: 0.5 },
    ])('saveCawpile sets $stars stars for its scores', async ({ scores, stars }) => {
      const { service, bookRepo } = makeService();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);

      await service.saveCawpile(5, { variant: 'nonfiction', scores }, makeUser({ id: 42 }));

      expect(bookRepo.bulkSetRating).toHaveBeenCalledWith([5], stars, 42, { variant: 'nonfiction', scores });
    });

    it('saveCawpile refuses a book whose rating is locked and writes nothing', async () => {
      const { service, bookRepo, bookMetadataLockService, achievementEvents } = makeService();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      bookMetadataLockService.assertFieldsUnlocked.mockRejectedValue(new ConflictException('Metadata fields are locked: rating'));

      await expect(service.saveCawpile(5, CAWPILE, makeUser({ id: 42 }))).rejects.toBeInstanceOf(ConflictException);

      expect(bookRepo.bulkSetRating).not.toHaveBeenCalled();
      expect(achievementEvents.emit).not.toHaveBeenCalled();
    });

    it('saveCawpile writes nothing for a book the caller cannot open', async () => {
      const { service, bookRepo } = makeService();
      vi.spyOn(service, 'verifyBookAccess').mockRejectedValue(new NotFoundException('Book 5 not found'));

      await expect(service.saveCawpile(5, CAWPILE, makeUser({ id: 42 }))).rejects.toBeInstanceOf(NotFoundException);

      expect(bookRepo.bulkSetRating).not.toHaveBeenCalled();
    });

    it('removeCawpile clears the scores, keeps the stars, raises no rating event and answers the book', async () => {
      const { service, bookRepo, bookMetadataLockService, achievementEvents } = makeService();
      const user = makeUser({ id: 42 });
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);

      await expect(service.removeCawpile(5, user)).resolves.toEqual({ id: 5 });

      expect(bookMetadataLockService.assertFieldsUnlocked).toHaveBeenCalledWith(5, ['rating']);
      expect(bookRepo.bulkClearCawpile).toHaveBeenCalledWith([5], 42);
      expect(bookRepo.bulkSetRating).not.toHaveBeenCalled();
      expect(achievementEvents.emit).not.toHaveBeenCalled();
    });

    it('removeCawpile refuses a book whose rating is locked', async () => {
      const { service, bookRepo, bookMetadataLockService } = makeService();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      bookMetadataLockService.assertFieldsUnlocked.mockRejectedValue(new ConflictException('Metadata fields are locked: rating'));

      await expect(service.removeCawpile(5, makeUser({ id: 42 }))).rejects.toBeInstanceOf(ConflictException);

      expect(bookRepo.bulkClearCawpile).not.toHaveBeenCalled();
    });

    it('a star click and bulk set pass no scores, so the stored scores stay', async () => {
      const { service, bookRepo } = makeService();
      const user = makeUser({ id: 42 });
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);
      vi.spyOn(service, 'getDetail').mockResolvedValue({ id: 5 } as never);

      await service.updatePersonalRating(5, null, user);
      await service.bulkSetRating([5], 2, user);

      expect(bookRepo.bulkSetRating).toHaveBeenNthCalledWith(1, [5], null, 42, undefined);
      expect(bookRepo.bulkSetRating).toHaveBeenNthCalledWith(2, [5], 2, 42, undefined);
      expect(bookRepo.bulkClearCawpile).not.toHaveBeenCalled();
    });
  });

  describe('bulk metadata actions', () => {
    it('bulkSetRating updates personal ratings without shared metadata effects', async () => {
      const { service, bookRepo, fileWriteService, fileRenameService, scoreService } = makeService();
      const user = makeUser({ id: 42 });
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);

      await service.bulkSetRating([3, 5], 4, user);

      expect(bookRepo.bulkSetRating).toHaveBeenCalledWith([3, 5], 4, 42, undefined);
      expect(fileWriteService.scheduleWrite).not.toHaveBeenCalled();
      expect(fileRenameService.scheduleRename).not.toHaveBeenCalled();
      expect(scoreService.calculateAndSave).not.toHaveBeenCalled();
    });

    it('bulkSetRating skips books where rating is metadata-locked', async () => {
      const { service, bookRepo, fileWriteService, fileRenameService, scoreService, bookMetadataLockService } = makeService();
      const user = makeUser({ id: 42 });
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);
      bookMetadataLockService.getBookIdsWithLockedField.mockResolvedValue(new Set([5]));

      await service.bulkSetRating([3, 5], 4, user);

      expect(bookMetadataLockService.getBookIdsWithLockedField).toHaveBeenCalledWith([3, 5], 'rating');
      expect(bookRepo.bulkSetRating).toHaveBeenCalledWith([3], 4, 42, undefined);
      expect(fileWriteService.scheduleWrite).not.toHaveBeenCalled();
      expect(fileRenameService.scheduleRename).not.toHaveBeenCalled();
      expect(scoreService.calculateAndSave).not.toHaveBeenCalled();
    });

    it('bulkSetRating propagates personal rating persistence failures', async () => {
      const { service, bookRepo, fileWriteService, fileRenameService } = makeService();
      const user = makeUser({ id: 42 });
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);
      bookRepo.bulkSetRating.mockRejectedValue(new Error('rating persistence failed'));

      await expect(service.bulkSetRating([3], 4, user)).rejects.toThrow('rating persistence failed');

      expect(bookRepo.bulkSetRating).toHaveBeenCalledWith([3], 4, 42, undefined);
      expect(fileWriteService.scheduleWrite).not.toHaveBeenCalled();
      expect(fileRenameService.scheduleRename).not.toHaveBeenCalled();
    });

    it('bulkSetRating stores CAWPILE scores beside the stars on books that are not locked', async () => {
      const { service, bookRepo, bookMetadataLockService } = makeService();
      const user = makeUser({ id: 42 });
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);
      bookMetadataLockService.getBookIdsWithLockedField.mockResolvedValue(new Set([5]));

      await service.bulkSetRating([3, 5], 4, user, CAWPILE);

      expect(bookRepo.bulkSetRating).toHaveBeenCalledWith([3], 4, 42, CAWPILE);
    });

    it('bulkClearCawpile removes scores from books that are not locked and leaves the stars alone', async () => {
      const { service, bookRepo, bookMetadataLockService, achievementEvents } = makeService();
      const user = makeUser({ id: 42 });
      const access = vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);
      bookMetadataLockService.getBookIdsWithLockedField.mockResolvedValue(new Set([5]));

      await service.bulkClearCawpile([3, 5, 3], user);

      expect(access).toHaveBeenCalledWith([3, 5], user, 'viewer', user.contentFilters);
      expect(bookRepo.bulkClearCawpile).toHaveBeenCalledWith([3], 42);
      expect(bookRepo.bulkSetRating).not.toHaveBeenCalled();
      expect(achievementEvents.emit).not.toHaveBeenCalled();
    });

    it('bulkClearCawpile writes nothing when every book is locked', async () => {
      const { service, bookRepo, bookMetadataLockService } = makeService();
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);
      bookMetadataLockService.getBookIdsWithLockedField.mockResolvedValue(new Set([5]));

      await service.bulkClearCawpile([5], makeUser({ id: 42 }));

      expect(bookRepo.bulkClearCawpile).not.toHaveBeenCalled();
    });

    it('bulkSetMetadata updates a single metadata field and queues follow-up work', async () => {
      const { service, bookRepo, fileWriteService, fileRenameService, scoreService } = makeService();
      const user = makeUser({ id: 11 });
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);

      await service.bulkSetMetadata([7, 9], 'language', 'fr', user);

      expect(bookRepo.bulkUpdateMetadataFields).toHaveBeenCalledWith(
        [7, 9],
        expect.objectContaining({ language: 'fr', updatedAt: expect.any(Date) }),
      );
      expect(fileWriteService.scheduleWrite).toHaveBeenNthCalledWith(1, 7, 'auto', 11);
      expect(fileWriteService.scheduleWrite).toHaveBeenNthCalledWith(2, 9, 'auto', 11);
      expect(fileRenameService.scheduleRename).toHaveBeenNthCalledWith(1, 7, 11);
      expect(fileRenameService.scheduleRename).toHaveBeenNthCalledWith(2, 9, 11);
      expect(scoreService.calculateAndSave).toHaveBeenNthCalledWith(1, 7);
      expect(scoreService.calculateAndSave).toHaveBeenNthCalledWith(2, 9);
    });

    it('bulkSetMetadata normalizes publisher and series text fields', async () => {
      const { service, bookRepo } = makeService();
      const user = makeUser({ id: 11 });
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);

      await service.bulkSetMetadata([7], 'publisher', '  Tor\t Books  ', user);
      await service.bulkSetMetadata([7], 'seriesName', ' Stormlight   Archive ', user);

      expect(bookRepo.bulkUpdateMetadataFields).toHaveBeenNthCalledWith(
        1,
        [7],
        expect.objectContaining({ publisher: 'Tor Books', updatedAt: expect.any(Date) }),
      );
      expect(bookRepo.bulkUpdateMetadataFields).toHaveBeenNthCalledWith(
        2,
        [7],
        expect.objectContaining({ seriesName: 'Stormlight Archive', updatedAt: expect.any(Date) }),
      );
    });

    it('bulkSetMetadata sets the edition name and first published year without touching the published date', async () => {
      const { service, bookRepo } = makeService();
      const user = makeUser({ id: 11 });
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);

      await service.bulkSetMetadata([7], 'editionName', '  Full\t Cast  ', user);
      await service.bulkSetMetadata([7], 'originalPublishedYear', 1965, user);

      expect(bookRepo.bulkUpdateMetadataFields).toHaveBeenNthCalledWith(1, [7], { editionName: 'Full Cast', updatedAt: expect.any(Date) });
      expect(bookRepo.bulkUpdateMetadataFields).toHaveBeenNthCalledWith(2, [7], { originalPublishedYear: 1965, updatedAt: expect.any(Date) });
    });

    it('bulkSetMetadata rejects a first published year outside the stored range', async () => {
      const { service, bookRepo } = makeService();
      const user = makeUser({ id: 11 });
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);

      await expect(service.bulkSetMetadata([7], 'originalPublishedYear', 0, user)).rejects.toThrow(BadRequestException);
      await expect(service.bulkSetMetadata([7], 'originalPublishedYear', 2201, user)).rejects.toThrow(BadRequestException);
      expect(bookRepo.bulkUpdateMetadataFields).not.toHaveBeenCalled();
    });

    it('bulkSetMetadata stores a first published year from before year 1000', async () => {
      const { service, bookRepo } = makeService();
      const user = makeUser({ id: 11 });
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);

      await service.bulkSetMetadata([7], 'originalPublishedYear', 200, user);

      expect(bookRepo.bulkUpdateMetadataFields).toHaveBeenCalledWith([7], { originalPublishedYear: 200, updatedAt: expect.any(Date) });
    });

    it('bulkSetMetadata skips books where the field is metadata-locked', async () => {
      const { service, bookRepo, fileWriteService, fileRenameService, scoreService, bookMetadataLockService } = makeService();
      const user = makeUser({ id: 11 });
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);
      bookMetadataLockService.getBookIdsWithLockedField.mockResolvedValue(new Set([9]));

      await service.bulkSetMetadata([7, 9], 'language', 'fr', user);

      expect(bookMetadataLockService.getBookIdsWithLockedField).toHaveBeenCalledWith([7, 9], 'language');
      expect(bookRepo.bulkUpdateMetadataFields).toHaveBeenCalledWith([7], expect.objectContaining({ language: 'fr', updatedAt: expect.any(Date) }));
      expect(fileWriteService.scheduleWrite).toHaveBeenCalledTimes(1);
      expect(fileWriteService.scheduleWrite).toHaveBeenCalledWith(7, 'auto', 11);
      expect(fileRenameService.scheduleRename).toHaveBeenCalledTimes(1);
      expect(fileRenameService.scheduleRename).toHaveBeenCalledWith(7, 11);
      expect(scoreService.calculateAndSave).toHaveBeenCalledTimes(1);
      expect(scoreService.calculateAndSave).toHaveBeenCalledWith(7);
    });

    it('bulkSetMetadata replaces relation fields in a transaction', async () => {
      const { service, bookRepo, metadataService, fileWriteService, fileRenameService, scoreService } = makeService();
      const user = makeUser({ id: 11 });
      const tx = { select: vi.fn(), delete: vi.fn(), insert: vi.fn(), update: vi.fn() };
      bookRepo.withTransaction.mockImplementation(async (callback: (value: unknown) => Promise<unknown>) => callback(tx));
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);

      await service.bulkSetMetadata([7, 9], 'tags', ['favorite', 'reading'], user);

      expect(metadataService.replaceTags).toHaveBeenNthCalledWith(1, 7, ['favorite', 'reading'], { executor: tx });
      expect(metadataService.replaceTags).toHaveBeenNthCalledWith(2, 9, ['favorite', 'reading'], { executor: tx });
      expect(fileWriteService.scheduleWrite).toHaveBeenNthCalledWith(1, 7, 'auto', 11);
      expect(fileWriteService.scheduleWrite).toHaveBeenNthCalledWith(2, 9, 'auto', 11);
      expect(fileRenameService.scheduleRename).toHaveBeenNthCalledWith(1, 7, 11);
      expect(fileRenameService.scheduleRename).toHaveBeenNthCalledWith(2, 9, 11);
      expect(scoreService.calculateAndSave).toHaveBeenNthCalledWith(1, 7);
      expect(scoreService.calculateAndSave).toHaveBeenNthCalledWith(2, 9);
    });

    it('bulkSetMetadata replaces narrators for editable books only', async () => {
      const { service, bookRepo, narratorService, fileWriteService, fileRenameService, scoreService, bookMetadataLockService } = makeService();
      const user = makeUser({ id: 11 });
      const tx = { select: vi.fn(), delete: vi.fn(), insert: vi.fn(), update: vi.fn() };
      bookRepo.withTransaction.mockImplementation(async (callback: (value: unknown) => Promise<unknown>) => callback(tx));
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);
      bookMetadataLockService.getBookIdsWithLockedField.mockResolvedValue(new Set([9]));

      await service.bulkSetMetadata([7, 9], 'narrators', ['Narrator   A', 'narrator a', '   '], user);

      expect(narratorService.replaceForBook).toHaveBeenCalledTimes(1);
      expect(narratorService.replaceForBook).toHaveBeenCalledWith(7, ['Narrator A'], { executor: tx });
      expect(fileWriteService.scheduleWrite).toHaveBeenCalledTimes(1);
      expect(fileWriteService.scheduleWrite).toHaveBeenCalledWith(7, 'auto', 11);
      expect(fileRenameService.scheduleRename).toHaveBeenCalledTimes(1);
      expect(fileRenameService.scheduleRename).toHaveBeenCalledWith(7, 11);
      expect(scoreService.calculateAndSave).toHaveBeenCalledTimes(1);
      expect(scoreService.calculateAndSave).toHaveBeenCalledWith(7);
    });

    it.each(['authors', 'genres', 'tags', 'narrators'] as const)(
      'bulkSetMetadata moves updatedAt for the editable books when %s are set',
      async (field) => {
        const { service, bookRepo, bookMetadataLockService } = makeService();
        const tx = { select: vi.fn(), delete: vi.fn(), insert: vi.fn(), update: vi.fn() };
        bookRepo.withTransaction.mockImplementation(async (callback: (value: unknown) => Promise<unknown>) => callback(tx));
        vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);
        bookMetadataLockService.getBookIdsWithLockedField.mockResolvedValue(new Set([9]));

        await service.bulkSetMetadata([7, 9], field, ['Value'], makeUser());

        expect(bookRepo.touchUpdatedAt).toHaveBeenCalledTimes(1);
        expect(bookRepo.touchUpdatedAt).toHaveBeenCalledWith([7], tx);
      },
    );

    it('bulkSetMetadata leaves a scalar field to the scalar write', async () => {
      const { service, bookRepo } = makeService();
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);

      await service.bulkSetMetadata([7], 'publisher', 'Ace', makeUser());

      expect(bookRepo.touchUpdatedAt).not.toHaveBeenCalled();
    });

    it.each(['add', 'remove', 'replace'] as const)('bulkUpdateTags moves updatedAt for every selected book in %s mode', async (mode) => {
      const { service, bookRepo } = makeService();
      const tx = { select: vi.fn(), delete: vi.fn(), insert: vi.fn() };
      bookRepo.withTransaction.mockImplementation(async (callback: (value: unknown) => Promise<unknown>) => callback(tx));
      bookRepo.findTagsByBookIds.mockResolvedValue(new Map());
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);

      await service.bulkUpdateTags([7, 9], mode, ['new'], makeUser());

      expect(bookRepo.touchUpdatedAt).toHaveBeenCalledTimes(1);
      expect(bookRepo.touchUpdatedAt).toHaveBeenCalledWith([7, 9], tx);
    });

    it('bulkUpdateTags performs all tag changes in one transaction and queues follow-up work', async () => {
      const { service, bookRepo, metadataService, fileWriteService, fileRenameService, scoreService } = makeService();
      const user = makeUser({ id: 11 });
      const tx = { select: vi.fn(), delete: vi.fn(), insert: vi.fn() };
      bookRepo.withTransaction.mockImplementation(async (callback: (value: unknown) => Promise<unknown>) => callback(tx));
      bookRepo.findTagsByBookIds.mockResolvedValue(new Map([[7, ['existing']]]));
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);

      await service.bulkUpdateTags([7], 'add', ['new'], user);

      expect(bookRepo.findTagsByBookIds).toHaveBeenCalledWith([7], tx);
      expect(metadataService.replaceTags).toHaveBeenCalledWith(7, ['existing', 'new'], { executor: tx });
      expect(fileWriteService.scheduleWrite).toHaveBeenCalledWith(7, 'auto', 11);
      expect(fileRenameService.scheduleRename).toHaveBeenCalledWith(7, 11);
      expect(scoreService.calculateAndSave).toHaveBeenCalledWith(7);
    });

    it('bulkUpdateTags replaces tags inside the transaction executor', async () => {
      const { service, bookRepo, metadataService } = makeService();
      const user = makeUser();
      const tx = { select: vi.fn(), delete: vi.fn(), insert: vi.fn() };
      bookRepo.withTransaction.mockImplementation(async (callback: (value: unknown) => Promise<unknown>) => callback(tx));
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);

      await service.bulkUpdateTags([9], 'replace', ['fresh'], user);

      expect(bookRepo.findTagsByBookIds).not.toHaveBeenCalled();
      expect(metadataService.replaceTags).toHaveBeenCalledWith(9, ['fresh'], { executor: tx });
    });
  });

  describe('bulkEditMetadata', () => {
    function makeFields(overrides: Record<string, unknown> = {}): BulkEditFieldsDto {
      const dto = new BulkEditFieldsDto();
      Object.assign(dto, overrides);
      return dto;
    }

    it('updates scalar fields and triggers post-metadata effects', async () => {
      const { service, bookRepo, bookMetadataLockService } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);
      bookMetadataLockService.getLockedFieldsMap.mockResolvedValue(new Map());
      const tx = {};
      bookRepo.withTransaction.mockImplementation(async (cb: (value: unknown) => Promise<unknown>) => cb(tx));
      const triggerSpy = vi.spyOn(service, 'triggerPostMetadataUpdateEffects' as never).mockReturnValue(undefined as never);

      const fields = makeFields({
        publisher: { value: 'Bloomsbury   Books' },
        language: { value: 'en' },
      });

      const result = await service.bulkEditMetadata([7, 9], fields, user);

      expect(bookRepo.bulkUpdateMetadataFields).toHaveBeenCalledWith(
        [7, 9],
        expect.objectContaining({ publisher: 'Bloomsbury Books', updatedAt: expect.any(Date) }),
        tx,
      );
      expect(result.updatedBooks).toBe(2);
      expect(result.fields.publisher).toEqual({ updated: 2, skippedLocked: 0 });
      expect(result.fields.language).toEqual({ updated: 2, skippedLocked: 0 });
      expect(triggerSpy).toHaveBeenCalledWith([7, 9], user.id);
    });

    describe('updatedAt for list edits', () => {
      async function editWith(fields: Record<string, unknown>, locked: Map<number, string[]> = new Map()) {
        const ctx = makeService();
        const tx = {};
        vi.spyOn(ctx.service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);
        ctx.bookMetadataLockService.getLockedFieldsMap.mockResolvedValue(locked);
        ctx.bookRepo.withTransaction.mockImplementation(async (cb: (value: unknown) => Promise<unknown>) => cb(tx));
        ctx.bookRepo.findGenresByBookIds.mockResolvedValue(new Map());
        ctx.bookRepo.findTagsByBookIds.mockResolvedValue(new Map());
        ctx.bookRepo.findAuthorsByBookIds.mockResolvedValue(new Map());
        ctx.bookRepo.findNarratorsByBookIds.mockResolvedValue(new Map());
        await ctx.service.bulkEditMetadata([7, 9], makeFields(fields), makeUser());
        return { ...ctx, tx };
      }

      it.each([
        ['authors', 'replace'],
        ['authors', 'add'],
        ['genres', 'replace'],
        ['genres', 'remove'],
        ['tags', 'add'],
        ['tags', 'replace'],
        ['narrators', 'replace'],
        ['narrators', 'remove'],
      ])('moves updatedAt for the selected books when %s change in %s mode', async (field, mode) => {
        const { bookRepo, tx } = await editWith({ [field]: { mode, values: ['Value'] } });

        expect(bookRepo.touchUpdatedAt).toHaveBeenCalledTimes(1);
        expect(bookRepo.touchUpdatedAt).toHaveBeenCalledWith([7, 9], tx);
      });

      it('skips books that lock the field, and moves each book once for several lists', async () => {
        const { bookRepo, tx } = await editWith(
          { genres: { mode: 'add', values: ['G'] }, tags: { mode: 'add', values: ['T'] } },
          new Map([
            [9, ['genres']],
            [11, ['tags']],
          ]),
        );

        expect(bookRepo.touchUpdatedAt).toHaveBeenCalledTimes(1);
        expect(bookRepo.touchUpdatedAt).toHaveBeenCalledWith([7, 9], tx);
      });

      it('leaves a book alone when every list it was selected for is locked', async () => {
        const { bookRepo } = await editWith(
          { genres: { mode: 'add', values: ['G'] } },
          new Map([
            [7, ['genres']],
            [9, ['genres']],
          ]),
        );

        expect(bookRepo.touchUpdatedAt).not.toHaveBeenCalled();
      });

      it('leaves scalar fields to the scalar write', async () => {
        const { bookRepo } = await editWith({ publisher: { value: 'Ace' } });

        expect(bookRepo.touchUpdatedAt).not.toHaveBeenCalled();
      });
    });

    it('updates publishedYear as integer', async () => {
      const { service, bookRepo, bookMetadataLockService } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);
      bookMetadataLockService.getLockedFieldsMap.mockResolvedValue(new Map());
      const tx = {};
      bookRepo.withTransaction.mockImplementation(async (cb: (value: unknown) => Promise<unknown>) => cb(tx));

      const fields = makeFields({
        publishedYear: { value: 2001 },
      });

      const result = await service.bulkEditMetadata([7], fields, user);

      expect(result.fields.publishedYear).toEqual({ updated: 1, skippedLocked: 0 });
    });

    it('updates the edition name and first published year, skipping books that lock them', async () => {
      const { service, bookRepo, bookMetadataLockService } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);
      bookMetadataLockService.getLockedFieldsMap.mockResolvedValue(new Map([[9, ['originalPublishedYear']]]));
      const tx = {};
      bookRepo.withTransaction.mockImplementation(async (cb: (value: unknown) => Promise<unknown>) => cb(tx));

      const result = await service.bulkEditMetadata(
        [7, 9],
        makeFields({ editionName: { value: '  25th   Anniversary ' }, originalPublishedYear: { value: 1965 } }),
        user,
      );

      expect(bookRepo.bulkUpdateMetadataFields).toHaveBeenCalledWith([7, 9], { editionName: '25th Anniversary', updatedAt: expect.any(Date) }, tx);
      expect(bookRepo.bulkUpdateMetadataFields).toHaveBeenCalledWith([7], { originalPublishedYear: 1965, updatedAt: expect.any(Date) }, tx);
      expect(result.fields.editionName).toEqual({ updated: 2, skippedLocked: 0 });
      expect(result.fields.originalPublishedYear).toEqual({ updated: 1, skippedLocked: 1 });
    });

    it.each([1, 200, 999])('applies a first published year of %s from before year 1000', async (year) => {
      const { service, bookRepo } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);
      const tx = {};
      bookRepo.withTransaction.mockImplementation(async (cb: (value: unknown) => Promise<unknown>) => cb(tx));

      const result = await service.bulkEditMetadata([7], makeFields({ originalPublishedYear: { value: year } }), user);

      expect(bookRepo.bulkUpdateMetadataFields).toHaveBeenCalledWith([7], { originalPublishedYear: year, updatedAt: expect.any(Date) }, tx);
      expect(result.fields.originalPublishedYear).toEqual({ updated: 1, skippedLocked: 0 });
    });

    it.each([0, -300, 2201, 1965.5])('rejects a first published year of %s before writing anything', async (year) => {
      const { service, bookRepo } = makeService();
      const user = makeUser();
      const access = vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);

      await expect(service.bulkEditMetadata([7], makeFields({ originalPublishedYear: { value: year } }), user)).rejects.toThrow(BadRequestException);
      expect(access).not.toHaveBeenCalled();
      expect(bookRepo.bulkUpdateMetadataFields).not.toHaveBeenCalled();
    });

    it('replaces authors in replace mode', async () => {
      const { service, bookRepo, metadataService, bookMetadataLockService } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);
      bookMetadataLockService.getLockedFieldsMap.mockResolvedValue(new Map());
      const tx = {};
      bookRepo.withTransaction.mockImplementation(async (cb: (value: unknown) => Promise<unknown>) => cb(tx));

      const fields = makeFields({
        authors: { mode: 'replace', values: ['Author   A', 'author a', 'Author B'] },
      });

      await service.bulkEditMetadata([7, 9], fields, user);

      expect(metadataService.replaceAuthors).toHaveBeenCalledTimes(2);
      expect(metadataService.replaceAuthors).toHaveBeenCalledWith(
        7,
        [
          { name: 'Author A', sortName: null },
          { name: 'Author B', sortName: null },
        ],
        { executor: tx },
      );
    });

    it('adds authors in add mode by merging with existing', async () => {
      const { service, bookRepo, metadataService, bookMetadataLockService } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);
      bookMetadataLockService.getLockedFieldsMap.mockResolvedValue(new Map());
      const tx = {};
      bookRepo.withTransaction.mockImplementation(async (cb: (value: unknown) => Promise<unknown>) => cb(tx));
      bookRepo.findAuthorsByBookIds.mockResolvedValue(new Map([[7, ['Existing Author']]]));

      const fields = makeFields({
        authors: { mode: 'add', values: ['New Author'] },
      });

      await service.bulkEditMetadata([7], fields, user);

      expect(bookRepo.findAuthorsByBookIds).toHaveBeenCalledWith([7], tx);
      expect(metadataService.replaceAuthors).toHaveBeenCalledWith(
        7,
        [
          { name: 'Existing Author', sortName: null },
          { name: 'New Author', sortName: null },
        ],
        { executor: tx },
      );
    });

    it('removes authors in remove mode', async () => {
      const { service, bookRepo, metadataService, bookMetadataLockService } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);
      bookMetadataLockService.getLockedFieldsMap.mockResolvedValue(new Map());
      const tx = {};
      bookRepo.withTransaction.mockImplementation(async (cb: (value: unknown) => Promise<unknown>) => cb(tx));
      bookRepo.findAuthorsByBookIds.mockResolvedValue(new Map([[7, ['Author  A', 'Author B']]]));

      const fields = makeFields({
        authors: { mode: 'remove', values: ['Author A'] },
      });

      await service.bulkEditMetadata([7], fields, user);

      expect(metadataService.replaceAuthors).toHaveBeenCalledWith(7, [{ name: 'Author B', sortName: null }], { executor: tx });
    });

    it('replaces tags in replace mode', async () => {
      const { service, bookRepo, metadataService, bookMetadataLockService } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);
      bookMetadataLockService.getLockedFieldsMap.mockResolvedValue(new Map());
      const tx = {};
      bookRepo.withTransaction.mockImplementation(async (cb: (value: unknown) => Promise<unknown>) => cb(tx));

      const fields = makeFields({
        tags: { mode: 'replace', values: ['favorite', 'reading'] },
      });

      await service.bulkEditMetadata([7, 9], fields, user);

      expect(metadataService.replaceTags).toHaveBeenCalledTimes(2);
      expect(metadataService.replaceTags).toHaveBeenCalledWith(7, ['favorite', 'reading'], { executor: tx });
      expect(metadataService.replaceTags).toHaveBeenCalledWith(9, ['favorite', 'reading'], { executor: tx });
    });

    it('adds tags in add mode by merging with existing', async () => {
      const { service, bookRepo, metadataService, bookMetadataLockService } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);
      bookMetadataLockService.getLockedFieldsMap.mockResolvedValue(new Map());
      const tx = {};
      bookRepo.withTransaction.mockImplementation(async (cb: (value: unknown) => Promise<unknown>) => cb(tx));
      bookRepo.findTagsByBookIds.mockResolvedValue(new Map([[7, ['existing']]]));

      const fields = makeFields({
        tags: { mode: 'add', values: ['new'] },
      });

      await service.bulkEditMetadata([7], fields, user);

      expect(metadataService.replaceTags).toHaveBeenCalledWith(7, ['existing', 'new'], { executor: tx });
    });

    it('replaces genres in replace mode', async () => {
      const { service, bookRepo, metadataService, bookMetadataLockService } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);
      bookMetadataLockService.getLockedFieldsMap.mockResolvedValue(new Map());
      const tx = {};
      bookRepo.withTransaction.mockImplementation(async (cb: (value: unknown) => Promise<unknown>) => cb(tx));

      const fields = makeFields({
        genres: { mode: 'replace', values: ['Fantasy'] },
      });

      await service.bulkEditMetadata([7], fields, user);

      expect(metadataService.replaceGenres).toHaveBeenCalledWith(7, ['Fantasy'], { executor: tx });
    });

    it('replaces narrators in replace mode', async () => {
      const { service, bookRepo, narratorService, bookMetadataLockService } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);
      bookMetadataLockService.getLockedFieldsMap.mockResolvedValue(new Map());
      const tx = {};
      bookRepo.withTransaction.mockImplementation(async (cb: (value: unknown) => Promise<unknown>) => cb(tx));

      const fields = makeFields({
        narrators: { mode: 'replace', values: ['Stephen   Fry', 'stephen fry'] },
      });

      await service.bulkEditMetadata([7], fields, user);

      expect(narratorService.replaceForBook).toHaveBeenCalledWith(7, ['Stephen Fry'], { executor: tx });
    });

    it('skips locked fields per-field and reports correctly', async () => {
      const { service, bookRepo, metadataService, bookMetadataLockService } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);
      bookMetadataLockService.getLockedFieldsMap.mockResolvedValue(
        new Map([
          [7, ['authors']],
          [9, []],
        ]),
      );
      const tx = {};
      bookRepo.withTransaction.mockImplementation(async (cb: (value: unknown) => Promise<unknown>) => cb(tx));

      const fields = makeFields({
        authors: { mode: 'replace', values: ['New Author'] },
        genres: { mode: 'replace', values: ['Fantasy'] },
      });

      const result = await service.bulkEditMetadata([7, 9], fields, user);

      expect(result.fields.authors).toEqual({ updated: 1, skippedLocked: 1 });
      expect(result.fields.genres).toEqual({ updated: 2, skippedLocked: 0 });
      expect(metadataService.replaceAuthors).toHaveBeenCalledTimes(1);
      expect(metadataService.replaceAuthors).toHaveBeenCalledWith(9, [{ name: 'New Author', sortName: null }], { executor: tx });
      expect(metadataService.replaceGenres).toHaveBeenCalledTimes(2);
    });

    it('handles mixed scalar and array fields in one call', async () => {
      const { service, bookRepo, metadataService, bookMetadataLockService } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);
      bookMetadataLockService.getLockedFieldsMap.mockResolvedValue(new Map());
      const tx = {};
      bookRepo.withTransaction.mockImplementation(async (cb: (value: unknown) => Promise<unknown>) => cb(tx));

      const fields = makeFields({
        publisher: { value: 'Penguin' },
        tags: { mode: 'replace', values: ['classic'] },
      });

      const result = await service.bulkEditMetadata([7], fields, user);

      expect(result.updatedBooks).toBe(1);
      expect(result.fields.publisher).toEqual({ updated: 1, skippedLocked: 0 });
      expect(result.fields.tags).toEqual({ updated: 1, skippedLocked: 0 });
      expect(bookRepo.bulkUpdateMetadataFields).toHaveBeenCalled();
      expect(metadataService.replaceTags).toHaveBeenCalledWith(7, ['classic'], { executor: tx });
    });

    it('throws BadRequestException when no fields are provided', async () => {
      const { service } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);

      const fields = makeFields({});

      await expect(service.bulkEditMetadata([7], fields, user)).rejects.toThrow(BadRequestException);
    });

    it('throws BadRequestException when add mode has empty values', async () => {
      const { service } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);

      const fields = makeFields({
        authors: { mode: 'add', values: [] },
      });

      await expect(service.bulkEditMetadata([7], fields, user)).rejects.toThrow(BadRequestException);
    });

    it('returns zero updatedBooks when all books have all fields locked', async () => {
      const { service, bookRepo, bookMetadataLockService } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);
      bookMetadataLockService.getLockedFieldsMap.mockResolvedValue(new Map([[7, ['publisher']]]));
      const tx = {};
      bookRepo.withTransaction.mockImplementation(async (cb: (value: unknown) => Promise<unknown>) => cb(tx));

      const fields = makeFields({
        publisher: { value: 'Test' },
      });

      const result = await service.bulkEditMetadata([7], fields, user);

      expect(result.updatedBooks).toBe(0);
      expect(result.fields.publisher).toEqual({ updated: 0, skippedLocked: 1 });
      expect(bookRepo.bulkUpdateMetadataFields).not.toHaveBeenCalled();
    });

    it('clears a scalar field when value is null', async () => {
      const { service, bookRepo, bookMetadataLockService } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);
      bookMetadataLockService.getLockedFieldsMap.mockResolvedValue(new Map());
      const tx = {};
      bookRepo.withTransaction.mockImplementation(async (cb: (value: unknown) => Promise<unknown>) => cb(tx));

      const fields = makeFields({
        seriesName: { value: null },
      });

      const result = await service.bulkEditMetadata([7], fields, user);

      expect(result.fields.seriesName).toEqual({ updated: 1, skippedLocked: 0 });
      expect(bookRepo.bulkUpdateMetadataFields).toHaveBeenCalledWith([7], expect.objectContaining({ seriesName: null }), tx);
    });

    it('verifies library access for all book IDs', async () => {
      const { service, bookRepo, bookMetadataLockService } = makeService();
      const user = makeUser();
      const verifySpy = vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);
      bookMetadataLockService.getLockedFieldsMap.mockResolvedValue(new Map());
      const tx = {};
      bookRepo.withTransaction.mockImplementation(async (cb: (value: unknown) => Promise<unknown>) => cb(tx));

      const fields = makeFields({
        publisher: { value: 'Test' },
      });

      await service.bulkEditMetadata([7, 8, 9], fields, user);

      expect(verifySpy).toHaveBeenCalledWith([7, 8, 9], user, 'editor');
    });
  });

  describe('getDetail and metadata extraction', () => {
    it('throws NotFoundException when detail lookup has no result', async () => {
      const { service, bookRepo } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      bookRepo.findById.mockResolvedValue(null);
      bookRepo.findCollectionsByBookId.mockResolvedValue([]);

      await expect(service.getDetail(9, user)).rejects.toThrow(NotFoundException);
    });

    it('naturally orders stale audiobook file rows before mapping files and synthesizing chapters', async () => {
      const { service, bookRepo, userBookStatusService, comicMetadataService, fileWriteService } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      bookRepo.findById.mockResolvedValue({
        book: {
          books: {
            id: 9,
            libraryId: 7,
            primaryFileId: 100,
            status: 'present',
            folderPath: '/books/dune',
            addedAt: new Date('2026-01-01T00:00:00.000Z'),
          },
          libraries: {
            name: 'Main',
            formatPriority: ['epub'],
            fileWriteEnabled: true,
            fileWriteWriteCover: true,
            fileWriteEpubEnabled: true,
            fileWriteEpubMaxFileSizeMb: 100,
            fileWritePdfEnabled: true,
            fileWritePdfMaxFileSizeMb: 100,
            fileWriteCbxEnabled: false,
            fileWriteCbxMaxFileSizeMb: 500,
            fileWriteAudioEnabled: true,
            fileWriteAudioMaxFileSizeMb: 500,
          },
          book_metadata: {
            title: 'Dune',
            subtitle: null,
            description: 'Epic',
            isbn10: null,
            isbn13: '9780441172719',
            publisher: 'Ace',
            publishedYear: 1965,
            language: 'en',
            pageCount: 412,
            seriesName: 'Dune',
            seriesIndex: 1,
            rating: 5,
            coverSource: 'custom',
            lockedFields: ['title'],
            googleBooksId: 'g1',
            goodreadsId: null,
            amazonId: null,
            hardcoverId: null,
            openLibraryId: null,
            itunesId: null,
            audibleId: null,
            librofmId: '9781234567890',
            koboId: 'beautiful-ugly-3',
            comicvineId: null,
            ranobedbId: 'ranobe-detail',
            chapters: null,
            durationSeconds: 90,
            abridged: null,
            lastWrittenAt: null,
            metadataScore: 80,
          },
        },
        authorRows: [{ id: 1, name: 'Frank Herbert', sortName: 'Herbert, Frank' }],
        genreRows: [{ name: 'Sci-Fi' }],
        tagRows: [{ name: 'classic' }],
        fileRows: [
          {
            id: 101,
            format: 'm4b',
            role: 'content',
            sizeBytes: 20,
            updatedAt: new Date('2026-01-01'),
            absolutePath: '/audio/Part 02.m4b',
            createdAt: new Date('2026-01-01T00:00:00.000Z'),
            durationSeconds: 60,
          },
          {
            id: 100,
            format: 'mp3',
            role: 'content',
            sizeBytes: 10,
            updatedAt: new Date('2026-01-01'),
            absolutePath: '/audio/Part 01.mp3',
            createdAt: new Date('2026-01-01T00:00:00.000Z'),
            durationSeconds: 30,
          },
        ],
        narratorRows: [{ id: 4, name: 'Narrator Name', sortName: null, displayOrder: 0 }],
        seriesMembershipRows: [],
        communityRatingRows: [
          { provider: MetadataProviderKey.AMAZON, rating: 4.8, ratingCount: 104451, updatedAt: new Date('2026-06-25T00:00:00.000Z') },
          { provider: MetadataProviderKey.HARDCOVER, rating: 4.25, ratingCount: 12345, updatedAt: new Date('2026-06-24T00:00:00.000Z') },
        ],
      });
      userBookStatusService.findOne.mockResolvedValue({
        status: 'reading',
        source: 'manual',
        startedAt: '2026-01-03T00:00:00.000Z',
        finishedAt: null,
        updatedAt: '2026-01-04T00:00:00.000Z',
      });
      comicMetadataService.findByBookId.mockResolvedValue({ issueNumber: '1', teams: ['House Atreides'] });
      bookRepo.findCollectionsByBookId.mockResolvedValue([{ id: 3, name: 'Favorites' }]);
      bookRepo.findRatingByBookAndUser.mockResolvedValue(5);
      fileWriteService.resolveBookFileWriteStatus.mockReturnValue({
        enabled: true,
        reason: null,
        writableFormats: ['mp3', 'm4b'],
        writableFields: [...AUDIO_BOOK_FILE_WRITE_FIELDS],
      });

      const result = await service.getDetail(9, user);

      expect(result.id).toBe(9);
      expect(result.communityRatings).toEqual([
        { provider: MetadataProviderKey.AMAZON, rating: 4.8, ratingCount: 104451, updatedAt: '2026-06-25T00:00:00.000Z' },
        { provider: MetadataProviderKey.HARDCOVER, rating: 4.25, ratingCount: 12345, updatedAt: '2026-06-24T00:00:00.000Z' },
      ]);
      expect(result.audioMetadata?.chapters).toEqual([
        { title: 'Part 01', startMs: 0 },
        { title: 'Part 02', startMs: 30_000 },
      ]);
      expect(result.files.map((file) => file.filename)).toEqual(['Part 01.mp3', 'Part 02.m4b']);
      expect(result.readStatus).toEqual({
        status: 'reading',
        source: 'manual',
        startedAt: '2026-01-03T00:00:00.000Z',
        finishedAt: null,
        updatedAt: '2026-01-04T00:00:00.000Z',
      });
      expect(result.files[0]?.role).toBe('primary');
      expect(result.collections).toEqual([{ id: 3, name: 'Favorites' }]);
      expect(result.lockedFields).toEqual(['title']);
      expect(result.comicMetadata).toEqual(expect.objectContaining({ issueNumber: '1', teams: ['House Atreides'] }));
      expect(result.rating).toBe(5);
      expect(result.providerIds.google).toBe('g1');
      expect(result.providerIds.librofm).toBe('9781234567890');
      expect(result.providerIds.kobo).toBe('beautiful-ugly-3');
      expect(result.providerIds.ranobedb).toBe('ranobe-detail');
      expect(result.fileWriteStatus).toEqual({
        enabled: true,
        reason: null,
        writableFormats: ['mp3', 'm4b'],
        writableFields: [...AUDIO_BOOK_FILE_WRITE_FIELDS],
      });
      expect(fileWriteService.resolveBookFileWriteStatus).toHaveBeenCalledWith(
        expect.objectContaining({ fileWriteEnabled: true }),
        expect.any(Array),
        100,
      );
    });

    describe('the issue a book is', () => {
      const magazine = {
        seriesId: 3,
        seriesName: 'Amazing Stories',
        seriesIndex: '7',
        unit: 'issue',
        volumeIndex: '2',
        displayOrder: 1,
        expectedBookCount: null,
        kind: 'periodical',
      };
      const bookSeries = { ...magazine, seriesId: 4, seriesName: 'Classics', seriesIndex: '12', volumeIndex: null, displayOrder: 0, kind: 'books' };

      async function detailWith(seriesMembershipRows: unknown[]) {
        const { service, bookRepo } = makeService();
        vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
        bookRepo.findById.mockResolvedValue({
          book: {
            books: { id: 9, libraryId: 7, primaryFileId: null, status: 'present', folderPath: '/books/a', addedAt: new Date('2026-01-01') },
            libraries: { name: 'Main', formatPriority: null },
            book_metadata: {
              title: 'Amazing Stories',
              publishedDate: '1928-07-01',
              publishedYear: 1928,
              publishedDatePrecision: 'month',
              issueEndDate: '1928-08-01',
              issueNumberEnd: '8',
              issueLabel: 'Summer',
              issueSpecial: true,
              seriesIndex: '12',
              seriesVolumeIndex: null,
            },
          },
          authorRows: [],
          genreRows: [],
          tagRows: [],
          fileRows: [],
          narratorRows: [],
          seriesMembershipRows,
          communityRatingRows: [],
        });
        bookRepo.findCollectionsByBookId.mockResolvedValue([]);
        return service.getDetail(9, makeUser());
      }

      it('has the number and volume of its place in the magazine, also when a book series comes first', async () => {
        const detail = await detailWith([bookSeries, magazine]);

        expect(detail.issue).toEqual({
          date: '1928-07-01',
          precision: 'month',
          endDate: '1928-08-01',
          number: '7',
          numberEnd: '8',
          volume: '2',
          label: 'Summer',
          special: true,
        });
        expect(detail.seriesMemberships.map((membership) => membership.kind)).toEqual(['books', 'periodical']);
      });

      it('is left out for a book of no magazine', async () => {
        expect(await detailWith([bookSeries])).not.toHaveProperty('issue');
      });
    });

    function mockAudiobookDetail(
      bookRepo: ReturnType<typeof makeService>['bookRepo'],
      fileRows: { id: number; updatedAt: Date; absolutePath: string; durationSeconds: number | null; sortOrder: number | null }[],
    ) {
      bookRepo.findById.mockResolvedValue({
        book: {
          books: {
            id: 21,
            libraryId: 3,
            primaryFileId: fileRows[0]!.id,
            status: 'present',
            folderPath: '/audio',
            addedAt: new Date('2026-02-01T00:00:00.000Z'),
          },
          libraries: { name: 'Main', formatPriority: null },
          book_metadata: { title: 'Tracks', chapters: null, durationSeconds: null },
        },
        authorRows: [],
        genreRows: [],
        tagRows: [],
        fileRows: fileRows.map((file) => ({
          ...file,
          format: 'mp3',
          role: 'content',
          sizeBytes: 10,
          createdAt: new Date('2026-02-01T00:00:00.000Z'),
        })),
        narratorRows: [],
        seriesMembershipRows: [],
        communityRatingRows: [],
      });
      bookRepo.findCollectionsByBookId.mockResolvedValue([]);
      bookRepo.findRatingByBookAndUser.mockResolvedValue(null);
    }

    it('synthesizes chapters in manifest track order while the file list keeps name order', async () => {
      const { service, bookRepo } = makeService();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      mockAudiobookDetail(bookRepo, [
        { id: 1, updatedAt: new Date('2026-01-01'), absolutePath: '/audio/Part 01.mp3', durationSeconds: 30, sortOrder: 2 },
        { id: 2, updatedAt: new Date('2026-01-01'), absolutePath: '/audio/Part 02.mp3', durationSeconds: 60, sortOrder: 1 },
        { id: 3, updatedAt: new Date('2026-01-01'), absolutePath: '/audio/Bonus.mp3', durationSeconds: 10, sortOrder: null },
      ]);

      const result = await service.getDetail(21, makeUser());

      expect(result.audioMetadata?.chapters).toEqual([
        { title: 'Part 02', startMs: 0 },
        { title: 'Part 01', startMs: 60_000 },
        { title: 'Bonus', startMs: 90_000 },
      ]);
      expect(result.files.map((file) => file.filename)).toEqual(['Bonus.mp3', 'Part 01.mp3', 'Part 02.mp3']);
      expect(result.audioMetadata).toMatchObject({ chaptersSource: 'tracks', chaptersUpdatedAt: null });
    });

    it('serves a stored chapter list cleaned for clients, with its source', async () => {
      const { service, bookRepo } = makeService();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      mockAudiobookDetail(bookRepo, [
        { id: 1, updatedAt: new Date('2026-01-01'), absolutePath: '/audio/Book.m4b', durationSeconds: 600, sortOrder: null },
      ]);
      const found = await bookRepo.findById(21);
      found.book.book_metadata = {
        title: 'Tracks',
        durationSeconds: 600,
        chapters: [
          { title: 'Later', startMs: 5_000, durationMs: 100 },
          { title: '', startMs: 0 },
          { title: 'Duplicate', startMs: 5_000 },
        ],
        chaptersSource: 'provider',
        chaptersUpdatedAt: new Date('2026-03-01T00:00:00.000Z'),
      };
      bookRepo.findById.mockResolvedValue(found);

      const result = await service.getDetail(21, makeUser());

      expect(result.audioMetadata).toMatchObject({
        chapters: [
          { title: 'Chapter 1', startMs: 0 },
          { title: 'Later', startMs: 5_000 },
        ],
        chaptersSource: 'provider',
        chaptersUpdatedAt: '2026-03-01T00:00:00.000Z',
      });
    });

    it('corrects an old doubled total on read while respecting metadata locks and custom durations', async () => {
      const { service, bookRepo } = makeService();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      mockAudiobookDetail(bookRepo, [
        { id: 1, updatedAt: new Date(), absolutePath: 'Book.mp3', durationSeconds: 600, sortOrder: 0 },
        { id: 2, updatedAt: new Date(), absolutePath: 'Book.opus', durationSeconds: 600, sortOrder: 1 },
      ]);
      const found = await bookRepo.findById(21);
      found.fileRows[1].format = 'opus';
      const metadata = found.book.book_metadata;
      metadata.durationSeconds = 1200;
      expect((await service.getDetail(21, makeUser())).audioMetadata?.durationSeconds).toBe(600);
      metadata.lockedFields = ['durationSeconds'];
      expect((await service.getDetail(21, makeUser())).audioMetadata?.durationSeconds).toBe(1200);
      metadata.lockedFields = [];
      metadata.durationSeconds = 610;
      expect((await service.getDetail(21, makeUser())).audioMetadata?.durationSeconds).toBe(610);
    });

    it('does not synthesize chapters while any track duration is unknown', async () => {
      const { service, bookRepo } = makeService();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);

      for (const unknown of [null, 0]) {
        mockAudiobookDetail(bookRepo, [
          { id: 1, updatedAt: new Date('2026-01-01'), absolutePath: '/audio/Part 01.mp3', durationSeconds: 30, sortOrder: null },
          { id: 2, updatedAt: new Date('2026-01-01'), absolutePath: '/audio/Part 02.mp3', durationSeconds: unknown, sortOrder: null },
          { id: 3, updatedAt: new Date('2026-01-01'), absolutePath: '/audio/Part 03.mp3', durationSeconds: 20, sortOrder: null },
        ]);

        const result = await service.getDetail(21, makeUser());

        expect(result.audioMetadata?.chapters).toBeNull();
      }
    });

    function mockReadAlongDetail(
      bookRepo: ReturnType<typeof makeService>['bookRepo'],
      overlay: { mediaOverlayDurationSeconds: number | null; mediaOverlayCheckedAt: Date | null },
    ) {
      mockStat.mockResolvedValue({ size: 10, mtimeMs: 1_790_000_000_000.25 } as Awaited<ReturnType<typeof stat>>);
      bookRepo.findAudioTimeline.mockResolvedValue(null);
      const detail = {
        book: {
          books: {
            id: 31,
            libraryId: 3,
            primaryFileId: 300,
            status: 'present',
            folderPath: '/books/me-talk',
            addedAt: new Date('2026-02-01T00:00:00.000Z'),
          },
          libraries: { name: 'Main', formatPriority: null },
          book_metadata: { title: 'Me Talk Pretty One Day', chapters: null, durationSeconds: null },
        },
        authorRows: [],
        genreRows: [],
        tagRows: [],
        fileRows: [
          {
            id: 300,
            format: 'epub',
            role: 'primary',
            sizeBytes: 10,
            updatedAt: new Date('2026-01-01'),
            absolutePath: '/books/me-talk/readaloud.epub',
            createdAt: new Date('2026-02-01T00:00:00.000Z'),
            durationSeconds: null,
            mediaOverlayAvailable: true,
            ...overlay,
          },
          {
            id: 301,
            format: 'm4b',
            role: 'content',
            sizeBytes: 20,
            updatedAt: new Date('2026-01-01'),
            absolutePath: '/books/me-talk/audiobook.m4b',
            createdAt: new Date('2026-02-01T00:00:00.000Z'),
            durationSeconds: 21103,
            mediaOverlayAvailable: false,
            mediaOverlayDurationSeconds: null,
            mediaOverlayCheckedAt: null,
          },
        ],
        narratorRows: [],
        seriesMembershipRows: [],
        communityRatingRows: [],
      };
      bookRepo.findById.mockResolvedValue(detail);
      bookRepo.findAudioEbookProgressSyncFiles.mockResolvedValue({ files: detail.fileRows, primaryFileId: 300 });
      bookRepo.findCollectionsByBookId.mockResolvedValue([]);
      bookRepo.findRatingByBookAndUser.mockResolvedValue(null);
    }

    it('defers timeline analysis for opted-in details and resolves it through the sync status read', async () => {
      const { service, bookRepo } = makeService();
      const user = makeUser();
      const verifyAccess = vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      mockReadAlongDetail(bookRepo, { mediaOverlayDurationSeconds: 13203.4, mediaOverlayCheckedAt: new Date('2026-09-30T00:00:00.000Z') });
      mockReadAudioTimelineSeconds.mockResolvedValue(21090);

      const detail = await service.getDetail(31, user, { deferReadAloudSync: true });

      expect(detail.readAloudSyncDeferred).toBe(true);
      expect(detail.files.find((file) => file.id === 300)?.mediaOverlay).toEqual({ available: true, durationSeconds: 13203.4 });
      expect(mockReadAudioTimelineSeconds).not.toHaveBeenCalled();
      expect(bookRepo.findAudioTimeline).not.toHaveBeenCalled();

      const status = await service.getReadAloudSync(31, user);

      expect(verifyAccess).toHaveBeenLastCalledWith(31, user);
      expect(bookRepo.findReadAloudSyncMode).toHaveBeenLastCalledWith(user.id, 31);
      expect(status).toMatchObject({ overlayDurationSeconds: 21090, state: 'enabled' });
      expect(mockReadAudioTimelineSeconds).toHaveBeenCalledTimes(1);

      const legacyDetail = await service.getDetail(31, user);
      expect(legacyDetail).not.toHaveProperty('readAloudSyncDeferred');
      expect(legacyDetail.readAloudSync).toEqual(status);
    });

    describe('answering an edit of a read-along book', () => {
      function setup() {
        const audiobookEbookProgressSync = { supportsGeneratedSync: vi.fn().mockResolvedValue(true) };
        const context = makeService({ audiobookEbookProgressSync });
        vi.spyOn(context.service, 'verifyBookAccess').mockResolvedValue(undefined);
        mockReadAlongDetail(context.bookRepo, { mediaOverlayDurationSeconds: 13203.4, mediaOverlayCheckedAt: new Date('2026-09-30T00:00:00.000Z') });
        mockReadAudioTimelineSeconds.mockResolvedValue(21090);
        return { ...context, audiobookEbookProgressSync };
      }

      it.each<[string, (service: BookService, user: RequestUser) => Promise<unknown>]>([
        ['its metadata', (service, user) => service.updateMetadata(31, { publisher: 'Little, Brown' }, user)],
        ['its metadata and locks', (service, user) => service.updateMetadataAndLocks(31, { metadata: { pageCount: 272 }, lockedFields: [] }, user)],
        ['its locks', (service, user) => service.updateMetadataLocks(31, [], user)],
        ['the date it was added', (service, user) => service.updateAddedAt(31, { addedAt: '2020-06-15' }, user)],
        ['a rating', (service, user) => service.updatePersonalRating(31, 4, user)],
        ['a note', (service, user) => service.updatePersonalNote(31, { note: 'Read aloud on the train' }, user)],
      ])('does not analyse the EPUB when %s changes', async (_edit, edit) => {
        const { service, bookRepo, audiobookEbookProgressSync } = setup();

        const answer = (await edit(service, makeUser())) as Record<string, unknown>;

        expect(answer.book ?? answer).toMatchObject({ id: 31, readAloudSyncDeferred: true });
        expect(bookRepo.findAudioTimeline).not.toHaveBeenCalled();
        expect(mockReadAudioTimelineSeconds).not.toHaveBeenCalled();
        expect(audiobookEbookProgressSync.supportsGeneratedSync).not.toHaveBeenCalled();
      });

      it('still answers in full when its read-along sync is switched', async () => {
        const { service, audiobookEbookProgressSync } = setup();

        const detail = await service.updateReadAloudSyncMode(31, 'auto', makeUser());

        expect(detail).not.toHaveProperty('readAloudSyncDeferred');
        expect(detail.readAloudSync).toMatchObject({ overlayDurationSeconds: 21090, state: 'enabled' });
        expect(audiobookEbookProgressSync.supportsGeneratedSync).toHaveBeenCalledTimes(1);
      });
    });

    describe('from timings saved without a read-along', () => {
      const ALIGNED_AT = new Date('2026-03-01T00:00:00.000Z');

      async function statusOf(params: {
        alignment: { current: boolean } | null;
        mode?: string;
        keepReadAlong?: boolean;
        audioSeconds?: number | null;
      }) {
        const alignmentStatus = vi.fn().mockResolvedValue(params.alignment && { ...params.alignment, alignedAt: ALIGNED_AT });
        const audiobookEbookProgressSync = { supportsGeneratedSync: vi.fn().mockResolvedValue(null), alignmentStatus };
        const { service, bookRepo } = makeService({ audiobookEbookProgressSync });
        vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
        mockReadAlongDetail(
          bookRepo,
          params.keepReadAlong
            ? { mediaOverlayDurationSeconds: 15000, mediaOverlayCheckedAt: new Date('2026-09-30T00:00:00.000Z') }
            : { mediaOverlayAvailable: false, mediaOverlayDurationSeconds: null, mediaOverlayCheckedAt: new Date('2026-09-30T00:00:00.000Z') },
        );
        mockReadAudioTimelineSeconds.mockResolvedValue(15000);
        const { files, primaryFileId } = await bookRepo.findAudioEbookProgressSyncFiles(31);
        if (params.audioSeconds !== undefined) files[1].durationSeconds = params.audioSeconds;
        bookRepo.findAudioEbookProgressSyncFiles.mockResolvedValue({ files, primaryFileId });
        bookRepo.findReadAloudSyncMode.mockResolvedValue(params.mode ?? 'auto');
        return (await service.getDetail(31, makeUser())).readAloudSync;
      }

      it('is on, and says where it comes from', async () => {
        await expect(statusOf({ alignment: { current: true } })).resolves.toMatchObject({
          state: 'enabled',
          unavailableReason: null,
          source: 'alignment',
          overlayFileId: null,
        });
      });

      it('keeps a reader who switched it off, off', async () => {
        await expect(statusOf({ alignment: { current: true }, mode: 'disabled' })).resolves.toMatchObject({ state: 'disabled', source: 'alignment' });
      });

      it('says the files changed rather than going quiet', async () => {
        await expect(statusOf({ alignment: { current: false } })).resolves.toMatchObject({
          state: 'unavailable',
          unavailableReason: 'source_changed',
          source: 'alignment',
        });
      });

      it('takes over from a read-along that cannot be mapped to the audiobook', async () => {
        await expect(statusOf({ alignment: { current: true }, keepReadAlong: true })).resolves.toMatchObject({
          state: 'enabled',
          source: 'alignment',
        });
        await expect(statusOf({ alignment: { current: false }, keepReadAlong: true })).resolves.toMatchObject({
          state: 'unavailable',
          unavailableReason: 'duration_mismatch',
          source: 'read_along',
        });
      });

      it('is absent for a book never aligned', async () => {
        await expect(statusOf({ alignment: null })).resolves.toMatchObject({ state: 'unavailable', source: null });
      });
    });

    it('inspects a read-along EPUB again once its check is cleared, and bridges to the audiobook with the fresh duration', async () => {
      const { service, bookRepo } = makeService();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      mockReadAlongDetail(bookRepo, { mediaOverlayDurationSeconds: null, mediaOverlayCheckedAt: null });
      const inspected = {
        mediaOverlayAvailable: true,
        mediaOverlayDurationSeconds: 21103.35,
        mediaOverlayCheckedAt: new Date('2026-10-01T00:00:00.000Z'),
      };
      mockInspectMediaOverlayFields.mockResolvedValueOnce(inspected);
      mockReadAudioTimelineSeconds.mockResolvedValue(21103.35);

      const result = await service.getDetail(31, makeUser());

      expect(mockInspectMediaOverlayFields).toHaveBeenCalledTimes(1);
      expect(mockInspectMediaOverlayFields).toHaveBeenCalledWith('/books/me-talk/readaloud.epub', 'epub', expect.any(Function));
      expect(bookRepo.updateBookFile).toHaveBeenCalledWith(300, inspected);
      expect(result.files.find((file) => file.id === 300)?.mediaOverlay).toEqual({ available: true, durationSeconds: 21103.35 });
      expect(result.readAloudSync).toEqual(
        expect.objectContaining({
          overlayFileId: 300,
          audioDurationSeconds: 21103,
          overlayDurationSeconds: 21103.35,
          state: 'enabled',
          unavailableReason: null,
        }),
      );
    });

    it.each([
      ['an audio timeline that cannot be measured', null, 'unavailable', 'missing_duration'],
      ['an audio timeline close to the audiobook', 21103.35, 'enabled', null],
      ['an audio timeline far from the audiobook', 15000, 'unavailable', 'duration_mismatch'],
    ] as const)('judges a checked read-along EPUB with %s without opening it again', async (_case, timelineSeconds, state, unavailableReason) => {
      const { service, bookRepo } = makeService();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      mockReadAlongDetail(bookRepo, { mediaOverlayDurationSeconds: 21103.35, mediaOverlayCheckedAt: new Date('2026-09-30T00:00:00.000Z') });
      mockReadAudioTimelineSeconds.mockResolvedValue(timelineSeconds);

      const result = await service.getDetail(31, makeUser());

      expect(mockInspectMediaOverlayFields).not.toHaveBeenCalled();
      expect(bookRepo.updateBookFile).not.toHaveBeenCalled();
      expect(mockReadAudioTimelineSeconds).toHaveBeenCalledWith('/books/me-talk/readaloud.epub');
      expect(result.files.find((file) => file.id === 300)?.mediaOverlay).toEqual({ available: true, durationSeconds: 21103.35 });
      expect(result.readAloudSync).toEqual(expect.objectContaining({ overlayDurationSeconds: timelineSeconds, state, unavailableReason }));
    });

    it('enables sync for an EPUB whose clipped sentences cover less than the audiobook but whose audio spans all of it', async () => {
      const { service, bookRepo } = makeService();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      mockReadAlongDetail(bookRepo, { mediaOverlayDurationSeconds: 13203.4, mediaOverlayCheckedAt: new Date('2026-09-30T00:00:00.000Z') });
      mockReadAudioTimelineSeconds.mockResolvedValue(21090);

      const result = await service.getDetail(31, makeUser());

      expect(result.files.find((file) => file.id === 300)?.mediaOverlay).toEqual({ available: true, durationSeconds: 13203.4 });
      expect(result.readAloudSync).toEqual(
        expect.objectContaining({ audioDurationSeconds: 21103, overlayDurationSeconds: 21090, state: 'enabled', unavailableReason: null }),
      );
    });

    it('stores a measured audio timeline against the file size and mtime it was read at', async () => {
      const { service, bookRepo } = makeService();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      mockReadAlongDetail(bookRepo, { mediaOverlayDurationSeconds: 21103.35, mediaOverlayCheckedAt: new Date('2026-09-30T00:00:00.000Z') });
      mockReadAudioTimelineSeconds.mockResolvedValue(21090);

      await service.getDetail(31, makeUser());

      expect(bookRepo.findAudioTimeline).toHaveBeenCalledWith(300);
      expect(bookRepo.saveAudioTimeline).toHaveBeenCalledWith({ fileId: 300, sizeBytes: 10, mtimeMs: 1_790_000_000_000.25, totalSeconds: 21090 });
    });

    it.each([
      ['a measured length', 21090, 'enabled', null],
      ['no audio found when it was measured', null, 'unavailable', 'missing_duration'],
    ] as const)(
      'answers from a stored audio timeline with %s while the file is unchanged, without opening it',
      async (_case, totalSeconds, state, unavailableReason) => {
        const { service, bookRepo } = makeService();
        vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
        mockReadAlongDetail(bookRepo, { mediaOverlayDurationSeconds: 21103.35, mediaOverlayCheckedAt: new Date('2026-09-30T00:00:00.000Z') });
        bookRepo.findAudioTimeline.mockResolvedValue({
          fileId: 300,
          sizeBytes: 10,
          mtimeMs: 1_790_000_000_000.25,
          totalSeconds,
          measuredAt: new Date('2026-10-01T00:00:00.000Z'),
        });

        const result = await service.getDetail(31, makeUser());

        expect(mockReadAudioTimelineSeconds).not.toHaveBeenCalled();
        expect(bookRepo.saveAudioTimeline).not.toHaveBeenCalled();
        expect(result.readAloudSync).toEqual(expect.objectContaining({ overlayDurationSeconds: totalSeconds, state, unavailableReason }));
      },
    );

    it.each([
      ['size', { sizeBytes: 9, mtimeMs: 1_790_000_000_000.25 }],
      ['mtime', { sizeBytes: 10, mtimeMs: 1_790_000_000_000 }],
    ] as const)('measures again when the file %s differs from the stored audio timeline', async (_case, stored) => {
      const { service, bookRepo } = makeService();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      mockReadAlongDetail(bookRepo, { mediaOverlayDurationSeconds: 21103.35, mediaOverlayCheckedAt: new Date('2026-09-30T00:00:00.000Z') });
      bookRepo.findAudioTimeline.mockResolvedValue({ fileId: 300, ...stored, totalSeconds: 15000, measuredAt: new Date('2026-10-01T00:00:00.000Z') });
      mockReadAudioTimelineSeconds.mockResolvedValue(21090);

      const result = await service.getDetail(31, makeUser());

      expect(mockReadAudioTimelineSeconds).toHaveBeenCalledWith('/books/me-talk/readaloud.epub');
      expect(bookRepo.saveAudioTimeline).toHaveBeenCalledWith({ fileId: 300, sizeBytes: 10, mtimeMs: 1_790_000_000_000.25, totalSeconds: 21090 });
      expect(result.readAloudSync).toEqual(expect.objectContaining({ overlayDurationSeconds: 21090, state: 'enabled' }));
    });

    it('still answers with the measured audio timeline when storing it fails', async () => {
      const { service, bookRepo } = makeService();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      mockReadAlongDetail(bookRepo, { mediaOverlayDurationSeconds: 21103.35, mediaOverlayCheckedAt: new Date('2026-09-30T00:00:00.000Z') });
      mockReadAudioTimelineSeconds.mockResolvedValue(21090);
      bookRepo.saveAudioTimeline.mockRejectedValueOnce(new Error('connection terminated'));

      const result = await service.getDetail(31, makeUser());

      expect(result.readAloudSync).toEqual(expect.objectContaining({ overlayDurationSeconds: 21090, state: 'enabled' }));
    });

    it('reports a missing duration, and still answers, when the EPUB audio timeline cannot be read', async () => {
      const { service, bookRepo } = makeService();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      mockReadAlongDetail(bookRepo, { mediaOverlayDurationSeconds: 21103.35, mediaOverlayCheckedAt: new Date('2026-09-30T00:00:00.000Z') });
      mockReadAudioTimelineSeconds.mockRejectedValue(new Error('end of central directory not found'));

      const result = await service.getDetail(31, makeUser());

      expect(result.readAloudSync).toEqual(expect.objectContaining({ state: 'unavailable', unavailableReason: 'missing_duration' }));
    });

    it('preserves null personal detail fields when no user-specific state exists', async () => {
      const { service, bookRepo, userBookStatusService, comicMetadataService } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      bookRepo.findById.mockResolvedValue({
        book: {
          books: {
            id: 12,
            libraryId: 3,
            primaryFileId: 400,
            status: 'present',
            folderPath: '/books/foundation',
            addedAt: new Date('2026-02-01T00:00:00.000Z'),
          },
          libraries: { name: 'Main', formatPriority: null },
          book_metadata: {
            title: 'Foundation',
            subtitle: null,
            description: null,
            isbn10: null,
            isbn13: null,
            publisher: null,
            publishedYear: null,
            language: null,
            pageCount: null,
            seriesName: null,
            seriesIndex: null,
            rating: null,
            coverSource: null,
            lockedFields: null,
            googleBooksId: null,
            goodreadsId: null,
            amazonId: null,
            hardcoverId: null,
            openLibraryId: null,
            itunesId: null,
            audibleId: null,
            koboId: null,
            comicvineId: null,
            ranobedbId: null,
            chapters: null,
            durationSeconds: null,
            abridged: null,
            lastWrittenAt: null,
            metadataScore: null,
          },
        },
        authorRows: [{ id: 2, name: 'Isaac Asimov', sortName: 'Asimov, Isaac' }],
        genreRows: [{ name: 'Sci-Fi' }],
        tagRows: [],
        fileRows: [
          {
            id: 400,
            format: 'epub',
            role: 'content',
            sizeBytes: 42,
            updatedAt: new Date('2026-01-01'),
            absolutePath: '/books/foundation.epub',
            createdAt: new Date('2026-02-01T00:00:00.000Z'),
            durationSeconds: null,
          },
        ],
        narratorRows: [],
        seriesMembershipRows: [],
        communityRatingRows: [],
      });
      userBookStatusService.findOne.mockResolvedValue(null);
      comicMetadataService.findByBookId.mockResolvedValue(null);
      bookRepo.findCollectionsByBookId.mockResolvedValue([]);
      bookRepo.findRatingByBookAndUser.mockResolvedValue(null);

      const result = await service.getDetail(12, user);

      expect(result.readStatus).toBeNull();
      expect(result.rating).toBeNull();
      expect(result.cawpile).toBeNull();
      expect(result.communityRatings).toEqual([]);
      expect(result.audioMetadata).toBeNull();
      expect(result.collections).toEqual([]);
      expect(result.comicMetadata).toBeNull();
      expect(result.lockedFields).toEqual([]);
      expect(result.formatPriority).toEqual([]);
      expect(result.fileWriteStatus).toEqual({ enabled: false, reason: 'library_disabled', writableFormats: [], writableFields: [] });
      expect(result.files).toEqual([
        expect.objectContaining({
          id: 400,
          role: 'primary',
          filename: 'foundation.epub',
        }),
      ]);
    });

    it('always sends the edition name and first published year, null when unset', async () => {
      const { service, bookRepo, userBookStatusService, comicMetadataService } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      userBookStatusService.findOne.mockResolvedValue(null);
      comicMetadataService.findByBookId.mockResolvedValue(null);
      bookRepo.findCollectionsByBookId.mockResolvedValue([]);
      bookRepo.findRatingByBookAndUser.mockResolvedValue(null);
      const found = (metadata: Record<string, unknown>) => ({
        book: {
          books: { id: 12, libraryId: 3, primaryFileId: null, status: 'present', folderPath: '/books/dune', addedAt: new Date('2026-02-01') },
          libraries: { name: 'Main', formatPriority: null },
          book_metadata: { title: 'Dune', lockedFields: null, chapters: null, ...metadata },
        },
        authorRows: [],
        genreRows: [],
        tagRows: [],
        fileRows: [],
        narratorRows: [],
        seriesMembershipRows: [],
        communityRatingRows: [],
      });

      bookRepo.findById.mockResolvedValueOnce(found({}));
      const unset = await service.getDetail(12, user);
      bookRepo.findById.mockResolvedValueOnce(found({ editionName: 'Full Cast', originalPublishedYear: 1965 }));
      const set = await service.getDetail(12, user);

      expect(Object.keys(unset)).toEqual(expect.arrayContaining(['editionName', 'originalPublishedYear']));
      expect(unset.editionName).toBeNull();
      expect(unset.originalPublishedYear).toBeNull();
      expect(JSON.parse(JSON.stringify(unset))).toMatchObject({ editionName: null, originalPublishedYear: null });
      expect(set).toMatchObject({ editionName: 'Full Cast', originalPublishedYear: 1965 });
    });

    it('sends the caller’s CAWPILE scores beside the stars', async () => {
      const { service, bookRepo, userBookStatusService, comicMetadataService } = makeService();
      const user = makeUser({ id: 42 });
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      userBookStatusService.findOne.mockResolvedValue(null);
      comicMetadataService.findByBookId.mockResolvedValue(null);
      bookRepo.findCollectionsByBookId.mockResolvedValue([]);
      bookRepo.findRatingByBookAndUser.mockResolvedValue(4);
      bookRepo.findCawpileByBookAndUser.mockResolvedValue(CAWPILE_RATING);
      bookRepo.findById.mockResolvedValue({
        book: {
          books: { id: 12, libraryId: 3, primaryFileId: null, status: 'present', folderPath: '/books/dune', addedAt: new Date('2026-02-01') },
          libraries: { name: 'Main', formatPriority: null },
          book_metadata: { title: 'Dune', lockedFields: null, chapters: null },
        },
        authorRows: [],
        genreRows: [],
        tagRows: [],
        fileRows: [],
        narratorRows: [],
        seriesMembershipRows: [],
        communityRatingRows: [],
      });

      const detail = await service.getDetail(12, user);

      expect(bookRepo.findCawpileByBookAndUser).toHaveBeenCalledWith(12, 42);
      expect(detail).toMatchObject({ rating: 4, cawpile: CAWPILE_RATING });
    });

    it('returns narrators for a read-along EPUB without audio files, leaving out stored audio details', async () => {
      const { service, bookRepo, userBookStatusService, comicMetadataService } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      bookRepo.findById.mockResolvedValue({
        book: {
          books: {
            id: 12,
            libraryId: 3,
            primaryFileId: 400,
            status: 'present',
            folderPath: '/books/foundation',
            addedAt: new Date('2026-02-01T00:00:00.000Z'),
          },
          libraries: { name: 'Main', formatPriority: null },
          book_metadata: {
            title: 'Foundation',
            subtitle: null,
            description: null,
            isbn10: null,
            isbn13: null,
            publisher: null,
            publishedYear: null,
            language: null,
            pageCount: null,
            seriesName: null,
            seriesIndex: null,
            rating: null,
            coverSource: null,
            lockedFields: null,
            googleBooksId: null,
            goodreadsId: null,
            amazonId: null,
            hardcoverId: null,
            openLibraryId: null,
            itunesId: null,
            audibleId: null,
            koboId: null,
            comicvineId: null,
            ranobedbId: null,
            chapters: [{ title: 'Chapter 1', startMs: 0 }],
            durationSeconds: 7200,
            abridged: true,
            lastWrittenAt: null,
            metadataScore: null,
          },
        },
        authorRows: [{ id: 2, name: 'Isaac Asimov', sortName: 'Asimov, Isaac' }],
        genreRows: [{ name: 'Sci-Fi' }],
        tagRows: [],
        fileRows: [
          {
            id: 400,
            format: 'epub',
            role: 'content',
            sizeBytes: 42,
            updatedAt: new Date('2026-01-01'),
            absolutePath: '/books/foundation.epub',
            createdAt: new Date('2026-02-01T00:00:00.000Z'),
            durationSeconds: null,
            mediaOverlayAvailable: true,
            mediaOverlayDurationSeconds: 3600,
          },
        ],
        narratorRows: [{ id: 4, name: 'Simon Vance', sortName: 'Vance, Simon' }],
        seriesMembershipRows: [],
        communityRatingRows: [],
      });
      userBookStatusService.findOne.mockResolvedValue(null);
      comicMetadataService.findByBookId.mockResolvedValue(null);
      bookRepo.findCollectionsByBookId.mockResolvedValue([]);
      bookRepo.findRatingByBookAndUser.mockResolvedValue(null);

      const result = await service.getDetail(12, user);

      expect(result.audioMetadata).toEqual({
        narrators: [{ id: 4, name: 'Simon Vance', sortName: 'Vance, Simon', displayOrder: 0 }],
        durationSeconds: null,
        abridged: false,
        chapters: null,
        chaptersSource: null,
        chaptersUpdatedAt: null,
      });
    });

    it('loads tagged Opus metadata from the primary file through the real reader (#1447)', async () => {
      const { mkdtemp, rm } = await vi.importActual<typeof import('fs/promises')>('fs/promises');
      const { createRequire } = await import('module');
      const { execFileSync } = await import('child_process');
      const { extractAudioMetadata: readAudio } = await vi.importActual<typeof import('../metadata/extractors/audio.extractor')>(
        '../metadata/extractors/audio.extractor',
      );
      const requirePackage = createRequire(import.meta.url);
      const ffmpeg = (requirePackage('@ffmpeg-installer/ffmpeg') as { path: string }).path;
      const directory = await mkdtemp(join(tmpdir(), 'bookorbit-opus-file-metadata-'));
      try {
        const absolutePath = join(directory, 'blinkist-style.opus');
        execFileSync(
          ffmpeg,
          [
            '-v',
            'error',
            '-y',
            '-f',
            'lavfi',
            '-i',
            'sine=frequency=440:duration=1.25',
            '-c:a',
            'libopus',
            '-metadata',
            'title=Track title',
            '-metadata',
            'album=Test audiobook',
            '-metadata',
            'artist=Test Author',
            '-metadata',
            'composer=Test Narrator',
            '-metadata',
            'description=Regression description',
            '-metadata',
            'publisher=Test Publisher',
            '-metadata',
            'language=eng',
            '-metadata',
            'date=2024-03-21',
            '-metadata',
            'genre=Nonfiction',
            absolutePath,
          ],
          { timeout: 10_000 },
        );
        const { service, bookRepo } = makeService();
        const user = makeUser();
        const access = vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
        bookRepo.findPrimaryFile.mockResolvedValue({ absolutePath, format: 'opus' });
        mockExtractAudioMetadata.mockImplementation(readAudio);

        await expect(service.getMetadataFromFile(5, user)).resolves.toMatchObject({
          title: 'Test audiobook',
          authors: ['Test Author'],
          narrators: ['Test Narrator'],
          description: 'Regression description',
          publisher: 'Test Publisher',
          language: 'eng',
          publishedDate: '2024-03-21',
          publishedYear: 2024,
          genres: ['Nonfiction'],
          durationSeconds: 1,
        });
        expect(access).toHaveBeenCalledWith(5, user);
        expect(mockExtractAudioMetadata).toHaveBeenCalledWith(absolutePath);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    });

    it('getMetadataFromFile handles missing or unsupported primary files', async () => {
      const { service, bookRepo } = makeService();
      const user = makeUser();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      bookRepo.findPrimaryFile
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ updatedAt: new Date('2026-01-01'), absolutePath: '/books/a.bin', format: null });

      await expect(service.getMetadataFromFile(1, user)).rejects.toThrow(NotFoundException);
      await expect(service.getMetadataFromFile(1, user)).resolves.toEqual({});
    });

    it('getIsbnCandidates reads the primary file through metadata extraction', async () => {
      const candidates = {
        readable: true,
        candidates: [{ isbn13: '9780306406157', isbn10: '0306406152', edition: 'ebook', context: 'eISBN 978-0-306-40615-7' }],
      };
      const metadataExtraction = { findIsbnCandidates: vi.fn().mockResolvedValue(candidates) };
      const { service, bookRepo } = makeService({ metadataExtraction });
      const user = makeUser();
      const access = vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      bookRepo.findPrimaryFile.mockResolvedValue({ updatedAt: new Date('2026-01-01'), absolutePath: '/books/dune.epub', format: 'epub' });

      await expect(service.getIsbnCandidates(3, user)).resolves.toEqual(candidates);
      expect(access).toHaveBeenCalledWith(3, user);
      expect(metadataExtraction.findIsbnCandidates).toHaveBeenCalledWith('/books/dune.epub', 'epub');
    });

    it('getIsbnCandidates rejects a book without a primary file and reports a file without a format as unreadable', async () => {
      const metadataExtraction = { findIsbnCandidates: vi.fn() };
      const { service, bookRepo } = makeService({ metadataExtraction });
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      bookRepo.findPrimaryFile
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ updatedAt: new Date('2026-01-01'), absolutePath: '/books/a.bin', format: null });

      await expect(service.getIsbnCandidates(1, makeUser())).rejects.toThrow(NotFoundException);
      await expect(service.getIsbnCandidates(1, makeUser())).resolves.toEqual({ readable: false, candidates: [] });
      expect(metadataExtraction.findIsbnCandidates).not.toHaveBeenCalled();
    });

    it('getMetadataFromFile returns an empty object for unsupported but known file formats', async () => {
      const { service, bookRepo } = makeService();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      bookRepo.findPrimaryFile.mockResolvedValue({ updatedAt: new Date('2026-01-01'), absolutePath: '/books/archive.azw3', format: 'azw3' });

      await expect(service.getMetadataFromFile(5, makeUser())).resolves.toEqual({});
    });

    it('maps epub metadata to update payload shape', async () => {
      const { service, bookRepo } = makeService();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      bookRepo.findPrimaryFile.mockResolvedValue({ updatedAt: new Date('2026-01-01'), absolutePath: '/books/dune.epub', format: 'epub' });
      mockExtractEpubMetadata.mockResolvedValue({
        title: 'Dune',
        subtitle: 'Book One',
        description: 'Desc',
        publisher: 'Ace',
        publishedYear: 1965,
        language: 'en',
        pageCount: 412,
        isbn10: '0441172717',
        isbn13: '9780441172719',
        seriesName: 'Dune',
        seriesIndex: 1,
        googleBooksId: 'google-file',
        ranobedbId: 'ranobe-file',
        authors: [{ name: 'Frank Herbert', sortName: null }],
        genres: ['Sci-Fi'],
        tags: [],
      } as never);

      await expect(service.getMetadataFromFile(5, makeUser())).resolves.toEqual(
        expect.objectContaining({
          title: 'Dune',
          subtitle: 'Book One',
          pageCount: 412,
          googleBooksId: 'google-file',
          ranobedbId: 'ranobe-file',
          authors: ['Frank Herbert'],
          genres: ['Sci-Fi'],
        }),
      );
    });

    it('maps audio file metadata to update payload shape', async () => {
      const { service, bookRepo } = makeService();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      bookRepo.findPrimaryFile.mockResolvedValue({ updatedAt: new Date('2026-01-01'), absolutePath: '/books/project-hail-mary.m4b', format: 'm4b' });
      mockExtractAudioMetadata.mockResolvedValue({
        title: 'Project Hail Mary',
        subtitle: null,
        description: 'A lone astronaut saves the day.',
        publisher: 'Audible Studios',
        publishedYear: 2021,
        language: 'eng',
        seriesName: null,
        seriesIndex: null,
        authors: [{ name: 'Andy Weir', sortName: null }],
        genres: ['Science Fiction'],
        audibleId: 'B08G9PRS1K',
        narrators: ['Ray Porter'],
        durationSeconds: 57600,
        chapters: [{ title: 'Chapter 1', startMs: 0 }],
        coverBytes: Buffer.from('cover'),
      });

      await expect(service.getMetadataFromFile(5, makeUser())).resolves.toEqual({
        title: 'Project Hail Mary',
        description: 'A lone astronaut saves the day.',
        publisher: 'Audible Studios',
        publishedYear: 2021,
        language: 'eng',
        authors: ['Andy Weir'],
        genres: ['Science Fiction'],
        audibleId: 'B08G9PRS1K',
        narrators: ['Ray Porter'],
        durationSeconds: 57600,
      });
    });

    it('returns an empty object when audio extraction finds no usable tags', async () => {
      const { service, bookRepo } = makeService();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      bookRepo.findPrimaryFile.mockResolvedValue({ updatedAt: new Date('2026-01-01'), absolutePath: '/books/empty.m4b', format: 'm4b' });
      mockExtractAudioMetadata.mockResolvedValue({
        title: null,
        subtitle: null,
        description: null,
        publisher: null,
        publishedYear: null,
        language: null,
        seriesName: null,
        seriesIndex: null,
        authors: [],
        genres: [],
        audibleId: null,
        narrators: [],
        durationSeconds: null,
        chapters: [],
        coverBytes: null,
      });

      await expect(service.getMetadataFromFile(5, makeUser())).resolves.toEqual({});
    });

    it('maps pdf metadata and emits parser warnings', async () => {
      const { service, bookRepo } = makeService();
      const warnSpy = vi.spyOn((service as unknown as { logger: { warn: (message: string) => void } }).logger, 'warn').mockImplementation();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      bookRepo.findPrimaryFile.mockResolvedValue({ updatedAt: new Date('2026-01-01'), absolutePath: '/books/doc.pdf', format: 'pdf' });
      mockParsePdfFile.mockImplementation(
        (
          _path: string,
          options: {
            onWarning: (warning: { code: string; updatedAt: Date; absolutePath: string; errorClass?: string; errorMessage?: string }) => void;
          },
        ) => {
          options.onWarning({
            code: 'parse-warning',
            updatedAt: new Date('2026-01-01'),
            absolutePath: '/books/doc.pdf',
            errorClass: 'ParseWarning',
            errorMessage: 'metadata truncated',
          });
          return {
            title: 'PDF Title',
            publisher: 'Pub',
            pageCount: 10,
            ranobedbId: 'pdf-ranobe',
            authors: [{ name: 'Author One', sortName: null }],
            genres: ['Tech'],
          } as never;
        },
      );

      await expect(service.getMetadataFromFile(5, makeUser())).resolves.toEqual(
        expect.objectContaining({
          title: 'PDF Title',
          publisher: 'Pub',
          pageCount: 10,
          ranobedbId: 'pdf-ranobe',
          authors: ['Author One'],
          genres: ['Tech'],
        }),
      );
      expect(warnSpy).toHaveBeenCalled();
    });

    it('maps mobi, comic archive, and fb2 metadata formats', async () => {
      const { service, bookRepo } = makeService();
      vi.spyOn(service, 'verifyBookAccess').mockResolvedValue(undefined);
      bookRepo.findPrimaryFile
        .mockResolvedValueOnce({ updatedAt: new Date('2026-01-01'), absolutePath: '/books/dune.mobi', format: 'mobi' })
        .mockResolvedValueOnce({ updatedAt: new Date('2026-01-01'), absolutePath: '/books/comic.cbr', format: 'cbr' })
        .mockResolvedValueOnce({ updatedAt: new Date('2026-01-01'), absolutePath: '/books/novel.fb2', format: 'fb2' });
      mockParseMobiFile.mockResolvedValue({
        title: 'Mobi Title',
        description: 'Mobi Desc',
        publisher: 'Mobi Pub',
        publishedDate: '2001-02-03',
        language: 'en',
        isbn: '0-9752298-0-x',
        authors: ['Mobius'],
        tags: ['Adventure'],
      } as never);
      mockExtractCbrMetadata.mockResolvedValue({
        title: 'Comic Title',
        subtitle: 'Issue',
        description: 'Comic Desc',
        publisher: 'Comic Pub',
        publishedYear: 2012,
        language: 'en',
        pageCount: 40,
        isbn10: null,
        isbn13: null,
        seriesName: 'Series',
        seriesIndex: 4,
        authors: [{ name: 'Writer', sortName: null }],
        genres: [],
        tags: ['Comics'],
        ranobedbId: 'comic-ranobe',
        comicMetadata: { issueNumber: '4' },
      } as never);
      mockParseFb2File.mockResolvedValue({
        title: 'FB2 Title',
        description: 'FB2 Desc',
        publishedYear: 1999,
        language: 'ru',
        seriesName: 'FB2 Series',
        seriesIndex: 2,
        authors: ['Author'],
        genres: ['Drama'],
      } as never);

      await expect(service.getMetadataFromFile(5, makeUser())).resolves.toEqual(
        expect.objectContaining({
          title: 'Mobi Title',
          publishedYear: 2001,
          isbn10: '097522980X',
          authors: ['Mobius'],
        }),
      );
      await expect(service.getMetadataFromFile(5, makeUser())).resolves.toEqual(
        expect.objectContaining({
          title: 'Comic Title',
          ranobedbId: 'comic-ranobe',
          comicMetadata: { issueNumber: '4' },
        }),
      );
      await expect(service.getMetadataFromFile(5, makeUser())).resolves.toEqual(
        expect.objectContaining({
          title: 'FB2 Title',
          genres: ['Drama'],
        }),
      );
    });
  });

  describe('export edge cases', () => {
    it('resolves missing sizeBytes from disk stat for projected exports', async () => {
      const { service, bookRepo, appSettings } = makeService();
      const user = makeUser();
      appSettings.getDownloadPattern.mockResolvedValue('{title}');
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 1, libraryId: 7 }]);
      bookRepo.findPrimaryFilesByBookIds.mockResolvedValue([{ bookId: 1, absolutePath: '/books/dune.epub', format: 'epub', sizeBytes: null }]);
      bookRepo.findPatternMetadataByBookIds.mockResolvedValue([metaRow(1, { title: 'Dune' })]);
      mockStat.mockResolvedValue({ size: 321 } as never);

      const plan = await service.getExportFiles([1], user, 'primary');

      expect(plan.projectedBytes).toBe(321);
      expect(plan.files).toEqual([{ absolutePath: '/books/dune.epub', zipPath: 'Dune.epub', sizeBytes: 321 }]);
    });

    it('resolves missing sizeBytes from disk stat and throws when file is missing', async () => {
      const { service, bookRepo, appSettings } = makeService();
      const user = makeUser();
      appSettings.getDownloadPattern.mockResolvedValue('{title}');
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 1, libraryId: 7 }]);
      bookRepo.findPrimaryFilesByBookIds.mockResolvedValue([{ bookId: 1, absolutePath: '/books/missing.epub', format: 'epub', sizeBytes: null }]);
      bookRepo.findPatternMetadataByBookIds.mockResolvedValue([metaRow(1, { title: 'Missing' })]);
      mockStat.mockRejectedValue(Object.assign(new Error('missing'), { code: 'ENOENT' }));

      await expect(service.getExportFiles([1], user, 'primary')).rejects.toThrow(NotFoundException);
    });

    it('rethrows unexpected stat failures while resolving export file sizes', async () => {
      const { service, bookRepo, appSettings } = makeService();
      const user = makeUser();
      appSettings.getDownloadPattern.mockResolvedValue('{title}');
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 1, libraryId: 7 }]);
      bookRepo.findPrimaryFilesByBookIds.mockResolvedValue([{ bookId: 1, absolutePath: '/books/secret.epub', format: 'epub', sizeBytes: null }]);
      bookRepo.findPatternMetadataByBookIds.mockResolvedValue([metaRow(1, { title: 'Secret' })]);
      mockStat.mockRejectedValue(Object.assign(new Error('permission denied'), { code: 'EACCES' }));

      await expect(service.getExportFiles([1], user, 'primary')).rejects.toThrow('permission denied');
    });

    it('sorts equal-order export files by absolute path as final tie-breaker', async () => {
      const { service, bookRepo, appSettings } = makeService();
      const user = makeUser();
      appSettings.getDownloadPattern.mockResolvedValue('{originalFilename}');
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 1, libraryId: 7 }]);
      bookRepo.findAllFilesByBookIds.mockResolvedValue([
        { bookId: 1, absolutePath: '/books/zeta.epub', format: 'epub', sizeBytes: 1, sortOrder: 0 },
        { bookId: 1, absolutePath: '/books/alpha.epub', format: 'epub', sizeBytes: 1, sortOrder: 0 },
      ]);
      bookRepo.findPatternMetadataByBookIds.mockResolvedValue([metaRow(1, { title: 'Any' })]);

      const plan = await service.getExportFiles([1], user, 'all');

      expect(plan.files.map((file) => file.absolutePath)).toEqual(['/books/alpha.epub', '/books/zeta.epub']);
    });
  });

  describe('facetsForLibrary', () => {
    type WhereToken = { filter: GroupRule | undefined; q: string | undefined };

    type Counts = { bookCount: number; workCount: number };

    function makeFacetService(counts: { matching?: Counts; library?: Counts } = {}) {
      const harness = makeService();
      harness.queryBuilder.buildWhere.mockImplementation(((filter: GroupRule | undefined, ctx: { q?: string }) => ({ filter, q: ctx.q })) as never);
      harness.bookRepo.countBooksAndWorks.mockImplementation((where: WhereToken) =>
        Promise.resolve(
          where.filter === undefined && where.q === undefined
            ? (counts.library ?? { bookCount: 40, workCount: 33 })
            : (counts.matching ?? { bookCount: 12, workCount: 9 }),
        ),
      );
      harness.bookRepo.countFormatFacets.mockResolvedValue([]);
      return harness;
    }

    const formatRule = (format: string) => ({ type: 'rule' as const, field: 'format' as const, operator: 'includesAny' as const, value: [format] });
    const unreadRule = { type: 'rule' as const, field: 'readStatus' as const, operator: 'includesAny' as const, value: ['unread'] };
    const facetQuery = (filter: GroupRule | undefined, q?: string) =>
      ({
        ...(filter ? { filter } : {}),
        ...(q !== undefined ? { q } : {}),
        sort: [{ field: 'title', dir: 'asc' }],
        pagination: { page: 3, size: 10 },
        collapseSeries: true,
      }) as BookQuery;

    it('verifies access and builds every where with the listing scope, content filters and q', async () => {
      const { service, libraryService, queryBuilder, bookRepo } = makeFacetService();
      const user = makeUser({ id: 42, settings: { timezone: 'Europe/Berlin' } });
      const contentFilters = { includeTagIds: [], excludeTagIds: [9], includeGenreIds: [], excludeGenreIds: [] };
      user.contentFilters = contentFilters;
      const filter: GroupRule = { type: 'group', join: 'AND', rules: [unreadRule] };

      const result = await service.facetsForLibrary(user, 7, facetQuery(filter, 'dune'));

      expect(libraryService.verifyAccess).toHaveBeenCalledWith(expect.objectContaining({ id: 42, isSuperuser: false }), 7);
      const scope = { accessibleLibraryIds: [7], implicitLibraryId: 7, userId: 42, timeZone: 'Europe/Berlin', contentFilters };
      expect(queryBuilder.buildWhere).toHaveBeenCalledWith(filter, { ...scope, q: 'dune' });
      expect(queryBuilder.buildWhere).toHaveBeenCalledWith(undefined, scope);
      expect(queryBuilder.buildWhere).toHaveBeenCalledTimes(2);
      expect(bookRepo.countBooksAndWorks).toHaveBeenCalledWith({ filter, q: 'dune' });
      expect(bookRepo.countBooksAndWorks).toHaveBeenCalledWith({ filter: undefined, q: undefined });
      expect(bookRepo.countFormatFacets).toHaveBeenCalledWith({ filter, q: 'dune' }, BOOK_FILTER_FORMATS);
      expect(result).toEqual({ total: 12, libraryTotal: 40, workTotal: 9, libraryWorkTotal: 33, formats: [] });
    });

    it('leaves content filters off for superusers', async () => {
      const { service, libraryService, queryBuilder } = makeFacetService();
      const user = makeUser({ id: 3, isSuperuser: true });
      user.contentFilters = { includeTagIds: [1], excludeTagIds: [], includeGenreIds: [], excludeGenreIds: [] };

      await service.facetsForLibrary(user, 7, facetQuery({ type: 'group', join: 'AND', rules: [unreadRule] }));

      expect(libraryService.verifyAccess).toHaveBeenCalledWith(expect.objectContaining({ id: 3, isSuperuser: true }), 7);
      expect(queryBuilder.buildWhere.mock.calls.length).toBeGreaterThan(0);
      for (const [, ctx] of queryBuilder.buildWhere.mock.calls) {
        expect((ctx as { contentFilters?: unknown }).contentFilters).toBeUndefined();
      }
    });

    it('counts formats without root format rules under an AND root, keeping nested format rules and the rest', async () => {
      const { service, queryBuilder, bookRepo } = makeFacetService();
      const nested: GroupRule = { type: 'group', join: 'OR', rules: [formatRule('pdf'), unreadRule] };
      const filter: GroupRule = { type: 'group', join: 'AND', rules: [formatRule('epub'), unreadRule, nested, formatRule('mobi')] };

      await service.facetsForLibrary(makeUser(), 7, facetQuery(filter, 'dune'));

      const stripped: GroupRule = { type: 'group', join: 'AND', rules: [unreadRule, nested] };
      expect(queryBuilder.buildWhere).toHaveBeenCalledWith(filter, expect.objectContaining({ q: 'dune' }));
      expect(queryBuilder.buildWhere).toHaveBeenCalledWith(stripped, expect.objectContaining({ q: 'dune' }));
      expect(bookRepo.countBooksAndWorks).toHaveBeenCalledWith({ filter, q: 'dune' });
      expect(bookRepo.countFormatFacets).toHaveBeenCalledWith({ filter: stripped, q: 'dune' }, BOOK_FILTER_FORMATS);
      expect(filter.rules).toHaveLength(4);
    });

    it('strips nothing under an OR root', async () => {
      const { service, queryBuilder, bookRepo } = makeFacetService();
      const filter: GroupRule = { type: 'group', join: 'OR', rules: [formatRule('epub'), unreadRule] };

      await service.facetsForLibrary(makeUser(), 7, facetQuery(filter));

      expect(queryBuilder.buildWhere).toHaveBeenCalledTimes(2);
      expect(bookRepo.countBooksAndWorks).toHaveBeenCalledWith({ filter, q: undefined });
      expect(bookRepo.countFormatFacets).toHaveBeenCalledWith({ filter, q: undefined }, BOOK_FILTER_FORMATS);
    });

    it('keeps a root format exclusion, which the chips do not own', async () => {
      const { service, bookRepo } = makeFacetService();
      const excludePdf = { type: 'rule' as const, field: 'format' as const, operator: 'excludesAll' as const, value: ['pdf'] };
      const filter: GroupRule = { type: 'group', join: 'AND', rules: [formatRule('epub'), excludePdf] };

      await service.facetsForLibrary(makeUser(), 7, facetQuery(filter));

      expect(bookRepo.countFormatFacets).toHaveBeenCalledWith(
        { filter: { type: 'group', join: 'AND', rules: [excludePdf] }, q: undefined },
        BOOK_FILTER_FORMATS,
      );
    });

    it('keeps a nested-only format filter intact', async () => {
      const { service, bookRepo } = makeFacetService();
      const filter: GroupRule = {
        type: 'group',
        join: 'AND',
        rules: [{ type: 'group', join: 'OR', rules: [formatRule('epub'), formatRule('pdf')] }],
      };

      await service.facetsForLibrary(makeUser(), 7, facetQuery(filter));

      expect(bookRepo.countFormatFacets).toHaveBeenCalledWith({ filter, q: undefined }, BOOK_FILTER_FORMATS);
    });

    it('drops the filter entirely when the only root rule is a format rule, still applying q', async () => {
      const { service, queryBuilder, bookRepo } = makeFacetService();
      const filter: GroupRule = { type: 'group', join: 'AND', rules: [formatRule('epub')] };

      await service.facetsForLibrary(makeUser(), 7, facetQuery(filter, 'dune'));

      expect(queryBuilder.buildWhere).toHaveBeenCalledWith(undefined, expect.objectContaining({ q: 'dune' }));
      expect(bookRepo.countBooksAndWorks).toHaveBeenCalledWith({ filter, q: 'dune' });
      expect(bookRepo.countFormatFacets).toHaveBeenCalledWith({ filter: undefined, q: 'dune' }, BOOK_FILTER_FORMATS);
    });

    it('sorts formats by works, then books, then name, and omits empty ones', async () => {
      const { service, bookRepo } = makeFacetService();
      bookRepo.countFormatFacets.mockResolvedValue([
        { format: 'epub:readalong', count: 4, workCount: 4 },
        { format: 'pdf', count: 3, workCount: 3 },
        { format: 'epub', count: 7, workCount: 3 },
        { format: 'cbz', count: 0, workCount: 0 },
        { format: 'mobi', count: 3, workCount: 3 },
        { format: 'azw3', count: 1, workCount: 1 },
      ]);

      const result = await service.facetsForLibrary(makeUser(), 7, facetQuery({ type: 'group', join: 'AND', rules: [unreadRule] }));

      expect(result.formats).toEqual([
        { format: 'epub:readalong', count: 4, workCount: 4 },
        { format: 'epub', count: 7, workCount: 3 },
        { format: 'mobi', count: 3, workCount: 3 },
        { format: 'pdf', count: 3, workCount: 3 },
        { format: 'azw3', count: 1, workCount: 1 },
      ]);
    });

    it('reuses the total as the library total when neither a filter nor q narrows it', async () => {
      const { service, queryBuilder, bookRepo } = makeFacetService({ matching: { bookCount: 40, workCount: 33 } });

      const result = await service.facetsForLibrary(makeUser(), 7, facetQuery(undefined, '   '));

      expect(queryBuilder.buildWhere).toHaveBeenCalledTimes(1);
      expect(bookRepo.countBooksAndWorks).toHaveBeenCalledTimes(1);
      expect(result).toEqual({ total: 40, libraryTotal: 40, workTotal: 33, libraryWorkTotal: 33, formats: [] });
    });

    it('refuses before querying when the user cannot see the library', async () => {
      const { service, libraryService, bookRepo } = makeFacetService();
      libraryService.verifyAccess.mockRejectedValue(new ForbiddenException('No library access'));

      await expect(service.facetsForLibrary(makeUser(), 7, facetQuery(undefined))).rejects.toBeInstanceOf(ForbiddenException);
      expect(bookRepo.countBooksAndWorks).not.toHaveBeenCalled();
      expect(bookRepo.countFormatFacets).not.toHaveBeenCalled();
    });
  });

  describe('executeBooksQuery', () => {
    const emptyCardQueryResult = {
      rows: [],
      authorRows: [],
      fileRows: [],
      genreRows: [],
      tagRows: [],
      progressRows: [],
      statusRows: [],
      narratorRows: [],
      total: 0,
    };

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('returns results from findCards when collapseSeries is false', async () => {
      const { service, bookRepo, queryBuilder } = makeService();
      const query: BookQuery = {
        pagination: { page: 0, size: 50 },
        sort: [{ field: 'title', dir: 'asc' }],
        filter: undefined,
        collapseSeries: false,
      };
      queryBuilder.buildOrderBy.mockReturnValue('order-by');
      bookRepo.findCards.mockResolvedValue(emptyCardQueryResult);

      const result = await service.executeBooksQuery(12, undefined, query);

      expect(queryBuilder.buildOrderBy).toHaveBeenCalledWith(query.sort, 12, undefined, { titleOrder: 'library' });
      expect(bookRepo.findCards).toHaveBeenCalledWith({
        where: undefined,
        orderBy: 'order-by',
        limit: 50,
        offset: 0,
        userId: 12,
      });
      expect(bookRepo.findCardsCollapsed).not.toHaveBeenCalled();
      expect(result).toEqual({ items: [], total: 0, page: 0, size: 50 });
    });

    it('passes collection ordering context to an uncollapsed collectionOrder query', async () => {
      const { service, bookRepo, queryBuilder } = makeService();
      const query: BookQuery = {
        pagination: { page: 0, size: 50 },
        sort: [{ field: 'collectionOrder', dir: 'asc' }],
        filter: undefined,
        collapseSeries: false,
      };
      queryBuilder.buildOrderBy.mockReturnValue('collection-order');
      bookRepo.findCards.mockResolvedValue(emptyCardQueryResult);

      await service.executeBooksQuery(12, undefined, query, { defaultCollectionId: 42 });

      expect(queryBuilder.buildOrderBy).toHaveBeenCalledWith(query.sort, 12, undefined, { defaultCollectionId: 42, titleOrder: 'library' });
      expect(bookRepo.findCards).toHaveBeenCalledWith(expect.objectContaining({ orderBy: 'collection-order' }));
    });

    it('passes collection ordering context to an id-only query', async () => {
      const { service, bookRepo, queryBuilder } = makeService();
      const query: BookQuery = { pagination: { page: 0, size: 20 }, sort: [{ field: 'collectionOrder', dir: 'asc' }] };
      queryBuilder.buildOrderBy.mockReturnValue('collection-order');
      bookRepo.findCardIds.mockResolvedValue([7, 3]);

      await expect(service.executeBookIdsQuery(12, undefined, query, { defaultCollectionId: 42 })).resolves.toEqual([7, 3]);

      expect(queryBuilder.buildOrderBy).toHaveBeenCalledWith(query.sort, 12, undefined, { defaultCollectionId: 42, titleOrder: 'library' });
      expect(bookRepo.findCardIds).toHaveBeenCalledWith({ where: undefined, orderBy: 'collection-order', limit: 20, offset: 0, userId: 12 });
    });

    it('rejects collectionOrder when the query is not scoped to a collection', async () => {
      const { service, bookRepo } = makeService();
      const query: BookQuery = {
        pagination: { page: 0, size: 50 },
        sort: [{ field: 'collectionOrder', dir: 'asc' }],
        filter: undefined,
        collapseSeries: false,
      };

      await expect(service.executeBooksQuery(12, undefined, query)).rejects.toThrow('This sort is only available inside a collection');
      expect(bookRepo.findCards).not.toHaveBeenCalled();
    });

    it('rejects collectionOrder on the collapsed path too', async () => {
      const { service, bookRepo } = makeService();
      vi.spyOn(BookQueryBuilder, 'hasSeriesSelectionFilter').mockReturnValue(false);
      const query: BookQuery = {
        pagination: { page: 0, size: 50 },
        sort: [{ field: 'collectionOrder', dir: 'asc' }],
        filter: undefined,
        collapseSeries: true,
      };

      await expect(service.executeBooksQuery(12, undefined, query)).rejects.toThrow('This sort is only available inside a collection');
      expect(bookRepo.findCardsCollapsed).not.toHaveBeenCalled();
    });

    it('returns results from findCardsCollapsed when collapseSeries is true', async () => {
      const { service, bookRepo, queryBuilder } = makeService();
      const hasSeriesSelectionFilterSpy = vi.spyOn(BookQueryBuilder, 'hasSeriesSelectionFilter').mockReturnValue(false);
      const query: BookQuery = {
        pagination: { page: 1, size: 25 },
        sort: [{ field: 'title', dir: 'asc' }],
        filter: undefined,
        collapseSeries: true,
      };
      bookRepo.findCardsCollapsed.mockResolvedValue(emptyCardQueryResult);

      const result = await service.executeBooksQuery(12, 'where' as never, query);

      expect(hasSeriesSelectionFilterSpy).toHaveBeenCalledWith(undefined);
      expect(bookRepo.findCardsCollapsed).toHaveBeenCalledWith({
        titleOrder: 'library',
        where: 'where',
        sort: query.sort,
        limit: 25,
        offset: 25,
        userId: 12,
        customFieldTypes: undefined,
      });
      expect(bookRepo.findCards).not.toHaveBeenCalled();
      expect(queryBuilder.buildOrderBy).not.toHaveBeenCalled();
      expect(result).toEqual({ items: [], total: 0, page: 1, size: 25, bookTotal: 0 });
    });

    it('reports the series-collapsed book total beside the card total', async () => {
      const { service, bookRepo } = makeService();
      vi.spyOn(BookQueryBuilder, 'hasSeriesSelectionFilter').mockReturnValue(false);
      bookRepo.findCardsCollapsed.mockResolvedValue({ ...emptyCardQueryResult, total: 3, workTotal: 7, bookTotal: 7 });

      const result = await service.executeBooksQuery(12, undefined, { pagination: { page: 0, size: 50 }, sort: [], collapseSeries: true });

      expect(result.total).toBe(3);
      expect(result.bookTotal).toBe(7);
      expect(result).not.toHaveProperty('workTotal');
    });

    it('leaves bookTotal out and skips the link probe when no collapse flag is set', async () => {
      const { service, bookRepo, queryBuilder } = makeService();
      queryBuilder.buildOrderBy.mockReturnValue(['order-by']);
      bookRepo.findCards.mockResolvedValue({ ...emptyCardQueryResult, total: 4 });

      const result = await service.executeBooksQuery(12, 'where' as never, { pagination: { page: 0, size: 50 }, sort: [] });

      expect(bookRepo.hasCollapsibleLinks).not.toHaveBeenCalled();
      expect(bookRepo.findCardsLinkCollapsed).not.toHaveBeenCalled();
      expect(result).not.toHaveProperty('bookTotal');
      expect(result).not.toHaveProperty('workTotal');
    });

    it('runs the plain query and reports bookTotal = total when no link group has two matching members', async () => {
      const { service, bookRepo, queryBuilder } = makeService();
      queryBuilder.buildOrderBy.mockReturnValue(['order-by']);
      bookRepo.hasCollapsibleLinks.mockResolvedValue(false);
      bookRepo.findCards.mockResolvedValue({ ...emptyCardQueryResult, total: 4 });

      const result = await service.executeBooksQuery(12, 'where' as never, { pagination: { page: 0, size: 50 }, sort: [], collapseLinked: true });

      expect(bookRepo.hasCollapsibleLinks).toHaveBeenCalledWith('where');
      expect(bookRepo.findCards).toHaveBeenCalled();
      expect(bookRepo.findCardsLinkCollapsed).not.toHaveBeenCalled();
      expect(result.total).toBe(4);
      expect(result.bookTotal).toBe(4);
      expect(result.workTotal).toBe(4);
    });

    it('folds linked books with the listing order when a link group matches twice', async () => {
      const { service, bookRepo, queryBuilder } = makeService();
      queryBuilder.buildOrderBy.mockReturnValue(['order-by']);
      bookRepo.hasCollapsibleLinks.mockResolvedValue(true);
      bookRepo.findCardsLinkCollapsed.mockResolvedValue({ ...emptyCardQueryResult, total: 5, bookTotal: 6 });

      const result = await service.executeBooksQuery(12, 'where' as never, { pagination: { page: 1, size: 10 }, sort: [], collapseLinked: true });

      expect(bookRepo.findCardsLinkCollapsed).toHaveBeenCalledWith({ where: 'where', orderBy: ['order-by'], limit: 10, offset: 10, userId: 12 });
      expect(bookRepo.findCards).not.toHaveBeenCalled();
      expect(result.total).toBe(5);
      expect(result.bookTotal).toBe(6);
      expect(result.workTotal).toBe(5);
    });

    it('folds links inside the series-collapsed query when both flags are set', async () => {
      const { service, bookRepo } = makeService();
      vi.spyOn(BookQueryBuilder, 'hasSeriesSelectionFilter').mockReturnValue(false);
      bookRepo.hasCollapsibleLinks.mockResolvedValue(true);
      bookRepo.findCardsCollapsed.mockResolvedValue({ ...emptyCardQueryResult, total: 2, workTotal: 4, bookTotal: 5 });

      const result = await service.executeBooksQuery(12, undefined, {
        pagination: { page: 0, size: 50 },
        sort: [],
        collapseSeries: true,
        collapseLinked: true,
      });

      expect(bookRepo.findCardsCollapsed).toHaveBeenCalledWith(expect.objectContaining({ collapseLinked: true }));
      expect(bookRepo.findCardsLinkCollapsed).not.toHaveBeenCalled();
      expect(result.workTotal).toBe(4);
      expect(result.bookTotal).toBe(5);
    });

    it('attaches link info for the viewer and skips series stacks', async () => {
      const { service, bookRepo, queryBuilder } = makeService();
      vi.spyOn(BookQueryBuilder, 'hasSeriesSelectionFilter').mockReturnValue(false);
      vi.spyOn(service, 'accessibleBooksWhere').mockResolvedValue('access-where' as never);
      queryBuilder.buildOrderBy.mockReturnValue(['order-by']);
      const row = (id: number) => ({
        id,
        status: 'present',
        primaryFileId: null,
        folderPath: `/books/${id}`,
        addedAt: new Date('2026-01-01T00:00:00.000Z'),
        title: `Book ${id}`,
        seriesName: null,
        seriesIndex: null,
        publishedYear: null,
        language: null,
        rating: null,
      });
      bookRepo.findCards.mockResolvedValue({ ...emptyCardQueryResult, rows: [row(1), row(2)], total: 2 });
      bookRepo.findLinkedBookIds.mockResolvedValue([1]);
      const info = { groupId: 9, books: [{ bookId: 3, libraryId: 4, formats: ['m4b'], mediaKind: 'audiobook' }], memberCount: 2 };
      bookRepo.findCardLinks.mockResolvedValue(new Map([[1, info]]));

      const result = await service.executeBooksQuery(
        12,
        undefined,
        { pagination: { page: 0, size: 50 }, sort: [] },
        { viewer: makeUser({ id: 12 }) },
      );

      expect(bookRepo.findLinkedBookIds).toHaveBeenCalledWith([1, 2]);
      expect(bookRepo.findCardLinks).toHaveBeenCalledWith([1], 'access-where');
      expect(result.items.find((card) => card.id === 1)?.linked).toEqual(info);
      expect(result.items.find((card) => card.id === 2)).not.toHaveProperty('linked');
    });

    it('marks the cards of books that have a story guide, for any viewer, with one query for the page', async () => {
      const { service, bookRepo, queryBuilder } = makeService();
      vi.spyOn(BookQueryBuilder, 'hasSeriesSelectionFilter').mockReturnValue(false);
      queryBuilder.buildOrderBy.mockReturnValue(['order-by']);
      const row = (id: number) => ({
        id,
        status: 'present',
        primaryFileId: null,
        folderPath: `/books/${id}`,
        addedAt: new Date('2026-01-01T00:00:00.000Z'),
        title: `Book ${id}`,
        seriesName: null,
        seriesIndex: null,
        publishedYear: null,
        language: null,
        rating: null,
      });
      bookRepo.findCards.mockResolvedValue({ ...emptyCardQueryResult, rows: [row(1), row(2), row(3)], total: 3 });
      bookRepo.findBookIdsWithStoryGuide.mockResolvedValue(new Set([2]));

      const result = await service.executeBooksQuery(12, undefined, { pagination: { page: 0, size: 50 }, sort: [] });

      expect(bookRepo.findBookIdsWithStoryGuide).toHaveBeenCalledExactlyOnceWith([1, 2, 3]);
      expect(result.items.map((card) => card.hasStoryGuide)).toEqual([undefined, true, undefined]);
      expect(result.items[0]).not.toHaveProperty('hasStoryGuide');
    });

    it('does not look up links when no viewer is given', async () => {
      const { service, bookRepo, queryBuilder } = makeService();
      queryBuilder.buildOrderBy.mockReturnValue(['order-by']);
      bookRepo.findCards.mockResolvedValue(emptyCardQueryResult);

      await service.executeBooksQuery(12, undefined, { pagination: { page: 0, size: 50 }, sort: [] });

      expect(bookRepo.findLinkedBookIds).not.toHaveBeenCalled();
    });

    it('passes collection ordering context to a collapsed collectionOrder query', async () => {
      const { service, bookRepo } = makeService();
      vi.spyOn(BookQueryBuilder, 'hasSeriesSelectionFilter').mockReturnValue(false);
      const query: BookQuery = {
        pagination: { page: 0, size: 50 },
        sort: [{ field: 'collectionOrder', dir: 'asc' }],
        filter: undefined,
        collapseSeries: true,
      };
      bookRepo.findCardsCollapsed.mockResolvedValue(emptyCardQueryResult);

      await service.executeBooksQuery(12, undefined, query, { defaultCollectionId: 42 });

      expect(bookRepo.findCardsCollapsed).toHaveBeenCalledWith({
        titleOrder: 'library',
        where: undefined,
        sort: query.sort,
        limit: 50,
        offset: 0,
        userId: 12,
        customFieldTypes: undefined,
        defaultCollectionId: 42,
      });
    });

    it('resolves custom metadata field types for custom sort fields', async () => {
      const { service, bookRepo, queryBuilder, customMetadataService } = makeService();
      const fieldTypes = new Map([[7, 'number' as const]]);
      customMetadataService.getActiveFieldTypes.mockResolvedValue(fieldTypes);
      bookRepo.findCards.mockResolvedValue(emptyCardQueryResult);
      const query: BookQuery = {
        pagination: { page: 0, size: 50 },
        sort: [
          { field: 'custom:7', dir: 'asc' },
          { field: 'title', dir: 'asc' },
        ],
        filter: undefined,
        collapseSeries: false,
      };

      await service.executeBooksQuery(12, undefined, query);

      expect(customMetadataService.getActiveFieldTypes).toHaveBeenCalledWith([7]);
      expect(queryBuilder.buildOrderBy).toHaveBeenCalledWith(query.sort, 12, fieldTypes, { titleOrder: 'library' });
    });

    it('does not query custom metadata field types when no custom sort is used', async () => {
      const { service, bookRepo, customMetadataService } = makeService();
      bookRepo.findCards.mockResolvedValue(emptyCardQueryResult);
      const query: BookQuery = {
        pagination: { page: 0, size: 50 },
        sort: [{ field: 'title', dir: 'asc' }],
        filter: undefined,
        collapseSeries: false,
      };

      await service.executeBooksQuery(12, undefined, query);

      expect(customMetadataService.getActiveFieldTypes).not.toHaveBeenCalled();
    });

    it('returns collapsed results when the filter only requires a series', async () => {
      const { service, bookRepo } = makeService();
      bookRepo.findCardsCollapsed.mockResolvedValue(emptyCardQueryResult);
      const filter = {
        type: 'group' as const,
        join: 'AND' as const,
        rules: [{ type: 'rule' as const, field: 'series' as const, operator: 'isNotEmpty' as const }],
      };

      await service.executeBooksQuery(12, 'where' as never, {
        pagination: { page: 0, size: 50 },
        sort: [{ field: 'title', dir: 'asc' }],
        filter,
        collapseSeries: true,
      });

      expect(bookRepo.findCardsCollapsed).toHaveBeenCalledWith(
        expect.objectContaining({ where: 'where', sort: [{ field: 'title', dir: 'asc' }], userId: 12 }),
      );
      expect(bookRepo.findCards).not.toHaveBeenCalled();
    });

    it('returns collapsed results when series selection rules belong to the containing scope', async () => {
      const { service, bookRepo, queryBuilder } = makeService();
      const scopeFilter = {
        type: 'group' as const,
        join: 'OR' as const,
        rules: [
          { type: 'rule' as const, field: 'series' as const, operator: 'contains' as const, value: 'Batman' },
          { type: 'rule' as const, field: 'series' as const, operator: 'contains' as const, value: 'Detective Comics' },
        ],
      };
      bookRepo.findCardsCollapsed.mockResolvedValue(emptyCardQueryResult);

      await service.executeBooksQuery(
        12,
        'scope-where' as never,
        {
          pagination: { page: 0, size: 50 },
          sort: [{ field: 'series', dir: 'asc' }],
          filter: scopeFilter,
          collapseSeries: true,
        },
        { seriesSelectionFilter: undefined },
      );

      expect(bookRepo.findCardsCollapsed).toHaveBeenCalledWith({
        titleOrder: 'library',
        where: 'scope-where',
        sort: [{ field: 'series', dir: 'asc' }],
        limit: 50,
        offset: 0,
        userId: 12,
      });
      expect(bookRepo.findCards).not.toHaveBeenCalled();
      expect(queryBuilder.buildOrderBy).not.toHaveBeenCalled();
    });

    it('returns expanded results when a temporary series filter is supplied separately', async () => {
      const { service, bookRepo, queryBuilder } = makeService();
      const temporaryFilter = {
        type: 'group' as const,
        join: 'AND' as const,
        rules: [{ type: 'rule' as const, field: 'series' as const, operator: 'eq' as const, value: 'Batman' }],
      };
      const effectiveFilter = {
        type: 'group' as const,
        join: 'AND' as const,
        rules: [
          {
            type: 'group' as const,
            join: 'AND' as const,
            rules: [{ type: 'rule' as const, field: 'language' as const, operator: 'eq' as const, value: 'en' }],
          },
          temporaryFilter,
        ],
      };
      queryBuilder.buildOrderBy.mockReturnValue('order-by');
      bookRepo.findCards.mockResolvedValue(emptyCardQueryResult);

      await service.executeBooksQuery(
        12,
        'scope-where' as never,
        {
          pagination: { page: 0, size: 50 },
          sort: [{ field: 'title', dir: 'asc' }],
          filter: effectiveFilter,
          collapseSeries: true,
        },
        { seriesSelectionFilter: temporaryFilter },
      );

      expect(bookRepo.findCards).toHaveBeenCalledWith({
        where: 'scope-where',
        orderBy: 'order-by',
        limit: 50,
        offset: 0,
        userId: 12,
      });
      expect(bookRepo.findCardsCollapsed).not.toHaveBeenCalled();
    });

    it('does not call logger.warn when query completes fast', async () => {
      const { service, bookRepo, queryBuilder } = makeService();
      const warnSpy = vi.spyOn((service as unknown as { logger: Logger }).logger, 'warn').mockImplementation(() => undefined);
      vi.spyOn(Date, 'now').mockReturnValueOnce(0).mockReturnValueOnce(100).mockReturnValueOnce(200).mockReturnValueOnce(400);
      queryBuilder.buildOrderBy.mockReturnValue('order-by');
      bookRepo.findCards.mockResolvedValue(emptyCardQueryResult);

      await service.executeBooksQuery(12, undefined, {
        pagination: { page: 0, size: 50 },
        sort: [],
        filter: undefined,
        collapseSeries: false,
      });

      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('calls logger.warn when a non-collapsed query is slow', async () => {
      const { service, bookRepo, queryBuilder } = makeService();
      const warnSpy = vi.spyOn((service as unknown as { logger: Logger }).logger, 'warn').mockImplementation(() => undefined);
      vi.spyOn(Date, 'now').mockReturnValueOnce(0).mockReturnValueOnce(100).mockReturnValueOnce(300).mockReturnValueOnce(600);
      queryBuilder.buildOrderBy.mockReturnValue('order-by');
      bookRepo.findCards.mockResolvedValue(emptyCardQueryResult);

      await service.executeBooksQuery(12, undefined, {
        pagination: { page: 0, size: 50 },
        sort: [],
        filter: undefined,
        collapseSeries: false,
      });

      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        '[book.list_query] [end] userId=12 page=0 size=50 filterCount=0 sortFields=0 collapseSeries=false collapseLinked=false resultCount=0 queuedMs=200 durationMs=600 - slow query',
      );
    });

    it('calls logger.warn when a collapsed query is slow', async () => {
      const { service, bookRepo } = makeService();
      const warnSpy = vi.spyOn((service as unknown as { logger: Logger }).logger, 'warn').mockImplementation(() => undefined);
      vi.spyOn(Date, 'now').mockReturnValueOnce(0).mockReturnValueOnce(100).mockReturnValueOnce(300).mockReturnValueOnce(600);
      vi.spyOn(BookQueryBuilder, 'hasSeriesSelectionFilter').mockReturnValue(false);
      bookRepo.findCardsCollapsed.mockResolvedValue(emptyCardQueryResult);

      await service.executeBooksQuery(12, undefined, {
        pagination: { page: 0, size: 50 },
        sort: [],
        filter: undefined,
        collapseSeries: true,
      });

      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        '[book.list_query] [end] userId=12 page=0 size=50 filterCount=0 sortFields=0 collapseSeries=true collapseLinked=false resultCount=0 queuedMs=200 durationMs=600 - slow query',
      );
    });

    it('includes the expected fields in the slow-query warning message', async () => {
      const { service, bookRepo, queryBuilder } = makeService();
      const warnSpy = vi.spyOn((service as unknown as { logger: Logger }).logger, 'warn').mockImplementation(() => undefined);
      vi.spyOn(Date, 'now').mockReturnValueOnce(0).mockReturnValueOnce(100).mockReturnValueOnce(300).mockReturnValueOnce(900);
      queryBuilder.buildOrderBy.mockReturnValue('order-by');
      bookRepo.findCards.mockResolvedValue(emptyCardQueryResult);

      await service.executeBooksQuery(77, undefined, {
        pagination: { page: 2, size: 25 },
        sort: [
          { field: 'title', dir: 'asc' },
          { field: 'author', dir: 'desc' },
        ],
        filter: {
          type: 'group',
          join: 'AND',
          rules: [
            { type: 'rule', field: 'title', operator: 'contains', value: 'space' },
            { type: 'rule', field: 'language', operator: 'eq', value: 'en' },
          ],
        },
        collapseSeries: false,
      });

      expect(warnSpy).toHaveBeenCalledWith(
        '[book.list_query] [end] userId=77 page=2 size=25 filterCount=2 sortFields=2 collapseSeries=false collapseLinked=false resultCount=0 queuedMs=200 durationMs=900 - slow query',
      );
    });

    describe('taking turns', () => {
      const query: BookQuery = { pagination: { page: 0, size: 50 }, sort: [], collapseSeries: true };
      const settle = () => new Promise((resolve) => setImmediate(resolve));

      function holdListings(bookRepo: ReturnType<typeof makeService>['bookRepo']) {
        const finish: Array<() => void> = [];
        bookRepo.findCardsCollapsed.mockImplementation(() => new Promise((resolve) => finish.push(() => resolve(emptyCardQueryResult))));
        return finish;
      }

      it('runs four listings at once across every reader and starts the rest as those finish', async () => {
        const { service, bookRepo } = makeService();
        const finish = holdListings(bookRepo);

        const pages = Array.from({ length: 6 }, (_, index) => service.executeBooksQuery(index, undefined, query));
        await settle();
        expect(bookRepo.findCardsCollapsed).toHaveBeenCalledTimes(4);

        finish[0]!();
        await settle();
        expect(bookRepo.findCardsCollapsed).toHaveBeenCalledTimes(5);

        for (let index = 1; index < 6; index++) {
          finish[index]!();
          await settle();
        }
        await expect(Promise.all(pages)).resolves.toHaveLength(6);
      });

      it('never runs a listing whose client hung up while it waited', async () => {
        const { service, bookRepo } = makeService();
        const finish = holdListings(bookRepo);
        const running = Array.from({ length: 4 }, () => service.executeBooksQuery(1, undefined, query));
        await settle();

        const client = new AbortController();
        const abandoned = runWithRequestSignal(client.signal, () => service.executeBooksQuery(1, undefined, query));
        const outcome = expect(abandoned).rejects.toThrow(ClientClosedRequestException);
        await settle();
        client.abort(new ClientClosedRequestException());
        await outcome;

        finish.forEach((done) => done());
        await Promise.all(running);
        expect(bookRepo.findCardsCollapsed).toHaveBeenCalledTimes(4);
      });

      it('hands a running listing its client signal, so hanging up stops the query', async () => {
        const { service, bookRepo, queryBuilder } = makeService();
        queryBuilder.buildOrderBy.mockReturnValue('order-by');
        bookRepo.findCardsCollapsed.mockResolvedValue(emptyCardQueryResult);
        bookRepo.findCards.mockResolvedValue(emptyCardQueryResult);
        const { signal } = new AbortController();

        await runWithRequestSignal(signal, () => service.executeBooksQuery(1, undefined, query));
        await runWithRequestSignal(signal, () => service.executeBooksQuery(1, undefined, { ...query, collapseSeries: false }));

        expect(bookRepo.findCardsCollapsed.mock.calls[0]![0].signal).toBe(signal);
        expect(bookRepo.findCards.mock.calls[0]![0].signal).toBe(signal);
      });

      it('does not hold up a query that names its books', async () => {
        const { service, bookRepo, queryBuilder } = makeService();
        const finish = holdListings(bookRepo);
        queryBuilder.buildOrderBy.mockReturnValue('order-by');
        bookRepo.findCards.mockResolvedValue(emptyCardQueryResult);
        const running = Array.from({ length: 4 }, () => service.executeBooksQuery(1, undefined, query));
        await settle();

        const named = await service.executeBooksQuery(1, undefined, { pagination: { page: 0, size: 2 }, sort: [] }, { namesBooks: true });
        expect(named.items).toEqual([]);

        finish.forEach((done) => done());
        await Promise.all(running);
      });

      it('makes a jump rail wait its turn too', async () => {
        const { service, bookRepo } = makeService();
        const finish = holdListings(bookRepo);
        bookRepo.findJumpBucketsCollapsed.mockResolvedValue({ buckets: [], total: 0, kind: 'letter', granularity: null });
        const running = Array.from({ length: 4 }, () => service.executeBooksQuery(1, undefined, query));
        await settle();

        const rail = service.executeJumpBucketsQuery(1, undefined, {
          sort: [{ field: 'title', dir: 'asc' }],
          pagination: { page: 0, size: 50 },
          maxBuckets: 24,
          collapseSeries: true,
        });
        await settle();
        expect(bookRepo.findJumpBucketsCollapsed).not.toHaveBeenCalled();

        finish.forEach((done) => done());
        await Promise.all([...running, rail]);
        expect(bookRepo.findJumpBucketsCollapsed).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe('content filters on explicit id selections and exports', () => {
    const HIDDEN_ID = 99;
    const filters = { includeTagIds: [], excludeTagIds: [9], includeGenreIds: [], excludeGenreIds: [] };
    const withFilters = (user: RequestUser) => {
      user.contentFilters = filters;
      return user;
    };
    const restricted = () => withFilters(makeUser({ id: 21 }));
    const rowsFor = (ids: number[], contentFilters?: unknown) =>
      ids.filter((id) => !contentFilters || id !== HIDDEN_ID).map((id) => ({ id, libraryId: 5 }));

    function makeFilteringService() {
      const ctx = makeService();
      ctx.bookRepo.findLibraryIdsByBookIds.mockImplementation((ids: number[], contentFilters?: unknown) =>
        Promise.resolve(rowsFor(ids, contentFilters)),
      );
      return ctx;
    }

    it('treats a hidden book as not found in an explicit bulk selection', async () => {
      const { service, bookRepo } = makeFilteringService();

      await expect(service.resolveSelectionToIds({ bookIds: [1, HIDDEN_ID] }, restricted(), 'editor')).rejects.toThrow(NotFoundException);
      expect(bookRepo.findLibraryIdsByBookIds).toHaveBeenCalledWith([1, HIDDEN_ID], filters);
    });

    it('does not filter an explicit bulk selection for a superuser', async () => {
      const { service, bookRepo } = makeFilteringService();

      await expect(service.resolveSelectionToIds({ bookIds: [1, HIDDEN_ID] }, withFilters(makeUser({ isSuperuser: true })))).resolves.toEqual([
        1,
        HIDDEN_ID,
      ]);
      expect(bookRepo.findLibraryIdsByBookIds).toHaveBeenCalledWith([1, HIDDEN_ID]);
    });

    it('refuses to export a hidden book as files, before reading any of its files', async () => {
      const { service, bookRepo } = makeFilteringService();

      await expect(service.getExportFiles([1, HIDDEN_ID], restricted(), 'all')).rejects.toThrow(`Some selected books were not found: ${HIDDEN_ID}`);
      expect(bookRepo.findLibraryIdsByBookIds).toHaveBeenCalledWith([1, HIDDEN_ID], filters);
      expect(bookRepo.findAllFilesByBookIds).not.toHaveBeenCalled();
      expect(bookRepo.findPrimaryFilesByBookIds).not.toHaveBeenCalled();
    });

    it.each([
      [
        'preflight',
        (service: BookService, user: RequestUser) =>
          service.getMetadataExportPreflight({ bookIds: [1, HIDDEN_ID], format: 'csv', viewType: 'library' } as never, user),
      ],
      [
        'export',
        (service: BookService, user: RequestUser) =>
          service.buildMetadataExport({ bookIds: [1, HIDDEN_ID], format: 'csv', viewType: 'library' } as never, user),
      ],
    ])('refuses a metadata %s that names a hidden book', async (_name, run) => {
      const { service } = makeFilteringService();
      const executeSpy = vi.spyOn(service, 'executeBooksQuery');

      await expect(run(service, restricted())).rejects.toThrow(NotFoundException);
      expect(executeSpy).not.toHaveBeenCalled();
    });

    it.each([
      [
        'preflight',
        (service: BookService, user: RequestUser) =>
          service.getMetadataExportPreflight({ query: {}, format: 'csv', viewType: 'library' } as never, user),
      ],
      [
        'export',
        (service: BookService, user: RequestUser) => service.buildMetadataExport({ query: {}, format: 'csv', viewType: 'library' } as never, user),
      ],
    ])('scopes a whole-library metadata %s to what the requester may see', async (_name, run) => {
      const { service, libraryService, queryBuilder, bookRepo } = makeFilteringService();
      libraryService.findAccessibleLibraryIds.mockResolvedValue([5]);
      queryBuilder.buildWhere.mockReturnValue('WHERE_CLAUSE' as never);
      bookRepo.countWhere.mockResolvedValue(0);

      await expect(run(service, restricted())).rejects.toThrow(BadRequestException);
      expect(queryBuilder.buildWhere).toHaveBeenCalledWith(undefined, expect.objectContaining({ contentFilters: filters }));

      queryBuilder.buildWhere.mockClear();
      await expect(run(service, withFilters(makeUser({ isSuperuser: true })))).rejects.toThrow(BadRequestException);
      expect(queryBuilder.buildWhere).toHaveBeenCalledWith(undefined, expect.objectContaining({ contentFilters: undefined }));
    });
  });

  describe('resolveSelectionToIds', () => {
    it('verifies access and returns explicit book ids', async () => {
      const { service } = makeService();
      const user = makeUser();
      const verifySpy = vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockResolvedValue(undefined);

      await expect(service.resolveSelectionToIds({ bookIds: [1, 2] }, user)).resolves.toEqual([1, 2]);
      expect(verifySpy).toHaveBeenCalledWith([1, 2], user, 'viewer');
    });

    it('throws when bookIds and query are both provided', async () => {
      const { service } = makeService();

      await expect(service.resolveSelectionToIds({ bookIds: [1], query: {} }, makeUser())).rejects.toThrow(BadRequestException);
    });

    it('propagates library access errors for explicit book ids', async () => {
      const { service } = makeService();
      const error = new ForbiddenException('no access');
      vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockRejectedValue(error);

      await expect(service.resolveSelectionToIds({ bookIds: [1, 2] }, makeUser())).rejects.toBe(error);
    });

    it('requires editor access before returning an explicit metadata selection', async () => {
      const { service } = makeService();
      const user = makeUser();
      const error = new ForbiddenException('Editor access required');
      const verifySpy = vi.spyOn(service, 'verifyLibraryAccessForBookIds').mockRejectedValue(error);

      await expect(service.resolveSelectionToIds({ bookIds: [10, 11] }, user, 'editor')).rejects.toBe(error);
      expect(verifySpy).toHaveBeenCalledWith([10, 11], user, 'editor');
    });

    it('checks the matched libraries, not every matched book id, before resolving a query selection for editing', async () => {
      const { service, bookRepo, libraryService, queryBuilder } = makeService();
      const user = makeUser();
      libraryService.findAccessibleLibraryIds.mockResolvedValue([5, 9]);
      queryBuilder.buildWhere.mockReturnValue('where-clause');
      bookRepo.findDistinctLibraryIdsByWhere.mockResolvedValue([5, 9]);
      const error = new ForbiddenException('Insufficient library access level');
      libraryService.verifyAccessLevel.mockImplementation((_userId: number, libraryId: number) =>
        libraryId === 9 ? Promise.reject(error) : Promise.resolve(),
      );

      await expect(service.resolveSelectionToIds({ query: {} }, user, 'editor')).rejects.toBe(error);
      expect(bookRepo.findDistinctLibraryIdsByWhere).toHaveBeenCalledWith('where-clause');
      expect(libraryService.verifyAccessLevel).toHaveBeenCalledWith(expect.objectContaining({ id: user.id, isSuperuser: false }), 5, 'editor');
      expect(libraryService.verifyAccessLevel).toHaveBeenCalledWith(expect.objectContaining({ id: user.id, isSuperuser: false }), 9, 'editor');
      expect(bookRepo.findIdsByWhere).not.toHaveBeenCalled();
      expect(bookRepo.findLibraryIdsByBookIds).not.toHaveBeenCalled();
    });

    it('skips the matched-library lookup for superusers resolving a query selection for editing', async () => {
      const { service, bookRepo, libraryService, queryBuilder } = makeService();
      const user = makeUser({ isSuperuser: true });
      libraryService.findAccessibleLibraryIds.mockResolvedValue([5]);
      queryBuilder.buildWhere.mockReturnValue('where-clause');
      bookRepo.findIdsByWhere.mockResolvedValue([10, 11]);

      await expect(service.resolveSelectionToIds({ query: {} }, user, 'editor')).resolves.toEqual([10, 11]);
      expect(bookRepo.findDistinctLibraryIdsByWhere).not.toHaveBeenCalled();
    });

    it('rejects explicit selections when any requested book id is missing', async () => {
      const { service, bookRepo } = makeService();
      bookRepo.findLibraryIdsByBookIds.mockResolvedValue([{ id: 1, libraryId: 5 }]);

      await expect(service.resolveSelectionToIds({ bookIds: [1, 2] }, makeUser())).rejects.toThrow(NotFoundException);
      expect(bookRepo.findLibraryIdsByBookIds).toHaveBeenCalledWith([1, 2], EMPTY_CONTENT_FILTER_RULES);
    });

    it('resolves query selections across all accessible libraries', async () => {
      const { service, bookRepo, libraryService, queryBuilder } = makeService();
      const user = makeUser({ id: 42 });
      const filter = { type: 'group', join: 'AND', rules: [] } as const;
      libraryService.findAccessibleLibraryIds.mockResolvedValue([5, 9]);
      queryBuilder.buildWhere.mockReturnValue('where-clause');
      bookRepo.findIdsByWhere.mockResolvedValue([10, 11]);

      await expect(service.resolveSelectionToIds({ query: { filter, q: 'dune' } }, user)).resolves.toEqual([10, 11]);
      expect(libraryService.findAccessibleLibraryIds).toHaveBeenCalledWith(user);
      expect(queryBuilder.buildWhere).toHaveBeenCalledWith(filter, {
        accessibleLibraryIds: [5, 9],
        implicitLibraryId: undefined,
        userId: 42,
        q: 'dune',
        timeZone: 'UTC',
        contentFilters: EMPTY_CONTENT_FILTER_RULES,
      });
      expect(bookRepo.findIdsByWhere).toHaveBeenCalledWith('where-clause', {});
    });

    it('restricts query selections to the requested accessible library', async () => {
      const { service, bookRepo, libraryService, queryBuilder } = makeService();
      const user = makeUser({ id: 7 });
      libraryService.findAccessibleLibraryIds.mockResolvedValue([5, 9]);
      queryBuilder.buildWhere.mockReturnValue('library-where');
      bookRepo.findIdsByWhere.mockResolvedValue([22]);

      await expect(service.resolveSelectionToIds({ query: { libraryId: 9 } }, user)).resolves.toEqual([22]);
      expect(queryBuilder.buildWhere).toHaveBeenCalledWith(undefined, {
        accessibleLibraryIds: [9],
        implicitLibraryId: 9,
        userId: 7,
        q: undefined,
        timeZone: 'UTC',
        contentFilters: EMPTY_CONTENT_FILTER_RULES,
      });
      expect(bookRepo.findIdsByWhere).toHaveBeenCalledWith('library-where', {});
    });

    it('folds linked editions in a query selection when the request asks for it', async () => {
      const { service, bookRepo, libraryService, queryBuilder } = makeService();
      const user = makeUser({ id: 7 });
      libraryService.findAccessibleLibraryIds.mockResolvedValue([5]);
      queryBuilder.buildWhere.mockReturnValue('folded-where');
      bookRepo.findIdsByWhere.mockResolvedValue([31]);

      await expect(service.resolveSelectionToIds({ query: { collapseLinked: true } }, user)).resolves.toEqual([31]);
      expect(bookRepo.findIdsByWhere).toHaveBeenCalledWith('folded-where', { collapseLinkedForUserId: 7 });
    });

    it('rejects query selections for inaccessible libraries', async () => {
      const { service, libraryService, queryBuilder, bookRepo } = makeService();
      libraryService.findAccessibleLibraryIds.mockResolvedValue([5]);

      await expect(service.resolveSelectionToIds({ query: { libraryId: 9 } }, makeUser())).rejects.toThrow(ForbiddenException);
      expect(queryBuilder.buildWhere).not.toHaveBeenCalled();
      expect(bookRepo.findIdsByWhere).not.toHaveBeenCalled();
    });

    it('throws when neither bookIds nor query is provided', async () => {
      const { service } = makeService();

      await expect(service.resolveSelectionToIds({}, makeUser())).rejects.toThrow(BadRequestException);
    });
  });

  describe('embedAudioCover', () => {
    it('refuses a book the user cannot edit before touching any file', async () => {
      const { service, bookRepo, fileWriteService } = makeService();
      bookRepo.findLibraryIdByBookId.mockResolvedValue(null);

      await expect(service.embedAudioCover(999, makeUser())).rejects.toThrow(NotFoundException);

      expect(fileWriteService.embedAudioCover).not.toHaveBeenCalled();
    });

    it("embeds on the user's behalf and returns the write result as it is", async () => {
      const { service, bookRepo, fileWriteService } = makeService();
      bookRepo.findLibraryIdByBookId.mockResolvedValue(1);
      const result = { status: 'skipped', fieldsWritten: [], durationMs: 3, reason: 'no audiobook cover' };
      fileWriteService.embedAudioCover.mockResolvedValue(result);

      await expect(service.embedAudioCover(10, makeUser({ id: 7 }))).resolves.toEqual(result);

      expect(fileWriteService.embedAudioCover).toHaveBeenCalledWith(10, 7);
    });
  });

  describe('embedAudioCoverBulkItem', () => {
    const user = makeUser({ id: 7 });

    function arrange() {
      const context = makeService();
      context.bookRepo.findLibraryIdByBookId.mockResolvedValue(7);
      return context;
    }

    it('embeds one book as the actor and returns the write result', async () => {
      const { service, fileWriteService } = arrange();
      fileWriteService.embedAudioCover.mockResolvedValue({ status: 'success', code: 'embedded', fieldsWritten: ['audioCoverBytes'], durationMs: 1 });

      await expect(service.embedAudioCoverBulkItem(2, user)).resolves.toEqual({
        status: 'success',
        code: 'embedded',
        fieldsWritten: ['audioCoverBytes'],
        durationMs: 1,
      });
      expect(fileWriteService.embedAudioCover).toHaveBeenCalledWith(2, 7);
    });

    it('records an unexpected error as a failed book instead of throwing', async () => {
      const { service, fileWriteService } = arrange();
      fileWriteService.embedAudioCover.mockRejectedValue(new Error('db down'));

      await expect(service.embedAudioCoverBulkItem(1, user)).resolves.toEqual({
        status: 'failed',
        code: 'failed',
        fieldsWritten: [],
        durationMs: 0,
        reason: 'unexpected error',
      });
    });

    it('passes over a book that is gone or no longer editable without touching its files', async () => {
      const { service, bookRepo, libraryService, fileWriteService } = arrange();
      bookRepo.findLibraryIdByBookId.mockResolvedValueOnce(null);
      libraryService.verifyAccessLevel.mockRejectedValueOnce(new ForbiddenException('Editor access required'));

      await expect(service.embedAudioCoverBulkItem(1, user)).resolves.toEqual(expect.objectContaining({ status: 'skipped', code: 'not-found' }));
      await expect(service.embedAudioCoverBulkItem(2, user)).resolves.toEqual(expect.objectContaining({ status: 'skipped', code: 'no-access' }));

      expect(fileWriteService.embedAudioCover).not.toHaveBeenCalled();
    });
  });

  describe('writeAndRename', () => {
    it('throws NotFoundException when book does not exist', async () => {
      const { service, bookRepo } = makeService();
      bookRepo.findLibraryIdByBookId.mockResolvedValue(null);

      await expect(service.writeAndRename(999, makeUser())).rejects.toThrow(NotFoundException);
    });

    it('cancels pending write and rename before executing', async () => {
      const { service, bookRepo, fileWriteService, fileRenameService } = makeService();
      bookRepo.findLibraryIdByBookId.mockResolvedValue(1);
      fileWriteService.writeToFile.mockResolvedValue({ status: 'success', fieldsWritten: [], durationMs: 0 });
      fileRenameService.performRename.mockResolvedValue({ status: 'skipped', durationMs: 0, reason: 'path unchanged' });

      await service.writeAndRename(10, makeUser());

      expect(fileWriteService.cancelPendingWrite).toHaveBeenCalledWith(10);
      expect(fileRenameService.cancelPendingRename).toHaveBeenCalledWith(10);
    });

    it('calls writeToFile with force=true and suppressNotification=true', async () => {
      const { service, bookRepo, fileWriteService, fileRenameService } = makeService();
      bookRepo.findLibraryIdByBookId.mockResolvedValue(1);
      fileWriteService.writeToFile.mockResolvedValue({ status: 'success', fieldsWritten: ['title'], durationMs: 5 });
      fileRenameService.performRename.mockResolvedValue({ status: 'skipped', durationMs: 0, reason: 'path unchanged' });

      await service.writeAndRename(10, makeUser({ id: 7 }));

      expect(fileWriteService.writeToFile).toHaveBeenCalledWith(10, 'sync', 7, false, true, true);
    });

    it('calls performRename with force=true and suppressNotification=true', async () => {
      const { service, bookRepo, fileWriteService, fileRenameService } = makeService();
      bookRepo.findLibraryIdByBookId.mockResolvedValue(1);
      fileWriteService.writeToFile.mockResolvedValue({ status: 'success', fieldsWritten: [], durationMs: 0 });
      fileRenameService.performRename.mockResolvedValue({ status: 'success', durationMs: 10, oldPath: '/a', newPath: '/b' });

      await service.writeAndRename(10, makeUser({ id: 7 }));

      expect(fileRenameService.performRename).toHaveBeenCalledWith(10, 7, true, true);
    });

    it('returns write and rename results combined', async () => {
      const { service, bookRepo, fileWriteService, fileRenameService } = makeService();
      bookRepo.findLibraryIdByBookId.mockResolvedValue(1);
      fileWriteService.writeToFile.mockResolvedValue({ status: 'success', fieldsWritten: ['title', 'authors'], durationMs: 20 });
      fileRenameService.performRename.mockResolvedValue({ status: 'success', durationMs: 10, oldPath: '/old', newPath: '/new' });
      fileWriteService.findLibraryWriteSettingsForBook.mockResolvedValue({ fileWriteEnabled: true, fileRenameEnabled: false });

      const result = await service.writeAndRename(10, makeUser());

      expect(result.write).toEqual({ status: 'success', fieldsWritten: ['title', 'authors'], durationMs: 20 });
      expect(result.rename).toEqual({ status: 'success', durationMs: 10, oldPath: '/old', newPath: '/new' });
    });

    it('includes libraryAutoWriteEnabled and libraryAutoRenameEnabled from settings', async () => {
      const { service, bookRepo, fileWriteService, fileRenameService } = makeService();
      bookRepo.findLibraryIdByBookId.mockResolvedValue(1);
      fileWriteService.writeToFile.mockResolvedValue({ status: 'success', fieldsWritten: [], durationMs: 0 });
      fileRenameService.performRename.mockResolvedValue({ status: 'skipped', durationMs: 0, reason: 'path unchanged' });
      fileWriteService.findLibraryWriteSettingsForBook.mockResolvedValue({ fileWriteEnabled: true, fileRenameEnabled: true });

      const result = await service.writeAndRename(10, makeUser());

      expect(result.libraryAutoWriteEnabled).toBe(true);
      expect(result.libraryAutoRenameEnabled).toBe(true);
    });

    it('returns write=failed but still runs rename when writeToFile throws', async () => {
      const { service, bookRepo, fileWriteService, fileRenameService } = makeService();
      bookRepo.findLibraryIdByBookId.mockResolvedValue(1);
      fileWriteService.writeToFile.mockRejectedValue(new Error('disk error'));
      fileRenameService.performRename.mockResolvedValue({ status: 'success', durationMs: 5, oldPath: '/old', newPath: '/new' });

      const result = await service.writeAndRename(10, makeUser());

      expect(result.write.status).toBe('failed');
      expect(result.write.reason).toBe('disk error');
      expect(result.rename.status).toBe('success');
    });

    it('returns rename=failed but reports write result when performRename throws', async () => {
      const { service, bookRepo, fileWriteService, fileRenameService } = makeService();
      bookRepo.findLibraryIdByBookId.mockResolvedValue(1);
      fileWriteService.writeToFile.mockResolvedValue({ status: 'success', fieldsWritten: ['title'], durationMs: 5 });
      fileRenameService.performRename.mockRejectedValue(new Error('rename crashed'));

      const result = await service.writeAndRename(10, makeUser());

      expect(result.write.status).toBe('success');
      expect(result.rename.status).toBe('failed');
      expect(result.rename.reason).toBe('rename crashed');
    });

    it('returns skipped write when fileWriteService is null', async () => {
      const {
        bookRepo,
        libraryService,
        queryBuilder,
        metadataService,
        scoreService,
        pipeline,
        config,
        appSettings,
        userBookStatusService,
        userBookNoteService,
        narratorService,
        comicMetadataService,
        customMetadataService,
        bookMetadataLockService,
        coverStore,
        selfWriteRegistry,
        embedder,
        fileRenameService,
        achievementEvents,
      } = makeService();
      bookRepo.findLibraryIdByBookId.mockResolvedValue(1);
      fileRenameService.performRename.mockResolvedValue({ status: 'skipped', durationMs: 0, reason: 'disabled' });

      const serviceWithoutFileWrite = new BookService(
        { beginFileWrites: vi.fn().mockResolvedValue(null) } as never,
        bookRepo as never,
        libraryService as never,
        queryBuilder as never,
        metadataService as never,
        scoreService as never,
        pipeline as never,
        config as never,
        appSettings as never,
        userBookStatusService as never,
        userBookNoteService as never,
        narratorService as never,
        comicMetadataService as never,
        customMetadataService as never,
        bookMetadataLockService as never,
        coverStore as never,
        selfWriteRegistry,
        new FileLockService(),
        embedder as never,
        null as never,
        fileRenameService as never,
        achievementEvents as never,
      );

      const result = await serviceWithoutFileWrite.writeAndRename(10, makeUser());

      expect(result.write.status).toBe('skipped');
      expect(result.write.reason).toContain('unavailable');
    });

    it('returns skipped rename when fileRenameService is null', async () => {
      const {
        bookRepo,
        libraryService,
        queryBuilder,
        metadataService,
        scoreService,
        pipeline,
        config,
        appSettings,
        userBookStatusService,
        userBookNoteService,
        narratorService,
        comicMetadataService,
        customMetadataService,
        bookMetadataLockService,
        coverStore,
        selfWriteRegistry,
        embedder,
        fileWriteService,
        achievementEvents,
      } = makeService();
      bookRepo.findLibraryIdByBookId.mockResolvedValue(1);
      fileWriteService.writeToFile.mockResolvedValue({ status: 'success', fieldsWritten: [], durationMs: 0 });

      const serviceWithoutRename = new BookService(
        { beginFileWrites: vi.fn().mockResolvedValue(null) } as never,
        bookRepo as never,
        libraryService as never,
        queryBuilder as never,
        metadataService as never,
        scoreService as never,
        pipeline as never,
        config as never,
        appSettings as never,
        userBookStatusService as never,
        userBookNoteService as never,
        narratorService as never,
        comicMetadataService as never,
        customMetadataService as never,
        bookMetadataLockService as never,
        coverStore as never,
        selfWriteRegistry,
        new FileLockService(),
        embedder as never,
        fileWriteService as never,
        null as never,
        achievementEvents as never,
      );

      const result = await serviceWithoutRename.writeAndRename(10, makeUser());

      expect(result.rename.status).toBe('skipped');
      expect(result.rename.reason).toContain('unavailable');
    });
  });

  describe('renameFile', () => {
    const user = makeUser({ id: 1 });
    const oldPath = '/library/Author/old.epub';
    const newPath = '/library/Author/new.epub';

    function fileRow(overrides: Record<string, unknown> = {}) {
      return {
        id: 100,
        absolutePath: oldPath,
        relPath: 'Author/old.epub',
        libraryFolderPath: '/library',
        format: 'epub',
        role: 'content',
        bookId: 10,
        libraryId: 1,
        ...overrides,
      };
    }

    function setup(bookFolderPath: string, file = fileRow()) {
      const ctx = makeService();
      ctx.bookRepo.findFileById = vi.fn().mockResolvedValue(file);
      ctx.bookRepo.findBookBase = vi.fn().mockResolvedValue({ id: 10, folderPath: bookFolderPath });
      vi.mocked(rename).mockResolvedValue(undefined);
      return ctx;
    }

    it('renames the file and moves its record, leaving a book keyed by its folder alone', async () => {
      const { service, bookRepo } = setup('/library/Author');

      await service.renameFile(100, { filename: 'new.epub' }, user);

      expect(bookRepo.moveBookFilePath).toHaveBeenCalledTimes(1);
      expect(bookRepo.moveBookFilePath).toHaveBeenCalledWith(100, { absolutePath: newPath, relPath: 'Author/new.epub' }, null);
      expect(rename).toHaveBeenCalledWith(oldPath, newPath);
      expect(bookRepo.findBookIdAtFolderPath).not.toHaveBeenCalled();
    });

    it('moves the book key with the file when the book is filed under that file', async () => {
      const { service, bookRepo } = setup(oldPath);

      await service.renameFile(100, { filename: 'new.epub' }, user);

      expect(bookRepo.findBookIdAtFolderPath).toHaveBeenCalledWith(1, newPath);
      expect(bookRepo.moveBookFilePath).toHaveBeenCalledWith(
        100,
        { absolutePath: newPath, relPath: 'Author/new.epub' },
        { bookId: 10, folderPath: newPath },
      );
      expect(rename).toHaveBeenCalledWith(oldPath, newPath);
      expect(bookRepo.moveBookFilePath.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(rename).mock.invocationCallOrder[0]);
    });

    it('holds watcher events for both paths until the rename has finished', async () => {
      const { service, selfWriteRegistry } = setup(oldPath);
      const suppressedDuringRename: boolean[] = [];
      vi.mocked(rename).mockImplementationOnce(() => {
        suppressedDuringRename.push(selfWriteRegistry.isSuppressed(oldPath), selfWriteRegistry.isSuppressed(newPath));
        return Promise.resolve();
      });

      await service.renameFile(100, { filename: 'new.epub' }, user);

      expect(suppressedDuringRename).toEqual([true, true]);
      expect(selfWriteRegistry.isSuppressed(oldPath)).toBe(false);
      expect(selfWriteRegistry.isSuppressed(newPath)).toBe(false);
    });

    it('refuses a name another file record already uses, before touching anything', async () => {
      const { service, bookRepo } = setup(oldPath);
      bookRepo.isFilePathTaken.mockResolvedValue(true);

      await expect(service.renameFile(100, { filename: 'new.epub' }, user)).rejects.toThrow(ConflictException);

      expect(bookRepo.isFilePathTaken).toHaveBeenCalledWith(newPath);
      expect(bookRepo.moveBookFilePath).not.toHaveBeenCalled();
      expect(rename).not.toHaveBeenCalled();
    });

    it('refuses a name another book is already filed under', async () => {
      const { service, bookRepo } = setup(oldPath);
      bookRepo.findBookIdAtFolderPath.mockResolvedValue(11);

      await expect(service.renameFile(100, { filename: 'new.epub' }, user)).rejects.toThrow(ConflictException);

      expect(bookRepo.moveBookFilePath).not.toHaveBeenCalled();
      expect(rename).not.toHaveBeenCalled();
    });

    it('refuses to replace a file that already exists on disk', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'bo-rename-file-'));
      try {
        writeFileSync(join(dir, 'old.epub'), 'old');
        writeFileSync(join(dir, 'taken.epub'), 'someone else');
        const file = fileRow({ absolutePath: join(dir, 'old.epub'), relPath: 'old.epub', libraryFolderPath: dir });
        const { service, bookRepo } = setup(join(dir, 'old.epub'), file);

        await expect(service.renameFile(100, { filename: 'taken.epub' }, user)).rejects.toThrow(ConflictException);

        expect(bookRepo.moveBookFilePath).not.toHaveBeenCalled();
        expect(rename).not.toHaveBeenCalled();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('allows a rename that only changes letter case', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'bo-rename-file-'));
      try {
        writeFileSync(join(dir, 'old.epub'), 'old');
        const file = fileRow({ absolutePath: join(dir, 'old.epub'), relPath: 'old.epub', libraryFolderPath: dir });
        const { service, bookRepo } = setup(join(dir, 'old.epub'), file);

        await service.renameFile(100, { filename: 'Old.epub' }, user);

        expect(bookRepo.moveBookFilePath).toHaveBeenCalledWith(
          100,
          { absolutePath: join(dir, 'Old.epub'), relPath: 'Old.epub' },
          { bookId: 10, folderPath: join(dir, 'Old.epub') },
        );
        expect(rename).toHaveBeenCalledWith(join(dir, 'old.epub'), join(dir, 'Old.epub'));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('restores the records when the file cannot be renamed on disk', async () => {
      const { service, bookRepo } = setup(oldPath);
      vi.mocked(rename).mockRejectedValueOnce(Object.assign(new Error('permission denied'), { code: 'EACCES' }));

      await expect(service.renameFile(100, { filename: 'new.epub' }, user)).rejects.toThrow(BadRequestException);

      expect(bookRepo.moveBookFilePath).toHaveBeenCalledTimes(2);
      expect(bookRepo.moveBookFilePath).toHaveBeenNthCalledWith(
        2,
        100,
        { absolutePath: oldPath, relPath: 'Author/old.epub' },
        { bookId: 10, folderPath: oldPath },
      );
    });

    it('reports a name claimed while the records were being written as a conflict', async () => {
      const { service, bookRepo } = setup(oldPath);
      bookRepo.moveBookFilePath.mockRejectedValueOnce(Object.assign(new Error('duplicate key value'), { code: '23505' }));

      await expect(service.renameFile(100, { filename: 'new.epub' }, user)).rejects.toThrow(ConflictException);

      expect(rename).not.toHaveBeenCalled();
    });

    it('waits for another operation on the same book, then reads the file again', async () => {
      const { service, bookRepo, fileLocks } = setup(oldPath);
      let release!: () => void;
      const held = fileLocks.withLock(bookOperationLockKey(10), () => new Promise<void>((resolve) => (release = resolve)));

      const renaming = service.renameFile(100, { filename: 'new.epub' }, user);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(bookRepo.findFileById).toHaveBeenCalledTimes(1);
      expect(rename).not.toHaveBeenCalled();

      release();
      await held;
      await renaming;
      expect(bookRepo.findFileById).toHaveBeenCalledTimes(2);
      expect(rename).toHaveBeenCalledWith(oldPath, newPath);
    });

    it('stops when the file moved to another book while it waited', async () => {
      const { service, bookRepo } = setup(oldPath);
      bookRepo.findFileById = vi
        .fn()
        .mockResolvedValueOnce(fileRow())
        .mockResolvedValueOnce(fileRow({ bookId: 11 }));

      await expect(service.renameFile(100, { filename: 'new.epub' }, user)).rejects.toThrow(ConflictException);

      expect(bookRepo.moveBookFilePath).not.toHaveBeenCalled();
      expect(rename).not.toHaveBeenCalled();
    });

    it('throws BadRequestException for invalid filename', async () => {
      const { service } = setup(oldPath);

      await expect(service.renameFile(100, { filename: '../new.epub' }, user)).rejects.toThrow(BadRequestException);
      await expect(service.renameFile(100, { filename: 'dir/new.epub' }, user)).rejects.toThrow(BadRequestException);
      await expect(service.renameFile(100, { filename: 'bad\0name.epub' }, user)).rejects.toThrow(BadRequestException);
      await expect(service.renameFile(100, { filename: `${'a'.repeat(256)}.epub` }, user)).rejects.toThrow(BadRequestException);
      expect(rename).not.toHaveBeenCalled();
    });

    it('leaves the file and its records alone when no new name is given', async () => {
      const { service, bookRepo } = setup(oldPath);

      await service.renameFile(100, { filename: 'old.epub' }, user);
      await service.renameFile(100, {}, user);

      expect(rename).not.toHaveBeenCalled();
      expect(bookRepo.moveBookFilePath).not.toHaveBeenCalled();
      expect(bookRepo.updateBookFile).not.toHaveBeenCalled();
    });
  });

  describe('deleteFile', () => {
    it('leaves the file and its record intact when editor access is denied', async () => {
      const { service, bookRepo, libraryService } = makeService();
      const user = makeUser();
      bookRepo.findFileById.mockResolvedValue({ absolutePath: '/path/to/book.epub', bookId: 10, libraryId: 7 });
      bookRepo.deleteBookFile = vi.fn();
      libraryService.verifyAccessLevel.mockRejectedValue(new ForbiddenException());

      await expect(service.deleteFile(100, user)).rejects.toBeInstanceOf(ForbiddenException);

      expect(libraryService.verifyAccessLevel).toHaveBeenCalledWith(user, 7, 'editor');
      expect(rm).not.toHaveBeenCalled();
      expect(bookRepo.deleteBookFile).not.toHaveBeenCalled();
    });

    it('deletes file on disk and updates db and marks missing if last file', async () => {
      const { service, bookRepo, libraryService } = makeService();
      const user = makeUser({ id: 1 });
      const fileId = 100;
      const file = { absolutePath: '/path/to/old.epub', bookId: 10, libraryId: 1 };

      bookRepo.findFileById = vi.fn().mockResolvedValue(file);
      libraryService.checkLibraryAccess = vi.fn().mockResolvedValue(true);

      vi.mocked(rm).mockResolvedValue(undefined);
      bookRepo.deleteBookFile = vi.fn().mockResolvedValue(undefined);
      bookRepo.findFilesForBook = vi.fn().mockResolvedValue([]);
      bookRepo.findBookBase = vi.fn().mockResolvedValue({ id: 10, primaryFileId: 100 });
      bookRepo.updateBookPrimaryFile = vi.fn().mockResolvedValue(undefined);

      const coverReconciler = { enqueue: vi.fn().mockResolvedValue(undefined) };
      (service as unknown as { coverReconciler: typeof coverReconciler }).coverReconciler = coverReconciler;

      await service.deleteFile(fileId, user);

      expect(rm).toHaveBeenCalledWith('/path/to/old.epub', { force: true });
      expect(bookRepo.deleteBookFile).toHaveBeenCalledWith(fileId);
      expect(bookRepo.updateBookPrimaryFile).toHaveBeenCalledWith(10, null);
      expect(coverReconciler.enqueue).toHaveBeenCalledWith([10], { filesChanged: true });
      expect((service as unknown as { bookChanges: { notify: unknown } }).bookChanges.notify).toHaveBeenCalledExactlyOnceWith({ bookIds: [10] });
    });

    it('elects new primary file if deleted file was primary and other files exist', async () => {
      const { service, bookRepo, libraryService } = makeService();
      const user = makeUser({ id: 1 });
      const fileId = 100;
      const file = { absolutePath: '/path/to/old.epub', bookId: 10, libraryId: 1 };

      bookRepo.findFileById = vi.fn().mockResolvedValue(file);
      libraryService.checkLibraryAccess = vi.fn().mockResolvedValue(true);

      vi.mocked(rm).mockResolvedValue(undefined);
      bookRepo.deleteBookFile = vi.fn().mockResolvedValue(undefined);
      bookRepo.findFilesForBook = vi.fn().mockResolvedValue([
        { id: 100, role: 'content' },
        { id: 101, role: 'content' },
      ]);
      bookRepo.findBookBase = vi.fn().mockResolvedValue({ id: 10, primaryFileId: 100 });
      bookRepo.updateBookPrimaryFile = vi.fn().mockResolvedValue(undefined);

      await service.deleteFile(fileId, user);

      expect(rm).toHaveBeenCalledWith('/path/to/old.epub', { force: true });
      expect(bookRepo.deleteBookFile).toHaveBeenCalledWith(fileId);
      expect(bookRepo.updateBookPrimaryFile).toHaveBeenCalledWith(10, 101);
    });

    it('uses library format priority and read-aloud capability when replacing a deleted primary', async () => {
      const { service, bookRepo, libraryService } = makeService();
      const user = makeUser({ id: 1 });
      const fileId = 100;
      const file = { absolutePath: '/path/to/old.epub', bookId: 10, libraryId: 1 };

      bookRepo.findFileById = vi.fn().mockResolvedValue(file);
      libraryService.checkLibraryAccess = vi.fn().mockResolvedValue(true);
      libraryService.findOne.mockResolvedValue({
        readingThreshold: 1,
        markAsFinishedPercentComplete: 99,
        formatPriority: ['epub', 'm4b'],
      });
      vi.mocked(rm).mockResolvedValue(undefined);
      bookRepo.deleteBookFile = vi.fn().mockResolvedValue(undefined);
      bookRepo.findFilesForBook = vi.fn().mockResolvedValue([
        { id: 100, role: 'content', format: 'epub', sizeBytes: 100, mediaOverlayAvailable: false },
        { id: 101, role: 'content', format: 'epub', sizeBytes: 100, mediaOverlayAvailable: false },
        { id: 102, role: 'content', format: 'epub', sizeBytes: 100, mediaOverlayAvailable: true },
        { id: 103, role: 'content', format: 'm4b', sizeBytes: 100, mediaOverlayAvailable: false },
      ]);
      bookRepo.findBookBase = vi.fn().mockResolvedValue({ id: 10, primaryFileId: 100 });

      await service.deleteFile(fileId, user);

      expect(libraryService.findOne).toHaveBeenCalledWith(1);
      expect(bookRepo.updateBookPrimaryFile).toHaveBeenCalledWith(10, 102);
    });

    it('preserves the database row and primary file when disk deletion fails', async () => {
      const { service, bookRepo } = makeService();
      const fileId = 100;
      const file = { absolutePath: '/path/to/old.epub', bookId: 10, libraryId: 1 };

      bookRepo.findFileById = vi.fn().mockResolvedValue(file);
      bookRepo.deleteBookFile = vi.fn();
      bookRepo.findFilesForBook = vi.fn();
      bookRepo.findBookBase = vi.fn();
      bookRepo.updateBookPrimaryFile = vi.fn();
      vi.mocked(rm).mockRejectedValue(Object.assign(new Error('permission denied'), { code: 'EACCES' }));

      await expect(service.deleteFile(fileId, makeUser())).rejects.toBeInstanceOf(InternalServerErrorException);

      expect(rm).toHaveBeenCalledWith(file.absolutePath, { force: true });
      expect(bookRepo.findBookBase).not.toHaveBeenCalled();
      expect(bookRepo.deleteBookFile).not.toHaveBeenCalled();
      expect(bookRepo.findFilesForBook).not.toHaveBeenCalled();
      expect(bookRepo.updateBookPrimaryFile).not.toHaveBeenCalled();
    });
  });
});
