import { LibraryScopeService, type LibraryScopeSubject } from '../../common/library-scope/library-scope.service';
import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { hash as bcryptHash } from 'bcryptjs';
import { createHash } from 'crypto';

import {
  DEFAULT_KOREADER_DEVICE_PATTERN,
  type ReadAloudDeliveryPreference,
  type KoreaderBookSyncInfo,
  type KoreaderDeviceInfo,
  type KoreaderSyncStatus,
} from '@bookorbit/types';
import { StatsCache } from '../../common/cache/stats-cache';
import type { RequestUser } from '../../common/types/request-user';
import { mapWithConcurrency } from '../../common/utils/batch.utils';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { resolveTimeZone } from '../../common/utils/timezone.utils';
import { isSemverNewer } from '../../common/utils/semver.utils';
import { KOREADER_CLIENT_LABEL, KoreaderRepository, type DeviceProgressUpsert } from './koreader.repository';
import { KoreaderChapterService } from './koreader-chapter.service';
import { KoreaderChapterExtractorService } from './koreader-chapter-extractor.service';
import { KoreaderPackageService } from './koreader-package.service';
import { pluginRequiresManualUpdate } from './koreader-plugin-update.util';
import { KoreaderPluginRepository } from './koreader-plugin.repository';
import { isPagedReadingFormat, parseKoreaderPageNumber } from './koreader-progress-position.util';
import { BookService } from '../book/book.service';
import { PositionConverterService } from '../position-converter/position-converter.service';
import { AchievementEventsService, ACHIEVEMENT_EVENT_BOOK_PROGRESS_CHANGED } from '../achievement/achievement-events.service';

const BCRYPT_ROUNDS = 12;
const SYNC_EVENT = 'koreader.sync';
const CREDENTIALS_EVENT = 'koreader.credentials';
const DEVICE_REMOVE_EVENT = 'koreader.device_remove';
const DEVICE_RETIRE_EVENT = 'koreader.device_retire';
const DEVICE_RENAME_EVENT = 'koreader.device_rename';
const FILE_NAMING_EVENT = 'koreader.file_naming';
const DEFAULT_DEVICE = 'KOReader';
const FILE_NAMING_CACHE_TTL_MS = 30_000;
const FILE_NAMING_CACHE_MAX_ENTRIES = 5_000;
const SHARED_PROGRESS_CONCURRENCY = 4;
const CHAPTER_EXTRACTION_CONCURRENCY = 2;
// Percentages from different readers disagree slightly about one place; only a clear lead counts.
const LATE_PUSH_PERCENT_EPSILON = 0.05;
const BOOKORBIT_DEVICE = 'web';
const BOOKORBIT_DEVICE_ID = 'bookorbit-web';
/** The start of a paged document, in the page-number form KOReader sends for those formats. */
const RESET_PAGED_POSITION = '1';
/** The start of a reflowable document, in the same xpointer shape the web branch synthesises. */
const RESET_REFLOWABLE_POSITION = '/body/DocFragment[1]/body';
/**
 * Only used when a device reports no position at all. A percentage cannot carry this on its
 * own: page 1 of a hundred-page comic already reads as 1%, so any threshold tight enough to
 * mean "the start" of a long book would never be reachable on a short one, and that device
 * would stay held forever.
 */
const RESET_CONVERGED_PERCENTAGE_FALLBACK = 0.01;

/** `format` routes the incoming position to the cfi or the pageNumber column. */
export interface KoreaderProgressBookFile {
  id: number;
  bookId: number;
  libraryId: number;
  format: string | null;
  progressCompatible?: boolean;
}

/** What one applied sync push changed, for callers that have to reason about the move it made. */
export interface KoreaderProgressApplyResult {
  /** Whether shared reading progress moved; false for stale pushes or pending reset holds. */
  shared: boolean;
  /** BookOrbit-scale position held before this push, across every device of this user. */
  previousPercentage: number | null;
}

export interface BulkProgressEntry {
  bookFile: KoreaderProgressBookFile;
  percentage: number;
  progress?: string;
  timestamp?: number;
}

function progressTimestamp(timestamp: number | null | undefined, receivedAt = new Date()): number {
  const receivedSeconds = Math.floor(receivedAt.getTime() / 1000);
  return Math.min(timestamp ?? receivedSeconds, receivedSeconds);
}

@Injectable()
export class KoreaderService {
  private readonly logger = new Logger(KoreaderService.name);
  private readonly fileNamingCache = new StatsCache({ ttlMs: FILE_NAMING_CACHE_TTL_MS, maxEntries: FILE_NAMING_CACHE_MAX_ENTRIES });

  constructor(
    private readonly repo: KoreaderRepository,
    private readonly pluginRepo: KoreaderPluginRepository,
    private readonly chapterService: KoreaderChapterService,
    private readonly chapterExtractor: KoreaderChapterExtractorService,
    private readonly achievementEvents: AchievementEventsService,
    private readonly positionConverter: PositionConverterService,
    private readonly bookService: BookService,
    private readonly packageService: KoreaderPackageService,
    private readonly libraryScope: LibraryScopeService,
  ) {}

  async createCredentials(userId: number, username: string, password: string, readAloudDelivery?: ReadAloudDeliveryPreference) {
    this.logger.log(`[${CREDENTIALS_EVENT}] [start] userId=${userId} username=${username} - creating credentials`);

    const existing = await this.repo.findKoreaderUser(userId);
    if (existing) throw new ConflictException('KOReader credentials already exist');

    const existingUsername = await this.repo.findKoreaderUserByUsername(username);
    if (existingUsername) throw new ConflictException('Username already taken');

    const passwordHash = await bcryptHash(password, BCRYPT_ROUNDS);
    const passwordMd5 = createHash('md5').update(password).digest('hex');

    const result = await this.repo.createKoreaderUser({
      userId,
      username,
      passwordHash,
      passwordMd5,
      ...(readAloudDelivery !== undefined ? { readAloudDelivery } : {}),
    });
    this.logger.log(`[${CREDENTIALS_EVENT}] [end] userId=${userId} username=${username} - credentials created`);
    return result;
  }

