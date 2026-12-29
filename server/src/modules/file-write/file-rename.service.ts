import { isInsideRoot } from '../../common/utils/file-move.utils';
import { PathService } from '../path/path.service';
import { libraryFilePolicy, READ_ONLY_LIBRARY_MESSAGE } from '../../common/services/library-file-policy';
import { ConflictException, Injectable, Logger, OnModuleDestroy, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { access, mkdir, readdir, rename as fsRename, rmdir } from 'fs/promises';
import { basename, dirname, extname, isAbsolute, join, normalize, relative, sep } from 'path';

import type { FileRenameResult } from '@bookorbit/types';
import { NotificationType, resolveUploadPath, sanitizePathSegment } from '@bookorbit/types';
import { SelfWriteRegistry } from '../../common/services/self-write-registry.service';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { pathsReferToSameEntry } from '../../common/utils/path-identity.utils';
import { resolveSingleFileBookPath } from '../../common/utils/book-path.utils';
import { AppSettingsService } from '../app-settings/app-settings.service';
import { BookConsolidationService } from '../book-consolidation/book-consolidation.service';
import type { BookCoverSlotRow } from '../book-cover-store/book-cover-store.repository';
import { BookCoverStore } from '../book-cover-store/book-cover-store.service';
import { CoverSlotReconciler } from '../metadata/cover-slot-reconciler.service';
import { NotificationService } from '../notification/notification.service';
import type { BookFilePathUpdate, BookRenameData } from './file-rename.repository';
import { FileRenameRepository } from './file-rename.repository';
import { FileLockService, bookOperationLockKey } from './file-lock.service';
import { buildPatternTokens } from '../../common/utils/pattern-tokens.utils';
import { isSameWork, resolveBookFileTargets } from './book-file-targets';

const FILE_RENAME_EVENT = 'file.rename';
const FILE_RENAME_ROLLBACK_EVENT = 'file.rename_rollback';
const DEFAULT_RENAME_DEBOUNCE_MS = 3_000;

export const RENAME_RELEVANT_FIELDS = new Set([
  'title',
  'authors',
  'seriesName',
  'seriesIndex',
  'publishedYear',
  'originalPublishedYear',
  'isbn10',
  'isbn13',
] as const);

type RenameBookFile = Awaited<ReturnType<FileRenameRepository['findAllBookFiles']>>[number];

@Injectable()
export class FileRenameService implements OnModuleDestroy {
  private readonly logger = new Logger(FileRenameService.name);
  private readonly debounceMs: number;
  private readonly debounceMap = new Map<number, NodeJS.Timeout>();
  private readonly scheduledRenameRuns = new Set<Promise<unknown>>();

  constructor(
    private readonly paths: PathService,
    private readonly renameRepo: FileRenameRepository,
    private readonly lockService: FileLockService,
    private readonly appSettings: AppSettingsService,
    private readonly notificationService: NotificationService,
    private readonly config: ConfigService,
    private readonly selfWriteRegistry: SelfWriteRegistry,
    private readonly coverStore: BookCoverStore,
    private readonly consolidation: BookConsolidationService,
    @Optional() private readonly coverReconciler?: CoverSlotReconciler,
  ) {
    this.debounceMs = resolvePositiveInteger(this.config.get('fileWrite.debounceMs'), DEFAULT_RENAME_DEBOUNCE_MS);
  }

  scheduleRename(bookId: number, userId: number): void {
    const existing = this.debounceMap.get(bookId);
    if (existing) clearTimeout(existing);

    const timer = setTimeout(() => {
      this.debounceMap.delete(bookId);
      const run = this.performRename(bookId, userId)
        .catch((err: Error) =>
          this.logger.warn(
            `[${FILE_RENAME_EVENT}] [fail] bookId=${bookId} userId=${userId} errorClass=${err.name} error="${sanitizeLogValue(err.message)}" - scheduled rename failed`,
          ),
        )
        .finally(() => {
          this.scheduledRenameRuns.delete(run);
        });
      this.scheduledRenameRuns.add(run);
    }, this.debounceMs);

    this.debounceMap.set(bookId, timer);
  }

  cancelPendingRename(bookId: number): void {
    const existing = this.debounceMap.get(bookId);
    if (existing) {
      clearTimeout(existing);
      this.debounceMap.delete(bookId);
    }
  }

  onModuleDestroy(): void {
    for (const timer of this.debounceMap.values()) clearTimeout(timer);
    this.debounceMap.clear();
  }

  async drainScheduledRenamesForTests(): Promise<void> {
    while (this.scheduledRenameRuns.size > 0) {
      await Promise.allSettled([...this.scheduledRenameRuns]);
    }
  }

  async performRename(bookId: number, userId: number, force = false, suppressNotification = false): Promise<FileRenameResult> {
    return this.lockService.withLock(bookOperationLockKey(bookId), () => this.performRenameLocked(bookId, userId, force, suppressNotification));
  }

  private async performRenameLocked(bookId: number, userId: number, force = false, suppressNotification = false): Promise<FileRenameResult> {
    const startedAt = Date.now();
    this.logger.log(`[${FILE_RENAME_EVENT}] [start] bookId=${bookId} userId=${userId} force=${force} - file rename started`);

    const data = await this.renameRepo.findBookRenameData(bookId);
    if (!data) {
      return this.logAndReturn(bookId, startedAt, { status: 'skipped', reason: 'book not found' });
    }

    if (libraryFilePolicy.isReadOnly(data.libraryId, data.readOnly)) {
      return this.logAndReturn(bookId, startedAt, { status: 'skipped', reason: READ_ONLY_LIBRARY_MESSAGE });
    }
    using _write = libraryFilePolicy.beginWrite(data.libraryId, data.readOnly);
    if (!data.fileRenameEnabled && !force) {
      return this.logAndReturn(bookId, startedAt, { status: 'skipped', reason: 'disabled' });
    }

    const pattern =
      data.fileNamingPattern ??
      (data.organizationMode === 'book_per_folder'
        ? await this.appSettings.getUploadPatternBookPerFolder()
        : await this.appSettings.getUploadPattern());

    if (!pattern) {
      return this.logAndReturn(bookId, startedAt, { status: 'skipped', reason: 'no pattern' });
    }

    const format = (data.file.format ?? extname(data.file.absolutePath).slice(1)).toLowerCase();
    const originalStem = basename(data.file.absolutePath, extname(data.file.absolutePath));
    const tokens = buildPatternTokens({
      metadata: data.metadata,
      authors: data.authors,
      narrators: data.narrators,
      originalStem,
      format,
      libraryName: data.libraryName,
      mediaOverlayAvailable: data.file.mediaOverlayAvailable,
    });
    const sanitizeForCrossPlatform = await this.appSettings.isCrossPlatformPathSanitizationEnabled();
    const resolvedRelPath = resolveUploadPath(pattern, tokens, format, { sanitizeForCrossPlatform });

    if (!resolvedRelPath) {
      return this.logAndReturn(bookId, startedAt, { status: 'skipped', reason: 'pattern resolved to empty' });
    }

    const currentAbsolutePath = data.file.absolutePath;
    const baseNewAbsolutePath = join(data.libraryFolderPath, resolvedRelPath);
    if (!isInsideRoot(data.libraryFolderPath, baseNewAbsolutePath)) {
      const reason = 'pattern resolved outside the library folder';
      this.logger.warn(
        `[${FILE_RENAME_EVENT}] [end] bookId=${bookId} userId=${userId} durationMs=${Date.now() - startedAt} status=skipped reason="${reason}" - rename skipped: ${reason}`,
      );
      return { status: 'skipped', reason, oldPath: data.file.absolutePath, newPath: baseNewAbsolutePath, durationMs: Date.now() - startedAt };
    }
    const currentFolderPath = data.bookFolderPath;
    const isBookPerFolder = data.organizationMode === 'book_per_folder';
    const bookHasOwnFolder = isBookPerFolder && currentFolderPath !== currentAbsolutePath;

    const allFiles = await this.renameRepo.findAllBookFiles(bookId);
    // Shared with the bulk rename preview so the preview can never promise a rename this refuses.
    const fileTargets = resolveBookFileTargets({
      primaryFileId: data.file.id,
      files: allFiles,
      metadata: data.metadata,
      authors: data.authors,
      narrators: data.narrators,
      libraryName: data.libraryName,
      libraryFolderPath: data.libraryFolderPath,
      bookFolderPath: currentFolderPath,
      organizationMode: data.organizationMode,
      pattern,
      sanitizeForCrossPlatform,
    });

    const newAbsolutePath = fileTargets.get(data.file.id) ?? baseNewAbsolutePath;
    const newFolderPath = dirname(newAbsolutePath);
    const newBookPath = isBookPerFolder ? resolveSingleFileBookPath(newAbsolutePath, data.libraryFolderPath, data.organizationMode) : newAbsolutePath;

    let pathUnchanged = newAbsolutePath === currentAbsolutePath;
    if (pathUnchanged) {
      for (const file of allFiles) {
        if (fileTargets.get(file.id) && fileTargets.get(file.id) !== file.absolutePath) {
          pathUnchanged = false;
          break;
        }
      }
    } else {
      pathUnchanged = false;
    }

    if (pathUnchanged) {
      return this.logAndReturn(bookId, startedAt, { status: 'skipped', reason: 'path unchanged' });
    }

    let mergeTargetBookId: number | null = null;
    if (isBookPerFolder && newBookPath === newFolderPath && newFolderPath !== currentFolderPath) {
      const owner = (await this.renameRepo.findFolderOwners(data.libraryId, [newFolderPath])).get(newFolderPath);
      if (owner && owner.bookId !== bookId) {
        const sameWork = isSameWork({ title: data.metadata.title, primaryAuthor: data.authors[0] ?? null }, owner);
        if (!sameWork || !(await this.pathExists(newFolderPath))) {
          const reason = 'target folder belongs to another book';
          this.logger.warn(
            `[${FILE_RENAME_EVENT}] [end] bookId=${bookId} userId=${userId} durationMs=${Date.now() - startedAt} status=skipped reason="${sanitizeLogValue(reason)}" ownerBookId=${owner.bookId} newFolder="${sanitizeLogValue(newFolderPath)}" - rename skipped: target folder belongs to another book`,
          );
          await this.notifyFailure(userId, bookId, `File rename skipped: ${reason}.`, suppressNotification);
          return { status: 'skipped', reason, oldPath: currentAbsolutePath, newPath: newAbsolutePath, durationMs: Date.now() - startedAt };
        }
        mergeTargetBookId = owner.bookId;
      }
    }

    const nestedFolderMove = bookHasOwnFolder && newFolderPath !== currentFolderPath && this.foldersAreNested(currentFolderPath, newFolderPath);
    const renamingFolder = bookHasOwnFolder && newFolderPath !== currentFolderPath && !nestedFolderMove;
    let moveIntoExistingFolder = false;

    if (renamingFolder) {
      if (await this.pathExists(newFolderPath)) {
        const sameFolder = await this.pathsReferToSameSource(currentFolderPath, newFolderPath, data.libraryFolderPath, sanitizeForCrossPlatform);
        if (!sameFolder) {
          moveIntoExistingFolder = true;

          const existingTargetPath = await this.findExistingTargetFilePath(allFiles, fileTargets, data.libraryFolderPath, sanitizeForCrossPlatform);
          if (existingTargetPath) {
            const reason = 'target path already exists on disk';
            this.logger.warn(
              `[${FILE_RENAME_EVENT}] [end] bookId=${bookId} userId=${userId} durationMs=${Date.now() - startedAt} status=skipped reason="${sanitizeLogValue(reason)}" newPath="${sanitizeLogValue(existingTargetPath)}" - rename skipped: target already exists on disk`,
            );
            await this.notifyFailure(userId, bookId, `File rename skipped: ${reason}.`, suppressNotification);
            return { status: 'skipped', reason, oldPath: currentAbsolutePath, newPath: newAbsolutePath, durationMs: Date.now() - startedAt };
          }
        }
      }
    } else {
      const existingTargetPath = await this.findExistingTargetFilePath(allFiles, fileTargets, data.libraryFolderPath, sanitizeForCrossPlatform);
      if (existingTargetPath) {
        const reason = 'target path already exists on disk';
        this.logger.warn(
          `[${FILE_RENAME_EVENT}] [end] bookId=${bookId} userId=${userId} durationMs=${Date.now() - startedAt} status=skipped reason="${sanitizeLogValue(reason)}" newPath="${sanitizeLogValue(existingTargetPath)}" - rename skipped: target already exists on disk`,
        );
        await this.notifyFailure(userId, bookId, `File rename skipped: ${reason}.`, suppressNotification);
        return { status: 'skipped', reason, oldPath: currentAbsolutePath, newPath: newAbsolutePath, durationMs: Date.now() - startedAt };
      }
    }

    for (const file of allFiles) {
      const targetPath = fileTargets.get(file.id)!;
      if (targetPath !== file.absolutePath) {
        const pathTaken = await this.renameRepo.checkPathTakenByOtherBook(targetPath, bookId);
        if (pathTaken) {
          this.logger.warn(
            `[${FILE_RENAME_EVENT}] [end] bookId=${bookId} userId=${userId} durationMs=${Date.now() - startedAt} status=skipped reason="collision" newPath="${sanitizeLogValue(targetPath)}" - rename skipped: path already taken`,
          );
          await this.notifyFailure(userId, bookId, 'File rename skipped: target path already taken by another book.', suppressNotification);
          return {
            status: 'skipped',
            reason: 'collision',
            oldPath: currentAbsolutePath,
            newPath: newAbsolutePath,
            durationMs: Date.now() - startedAt,
          };
        }
      }
    }

    const participants = [currentFolderPath, newFolderPath, ...allFiles.map((file) => file.absolutePath), ...fileTargets.values()];
    using _paths = await this.paths.beginFileWrites(participants, [data.libraryId], true);
    const suppressPaths = this.buildSuppressedRenamePaths(allFiles, fileTargets, currentFolderPath, newFolderPath, data.libraryFolderPath);
    this.selfWriteRegistry.begin(suppressPaths);
    try {
      if (mergeTargetBookId !== null) {
        const targetBookId = mergeTargetBookId;
        // The lock is not re-entrant and this rename already holds its own book's, so waiting for
        // the target's could deadlock against a merge that took the two in the other order.
        const merging = this.lockService.tryWithLock(bookOperationLockKey(targetBookId), () =>
          this.mergeBookIntoExistingFolder(
            allFiles,
            bookId,
            userId,
            data,
            currentFolderPath,
            newFolderPath,
            fileTargets,
            targetBookId,
            sanitizeForCrossPlatform,
          ),
        );
        if (!merging) throw new ConflictException('The book that owns the target folder is busy. Try the rename again shortly.');
        await merging;
      } else if (bookHasOwnFolder && newFolderPath !== currentFolderPath) {
        if (moveIntoExistingFolder) {
          await this.renameBookIntoExistingFolder(allFiles, bookId, data, currentFolderPath, newFolderPath, fileTargets, sanitizeForCrossPlatform);
        } else {
          await this.renameBookWithFolder(allFiles, bookId, data, currentFolderPath, newFolderPath, fileTargets, sanitizeForCrossPlatform);
        }
      } else {
        await this.renameBookFilesOnly(allFiles, bookId, data, fileTargets, newBookPath, sanitizeForCrossPlatform);
      }
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : 'Error';
      const errorMessage = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.warn(
        `[${FILE_RENAME_EVENT}] [fail] bookId=${bookId} userId=${userId} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - file rename failed`,
      );
      await this.notifyFailure(userId, bookId, err instanceof Error ? err.message : String(err), suppressNotification);
      return { status: 'failed', reason: errorMessage, oldPath: currentAbsolutePath, newPath: newAbsolutePath, durationMs: Date.now() - startedAt };
    } finally {
      this.selfWriteRegistry.end(suppressPaths);
    }

    this.logger.log(
      `[${FILE_RENAME_EVENT}] [end] bookId=${bookId} userId=${userId} durationMs=${Date.now() - startedAt} status=success oldPath="${sanitizeLogValue(currentAbsolutePath)}" newPath="${sanitizeLogValue(newAbsolutePath)}" - file rename completed`,
    );

    await this.notifySuccess(userId, bookId, currentAbsolutePath, newAbsolutePath, suppressNotification);
    return { status: 'success', oldPath: currentAbsolutePath, newPath: newAbsolutePath, durationMs: Date.now() - startedAt };
  }

  private buildSuppressedRenamePaths(
    files: RenameBookFile[],
    fileTargets: Map<number, string>,
    currentFolderPath: string,
    newFolderPath: string,
    libraryFolderPath: string,
  ): string[] {
    const libraryRoot = normalize(libraryFolderPath);
    const paths = new Set<string>();
    const addPath = (path: string): boolean => {
      const normalizedPath = normalize(path);
      const relativePath = relative(libraryRoot, normalizedPath);
      if (relativePath === '' || relativePath === '..' || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) return false;
      paths.add(normalizedPath);
      return true;
    };
    const addParentPaths = (path: string) => {
      let parent = dirname(normalize(path));
      while (parent !== libraryRoot) {
        if (!addPath(parent)) return;
        const next = dirname(parent);
        if (next === parent) return;
        parent = next;
      }
    };

    addPath(currentFolderPath);
    addPath(newFolderPath);
    for (const file of files) {
      addPath(file.absolutePath);
      addParentPaths(file.absolutePath);
    }
    for (const targetPath of fileTargets.values()) {
      addPath(targetPath);
      addParentPaths(targetPath);
    }
    return [...paths];
  }

  private async renameBookFilesOnly(
    allFiles: RenameBookFile[],
    bookId: number,
    data: BookRenameData,
    fileTargets: Map<number, string>,
    nextBookFolderPath: string,
    sanitizeForCrossPlatform: boolean,
  ): Promise<void> {
    const updates: BookFilePathUpdate[] = allFiles.map((file) => {
      const newPath = fileTargets.get(file.id)!;
      return {
        id: file.id,
        absolutePath: newPath,
        relPath: relative(data.libraryFolderPath, newPath),
      };
    });

    await this.renameRepo.applyFolderRename(bookId, updates, nextBookFolderPath);

    const moved: Array<{ from: string; to: string }> = [];
    try {
      for (const file of allFiles) {
        const newPath = fileTargets.get(file.id)!;
        if (newPath !== file.absolutePath) {
          await mkdir(dirname(newPath), { recursive: true });
          const movedFrom = await this.lockService.withLock(file.absolutePath, () =>
            this.renamePath(file.absolutePath, newPath, data.libraryFolderPath, sanitizeForCrossPlatform),
          );
          moved.push({ from: movedFrom, to: newPath });
        }
      }
    } catch (error) {
      for (const { from, to } of [...moved].reverse()) {
        try {
          await fsRename(to, from);
        } catch (rollbackError) {
          this.logRollbackFailure(bookId, error, rollbackError);
        }
      }
      const oldUpdates = allFiles.map((file) => ({
        id: file.id,
        absolutePath: file.absolutePath,
        relPath: file.relPath,
      }));
      await this.rollbackFolderRename(bookId, oldUpdates, data.bookFolderPath, error);
      throw error;
    }

    for (const file of allFiles) {
      const oldDir = dirname(file.absolutePath);
      const newDir = dirname(fileTargets.get(file.id)!);
      if (oldDir !== newDir) {
        await this.tryRemoveEmptyDir(oldDir, data.libraryFolderPath);
      }
    }
  }

  private async renameBookWithFolder(
    allFiles: RenameBookFile[],
    bookId: number,
    data: BookRenameData,
    oldFolderPath: string,
    newFolderPath: string,
    fileTargets: Map<number, string>,
    sanitizeForCrossPlatform: boolean,
  ): Promise<void> {
    const newUpdates = allFiles.map((file) => ({
      id: file.id,
      absolutePath: fileTargets.get(file.id)!,
      relPath: relative(data.libraryFolderPath, fileTargets.get(file.id)!),
    }));
    const oldUpdates = allFiles.map((file) => ({ id: file.id, absolutePath: file.absolutePath, relPath: file.relPath }) satisfies BookFilePathUpdate);

    await this.renameRepo.applyFolderRename(bookId, newUpdates, newFolderPath);

    if (this.foldersAreNested(oldFolderPath, newFolderPath)) {
      await this.moveBookFilesIndividually(
        bookId,
        allFiles,
        oldFolderPath,
        newFolderPath,
        fileTargets,
        oldUpdates,
        data.libraryFolderPath,
        sanitizeForCrossPlatform,
      );
    } else {
      let folderRenamed = false;
      let renamedFromFolderPath = oldFolderPath;
      try {
        await mkdir(dirname(newFolderPath), { recursive: true });
        renamedFromFolderPath = await this.lockService.withLock(oldFolderPath, () =>
          this.renamePath(oldFolderPath, newFolderPath, data.libraryFolderPath, sanitizeForCrossPlatform),
        );
        folderRenamed = true;

        const movedFilesInside: Array<{ from: string; to: string }> = [];
        try {
          for (const file of allFiles) {
            const currentPathAfterFolderRename = join(newFolderPath, relative(oldFolderPath, file.absolutePath));
            const intendedPath = fileTargets.get(file.id)!;
            if (currentPathAfterFolderRename !== intendedPath) {
              await mkdir(dirname(intendedPath), { recursive: true });
              const movedFrom = await this.lockService.withLock(currentPathAfterFolderRename, () =>
                this.renamePath(currentPathAfterFolderRename, intendedPath, data.libraryFolderPath, sanitizeForCrossPlatform),
              );
              movedFilesInside.push({ from: movedFrom, to: intendedPath });
            }
          }
        } catch (innerError) {
          for (const { from, to } of [...movedFilesInside].reverse()) {
            try {
              await fsRename(to, from);
            } catch {
              /* ignore */
            }
          }
          throw innerError;
        }
      } catch (error) {
        await this.rollbackFolderRename(bookId, oldUpdates, oldFolderPath, error);
        if (folderRenamed) {
          await this.rollbackFolderMove(bookId, newFolderPath, renamedFromFolderPath, error);
        }
        throw error;
      }
    }

    await this.tryRemoveEmptyDir(oldFolderPath, data.libraryFolderPath);
    await this.tryRemoveEmptyDir(dirname(oldFolderPath), data.libraryFolderPath);
  }

  private async renameBookIntoExistingFolder(
    allFiles: RenameBookFile[],
    bookId: number,
    data: BookRenameData,
    oldFolderPath: string,
    newFolderPath: string,
    fileTargets: Map<number, string>,
    sanitizeForCrossPlatform: boolean,
  ): Promise<void> {
    const newUpdates = allFiles.map((file) => ({
      id: file.id,
      absolutePath: fileTargets.get(file.id)!,
      relPath: relative(data.libraryFolderPath, fileTargets.get(file.id)!),
    }));
    const oldUpdates = allFiles.map((file) => ({ id: file.id, absolutePath: file.absolutePath, relPath: file.relPath }) satisfies BookFilePathUpdate);

    await this.renameRepo.applyFolderRename(bookId, newUpdates, newFolderPath);
    await this.moveBookFilesIndividually(
      bookId,
      allFiles,
      oldFolderPath,
      newFolderPath,
      fileTargets,
      oldUpdates,
      data.libraryFolderPath,
      sanitizeForCrossPlatform,
    );

    await this.tryRemoveEmptyDir(oldFolderPath, data.libraryFolderPath);
    await this.tryRemoveEmptyDir(dirname(oldFolderPath), data.libraryFolderPath);
  }

  private async mergeBookIntoExistingFolder(
    allFiles: RenameBookFile[],
    bookId: number,
    userId: number,
    data: BookRenameData,
    oldFolderPath: string,
    newFolderPath: string,
    fileTargets: Map<number, string>,
    targetBookId: number,
    sanitizeForCrossPlatform: boolean,
  ): Promise<void> {
    const updates = allFiles.map((file) => ({
      fileId: file.id,
      absolutePath: fileTargets.get(file.id)!,
      relPath: relative(data.libraryFolderPath, fileTargets.get(file.id)!),
    }));
    // The merge deletes the source book and its slot rows with it, so they are read first.
    const sourceSlots = await this.coverStore.slotsForAdoption(bookId);

    const movedFiles: Array<{ from: string; to: string }> = [];
    try {
      await mkdir(newFolderPath, { recursive: true });

      for (const file of allFiles) {
        const newFilePath = fileTargets.get(file.id)!;
        const newFileDir = dirname(newFilePath);
        if (newFileDir !== newFolderPath) {
          await mkdir(newFileDir, { recursive: true });
        }

        if (file.absolutePath !== newFilePath) {
          const movedFrom = await this.lockService.withLock(file.absolutePath, () =>
            this.renamePath(file.absolutePath, newFilePath, data.libraryFolderPath, sanitizeForCrossPlatform),
          );
          movedFiles.push({ from: movedFrom, to: newFilePath });
        }
      }

      // The source's readers, shelves, Kobo state and history move onto the target, the way a book
      // merge moves them; deleting the source outright here used to lose all of it.
      await this.renameRepo.transaction((tx) =>
        this.consolidation.consolidate(tx, {
          targetBookId,
          sourceBookId: bookId,
          destination: null,
          sourceFileUpdates: updates,
          mergedByUserId: userId,
        }),
      );
    } catch (error) {
      for (const { from, to } of [...movedFiles].reverse()) {
        try {
          await mkdir(dirname(from), { recursive: true });
          await fsRename(to, from);
        } catch (rollbackError) {
          this.logRollbackFailure(bookId, error, rollbackError);
        }
      }
      throw error;
    }

    await this.handOverCovers(bookId, sourceSlots, targetBookId);
    await this.tryRemoveEmptyDir(oldFolderPath, data.libraryFolderPath);
    await this.tryRemoveEmptyDir(dirname(oldFolderPath), data.libraryFolderPath);
  }

  /** The target keeps its own art and takes the source's for any medium it had no cover for. */
  private async handOverCovers(sourceBookId: number, sourceSlots: BookCoverSlotRow[], targetBookId: number): Promise<void> {
    try {
      await this.coverStore.adoptSlots(sourceBookId, sourceSlots, targetBookId);
      await this.coverStore.removeCoverDirectory(sourceBookId);
    } catch (error) {
      this.logger.warn(
        `[${FILE_RENAME_EVENT}] [fail] bookId=${sourceBookId} targetBookId=${targetBookId} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - merged book covers not handed over`,
      );
    }
    void this.coverReconciler?.enqueue([targetBookId], { filesChanged: true });
  }

  private async moveBookFilesIndividually(
    bookId: number,
    allFiles: Awaited<ReturnType<FileRenameRepository['findAllBookFiles']>>,
    oldFolderPath: string,
    newFolderPath: string,
    fileTargets: Map<number, string>,
    oldUpdates: BookFilePathUpdate[],
    libraryFolderPath: string,
    sanitizeForCrossPlatform: boolean,
  ): Promise<void> {
    const movedFiles: Array<{ from: string; to: string }> = [];

    try {
      await mkdir(newFolderPath, { recursive: true });

      for (const file of allFiles) {
        const newFilePath = fileTargets.get(file.id)!;
        const newFileDir = dirname(newFilePath);

        if (newFileDir !== newFolderPath) {
          await mkdir(newFileDir, { recursive: true });
        }

        if (file.absolutePath !== newFilePath) {
          const movedFrom = await this.lockService.withLock(file.absolutePath, () =>
            this.renamePath(file.absolutePath, newFilePath, libraryFolderPath, sanitizeForCrossPlatform),
          );
          movedFiles.push({ from: movedFrom, to: newFilePath });
        }
      }
    } catch (error) {
      for (const { from, to } of [...movedFiles].reverse()) {
        try {
          await mkdir(dirname(from), { recursive: true });
          await fsRename(to, from);
        } catch (rollbackError) {
          this.logRollbackFailure(bookId, error, rollbackError);
        }
      }
      await this.rollbackFolderRename(bookId, oldUpdates, oldFolderPath, error);
      throw error;
    }
  }

  private foldersAreNested(pathA: string, pathB: string): boolean {
    const normA = (pathA.endsWith('/') ? pathA : pathA + '/').toLowerCase();
    const normB = (pathB.endsWith('/') ? pathB : pathB + '/').toLowerCase();
    return normB.startsWith(normA) || normA.startsWith(normB);
  }

  private async rollbackFolderRename(bookId: number, oldUpdates: BookFilePathUpdate[], oldFolderPath: string, originalError: unknown): Promise<void> {
    try {
      await this.renameRepo.applyFolderRename(bookId, oldUpdates, oldFolderPath);
    } catch (rollbackError) {
      this.logRollbackFailure(bookId, originalError, rollbackError);
    }
  }

  private async rollbackFolderMove(bookId: number, newFolderPath: string, oldFolderPath: string, originalError: unknown): Promise<void> {
    try {
      await fsRename(newFolderPath, oldFolderPath);
    } catch (rollbackError) {
      this.logRollbackFailure(bookId, originalError, rollbackError);
    }
  }

  private logRollbackFailure(bookId: number, originalError: unknown, rollbackError: unknown): void {
    const originalErrorClass = originalError instanceof Error ? originalError.name : 'Error';
    const originalErrorMessage = sanitizeLogValue(originalError instanceof Error ? originalError.message : String(originalError));
    const rollbackErrorClass = rollbackError instanceof Error ? rollbackError.name : 'Error';
    const rollbackErrorMessage = sanitizeLogValue(rollbackError instanceof Error ? rollbackError.message : String(rollbackError));
    this.logger.warn(
      `[${FILE_RENAME_ROLLBACK_EVENT}] [fail] bookId=${bookId} originalErrorClass=${originalErrorClass} originalError="${originalErrorMessage}" rollbackErrorClass=${rollbackErrorClass} rollbackError="${rollbackErrorMessage}" - file rename rollback failed`,
    );
  }

  private async pathExists(path: string): Promise<boolean> {
    try {
      await access(path);
      return true;
    } catch {
      return false;
    }
  }

  private async findExistingTargetFilePath(
    allFiles: RenameBookFile[],
    fileTargets: Map<number, string>,
    libraryFolderPath: string,
    sanitizeForCrossPlatform: boolean,
  ): Promise<string | null> {
    for (const file of allFiles) {
      const targetPath = fileTargets.get(file.id)!;
      if (
        targetPath !== file.absolutePath &&
        (await this.pathExists(targetPath)) &&
        !(await this.pathsReferToSameSource(file.absolutePath, targetPath, libraryFolderPath, sanitizeForCrossPlatform))
      ) {
        return targetPath;
      }
    }
    return null;
  }

  private async pathsReferToSameSource(
    sourcePath: string,
    targetPath: string,
    libraryFolderPath: string,
    sanitizeForCrossPlatform: boolean,
  ): Promise<boolean> {
    if (await pathsReferToSameEntry(sourcePath, targetPath)) return true;
    if (!sanitizeForCrossPlatform) return false;

    const sanitizedSourcePath = this.buildSanitizedSourcePath(sourcePath, libraryFolderPath);
    return sanitizedSourcePath !== null && (await pathsReferToSameEntry(sanitizedSourcePath, targetPath));
  }

  private async renamePath(sourcePath: string, targetPath: string, libraryFolderPath: string, sanitizeForCrossPlatform: boolean): Promise<string> {
    try {
      await fsRename(sourcePath, targetPath);
      return sourcePath;
    } catch (error) {
      if (!sanitizeForCrossPlatform || !isMissingPathError(error)) throw error;

      const sanitizedSourcePath = this.buildSanitizedSourcePath(sourcePath, libraryFolderPath);
      if (sanitizedSourcePath !== targetPath || !(await this.pathExists(sanitizedSourcePath))) throw error;

      return sanitizedSourcePath;
    }
  }

  private buildSanitizedSourcePath(sourcePath: string, libraryFolderPath: string): string | null {
    const relativeSourcePath = relative(libraryFolderPath, sourcePath);
    if (!relativeSourcePath || relativeSourcePath === '..' || relativeSourcePath.startsWith(`..${sep}`) || isAbsolute(relativeSourcePath)) {
      return null;
    }

    const sanitizedSourcePath = join(libraryFolderPath, ...relativeSourcePath.split(sep).map((segment) => sanitizePathSegment(segment)));
    return sanitizedSourcePath === sourcePath ? null : sanitizedSourcePath;
  }

  private async tryRemoveEmptyDir(dirPath: string, root: string): Promise<void> {
    if (!isInsideRoot(root, dirPath)) return;
    try {
      const entries = await readdir(dirPath);
      if (entries.length === 0) {
        await rmdir(dirPath);
      }
    } catch {
      // Best effort.
    }
  }

  private logAndReturn(bookId: number, startedAt: number, result: Omit<FileRenameResult, 'durationMs'>): FileRenameResult {
    const durationMs = Date.now() - startedAt;
    const full: FileRenameResult = { ...result, durationMs };
    const reasonPart = full.reason ? ` reason="${sanitizeLogValue(full.reason)}"` : '';
    this.logger.debug(
      `[${FILE_RENAME_EVENT}] [end] bookId=${bookId} durationMs=${durationMs} status=${full.status}${reasonPart} - file rename completed`,
    );
    return full;
  }

  private async notifySuccess(userId: number, bookId: number, oldPath: string, newPath: string, suppress = false): Promise<void> {
    if (suppress) return;
    await this.notificationService
      .notify({
        type: NotificationType.FileRenameCompleted,
        title: 'File renamed',
        message: `Renamed to: ${basename(newPath)}`,
        scope: { kind: 'user', userId },
        meta: { bookId, oldPath, newPath },
        facts: { bookId },
      })
      .catch(() => {});
  }

  private async notifyFailure(userId: number, bookId: number, reason: string, suppress = false): Promise<void> {
    if (suppress) return;
    await this.notificationService
      .notify({
        type: NotificationType.FileRenameFailed,
        title: 'File rename failed',
        message: reason.slice(0, 200),
        scope: { kind: 'user', userId },
        meta: { bookId },
        facts: { bookId },
      })
      .catch(() => {});
  }
}

function resolvePositiveInteger(value: unknown, fallback: number): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric) || numeric < 1) return fallback;
  return Math.floor(numeric);
}

function isMissingPathError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
