import { libraryFilePolicy } from '../../common/services/library-file-policy';
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { dirname } from 'path';

import type { BulkRenamePreviewItem, BulkRenamePreviewPage, BulkRenameProgressEvent, BulkRenameStatus } from '@bookorbit/types';
import { NotificationType } from '@bookorbit/types';
import { LibraryOperationGate, type LibraryOperationRelease } from '../../common/services/library-operation-gate.service';
import { resolveSingleFileBookPath } from '../../common/utils/book-path.utils';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { AppSettingsService } from '../app-settings/app-settings.service';
import { NotificationService } from '../notification/notification.service';
import { FileRenameService } from '../file-write/file-rename.service';
import { FileRenameRepository } from '../file-write/file-rename.repository';
import { FileWatcherService } from '../scanner/file-watcher.service';
import type { BulkRenameBookData } from '../file-write/bulk-rename.repository';
import { BulkRenameRepository } from '../file-write/bulk-rename.repository';
import { findSiblingOccupiedTarget, isSameWork, resolveBookFileTargets, workKey, type WorkIdentity } from '../file-write/book-file-targets';

const CACHE_TTL_MS = 60_000;
const COPY_IN_FOLDER_REASON = 'Another copy of this book would use the same folder';

interface CachedPreview {
  items: BulkRenamePreviewItem[];
  totalByStatus: Record<BulkRenameStatus, number>;
  pattern: string;
  createdAt: number;
}

interface BulkRenameStreamOptions {
  onProgress: (event: BulkRenameProgressEvent) => void;
  isCancelled: () => boolean;
  /** Books the reviewer skipped. Ids outside the candidate set are simply not present. */
  excludeBookIds?: number[];
  /** Books the reviewer picked, when the selection started empty. Mutually exclusive with the above. */
  includeBookIds?: number[];
}

interface BulkRenameSummary {
  processed: number;
  succeeded: number;
  failed: number;
  skipped: number;
  cancelled: boolean;
}

@Injectable()
export class BulkRenameService {
  private readonly logger = new Logger(BulkRenameService.name);
  private readonly previewCache = new Map<number, CachedPreview>();

  constructor(
    private readonly bulkRenameRepo: BulkRenameRepository,
    private readonly fileRenameRepo: FileRenameRepository,
    private readonly fileRenameService: FileRenameService,
    private readonly appSettings: AppSettingsService,
    private readonly notificationService: NotificationService,
    private readonly fileWatcherService: FileWatcherService,
    private readonly libraryGate: LibraryOperationGate,
  ) {}

  async getPreview(
    libraryId: number,
    page: number,
    pageSize: number,
    statusFilter?: BulkRenameStatus,
    search?: string,
  ): Promise<BulkRenamePreviewPage> {
    const cached = this.previewCache.get(libraryId);
    const now = Date.now();

    let preview: CachedPreview;
    if (cached && now - cached.createdAt < CACHE_TTL_MS) {
      preview = cached;
    } else {
      preview = await this.computeFullPreview(libraryId);
      this.previewCache.set(libraryId, preview);
    }

    const statusMatched = statusFilter ? preview.items.filter((item) => item.status === statusFilter) : preview.items;
    // Searching the whole candidate set, not the requested page, is the point: a library can hold
    // tens of thousands of books and the client only ever holds the pages it has scrolled to.
    const filtered = this.applySearch(statusMatched, search);

    const start = (page - 1) * pageSize;
    const items = filtered.slice(start, start + pageSize);

    return {
      items,
      total: filtered.length,
      totalByStatus: preview.totalByStatus,
      pattern: preview.pattern,
    };
  }

  private applySearch(items: BulkRenamePreviewItem[], search?: string): BulkRenamePreviewItem[] {
    const query = search?.trim().toLowerCase();
    if (!query) return items;
    return items.filter((item) => item.title.toLowerCase().includes(query) || item.currentPath.toLowerCase().includes(query));
  }

