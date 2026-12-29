import { randomUUID } from 'node:crypto';

import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';

import type {
  BookReadingSession,
  BookReadingSessionDevice,
  BookReadingSessionListResponse,
  ReadingSessionSource,
  UserSettings,
} from '@bookorbit/types';
import { KoreaderDeviceDirectoryService } from '../../common/koreader-devices/koreader-device-directory.service';
import type { RequestUser } from '../../common/types/request-user';
import { isMeaningfulReadingSession, MIN_MEANINGFUL_READING_SECONDS, OPENING_PROGRESS_PERCENT } from '../../common/utils/progress-threshold.utils';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { resolveTimeZone } from '../../common/utils/timezone.utils';
import { BookService } from '../book/book.service';
import { AchievementEventsService, ACHIEVEMENT_EVENT_READING_SESSION_SAVED } from '../achievement/achievement-events.service';
import { ReadingSessionRelinkService } from '../user-book-status/reading-session-relink.service';
import { UserStatisticsService } from '../user-statistics/user-statistics.service';
import type { MoveBookReadingSessionsDto } from './dto/book-reading-sessions-selection.dto';
import type { CreateManualReadingSessionDto } from './dto/create-manual-reading-session.dto';
import type { ListBookReadingSessionsDto } from './dto/list-book-reading-sessions.dto';
import type { SaveReadingSessionDto } from './dto/save-reading-session.dto';
import type { UpdateBookReadingSessionDto } from './dto/update-book-reading-session.dto';
import {
  progressGain,
  ReadingSessionRepository,
  type ReadingSessionSyncOptions,
  type RecordCumulativeReadingSessionParams,
  type RecordCumulativeReadingSessionResult,
} from './reading-session.repository';

@Injectable()
export class ReadingSessionService {
  private readonly logger = new Logger(ReadingSessionService.name);

  constructor(
    private readonly repo: ReadingSessionRepository,
    private readonly bookService: BookService,
    private readonly achievementEvents: AchievementEventsService,
    private readonly userStatistics: UserStatisticsService,
    private readonly koreaderDevices: KoreaderDeviceDirectoryService,
    private readonly relink: ReadingSessionRelinkService,
  ) {}

  private resolveUserTimeZone(user: RequestUser): string {
    return resolveTimeZone((user.settings as { timezone?: unknown } | undefined)?.timezone, 'UTC');
  }

