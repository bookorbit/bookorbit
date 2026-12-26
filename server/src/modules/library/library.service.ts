import { libraryFilePolicy } from '../../common/services/library-file-policy';
import { isDeepStrictEqual } from 'node:util';
import { RegexMetadataService } from '../metadata/regex/regex-metadata.service';
import { RegexMetadataPreviewDto, RegexMetadataValidationDto } from './dto/regex-metadata.dto';
import { ReadingAttemptEventsService } from '../user-book-status/reading-attempt-events.service';
import { BadRequestException, ConflictException, Injectable, InternalServerErrorException, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { readdir, rm, stat } from 'fs/promises';
import { join } from 'path';

import { DEFAULT_FORMAT_PRIORITY, DEFAULT_UPLOAD_PATTERN_MAGAZINES, isMagazinesRegexMetadata, resolveRegexMetadataConfig } from '@bookorbit/types';
import type {
  AccessLevel,
  LibraryFileSyncProgressEvent,
  LibraryOverviewEntry,
  OrganizationMode,
  RegexMetadataConfig,
  WriteResult,
} from '@bookorbit/types';
import { LibraryOperationGate } from '../../common/services/library-operation-gate.service';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { normalizeIconValue } from '../../common/utils/icon-value.utils';
import { LibraryScopeService, type LibraryScopeSubject } from '../../common/library-scope/library-scope.service';
import { apiKeyCredentialOf, type RequestUser } from '../../common/types/request-user';
import type { LibraryFolder } from '../../db/schema/libraries';
import { AchievementEventsService, ACHIEVEMENT_EVENT_LIBRARY_CATALOG_CHANGED } from '../achievement/achievement-events.service';
import { FileWriteService } from '../file-write/file-write.service';
import { canonicalizeWithExistingAncestor, PathPolicyService } from '../path/path-policy.service';
import { isPrimaryFormat } from '../scanner/lib/classify';
import { FileWatcherService } from '../scanner/file-watcher.service';
import { ScannerService } from '../scanner/scanner.service';
import { CreateLibraryDto } from './dto/create-library.dto';
import { GrantLibraryAccessDto } from './dto/grant-library-access.dto';
import { PrescanLibraryDto } from './dto/prescan-library.dto';
import { ReorderLibrariesDto } from './dto/reorder-libraries.dto';
import { UpdateLibraryDto } from './dto/update-library.dto';
import {
  DEFAULT_LIBRARY_ADDED_AT_SOURCE,
  DEFAULT_LIBRARY_COVER_ASPECT_RATIO,
  DEFAULT_LIBRARY_ORGANIZATION_MODE,
  LIBRARY_METADATA_PRECEDENCE_DEFAULT,
} from './library.constants';
import { LibraryLifecycleService } from './library-lifecycle.service';
import { LibraryRepository } from './library.repository';
import { LibraryScanSchedulerService } from './library-scan-scheduler.service';

interface LibraryMetadataWriteStreamOptions {
  onProgress?: (event: LibraryFileSyncProgressEvent) => void;
  isCancelled?: () => boolean;
}

interface LibraryMetadataWriteSummary {
  processed: number;
  succeeded: number;
  failed: number;
  skipped: number;
  cancelled: boolean;
}

@Injectable()
export class LibraryService {
  private readonly logger = new Logger(LibraryService.name);
  private readonly appDataPath: string;

  constructor(
    private readonly libraryRepo: LibraryRepository,
    private readonly config: ConfigService,
    private readonly scannerService: ScannerService,
    private readonly fileWatcherService: FileWatcherService,
    private readonly fileWriteService: FileWriteService,
    private readonly achievementEvents: AchievementEventsService,
    private readonly pathPolicy: PathPolicyService,
    private readonly scanScheduler: LibraryScanSchedulerService,
    private readonly regexMetadata: RegexMetadataService,
    private readonly readingAttemptEvents: ReadingAttemptEventsService,
    private readonly libraryGate: LibraryOperationGate,
    private readonly libraryScope: LibraryScopeService,
    private readonly lifecycle: LibraryLifecycleService,
  ) {
    this.appDataPath = this.config.get<string>('storage.appDataPath')!;
  }

  async verifyAccess(user: LibraryScopeSubject, libraryId: number): Promise<void> {
    await this.libraryScope.assertVisible(user, libraryId);
  }

  async verifyAccessLevel(user: LibraryScopeSubject, libraryId: number, required: AccessLevel): Promise<void> {
    await this.libraryScope.assertLevel(user, libraryId, required);
  }

  async findAll(user: RequestUser) {
    const librariesForUser = await this.findLibrariesForUser(user);
    const folders = await this.libraryRepo.findFoldersByLibraryIds(librariesForUser.map((library) => library.id));

    const foldersByLibraryId = new Map<number, LibraryFolder[]>();
    for (const folder of folders) {
      const currentFolders = foldersByLibraryId.get(folder.libraryId);
      if (currentFolders) {
        currentFolders.push(folder);
      } else {
        foldersByLibraryId.set(folder.libraryId, [folder]);
      }
    }

    return librariesForUser.map((library) => ({
      ...normalizeLibraryOrganizationMode(library),
      folders: (foldersByLibraryId.get(library.id) ?? []).map(({ id, path, createdAt }) => ({ id, path, createdAt })),
    }));
  }

  /**
   * Which of these users can open this library. Callers that hold user ids rather than whole
   * users - a notifier resolving one link per recipient, for instance - cannot ask
   * `verifyAccess`, which needs the requesting user.
   */
  async findUserIdsWithAccess(libraryId: number, userIds: number[]): Promise<Set<number>> {
    if (userIds.length === 0) return new Set();
    const rows = await this.libraryRepo.findUserIdsWithAccess(libraryId, userIds);
    return new Set(rows.map(({ id }) => id));
  }

  async findAccessibleLibraryIds(user: RequestUser): Promise<number[]> {
    return this.libraryScope.visibleIds(user);
  }

  async findEditableLibraryIds(user: RequestUser): Promise<number[]> {
    return this.libraryScope.editableIds(user);
  }

  /**
   * Superusers list every library with no per-library level; everyone else lists their grants with
   * book counts that respect their content filters. An API key narrows either list to the libraries
   * it may reach, and a read-only key reports viewer wherever its owner holds more.
   */
  private async findLibrariesForUser(user: RequestUser) {
    if (this.libraryScope.seesAllLibraries(user)) return this.libraryRepo.findAll();
    const credential = apiKeyCredentialOf(user);
    if (!credential) return this.libraryRepo.findAllForUser(user.id, user.contentFilters);
    const levels = new Map((await this.libraryScope.visibleLevels(user)).map(({ id, accessLevel }) => [id, accessLevel]));
    if (credential.ownerIsSuperuser) {
      return (await this.libraryRepo.findAll()).filter((library) => levels.has(library.id));
    }
    const rows = await this.libraryRepo.findAllForUser(user.id, user.contentFilters);
    return rows.filter((library) => levels.has(library.id)).map((library) => ({ ...library, accessLevel: levels.get(library.id)! }));
  }

  async findOne(id: number) {
    const [library] = await this.libraryRepo.findById(id);
    if (!library) throw new NotFoundException('Library not found');
    const folders = await this.libraryRepo.findFoldersByLibrary(id);
    return { ...normalizeLibraryOrganizationMode(library), folders };
  }

  private async assertRegexMetadataLibrary(libraryId: number | undefined) {
    if (libraryId === undefined) return;
    await this.findOne(libraryId);
  }

  async validateRegexMetadata(dto: RegexMetadataValidationDto) {
    await this.assertRegexMetadataLibrary(dto.libraryId);
    return this.regexMetadata.check(dto.config);
  }

  async previewRegexMetadata(dto: RegexMetadataPreviewDto) {
    await this.assertRegexMetadataLibrary(dto.libraryId);
    return this.regexMetadata.preview(dto.config, dto.relativePath);
  }

  async create(dto: CreateLibraryDto) {
    using roots = libraryFilePolicy.beginRootChange();
    const regexMetadata = resolveRegexMetadataConfig(dto.regexMetadata);
    await this.regexMetadata.validate(regexMetadata);
    await this.assertNameAvailable(dto.name);
    const folderPaths = await this.assertFolderPathsWithinBrowseRoot(dto.folders);
    await this.assertFoldersDoNotOverlap(folderPaths, undefined, dto.readOnly);
    const icon = normalizeIconValue(dto.icon);
    if (!icon) {
      throw new BadRequestException('Icon is required');
    }

    const [library] = await this.libraryRepo.insert({
      name: dto.name,
      icon,
      displayOrder: dto.displayOrder ?? 0,
      readOnly: dto.readOnly ?? false,
      watch: dto.watch ?? false,
      autoScanCronExpression: dto.autoScanCronExpression ?? null,
      regexMetadata,
      // The providers know books: asked for an issue, they answer with a book of a similar name.
      bookMetadataFetchConfig: isMagazinesRegexMetadata(regexMetadata) ? { enabled: false } : null,
      metadataPrecedence: dto.metadataPrecedence ?? [...LIBRARY_METADATA_PRECEDENCE_DEFAULT],
      formatPriority: dto.formatPriority ?? [...DEFAULT_FORMAT_PRIORITY],
      allowedFormats: dto.allowedFormats ?? [],
      organizationMode: dto.organizationMode ?? DEFAULT_LIBRARY_ORGANIZATION_MODE,
      addedAtSource: dto.addedAtSource ?? DEFAULT_LIBRARY_ADDED_AT_SOURCE,
      excludePatterns: dto.excludePatterns ?? [],
      coverAspectRatio: dto.coverAspectRatio ?? DEFAULT_LIBRARY_COVER_ASPECT_RATIO,
      readingThreshold: dto.readingThreshold ?? 0.25,
      markAsFinishedPercentComplete: dto.markAsFinishedPercentComplete ?? 98,
      fileNamingPattern: dto.fileNamingPattern ?? (isMagazinesRegexMetadata(regexMetadata) ? DEFAULT_UPLOAD_PATTERN_MAGAZINES : null),
      fileWriteEnabled: dto.fileWriteEnabled ?? false,
      fileWriteWriteCover: dto.fileWriteWriteCover ?? true,
      fileWriteEpubEnabled: dto.fileWriteEpubEnabled ?? true,
      fileWriteEpubMaxFileSizeMb: dto.fileWriteEpubMaxFileSizeMb ?? 100,
      fileWriteFb2Enabled: dto.fileWriteFb2Enabled ?? false,
      fileWriteFb2MaxFileSizeMb: dto.fileWriteFb2MaxFileSizeMb ?? 100,
      fileWritePdfEnabled: dto.fileWritePdfEnabled ?? true,
      fileWritePdfMaxFileSizeMb: dto.fileWritePdfMaxFileSizeMb ?? 100,
      fileWriteCbxEnabled: dto.fileWriteCbxEnabled ?? false,
      fileWriteCbxMaxFileSizeMb: dto.fileWriteCbxMaxFileSizeMb ?? 500,
      fileWriteKindleEnabled: dto.fileWriteKindleEnabled ?? false,
      fileWriteKindleMaxFileSizeMb: dto.fileWriteKindleMaxFileSizeMb ?? 100,
      fileWriteAudioEnabled: dto.fileWriteAudioEnabled ?? true,
      fileWriteAudioMaxFileSizeMb: dto.fileWriteAudioMaxFileSizeMb ?? 500,
      fileWriteAllFiles: dto.fileWriteAllFiles ?? false,
      fileWriteReadAlongEnabled: dto.fileWriteReadAlongEnabled ?? false,
      fileWriteReadAlongMaxFileSizeMb: dto.fileWriteReadAlongMaxFileSizeMb ?? 1000,
      fileRenameEnabled: dto.fileRenameEnabled ?? false,
    });

    const folders = await this.libraryRepo.insertFolders(folderPaths.map((path) => ({ libraryId: library.id, path })));
    this.scannerService.forgetLibraryRoots();

    if (library.watch) {
      await this.fileWatcherService.startWatcher(
        library.id,
        folders.map((folder) => folder.path),
        library.readOnly,
        library.excludePatterns,
      );
    }

    this.scanScheduler.syncSchedule(library.id, dto.autoScanCronExpression ?? null);
    this.scannerService.startScanAsync(library.id);

    return { ...normalizeLibraryOrganizationMode(library), folders };
  }

  async update(id: number, dto: UpdateLibraryDto) {
    using roots =
      dto.folders !== undefined || dto.readOnly !== undefined || dto.watch !== undefined || dto.excludePatterns !== undefined
        ? libraryFilePolicy.beginRootChange(dto.folders !== undefined ? id : undefined)
        : null;
    const [existing] = await this.libraryRepo.findById(id);
    if (!existing) throw new NotFoundException('Library not found');

    // Compared as the rules that would run: a preset runs its current rules whatever copy is stored,
    // so re-sending a preset is no change even after the preset itself was updated.
    const regexRules = (config: RegexMetadataConfig | null | undefined) =>
      config ? [config.preset ?? null, config.rules.map(({ pattern, flags }) => [pattern, flags])] : null;
    const incomingRegexMetadata = dto.regexMetadata === undefined ? undefined : resolveRegexMetadataConfig(dto.regexMetadata);
    const regexMetadataChanged =
      incomingRegexMetadata !== undefined &&
      !isDeepStrictEqual(regexRules(incomingRegexMetadata), regexRules(resolveRegexMetadataConfig(existing.regexMetadata)));
    if (regexMetadataChanged) await this.regexMetadata.validate(incomingRegexMetadata);

    const existingOrganizationMode = normalizeOrganizationMode(existing.organizationMode);
    if (dto.organizationMode !== undefined && dto.organizationMode !== existingOrganizationMode) {
      throw new BadRequestException(
        'Library organization mode cannot be changed after creation. Create a new library to use a different organization mode.',
      );
    }

    if (dto.name && dto.name !== existing.name) {
      await this.assertNameAvailable(dto.name, id);
    }

    const { folders: rawFolderPaths, ...fields } = dto;
    const magazineFields: { bookMetadataFetchConfig?: typeof existing.bookMetadataFetchConfig } = {};
    if (!regexMetadataChanged) delete fields.regexMetadata;
    else {
      fields.regexMetadata = incomingRegexMetadata;
      // The general pattern names a file by author and title, which would lose the issue in its name.
      const magazines = isMagazinesRegexMetadata(incomingRegexMetadata);
      if (dto.fileNamingPattern === undefined && existing.fileNamingPattern === (magazines ? null : DEFAULT_UPLOAD_PATTERN_MAGAZINES)) {
        fields.fileNamingPattern = magazines ? DEFAULT_UPLOAD_PATTERN_MAGAZINES : null;
      }
      if (magazines && !isMagazinesRegexMetadata(existing.regexMetadata)) {
        magazineFields.bookMetadataFetchConfig = { ...existing.bookMetadataFetchConfig, enabled: false };
      }
    }
    const folderPaths = rawFolderPaths === undefined ? undefined : await this.assertFolderPathsWithinBrowseRoot(rawFolderPaths);
    if (folderPaths !== undefined || (dto.readOnly && !existing.readOnly)) {
      const paths = folderPaths ?? (await this.libraryRepo.findFoldersByLibrary(id)).map((folder) => folder.path);
      await this.assertFoldersDoNotOverlap(paths, id, dto.readOnly ?? existing.readOnly);
    }
    const icon = fields.icon !== undefined ? normalizeIconValue(fields.icon) : normalizeIconValue(existing.icon);
    if (!icon) {
      throw new BadRequestException('Icon is required');
    }
    if (fields.icon !== undefined) {
      fields.icon = icon;
    }

    const modeChanged = fields.readOnly !== undefined && fields.readOnly !== existing.readOnly;
    if (!modeChanged) delete fields.readOnly;
    const save = () => this.libraryRepo.update(id, { ...fields, ...magazineFields });
    const [updated] = modeChanged ? await this.changeFileMode(id, fields.readOnly!, save) : await save();
    if (dto.autoScanCronExpression !== undefined) this.scanScheduler.syncSchedule(id, dto.autoScanCronExpression);

    if (folderPaths !== undefined) {
      const existingFolders = await this.libraryRepo.findFoldersByLibrary(id);
      const existingPaths = new Set(existingFolders.map((f) => f.path));
      const nextPaths = new Set(folderPaths);

      const toRemove = existingFolders.filter((f) => !nextPaths.has(f.path));
      const afterFoldersRemoved = await this.lifecycle.prepareFoldersRemove(
        id,
        toRemove.map((f) => f.id),
      );
      await Promise.all(toRemove.map((f) => this.libraryRepo.deleteFolder(f.id)));
      await afterFoldersRemoved();

      const toAdd = folderPaths.filter((path) => !existingPaths.has(path));
      if (toAdd.length > 0) {
        await this.libraryRepo.insertFolders(toAdd.map((path) => ({ libraryId: id, path })));
      }
      if (toRemove.length > 0 || toAdd.length > 0) this.scannerService.forgetLibraryRoots();
    }

    const folders = await this.libraryRepo.findFoldersByLibrary(id);

    const watchChanged = dto.watch !== undefined && dto.watch !== existing.watch;
    const exclusionsChanged = dto.excludePatterns !== undefined && !isDeepStrictEqual(dto.excludePatterns, existing.excludePatterns);
    const nextWatch = dto.watch ?? existing.watch;
    if (watchChanged && !nextWatch) {
      await this.fileWatcherService.stopWatcher(id);
    } else if (nextWatch && (watchChanged || folderPaths !== undefined || modeChanged || exclusionsChanged)) {
      await this.fileWatcherService.startWatcher(
        id,
        folders.map((f) => f.path),
        updated.readOnly,
        updated.excludePatterns,
      );
    }

    const shouldRescan =
      dto.formatPriority !== undefined || dto.allowedFormats !== undefined || dto.excludePatterns !== undefined || folderPaths !== undefined;
    if (shouldRescan) this.scannerService.startScanAsync(id);

    return { ...normalizeLibraryOrganizationMode(updated), folders };
  }

  private async changeFileMode<T>(id: number, readOnly: boolean, save: () => Promise<T>): Promise<T> {
    const release = this.libraryGate.tryAcquire(id, 'file_mode_change');
    if (!release) throw new ConflictException({ errorCode: 'LIBRARY_BUSY', message: 'Wait for the active library operation to finish.' });
    try {
      return await libraryFilePolicy.change(id, readOnly, save);
    } finally {
      release();
    }
  }

  async remove(id: number) {
    using roots = libraryFilePolicy.beginRootChange(id);
    const [existing] = await this.libraryRepo.findById(id);
    if (!existing) throw new NotFoundException('Library not found');
    // Held for the whole delete, so a scan, move, rename or merge cannot start on rows and files
    // that are going away, and one already running is not cut off halfway through its writes.
    const releaseGate = this.libraryGate.tryAcquire(id, 'library_delete');
    if (!releaseGate) {
      throw new ConflictException({
        message: 'Another operation is running in this library. Try again when it finishes.',
        errorCode: 'LIBRARY_BUSY',
      });
    }
    const event = 'library.delete';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] libraryId=${id} - library deletion started`);
    try {
      await this.fileWatcherService.stopWatcher(id);
      const bookRows = await this.libraryRepo.findBookIdsByLibrary(id);
      const afterDelete = await this.lifecycle.prepareLibraryDelete({ id, name: existing.name });
      await this.libraryRepo.delete(id);
      await afterDelete();
      this.scannerService.forgetLibraryRoots();
      this.readingAttemptEvents.notifyChanged(null);
      this.scanScheduler.removeSchedule(id);
      await this.cleanupCoverDirectories(bookRows.map(({ id: bookId }) => bookId));
      this.logger.log(`[${event}] [end] libraryId=${id} durationMs=${Date.now() - startedAt} books=${bookRows.length} - library deletion completed`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `[${event}] [fail] libraryId=${id} durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(message)}" - library deletion failed`,
      );
      throw error;
    } finally {
      releaseGate();
    }
  }

  async prescan(dto: PrescanLibraryDto) {
    const allFolderPaths = await this.libraryRepo.findAllFolderPaths();

    const results = await Promise.all(
      dto.paths.map(async (inputPath) => {
        let accessible: boolean;
        let fileCount = 0;
        let error: string | undefined;
        let overlapLibrary: string | undefined;

        const resolvedInputPath = await this.pathPolicy.resolveBrowsePath(inputPath).catch(() => null);
        if (resolvedInputPath === null) {
          return {
            path: inputPath,
            accessible: false,
            fileCount: 0,
            error: 'Path is outside the configured library browse root',
          };
        }

        let inputStat: Awaited<ReturnType<typeof stat>> | null = null;
        try {
          inputStat = await stat(resolvedInputPath);
        } catch (err) {
          error = formatPrescanError(err);
        }

        if (inputStat === null) {
          accessible = false;
        } else if (!inputStat.isDirectory()) {
          return { path: resolvedInputPath, accessible: false, fileCount: 0, error: 'Not a directory' };
        } else {
          accessible = true;
          try {
            fileCount = await countPrimaryFiles(resolvedInputPath);
          } catch (err) {
            accessible = false;
            fileCount = 0;
            error = formatPrescanError(err);
          }
        }

        for (const existing of allFolderPaths) {
          if (dto.libraryId !== undefined && existing.libraryId === dto.libraryId) continue;
          if (pathsOverlap(resolvedInputPath, existing.path)) {
            overlapLibrary = existing.libraryName;
            break;
          }
        }

        return { path: resolvedInputPath, accessible, fileCount, overlapLibrary, error };
      }),
    );

    const totalFiles = results.reduce((sum, r) => sum + r.fileCount, 0);
    return { paths: results, totalFiles };
  }

  /**
   * Everything the libraries settings page needs about every library the caller can reach, in one
   * request: the stats that used to cost a fan-out of one call per library, plus each library's
   * most recent scan.
   */
  async getOverview(user: RequestUser): Promise<LibraryOverviewEntry[]> {
    const libraryIds = await this.findAccessibleLibraryIds(user);
    if (libraryIds.length === 0) return [];

    let stats: Awaited<ReturnType<LibraryRepository['getStatsForLibraries']>>;
    try {
      stats = await this.libraryRepo.getStatsForLibraries(libraryIds);
    } catch (err) {
      if (err instanceof RangeError) {
        throw new InternalServerErrorException('Library stats exceed supported size range');
      }
      throw err;
    }
    const lastScans = await this.scannerService.getLatestScans(libraryIds);

    return Array.from(stats, ([libraryId, libraryStats]) => ({
      libraryId,
      ...libraryStats,
      lastScan: lastScans.get(libraryId) ?? null,
    }));
  }

  async getStats(libraryId: number) {
    const [existing] = await this.libraryRepo.findById(libraryId);
    if (!existing) throw new NotFoundException('Library not found');
    try {
      return await this.libraryRepo.getStats(libraryId);
    } catch (err) {
      if (err instanceof RangeError) {
        throw new InternalServerErrorException('Library stats exceed supported size range');
      }
      throw err;
    }
  }

  async reorder(dto: ReorderLibrariesDto) {
    const requestedIds = [...new Set(dto.order.map(({ id }) => id))];
    const visible = await this.libraryRepo.findByIds(requestedIds);
    if (visible.length !== requestedIds.length) throw new NotFoundException('Library not found');
    await this.libraryRepo.updateDisplayOrders(dto.order);
  }

  async getAccess(libraryId: number) {
    await this.assertLibraryAvailable(libraryId);
    return this.libraryRepo.getAccessWithUsers(libraryId);
  }

  async grantAccess(libraryId: number, dto: GrantLibraryAccessDto) {
    await this.assertLibraryAvailable(libraryId);
    const result = await this.libraryRepo.grantAccess(libraryId, dto.userId, dto.accessLevel);
    this.achievementEvents.emit(ACHIEVEMENT_EVENT_LIBRARY_CATALOG_CHANGED, { userId: dto.userId, libraryId });
    return result;
  }

  async updateAccess(libraryId: number, userId: number, accessLevel: AccessLevel) {
    await this.assertLibraryAvailable(libraryId);
    return this.libraryRepo.updateAccess(libraryId, userId, accessLevel);
  }

  async revokeAccess(libraryId: number, userId: number) {
    await this.assertLibraryAvailable(libraryId);
    const result = await this.libraryRepo.revokeAccess(libraryId, userId);
    this.achievementEvents.emit(ACHIEVEMENT_EVENT_LIBRARY_CATALOG_CHANGED, { userId, libraryId });
    return result;
  }

  async writeMetadataToFiles(
    libraryId: number,
    userId: number,
    dryRun: boolean,
    options: LibraryMetadataWriteStreamOptions = {},
  ): Promise<LibraryMetadataWriteSummary> {
    const [library] = await this.libraryRepo.findById(libraryId);
    if (!library) throw new NotFoundException('Library not found');

    if (!dryRun) libraryFilePolicy.assertWritable(libraryId, library.readOnly);
    if (!dryRun && !library.fileWriteEnabled) {
      throw new BadRequestException('Metadata file write is not enabled for this library.');
    }

    const rows = await this.fileWriteService.findNonMissingPrimaryFilesByLibrary(libraryId);
    const onProgress = options.onProgress ?? (() => undefined);
    const isCancelled = options.isCancelled ?? (() => false);

    let succeeded = 0;
    let failed = 0;
    let skipped = 0;

    for (const row of rows) {
      if (isCancelled()) break;

      let result: WriteResult;
      try {
        result = await this.fileWriteService.writeToFile(row.bookId, 'sync', userId, dryRun);
      } catch (err) {
        result = { status: 'failed', fieldsWritten: [], durationMs: 0, reason: getErrorMessage(err) };
      }

      if (result.status === 'success') succeeded++;
      else if (result.status === 'failed') failed++;
      else skipped++;

      onProgress({ bookId: row.bookId, status: result.status, reason: result.reason });
    }

    return {
      processed: succeeded + failed + skipped,
      succeeded,
      failed,
      skipped,
      cancelled: isCancelled(),
    };
  }

  private async assertNameAvailable(name: string, excludeId?: number) {
    const existing = await this.libraryRepo.findByName(name, excludeId);
    if (existing.length > 0) throw new ConflictException('A library with this name already exists');
  }

  private async assertLibraryAvailable(libraryId: number): Promise<void> {
    const [library] = await this.libraryRepo.findById(libraryId);
    if (!library) throw new NotFoundException('Library not found');
  }

  private async assertFolderPathsWithinBrowseRoot(paths: string[]): Promise<string[]> {
    const resolved = await Promise.all(paths.map((path) => this.pathPolicy.assertWithinBrowseRoot(path)));
    return [...new Set(resolved)];
  }

  /**
   * A file can belong to one book in one library, so a folder this request adds may not sit inside
   * another library folder, contain one, or repeat one, in this library or any other. Folders the
   * library already has are not re-checked: a library saved before this rule keeps saving until an
   * admin moves its folders apart, and the scanner settles who owns what in the meantime.
   */
  private async assertFoldersDoNotOverlap(paths: string[], libraryId?: number, readOnly = false): Promise<void> {
    const existing = await this.libraryRepo.findAllFolderPaths();
    const current = new Set(existing.filter((folder) => folder.libraryId === libraryId).map((folder) => folder.path));
    const otherLibraries = existing.filter((folder) => folder.libraryId !== libraryId);

    const protectedRoots = await Promise.all(
      otherLibraries
        .filter((folder) => readOnly || folder.readOnly)
        .map(async (folder) => ({
          ...folder,
          canonical: await canonicalizeWithExistingAncestor(folder.path),
        })),
    );
    for (const path of paths) {
      if (readOnly || protectedRoots.length) {
        const canonical = await canonicalizeWithExistingAncestor(path);
        if (
          protectedRoots.some((folder) => pathsOverlap(canonical, folder.canonical)) ||
          (readOnly && pathsOverlap(canonical, await canonicalizeWithExistingAncestor(this.appDataPath)))
        ) {
          throw new ConflictException({
            message: 'Read-only library folders must be separate from application data and other libraries.',
            errorCode: 'LIBRARY_FOLDER_OVERLAP',
          });
        }
      }
      if (current.has(path)) continue;
      const inAnotherLibrary = otherLibraries.find((folder) => pathsOverlap(path, folder.path));
      const inThisLibrary = paths.find((other) => other !== path && pathsOverlap(path, other));
      if (!inAnotherLibrary && inThisLibrary === undefined) continue;
      throw new ConflictException({
        message: 'Library folders cannot sit inside one another or be shared between libraries.',
        errorCode: 'LIBRARY_FOLDER_OVERLAP',
        errorMeta: {
          path,
          overlapPath: inAnotherLibrary?.path ?? inThisLibrary,
          ...(inAnotherLibrary ? { overlapLibrary: inAnotherLibrary.libraryName } : {}),
        },
      });
    }
    await this.lifecycle.assertFolderPathsAllowed(readOnly ? paths : paths.filter((path) => !current.has(path)));
  }

  private async cleanupCoverDirectories(bookIds: number[]): Promise<void> {
    const event = 'library.remove_cover_dirs';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] bookCount=${bookIds.length} - cover directory cleanup started`);

    let deletedCount = 0;
    let failedCount = 0;
    const concurrency = 10;

    for (let index = 0; index < bookIds.length; index += concurrency) {
      const chunk = bookIds.slice(index, index + concurrency);
      await Promise.all(
        chunk.map(async (bookId) => {
          const coverDir = join(this.appDataPath, 'covers', String(bookId));
          try {
            await rm(coverDir, { recursive: true, force: true });
            deletedCount++;
          } catch (err) {
            failedCount++;
            const errorClass = err instanceof Error ? err.name : 'Error';
            const errorMessage = sanitizeLogValue(getErrorMessage(err));
            this.logger.warn(
              `[${event}] [fail] bookId=${bookId} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - cover directory cleanup failed`,
            );
          }
        }),
      );
    }

    this.logger.log(
      `[${event}] [end] bookCount=${bookIds.length} durationMs=${Date.now() - startedAt} deletedCount=${deletedCount} failedCount=${failedCount} - cover directory cleanup completed`,
    );
  }
}

async function countPrimaryFiles(dir: string): Promise<number> {
  let count = 0;
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      count += await countPrimaryFiles(full);
    } else if (entry.isFile() && isPrimaryFormat(full)) {
      count++;
    }
  }
  return count;
}

function formatPrescanError(error: unknown): string {
  const errorCode = getErrorCode(error);
  if (errorCode === 'ENOENT') return 'Path does not exist';
  if (errorCode === 'EACCES' || errorCode === 'EPERM') return 'Permission denied';
  return 'Directory is not readable';
}

function getErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function normalizeOrganizationMode(mode: string | null | undefined): OrganizationMode {
  if (mode === 'book_per_file') return 'book_per_file';
  return DEFAULT_LIBRARY_ORGANIZATION_MODE;
}

function normalizeLibraryOrganizationMode<T extends Record<string, unknown>>(library: T): T {
  if (!Object.prototype.hasOwnProperty.call(library, 'organizationMode')) return library;
  return {
    ...library,
    organizationMode: normalizeOrganizationMode((library as { organizationMode?: string | null }).organizationMode),
  };
}

function pathsOverlap(a: string, b: string): boolean {
  const normalize = (path: string) => (path.endsWith('/') ? path : `${path}/`);
  const left = normalize(a);
  const right = normalize(b);
  return left.startsWith(right) || right.startsWith(left);
}
