import { Inject, Injectable } from '@nestjs/common';
import { and, asc, count, countDistinct, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, ne, notInArray, or, sql, sum } from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { ReadingAttemptOutcome } from '@bookorbit/types';

import { addDateKeyDays } from '../../common/utils/reading-daily-stats.utils';
import { resolveTimeZone, toDateKeyInTimeZone, toTimeZoneStartOfDay } from '../../common/utils/timezone.utils';
import { DB } from '../../db';
import { workKeySql } from '../../db/book-work-key';
import { postgresTimeZone } from '../../db/postgres-timezone';
import * as schema from '../../db/schema';
import {
  achievements,
  appSettings,
  userAchievements,
  userBookStatus,
  userBookRatings,
  readingSessions,
  readingAttempts,
  annotations,
  collections,
  books,
  bookFiles,
  bookMetadata,
  bookGenres,
  bookAuthors,
  userReadingDailyStats,
  userLibraryAccess,
  koreaderDeviceProgress,
  koboReadingStates,
  userAchievementResets,
  users,
} from '../../db/schema';
import type { AchievementRow, NewAchievement, UserAchievementRow } from '../../db/schema';
import {
  andRaw,
  annotationCounts,
  attemptEndedSince,
  finishedSince,
  ratingSince,
  rawDay,
  rawInstant,
  readClosedSince,
  readingDaySince,
  sessionSince,
  type AchievementCutoff,
} from './achievement-cutoff';

type Db = NodePgDatabase<typeof schema>;

export interface AchievementResetState {
  countFrom: string;
  generation: number;
}

// Awards take this lock shared and a reset takes it exclusively, so an award decided before a reset
// either lands before it (and is removed by it) or sees the reset's new generation and is dropped.
const AWARD_LOCK_NAMESPACE = 'achievement_awards';

export interface ClaimedAchievementRow {
  award: UserAchievementRow;
  achievement: AchievementRow;
}

export type CelebrationAcknowledgementResult = 'acknowledged' | 'foreign' | 'missing';

/**
 * Sessions read from a file, including ones kept after their file was deleted. Manual sessions have
 * neither, and page counts leave them out. Needs `book_files` left joined on the session's file.
 */
function readFromFile() {
  return or(isNotNull(bookFiles.id), isNotNull(readingSessions.fileFormatSnapshot));
}

