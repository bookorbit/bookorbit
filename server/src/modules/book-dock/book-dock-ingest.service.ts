import { PathService } from '../path/path.service';
import { BadRequestException, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { basename, dirname, extname, join, relative, sep } from 'path';
import { mkdir, realpath, stat } from 'fs/promises';
import { Readable } from 'stream';

import { isAudioFormat, MetadataProviderKey, resolveBookDockSearchTitle, type BookDockMetadata } from '@bookorbit/types';
import type { BookDockFileRow, NewBookDockFileRow } from '../../db/schema';
import { resolveSearchMediaKind } from '../../common/utils/book-media.utils';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { canonicalIsbn13, normalizeMetadataIsbn } from '../../common/text-match/isbn-normalize';
import { foldTextForComparison, normalizeTitleText } from '../../common/text-match/title-match';
import { waitForDirectoryStability } from '../../common/utils/fs-stability.utils';
import { SUPPORTED_BOOK_FORMATS, UploadValidatorService } from '../upload/upload-validator.service';
import { UploadStorageService } from '../upload/upload-storage.service';
import { AppSettingsService } from '../app-settings/app-settings.service';
import { MetadataFetchPipeline } from '../metadata-fetch/metadata-fetch-pipeline';
import { isExternalProviderIdKey } from '../metadata-fetch/provider-ids/provider-id.store';
import { inspectEpubMediaOverlayFields } from '../reader/epub/epub-media-overlay-capability';
import { interpretRelease } from '../scanner/lib/release-plan';
import { buildSingleBookCandidate } from '../scanner/lib/walk';
import { BookDockRepository } from './book-dock.repository';
import { BookDockMetadataService } from './book-dock-metadata.service';
import { BookDockEventsService, BOOK_DOCK_FILE_INGESTED } from './book-dock-events.service';
import { BookDockGateway } from './book-dock.gateway';
import { isIgnoredDockPath } from './book-dock-ignored-entries';
import { normalizeBookDockMetadata, normalizeBookDockMetadataSources } from './book-dock-metadata.utils';
import { BookDockProcessingStateService } from './book-dock-processing-state.service';
import { keepsStoppingServer } from './book-dock-unfinished-reads';
import { BookDockWorkQueue, type BookDockWorkPriority } from './book-dock-work-queue';
import { LibraryDockRegistry } from './library-dock-registry.service';
import { BookDockKeptFilesService } from './book-dock-kept-files.service';
import { findLibrariesDir } from './library-dock-fs';
import { LIBRARIES_DIR } from './library-dock-paths';

const METADATA_QUEUE_CONCURRENCY = 1;
const METADATA_QUEUE_DRAIN_DELAY_MS = 250;
const METADATA_QUEUE_INTER_BOOK_DELAY_MIN_MS = 500;
const METADATA_QUEUE_INTER_BOOK_DELAY_MAX_MS = 1_000;
const REQUEUE_BATCH_SIZE = 500;
const PROCESSABLE_METADATA_STATUSES = new Set(['pending', 'extracting', 'fetching']);

/** A file found in a library's dock: it starts out headed for that library and folder. */
export interface BookDockArrival {
  dockId: number;
  libraryId: number;
  /** Null when the dock's folder was removed from the library; the file then waits for one. */
  folderId: number | null;
}

/** A library dock an upload goes into, already checked against the uploader and the file (D26). */
export interface BookDockUploadDock extends BookDockArrival {
  folderName: string;
}

type ArrivalColumns = (fileName: string) => Pick<NewBookDockFileRow, 'dockId' | 'targetLibraryId' | 'targetFolderId' | 'holdReason' | 'holdDetail'>;

@Injectable()
export class BookDockIngestService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(BookDockIngestService.name);
  private bookDockPath: string;
  /** Outside the dock, so the folder people drop books into only ever holds their own files. */
  private readonly coversPath: string;
  private readonly metadataQueue: BookDockWorkQueue;
  private readonly forcedAutoFetchFileIds = new Set<number>();
  /**
   * Claimed rows already reported as still being copied in. The watcher treats every write as a
   * fresh sighting, so a slow copy reaches the metadata job again and again; it is logged once.
   */
  private readonly reportedUnplacedFileIds = new Set<number>();

  constructor(
    private readonly paths: PathService,
    private readonly config: ConfigService,
    private readonly repo: BookDockRepository,
    private readonly validator: UploadValidatorService,
    private readonly storage: UploadStorageService,
    private readonly metadataService: BookDockMetadataService,
    private readonly events: BookDockEventsService,
    private readonly appSettings: AppSettingsService,
    private readonly metadataFetchPipeline: MetadataFetchPipeline,
    private readonly processingState: BookDockProcessingStateService,
    private readonly gateway: BookDockGateway,
    private readonly dockRegistry: LibraryDockRegistry,
    private readonly keptFiles: BookDockKeptFilesService,
  ) {
    const appDataPath = this.config.get<string>('storage.appDataPath') ?? '/data';
    this.bookDockPath = this.config.get<string>('storage.bookDockPath') ?? join(appDataPath, 'book-dock');
    this.coversPath = join(appDataPath, 'book-dock-covers');
    this.metadataQueue = new BookDockWorkQueue(
      METADATA_QUEUE_CONCURRENCY,
      (fileId) => this.processMetadataJob(fileId),
      (fileId, error) => this.logMetadataQueueFailure(fileId, error),
      {
        pendingOrder: 'priority-desc',
        drainDelayMs: METADATA_QUEUE_DRAIN_DELAY_MS,
        interJobDelayMs: { minMs: METADATA_QUEUE_INTER_BOOK_DELAY_MIN_MS, maxMs: METADATA_QUEUE_INTER_BOOK_DELAY_MAX_MS },
      },
    );
  }

  async onApplicationBootstrap(): Promise<void> {
    await mkdir(this.bookDockPath, { recursive: true });
    this.bookDockPath = await realpath(this.bookDockPath);
    if (await this.processingState.isPaused()) {
      this.metadataQueue.pause();
    }
  }

  onModuleDestroy(): void {
    this.metadataQueue.stop();
  }

  /** Without `dock` the upload lands in Unsorted, the Book Dock root. */
  async ingestUpload(rawFilename: string, fileStream: Readable, uploadedBy?: number, dock?: BookDockUploadDock): Promise<number> {
    const filename = this.validator.sanitizeFilename(rawFilename);
    const ext = extname(filename).toLowerCase().slice(1);

    if (!SUPPORTED_BOOK_FORMATS.has(ext)) {
      throw new BadRequestException(`Unsupported file type .${ext}. Allowed types: ${[...SUPPORTED_BOOK_FORMATS].join(', ')}`);
    }

    const { tempPath, sizeBytes } = await this.storage.streamToTemp(fileStream);
    using writes = new DisposableStack();
    let destPath: string | null = null;

    try {
      const directory = dock ? await this.uploadDockDirectory(dock.folderName) : this.bookDockPath;
      const target = await this.resolveUniquePath(join(directory, filename));
      writes.use(await this.paths.beginFileWrites([target]));
      destPath = target;

      await this.storage.moveToPath(tempPath, destPath);

      const arrival = await this.arrivalColumns(dock);
      const row = await this.repo.create({
        fileName: basename(destPath),
        absolutePath: destPath,
        fileSize: sizeBytes,
        format: ext,
        status: 'pending',
        uploadedBy: uploadedBy ?? null,
        ...arrival(filename),
      });

      this.extractMetadataAsync(row.id, ext, metadataQueuePriority(row));

      return row.id;
    } catch (err) {
      await Promise.allSettled([this.storage.cleanup(tempPath), destPath ? this.storage.cleanup(destPath) : Promise.resolve()]);
      throw err;
    }
  }

  async retryFetch(fileId: number): Promise<void> {
    const row = await this.repo.findById(fileId);
    if (!row || row.status !== 'error' || !row.format) return;
    await this.repo.update(fileId, { status: 'pending', errorMessage: null, unfinishedReads: 0 });
    this.extractMetadataAsync(fileId, row.format, metadataQueuePriority(row));
  }

  async refetchMetadata(fileId: number): Promise<boolean> {
    const row = await this.repo.findById(fileId);
    if (!row || (row.status !== 'ready' && row.status !== 'error')) return false;

    const format = resolveSupportedFormat(row);
    if (!format) return false;

    this.forcedAutoFetchFileIds.add(fileId);
    const updated = await this.repo.update(fileId, { status: 'pending', errorMessage: null, unfinishedReads: 0 });
    if (!updated) {
      this.forcedAutoFetchFileIds.delete(fileId);
      return false;
    }

    const queued = this.extractMetadataAsync(fileId, format, metadataQueuePriority(row));
    if (!queued) {
      this.forcedAutoFetchFileIds.delete(fileId);
      await this.repo.update(fileId, { status: row.status, errorMessage: row.errorMessage, unfinishedReads: row.unfinishedReads });
    }
    return queued;
  }

  async ingestFromWatchedFolder(absolutePath: string, arrival?: BookDockArrival): Promise<number | null> {
    if (isIgnoredDockPath(this.bookDockPath, absolutePath)) return null;
    const existing = await this.repo.findByAbsolutePath(absolutePath);
    if (existing) {
      this.requeueExistingIfProcessable(existing);
      return null;
    }

    const ext = extname(absolutePath).toLowerCase().slice(1);
    if (!SUPPORTED_BOOK_FORMATS.has(ext)) return null;

    let fileSize: number;
    try {
      const s = await stat(absolutePath);
      fileSize = s.size;
    } catch {
      return null;
    }
    // Filed or discarded from a keep-original dock and still seeding: not a new arrival (D36).
    if ((await this.keptFiles.unchangedKept([absolutePath])).has(absolutePath)) return null;

    const arrivalColumns = await this.arrivalColumns(arrival);
    const row = await this.repo.create({
      fileName: basename(absolutePath),
      absolutePath,
      fileSize,
      format: ext,
      status: 'pending',
      ...arrivalColumns(basename(absolutePath)),
    });

    this.extractMetadataAsync(row.id, ext, metadataQueuePriority(row));

    return row.id;
  }

  /**
   * The owner of a claimed row saying its files are now in place. Unlike a watcher sighting, this
   * is never dropped because the row is already being processed: that run may have found the copy
   * unfinished and left the row for exactly this call.
   */
  async queuePlacedFile(absolutePath: string): Promise<void> {
    const row = await this.repo.findByAbsolutePath(absolutePath);
    if (!row) {
      await this.ingestFromWatchedFolder(absolutePath);
      return;
    }
    this.requeueExistingIfProcessable(row, true);
  }

  /**
   * Group a settled book folder, retaining the child directories absorbed by disc/stem folding.
   * `settled` is false when the folder was still being written after a minute; nothing is created
   * then, because grouping it would make a book of the tracks that happen to have arrived so far.
   */
  async ingestUnitDirectory(
    unitDirectory: string,
    arrival?: BookDockArrival,
  ): Promise<{ created: number; consumedDirectories: Set<string>; settled: boolean }> {
    const startedAt = Date.now();
    const result = { created: 0, consumedDirectories: new Set<string>(), settled: true };
    if (await this.processingState.isPaused()) return result;
    if ((await this.repo.findByUnitDirectory(unitDirectory))?.autoFinalizeSuppressed) return result;
    let candidate = await buildSingleBookCandidate(unitDirectory, unitDirectory, [], (message) =>
      this.logger.debug(`[book_dock.ingest_unit] ${sanitizeLogValue(message)}`),
    );
    if (!candidate) return result;

    if (!(await waitForDirectoryStability(unitDirectory))) return { ...result, settled: false };
    if (await this.processingState.isPaused()) return result;
    const directoryOwner = await this.repo.findByUnitDirectory(unitDirectory);
    if (directoryOwner?.autoFinalizeSuppressed) return result;
    candidate = await buildSingleBookCandidate(unitDirectory, unitDirectory);
    if (!candidate) return result;

    for (const file of candidate.files) {
      const directory = dirname(file.absolutePath);
      if (directory !== unitDirectory) result.consumedDirectories.add(directory);
    }
    const byPath = new Map(candidate.files.map((file) => [file.absolutePath, file]));
    const plan = interpretRelease(
      candidate.files.map((file) => ({ path: relative(unitDirectory, file.absolutePath).split(sep).join('/'), sizeBytes: file.sizeBytes })),
      { rootName: basename(unitDirectory) },
    );

    if (plan.truncated) {
      this.logger.warn(
        `[book_dock.ingest_unit] [fail] path="${sanitizeLogValue(unitDirectory)}" files=${candidate.files.length} durationMs=${Date.now() - startedAt} errorClass=ReleaseLimit error="folder exceeds release file limit" - no partial units imported`,
      );
      return result;
    }
    const claimedPaths = await this.repo.findClaimedPaths([...byPath.keys()]);
    // Files left behind by a keep-original dock count as claimed, so the book they made is not
    // found again; one that changed since is forgotten and arrives again.
    for (const path of await this.keptFiles.unchangedKept([...byPath.keys()])) claimedPaths.add(path);
    const arrivalColumns = await this.arrivalColumns(arrival);
    for (const unit of plan.units) {
      if (await this.processingState.isPaused()) break;
      // A parent candidate may already include these tracks via disc or stem folding. Do not
      // rediscover them as separate books when recursion reaches the child directory.
      if (unit.files.some((file) => file.role === 'content' && claimedPaths.has(join(unitDirectory, file.path)))) continue;
      const primaryPath = join(unitDirectory, unit.primaryPath);

      const primary = byPath.get(primaryPath);
      if (!primary?.format || !SUPPORTED_BOOK_FORMATS.has(primary.format)) continue;

      // A shared folder cannot have another exclusive owner. Membership remains recorded even
      // without a directory claim, so placement and discard still handle the complete book.
      const owned = plan.units.length === 1 && !directoryOwner;

      const row = await this.repo.createUnit(
        {
          fileName: basename(primaryPath),
          absolutePath: primaryPath,
          fileSize: primary.sizeBytes,
          format: primary.format,
          unitDirectory: owned ? unitDirectory : null,
          status: 'pending',
          ...arrivalColumns(basename(primaryPath)),
        },
        unit.files
          .filter((file) => !claimedPaths.has(join(unitDirectory, file.path)))
          .map((file) => {
            const stat = byPath.get(join(unitDirectory, file.path));
            return {
              absolutePath: join(unitDirectory, file.path),
              fileName: basename(file.path),
              fileSize: stat?.sizeBytes ?? file.sizeBytes,
              format: file.format,
              role: file.role,
              sortOrder: file.sortOrder,
            };
          }),
      );

      this.extractMetadataAsync(row.id, primary.format, metadataQueuePriority(row));
      for (const file of unit.files) claimedPaths.add(join(unitDirectory, file.path));
      result.created++;
    }

    if (result.created > 0) {
      this.logger.log(
        `[book_dock.ingest_unit] [end] path="${sanitizeLogValue(unitDirectory)}" units=${result.created} files=${candidate.files.length} durationMs=${Date.now() - startedAt} - folder ingested as units`,
      );
    }
    return result;
  }

  /**
   * The columns a file arriving in a library's dock starts with: that library and folder as its
   * destination, and the reason it waits when it cannot be filed there as it stands. A library
   * deleted since the dock was read leaves the file in Unsorted.
   */
  private async arrivalColumns(arrival: BookDockArrival | undefined): Promise<ArrivalColumns> {
    if (!arrival) return () => ({});
    const library = await this.repo.findLibraryFormats(arrival.libraryId);
    if (!library) return () => ({});
    const destination = { dockId: arrival.dockId, targetLibraryId: arrival.libraryId, targetFolderId: arrival.folderId };
    const detail = { libraryId: arrival.libraryId, libraryName: library.name };
    return (fileName) => {
      if (!this.validator.isAllowedByLibrary(fileName, library.allowedFormats)) {
        return { ...destination, holdReason: 'not_allowed_in_library', holdDetail: detail };
      }
      if (arrival.folderId === null) return { ...destination, holdReason: 'no_folder', holdDetail: detail };
      return destination;
    };
  }

  private extractMetadataAsync(fileId: number, format: string, priority?: BookDockWorkPriority): boolean {
    if (!isSupportedFormat(format)) return false;
    if (this.processingState.getCachedPaused()) this.metadataQueue.pause();
    return this.metadataQueue.enqueue(fileId, priority);
  }

  pauseProcessing(): void {
    this.metadataQueue.pause();
  }

  async resumeProcessing(): Promise<void> {
    if (await this.processingState.isPaused()) return;
    this.metadataQueue.resume();
  }

  async requeueProcessableFiles(): Promise<number> {
    if (await this.processingState.isPaused()) return 0;

    let queued = 0;
    let afterId: number | undefined;
    while (!(await this.processingState.isPaused())) {
      const rows = await this.repo.findSelectionBatch({
        limit: REQUEUE_BATCH_SIZE,
        afterId,
        status: 'pending',
        userId: 0,
        canManageAll: true,
      });
      if (rows.length === 0) break;

      for (const row of rows) {
        if (this.requeueExistingIfProcessable(row)) queued++;
      }
      afterId = rows[rows.length - 1]?.id;
    }

    return queued;
  }

  private requeueExistingIfProcessable(row: BookDockFileRow, rerunIfRunning = false): boolean {
    if (!PROCESSABLE_METADATA_STATUSES.has(row.status)) return false;
    const format = resolveSupportedFormat(row);
    if (!format) return false;
    if (this.processingState.getCachedPaused()) this.metadataQueue.pause();
    return this.metadataQueue.enqueue(row.id, metadataQueuePriority(row), { rerunIfRunning });
  }

  /**
   * Whether every file of a claimed row has all of its bytes on disk. The import that claims a row
   * records each file's size from its source before it starts copying, so a shorter or missing file
   * is one still being copied in: by a slow mount, a source that stalled, or an import a restart
   * cut off. Reading it then would verify and file part of a book (#2391).
   */
  private async findUnplacedFile(row: BookDockFileRow): Promise<{ path: string; expectedBytes: number; placedBytes: number | null } | null> {
    const unitFiles = await this.repo.findUnitFiles(row.id);
    const files = unitFiles.length > 0 ? unitFiles : [row];
    for (const file of files) {
      if (!file.fileSize) continue;
      const placedBytes = await stat(file.absolutePath).then(
        (info) => info.size,
        () => null,
      );
      if (placedBytes === null || placedBytes < file.fileSize) return { path: file.absolutePath, expectedBytes: file.fileSize, placedBytes };
    }
    return null;
  }

  private async processMetadataJob(fileId: number): Promise<void> {
    if (await this.processingState.isPaused()) {
      this.metadataQueue.pause();
      return;
    }

    const forceAutoFetch = this.forcedAutoFetchFileIds.has(fileId);
    try {
      const row = await this.repo.findById(fileId);
      if (!row || !PROCESSABLE_METADATA_STATUSES.has(row.status)) return;

      const format = resolveSupportedFormat(row);
      if (!format) return;

      // A row another module claimed before placing its files is left for that module to queue
      // once they are complete. The watcher sees the first bytes land and gives up waiting after a
      // minute, or after ten quiet seconds of a stalled source, long before a slow copy finishes.
      if (row.autoFinalizeSuppressed) {
        const unplaced = await this.findUnplacedFile(row);
        if (unplaced) {
          if (!this.reportedUnplacedFileIds.has(fileId)) {
            this.reportedUnplacedFileIds.add(fileId);
            this.logger.log(
              `[book_dock.metadata_queue] [end] fileId=${fileId} path="${sanitizeLogValue(unplaced.path)}" placedBytes=${unplaced.placedBytes ?? 'missing'} expectedBytes=${unplaced.expectedBytes} - still being copied in, left for its import to queue`,
            );
          }
          return;
        }
        this.reportedUnplacedFileIds.delete(fileId);
      }

      if (keepsStoppingServer(row)) {
        await this.setAside(row);
      } else {
        // What it waited on is worked out again once its metadata is in.
        await this.repo.update(fileId, { status: 'extracting', holdReason: null, unfinishedReads: row.unfinishedReads + 1 });
        this.emitChange();
        await this.metadataService.extractAndSave(fileId, row.absolutePath, format, this.coversPath);
        await this.autoFetchMetadataAsync(fileId, forceAutoFetch);
      }
      this.emitChange();
      this.events.emit(BOOK_DOCK_FILE_INGESTED, fileId);
    } finally {
      this.forcedAutoFetchFileIds.delete(fileId);
    }
  }

  /** Fails a file the server never survived reading, so the files behind it and the server itself can carry on. */
  private async setAside(row: BookDockFileRow): Promise<void> {
    this.logger.warn(
      `[book_dock.unfinished_reads] [fail] fileId=${row.id} format=${row.format} sizeBytes=${row.fileSize} unfinishedReads=${row.unfinishedReads} errorClass=UnfinishedReads error="server stopped every time this file was read" path="${sanitizeLogValue(row.absolutePath)}" - file set aside until someone retries it`,
    );
    await this.repo.update(row.id, {
      status: 'error',
      errorMessage: 'The server stopped every time it read this file. The file may need more memory than the server has.',
    });
  }

  private logMetadataQueueFailure(fileId: number, err: unknown): void {
    const errorClass = err instanceof Error ? err.name : 'Error';
    const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
    this.logger.warn(
      `[book_dock.metadata_queue] [fail] fileId=${fileId} errorClass=${errorClass} error="${errorMessage}" - metadata queue job failed`,
    );
  }

  /**
   * Where an unattended upload is filed, when auto-finalize will file it: the same conditions it
   * checks before filing, and a library that still exists. The setting outlives a deleted library,
   * and its rules cannot be read for one.
   */
  private async autoFinalizeLibraryId(): Promise<number | null> {
    const { enabled, libraryId, folderId } = await this.appSettings.getAutoFinalizeSettings();
    if (!enabled || libraryId === null || folderId === null) return null;
    return (await this.repo.bookLibraryExists(libraryId)) ? libraryId : null;
  }

  /** A library dock's own auto-fetch choice, or the global one when it inherits. */
  private async isAutoFetchEnabledFor(row: Pick<BookDockFileRow, 'dockId'>): Promise<boolean> {
    const dock = row.dockId == null ? undefined : await this.dockRegistry.findById(row.dockId);
    return dock?.autoFetchMetadata ?? (await this.appSettings.isBookDockAutoFetchEnabled());
  }

  private async isReadAlong(absolutePath: string, format: string | null): Promise<boolean> {
    const startedAt = Date.now();
    const fields = await inspectEpubMediaOverlayFields(absolutePath, format, (err) => {
      this.logger.warn(
        `[book_dock.media_overlay_capability] [fail] path="${sanitizeLogValue(absolutePath)}" durationMs=${Date.now() - startedAt} errorClass=${err instanceof Error ? err.name : 'Error'} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - EPUB media-overlay inspection failed`,
      );
    });
    return fields.mediaOverlayAvailable;
  }

  private async autoFetchMetadataAsync(fileId: number, force = false): Promise<void> {
    const row = await this.repo.findById(fileId);
    if (!row || row.status === 'error') return;
    if (!force && !(await this.isAutoFetchEnabledFor(row))) return;

    const meta = row.embeddedMetadata;
    const params = {
      title: resolveBookDockSearchTitle(row.fileName, meta?.title),
      author: meta?.authors?.[0] ?? undefined,
      isbn: meta?.isbn13?.trim() || meta?.isbn10?.trim() || undefined,
      isAudiobook: row.format != null && isAudioFormat(row.format),
      mediaKind: resolveSearchMediaKind([{ format: row.format, role: 'content' }], row.format != null && isAudioFormat(row.format)),
    };
    if (!params.title && !params.isbn) return;
    // The same field rules the book will be refreshed by once it is on a shelf: the library it is
    // headed for, and a read-along EPUB counted as narrated, so audiobook sources answer for it.
    // Auto-finalize never files a row another module owns, so its library says nothing about one.
    const libraryId = row.targetLibraryId ?? (row.autoFinalizeSuppressed ? null : await this.autoFinalizeLibraryId());
    const coverMedia = { hasEbook: !params.isAudiobook, hasAudio: params.isAudiobook || (await this.isReadAlong(row.absolutePath, row.format)) };

    await this.repo.update(fileId, { status: 'fetching' });
    this.emitChange();
    try {
      const {
        resolved,
        sources,
        providerIds = {},
      } = await this.metadataFetchPipeline.runWithSources(
        params,
        {
          isbn10: meta?.isbn10,
          isbn13: meta?.isbn13,
        },
        libraryId ?? undefined,
        // A dock file keeps one cover, its own medium's, so the other slot's search would be thrown away.
        // A manual refetch is live only: nothing on the dock would say a saved answer stood in for a
        // provider that failed. Automatic ingest may answer from the metadata cache.
        {
          coverMedia,
          lockedCoverSlots: [params.isAudiobook ? 'ebook' : 'audio'],
          // Fetched values win over the file's own once filed, so the file's say what it already has.
          statedFields: { genres: meta?.genres, seriesName: meta?.seriesName, seriesIndex: meta?.seriesIndex },
          cacheDirective: force ? { policy: 'refresh', allowFallback: false } : { policy: 'default', allowFallback: true },
        },
      );
      // A dock file has one medium, so its one cover is that medium's slot.
      if (params.isAudiobook) {
        resolved.coverUrl = resolved.audioCoverUrl;
        if (sources.audioCoverUrl) sources.coverUrl = sources.audioCoverUrl;
      }
      delete resolved.audioCoverUrl;
      delete sources.audioCoverUrl;
      const fetched = normalizeBookDockMetadata(resolved) ?? {};
      for (const [provider, providerId] of Object.entries(providerIds)) {
        if (!providerId) continue;
        const field = BOOK_DOCK_PROVIDER_ID_FIELDS[provider as MetadataProviderKey];
        if (field) {
          (fetched as Record<string, unknown>)[field] = providerId;
          sources[field] = provider;
        } else if (isExternalProviderIdKey(provider)) {
          // No column to name: an external provider's id rides along until the book is filed.
          fetched.externalProviderIds = { ...fetched.externalProviderIds, [provider]: providerId };
        }
      }
      const fetchedMetadataSources = normalizeBookDockMetadataSources(sources);
      const updates =
        Object.keys(fetched).length > 0
          ? {
              status: 'ready' as const,
              fetchedMetadata: fetched,
              confidence: computeConfidence(row.embeddedMetadata ?? {}, fetched),
              fetchedMetadataSources,
            }
          : force
            ? {
                status: 'ready' as const,
                fetchedMetadata: null,
                confidence: null,
                fetchedMetadataSources: null,
              }
            : { status: 'ready' as const };
      await this.repo.update(fileId, updates);
    } catch (err) {
      this.logger.warn(`Auto-fetch metadata failed for Book Dock file ${fileId}: ${err instanceof Error ? err.message : String(err)}`);
      await this.repo.update(fileId, { status: 'ready' });
    }
  }

  /** The dock's folder under `_libraries`, made again if someone removed it. */
  private async uploadDockDirectory(folderName: string): Promise<string> {
    const librariesPath = (await findLibrariesDir(this.bookDockPath)) ?? join(this.bookDockPath, LIBRARIES_DIR);
    const directory = join(librariesPath, folderName);
    using _paths = await this.paths.beginFileWrites([directory]);
    await mkdir(directory, { recursive: true });
    return directory;
  }

  private async resolveUniquePath(desiredPath: string): Promise<string> {
    const exists = await stat(desiredPath)
      .then(() => true)
      .catch(() => false);
    if (!exists) return desiredPath;

    const ext = extname(desiredPath);
    const stem = basename(desiredPath, ext);
    const dir = desiredPath.substring(0, desiredPath.length - basename(desiredPath).length);
    const uniqueName = `${stem}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}${ext}`;
    return join(dir, uniqueName);
  }

  private emitChange(): void {
    this.gateway.emitChanged();
  }
}

