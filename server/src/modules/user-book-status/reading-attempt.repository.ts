import { Inject, Injectable, InternalServerErrorException } from '@nestjs/common';
import { and, asc, count, desc, eq, exists, gte, inArray, lt, lte, like, isNull, notExists, notInArray, ne, or, sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { ReadingAttemptOrigin, ReadingAttemptOutcome, ReadStatus, ReadStatusSource } from '@bookorbit/types';

import { cawpileSelection } from '../../common/utils/cawpile.utils';
import { buildSessionIdPrefix } from '../../common/utils/koreader-session-id.utils';
import { minimumProgressAtThreshold, OPENING_PROGRESS_PERCENT } from '../../common/utils/progress-threshold.utils';
import { resolveTimeZone } from '../../common/utils/timezone.utils';
import { DB } from '../../db';
import { postgresTimeZone } from '../../db/postgres-timezone';
import * as schema from '../../db/schema';
import { readingAttempts, readingSessions, userBookStatus, users } from '../../db/schema';
import type { ReadMergeChange } from './reading-attempt-merge';

type Db = NodePgDatabase<typeof schema>;

export type AttemptTransaction = Parameters<Parameters<Db['transaction']>[0]>[0];

type Tx = AttemptTransaction;

export type AttemptMutation = {
  startedOn?: string | null;
  /** Whether `startedOn` came from reading activity; false when it is left out. */
  startInferred?: boolean;
  endedOn?: string | null;
  outcome?: ReadingAttemptOutcome | null;
};

export type AttemptProjection = {
  status: ReadStatus;
  source: ReadStatusSource;
  startedAt: Date | null;
  finishedAt: Date | null;
};

@Injectable()
export class ReadingAttemptRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  transaction<T>(callback: (tx: Tx) => Promise<T>): Promise<T> {
    return this.db.transaction(callback);
  }

  bookTransaction<T>(userId: number, bookId: number, callback: (tx: Tx) => Promise<T>): Promise<T> {
    return this.transaction(async (tx) => {
      // There may be no active row to lock when progress and page stats both see a restart.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`reading-attempt:${userId}:${bookId}`}, 0))`);
      return callback(tx);
    });
  }

  async finishThreshold(tx: Tx, libraryId: number) {
    const [library] = await tx
      .select({ threshold: schema.libraries.markAsFinishedPercentComplete })
      .from(schema.libraries)
      .where(eq(schema.libraries.id, libraryId));
    return library!.threshold;
  }

  async precedingStatsOpening(tx: Tx, scope: { userId: number; bookId: number; bookFileId: number; deviceId: string }, from: Date, before: Date) {
    const { userId, bookId, bookFileId, deviceId } = scope;
    // A short first sitting stores too little activity to open an attempt on its own. Match its
    // first raw page to the actual derived session, excluding deleted sittings and device copies.
    const prior = tx
      .select({ startedAt: readingSessions.startedAt, attemptId: readingSessions.attemptId })
      .from(readingSessions)
      .where(
        and(
          eq(readingSessions.userId, userId),
          eq(readingSessions.bookId, bookId),
          eq(readingSessions.bookFileId, bookFileId),
          like(readingSessions.sessionId, buildSessionIdPrefix(deviceId, bookFileId) + '%'),
          gte(readingSessions.startedAt, from),
          lt(readingSessions.startedAt, before),
        ),
      )
      .orderBy(desc(readingSessions.startedAt))
      .limit(1)
      .as('previous_sitting');
    const page = schema.koreaderPageStats;
    const [opening] = await tx
      .select({ startedAt: prior.startedAt })
      .from(prior)
      .where(
        and(
          isNull(prior.attemptId),
          exists(
            tx
              .select({ id: page.id })
              .from(page)
              .where(
                and(
                  eq(page.userId, userId),
                  eq(page.bookFileId, bookFileId),
                  eq(page.deviceId, deviceId),
                  lte(page.page, 1),
                  eq(page.startTime, sql`extract(epoch from ${prior.startedAt})::bigint`),
                ),
              ),
          ),
        ),
      );
    return opening?.startedAt;
  }

  async findPendingStatsFinish(tx: Tx, userId: number, bookId: number, from: Date, threshold: number) {
    const [session] = await tx
      .select({ startedAt: readingSessions.startedAt, endedAt: readingSessions.endedAt, progressDelta: readingSessions.progressDelta })
      .from(readingSessions)
      .where(
        and(
          eq(readingSessions.userId, userId),
          eq(readingSessions.bookId, bookId),
          isNull(readingSessions.attemptId),
          eq(readingSessions.source, 'koreader'),
          like(readingSessions.sessionId, 'kor:%'),
          gte(readingSessions.startedAt, from),
          gte(readingSessions.endProgress, minimumProgressAtThreshold(threshold)),
        ),
      )
      .orderBy(asc(readingSessions.startedAt), asc(readingSessions.id))
      .limit(1);
    return session;
  }

  async attachPendingStats(tx: Tx, userId: number, bookId: number, attemptId: number, from: Date, through: Date) {
    await tx
      .update(readingSessions)
      .set({ attemptId })
      .where(
        and(
          eq(readingSessions.userId, userId),
          eq(readingSessions.bookId, bookId),
          isNull(readingSessions.attemptId),
          eq(readingSessions.source, 'koreader'),
          like(readingSessions.sessionId, 'kor:%'),
          gte(readingSessions.startedAt, from),
          lte(readingSessions.startedAt, through),
        ),
      );
  }

  async firstAttemptSession(tx: Tx, userId: number, bookId: number, attemptId: number) {
    const [first] = await tx
      .select({
        startedAt: readingSessions.startedAt,
        bookFileId: readingSessions.bookFileId,
        source: readingSessions.source,
        startProgress: sql<number | null>`${readingSessions.endProgress} - ${readingSessions.progressDelta}`,
      })
      .from(readingSessions)
      .where(and(eq(readingSessions.userId, userId), eq(readingSessions.bookId, bookId), eq(readingSessions.attemptId, attemptId)))
      .orderBy(asc(readingSessions.startedAt), asc(readingSessions.id))
      .limit(1);
    return first;
  }

  /** Files newly synced sessions under the reads their dates fall in; returns the reads that gained any. */
  async linkDatedStats(tx: Tx, userId: number, bookId: number, sessionIds: string[], readerTimeZone: string): Promise<number[]> {
    const owners = await this.linkByReadDates(
      tx,
      userId,
      bookId,
      readerTimeZone,
      sql`and s.session_id = any(${sql.param(sessionIds)}::text[])`,
      sql``,
    );
    return [...new Set(owners)];
  }

  /** Files the book's unlinked sessions that belong to this read by date; returns how many it took. */
  async linkSessionsToRead(tx: Tx, userId: number, bookId: number, attemptId: number, readerTimeZone: string): Promise<number> {
    const owners = await this.linkByReadDates(tx, userId, bookId, readerTimeZone, sql``, sql`and min(a.id) = ${attemptId}`);
    return owners.length;
  }

  /** Files the book's unlinked sessions under the finished reads they belong to by date; returns those reads. */
  async linkSessionsToFinishedReads(tx: Tx, userId: number, bookId: number, readerTimeZone: string): Promise<{ reads: number[]; sessions: number }> {
    const owners = await this.linkByReadDates(tx, userId, bookId, readerTimeZone, sql``, sql`and bool_and(a.outcome is not null)`);
    return { reads: [...new Set(owners)], sessions: owners.length };
  }

  /**
   * Only a unique date match owns a session, since two reads can share a calendar day. A read with a
   * start owns the days from it to its finish. One with only a finish owns the days back to when the
   * read before it ended, so a book first reported already finished still takes its whole history;
   * an active read without a start keeps matching every day, as it always has. Returns the owning read
   * of each session it linked.
   */
  private async linkByReadDates(
    tx: Tx,
    userId: number,
    bookId: number,
    readerTimeZone: string,
    sessionFilter: SQL,
    ownerFilter: SQL,
  ): Promise<number[]> {
    const timeZone = postgresTimeZone(readerTimeZone);
    const startedOn = sql`(s.started_at at time zone ${timeZone})::date`;
    const result = await tx.execute(sql`
      with matches as (
        select s.id, min(a.id) as attempt_id from reading_sessions s
        join reading_attempts a on a.user_id = s.user_id and a.book_id = s.book_id and a.deleted_at is null
          and (a.started_on <= ${startedOn} or (a.started_on is null and (
            a.outcome is null or a.ended_on = ${startedOn} or (a.ended_on > ${startedOn} and not exists (
              select 1 from reading_attempts p
              where p.user_id = a.user_id and p.book_id = a.book_id and p.deleted_at is null and p.id <> a.id
                and p.ended_on >= ${startedOn} and p.ended_on <= a.ended_on
            ))
          )))
          and (a.outcome is null or a.ended_on >= (s.ended_at at time zone ${timeZone})::date)
        where s.user_id = ${userId} and s.book_id = ${bookId} and s.attempt_id is null ${sessionFilter}
        group by s.id having count(*) = 1 ${ownerFilter}
      )
      update reading_sessions s set attempt_id = matches.attempt_id from matches
      where s.id = matches.id and s.attempt_id is null
      returning s.attempt_id`);
    return (result.rows as { attempt_id: number | string }[]).map((row) => Number(row.attempt_id));
  }

  /**
   * Gives finished reads that have no start the day of their earliest session, never later than the
   * finish, when that session shows where the read began: on a day before the finish, or at the
   * opening of the book. A lone visit on the finish day says nothing about when the read started.
   * A read whose start was stated stays as it is, as does one an external service brought: its sync
   * fills a missing start only while the start is still empty.
   */
  async inferStarts(
    tx: Tx,
    userId: number,
    bookId: number,
    attemptIds: number[],
    readerTimeZone: string,
  ): Promise<{ id: number; startedOn: string }[]> {
    if (attemptIds.length === 0) return [];
    const timeZone = postgresTimeZone(readerTimeZone);
    const result = await tx.execute(sql`
      update reading_attempts a set started_on = least(first_session.day, a.ended_on), start_inferred = true, updated_at = now()
      from (
        select distinct on (s.attempt_id) s.attempt_id, (s.started_at at time zone ${timeZone})::date as day,
          s.end_progress - s.progress_delta as start_progress
        from reading_sessions s
        where s.user_id = ${userId} and s.book_id = ${bookId} and s.attempt_id = any(${sql.param(attemptIds)}::int[])
        order by s.attempt_id, s.started_at, s.id
      ) first_session
      where a.id = first_session.attempt_id and a.user_id = ${userId} and a.book_id = ${bookId} and a.deleted_at is null
        and a.started_on is null and a.outcome is not null and a.ended_on is not null and a.external_provider is null
        and (first_session.day < a.ended_on or first_session.start_progress <= ${OPENING_PROGRESS_PERCENT})
      returning a.id, a.started_on::text as started_on`);
    return (result.rows as { id: number | string; started_on: string }[]).map((row) => ({ id: Number(row.id), startedOn: row.started_on }));
  }

  /** Carries an inferred start onto the book's status when that read is the one the status shows. */
  async projectInferredStart(tx: Tx, userId: number, bookId: number, inferred: { id: number; startedOn: string }[]): Promise<boolean> {
    if (inferred.length === 0) return false;
    const target = (await this.findActive(tx, userId, bookId)) ?? (await this.findLatest(tx, userId, bookId));
    const startedOn = target ? inferred.find((read) => read.id === target.id)?.startedOn : undefined;
    if (!startedOn) return false;
    const rows = await tx
      .update(userBookStatus)
      .set({ startedAt: new Date(`${startedOn}T00:00:00.000Z`), updatedAt: new Date() })
      .where(
        and(
          eq(userBookStatus.userId, userId),
          eq(userBookStatus.bookId, bookId),
          isNull(userBookStatus.startedAt),
          notInArray(userBookStatus.status, ['unread', 'want_to_read']),
        ),
      )
      .returning({ bookId: userBookStatus.bookId });
    return rows.length > 0;
  }

  /** Which reads of the book have a start that was taken from reading activity, and what it is. */
  async findInferredStarts(tx: Tx, userId: number, bookId: number): Promise<{ id: number; startedOn: string }[]> {
    const rows = await tx
      .select({ id: readingAttempts.id, startedOn: readingAttempts.startedOn })
      .from(readingAttempts)
      .where(
        and(
          eq(readingAttempts.userId, userId),
          eq(readingAttempts.bookId, bookId),
          eq(readingAttempts.startInferred, true),
          isNull(readingAttempts.deletedAt),
        ),
      );
    return rows.flatMap(({ id, startedOn }) => (startedOn === null ? [] : [{ id, startedOn }]));
  }

  /** The read each of these sessions belongs to; those with none are left out. */
  async findSessionReads(tx: Tx, userId: number, ids: number[]): Promise<Map<number, number>> {
    if (ids.length === 0) return new Map();
    const rows = await tx
      .select({ id: readingSessions.id, attemptId: readingSessions.attemptId })
      .from(readingSessions)
      .where(and(eq(readingSessions.userId, userId), inArray(readingSessions.id, ids)));
    return new Map(rows.flatMap(({ id, attemptId }) => (attemptId === null ? [] : [[id, attemptId] as const])));
  }

  async unlinkSessions(tx: Tx, userId: number, ids: number[]): Promise<void> {
    await tx
      .update(readingSessions)
      .set({ attemptId: null })
      .where(and(eq(readingSessions.userId, userId), inArray(readingSessions.id, ids)));
  }

  /**
   * Leaves sessions no date decided with one read: where its dates cover them too, and where they
   * come before its start while no earlier read could claim them. A stated start only allows the
   * second when `beforeStatedStart` is set.
   */
  async linkToOwnRead(
    tx: Tx,
    userId: number,
    bookId: number,
    attemptId: number,
    ids: number[],
    readerTimeZone: string,
    beforeStatedStart: boolean,
  ): Promise<void> {
    const timeZone = postgresTimeZone(readerTimeZone);
    const startedOn = sql`(s.started_at at time zone ${timeZone})::date`;
    await tx.execute(sql`
      update reading_sessions s set attempt_id = a.id
      from reading_attempts a
      where s.id = any(${sql.param(ids)}::int[]) and s.user_id = ${userId} and s.book_id = ${bookId} and s.attempt_id is null
        and a.id = ${attemptId} and a.user_id = s.user_id and a.book_id = s.book_id and a.deleted_at is null
        and (
          ((a.started_on <= ${startedOn} or (a.started_on is null and a.outcome is null))
            and (a.outcome is null or a.ended_on >= (s.ended_at at time zone ${timeZone})::date))
          or (${startedOn} < a.started_on and (a.start_inferred or ${beforeStatedStart}::boolean) and not exists (
            select 1 from reading_attempts p
            where p.user_id = a.user_id and p.book_id = a.book_id and p.deleted_at is null and p.id <> a.id and p.ended_on >= ${startedOn}
              and (p.started_on is null or p.started_on <= a.started_on)
          ))
        )`);
  }

  /**
   * Moves inferred starts to the day of the earliest session each read has now, and the start its book
   * shows along with it. A session read past midnight opens a read on the day it ended and has no link
   * to it, so while it is there the start does not move on. `updated_at` of the book's status stays: it dates what the reader did last,
   * and a hold is only lifted by reading done after it.
   */
  async moveInferredStarts(
    tx: Tx,
    userId: number,
    bookId: number,
    reads: { id: number; startedOn: string }[],
    readerTimeZone: string,
  ): Promise<void> {
    if (reads.length === 0) return;
    const timeZone = postgresTimeZone(readerTimeZone);
    const result = await tx.execute(sql`
      update reading_attempts a set started_on = least(first_session.day, a.ended_on), updated_at = now()
      from (
        select s.attempt_id, min((s.started_at at time zone ${timeZone})::date) as day
        from reading_sessions s
        where s.user_id = ${userId} and s.book_id = ${bookId} and s.attempt_id = any(${sql.param(reads.map((read) => read.id))}::int[])
        group by s.attempt_id
      ) first_session
      where a.id = first_session.attempt_id and a.start_inferred and a.deleted_at is null
        and (first_session.day <= a.started_on or not exists (
          select 1 from reading_sessions o
          where o.user_id = a.user_id and o.book_id = a.book_id and o.attempt_id is null
            and (o.started_at at time zone ${timeZone})::date < a.started_on
            and (o.ended_at at time zone ${timeZone})::date >= a.started_on
        ))
      returning a.id, a.started_on::text as started_on`);
    const moved = new Map((result.rows as { id: number | string; started_on: string }[]).map((row) => [Number(row.id), row.started_on]));
    const shown = (await this.findActive(tx, userId, bookId)) ?? (await this.findLatest(tx, userId, bookId));
    const previous = shown && reads.find((read) => read.id === shown.id)?.startedOn;
    const current = shown && moved.get(shown.id);
    if (!previous || !current || previous === current) return;
    await tx.execute(sql`
      update user_book_status set started_at = ${current}::date::timestamp at time zone 'UTC'
      where user_id = ${userId} and book_id = ${bookId} and started_at = ${previous}::date::timestamp at time zone 'UTC'`);
  }

  async findUserTimeZone(tx: Tx, userId: number): Promise<string> {
    const [row] = await tx.select({ settings: users.settings }).from(users).where(eq(users.id, userId)).limit(1);
    return resolveTimeZone((row?.settings as { timezone?: unknown } | undefined)?.timezone, 'UTC');
  }

  /**
   * Books with a finished read and an unlinked session dated no later than its finish, after
   * (userId, bookId). The two days of slack cover any timezone; the link itself compares exact days.
   */
  async findSessionLinkCandidates(after: { userId: number; bookId: number }, limit: number) {
    const result = await this.db.execute(sql`
      select distinct on (a.user_id, a.book_id) a.user_id, a.book_id, u.settings
      from reading_attempts a
      join users u on u.id = a.user_id
      where a.deleted_at is null and a.outcome is not null and a.ended_on is not null
        and (a.user_id, a.book_id) > (${after.userId}, ${after.bookId})
        and exists (
          select 1 from reading_sessions s
          where s.user_id = a.user_id and s.book_id = a.book_id and s.attempt_id is null
            and s.started_at < (a.ended_on + 2)::timestamp at time zone 'UTC'
        )
      order by a.user_id, a.book_id
      limit ${limit}`);
    return (result.rows as { user_id: number | string; book_id: number | string; settings: unknown }[]).map((row) => ({
      userId: Number(row.user_id),
      bookId: Number(row.book_id),
      timeZone: resolveTimeZone((row.settings as { timezone?: unknown } | null)?.timezone, 'UTC'),
    }));
  }

  findLegacyBackfillCandidates(limit: number) {
    return this.db
      .select({
        userId: userBookStatus.userId,
        bookId: userBookStatus.bookId,
        status: userBookStatus.status,
        startedAt: userBookStatus.startedAt,
        finishedAt: userBookStatus.finishedAt,
        settings: users.settings,
      })
      .from(userBookStatus)
      .innerJoin(users, eq(users.id, userBookStatus.userId))
      .where(
        and(
          notInArray(userBookStatus.status, ['unread', 'want_to_read']),
          notExists(
            this.db
              .select({ id: readingAttempts.id })
              .from(readingAttempts)
              .where(
                and(
                  eq(readingAttempts.userId, userBookStatus.userId),
                  eq(readingAttempts.bookId, userBookStatus.bookId),
                  isNull(readingAttempts.deletedAt),
                ),
              ),
          ),
        ),
      )
      .orderBy(asc(userBookStatus.userId), asc(userBookStatus.bookId))
      .limit(limit);
  }

  async attachBackfilledSessions(
    tx: Tx,
    userId: number,
    bookId: number,
    attemptId: number,
    readerTimeZone: string,
    startedOn: string | null,
    endedOn: string | null,
  ): Promise<void> {
    const timeZone = postgresTimeZone(readerTimeZone);
    const boundaries = [eq(readingSessions.userId, userId), eq(readingSessions.bookId, bookId), isNull(readingSessions.attemptId)];
    if (startedOn) boundaries.push(sql`(${readingSessions.startedAt} at time zone ${timeZone})::date >= ${startedOn}::date`);
    if (endedOn) boundaries.push(sql`(${readingSessions.startedAt} at time zone ${timeZone})::date <= ${endedOn}::date`);
    await tx
      .update(readingSessions)
      .set({ attemptId })
      .where(and(...boundaries));
  }

  // Held without the key: a session being stored takes a share of its read's key, and waits for the daily
  // totals a reader's own change may already hold.
  async findActive(tx: Tx, userId: number, bookId: number) {
    const [row] = await tx
      .select()
      .from(readingAttempts)
      .where(
        and(
          eq(readingAttempts.userId, userId),
          eq(readingAttempts.bookId, bookId),
          isNull(readingAttempts.outcome),
          isNull(readingAttempts.deletedAt),
        ),
      )
      .limit(1)
      .for('no key update');
    return row ?? null;
  }

  /**
   * The read that ended, or began, most recently. An undated read stands for one before BookOrbit kept
   * history, such as the earlier read a reread implies, so it ranks behind every dated one. Taken by id,
   * that earlier read recorded at a reread outranked the read just finished, and its missing dates
   * replaced the book's started and finished dates.
   */
  async findLatest(tx: Tx, userId: number, bookId: number, excludeId?: number) {
    const [row] = await tx
      .select()
      .from(readingAttempts)
      .where(
        and(
          eq(readingAttempts.userId, userId),
          eq(readingAttempts.bookId, bookId),
          isNull(readingAttempts.deletedAt),
          excludeId !== undefined ? ne(readingAttempts.id, excludeId) : undefined,
        ),
      )
      .orderBy(sql`coalesce(${readingAttempts.endedOn}, ${readingAttempts.startedOn}) desc nulls last`, desc(readingAttempts.id))
      .limit(1)
      .for('no key update');
    return row ?? null;
  }

  async hasCompleted(tx: Tx, userId: number, bookId: number): Promise<boolean> {
    const [row] = await tx
      .select({ value: sql<boolean>`true` })
      .from(readingAttempts)
      .where(
        and(
          eq(readingAttempts.userId, userId),
          eq(readingAttempts.bookId, bookId),
          eq(readingAttempts.outcome, 'completed'),
          isNull(readingAttempts.deletedAt),
        ),
      )
      .limit(1);
    return row?.value === true;
  }

  async create(
    tx: Tx,
    values: {
      userId: number;
      bookId: number;
      startedOn: string | null;
      startInferred?: boolean;
      endedOn: string | null;
      outcome: ReadingAttemptOutcome | null;
      origin: ReadingAttemptOrigin;
      externalProvider?: string | null;
      externalId?: string | null;
    },
  ) {
    const [row] = await tx.insert(readingAttempts).values(values).returning();
    return row;
  }

  async createActive(
    tx: Tx,
    values: {
      userId: number;
      bookId: number;
      startedOn: string | null;
      startInferred?: boolean;
      origin: ReadingAttemptOrigin;
      externalProvider?: string | null;
      externalId?: string | null;
    },
  ) {
    const [inserted] = await tx
      .insert(readingAttempts)
      .values({ ...values, endedOn: null, outcome: null })
      .onConflictDoNothing()
      .returning();
    if (inserted) return inserted;
    const active = await this.findActive(tx, values.userId, values.bookId);
    if (!active) throw new InternalServerErrorException('Active reading attempt conflict did not resolve');
    return active;
  }

  async update(tx: Tx, userId: number, bookId: number, attemptId: number, patch: AttemptMutation) {
    const [row] = await tx
      .update(readingAttempts)
      .set({ ...patch, ...(patch.startedOn !== undefined ? { startInferred: patch.startInferred ?? false } : {}), updatedAt: new Date() })
      .where(
        and(
          eq(readingAttempts.id, attemptId),
          eq(readingAttempts.userId, userId),
          eq(readingAttempts.bookId, bookId),
          isNull(readingAttempts.deletedAt),
        ),
      )
      .returning();
    return row ?? null;
  }

  async project(tx: Tx, userId: number, bookId: number, projection: AttemptProjection): Promise<void> {
    const now = new Date();
    await tx
      .insert(userBookStatus)
      .values({ userId, bookId, ...projection, updatedAt: now })
      .onConflictDoUpdate({
        target: [userBookStatus.userId, userBookStatus.bookId],
        set: { ...projection, updatedAt: now },
      });
  }

  async findStatus(tx: Tx, userId: number, bookId: number) {
    const [row] = await tx
      .select()
      .from(userBookStatus)
      .where(and(eq(userBookStatus.userId, userId), eq(userBookStatus.bookId, bookId)))
      .limit(1)
      .for('update');
    return row ?? null;
  }

  async list(userId: number, bookId: number, page: number, pageSize: number) {
    const where = and(eq(readingAttempts.userId, userId), eq(readingAttempts.bookId, bookId), isNull(readingAttempts.deletedAt));
    const offset = (page - 1) * pageSize;
    const [items, totals] = await Promise.all([
      this.db
        .select({
          id: readingAttempts.id,
          bookId: readingAttempts.bookId,
          startedOn: readingAttempts.startedOn,
          endedOn: readingAttempts.endedOn,
          outcome: readingAttempts.outcome,
          origin: readingAttempts.origin,
          externalProvider: readingAttempts.externalProvider,
          externalId: readingAttempts.externalId,
          rating: readingAttempts.rating,
          ratingExact: readingAttempts.ratingExact,
          ...cawpileSelection(readingAttempts),
          totalSessions: sql<number>`count(${readingSessions.id})::int`,
          totalSeconds: sql<number>`coalesce(sum(${readingSessions.durationSeconds}), 0)::int`,
          createdAt: readingAttempts.createdAt,
          updatedAt: readingAttempts.updatedAt,
        })
        .from(readingAttempts)
        .leftJoin(readingSessions, eq(readingSessions.attemptId, readingAttempts.id))
        .where(where)
        .groupBy(readingAttempts.id)
        .orderBy(desc(readingAttempts.id))
        .limit(pageSize)
        .offset(offset),
      this.db.select({ total: count() }).from(readingAttempts).where(where),
    ]);
    return { items, total: totals[0]?.total ?? 0 };
  }

  async findOwned(userId: number, bookId: number, attemptId: number, tx?: Tx) {
    const query = (tx ?? this.db)
      .select()
      .from(readingAttempts)
      .where(
        and(
          eq(readingAttempts.id, attemptId),
          eq(readingAttempts.userId, userId),
          eq(readingAttempts.bookId, bookId),
          isNull(readingAttempts.deletedAt),
        ),
      )
      .limit(1);
    const [row] = await (tx ? query.for('update') : query);
    return row ?? null;
  }

  /** The read before this one, in the order the apps number a book's reads. */
  async findPrevious(tx: Tx, userId: number, bookId: number, read: { id: number; startedOn: string | null; endedOn: string | null }) {
    const day = sql`coalesce(${readingAttempts.startedOn}, ${readingAttempts.endedOn})`;
    const readDay = read.startedOn ?? read.endedOn;
    const sameDayBefore = and(sql`${day} is not distinct from ${readDay}::date`, lt(readingAttempts.id, read.id));
    const [row] = await tx
      .select()
      .from(readingAttempts)
      .where(
        and(
          eq(readingAttempts.userId, userId),
          eq(readingAttempts.bookId, bookId),
          isNull(readingAttempts.deletedAt),
          readDay === null ? sameDayBefore : or(isNull(day), sql`${day} < ${readDay}::date`, sameDayBefore),
        ),
      )
      .orderBy(sql`${day} desc nulls last`, desc(readingAttempts.id))
      .limit(1)
      .for('update');
    return row ?? null;
  }

  /** Folds one read into another: its sessions move over, and it is left behind as a deleted read. */
  async absorb(tx: Tx, userId: number, keptId: number, absorbedId: number, change: ReadMergeChange) {
    const now = new Date();
    // Gives up its external id first: the unique index covers deleted reads too.
    await tx
      .update(readingAttempts)
      .set({ deletedAt: now, updatedAt: now, ...(change.externalId ? { externalProvider: null, externalId: null } : {}) })
      .where(and(eq(readingAttempts.id, absorbedId), eq(readingAttempts.userId, userId)));
    const [kept] = await tx
      .update(readingAttempts)
      .set({ ...change, updatedAt: now })
      .where(and(eq(readingAttempts.id, keptId), eq(readingAttempts.userId, userId)))
      .returning();
    await tx
      .update(readingSessions)
      .set({ attemptId: keptId })
      .where(and(eq(readingSessions.userId, userId), eq(readingSessions.attemptId, absorbedId)));
    return kept!;
  }

  /** Whether this is the book's most recent finish, the read its own rating follows. */
  async isLatestCompleted(tx: Tx, userId: number, bookId: number, attemptId: number): Promise<boolean> {
    const [row] = await tx
      .select({ id: readingAttempts.id })
      .from(readingAttempts)
      .where(
        and(
          eq(readingAttempts.userId, userId),
          eq(readingAttempts.bookId, bookId),
          eq(readingAttempts.outcome, 'completed'),
          isNull(readingAttempts.deletedAt),
        ),
      )
      .orderBy(sql`${readingAttempts.endedOn} desc nulls last`, desc(readingAttempts.id))
      .limit(1);
    return row?.id === attemptId;
  }

  async findByExternal(tx: Tx, userId: number, provider: string, externalId: string) {
    const [row] = await tx
      .select()
      .from(readingAttempts)
      .where(and(eq(readingAttempts.userId, userId), eq(readingAttempts.externalProvider, provider), eq(readingAttempts.externalId, externalId)))
      .limit(1)
      .for('update');
    return row ?? null;
  }

  async softDelete(userId: number, bookId: number, attemptId: number): Promise<boolean> {
    const rows = await this.db
      .update(readingAttempts)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(readingAttempts.id, attemptId),
          eq(readingAttempts.userId, userId),
          eq(readingAttempts.bookId, bookId),
          isNull(readingAttempts.deletedAt),
        ),
      )
      .returning({ id: readingAttempts.id });
    return rows.length > 0;
  }

  async attachUnassignedSessions(userId: number, bookId: number, attemptId: number, startedAt: Date, endedAt?: Date): Promise<void> {
    const predicates = [
      eq(readingSessions.userId, userId),
      eq(readingSessions.bookId, bookId),
      isNull(readingSessions.attemptId),
      sql`${readingSessions.startedAt} >= ${startedAt}`,
    ];
    if (endedAt) predicates.push(sql`${readingSessions.startedAt} <= ${endedAt}`);
    await this.db
      .update(readingSessions)
      .set({ attemptId })
      .where(and(...predicates));
  }
}
