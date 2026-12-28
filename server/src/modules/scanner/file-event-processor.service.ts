import { Injectable, Logger, Optional } from '@nestjs/common';
import { stat } from 'fs/promises';
import type { BigIntStats } from 'fs';
import { dirname, relative } from 'path';
import { buildPathExcludeMatcher, walkDirectoryTree, type PathExcludeMatcher } from '../../common/fs-walk.utils';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { pathsReferToSameEntry } from '../../common/utils/path-identity.utils';
import { selectPrimaryFile } from '../../common/utils/primary-file-selection.utils';

import { BookConsolidationService } from '../book-consolidation/book-consolidation.service';
import { BookCoverStore } from '../book-cover-store/book-cover-store.service';
import { CoverSlotReconciler } from '../metadata/cover-slot-reconciler.service';
import { classifyFile, DEFAULT_FORMAT_PRIORITY } from './lib/classify';
import { computeFileHash } from './lib/hash';
import { isRecordedFile } from './lib/recorded-file';
import { ScannerRepository } from './scanner.repository';
import { inspectEpubMediaOverlayFields } from '../reader/epub/epub-media-overlay-capability';

export type FileEventResult =
  | { type: 'book-missing'; libraryId: number; bookIds: number[] }
  | { type: 'book-restored'; libraryId: number; bookIds: number[] }
  | { type: 'book-moved'; libraryId: number; bookIds: number[]; previousRelPaths?: ReadonlyMap<number, string | null> }
  | { type: 'book-transferred'; fromLibraryId: number; toLibraryId: number; bookIds: number[] }
  | { type: 'scan-required'; scope: 'file' | 'directory' }
  | { type: 'noop' };

type FsStat = BigIntStats;

const DUPLICATE_MOVE_REPAIR_WINDOW_MS = 30 * 60 * 1000;

@Injectable()
export class FileEventProcessorService {
  private readonly logger = new Logger(FileEventProcessorService.name);

  constructor(
    private readonly scannerRepo: ScannerRepository,
    private readonly coverStore: BookCoverStore,
    private readonly consolidation: BookConsolidationService,
    @Optional() private readonly coverReconciler?: CoverSlotReconciler,
  ) {}

  private async inspectMediaOverlayFields(absolutePath: string, format: string | null) {
    return inspectEpubMediaOverlayFields(absolutePath, format, (err) => {
      const error = err instanceof Error ? err : new Error(String(err));
      this.logger.warn(
        `[scanner.file_event.media_overlay_capability] [fail] path="${sanitizeLogValue(absolutePath)}" errorClass=${error.constructor.name} error="${sanitizeLogValue(error.message)}" - EPUB media-overlay inspection failed`,
      );
    });
  }

