import { isTransientRegexFailure, RegexMetadataService } from '../metadata/regex/regex-metadata.service';
import type { ChannelFacts, RegexMetadataConfig, RegexMetadataPreview } from '@bookorbit/types';
import { ConflictException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, Optional } from '@nestjs/common';
import { createHash } from 'crypto';
import { mapWithConcurrency, pipelineWithConcurrency } from '../../common/utils/batch.utils';
import { buildPathExcludeMatcher, type PathExcludeMatcher } from '../../common/fs-walk.utils';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { seriesUnitsApplyToPath } from '../../common/utils/series-unit.utils';
import { audioBookPercentageAt, compareBookFilePaths, remapAudioBookPosition, type AudioTrackSpan } from '../../common/utils/audio-track-order.utils';
import { preferredAudioVersion } from '../../common/utils/audiobook-chapters.utils';
import { compareAudioTracks } from '../../common/utils/book-media.utils';
import { isInsideRoot } from '../../common/utils/file-move.utils';
import { pathsReferToSameEntry } from '../../common/utils/path-identity.utils';
import { selectPrimaryFileKeepingCurrent } from '../../common/utils/primary-file-selection.utils';
import { SelfWriteRegistry } from '../../common/services/self-write-registry.service';
import { LibraryOperationGate, type LibraryOperationRelease } from '../../common/services/library-operation-gate.service';

import type {
  AddedAtSource,
  BookMissingEvent,
  BookTransferredEvent,
  CoverRefreshProgressEvent,
  LibraryLastScan,
  LibraryScanHistoryEntry,
  ScanBooksAddedEvent,
  ScanJobStatus,
  ScanProgressEvent,
  ScanTriggeredBy,
} from '@bookorbit/types';
import { FOLDER_SERIES_REGEX_METADATA, NotificationType, resolveRegexMetadataConfig } from '@bookorbit/types';
import { AchievementEventsService, ACHIEVEMENT_EVENT_LIBRARY_CATALOG_CHANGED } from '../achievement/achievement-events.service';
import { BookMetadataFetchOrchestratorService } from '../book-metadata-fetch/book-metadata-fetch-orchestrator.service';
import { BookCoverStore } from '../book-cover-store/book-cover-store.service';
import { selectEmbeddedCoverSources } from '../book-cover-store/cover-sources';
import { JobChangesService } from '../jobs/job-changes.service';
import { CoverSlotReconciler } from '../metadata/cover-slot-reconciler.service';
import type { AudioChapterProbe } from '../metadata/extractors/audio.extractor';
import { MetadataService } from '../metadata/metadata.service';
import { NewBooksAnnouncer } from '../notification/channels/new-books-announcer.service';
import { NotificationService, type NotifyPayload } from '../notification/notification.service';
import type { BookFile } from '../../db/schema';
import { ScanGateway } from './scan.gateway';
import { ScanJobStore } from './scan-job-store.service';
import { basename, dirname, join, relative, sep } from 'path';
import { realpath, readdir, stat } from 'fs/promises';

import { classifyFile, DEFAULT_FORMAT_PRIORITY, FileRole, isAudioFormat } from './lib/classify';
import { createFileHasher, type FileHasher } from './lib/file-hasher';
import { isRecordedFile } from './lib/recorded-file';
import { computeFileHash } from './lib/hash';
import { IndexedMap } from './lib/indexed-map';
import { waitForStability } from '../../common/utils/fs-stability.utils';
import {
  BookCandidate,
  FileStat,
  earliestContentTime,
  findBookCandidates,
  findLooseFileCandidates,
  buildSingleBookCandidate,
  isDiscDirectory,
  type WalkResult,
} from './lib/walk';
import { directoriesOwnedElsewhere, foldersYieldingTo, owningRoot, type LibraryRoot } from './lib/library-roots';
import { ScannerRepository } from './scanner.repository';
import { assembleBookCards } from '../book/utils/assemble-book-cards';
import { LIBRARY_METADATA_PRECEDENCE_DEFAULT } from '../library/library.constants';
import { inspectEpubMediaOverlayFields, type EpubMediaOverlayColumnFields } from '../reader/epub/epub-media-overlay-capability';

interface BookEntry {
  id: number;
  status: string;
  folderPath: string;
  primaryFileId?: number | null;
}

interface FileByPathEntry {
  id: number;
  bookId: number;
  relPath: string | null;
  ino: bigint;
  sizeBytes: number | null;
  mtime: Date | null;
  fileHash: string | null;
  durationSeconds?: number | null;
  sortOrder: number | null;
  mediaOverlayAvailable: boolean;
  mediaOverlayCheckedAt: Date | null;
  /** Absent when the caller did not load it, which leaves the stored role alone. */
  role?: string | null;
}

interface FileByInoEntry {
  id: number;
  bookId: number;
  absolutePath: string;
  sizeBytes: number | null;
  mtime: Date | null;
}

/** Known files by path, also found by file id and by fingerprint. */
type FileByPathMap = IndexedMap<string, FileByPathEntry, 'id' | 'hash'>;
/** Known files by inode, also found by file id. */
type FileByInoMap = IndexedMap<bigint, FileByInoEntry, 'id'>;

function createFileByPathMap(entries?: Iterable<readonly [string, FileByPathEntry]>): FileByPathMap {
  return new IndexedMap<string, FileByPathEntry, 'id' | 'hash'>({ id: (entry) => entry.id, hash: (entry) => entry.fileHash }, entries);
}

function createFileByInoMap(entries?: Iterable<readonly [bigint, FileByInoEntry]>): FileByInoMap {
  return new IndexedMap<bigint, FileByInoEntry, 'id'>({ id: (entry) => entry.id }, entries);
}

interface ScanLookupMaps {
  bookByFolderPath: Map<string, BookEntry>;
  booksByParentDir: Map<string, BookEntry[]>;
  fileByPath: FileByPathMap;
  fileByIno: FileByInoMap;
  fileIdsByBookId: Map<number, Set<number>>;
}

interface RegexScanContext {
  config: RegexMetadataConfig | null;
  disabled: boolean;
  /** Books whose rules could not run even after a retry; past the limit the rest of the scan skips regex. */
  failures: number;
}

const REGEX_SCAN_FAILURE_LIMIT = 3;

function createRegexScanContext(config: RegexMetadataConfig | null | undefined): RegexScanContext {
  return { config: resolveRegexMetadataConfig(config), disabled: false, failures: 0 };
}

interface LibraryScanSettings {
  regexContext: RegexScanContext;
  allowedFormats: string[];
  formatPriority: string[];
  metadataPrecedence: string[];
  excludePatterns: string[];
  excludePath: PathExcludeMatcher;
  organizationMode: OrganizationMode;
  addedAtSource: AddedAtSource;
}

type TargetedScanJob =
  | { type: 'book' | 'directory'; path: string; libraryId: number }
  | { type: 'registered'; path: string; libraryId: number; bookId: number; fileId: number };

const METADATA_FORMATS = new Set([
  'epub',
  'kepub',
  'mobi',
  'azw3',
  'azw',
  'cbz',
  'cbr',
  'cb7',
  'fb2',
  'pdf',
  'djvu',
  'm4b',
  'mp3',
  'm4a',
  'opus',
  'ogg',
  'flac',
  'opf',
]);
const SCANNER_METADATA_SOURCES = ['embedded', 'opfFile'] as const;
const COVER_RECONCILE_BATCH_SIZE = 500;
const COVER_REFRESH_BATCH_SIZE = 5;
// Books that become visible reach the library page in batches: a full one goes at once, a partial
// one this long after its first book, which keeps a slow scan's books arriving one by one.
const BOOK_EMIT_BUFFER_SIZE = 20;
const BOOK_EMIT_FLUSH_INTERVAL_MS = 250;
const BOOK_STATUS_NOTIFY_DEBOUNCE_MS = 1000;
const BOOK_MISSING_NOTIFY_DEBOUNCE_MS = 5000;
const WATCHER_NOTIFY_DEBOUNCE_MS = 30_000;
const LIBRARY_ROOTS_CACHE_MS = 5_000;
const TARGETED_BOOK_SCAN_MAX_CONCURRENCY = 8;
const MAX_PENDING_FILE_REPAIRS = 256;
// Books a full scan reads at once; each reads up to AUDIO_DURATION_PROBE_CONCURRENCY files itself.
const FULL_SCAN_BOOK_READ_CONCURRENCY = 4;
const MISSING_FILE_STAT_BATCH_SIZE = 50;
const AUDIO_DURATION_PROBE_CONCURRENCY = 4;
const MEDIA_OVERLAY_REPAIR_CONCURRENCY = 4;
type OrganizationMode = 'book_per_file' | 'book_per_folder';

function isUnderAnyDir(absolutePath: string, dirs: Set<string>): boolean {
  for (const dir of dirs) {
    if (absolutePath === dir || absolutePath.startsWith(dir + sep)) return true;
  }
  return false;
}

interface ScanCounts {
  addedCount: number;
  updatedCount: number;
  missingCount: number;
}

type ScannerMetadataSource = (typeof SCANNER_METADATA_SOURCES)[number];

interface RegisteredFile {
  fileId: number;
  format: string | null;
  role: FileRole;
  absolutePath: string;
  sizeBytes: number;
  durationSeconds: number | null;
  isNew: boolean;
  wasReassigned: boolean;
  wasChanged: boolean;
  wasPathChanged: boolean;
  /** Where the file was when it was last seen, when that is not where it is now. */
  previousRelPath?: string | null;
  mediaOverlayAvailable: boolean;
  /** This book's stored sort order for the file before this scan; null when the file is new to it. */
  previousSortOrder: number | null;
}

type StoredBookFile = Awaited<ReturnType<ScannerRepository['findBookFilesByBookIds']>>[number];

export type LibraryRulesOutcome = 'updated' | 'unchanged' | 'skipped' | 'file_unavailable' | 'rules_unavailable' | 'rules_invalid';

/** Files read back from the database, shaped like a scan that found nothing new about them. */
function storedFilesAsRegistered(files: StoredBookFile[]): RegisteredFile[] {
  return files.map((file) => ({
    fileId: file.id,
    format: file.format,
    role: file.role as FileRole,
    absolutePath: file.absolutePath,
    sizeBytes: file.sizeBytes ?? 0,
    durationSeconds: file.durationSeconds,
    isNew: false,
    wasReassigned: false,
    wasChanged: false,
    wasPathChanged: false,
    mediaOverlayAvailable: file.mediaOverlayAvailable,
    previousSortOrder: file.sortOrder,
  }));
}

interface MetadataExtractionSource {
  key: ScannerMetadataSource;
  file: RegisteredFile;
  format: string;
}

interface ProcessedFileResult {
  isNew: boolean;
  reassigned: boolean;
  changed: boolean;
  pathChanged?: boolean;
  previousRelPath?: string | null;
  fileId: number | null;
  /** The book that owned the file before this scan moved it here. */
  previousBookId?: number;
  /** An unchanged EPUB whose read-along audio was detected for the first time. */
  mediaOverlayChanged?: boolean;
}

interface UpsertBookResult extends BookEntry {
  created: boolean;
}

/** A candidate whose book and files are registered, waiting for its files to be read. */
interface RegisteredCandidate {
  candidate: BookCandidate;
  book: UpsertBookResult;
  counts: { added: number; updated: number };
  retainedFileIds: Set<number>;
  registeredFiles: RegisteredFile[];
  winner: RegisteredFile | null;
  formerOwnerBookIds: Set<number>;
  mediaOverlayChanged: boolean;
}

interface ProcessCandidateResult {
  bookId: number;
  added: number;
  updated: number;
  retainedFileIds: Set<number>;
  becameVisible: boolean;
  created: boolean;
  /** Books whose file set changed here: this one, and any book a file was taken from. */
  coverBookIds: number[];
}

function normalizeOrganizationMode(mode: string | null | undefined): OrganizationMode {
  return mode === 'book_per_file' ? 'book_per_file' : 'book_per_folder';
}

function normalizeAddedAtSource(source: string | null | undefined): AddedAtSource {
  return source === 'file_modified' || source === 'file_created' ? source : 'imported';
}

function normalizeMetadataPrecedence(metadataPrecedence: string[] | null | undefined): ScannerMetadataSource[] {
  const result: ScannerMetadataSource[] = [];
  const configured = metadataPrecedence && metadataPrecedence.length > 0 ? metadataPrecedence : LIBRARY_METADATA_PRECEDENCE_DEFAULT;

  for (const source of configured) {
    if (!SCANNER_METADATA_SOURCES.includes(source as ScannerMetadataSource)) continue;
    const knownSource = source as ScannerMetadataSource;
    if (!result.includes(knownSource)) result.push(knownSource);
  }

  for (const fallbackSource of SCANNER_METADATA_SOURCES) {
    if (!result.includes(fallbackSource)) result.push(fallbackSource);
  }

  return result;
}

function fileStem(absolutePath: string): string {
  const name = basename(absolutePath);
  const index = name.lastIndexOf('.');
  return (index > 0 ? name.slice(0, index) : name).toLowerCase();
}

async function isFileMissingOnDisk(absolutePath: string): Promise<boolean> {
  try {
    const fileStat = await stat(absolutePath);
    return !fileStat.isFile();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR';
  }
}

function hasMetadataSourceChanged(file: RegisteredFile): boolean {
  return file.isNew || file.wasReassigned || file.wasChanged;
}

function formatBooksUnavailableMessage(count: number): string {
  return count === 1 ? '1 book is no longer available on disk.' : `${count} books are no longer available on disk.`;
}

function formatBooksRestoredMessage(count: number): string {
  return count === 1 ? '1 book was restored on disk.' : `${count} books were restored on disk.`;
}

const SCAN_HISTORY_LIMIT = 10;