const BOOK_DOCK_PROVIDER_ID_FIELDS: Partial<Record<MetadataProviderKey, keyof BookDockMetadata>> = {
  [MetadataProviderKey.GOOGLE]: 'googleBooksId',
  [MetadataProviderKey.GOODREADS]: 'goodreadsId',
  [MetadataProviderKey.AMAZON]: 'amazonId',
  [MetadataProviderKey.HARDCOVER]: 'hardcoverId',
  [MetadataProviderKey.OPEN_LIBRARY]: 'openLibraryId',
  [MetadataProviderKey.ITUNES]: 'itunesId',
  [MetadataProviderKey.AUDIBLE]: 'audibleId',
  [MetadataProviderKey.LIBROFM]: 'librofmId',
  [MetadataProviderKey.KOBO]: 'koboId',
  [MetadataProviderKey.COMICVINE]: 'comicvineId',
  [MetadataProviderKey.RANOBEDB]: 'ranobedbId',
  [MetadataProviderKey.LUBIMYCZYTAC]: 'lubimyczytacId',
  [MetadataProviderKey.ALADIN]: 'aladinId',
};

function resolveSupportedFormat(row: Pick<BookDockFileRow, 'format' | 'absolutePath'>): string | null {
  const format = row.format ?? extname(row.absolutePath).toLowerCase().slice(1);
  return isSupportedFormat(format) ? format : null;
}