  async handleUnlink(absolutePath: string, scopeLibraryId?: number, excludePath?: PathExcludeMatcher): Promise<FileEventResult> {
    const row = await this.scannerRepo.findBookFileByAbsolutePath(absolutePath, scopeLibraryId);
    if (!row) return { type: 'noop' };

    const { file, libraryId: rowLibraryId, primaryFileId } = row;

    const shouldReevaluate =
      file.id === primaryFileId ||
      // Legacy/inconsistent rows may have NULL primary_file_id while content files still exist.
      // Re-elect on content deletion so books do not get stuck without a selected file.
      (primaryFileId == null && file.role === 'content');

    if (!shouldReevaluate) {
      await this.scannerRepo.deleteBookFile(file.id);
      if (file.role === 'content') void this.coverReconciler?.enqueue([file.bookId], { filesChanged: true });
      this.logger.log(
        `[scanner.file_event.unlink] [end] libraryId=${rowLibraryId} bookId=${file.bookId} path="${sanitizeLogValue(absolutePath)}" action=remove_non_selected - non-selected file removed`,
      );
      return { type: 'noop' };
    }

    const allFiles = await this.scannerRepo.findBookFilesByBookId(file.bookId);
    const remaining = allFiles.filter((f) => f.id !== file.id);
    const remainingContent = remaining
      .filter((f) => f.role === 'content' && !excludePath?.(f.absolutePath))
      .map((f) => ({
        id: f.id,
        format: f.format,
        sizeBytes: f.sizeBytes,
        mediaOverlayAvailable: f.mediaOverlayAvailable,
      }));

    if (remainingContent.length === 0) {
      // Keep the file record so inode-based rename detection in handleCreate still works.
      // If the file was truly deleted (not renamed), the next full scan will prune it.
      await this.scannerRepo.updateBookPrimaryFile(file.bookId, null);
      await this.scannerRepo.markBooksAsMissing([file.bookId]);
      const moved = await this.tryResolveDuplicateMove(file.bookId, file.id, excludePath);
      if (moved) return moved;
      this.logger.log(
        `[scanner.file_event.unlink] [end] libraryId=${rowLibraryId} bookId=${file.bookId} path="${sanitizeLogValue(absolutePath)}" action=mark_missing_selected_removed - selected content file removed`,
      );
      return { type: 'book-missing', libraryId: rowLibraryId, bookIds: [file.bookId] };
    }

    await this.scannerRepo.deleteBookFile(file.id);

    const settings = await this.scannerRepo.findLibrarySettings(rowLibraryId);
    const formatPriority = settings?.formatPriority ?? DEFAULT_FORMAT_PRIORITY;

    const winner = this.pickPrimaryFile(remainingContent, formatPriority);
    await this.scannerRepo.updateBookPrimaryFile(file.bookId, winner?.id ?? null);
    this.logger.log(
      `[scanner.file_event.unlink] [end] libraryId=${rowLibraryId} bookId=${file.bookId} path="${sanitizeLogValue(absolutePath)}" action=reselect_primary format=${winner?.format ?? 'unknown'} - primary file re-selected`,
    );
    return { type: 'book-restored', libraryId: rowLibraryId, bookIds: [file.bookId] };
  }

  async handleUnlinkDir(absolutePath: string, scopeLibraryId?: number, excludePath?: PathExcludeMatcher): Promise<FileEventResult> {
    const matched = (await this.scannerRepo.findBooksByFolderPath(absolutePath, scopeLibraryId)).filter((book) => !excludePath?.(book.folderPath));
    if (matched.length === 0) return { type: 'noop' };

    const bookIds = matched.map((b) => b.id);
    const matchedLibraryId = matched[0].libraryId;

    await this.scannerRepo.markBooksAsMissing(bookIds);

    this.logger.log(
      `[scanner.file_event.unlink_dir] [end] libraryId=${matchedLibraryId} path="${sanitizeLogValue(absolutePath)}" missingCount=${bookIds.length} - books marked missing for removed folder`,
    );
    return { type: 'book-missing', libraryId: matchedLibraryId, bookIds };
  }