  async updateCredentials(
    userId: number,
    data: {
      username?: string;
      password?: string;
      syncEnabled?: boolean;
      hideAudioOnlyBooks?: boolean;
      readAloudDelivery?: ReadAloudDeliveryPreference;
    },
  ) {
    this.logger.log(`[${CREDENTIALS_EVENT}] [start] userId=${userId} - updating credentials`);

    const existing = await this.repo.findKoreaderUser(userId);
    if (!existing) throw new NotFoundException('KOReader credentials not found');

    const updatePayload: Record<string, unknown> = {};

    if (data.username && data.username !== existing.username) {
      const taken = await this.repo.findKoreaderUserByUsername(data.username);
      if (taken) throw new ConflictException('Username already taken');
      updatePayload.username = data.username;
    }

    if (data.password) {
      updatePayload.passwordHash = await bcryptHash(data.password, BCRYPT_ROUNDS);
      updatePayload.passwordMd5 = createHash('md5').update(data.password).digest('hex');
    }

    if (data.readAloudDelivery !== undefined) updatePayload.readAloudDelivery = data.readAloudDelivery;

    if (data.syncEnabled !== undefined) {
      updatePayload.syncEnabled = data.syncEnabled;
    }

    if (data.hideAudioOnlyBooks !== undefined) updatePayload.hideAudioOnlyBooks = data.hideAudioOnlyBooks;

    if (Object.keys(updatePayload).length > 0) {
      await this.repo.updateKoreaderUser(userId, updatePayload as Parameters<typeof this.repo.updateKoreaderUser>[1]);
    }

    this.logger.log(
      `[${CREDENTIALS_EVENT}] [end] userId=${userId} fieldsUpdated=${Object.keys(updatePayload).join(',') || 'none'} - credentials updated`,
    );
  }

  async deleteCredentials(userId: number) {
    await this.repo.deleteKoreaderUser(userId);
    this.logger.log(`[${CREDENTIALS_EVENT}] [end] userId=${userId} - credentials deleted`);
  }

  async getCredentials(userId: number) {
    const row = await this.repo.findKoreaderUser(userId);
    if (!row) return null;
    return {
      username: row.username,
      syncEnabled: row.syncEnabled,
      hideAudioOnlyBooks: row.hideAudioOnlyBooks,
      createdAt: row.createdAt.toISOString(),
      readAloudDelivery: row.readAloudDelivery ?? null,
    };
  }

  /** Whether the plugin catalog leaves out audiobook-only books for this reader. Defaults to hiding them. */
  async hidesAudioOnlyBooks(userId: number): Promise<boolean> {
    return (await this.repo.findKoreaderCatalogPreferences(userId))?.hideAudioOnlyBooks ?? true;
  }

  async testConnection(userId: number, username: string, password: string): Promise<boolean> {
    const row = await this.repo.findKoreaderUserByUsername(username);
    if (!row || row.userId !== userId) return false;

    const { compare } = await import('bcryptjs');
    const bcryptMatch = await compare(password, row.passwordHash);
    if (bcryptMatch) return true;

    const md5 = createHash('md5').update(password).digest('hex');
    return md5 === row.passwordMd5;
  }

  async saveProgress(
    user: RequestUser,
    data: { document: string; percentage: number; progress?: string; device?: string; device_id?: string; timestamp?: number },
  ) {
    const userId = user.id;
    const startedAt = Date.now();
    const device = data.device || DEFAULT_DEVICE;
    const deviceId = data.device_id || createHash('md5').update(`${device}:${userId}`).digest('hex').slice(0, 16); // codeql[js/weak-cryptographic-algorithm] - non-security device identifier

    this.logger.debug(`[${SYNC_EVENT}] [start] userId=${userId} document=${data.document.slice(0, 16)} device=${device} - save progress started`);

    const accessibleLibraryIds = await this.libraryScope.visibleIdsOrAllForUserId(userId);
    const bookFile = await this.repo.resolveBookFileByHash(data.document, accessibleLibraryIds, userId);

    if (!bookFile) {
      this.logger.debug(
        `[${SYNC_EVENT}] [fail] userId=${userId} document=${data.document.slice(0, 16)} durationMs=${Date.now() - startedAt} error="book not found" - save progress failed`,
      );
      throw new NotFoundException('Book not found for the given document hash');
    }

    await this.applyProgressForResolvedFile(
      userId,
      bookFile,
      { percentage: data.percentage, progress: data.progress, device, deviceId, timestamp: data.timestamp },
      {
        receivedAt: new Date(startedAt),
        timeZone: resolveTimeZone((user.settings as { timezone?: unknown } | undefined)?.timezone, 'UTC'),
      },
    );

    this.logger.log(
      `[${SYNC_EVENT}] [end] userId=${userId} bookFileId=${bookFile.id} device=${device} durationMs=${Date.now() - startedAt} percentage=${data.percentage} - save progress completed`,
    );

    return { document: data.document, timestamp: data.timestamp ?? Math.floor(Date.now() / 1000) };
  }

  async applyProgressForResolvedFile(
    userId: number,
    bookFile: KoreaderProgressBookFile,
    data: { percentage: number; progress?: string; device: string; deviceId: string; timestamp?: number },
    options?: { skipSharedProgress?: boolean; timeZone?: string; receivedAt?: Date },
  ): Promise<KoreaderProgressApplyResult> {
    const receivedAt = options?.receivedAt ?? new Date();
    data = {
      ...data,
      ...(bookFile.progressCompatible === false ? { progress: undefined } : {}),
      timestamp: data.timestamp == null ? undefined : progressTimestamp(data.timestamp, receivedAt),
    };
    const chapterIndex = this.chapterService.parseChapterIndexFromProgress(data.progress ?? null);

    const [previousDeviceProgress, readingProgress] = await Promise.all([
      this.repo.getLatestDeviceProgress(bookFile.id, userId),
      this.repo.getReadingProgress(bookFile.id, userId),
    ]);
    const result: KoreaderProgressApplyResult = {
      shared: false,
      previousPercentage: previousDeviceProgress?.percentage != null ? toBookorbitPercentage(previousDeviceProgress.percentage) : null,
    };

    const newestKnown = Math.max(
      previousDeviceProgress ? progressTimestamp(previousDeviceProgress.syncTimestamp, previousDeviceProgress.updatedAt) : 0,
      Math.floor((readingProgress?.updatedAt?.getTime() ?? 0) / 1000),
    );
    const late = data.timestamp != null && data.timestamp < newestKnown;
    if (late && !(await this.reachesFurther(bookFile, data, readingProgress, previousDeviceProgress?.percentage ?? null))) return result;

    this.chapterExtractor.extractAndStoreChapters(bookFile.id).catch(() => {});

    await this.repo.upsertDeviceProgress(
      {
        bookFileId: bookFile.id,
        userId,
        device: data.device,
        deviceId: data.deviceId,
        percentage: data.percentage,
        progress: data.progress ?? null,
        chapterIndex,
        syncTimestamp: data.timestamp ?? null,
      },
      receivedAt,
    );

    // A retired device that syncs again is back in service. Clearing the marker keeps it
    // visible rather than letting activity accrue against a device the user cannot see.
    await this.repo.restoreDevice(userId, data.deviceId);

    if (options?.skipSharedProgress) return result;

    if (!(await this.resolveResetHold(userId, bookFile, data))) return result;

    result.shared = await this.applySharedProgress(userId, bookFile, data, result.previousPercentage, { receivedAt, late }, options?.timeZone);
    return result;
  }