function isSupportedFormat(format: string | null | undefined): format is string {
  return typeof format === 'string' && SUPPORTED_BOOK_FORMATS.has(format);
}

function metadataQueuePriority(row: Pick<BookDockFileRow, 'id'> & Partial<Pick<BookDockFileRow, 'createdAt'>>): BookDockWorkPriority {
  const createdAtMs = row.createdAt instanceof Date ? row.createdAt.getTime() : Number.NaN;
  return {
    primary: Number.isFinite(createdAtMs) ? createdAtMs : row.id,
    secondary: row.id,
  };
}

const STOP_WORDS = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'in', 'to', 'for', 'by', 'at', 'on', 'is', 'it']);

const NO_STOP_WORDS: ReadonlySet<string> = new Set();

/** Falls back to every token when filtering leaves none, so a title such as "It" or "V." can still match itself. */
function significantTokens(tokens: string[], stopWords: ReadonlySet<string>): Set<string> {
  const significant = tokens.filter((t) => t.length > 1 && !stopWords.has(t));
  return new Set(significant.length > 0 ? significant : tokens);
}

function tokenize(s: string): Set<string> {
  return significantTokens(normalizeTitleText(s).split(' ').filter(Boolean), STOP_WORDS);
}

function jaccard(a: Set<string>, b: Set<string>): number {
  // An empty side has nothing comparable, which is no evidence that the two values agree.
  if (a.size === 0 || b.size === 0) return 0;
  const intersection = [...a].filter((t) => b.has(t)).length;
  return intersection / (a.size + b.size - intersection);
}