  async save(
    fileId: number,
    dto: SaveReadingSessionDto,
    user: RequestUser,
    source: ReadingSessionSource = 'web',
    sync?: ReadingSessionSyncOptions,
  ): Promise<void> {
    const event = 'reading_session.save';
    const startedAtMs = Date.now();
    this.logger.log(
      `[${event}] [start] fileId=${fileId} userId=${user.id} sessionId=${dto.sessionId} clientDurationSeconds=${dto.durationSeconds} - reading session save started`,
    );

    try {
      const file = await this.bookService.verifyFileAccess(fileId, user);

      const startedAt = new Date(dto.startedAt);
      const endedAt = new Date(dto.endedAt);
      if (Number.isNaN(startedAt.getTime()) || Number.isNaN(endedAt.getTime())) {
        throw new BadRequestException('Invalid reading session timestamps');
      }
      if (endedAt.getTime() < startedAt.getTime()) {
        throw new BadRequestException('endedAt must be greater than or equal to startedAt');
      }

      const wallClockSeconds = Math.floor((endedAt.getTime() - startedAt.getTime()) / 1000);

      // Client sends active reading time (excludes idle/hidden periods); cap it at the wall-clock
      // span to prevent the client from reporting more time than physically elapsed.
      const durationSeconds = Math.min(dto.durationSeconds, wallClockSeconds);

      const saveArgs = [
        user.id,
        fileId,
        dto.sessionId,
        startedAt,
        endedAt,
        durationSeconds,
        dto.progressDelta ?? null,
        dto.endProgress ?? null,
        source,
        this.resolveUserTimeZone(user),
      ] as const;
      const result = await this.repo.saveSession(...saveArgs, sync, dto.sessionType ?? 'read');

      this.logger.log(
        `[${event}] [end] fileId=${fileId} userId=${user.id} sessionId=${dto.sessionId} durationMs=${Date.now() - startedAtMs} outcome=${result.kind}${result.kind === 'skipped' ? ` reason=${result.reason}` : ''} - reading session save completed`,
      );

      if (result.kind === 'saved') {
        this.userStatistics.invalidateUser(user.id);
        if (file && dto.endProgress != null && isMeaningfulReadingSession(durationSeconds, dto.progressDelta)) {
          const startProgress = dto.endProgress - (dto.progressDelta ?? 0);
          // A short session can report a large gain when the reader restores a saved position.
          const openingSession =
            durationSeconds >= MIN_MEANINGFUL_READING_SECONDS &&
            startProgress >= 0 &&
            startProgress <= OPENING_PROGRESS_PERCENT &&
            startProgress < dto.endProgress;
          await this.bookService.autoUpdateReadStatusForProgress(user.id, file, dto.endProgress, {
            origin: source === 'koreader' ? 'koreader' : 'bookorbit',
            occurredAt: endedAt,
            timeZone: this.resolveUserTimeZone(user),
            openingSession,
          });
        }
        this.achievementEvents.emit(ACHIEVEMENT_EVENT_READING_SESSION_SAVED, {
          userId: user.id,
          bookFileId: fileId,
          durationSeconds,
          startedAt,
          endedAt,
          progressDelta: dto.progressDelta ?? null,
          endProgress: dto.endProgress ?? null,
          timezone: resolveTimeZone((user.settings as unknown as UserSettings)?.timezone, 'UTC'),
          source,
        });
      }
    } catch (error) {
      const errorClass = error instanceof Error ? error.constructor.name : 'UnknownError';
      const errorMessage = sanitizeLogValue(error instanceof Error ? error.message : 'unknown error');
      this.logger.warn(
        `[${event}] [fail] fileId=${fileId} userId=${user.id} sessionId=${dto.sessionId} durationMs=${Date.now() - startedAtMs} errorClass=${errorClass} error="${errorMessage}" - reading session save failed`,
      );
      throw error;
    }
  }

  async recordCumulativeSyncedSession(params: RecordCumulativeReadingSessionParams): Promise<RecordCumulativeReadingSessionResult> {
    const result = await this.repo.recordCumulativeSyncedSession(params);

    if (result.kind === 'saved' && params.bookFileId !== null) {
      const startedAt = new Date(params.endedAt.getTime() - result.durationSeconds * 1000);
      this.achievementEvents.emit(ACHIEVEMENT_EVENT_READING_SESSION_SAVED, {
        userId: params.userId,
        bookFileId: params.bookFileId,
        durationSeconds: result.durationSeconds,
        startedAt,
        endedAt: params.endedAt,
        progressDelta: result.progressDelta,
        endProgress: params.endProgress,
        timezone: params.timeZone,
      });
    }

    return result;
  }

  async deleteLegacyKoreaderSyncEstimatesBatch(limit: number): Promise<{ deleted: number }> {
    return this.repo.deleteLegacyKoreaderSyncEstimatesBatch(limit);
  }