  /**
   * Whether a push that arrived after newer writes still carries the furthest reading. A book
   * closed offline is pushed on reconnection stamped with when it was closed, and anything done
   * elsewhere meanwhile, listening on a phone included, made that reading look stale. Only a
   * place past the shared one is taken; a late push that lands behind it is still dropped.
   */
  private async reachesFurther(
    bookFile: KoreaderProgressBookFile,
    data: { percentage: number; progress?: string },
    shared: { cfi: string | null; percentage: number } | null,
    devicePercentage: number | null,
  ): Promise<boolean> {
    if (shared?.cfi && data.progress && !isPagedReadingFormat(bookFile.format)) {
      const cfi = await this.convertProgressToCfi(bookFile.id, data.progress);
      const order = cfi ? this.positionConverter.compareCfi(cfi, shared.cfi) : null;
      if (order !== null) return order > 0;
    }
    const baseline = shared?.percentage ?? (devicePercentage != null ? toBookorbitPercentage(devicePercentage) : null);
    if (baseline == null) return false;
    return toBookorbitPercentage(data.percentage) > baseline + LATE_PUSH_PERCENT_EPSILON;
  }

  /**
   * Decides whether a pushed position may move shared progress while a reset is outstanding.
   *
   * The push clock cannot answer this. KOReader stamps a push with the time it sends it, not
   * the time the position was reached, so a device replaying a position from before the reset
   * looks exactly as recent as one that genuinely read on afterwards. What separates them is
   * whether that device has been observed at the reset position since the reset was made.
   *
   * The judgement is per device. Serving the reset proves nothing, because both clients can
   * classify it as a backward sync and drop it without telling anyone, so only the device's
   * own push counts, and one device converging says nothing about the others.
   */
  private async resolveResetHold(
    userId: number,
    bookFile: KoreaderProgressBookFile,
    data: { percentage: number; progress?: string; device: string; deviceId: string },
  ): Promise<boolean> {
    const resetAt = await this.repo.getProgressReset(bookFile.id, userId);
    if (!resetAt) return true;

    const atStart = isResetStartPosition(bookFile.format, data.percentage, data.progress);
    const converged = await this.repo.getConvergedResetDeviceIds(bookFile.id, userId);
    if (converged.has(data.deviceId)) {
      // This device took the reset and has since read on, so the reset has done its work and
      // must stop being served. The pull carries no device identity, so a marker kept alive
      // for some other device would be answered to this one too, and it would be asked to
      // jump back to the start on every sync for the rest of the book.
      if (!atStart) await this.repo.clearProgressReset(bookFile.id, userId);
      return true;
    }

    if (atStart) {
      await this.repo.recordResetConvergence(bookFile.id, userId, data.deviceId);
      return true;
    }

    this.logger.log(
      `[${SYNC_EVENT}] [end] userId=${userId} bookFileId=${bookFile.id} device="${sanitizeLogValue(data.device)}" deviceId="${sanitizeLogValue(data.deviceId)}" percentage=${data.percentage} resetAt=${resetAt.toISOString()} held=true - device position recorded but held behind a pending reset`,
    );
    return false;
  }