  async handleCreate(absolutePath: string, scopeLibraryId?: number, excludePath?: PathExcludeMatcher): Promise<FileEventResult> {
    const fileStat = await stat(absolutePath, { bigint: true }).catch(() => null);
    if (!fileStat) return { type: 'noop' };

    if (fileStat.isDirectory()) return this.handleCreateDir(absolutePath, scopeLibraryId, excludePath);

    const { role, format } = classifyFile(absolutePath);
    if (role === 'cover') return this.handleFolderImageChange(absolutePath, scopeLibraryId);
    if (role !== 'content') return { type: 'noop' };

    const existing = await this.scannerRepo.findBookFileByAbsolutePath(absolutePath, scopeLibraryId);
    if (existing) {
      const currentRelPath = relative(existing.libraryFolderPath, absolutePath);
      // Check the file's own book first before searching for any missing book
      const ownBook = await this.scannerRepo.findBookById(existing.file.bookId);
      if (ownBook?.status === 'missing') {
        await this.scannerRepo.updateBookFile(existing.file.id, {
          ...this.statToFileInfo(fileStat),
          relPath: currentRelPath,
          ...(await this.inspectMediaOverlayFields(absolutePath, format)),
        });
        await this.refreshPrimaryFile(ownBook.id, existing.libraryId, excludePath);
        await this.scannerRepo.markBooksAsPresent([ownBook.id]);
        this.logger.log(
          `[scanner.file_event.create] [end] libraryId=${existing.libraryId} bookId=${ownBook.id} path="${sanitizeLogValue(absolutePath)}" action=restore_own_book - own book restored`,
        );
        return { type: 'book-restored', libraryId: existing.libraryId, bookIds: [ownBook.id] };
      }

      // Own book isn't missing - fall through to folder-level missing book search
      const book =
        (await this.scannerRepo.findMissingBookByFolderPath(dirname(absolutePath), scopeLibraryId)) ??
        (await this.scannerRepo.findMissingBookByFolderPath(absolutePath, scopeLibraryId));
      if (!book) {
        if (!this.fileStateMatches(existing.file, fileStat)) return { type: 'scan-required', scope: 'file' };
        if (existing.file.relPath !== currentRelPath) {
          await this.scannerRepo.updateBookFile(existing.file.id, { relPath: currentRelPath });
        }
        return { type: 'noop' };
      }

      await this.scannerRepo.updateBookFile(existing.file.id, {
        ...this.statToFileInfo(fileStat),
        relPath: currentRelPath,
        ...(await this.inspectMediaOverlayFields(absolutePath, format)),
      });
      await this.refreshPrimaryFile(book.id, book.libraryId, excludePath);
      await this.scannerRepo.markBooksAsPresent([book.id]);
      this.logger.log(
        `[scanner.file_event.create] [end] libraryId=${book.libraryId} bookId=${book.id} path="${sanitizeLogValue(absolutePath)}" action=restore_existing_file - book restored`,
      );
      return { type: 'book-restored', libraryId: book.libraryId, bookIds: [book.id] };
    }

    const folderPath = dirname(absolutePath);
    const book =
      (await this.scannerRepo.findMissingBookByFolderPath(folderPath, scopeLibraryId)) ??
      (await this.scannerRepo.findMissingBookByFolderPath(absolutePath, scopeLibraryId));
    if (book) {
      const libraryFolderPath = await this.scannerRepo.findLibraryFolderPath(book.libraryFolderId);
      try {
        await this.scannerRepo.createBookFile({
          bookId: book.id,
          libraryFolderId: book.libraryFolderId,
          absolutePath,
          relPath: libraryFolderPath ? relative(libraryFolderPath, absolutePath) : undefined,
          ...this.statToFileInfo(fileStat),
          fileHash: await computeFileHash(absolutePath),
          format,
          role: 'content',
          ...(await this.inspectMediaOverlayFields(absolutePath, format)),
        });
      } catch (err) {
        // The folder's own event can move a record onto this path first; a scan then settles the book.
        if (!(await this.scannerRepo.findBookFileByAbsolutePath(absolutePath))) throw err;
        return { type: 'scan-required', scope: 'file' };
      }

      await this.refreshPrimaryFile(book.id, book.libraryId, excludePath);
      await this.scannerRepo.markBooksAsPresent([book.id]);
      this.logger.log(
        `[scanner.file_event.create] [end] libraryId=${book.libraryId} bookId=${book.id} path="${sanitizeLogValue(absolutePath)}" action=restore_new_file_row - book restored`,
      );
      return { type: 'book-restored', libraryId: book.libraryId, bookIds: [book.id] };
    }

    // Before falling through to detectMovedFile (which may steal this file
    // for the wrong book), check if the inode belongs to a file already tracked by a
    // book at this folder path. This handles atomic-save patterns where an editor writes
    // a new inode for the same logical file.
    const ino = fileStat.ino;
    if (ino !== 0n) {
      const folderPath = dirname(absolutePath);
      const ownBook =
        (await this.scannerRepo.findMissingBookByFolderPath(folderPath, scopeLibraryId)) ??
        (await this.scannerRepo.findMissingBookByFolderPath(absolutePath, scopeLibraryId));
      if (ownBook) {
        const ownFiles = await this.scannerRepo.findBookFilesByBookId(ownBook.id);
        const matchingFile = ownFiles.find((f) => f.absolutePath === absolutePath);
        if (matchingFile) {
          await this.scannerRepo.updateBookFile(matchingFile.id, {
            ...this.statToFileInfo(fileStat),
            format,
            role: 'content',
            ...(await this.inspectMediaOverlayFields(absolutePath, format)),
          });
          await this.refreshPrimaryFile(ownBook.id, ownBook.libraryId, excludePath);
          await this.scannerRepo.markBooksAsPresent([ownBook.id]);
          this.logger.log(
            `[scanner.file_event.create] [end] libraryId=${ownBook.libraryId} bookId=${ownBook.id} path="${sanitizeLogValue(absolutePath)}" action=restore_own_book_by_path - own book restored by path match`,
          );
          return { type: 'book-restored', libraryId: ownBook.libraryId, bookIds: [ownBook.id] };
        }
      }
    }

    const moveResult = await this.detectMovedFile(absolutePath, fileStat, scopeLibraryId);
    return moveResult.type === 'noop' ? { type: 'scan-required', scope: 'file' } : moveResult;
  }

