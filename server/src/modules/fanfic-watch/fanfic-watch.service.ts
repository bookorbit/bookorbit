import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { NotificationType, type BookCard, type FanficSite, type FanficWatch } from '@bookorbit/types';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';

import type { RequestUser } from '../../common/types/request-user';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { CustomMetadataService } from '../custom-metadata/custom-metadata.service';
import { LibraryService } from '../library/library.service';
import { NotificationService } from '../notification/notification.service';
import { AppSettingsService } from '../app-settings/app-settings.service';
import { GeneratedBookFileService, GeneratedFileError } from '../upload/generated-book-file.service';
import { parseSpineIndexFromCfi, rescaleProgressPercentage } from './fanfic-cfi.utils';
import { detectFanficSite, isFanficLinkField } from './fanfic-site.utils';
import type { ReportFanficUpdateDto } from './dto/report-fanfic-update.dto';
import type { UpsertFanficWatchDto } from './dto/upsert-fanfic-watch.dto';
import { FanficWatchRepository, type FanficWatchRow } from './fanfic-watch.repository';

@Injectable()
export class FanficWatchService {
  private readonly logger = new Logger(FanficWatchService.name);

  constructor(
    private readonly repo: FanficWatchRepository,
    private readonly libraryService: LibraryService,
    private readonly customMetadata: CustomMetadataService,
    private readonly notifications: NotificationService,
    private readonly generatedFiles: GeneratedBookFileService,
    private readonly appSettings: AppSettingsService,
  ) {}

  async getForBook(bookId: number, user: RequestUser): Promise<FanficWatch | null> {
    const placement = await this.requireBook(bookId, user);
    const row = await this.repo.findByUserAndBook(user.id, bookId);
    if (!row) return null;
    return this.toWatch(row, placement);
  }

  async list(user: RequestUser, filters: { enabled?: boolean; updateAvailable?: boolean; pendingPull?: boolean }) {
    const rows = await this.repo.listForUser(user.id, filters);
    return {
      items: rows.map((row) =>
        this.toWatch(row, {
          bookId: row.bookId,
          libraryId: row.libraryId,
          organizationMode: row.organizationMode,
          title: row.bookTitle,
        }),
      ),
    };
  }