  /**
   * Bulk sibling of applyProgressForResolvedFile for whole-library sweeps. Reads every
   * file's device and reader progress in bounded batch queries, decides staleness in
   * memory so later entries observe earlier ones, writes the device rows in one
   * statement, and runs the remaining per-book work under bounded concurrency.
   *
   * A sweep can carry a stale sidecar position from a secondary device (book last opened
   * there long ago). Stale entries leave both device pull state and shared progress
   * unchanged when something newer is already known server-side.
   */
  async applyBulkProgress(
    userId: number,
    entries: BulkProgressEntry[],
    device: { device: string; deviceId: string },
    timeZone?: string,
  ): Promise<{ shared: number; stale: number; held: number }> {
    if (entries.length === 0) return { shared: 0, stale: 0, held: 0 };

    const appliedAt = new Date();
    const bookFileIds = entries.map((entry) => entry.bookFile.id);
    const [deviceRows, readerUpdatedAt, resets, convergedByFile] = await Promise.all([
      this.repo.getDeviceProgressForFiles(bookFileIds, userId),
      this.repo.getReadingProgressUpdatedAtForFiles(bookFileIds, userId),
      this.repo.getProgressResetsForFiles(bookFileIds, userId),
      this.repo.getConvergedResetDeviceIdsForFiles(bookFileIds, userId),
    ]);

    const appliedAtSeconds = Math.floor(appliedAt.getTime() / 1000);
    const fileStates = new Map<number, { otherDevicesNewest: number; ownDeviceNewest: number; latestPercentage: number | null }>();
    for (const bookFileId of new Set(bookFileIds)) {
      const rows = deviceRows.get(bookFileId) ?? [];
      let otherDevicesNewest = 0;
      let ownDeviceNewest = 0;
      for (const row of rows) {
        const rowSeconds = progressTimestamp(row.syncTimestamp, row.updatedAt);
        if (row.device === device.device && row.deviceId === device.deviceId) ownDeviceNewest = Math.max(ownDeviceNewest, rowSeconds);
        else otherDevicesNewest = Math.max(otherDevicesNewest, rowSeconds);
      }
      const readerSeconds = readerUpdatedAt.get(bookFileId);
      if (readerSeconds) otherDevicesNewest = Math.max(otherDevicesNewest, Math.floor(readerSeconds.getTime() / 1000));
      fileStates.set(bookFileId, { otherDevicesNewest, ownDeviceNewest, latestPercentage: rows[0]?.percentage ?? null });
    }

    const plans = entries.map((input) => {
      const entry = {
        ...input,
        ...(input.bookFile.progressCompatible === false ? { progress: undefined } : {}),
        timestamp: input.timestamp == null ? undefined : progressTimestamp(input.timestamp, appliedAt),
      };
      const state = fileStates.get(entry.bookFile.id)!;
      const newestKnown = Math.max(state.otherDevicesNewest, state.ownDeviceNewest);
      const stale = entry.timestamp != null && entry.timestamp < newestKnown;
      const previousPercentage = state.latestPercentage != null ? toBookorbitPercentage(state.latestPercentage) : null;
      // Mirror the row this batch is about to write, so a later entry for the same file
      // sees what a sequential apply would have seen.
      if (!stale) {
        state.ownDeviceNewest = entry.timestamp ?? appliedAtSeconds;
        state.latestPercentage = entry.percentage;
      }
      return { entry, stale, previousPercentage, heldByReset: false };
    });

    const deviceUpserts = new Map<number, DeviceProgressUpsert>();
    for (const { entry, stale } of plans) {
      if (stale) continue;
      deviceUpserts.set(entry.bookFile.id, {
        bookFileId: entry.bookFile.id,
        userId,
        device: device.device,
        deviceId: device.deviceId,
        percentage: entry.percentage,
        progress: entry.progress ?? null,
        chapterIndex: this.chapterService.parseChapterIndexFromProgress(entry.progress ?? null),
        syncTimestamp: entry.timestamp ?? null,
      });
    }
    if (deviceUpserts.size > 0) await this.repo.upsertDeviceProgressMany([...deviceUpserts.values()], appliedAt);
    await this.repo.restoreDevice(userId, device.deviceId);

    // A sweep carries the device's whole shelf, so a book the user reset in BookOrbit shows up
    // here holding its pre-reset sidecar position. Same judgement as a single push, for the one
    // device this sweep speaks for.
    const convergedResetFileIds = new Set<number>();
    const retiredResetFileIds = new Set<number>();
    for (const plan of plans) {
      if (plan.stale) continue;
      const bookFileId = plan.entry.bookFile.id;
      if (!resets.get(bookFileId)) continue;
      const atStart = isResetStartPosition(plan.entry.bookFile.format, plan.entry.percentage, plan.entry.progress);
      if (convergedByFile.get(bookFileId)?.has(device.deviceId)) {
        if (!atStart) retiredResetFileIds.add(bookFileId);
        continue;
      }
      if (atStart) convergedResetFileIds.add(bookFileId);
      else plan.heldByReset = true;
    }
    for (const bookFileId of convergedResetFileIds) await this.repo.recordResetConvergence(bookFileId, userId, device.deviceId);
    for (const bookFileId of retiredResetFileIds) await this.repo.clearProgressReset(bookFileId, userId);

    const held = plans.filter((plan) => plan.heldByReset).length;
    if (held > 0) {
      this.logger.log(
        `[${SYNC_EVENT}] [end] userId=${userId} deviceId="${sanitizeLogValue(device.deviceId)}" held=${held} - bulk positions recorded but held behind pending resets`,
      );
    }

    const shared = plans.filter((plan) => !plan.stale && !plan.heldByReset);
    // Chapter extraction parses an EPUB per file, so it stays off the request path as it
    // does for a single sync, but bounded instead of one unawaited call per item.
    const extractionFileIds = [...new Set(shared.map((plan) => plan.entry.bookFile.id))];
    void mapWithConcurrency(extractionFileIds, CHAPTER_EXTRACTION_CONCURRENCY, async (bookFileId) => {
      await this.chapterExtractor.extractAndStoreChapters(bookFileId).catch(() => {});
    });

    // Several entries can resolve to one book through different files, and the status and
    // reread heuristics depend on order, so one book's entries stay sequential.
    const byBook = new Map<number, typeof shared>();
    for (const plan of shared) {
      const group = byBook.get(plan.entry.bookFile.bookId);
      if (group) group.push(plan);
      else byBook.set(plan.entry.bookFile.bookId, [plan]);
    }
    const sharedCounts = await mapWithConcurrency([...byBook.values()], SHARED_PROGRESS_CONCURRENCY, async (group) => {
      let count = 0;
      for (const plan of group) {
        const applied = await this.applySharedProgress(
          userId,
          plan.entry.bookFile,
          { percentage: plan.entry.percentage, progress: plan.entry.progress, timestamp: plan.entry.timestamp },
          plan.previousPercentage,
          { receivedAt: appliedAt },
          timeZone,
        );
        if (applied) count++;
      }
      return count;
    });

    const sharedCount = sharedCounts.reduce((total, count) => total + count, 0);
    return { shared: sharedCount, stale: plans.length - sharedCount - held, held };
  }

  private async applySharedProgress(
    userId: number,
    bookFile: KoreaderProgressBookFile,
    data: { percentage: number; progress?: string; timestamp?: number },
    previousPercentage: number | null,
    { receivedAt, late }: { receivedAt: Date; late?: boolean },
    timeZone?: string,
  ): Promise<boolean> {
    const bookorbitPercentage = toBookorbitPercentage(data.percentage);
    // KOReader reports a paged document's position as a page number and a reflowable one's as
    // an xpointer, and the web reader resumes from a different column for each, so the format
    // decides which one this position becomes.
    const paged = isPagedReadingFormat(bookFile.format);
    const cfi = !paged && data.progress ? await this.convertProgressToCfi(bookFile.id, data.progress) : null;
    const pageNumber = paged ? parseKoreaderPageNumber(data.progress) : null;
    const readAt = data.timestamp ? new Date(data.timestamp * 1000) : receivedAt;
    const applied = await this.repo.upsertReadingProgress({
      bookFileId: bookFile.id,
      userId,
      percentage: bookorbitPercentage,
      cfi,
      xpointer: data.progress ?? null,
      pageNumber,
      receivedAt,
      // A late push moves the page now, which is what other clients need to see; the narration
      // below and last-read ordering still judge it by when it was read, so newer listening
      // keeps its marker.
      readAt: late ? receivedAt : readAt,
      lastReadAt: readAt,
    });
    if (!applied) return false;
    await this.bookService.syncKoboReadingStateForExternalProgress(userId, bookFile.id, bookorbitPercentage).catch(() => undefined);
    await this.bookService
      .syncAudioProgressForExternalEbookProgress(userId, bookFile.bookId, bookFile.id, bookorbitPercentage, {
        cfi,
        koreaderProgress: data.progress ?? null,
        sourceUpdatedAt: readAt,
        savedFrom: KOREADER_CLIENT_LABEL,
      })
      .catch(() => undefined);
    const strongRereadEvidence = previousPercentage !== null && previousPercentage - bookorbitPercentage >= 10;
    const positionUnchanged = previousPercentage !== null && Math.abs(previousPercentage - bookorbitPercentage) <= LATE_PUSH_PERCENT_EPSILON;
    await this.bookService.autoUpdateReadStatusForProgress(userId, bookFile, bookorbitPercentage, {
      origin: 'koreader',
      occurredAt: data.timestamp ? new Date(data.timestamp * 1000) : new Date(),
      timeZone,
      strongRereadEvidence,
      positionUnchanged,
    });
    this.achievementEvents.emit(ACHIEVEMENT_EVENT_BOOK_PROGRESS_CHANGED, {
      userId,
      bookId: bookFile.bookId,
      bookFileId: bookFile.id,
      progress: bookorbitPercentage,
      source: 'koreader',
    });
    return true;
  }

