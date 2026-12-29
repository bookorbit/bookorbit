import { PathService } from '../path/path.service';
import { BadRequestException, ForbiddenException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { unlink } from 'fs/promises';
import { eq, inArray } from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';

import {
  isBookDockHoldReason,
  type BookDockDockCounts,
  type BookDockFile,
  type BookDockFilesPage,
  type BookDockMetadata,
  type BookDockSummary,
  type BookDockUnitFile,
} from '@bookorbit/types';
import { DB } from '../../db';
import * as schema from '../../db/schema';
import { libraries, libraryFolders } from '../../db/schema';
import type { RequestUser } from '../../common/types/request-user';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { LibraryService } from '../library/library.service';
import { BookDockRepository, type BookDockFilter, type ListOptions } from './book-dock.repository';
import { BookDockIngestService } from './book-dock-ingest.service';
import { BookDockDuplicateService } from './book-dock-duplicate.service';
import { BookDockEventsService } from './book-dock-events.service';
import { BookDockKeptFilesService } from './book-dock-kept-files.service';
import { BookDockFinalizeService, mergeBookDockMetadata } from './book-dock-finalize.service';
import { BookDockGateway } from './book-dock.gateway';
import { normalizeBookDockMetadata, normalizeBookDockMetadataSources } from './book-dock-metadata.utils';
import { BookDockProcessingStateService } from './book-dock-processing-state.service';
import { keepsStoppingServer } from './book-dock-unfinished-reads';
import { BookDockWatcherService } from './book-dock-watcher.service';
import { removeEmptiedUnitDirectories } from './library-dock-fs';
import { inspectEpubMediaOverlayFields } from '../reader/epub/epub-media-overlay-capability';
import type { BookDockFileRow, BookDockUnitFileRow } from '../../db/schema';

type Db = NodePgDatabase<typeof schema>;
const BULK_SELECTION_BATCH_SIZE = 500;

@Injectable()
export class BookDockService {
  private readonly logger = new Logger(BookDockService.name);
  private resumeWorkPromise: Promise<void> | null = null;

  constructor(
    private readonly paths: PathService,
    @Inject(DB) private readonly db: Db,
    private readonly repo: BookDockRepository,
    private readonly ingestService: BookDockIngestService,
    private readonly finalizeService: BookDockFinalizeService,
    private readonly watcherService: BookDockWatcherService,
    private readonly processingState: BookDockProcessingStateService,
    private readonly gateway: BookDockGateway,
    private readonly duplicates: BookDockDuplicateService,
    private readonly libraryService: LibraryService,
    private readonly keptFiles: BookDockKeptFilesService,
    private readonly events: BookDockEventsService,
  ) {}

  async listFiles(query: ListOptions, viewer?: RequestUser): Promise<BookDockFilesPage> {
    const { items, total } = await this.repo.findAll(query);
    // One query for the whole page rather than one per unit row, which at a page of 100 units
    // would be 100 round trips for a list nobody has even expanded yet.
    const [unitFiles, alsoIn] = await Promise.all([
      this.repo.findUnitFilesByDockFileIds(items.map((row) => row.id)),
      viewer ? this.findAlsoIn(items, viewer) : Promise.resolve(new Map<number, string[]>()),
    ]);

    return {
      items: items.map((row) => ({ ...toDto(row, unitFiles.get(row.id) ?? []), ...(alsoIn.has(row.id) ? { alsoIn: alsoIn.get(row.id) } : {}) })),
      total,
      page: query.page,
      size: query.limit,
    };
  }

  /** Other libraries the viewer can see that already hold each ready file on the page. A few queries per page. */
  private async findAlsoIn(rows: BookDockFileRow[], viewer: RequestUser): Promise<Map<number, string[]>> {
    const ready = rows.filter((row) => row.status === 'ready');
    if (ready.length === 0) return new Map();
    const libraryIds = await this.libraryService.findAccessibleLibraryIds(viewer);
    return this.duplicates.otherLibraryNames(
      ready.map((row) => ({
        fileId: row.id,
        metadata: mergeBookDockMetadata(row.embeddedMetadata, row.fetchedMetadata, row.selectedMetadata),
        targetLibraryId: row.targetLibraryId,
      })),
      libraryIds,
      viewer.isSuperuser ? undefined : viewer.contentFilters,
    );
  }

  async getFile(id: number, userId: number, canManageAll: boolean, options: { readAlong?: boolean } = {}): Promise<BookDockFile> {
    const row = await this.findFileForUser(id, userId, canManageAll);
    const dto = toDto(row, await this.repo.findUnitFiles(row.id));
    if (!options.readAlong || row.format?.toLowerCase() !== 'epub') return dto;
    const startedAt = Date.now();
    const { mediaOverlayAvailable } = await inspectEpubMediaOverlayFields(row.absolutePath, row.format, (err) => {
      this.logger.warn(
        `[book_dock.media_overlay_capability] [fail] path="${sanitizeLogValue(row.absolutePath)}" durationMs=${Date.now() - startedAt} errorClass=${err instanceof Error ? err.name : 'Error'} error="${sanitizeLogValue(err instanceof Error ? err.message : String(err))}" - EPUB media-overlay inspection failed`,
      );
    });
    return { ...dto, readAlong: mediaOverlayAvailable };
  }

  async getCoverPath(id: number, userId: number, canManageAll: boolean): Promise<string> {
    const row = await this.findFileForUser(id, userId, canManageAll);
    if (!row.coverPath) throw new NotFoundException('No cover available');
    return row.coverPath;
  }

  async updateFile(
    id: number,
    data: { selectedMetadata?: Partial<BookDockMetadata>; targetLibraryId?: number | null; targetFolderId?: number | null },
    userId: number,
    canManageAll: boolean,
  ): Promise<BookDockFile> {
    await this.findFileForUser(id, userId, canManageAll);

    const retargeted = data.targetLibraryId !== undefined || data.targetFolderId !== undefined;
    if (retargeted) {
      await this.assertValidTarget(data.targetLibraryId, data.targetFolderId);
    }

    const updateData =
      data.selectedMetadata !== undefined
        ? { ...data, selectedMetadata: normalizeBookDockMetadata(data.selectedMetadata) ?? {}, metadataEditedAt: new Date() }
        : data;
    // Whatever the file waited on is worked out again. A new destination also drops "Keep both",
    // which was about a book in the old library.
    const updated = await this.repo.update(id, { ...updateData, holdReason: null, ...(retargeted ? { holdDetail: null } : {}) });
    if (!updated) throw new NotFoundException('Library Dock file not found');
    this.finalizeService.reviewHolds([id]);
    return toDto(updated);
  }

  /**
   * Files a duplicate anyway as a book of its own: the library's matching book no longer holds it,
   * and it files when its dock files by itself. Remembered until the file's destination changes.
   */
  async keepBoth(id: number, userId: number, canManageAll: boolean): Promise<BookDockFile> {
    await this.findFileForUser(id, userId, canManageAll);
    const updated = await this.repo.update(id, { holdReason: null, holdDetail: { keepBoth: true } });
    if (!updated) throw new NotFoundException('Library Dock file not found');
    this.finalizeService.enqueueAutoFinalize(id);
    this.gateway.emitChanged();
    return toDto(updated);
  }

  async discardFile(id: number, userId: number, canManageAll: boolean): Promise<void> {
    const row = await this.findFileForUser(id, userId, canManageAll);

    const reportExit = await this.events.beforeOwnedFilesExit([row]);
    await this.cleanupFiles(row, await this.keptFiles.keepsOriginals(row));
    await this.repo.deleteById(id);
    await reportExit(id, { kind: 'discarded' });
  }

  async bulkDiscard(
    fileIds: number[],
    selectAll?: boolean,
    excludedIds?: number[],
    status?: string,
    search?: string,
    userId?: number,
    canManageAll?: boolean,
    needsReview?: boolean,
    readyToFile?: boolean,
    filter?: BookDockFilter,
  ): Promise<void> {
    const keepsOriginals = await this.keptFiles.keepOriginalCheck();
    await this.processSelectionRows(
      {
        fileIds,
        selectAll,
        excludedIds,
        status,
        search,
        needsReview,
        readyToFile,
        filter,
        userId,
        canManageAll,
      },
      async (rows) => {
        const reportExit = await this.events.beforeOwnedFilesExit(rows);
        for (const row of rows) {
          await this.cleanupFiles(row, await keepsOriginals(row));
        }
        await this.repo.deleteByIds(rows.map((row) => row.id));
        for (const row of rows) await reportExit(row.id, { kind: 'discarded' });
      },
    );
  }

  async bulkEdit(
    fileIds: number[] | undefined,
    selectAll: boolean | undefined,
    excludedIds: number[] | undefined,
    fields: Partial<BookDockMetadata & Record<string, unknown>>,
    enabledFields: string[],
    mergeArrays: boolean,
    status?: string,
    search?: string,
    userId?: number,
    canManageAll?: boolean,
    needsReview?: boolean,
    readyToFile?: boolean,
    filter?: BookDockFilter,
  ): Promise<{ total: number; updated: number; failed: number }> {
    let updated = 0;
    let failed = 0;
    const total = await this.processSelectionRows(
      {
        fileIds: fileIds ?? [],
        selectAll,
        excludedIds,
        status,
        search,
        needsReview,
        readyToFile,
        filter,
        userId,
        canManageAll,
      },
      async (rows) => {
        for (const row of rows) {
          try {
            const current: Record<string, unknown> = { ...(normalizeBookDockMetadata(row.selectedMetadata ?? row.embeddedMetadata) ?? {}) };

            for (const field of enabledFields) {
              const value = (fields as Record<string, unknown>)[field];
              if (value === undefined) continue;

              if (mergeArrays && Array.isArray(value) && Array.isArray(current[field])) {
                const merged = [...new Set([...(current[field] as string[]), ...(value as string[])])];
                current[field] = merged;
              } else {
                current[field] = value;
              }
            }

            await this.repo.update(row.id, { selectedMetadata: current as BookDockMetadata, holdReason: null });
            updated++;
          } catch {
            failed++;
          }
        }
        this.finalizeService.reviewHolds(rows.map((row) => row.id));
      },
    );

    return { total, updated, failed };
  }

  async bulkApplyFetched(
    fileIds: number[],
    selectAll?: boolean,
    excludedIds?: number[],
    status?: string,
    search?: string,
    userId?: number,
    canManageAll?: boolean,
    needsReview?: boolean,
    readyToFile?: boolean,
    filter?: BookDockFilter,
  ): Promise<{ total: number; applied: number; skipped: number; skippedEdited: number }> {
    let applied = 0;
    let skipped = 0;
    let skippedEdited = 0;
    const total = await this.processSelectionRows(
      {
        fileIds,
        selectAll,
        excludedIds,
        status,
        search,
        needsReview,
        readyToFile,
        filter,
        userId,
        canManageAll,
      },
      async (rows) => {
        for (const row of rows) {
          if (row.metadataEditedAt) {
            skippedEdited++;
            continue;
          }
          if (!row.fetchedMetadata) {
            skipped++;
            continue;
          }
          const fetched = normalizeBookDockMetadata(row.fetchedMetadata) ?? {};
          // Providers do not return tags, so taking the match whole would drop the file's own.
          const tags = normalizeBookDockMetadata(row.selectedMetadata ?? row.embeddedMetadata)?.tags;
          await this.repo.update(row.id, {
            selectedMetadata: tags && fetched.tags === undefined ? { ...fetched, tags } : fetched,
            metadataEditedAt: null,
            holdReason: null,
          });
          this.finalizeService.reviewHolds([row.id]);
          applied++;
        }
      },
    );

    return { total, applied, skipped, skippedEdited };
  }

  async bulkRetryFetch(
    fileIds: number[] | undefined,
    selectAll?: boolean,
    excludedIds?: number[],
    status?: string,
    search?: string,
    userId?: number,
    canManageAll?: boolean,
    needsReview?: boolean,
    readyToFile?: boolean,
    filter?: BookDockFilter,
  ): Promise<{ total: number; queued: number }> {
    let queued = 0;
    const total = await this.processSelectionRows(
      {
        fileIds: fileIds ?? [],
        selectAll,
        excludedIds,
        status,
        search,
        needsReview,
        readyToFile,
        filter,
        userId,
        canManageAll,
      },
      (rows) => {
        const errorRows = rows.filter((row) => row.status === 'error');
        queued += errorRows.length;
        for (const row of errorRows) {
          void this.ingestService.retryFetch(row.id);
        }
      },
    );

    return { total, queued };
  }

  async refetchMetadata(id: number, userId: number, canManageAll: boolean): Promise<void> {
    await this.findFileForUser(id, userId, canManageAll);
    const queued = await this.ingestService.refetchMetadata(id);
    if (!queued) throw new BadRequestException('Metadata can only be re-fetched for a ready or failed Library Dock file');
  }

  async bulkSetTarget(
    fileIds: number[],
    selectAll?: boolean,
    excludedIds?: number[],
    targetLibraryId?: number | null,
    targetFolderId?: number | null,
    status?: string,
    search?: string,
    userId?: number,
    canManageAll?: boolean,
    needsReview?: boolean,
    readyToFile?: boolean,
    filter?: BookDockFilter,
  ): Promise<{ total: number; updated: number; failed: number }> {
    await this.assertValidTarget(targetLibraryId, targetFolderId);
    let updated = 0;
    const total = await this.processSelectionRows(
      {
        fileIds,
        selectAll,
        excludedIds,
        status,
        search,
        needsReview,
        readyToFile,
        filter,
        userId,
        canManageAll,
      },
      async (rows) => {
        updated += await this.repo.setTargetsByIds(
          rows.map((row) => row.id),
          targetLibraryId ?? null,
          targetFolderId ?? null,
        );
        this.finalizeService.reviewHolds(rows.map((row) => row.id));
      },
    );
    const failed = total - updated;
    return { total, updated, failed };
  }

  async selectionSummary(
    fileIds: number[],
    selectAll?: boolean,
    excludedIds?: number[],
    status?: string,
    search?: string,
    userId?: number,
    canManageAll?: boolean,
    needsReview?: boolean,
    readyToFile?: boolean,
    filter?: BookDockFilter,
  ): Promise<{ total: number; withDestination: number; withoutDestination: number }> {
    const destinationPairCounts = new Map<string, number>();
    const folderIdSet = new Set<number>();
    const total = await this.processSelectionRows(
      {
        fileIds,
        selectAll,
        excludedIds,
        status,
        search,
        needsReview,
        readyToFile,
        filter,
        userId,
        canManageAll,
      },
      (rows) => {
        for (const row of rows) {
          if (row.targetLibraryId === null || row.targetFolderId === null) continue;
          folderIdSet.add(row.targetFolderId);
          const key = `${row.targetFolderId}:${row.targetLibraryId}`;
          destinationPairCounts.set(key, (destinationPairCounts.get(key) ?? 0) + 1);
        }
      },
    );
    if (total === 0) return { total: 0, withDestination: 0, withoutDestination: 0 };

    const folderIds = [...folderIdSet];
    const folderRows = folderIds.length
      ? await this.db
          .select({ id: libraryFolders.id, libraryId: libraryFolders.libraryId })
          .from(libraryFolders)
          .where(inArray(libraryFolders.id, folderIds))
      : [];
    const folderById = new Map(folderRows.map((row) => [row.id, row.libraryId]));
    let withDestination = 0;
    for (const [key, count] of destinationPairCounts) {
      const [folderIdRaw, libraryIdRaw] = key.split(':');
      const folderId = Number(folderIdRaw);
      const libraryId = Number(libraryIdRaw);
      if (folderById.get(folderId) === libraryId) {
        withDestination += count;
      }
    }

    return { total, withDestination, withoutDestination: total - withDestination };
  }

  /**
   * Totals, plus counts per dock (Unsorted is `dockId` null). Kept-for-seeding counts are about the
   * whole instance, not anyone's uploads, so only someone who manages the dock sees them.
   */
  async getSummary(userId?: number, canManageAll?: boolean): Promise<BookDockSummary> {
    const managesAll = userId === undefined || canManageAll !== false;
    const [summary, paused, perDock, holds, kept] = await Promise.all([
      this.repo.countsByStatus(userId, canManageAll),
      this.processingState.isPaused(),
      this.repo.countsByDock(userId, canManageAll),
      this.repo.holdCountsByDock(userId, canManageAll),
      managesAll ? this.keptFiles.countByDock() : Promise.resolve(new Map<number | null, number>()),
    ]);
    const docks = new Map<number | null, BookDockDockCounts>();
    const entry = (dockId: number | null) => {
      let counts = docks.get(dockId);
      if (!counts) {
        counts = { dockId, total: 0, working: 0, onHold: 0, ready: 0, error: 0, keptForSeeding: 0, onHoldByReason: {} };
        docks.set(dockId, counts);
      }
      return counts;
    };
    entry(null);
    for (const row of perDock) Object.assign(entry(row.dockId), row);
    for (const { dockId, reason, count } of holds) {
      const counts = entry(dockId);
      counts.onHoldByReason = { ...counts.onHoldByReason, [reason]: count };
    }
    for (const [dockId, keptForSeeding] of kept) entry(dockId).keptForSeeding = keptForSeeding;
    const keptForSeeding = [...kept.values()].reduce((sum, value) => sum + value, 0);
    return { ...summary, paused, docks: [...docks.values()], keptForSeeding };
  }

  async getStatistics(userId?: number, canManageAll?: boolean) {
    return this.repo.getStatistics(userId, canManageAll);
  }

  async pauseProcessing(): Promise<BookDockSummary> {
    const startedAt = Date.now();
    this.logger.log(`[book_dock.processing_pause] [start] - Book Dock processing pause requested`);
    try {
      await this.processingState.pause();
      this.ingestService.pauseProcessing();
      this.finalizeService.pauseProcessing();
      const summary = await this.emitChange();
      this.logger.log(`[book_dock.processing_pause] [end] durationMs=${Date.now() - startedAt} - Book Dock processing paused`);
      return summary;
    } catch (error) {
      this.logProcessingControlFailure('book_dock.processing_pause', startedAt, error, 'Book Dock processing pause failed');
      throw error;
    }
  }

  async resumeProcessing(): Promise<BookDockSummary> {
    const startedAt = Date.now();
    this.logger.log(`[book_dock.processing_resume] [start] - Book Dock processing resume requested`);
    try {
      await this.processingState.resume();
      await Promise.all([this.ingestService.resumeProcessing(), this.finalizeService.resumeProcessing()]);
      this.startResumeBackgroundWork();
      const summary = await this.emitChange();
      this.logger.log(`[book_dock.processing_resume] [end] durationMs=${Date.now() - startedAt} - Book Dock processing resumed`);
      return summary;
    } catch (error) {
      this.logProcessingControlFailure('book_dock.processing_resume', startedAt, error, 'Book Dock processing resume failed');
      throw error;
    }
  }

  /**
   * A unit is N files plus the directory holding them, and deleting it takes all of them. In a
   * keep-original dock the files stay where they are, remembered so they are never taken in again
   * (D35); only the dock's own cover goes.
   */
  private async cleanupFiles(row: BookDockFileRow, keepOriginal: boolean): Promise<void> {
    if (keepOriginal) {
      await this.keptFiles.remember(row, { discarded: true });
    } else {
      const unitFiles = await this.repo.findUnitFiles(row.id);
      using _paths = await this.paths.beginFileWrites([
        row.absolutePath,
        ...unitFiles.map((file) => file.absolutePath),
        ...(row.unitDirectory ? [row.unitDirectory] : []),
      ]);
      for (const file of unitFiles) await safeUnlink(file.absolutePath);
      if (row.unitDirectory) {
        await removeEmptiedUnitDirectories(
          row.unitDirectory,
          unitFiles.map((file) => file.absolutePath),
        );
      }
      await safeUnlink(row.absolutePath);
    }
    if (row.coverPath) {
      await safeUnlink(row.coverPath);
      const thumbPath = row.coverPath.replace(/\.\w+$/, '_thumb.jpg');
      await safeUnlink(thumbPath);
    }
  }

  private async findFileForUser(id: number, userId: number, canManageAll: boolean): Promise<BookDockFileRow> {
    const row = await this.repo.findById(id);
    if (!row) throw new NotFoundException('Library Dock file not found');
    if (!canManageAll && row.uploadedBy !== userId) {
      throw new ForbiddenException('You do not have access to this Library Dock file');
    }
    return row;
  }

  private startResumeBackgroundWork(): void {
    if (this.resumeWorkPromise) return;
    this.resumeWorkPromise = this.resumeBackgroundWork().finally(() => {
      this.resumeWorkPromise = null;
    });
  }

  private async resumeBackgroundWork(): Promise<void> {
    const startedAt = Date.now();
    this.logger.log(`[book_dock.resume_recovery] [start] - Book Dock resume recovery started`);
    try {
      const metadataQueued = await this.ingestService.requeueProcessableFiles();
      const autoFinalizeQueued = await this.finalizeService.requeueAutoFinalizeCandidates();
      await this.watcherService.rescan();
      this.logger.log(
        `[book_dock.resume_recovery] [end] durationMs=${Date.now() - startedAt} metadataQueued=${metadataQueued} autoFinalizeQueued=${autoFinalizeQueued} - Book Dock resume recovery completed`,
      );
    } catch (error) {
      this.logProcessingControlFailure('book_dock.resume_recovery', startedAt, error, 'Book Dock resume recovery failed');
    }
  }

  private async emitChange(): Promise<BookDockSummary> {
    const summary = await this.getSummary();
    this.gateway.emitChanged();
    return summary;
  }

  private logProcessingControlFailure(event: string, startedAt: number, error: unknown, message: string): void {
    const errorClass = error instanceof Error ? error.name : 'Error';
    const errorMessage = sanitizeLogValue(error instanceof Error ? error.message : String(error));
    this.logger.warn(`[${event}] [fail] durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - ${message}`);
  }

  private async assertValidTarget(targetLibraryId?: number | null, targetFolderId?: number | null): Promise<void> {
    const hasLibrary = targetLibraryId !== undefined;
    const hasFolder = targetFolderId !== undefined;
    if (!hasLibrary && !hasFolder) return;

    const libraryId = targetLibraryId ?? null;
    const folderId = targetFolderId ?? null;

    if ((libraryId === null) !== (folderId === null)) {
      throw new BadRequestException('targetLibraryId and targetFolderId must both be set or both be null');
    }

    if (libraryId === null && folderId === null) return;

    const resolvedLibraryId = libraryId as number;
    const resolvedFolderId = folderId as number;

    const [library] = await this.db.select({ id: libraries.id }).from(libraries).where(eq(libraries.id, resolvedLibraryId)).limit(1);
    if (!library) throw new BadRequestException('Destination library not found');

    const [folder] = await this.db
      .select({ id: libraryFolders.id, libraryId: libraryFolders.libraryId })
      .from(libraryFolders)
      .where(eq(libraryFolders.id, resolvedFolderId))
      .limit(1);
    if (!folder) throw new BadRequestException('Destination folder not found');
    if (folder.libraryId !== resolvedLibraryId) {
      throw new BadRequestException('Destination folder does not belong to destination library');
    }
  }

  private async processSelectionRows(
    options: {
      fileIds: number[];
      selectAll?: boolean;
      excludedIds?: number[];
      status?: string;
      search?: string;
      needsReview?: boolean;
      readyToFile?: boolean;
      filter?: BookDockFilter;
      userId?: number;
      canManageAll?: boolean;
    },
    processBatch: (rows: BookDockFileRow[]) => Promise<void> | void,
  ): Promise<number> {
    let total = 0;
    const userId = options.userId ?? 0;
    const canManageAll = options.canManageAll ?? true;

    if (options.selectAll) {
      let afterId: number | undefined;
      while (true) {
        const rows = await this.repo.findSelectionBatch({
          limit: BULK_SELECTION_BATCH_SIZE,
          afterId,
          excludedIds: options.excludedIds,
          status: options.status,
          search: options.search,
          needsReview: options.needsReview,
          readyToFile: options.readyToFile,
          filter: options.filter,
          userId,
          canManageAll,
        });
        if (rows.length === 0) break;
        await processBatch(rows);
        total += rows.length;
        afterId = rows[rows.length - 1]?.id;
      }
      return total;
    }

    const ids = dedupeIds(options.fileIds);
    for (let index = 0; index < ids.length; index += BULK_SELECTION_BATCH_SIZE) {
      const batchIds = ids.slice(index, index + BULK_SELECTION_BATCH_SIZE);
      const rows = await this.repo.findByIds(batchIds, userId, canManageAll);
      if (rows.length === 0) continue;
      await processBatch(rows);
      total += rows.length;
    }

    return total;
  }
}

function toDto(row: BookDockFileRow, unitFiles: BookDockUnitFileRow[] = []): BookDockFile {
  return {
    id: row.id,
    fileName: row.fileName,
    fileSize: row.fileSize ? Number(row.fileSize) : null,
    format: row.format,
    status: row.status as BookDockFile['status'],
    embeddedMetadata: normalizeBookDockMetadata(row.embeddedMetadata),
    selectedMetadata: normalizeBookDockMetadata(row.selectedMetadata),
    fetchedMetadata: normalizeBookDockMetadata(row.fetchedMetadata),
    targetLibraryId: row.targetLibraryId,
    targetFolderId: row.targetFolderId,
    confidence: row.confidence ?? null,
    fetchedMetadataSources: normalizeBookDockMetadataSources(row.fetchedMetadataSources),
    errorMessage: row.errorMessage,
    errorCode: row.status === 'error' && keepsStoppingServer(row) ? 'stops_server' : null,
    metadataEditedAt: row.metadataEditedAt?.toISOString() ?? null,
    dockId: row.dockId,
    holdReason: isBookDockHoldReason(row.holdReason) ? row.holdReason : null,
    holdDetail: isBookDockHoldReason(row.holdReason) ? (row.holdDetail ?? null) : null,
    formerLibraryName: row.formerLibraryName,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    unitFiles: unitFiles.map((file) => ({
      fileName: file.fileName,
      fileSize: file.fileSize === null ? null : Number(file.fileSize),
      format: file.format,
      role: file.role as BookDockUnitFile['role'],
      sortOrder: file.sortOrder,
    })),
  };
}

async function safeUnlink(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch {
    // file may already be deleted
  }
}

function dedupeIds(ids: number[]): number[] {
  return [...new Set(ids.filter((id): id is number => Number.isInteger(id) && id > 0))];
}