  async execute(libraryId: number, userId: number, options: BulkRenameStreamOptions): Promise<BulkRenameSummary> {
    const event = 'library.bulk_rename';
    const startedAt = Date.now();

    this.assertLibraryFree(libraryId);

    const settings = await this.bulkRenameRepo.findLibrarySettings(libraryId);
    if (!settings) throw new NotFoundException('Library not found');
    libraryFilePolicy.assertWritable(libraryId, settings.readOnly);
    if (!settings.fileRenameEnabled) {
      throw new BadRequestException('File rename is not enabled for this library.');
    }

    const releaseGate = this.acquireLibrary(libraryId);

    let bookIds: number[];
    try {
      this.previewCache.delete(libraryId);

      const preview = await this.computeFullPreview(libraryId);
      const candidates = preview.items.filter((item) => item.status === 'will_rename').map((item) => item.bookId);
      // Either selection only ever narrows the candidate set; a book the preview held back stays held back.
      bookIds = this.narrowCandidates(candidates, options);
      this.logger.log(
        `[${event}] [start] libraryId=${libraryId} userId=${userId} candidateCount=${candidates.length} excludedCount=${candidates.length - bookIds.length} - bulk rename started`,
      );

      // Flushes the response headers before the watcher teardown and the first rename, so the
      // client shows the real total instead of an idle request.
      options.onProgress({ started: true, total: bookIds.length });
    } catch (err) {
      // Nothing has moved yet, so the library is free again the moment preparation fails.
      releaseGate();
      throw err;
    }

    let watcherWasPaused = false;
    let succeeded = 0;
    let failed = 0;
    let skipped = 0;

    try {
      if (settings.watch) {
        watcherWasPaused = this.fileWatcherService.pauseWatcher(libraryId);
      }

      for (const bookId of bookIds) {
        if (options.isCancelled()) break;

        try {
          const result = await this.fileRenameService.performRename(bookId, userId, false, true);

          if (result.status === 'success') succeeded++;
          else if (result.status === 'failed') failed++;
          else skipped++;

          options.onProgress({
            bookId,
            status: result.status,
            reason: result.reason,
          });
        } catch (err) {
          failed++;
          options.onProgress({
            bookId,
            status: 'failed',
            reason: getErrorMessage(err),
          });
        }
      }

      const cancelled = options.isCancelled();
      const durationMs = Date.now() - startedAt;
      this.logger.log(
        `[${event}] [end] libraryId=${libraryId} userId=${userId} durationMs=${durationMs} succeeded=${succeeded} failed=${failed} skipped=${skipped} cancelled=${cancelled} - bulk rename completed`,
      );

      await this.notifyCompletion(userId, libraryId, succeeded, failed);

      return { processed: succeeded + failed + skipped, succeeded, failed, skipped, cancelled };
    } catch (err) {
      const durationMs = Date.now() - startedAt;
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(getErrorMessage(err));
      this.logger.error(
        `[${event}] [fail] libraryId=${libraryId} userId=${userId} durationMs=${durationMs} errorClass=${errorClass} error="${errorMessage}" - bulk rename failed`,
      );

      await this.notifyFailure(userId, libraryId, getErrorMessage(err));
      throw err;
    } finally {
      // Resuming re-arms the existing watcher, so it costs nothing and cannot hold back the
      // completion event. Anything the watcher saw during the run is intentionally discarded:
      // every change was ours, and the database already records it.
      if (watcherWasPaused) this.fileWatcherService.resumeWatcher(libraryId);
      releaseGate();
    }
  }

  isRunning(libraryId: number): boolean {
    return this.libraryGate.current(libraryId) === 'bulk_rename';
  }

  private assertLibraryFree(libraryId: number): void {
    const holder = this.libraryGate.current(libraryId);
    if (holder === 'bulk_rename') throw new BadRequestException('A bulk rename is already running for this library.');
    if (holder) throw new ConflictException('Another operation is running for this library. Try again when it finishes.');
  }

  private acquireLibrary(libraryId: number): LibraryOperationRelease {
    const release = this.libraryGate.tryAcquire(libraryId, 'bulk_rename');
    if (release) return release;
    this.assertLibraryFree(libraryId);
    throw new ConflictException('Another operation is running for this library. Try again when it finishes.');
  }

  invalidateCache(libraryId: number): void {
    this.previewCache.delete(libraryId);
  }

  /**
   * Narrows the candidate list from whichever side the client stated. Ids that are not candidates
   * are ignored rather than rejected, so a stale client selection cannot rename a held-back book.
   */
  private narrowCandidates(candidates: number[], options: BulkRenameStreamOptions): number[] {
    if (options.includeBookIds) {
      const included = new Set(options.includeBookIds);
      return candidates.filter((id) => included.has(id));
    }
    const excluded = new Set(options.excludeBookIds ?? []);
    return excluded.size ? candidates.filter((id) => !excluded.has(id)) : candidates;
  }