  private async convertProgressToCfi(bookFileId: number, xpointer: string): Promise<string | null> {
    try {
      const outcome = await this.positionConverter.xpointerPointToCfi({ bookFileId, pos: xpointer });
      return outcome.status === 'failed' ? null : (outcome.cfi ?? null);
    } catch {
      return null;
    }
  }

  async getProgress(userId: number, documentHash: string) {
    const accessibleLibraryIds = await this.libraryScope.visibleIdsOrAllForUserId(userId);
    const bookFile = await this.repo.resolveBookFileByHash(documentHash, accessibleLibraryIds, userId);

    if (!bookFile) return null;

    // An outstanding reset is answered before anything stored, and answered with a position
    // rather than with silence. An empty body reads as "this server knows nothing about your
    // book", which is the one reply that leaves the device certain its own position is the
    // only one there is, and it pushes it back. Zero attributed to BookOrbit is a position the
    // device can act on, and the plugin's default forward strategy puts it to the reader.
    const resetAt = await this.repo.getProgressReset(bookFile.id, userId);
    if (resetAt) {
      this.logger.log(
        `[${SYNC_EVENT}] [end] userId=${userId} bookFileId=${bookFile.id} resetAt=${resetAt.toISOString()} - reset position served to device`,
      );
      return {
        document: documentHash,
        percentage: 0,
        // A real position, not an empty string: KOReader's own kosync plugin feeds this
        // straight to GotoPage or GotoXPointer with no percentage fallback, so an empty value
        // leaves it sitting exactly where it was. This is also the position a converged push
        // has to report back, so what we ask for and what we accept are the same thing.
        progress: isPagedReadingFormat(bookFile.format) ? RESET_PAGED_POSITION : RESET_REFLOWABLE_POSITION,
        device: BOOKORBIT_DEVICE,
        device_id: BOOKORBIT_DEVICE_ID,
        // Stamped now rather than when the user reset, because a live marker is a standing
        // instruction. Both clients compare this against their last page turn and default
        // backward syncs to disabled, so the original time would lose that comparison on any
        // pull deferred past a page turn, and be discarded without ever prompting.
        timestamp: Math.floor(Date.now() / 1000),
      };
    }

    const latestDevice = await this.repo.getLatestDeviceProgress(bookFile.id, userId);
    const readingProg = await this.repo.getReadingProgress(bookFile.id, userId);

    if (!latestDevice && !readingProg) return null;

    // Compare server timestamps to find the most recent source.
    // reading_progress.updatedAt is only set by the web reader (KOReader sync deliberately
    // preserves the existing value), so this comparison is accurate.
    const deviceTime = latestDevice?.updatedAt?.getTime() ?? 0;
    const readerTime = readingProg?.updatedAt?.getTime() ?? 0;

    if (latestDevice && deviceTime >= readerTime) {
      const deviceName = (await this.repo.getDeviceNames(userId, [latestDevice.deviceId])).get(latestDevice.deviceId);
      return {
        document: documentHash,
        percentage: latestDevice.percentage,
        progress: bookFile.progressCompatible === false ? null : (latestDevice.progress ?? ''),
        device: latestDevice.device,
        device_id: latestDevice.deviceId,
        // An addition to the kosync reply, read by the BookOrbit plugin only. `device` stays the
        // reported model, because that is what a device recognises its own pushes by.
        ...(deviceName ? { device_name: deviceName } : {}),
        timestamp: progressTimestamp(latestDevice.syncTimestamp, latestDevice.updatedAt),
      };
    }

    if (readingProg) {
      let xpointer = bookFile.progressCompatible === false ? null : (readingProg.koreaderProgress ?? null);
      const paged = isPagedReadingFormat(bookFile.format);
      // A BookOrbit client write clears koreaderProgress for a paged file and keeps only the
      // page, so the page is what KOReader has to be sent back, in the form it reports itself.
      if (
        bookFile.progressCompatible !== false &&
        paged &&
        parseKoreaderPageNumber(xpointer) === null &&
        isServablePageNumber(readingProg.pageNumber)
      ) {
        xpointer = String(readingProg.pageNumber);
      }
      if (bookFile.progressCompatible !== false && !xpointer && readingProg.cfi && !paged) {
        const startedAt = Date.now();
        try {
          const outcome = await this.positionConverter.cfiPointToXpointer({ bookFileId: bookFile.id, cfi: readingProg.cfi });
          // A chapter start would override the percentage fallback and discard the text offset.
          if (outcome.status !== 'failed' && outcome.pos0) xpointer = outcome.pos0;
        } catch (error) {
          this.logger.warn(
            `[${SYNC_EVENT}] [fail] userId=${userId} bookFileId=${bookFile.id} durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? sanitizeLogValue(error.name) : 'unknown'} - position conversion failed; serving percentage fallback`,
          );
        }
      }

      return {
        document: documentHash,
        percentage: toKoreaderPercentage(readingProg.percentage),
        progress: xpointer,
        // Both stay as they are whichever client it was: the plugin knows a reset by them.
        device: BOOKORBIT_DEVICE,
        device_id: BOOKORBIT_DEVICE_ID,
        ...(readingProg.savedFrom ? { device_name: readingProg.savedFrom } : {}),
        timestamp: Math.floor(readerTime / 1000),
      };
    }

    return null;
  }