  async createManualSession(bookId: number, dto: CreateManualReadingSessionDto, user: RequestUser): Promise<BookReadingSession> {
    const event = 'book.reading_session.create_manual';
    const startedAtMs = Date.now();
    this.logger.log(
      `[${event}] [start] bookId=${bookId} userId=${user.id} durationMinutes=${dto.durationMinutes} - create manual reading session started`,
    );

    try {
      await this.bookService.verifyBookAccess(bookId, user);

      const startedAt = new Date(dto.startedAt);
      if (Number.isNaN(startedAt.getTime())) {
        throw new BadRequestException('Invalid startedAt timestamp');
      }
      if (startedAt.getTime() > Date.now()) {
        throw new BadRequestException('startedAt cannot be in the future');
      }

      const durationSeconds = dto.durationMinutes * 60;
      const endedAt = new Date(startedAt.getTime() + durationSeconds * 1000);

      const context = await this.repo.findBookContext(bookId);
      if (!context) {
        throw new NotFoundException('Book not found');
      }

      let bookFileId: number | null = null;
      if (dto.format) {
        const match = context.files.find((f) => f.format?.toUpperCase() === dto.format!.toUpperCase());
        if (!match) {
          throw new BadRequestException(`No ${dto.format.toUpperCase()} file on this book`);
        }
        bookFileId = match.id;
      } else if (context.files.length === 1) {
        bookFileId = context.files[0].id;
      }

      let progressDelta: number | null = null;
      const endProgress = dto.endProgress ?? null;
      if (endProgress !== null) {
        const previous = (await this.repo.findLatestEndProgressBefore(user.id, bookId, startedAt)) ?? 0;
        progressDelta = progressGain(previous, endProgress);
      }

      const scope = { userId: user.id, bookId, timeZone: this.resolveUserTimeZone(user) };
      let createdId = 0;
      await this.relink.recordChange(scope, async (tx) => {
        const created = await this.repo.insertManualSession(tx, scope, {
          bookFileId,
          sessionId: `manual:${randomUUID()}`,
          startedAt,
          endedAt,
          durationSeconds,
          progressDelta,
          endProgress,
        });
        createdId = created.id;
        return [created];
      });
      const stored = await this.repo.findBookSession(user.id, bookId, createdId);
      if (!stored) throw new NotFoundException('Reading session not found');

      // No achievement event: the payload requires a non-null bookFileId, and retroactive
      // manual entries would allow farming time-based achievements.

      this.logger.log(
        `[${event}] [end] bookId=${bookId} userId=${user.id} sessionId=${createdId} durationMs=${Date.now() - startedAtMs} - create manual reading session completed`,
      );

      return stored.session;
    } catch (error) {
      const errorClass = error instanceof Error ? error.constructor.name : 'UnknownError';
      this.logger.warn(
        `[${event}] [fail] bookId=${bookId} userId=${user.id} durationMs=${Date.now() - startedAtMs} errorClass=${errorClass} error="${sanitizeLogValue(error instanceof Error ? error.message : 'unknown error')}" - create manual reading session failed`,
      );
      throw error;
    }
  }

  async listByBook(bookId: number, user: RequestUser, query: ListBookReadingSessionsDto): Promise<BookReadingSessionListResponse> {
    const event = 'book.reading_sessions.list';
    const startedAtMs = Date.now();
    this.logger.log(`[${event}] [start] bookId=${bookId} userId=${user.id} - list reading sessions started`);
    try {
      await this.bookService.verifyBookAccess(bookId, user);
      const { koreaderSessionIds, ...page } = await this.repo.listByBook(
        user.id,
        bookId,
        query.page ?? 1,
        query.pageSize ?? 25,
        query.sortBy ?? 'startedAt',
        query.sortDir ?? 'desc',
        query.dateFrom,
        query.dateTo,
        query.format,
        this.resolveUserTimeZone(user),
      );
      const devices = await this.describeSessionDevices(user.id, bookId, koreaderSessionIds);
      const result: BookReadingSessionListResponse = {
        ...page,
        items: page.items.map((item) => ({ ...item, device: devices.get(koreaderSessionIds.get(item.id) ?? '') ?? null })),
      };
      this.logger.log(
        `[${event}] [end] bookId=${bookId} userId=${user.id} durationMs=${Date.now() - startedAtMs} total=${result.total} - list reading sessions completed`,
      );
      return result;
    } catch (error) {
      const errorClass = error instanceof Error ? error.constructor.name : 'UnknownError';
      this.logger.warn(
        `[${event}] [fail] bookId=${bookId} userId=${user.id} durationMs=${Date.now() - startedAtMs} errorClass=${errorClass} error="${sanitizeLogValue(error instanceof Error ? error.message : 'unknown error')}" - list reading sessions failed`,
      );
      throw error;
    }
  }

  // The device is a label on the row, so a failed lookup leaves sessions unlabelled rather than
  // failing the whole reading log.
  private async describeSessionDevices(userId: number, bookId: number, koreaderSessionIds: ReadonlyMap<number, string>) {
    try {
      return await this.koreaderDevices.describeSessionDevices(userId, [...koreaderSessionIds.values()]);
    } catch (error) {
      const errorClass = error instanceof Error ? error.constructor.name : 'UnknownError';
      this.logger.warn(
        `[book.reading_sessions.devices] [fail] bookId=${bookId} userId=${userId} errorClass=${errorClass} error="${sanitizeLogValue(error instanceof Error ? error.message : 'unknown error')}" - session devices unresolved`,
      );
      return new Map<string, BookReadingSessionDevice>();
    }
  }