@Injectable()
export class ScannerService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ScannerService.name);

  constructor(
    private readonly scannerRepo: ScannerRepository,
    private readonly metadataService: MetadataService,
    private readonly scanJobStore: ScanJobStore,
    private readonly scanGateway: ScanGateway,
    private readonly notificationService: NotificationService,
    private readonly selfWriteRegistry: SelfWriteRegistry,
    private readonly coverStore: BookCoverStore,
    private readonly regexMetadata: RegexMetadataService,
    private readonly libraryGate: LibraryOperationGate,
    private readonly jobChanges: JobChangesService,
    @Optional() private readonly autoFetchOrchestrator?: BookMetadataFetchOrchestratorService,
    @Optional() private readonly achievementEvents?: AchievementEventsService,
    @Optional() private readonly coverReconciler?: CoverSlotReconciler,
    @Optional() private readonly newBooks?: NewBooksAnnouncer,
  ) {}

  /**
   * Most recent scan per library, keyed by library id. Exposed here rather than on the repository
   * so the library module keeps talking to the scanner through its service.
   */
  async getLatestScans(libraryIds: number[]): Promise<Map<number, LibraryLastScan>> {
    const rows = await this.scannerRepo.findLatestScanJobs(libraryIds);
    return new Map(
      rows.map((row) => [
        row.libraryId,
        {
          status: row.status as ScanJobStatus,
          triggeredBy: row.triggeredBy as ScanTriggeredBy,
          startedAt: row.startedAt.toISOString(),
          completedAt: row.completedAt?.toISOString() ?? null,
          addedCount: row.addedCount,
          updatedCount: row.updatedCount,
          missingCount: row.missingCount,
          errorMessage: row.errorMessage,
        },
      ]),
    );
  }

  /** Newest-first scan history for one library, capped so the detail panel stays bounded. */
  async getScanHistory(libraryId: number, limit = SCAN_HISTORY_LIMIT): Promise<LibraryScanHistoryEntry[]> {
    // Clamped at both ends: a negative limit would reach SQL as a negative LIMIT.
    const safeLimit = Math.min(Math.max(Math.trunc(limit) || 1, 1), SCAN_HISTORY_LIMIT);
    const rows = await this.scannerRepo.findRecentScanJobs(libraryId, safeLimit);
    return rows.map((row) => ({
      id: row.id,
      status: row.status as ScanJobStatus,
      triggeredBy: row.triggeredBy as ScanTriggeredBy,
      startedAt: row.startedAt.toISOString(),
      completedAt: row.completedAt?.toISOString() ?? null,
      addedCount: row.addedCount,
      updatedCount: row.updatedCount,
      missingCount: row.missingCount,
      errorMessage: row.errorMessage,
    }));
  }

  // ── Live book emission buffer ──────────────────────────────────────────────
  private readonly bookEmitBuffer = new Map<number, number[]>();
  private readonly bookEmitTimers = new Map<number, ReturnType<typeof setTimeout>>();

  // ── Watcher change notification buffer (debounced, 30s) ───────────────────
  private readonly watcherNotifyBuffer = new Map<number, { added: number; removed: number }>();
  private readonly watcherNotifyTimers = new Map<number, ReturnType<typeof setTimeout>>();

  // ── Missing book notification buffer (debounced, 1s) ──────────────────────
  private readonly booksUnavailableNotifyBuffer = new Map<number, Set<number>>();
  private readonly booksUnavailableNotifyTimers = new Map<number, ReturnType<typeof setTimeout>>();
  private readonly bookMissingEmitBuffer = new Map<number, Set<number>>();
  private readonly bookMissingEmitTimers = new Map<number, ReturnType<typeof setTimeout>>();

  // ── Restored book notification buffer (debounced, 1s) ─────────────────────
  private readonly booksRestoredNotifyBuffer = new Map<number, Set<number>>();
  private readonly booksRestoredNotifyTimers = new Map<number, ReturnType<typeof setTimeout>>();

  // ── Settings hash for incremental scan invalidation ────────────────────────
  private readonly lastSettingsHash = new Map<number, string>();

  // ── Targeted watcher scans ─────────────────────────────────────────────────
  private readonly targetedBookScanQueue: TargetedScanJob[] = [];
  private readonly pendingFileRepairs = new Set<number>();
  private activeTargetedBookScans = 0;
  private readonly scanGateReleases = new Map<number, LibraryOperationRelease>();
  /** Targeted scans held back while another operation rewrites the library, keyed by library then path. */
  private readonly deferredTargetedScans = new Map<number, Map<string, TargetedScanJob>>();
  private readonly deferredFullScans = new Set<number>();
  private libraryRootsCache: { roots: readonly LibraryRoot[]; loadedAt: number } | null = null;
  private libraryRootsReload: Promise<readonly LibraryRoot[]> | null = null;

  private static computeSettingsHash(
    allowedFormats: string[],
    formatPriority: string[],
    metadataPrecedence: string[],
    excludePatterns: string[],
    organizationMode: string,
  ): string {
    const payload = JSON.stringify({ allowedFormats, formatPriority, metadataPrecedence, excludePatterns, organizationMode });
    return createHash('sha256').update(payload).digest('hex').slice(0, 16);
  }

  private static buildLookupMaps(
    knownBooks: Array<{
      id: number;
      status: string;
      folderPath: string;
      primaryFileId?: number | null;
    }>,
    knownFiles: Array<{
      id: number;
      bookId: number;
      absolutePath: string;
      relPath: string | null;
      ino: bigint;
      sizeBytes: number | null;
      mtime: Date | null;
      fileHash: string | null;
      durationSeconds?: number | null;
      sortOrder?: number | null;
      mediaOverlayAvailable?: boolean | null;
      mediaOverlayCheckedAt?: Date | null;
      role?: string | null;
    }>,
  ): ScanLookupMaps {
    const bookByFolderPath = new Map<string, BookEntry>(
      knownBooks.map((b) => [
        b.folderPath,
        {
          id: b.id,
          status: b.status,
          folderPath: b.folderPath,
          primaryFileId: b.primaryFileId,
        },
      ]),
    );

    const booksByParentDir = new Map<string, BookEntry[]>();
    for (const b of knownBooks) {
      const parentDir = dirname(b.folderPath);
      let arr = booksByParentDir.get(parentDir);
      if (!arr) {
        arr = [];
        booksByParentDir.set(parentDir, arr);
      }
      arr.push({
        id: b.id,
        status: b.status,
        folderPath: b.folderPath,
        primaryFileId: b.primaryFileId,
      });
    }

    const fileByPath = createFileByPathMap(
      knownFiles.map((f) => [
        f.absolutePath,
        {
          id: f.id,
          bookId: f.bookId,
          relPath: f.relPath,
          ino: f.ino,
          sizeBytes: f.sizeBytes,
          mtime: f.mtime,
          fileHash: f.fileHash,
          durationSeconds: f.durationSeconds ?? null,
          sortOrder: f.sortOrder ?? null,
          mediaOverlayAvailable: f.mediaOverlayAvailable === true,
          mediaOverlayCheckedAt: f.mediaOverlayCheckedAt ?? null,
          role: f.role,
        },
      ]),
    );

    const fileByIno = createFileByInoMap(
      knownFiles
        .filter((f) => f.ino !== 0n)
        .map((f) => [f.ino, { id: f.id, bookId: f.bookId, absolutePath: f.absolutePath, sizeBytes: f.sizeBytes, mtime: f.mtime }]),
    );

    const fileIdsByBookId = new Map<number, Set<number>>();
    for (const f of knownFiles) {
      let s = fileIdsByBookId.get(f.bookId);
      if (!s) {
        s = new Set();
        fileIdsByBookId.set(f.bookId, s);
      }
      s.add(f.id);
    }

    return { bookByFolderPath, booksByParentDir, fileByPath, fileByIno, fileIdsByBookId };
  }

  private async inspectMediaOverlayFields(absolutePath: string, format: string | null) {
    return inspectEpubMediaOverlayFields(absolutePath, format, (err) => {
      const error = err instanceof Error ? err : new Error(String(err));
      this.logger.warn(
        `[scanner.media_overlay_capability] [fail] path="${sanitizeLogValue(absolutePath)}" errorClass=${error.constructor.name} error="${sanitizeLogValue(error.message)}" - EPUB media-overlay inspection failed`,
      );
    });
  }

  private bufferBookForEmit(libraryId: number, bookId: number): void {
    let ids = this.bookEmitBuffer.get(libraryId);
    if (!ids) {
      ids = [];
      this.bookEmitBuffer.set(libraryId, ids);
    }
    ids.push(bookId);

    if (ids.length >= BOOK_EMIT_BUFFER_SIZE) {
      this.flushBookEmitBuffer(libraryId);
      return;
    }

    if (!this.bookEmitTimers.has(libraryId)) {
      this.bookEmitTimers.set(
        libraryId,
        setTimeout(() => this.flushBookEmitBuffer(libraryId), BOOK_EMIT_FLUSH_INTERVAL_MS),
      );
    }
  }

  private flushBookEmitBuffer(libraryId: number): void {
    const timer = this.bookEmitTimers.get(libraryId);
    if (timer) clearTimeout(timer);
    this.bookEmitTimers.delete(libraryId);

    const ids = this.bookEmitBuffer.get(libraryId);
    this.bookEmitBuffer.delete(libraryId);
    if (!ids || ids.length === 0) return;
    // Every open web tab joins every library's room, so an empty room means nobody is looking.
    if (!this.scanGateway.hasLibraryListeners(libraryId)) return;

    this.buildAndEmitBookCards(libraryId, ids).catch((err) => {
      this.logger.warn(
        `[scanner.emit_books_added] [fail] libraryId=${libraryId} bookCount=${ids.length} errorClass=${err instanceof Error ? err.name : 'Error'} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - failed to emit added books`,
      );
    });
  }

  private async buildAndEmitBookCards(libraryId: number, bookIds: number[]): Promise<void> {
    const { rows, authorRows, fileRows, genreRows } = await this.scannerRepo.findBookCardData(bookIds);
    const cards = assembleBookCards(rows, authorRows, fileRows, genreRows, []);
    await this.coverStore.enrichCardFaces(cards);
    if (cards.length > 0) {
      this.scanGateway.emitBooksAdded({ libraryId, books: cards } satisfies ScanBooksAddedEvent);
    }
  }

  bufferWatcherNotification(libraryId: number, delta: { added?: number; removed?: number }): void {
    const current = this.watcherNotifyBuffer.get(libraryId) ?? { added: 0, removed: 0 };
    current.added += delta.added ?? 0;
    current.removed += delta.removed ?? 0;
    this.watcherNotifyBuffer.set(libraryId, current);

    const existing = this.watcherNotifyTimers.get(libraryId);
    if (existing) clearTimeout(existing);
    this.watcherNotifyTimers.set(
      libraryId,
      setTimeout(() => this.flushWatcherNotification(libraryId), WATCHER_NOTIFY_DEBOUNCE_MS),
    );
  }

  bufferBooksUnavailableNotification(libraryId: number, bookIds: number[]): void {
    if (bookIds.length === 0) return;
    const current = this.booksUnavailableNotifyBuffer.get(libraryId) ?? new Set<number>();
    for (const bookId of bookIds) current.add(bookId);
    this.booksUnavailableNotifyBuffer.set(libraryId, current);

    const existing = this.booksUnavailableNotifyTimers.get(libraryId);
    if (existing) clearTimeout(existing);
    this.booksUnavailableNotifyTimers.set(
      libraryId,
      setTimeout(() => this.flushBooksUnavailableNotification(libraryId), BOOK_MISSING_NOTIFY_DEBOUNCE_MS),
    );
  }

  bufferBookMissingEvent(libraryId: number, bookIds: number[]): void {
    if (bookIds.length === 0) return;
    const current = this.bookMissingEmitBuffer.get(libraryId) ?? new Set<number>();
    for (const bookId of bookIds) current.add(bookId);
    this.bookMissingEmitBuffer.set(libraryId, current);

    const existing = this.bookMissingEmitTimers.get(libraryId);
    if (existing) clearTimeout(existing);
    this.bookMissingEmitTimers.set(
      libraryId,
      setTimeout(() => {
        this.flushBookMissingEvent(libraryId).catch((err) => {
          this.logger.warn(
            `[scanner.emit_book_missing] [fail] libraryId=${libraryId} errorClass=${err instanceof Error ? err.name : 'Error'} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - failed to emit missing books`,
          );
        });
      }, BOOK_MISSING_NOTIFY_DEBOUNCE_MS),
    );
  }

  cancelBooksUnavailableNotification(libraryId: number, bookIds: number[]): void {
    if (bookIds.length === 0) return;
    this.cancelBookMissingEvent(libraryId, bookIds);

    const current = this.booksUnavailableNotifyBuffer.get(libraryId);
    if (!current) return;

    for (const bookId of bookIds) current.delete(bookId);
    if (current.size > 0) return;

    this.booksUnavailableNotifyBuffer.delete(libraryId);
    const existing = this.booksUnavailableNotifyTimers.get(libraryId);
    if (existing) clearTimeout(existing);
    this.booksUnavailableNotifyTimers.delete(libraryId);
  }

  private cancelBookMissingEvent(libraryId: number, bookIds: number[]): void {
    const current = this.bookMissingEmitBuffer.get(libraryId);
    if (!current) return;

    for (const bookId of bookIds) current.delete(bookId);
    if (current.size > 0) return;

    this.bookMissingEmitBuffer.delete(libraryId);
    const existing = this.bookMissingEmitTimers.get(libraryId);
    if (existing) clearTimeout(existing);
    this.bookMissingEmitTimers.delete(libraryId);
  }

  private async flushBookMissingEvent(libraryId: number): Promise<void> {
    const existing = this.bookMissingEmitTimers.get(libraryId);
    if (existing) clearTimeout(existing);
    this.bookMissingEmitTimers.delete(libraryId);

    const bookIds = [...(this.bookMissingEmitBuffer.get(libraryId) ?? [])];
    this.bookMissingEmitBuffer.delete(libraryId);
    if (bookIds.length === 0) return;

    const rows = await this.scannerRepo.findBooksByIds(bookIds);
    const stillMissingIds = rows.filter((book) => book.libraryId === libraryId && book.status === 'missing').map((book) => book.id);
    if (stillMissingIds.length === 0) return;

    this.scanGateway.emitBookMissing({ libraryId, bookIds: stillMissingIds } satisfies BookMissingEvent);
  }

  private flushBooksUnavailableNotification(libraryId: number): void {
    const existing = this.booksUnavailableNotifyTimers.get(libraryId);
    if (existing) clearTimeout(existing);
    this.booksUnavailableNotifyTimers.delete(libraryId);

    const bookIds = [...(this.booksUnavailableNotifyBuffer.get(libraryId) ?? [])];
    this.booksUnavailableNotifyBuffer.delete(libraryId);
    if (bookIds.length === 0) return;

    const count = bookIds.length;
    void this.notifyAboutLibrary(
      libraryId,
      {
        type: NotificationType.BooksUnavailable,
        title: count === 1 ? 'Book unavailable' : 'Books unavailable',
        message: formatBooksUnavailableMessage(count),
        actionUrl: `/library/${libraryId}`,
        meta: { libraryId, count },
      },
      { count },
    );

    this.emitLibraryCatalogChangedForLibrary(libraryId);
  }

  bufferBooksRestoredNotification(libraryId: number, bookIds: number[]): void {
    if (bookIds.length === 0) return;
    this.cancelBooksUnavailableNotification(libraryId, bookIds);

    const current = this.booksRestoredNotifyBuffer.get(libraryId) ?? new Set<number>();
    for (const bookId of bookIds) current.add(bookId);
    this.booksRestoredNotifyBuffer.set(libraryId, current);

    const existing = this.booksRestoredNotifyTimers.get(libraryId);
    if (existing) clearTimeout(existing);
    this.booksRestoredNotifyTimers.set(
      libraryId,
      setTimeout(() => this.flushBooksRestoredNotification(libraryId), BOOK_STATUS_NOTIFY_DEBOUNCE_MS),
    );
  }

  private flushBooksRestoredNotification(libraryId: number): void {
    const existing = this.booksRestoredNotifyTimers.get(libraryId);
    if (existing) clearTimeout(existing);
    this.booksRestoredNotifyTimers.delete(libraryId);

    const bookIds = [...(this.booksRestoredNotifyBuffer.get(libraryId) ?? [])];
    this.booksRestoredNotifyBuffer.delete(libraryId);
    if (bookIds.length === 0) return;

    const count = bookIds.length;
    void this.notifyAboutLibrary(
      libraryId,
      {
        type: NotificationType.BooksRestored,
        title: count === 1 ? 'Book restored' : 'Books restored',
        message: formatBooksRestoredMessage(count),
        actionUrl: `/library/${libraryId}`,
        meta: { libraryId, count },
      },
      { count },
    );

    this.emitLibraryCatalogChangedForLibrary(libraryId);
  }

  private flushWatcherNotification(libraryId: number): void {
    this.watcherNotifyTimers.delete(libraryId);
    const delta = this.watcherNotifyBuffer.get(libraryId);
    this.watcherNotifyBuffer.delete(libraryId);
    if (!delta || (delta.added === 0 && delta.removed === 0)) return;

    this.scannerRepo
      .findLibraryName(libraryId)
      .then((name) => {
        const label = name ?? `Library ${libraryId}`;
        const parts: string[] = [];
        if (delta.added > 0) parts.push(`${delta.added} added`);
        if (delta.removed > 0) parts.push(`${delta.removed} removed`);
        return this.notificationService.notify({
          type: NotificationType.ScanCompleted,
          title: `${label} updated`,
          message: parts.join(', '),
          scope: { kind: 'library', libraryId },
          meta: { libraryId, libraryName: name ?? null, added: delta.added, removed: delta.removed },
          facts: { library: { id: libraryId, name: name ?? null }, added: delta.added, removed: delta.removed },
        });
      })
      .catch(() => {});

    this.emitLibraryCatalogChangedForLibrary(libraryId);
  }

  /** Best effort. The library's name is for notification channels, so a failed look-up only leaves it out. */
  private async notifyAboutLibrary(libraryId: number, payload: Omit<NotifyPayload, 'scope' | 'facts'>, facts: ChannelFacts = {}): Promise<void> {
    const name = await this.scannerRepo.findLibraryName(libraryId).catch(() => null);
    await this.notificationService
      .notify({ ...payload, scope: { kind: 'library', libraryId }, facts: { library: { id: libraryId, name: name ?? null }, ...facts } })
      .catch(() => {});
  }

  private emitLibraryCatalogChangedForUsers(libraryId: number, userIds: number[]): void {
    if (!this.achievementEvents || userIds.length === 0) return;
    for (const userId of userIds) {
      this.achievementEvents.emit(ACHIEVEMENT_EVENT_LIBRARY_CATALOG_CHANGED, { userId, libraryId });
    }
  }

  private emitLibraryCatalogChangedForLibrary(libraryId: number): void {
    if (!this.achievementEvents) return;

    this.scannerRepo
      .findLibraryAccessibleUserIds(libraryId)
      .then((userIds) => this.emitLibraryCatalogChangedForUsers(libraryId, userIds))
      .catch((err) => {
        this.logger.warn(
          `[scanner.achievement_emit] [fail] libraryId=${libraryId} errorClass=${err instanceof Error ? err.name : 'Error'} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - failed to emit library catalog achievement event`,
        );
      });
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.scannerRepo.failAllRunningJobs('Server restarted during scan');
  }

  async startScan(libraryId: number, triggeredBy: ScanTriggeredBy, forceFullScan = false): Promise<{ jobId: number }> {
    const event = 'scanner.start_scan';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] libraryId=${libraryId} triggeredBy=${triggeredBy} forceFullScan=${forceFullScan} - scan start requested`);
    if (!this.scanJobStore.acquireStartLock(libraryId)) {
      throw new ConflictException(`A scan is already starting for library ${libraryId}`);
    }
    let gateAcquiredHere = false;
    try {
      if (this.scanJobStore.isRunning(libraryId)) {
        throw new ConflictException(`A scan is already running for library ${libraryId}`);
      }
      const releaseGate = this.libraryGate.tryAcquire(libraryId, 'scan');
      if (!releaseGate) {
        throw new ConflictException(`Another operation is running for library ${libraryId}. Try the scan again when it finishes.`);
      }
      this.scanGateReleases.set(libraryId, releaseGate);
      gateAcquiredHere = true;

      const [folders, settings] = await Promise.all([
        this.scannerRepo.findLibraryFolders(libraryId),
        this.scannerRepo.findLibrarySettings(libraryId),
      ]);
      if (folders.length === 0) throw new NotFoundException(`Library ${libraryId} has no folders`);

      const allowedFormats = settings?.allowedFormats ?? [];
      const formatPriority = settings?.formatPriority ?? DEFAULT_FORMAT_PRIORITY;
      const metadataPrecedence = settings?.metadataPrecedence ?? [...LIBRARY_METADATA_PRECEDENCE_DEFAULT];
      const regexContext = createRegexScanContext(settings?.regexMetadata);
      const excludePatterns = settings?.excludePatterns ?? [];
      const organizationMode = normalizeOrganizationMode(settings?.organizationMode);
      const addedAtSource = normalizeAddedAtSource(settings?.addedAtSource);

      // Invalidate incremental scan cache when scan-affecting settings change.
      // On first scan after restart (no stored hash), force full scan to avoid
      // using stale dir state that was built under different settings.
      const currentHash = ScannerService.computeSettingsHash(allowedFormats, formatPriority, metadataPrecedence, excludePatterns, organizationMode);
      const lastHash = this.lastSettingsHash.get(libraryId);
      if (lastHash === undefined || lastHash !== currentHash) {
        forceFullScan = true;
        if (lastHash !== undefined) {
          this.logger.log(`[scanner.start_scan] libraryId=${libraryId} - scan settings changed, forcing full rescan`);
        }
      }
      this.lastSettingsHash.set(libraryId, currentHash);

      const job = await this.scannerRepo.createScanJob(libraryId, triggeredBy);

      this.scanJobStore.create(job.id, libraryId, 0, triggeredBy);
      this.emitFromStore(libraryId, job.id, 'running');

      this.runScan(
        libraryId,
        job.id,
        folders,
        allowedFormats,
        formatPriority,
        metadataPrecedence,
        excludePatterns,
        organizationMode,
        addedAtSource,
        forceFullScan,
        regexContext,
      ).catch((err) => {
        const errorClass = err instanceof Error ? err.name : 'Error';
        const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
        this.logger.error(
          `[scanner.run_scan] [fail] libraryId=${libraryId} jobId=${job.id} errorClass=${errorClass} error="${errorMessage}" - scan job crashed unexpectedly`,
        );
      });

      this.logger.log(
        `[${event}] [end] libraryId=${libraryId} triggeredBy=${triggeredBy} durationMs=${Date.now() - startedAt} jobId=${job.id} - scan start accepted`,
      );
      return { jobId: job.id };
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] libraryId=${libraryId} triggeredBy=${triggeredBy} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - scan start failed`,
      );
      if (gateAcquiredHere) this.releaseScanGate(libraryId);
      throw err;
    } finally {
      this.scanJobStore.releaseStartLock(libraryId);
    }
  }

  async refreshCovers(libraryId: number): Promise<{ queued: number }> {
    const event = 'scanner.refresh_covers';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] libraryId=${libraryId} - cover refresh started`);
    try {
      const rows = await this.scannerRepo.findPrimaryBookFilesByLibrary(libraryId);
      const candidates = rows.filter((r) => r.format && METADATA_FORMATS.has(r.format));
      const total = candidates.length;
      const formatPriority = (await this.scannerRepo.findLibrarySettings(libraryId))?.formatPriority ?? DEFAULT_FORMAT_PRIORITY;
      const backgroundStartedAt = Date.now();

      this.scanGateway.emitCoverRefreshProgress({ libraryId, processed: 0, total, status: 'running' });

      (async () => {
        let processed = 0;
        let refreshedCount = 0;
        for (let i = 0; i < candidates.length; i += COVER_REFRESH_BATCH_SIZE) {
          const batch = candidates.slice(i, i + COVER_REFRESH_BATCH_SIZE);
          const files = await this.scannerRepo.findBookFilesByBookIds(batch.map((row) => row.bookId));
          const results = await Promise.allSettled(
            batch.map(async (row) => ({
              bookId: row.bookId,
              refreshed: await this.refreshBookCovers(
                row,
                files.filter((file) => file.bookId === row.bookId),
                formatPriority,
              ),
            })),
          );
          for (const result of results) {
            processed++;
            if (result.status === 'fulfilled' && result.value.refreshed) {
              refreshedCount++;
            }
          }
          this.scanGateway.emitCoverRefreshProgress({
            libraryId,
            processed,
            total,
            status: processed < total ? 'running' : 'completed',
          } satisfies CoverRefreshProgressEvent);
        }
        this.logger.log(
          `[${event}] [end] libraryId=${libraryId} durationMs=${Date.now() - backgroundStartedAt} queued=${total} processed=${processed} refreshed=${refreshedCount} - cover refresh completed`,
        );
      })().catch((err) => {
        const errorClass = err instanceof Error ? err.name : 'Error';
        const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
        this.logger.warn(
          `[${event}] [fail] libraryId=${libraryId} durationMs=${Date.now() - backgroundStartedAt} errorClass=${errorClass} error="${errorMessage}" - cover refresh crashed`,
        );
      });

      this.logger.log(`[${event}] [end] libraryId=${libraryId} durationMs=${Date.now() - startedAt} queued=${total} - cover refresh queued`);
      return { queued: total };
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] libraryId=${libraryId} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - cover refresh failed`,
      );
      throw err;
    }
  }

  /**
   * Re-extracts every slot the book's files can fill, then lets reconcile fill what is still empty,
   * which is also how a book the upgrade could not finish gets retried.
   */
  private async refreshBookCovers(
    primary: { bookId: number; absolutePath: string; format: string | null },
    files: BookFile[],
    formatPriority: readonly string[],
  ): Promise<boolean> {
    const sources = selectEmbeddedCoverSources(files, formatPriority);
    const targets = (['ebook', 'audio'] as const).flatMap((medium) => {
      const file = sources[medium];
      return file?.format ? [{ medium, absolutePath: file.absolutePath, format: file.format }] : [];
    });
    let refreshed = false;
    if (targets.length === 0) {
      refreshed = await this.metadataService.refreshCoverForBook(primary.bookId, primary.absolutePath, primary.format!);
    }
    for (const target of targets) {
      refreshed = (await this.metadataService.refreshCoverForBook(primary.bookId, target.absolutePath, target.format, target.medium)) || refreshed;
    }
    await this.coverReconciler?.enqueue([primary.bookId]);
    return refreshed;
  }

  reconcileCoverSlotsAsync(bookIds: readonly number[]): void {
    if (bookIds.length === 0) return;
    void this.coverReconciler?.enqueue(bookIds, { filesChanged: true });
  }

  /** Runs after the deferred prune, so a medium whose last file left is already gone. */
  private async reconcileCoverSlots(bookIds: Iterable<number>): Promise<void> {
    if (!this.coverReconciler) return;
    const ids = [...new Set(bookIds)];
    for (let offset = 0; offset < ids.length; offset += COVER_RECONCILE_BATCH_SIZE) {
      await this.coverReconciler.enqueue(ids.slice(offset, offset + COVER_RECONCILE_BATCH_SIZE), { filesChanged: true });
    }
  }

  private async pruneExpiredDormantCovers(libraryId: number, jobId: number): Promise<void> {
    try {
      await this.coverReconciler?.enqueueExpiredDormant(libraryId);
    } catch (err) {
      this.logger.warn(
        `[scanner.prune_dormant_covers] [fail] libraryId=${libraryId} jobId=${jobId} errorClass=${err instanceof Error ? err.name : 'Error'} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - dormant cover pruning failed`,
      );
    }
  }

  startScanAsync(libraryId: number): void {
    if (this.scanJobStore.isRunning(libraryId) || this.scanJobStore.isStartLocked(libraryId)) {
      this.scanJobStore.markPendingRescan(libraryId);
      return;
    }
    if (this.libraryGate.isHeld(libraryId)) {
      if (this.deferredFullScans.has(libraryId)) return;
      this.deferredFullScans.add(libraryId);
      void this.libraryGate.whenReleased(libraryId).then(() => {
        this.deferredFullScans.delete(libraryId);
        this.startScanAsync(libraryId);
      });
      return;
    }
    this.startScan(libraryId, 'watcher').catch((err) =>
      this.logger.error(
        `[scanner.start_scan] [fail] libraryId=${libraryId} triggeredBy=watcher errorClass=${err instanceof Error ? err.name : 'Error'} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - auto-scan failed to start`,
      ),
    );
  }

  isScanRunning(libraryId: number): boolean {
    return this.scanJobStore.isRunning(libraryId);
  }

  /**
   * False only when a folder of another library, nested inside this one, owns the path. Folders
   * change rarely, so a watcher event burst shares one read of them; a folder can still be added
   * without going through the library service, so a foreign owner is checked against a fresh read
   * before the event is dropped. A path under no known folder keeps going to the watching library.
   */
  async ownsPath(libraryId: number, path: string): Promise<boolean> {
    const cached = this.libraryRootsCache;
    const fresh = cached !== null && Date.now() - cached.loadedAt < LIBRARY_ROOTS_CACHE_MS;
    const owner = owningRoot(path, fresh ? cached.roots : await this.reloadLibraryRoots());
    if (!owner || owner.libraryId === libraryId) return true;
    if (!fresh) return false;
    const recheckedOwner = owningRoot(path, await this.reloadLibraryRoots());
    return !recheckedOwner || recheckedOwner.libraryId === libraryId;
  }

  /** Called when a library's folders change, so the next ownership check reads them again. */
  forgetLibraryRoots(): void {
    this.libraryRootsCache = null;
  }

  private reloadLibraryRoots(): Promise<readonly LibraryRoot[]> {
    this.libraryRootsReload ??= this.scannerRepo
      .findAllLibraryRoots()
      .then((roots) => {
        this.libraryRootsCache = { roots, loadedAt: Date.now() };
        return roots;
      })
      .finally(() => {
        this.libraryRootsReload = null;
      });
    return this.libraryRootsReload;
  }

  scanBookFolderAsync(filePath: string, libraryId: number): void {
    this.targetedBookScanQueue.push({ type: 'book', path: filePath, libraryId });
    this.drainTargetedBookScanQueue();
  }

  rescanRegisteredFile(libraryId: number, bookId: number, fileId: number, path: string): void {
    if (this.pendingFileRepairs.has(fileId) || this.pendingFileRepairs.size >= MAX_PENDING_FILE_REPAIRS) return;
    this.pendingFileRepairs.add(fileId);
    this.targetedBookScanQueue.push({ type: 'registered', libraryId, bookId, fileId, path });
    this.drainTargetedBookScanQueue();
  }

  scanBookDirectoryAsync(dirPath: string, libraryId: number): void {
    this.targetedBookScanQueue.push({ type: 'directory', path: dirPath, libraryId });
    this.drainTargetedBookScanQueue();
  }

  private releaseScanGate(libraryId: number): void {
    const release = this.scanGateReleases.get(libraryId);
    if (!release) return;
    this.scanGateReleases.delete(libraryId);
    release();
  }

  /**
   * A move, rename or merge rewrites folders the targeted scan would read half-done, and unlike a
   * full scan it does not cover them afterwards, so the scan waits for the operation instead of
   * being dropped. Repeated events for one path collapse into a single deferred scan.
   */
  private deferTargetedScan(job: TargetedScanJob): void {
    let pending = this.deferredTargetedScans.get(job.libraryId);
    if (!pending) {
      pending = new Map();
      this.deferredTargetedScans.set(job.libraryId, pending);
      void this.libraryGate.whenReleased(job.libraryId).then(() => this.requeueDeferredTargetedScans(job.libraryId));
    }
    pending.set(job.type === 'registered' ? `registered:${job.fileId}` : `${job.type}:${job.path}`, job);
  }

  private requeueDeferredTargetedScans(libraryId: number): void {
    const pending = this.deferredTargetedScans.get(libraryId);
    this.deferredTargetedScans.delete(libraryId);
    if (!pending) return;
    this.targetedBookScanQueue.push(...pending.values());
    this.drainTargetedBookScanQueue();
  }

  private drainTargetedBookScanQueue(): void {
    while (this.activeTargetedBookScans < TARGETED_BOOK_SCAN_MAX_CONCURRENCY && this.targetedBookScanQueue.length > 0) {
      const job = this.targetedBookScanQueue.shift()!;
      const holder = this.libraryGate.current(job.libraryId);
      if (holder && (holder !== 'scan' || job.type === 'registered')) {
        this.deferTargetedScan(job);
        continue;
      }
      this.activeTargetedBookScans += 1;
      const scan =
        job.type === 'registered'
          ? this.refreshRegisteredFile(job)
          : job.type === 'directory'
            ? this.scanBookDirectory(job.path, job.libraryId)
            : this.scanBookFolder(job.path, job.libraryId);
      scan
        .catch((err) =>
          job.type === 'directory'
            ? this.logTargetedDirectoryScanFailure(job.path, job.libraryId, err)
            : this.logTargetedBookScanFailure(job.path, job.libraryId, err),
        )
        .finally(() => {
          if (job.type === 'registered') this.pendingFileRepairs.delete(job.fileId);
          this.activeTargetedBookScans -= 1;
          this.drainTargetedBookScanQueue();
        });
    }
  }

  private async resolveRegisteredSource(file: StoredBookFile, libraryId: number, roots: readonly LibraryRoot[]): Promise<string | null> {
    const folder = owningRoot(file.absolutePath, roots);
    if (!folder || folder.id !== file.libraryFolderId || folder.libraryId !== libraryId) return null;
    const [root, source] = await Promise.all([realpath(folder.path), realpath(file.absolutePath)]);
    // As in the library walk, the configured root can be a symlink, but entries below it cannot.
    if (!isInsideRoot(root, source) || source !== join(root, relative(folder.path, file.absolutePath))) return null;
    return source;
  }

  // The watcher discovers book groupings and may prune other editions. A download can only repair a file already attached to this book.
  private async refreshRegisteredFile(job: Extract<TargetedScanJob, { type: 'registered' }>): Promise<void> {
    const { libraryId, bookId, fileId, path } = job;
    const row = await this.scannerRepo.findBookFileByAbsolutePath(path, libraryId);
    if (!row || row.file.id !== fileId || row.file.bookId !== bookId || row.file.role !== 'content') return;
    const roots = await this.scannerRepo.findAllLibraryRoots();
    const source = await this.resolveRegisteredSource(row.file, libraryId, roots);
    if (!source || this.selfWriteRegistry.isSuppressed(path)) return;
    await waitForStability(source);
    if ((await this.resolveRegisteredSource(row.file, libraryId, roots)) !== source) return;
    const before = await stat(source, { bigint: true });
    if (!before.isFile() || !before.size) return;
    if (row.file.mtime?.getTime() === before.mtime.getTime() && row.file.sizeBytes === Number(before.size) && row.file.ino === before.ino) return;

    const fileHash = await computeFileHash(source);
    const contentUnchanged = row.file.sizeBytes === Number(before.size) && row.file.fileHash === fileHash;
    const overlay = await this.inspectMediaOverlayFields(source, row.file.format);
    const after = await stat(path, { bigint: true });
    if (before.dev !== after.dev || before.ino !== after.ino || before.ctimeNs !== after.ctimeNs || before.size !== after.size) return;
    if (this.selfWriteRegistry.isSuppressed(path) || (await realpath(path)) !== source) return;

    const updated = await this.scannerRepo.updateBookFile(
      fileId,
      {
        mtime: before.mtime,
        sizeBytes: Number(before.size),
        ino: before.ino,
        fileHash,
        ...overlay,
      },
      row.file,
    );
    if (!updated || contentUnchanged) return;

    const files = await this.scannerRepo.findBookFilesByBookId(bookId);
    const sources = await mapWithConcurrency(files, FULL_SCAN_BOOK_READ_CONCURRENCY, (file) => this.resolveRegisteredSource(file, libraryId, roots));
    if (sources.some((source) => source === null)) return;
    const registered = storedFilesAsRegistered(files);
    const changed = registered.find((file) => file.fileId === fileId);
    if (!changed) return;
    changed.wasChanged = true;
    const winner = registered.find((file) => file.fileId === row.primaryFileId) ?? null;
    const settings = await this.scannerRepo.findLibrarySettings(libraryId);
    await this.readRegisteredMetadata(
      { id: bookId, primaryFileId: row.primaryFileId },
      registered,
      winner,
      files.find((file) => file.id === row.primaryFileId)?.relPath ?? undefined,
      libraryId,
      settings?.metadataPrecedence ?? [...LIBRARY_METADATA_PRECEDENCE_DEFAULT],
      createRegexScanContext(settings?.regexMetadata),
    );
    await this.reconcileCoverSlots([bookId]);
  }

  private logTargetedBookScanFailure(filePath: string, libraryId: number, err: unknown): void {
    this.logger.error(
      `[scanner.targeted_book_scan] [fail] libraryId=${libraryId} path="${sanitizeLogValue(filePath)}" errorClass=${err instanceof Error ? err.name : 'Error'} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - targeted book scan failed`,
    );
  }

  private logTargetedDirectoryScanFailure(dirPath: string, libraryId: number, err: unknown): void {
    this.logger.error(
      `[scanner.targeted_directory_scan] [fail] libraryId=${libraryId} path="${sanitizeLogValue(dirPath)}" errorClass=${err instanceof Error ? err.name : 'Error'} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - targeted directory scan failed`,
    );
  }

  private async targetedScanSettings(libraryId: number, root: string): Promise<LibraryScanSettings> {
    const rawSettings = await this.scannerRepo.findLibrarySettings(libraryId);
    return {
      regexContext: createRegexScanContext(rawSettings?.regexMetadata),
      allowedFormats: rawSettings?.allowedFormats ?? [],
      formatPriority: rawSettings?.formatPriority ?? DEFAULT_FORMAT_PRIORITY,
      metadataPrecedence: rawSettings?.metadataPrecedence ?? [...LIBRARY_METADATA_PRECEDENCE_DEFAULT],
      excludePatterns: rawSettings?.excludePatterns ?? [],
      excludePath: buildPathExcludeMatcher(root, rawSettings?.excludePatterns ?? []),
      organizationMode: normalizeOrganizationMode(rawSettings?.organizationMode),
      addedAtSource: normalizeAddedAtSource(rawSettings?.addedAtSource),
    };
  }

  private async scanBookFolder(filePath: string, libraryId: number): Promise<void> {
    const event = 'scanner.targeted_book_scan';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] libraryId=${libraryId} path="${sanitizeLogValue(filePath)}" - targeted book scan started`);
    if (this.scanJobStore.isRunning(libraryId)) {
      this.logger.log(
        `[${event}] [end] libraryId=${libraryId} path="${sanitizeLogValue(filePath)}" durationMs=${Date.now() - startedAt} skippedDueToRunningFullScan=true - targeted book scan completed`,
      );
      return;
    }
    const roots = await this.scannerRepo.findAllLibraryRoots();
    const libraryFolder = owningRoot(filePath, roots);
    if (!libraryFolder || libraryFolder.libraryId !== libraryId) {
      this.logger.log(
        `[${event}] [end] libraryId=${libraryId} path="${sanitizeLogValue(filePath)}" durationMs=${Date.now() - startedAt} matchedLibraryFolder=false ownerLibraryId=${libraryFolder?.libraryId ?? 'none'} - targeted book scan completed`,
      );
      return;
    }

    const settings = await this.targetedScanSettings(libraryId, libraryFolder.path);
    if (settings.excludePath(filePath)) return;
    if (settings.organizationMode === 'book_per_file') {
      return this.handleScanBookPerFile(filePath, libraryId, libraryFolder, settings, event, startedAt, roots);
    }

    const bookFolder = dirname(filePath);
    if (bookFolder === libraryFolder.path) {
      return this.handleScanRootLevelFile(filePath, libraryId, libraryFolder, settings, event, startedAt, roots);
    }

    return this.handleScanFolderNormal(filePath, libraryId, libraryFolder, settings, event, startedAt, roots);
  }

  private async scanBookDirectory(dirPath: string, libraryId: number): Promise<void> {
    const event = 'scanner.targeted_directory_scan';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] libraryId=${libraryId} path="${sanitizeLogValue(dirPath)}" - targeted directory scan started`);

    if (this.scanJobStore.isRunning(libraryId)) {
      this.logger.log(
        `[${event}] [end] libraryId=${libraryId} path="${sanitizeLogValue(dirPath)}" durationMs=${Date.now() - startedAt} skippedDueToRunningFullScan=true - targeted directory scan completed`,
      );
      return;
    }

    const roots = await this.scannerRepo.findAllLibraryRoots();
    const libraryFolder = owningRoot(dirPath, roots);
    if (!libraryFolder || libraryFolder.libraryId !== libraryId) {
      this.logger.log(
        `[${event}] [end] libraryId=${libraryId} path="${sanitizeLogValue(dirPath)}" durationMs=${Date.now() - startedAt} matchedLibraryFolder=false ownerLibraryId=${libraryFolder?.libraryId ?? 'none'} - targeted directory scan completed`,
      );
      return;
    }
    const ownedElsewhere = directoriesOwnedElsewhere(libraryFolder, roots);

    const settings = await this.targetedScanSettings(libraryId, libraryFolder.path);
    if (settings.excludePath(dirPath)) return;
    const walkLogger = (msg: string) =>
      this.logger.warn(
        `[scanner.walk_candidates] [fail] libraryId=${libraryId} path="${sanitizeLogValue(dirPath)}" error="${sanitizeLogValue(msg)}" - candidate walk warning`,
      );

    let candidates: BookCandidate[];
    let skippedDirs: Set<string>;
    try {
      if (settings.organizationMode === 'book_per_file') {
        const walkResult = await findLooseFileCandidates(
          dirPath,
          settings.excludePatterns,
          walkLogger,
          undefined,
          ownedElsewhere,
          libraryFolder.path,
        );
        candidates = walkResult.candidates;
        skippedDirs = walkResult.skippedDirs;
      } else {
        const isLibraryRoot = dirPath === libraryFolder.path;
        const [singleCandidate, walkResult] = await Promise.all([
          isLibraryRoot ? null : buildSingleBookCandidate(dirPath, libraryFolder.path, settings.excludePatterns, walkLogger),
          findBookCandidates(dirPath, settings.excludePatterns, walkLogger, undefined, ownedElsewhere, libraryFolder.path),
        ]);
        // The recursive walk treats dirPath as its root. Direct files belong to the folder book below the library root.
        const nestedCandidates = isLibraryRoot
          ? walkResult.candidates
          : walkResult.candidates.filter(
              (candidate) => candidate.files[0]?.absolutePath !== candidate.folderPath || dirname(candidate.folderPath) !== dirPath,
            );
        candidates = singleCandidate ? [singleCandidate, ...nestedCandidates] : nestedCandidates;
        skippedDirs = walkResult.skippedDirs;
      }
    } catch (err) {
      this.logger.warn(
        `[${event}] [fail] libraryId=${libraryId} path="${sanitizeLogValue(dirPath)}" durationMs=${Date.now() - startedAt} errorClass=${err instanceof Error ? err.name : 'Error'} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - cannot walk target directory`,
      );
      return;
    }

    if (candidates.length === 0) {
      this.logger.log(
        `[${event}] [end] libraryId=${libraryId} path="${sanitizeLogValue(dirPath)}" durationMs=${Date.now() - startedAt} candidateCount=0 skippedDirCount=${skippedDirs.size} - targeted directory scan completed`,
      );
      return;
    }

    const allowed = settings.allowedFormats.length > 0 ? new Set(settings.allowedFormats) : null;
    if (allowed) {
      candidates = candidates
        .map((candidate) => ({
          ...candidate,
          files: candidate.files.filter((file) => {
            const role = file.role ?? classifyFile(file.absolutePath).role;
            const format = file.format ?? classifyFile(file.absolutePath).format;
            return role !== 'content' || (format !== null && allowed.has(format));
          }),
        }))
        .filter((candidate) => candidate.files.some((file) => (file.role ?? classifyFile(file.absolutePath).role) === 'content'));
    }

    const heldBack = await this.claimBooksFromOuterFolders(
      libraryId,
      libraryFolder,
      roots,
      candidates.map((candidate) => candidate.folderPath),
    );
    if (heldBack.size > 0) candidates = candidates.filter((candidate) => !heldBack.has(candidate.folderPath));

    const maps = await this.loadCandidateMaps(dirPath, libraryId, settings.excludePath);
    const totals = { added: 0, updated: 0 };
    const allRetainedFileIds = new Set<number>();
    const seenBookIds = new Set<number>();
    const coverBookIds = new Set<number>();
    const importedBookIds: number[] = [];
    const candidateFolderPaths = new Set(candidates.map((candidate) => candidate.folderPath));
    for (const candidate of candidates) {
      const result = await this.processCandidate(
        candidate,
        libraryId,
        libraryFolder.id,
        maps,
        settings.formatPriority,
        settings.metadataPrecedence,
        settings.addedAtSource,
        false,
        candidateFolderPaths,
        settings.regexContext,
      );
      this.emitTargetedScanResult(libraryId, result);
      seenBookIds.add(result.bookId);
      if (result.created) importedBookIds.push(result.bookId);
      for (const fid of result.retainedFileIds) allRetainedFileIds.add(fid);
      for (const coverBookId of result.coverBookIds) coverBookIds.add(coverBookId);
      totals.added += result.added;
      totals.updated += result.updated;
    }

    // Files under a folder the walk could not read were hidden, not removed: keep them.
    for (const [absolutePath, file] of maps.fileByPath) {
      if (isUnderAnyDir(absolutePath, skippedDirs)) allRetainedFileIds.add(file.id);
    }

    const pruneCounts = { added: 0, updated: 0 };
    for (const bookId of seenBookIds) {
      if (await this.pruneMissingBookFiles(bookId, allRetainedFileIds, maps.fileIdsByBookId, maps.fileByPath, maps.fileByIno, pruneCounts)) {
        coverBookIds.add(bookId);
      }
    }
    totals.updated += pruneCounts.updated;
    await this.reconcileCoverSlots(coverBookIds);
    await this.scheduleImportedBookMetadataFetch(libraryId, importedBookIds);

    this.logger.log(
      `[${event}] [end] libraryId=${libraryId} path="${sanitizeLogValue(dirPath)}" durationMs=${Date.now() - startedAt} candidateCount=${candidates.length} skippedDirCount=${skippedDirs.size} added=${totals.added} updated=${totals.updated} - targeted directory scan completed`,
    );
  }

  /**
   * Books an enclosing library folder filed under this one before overlapping folders were refused.
   * Each moves here whole, keeping every reader's data, instead of this scan importing a second copy
   * and taking its files from under it. Answers the folder paths left alone because another
   * operation holds the library they are in; the caller skips those until a later scan.
   */
  private async claimBooksFromOuterFolders(
    libraryId: number,
    folder: LibraryRoot,
    roots: readonly LibraryRoot[],
    folderPaths: readonly string[],
  ): Promise<Set<string>> {
    const heldBack = new Set<string>();
    const yielding = foldersYieldingTo(folder, roots);
    if (yielding.length === 0 || folderPaths.length === 0) return heldBack;

    const event = 'scanner.claim_nested_books';
    const startedAt = Date.now();
    try {
      const found = await this.scannerRepo.findBooksToClaim(
        yielding.map((root) => root.id),
        libraryId,
        folderPaths,
      );
      if (found.length === 0) return heldBack;

      const transferredFrom = new Map<number, number[]>();
      let claimedCount = 0;
      for (const book of found) {
        // A scan of the other library leaves this folder alone; anything else there may be using the book.
        const holder = book.libraryId === libraryId ? null : this.libraryGate.current(book.libraryId);
        if (holder !== null && holder !== 'scan') {
          heldBack.add(book.folderPath);
          continue;
        }
        const moved = await this.scannerRepo.moveBookToLibrary(book.id, libraryId, folder.id, book.folderPath);
        if (!moved) continue;
        claimedCount++;
        if (moved.libraryChanged) transferredFrom.set(book.libraryId, [...(transferredFrom.get(book.libraryId) ?? []), book.id]);
      }
      for (const [fromLibraryId, bookIds] of transferredFrom) {
        this.cancelBooksUnavailableNotification(fromLibraryId, bookIds);
        this.scanGateway.emitBookTransferred({ fromLibraryId, toLibraryId: libraryId, bookIds } satisfies BookTransferredEvent);
      }
      this.logger.log(
        `[${event}] [end] libraryId=${libraryId} libraryFolderId=${folder.id} durationMs=${Date.now() - startedAt} claimedCount=${claimedCount} heldBackCount=${heldBack.size} - books filed by an enclosing library folder moved into the folder that owns them`,
      );
      return heldBack;
    } catch (err) {
      this.logger.warn(
        `[${event}] [fail] libraryId=${libraryId} libraryFolderId=${folder.id} durationMs=${Date.now() - startedAt} errorClass=${err instanceof Error ? err.name : 'Error'} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - claiming books from an enclosing library folder failed`,
      );
      throw err;
    }
  }

  /**
   * A library folder named like a disc folder ("disk1", "CD 1") used to be flattened into the folder
   * above it, so its loose files became one book filed there. Each is now its own book: the old book
   * moves to its primary file, keeping its progress, notes and edits, and the scan that follows gives
   * the other files books of their own.
   */
  private async repairFlattenedLibraryFolder(libraryId: number, folder: { id: number; path: string }): Promise<void> {
    if (!isDiscDirectory(basename(folder.path))) return;
    const event = 'scanner.repair_flattened_library_folder';
    try {
      const stranded = await this.scannerRepo.findBooksAtFolderPath(folder.id, dirname(folder.path));
      for (const book of stranded) {
        const inside = book.contentFiles.filter((file) => file.absolutePath.startsWith(folder.path + sep));
        const target = inside.find((file) => file.id === book.primaryFileId) ?? inside[0];
        if (!target || (await this.scannerRepo.bookExistsAtFolderPath(book.libraryId, target.absolutePath))) {
          this.logger.warn(
            `[${event}] [fail] libraryId=${libraryId} bookId=${book.id} fileCount=${book.contentFiles.length} - no free file left to move the book to`,
          );
          continue;
        }
        await this.scannerRepo.updateBookFolderPath(book.id, target.absolutePath);
        this.logger.log(
          `[${event}] [end] libraryId=${libraryId} bookId=${book.id} folder="${sanitizeLogValue(target.absolutePath)}" fileCount=${book.contentFiles.length} - book moved from above its library folder to its primary file`,
        );
      }
    } catch (err) {
      this.logger.warn(
        `[${event}] [fail] libraryId=${libraryId} libraryFolderId=${folder.id} errorClass=${err instanceof Error ? err.name : 'Error'} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - flattened library folder repair failed`,
      );
    }
  }

  private async loadCandidateMaps(folderPath: string, libraryId: number, excludePath: PathExcludeMatcher): Promise<ScanLookupMaps> {
    const knownBooks = await this.scannerRepo.findBooksByFolderPath(folderPath, libraryId);
    const knownFiles = await this.scannerRepo.findBookFilesByBookIds(knownBooks.map((b) => b.id));
    return ScannerService.buildLookupMaps(
      knownBooks,
      knownFiles.filter((file) => !excludePath(file.absolutePath)),
    );
  }

  private emitTargetedScanResult(libraryId: number, result: { becameVisible: boolean; added: number; bookId: number }): void {
    if (result.becameVisible) {
      this.bufferBookForEmit(libraryId, result.bookId);
      this.newBooks?.record(libraryId, [result.bookId]);
    }
    if (result.added > 0) {
      this.bufferWatcherNotification(libraryId, { added: result.added });
    }
  }

  private async handleScanBookPerFile(
    filePath: string,
    libraryId: number,
    libraryFolder: LibraryRoot,
    settings: LibraryScanSettings,
    event: string,
    startedAt: number,
    roots: readonly LibraryRoot[],
  ): Promise<void> {
    const { role, format } = classifyFile(filePath);
    if (role !== 'content') {
      this.logger.log(
        `[${event}] [end] libraryId=${libraryId} path="${sanitizeLogValue(filePath)}" durationMs=${Date.now() - startedAt} skippedNonContent=true scanScope=file - targeted book scan completed`,
      );
      return;
    }

    const allowed = settings.allowedFormats.length > 0 ? new Set(settings.allowedFormats) : null;
    if (allowed && format !== null && !allowed.has(format)) {
      this.logger.log(
        `[${event}] [end] libraryId=${libraryId} path="${sanitizeLogValue(filePath)}" durationMs=${Date.now() - startedAt} skippedByAllowedFormats=true scanScope=file - targeted book scan completed`,
      );
      return;
    }

    const fileStat = await stat(filePath, { bigint: true }).catch(() => null);
    if (!fileStat || !fileStat.isFile()) {
      this.logger.log(
        `[${event}] [end] libraryId=${libraryId} path="${sanitizeLogValue(filePath)}" durationMs=${Date.now() - startedAt} candidateFound=false scanScope=file - targeted book scan completed`,
      );
      return;
    }

    const candidate: BookCandidate = {
      folderPath: filePath,
      files: [
        {
          absolutePath: filePath,
          relPath: relative(libraryFolder.path, filePath),
          ino: fileStat.ino,
          sizeBytes: Number(fileStat.size),
          mtime: fileStat.mtime,
          birthtime: fileStat.birthtime,
          format,
          role,
        },
      ],
    };

    if ((await this.claimBooksFromOuterFolders(libraryId, libraryFolder, roots, [candidate.folderPath])).size > 0) {
      this.logger.log(
        `[${event}] [end] libraryId=${libraryId} path="${sanitizeLogValue(filePath)}" durationMs=${Date.now() - startedAt} heldBackForBusyLibrary=true - targeted book scan completed`,
      );
      return;
    }
    const maps = await this.loadCandidateMaps(filePath, libraryId, settings.excludePath);
    const result = await this.processCandidate(
      candidate,
      libraryId,
      libraryFolder.id,
      maps,
      settings.formatPriority,
      settings.metadataPrecedence,
      settings.addedAtSource,
      false,
      new Set([candidate.folderPath]),
      settings.regexContext,
    );
    const pruned = await this.pruneMissingBookFiles(result.bookId, result.retainedFileIds, maps.fileIdsByBookId, maps.fileByPath, maps.fileByIno, {
      added: 0,
      updated: 0,
    });
    await this.reconcileCoverSlots([...result.coverBookIds, ...(pruned ? [result.bookId] : [])]);
    this.emitTargetedScanResult(libraryId, result);
    await this.scheduleImportedBookMetadataFetch(libraryId, result.created ? [result.bookId] : []);
    this.logger.log(
      `[${event}] [end] libraryId=${libraryId} path="${sanitizeLogValue(filePath)}" durationMs=${Date.now() - startedAt} added=${result.added} updated=${result.updated} scanScope=file - targeted book scan completed`,
    );
  }

  private async handleScanRootLevelFile(
    filePath: string,
    libraryId: number,
    libraryFolder: LibraryRoot,
    settings: LibraryScanSettings,
    event: string,
    startedAt: number,
    roots: readonly LibraryRoot[],
  ): Promise<void> {
    const fileStat = await stat(filePath, { bigint: true }).catch(() => null);
    if (!fileStat || !fileStat.isFile()) {
      this.logger.log(
        `[${event}] [end] libraryId=${libraryId} path="${sanitizeLogValue(filePath)}" durationMs=${Date.now() - startedAt} candidateFound=false scanScope=root_file - targeted book scan completed`,
      );
      return;
    }

    const { role, format } = classifyFile(filePath);
    if (role !== 'content') {
      this.logger.log(
        `[${event}] [end] libraryId=${libraryId} path="${sanitizeLogValue(filePath)}" durationMs=${Date.now() - startedAt} skippedNonContent=true scanScope=root_file - targeted book scan completed`,
      );
      return;
    }

    const allowed = settings.allowedFormats.length > 0 ? new Set(settings.allowedFormats) : null;
    if (allowed && format !== null && !allowed.has(format)) {
      this.logger.log(
        `[${event}] [end] libraryId=${libraryId} path="${sanitizeLogValue(filePath)}" durationMs=${Date.now() - startedAt} skippedByAllowedFormats=true scanScope=root_file - targeted book scan completed`,
      );
      return;
    }

    const candidate: BookCandidate = {
      folderPath: filePath,
      files: [
        {
          absolutePath: filePath,
          relPath: relative(libraryFolder.path, filePath),
          ino: fileStat.ino,
          sizeBytes: Number(fileStat.size),
          mtime: fileStat.mtime,
          birthtime: fileStat.birthtime,
          format,
          role,
        },
      ],
    };

    if ((await this.claimBooksFromOuterFolders(libraryId, libraryFolder, roots, [candidate.folderPath])).size > 0) {
      this.logger.log(
        `[${event}] [end] libraryId=${libraryId} path="${sanitizeLogValue(filePath)}" durationMs=${Date.now() - startedAt} heldBackForBusyLibrary=true - targeted book scan completed`,
      );
      return;
    }
    const maps = await this.loadCandidateMaps(filePath, libraryId, settings.excludePath);
    const result = await this.processCandidate(
      candidate,
      libraryId,
      libraryFolder.id,
      maps,
      settings.formatPriority,
      settings.metadataPrecedence,
      settings.addedAtSource,
      false,
      new Set([candidate.folderPath]),
      settings.regexContext,
    );
    const pruned = await this.pruneMissingBookFiles(result.bookId, result.retainedFileIds, maps.fileIdsByBookId, maps.fileByPath, maps.fileByIno, {
      added: 0,
      updated: 0,
    });
    await this.reconcileCoverSlots([...result.coverBookIds, ...(pruned ? [result.bookId] : [])]);
    this.emitTargetedScanResult(libraryId, result);
    await this.scheduleImportedBookMetadataFetch(libraryId, result.created ? [result.bookId] : []);
    this.logger.log(
      `[${event}] [end] libraryId=${libraryId} path="${sanitizeLogValue(filePath)}" durationMs=${Date.now() - startedAt} added=${result.added} updated=${result.updated} scanScope=root_file - targeted book scan completed`,
    );
  }

  private async handleScanFolderNormal(
    filePath: string,
    libraryId: number,
    libraryFolder: LibraryRoot,
    settings: LibraryScanSettings,
    event: string,
    startedAt: number,
    roots: readonly LibraryRoot[],
  ): Promise<void> {
    const bookFolder = dirname(filePath);

    // Walk up one level if this folder is a stem-named audio subfolder of its parent
    // (e.g. mp3 files in "BookTitle/" alongside "BookTitle.epub" in the parent).
    // In that case the parent is the real book folder.
    let resolvedBookFolder = bookFolder;
    const parentFolder = dirname(bookFolder);
    if (parentFolder !== bookFolder && parentFolder !== libraryFolder.path) {
      try {
        const parentEntries = await readdir(parentFolder, { withFileTypes: true });
        const folderStem = basename(bookFolder);
        const hasStemSibling = parentEntries.some((e) => {
          if (!e.isFile() || e.name.startsWith('.') || settings.excludePath(join(parentFolder, e.name))) return false;
          const i = e.name.lastIndexOf('.');
          return (i > 0 ? e.name.slice(0, i) : e.name) === folderStem;
        });
        if (hasStemSibling) resolvedBookFolder = parentFolder;
      } catch {
        /* ignore unreadable parent */
      }
    }

    let candidate: BookCandidate | null;
    try {
      candidate = await buildSingleBookCandidate(resolvedBookFolder, libraryFolder.path, settings.excludePatterns, (msg) =>
        this.logger.warn(
          `[scanner.walk_candidates] [fail] libraryId=${libraryId} path="${sanitizeLogValue(resolvedBookFolder)}" error="${sanitizeLogValue(msg)}" - candidate walk warning`,
        ),
      );
    } catch (err) {
      this.logger.warn(
        `[${event}] [fail] libraryId=${libraryId} path="${sanitizeLogValue(filePath)}" durationMs=${Date.now() - startedAt} scanScope=folder errorClass=${err instanceof Error ? err.name : 'Error'} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - cannot walk target book folder`,
      );
      return;
    }

    if (!candidate) {
      this.logger.log(
        `[${event}] [end] libraryId=${libraryId} path="${sanitizeLogValue(filePath)}" durationMs=${Date.now() - startedAt} candidateFound=false scanScope=folder - targeted book scan completed`,
      );
      return;
    }

    const allowed = settings.allowedFormats.length > 0 ? new Set(settings.allowedFormats) : null;
    if (allowed) {
      const filtered = candidate.files.filter((f) => {
        const role = f.role ?? classifyFile(f.absolutePath).role;
        const format = f.format ?? classifyFile(f.absolutePath).format;
        return role !== 'content' || (format !== null && allowed.has(format));
      });
      if (!filtered.some((f) => (f.role ?? classifyFile(f.absolutePath).role) === 'content')) {
        this.logger.log(
          `[${event}] [end] libraryId=${libraryId} path="${sanitizeLogValue(filePath)}" durationMs=${Date.now() - startedAt} candidateFound=true skippedByAllowedFormats=true scanScope=folder - targeted book scan completed`,
        );
        return;
      }
      candidate = { ...candidate, files: filtered };
    }

    if ((await this.claimBooksFromOuterFolders(libraryId, libraryFolder, roots, [candidate.folderPath])).size > 0) {
      this.logger.log(
        `[${event}] [end] libraryId=${libraryId} path="${sanitizeLogValue(filePath)}" durationMs=${Date.now() - startedAt} heldBackForBusyLibrary=true - targeted book scan completed`,
      );
      return;
    }
    const maps = await this.loadCandidateMaps(resolvedBookFolder, libraryId, settings.excludePath);
    const result = await this.processCandidate(
      candidate,
      libraryId,
      libraryFolder.id,
      maps,
      settings.formatPriority,
      settings.metadataPrecedence,
      settings.addedAtSource,
      false,
      new Set([candidate.folderPath]),
      settings.regexContext,
    );
    const pruned = await this.pruneMissingBookFiles(result.bookId, result.retainedFileIds, maps.fileIdsByBookId, maps.fileByPath, maps.fileByIno, {
      added: 0,
      updated: 0,
    });
    await this.reconcileCoverSlots([...result.coverBookIds, ...(pruned ? [result.bookId] : [])]);
    this.emitTargetedScanResult(libraryId, result);
    await this.scheduleImportedBookMetadataFetch(libraryId, result.created ? [result.bookId] : []);
    this.logger.log(
      `[${event}] [end] libraryId=${libraryId} path="${sanitizeLogValue(filePath)}" durationMs=${Date.now() - startedAt} scanScope=folder folder="${sanitizeLogValue(basename(resolvedBookFolder))}" added=${result.added} updated=${result.updated} - targeted book scan completed`,
    );
  }

  private async runScan(
    libraryId: number,
    jobId: number,
    folders: Awaited<ReturnType<ScannerRepository['findLibraryFolders']>>,
    allowedFormats: string[],
    formatPriority: string[],
    metadataPrecedence: string[],
    excludePatterns: string[],
    organizationMode: OrganizationMode,
    addedAtSource: AddedAtSource,
    forceFullScan = false,
    regexContext?: RegexScanContext,
  ): Promise<void> {
    const event = 'scanner.run_scan';
    const startedAt = Date.now();
    this.logger.log(
      `[${event}] [start] libraryId=${libraryId} jobId=${jobId} folderCount=${folders.length} forceFullScan=${forceFullScan} - scan job started`,
    );

    let totalCandidates = 0;

    const allowed = allowedFormats.length > 0 ? new Set(allowedFormats) : null;

    const totals: ScanCounts = { addedCount: 0, updatedCount: 0, missingCount: 0 };

    this.newBooks?.scanStarted(libraryId);
    try {
      this.scanJobStore.setTotal(libraryId, 0);
      this.emitFromStore(libraryId, jobId, 'running');
      const roots = await this.scannerRepo.findAllLibraryRoots();

      for (const folder of folders) {
        await this.repairFlattenedLibraryFolder(libraryId, folder);
        const folderRoot: LibraryRoot = { id: folder.id, libraryId, path: folder.path };
        const ownedElsewhere = directoriesOwnedElsewhere(folderRoot, roots);
        if (ownedElsewhere.size > 0) {
          this.logger.warn(
            `[scanner.walk_candidates] [end] libraryId=${libraryId} jobId=${jobId} libraryFolderId=${folder.id} ownedElsewhereCount=${ownedElsewhere.size} - folders inside this one belong to another library folder and are left to it`,
          );
        }
        // Load stored dir mtimes for incremental scanning (unless forced full)
        let knownDirMtimes: Map<string, number> | undefined;
        let scanStateVersion: number | undefined;
        if (!forceFullScan) {
          try {
            const snapshot = await this.scannerRepo.findDirScanStateSnapshot(folder.id);
            if (snapshot) {
              knownDirMtimes = snapshot.mtimes;
              scanStateVersion = snapshot.version;
            }
          } catch {
            // If loading fails, fall back to full scan for this folder
          }
        } else {
          scanStateVersion = (await this.scannerRepo.clearDirScanState(folder.id).catch(() => null)) ?? undefined;
        }

        let walkResult: WalkResult;
        try {
          const walkLogger = (msg: string) =>
            this.logger.warn(
              `[scanner.walk_candidates] [fail] libraryId=${libraryId} path="${sanitizeLogValue(folder.path)}" error="${sanitizeLogValue(msg)}" - candidate walk warning`,
            );
          walkResult =
            organizationMode === 'book_per_file'
              ? await findLooseFileCandidates(folder.path, excludePatterns, walkLogger, knownDirMtimes, ownedElsewhere)
              : await findBookCandidates(folder.path, excludePatterns, walkLogger, knownDirMtimes, ownedElsewhere);
        } catch (err) {
          this.logger.warn(
            `[${event}] [fail] libraryId=${libraryId} jobId=${jobId} path="${sanitizeLogValue(folder.path)}" durationMs=${Date.now() - startedAt} errorClass=${err instanceof Error ? err.name : 'Error'} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - cannot walk folder`,
          );
          continue;
        }

        const { skippedDirs, unchangedDirs, dirMtimes } = walkResult;
        let candidates = walkResult.candidates;
        if (allowed) {
          candidates = candidates
            .map((c) => ({
              ...c,
              files: c.files.filter((f) => {
                const role = f.role ?? classifyFile(f.absolutePath).role;
                const format = f.format ?? classifyFile(f.absolutePath).format;
                return role !== 'content' || (format !== null && allowed.has(format));
              }),
            }))
            .filter((c) => c.files.some((f) => (f.role ?? classifyFile(f.absolutePath).role) === 'content'));
        }

        const heldBack = await this.claimBooksFromOuterFolders(
          libraryId,
          folderRoot,
          roots,
          candidates.map((candidate) => candidate.folderPath),
        );
        if (heldBack.size > 0) candidates = candidates.filter((candidate) => !heldBack.has(candidate.folderPath));

        totalCandidates += candidates.length;
        this.scanJobStore.setTotal(libraryId, totalCandidates);

        const counts = await this.scanFolderCandidates(
          folder.id,
          libraryId,
          candidates,
          jobId,
          formatPriority,
          metadataPrecedence,
          addedAtSource,
          skippedDirs,
          unchangedDirs,
          regexContext,
          excludePatterns.length ? buildPathExcludeMatcher(folder.path, excludePatterns) : undefined,
        );
        totals.addedCount += counts.addedCount;
        totals.updatedCount += counts.updatedCount;
        totals.missingCount += counts.missingCount;

        // Persist dir scan state after successful folder processing
        if (dirMtimes.size > 0 && scanStateVersion !== undefined) {
          try {
            const entries = [...dirMtimes].map(([dirPath, mtimeMs]) => ({ dirPath, mtimeMs }));
            await this.scannerRepo.persistDirScanState(folder.id, scanStateVersion, entries);
          } catch (err) {
            this.logger.warn(
              `[${event}] [fail] libraryId=${libraryId} jobId=${jobId} libraryFolderId=${folder.id} errorClass=${err instanceof Error ? err.name : 'Error'} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - dir scan state persistence failed`,
            );
          }
        }
      }

      await this.pruneExpiredDormantCovers(libraryId, jobId);
      await this.scannerRepo.completeScanJob(jobId, totals);
      this.logger.log(
        `[${event}] [end] libraryId=${libraryId} jobId=${jobId} durationMs=${Date.now() - startedAt} addedCount=${totals.addedCount} updatedCount=${totals.updatedCount} missingCount=${totals.missingCount} - scan job completed`,
      );
      this.scanJobStore.increment(libraryId, { added: totals.addedCount, updated: totals.updatedCount });
      this.emitFromStore(libraryId, jobId, 'completed');

      const scanChangedSomething = totals.addedCount > 0 || totals.updatedCount > 0 || totals.missingCount > 0;
      // A scheduled scan that found nothing has nothing to report; announcing it every cron tick is
      // what buried real failures under ~96 notifications a day. A manual scan still confirms, because
      // the user asked a question and the live progress toast only fires when books were added.
      const triggeredBy = this.scanJobStore.get(libraryId)?.triggeredBy ?? 'manual';
      if (scanChangedSomething || triggeredBy === 'manual') {
        void this.notifyAboutLibrary(
          libraryId,
          {
            type: NotificationType.ScanCompleted,
            title: 'Library scan completed',
            message: `Added ${totals.addedCount} books, updated ${totals.updatedCount}, ${totals.missingCount} missing`,
            meta: { libraryId, jobId, ...totals, triggeredBy },
          },
          { added: totals.addedCount, updated: totals.updatedCount, missing: totals.missingCount },
        );
      }

      if (scanChangedSomething) {
        this.emitLibraryCatalogChangedForLibrary(libraryId);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.scannerRepo.failScanJob(jobId, message).catch(() => {
        // Job row may have been cascade-deleted if library was deleted.
      });
      this.logger.error(
        `[${event}] [fail] libraryId=${libraryId} jobId=${jobId} durationMs=${Date.now() - startedAt} errorClass=${err instanceof Error ? err.name : 'Error'} error="${sanitizeLogValue(message)}" - scan job failed`,
      );
      this.emitFromStore(libraryId, jobId, 'failed', { errorMessage: message });

      void this.notifyAboutLibrary(libraryId, {
        type: NotificationType.ScanFailed,
        title: 'Library scan failed',
        message: message.slice(0, 200),
        meta: { libraryId, jobId },
      });
    } finally {
      this.newBooks?.scanEnded(libraryId);
      this.flushBookEmitBuffer(libraryId);
      this.flushBooksUnavailableNotification(libraryId);
      this.flushBooksRestoredNotification(libraryId);
      this.scanJobStore.delete(libraryId);
      this.releaseScanGate(libraryId);

      if (this.scanJobStore.consumePendingRescan(libraryId)) {
        this.startScanAsync(libraryId);
      }
    }
  }

  private async scanFolderCandidates(
    libraryFolderId: number,
    libraryId: number,
    candidates: BookCandidate[],
    jobId: number,
    formatPriority: string[],
    metadataPrecedence: string[],
    addedAtSource: AddedAtSource,
    skippedDirs: Set<string> = new Set(),
    unchangedDirs: Set<string> = new Set(),
    regexContext?: RegexScanContext,
    excludePath?: PathExcludeMatcher,
  ): Promise<ScanCounts> {
    const event = 'scanner.scan_folder_candidates';
    const startedAt = Date.now();
    this.logger.log(
      `[${event}] [start] libraryId=${libraryId} jobId=${jobId} libraryFolderId=${libraryFolderId} candidateCount=${candidates.length} skippedDirCount=${skippedDirs.size} unchangedDirCount=${unchangedDirs.size} - folder candidate scan started`,
    );
    try {
      const counts: ScanCounts = { addedCount: 0, updatedCount: 0, missingCount: 0 };
      const [knownBooks, knownFiles] = await Promise.all([
        this.scannerRepo.findBooksByLibraryFolder(libraryFolderId),
        this.scannerRepo.findBookFilesByLibraryFolder(libraryFolderId),
      ]);

      const isFirstScan = knownBooks.length === 0 && knownFiles.length === 0;
      // Excluded files stay registered. Keep them out of move detection, repair and pruning,
      // and never infer a missing book from content the scan deliberately ignored.
      const bookIdsWithUnreadFiles = new Set<number>();
      const visibleFiles = excludePath
        ? knownFiles.filter((file) => {
            if (!excludePath(file.absolutePath)) return true;
            if (file.role === 'content') bookIdsWithUnreadFiles.add(file.bookId);
            return false;
          })
        : knownFiles;
      const maps = ScannerService.buildLookupMaps(knownBooks, visibleFiles);

      const seenBookIds = new Set<number>();
      const allRetainedFileIds = new Set<number>();
      const coverBookIds = new Set<number>();
      // Indexed by candidate so metadata fetches queue in discovery order, whichever read finished first.
      const importedBookIdByCandidate: Array<number | undefined> = [];
      const candidateFolderPaths = new Set(candidates.map((candidate) => candidate.folderPath));

      await pipelineWithConcurrency(
        candidates,
        FULL_SCAN_BOOK_READ_CONCURRENCY,
        (candidate) =>
          this.registerCandidate(candidate, libraryId, libraryFolderId, maps, formatPriority, addedAtSource, isFirstScan, candidateFolderPaths),
        async (registered, _candidate, index) => {
          const result = await this.readCandidateFiles(registered, libraryId, metadataPrecedence, regexContext);
          seenBookIds.add(result.bookId);
          if (result.created) importedBookIdByCandidate[index] = result.bookId;
          for (const fid of result.retainedFileIds) allRetainedFileIds.add(fid);
          for (const coverBookId of result.coverBookIds) coverBookIds.add(coverBookId);
          counts.addedCount += result.added;
          counts.updatedCount += result.updated;
          if (result.becameVisible) {
            this.bufferBookForEmit(libraryId, result.bookId);
            this.newBooks?.record(libraryId, [result.bookId]);
          }

          const entry = this.scanJobStore.increment(libraryId, { processed: 1 });
          if (entry && this.scanJobStore.shouldEmit(entry)) {
            this.emitFromStore(libraryId, jobId, 'running', { progressOnly: true });
            this.scanJobStore.markEmitted(entry);
          }
        },
      );
      const importedBookIds = importedBookIdByCandidate.filter((bookId): bookId is number => bookId !== undefined);

      await this.repairMissingAudioDurations(visibleFiles, unchangedDirs, seenBookIds);
      await this.repairUncheckedMediaOverlays(visibleFiles, unchangedDirs, seenBookIds);

      // A folder the walk could not read hides its files without removing them. When it sits inside
      // a book (a disc folder, or audio beside a same-named ebook), the book is still seen through
      // its readable folders, so its hidden files must be kept rather than pruned with their
      // progress and sessions, and the book must not be marked missing for them.
      if (skippedDirs.size > 0) {
        for (const file of visibleFiles) {
          if (!isUnderAnyDir(file.absolutePath, skippedDirs)) continue;
          allRetainedFileIds.add(file.id);
          bookIdsWithUnreadFiles.add(file.bookId);
        }
      }

      // Deferred prune: delete book files not retained by any candidate.
      // Must happen after ALL batches so cross-book file moves are visible.
      const pruneCounts = { added: 0, updated: 0 };
      for (const bookId of seenBookIds) {
        if (await this.pruneMissingBookFiles(bookId, allRetainedFileIds, maps.fileIdsByBookId, maps.fileByPath, maps.fileByIno, pruneCounts)) {
          coverBookIds.add(bookId);
        }
      }
      counts.updatedCount += pruneCounts.updated;
      await this.reconcileCoverSlots(coverBookIds);

      // Don't mark books as missing if their folder could not be read
      const isUnderSkippedDir = (folderPath: string) => {
        for (const dir of skippedDirs) {
          if (folderPath === dir || folderPath.startsWith(dir + sep)) return true;
        }
        return false;
      };
      // Incremental scan: don't mark books as missing if their folder was unchanged
      const isInUnchangedDir = (folderPath: string) => {
        // For book_per_folder: folderPath is the dir itself
        if (unchangedDirs.has(folderPath)) return true;
        // For book_per_file: folderPath is the file path, check its parent dir
        const parentDir = dirname(folderPath);
        if (unchangedDirs.has(parentDir)) return true;
        return false;
      };
      const missingCandidates = knownBooks
        .filter(
          (b) => !seenBookIds.has(b.id) && !isUnderSkippedDir(b.folderPath) && !bookIdsWithUnreadFiles.has(b.id) && !isInUnchangedDir(b.folderPath),
        )
        .map((b) => b.id);
      const missingIds = await this.filterBookIdsMissingOnDisk(missingCandidates);
      if (missingIds.length > 0) {
        await this.scannerRepo.markBooksAsMissing(missingIds);
        counts.missingCount += missingIds.length;
        this.scanJobStore.increment(libraryId, { missing: missingIds.length });
        this.scanGateway.emitBookMissing({ libraryId, bookIds: missingIds } satisfies BookMissingEvent);
        this.bufferBooksUnavailableNotification(libraryId, missingIds);
      }

      await this.scheduleImportedBookMetadataFetch(libraryId, importedBookIds);

      this.logger.log(
        `[${event}] [end] libraryId=${libraryId} jobId=${jobId} libraryFolderId=${libraryFolderId} durationMs=${Date.now() - startedAt} addedCount=${counts.addedCount} updatedCount=${counts.updatedCount} missingCount=${counts.missingCount} - folder candidate scan completed`,
      );
      return counts;
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] libraryId=${libraryId} jobId=${jobId} libraryFolderId=${libraryFolderId} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - folder candidate scan failed`,
      );
      throw err;
    }
  }

  private async repairMissingAudioDurations(
    knownFiles: Array<{
      bookId: number;
      absolutePath: string;
      format: string | null;
      durationSeconds: number | null;
    }>,
    unchangedDirs: Set<string>,
    processedBookIds: Set<number>,
  ): Promise<void> {
    if (unchangedDirs.size === 0) return;

    const filesToRepair = knownFiles.filter(
      (file) =>
        !processedBookIds.has(file.bookId) &&
        file.format !== null &&
        isAudioFormat(file.format) &&
        (file.durationSeconds === null || file.durationSeconds <= 0) &&
        isUnderAnyDir(file.absolutePath, unchangedDirs) &&
        !this.selfWriteRegistry.isSuppressed(file.absolutePath),
    );
    const repairedBookIds = new Set<number>();

    await mapWithConcurrency(filesToRepair, AUDIO_DURATION_PROBE_CONCURRENCY, async (file) => {
      try {
        await this.metadataService.extractAudioFileDuration(file.bookId, file.absolutePath);
        repairedBookIds.add(file.bookId);
      } catch (err) {
        this.logger.warn(
          `[scanner.extract_audio_duration] [fail] bookId=${file.bookId} path="${sanitizeLogValue(file.absolutePath)}" errorClass=${err instanceof Error ? err.name : 'Error'} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - missing audio duration repair failed`,
        );
      }
    });

    await mapWithConcurrency([...repairedBookIds], AUDIO_DURATION_PROBE_CONCURRENCY, async (bookId) => {
      try {
        await this.metadataService.aggregateAudioDuration(bookId);
      } catch (err) {
        this.logger.warn(
          `[scanner.aggregate_audio_duration] [fail] bookId=${bookId} errorClass=${err instanceof Error ? err.name : 'Error'} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - repaired audio duration aggregation failed`,
        );
      }
    });
  }

  /**
   * Measures read-along EPUBs whose media-overlay check was cleared so a fixed parser reads them
   * again. An incremental scan never opens a file in an unchanged folder, so they are inspected
   * here. A failed read does not demote the file; the next scan or its detail page tries again.
   */
  private async repairUncheckedMediaOverlays(
    knownFiles: Array<{
      id: number;
      bookId: number;
      absolutePath: string;
      format: string | null;
      mediaOverlayAvailable: boolean;
      mediaOverlayCheckedAt: Date | null;
    }>,
    unchangedDirs: Set<string>,
    processedBookIds: Set<number>,
  ): Promise<void> {
    if (unchangedDirs.size === 0) return;

    const filesToRepair = knownFiles.filter(
      (file) =>
        !processedBookIds.has(file.bookId) &&
        file.format?.toLowerCase() === 'epub' &&
        file.mediaOverlayAvailable &&
        file.mediaOverlayCheckedAt == null &&
        isUnderAnyDir(file.absolutePath, unchangedDirs) &&
        !this.selfWriteRegistry.isSuppressed(file.absolutePath),
    );

    await mapWithConcurrency(filesToRepair, MEDIA_OVERLAY_REPAIR_CONCURRENCY, async (file) => {
      try {
        const fields = await this.inspectMediaOverlayFields(file.absolutePath, file.format);
        if (fields.mediaOverlayAvailable) await this.scannerRepo.updateBookFile(file.id, fields);
      } catch (err) {
        this.logger.warn(
          `[scanner.media_overlay_repair] [fail] fileId=${file.id} path="${sanitizeLogValue(file.absolutePath)}" errorClass=${err instanceof Error ? err.name : 'Error'} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - unchecked media overlay repair failed`,
        );
      }
    });
  }

  /**
   * Keeps audio bookmarks and progress on the same moment of the same track when a rescan only
   * reorders a book's existing tracks, such as the disc folders that used to interleave. Positions
   * are left alone when tracks were also added or removed, because they cannot then be placed.
   * `audioFiles` is in the new playback order. Returns whether the order changed.
   */
  private async remapAudioPositionsIfReordered(bookId: number, audioFiles: RegisteredFile[]): Promise<boolean> {
    if (
      audioFiles.length < 2 ||
      preferredAudioVersion(audioFiles) ||
      audioFiles.some((file) => file.isNew || file.wasReassigned || file.previousSortOrder === null)
    ) {
      return false;
    }
    const previous = [...audioFiles].sort((left, right) =>
      compareAudioTracks(
        { sortOrder: left.previousSortOrder, absolutePath: left.absolutePath },
        { sortOrder: right.previousSortOrder, absolutePath: right.absolutePath },
      ),
    );
    if (previous.every((file, index) => file.fileId === audioFiles[index]!.fileId)) return false;

    const event = 'scanner.remap_audio_positions';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] bookId=${bookId} tracks=${audioFiles.length} - audio track order changed`);
    try {
      const storedAudioIds = (await this.scannerRepo.findBookFileFormats(bookId))
        .filter((file) => file.format !== null && isAudioFormat(file.format))
        .map((file) => file.id);
      const currentIds = new Set(audioFiles.map((file) => file.fileId));
      if (storedAudioIds.length !== currentIds.size || storedAudioIds.some((id) => !currentIds.has(id))) {
        this.logger.log(`[${event}] [end] bookId=${bookId} durationMs=${Date.now() - startedAt} skipped=tracks_changed - positions left unchanged`);
        return true;
      }
      const span = (file: RegisteredFile): AudioTrackSpan => ({ fileId: file.fileId, durationSeconds: file.durationSeconds });
      const previousSpans = previous.map(span);
      const nextSpans = audioFiles.map(span);
      const updated = await this.scannerRepo.remapAudioPositions(
        bookId,
        (positionSeconds) => remapAudioBookPosition(positionSeconds, previousSpans, nextSpans),
        (fileId, offsetSeconds) => audioBookPercentageAt(nextSpans, fileId, offsetSeconds),
      );
      this.logger.log(
        `[${event}] [end] bookId=${bookId} durationMs=${Date.now() - startedAt} bookmarks=${updated.bookmarks} progress=${updated.progress} - audio positions remapped`,
      );
    } catch (err) {
      this.logger.warn(
        `[${event}] [fail] bookId=${bookId} durationMs=${Date.now() - startedAt} errorClass=${err instanceof Error ? err.name : 'Error'} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - audio position remap failed`,
      );
    }
    return true;
  }

  /** Never throws: the files are registered either way, and the next scan of the book realigns them. */
  private async realignAudioTrackOrder(bookId: number): Promise<void> {
    const event = 'scanner.realign_track_order';
    const startedAt = Date.now();
    try {
      const renumbered = await this.scannerRepo.realignAudioTrackOrder(bookId);
      if (renumbered > 0) {
        this.logger.log(
          `[${event}] [end] bookId=${bookId} durationMs=${Date.now() - startedAt} renumbered=${renumbered} - track order realigned with file paths`,
        );
      }
    } catch (err) {
      this.logger.warn(
        `[${event}] [fail] bookId=${bookId} durationMs=${Date.now() - startedAt} errorClass=${err instanceof Error ? err.name : 'Error'} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - track order realignment failed`,
      );
    }
  }

  private async processCandidate(
    candidate: BookCandidate,
    libraryId: number,
    libraryFolderId: number,
    maps: ScanLookupMaps,
    formatPriority: string[],
    metadataPrecedence: string[],
    addedAtSource: AddedAtSource,
    isFirstScan: boolean,
    candidateFolderPaths: Set<string>,
    regexContext?: RegexScanContext,
  ): Promise<ProcessCandidateResult> {
    const registered = await this.registerCandidate(
      candidate,
      libraryId,
      libraryFolderId,
      maps,
      formatPriority,
      addedAtSource,
      isFirstScan,
      candidateFolderPaths,
    );
    return this.readCandidateFiles(registered, libraryId, metadataPrecedence, regexContext);
  }

  /**
   * Phases 1 and 2 of a candidate: its book row, every file registered against it, and its primary
   * file. These resolve identity (moves, merges, transfers) through the scan's shared lookup maps,
   * so a full scan runs them for one candidate at a time, in discovery order.
   */
  private async registerCandidate(
    candidate: BookCandidate,
    libraryId: number,
    libraryFolderId: number,
    maps: ScanLookupMaps,
    formatPriority: string[],
    addedAtSource: AddedAtSource,
    isFirstScan: boolean,
    candidateFolderPaths: Set<string>,
  ): Promise<RegisteredCandidate> {
    const { bookByFolderPath, booksByParentDir, fileByPath, fileByIno } = maps;
    const counts = { added: 0, updated: 0 };
    const fileCounts: ScanCounts = { addedCount: 0, updatedCount: 0, missingCount: 0 };
    const retainedFileIds = new Set<number>();
    const hashFile = createFileHasher();

    const book = await this.upsertBook(
      candidate,
      libraryId,
      libraryFolderId,
      bookByFolderPath,
      booksByParentDir,
      fileByPath,
      fileByIno,
      fileCounts,
      candidateFolderPaths,
      addedAtSource,
      hashFile,
    );
    // If the book was transferred from another library, its files exist globally
    // but not in our local maps - we need global lookups even on a "first scan"
    const skipGlobalLookups = isFirstScan && fileCounts.addedCount > 0;
    counts.added += fileCounts.addedCount;
    counts.updated += fileCounts.updatedCount;

    // Phase 1: Register every file in bookFiles. No metadata extraction yet.
    const registeredFiles: RegisteredFile[] = [];
    const formerOwnerBookIds = new Set<number>();
    let mediaOverlayChanged = false;
    let numberedTracks = false;

    for (let sortOrder = 0; sortOrder < candidate.files.length; sortOrder++) {
      const fileStat = candidate.files[sortOrder];
      const format = fileStat.format ?? classifyFile(fileStat.absolutePath).format;
      const role = fileStat.role ?? classifyFile(fileStat.absolutePath).role;

      if (role === 'content' && fileStat.sizeBytes === 0) {
        this.logger.warn(
          `[scanner.process_file] [fail] bookId=${book.id} path="${sanitizeLogValue(fileStat.absolutePath)}" reason=zero_byte_content - content file skipped`,
        );
        continue;
      }

      const fileCount: ScanCounts = { addedCount: 0, updatedCount: 0, missingCount: 0 };
      let processResult: ProcessedFileResult;
      const knownEntry = fileByPath.get(fileStat.absolutePath);
      const knownDurationSeconds = knownEntry?.durationSeconds ?? null;
      const previousSortOrder = knownEntry?.bookId === book.id ? knownEntry.sortOrder : null;

      try {
        processResult = await this.processFile(
          fileStat,
          format,
          role,
          sortOrder,
          book.id,
          libraryFolderId,
          fileByPath,
          fileByIno,
          fileCount,
          skipGlobalLookups,
          hashFile,
        );
      } catch (err) {
        this.logger.warn(
          `[scanner.process_file] [fail] bookId=${book.id} path="${sanitizeLogValue(fileStat.absolutePath)}" errorClass=${err instanceof Error ? err.name : 'Error'} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - file processing failed`,
        );
        continue;
      }

      counts.updated += fileCount.addedCount + fileCount.updatedCount;
      if (processResult.previousBookId !== undefined && processResult.previousBookId !== book.id)
        formerOwnerBookIds.add(processResult.previousBookId);
      if (processResult.mediaOverlayChanged) mediaOverlayChanged = true;

      if (processResult.fileId !== null) {
        if (format !== null && isAudioFormat(format) && (processResult.isNew || processResult.reassigned || previousSortOrder !== sortOrder)) {
          numberedTracks = true;
        }
        registeredFiles.push({
          fileId: processResult.fileId,
          format,
          role,
          absolutePath: fileStat.absolutePath,
          sizeBytes: fileStat.sizeBytes,
          durationSeconds: knownDurationSeconds,
          isNew: processResult.isNew,
          wasReassigned: processResult.reassigned,
          wasChanged: processResult.changed,
          wasPathChanged: processResult.pathChanged === true,
          previousRelPath: processResult.previousRelPath,
          mediaOverlayAvailable: fileByPath.get(fileStat.absolutePath)?.mediaOverlayAvailable === true,
          previousSortOrder,
        });
        retainedFileIds.add(processResult.fileId);
      }
    }

    // Each track above was numbered from this scan's own listing of the folder. A scan that listed
    // the folder before newer files arrived can finish after one that saw them, mixing the two.
    if (numberedTracks) await this.realignAudioTrackOrder(book.id);

    // Phase 2: Pick winner (primary file) from all registered content files.
    const contentFiles = registeredFiles.filter((f) => f.role === 'content');

    // A current primary that is still here keeps its place against files that only tie with it:
    // non-audio files are not sorted, so a fresh pick would follow directory order (B32).
    const winner = selectPrimaryFileKeepingCurrent(
      contentFiles.map((file) => ({ ...file, id: file.fileId })),
      book.primaryFileId ?? null,
      formatPriority,
    );

    await this.scannerRepo.updateBookPrimaryFile(book.id, winner?.fileId ?? null);

    return { candidate, book, counts, retainedFileIds, registeredFiles, winner, formerOwnerBookIds, mediaOverlayChanged };
  }

  /**
   * Phase 3 of a candidate: reads its files (tags, cover, lengths, chapters) into the book it was
   * registered as. It writes that book's own rows and name tables that take concurrent inserts, so a
   * full scan reads several candidates at once.
   */
  private async readCandidateFiles(
    registered: RegisteredCandidate,
    libraryId: number,
    metadataPrecedence: string[],
    regexContext?: RegexScanContext,
  ): Promise<ProcessCandidateResult> {
    const { candidate, book, counts, retainedFileIds, registeredFiles, winner, formerOwnerBookIds, mediaOverlayChanged } = registered;

    const relativePath = winner ? candidate.files.find((file) => file.absolutePath === winner.absolutePath)?.relPath : undefined;
    await this.readRegisteredMetadata(book, registeredFiles, winner, relativePath, libraryId, metadataPrecedence, regexContext);

    const becameVisible = await this.scannerRepo.promoteProcessingBookToPresent(book.id);
    const fileSetChanged = mediaOverlayChanged || registeredFiles.some(hasMetadataSourceChanged);
    const coverBookIds = [...(fileSetChanged ? [book.id] : []), ...formerOwnerBookIds];
    return { bookId: book.id, ...counts, retainedFileIds, becameVisible, created: book.created, coverBookIds };
  }

  private async readRegisteredMetadata(
    book: { id: number; primaryFileId?: number | null },
    registeredFiles: RegisteredFile[],
    winner: RegisteredFile | null,
    relativePath: string | undefined,
    libraryId: number,
    metadataPrecedence: string[],
    regexContext?: RegexScanContext,
  ): Promise<void> {
    // Phase 3: Metadata extraction, source-precedence driven, triggered by new/reassigned/changed metadata sources.
    //
    // Design rules:
    //   - Text metadata (title, authors, cover, etc.) comes from the first available configured source.
    //   - Audio-specific fields (chapters, narrators, duration) come from audio if present, but a
    //     configured source that names narrators itself outranks the audio tags.
    //   - Extraction only fires when at least one configured metadata source is new, reassigned, or changed.

    // A file this instance is writing right now holds whatever its tags said before the write
    // reached it. The database is the source those tags are being written from, so reading any of
    // them back mid-write can only overwrite the saved metadata with a pre-write view of it.
    const selfWriteInProgress = registeredFiles.some((file) => this.selfWriteRegistry.isSuppressed(file.absolutePath));

    const metadataSources = this.buildMetadataExtractionSources(registeredFiles, winner, metadataPrecedence);
    const shouldExtractMetadata =
      metadataSources.some((source) => hasMetadataSourceChanged(source.file)) ||
      (regexContext?.config != null &&
        winner !== null &&
        (hasMetadataSourceChanged(winner) || winner.wasPathChanged || winner.fileId !== book.primaryFileId)) ||
      (book.primaryFileId === null && winner !== null);
    const audioContentFiles = registeredFiles.filter((f) => f.role === 'content' && f.format !== null && isAudioFormat(f.format!));
    const changedAudioFiles = audioContentFiles.filter(hasMetadataSourceChanged);
    const audioFilesNeedingDuration = audioContentFiles.filter(
      (file) => hasMetadataSourceChanged(file) || file.durationSeconds === null || file.durationSeconds <= 0,
    );
    const winnerIsAudio = winner !== null && winner.format !== null && isAudioFormat(winner.format);
    const audioOrderChanged = await this.remapAudioPositionsIfReordered(book.id, audioContentFiles);

    // 3a: Extract audio-specific fields (chapters, narrators) from the first audio file if any audio
    //     file is new, reassigned, or changed. Skipped when the audio winner is itself the leading
    //     metadata source, because shared extraction already reads the same tags from it.
    //     Cover is intentionally skipped here - shared metadata owns it from step 3b.
    //     Runs before shared extraction so a source that declares narrators (an OPF carrying
    //     role="nrt") overwrites the composer tag rather than being overwritten by it.
    const audioWinnerLeadsMetadata = winnerIsAudio && metadataSources[0]?.key === 'embedded';
    if (selfWriteInProgress && (shouldExtractMetadata || changedAudioFiles.length > 0)) {
      this.logger.log(
        `[scanner.extract_metadata] [end] bookId=${book.id} action=skip_self_write_in_progress - metadata extraction skipped while this instance writes the book's own files`,
      );
    }

    if (!audioWinnerLeadsMetadata && changedAudioFiles.length > 0 && !selfWriteInProgress) {
      const sortedAudio = [...audioContentFiles].sort((a, b) => compareBookFilePaths(a.absolutePath, b.absolutePath));
      const firstAudio = sortedAudio[0];
      try {
        await this.metadataService.extractAudioChaptersAndNarrators(book.id, firstAudio.absolutePath, firstAudio.format!);
      } catch (err) {
        this.logger.warn(
          `[scanner.extract_audio_chapters] [fail] bookId=${book.id} path="${sanitizeLogValue(firstAudio.absolutePath)}" format=${firstAudio.format} errorClass=${err instanceof Error ? err.name : 'Error'} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - audio chapters/narrators extraction failed`,
        );
      }
    }

    // 3b: Extract shared metadata from the first available configured source.
    if (shouldExtractMetadata && !selfWriteInProgress) {
      const startedAt = Date.now();
      try {
        const regexApplied = await this.extractRegexMetadata(
          book.id,
          libraryId,
          { now: relativePath, before: winner?.previousRelPath },
          metadataSources,
          metadataPrecedence,
          regexContext,
        );
        if (!regexApplied) await this.extractFirstAvailableMetadataSource(book.id, metadataSources);
      } catch (error) {
        this.logger.warn(
          `[scanner.extract_metadata] [fail] libraryId=${libraryId} bookId=${book.id} durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - metadata extraction failed; continuing scan without retry`,
        );
      }
    }

    // 3c: Write per-file duration for new, changed, or historically unprobed audio files.
    //     Including the winner ensures aggregateAudioDuration has accurate data for the total.
    //     Each probe also read the file's chapters, which 3e reuses instead of probing again.
    const audioProbes = new Map<string, AudioChapterProbe>();
    if (audioFilesNeedingDuration.length > 0) {
      await mapWithConcurrency(audioFilesNeedingDuration, AUDIO_DURATION_PROBE_CONCURRENCY, async (audioFile) => {
        try {
          const probe = await this.metadataService.measureAudioFile(book.id, audioFile.absolutePath);
          if (probe) audioProbes.set(audioFile.absolutePath, probe);
        } catch (err) {
          this.logger.warn(
            `[scanner.extract_audio_duration] [fail] bookId=${book.id} path="${sanitizeLogValue(audioFile.absolutePath)}" errorClass=${err instanceof Error ? err.name : 'Error'} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - audio duration extraction failed`,
          );
        }
      });
    }

    // 3d: Re-aggregate total duration whenever audio files exist and anything changed.
    if (audioContentFiles.length > 0 && (shouldExtractMetadata || audioFilesNeedingDuration.length > 0)) {
      try {
        await this.metadataService.aggregateAudioDuration(book.id);
      } catch (err) {
        this.logger.warn(
          `[scanner.aggregate_audio_duration] [fail] bookId=${book.id} errorClass=${err instanceof Error ? err.name : 'Error'} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - audio duration aggregation failed`,
        );
      }
    }

    // 3e: Rebuild chapters across every audio file. Steps 3a and 3b read chapters from one file, and
    //     each file of a multi-file audiobook embeds only its own chapters starting at zero, so on
    //     its own that leaves the later files with no chapters at all and the last chapter of the
    //     first file stretched over the rest of the book. Runs for unchanged books too, which is
    //     what repairs the ones scanned before chapters were merged; it settles after one pass.
    if (audioContentFiles.length > 1) {
      const orderedAudioPaths = [...audioContentFiles]
        .sort((a, b) => compareBookFilePaths(a.absolutePath, b.absolutePath))
        .map((file) => file.absolutePath);
      // A reorder keeps the total length, so stored chapters still look complete; rebuild them anyway.
      const filesChanged = shouldExtractMetadata || changedAudioFiles.length > 0 || audioOrderChanged;
      try {
        await this.metadataService.extractMergedAudioChapters(book.id, orderedAudioPaths, { filesChanged, probes: audioProbes });
      } catch (err) {
        this.logger.warn(
          `[scanner.merge_audio_chapters] [fail] bookId=${book.id} files=${orderedAudioPaths.length} errorClass=${err instanceof Error ? err.name : 'Error'} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - audio chapter merge failed`,
        );
      }
    }
  }

  /**
   * Shared metadata extraction for one book outside a scan, honouring its library's regex rules.
   * An upload registers its own file and the watcher records a move's new path itself, so no later
   * scan sees anything to re-read. Resolves false when the library has no rules, leaving the
   * caller's plain file extraction in charge.
   */
  async extractMetadataWithLibraryRules(bookId: number, previousRelPath?: string | null): Promise<boolean> {
    const book = await this.scannerRepo.findBookById(bookId);
    if (!book) return false;
    const settings = await this.scannerRepo.findLibrarySettings(book.libraryId);
    if (!settings?.regexMetadata) return false;
    const files = await this.scannerRepo.findBookFilesByBookId(bookId);
    if (files.some((file) => this.selfWriteRegistry.isSuppressed(file.absolutePath))) return true;

    const registered = storedFilesAsRegistered(files);
    const winner = registered.find((file) => file.fileId === book.primaryFileId) ?? null;
    const relativePath = files.find((file) => file.id === book.primaryFileId)?.relPath ?? undefined;
    const precedence = settings.metadataPrecedence ?? [...LIBRARY_METADATA_PRECEDENCE_DEFAULT];
    const sources = this.buildMetadataExtractionSources(registered, winner, precedence);
    const context = createRegexScanContext(settings.regexMetadata);
    const regexApplied = await this.extractRegexMetadata(
      book.id,
      book.libraryId,
      { now: relativePath, before: previousRelPath },
      sources,
      precedence,
      context,
    );
    if (!regexApplied) await this.extractFirstAvailableMetadataSource(book.id, sources);
    return true;
  }

  /**
   * Applies a library's current path rules to a book already in it, writing only the fields the
   * rules decide. A scan still re-reads everything for files that changed; this is for rules that
   * changed while the files did not.
   */
  async applyLibraryRulesToBook(
    book: { id: number; primaryFileId: number | null },
    files: StoredBookFile[],
    rules: { config: RegexMetadataConfig; precedence: string[] },
  ): Promise<LibraryRulesOutcome> {
    const relativePath = files.find((file) => file.id === book.primaryFileId)?.relPath;
    if (!relativePath || files.some((file) => this.selfWriteRegistry.isSuppressed(file.absolutePath))) return 'skipped';

    const result = await this.regexMetadata.evaluate(rules.config, relativePath);
    const failure = result.diagnostics.find((entry) => entry.code !== 'invalid_value');
    if (failure) return isTransientRegexFailure(failure.code) ? 'rules_unavailable' : 'rules_invalid';
    if (!result.matched) return 'skipped';

    const registered = storedFilesAsRegistered(files);
    const winner = registered.find((file) => file.fileId === book.primaryFileId) ?? null;
    const sources = this.buildMetadataExtractionSources(registered, winner, rules.precedence);
    const written = await this.metadataService.applyRegexMetadataRules(
      book.id,
      sources.map((source) => ({ key: source.key, absolutePath: source.file.absolutePath, format: source.format })),
      result.metadata,
      rules.precedence,
      {
        units: seriesUnitsApplyToPath(relativePath),
        ...(result.metadata.issue?.number === null
          ? { seriesFolderNumber: (await this.regexMetadata.evaluate(FOLDER_SERIES_REGEX_METADATA, relativePath)).metadata.seriesIndex }
          : {}),
      },
    );
    return written === 'unreadable' ? 'file_unavailable' : written;
  }

  /** Re-applies regex rules after the watcher moved these books' files; books in libraries without rules are left alone. */
  refreshRegexMetadataAfterMoveAsync(bookIds: number[], previousRelPaths?: ReadonlyMap<number, string | null>): void {
    void (async () => {
      for (const bookId of bookIds) {
        const startedAt = Date.now();
        try {
          await this.extractMetadataWithLibraryRules(bookId, previousRelPaths?.get(bookId));
        } catch (error) {
          this.logger.warn(
            `[scanner.regex_metadata_after_move] [fail] bookId=${bookId} durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - regex metadata refresh after move failed`,
          );
        }
      }
    })();
  }

  private async extractRegexMetadata(
    bookId: number,
    libraryId: number,
    path: { now: string | undefined; before?: string | null },
    sources: MetadataExtractionSource[],
    precedence: string[],
    context?: RegexScanContext,
  ): Promise<boolean> {
    const relativePath = path.now;
    if (!context?.config || context.disabled || !relativePath) return false;
    const startedAt = Date.now();
    let result: RegexMetadataPreview;
    try {
      result = await this.regexMetadata.evaluate(context.config, relativePath);
      const failure = result.diagnostics.find((entry) => entry.code !== 'invalid_value');
      if (failure) {
        // Rules that cannot compile fail every book at once; a pool failure that outlived a retry may be this book alone.
        const transient = isTransientRegexFailure(failure.code);
        if (transient) context.failures++;
        if (!transient || context.failures >= REGEX_SCAN_FAILURE_LIMIT) context.disabled = true;
        this.logger.warn(
          `[scanner.regex_metadata] [fail] libraryId=${libraryId} bookId=${bookId} durationMs=${Date.now() - startedAt} errorClass=RegexEvaluationError error="${sanitizeLogValue(failure.code)}" regexDisabled=${context.disabled} - regex skipped; file metadata used`,
        );
        return false;
      }
      if (!result.matched) return false;
    } catch (error) {
      this.logger.warn(
        `[scanner.regex_metadata] [fail] libraryId=${libraryId} bookId=${bookId} durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - regex evaluation failed`,
      );
      return false;
    }
    // Persistence may already have written metadata before failing; never retry with different precedence.
    await this.metadataService.extractAndSaveWithRegex(
      bookId,
      sources.map((source) => ({ key: source.key, absolutePath: source.file.absolutePath, format: source.format })),
      result.metadata,
      precedence,
      {
        units: seriesUnitsApplyToPath(relativePath),
        ...(result.metadata.issue && path.before && path.before !== relativePath
          ? { previous: await this.regexMetadata.readIssue(context.config, path.before) }
          : {}),
      },
    );
    return true;
  }

  private buildMetadataExtractionSources(
    registeredFiles: RegisteredFile[],
    winner: RegisteredFile | null,
    metadataPrecedence: string[],
  ): MetadataExtractionSource[] {
    const sourcesByKey = new Map<ScannerMetadataSource, MetadataExtractionSource>();

    if (winner?.format && METADATA_FORMATS.has(winner.format)) {
      sourcesByKey.set('embedded', { key: 'embedded', file: winner, format: winner.format });
    }

    const opfFile = this.selectOpfMetadataFile(registeredFiles, winner);
    if (opfFile) {
      sourcesByKey.set('opfFile', { key: 'opfFile', file: opfFile, format: 'opf' });
    }

    return normalizeMetadataPrecedence(metadataPrecedence).flatMap((sourceKey) => {
      const source = sourcesByKey.get(sourceKey);
      return source ? [source] : [];
    });
  }

  private selectOpfMetadataFile(registeredFiles: RegisteredFile[], winner: RegisteredFile | null): RegisteredFile | null {
    const opfFiles = registeredFiles.filter((file) => file.role === 'metadata' && file.format === 'opf');
    if (opfFiles.length === 0) return null;

    const metadataOpf = opfFiles.find((file) => basename(file.absolutePath).toLowerCase() === 'metadata.opf');
    if (metadataOpf) return metadataOpf;

    if (winner) {
      const winnerStem = fileStem(winner.absolutePath);
      const stemMatch = opfFiles.find((file) => fileStem(file.absolutePath) === winnerStem);
      if (stemMatch) return stemMatch;
    }

    return [...opfFiles].sort((a, b) => basename(a.absolutePath).localeCompare(basename(b.absolutePath), undefined, { numeric: true }))[0] ?? null;
  }

  private async extractFirstAvailableMetadataSource(bookId: number, sources: MetadataExtractionSource[]): Promise<void> {
    for (const source of sources) {
      try {
        const extracted = await this.extractMetadataSource(bookId, source.file.absolutePath, source.format);
        if (extracted) return;
      } catch (err) {
        this.logger.warn(
          `[scanner.extract_metadata] [fail] bookId=${bookId} source=${source.key} path="${sanitizeLogValue(source.file.absolutePath)}" format=${source.format} errorClass=${err instanceof Error ? err.name : 'Error'} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - metadata extraction failed`,
        );
        return;
      }
    }
  }

  private async extractMetadataSource(bookId: number, absolutePath: string, format: string): Promise<boolean> {
    const metadataService = this.metadataService as MetadataService & {
      extractAndSaveIfAvailable?: (bookId: number, absolutePath: string, format: string) => Promise<boolean>;
    };

    if (typeof metadataService.extractAndSaveIfAvailable === 'function') {
      return metadataService.extractAndSaveIfAvailable(bookId, absolutePath, format);
    }

    await this.metadataService.extractAndSave(bookId, absolutePath, format);
    return true;
  }

  private async upsertBook(
    candidate: BookCandidate,
    libraryId: number,
    libraryFolderId: number,
    bookByFolderPath: Map<string, BookEntry>,
    booksByParentDir: Map<string, BookEntry[]>,
    fileByPath: FileByPathMap,
    fileByIno: FileByInoMap,
    counts: ScanCounts,
    candidateFolderPaths: Set<string>,
    addedAtSource: AddedAtSource,
    hashFile: FileHasher,
  ): Promise<UpsertBookResult> {
    const existing = bookByFolderPath.get(candidate.folderPath);
    const candidateOwnedBookIds = new Set<number>();
    for (const file of candidate.files) {
      const byPath = fileByPath.get(file.absolutePath);
      if (byPath) candidateOwnedBookIds.add(byPath.bookId);
      if (file.ino !== 0n) {
        const byIno = fileByIno.get(file.ino);
        if (byIno) candidateOwnedBookIds.add(byIno.bookId);
      }
    }

    if (!existing) {
      // Detect series-to-single-book merge: files were renamed so all stems match,
      // turning what was a virtual multi-book folder into one real-directory book.
      // Find any known books whose folderPaths are virtual children of this directory
      // and pick the lowest-ID one as the survivor to preserve its reading progress.
      // Use pre-built parent-dir index instead of O(N) filter
      const virtualChildren = (booksByParentDir.get(candidate.folderPath) ?? []).filter(
        (b) =>
          b.folderPath !== candidate.folderPath &&
          b.folderPath.startsWith(candidate.folderPath + sep) &&
          !candidateFolderPaths.has(b.folderPath) &&
          candidateOwnedBookIds.has(b.id),
      );

      if (virtualChildren.length > 0) {
        const survivor = virtualChildren.reduce((a, b) => (a.id < b.id ? a : b));
        await this.scannerRepo.updateBookFolderPath(survivor.id, candidate.folderPath);
        if (survivor.status === 'missing') {
          await this.scannerRepo.updateBookStatus(survivor.id, 'present');
          counts.updatedCount++;
          this.scanGateway.emitBookRestored({ libraryId, bookIds: [survivor.id] });
          this.bufferBooksRestoredNotification(libraryId, [survivor.id]);
        }
        bookByFolderPath.set(candidate.folderPath, { ...survivor, folderPath: candidate.folderPath });
        this.logger.log(
          `[scanner.upsert_book] [end] libraryId=${libraryId} bookId=${survivor.id} folder="${sanitizeLogValue(candidate.folderPath)}" mergedCount=${virtualChildren.length} action=merge_stem_split - stem-split books merged`,
        );
        return { ...survivor, folderPath: candidate.folderPath, created: false };
      }

      const movedInLibrary = await this.tryReuseMovedBookInLibrary(
        candidate,
        libraryId,
        bookByFolderPath,
        fileByPath,
        fileByIno,
        counts,
        candidateFolderPaths,
        hashFile,
      );
      if (movedInLibrary) return { ...movedInLibrary, created: false };

      const transferred = await this.tryTransferMissingBook(candidate, libraryId, libraryFolderId, bookByFolderPath, counts, hashFile);
      if (transferred) return { ...transferred, created: false };

      // date added per the library's addedAtSource: 'imported' leaves addedAt unset
      // so the DB defaultNow() (import time) applies; on-disk sources derive it from
      // the earliest content-file time, still falling back to import time when no
      // content file yields a usable time.
      const addedAt = addedAtSource === 'imported' ? undefined : earliestContentTime(candidate.files, addedAtSource);
      const book = await this.scannerRepo.createBook({
        libraryId,
        libraryFolderId,
        folderPath: candidate.folderPath,
        status: 'processing',
        addedAt,
      });
      counts.addedCount++;
      const entry = {
        id: book.id,
        status: book.status,
        folderPath: book.folderPath,
        primaryFileId: book.primaryFileId ?? null,
      };
      bookByFolderPath.set(candidate.folderPath, entry);
      return { ...entry, created: true };
    }

    if (existing.status === 'missing') {
      await this.scannerRepo.updateBookStatus(existing.id, 'present');
      counts.updatedCount++;
      this.scanGateway.emitBookRestored({ libraryId, bookIds: [existing.id] });
      this.bufferBooksRestoredNotification(libraryId, [existing.id]);
    }

    // Defer virtual sibling cleanup until the final missing pass so real nested
    // book folders can still be processed when their own candidates appear later.
    // Use pre-built parent-dir index instead of O(N) filter.
    const virtualSiblings = (booksByParentDir.get(candidate.folderPath) ?? []).filter(
      (b) =>
        b.id !== existing.id &&
        b.folderPath !== candidate.folderPath &&
        b.folderPath.startsWith(candidate.folderPath + sep) &&
        !candidateFolderPaths.has(b.folderPath),
    );
    if (virtualSiblings.length > 0) {
      this.logger.log(
        `[scanner.upsert_book] [end] libraryId=${libraryId} bookId=${existing.id} folder="${sanitizeLogValue(candidate.folderPath)}" siblingCount=${virtualSiblings.length} action=defer_virtual_siblings - virtual sibling cleanup deferred`,
      );
    }

    return { ...existing, created: false };
  }

  private async scheduleImportedBookMetadataFetch(libraryId: number, bookIds: readonly number[]): Promise<void> {
    const ids = [...new Set(bookIds)].filter((bookId) => Number.isInteger(bookId) && bookId > 0);
    if (ids.length === 0 || !this.autoFetchOrchestrator) return;

    const event = 'scanner.schedule_metadata_fetch';
    const startedAt = Date.now();
    this.logger.debug(`[${event}] [start] libraryId=${libraryId} bookCount=${ids.length} - metadata fetch scheduling started`);
    try {
      const queued = await this.autoFetchOrchestrator.scheduleImportedBooksIfEligible(libraryId, ids);
      this.logger.debug(
        `[${event}] [end] libraryId=${libraryId} durationMs=${Date.now() - startedAt} bookCount=${ids.length} queued=${queued} - metadata fetch scheduling completed`,
      );
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] libraryId=${libraryId} durationMs=${Date.now() - startedAt} bookCount=${ids.length} errorClass=${errorClass} error="${errorMessage}" - metadata fetch scheduling failed`,
      );
    }
  }

  private async tryReuseMovedBookInLibrary(
    candidate: BookCandidate,
    libraryId: number,
    bookByFolderPath: Map<string, BookEntry>,
    fileByPath: FileByPathMap,
    fileByIno: FileByInoMap,
    counts: ScanCounts,
    candidateFolderPaths: Set<string>,
    hashFile: FileHasher,
  ): Promise<BookEntry | null> {
    const contentFiles = candidate.files.filter((file) => {
      const role = file.role ?? classifyFile(file.absolutePath).role;
      return role === 'content' && file.sizeBytes > 0;
    });
    if (contentFiles.length === 0) return null;
    const isFileAsBookCandidate = contentFiles.length === 1 && candidate.folderPath === contentFiles[0].absolutePath;

    let sourceBookId: number | null = null;
    let matchedBy: 'inode' | 'hash' | 'path' = 'inode';

    for (const file of contentFiles) {
      if (file.ino === 0n) continue;
      const byIno = fileByIno.get(file.ino);
      if (!byIno || byIno.absolutePath === file.absolutePath) continue;
      const recorded = { ...byIno, fileHash: fileByPath.get(byIno.absolutePath)?.fileHash ?? null };
      if (!(await isRecordedFile(recorded, file, hashFile))) continue;
      sourceBookId = byIno.bookId;
      break;
    }

    if (sourceBookId == null && !isFileAsBookCandidate) {
      matchedBy = 'hash';
      for (const file of contentFiles) {
        let fileHash: string;
        try {
          fileHash = await hashFile(file.absolutePath);
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (code === 'ENOENT' || code === 'EACCES') continue;
          throw err;
        }
        const byHash = this.findLocalFileByHash(fileHash, file.absolutePath, file.sizeBytes, fileByPath);
        if (!byHash) continue;
        sourceBookId = byHash.bookId;
        break;
      }
    }

    // A file already recorded at this exact path belongs to a book filed under another key: its
    // record moved without the book being re-keyed, as an in-place rename did before the key
    // moved with the file. The checks below still leave the book alone while its key exists.
    if (sourceBookId == null) {
      matchedBy = 'path';
      sourceBookId = contentFiles.map((file) => fileByPath.get(file.absolutePath)?.bookId).find((bookId) => bookId !== undefined) ?? null;
    }

    if (sourceBookId == null) return null;

    const sourceBook = this.findBookEntryById(bookByFolderPath, sourceBookId);
    if (!sourceBook) return null;
    if (sourceBook.folderPath === candidate.folderPath) return sourceBook;
    if (candidateFolderPaths.has(sourceBook.folderPath) || (await this.pathExistsAsDistinctEntry(sourceBook.folderPath, candidate.folderPath)))
      return null;

    await this.scannerRepo.updateBookFolderPath(sourceBook.id, candidate.folderPath);

    const restored = sourceBook.status === 'missing';
    if (restored) {
      await this.scannerRepo.updateBookStatus(sourceBook.id, 'present');
      counts.updatedCount++;
      this.scanGateway.emitBookRestored({ libraryId, bookIds: [sourceBook.id] });
      this.bufferBooksRestoredNotification(libraryId, [sourceBook.id]);
    }

    const moved: BookEntry = {
      id: sourceBook.id,
      status: restored ? 'present' : sourceBook.status,
      folderPath: candidate.folderPath,
      primaryFileId: sourceBook.primaryFileId,
    };
    bookByFolderPath.delete(sourceBook.folderPath);
    bookByFolderPath.set(candidate.folderPath, moved);
    this.logger.log(
      `[scanner.upsert_book] [end] libraryId=${libraryId} bookId=${moved.id} folder="${sanitizeLogValue(candidate.folderPath)}" action=reuse_moved_book match=${matchedBy} - reused existing book for moved folder`,
    );
    return moved;
  }

  private findBookEntryById(bookByFolderPath: Map<string, BookEntry>, bookId: number): BookEntry | null {
    for (const entry of bookByFolderPath.values()) {
      if (entry.id === bookId) return entry;
    }
    return null;
  }

  private findLocalFileByHash(fileHash: string, absolutePath: string, sizeBytes: number, fileByPath: FileByPathMap): FileByPathEntry | null {
    return fileByPath.first('hash', fileHash, (path, entry) => path !== absolutePath && entry.sizeBytes === sizeBytes)?.[1] ?? null;
  }

  private async pathExists(path: string): Promise<boolean> {
    try {
      await stat(path);
      return true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      return code !== 'ENOENT' && code !== 'ENOTDIR';
    }
  }

  private async pathExistsAsDistinctEntry(existingPath: string, candidatePath: string): Promise<boolean> {
    if (!(await this.pathExists(existingPath))) return false;
    return !(await pathsReferToSameEntry(existingPath, candidatePath));
  }

  private async fileExistsAsDistinctEntry(existingPath: string, candidatePath: string): Promise<boolean> {
    const existingStat = await stat(existingPath).catch(() => null);
    if (!existingStat?.isFile()) return false;
    return !(await pathsReferToSameEntry(existingPath, candidatePath));
  }

  private async isBookMissingOnDisk(bookId: number): Promise<boolean> {
    const files = (await this.scannerRepo.findBookFilesByBookId(bookId)).filter((file) => file.role === 'content');
    if (files.length === 0) return false;

    for (let i = 0; i < files.length; i += MISSING_FILE_STAT_BATCH_SIZE) {
      const batch = files.slice(i, i + MISSING_FILE_STAT_BATCH_SIZE);
      const missing = await Promise.all(batch.map((file) => isFileMissingOnDisk(file.absolutePath)));
      if (missing.includes(false)) return false;
    }

    return true;
  }

  private async filterBookIdsMissingOnDisk(bookIds: number[]): Promise<number[]> {
    if (bookIds.length === 0) return [];

    const files = (await this.scannerRepo.findBookFilesByBookIds(bookIds)).filter((file) => file.role === 'content');
    const missingBookIds = new Set(bookIds);

    for (let i = 0; i < files.length; i += MISSING_FILE_STAT_BATCH_SIZE) {
      const batch = files.slice(i, i + MISSING_FILE_STAT_BATCH_SIZE);
      await Promise.all(
        batch.map(async (file) => {
          if (!(await isFileMissingOnDisk(file.absolutePath))) missingBookIds.delete(file.bookId);
        }),
      );
    }

    return [...missingBookIds];
  }

  private async tryTransferMissingBook(
    candidate: BookCandidate,
    libraryId: number,
    libraryFolderId: number,
    bookByFolderPath: Map<string, BookEntry>,
    counts: ScanCounts,
    hashFile: FileHasher,
  ): Promise<BookEntry | null> {
    const contentFiles = candidate.files.filter((file) => {
      const role = file.role ?? classifyFile(file.absolutePath).role;
      return role === 'content' && file.sizeBytes > 0;
    });
    if (contentFiles.length === 0) return null;

    let sourceBookId: number | null = null;
    let sourceLibraryId: number | null = null;

    // The lookups below ask about one file at a time, four times over. A new book's files are known
    // nowhere, so one question about all of them first spares it every lookup.
    const inos = [...new Set(contentFiles.filter((file) => file.ino !== 0n).map((file) => file.ino))];
    if (inos.length > 0 && (await this.scannerRepo.hasBookFileWithAnyIno(inos))) {
      for (const file of contentFiles) {
        if (file.ino === 0n) continue;
        const byIno = await this.scannerRepo.findMissingBookFileWithContextByIno(file.ino);
        if (!byIno || (await this.pathExistsAsDistinctEntry(byIno.file.absolutePath, file.absolutePath))) continue;
        if (!(await isRecordedFile(byIno.file, file, hashFile))) continue;
        sourceBookId = byIno.file.bookId;
        sourceLibraryId = byIno.libraryId;
        break;
      }

      if (sourceBookId == null) {
        for (const file of contentFiles) {
          if (file.ino === 0n) continue;
          const byIno = await this.scannerRepo.findBookFileWithContextByIno(file.ino);
          if (!byIno || byIno.file.absolutePath === file.absolutePath) continue;
          if (await this.fileExistsAsDistinctEntry(byIno.file.absolutePath, file.absolutePath)) continue;
          if (!(await isRecordedFile(byIno.file, file, hashFile))) continue;
          sourceBookId = byIno.file.bookId;
          sourceLibraryId = byIno.libraryId;
          break;
        }
      }
    }

    if (sourceBookId == null) {
      // Every file is fingerprinted before the one question about all of them. A file that could not
      // be read is still skipped, or stops the scan of this book, only when its turn comes.
      const fingerprints: Array<{ file: FileStat; hash: string } | { file: FileStat; error: unknown }> = [];
      for (const file of contentFiles) {
        try {
          fingerprints.push({ file, hash: await hashFile(file.absolutePath) });
        } catch (error) {
          fingerprints.push({ file, error });
        }
      }
      const hashes = [...new Set(fingerprints.flatMap((fingerprint) => ('hash' in fingerprint ? [fingerprint.hash] : [])))];
      const anyRecorded = hashes.length > 0 && (await this.scannerRepo.hasBookFileWithAnyHash(hashes));

      for (const fingerprint of fingerprints) {
        if ('error' in fingerprint) {
          const code = (fingerprint.error as NodeJS.ErrnoException).code;
          if (code === 'ENOENT' || code === 'EACCES') continue;
          throw fingerprint.error;
        }
        if (!anyRecorded) continue;
        const { file, hash: fileHash } = fingerprint;

        const byHash = await this.scannerRepo.findMissingBookFileWithContextByHash(fileHash);
        if (
          byHash &&
          byHash.file.sizeBytes === file.sizeBytes &&
          !(await this.pathExistsAsDistinctEntry(byHash.file.absolutePath, file.absolutePath))
        ) {
          sourceBookId = byHash.file.bookId;
          sourceLibraryId = byHash.libraryId;
          break;
        }

        const byHashAny = await this.scannerRepo.findBookFileWithContextByHash(fileHash);
        if (!byHashAny || byHashAny.file.absolutePath === file.absolutePath || byHashAny.file.sizeBytes !== file.sizeBytes) continue;
        if (await this.fileExistsAsDistinctEntry(byHashAny.file.absolutePath, file.absolutePath)) continue;
        sourceBookId = byHashAny.file.bookId;
        sourceLibraryId = byHashAny.libraryId;
        break;
      }
    }

    if (sourceBookId == null || !(await this.isBookMissingOnDisk(sourceBookId))) return null;

    const moved = await this.scannerRepo.moveBookToLibrary(sourceBookId, libraryId, libraryFolderId, candidate.folderPath);
    if (!moved) return null;

    counts.updatedCount++;
    const previousLibraryId = moved.previousLibraryId ?? sourceLibraryId;
    if (previousLibraryId != null) this.cancelBooksUnavailableNotification(previousLibraryId, [sourceBookId]);
    const libraryChanged = moved.libraryChanged ?? (previousLibraryId != null && previousLibraryId !== libraryId);
    if (libraryChanged && previousLibraryId != null && previousLibraryId !== libraryId) {
      this.scanGateway.emitBookTransferred({
        fromLibraryId: previousLibraryId,
        toLibraryId: libraryId,
        bookIds: [moved.id],
      } satisfies BookTransferredEvent);
    }
    const transferred = {
      id: moved.id,
      status: moved.status,
      folderPath: moved.folderPath,
      primaryFileId: moved.primaryFileId,
    };
    bookByFolderPath.set(candidate.folderPath, transferred);
    this.logger.log(
      `[scanner.upsert_book] [end] libraryId=${libraryId} bookId=${moved.id} folder="${sanitizeLogValue(candidate.folderPath)}" action=transfer_missing_book - missing book transferred into destination library`,
    );
    return transferred;
  }

  private async processFile(
    fileStat: FileStat,
    format: string | null,
    role: FileRole,
    sortOrder: number,
    bookId: number,
    libraryFolderId: number,
    fileByPath: FileByPathMap,
    fileByIno: FileByInoMap,
    counts: ScanCounts,
    isFirstScan: boolean,
    hashFile: FileHasher,
  ): Promise<ProcessedFileResult> {
    const byPath = fileByPath.get(fileStat.absolutePath);
    if (byPath) {
      return this.resolveExistingFilePath(
        byPath,
        fileStat,
        format,
        role,
        sortOrder,
        bookId,
        libraryFolderId,
        fileByPath,
        fileByIno,
        counts,
        hashFile,
      );
    }

    await waitForStability(fileStat.absolutePath, fileStat.mtime.getTime());

    if (fileStat.ino !== 0n) {
      const byInoResult = await this.resolveByLocalIno(
        fileStat,
        format,
        role,
        sortOrder,
        bookId,
        libraryFolderId,
        fileByPath,
        fileByIno,
        counts,
        hashFile,
      );
      if (byInoResult) return byInoResult;

      if (!isFirstScan) {
        const byGlobalInoResult = await this.resolveByGlobalIno(
          fileStat,
          format,
          role,
          sortOrder,
          bookId,
          libraryFolderId,
          fileByPath,
          fileByIno,
          counts,
          hashFile,
        );
        if (byGlobalInoResult) return byGlobalInoResult;
      }
    }

    return this.resolveByHashOrCreate(
      fileStat,
      format,
      role,
      sortOrder,
      bookId,
      libraryFolderId,
      fileByPath,
      fileByIno,
      counts,
      isFirstScan,
      hashFile,
    );
  }

  private async resolveExistingFilePath(
    byPath: FileByPathEntry,
    fileStat: FileStat,
    format: string | null,
    role: FileRole,
    sortOrder: number,
    bookId: number,
    libraryFolderId: number,
    fileByPath: FileByPathMap,
    fileByIno: FileByInoMap,
    counts: ScanCounts,
    hashFile: FileHasher,
  ): Promise<ProcessedFileResult & { fileId: number }> {
    const sizeUnchanged = fileStat.sizeBytes === byPath.sizeBytes;
    const mtimeUnchanged = fileStat.mtime.getTime() === byPath.mtime?.getTime();
    const inoUnchanged = fileStat.ino === byPath.ino;
    const relPathUnchanged = fileStat.relPath === byPath.relPath;
    const reassigned = byPath.bookId !== bookId;
    const previousBookId = reassigned ? byPath.bookId : undefined;
    const sortOrderUnchanged = sortOrder === byPath.sortOrder;
    // A file stored under an older classification, such as DjVu before it was a content format,
    // is promoted even though the file itself is unchanged.
    const roleUnchanged = byPath.role == null || byPath.role === role;
    let mediaOverlayAvailable = byPath.mediaOverlayAvailable;
    let mediaOverlayCheckedAt = byPath.mediaOverlayCheckedAt;

    if (sizeUnchanged && mtimeUnchanged && inoUnchanged && relPathUnchanged && !reassigned && sortOrderUnchanged && roleUnchanged) {
      if (format?.toLowerCase() === 'epub' && byPath.mediaOverlayCheckedAt == null) {
        const mediaOverlayFields = await this.inspectMediaOverlayFields(fileStat.absolutePath, format);
        await this.scannerRepo.updateBookFile(byPath.id, mediaOverlayFields);
        const mediaOverlayChanged = byPath.mediaOverlayAvailable !== mediaOverlayFields.mediaOverlayAvailable;
        byPath.mediaOverlayAvailable = mediaOverlayFields.mediaOverlayAvailable;
        byPath.mediaOverlayCheckedAt = mediaOverlayFields.mediaOverlayCheckedAt;
        counts.updatedCount++;
        return { isNew: false, reassigned: false, changed: false, fileId: byPath.id, mediaOverlayChanged };
      }
      return { isNew: false, reassigned: false, changed: false, fileId: byPath.id };
    }

    await waitForStability(fileStat.absolutePath, fileStat.mtime.getTime());

    const mediaOverlayFields: Partial<EpubMediaOverlayColumnFields> =
      !sizeUnchanged || !mtimeUnchanged || reassigned ? await this.inspectMediaOverlayFields(fileStat.absolutePath, format) : {};
    if ('mediaOverlayCheckedAt' in mediaOverlayFields) {
      mediaOverlayAvailable = mediaOverlayFields.mediaOverlayAvailable === true;
      mediaOverlayCheckedAt = mediaOverlayFields.mediaOverlayCheckedAt ?? null;
    }

    const fileHash = !sizeUnchanged || !mtimeUnchanged ? await hashFile(fileStat.absolutePath) : byPath.fileHash;
    // Copies and restores move the timestamp without touching a byte, and reading such a file again
    // would replace the uploaded cover and hand edits with what it has always said.
    const contentUnchanged = sizeUnchanged && (mtimeUnchanged || fileHash === byPath.fileHash);
    if (!sizeUnchanged || !mtimeUnchanged || !inoUnchanged || !relPathUnchanged || reassigned || !roleUnchanged) {
      await this.scannerRepo.updateBookFile(byPath.id, {
        fileHash,
        ...(reassigned && { bookId }),
        libraryFolderId,
        relPath: fileStat.relPath,
        ino: fileStat.ino,
        sizeBytes: fileStat.sizeBytes,
        mtime: fileStat.mtime,
        format,
        role,
        sortOrder,
        ...mediaOverlayFields,
      });
      counts.updatedCount++;
    } else {
      await this.scannerRepo.updateBookFile(byPath.id, { sortOrder });
    }
    if (byPath.ino !== fileStat.ino) {
      const previousIno = fileByIno.get(byPath.ino);
      if (previousIno?.id === byPath.id) {
        fileByIno.delete(byPath.ino);
      }
    }
    fileByPath.set(fileStat.absolutePath, {
      id: byPath.id,
      bookId,
      relPath: fileStat.relPath,
      ino: fileStat.ino,
      sizeBytes: fileStat.sizeBytes,
      mtime: fileStat.mtime,
      fileHash,
      sortOrder,
      mediaOverlayAvailable,
      mediaOverlayCheckedAt,
      role,
    });
    if (fileStat.ino !== 0n) {
      fileByIno.set(fileStat.ino, {
        id: byPath.id,
        bookId,
        absolutePath: fileStat.absolutePath,
        sizeBytes: fileStat.sizeBytes,
        mtime: fileStat.mtime,
      });
    }
    return {
      isNew: false,
      reassigned,
      changed: !contentUnchanged || !roleUnchanged,
      pathChanged: !relPathUnchanged,
      fileId: byPath.id,
      previousBookId,
    };
  }

  private async resolveByLocalIno(
    fileStat: FileStat,
    format: string | null,
    role: FileRole,
    sortOrder: number,
    bookId: number,
    libraryFolderId: number,
    fileByPath: FileByPathMap,
    fileByIno: FileByInoMap,
    counts: ScanCounts,
    hashFile: FileHasher,
  ): Promise<(ProcessedFileResult & { fileId: number }) | null> {
    const byIno = fileByIno.get(fileStat.ino);
    if (!byIno) return null;

    const oldAbsolutePath = byIno.absolutePath;
    if (await this.pathExistsAsDistinctEntry(oldAbsolutePath, fileStat.absolutePath)) return null;
    // Inside one book the inode is taken on its own, so a file edited as it was renamed keeps its record.
    const recorded = { ...byIno, fileHash: fileByPath.get(oldAbsolutePath)?.fileHash ?? null };
    const contentUnchanged = await isRecordedFile(recorded, fileStat, hashFile);
    if (byIno.bookId !== bookId && !contentUnchanged) return null;
    const mediaOverlayFields = await this.inspectMediaOverlayFields(fileStat.absolutePath, format);
    await this.scannerRepo.updateBookFile(byIno.id, {
      bookId,
      libraryFolderId,
      absolutePath: fileStat.absolutePath,
      relPath: fileStat.relPath,
      sizeBytes: fileStat.sizeBytes,
      mtime: fileStat.mtime,
      format,
      role,
      sortOrder,
      ...mediaOverlayFields,
    });
    counts.updatedCount++;
    const oldPathEntry = fileByPath.get(oldAbsolutePath);
    if (oldPathEntry?.id === byIno.id) {
      fileByPath.delete(oldAbsolutePath);
    }
    fileByPath.set(fileStat.absolutePath, {
      id: byIno.id,
      bookId,
      relPath: fileStat.relPath,
      ino: fileStat.ino,
      sizeBytes: fileStat.sizeBytes,
      mtime: fileStat.mtime,
      fileHash: oldPathEntry?.fileHash ?? null,
      sortOrder,
      mediaOverlayAvailable: mediaOverlayFields.mediaOverlayAvailable,
      mediaOverlayCheckedAt: mediaOverlayFields.mediaOverlayCheckedAt,
    });
    fileByIno.set(fileStat.ino, { id: byIno.id, bookId, absolutePath: fileStat.absolutePath, sizeBytes: fileStat.sizeBytes, mtime: fileStat.mtime });
    return {
      isNew: false,
      reassigned: byIno.bookId !== bookId,
      changed: !contentUnchanged,
      pathChanged: oldPathEntry?.relPath !== fileStat.relPath,
      previousRelPath: oldPathEntry?.relPath,
      fileId: byIno.id,
      previousBookId: byIno.bookId !== bookId ? byIno.bookId : undefined,
    };
  }

  private async resolveByGlobalIno(
    fileStat: FileStat,
    format: string | null,
    role: FileRole,
    sortOrder: number,
    bookId: number,
    libraryFolderId: number,
    fileByPath: FileByPathMap,
    fileByIno: FileByInoMap,
    counts: ScanCounts,
    hashFile: FileHasher,
  ): Promise<(ProcessedFileResult & { fileId: number }) | null> {
    let globalByIno = await this.scannerRepo.findBookFileWithContextByIno(fileStat.ino);
    if (
      !globalByIno ||
      globalByIno.file.absolutePath === fileStat.absolutePath ||
      (globalByIno.file.bookId !== bookId && globalByIno.bookStatus !== 'missing')
    ) {
      globalByIno = await this.scannerRepo.findMissingBookFileWithContextByIno(fileStat.ino);
    }

    if (
      !globalByIno ||
      globalByIno.file.absolutePath === fileStat.absolutePath ||
      !(globalByIno.file.bookId === bookId || globalByIno.bookStatus === 'missing')
    ) {
      return null;
    }
    if (await this.pathExistsAsDistinctEntry(globalByIno.file.absolutePath, fileStat.absolutePath)) return null;
    const contentUnchanged = await isRecordedFile(globalByIno.file, fileStat, hashFile);
    if (globalByIno.file.bookId !== bookId && !contentUnchanged) return null;

    const oldAbsolutePath = globalByIno.file.absolutePath;
    const mediaOverlayFields = await this.inspectMediaOverlayFields(fileStat.absolutePath, format);
    await this.scannerRepo.updateBookFile(globalByIno.file.id, {
      bookId,
      libraryFolderId,
      absolutePath: fileStat.absolutePath,
      relPath: fileStat.relPath,
      ino: fileStat.ino,
      sizeBytes: fileStat.sizeBytes,
      mtime: fileStat.mtime,
      format,
      role,
      sortOrder,
      ...mediaOverlayFields,
    });
    counts.updatedCount++;
    const oldPathEntry = fileByPath.get(oldAbsolutePath);
    if (oldPathEntry?.id === globalByIno.file.id) {
      fileByPath.delete(oldAbsolutePath);
    }
    const oldInoEntry = fileByIno.get(globalByIno.file.ino);
    if (oldInoEntry?.id === globalByIno.file.id) {
      fileByIno.delete(globalByIno.file.ino);
    }
    fileByPath.set(fileStat.absolutePath, {
      id: globalByIno.file.id,
      bookId,
      relPath: fileStat.relPath,
      ino: fileStat.ino,
      sizeBytes: fileStat.sizeBytes,
      mtime: fileStat.mtime,
      fileHash: globalByIno.file.fileHash,
      sortOrder,
      mediaOverlayAvailable: mediaOverlayFields.mediaOverlayAvailable,
      mediaOverlayCheckedAt: mediaOverlayFields.mediaOverlayCheckedAt,
    });
    fileByIno.set(fileStat.ino, {
      id: globalByIno.file.id,
      bookId,
      absolutePath: fileStat.absolutePath,
      sizeBytes: fileStat.sizeBytes,
      mtime: fileStat.mtime,
    });
    return {
      isNew: false,
      reassigned: globalByIno.file.bookId !== bookId,
      changed: !contentUnchanged,
      pathChanged: globalByIno.file.relPath !== fileStat.relPath,
      previousRelPath: globalByIno.file.relPath,
      fileId: globalByIno.file.id,
      previousBookId: globalByIno.file.bookId !== bookId ? globalByIno.file.bookId : undefined,
    };
  }

  private async resolveByHashOrCreate(
    fileStat: FileStat,
    format: string | null,
    role: FileRole,
    sortOrder: number,
    bookId: number,
    libraryFolderId: number,
    fileByPath: FileByPathMap,
    fileByIno: FileByInoMap,
    counts: ScanCounts,
    isFirstScan: boolean,
    hashFile: FileHasher,
  ): Promise<ProcessedFileResult> {
    let fileHash: string;
    try {
      fileHash = await hashFile(fileStat.absolutePath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'EACCES') {
        this.logger.debug(
          `[scanner.process_file] [end] bookId=${bookId} path="${sanitizeLogValue(fileStat.absolutePath)}" action=skip_inaccessible - file no longer accessible`,
        );
        return { isNew: false, reassigned: false, changed: false, fileId: null };
      }
      throw err;
    }

    if (!isFirstScan) {
      const byHash = await this.scannerRepo.findBookFileByHash(fileHash, libraryFolderId);
      if (byHash && byHash.sizeBytes === fileStat.sizeBytes && !(await this.pathExistsAsDistinctEntry(byHash.absolutePath, fileStat.absolutePath))) {
        const oldAbsolutePath = byHash.absolutePath;
        const mediaOverlayFields = await this.inspectMediaOverlayFields(fileStat.absolutePath, format);
        await this.scannerRepo.updateBookFile(byHash.id, {
          bookId,
          libraryFolderId,
          absolutePath: fileStat.absolutePath,
          relPath: fileStat.relPath,
          ino: fileStat.ino,
          sizeBytes: fileStat.sizeBytes,
          mtime: fileStat.mtime,
          format,
          role,
          sortOrder,
          ...mediaOverlayFields,
        });
        counts.updatedCount++;
        const oldPathEntry = fileByPath.get(oldAbsolutePath);
        if (oldPathEntry?.id === byHash.id) {
          fileByPath.delete(oldAbsolutePath);
        }
        const oldInoEntry = fileByIno.get(byHash.ino);
        if (oldInoEntry?.id === byHash.id) {
          fileByIno.delete(byHash.ino);
        }
        fileByPath.set(fileStat.absolutePath, {
          id: byHash.id,
          bookId,
          relPath: fileStat.relPath,
          ino: fileStat.ino,
          sizeBytes: fileStat.sizeBytes,
          mtime: fileStat.mtime,
          fileHash: byHash.fileHash,
          sortOrder,
          mediaOverlayAvailable: mediaOverlayFields.mediaOverlayAvailable,
          mediaOverlayCheckedAt: mediaOverlayFields.mediaOverlayCheckedAt,
        });
        if (fileStat.ino !== 0n) {
          fileByIno.set(fileStat.ino, {
            id: byHash.id,
            bookId,
            absolutePath: fileStat.absolutePath,
            sizeBytes: fileStat.sizeBytes,
            mtime: fileStat.mtime,
          });
        }
        return {
          isNew: false,
          reassigned: byHash.bookId !== bookId,
          changed: false,
          pathChanged: byHash.relPath !== fileStat.relPath,
          previousRelPath: byHash.relPath,
          fileId: byHash.id,
          previousBookId: byHash.bookId !== bookId ? byHash.bookId : undefined,
        };
      }

      let globalByHash = await this.scannerRepo.findBookFileWithContextByHash(fileHash);
      if (
        !globalByHash ||
        globalByHash.file.absolutePath === fileStat.absolutePath ||
        (globalByHash.file.bookId !== bookId && globalByHash.bookStatus !== 'missing')
      ) {
        globalByHash = await this.scannerRepo.findMissingBookFileWithContextByHash(fileHash);
      }

      if (
        globalByHash &&
        globalByHash.file.absolutePath !== fileStat.absolutePath &&
        globalByHash.file.sizeBytes === fileStat.sizeBytes &&
        (globalByHash.file.bookId === bookId || globalByHash.bookStatus === 'missing') &&
        !(await this.pathExistsAsDistinctEntry(globalByHash.file.absolutePath, fileStat.absolutePath))
      ) {
        const oldAbsolutePath = globalByHash.file.absolutePath;
        const mediaOverlayFields = await this.inspectMediaOverlayFields(fileStat.absolutePath, format);
        await this.scannerRepo.updateBookFile(globalByHash.file.id, {
          bookId,
          libraryFolderId,
          absolutePath: fileStat.absolutePath,
          relPath: fileStat.relPath,
          ino: fileStat.ino,
          sizeBytes: fileStat.sizeBytes,
          mtime: fileStat.mtime,
          fileHash,
          format,
          role,
          sortOrder,
          ...mediaOverlayFields,
        });
        counts.updatedCount++;
        const oldPathEntry = fileByPath.get(oldAbsolutePath);
        if (oldPathEntry?.id === globalByHash.file.id) {
          fileByPath.delete(oldAbsolutePath);
        }
        const oldInoEntry = fileByIno.get(globalByHash.file.ino);
        if (oldInoEntry?.id === globalByHash.file.id) {
          fileByIno.delete(globalByHash.file.ino);
        }
        fileByPath.set(fileStat.absolutePath, {
          id: globalByHash.file.id,
          bookId,
          relPath: fileStat.relPath,
          ino: fileStat.ino,
          sizeBytes: fileStat.sizeBytes,
          mtime: fileStat.mtime,
          fileHash,
          sortOrder,
          mediaOverlayAvailable: mediaOverlayFields.mediaOverlayAvailable,
          mediaOverlayCheckedAt: mediaOverlayFields.mediaOverlayCheckedAt,
        });
        if (fileStat.ino !== 0n) {
          fileByIno.set(fileStat.ino, {
            id: globalByHash.file.id,
            bookId,
            absolutePath: fileStat.absolutePath,
            sizeBytes: fileStat.sizeBytes,
            mtime: fileStat.mtime,
          });
        }
        return {
          isNew: false,
          reassigned: globalByHash.file.bookId !== bookId,
          changed: false,
          pathChanged: globalByHash.file.relPath !== fileStat.relPath,
          previousRelPath: globalByHash.file.relPath,
          fileId: globalByHash.file.id,
          previousBookId: globalByHash.file.bookId !== bookId ? globalByHash.file.bookId : undefined,
        };
      }
    }

    const mediaOverlayFields = await this.inspectMediaOverlayFields(fileStat.absolutePath, format);
    const fileData = {
      bookId,
      libraryFolderId,
      absolutePath: fileStat.absolutePath,
      relPath: fileStat.relPath,
      ino: fileStat.ino,
      sizeBytes: fileStat.sizeBytes,
      mtime: fileStat.mtime,
      fileHash,
      format,
      role,
      sortOrder,
      ...mediaOverlayFields,
    };
    let created: Awaited<ReturnType<ScannerRepository['createBookFile']>>;
    try {
      created = await this.scannerRepo.createBookFile(fileData);
    } catch (err) {
      const concurrent = await this.scannerRepo.findBookFileByAbsolutePath(fileStat.absolutePath);
      if (!concurrent) throw err;
      return this.resolveExistingFilePath(
        {
          id: concurrent.file.id,
          bookId: concurrent.file.bookId,
          relPath: concurrent.file.relPath,
          ino: concurrent.file.ino,
          sizeBytes: concurrent.file.sizeBytes,
          mtime: concurrent.file.mtime,
          fileHash: concurrent.file.fileHash,
          sortOrder: concurrent.file.sortOrder,
          mediaOverlayAvailable: concurrent.file.mediaOverlayAvailable,
          mediaOverlayCheckedAt: concurrent.file.mediaOverlayCheckedAt ?? null,
        },
        fileStat,
        format,
        role,
        sortOrder,
        bookId,
        libraryFolderId,
        fileByPath,
        fileByIno,
        counts,
        hashFile,
      );
    }
    counts.addedCount++;
    fileByPath.set(fileStat.absolutePath, {
      id: created.id,
      bookId,
      relPath: fileStat.relPath,
      ino: fileStat.ino,
      sizeBytes: fileStat.sizeBytes,
      mtime: fileStat.mtime,
      fileHash,
      sortOrder,
      mediaOverlayAvailable: mediaOverlayFields.mediaOverlayAvailable,
      mediaOverlayCheckedAt: mediaOverlayFields.mediaOverlayCheckedAt,
    });
    if (fileStat.ino !== 0n) {
      fileByIno.set(fileStat.ino, {
        id: created.id,
        bookId,
        absolutePath: fileStat.absolutePath,
        sizeBytes: fileStat.sizeBytes,
        mtime: fileStat.mtime,
      });
    }
    return { isNew: true, reassigned: false, changed: true, fileId: created.id };
  }

  private async pruneMissingBookFiles(
    bookId: number,
    retainedFileIds: Set<number>,
    fileIdsByBookId: Map<number, Set<number>>,
    fileByPath: FileByPathMap,
    fileByIno: FileByInoMap,
    counts: { added: number; updated: number },
  ): Promise<boolean> {
    // Use in-memory index instead of DB query per book
    const knownFileIds = fileIdsByBookId.get(bookId);
    if (!knownFileIds) return false;

    const missingIds: number[] = [];
    for (const fileId of knownFileIds) {
      if (!retainedFileIds.has(fileId)) {
        missingIds.push(fileId);
      }
    }
    if (missingIds.length === 0) return false;

    for (const fileId of missingIds) {
      await this.scannerRepo.deleteBookFile(fileId);
      counts.updated += 1;

      const byPath = fileByPath.first('id', fileId);
      if (byPath) fileByPath.delete(byPath[0]);
      const byIno = fileByIno.first('id', fileId);
      if (byIno) fileByIno.delete(byIno[0]);
    }
    return true;
  }

  /** Pushes the scan to the library page and tells the Jobs area; `progressOnly` when the scan only moved along. */
  private emitFromStore(
    libraryId: number,
    jobId: number,
    status: 'running' | 'completed' | 'failed',
    { errorMessage, progressOnly = false }: { errorMessage?: string; progressOnly?: boolean } = {},
  ): void {
    const entry = this.scanJobStore.get(libraryId);
    const event: ScanProgressEvent = {
      jobId,
      libraryId,
      status,
      processed: entry?.processed ?? 0,
      total: entry?.total ?? 0,
      added: entry?.added ?? 0,
      updated: entry?.updated ?? 0,
      missing: entry?.missing ?? 0,
      errorMessage,
    };
    this.scanGateway.emitProgress(event);
    this.jobChanges.notify({ type: 'library-scan', ownerId: null, state: !progressOnly });
  }
}