  async getSyncStatus(userId: number): Promise<KoreaderSyncStatus> {
    const [credentials, deviceRows, deviceSettings, totalSyncedBooks, sweepRows, pluginTotals, versionInfo, retirements, deviceNames] =
      await Promise.all([
        this.getCredentials(userId),
        this.repo.getDevicesList(userId),
        this.repo.getDeviceFileNamingPatterns(userId),
        this.repo.getTotalSyncedBooks(userId),
        this.pluginRepo.listSweeps(userId),
        this.pluginRepo.getPluginTotals(userId),
        this.packageService.getVersionInfo(),
        this.repo.listRetiredDeviceIds(userId),
        this.repo.getDeviceNames(userId),
      ]);
    const deliveryRows = await this.repo.getDeviceDeliverySettingsForDevices(userId, [
      ...deviceRows.map((row) => row.deviceId),
      ...sweepRows.map((row) => row.deviceId),
    ]);
    const deliveryByDevice = new Map(deliveryRows.map((row) => [row.deviceId, row.readAloudDelivery]));
    const devices = this.mapDevices(deviceRows, deviceSettings, deviceNames).map((device) => ({
      ...device,
      readAloudDelivery: deliveryByDevice.get(device.deviceId) ?? null,
    }));
    // Rows are ordered newest first, so the first active device is the last sync that still counts.
    const lastSyncAt = devices.find((device) => device.retiredAt === null)?.lastSyncAt ?? null;
    const latestPluginVersion = versionInfo.pluginVersion === 'unknown' ? null : versionInfo.pluginVersion;
    const settingsByDevice = new Map(deviceSettings.map((setting) => [setting.deviceId, setting]));
    const sweeps = sweepRows.map((row) => {
      const setting = settingsByDevice.get(row.deviceId);
      return {
        deviceId: row.deviceId,
        deviceModel: row.deviceModel,
        deviceName: deviceNames.get(row.deviceId) ?? null,
        readAloudDelivery: deliveryByDevice.get(row.deviceId) ?? null,
        pluginVersion: row.pluginVersion,
        latestPluginVersion,
        updateAvailable: isSemverNewer(latestPluginVersion, row.pluginVersion),
        requiresManualUpdate: pluginRequiresManualUpdate(row.pluginVersion),
        lastSweepAt: row.lastSweepAt.toISOString(),
        lastSweepBooksMatched: row.lastSweepBooksMatched,
        lastSweepPageStats: row.lastSweepPageStats,
        lastSweepAnnotations: row.lastSweepAnnotations,
        retiredAt: retirements.get(row.deviceId)?.toISOString() ?? null,
        fileNamingPattern: setting?.fileNamingPattern ?? null,
        seriesFileNamingPattern: setting?.seriesFileNamingPattern ?? null,
        standaloneFileNamingPattern: setting?.standaloneFileNamingPattern ?? null,
      };
    });
    const pluginUpdateAvailable = sweeps.some((sweep) => sweep.retiredAt === null && sweep.updateAvailable === true);

    return { credentials, devices, totalSyncedBooks, lastSyncAt, latestPluginVersion, pluginUpdateAvailable, sweeps, pluginTotals };
  }

  async getDevices(userId: number): Promise<KoreaderDeviceInfo[]> {
    const [rows, settings, names] = await Promise.all([
      this.repo.getDevicesList(userId),
      this.repo.getDeviceFileNamingPatterns(userId),
      this.repo.getDeviceNames(userId),
    ]);
    return this.mapDevices(rows, settings, names);
  }

  private mapDevices(
    rows: Awaited<ReturnType<KoreaderRepository['getDevicesList']>>,
    settings: Awaited<ReturnType<KoreaderRepository['getDeviceFileNamingPatterns']>>,
    names: ReadonlyMap<string, string>,
  ): KoreaderDeviceInfo[] {
    const settingsByDevice = new Map(settings.map((setting) => [setting.deviceId, setting]));
    return rows.map((r) => {
      const setting = settingsByDevice.get(r.deviceId);
      return {
        device: r.device,
        deviceName: names.get(r.deviceId) ?? null,
        deviceId: r.deviceId,
        lastSyncAt: r.lastSyncAt.toISOString(),
        lastBookTitle: r.lastBookTitle,
        retiredAt: r.retiredAt?.toISOString() ?? null,
        fileNamingPattern: setting?.fileNamingPattern ?? null,
        seriesFileNamingPattern: setting?.seriesFileNamingPattern ?? null,
        standaloneFileNamingPattern: setting?.standaloneFileNamingPattern ?? null,
      };
    });
  }

  async getKoreaderUserDefaultPattern(userId: number): Promise<string> {
    return this.fileNamingCache.get(this.fileNamingCacheScope(userId), 'user-default', async () => {
      return (await this.repo.getKoreaderUserDefaultPattern(userId)) ?? DEFAULT_KOREADER_DEVICE_PATTERN;
    });
  }

  async setKoreaderUserDefaultPattern(userId: number, pattern: string): Promise<void> {
    const startedAt = Date.now();
    this.logger.log(`[${FILE_NAMING_EVENT}] [start] userId=${userId} scope=user-default - file naming pattern update started`);

    try {
      await this.repo.setKoreaderUserDefaultPattern(userId, pattern);
      this.fileNamingCache.clearForScope(this.fileNamingCacheScope(userId));
      this.logger.log(
        `[${FILE_NAMING_EVENT}] [end] userId=${userId} scope=user-default durationMs=${Date.now() - startedAt} - file naming pattern updated`,
      );
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      this.logger.error(
        `[${FILE_NAMING_EVENT}] [fail] userId=${userId} scope=user-default durationMs=${Date.now() - startedAt} errorClass=${errorClass} - file naming pattern update failed`,
      );
      throw error;
    }
  }

  getDeviceFileNamingPattern(userId: number, deviceId: string) {
    return this.fileNamingCache.get(this.fileNamingCacheScope(userId), `device:${deviceId}`, () => {
      return this.repo.getDeviceFileNamingPattern(userId, deviceId);
    });
  }