function titleSimilarity(a: string, b: string): number {
  // Strip subtitles (after ': ' or ' - ') before comparing
  const strip = (s: string) => s.split(/:\s+|-\s+/)[0].trim();
  return jaccard(tokenize(strip(a)), tokenize(strip(b)));
}

function normalizeAuthorName(name: string): string {
  // Normalize "Last, First" → "first last"
  const comma = name.indexOf(',');
  if (comma > 0) {
    const last = name.slice(0, comma).trim();
    const first = name.slice(comma + 1).trim();
    return `${first} ${last}`.toLowerCase();
  }
  return name.toLowerCase();
}

function authorTokens(name: string): Set<string> {
  const tokens = foldTextForComparison(normalizeAuthorName(name))
    .replace(/[^\p{L}\p{M}\s]/gu, '')
    .split(/\s+/)
    .filter(Boolean);
  return significantTokens(tokens, NO_STOP_WORDS);
}

function authorSimilarity(embAuthors: string[], fetchAuthors: string[]): number {
  const fetchedTokens = fetchAuthors.map(authorTokens);
  let best = 0;
  for (const ea of embAuthors) {
    const tokA = authorTokens(ea);
    for (const tokB of fetchedTokens) {
      best = Math.max(best, jaccard(tokA, tokB));
    }
  }
  return best;
}