  /** Changes when a session was, how long it took or where it ended. It never touches the book's status or position. */
  async updateSession(bookId: number, sessionId: number, dto: UpdateBookReadingSessionDto, user: RequestUser): Promise<BookReadingSession> {
    return this.logged('book.reading_session.update', `bookId=${bookId} sessionId=${sessionId} userId=${user.id}`, async () => {
      await this.bookService.verifyBookAccess(bookId, user);
      const startedAt = dto.startedAt == null ? undefined : this.parseStart(dto.startedAt);
      const scope = { userId: user.id, bookId, timeZone: this.resolveUserTimeZone(user) };
      await this.relink.recordChange(scope, async (tx) => {
        const change = await this.repo.changeSession(tx, scope, sessionId, {
          startedAt,
          durationSeconds: dto.durationSeconds ?? undefined,
          endProgress: dto.endProgress,
        });
        if (!change) throw new NotFoundException('Reading session not found');
        return [change];
      });
      const stored = await this.repo.findBookSession(user.id, bookId, sessionId);
      if (!stored) throw new NotFoundException('Reading session not found');
      const { session, koreaderSessionId } = stored;
      if (koreaderSessionId === null) return session;
      const devices = await this.describeSessionDevices(user.id, bookId, new Map([[session.id, koreaderSessionId]]));
      return { ...session, device: devices.get(koreaderSessionId) ?? null };
    });
  }

  /** Moves a sitting: every named session by the same amount, so the first starts at `startedAt`. */
  async moveSessions(bookId: number, dto: MoveBookReadingSessionsDto, user: RequestUser): Promise<void> {
    await this.logged('book.reading_sessions.move', `bookId=${bookId} sessions=${dto.sessionIds.length} userId=${user.id}`, async () => {
      await this.bookService.verifyBookAccess(bookId, user);
      const startedAt = this.parseStart(dto.startedAt);
      const scope = { userId: user.id, bookId, timeZone: this.resolveUserTimeZone(user) };
      await this.relink.recordChange(scope, async (tx) => {
        const sessions = await this.repo.moveSessions(tx, scope, dto.sessionIds, startedAt);
        if (!sessions) throw new NotFoundException('Reading session not found');
        if (sessions.some(({ after }) => after && after.startedAt.getTime() > Date.now())) {
          throw new BadRequestException('Sessions cannot start in the future');
        }
        return sessions;
      });
    });
  }

  async deleteSessions(bookId: number, sessionIds: number[], user: RequestUser): Promise<void> {
    await this.logged('book.reading_sessions.delete', `bookId=${bookId} sessions=${sessionIds.length} userId=${user.id}`, async () => {
      await this.bookService.verifyBookAccess(bookId, user);
      const scope = { userId: user.id, bookId, timeZone: this.resolveUserTimeZone(user) };
      await this.relink.recordChange(scope, async (tx) => {
        const sessions = await this.repo.deleteSessions(tx, scope, sessionIds);
        if (!sessions) throw new NotFoundException('Reading session not found');
        return sessions;
      });
    });
  }

  private parseStart(value: string): Date {
    const startedAt = new Date(value);
    if (Number.isNaN(startedAt.getTime())) throw new BadRequestException('Invalid startedAt timestamp');
    if (startedAt.getTime() > Date.now()) throw new BadRequestException('startedAt cannot be in the future');
    return startedAt;
  }

  private async logged<T>(event: string, keys: string, operation: () => Promise<T>): Promise<T> {
    const startedAtMs = Date.now();
    this.logger.log(`[${event}] [start] ${keys} - reading session change started`);
    try {
      const result = await operation();
      this.logger.log(`[${event}] [end] ${keys} durationMs=${Date.now() - startedAtMs} - reading session change completed`);
      return result;
    } catch (error) {
      const errorClass = error instanceof Error ? error.constructor.name : 'UnknownError';
      this.logger.warn(
        `[${event}] [fail] ${keys} durationMs=${Date.now() - startedAtMs} errorClass=${errorClass} error="${sanitizeLogValue(error instanceof Error ? error.message : 'unknown error')}" - reading session change failed`,
      );
      throw error;
    }
  }
}
