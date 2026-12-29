import { PathService } from '../path/path.service';
import { libraryFilePolicy, READ_ONLY_LIBRARY_MESSAGE } from '../../common/services/library-file-policy';
import { ConflictException, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { readFile, stat } from 'fs/promises';

import type {
  AudioCoverEmbedCode,
  AudioCoverEmbedResult,
  AudiobookChapter,
  BookChapterWriteBack,
  BookFileWriteDisabledReason,
  BookFileWriteStatus,
  CoverMedium,
  WriteBookChaptersResult,
  WriteResult,
  WriteResultFileCounts,
} from '@bookorbit/types';
import { BOOK_CHAPTERS_ERROR_CODES, CHAPTER_WRITE_FORMATS, NotificationType } from '@bookorbit/types';
import { AudiobookChaptersService } from '../audiobook-chapters/audiobook-chapters.service';
import { SelfWriteRegistry } from '../../common/services/self-write-registry.service';
import { sliceChaptersAcrossFiles } from '../../common/utils/audiobook-chapters.utils';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { isReadAlongBookFile } from '../../common/utils/primary-file-selection.utils';
import { BookCoverStore } from '../book-cover-store/book-cover-store.service';
import { NotificationService } from '../notification/notification.service';
import { probeAudioChapters } from '../metadata/extractors/audio.extractor';
import { computeFileHash } from '../scanner/lib/hash';
import {
  resolveBookFileWriteStatus,
  resolveChapterWriteStatus,
  writeTargetModeFor,
  type FileWriteCapabilityFile,
  type FileWriteCapabilityLibraryConfig,
} from './file-write-capability';
import { CBX_FORMATS, COMIC_FIELDS_SCANS_MISS, createBookWriteFieldMask } from './file-write.constants';
import { FileLockService, bookOperationLockKey } from './file-lock.service';
import { FileWriteRepository } from './file-write.repository';
import { FormatWriterRegistry } from './format-writer.registry';
import { inspectCoverImage } from './formats/shared/cover-image';
import { probeAudioDurationMs } from './formats/audio/audio-metadata-embedder';
import type { BookWritePayload, BookWritePayloadKey } from './interfaces/book-write-payload.interface';
import type { FormatWriteOptions } from './interfaces/format-write-options.interface';
import { AUDIO_COVER_UNCHANGED_REASON } from './interfaces/format-writer.interface';
import { describeWriteFailure } from './write-failure-reason';
import {
  compareWriteTargets,
  coverMediumForFormat,
  isWriterSupported,
  needsBookFileList,
  normalizeWriteFormat,
  resolveAudioTrackContexts,
  resolveWriteTargetSkip,
  selectWriteTargets,
  WRITE_TARGET_SKIP_REASON,
  type AudioTrackContext,
  type WriteTargetMode,
  type WriteTargetSkipReason,
  type WriterSupport,
} from './write-target-selector';

const FILE_WRITE_EVENT = 'file_write.write';
const FILE_COUNT_BATCH_SIZE = 1000;
const FILE_WRITE_SCHEDULE_EVENT = 'file_write.schedule';
const FILE_WRITE_COVER_EVENT = 'file_write.cover_load';
const FILE_WRITE_SKIP_LOG_EVENT = 'file_write.skip_log';
const FILE_WRITE_CHAPTERS_EVENT = 'file_write.chapters';
const FILE_WRITE_AUDIO_COVER_EVENT = 'file_write.audio_cover';
const CHAPTER_WRITE_FORMAT_SET = new Set<string>(CHAPTER_WRITE_FORMATS);
const CBX_FORMAT_SET = new Set<string>(CBX_FORMATS);
const UNKNOWN_FORMAT = 'unknown';
const DEFAULT_WRITE_DEBOUNCE_MS = 3_000;
const DEFAULT_MAX_CONCURRENT_WRITES = 2;
const FILE_STATE_REFRESH_ATTEMPTS = 3;
const FILE_STATE_REFRESH_RETRY_MS = 50;

type FileWriteTarget = {
  id: number;
  absolutePath: string;
  format: string | null;
  sizeBytes: number | null;
  fileHash?: string | null;
  libraryId: number;
  role?: string | null;
  sortOrder?: number | null;
  mediaOverlayAvailable?: boolean | null;
};

type PrimaryFileWriteTarget = FileWriteTarget & { fileWriteAllFiles?: boolean | null };

/** A file the run considered, with the result it was skipped with, or null when it is to be written. */
type PlannedTarget = { file: FileWriteTarget; skip: WriteResult | null };
type FileChapterSpanList = NonNullable<FormatWriteOptions['chapters']>;

/** A chapter write that cannot start, with the reason the editor shows. */
export class ChapterWriteUnavailableError extends Error {
  constructor(readonly reason: BookFileWriteDisabledReason) {
    super(`Chapters cannot be written to these files: ${reason}`);
    this.name = 'ChapterWriteUnavailableError';
  }
}

@Injectable()
export class FileWriteService implements OnModuleDestroy {
  private readonly logger = new Logger(FileWriteService.name);
  private readonly debounceMs: number;
  private readonly maxConcurrentWrites: number;
  private readonly debounceMap = new Map<number, NodeJS.Timeout>();
  private readonly scheduledWriteRuns = new Set<Promise<unknown>>();
  private readonly writeQueue: Array<() => void> = [];
  private activeWrites = 0;
  private readonly supports: WriterSupport = (format) => this.registry.supports(format);

  constructor(
    private readonly paths: PathService,
    private readonly fileWriteRepo: FileWriteRepository,
    private readonly registry: FormatWriterRegistry,
    private readonly lockService: FileLockService,
    private readonly config: ConfigService,
    private readonly notificationService: NotificationService,
    private readonly selfWriteRegistry: SelfWriteRegistry,
    private readonly coverStore: BookCoverStore,
    private readonly audiobookChapters: AudiobookChaptersService,
  ) {
    this.debounceMs = resolvePositiveInteger(this.config.get('fileWrite.debounceMs'), DEFAULT_WRITE_DEBOUNCE_MS);
    this.maxConcurrentWrites = resolvePositiveInteger(this.config.get('fileWrite.maxConcurrentWrites'), DEFAULT_MAX_CONCURRENT_WRITES);
  }

  scheduleWrite(bookId: number, triggeredBy: 'auto' | 'sync', userId?: number): void {
    const existing = this.debounceMap.get(bookId);
    if (existing) clearTimeout(existing);

    this.logger.debug(
      `[${FILE_WRITE_SCHEDULE_EVENT}] [start] bookId=${bookId} triggeredBy=${triggeredBy} userId=${formatUserId(userId)} debounceMs=${this.debounceMs} - scheduled file write queued`,
    );

    const timer = setTimeout(() => {
      this.debounceMap.delete(bookId);
      this.logger.debug(
        `[${FILE_WRITE_SCHEDULE_EVENT}] [end] bookId=${bookId} triggeredBy=${triggeredBy} userId=${formatUserId(userId)} - scheduled file write fired`,
      );
      const run = this.writeToFile(bookId, triggeredBy, userId)
        .catch((err: Error) =>
          this.logger.warn(
            `[${FILE_WRITE_SCHEDULE_EVENT}] [fail] bookId=${bookId} triggeredBy=${triggeredBy} userId=${formatUserId(userId)} errorClass=${err.name} error="${sanitizeErrorMessage(err.message)}" - scheduled file write failed`,
          ),
        )
        .finally(() => {
          this.scheduledWriteRuns.delete(run);
        });
      this.scheduledWriteRuns.add(run);
    }, this.debounceMs);
    this.debounceMap.set(bookId, timer);
  }

  cancelPendingWrite(bookId: number): void {
    const existing = this.debounceMap.get(bookId);
    if (existing) {
      clearTimeout(existing);
      this.debounceMap.delete(bookId);
    }
  }

  onModuleDestroy(): void {
    this.clearScheduledWrites();
    for (const release of this.writeQueue) {
      release();
    }
    this.writeQueue.length = 0;
  }

  async drainScheduledWritesForTests(): Promise<void> {
    this.clearScheduledWrites();
    while (this.scheduledWriteRuns.size > 0) {
      await Promise.allSettled([...this.scheduledWriteRuns]);
    }
  }

  private clearScheduledWrites(): void {
    for (const timer of this.debounceMap.values()) clearTimeout(timer);
    this.debounceMap.clear();
  }

  async writeToFile(
    bookId: number,
    triggeredBy: 'auto' | 'sync',
    userId?: number,
    dryRun = false,
    force = false,
    suppressNotification = false,
  ): Promise<WriteResult> {
    return this.lockService.withLock(bookOperationLockKey(bookId), () =>
      this.writeToFileLocked(bookId, triggeredBy, userId, dryRun, force, suppressNotification),
    );
  }

  private async writeToFileLocked(
    bookId: number,
    triggeredBy: 'auto' | 'sync',
    userId?: number,
    dryRun = false,
    force = false,
    suppressNotification = false,
  ): Promise<WriteResult> {
    await this.acquireWriteSlot();

    const startedAt = Date.now();
    this.logger.debug(
      `[${FILE_WRITE_EVENT}] [start] bookId=${bookId} triggeredBy=${triggeredBy} userId=${formatUserId(userId)} dryRun=${dryRun} force=${force} - file write started`,
    );

    try {
      const primaryFile: PrimaryFileWriteTarget | null = await this.fileWriteRepo.findPrimaryFileForBook(bookId);
      const primaryFormat = normalizeWriteFormat(primaryFile?.format) || UNKNOWN_FORMAT;
      const scope = await this.resolveWriteScope(bookId, primaryFile);
      if (!scope) {
        const result: WriteResult = { status: 'skipped', fieldsWritten: [], durationMs: 0, reason: 'no primary file' };
        this.logWriteEnd(bookId, UNKNOWN_FORMAT, triggeredBy, userId, dryRun, startedAt, result);
        return result;
      }

      const files = needsBookFileList(primaryFile, scope.mode) ? await this.fileWriteRepo.findFilesForBook(bookId) : [primaryFile!];
      const { targets, excluded } = selectWriteTargets<FileWriteTarget>({ files, primaryFile, mode: scope.mode, supports: this.supports });
      const exclusions: PlannedTarget[] = excluded.map((file) => ({ file, skip: skipResult(WRITE_TARGET_SKIP_REASON.notContentFile) }));

      if (targets.length === 0) {
        await this.insertSkipLogsIfSync(bookId, exclusions, triggeredBy, userId);
        const result: WriteResult = { status: 'skipped', fieldsWritten: [], durationMs: 0, reason: 'no primary file' };
        this.logWriteEnd(bookId, primaryFormat, triggeredBy, userId, dryRun, startedAt, result);
        return result;
      }

      if (!targets.some((target) => isWriterSupported(normalizeWriteFormat(target.format), this.supports))) {
        const result: WriteResult = { status: 'skipped', fieldsWritten: [], durationMs: 0, reason: WRITE_TARGET_SKIP_REASON.formatNotSupported };
        await this.insertSkipLogsIfSync(bookId, [...targets.map((file) => ({ file, skip: result })), ...exclusions], triggeredBy, userId);
        this.logWriteEnd(bookId, primaryFormat, triggeredBy, userId, dryRun, startedAt, result);
        return result;
      }

      const libConfig = await this.fileWriteRepo.findLibraryFileWriteConfig(scope.libraryId);
      if (!libConfig) {
        const result: WriteResult = { status: 'skipped', fieldsWritten: [], durationMs: 0, reason: 'library not found' };
        this.logWriteEnd(bookId, primaryFormat, triggeredBy, userId, dryRun, startedAt, result);
        return result;
      }

      if (libraryFilePolicy.isReadOnly(scope.libraryId, libConfig.readOnly)) return skipResult(READ_ONLY_LIBRARY_MESSAGE);
      using _write = dryRun ? null : libraryFilePolicy.beginWrite(scope.libraryId, libConfig.readOnly);
      if (!libConfig.fileWriteEnabled && !dryRun && !force) {
        const result: WriteResult = { status: 'skipped', fieldsWritten: [], durationMs: 0, reason: 'disabled' };
        this.logWriteEnd(bookId, primaryFormat, triggeredBy, userId, dryRun, startedAt, result);
        return result;
      }

      const sizedTargets = await this.withSizesOnDisk(targets);
      const plan: PlannedTarget[] = [
        ...sizedTargets.map((file) => ({ file, skip: skipResultOrNull(resolveWriteTargetSkip(file, libConfig, this.supports)) })),
        ...exclusions,
      ];
      const skipped = plan.filter((entry) => entry.skip !== null);
      const writable = plan.filter((entry) => entry.skip === null).map((entry) => entry.file);
      using _paths =
        !dryRun && writable.length
          ? await this.paths.beginFileWrites(
              writable.map((file) => file.absolutePath),
              [scope.libraryId],
            )
          : null;

      if (writable.length === 0) {
        await this.insertSkipLogsIfSync(bookId, skipped, triggeredBy, userId);
        const result = aggregateWriteResults(
          skipped.map((entry) => entry.skip!),
          Date.now() - startedAt,
        );
        this.logWriteEnd(bookId, primaryFormat, triggeredBy, userId, dryRun, startedAt, result);
        return result;
      }

      const rawPayload = await this.fileWriteRepo.loadPayload(bookId);
      if (!rawPayload) {
        const result: WriteResult = { status: 'skipped', fieldsWritten: [], durationMs: 0, reason: 'no metadata' };
        this.logWriteEnd(bookId, primaryFormat, triggeredBy, userId, dryRun, startedAt, result);
        return result;
      }

      const payloadForFile = await this.buildPayloadResolver(bookId, { ...rawPayload }, writable, libConfig.fileWriteWriteCover && !dryRun);
      const audioTrackContexts = resolveAudioTrackContexts(sizedTargets, primaryFile);

      await this.insertSkipLogsIfSync(bookId, skipped, triggeredBy, userId);
      if (!dryRun) await this.audiobookChapters.recordCurrentRevision(bookId, true);
      const targetResults: WriteResult[] = skipped.map((entry) => entry.skip!);
      const suppressPaths = dryRun ? [] : sizedTargets.map((target) => target.absolutePath);
      this.selfWriteRegistry.begin(suppressPaths);
      try {
        for (const target of writable) {
          const result = await this.writeTarget(
            bookId,
            target,
            payloadForFile(target),
            {
              triggeredBy,
              userId,
              dryRun,
              suppressNotification,
              startedAt,
            },
            audioTrackContexts.get(target.id),
          );
          targetResults.push(result);
        }
      } finally {
        this.selfWriteRegistry.end(suppressPaths);
      }

      const result = aggregateWriteResults(targetResults, Date.now() - startedAt);
      if (result.status === 'success') {
        await this.fileWriteRepo.setLastWrittenAt(bookId, new Date());

        if (userId && triggeredBy === 'sync' && !suppressNotification) {
          this.notificationService
            .notify({
              type: NotificationType.FileWriteBackCompleted,
              title: 'File metadata updated',
              message: `Updated ${result.fieldsWritten.length} fields`,
              scope: { kind: 'user', userId },
              meta: { bookId, fieldsWritten: result.fieldsWritten },
              facts: { bookId },
            })
            .catch(() => {});
        }
      }
      this.logWriteEnd(bookId, primaryFormat, triggeredBy, userId, dryRun, startedAt, result);
      return result;
    } finally {
      this.releaseWriteSlot();
    }
  }

  /**
   * Embeds the book's square audiobook cover in each of its read-along EPUBs, leaving their
   * metadata and book cover alone. Each rewrite copies a file that runs to hundreds of megabytes,
   * so only an explicit request comes here, and it honours the library's read-along write toggle
   * and size limit. The library's automatic write-back switch does not apply, as with any sync.
   */
  async embedAudioCover(bookId: number, userId: number | undefined, dryRun = false): Promise<AudioCoverEmbedResult> {
    const result = await this.lockService.withLock(bookOperationLockKey(bookId), () => this.embedAudioCoverLocked(bookId, userId, dryRun));
    return { ...result, code: audioCoverEmbedCode(result) };
  }

  /**
   * Embeds the book's audiobook cover in a read-along EPUB that is not a library file yet, such as
   * one a read-aloud job has just generated. The library's write settings do not apply, because the
   * file is not part of the library, and no lock or hash history is needed, because nothing else
   * holds the file and no device has a copy to match. A failure is reported, never thrown, so
   * publishing the file does not depend on it.
   */
  async embedAudioCoverInDraft(bookId: number, filePath: string): Promise<AudioCoverEmbedResult> {
    const startedAt = Date.now();
    const writer = this.registry.get('epub');
    let result: WriteResult;
    if (typeof writer?.embedAudioCover !== 'function') {
      result = skipResult(WRITE_TARGET_SKIP_REASON.formatNotSupported);
    } else {
      const coverBytes = await this.loadCoverBytes(bookId, 'audio');
      if (!coverBytes) {
        result = skipResult(AUDIO_COVER_SKIP_REASON.noAudioCover);
      } else {
        try {
          result = await writer.embedAudioCover(filePath, coverBytes, { dryRun: false });
        } catch (error) {
          const reason = describeWriteFailure(error, filePath);
          this.logger.warn(
            `[${FILE_WRITE_AUDIO_COVER_EVENT}] [fail] bookId=${bookId} draft=true durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeErrorMessage(reason)}" - audio cover embed in generated file failed`,
          );
          result = { status: 'failed', fieldsWritten: [], durationMs: Date.now() - startedAt, reason };
        }
      }
    }
    return { ...result, code: audioCoverEmbedCode(result) };
  }

  /** The books among `bookIds` that hold a read-along EPUB, so a bulk embed visits only those. */
  findBookIdsWithReadAlongFiles(bookIds: readonly number[]): Promise<number[]> {
    return this.fileWriteRepo.findBookIdsWithReadAlongFiles(bookIds);
  }

  private async embedAudioCoverLocked(bookId: number, userId: number | undefined, dryRun: boolean): Promise<WriteResult> {
    await this.acquireWriteSlot();
    const startedAt = Date.now();
    this.logger.log(
      `[${FILE_WRITE_AUDIO_COVER_EVENT}] [start] bookId=${bookId} userId=${formatUserId(userId)} dryRun=${dryRun} - audio cover embed started`,
    );
    try {
      const result = await this.embedAudioCoverInTargets(bookId, userId, dryRun, startedAt);
      const counts = result.fileCounts;
      const countsPart = counts
        ? ` files=${counts.processed} succeededFiles=${counts.succeeded} failedFiles=${counts.failed} skippedFiles=${counts.skipped}`
        : '';
      const reasonPart = result.reason ? ` reason="${sanitizeErrorMessage(result.reason)}"` : '';
      this.logger.log(
        `[${FILE_WRITE_AUDIO_COVER_EVENT}] [end] bookId=${bookId} userId=${formatUserId(userId)} dryRun=${dryRun} durationMs=${Date.now() - startedAt} status=${result.status}${countsPart}${reasonPart} - audio cover embed completed`,
      );
      return result;
    } catch (error) {
      this.logger.warn(
        `[${FILE_WRITE_AUDIO_COVER_EVENT}] [fail] bookId=${bookId} userId=${formatUserId(userId)} dryRun=${dryRun} durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeErrorMessage(error instanceof Error ? error.message : String(error))}" - audio cover embed failed`,
      );
      throw error;
    } finally {
      this.releaseWriteSlot();
    }
  }

  private async embedAudioCoverInTargets(bookId: number, userId: number | undefined, dryRun: boolean, startedAt: number): Promise<WriteResult> {
    const files = await this.fileWriteRepo.findFilesForBook(bookId);
    const readAlong = files
      .filter((file) => (file.role === 'content' || file.role === 'primary') && isReadAlongBookFile(file))
      .sort(compareWriteTargets);
    if (readAlong.length === 0) return skipResult(AUDIO_COVER_SKIP_REASON.noReadAlongFile);

    const libConfig = await this.fileWriteRepo.findLibraryFileWriteConfig(readAlong[0]!.libraryId);
    if (!libConfig) return skipResult(AUDIO_COVER_SKIP_REASON.libraryNotFound);

    const libraryId = readAlong[0]!.libraryId;
    if (libraryFilePolicy.isReadOnly(libraryId, libConfig.readOnly)) return skipResult(READ_ONLY_LIBRARY_MESSAGE);
    using _write = dryRun ? null : libraryFilePolicy.beginWrite(libraryId, libConfig.readOnly);
    const plan: PlannedTarget[] = (await this.withSizesOnDisk(readAlong)).map((file) => ({
      file,
      skip:
        skipResultOrNull(resolveWriteTargetSkip(file, libConfig, this.supports)) ??
        (this.canEmbedAudioCover(file) ? null : skipResult(WRITE_TARGET_SKIP_REASON.formatNotSupported)),
    }));
    const skipped = plan.filter((entry) => entry.skip !== null);
    const writable = plan.filter((entry) => entry.skip === null).map((entry) => entry.file);
    using _paths =
      !dryRun && writable.length
        ? await this.paths.beginFileWrites(
            writable.map((file) => file.absolutePath),
            [libraryId],
          )
        : null;
    await this.insertSkipLogsIfSync(bookId, skipped, 'sync', userId);
    if (writable.length === 0) {
      return aggregateWriteResults(
        skipped.map((entry) => entry.skip!),
        Date.now() - startedAt,
      );
    }

    const coverBytes = await this.loadCoverBytes(bookId, 'audio');
    if (!coverBytes) return skipResult(AUDIO_COVER_SKIP_REASON.noAudioCover);

    const targetResults: WriteResult[] = skipped.map((entry) => entry.skip!);
    const suppressPaths = dryRun ? [] : writable.map((target) => target.absolutePath);
    this.selfWriteRegistry.begin(suppressPaths);
    try {
      for (const target of writable) {
        targetResults.push(await this.embedAudioCoverInTarget(bookId, target, coverBytes, { userId, dryRun, startedAt }));
      }
    } finally {
      this.selfWriteRegistry.end(suppressPaths);
    }

    const result = aggregateWriteResults(targetResults, Date.now() - startedAt);
    if (result.status === 'success') await this.fileWriteRepo.setLastWrittenAt(bookId, new Date());
    return result;
  }

  private canEmbedAudioCover(file: FileWriteTarget): boolean {
    return typeof this.registry.get(normalizeWriteFormat(file.format))?.embedAudioCover === 'function';
  }

  private async embedAudioCoverInTarget(
    bookId: number,
    file: FileWriteTarget,
    coverBytes: Buffer,
    options: { userId: number | undefined; dryRun: boolean; startedAt: number },
  ): Promise<WriteResult> {
    const { userId, dryRun, startedAt } = options;
    const format = normalizeWriteFormat(file.format);
    const writer = this.registry.get(format)!;

    let result: WriteResult;
    try {
      result = await this.lockService.withLock(file.absolutePath, () =>
        writer.embedAudioCover!(file.absolutePath, coverBytes, {
          dryRun,
          beforeWrite: async () => {
            if (file.fileHash) await this.fileWriteRepo.recordHashHistory(file.id, file.fileHash, 'file_write');
          },
        }),
      );
    } catch (error) {
      const reason = describeWriteFailure(error, file.absolutePath);
      result = { status: 'failed', fieldsWritten: [], durationMs: 0, reason };
      this.logWriteFail(bookId, format, 'sync', userId, dryRun, startedAt, error, reason);
      await this.fileWriteRepo.insertLog({ bookId, bookFileId: file.id, userId: userId ?? null, format, result, triggeredBy: 'sync' });
      return result;
    }

    if (result.status === 'failed' && result.reason) {
      result = { ...result, reason: describeWriteFailure(result.reason, file.absolutePath) };
    }
    if (result.status === 'success' && !(await this.updateTargetFileState(bookId, file))) {
      result = {
        status: 'failed',
        fieldsWritten: result.fieldsWritten,
        durationMs: Date.now() - startedAt,
        reason: 'post-write file state refresh failed',
      };
    }
    await this.fileWriteRepo.insertLog({ bookId, bookFileId: file.id, userId: userId ?? null, format, result, triggeredBy: 'sync' });
    return result;
  }

  /** Whether a book's chapters can be written into its audio files. It is every file or none. */
  async resolveChapterWriteStatus(bookId: number, orderedFileIds: readonly number[]): Promise<BookChapterWriteBack> {
    const targets = await this.findChapterWriteTargets(bookId, orderedFileIds);
    const libConfig = targets[0] ? await this.fileWriteRepo.findLibraryFileWriteConfig(targets[0].libraryId) : null;
    return this.chapterWriteStatus(libConfig, targets);
  }

  /**
   * Writes a book's chapters into its audio files, each file getting the chapters that start in it
   * on its own clock. Every file is checked before any is touched, and a failure stops the rest, so
   * a book is never left half written without the result saying how far it got. Other tags, the
   * cover and the audio are copied through unchanged.
   */
  async writeChapters(
    bookId: number,
    files: readonly { id: number; timelineStartMs: number }[],
    chapters: readonly AudiobookChapter[],
    userId: number,
    prepare?: () => Promise<{ files: readonly { id: number; timelineStartMs: number }[]; chapters: readonly AudiobookChapter[] }>,
    onProgress?: (written: number, total: number) => Promise<void>,
  ): Promise<WriteBookChaptersResult> {
    return this.lockService.withLock(bookOperationLockKey(bookId), async () => {
      await this.acquireWriteSlot();
      const startedAt = Date.now();
      this.logger.log(
        `[${FILE_WRITE_CHAPTERS_EVENT}] [start] bookId=${bookId} userId=${userId} files=${files.length} chapters=${chapters.length} - chapter write started`,
      );
      try {
        await this.audiobookChapters.recordCurrentRevision(bookId, true);
        return await this.audiobookChapters.withWriteSnapshot(bookId, async (markWritten) => {
          if (prepare) ({ files, chapters } = await prepare());
          const targets = await this.findChapterWriteTargets(
            bookId,
            files.map((file) => file.id),
          );
          const libConfig = targets[0] ? await this.fileWriteRepo.findLibraryFileWriteConfig(targets[0].libraryId) : null;
          const status = this.chapterWriteStatus(libConfig, targets);
          if (targets.length !== files.length)
            throw new ConflictException({ message: 'Audio files changed', errorCode: BOOK_CHAPTERS_ERROR_CODES.stale });
          if (!status.available) throw new ChapterWriteUnavailableError(status.reason ?? 'format_not_supported');

          using _write = libraryFilePolicy.beginWrite(targets[0]!.libraryId, libConfig?.readOnly);
          using _paths = await this.paths.beginFileWrites(
            targets.map((file) => file.absolutePath),
            [targets[0]!.libraryId],
          );
          await onProgress?.(0, targets.length);
          const durations: (number | null)[] = [];
          for (const target of targets)
            durations.push(await probeAudioDurationMs(target.absolutePath, this.config.get<string>('audioTools.ffprobePath')));
          if (durations.some((duration) => duration === null)) {
            this.logger.warn(
              `[${FILE_WRITE_CHAPTERS_EVENT}] [fail] bookId=${bookId} durationMs=${Date.now() - startedAt} errorClass=UnreadableFile error="a file length could not be read" - nothing written`,
            );
            return { status: 'failed', filesWritten: 0, filesTotal: targets.length };
          }
          const slices = sliceChaptersAcrossFiles(
            chapters,
            targets.map((target, index) => ({ id: target.id, timelineStartMs: files[index]!.timelineStartMs, actualDurationMs: durations[index]! })),
          );

          let failed = false;
          let filesWritten = 0;
          const paths = targets.map((target) => target.absolutePath);
          this.selfWriteRegistry.begin(paths);
          try {
            for (const target of targets) {
              const written = await this.writeChapterTarget(bookId, target, slices.get(target.id) ?? [], userId);
              if (written.diskWritten) filesWritten += 1;
              try {
                await onProgress?.(filesWritten, targets.length);
              } catch (error) {
                failed = true;
                this.logWriteFail(bookId, 'audio', 'sync', userId, false, startedAt, error, describeWriteFailure(error, target.absolutePath));
                break;
              }
              if (!written.complete) {
                failed = true;
                break;
              }
            }
          } finally {
            this.selfWriteRegistry.end(paths);
          }

          if (filesWritten > 0) {
            try {
              await markWritten();
            } catch (error) {
              failed = true;
              this.logWriteFail(bookId, 'audio', 'sync', userId, false, startedAt, error, describeWriteFailure(error, paths[0]!));
            }
          }
          const result: WriteBookChaptersResult = {
            status: !failed && filesWritten === targets.length ? 'success' : 'failed',
            filesWritten,
            filesTotal: targets.length,
          };
          this.logger.log(
            `[${FILE_WRITE_CHAPTERS_EVENT}] [end] bookId=${bookId} durationMs=${Date.now() - startedAt} status=${result.status} filesWritten=${filesWritten} filesTotal=${targets.length} - chapter write finished`,
          );
          return result;
        });
      } finally {
        this.releaseWriteSlot();
      }
    });
  }

  private async findChapterWriteTargets(bookId: number, orderedFileIds: readonly number[]): Promise<FileWriteTarget[]> {
    const rows = await this.fileWriteRepo.findFilesForBook(bookId);
    const byId = new Map(rows.map((row) => [row.id, row]));
    return orderedFileIds.flatMap((id) => {
      const row = byId.get(id);
      return row ? [row] : [];
    });
  }

  private chapterWriteStatus(libConfig: FileWriteCapabilityLibraryConfig, targets: readonly FileWriteTarget[]): BookChapterWriteBack {
    return resolveChapterWriteStatus(libConfig, targets, (format) => CHAPTER_WRITE_FORMAT_SET.has(format) && this.supports(format));
  }

  private async writeChapterTarget(
    bookId: number,
    target: FileWriteTarget,
    chapters: FileChapterSpanList,
    userId: number,
  ): Promise<{ diskWritten: boolean; complete: boolean }> {
    let diskWritten = false;
    const format = normalizeWriteFormat(target.format);
    const writer = this.registry.get(format)!;
    if (target.fileHash) await this.fileWriteRepo.recordHashHistory(target.id, target.fileHash, 'file_write');

    let result: WriteResult;
    try {
      result = await this.lockService.withLock(target.absolutePath, () =>
        writer.write(target.absolutePath, {}, { fieldMask: new Set(), dryRun: false, chapters }),
      );
      diskWritten = result.status === 'success';
      if (diskWritten) {
        const embedded = await probeAudioChapters(target.absolutePath);
        const stats = await stat(target.absolutePath);
        if (
          embedded.durationMs === null ||
          embedded.chapters.length !== chapters.length ||
          embedded.chapters.some(
            (chapter, index) =>
              chapter.title !== chapters[index]!.title.replace(/\r\n?/g, '\n') || Math.abs(chapter.startMs - chapters[index]!.startMs) > 5,
          )
        ) {
          throw new Error('Written chapters could not be verified');
        }
        await this.fileWriteRepo.recordChapterWriteProvenance(bookId, target.id, {
          mtimeMs: stats.mtime.getTime(),
          sizeBytes: stats.size,
          chapters: embedded.chapters,
          startsMs: chapters.map((chapter) => chapter.startMs),
          continuation: chapters[0]?.continuation === true,
        });
      }
      if (diskWritten && !(await this.updateTargetFileState(bookId, target))) {
        result = { ...result, status: 'failed', reason: 'post-write file state refresh failed' };
      }
    } catch (error) {
      result = { status: 'failed', fieldsWritten: [], durationMs: 0, reason: describeWriteFailure(error, target.absolutePath) };
      this.logger.warn(
        `[${FILE_WRITE_CHAPTERS_EVENT}] [fail] bookId=${bookId} bookFileId=${target.id} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeErrorMessage(result.reason ?? '')}" - file could not be written`,
      );
    }
    try {
      await this.fileWriteRepo.insertLog({ bookId, bookFileId: target.id, userId, format, result, triggeredBy: 'sync' });
    } catch (error) {
      this.logWriteFail(bookId, format, 'sync', userId, false, Date.now(), error, describeWriteFailure(error, target.absolutePath));
      return { diskWritten, complete: false };
    }
    return { diskWritten, complete: result.status === 'success' };
  }

  findWriteLog(bookId: number, limit = 20) {
    return this.fileWriteRepo.findWriteLog(bookId, limit);
  }

  /**
   * How many files an automatic write of these books would touch, by the sizes on record. Zero where
   * write-back is off.
   */
  async countWritableFiles(bookIds: readonly number[]): Promise<number> {
    const configs = new Map<number, Awaited<ReturnType<FileWriteRepository['findLibraryFileWriteConfig']>>>();
    const unique = [...new Set(bookIds)];
    let total = 0;
    for (let offset = 0; offset < unique.length; offset += FILE_COUNT_BATCH_SIZE) {
      const rows = await this.fileWriteRepo.findFilesOfWritableBooks(unique.slice(offset, offset + FILE_COUNT_BATCH_SIZE));
      const byBook = new Map<number, typeof rows>();
      for (const row of rows) {
        const files = byBook.get(row.bookId);
        if (files) files.push(row);
        else byBook.set(row.bookId, [row]);
      }
      for (const files of byBook.values()) {
        const { libraryId, primaryFileId } = files[0]!;
        if (!configs.has(libraryId)) configs.set(libraryId, await this.fileWriteRepo.findLibraryFileWriteConfig(libraryId));
        const config = configs.get(libraryId);
        if (!config || libraryFilePolicy.isReadOnly(libraryId, config.readOnly)) continue;
        const primaryFile = files.find((file) => file.id === primaryFileId) ?? null;
        const { targets } = selectWriteTargets({ files, primaryFile, mode: writeTargetModeFor(config), supports: this.supports });
        total += targets.filter((file) => resolveWriteTargetSkip(file, config, this.supports) === null).length;
      }
    }
    return total;
  }

  resolveBookFileWriteStatus(
    libraryConfig: FileWriteCapabilityLibraryConfig,
    files: readonly FileWriteCapabilityFile[],
    primaryFileId: number | null,
  ): BookFileWriteStatus {
    return resolveBookFileWriteStatus(libraryConfig, files, primaryFileId, this.supports);
  }

  /**
   * The library a write runs against and which selection mode it uses. A book without a primary
   * file has nothing to write in `primary` mode; only the all-files mode can still reach its files.
   */
  private async resolveWriteScope(
    bookId: number,
    primaryFile: PrimaryFileWriteTarget | null,
  ): Promise<{ libraryId: number; mode: WriteTargetMode } | null> {
    if (primaryFile) return { libraryId: primaryFile.libraryId, mode: writeTargetModeFor(primaryFile) };

    const scope = await this.fileWriteRepo.findFileWriteScopeForBook(bookId);
    if (!scope || writeTargetModeFor(scope) !== 'all_files') return null;
    return { libraryId: scope.libraryId, mode: 'all_files' };
  }

  /**
   * The size limit applies to what is on disk now. The stored size is unknown for some rows and lags
   * any change made outside BookOrbit, so it is only the fallback for a file that cannot be read.
   */
  private async withSizesOnDisk(targets: readonly FileWriteTarget[]): Promise<FileWriteTarget[]> {
    const sized: FileWriteTarget[] = [];
    for (const target of targets) {
      const sizeBytes = await stat(target.absolutePath, { bigint: true }).then(
        (stats) => Number(stats.size),
        () => target.sizeBytes,
      );
      sized.push(sizeBytes === target.sizeBytes ? target : { ...target, sizeBytes });
    }
    return sized;
  }

  /**
   * Each file gets the artwork of its own medium. Every medium is resolved once per run, and the
   * payload for it is built once, so a long track list shares one snapshot instead of re-reading it.
   */
  private async buildPayloadResolver(
    bookId: number,
    payload: BookWritePayload,
    writable: readonly FileWriteTarget[],
    writeCover: boolean,
  ): Promise<(file: FileWriteTarget) => BookWritePayload> {
    if (!writeCover) return () => payload;

    const payloadByMedium = new Map<CoverMedium, BookWritePayload>();
    for (const medium of new Set(writable.map((file) => coverMediumForFormat(file.format)))) {
      payloadByMedium.set(medium, { ...payload, coverBytes: await this.loadCoverBytes(bookId, medium) });
    }
    return (file) => payloadByMedium.get(coverMediumForFormat(file.format)) ?? { ...payload, coverBytes: null };
  }

  private async writeTarget(
    bookId: number,
    file: FileWriteTarget,
    payload: BookWritePayload,
    options: {
      triggeredBy: 'auto' | 'sync';
      userId: number | undefined;
      dryRun: boolean;
      suppressNotification: boolean;
      startedAt: number;
    },
    audioTrackContext?: AudioTrackContext,
  ): Promise<WriteResult> {
    const { triggeredBy, userId, dryRun, suppressNotification, startedAt } = options;
    const format = normalizeWriteFormat(file.format);
    const writer = this.registry.get(format)!;

    if (!dryRun && file.fileHash) {
      await this.fileWriteRepo.recordHashHistory(file.id, file.fileHash, 'file_write');
    }

    let result: WriteResult;
    try {
      const fieldMask = await this.resolveFieldMask(file, format, payload, dryRun);
      result = await this.lockService.withLock(file.absolutePath, () =>
        writer.write(file.absolutePath, payload, { fieldMask, dryRun, ...audioTrackContext }),
      );
    } catch (error) {
      const reason = describeWriteFailure(error, file.absolutePath);
      result = { status: 'failed', fieldsWritten: [], durationMs: 0, reason };
      this.logWriteFail(bookId, format, triggeredBy, userId, dryRun, startedAt, error, reason);
      await this.fileWriteRepo.insertLog({ bookId, bookFileId: file.id, userId: userId ?? null, format, result, triggeredBy });
      this.notifyTargetWriteFailure(bookId, reason, triggeredBy, userId, suppressNotification);
      return result;
    }

    if (result.status === 'failed' && result.reason) {
      result = { ...result, reason: describeWriteFailure(result.reason, file.absolutePath) };
    }

    if (result.status === 'success') {
      const stateRefreshed = await this.updateTargetFileState(bookId, file);
      if (!stateRefreshed) {
        const reason = 'post-write file state refresh failed';
        result = {
          status: 'failed',
          fieldsWritten: result.fieldsWritten,
          durationMs: Date.now() - startedAt,
          reason,
        };
        this.notifyTargetWriteFailure(bookId, reason, triggeredBy, userId, suppressNotification);
      }
    }
    await this.fileWriteRepo.insertLog({ bookId, bookFileId: file.id, userId: userId ?? null, format, result, triggeredBy });

    return result;
  }

  /**
   * Every field, less the ones a write would delete from a comic on no evidence. BookOrbit may never
   * have stored them, so an empty one only counts as cleared once BookOrbit has written it there.
   */
  private async resolveFieldMask(
    file: FileWriteTarget,
    format: string,
    payload: BookWritePayload,
    dryRun: boolean,
  ): Promise<Set<BookWritePayloadKey>> {
    const fieldMask = createBookWriteFieldMask();
    if (dryRun || !CBX_FORMAT_SET.has(format)) return fieldMask;

    const empty = COMIC_FIELDS_SCANS_MISS.filter((field) => {
      const value = payload[field];
      return value == null || value === '' || (Array.isArray(value) && value.length === 0);
    });
    if (empty.length === 0) return fieldMask;

    const written = await this.fileWriteRepo.findFieldsEverWritten(file.id, empty);
    for (const field of empty) {
      if (!written.has(field)) fieldMask.delete(field);
    }
    return fieldMask;
  }

  private notifyTargetWriteFailure(
    bookId: number,
    reason: string,
    triggeredBy: 'auto' | 'sync',
    userId: number | undefined,
    suppressNotification: boolean,
  ): void {
    if (!userId || triggeredBy !== 'sync' || suppressNotification) return;
    this.notificationService
      .notify({
        type: NotificationType.FileWriteBackFailed,
        title: 'File write-back failed',
        message: reason.slice(0, 200),
        scope: { kind: 'user', userId },
        meta: { bookId },
        facts: { bookId },
      })
      .catch(() => {});
  }

  private async insertSkipLogsIfSync(
    bookId: number,
    entries: readonly PlannedTarget[],
    triggeredBy: 'auto' | 'sync',
    userId: number | undefined,
  ): Promise<void> {
    if (triggeredBy !== 'sync' || entries.length === 0) return;

    const startedAt = Date.now();
    let failed = 0;
    let lastError: unknown;
    // One insert at a time: a concurrent insert per skipped file would grow with the file count.
    // A failed insert is counted rather than abandoning the rest, since the skip itself stands.
    for (const { file, skip } of entries) {
      const format = normalizeWriteFormat(file.format) || UNKNOWN_FORMAT;
      try {
        await this.fileWriteRepo.insertLog({ bookId, bookFileId: file.id, userId: userId ?? null, format, result: skip!, triggeredBy });
      } catch (error) {
        failed++;
        lastError = error;
      }
    }

    if (failed > 0) {
      const errorClass = lastError instanceof Error ? lastError.name : 'Error';
      const errorMessage = sanitizeErrorMessage(lastError instanceof Error ? lastError.message : String(lastError));
      this.logger.warn(
        `[${FILE_WRITE_SKIP_LOG_EVENT}] [fail] bookId=${bookId} attempted=${entries.length} inserted=${entries.length - failed} failed=${failed} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - skip log inserts failed`,
      );
    }
  }

  private async updateTargetFileState(bookId: number, file: FileWriteTarget): Promise<boolean> {
    const newHash = await computeFileHash(file.absolutePath).catch((err: unknown) => {
      this.logger.warn(
        `[file_write.hash_update] [fail] bookId=${bookId} bookFileId=${file.id} errorClass=${err instanceof Error ? err.constructor.name : 'Unknown'} error="${sanitizeErrorMessage(err instanceof Error ? err.message : String(err))}" - post-write hash recompute failed`,
      );
      return null;
    });

    let lastError: unknown;
    for (let attempt = 1; attempt <= FILE_STATE_REFRESH_ATTEMPTS; attempt++) {
      try {
        const stats = await stat(file.absolutePath, { bigint: true });
        await this.fileWriteRepo.updateFileStateAfterMetadataWrite(bookId, file.id, file.fileHash ?? null, {
          ...(newHash ? { fileHash: newHash } : {}),
          mtime: stats.mtime,
          sizeBytes: Number(stats.size),
          ino: stats.ino,
        });
        return true;
      } catch (err) {
        lastError = err;
        if (attempt < FILE_STATE_REFRESH_ATTEMPTS) {
          await new Promise((resolve) => setTimeout(resolve, FILE_STATE_REFRESH_RETRY_MS));
        }
      }
    }

    this.logger.warn(
      `[file_write.stat_update] [fail] bookId=${bookId} bookFileId=${file.id} attemptCount=${FILE_STATE_REFRESH_ATTEMPTS} errorClass=${lastError instanceof Error ? lastError.constructor.name : 'Unknown'} error="${sanitizeErrorMessage(lastError instanceof Error ? lastError.message : String(lastError))}" - post-write stat refresh failed`,
    );
    return false;
  }

  findNonMissingPrimaryFilesByLibrary(libraryId: number) {
    return this.fileWriteRepo.findNonMissingPrimaryFilesByLibrary(libraryId);
  }

  findLibraryWriteSettingsForBook(bookId: number) {
    return this.fileWriteRepo.findLibraryWriteSettingsForBook(bookId);
  }

  /**
   * Only the target medium's own slot is ever embedded, never the other medium as a fallback. A
   * square audiobook cover baked into an EPUB would come back as the ebook cover on the next scan.
   * A missing, empty, unreadable, or undecodable slot yields null, which leaves the file's own
   * artwork in place and still writes its metadata. Decoding once here keeps one bad cover from
   * failing every file of the book.
   */
  private async loadCoverBytes(bookId: number, medium: CoverMedium): Promise<Buffer | null> {
    const startedAt = Date.now();
    try {
      const path = await this.coverStore.resolve(bookId, { medium, variant: 'cover', strict: true });
      if (!path) return null;
      const bytes = await readFile(path);
      if (bytes.length === 0) return null;
      await inspectCoverImage(bytes);
      return bytes;
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'Error';
      const errorMessage = sanitizeErrorMessage(error instanceof Error ? error.message : String(error));
      this.logger.warn(
        `[${FILE_WRITE_COVER_EVENT}] [fail] bookId=${bookId} medium=${medium} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - cover unusable, writing metadata only`,
      );
      return null;
    }
  }

  private logWriteEnd(
    bookId: number,
    format: string,
    triggeredBy: 'auto' | 'sync',
    userId: number | undefined,
    dryRun: boolean,
    startedAt: number,
    result: WriteResult,
  ): void {
    const reasonPart = result.reason ? ` reason="${sanitizeErrorMessage(result.reason)}"` : '';
    const counts = result.fileCounts;
    const countsPart = counts
      ? ` files=${counts.processed} succeededFiles=${counts.succeeded} failedFiles=${counts.failed} skippedFiles=${counts.skipped}`
      : '';
    const message = `[${FILE_WRITE_EVENT}] [end] bookId=${bookId} format=${format || UNKNOWN_FORMAT} triggeredBy=${triggeredBy} userId=${formatUserId(userId)} dryRun=${dryRun} durationMs=${Date.now() - startedAt} status=${result.status} fieldsWritten=${result.fieldsWritten.length}${countsPart}${reasonPart} - file write completed`;
    if (triggeredBy === 'auto' && result.status === 'skipped') {
      this.logger.debug(message);
      return;
    }
    this.logger.log(message);
  }

  private logWriteFail(
    bookId: number,
    format: string,
    triggeredBy: 'auto' | 'sync',
    userId: number | undefined,
    dryRun: boolean,
    startedAt: number,
    error: unknown,
    reason: string,
  ): void {
    const errorClass = error instanceof Error ? error.name : 'Error';
    const errorMessage = sanitizeErrorMessage(reason);
    this.logger.warn(
      `[${FILE_WRITE_EVENT}] [fail] bookId=${bookId} format=${format || UNKNOWN_FORMAT} triggeredBy=${triggeredBy} userId=${formatUserId(userId)} dryRun=${dryRun} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - file write failed`,
    );
  }

  private async acquireWriteSlot(): Promise<void> {
    if (this.activeWrites < this.maxConcurrentWrites) {
      this.activeWrites++;
      return;
    }

    await new Promise<void>((resolve) => {
      this.writeQueue.push(resolve);
    });
    this.activeWrites++;
  }

  private releaseWriteSlot(): void {
    this.activeWrites = Math.max(this.activeWrites - 1, 0);
    const next = this.writeQueue.shift();
    if (next) {
      next();
    }
  }
}

export const AUDIO_COVER_SKIP_REASON = {
  noReadAlongFile: 'no read-along EPUB',
  libraryNotFound: 'library not found',
  noAudioCover: 'no audiobook cover',
} as const;

const AUDIO_COVER_CODE_BY_SKIP_REASON: Record<string, AudioCoverEmbedCode> = {
  [AUDIO_COVER_UNCHANGED_REASON]: 'unchanged',
  [READ_ONLY_LIBRARY_MESSAGE]: 'write_disabled',
  [AUDIO_COVER_SKIP_REASON.noReadAlongFile]: 'no_read_along_file',
  [AUDIO_COVER_SKIP_REASON.noAudioCover]: 'no_audio_cover',
  [AUDIO_COVER_SKIP_REASON.libraryNotFound]: 'unsupported',
  [WRITE_TARGET_SKIP_REASON.formatDisabled]: 'write_disabled',
  [WRITE_TARGET_SKIP_REASON.fileExceedsSizeLimit]: 'over_size_limit',
  [WRITE_TARGET_SKIP_REASON.formatNotSupported]: 'unsupported',
};

/** Several files that all skipped join their reasons, so the first one a client has copy for decides. */
function audioCoverEmbedCode(result: WriteResult): AudioCoverEmbedCode {
  if (result.status === 'success') return 'embedded';
  if (result.status === 'failed') return 'failed';
  for (const reason of (result.reason ?? '').split('; ')) {
    const code = AUDIO_COVER_CODE_BY_SKIP_REASON[reason];
    if (code) return code;
  }
  return 'unsupported';
}

function skipResult(
  reason: typeof READ_ONLY_LIBRARY_MESSAGE | WriteTargetSkipReason | (typeof AUDIO_COVER_SKIP_REASON)[keyof typeof AUDIO_COVER_SKIP_REASON],
): WriteResult {
  return { status: 'skipped', fieldsWritten: [], durationMs: 0, reason };
}

function skipResultOrNull(reason: WriteTargetSkipReason | null): WriteResult | null {
  return reason === null ? null : skipResult(reason);
}

/**
 * A single target's result is returned intact. Several are combined: any failure fails the book,
 * otherwise any success succeeds it, and the per-file counts beside `status` say how it got there.
 * Fields are kept even when every target skipped, because a dry run reports each target as skipped
 * with the fields it would write.
 */
function aggregateWriteResults(results: WriteResult[], durationMs: number): WriteResult {
  if (results.length === 1) {
    return results[0]!;
  }

  const fieldsWritten = [...new Set(results.flatMap((result) => result.fieldsWritten))];
  const fileCounts = countFileOutcomes(results);
  if (fileCounts.failed > 0) {
    return {
      status: 'failed',
      fieldsWritten,
      durationMs,
      reason: `${fileCounts.failed} of ${results.length} file writes failed`,
      fileCounts,
    };
  }

  if (fileCounts.succeeded > 0) {
    return { status: 'success', fieldsWritten, durationMs, fileCounts };
  }

  const reasons = [...new Set(results.map((result) => result.reason).filter((reason): reason is string => Boolean(reason)))];
  return {
    status: 'skipped',
    fieldsWritten,
    durationMs,
    reason: reasons.length > 0 ? reasons.join('; ') : 'all targets skipped',
    fileCounts,
  };
}

function countFileOutcomes(results: readonly WriteResult[]): WriteResultFileCounts {
  const counts: WriteResultFileCounts = { processed: results.length, succeeded: 0, failed: 0, skipped: 0 };
  for (const result of results) {
    if (result.status === 'success') counts.succeeded++;
    else if (result.status === 'failed') counts.failed++;
    else counts.skipped++;
  }
  return counts;
}

function resolvePositiveInteger(value: unknown, fallback: number): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric) || numeric < 1) {
    return fallback;
  }
  return Math.floor(numeric);
}

function formatUserId(userId: number | undefined): string {
  return userId == null ? 'null' : String(userId);
}

function sanitizeErrorMessage(message: string): string {
  return sanitizeLogValue(message);
}