  /**
   * A folder image can fill an empty cover slot or replace one that came from a folder image, so a
   * new or edited one inside a known book folder is registered by rescanning that folder.
   */
  private async handleFolderImageChange(absolutePath: string, scopeLibraryId?: number): Promise<FileEventResult> {
    const folderPath = dirname(absolutePath);
    const books = await this.scannerRepo.findBooksByFolderPath(folderPath, scopeLibraryId);
    return books.some((book) => book.folderPath === folderPath && book.status !== 'missing')
      ? { type: 'scan-required', scope: 'file' }
      : { type: 'noop' };
  }

  async reconcileMissingBooks(libraryIds: number[]): Promise<FileEventResult[]> {
    const event = 'scanner.file_event.reconcile_missing';
    const startedAt = Date.now();
    const libraryIdsLabel = `[${libraryIds.join(',')}]`;
    this.logger.log(`[${event}] [start] libraryCount=${libraryIds.length} libraryIds=${libraryIdsLabel} - missing book reconcile started`);
    try {
      const missing = await this.scannerRepo.findMissingBooksForLibraries(libraryIds);
      if (missing.length === 0) {
        this.logger.log(
          `[${event}] [end] libraryCount=${libraryIds.length} libraryIds=${libraryIdsLabel} durationMs=${Date.now() - startedAt} candidateCount=0 restoredCount=0 - missing book reconcile completed`,
        );
        return [];
      }

      const settingsCache = new Map<number, { formatPriority: string[]; excludePatterns: string[] }>();
      const matchers = new Map<number, PathExcludeMatcher>();
      const results: FileEventResult[] = [];
      for (const book of missing) {
        let cached = settingsCache.get(book.libraryId);
        if (!cached) {
          const settings = await this.scannerRepo.findLibrarySettings(book.libraryId);
          cached = { formatPriority: settings?.formatPriority ?? DEFAULT_FORMAT_PRIORITY, excludePatterns: settings?.excludePatterns ?? [] };
          settingsCache.set(book.libraryId, cached);
        }
        let excludePath = matchers.get(book.libraryFolderId);
        if (!excludePath) {
          excludePath = buildPathExcludeMatcher(book.libraryFolderPath, cached.excludePatterns);
          matchers.set(book.libraryFolderId, excludePath);
        }
        if (excludePath(book.folderPath)) continue;
        const result =
          (await this.tryResolveDuplicateMove(book.id, undefined, excludePath)) ??
          (await this.tryRestoreBook(book, cached.formatPriority, excludePath));
        if (result.type !== 'noop') results.push(result);
      }

      this.logger.log(
        `[${event}] [end] libraryCount=${libraryIds.length} libraryIds=${libraryIdsLabel} durationMs=${Date.now() - startedAt} candidateCount=${missing.length} restoredCount=${results.length} - missing book reconcile completed`,
      );
      return results;
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${event}] [fail] libraryCount=${libraryIds.length} libraryIds=${libraryIdsLabel} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - missing book reconcile failed`,
      );
      throw err;
    }
  }

  private async tryRestoreBook(
    book: { id: number; libraryId: number },
    cachedFormatPriority?: string[],
    excludePath?: PathExcludeMatcher,
  ): Promise<FileEventResult> {
    const files = (await this.scannerRepo.findBookFilesByBookId(book.id))
      .filter((f) => f.role === 'content' && !excludePath?.(f.absolutePath))
      .map((f) => ({
        id: f.id,
        absolutePath: f.absolutePath,
        format: f.format,
        sizeBytes: f.sizeBytes,
        mediaOverlayAvailable: f.mediaOverlayAvailable,
      }));
    const existingContent: ((typeof files)[number] & { stat: FsStat })[] = [];

    for (const file of files) {
      const s = await stat(file.absolutePath, { bigint: true }).catch(() => null);
      if (!s || !s.isFile()) continue;
      existingContent.push({ ...file, stat: s });
    }

    if (existingContent.length === 0) return { type: 'noop' };

    for (const file of existingContent) {
      const mediaOverlayFields = await this.inspectMediaOverlayFields(file.absolutePath, file.format);
      await this.scannerRepo.updateBookFile(file.id, {
        ...this.statToFileInfo(file.stat),
        ...mediaOverlayFields,
      });
      file.mediaOverlayAvailable = mediaOverlayFields.mediaOverlayAvailable;
    }

    // Use cached formatPriority when available
    const formatPriority =
      cachedFormatPriority ?? (await this.scannerRepo.findLibrarySettings(book.libraryId))?.formatPriority ?? DEFAULT_FORMAT_PRIORITY;
    const winner = this.pickPrimaryFile(existingContent, formatPriority);

    await this.scannerRepo.updateBookPrimaryFile(book.id, winner?.id ?? null);
    await this.scannerRepo.markBooksAsPresent([book.id]);
    this.logger.log(
      `[scanner.file_event.restore_missing] [end] libraryId=${book.libraryId} bookId=${book.id} path="${sanitizeLogValue(winner?.absolutePath ?? existingContent[0].absolutePath)}" - missing book restored`,
    );
    return { type: 'book-restored', libraryId: book.libraryId, bookIds: [book.id] };
  }

  private async tryResolveDuplicateMove(bookId: number, preferredFileId?: number, excludePath?: PathExcludeMatcher): Promise<FileEventResult | null> {
    const sourceBook = await this.scannerRepo.findBookById(bookId);
    if (!sourceBook || sourceBook.status !== 'missing') return null;

    const sourceUpdatedAt = this.toTimestamp(sourceBook.updatedAt);
    if (!sourceUpdatedAt) return null;

    const sourceFiles = (await this.scannerRepo.findBookFilesByBookId(bookId))
      .filter((file) => file.role === 'content' && file.fileHash && file.relPath && !excludePath?.(file.absolutePath))
      .sort((a, b) => Number(b.id === preferredFileId) - Number(a.id === preferredFileId));

    for (const sourceFile of sourceFiles) {
      const sourceExists = await this.pathIsFile(sourceFile.absolutePath);
      if (sourceExists) continue;

      const candidates = await this.scannerRepo.findPresentDuplicateBookFilesByHash(sourceFile.fileHash!, bookId);
      const viable: typeof candidates = [];
      for (const candidate of candidates) {
        if (candidate.file.relPath !== sourceFile.relPath) continue;
        if (candidate.file.absolutePath === sourceFile.absolutePath) continue;
        if (!this.isWithinMoveWindow(sourceUpdatedAt, candidate.bookAddedAt)) continue;
        if (!(await this.pathIsFile(candidate.file.absolutePath))) continue;
        viable.push(candidate);
      }

      if (viable.length !== 1) continue;

      const candidate = viable[0]!;
      const moved = await this.scannerRepo.replaceDuplicateBookWithMovedBook({
        sourceBookId: bookId,
        sourceFileId: sourceFile.id,
        duplicateBookId: candidate.bookId,
        duplicateFileId: candidate.file.id,
        // A duplicate someone already read or shelved keeps that data on the moved book.
        absorbDuplicate: (tx) =>
          this.consolidation.absorbDuplicate(tx, {
            targetBookId: bookId,
            duplicateBookId: candidate.bookId,
            incomingFiles: [{ fileId: sourceFile.id, absolutePath: candidate.file.absolutePath }],
            mergedByUserId: null,
          }),
      });
      if (!moved) continue;
      await this.coverStore.removeCoverDirectory(moved.duplicateBookId).catch(() => undefined);

      this.logger.log(
        `[scanner.file_event.duplicate_move] [end] libraryId=${moved.libraryId} bookId=${bookId} duplicateBookId=${moved.duplicateBookId} from="${sanitizeLogValue(sourceFile.absolutePath)}" to="${sanitizeLogValue(candidate.file.absolutePath)}" - duplicate import reconciled as moved book`,
      );
      if (sourceBook.libraryId !== moved.libraryId) {
        return { type: 'book-transferred', fromLibraryId: sourceBook.libraryId, toLibraryId: moved.libraryId, bookIds: [bookId] };
      }
      return { type: 'book-moved', libraryId: moved.libraryId, bookIds: [bookId] };
    }

    return null;
  }

  private async detectMovedFile(newAbsolutePath: string, fileStat: FsStat, scopeLibraryId?: number): Promise<FileEventResult> {
    const ino = fileStat.ino;
    if (ino === 0n) return { type: 'noop' };

    const match = await this.scannerRepo.findBookFileWithContextByIno(ino, scopeLibraryId);
    if (!match || match.file.absolutePath === newAbsolutePath) return { type: 'noop' };

    const { file, libraryId: rowLibraryId, folderPath: oldFolderPath, libraryFolderPath } = match;

    // Partial move guard - for multi-file books, verify the old file is
    // actually gone before reassigning. During a folder move, multiple events fire
    // and some files may not have been unlinked yet.
    let oldFileStillExists = await stat(file.absolutePath).then(
      (s) => s.isFile(),
      () => false,
    );
    if (oldFileStillExists && (await pathsReferToSameEntry(file.absolutePath, newAbsolutePath))) {
      oldFileStillExists = false;
    }
    if (oldFileStillExists) {
      this.logger.log(
        `[scanner.file_event.move] [end] libraryId=${rowLibraryId} bookId=${file.bookId} from="${sanitizeLogValue(file.absolutePath)}" to="${sanitizeLogValue(newAbsolutePath)}" action=skip_old_still_exists - old file still exists, deferring to scan`,
      );
      return { type: 'noop' };
    }

    const settings = await this.scannerRepo.findLibrarySettings(rowLibraryId);
    const newFolderPath =
      settings?.organizationMode === 'book_per_file'
        ? newAbsolutePath
        : dirname(newAbsolutePath) === libraryFolderPath
          ? newAbsolutePath
          : dirname(newAbsolutePath);
    if (newFolderPath !== oldFolderPath) {
      const targetBooks = await this.scannerRepo.findBooksByFolderPath(newFolderPath, rowLibraryId);
      const hasFolderCollision = targetBooks.some((book) => book.id !== file.bookId && book.folderPath === newFolderPath);
      if (hasFolderCollision) {
        this.logger.log(
          `[scanner.file_event.move] [end] libraryId=${rowLibraryId} bookId=${file.bookId} from="${sanitizeLogValue(file.absolutePath)}" to="${sanitizeLogValue(newAbsolutePath)}" action=defer_to_scan collisionFolder="${sanitizeLogValue(newFolderPath)}" - moved file deferred to folder scan`,
        );
        return { type: 'noop' };
      }
    }

    // Inside one book folder the inode is taken on its own, so a file edited as it was renamed keeps its record.
    const found = { absolutePath: newAbsolutePath, sizeBytes: Number(fileStat.size), mtime: fileStat.mtime };
    if (newFolderPath !== oldFolderPath && !(await isRecordedFile(file, found, computeFileHash))) {
      this.logger.log(
        `[scanner.file_event.move] [end] libraryId=${rowLibraryId} bookId=${file.bookId} from="${sanitizeLogValue(file.absolutePath)}" to="${sanitizeLogValue(newAbsolutePath)}" action=skip_reused_inode - same inode but not the same file`,
      );
      return { type: 'noop' };
    }

    const { format } = classifyFile(newAbsolutePath);
    try {
      await this.scannerRepo.updateBookFile(file.id, {
        absolutePath: newAbsolutePath,
        relPath: relative(libraryFolderPath, newAbsolutePath),
        ...this.statToFileInfo(fileStat),
        format,
        ...(await this.inspectMediaOverlayFields(newAbsolutePath, format)),
      });
    } catch (err) {
      // The file's own event can record this path while its folder's event is still moving a record onto it.
      if (!(await this.scannerRepo.findBookFileByAbsolutePath(newAbsolutePath))) throw err;
      return { type: 'noop' };
    }

    if (newFolderPath !== oldFolderPath) {
      await this.scannerRepo.updateBookFolderPath(file.bookId, newFolderPath);
    }

    await this.scannerRepo.markBooksAsPresent([file.bookId]);
    this.logger.log(
      `[scanner.file_event.move] [end] libraryId=${rowLibraryId} bookId=${file.bookId} from="${sanitizeLogValue(file.absolutePath)}" to="${sanitizeLogValue(newAbsolutePath)}" - moved file detected`,
    );
    return { type: 'book-moved', libraryId: rowLibraryId, bookIds: [file.bookId], previousRelPaths: new Map([[file.bookId, file.relPath]]) };
  }

  private statToFileInfo(s: FsStat): { ino: bigint; sizeBytes: number; mtime: Date } {
    return { ino: s.ino, sizeBytes: Number(s.size), mtime: s.mtime };
  }

  private fileStateMatches(file: { ino: bigint; sizeBytes: number | null; mtime: Date | null }, fileStat: FsStat): boolean {
    return file.ino === fileStat.ino && file.sizeBytes === Number(fileStat.size) && file.mtime?.getTime() === fileStat.mtime.getTime();
  }

  private async pathIsFile(path: string): Promise<boolean> {
    try {
      const s = await stat(path, { bigint: true });
      return s.isFile();
    } catch {
      return false;
    }
  }

  private isWithinMoveWindow(sourceUpdatedAt: number, candidateAddedAt: Date): boolean {
    const candidateTime = this.toTimestamp(candidateAddedAt);
    return candidateTime != null && Math.abs(sourceUpdatedAt - candidateTime) <= DUPLICATE_MOVE_REPAIR_WINDOW_MS;
  }

  private toTimestamp(value: Date | string): number | null {
    const timestamp = value instanceof Date ? value.getTime() : new Date(value).getTime();
    return Number.isFinite(timestamp) ? timestamp : null;
  }

  private async detectMovedBooksInDir(dirPath: string, scopeLibraryId?: number, excludePath?: PathExcludeMatcher): Promise<FileEventResult> {
    const movedBookIds: number[] = [];
    const previousRelPaths = new Map<number, string | null>();
    const scan: { libraryId?: number; contentFound: boolean; required: boolean } = { contentFound: false, required: false };
    const knownBooks = await this.scannerRepo.findBooksByFolderPath(dirPath, scopeLibraryId);
    const knownFiles = await this.scannerRepo.findBookFilesByBookIds(knownBooks.map((book) => book.id));
    const knownFileByPath = new Map(knownFiles.map((file) => [file.absolutePath, file]));

    // Move detection mutates ownership by inode, so process directories in sequence.
    try {
      await walkDirectoryTree(dirPath, {
        excludePath,
        concurrencyLimit: 1,
        visit: async ({ filePaths }) => {
          for (const fullPath of filePaths) {
            const { role } = classifyFile(fullPath);
            if (role !== 'content') continue;
            scan.contentFound = true;

            const s = await stat(fullPath, { bigint: true }).catch(() => null);
            if (!s) {
              scan.required = true;
              continue;
            }

            const existing = knownFileByPath.get(fullPath);
            if (existing) {
              if (!this.fileStateMatches(existing, s)) scan.required = true;
              continue;
            }

            const result = await this.detectMovedFile(fullPath, s, scopeLibraryId);
            if (result.type === 'book-moved') {
              movedBookIds.push(...result.bookIds);
              for (const [bookId, relPath] of result.previousRelPaths ?? []) previousRelPaths.set(bookId, relPath);
              scan.libraryId = result.libraryId;
            } else if (result.type === 'noop') {
              scan.required = true;
            }
          }
        },
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return { type: 'scan-required', scope: 'directory' };
    }

    if (movedBookIds.length === 0 || !scan.libraryId) {
      return !scan.contentFound || scan.required ? { type: 'scan-required', scope: 'directory' } : { type: 'noop' };
    }
    this.logger.log(
      `[scanner.file_event.move_dir] [end] libraryId=${scan.libraryId} dirPath="${sanitizeLogValue(dirPath)}" movedCount=${movedBookIds.length} - moved books detected in directory`,
    );
    return { type: 'book-moved', libraryId: scan.libraryId, bookIds: movedBookIds, previousRelPaths };
  }

  private pickPrimaryFile<T extends { id: number; format: string | null; sizeBytes: number | null; mediaOverlayAvailable?: boolean | null }>(
    files: T[],
    formatPriority: string[],
  ): T | null {
    return selectPrimaryFile(files, formatPriority, {
      allowZeroByteFallback: true,
    });
  }

  private async refreshPrimaryFile(bookId: number, libraryId: number, excludePath?: PathExcludeMatcher): Promise<void> {
    const files = (await this.scannerRepo.findBookFilesByBookId(bookId))
      .filter((f) => f.role === 'content' && !excludePath?.(f.absolutePath))
      .map((f) => ({
        id: f.id,
        format: f.format,
        sizeBytes: f.sizeBytes,
        mediaOverlayAvailable: f.mediaOverlayAvailable,
      }));
    const settings = await this.scannerRepo.findLibrarySettings(libraryId);
    const formatPriority = settings?.formatPriority ?? DEFAULT_FORMAT_PRIORITY;
    const winner = this.pickPrimaryFile(files, formatPriority);
    await this.scannerRepo.updateBookPrimaryFile(bookId, winner?.id ?? null);
  }

  private async handleCreateDir(absolutePath: string, scopeLibraryId?: number, excludePath?: PathExcludeMatcher): Promise<FileEventResult> {
    const missingBooks = await this.scannerRepo.findMissingBooksByFolderPath(absolutePath, scopeLibraryId);
    if (missingBooks.length > 0) {
      const restoredIds: number[] = [];
      const matchedLibraryId = missingBooks[0].libraryId;

      for (const book of missingBooks) {
        if (excludePath?.(book.folderPath)) continue;
        const result = await this.tryRestoreBook(book, undefined, excludePath);
        if (result.type !== 'noop') restoredIds.push(book.id);
      }

      if (restoredIds.length > 0) {
        this.logger.log(
          `[scanner.file_event.create_dir] [end] libraryId=${matchedLibraryId} path="${sanitizeLogValue(absolutePath)}" restoredCount=${restoredIds.length} - books restored for returned folder`,
        );
        return { type: 'book-restored', libraryId: matchedLibraryId, bookIds: restoredIds };
      }
    }

    return this.detectMovedBooksInDir(absolutePath, scopeLibraryId, excludePath);
  }
}