  async upsert(bookId: number, user: RequestUser, dto: UpsertFanficWatchDto): Promise<FanficWatch> {
    const event = 'fanfic_watch.upsert';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] bookId=${bookId} userId=${user.id} enabled=${dto.enabled} - upsert fanfic watch started`);

    try {
      const placement = await this.requireBook(bookId, user);
      if (placement.organizationMode === 'book_per_file' && dto.enabled) {
        throw new BadRequestException(
          'Fanfic watches require book-per-folder libraries. book_per_file libraries recreate the book on overwrite and cannot preserve reading progress.',
        );
      }

      const linkUrl = await this.resolveLinkUrl(bookId, placement.libraryId);
      if (!linkUrl) {
        throw new BadRequestException('Set a Link custom URL on this book before watching for updates.');
      }

      const site = dto.site ?? detectFanficSite(linkUrl);
      const existing = await this.repo.findByUserAndBook(user.id, bookId);
      let row: FanficWatchRow;

      if (existing) {
        row = await this.repo.update(existing.id, {
          enabled: dto.enabled,
          sourceUrl: linkUrl,
          site,
          ...(dto.baselineChapterCount !== undefined ? { baselineChapterCount: dto.baselineChapterCount } : {}),
          ...(dto.baselineUpdatedAt !== undefined ? { baselineUpdatedAt: dto.baselineUpdatedAt ? new Date(dto.baselineUpdatedAt) : null } : {}),
          ...(dto.baselineWordCount !== undefined ? { baselineWordCount: dto.baselineWordCount } : {}),
          ...(dto.enabled === false ? { updateAvailable: false, updateAvailableAt: null, pullRequestedAt: null } : {}),
        });
      } else {
        if (!dto.enabled) {
          throw new BadRequestException('Cannot create a disabled watch; enable watching instead.');
        }
        row = await this.repo.insert({
          userId: user.id,
          bookId,
          enabled: true,
          sourceUrl: linkUrl,
          site,
          baselineChapterCount: dto.baselineChapterCount ?? null,
          baselineUpdatedAt: dto.baselineUpdatedAt ? new Date(dto.baselineUpdatedAt) : null,
          baselineWordCount: dto.baselineWordCount ?? null,
        });
      }

      const watch = this.toWatch(row, placement);
      this.logger.log(
        `[${event}] [end] bookId=${bookId} userId=${user.id} watchId=${row.id} enabled=${row.enabled} durationMs=${Date.now() - startedAt} - upsert fanfic watch completed`,
      );
      return watch;
    } catch (error) {
      this.logger.error(
        `[${event}] [fail] bookId=${bookId} userId=${user.id} durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.constructor.name : 'Unknown'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - upsert fanfic watch failed`,
      );
      throw error;
    }
  }

  async reportUpdate(bookId: number, user: RequestUser, dto: ReportFanficUpdateDto): Promise<FanficWatch> {
    const event = 'fanfic_watch.report_update';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] bookId=${bookId} userId=${user.id} unchanged=${dto.unchanged === true} - report fanfic update started`);

    try {
      const placement = await this.requireBook(bookId, user);
      const existing = await this.repo.findByUserAndBook(user.id, bookId);
      if (!existing || !existing.enabled) {
        throw new NotFoundException(`No enabled fanfic watch for book ${bookId}`);
      }

      const now = new Date();
      if (dto.unchanged === true) {
        const row = await this.repo.update(existing.id, {
          lastCheckedAt: now,
          ...(dto.site ? { site: dto.site } : {}),
          ...(dto.chapterCount !== undefined ? { remoteChapterCount: dto.chapterCount } : {}),
          ...(dto.updatedAt !== undefined ? { remoteUpdatedAt: dto.updatedAt ? new Date(dto.updatedAt) : null } : {}),
          ...(dto.wordCount !== undefined ? { remoteWordCount: dto.wordCount } : {}),
        });
        this.logger.log(
          `[${event}] [end] bookId=${bookId} userId=${user.id} advanced=false durationMs=${Date.now() - startedAt} - report fanfic update completed`,
        );
        return this.toWatch(row, placement);
      }

      const advanced = this.didAdvance(existing, dto);
      const dismissed =
        existing.dismissedRemoteChapterCount != null && dto.chapterCount != null && dto.chapterCount <= existing.dismissedRemoteChapterCount;

      const shouldNotify = advanced && !dismissed && !existing.updateAvailable;
      const row = await this.repo.update(existing.id, {
        lastCheckedAt: now,
        ...(dto.site ? { site: dto.site } : {}),
        remoteChapterCount: dto.chapterCount ?? existing.remoteChapterCount,
        remoteUpdatedAt: dto.updatedAt !== undefined ? (dto.updatedAt ? new Date(dto.updatedAt) : null) : existing.remoteUpdatedAt,
        remoteWordCount: dto.wordCount ?? existing.remoteWordCount,
        ...(advanced && !dismissed
          ? {
              updateAvailable: true,
              updateAvailableAt: existing.updateAvailableAt ?? now,
              dismissedRemoteChapterCount: null,
            }
          : {}),
      });

      if (shouldNotify) {
        const title = placement.title?.trim() || `Book ${bookId}`;
        await this.notifications.notify({
          type: NotificationType.FanficNewChapters,
          title: `${title} has new chapters`,
          message: this.buildUpdateMessage(dto),
          actionUrl: `/books/${bookId}`,
          meta: {
            bookId,
            chapterCount: dto.chapterCount ?? null,
            wordCount: dto.wordCount ?? null,
            updatedAt: dto.updatedAt ?? null,
            site: dto.site ?? existing.site,
          },
          scope: { kind: 'user', userId: user.id },
        });
      }

      this.logger.log(
        `[${event}] [end] bookId=${bookId} userId=${user.id} advanced=${advanced} notified=${shouldNotify} durationMs=${Date.now() - startedAt} - report fanfic update completed`,
      );
      return this.toWatch(row, placement);
    } catch (error) {
      this.logger.error(
        `[${event}] [fail] bookId=${bookId} userId=${user.id} durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.constructor.name : 'Unknown'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - report fanfic update failed`,
      );
      throw error;
    }
  }

  async requestPull(bookId: number, user: RequestUser) {
    const placement = await this.requireBook(bookId, user);
    if (placement.organizationMode === 'book_per_file') {
      throw new BadRequestException('Pull update is not supported for book_per_file libraries.');
    }
    const existing = await this.repo.findByUserAndBook(user.id, bookId);
    if (!existing || !existing.enabled) {
      throw new NotFoundException(`No enabled fanfic watch for book ${bookId}`);
    }
    const row = await this.repo.update(existing.id, {
      pullRequestedAt: new Date(),
    });
    const watch = this.toWatch(row, placement);
    return { watch, sourceUrl: row.sourceUrl, bookId };
  }

  async dismiss(bookId: number, user: RequestUser): Promise<FanficWatch> {
    const placement = await this.requireBook(bookId, user);
    const existing = await this.repo.findByUserAndBook(user.id, bookId);
    if (!existing) throw new NotFoundException(`No fanfic watch for book ${bookId}`);
    const row = await this.repo.update(existing.id, {
      updateAvailable: false,
      updateAvailableAt: null,
      pullRequestedAt: null,
      dismissedRemoteChapterCount: existing.remoteChapterCount ?? existing.dismissedRemoteChapterCount,
    });
    return this.toWatch(row, placement);
  }

  async replaceEpub(
    bookId: number,
    user: RequestUser,
    filename: string,
    fileStream: Readable,
    meta: { chapterCount?: number | null; updatedAt?: string | null; wordCount?: number | null; site?: FanficSite },
  ) {
    const event = 'fanfic_watch.replace';
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] bookId=${bookId} userId=${user.id} filename="${sanitizeLogValue(filename)}" - fanfic epub replace started`);

    let tempDir: string | null = null;
    try {
      const placement = await this.requireBook(bookId, user);
      if (placement.organizationMode === 'book_per_file') {
        throw new BadRequestException('In-place EPUB replace requires a book_per_folder library.');
      }
      if (placement.readOnly) {
        throw new ForbiddenException('Library is read-only');
      }

      const existing = await this.repo.findByUserAndBook(user.id, bookId);
      if (!existing || !existing.enabled) {
        throw new NotFoundException(`No enabled fanfic watch for book ${bookId}`);
      }

      const target = await this.repo.findEpubFile(bookId, placement.primaryFileId);
      if (!target) throw new BadRequestException('No EPUB/KEPUB file found to replace on this book.');

      const lower = filename.toLowerCase();
      if (!lower.endsWith('.epub') && !lower.endsWith('.kepub')) {
        throw new BadRequestException('Fanfic replace accepts EPUB or KEPUB files only.');
      }

      const progressRows = await this.repo.findProgressForFile(target.id);
      const requesterProgress = progressRows.find((row) => row.userId === user.id);
      const spineIndex = parseSpineIndexFromCfi(requesterProgress?.cfi ?? null);
      const oldChapterCount = existing.baselineChapterCount;
      const newChapterCount = meta.chapterCount ?? existing.remoteChapterCount;

      const maxBytes = (await this.appSettings.getMaxUploadSizeMb()) * 1024 * 1024;
      tempDir = await mkdtemp(join(tmpdir(), 'bookorbit-fanfic-'));
      const sourcePath = join(tempDir, `replace-${randomUUID()}.epub`);
      await pipeline(fileStream, createWriteStream(sourcePath));

      let replacedFileId: number;
      try {
        const result = await this.generatedFiles.replaceFile({
          bookId,
          fileId: target.id,
          sourcePath,
          partialKey: randomUUID().slice(0, 36),
          maxBytes,
          user,
        });
        replacedFileId = result.fileId;
      } catch (error) {
        if (error instanceof GeneratedFileError) {
          throw new BadRequestException(error.message);
        }
        throw error;
      }

      const percentageUpdates = progressRows.map((row) => ({
        userId: row.userId,
        percentage: rescaleProgressPercentage({
          oldPercentage: row.percentage,
          spineIndex: parseSpineIndexFromCfi(row.cfi),
          oldChapterCount,
          newChapterCount,
        }),
      }));
      await this.repo.clearLocatorsAndSetPercentage(replacedFileId, percentageUpdates);

      const now = new Date();
      const row = await this.repo.update(existing.id, {
        updateAvailable: false,
        updateAvailableAt: null,
        pullRequestedAt: null,
        lastPulledAt: now,
        lastCheckedAt: now,
        dismissedRemoteChapterCount: null,
        baselineChapterCount: newChapterCount ?? existing.baselineChapterCount,
        baselineUpdatedAt:
          meta.updatedAt !== undefined
            ? meta.updatedAt
              ? new Date(meta.updatedAt)
              : null
            : (existing.remoteUpdatedAt ?? existing.baselineUpdatedAt),
        baselineWordCount: meta.wordCount ?? existing.remoteWordCount ?? existing.baselineWordCount,
        remoteChapterCount: newChapterCount ?? existing.remoteChapterCount,
        remoteUpdatedAt: meta.updatedAt !== undefined ? (meta.updatedAt ? new Date(meta.updatedAt) : null) : existing.remoteUpdatedAt,
        remoteWordCount: meta.wordCount ?? existing.remoteWordCount,
        ...(meta.site ? { site: meta.site } : {}),
      });

      const requesterResume = percentageUpdates.find((row) => row.userId === user.id);
      const watch = this.toWatch(row, placement);
      this.logger.log(
        `[${event}] [end] bookId=${bookId} fileId=${replacedFileId} chapterIndex=${spineIndex ?? 'null'} durationMs=${Date.now() - startedAt} - fanfic epub replace completed`,
      );
      return {
        bookId,
        fileId: replacedFileId,
        watch,
        resume: {
          chapterIndex: spineIndex,
          percentage: requesterResume?.percentage ?? null,
        },
      };
    } catch (error) {
      this.logger.error(
        `[${event}] [fail] bookId=${bookId} userId=${user.id} durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.constructor.name : 'Unknown'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - fanfic epub replace failed`,
      );
      throw error;
    } finally {
      if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async attachCardFlags(cards: BookCard[], userId: number): Promise<void> {
    const bookIds = cards.map((card) => card.id);
    const flagged = await this.repo.findUpdateAvailableBookIds(userId, bookIds);
    for (const card of cards) {
      if (flagged.has(card.id)) card.fanficUpdateAvailable = true;
    }
  }

  private async requireBook(bookId: number, user: RequestUser) {
    const placement = await this.repo.findBookPlacement(bookId);
    if (!placement) throw new NotFoundException(`Book ${bookId} not found`);
    await this.libraryService.verifyAccess(user, placement.libraryId);
    return placement;
  }

  private async resolveLinkUrl(bookId: number, libraryId: number): Promise<string | null> {
    const values = await this.customMetadata.getBookValues(bookId, libraryId);
    const link = values.find((value) => isFanficLinkField(value) && typeof value.value === 'string' && value.value.trim());
    const raw = typeof link?.value === 'string' ? link.value.trim() : '';
    return raw || null;
  }

  private didAdvance(existing: FanficWatchRow, dto: ReportFanficUpdateDto): boolean {
    if (dto.chapterCount != null) {
      const baseline = existing.baselineChapterCount ?? 0;
      if (dto.chapterCount > baseline) return true;
      if (existing.remoteChapterCount != null && dto.chapterCount > existing.remoteChapterCount) return true;
    }
    if (dto.wordCount != null) {
      const baseline = existing.baselineWordCount ?? 0;
      if (dto.wordCount > baseline) return true;
    }
    if (dto.updatedAt) {
      const remote = new Date(dto.updatedAt);
      if (!Number.isNaN(remote.getTime())) {
        const baseline = existing.baselineUpdatedAt;
        if (!baseline || remote > baseline) return true;
      }
    }
    return false;
  }

  private buildUpdateMessage(dto: ReportFanficUpdateDto): string | undefined {
    const parts: string[] = [];
    if (dto.chapterCount != null) parts.push(`${dto.chapterCount} chapters on site`);
    if (dto.wordCount != null) parts.push(`${dto.wordCount} words`);
    return parts.length > 0 ? parts.join(' · ') : undefined;
  }

  private toWatch(
    row: FanficWatchRow,
    placement: { bookId: number; libraryId: number; organizationMode: string; title?: string | null },
  ): FanficWatch {
    const organizationMode = placement.organizationMode === 'book_per_file' ? 'book_per_file' : 'book_per_folder';
    return {
      id: row.id,
      bookId: row.bookId,
      libraryId: placement.libraryId,
      enabled: row.enabled,
      sourceUrl: row.sourceUrl,
      site: row.site as FanficSite,
      bookTitle: placement.title ?? null,
      organizationMode,
      pullUnsupported: organizationMode === 'book_per_file',
      baselineChapterCount: row.baselineChapterCount,
      baselineUpdatedAt: row.baselineUpdatedAt?.toISOString() ?? null,
      baselineWordCount: row.baselineWordCount,
      remoteChapterCount: row.remoteChapterCount,
      remoteUpdatedAt: row.remoteUpdatedAt?.toISOString() ?? null,
      remoteWordCount: row.remoteWordCount,
      updateAvailable: row.updateAvailable,
      updateAvailableAt: row.updateAvailableAt?.toISOString() ?? null,
      lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
      pullRequestedAt: row.pullRequestedAt?.toISOString() ?? null,
      lastPulledAt: row.lastPulledAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