  async setDeviceFileNamingPattern(
    userId: number,
    deviceId: string,
    config: { fileNamingPattern: string; seriesFileNamingPattern: string; standaloneFileNamingPattern: string },
  ): Promise<void> {
    const startedAt = Date.now();
    const safeDeviceId = sanitizeLogValue(deviceId);
    this.logger.log(`[${FILE_NAMING_EVENT}] [start] userId=${userId} deviceId="${safeDeviceId}" scope=device - file naming pattern update started`);

    try {
      await this.repo.setDeviceFileNamingPattern(userId, deviceId, config);
      this.fileNamingCache.clearForScope(this.fileNamingCacheScope(userId));
      this.logger.log(
        `[${FILE_NAMING_EVENT}] [end] userId=${userId} deviceId="${safeDeviceId}" scope=device durationMs=${Date.now() - startedAt} - file naming pattern updated`,
      );
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      this.logger.error(
        `[${FILE_NAMING_EVENT}] [fail] userId=${userId} deviceId="${safeDeviceId}" scope=device durationMs=${Date.now() - startedAt} errorClass=${errorClass} - file naming pattern update failed`,
      );
      throw error;
    }
  }

  async clearDeviceFileNamingPattern(userId: number, deviceId: string): Promise<void> {
    const startedAt = Date.now();
    const safeDeviceId = sanitizeLogValue(deviceId);
    this.logger.log(`[${FILE_NAMING_EVENT}] [start] userId=${userId} deviceId="${safeDeviceId}" scope=device - file naming pattern clear started`);

    try {
      await this.repo.clearDeviceFileNamingPattern(userId, deviceId);
      this.fileNamingCache.clearForScope(this.fileNamingCacheScope(userId));
      this.logger.log(
        `[${FILE_NAMING_EVENT}] [end] userId=${userId} deviceId="${safeDeviceId}" scope=device durationMs=${Date.now() - startedAt} - file naming pattern cleared`,
      );
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      this.logger.error(
        `[${FILE_NAMING_EVENT}] [fail] userId=${userId} deviceId="${safeDeviceId}" scope=device durationMs=${Date.now() - startedAt} errorClass=${errorClass} - file naming pattern clear failed`,
      );
      throw error;
    }
  }

  async removeDevice(userId: number, deviceId: string): Promise<void> {
    const startedAt = Date.now();
    const safeDeviceId = sanitizeLogValue(deviceId);
    this.logger.log(`[${DEVICE_REMOVE_EVENT}] [start] userId=${userId} deviceId="${safeDeviceId}" - remove device started`);

    const deletedRows = await this.repo.removeDevice(userId, deviceId);

    if (deletedRows === 0) {
      this.logger.warn(
        `[${DEVICE_REMOVE_EVENT}] [fail] userId=${userId} deviceId="${safeDeviceId}" durationMs=${Date.now() - startedAt} errorClass=NotFoundException error="device not found" - remove device failed`,
      );
      throw new NotFoundException('KOReader device not found');
    }

    this.fileNamingCache.clearForScope(this.fileNamingCacheScope(userId));

    this.logger.log(
      `[${DEVICE_REMOVE_EVENT}] [end] userId=${userId} deviceId="${safeDeviceId}" durationMs=${Date.now() - startedAt} deletedRows=${deletedRows} - remove device completed`,
    );
  }

  /**
   * Retiring hides a decommissioned device without touching a byte of what it synced.
   * Restoring is the same call with `retired: false`, and a device that syncs again
   * restores itself.
   */
  async setDeviceRetired(userId: number, deviceId: string, retired: boolean): Promise<void> {
    const startedAt = Date.now();
    const safeDeviceId = sanitizeLogValue(deviceId);

    if (!(await this.repo.deviceExists(userId, deviceId))) {
      this.logger.warn(
        `[${DEVICE_RETIRE_EVENT}] [fail] userId=${userId} deviceId="${safeDeviceId}" retired=${retired} durationMs=${Date.now() - startedAt} errorClass=NotFoundException error="device not found" - set device retired failed`,
      );
      throw new NotFoundException('KOReader device not found');
    }

    if (retired) await this.repo.retireDevice(userId, deviceId);
    else await this.repo.restoreDevice(userId, deviceId);

    this.logger.log(
      `[${DEVICE_RETIRE_EVENT}] [end] userId=${userId} deviceId="${safeDeviceId}" retired=${retired} durationMs=${Date.now() - startedAt} - set device retired completed`,
    );
  }

  /** Sets the name BookOrbit shows for a device, or clears it with `null`. The reported model is left alone. */
  async setDeviceName(userId: number, deviceId: string, name: string | null): Promise<void> {
    const startedAt = Date.now();
    const safeDeviceId = sanitizeLogValue(deviceId);

    if (!(await this.repo.deviceExists(userId, deviceId))) {
      this.logger.warn(
        `[${DEVICE_RENAME_EVENT}] [fail] userId=${userId} deviceId="${safeDeviceId}" durationMs=${Date.now() - startedAt} errorClass=NotFoundException error="device not found" - set device name failed`,
      );
      throw new NotFoundException('KOReader device not found');
    }

    if (name === null) await this.repo.clearDeviceName(userId, deviceId);
    else await this.repo.setDeviceName(userId, deviceId, name);

    this.logger.log(
      `[${DEVICE_RENAME_EVENT}] [end] userId=${userId} deviceId="${safeDeviceId}" named=${name !== null} durationMs=${Date.now() - startedAt} - set device name completed`,
    );
  }

  private fileNamingCacheScope(userId: number): string {
    return `koreader-file-naming:${userId}`;
  }