function computeConfidence(embedded: BookDockMetadata, fetched: BookDockMetadata): number {
  const embedded13 = normalizeMetadataIsbn(embedded.isbn13);
  const embedded10 = normalizeMetadataIsbn(embedded.isbn10);
  const fetched13 = normalizeMetadataIsbn(fetched.isbn13);
  const fetched10 = normalizeMetadataIsbn(fetched.isbn10);
  // ISBN exact match - definitive
  if (embedded13 && embedded13 === fetched13) return 95;
  if (embedded10 && embedded10 === fetched10) return 90;

  const embIsbn = embedded13 || embedded10;
  const fetchIsbn = fetched13 || fetched10;
  const canonical = canonicalIsbn13(embIsbn);
  if (canonical && canonical === canonicalIsbn13(fetchIsbn)) return 90;

  // Conflicting ISBNs - almost certainly wrong book
  if (embIsbn && fetchIsbn && embIsbn !== fetchIsbn) return 10;

  let score = 0;

  // Title: up to 55 points
  if (embedded.title && fetched.title) {
    score += Math.round(titleSimilarity(embedded.title, fetched.title) * 55);
  }

  // Authors: up to 30 points
  if (embedded.authors?.length && fetched.authors?.length) {
    score += Math.round(authorSimilarity(embedded.authors, fetched.authors) * 30);
  }

  // Published year: up to 10 points
  if (embedded.publishedYear && fetched.publishedYear) {
    if (embedded.publishedYear === fetched.publishedYear) score += 10;
  }

  // Series: up to 5 points
  if (embedded.seriesName && fetched.seriesName) {
    if (jaccard(tokenize(embedded.seriesName), tokenize(fetched.seriesName)) >= 0.5) score += 5;
  }

  return Math.min(score, 100);
}