  private async computeFullPreview(libraryId: number): Promise<CachedPreview> {
    const settings = await this.bulkRenameRepo.findLibrarySettings(libraryId);
    if (!settings) throw new NotFoundException('Library not found');
    libraryFilePolicy.assertWritable(libraryId, settings.readOnly);

    const books = await this.bulkRenameRepo.findAllBooksForLibrary(libraryId);

    const pattern =
      settings.fileNamingPattern ??
      (settings.organizationMode === 'book_per_folder'
        ? await this.appSettings.getUploadPatternBookPerFolder()
        : await this.appSettings.getUploadPattern());

    const sanitizeForCrossPlatform = await this.appSettings.isCrossPlatformPathSanitizationEnabled();

    const previewItems: BulkRenamePreviewItem[] = [];
    const newPathToBookIds = new Map<string, number[]>();

    for (const book of books) {
      const item = this.computePreviewItem(book, pattern, sanitizeForCrossPlatform);
      previewItems.push(item);

      if (item.newPath) {
        const existing = newPathToBookIds.get(item.newPath);
        if (existing) {
          existing.push(book.bookId);
        } else {
          newPathToBookIds.set(item.newPath, [book.bookId]);
        }
      }
    }

    const collisionPaths = new Set<string>();
    for (const [path, ids] of newPathToBookIds) {
      if (ids.length > 1) collisionPaths.add(path);
    }

    const nonCollisionNewPaths = previewItems
      .filter((item) => item.newPath && !collisionPaths.has(item.newPath) && item.status === 'will_rename')
      .map((item) => item.newPath!);

    const existingPathOwners = await this.fileRenameRepo.findExistingPaths(nonCollisionNewPaths);

    for (const item of previewItems) {
      if (!item.newPath) continue;

      if (collisionPaths.has(item.newPath)) {
        item.status = 'collision';
        item.reason = 'Multiple books would resolve to the same path';
        continue;
      }

      if (item.status === 'will_rename') {
        const owner = existingPathOwners.get(item.newPath);
        if (owner !== undefined && owner !== item.bookId) {
          item.status = 'collision';
          item.reason = 'Path already taken by another book';
        }
      }
    }

    if (settings.organizationMode === 'book_per_folder') {
      await this.markFolderCollisions(libraryId, previewItems, books);
    }

    const totalByStatus: Record<BulkRenameStatus, number> = {
      will_rename: 0,
      unchanged: 0,
      collision: 0,
      no_pattern: 0,
      error: 0,
    };
    for (const item of previewItems) {
      totalByStatus[item.status]++;
    }

    return { items: previewItems, totalByStatus, pattern: pattern ?? '', createdAt: Date.now() };
  }

  /**
   * A folder is a book in this mode, so the rename refuses to land in a folder held by another
   * book, and holds back every renamed book that would share a new one, because which of them gets
   * there first depends on the reviewer's selection. Copies of one work are no exception, but the
   * preview names the other copy so the reviewer can merge them.
   *
   * The library root is not a book's folder, so copies of one work may meet there.
   */
  private async markFolderCollisions(libraryId: number, items: BulkRenamePreviewItem[], books: BulkRenameBookData[]): Promise<void> {
    const bookById = new Map(books.map((book) => [book.bookId, book]));
    const itemsByFolder = new Map<string, BulkRenamePreviewItem[]>();
    for (const item of items) {
      const book = bookById.get(item.bookId);
      if (item.status !== 'will_rename' || !item.newPath || !book) continue;
      const folder = dirname(item.newPath);
      if (folder === book.bookFolderPath) continue;
      const group = itemsByFolder.get(folder);
      if (group) group.push(item);
      else itemsByFolder.set(folder, [item]);
    }
    if (itemsByFolder.size === 0) return;

    const owners = await this.fileRenameRepo.findFolderOwners(libraryId, [...itemsByFolder.keys()]);
    const identityOf = (bookId: number): WorkIdentity => {
      const book = bookById.get(bookId)!;
      return { title: book.metadata.title, primaryAuthor: book.authors[0] ?? null };
    };
    const isBookFolder = (folder: string, item: BulkRenamePreviewItem): boolean => {
      const book = bookById.get(item.bookId)!;
      return resolveSingleFileBookPath(item.newPath!, book.libraryFolderPath, book.organizationMode) === folder;
    };
    const holdBack = (item: BulkRenamePreviewItem, reason: string, copyBookId?: number): void => {
      item.status = 'collision';
      item.reason = reason;
      if (copyBookId !== undefined) item.copyBookId = copyBookId;
    };

    for (const [folder, group] of itemsByFolder) {
      const ownFolder = isBookFolder(folder, group[0]);
      const owner = owners.get(folder);
      if (owner) {
        for (const item of group) {
          if (!isSameWork(identityOf(item.bookId), owner)) holdBack(item, 'Target folder belongs to another book');
          else if (ownFolder) holdBack(item, COPY_IN_FOLDER_REASON, owner.bookId);
        }
        continue;
      }

      if (group.length < 2) continue;
      const first = identityOf(group[0].bookId);
      const oneWork = group.every((item, index) => index === 0 || isSameWork(identityOf(item.bookId), first));
      if (oneWork && !ownFolder) continue;

      const copiesByWork = new Map<string, number[]>();
      for (const item of group) {
        const key = workKey(identityOf(item.bookId));
        if (key === null) continue;
        const copies = copiesByWork.get(key);
        if (copies) copies.push(item.bookId);
        else copiesByWork.set(key, [item.bookId]);
      }

      for (const item of group) {
        const key = workKey(identityOf(item.bookId));
        const otherCopy = ownFolder && key !== null ? copiesByWork.get(key)?.find((bookId) => bookId !== item.bookId) : undefined;
        holdBack(item, otherCopy === undefined ? 'Multiple books would resolve to the same folder' : COPY_IN_FOLDER_REASON, otherCopy);
      }
    }
  }