  async getBookProgress(user: LibraryScopeSubject, bookId: number): Promise<KoreaderBookSyncInfo | null> {
    const userId = user.id;
    const accessibleLibraryIds = await this.libraryScope.visibleIdsOrAll(user);
    const bookFile = await this.repo.findProgressBookFileByBookId(bookId, userId, accessibleLibraryIds);
    if (!bookFile) return null;
    const bookFileId = bookFile.id;

    const { deviceProgress, readingProgress } = await this.repo.getBookProgressForDashboard(bookFileId, userId);
    if (deviceProgress.length === 0 && !readingProgress) return null;

    const [chapters, deviceNames] = await Promise.all([
      this.repo.getChapters(bookFileId),
      this.repo.getDeviceNames(
        userId,
        deviceProgress.map((dp) => dp.deviceId),
      ),
    ]);
    const readerTime = readingProgress?.updatedAt?.getTime() ?? 0;

    // A held device's row can be newer than everything else and still not be the canonical
    // position, because it is a position the user asked to discard. Scoped to the devices
    // actually being held: once a device takes the reset, its reading counts again even though
    // the marker stays live for whichever devices have not.
    const resetAt = await this.repo.getProgressReset(bookFileId, userId);
    const convergedDeviceIds = resetAt ? await this.repo.getConvergedResetDeviceIds(bookFileId, userId) : null;
    const isHeld = (deviceId: string) => convergedDeviceIds !== null && !convergedDeviceIds.has(deviceId);
    const heldDevices = deviceProgress.filter((dp) => isHeld(dp.deviceId));
    const liveDevice = deviceProgress.find((dp) => !isHeld(dp.deviceId));
    const liveDeviceTime = liveDevice?.updatedAt?.getTime() ?? 0;
    const isKoreaderLatest = liveDevice && liveDeviceTime >= readerTime;
    const canonicalPercentage = isKoreaderLatest ? toBookorbitPercentage(liveDevice.percentage ?? 0) : (readingProgress?.percentage ?? 0);
    const canonicalTime = isKoreaderLatest ? Math.max(liveDeviceTime, readerTime) : readerTime;
    const canonicalChapterIndex = isKoreaderLatest ? (liveDevice.chapterIndex ?? null) : null;

    const lastWriteTime = await this.repo.getLastFileWriteTime(bookFileId);
    const fileModifiedSinceLastSync =
      !!lastWriteTime &&
      deviceProgress.some((dp) => {
        const dpTime = dp.updatedAt?.getTime() ?? 0;
        return dpTime > 0 && lastWriteTime > new Date(dpTime);
      });

    return {
      bookId,
      bookFileId,
      canonicalPercentage,
      canonicalChapterIndex,
      canonicalChapterTitle: canonicalChapterIndex != null ? (chapters.find((c) => c.chapterIndex === canonicalChapterIndex)?.title ?? null) : null,
      canonicalSource: isKoreaderLatest ? 'koreader' : 'web_reader',
      canonicalUpdatedAt: new Date(canonicalTime).toISOString(),
      devices: deviceProgress.map((dp) => ({
        device: dp.device,
        deviceName: deviceNames.get(dp.deviceId) ?? null,
        deviceId: dp.deviceId,
        percentage: toBookorbitPercentage(dp.percentage ?? 0),
        chapterIndex: dp.chapterIndex,
        chapterTitle: dp.chapterIndex != null ? (chapters.find((c) => c.chapterIndex === dp.chapterIndex)?.title ?? null) : null,
        updatedAt: dp.updatedAt!.toISOString(),
      })),
      fileModifiedSinceLastSync,
      heldByReset: heldDevices.map((dp) => ({
        device: dp.device,
        deviceName: deviceNames.get(dp.deviceId) ?? null,
        deviceId: dp.deviceId,
        percentage: toBookorbitPercentage(dp.percentage ?? 0),
        updatedAt: dp.updatedAt!.toISOString(),
      })),
    };
  }

  /**
   * Accepts a held device's position and stops holding it. The reader answered the prompt on
   * the device and said no, and without this the only ways out are reading the book in
   * BookOrbit or resetting again, neither of which is reachable from seeing the hold.
   */
  async releaseResetHold(user: LibraryScopeSubject, bookId: number, deviceId: string): Promise<void> {
    const userId = user.id;
    const startedAt = Date.now();
    const accessibleLibraryIds = await this.libraryScope.visibleIdsOrAll(user);
    const bookFile = await this.repo.findProgressBookFileByBookId(bookId, userId, accessibleLibraryIds);
    if (!bookFile) throw new NotFoundException(`No synced file found for book ${bookId}`);

    const held = await this.repo.getDeviceProgressForDevice(bookFile.id, userId, deviceId);
    if (!held) throw new NotFoundException(`No KOReader progress found for device on book ${bookId}`);

    // Checked before writing, so a hold released twice, or released as the device converges on
    // its own, answers with a plain 404 rather than tripping the marker's foreign key.
    if ((await this.repo.getProgressReset(bookFile.id, userId)) === null) {
      throw new NotFoundException(`No pending reset for book ${bookId}`);
    }

    // Retired outright rather than recorded as convergence: the reader has said this position
    // is the one they want, so leaving the marker live would have the next pull answer zero
    // and ask the same device to go back to the start again.
    await this.repo.clearProgressReset(bookFile.id, userId);
    await this.applySharedProgress(
      userId,
      bookFile,
      { percentage: held.percentage ?? 0, progress: held.progress ?? undefined, timestamp: held.syncTimestamp ?? undefined },
      null,
      { receivedAt: new Date(startedAt) },
    );

    this.logger.log(
      `[${SYNC_EVENT}] [end] userId=${userId} bookFileId=${bookFile.id} deviceId="${sanitizeLogValue(deviceId)}" durationMs=${Date.now() - startedAt} - reset hold released to the device position`,
    );
  }
}

/**
 * Whether a reported position is the start of the book, which is what a device landing on a
 * reset looks like. Routed by format because KOReader describes the two kinds of document
 * differently, and judged on the position rather than the percentage wherever one is sent.
 */
export function isResetStartPosition(format: string | null | undefined, percentage: number, progress?: string | null): boolean {
  if (isPagedReadingFormat(format)) {
    const page = parseKoreaderPageNumber(progress);
    if (page !== null) return page <= 1;
  } else {
    const trimmed = progress?.trim();
    // The percentage has to agree for a reflowable book. An EPUB with a single spine item puts
    // every position in the first fragment, so the fragment alone would call a device converged
    // wherever it happens to be sitting. Paged formats need no such guard, because a page
    // number says exactly where the reader is however short the book.
    if (trimmed) {
      return /^\/body(?:\[1\])?\/DocFragment\[1\](\/|$)/.test(trimmed) && percentage <= RESET_CONVERGED_PERCENTAGE_FALLBACK;
    }
  }
  return percentage <= RESET_CONVERGED_PERCENTAGE_FALLBACK;
}

function toBookorbitPercentage(koreaderPct: number): number {
  return Math.round(koreaderPct * 10000) / 100;
}

function toKoreaderPercentage(bookorbitPct: number): number {
  return Math.round(bookorbitPct * 100) / 10000;
}

function isServablePageNumber(pageNumber: number | null | undefined): pageNumber is number {
  return typeof pageNumber === 'number' && Number.isSafeInteger(pageNumber) && pageNumber >= 1;
}