@Injectable()
export class AchievementRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  async upsertCatalogue(seed: NewAchievement[]): Promise<void> {
    await this.db.transaction(async (tx) => {
      if (seed.length > 0) {
        await tx
          .insert(achievements)
          .values(seed)
          .onConflictDoUpdate({
            target: achievements.key,
            set: {
              groupKey: sql`excluded.group_key`,
              tier: sql`excluded.tier`,
              category: sql`excluded.category`,
              name: sql`excluded.name`,
              description: sql`excluded.description`,
              iconName: sql`excluded.icon_name`,
              rarity: sql`excluded.rarity`,
              threshold: sql`excluded.threshold`,
              hidden: sql`excluded.hidden`,
              sortOrder: sql`excluded.sort_order`,
            },
          });
        await tx.delete(achievements).where(
          notInArray(
            achievements.key,
            seed.map((row) => row.key),
          ),
        );
      } else {
        await tx.delete(achievements);
      }
    });
  }

  async backfillExistingCelebrations(): Promise<number> {
    return this.db.transaction(async (tx) => {
      const [marker] = await tx
        .insert(appSettings)
        .values({ key: 'achievement_celebration_backfill_v1', value: 'complete' })
        .onConflictDoNothing({ target: appSettings.key })
        .returning({ key: appSettings.key });
      if (!marker) return 0;

      const rows = await tx
        .update(userAchievements)
        .set({ celebratedAt: sql`${userAchievements.awardedAt}` })
        .where(isNull(userAchievements.celebratedAt))
        .returning({ id: userAchievements.id });
      return rows.length;
    });
  }

  async findAchievementByKey(key: string): Promise<AchievementRow | null> {
    const [row] = await this.db.select().from(achievements).where(eq(achievements.key, key)).limit(1);
    return row ?? null;
  }

  async findAllAchievements(): Promise<AchievementRow[]> {
    return this.db.select().from(achievements).orderBy(achievements.category, achievements.sortOrder);
  }

  async findUserAchievements(userId: number): Promise<UserAchievementRow[]> {
    return this.db.select().from(userAchievements).where(eq(userAchievements.userId, userId)).orderBy(desc(userAchievements.awardedAt));
  }

  async findUserEarnedKeys(userId: number): Promise<Set<string>> {
    const rows = await this.db
      .select({ achievementKey: userAchievements.achievementKey })
      .from(userAchievements)
      .where(eq(userAchievements.userId, userId));
    return new Set(rows.map((r) => r.achievementKey));
  }

  async hasAchievement(userId: number, key: string): Promise<boolean> {
    const [row] = await this.db
      .select({ key: userAchievements.achievementKey })
      .from(userAchievements)
      .where(and(eq(userAchievements.userId, userId), eq(userAchievements.achievementKey, key)))
      .limit(1);
    return !!row;
  }

  /**
   * Awards an achievement decided under reset `generation`. Null when it was already earned, or when a reset
   * has happened since the evaluation began: that evaluation saw reading the reset no longer counts.
   */
  async award(userId: number, key: string, context: Record<string, unknown> | null, generation: number): Promise<UserAchievementRow | null> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock_shared(hashtext(${AWARD_LOCK_NAMESPACE}), ${userId}::int)`);
      const [current] = await tx
        .select({ generation: userAchievementResets.generation })
        .from(userAchievementResets)
        .where(eq(userAchievementResets.userId, userId));
      if ((current?.generation ?? 0) !== generation) return null;

      const [row] = await tx
        .insert(userAchievements)
        .values({ userId, achievementKey: key, contextJson: context })
        .onConflictDoNothing({ target: [userAchievements.userId, userAchievements.achievementKey] })
        .returning();
      return row ?? null;
    });
  }

  async findUserReset(userId: number): Promise<AchievementResetState | null> {
    const [row] = await this.db
      .select({ countFrom: userAchievementResets.countFrom, generation: userAchievementResets.generation })
      .from(userAchievementResets)
      .where(eq(userAchievementResets.userId, userId))
      .limit(1);
    return row ?? null;
  }

  /** Removes every achievement the user has and makes reading count only from `countFrom`. Returns how many were removed. */
  async resetUser(userId: number, countFrom: string): Promise<number> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${AWARD_LOCK_NAMESPACE}), ${userId}::int)`);
      await tx
        .insert(userAchievementResets)
        .values({ userId, countFrom, generation: 1, resetAt: new Date() })
        .onConflictDoUpdate({
          target: userAchievementResets.userId,
          set: { countFrom, generation: sql`${userAchievementResets.generation} + 1`, resetAt: new Date() },
        });
      const removed = await tx.delete(userAchievements).where(eq(userAchievements.userId, userId)).returning({ id: userAchievements.id });
      return removed.length;
    });
  }

  async claimNextCelebration(userId: number, claimId: string, claimedAt: Date, expiresBefore: Date): Promise<ClaimedAchievementRow | null> {
    return this.db.transaction(async (tx) => {
      const [candidate] = await tx
        .select({ award: userAchievements, achievement: achievements })
        .from(userAchievements)
        .innerJoin(achievements, eq(achievements.key, userAchievements.achievementKey))
        .where(
          and(
            eq(userAchievements.userId, userId),
            isNull(userAchievements.celebratedAt),
            or(
              isNull(userAchievements.celebrationClaimId),
              isNull(userAchievements.celebrationClaimedAt),
              lt(userAchievements.celebrationClaimedAt, expiresBefore),
            ),
          ),
        )
        .orderBy(asc(userAchievements.awardedAt), asc(userAchievements.id))
        .limit(1)
        .for('update', { of: userAchievements, skipLocked: true });

      if (!candidate) return null;

      const [award] = await tx
        .update(userAchievements)
        .set({ celebrationClaimId: claimId, celebrationClaimedAt: claimedAt })
        .where(eq(userAchievements.id, candidate.award.id))
        .returning();

      return award ? { award, achievement: candidate.achievement } : null;
    });
  }

  async acknowledgeCelebration(userId: number, claimId: string, celebratedAt: Date): Promise<CelebrationAcknowledgementResult> {
    return this.db.transaction(async (tx) => {
      const [claim] = await tx
        .select({ id: userAchievements.id, userId: userAchievements.userId })
        .from(userAchievements)
        .where(eq(userAchievements.celebrationClaimId, claimId))
        .limit(1)
        .for('update');

      if (!claim) return 'missing';
      if (claim.userId !== userId) return 'foreign';

      await tx
        .update(userAchievements)
        .set({
          celebratedAt,
          celebrationClaimId: null,
          celebrationClaimedAt: null,
        })
        .where(and(eq(userAchievements.id, claim.id), eq(userAchievements.userId, userId)));
      return 'acknowledged';
    });
  }

  async findAccessibleBookIds(userId: number, isSuperuser: boolean, bookIds: number[]): Promise<Set<number>> {
    const uniqueBookIds = Array.from(new Set(bookIds.filter((id) => Number.isInteger(id) && id > 0)));
    if (uniqueBookIds.length === 0) return new Set();

    if (isSuperuser) {
      const rows = await this.db
        .select({ id: books.id })
        .from(books)
        .where(and(inArray(books.id, uniqueBookIds), eq(books.status, 'present')));
      return new Set(rows.map((row) => row.id));
    }

    const rows = await this.db
      .select({ id: books.id })
      .from(books)
      .innerJoin(userLibraryAccess, eq(books.libraryId, userLibraryAccess.libraryId))
      .where(and(inArray(books.id, uniqueBookIds), eq(books.status, 'present'), eq(userLibraryAccess.userId, userId)));
    return new Set(rows.map((row) => row.id));
  }

  async findUserIsSuperuser(userId: number): Promise<boolean> {
    const [row] = await this.db.select({ isSuperuser: users.isSuperuser }).from(users).where(eq(users.id, userId)).limit(1);
    return row?.isSuperuser ?? false;
  }

  async findUserTimeZone(userId: number): Promise<string> {
    const [row] = await this.db.select({ settings: users.settings }).from(users).where(eq(users.id, userId)).limit(1);
    return resolveTimeZone((row?.settings as { timezone?: unknown } | undefined)?.timezone, 'UTC');
  }

  async countFinishedBooks(userId: number, cutoff: AchievementCutoff | null): Promise<number> {
    const [{ value }] = await this.db
      .select({ value: countDistinct(workKeySql(userBookStatus.bookId)) })
      .from(userBookStatus)
      .where(and(eq(userBookStatus.userId, userId), eq(userBookStatus.status, 'read'), finishedSince(cutoff, userId, userBookStatus.bookId)));
    return value;
  }

  async sumPagesRead(userId: number, cutoff: AchievementCutoff | null): Promise<number> {
    const [result] = await this.db
      .select({
        value: sql<number>`coalesce(sum(${bookMetadata.pageCount} * least(greatest(coalesce(${readingSessions.progressDelta}, 0), 0), 100) / 100.0), 0)::float`,
      })
      .from(readingSessions)
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, readingSessions.bookId))
      .where(
        and(
          eq(readingSessions.userId, userId),
          isNotNull(bookMetadata.pageCount),
          gt(bookMetadata.pageCount, 0),
          isNotNull(readingSessions.progressDelta),
          gt(readingSessions.progressDelta, 0),
          sql`${readingSessions.progressDelta} <= 100`,
          gt(readingSessions.durationSeconds, 0),
          sessionSince(cutoff),
        ),
      );
    return Math.floor(Number(result?.value ?? 0));
  }

  async sumReadingHours(userId: number, cutoff: AchievementCutoff | null): Promise<number> {
    const [result] = await this.db
      .select({ value: sum(readingSessions.durationSeconds) })
      .from(readingSessions)
      .where(and(eq(readingSessions.userId, userId), sessionSince(cutoff)));
    return Math.floor(Number(result?.value ?? 0) / 3600);
  }

  async countAnnotations(userId: number, cutoff: AchievementCutoff | null): Promise<number> {
    const [{ value }] = await this.db
      .select({ value: count() })
      .from(annotations)
      .where(and(eq(annotations.userId, userId), annotationCounts(cutoff)));
    return value;
  }

  async countAccessibleBooks(userId: number, isSuperuser: boolean): Promise<number> {
    if (isSuperuser) {
      const [{ value }] = await this.db.select({ value: count() }).from(books).where(eq(books.status, 'present'));
      return value;
    }
    const [{ value }] = await this.db
      .select({ value: count() })
      .from(books)
      .innerJoin(userLibraryAccess, eq(books.libraryId, userLibraryAccess.libraryId))
      .where(and(eq(userLibraryAccess.userId, userId), eq(books.status, 'present')));
    return value;
  }

  async countDistinctFormats(userId: number, isSuperuser: boolean): Promise<number> {
    if (isSuperuser) {
      const [{ value }] = await this.db
        .select({ value: countDistinct(bookFiles.format) })
        .from(bookFiles)
        .where(isNotNull(bookFiles.format));
      return value;
    }
    const [{ value }] = await this.db
      .select({ value: countDistinct(bookFiles.format) })
      .from(bookFiles)
      .innerJoin(books, eq(bookFiles.bookId, books.id))
      .innerJoin(userLibraryAccess, eq(books.libraryId, userLibraryAccess.libraryId))
      .where(and(eq(userLibraryAccess.userId, userId), isNotNull(bookFiles.format)));
    return value;
  }

  async countCollections(userId: number, cutoff: AchievementCutoff | null): Promise<number> {
    const [{ value }] = await this.db
      .select({ value: count() })
      .from(collections)
      .where(and(eq(collections.userId, userId), cutoff ? gte(collections.createdAt, cutoff.from) : undefined));
    return value;
  }

  async countDistinctGenresRead(userId: number, cutoff: AchievementCutoff | null): Promise<number> {
    const [{ value }] = await this.db
      .select({ value: countDistinct(bookGenres.genreId) })
      .from(userBookStatus)
      .innerJoin(bookGenres, eq(userBookStatus.bookId, bookGenres.bookId))
      .where(and(eq(userBookStatus.userId, userId), eq(userBookStatus.status, 'read'), finishedSince(cutoff, userId, userBookStatus.bookId)));
    return value;
  }

  async countDistinctLanguagesRead(userId: number, cutoff: AchievementCutoff | null): Promise<number> {
    const [{ value }] = await this.db
      .select({ value: countDistinct(bookMetadata.language) })
      .from(userBookStatus)
      .innerJoin(bookMetadata, eq(userBookStatus.bookId, bookMetadata.bookId))
      .where(
        and(
          eq(userBookStatus.userId, userId),
          eq(userBookStatus.status, 'read'),
          isNotNull(bookMetadata.language),
          finishedSince(cutoff, userId, userBookStatus.bookId),
        ),
      );
    return value;
  }

  async countDistinctCenturiesRead(userId: number, cutoff: AchievementCutoff | null): Promise<number> {
    const rows = await this.db
      .select({ century: sql<number>`floor(${bookMetadata.publishedYear} / 100)` })
      .from(userBookStatus)
      .innerJoin(bookMetadata, eq(userBookStatus.bookId, bookMetadata.bookId))
      .where(
        and(
          eq(userBookStatus.userId, userId),
          eq(userBookStatus.status, 'read'),
          isNotNull(bookMetadata.publishedYear),
          finishedSince(cutoff, userId, userBookStatus.bookId),
        ),
      )
      .groupBy(sql`floor(${bookMetadata.publishedYear} / 100)`);
    return rows.length;
  }

  /** Each series book as its work (linked editions are one work), and whether the user has read that edition. */
  private seriesWorks(userId: number, cutoff: AchievementCutoff | null) {
    return sql`(
      SELECT bm.series_id, ${workKeySql(sql`bm.book_id`)} AS work_key, ubs.book_id IS NOT NULL AS is_read
      FROM book_metadata bm
      LEFT JOIN user_book_status ubs
        ON ubs.book_id = bm.book_id AND ubs.user_id = ${userId} AND ubs.status = 'read'${andRaw(cutoff, (c) => readClosedSince(c, userId, sql`bm.book_id`, 'completed'))}
      WHERE bm.series_id IS NOT NULL
    ) series_works`;
  }

  async maxBooksPerAuthor(userId: number, cutoff: AchievementCutoff | null): Promise<number> {
    const works = countDistinct(workKeySql(userBookStatus.bookId));
    const rows = await this.db
      .select({ cnt: works })
      .from(userBookStatus)
      .innerJoin(bookAuthors, eq(userBookStatus.bookId, bookAuthors.bookId))
      .where(and(eq(userBookStatus.userId, userId), eq(userBookStatus.status, 'read'), finishedSince(cutoff, userId, userBookStatus.bookId)))
      .groupBy(bookAuthors.authorId)
      .orderBy(desc(works))
      .limit(1);
    return rows.length > 0 ? rows[0].cnt : 0;
  }

  async getBookPageCount(bookId: number): Promise<number | null> {
    const [row] = await this.db.select({ pageCount: bookMetadata.pageCount }).from(bookMetadata).where(eq(bookMetadata.bookId, bookId)).limit(1);
    return row?.pageCount ?? null;
  }

  async getBookPublishedYear(bookId: number): Promise<number | null> {
    const [row] = await this.db
      .select({ publishedYear: bookMetadata.publishedYear })
      .from(bookMetadata)
      .where(eq(bookMetadata.bookId, bookId))
      .limit(1);
    return row?.publishedYear ?? null;
  }

  async getBookTitle(bookId: number): Promise<string | null> {
    const [row] = await this.db.select({ title: bookMetadata.title }).from(bookMetadata).where(eq(bookMetadata.bookId, bookId)).limit(1);
    return row?.title ?? null;
  }

  async getCurrentStreak(userId: number, cutoff: AchievementCutoff | null, timeZone: string): Promise<number> {
    // Count consecutive days with reading activity ending at today or yesterday.
    // `day` is bucketed in the reader's timezone, so the "is it still alive" cutoff
    // has to be their today too, not the database server's CURRENT_DATE.
    const today = toDateKeyInTimeZone(new Date(), timeZone);
    const result = await this.db.execute(sql`
      WITH daily AS (
        SELECT DISTINCT day::date as d
        FROM user_reading_daily_stats
        WHERE user_id = ${userId} AND sessions_count > 0${andRaw(cutoff, (c) => sql`day >= ${rawDay(c)}`)}
      ),
      streak AS (
        SELECT d, d - (ROW_NUMBER() OVER (ORDER BY d))::int AS grp
        FROM daily
      )
      SELECT COUNT(*) as streak_length
      FROM streak
      WHERE grp = (
        SELECT grp FROM streak WHERE d >= ${today}::date - INTERVAL '1 day' ORDER BY d DESC LIMIT 1
      )
    `);
    const rows = (result as unknown as { rows: Array<{ streak_length: string }> }).rows;
    return rows.length > 0 ? Number(rows[0].streak_length) : 0;
  }

  async countDistinctMonthsWithReading(userId: number, cutoff: AchievementCutoff | null, year: number): Promise<number> {
    const rows = await this.db
      .select({ month: sql<string>`EXTRACT(MONTH FROM day::date)` })
      .from(userReadingDailyStats)
      .where(
        and(
          eq(userReadingDailyStats.userId, userId),
          gt(userReadingDailyStats.sessionsCount, 0),
          sql`EXTRACT(YEAR FROM ${userReadingDailyStats.day}::date) = ${year}`,
          readingDaySince(cutoff),
        ),
      )
      .groupBy(sql`EXTRACT(MONTH FROM day::date)`);
    return rows.length;
  }

  async wasBookAbandonedBefore(userId: number, cutoff: AchievementCutoff | null, bookId: number, monthsAgo: number): Promise<boolean> {
    const [row] = await this.db
      .select({ startedOn: readingAttempts.startedOn, endedOn: readingAttempts.endedOn })
      .from(readingAttempts)
      .where(
        and(
          eq(readingAttempts.userId, userId),
          eq(readingAttempts.bookId, bookId),
          eq(readingAttempts.outcome, 'abandoned'),
          isNull(readingAttempts.deletedAt),
          attemptEndedSince(cutoff),
        ),
      )
      .orderBy(desc(readingAttempts.id))
      .limit(1);
    if (!row?.startedOn || !row?.endedOn) return false;
    const diffMs = new Date(row.endedOn).getTime() - new Date(row.startedOn).getTime();
    const diffMonths = diffMs / (1000 * 60 * 60 * 24 * 30);
    return diffMonths >= monthsAgo;
  }

  async countBooksFinishedInDateRange(userId: number, cutoff: AchievementCutoff | null, start: Date, end: Date): Promise<number> {
    const [{ value }] = await this.db
      .select({ value: count() })
      .from(readingAttempts)
      .where(
        and(
          eq(readingAttempts.userId, userId),
          eq(readingAttempts.outcome, 'completed'),
          isNull(readingAttempts.deletedAt),
          sql`${readingAttempts.endedOn} >= ${start.toISOString().slice(0, 10)}::date`,
          sql`${readingAttempts.endedOn} < ${end.toISOString().slice(0, 10)}::date`,
          attemptEndedSince(cutoff),
        ),
      );
    return value;
  }

  async wasBookStartedAndFinishedOnSameDay(userId: number, cutoff: AchievementCutoff | null, bookId: number): Promise<boolean> {
    const [row] = await this.db
      .select({ startedOn: readingAttempts.startedOn, endedOn: readingAttempts.endedOn })
      .from(readingAttempts)
      .where(
        and(
          eq(readingAttempts.userId, userId),
          eq(readingAttempts.bookId, bookId),
          eq(readingAttempts.outcome, 'completed'),
          isNull(readingAttempts.deletedAt),
          attemptEndedSince(cutoff),
        ),
      )
      .orderBy(desc(readingAttempts.id))
      .limit(1);
    return !!row?.startedOn && row.startedOn === row.endedOn;
  }

  async sumWeekendReadingHours(userId: number, cutoff: AchievementCutoff | null, saturdayDate: string): Promise<number> {
    const saturday = new Date(saturdayDate);
    const monday = new Date(saturday);
    monday.setDate(monday.getDate() + 2);

    const [result] = await this.db
      .select({ value: sum(userReadingDailyStats.readingSeconds) })
      .from(userReadingDailyStats)
      .where(
        and(
          eq(userReadingDailyStats.userId, userId),
          gte(sql`${userReadingDailyStats.day}::date`, sql`${saturdayDate}::date`),
          lt(sql`${userReadingDailyStats.day}::date`, sql`${monday.toISOString().split('T')[0]}::date`),
          readingDaySince(cutoff),
        ),
      );
    return Math.floor(Number(result?.value ?? 0) / 3600);
  }

  async getBookIdForFile(fileId: number): Promise<number | null> {
    const [row] = await this.db.select({ bookId: bookFiles.bookId }).from(bookFiles).where(eq(bookFiles.id, fileId)).limit(1);
    return row?.bookId ?? null;
  }

  async getPreviousSessionEndedAt(userId: number, cutoff: AchievementCutoff | null, currentSessionId: string): Promise<Date | null> {
    const [row] = await this.db
      .select({ endedAt: readingSessions.endedAt })
      .from(readingSessions)
      .where(and(eq(readingSessions.userId, userId), sql`${readingSessions.sessionId} != ${currentSessionId}`, sessionSince(cutoff)))
      .orderBy(desc(readingSessions.endedAt))
      .limit(1);
    return row?.endedAt ?? null;
  }

  async findAllUserIds(): Promise<number[]> {
    const rows = await this.db.execute<{ id: number }>(sql`SELECT id FROM users WHERE active = true ORDER BY id`);
    return (rows as unknown as { rows: Array<{ id: number }> }).rows.map((r) => r.id);
  }

  async hasSessionLongerThan(userId: number, cutoff: AchievementCutoff | null, minSeconds: number): Promise<boolean> {
    const [row] = await this.db
      .select({ sessionId: readingSessions.sessionId })
      .from(readingSessions)
      .where(and(eq(readingSessions.userId, userId), gte(readingSessions.durationSeconds, minSeconds), sessionSince(cutoff)))
      .limit(1);
    return !!row;
  }

  async hasSessionInHourRange(userId: number, cutoff: AchievementCutoff | null, startHour: number, endHour: number): Promise<boolean> {
    const [row] = await this.db
      .select({ sessionId: readingSessions.sessionId })
      .from(readingSessions)
      .where(
        and(
          eq(readingSessions.userId, userId),
          sql`(
            EXTRACT(HOUR FROM ${readingSessions.startedAt}) >= ${startHour} AND EXTRACT(HOUR FROM ${readingSessions.startedAt}) < ${endHour}
            OR EXTRACT(HOUR FROM ${readingSessions.endedAt}) >= ${startHour} AND EXTRACT(HOUR FROM ${readingSessions.endedAt}) < ${endHour}
            OR EXTRACT(HOUR FROM ${readingSessions.startedAt}) < ${startHour} AND EXTRACT(HOUR FROM ${readingSessions.endedAt}) >= ${endHour}
          )`,
          sessionSince(cutoff),
        ),
      )
      .limit(1);
    return !!row;
  }

  async hasSessionStartingInHourRange(userId: number, cutoff: AchievementCutoff | null, startHour: number, endHour: number): Promise<boolean> {
    const [row] = await this.db
      .select({ sessionId: readingSessions.sessionId })
      .from(readingSessions)
      .where(
        and(
          eq(readingSessions.userId, userId),
          sql`EXTRACT(HOUR FROM ${readingSessions.startedAt}) >= ${startHour} AND EXTRACT(HOUR FROM ${readingSessions.startedAt}) < ${endHour}`,
          sessionSince(cutoff),
        ),
      )
      .limit(1);
    return !!row;
  }

  async getMaxFinishedBookPageCount(userId: number, cutoff: AchievementCutoff | null): Promise<number> {
    const [result] = await this.db
      .select({ value: sql<number>`coalesce(max(${bookMetadata.pageCount}), 0)::int` })
      .from(userBookStatus)
      .innerJoin(bookMetadata, eq(userBookStatus.bookId, bookMetadata.bookId))
      .where(
        and(
          eq(userBookStatus.userId, userId),
          eq(userBookStatus.status, 'read'),
          isNotNull(bookMetadata.pageCount),
          finishedSince(cutoff, userId, userBookStatus.bookId),
        ),
      );
    return Number(result?.value ?? 0);
  }

  async hasAnyBookStartedAndFinishedOnSameDay(userId: number, cutoff: AchievementCutoff | null): Promise<boolean> {
    const [row] = await this.db
      .select({ bookId: readingAttempts.bookId })
      .from(readingAttempts)
      .where(
        and(
          eq(readingAttempts.userId, userId),
          eq(readingAttempts.outcome, 'completed'),
          isNull(readingAttempts.deletedAt),
          isNotNull(readingAttempts.startedOn),
          isNotNull(readingAttempts.endedOn),
          eq(readingAttempts.startedOn, readingAttempts.endedOn),
          attemptEndedSince(cutoff),
        ),
      )
      .limit(1);
    return !!row;
  }

  async hasFinishedBookPublishedBefore(userId: number, cutoff: AchievementCutoff | null, year: number): Promise<boolean> {
    const [row] = await this.db
      .select({ bookId: userBookStatus.bookId })
      .from(userBookStatus)
      .innerJoin(bookMetadata, eq(userBookStatus.bookId, bookMetadata.bookId))
      .where(
        and(
          eq(userBookStatus.userId, userId),
          eq(userBookStatus.status, 'read'),
          isNotNull(bookMetadata.publishedYear),
          lt(bookMetadata.publishedYear, year),
          finishedSince(cutoff, userId, userBookStatus.bookId),
        ),
      )
      .limit(1);
    return !!row;
  }

  async hasFinishedBookPublishedInYear(userId: number, cutoff: AchievementCutoff | null, year: number): Promise<boolean> {
    const [row] = await this.db
      .select({ bookId: userBookStatus.bookId })
      .from(userBookStatus)
      .innerJoin(bookMetadata, eq(userBookStatus.bookId, bookMetadata.bookId))
      .where(
        and(
          eq(userBookStatus.userId, userId),
          eq(userBookStatus.status, 'read'),
          eq(bookMetadata.publishedYear, year),
          finishedSince(cutoff, userId, userBookStatus.bookId),
        ),
      )
      .limit(1);
    return !!row;
  }

  async hasAnyBookRebornFromAbandoned(userId: number, cutoff: AchievementCutoff | null, monthsAgo: number): Promise<boolean> {
    const [row] = await this.db
      .select({ bookId: userBookStatus.bookId })
      .from(userBookStatus)
      .where(
        and(
          eq(userBookStatus.userId, userId),
          eq(userBookStatus.status, 'read'),
          isNotNull(userBookStatus.startedAt),
          isNotNull(userBookStatus.finishedAt),
          sql`EXTRACT(EPOCH FROM (${userBookStatus.finishedAt} - ${userBookStatus.startedAt})) / 2592000 >= ${monthsAgo}`,
          finishedSince(cutoff, userId, userBookStatus.bookId),
        ),
      )
      .limit(1);
    return !!row;
  }

  async hasLargeGapBetweenAnySessions(userId: number, cutoff: AchievementCutoff | null, minDays: number): Promise<boolean> {
    const result = await this.db.execute<{ found: boolean }>(sql`
      SELECT EXISTS (
        SELECT 1 FROM (
          SELECT
            ended_at,
            LEAD(started_at) OVER (ORDER BY started_at) AS next_start
          FROM reading_sessions
          WHERE user_id = ${userId}${andRaw(cutoff, (c) => sql`started_at >= ${rawInstant(c)}`)}
        ) gaps
        WHERE next_start IS NOT NULL
          AND EXTRACT(EPOCH FROM (next_start - ended_at)) / 86400 >= ${minDays}
      ) AS found
    `);
    return (result as unknown as { rows: Array<{ found: boolean }> }).rows[0]?.found ?? false;
  }

  async hasSessionOnJanFirst(userId: number, cutoff: AchievementCutoff | null): Promise<boolean> {
    const [row] = await this.db
      .select({ sessionId: readingSessions.sessionId })
      .from(readingSessions)
      .where(
        and(
          eq(readingSessions.userId, userId),
          sql`EXTRACT(MONTH FROM ${readingSessions.startedAt}) = 1`,
          sql`EXTRACT(DAY FROM ${readingSessions.startedAt}) = 1`,
          sessionSince(cutoff),
        ),
      )
      .limit(1);
    return !!row;
  }

  async getMaxSessionMinutes(userId: number, cutoff: AchievementCutoff | null): Promise<number> {
    const [result] = await this.db
      .select({ value: sql<number>`coalesce(max(${readingSessions.durationSeconds}) / 60.0, 0)::float` })
      .from(readingSessions)
      .where(and(eq(readingSessions.userId, userId), sessionSince(cutoff)));
    return Math.floor(Number(result?.value ?? 0));
  }

  async hasWeekendMarathon(userId: number, cutoff: AchievementCutoff | null, minHours: number): Promise<boolean> {
    const minSeconds = minHours * 3600;
    const result = await this.db.execute<{ found: boolean }>(sql`
      SELECT EXISTS (
        SELECT 1
        FROM user_reading_daily_stats
        WHERE user_id = ${userId}
          AND EXTRACT(DOW FROM day::date) IN (0, 6)
          AND reading_seconds >= ${minSeconds}${andRaw(cutoff, (c) => sql`day >= ${rawDay(c)}`)}
      ) AS found
    `);
    return (result as unknown as { rows: Array<{ found: boolean }> }).rows[0]?.found ?? false;
  }

  async countBooksFinishedInYear(userId: number, cutoff: AchievementCutoff | null, year: number): Promise<number> {
    const start = new Date(`${year}-01-01T00:00:00.000Z`);
    const end = new Date(`${year + 1}-01-01T00:00:00.000Z`);
    return this.countBooksFinishedInDateRange(userId, cutoff, start, end);
  }

  async countBooksFinishedInMonth(userId: number, cutoff: AchievementCutoff | null, year: number, month: number): Promise<number> {
    const start = new Date(Date.UTC(year, month - 1, 1));
    const end = new Date(Date.UTC(year, month, 1));
    return this.countBooksFinishedInDateRange(userId, cutoff, start, end);
  }

  async hasCompletedSeriesOfSize(userId: number, cutoff: AchievementCutoff | null, size: number): Promise<boolean> {
    const result = await this.db.execute(sql`
      SELECT 1 FROM ${this.seriesWorks(userId, cutoff)}
      GROUP BY series_works.series_id
      HAVING COUNT(DISTINCT series_works.work_key) = ${size}
        AND COUNT(DISTINCT series_works.work_key) = COUNT(DISTINCT series_works.work_key) FILTER (WHERE series_works.is_read)
      LIMIT 1
    `);
    return (result as unknown as { rows: unknown[] }).rows.length > 0;
  }

  async countDistinctDecadesRead(userId: number, cutoff: AchievementCutoff | null): Promise<number> {
    const rows = await this.db
      .select({ decade: sql<number>`floor(${bookMetadata.publishedYear} / 10)` })
      .from(userBookStatus)
      .innerJoin(bookMetadata, eq(userBookStatus.bookId, bookMetadata.bookId))
      .where(
        and(
          eq(userBookStatus.userId, userId),
          eq(userBookStatus.status, 'read'),
          isNotNull(bookMetadata.publishedYear),
          finishedSince(cutoff, userId, userBookStatus.bookId),
        ),
      )
      .groupBy(sql`floor(${bookMetadata.publishedYear} / 10)`);
    return rows.length;
  }

  async countFinishedBooksByMaxPageCount(userId: number, cutoff: AchievementCutoff | null, maxPages: number): Promise<number> {
    const [{ value }] = await this.db
      .select({ value: countDistinct(workKeySql(userBookStatus.bookId)) })
      .from(userBookStatus)
      .innerJoin(bookMetadata, eq(userBookStatus.bookId, bookMetadata.bookId))
      .where(
        and(
          eq(userBookStatus.userId, userId),
          eq(userBookStatus.status, 'read'),
          isNotNull(bookMetadata.pageCount),
          lt(bookMetadata.pageCount, maxPages),
          finishedSince(cutoff, userId, userBookStatus.bookId),
        ),
      );
    return value;
  }

  async hasFinishedBookUnderPages(userId: number, cutoff: AchievementCutoff | null, maxPages: number): Promise<boolean> {
    const [row] = await this.db
      .select({ bookId: userBookStatus.bookId })
      .from(userBookStatus)
      .innerJoin(bookMetadata, eq(userBookStatus.bookId, bookMetadata.bookId))
      .where(
        and(
          eq(userBookStatus.userId, userId),
          eq(userBookStatus.status, 'read'),
          isNotNull(bookMetadata.pageCount),
          lt(bookMetadata.pageCount, maxPages),
          finishedSince(cutoff, userId, userBookStatus.bookId),
        ),
      )
      .limit(1);
    return !!row;
  }

  async hasFinishedBookOverPages(userId: number, cutoff: AchievementCutoff | null, minPages: number): Promise<boolean> {
    const [row] = await this.db
      .select({ bookId: userBookStatus.bookId })
      .from(userBookStatus)
      .innerJoin(bookMetadata, eq(userBookStatus.bookId, bookMetadata.bookId))
      .where(
        and(
          eq(userBookStatus.userId, userId),
          eq(userBookStatus.status, 'read'),
          isNotNull(bookMetadata.pageCount),
          gt(bookMetadata.pageCount, minPages),
          finishedSince(cutoff, userId, userBookStatus.bookId),
        ),
      )
      .limit(1);
    return !!row;
  }

  async maxBooksPerGenre(userId: number, cutoff: AchievementCutoff | null): Promise<number> {
    const works = countDistinct(workKeySql(userBookStatus.bookId));
    const rows = await this.db
      .select({ cnt: works })
      .from(userBookStatus)
      .innerJoin(bookGenres, eq(userBookStatus.bookId, bookGenres.bookId))
      .where(and(eq(userBookStatus.userId, userId), eq(userBookStatus.status, 'read'), finishedSince(cutoff, userId, userBookStatus.bookId)))
      .groupBy(bookGenres.genreId)
      .orderBy(desc(works))
      .limit(1);
    return rows.length > 0 ? rows[0].cnt : 0;
  }

  async countAnnotationsOnDay(userId: number, cutoff: AchievementCutoff | null, date: Date, timeZone: string): Promise<number> {
    const day = toDateKeyInTimeZone(date, timeZone);
    const dayStart = toTimeZoneStartOfDay(day, timeZone);
    const dayEnd = toTimeZoneStartOfDay(addDateKeyDays(day, 1), timeZone);
    const [{ value }] = await this.db
      .select({ value: count() })
      .from(annotations)
      .where(and(eq(annotations.userId, userId), gte(annotations.createdAt, dayStart), lt(annotations.createdAt, dayEnd), annotationCounts(cutoff)));
    return value;
  }

  async countAnnotationsWithNotes(userId: number, cutoff: AchievementCutoff | null): Promise<number> {
    const [{ value }] = await this.db
      .select({ value: count() })
      .from(annotations)
      .where(and(eq(annotations.userId, userId), isNotNull(annotations.note), ne(annotations.note, ''), annotationCounts(cutoff)));
    return value;
  }

  async getBookSeriesName(bookId: number): Promise<string | null> {
    const [row] = await this.db.select({ seriesName: bookMetadata.seriesName }).from(bookMetadata).where(eq(bookMetadata.bookId, bookId)).limit(1);
    return row?.seriesName ?? null;
  }

  async countDistinctEarnedCategories(userId: number): Promise<number> {
    const [{ value }] = await this.db
      .select({ value: countDistinct(achievements.category) })
      .from(userAchievements)
      .innerJoin(achievements, eq(achievements.key, userAchievements.achievementKey))
      .where(eq(userAchievements.userId, userId));
    return value;
  }

  async hasConsecutiveWeekendsWithReading(userId: number, cutoff: AchievementCutoff | null, weeks: number): Promise<boolean> {
    const result = await this.db.execute<{ found: boolean }>(sql`
      WITH weekend_weeks AS (
        SELECT DISTINCT
          TO_CHAR(day::date, 'IYYY-IW') AS iso_week
        FROM user_reading_daily_stats
        WHERE user_id = ${userId}
          AND reading_seconds > 0
          AND EXTRACT(DOW FROM day::date) IN (0, 6)${andRaw(cutoff, (c) => sql`day >= ${rawDay(c)}`)}
      ),
      ordered AS (
        SELECT iso_week,
          iso_week::text AS yw,
          ROW_NUMBER() OVER (ORDER BY iso_week) AS rn
        FROM weekend_weeks
      ),
      grouped AS (
        SELECT iso_week,
          rn - ROW_NUMBER() OVER (ORDER BY iso_week) AS grp
        FROM ordered
      ),
      runs AS (
        SELECT COUNT(*) AS run_length FROM grouped GROUP BY grp
      )
      SELECT EXISTS (SELECT 1 FROM runs WHERE run_length >= ${weeks}) AS found
    `);
    return (result as unknown as { rows: Array<{ found: boolean }> }).rows[0]?.found ?? false;
  }

  async countDistinctSeasonsWithReading(userId: number, cutoff: AchievementCutoff | null, year: number): Promise<number> {
    const result = await this.db.execute<{ season: number }>(sql`
      SELECT DISTINCT
        CASE
          WHEN EXTRACT(MONTH FROM day::date) IN (12, 1, 2) THEN 1
          WHEN EXTRACT(MONTH FROM day::date) IN (3, 4, 5)  THEN 2
          WHEN EXTRACT(MONTH FROM day::date) IN (6, 7, 8)  THEN 3
          ELSE 4
        END AS season
      FROM user_reading_daily_stats
      WHERE user_id = ${userId}
        AND reading_seconds > 0
        AND EXTRACT(YEAR FROM day::date) = ${year}${andRaw(cutoff, (c) => sql`day >= ${rawDay(c)}`)}
    `);
    return (result as unknown as { rows: unknown[] }).rows.length;
  }

  async hasReadEveryDayInAnyMonth(userId: number, cutoff: AchievementCutoff | null): Promise<boolean> {
    const result = await this.db.execute<{ found: boolean }>(sql`
      WITH daily AS (
        SELECT
          DATE_TRUNC('month', day::date) AS month_start,
          COUNT(DISTINCT day::date) AS days_read,
          EXTRACT(DAY FROM (DATE_TRUNC('month', day::date) + INTERVAL '1 month' - INTERVAL '1 day'))::int AS days_in_month
        FROM user_reading_daily_stats
        WHERE user_id = ${userId} AND reading_seconds > 0${andRaw(cutoff, (c) => sql`day >= ${rawDay(c)}`)}
        GROUP BY DATE_TRUNC('month', day::date)
      )
      SELECT EXISTS (
        SELECT 1 FROM daily WHERE days_read = days_in_month
      ) AS found
    `);
    return (result as unknown as { rows: Array<{ found: boolean }> }).rows[0]?.found ?? false;
  }

  async hasConsecutiveDaysWithMinReading(userId: number, cutoff: AchievementCutoff | null, days: number, minSeconds: number): Promise<boolean> {
    const result = await this.db.execute<{ found: boolean }>(sql`
      WITH qualifying AS (
        SELECT DISTINCT day::date AS d
        FROM user_reading_daily_stats
        WHERE user_id = ${userId} AND reading_seconds >= ${minSeconds}${andRaw(cutoff, (c) => sql`day >= ${rawDay(c)}`)}
      ),
      streaks AS (
        SELECT d, d - (ROW_NUMBER() OVER (ORDER BY d))::int AS grp
        FROM qualifying
      ),
      runs AS (
        SELECT COUNT(*) AS run_length FROM streaks GROUP BY grp
      )
      SELECT EXISTS (SELECT 1 FROM runs WHERE run_length >= ${days}) AS found
    `);
    return (result as unknown as { rows: Array<{ found: boolean }> }).rows[0]?.found ?? false;
  }

  async getBookStartedAndFinishedAt(
    userId: number,
    cutoff: AchievementCutoff | null,
    bookId: number,
  ): Promise<{ startedAt: Date | null; finishedAt: Date | null } | null> {
    const [row] = await this.db
      .select({ startedOn: readingAttempts.startedOn, endedOn: readingAttempts.endedOn })
      .from(readingAttempts)
      .where(
        and(
          eq(readingAttempts.userId, userId),
          eq(readingAttempts.bookId, bookId),
          eq(readingAttempts.outcome, 'completed'),
          isNull(readingAttempts.deletedAt),
          attemptEndedSince(cutoff),
        ),
      )
      .orderBy(desc(readingAttempts.id))
      .limit(1);
    return row ? { startedAt: row.startedOn ? new Date(row.startedOn) : null, finishedAt: row.endedOn ? new Date(row.endedOn) : null } : null;
  }

  async hasAnySlowBurnBook(userId: number, cutoff: AchievementCutoff | null, minDays: number): Promise<boolean> {
    const [row] = await this.db
      .select({ bookId: userBookStatus.bookId })
      .from(userBookStatus)
      .where(
        and(
          eq(userBookStatus.userId, userId),
          eq(userBookStatus.status, 'read'),
          isNotNull(userBookStatus.startedAt),
          isNotNull(userBookStatus.finishedAt),
          sql`EXTRACT(EPOCH FROM (${userBookStatus.finishedAt} - ${userBookStatus.startedAt})) / 86400 > ${minDays}`,
          finishedSince(cutoff, userId, userBookStatus.bookId),
        ),
      )
      .limit(1);
    return !!row;
  }

  async hasMonthWithBooksFinished(userId: number, cutoff: AchievementCutoff | null, minCount: number): Promise<boolean> {
    const result = await this.db.execute<{ found: boolean }>(sql`
      SELECT EXISTS (
        SELECT 1
        FROM reading_attempts
        WHERE user_id = ${userId}
          AND outcome = 'completed'
          AND ended_on IS NOT NULL
          AND deleted_at IS NULL${andRaw(cutoff, (c) => sql`ended_on >= ${rawDay(c)}`)}
        GROUP BY DATE_TRUNC('month', ended_on)
        HAVING COUNT(*) >= ${minCount}
      ) AS found
    `);
    return (result as unknown as { rows: Array<{ found: boolean }> }).rows[0]?.found ?? false;
  }

  async hasSessionWithProgressDeltaAtLeast(userId: number, cutoff: AchievementCutoff | null, minDelta: number): Promise<boolean> {
    const [row] = await this.db
      .select({ sessionId: readingSessions.sessionId })
      .from(readingSessions)
      .where(
        and(
          eq(readingSessions.userId, userId),
          isNotNull(readingSessions.progressDelta),
          gte(readingSessions.progressDelta, minDelta),
          sessionSince(cutoff),
        ),
      )
      .limit(1);
    return !!row;
  }

  async hasAnyDayWithAnnotationCount(userId: number, cutoff: AchievementCutoff | null, minCount: number): Promise<boolean> {
    const result = await this.db.execute<{ found: boolean }>(sql`
      SELECT EXISTS (
        SELECT 1
        FROM annotations
        WHERE user_id = ${userId} AND origin <> 'import'${andRaw(cutoff, (c) => sql`coalesce(source_created_at, created_at) >= ${rawInstant(c)}`)}
        GROUP BY DATE_TRUNC('day', created_at)
        HAVING COUNT(*) >= ${minCount}
      ) AS found
    `);
    return (result as unknown as { rows: Array<{ found: boolean }> }).rows[0]?.found ?? false;
  }

  async hasFinishedBookInSeries(userId: number, cutoff: AchievementCutoff | null): Promise<boolean> {
    const [row] = await this.db
      .select({ bookId: userBookStatus.bookId })
      .from(userBookStatus)
      .innerJoin(bookMetadata, eq(userBookStatus.bookId, bookMetadata.bookId))
      .where(
        and(
          eq(userBookStatus.userId, userId),
          eq(userBookStatus.status, 'read'),
          isNotNull(bookMetadata.seriesName),
          ne(bookMetadata.seriesName, ''),
          finishedSince(cutoff, userId, userBookStatus.bookId),
        ),
      )
      .limit(1);
    return !!row;
  }

  // ── Ratings ──

  async countRatings(userId: number, cutoff: AchievementCutoff | null): Promise<number> {
    const [{ value }] = await this.db
      .select({ value: count() })
      .from(userBookRatings)
      .where(and(eq(userBookRatings.userId, userId), isNotNull(userBookRatings.rating), ratingSince(cutoff)));
    return value;
  }

  async countRatingsAtMost(userId: number, cutoff: AchievementCutoff | null, max: number): Promise<number> {
    const [{ value }] = await this.db
      .select({ value: count() })
      .from(userBookRatings)
      .where(and(eq(userBookRatings.userId, userId), lte(userBookRatings.rating, max), ratingSince(cutoff)));
    return value;
  }

  async countDistinctRatingValues(userId: number, cutoff: AchievementCutoff | null): Promise<number> {
    const [{ value }] = await this.db
      .select({ value: countDistinct(userBookRatings.rating) })
      .from(userBookRatings)
      .where(and(eq(userBookRatings.userId, userId), isNotNull(userBookRatings.rating), ratingSince(cutoff)));
    return value;
  }

  async existsRatingValue(userId: number, cutoff: AchievementCutoff | null, value: number): Promise<boolean> {
    const [row] = await this.db
      .select({ bookId: userBookRatings.bookId })
      .from(userBookRatings)
      .where(and(eq(userBookRatings.userId, userId), eq(userBookRatings.rating, value), ratingSince(cutoff)))
      .limit(1);
    return !!row;
  }

  // ── Reading velocity (pages) ──

  async getPageCountByBookFile(bookFileId: number): Promise<number | null> {
    const [row] = await this.db
      .select({ pageCount: bookMetadata.pageCount })
      .from(bookFiles)
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, bookFiles.bookId))
      .where(eq(bookFiles.id, bookFileId))
      .limit(1);
    return row?.pageCount ?? null;
  }

  async getMaxSessionPages(userId: number, cutoff: AchievementCutoff | null): Promise<number> {
    const [result] = await this.db
      .select({
        value: sql<number>`coalesce(max(${bookMetadata.pageCount} * least(greatest(${readingSessions.progressDelta}, 0), 100) / 100.0), 0)::float`,
      })
      .from(readingSessions)
      .leftJoin(bookFiles, eq(bookFiles.id, readingSessions.bookFileId))
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, sql`coalesce(${bookFiles.bookId}, ${readingSessions.bookId})`))
      .where(
        and(
          eq(readingSessions.userId, userId),
          readFromFile(),
          isNotNull(bookMetadata.pageCount),
          gt(bookMetadata.pageCount, 0),
          isNotNull(readingSessions.progressDelta),
          gt(readingSessions.progressDelta, 0),
          sql`${readingSessions.progressDelta} <= 100`,
          gt(readingSessions.durationSeconds, 0),
          sessionSince(cutoff),
        ),
      );
    return Math.floor(Number(result?.value ?? 0));
  }

  async getPagesOnDay(userId: number, cutoff: AchievementCutoff | null, day: Date, timeZone: string): Promise<number> {
    const dayKey = toDateKeyInTimeZone(day, timeZone);
    const dayStart = toTimeZoneStartOfDay(dayKey, timeZone);
    const dayEnd = toTimeZoneStartOfDay(addDateKeyDays(dayKey, 1), timeZone);
    const [result] = await this.db
      .select({
        value: sql<number>`coalesce(sum(${bookMetadata.pageCount} * least(greatest(${readingSessions.progressDelta}, 0), 100) / 100.0), 0)::float`,
      })
      .from(readingSessions)
      .leftJoin(bookFiles, eq(bookFiles.id, readingSessions.bookFileId))
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, sql`coalesce(${bookFiles.bookId}, ${readingSessions.bookId})`))
      .where(
        and(
          eq(readingSessions.userId, userId),
          readFromFile(),
          gte(readingSessions.startedAt, dayStart),
          lt(readingSessions.startedAt, dayEnd),
          isNotNull(bookMetadata.pageCount),
          gt(bookMetadata.pageCount, 0),
          isNotNull(readingSessions.progressDelta),
          gt(readingSessions.progressDelta, 0),
          sql`${readingSessions.progressDelta} <= 100`,
          gt(readingSessions.durationSeconds, 0),
          sessionSince(cutoff),
        ),
      );
    return Math.floor(Number(result?.value ?? 0));
  }

  async getMaxPagesInADay(userId: number, cutoff: AchievementCutoff | null, timeZone: string): Promise<number> {
    const result = await this.db.execute<{ max_pages: number }>(sql`
      SELECT COALESCE(MAX(day_pages), 0)::float AS max_pages FROM (
        SELECT SUM(bm.page_count * LEAST(GREATEST(rs.progress_delta, 0), 100) / 100.0) AS day_pages
        FROM reading_sessions rs
        LEFT JOIN book_files bf ON bf.id = rs.book_file_id
        JOIN book_metadata bm ON bm.book_id = COALESCE(bf.book_id, rs.book_id)
        WHERE rs.user_id = ${userId}
          AND (bf.id IS NOT NULL OR rs.file_format_snapshot IS NOT NULL)
          AND bm.page_count IS NOT NULL AND bm.page_count > 0
          AND rs.progress_delta IS NOT NULL AND rs.progress_delta > 0 AND rs.progress_delta <= 100
          AND rs.duration_seconds > 0${andRaw(cutoff, (c) => sql`rs.started_at >= ${rawInstant(c)}`)}
        GROUP BY DATE_TRUNC('day', rs.started_at AT TIME ZONE ${postgresTimeZone(timeZone)})
      ) daily
    `);
    const rows = (result as unknown as { rows: Array<{ max_pages: number }> }).rows;
    return Math.floor(Number(rows[0]?.max_pages ?? 0));
  }

  // ── Annotation enrichment ──

  async getAnnotationNoteLength(userId: number, cutoff: AchievementCutoff | null, annotationId: number): Promise<number | null> {
    const [row] = await this.db
      .select({ note: annotations.note })
      .from(annotations)
      .where(and(eq(annotations.id, annotationId), eq(annotations.userId, userId), annotationCounts(cutoff)))
      .limit(1);
    if (!row || row.note === null) return null;
    return row.note.length;
  }

  async getMaxNoteLength(userId: number, cutoff: AchievementCutoff | null): Promise<number> {
    const [result] = await this.db
      .select({ value: sql<number>`coalesce(max(char_length(${annotations.note})), 0)::int` })
      .from(annotations)
      .where(and(eq(annotations.userId, userId), isNotNull(annotations.note), annotationCounts(cutoff)));
    return Number(result?.value ?? 0);
  }

  async countDistinctColors(userId: number, cutoff: AchievementCutoff | null): Promise<number> {
    const [{ value }] = await this.db
      .select({ value: countDistinct(annotations.color) })
      .from(annotations)
      .where(and(eq(annotations.userId, userId), annotationCounts(cutoff)));
    return value;
  }

  /** Whether an annotation was made on or after the cutoff, judged by when it was made rather than synced. */
  async isAnnotationCounted(userId: number, cutoff: AchievementCutoff, annotationId: number): Promise<boolean> {
    const [row] = await this.db
      .select({ id: annotations.id })
      .from(annotations)
      .where(and(eq(annotations.id, annotationId), eq(annotations.userId, userId), annotationCounts(cutoff)))
      .limit(1);
    return !!row;
  }

  // ── Devices / reading sources ──
  // A device counts from its last sync: progress rows are updated on every sync.

  async hasAnyExternalDevice(userId: number, cutoff: AchievementCutoff | null): Promise<boolean> {
    const [koreader, kobo] = await Promise.all([
      this.db
        .select({ id: koreaderDeviceProgress.id })
        .from(koreaderDeviceProgress)
        .where(
          and(
            eq(koreaderDeviceProgress.userId, userId),
            eq(koreaderDeviceProgress.orphaned, false),
            cutoff ? gte(koreaderDeviceProgress.updatedAt, cutoff.from) : undefined,
          ),
        )
        .limit(1),
      this.db
        .select({ id: koboReadingStates.id })
        .from(koboReadingStates)
        .where(and(eq(koboReadingStates.userId, userId), cutoff ? gte(koboReadingStates.updatedAt, cutoff.from) : undefined))
        .limit(1),
    ]);
    return koreader.length > 0 || kobo.length > 0;
  }

  async countDistinctSources(userId: number, cutoff: AchievementCutoff | null): Promise<number> {
    const result = await this.db.execute<{ source_count: number }>(sql`
      SELECT COUNT(DISTINCT src)::int AS source_count FROM (
        SELECT source AS src
        FROM reading_sessions
        WHERE user_id = ${userId} AND source IN ('web', 'ios', 'watchos', 'android')${andRaw(cutoff, (c) => sql`started_at >= ${rawInstant(c)}`)}
        UNION
        SELECT 'koreader' AS src
        FROM koreader_device_progress
        WHERE user_id = ${userId} AND orphaned = false${andRaw(cutoff, (c) => sql`updated_at >= ${rawInstant(c)}`)}
        UNION
        SELECT 'kobo' AS src
        FROM kobo_reading_states
        WHERE user_id = ${userId}${andRaw(cutoff, (c) => sql`updated_at >= ${rawInstant(c)}`)}
      ) sources
    `);
    const rows = (result as unknown as { rows: Array<{ source_count: number }> }).rows;
    return Number(rows[0]?.source_count ?? 0);
  }

  async maxSourcesOnSingleBook(userId: number, cutoff: AchievementCutoff | null): Promise<number> {
    const result = await this.db.execute<{ max_sources: number }>(sql`
      SELECT COALESCE(MAX(src_count), 0)::int AS max_sources FROM (
        SELECT book_id, COUNT(DISTINCT src) AS src_count FROM (
          SELECT rs.book_id, rs.source AS src
          FROM reading_sessions rs
          WHERE rs.user_id = ${userId} AND rs.source IN ('web', 'ios', 'watchos', 'android')${andRaw(cutoff, (c) => sql`rs.started_at >= ${rawInstant(c)}`)}
          UNION
          SELECT bf.book_id, 'koreader' AS src
          FROM koreader_device_progress kdp JOIN book_files bf ON bf.id = kdp.book_file_id
          WHERE kdp.user_id = ${userId} AND kdp.orphaned = false AND kdp.book_file_id IS NOT NULL${andRaw(cutoff, (c) => sql`kdp.updated_at >= ${rawInstant(c)}`)}
          UNION
          SELECT krs.book_id, 'kobo' AS src
          FROM kobo_reading_states krs WHERE krs.user_id = ${userId}${andRaw(cutoff, (c) => sql`krs.updated_at >= ${rawInstant(c)}`)}
        ) sources
        GROUP BY book_id
      ) per_book
    `);
    const rows = (result as unknown as { rows: Array<{ max_sources: number }> }).rows;
    return Number(rows[0]?.max_sources ?? 0);
  }

  // ── Status ──

  async hasAbandonedBook(userId: number, cutoff: AchievementCutoff | null): Promise<boolean> {
    const [row] = await this.db
      .select({ bookId: userBookStatus.bookId })
      .from(userBookStatus)
      .where(
        and(
          eq(userBookStatus.userId, userId),
          eq(userBookStatus.status, 'abandoned'),
          cutoff ? readClosedSince(cutoff, userId, userBookStatus.bookId, 'abandoned') : undefined,
        ),
      )
      .limit(1);
    return !!row;
  }

  /** Whether the book has a read with this outcome that ended on or after the cutoff day. */
  async hasReadClosedSince(userId: number, cutoff: AchievementCutoff, bookId: number, outcome: ReadingAttemptOutcome): Promise<boolean> {
    const [row] = await this.db
      .select({ id: readingAttempts.id })
      .from(readingAttempts)
      .where(
        and(
          eq(readingAttempts.userId, userId),
          eq(readingAttempts.bookId, bookId),
          eq(readingAttempts.outcome, outcome),
          isNull(readingAttempts.deletedAt),
          attemptEndedSince(cutoff),
        ),
      )
      .limit(1);
    return !!row;
  }
}