  private computePreviewItem(book: BulkRenameBookData, pattern: string | null, sanitizeForCrossPlatform: boolean): BulkRenamePreviewItem {
    const baseItem: BulkRenamePreviewItem = {
      bookId: book.bookId,
      title: book.title ?? 'Untitled',
      currentPath: book.absolutePath,
      newPath: null,
      status: 'unchanged',
    };

    if (!pattern) {
      return { ...baseItem, status: 'no_pattern', reason: 'No naming pattern configured' };
    }

    try {
      // Fall back to the primary file alone when a book somehow has no file rows, so the preview
      // still resolves rather than silently reporting every book as unchanged.
      const files =
        book.files.length > 0
          ? book.files
          : [{ id: book.primaryFileId, absolutePath: book.absolutePath, format: book.format, role: 'content', sortOrder: null }];

      const targets = resolveBookFileTargets({
        primaryFileId: book.primaryFileId,
        files,
        metadata: book.metadata,
        authors: book.authors,
        narrators: book.narrators,
        libraryName: book.libraryName,
        libraryFolderPath: book.libraryFolderPath,
        bookFolderPath: book.bookFolderPath,
        organizationMode: book.organizationMode,
        pattern,
        sanitizeForCrossPlatform,
      });

      const targetPath = targets.get(book.primaryFileId) ?? null;

      if (!targetPath) {
        return { ...baseItem, status: 'no_pattern', reason: 'Pattern resolved to empty' };
      }

      if (targetPath === book.absolutePath) {
        return { ...baseItem, newPath: targetPath, status: 'unchanged' };
      }

      const occupied = findSiblingOccupiedTarget(files, targets);
      if (occupied) {
        return {
          ...baseItem,
          newPath: targetPath,
          status: 'collision',
          reason: 'Renaming would overwrite another file in this book',
        };
      }

      return { ...baseItem, newPath: targetPath, status: 'will_rename' };
    } catch (err) {
      return { ...baseItem, status: 'error', reason: getErrorMessage(err) };
    }
  }

  private async notifyCompletion(userId: number, libraryId: number, succeeded: number, failed: number): Promise<void> {
    const type = failed > 0 ? NotificationType.BulkRenameFailed : NotificationType.BulkRenameCompleted;
    const title = failed > 0 ? 'Bulk rename completed with errors' : 'Bulk rename completed';
    const message = `${succeeded} renamed, ${failed} failed`;

    await this.notificationService
      .notify({
        type,
        title,
        message,
        scope: { kind: 'user', userId },
        meta: { libraryId, succeeded, failed },
        facts: { succeeded, failed },
      })
      .catch(() => {});
  }

  private async notifyFailure(userId: number, libraryId: number, error: string): Promise<void> {
    await this.notificationService
      .notify({
        type: NotificationType.BulkRenameFailed,
        title: 'Bulk rename failed',
        message: error.slice(0, 200),
        scope: { kind: 'user', userId },
        meta: { libraryId },
      })
      .catch(() => {});
  }
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
