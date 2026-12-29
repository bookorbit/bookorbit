import { randomUUID } from 'crypto';
import { rename, rm } from 'fs/promises';
import { dirname, join } from 'path';

import type { BookReadingSession } from '@bookorbit/types';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import { koreaderSessionDeviceKey } from '../src/common/utils/koreader-session-id.utils';
import { aggregateReadingSessionDailyStats } from '../src/common/utils/reading-daily-stats.utils';
import * as schema from '../src/db/schema';
import type { KoreaderPageEvent } from '../src/modules/koreader/koreader-stats.util';
import { MigrationImportRepository } from '../src/modules/migration/executor/migration-import.repository';
import { ReadingSessionRepository } from '../src/modules/reading-session/reading-session.repository';
import { ReadingSessionRelinkService } from '../src/modules/user-book-status/reading-session-relink.service';
import { createEpubFixture, createPdfFixture } from './e2e/reader-state-isolation/reader-state-isolation-fixture-builder';
import {
  authHeader,
  closeReaderStateIsolationE2EContext,
  createLibraryWithFolder,
  createReaderStateIsolationE2EContext,
  createUserAndLogin,
  grantLibraryAccess,
  locateBookByAbsolutePath,
  triggerAndWaitForLibraryScan,
  type CreatedLibrary,
  type ReaderStateIsolationE2EContext,
} from './e2e/reader-state-isolation/reader-state-isolation-harness';

type Reader = { id: number; token: string; zone: string };
type Book = { bookId: number; fileId: number; hash: string; path: string };
type KoboDevice = { id: number; token: string };
type Upload = { id: string; from: string; to: string; seconds?: number; gain?: number; end?: number; source?: 'ios' | 'watchos'; listen?: boolean };
type Read = Partial<typeof schema.readingAttempts.$inferInsert>;

const BOOK_COUNT = 80;
const RUN = randomUUID().slice(0, 8);
const KOREADER_DEVICE = `edits-${RUN}-0001`;
const KOREADER_AUTH = { 'x-auth-user': `edits-${RUN}`, 'x-auth-key': 'SessionEditsDevice123' };
const TOTAL_PAGES = 300;

const epoch = (at: string) => Date.parse(at) / 1000;
const minutesAfter = (at: string, minutes: number) => new Date(Date.parse(at) + minutes * 60_000).toISOString();
const iso = (at: string) => new Date(at).toISOString();

/** A page a minute from the given time, so `count` pages make a sitting five seconds short of as many minutes. */
function pages(from: string, count: number, firstPage: number): KoreaderPageEvent[] {
  return Array.from({ length: count }, (_, index) => ({
    page: firstPage + index,
    startTime: epoch(from) + index * 60,
    durationSeconds: 55,
    totalPages: TOTAL_PAGES,
  }));
}

function signal() {
  let give!: () => void;
  const given = new Promise<void>((resolve) => (give = resolve));
  return { give, given };
}

/**
 * Sessions their reader changed, moved or deleted, against every source that can send them again.
 * Each scenario has a book of its own, and after each one the daily stats of every reader have to
 * equal what their sessions add up to in their own time zone.
 */
describe('Reading session edits (e2e)', { timeout: 180_000 }, () => {
  let ctx!: ReaderStateIsolationE2EContext;
  let library!: CreatedLibrary;
  /** The account the Kobo devices and the KOReader plugin belong to. */
  let owner!: Reader;
  let kobo!: KoboDevice;
  let shelf!: Book[];
  let twoFormats!: Book;
  const entitlements = new Map<number, string>();
  const readers: Reader[] = [];

  function nextBook(): Book {
    const book = shelf.pop();
    if (!book) throw new Error('No book left: raise BOOK_COUNT');
    return book;
  }

  async function newReader(zone = 'UTC'): Promise<Reader> {
    const user = await createUserAndLogin(ctx);
    await ctx.db
      .update(schema.users)
      .set({ settings: { timezone: zone } })
      .where(eq(schema.users.id, user.userId));
    await grantLibraryAccess(ctx, user.userId, library.libraryId);
    const reader = { id: user.userId, token: user.accessToken, zone };
    readers.push(reader);
    return reader;
  }

  function request(reader: Reader, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, payload?: object) {
    return ctx.app.inject({ method, url: `/api/v1/${path}`, headers: authHeader(reader.token), payload });
  }

  async function expectStatus(response: ReturnType<typeof request>, status: number) {
    const answer = await response;
    expect(answer.statusCode, answer.body).toBe(status);
    return answer;
  }

  function sendUpload(reader: Reader, book: Book, upload: Upload) {
    const { id, from, to, seconds, gain, end, source, listen } = upload;
    return request(reader, 'POST', `books/files/${book.fileId}/sessions`, {
      sessionId: id,
      startedAt: from,
      endedAt: to,
      durationSeconds: seconds ?? (Date.parse(to) - Date.parse(from)) / 1000,
      progressDelta: gain,
      endProgress: end,
      source,
      sessionType: listen ? 'listen' : undefined,
    });
  }

  async function upload(reader: Reader, book: Book, ...uploads: Upload[]): Promise<void> {
    for (const item of uploads) await expectStatus(sendUpload(reader, book, item), 204);
  }

  async function addByHand(reader: Reader, book: Book, startedAt: string, minutes: number, endProgress?: number): Promise<BookReadingSession> {
    const body = { startedAt, durationMinutes: minutes, endProgress };
    return (await expectStatus(request(reader, 'POST', `books/${book.bookId}/sessions`, body), 201)).json();
  }

  async function change(reader: Reader, book: Book, id: number, body: object): Promise<BookReadingSession> {
    return (await expectStatus(request(reader, 'PATCH', `books/${book.bookId}/sessions/${id}`, body), 200)).json();
  }

  async function move(reader: Reader, book: Book, sessionIds: number[], startedAt: string): Promise<void> {
    await expectStatus(request(reader, 'POST', `books/${book.bookId}/sessions/move`, { sessionIds, startedAt }), 204);
  }

  async function remove(reader: Reader, book: Book, sessionIds: number[]): Promise<void> {
    await expectStatus(request(reader, 'POST', `books/${book.bookId}/sessions/delete`, { sessionIds }), 204);
  }

  async function sessionsOf(reader: Reader, book: Pick<Book, 'bookId'>) {
    const rows = await ctx.db
      .select()
      .from(schema.readingSessions)
      .where(and(eq(schema.readingSessions.userId, reader.id), eq(schema.readingSessions.bookId, book.bookId)))
      .orderBy(asc(schema.readingSessions.startedAt), asc(schema.readingSessions.id));
    return rows.map((row) => ({
      id: row.id,
      sessionId: row.sessionId,
      from: row.startedAt.toISOString(),
      to: row.endedAt.toISOString(),
      seconds: row.durationSeconds,
      gain: row.progressDelta,
      end: row.endProgress,
      readId: row.attemptId,
      fileId: row.bookFileId,
      edited: row.editedAt !== null,
      original: row.originalStartedAt && {
        from: row.originalStartedAt.toISOString(),
        to: row.originalEndedAt!.toISOString(),
        seconds: row.originalDurationSeconds,
      },
    }));
  }

  async function sessionNamed(reader: Reader, book: Pick<Book, 'bookId'>, sessionId: string) {
    const session = (await sessionsOf(reader, book)).find((row) => row.sessionId === sessionId);
    if (!session) throw new Error(`No session ${sessionId}`);
    return session;
  }

  async function sessionStarting(reader: Reader, book: Pick<Book, 'bookId'>, from: string) {
    const session = (await sessionsOf(reader, book)).find((row) => row.from === iso(from));
    if (!session) throw new Error(`No session starts at ${from}`);
    return session;
  }

  const spans = async (reader: Reader, book: Pick<Book, 'bookId'>) => (await sessionsOf(reader, book)).map(({ from, seconds }) => [from, seconds]);

  async function deletionsOf(reader: Reader, book: Pick<Book, 'bookId'>) {
    const rows = await ctx.db
      .select()
      .from(schema.readingSessionDeletions)
      .where(and(eq(schema.readingSessionDeletions.userId, reader.id), eq(schema.readingSessionDeletions.bookId, book.bookId)))
      .orderBy(asc(schema.readingSessionDeletions.startedAt));
    return rows.map((row) => ({
      sessionId: row.sessionId,
      source: row.source,
      from: row.startedAt.toISOString(),
      to: row.endedAt.toISOString(),
      seconds: row.durationSeconds,
    }));
  }

  async function addRead(reader: Reader, book: Book, read: Read): Promise<number> {
    const [row] = await ctx.db
      .insert(schema.readingAttempts)
      .values({ userId: reader.id, bookId: book.bookId, origin: 'manual', ...read })
      .returning({ id: schema.readingAttempts.id });
    return row!.id;
  }

  async function linkTo(readId: number, reader: Reader, book: Book, ...sessionIds: string[]): Promise<void> {
    await ctx.db
      .update(schema.readingSessions)
      .set({ attemptId: readId })
      .where(
        and(
          eq(schema.readingSessions.userId, reader.id),
          eq(schema.readingSessions.bookId, book.bookId),
          inArray(schema.readingSessions.sessionId, sessionIds),
        ),
      );
  }

  async function readsOf(reader: Reader, book: Pick<Book, 'bookId'>) {
    return ctx.db
      .select({
        id: schema.readingAttempts.id,
        startedOn: schema.readingAttempts.startedOn,
        inferred: schema.readingAttempts.startInferred,
        endedOn: schema.readingAttempts.endedOn,
        outcome: schema.readingAttempts.outcome,
        deleted: sql<boolean>`${schema.readingAttempts.deletedAt} is not null`,
      })
      .from(schema.readingAttempts)
      .where(and(eq(schema.readingAttempts.userId, reader.id), eq(schema.readingAttempts.bookId, book.bookId)))
      .orderBy(asc(schema.readingAttempts.id));
  }

  async function statusOf(reader: Reader, book: Book) {
    const [row] = await ctx.db
      .select()
      .from(schema.userBookStatus)
      .where(and(eq(schema.userBookStatus.userId, reader.id), eq(schema.userBookStatus.bookId, book.bookId)));
    return row;
  }

  async function setStatus(reader: Reader, book: Book, startedOn: string): Promise<void> {
    const startedAt = new Date(`${startedOn}T00:00:00Z`);
    const updatedAt = new Date('2026-01-01T00:00:00Z');
    await ctx.db.insert(schema.userBookStatus).values({ userId: reader.id, bookId: book.bookId, status: 'reading', startedAt, updatedAt });
  }

  async function dailySeconds(reader: Reader): Promise<Record<string, number>> {
    const rows = await ctx.db
      .select({ day: schema.userReadingDailyStats.day, seconds: schema.userReadingDailyStats.readingSeconds })
      .from(schema.userReadingDailyStats)
      .where(and(eq(schema.userReadingDailyStats.userId, reader.id), eq(schema.userReadingDailyStats.libraryId, library.libraryId)))
      .orderBy(asc(schema.userReadingDailyStats.day));
    return Object.fromEntries(rows.filter((row) => row.seconds > 0).map((row) => [row.day, row.seconds]));
  }

  async function expectDailyStatsToMatchSessions(reader: Reader): Promise<void> {
    const sessions = await ctx.db.select().from(schema.readingSessions).where(eq(schema.readingSessions.userId, reader.id));
    const expected = aggregateReadingSessionDailyStats(sessions, reader.zone)
      .filter((day) => day.readingSeconds > 0)
      .map((day) => [day.day, day.readingSeconds] as const)
      .sort(([left], [right]) => left.localeCompare(right));
    expect(await dailySeconds(reader)).toEqual(Object.fromEntries(expected));
  }

  /** Every KOReader page the plugin still has, as sent by one that lost track of what it sent. */
  async function sendPages(book: Pick<Book, 'hash'>, ...events: KoreaderPageEvent[][]) {
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/koreader/plugin/page-stats',
      headers: KOREADER_AUTH,
      payload: { deviceId: KOREADER_DEVICE, deviceModel: 'E2E', pluginVersion: '0.4.0', books: [{ hash: book.hash, events: events.flat() }] },
    });
    expect(response.statusCode, response.body).toBe(201);
    expect((response.json() as { unmatched: string[] }).unmatched).toEqual([]);
  }

  async function forgetPages(book: Book): Promise<void> {
    await ctx.db.delete(schema.koreaderPageStats).where(eq(schema.koreaderPageStats.bookFileId, book.fileId));
  }

  async function pushCounter(book: Book, minutes: number, lastModified: string): Promise<void> {
    const entitlementId = entitlements.get(book.bookId)!;
    const response = await ctx.app.inject({
      method: 'PUT',
      url: `/api/v1/kobo/${kobo.token}/v1/library/${entitlementId}/state`,
      payload: {
        ReadingStates: [
          {
            EntitlementId: entitlementId,
            LastModified: lastModified,
            PriorityTimestamp: lastModified,
            CurrentBookmark: { LastModified: lastModified, ProgressPercent: 10 },
            Statistics: { LastModified: lastModified, SpentReadingMinutes: minutes },
            StatusInfo: { LastModified: lastModified, Status: 'Reading' },
          },
        ],
      },
    });
    expect(response.statusCode, response.body).toBe(200);
  }

  async function sendMeasured(book: Book, ...sessions: { id: string; from: string; minutes: number }[]): Promise<void> {
    const Attributes = { volumeid: entitlements.get(book.bookId)! };
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/kobo/${kobo.token}/v1/analytics/event`,
      payload: {
        Events: sessions.flatMap(({ id, from, minutes }) => [
          { Id: `${id}-open`, EventType: 'OpenContent', Timestamp: from, Attributes },
          { Id: id, EventType: 'LeaveContent', Timestamp: minutesAfter(from, minutes), Metrics: { SecondsRead: minutes * 60 }, Attributes },
        ]),
      },
    });
    expect(response.statusCode, response.body).toBe(200);
  }

  /** Sends something that has to wait for a change of a session that is not committed yet. */
  async function sendDuring(
    reader: Reader,
    book: Book,
    sessionId: string,
    write: (repo: ReadingSessionRepository, ...args: Parameters<ReadingSessionRepository['deleteSessions']>) => Promise<unknown>,
    send: () => Promise<void>,
  ): Promise<void> {
    const { id } = await sessionNamed(reader, book, sessionId);
    const scope = { userId: reader.id, bookId: book.bookId, timeZone: reader.zone };
    const [written, mayCommit] = [signal(), signal()];
    const changing = ctx.app.get(ReadingSessionRelinkService).recordChange(scope, async (tx) => {
      await write(ctx.app.get(ReadingSessionRepository), tx, scope, [id]);
      written.give();
      await mayCommit.given;
      return [];
    });
    await written.given;
    const sending = send();
    await vi.waitFor(async () => {
      const waiting = await ctx.db.execute(sql`
        select 1 from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock' and (query like '%reading_sessions%' or query like '%pg_advisory%')`);
      expect(waiting.rows.length).toBeGreaterThan(0);
    });
    mayCommit.give();
    await changing;
    await sending;
  }

  async function locate(path: string): Promise<Book> {
    const { bookId, bookFileId } = await locateBookByAbsolutePath(ctx, path);
    const [file] = await ctx.db.select({ hash: schema.bookFiles.fileHash }).from(schema.bookFiles).where(eq(schema.bookFiles.id, bookFileId));
    return { bookId, fileId: bookFileId, hash: file!.hash!, path };
  }

  beforeAll(async () => {
    ctx = await createReaderStateIsolationE2EContext();
    library = await createLibraryWithFolder(ctx, { name: `session-edits-${RUN}`, mode: 'book_per_folder' });
    const epub = (name: string) =>
      createEpubFixture(library.folderPath, join(name, `${name}.epub`), { title: `Session Edits ${name}`, uid: `urn:uuid:${randomUUID()}` });
    const paths = await Promise.all(Array.from({ length: BOOK_COUNT }, (_, index) => epub(`edits-${index + 1}`)));
    const twoFormatsPath = await epub('two-formats');
    await createPdfFixture(library.folderPath, join('two-formats', 'two-formats.pdf'), 'Session Edits two-formats');
    await triggerAndWaitForLibraryScan(ctx, library.libraryId);
    shelf = await Promise.all(paths.map(locate));
    twoFormats = await locate(twoFormatsPath);

    const [admin] = await ctx.db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.isSuperuser, true)).limit(1);
    owner = { id: admin!.id, token: ctx.adminToken, zone: 'UTC' };
    readers.push(owner);

    await expectStatus(
      request(owner, 'POST', 'koreader/credentials', { username: KOREADER_AUTH['x-auth-user'], password: KOREADER_AUTH['x-auth-key'] }),
      201,
    );
    const collection = await expectStatus(request(owner, 'POST', 'collections', { name: `Edits ${RUN}`, icon: 'book', syncToKobo: true }), 201);
    const { id: collectionId } = collection.json<{ id: number }>();
    const added = await request(owner, 'POST', `collections/${collectionId}/books`, { bookIds: shelf.map((book) => book.bookId) });
    expect([200, 201]).toContain(added.statusCode);
    kobo = (await request(owner, 'POST', 'kobo/devices', { name: `Kobo ${RUN}` })).json();
    let syncToken: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const synced = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/kobo/${kobo.token}/v1/library/sync`,
        headers: syncToken ? { 'x-kobo-synctoken': syncToken } : undefined,
      });
      expect(synced.statusCode).toBe(200);
      if (synced.headers['x-kobo-sync'] !== 'continue') break;
      syncToken = synced.headers['x-kobo-synctoken'] as string;
    }
    const rows = await ctx.db
      .select({ bookId: schema.koboBookEntitlements.bookId, entitlementId: schema.koboBookEntitlements.entitlementId })
      .from(schema.koboBookEntitlements)
      .where(eq(schema.koboBookEntitlements.userId, owner.id));
    for (const row of rows) entitlements.set(row.bookId, row.entitlementId);
    expect(entitlements.size).toBe(BOOK_COUNT);
  }, 180_000);

  afterEach(async () => {
    for (const reader of readers) await expectDailyStatsToMatchSessions(reader);
    readers.splice(1);
  });

  afterAll(async () => {
    if (ctx) await closeReaderStateIsolationE2EContext(ctx);
  });

  describe('sent by an app', () => {
    const session = (extra: Partial<Upload> = {}): Upload => ({
      id: `app-${randomUUID()}`,
      from: '2026-03-02T10:00:00Z',
      to: '2026-03-02T10:30:00Z',
      gain: 5,
      end: 25,
      ...extra,
    });
    const longer = (item: Upload): Upload => ({ ...item, to: '2026-03-02T12:00:00Z', gain: 20, end: 40 });

    it.each([
      ['web', {}],
      ['iOS', { source: 'ios' as const }],
      ['watchOS listening', { source: 'watchos' as const, listen: true }],
    ])('keeps a changed %s session when it is sent again, longer too', async (_label, extra) => {
      const [reader, book, sent] = [await newReader(), nextBook(), session(extra)];
      await upload(reader, book, sent);
      const { id } = await sessionNamed(reader, book, sent.id);

      const answer = await change(reader, book, id, { startedAt: '2026-02-27T21:00:00Z', durationSeconds: 1200, endProgress: 22 });
      expect(answer).toMatchObject({
        id,
        startedAt: '2026-02-27T21:00:00.000Z',
        endedAt: '2026-02-27T21:20:00.000Z',
        durationSeconds: 1200,
        endProgress: 22,
      });

      const changed = await sessionsOf(reader, book);
      expect(changed).toEqual([
        expect.objectContaining({
          id,
          from: '2026-02-27T21:00:00.000Z',
          to: '2026-02-27T21:20:00.000Z',
          seconds: 1200,
          gain: 2,
          end: 22,
          edited: true,
          original: { from: iso(sent.from), to: iso(sent.to), seconds: 1800 },
        }),
      ]);
      await upload(reader, book, sent, longer(sent));
      expect(await sessionsOf(reader, book)).toEqual(changed);
      expect(await dailySeconds(reader)).toEqual({ '2026-02-27': 1200 });
    });

    it('writes the original down once', async () => {
      const [reader, book, sent] = [await newReader(), nextBook(), session()];
      await upload(reader, book, sent);
      const { id } = await sessionNamed(reader, book, sent.id);
      const original = { from: iso(sent.from), to: iso(sent.to), seconds: 1800 };

      await change(reader, book, id, { durationSeconds: 600 });
      expect(await sessionNamed(reader, book, sent.id)).toMatchObject({ seconds: 600, original });
      await move(reader, book, [id], '2026-03-05T08:00:00Z');
      await change(reader, book, id, { durationSeconds: 900 });
      expect(await sessionNamed(reader, book, sent.id)).toMatchObject({ from: '2026-03-05T08:00:00.000Z', seconds: 900, original });

      await remove(reader, book, [id]);
      expect(await deletionsOf(reader, book)).toEqual([{ sessionId: sent.id, source: 'web', ...original }]);
    });

    it('marks nothing when a change changes nothing', async () => {
      const [reader, book, sent] = [await newReader(), nextBook(), session()];
      await upload(reader, book, sent);
      const before = await sessionsOf(reader, book);

      await change(reader, book, before[0]!.id, {});
      await change(reader, book, before[0]!.id, { startedAt: sent.from, durationSeconds: 1800, endProgress: 25 });
      await move(reader, book, [before[0]!.id], sent.from);
      expect(await sessionsOf(reader, book)).toEqual(before);

      await upload(reader, book, longer(sent));
      expect(await sessionNamed(reader, book, sent.id)).toMatchObject({ seconds: 7200, edited: false });
    });

    it('keeps a moved sitting where it was put, pauses included', async () => {
      const [reader, book, first] = [await newReader(), nextBook(), session()];
      const second = session({ from: '2026-03-02T10:35:00Z', to: '2026-03-02T11:05:00Z', seconds: 1500, gain: 4, end: 29 });
      await upload(reader, book, first, second);
      const ids = (await sessionsOf(reader, book)).map((row) => row.id);

      await move(reader, book, ids, '2026-03-01T22:00:00Z');
      const moved = await sessionsOf(reader, book);
      expect(moved.map(({ from, to, seconds, gain, end }) => ({ from, to, seconds, gain, end }))).toEqual([
        { from: '2026-03-01T22:00:00.000Z', to: '2026-03-01T22:30:00.000Z', seconds: 1800, gain: 5, end: 25 },
        { from: '2026-03-01T22:35:00.000Z', to: '2026-03-01T23:05:00.000Z', seconds: 1500, gain: 4, end: 29 },
      ]);

      await upload(reader, book, first, second, longer(first));
      expect(await sessionsOf(reader, book)).toEqual(moved);
    });

    it('keeps a session moved in the statistics timeline, by the route that was there before', async () => {
      const [reader, book, sent] = [await newReader(), nextBook(), session()];
      await upload(reader, book, sent);
      const { id } = await sessionNamed(reader, book, sent.id);
      const moved = { startedAt: '2026-03-01T09:00:00.000Z', endedAt: '2026-03-01T09:30:00.000Z' };
      await expectStatus(request(reader, 'PATCH', `user-statistics/session-timeline/${id}`, moved), 200);

      await upload(reader, book, sent, longer(sent));
      expect(await sessionNamed(reader, book, sent.id)).toMatchObject({
        from: moved.startedAt,
        to: moved.endedAt,
        seconds: 1800,
        edited: true,
        original: { from: iso(sent.from), to: iso(sent.to), seconds: 1800 },
      });
    });

    it('does not save a deleted session again, and still saves another over the same time', async () => {
      const [reader, book, first, second] = [await newReader(), nextBook(), session(), session()];
      await upload(reader, book, first);
      await expectStatus(request(reader, 'DELETE', `books/${book.bookId}/sessions/${(await sessionsOf(reader, book))[0]!.id}`), 204);

      await upload(reader, book, first, longer(first));
      expect(await sessionsOf(reader, book)).toEqual([]);
      expect(await dailySeconds(reader)).toEqual({});

      await upload(reader, book, second);
      expect((await sessionsOf(reader, book)).map((row) => row.sessionId)).toEqual([second.id]);
    });

    it('lets another reader keep a session under an id this one deleted', async () => {
      const [reader, other, book, sent] = [await newReader(), await newReader(), nextBook(), session()];
      await upload(reader, book, sent);
      await remove(reader, book, [(await sessionsOf(reader, book))[0]!.id]);

      await upload(other, book, sent);
      expect(await sessionsOf(other, book)).toHaveLength(1);
    });

    describe('while the change is still being written', () => {
      const uploadDuring = (reader: Reader, book: Book, sent: Upload, write: Parameters<typeof sendDuring>[3]) =>
        sendDuring(reader, book, sent.id, write, () => upload(reader, book, longer(sent)));

      it('does not bring a session back that is being deleted', async () => {
        const [reader, book, sent] = [await newReader(), nextBook(), session()];
        await upload(reader, book, sent);
        await uploadDuring(reader, book, sent, (repo, tx, scope, ids) => repo.deleteSessions(tx, scope, ids));

        expect(await sessionsOf(reader, book)).toEqual([]);
        expect(await deletionsOf(reader, book)).toHaveLength(1);
      });

      it('does not replace a session that is being changed', async () => {
        const [reader, book, sent] = [await newReader(), nextBook(), session()];
        await upload(reader, book, sent);
        await uploadDuring(reader, book, sent, (repo, tx, scope, ids) => repo.changeSession(tx, scope, ids[0]!, { durationSeconds: 300 }));

        expect(await sessionNamed(reader, book, sent.id)).toMatchObject({ seconds: 300, edited: true });
      });
    });
  });

  describe('sent by a Kobo', () => {
    const event = (from: string, minutes: number) => ({ id: `kobo-${randomUUID()}`, from, minutes });

    it('leaves changed, moved and deleted sessions alone when their events come again', async () => {
      const book = nextBook();
      const [kept, moved, deleted] = [event('2026-03-02T20:00:00Z', 20), event('2026-03-03T20:00:00Z', 20), event('2026-03-04T20:00:00Z', 20)];
      await sendMeasured(book, kept, moved, deleted);

      await change(owner, book, (await sessionNamed(owner, book, kept.id)).id, { durationSeconds: 600, endProgress: 12 });
      await move(owner, book, [(await sessionNamed(owner, book, moved.id)).id], '2026-02-10T20:00:00Z');
      await remove(owner, book, [(await sessionNamed(owner, book, deleted.id)).id]);
      const changed = await sessionsOf(owner, book);
      expect(changed.map(({ from, seconds }) => [from, seconds])).toEqual([
        ['2026-02-10T20:00:00.000Z', 1200],
        ['2026-03-02T20:00:00.000Z', 600],
      ]);

      await sendMeasured(book, kept, moved, deleted);
      await sendMeasured(book, { ...kept, minutes: 90 }, { ...deleted, minutes: 90 });
      expect(await sessionsOf(owner, book)).toEqual(changed);
    });

    it.each([
      ['shortened', (book: Book, id: number) => change(owner, book, id, { durationSeconds: 60 })],
      ['moved out of the interval', (book: Book, id: number) => move(owner, book, [id], '2026-01-05T20:00:00Z')],
      ['deleted', (book: Book, id: number) => remove(owner, book, [id])],
    ])('counts a %s session as it was measured when the counter comes in', async (_label, act) => {
      const [book, session] = [nextBook(), event('2026-04-02T20:00:00Z', 20)];
      await pushCounter(book, 0, '2026-04-01T07:00:00.000Z');
      await sendMeasured(book, session);
      await act(book, (await sessionNamed(owner, book, session.id)).id);
      const others = (await sessionsOf(owner, book)).map((row) => row.sessionId);

      await pushCounter(book, 50, '2026-04-03T07:00:00.000Z');
      const estimate = (await sessionsOf(owner, book)).filter((row) => !others.includes(row.sessionId));
      expect(estimate.map((row) => row.seconds)).toEqual([1800]);

      const settled = await sessionsOf(owner, book);
      await pushCounter(book, 50, '2026-04-03T07:00:00.000Z');
      await sendMeasured(book, session);
      expect(await sessionsOf(owner, book)).toEqual(settled);

      await pushCounter(book, 60, '2026-04-04T07:00:00.000Z');
      const after = (await sessionsOf(owner, book)).filter((row) => !settled.some(({ sessionId }) => sessionId === row.sessionId));
      expect(after.map((row) => row.seconds)).toEqual([600]);

      await sendMeasured(book, event('2026-04-02T21:00:00Z', 15));
      expect((await sessionNamed(owner, book, estimate[0]!.sessionId)).seconds).toBe(900);
    });

    it('gives no time back to an estimate when a session it was reduced by is deleted', async () => {
      const [book, session] = [nextBook(), event('2026-04-22T20:00:00Z', 20)];
      await pushCounter(book, 0, '2026-04-21T07:00:00.000Z');
      await pushCounter(book, 50, '2026-04-23T07:00:00.000Z');
      await sendMeasured(book, session);
      await remove(owner, book, [(await sessionNamed(owner, book, session.id)).id]);

      await sendMeasured(book, session);
      await pushCounter(book, 50, '2026-04-23T07:00:00.000Z');
      expect((await spans(owner, book)).map(([, seconds]) => seconds)).toEqual([1800]);
    });

    it('derives no estimate for time that was deleted in full', async () => {
      const [book, session] = [nextBook(), event('2026-04-12T20:00:00Z', 30)];
      await pushCounter(book, 0, '2026-04-11T07:00:00.000Z');
      await sendMeasured(book, session);
      await remove(owner, book, [(await sessionNamed(owner, book, session.id)).id]);

      await pushCounter(book, 30, '2026-04-13T07:00:00.000Z');
      expect(await sessionsOf(owner, book)).toEqual([]);
    });

    it('never touches a changed estimate again', async () => {
      const [book, late] = [nextBook(), event('2026-05-02T20:00:00Z', 15)];
      await pushCounter(book, 0, '2026-05-01T07:00:00.000Z');
      await pushCounter(book, 40, '2026-05-03T07:00:00.000Z');
      const [estimate] = await sessionsOf(owner, book);
      expect(estimate).toMatchObject({ seconds: 2400 });
      await change(owner, book, estimate!.id, { startedAt: '2026-05-02T19:00:00Z', durationSeconds: 3000 });
      const changed = await sessionNamed(owner, book, estimate!.sessionId);

      await pushCounter(book, 40, '2026-05-03T07:00:00.000Z');
      await sendMeasured(book, late);
      expect(await sessionNamed(owner, book, estimate!.sessionId)).toEqual(changed);
      expect(await spans(owner, book)).toEqual([
        ['2026-05-02T19:00:00.000Z', 3000],
        ['2026-05-02T20:00:00.000Z', 900],
      ]);

      await pushCounter(book, 50, '2026-05-04T07:00:00.000Z');
      expect((await spans(owner, book)).slice(2)).toEqual([['2026-05-04T06:50:00.000Z', 600]]);
    });

    it('waits with the counter for a change that is being written', async () => {
      const [book, session] = [nextBook(), event('2026-05-22T20:00:00Z', 20)];
      await pushCounter(book, 0, '2026-05-21T07:00:00.000Z');
      await sendMeasured(book, session);
      await sendDuring(
        owner,
        book,
        session.id,
        (repo, tx, scope, ids) => repo.deleteSessions(tx, scope, ids),
        () => pushCounter(book, 50, '2026-05-23T07:00:00.000Z'),
      );
      expect((await spans(owner, book)).map(([, seconds]) => seconds)).toEqual([1800]);
    });

    it('does not derive a deleted estimate again', async () => {
      const [book, late] = [nextBook(), event('2026-05-12T20:00:00Z', 15)];
      await pushCounter(book, 0, '2026-05-11T07:00:00.000Z');
      await pushCounter(book, 40, '2026-05-13T07:00:00.000Z');
      await remove(owner, book, [(await sessionsOf(owner, book))[0]!.id]);

      await pushCounter(book, 40, '2026-05-13T07:00:00.000Z');
      expect(await sessionsOf(owner, book)).toEqual([]);

      await sendMeasured(book, late);
      await pushCounter(book, 50, '2026-05-14T07:00:00.000Z');
      expect(await spans(owner, book)).toEqual([
        ['2026-05-12T20:00:00.000Z', 900],
        ['2026-05-14T06:50:00.000Z', 600],
      ]);
    });
  });

  describe('derived from KOReader pages', () => {
    const evening = '2026-06-02T20:00:00Z';
    const morning = '2026-06-03T07:00:00Z';

    it.each([
      ['a changed', (book: Book, id: number) => change(owner, book, id, { startedAt: '2026-05-30T09:00:00Z', durationSeconds: 300, endProgress: 9 })],
      ['a moved', (book: Book, id: number) => move(owner, book, [id], '2026-05-30T09:00:00Z')],
      ['a deleted', (book: Book, id: number) => remove(owner, book, [id])],
    ])('leaves out the pages of %s sitting, whatever is sent again', async (_label, act) => {
      const book = nextBook();
      const [sitting, untouched] = [pages(evening, 20, 1), pages(morning, 10, 60)];
      await sendPages(book, sitting, untouched);
      expect(await spans(owner, book)).toEqual([
        [iso(evening), 1100],
        [iso(morning), 550],
      ]);
      await act(book, (await sessionStarting(owner, book, evening)).id);
      const settled = await sessionsOf(owner, book);

      await sendPages(book, sitting, untouched);
      await sendPages(
        book,
        sitting.map((page) => ({ ...page, page: page.page + 200 })),
      );
      await forgetPages(book);
      await sendPages(book, sitting, untouched);
      expect(await sessionsOf(owner, book)).toEqual(settled);

      // Read on within the session gap: only what came after the sitting makes a session.
      const readOn = minutesAfter(evening, 25);
      await sendPages(book, pages(readOn, 5, 21));
      const after = await sessionsOf(owner, book);
      expect(after.filter((row) => row.from !== iso(readOn))).toEqual(settled);
      expect(after.find((row) => row.from === iso(readOn))).toMatchObject({ seconds: 275, edited: false });
    });

    it('counts a page that starts on the second a changed sitting ended', async () => {
      const book = nextBook();
      const sitting = pages(evening, 10, 1);
      await sendPages(book, sitting);
      const { id, to } = await sessionStarting(owner, book, evening);
      await change(owner, book, id, { durationSeconds: 120 });

      await sendPages(book, pages(to, 5, 11));
      expect(await spans(owner, book)).toEqual([
        [iso(evening), 120],
        [to, 275],
      ]);
    });

    it('waits with the pages for a change that is being written', async () => {
      const book = nextBook();
      const sitting = pages(evening, 20, 1);
      await sendPages(book, sitting);
      const { sessionId } = await sessionStarting(owner, book, evening);
      const readOn = minutesAfter(evening, 25);
      await sendDuring(
        owner,
        book,
        sessionId,
        (repo, tx, scope, ids) => repo.moveSessions(tx, scope, ids, new Date(morning)),
        () => sendPages(book, sitting, pages(readOn, 5, 21)),
      );
      expect(await spans(owner, book)).toEqual([
        [readOn, 275],
        [iso(morning), 1100],
      ]);
    });

    it('still knows the device of a changed session', async () => {
      const book = nextBook();
      await sendPages(book, pages(evening, 10, 1));
      const answer = await change(owner, book, (await sessionsOf(owner, book))[0]!.id, { startedAt: '2026-05-30T09:00:00Z' });
      expect(answer).toMatchObject({ source: 'koreader', device: { deviceId: KOREADER_DEVICE } });
    });

    it('leaves out a changed session stored under the short device key of older versions', async () => {
      const book = nextBook();
      const sessionId = `kor:${KOREADER_DEVICE.slice(0, 8)}:${book.fileId}:${epoch(evening)}`;
      const [startedAt, endedAt] = [new Date(evening), new Date(minutesAfter(evening, 10))];
      const [row] = await ctx.db
        .insert(schema.readingSessions)
        .values({
          userId: owner.id,
          bookId: book.bookId,
          bookFileId: book.fileId,
          sessionId,
          source: 'koreader',
          startedAt,
          endedAt,
          durationSeconds: 600,
        })
        .returning({ id: schema.readingSessions.id });
      await move(owner, book, [row!.id], '2026-05-30T09:00:00Z');
      const settled = await sessionsOf(owner, book);

      await sendPages(book, pages(evening, 10, 1));
      expect(await sessionsOf(owner, book)).toEqual(settled);
    });

    it('writes no tombstone, and still honours one written before', async () => {
      const book = nextBook();
      await sendPages(book, pages(evening, 10, 1));
      const [derived] = await sessionsOf(owner, book);
      await remove(owner, book, [derived!.id]);
      expect(await deletionsOf(owner, book)).toEqual([
        { sessionId: derived!.sessionId, source: 'koreader', from: derived!.from, to: derived!.to, seconds: 550 },
      ]);
      const tombstones = () =>
        ctx.db.select().from(schema.koreaderSessionTombstones).where(eq(schema.koreaderSessionTombstones.bookFileId, book.fileId));
      expect(await tombstones()).toEqual([]);

      await ctx.db.insert(schema.koreaderSessionTombstones).values({
        userId: owner.id,
        bookFileId: book.fileId,
        deviceKey: koreaderSessionDeviceKey(KOREADER_DEVICE),
        startTime: epoch(morning),
        endTime: epoch(morning) + 600,
      });
      await sendPages(book, pages(morning, 10, 20), pages('2026-06-04T07:00:00Z', 10, 30));
      expect(await spans(owner, book)).toEqual([['2026-06-04T07:00:00.000Z', 550]]);
    });

    it('keeps changes and deletions when the file goes and comes back as another one', async () => {
      const book = twoFormats;
      await ctx.db
        .insert(schema.koreaderDeviceSweeps)
        .values({ userId: owner.id, deviceId: KOREADER_DEVICE, deviceModel: 'E2E', lastSweepAt: new Date() });
      const lunch = '2026-06-05T12:00:00Z';
      const history = [pages(evening, 20, 1), pages(morning, 10, 60), pages(lunch, 10, 90)];
      await sendPages(book, ...history);
      await change(owner, book, (await sessionStarting(owner, book, evening)).id, { startedAt: '2026-05-30T09:00:00Z' });
      await remove(owner, book, [(await sessionStarting(owner, book, morning)).id]);

      await rm(book.path);
      await triggerAndWaitForLibraryScan(ctx, library.libraryId);
      expect(await ctx.db.select().from(schema.bookFiles).where(eq(schema.bookFiles.id, book.fileId))).toEqual([]);
      const [kept, ...rest] = await sessionsOf(owner, book);
      expect(rest).toEqual([]);
      expect(kept).toMatchObject({ from: '2026-05-30T09:00:00.000Z', fileId: null, original: { from: iso(evening), seconds: 1100 } });
      expect(await deletionsOf(owner, book)).toHaveLength(1);
      const listed = (await request(owner, 'GET', `books/${book.bookId}/sessions`)).json<{ items: BookReadingSession[] }>();
      expect(listed.items).toEqual([
        expect.objectContaining({ id: kept!.id, format: 'epub', device: expect.objectContaining({ deviceId: KOREADER_DEVICE }) }),
      ]);

      await createEpubFixture(library.folderPath, join('two-formats', 'two-formats.epub'), {
        title: 'Session Edits two-formats',
        uid: `urn:uuid:${randomUUID()}`,
      });
      await triggerAndWaitForLibraryScan(ctx, library.libraryId);
      const returned = await locate(book.path);
      expect(returned.bookId).toBe(book.bookId);
      expect(returned.fileId).not.toBe(book.fileId);

      await sendPages(returned, ...history);
      const after = await sessionsOf(owner, returned);
      expect(after.map(({ from, seconds, fileId }) => [from, seconds, fileId])).toEqual([
        ['2026-05-30T09:00:00.000Z', 1100, null],
        [iso(lunch), 550, returned.fileId],
      ]);
    });

    it('keeps changes and deletions when the file moves to another book', async () => {
      const [book, other] = [nextBook(), nextBook()];
      await sendPages(book, pages(evening, 20, 1), pages(morning, 10, 60));
      await remove(owner, book, [(await sessionStarting(owner, book, evening)).id]);
      await move(owner, book, [(await sessionStarting(owner, book, morning)).id], '2026-05-20T09:00:00Z');
      const settled = await sessionsOf(owner, book);

      await rename(book.path, join(dirname(other.path), 'moved-in.epub'));
      await triggerAndWaitForLibraryScan(ctx, library.libraryId);
      expect(await locate(join(dirname(other.path), 'moved-in.epub'))).toMatchObject({ bookId: other.bookId, fileId: book.fileId });

      const readOn = [minutesAfter(evening, 25), minutesAfter(morning, 15)] as const;
      await sendPages(book, pages(readOn[0], 5, 21), pages(readOn[1], 5, 71));
      expect(await sessionsOf(owner, book)).toEqual(settled);
      expect(await spans(owner, other)).toEqual(readOn.map((from) => [from, 275]));
    });

    it('counts what was read where a changed session was put', async () => {
      const book = nextBook();
      await sendPages(book, pages(evening, 20, 1));
      await move(owner, book, [(await sessionStarting(owner, book, evening)).id], morning);
      await sendPages(book, pages(minutesAfter(morning, 5), 10, 60));
      expect(await spans(owner, book)).toEqual([
        [iso(morning), 1100],
        [minutesAfter(morning, 5), 550],
      ]);
    });
  });

  describe('brought by an import', () => {
    const prefix = `import-${RUN}:`;
    const item = (book: Book, name: string, from: string, minutes: number): typeof schema.readingSessions.$inferInsert => ({
      userId: owner.id,
      bookId: book.bookId,
      bookFileId: book.fileId,
      sessionId: `${prefix}${name}`,
      source: 'web',
      startedAt: new Date(from),
      endedAt: new Date(minutesAfter(from, minutes)),
      durationSeconds: minutes * 60,
      progressDelta: 3,
      endProgress: 30,
    });

    it('neither overwrites, removes nor restores what its reader decided', async () => {
      const book = nextBook();
      const items = [
        item(book, 'changed', '2026-07-01T10:00:00Z', 30),
        item(book, 'moved', '2026-07-02T10:00:00Z', 30),
        item(book, 'deleted', '2026-07-03T10:00:00Z', 30),
        item(book, 'untouched', '2026-07-04T10:00:00Z', 30),
      ];
      const run = (imported: typeof items) =>
        ctx.app
          .get(MigrationImportRepository)
          .syncImportedReadingSessions({ items: imported, userIds: [owner.id], bookIds: [book.bookId], sessionIdPrefix: prefix });
      await run(items);
      expect(await sessionsOf(owner, book)).toHaveLength(4);

      const idOf = async (name: string) => (await sessionNamed(owner, book, `${prefix}${name}`)).id;
      await change(owner, book, await idOf('changed'), { durationSeconds: 600, endProgress: 28 });
      await move(owner, book, [await idOf('moved')], '2026-06-20T10:00:00Z');
      await remove(owner, book, [await idOf('deleted')]);
      const settled = await sessionsOf(owner, book);
      expect(settled).toHaveLength(3);

      await run(items);
      expect(await sessionsOf(owner, book)).toEqual(settled);

      await run(items.map((imported) => ({ ...imported, endedAt: new Date(imported.endedAt.getTime() + 600_000), durationSeconds: 2400 })));
      const updated = await sessionsOf(owner, book);
      expect(updated.map(({ sessionId, seconds }) => [sessionId.slice(prefix.length), seconds])).toEqual([
        ['moved', 1800],
        ['changed', 600],
        ['untouched', 2400],
      ]);
      expect(updated.slice(0, 2)).toEqual(settled.slice(0, 2));

      await run([]);
      expect(await sessionsOf(owner, book)).toEqual(settled.slice(0, 2));
    });

    it('nor what its reader decides while the import runs', async () => {
      const book = nextBook();
      const items = [item(book, 'late-1', '2026-08-01T10:00:00Z', 30), item(book, 'late-2', '2026-08-02T10:00:00Z', 30)];
      const imports = ctx.app.get(MigrationImportRepository) as unknown as {
        syncImportedReadingSessions: MigrationImportRepository['syncImportedReadingSessions'];
        fetchTimeZonesByUserIds: (userIds: number[]) => Promise<Map<number, string>>;
      };
      const run = (imported: typeof items) =>
        imports.syncImportedReadingSessions({ items: imported, userIds: [owner.id], bookIds: [book.bookId], sessionIdPrefix: `${prefix}late` });
      await run(items);
      const [first, second] = await sessionsOf(owner, book);

      // By then the import has looked up what was changed and deleted, and has written nothing.
      const zones = imports.fetchTimeZonesByUserIds.bind(imports);
      const during = (decide: () => Promise<unknown>) =>
        vi.spyOn(imports, 'fetchTimeZonesByUserIds').mockImplementationOnce(async (userIds) => {
          await decide();
          return zones(userIds);
        });
      during(() => remove(owner, book, [first!.id]));
      await run(items);
      expect((await sessionsOf(owner, book)).map((row) => row.id)).toEqual([second!.id]);

      during(() => change(owner, book, second!.id, { durationSeconds: 600 }));
      await run([]);
      expect((await sessionsOf(owner, book)).map((row) => [row.id, row.seconds])).toEqual([[second!.id, 600]]);
    });
  });

  it('keeps no record of a deleted session that was entered by hand', async () => {
    const [reader, book] = [await newReader(), nextBook()];
    const added = await addByHand(reader, book, '2026-03-02T10:00:00Z', 30, 20);
    await remove(reader, book, [added.id]);
    expect(await sessionsOf(reader, book)).toEqual([]);
    expect(await deletionsOf(reader, book)).toEqual([]);
  });

  it('starts over after a reset of the reading state, for that reader and book only', async () => {
    const [reader, book, otherBook] = [await newReader(), nextBook(), nextBook()];
    const sent = (id: string): Upload => ({ id: `${id}-${RUN}`, from: '2026-03-02T10:00:00Z', to: '2026-03-02T10:30:00Z' });
    const both = [sent('reset-changed'), sent('reset-deleted')];
    for (const [who, where] of [
      [reader, book],
      [owner, book],
      [owner, otherBook],
    ] as const) {
      const own = both.map((item) => ({ ...item, id: `${item.id}-${where.bookId}` }));
      await upload(who, where, ...own);
      await change(who, where, (await sessionNamed(who, where, own[0]!.id)).id, { durationSeconds: 600 });
      await remove(who, where, [(await sessionNamed(who, where, own[1]!.id)).id]);
      await ctx.db
        .insert(schema.koreaderSessionTombstones)
        .values({ userId: who.id, bookFileId: where.fileId, deviceKey: koreaderSessionDeviceKey(KOREADER_DEVICE), startTime: 100, endTime: 200 });
    }
    const sitting = pages('2026-06-02T20:00:00Z', 10, 1);
    await sendPages(book, sitting);
    await remove(owner, book, [(await sessionStarting(owner, book, '2026-06-02T20:00:00Z')).id]);
    const keptReader = await sessionsOf(reader, book);
    const keptBook = await sessionsOf(owner, otherBook);

    const reset = await request(owner, 'POST', `books/${book.bookId}/reset-reading-state`);
    expect([200, 201, 204]).toContain(reset.statusCode);

    const tombstones = async (who: Reader, where: Book) =>
      (
        await ctx.db
          .select()
          .from(schema.koreaderSessionTombstones)
          .where(and(eq(schema.koreaderSessionTombstones.userId, who.id), eq(schema.koreaderSessionTombstones.bookFileId, where.fileId)))
      ).length;
    expect([await sessionsOf(owner, book), await deletionsOf(owner, book), await tombstones(owner, book)]).toEqual([[], [], 0]);
    expect(await sessionsOf(reader, book)).toEqual(keptReader);
    expect(await sessionsOf(owner, otherBook)).toEqual(keptBook);
    expect([await deletionsOf(reader, book), await deletionsOf(owner, otherBook)].map((rows) => rows.length)).toEqual([1, 1]);
    expect([await tombstones(reader, book), await tombstones(owner, otherBook)]).toEqual([1, 1]);

    await upload(owner, book, { ...both[1]!, id: `${both[1]!.id}-${book.bookId}` });
    await sendPages(book, sitting);
    expect(await spans(owner, book)).toEqual([
      ['2026-03-02T10:00:00.000Z', 1800],
      ['2026-06-02T20:00:00.000Z', 550],
    ]);
  });

  it('keeps changes and deletions through a book merge', async () => {
    const [kept, source] = [nextBook(), nextBook()];
    const [changed, deleted]: Upload[] = [
      { id: `merge-changed-${RUN}`, from: '2026-03-02T10:00:00Z', to: '2026-03-02T10:30:00Z' },
      { id: `merge-deleted-${RUN}`, from: '2026-03-03T10:00:00Z', to: '2026-03-03T10:30:00Z' },
    ];
    const history = [pages('2026-06-02T20:00:00Z', 20, 1), pages('2026-06-03T07:00:00Z', 10, 60)];
    await upload(owner, source, changed!, deleted!);
    await sendPages(source, ...history);
    await change(owner, source, (await sessionNamed(owner, source, changed!.id)).id, { durationSeconds: 600 });
    await change(owner, source, (await sessionStarting(owner, source, '2026-06-02T20:00:00Z')).id, { startedAt: '2026-05-30T09:00:00Z' });
    await remove(owner, source, [
      (await sessionNamed(owner, source, deleted!.id)).id,
      (await sessionStarting(owner, source, '2026-06-03T07:00:00Z')).id,
    ]);
    const settled = await spans(owner, source);
    const finished = { endedOn: '2026-02-20', outcome: 'completed' as const };
    await addRead(owner, kept, { ...finished, startedOn: '2026-02-01' });
    const survivor = await addRead(owner, source, { ...finished, startedOn: '2026-02-10', startInferred: true });

    const body = { targetBookId: kept.bookId, sourceBookIds: [source.bookId] };
    const preview = (await expectStatus(request(owner, 'POST', 'books/merge/preview', body), 200)).json<{ previewToken: string }>();
    const started = await expectStatus(request(owner, 'POST', 'books/merge', { ...body, previewToken: preview.previewToken }), 202);
    const { jobId } = started.json<{ jobId: number }>();
    await vi.waitFor(async () => expect((await request(owner, 'GET', `books/merge/jobs/${jobId}`)).json<{ status: string }>().status).toBe('done'), {
      timeout: 60_000,
      interval: 100,
    });

    expect(await spans(owner, kept)).toEqual(settled);
    expect((await deletionsOf(owner, kept)).map((row) => row.sessionId)).toEqual([deleted!.id, expect.stringMatching(/^kor:/)]);
    expect((await readsOf(owner, kept)).find((read) => read.id === survivor)).toMatchObject({ startedOn: '2026-02-01', inferred: false });

    await upload(owner, kept, changed!, deleted!, { ...changed!, to: '2026-03-02T12:00:00Z' });
    await forgetPages(source);
    await sendPages(source, ...history);
    expect(await spans(owner, kept)).toEqual(settled);
  });

  describe('and the reads they belong to', () => {
    const on = (day: string, id = `read-${randomUUID()}`): Upload => ({ id, from: `2026-${day}T10:00:00Z`, to: `2026-${day}T10:30:00Z` });
    const readOf = async (reader: Reader, book: Book, sessionId: string) => (await sessionNamed(reader, book, sessionId)).readId;

    /** Two finished reads, January and March, with a session in each. */
    async function twoReads(second: Read = {}) {
      const [reader, book, january, march] = [await newReader(), nextBook(), on('01-10'), on('03-10')];
      await upload(reader, book, january, march);
      const firstId = await addRead(reader, book, { startedOn: '2026-01-05', endedOn: '2026-01-20', outcome: 'completed' });
      const secondId = await addRead(reader, book, { startedOn: '2026-03-05', endedOn: '2026-03-20', outcome: 'completed', ...second });
      await linkTo(firstId, reader, book, january.id);
      await linkTo(secondId, reader, book, march.id);
      const moveMarch = async (startedAt: string) => move(reader, book, [(await sessionNamed(reader, book, march.id)).id], startedAt);
      return { reader, book, march, firstId, secondId, moveMarch };
    }

    it('moves a session to the read its new date belongs to', async () => {
      const { reader, book, march, firstId, moveMarch } = await twoReads();
      const reads = await readsOf(reader, book);
      await moveMarch('2026-01-15T10:00:00Z');
      expect(await readOf(reader, book, march.id)).toBe(firstId);
      expect(await readsOf(reader, book)).toEqual(reads);
    });

    it('keeps the read when the day stays', async () => {
      const { reader, book, march, firstId } = await twoReads();
      await linkTo(firstId, reader, book, march.id);
      await change(reader, book, (await sessionNamed(reader, book, march.id)).id, { startedAt: '2026-03-10T20:00:00Z' });
      expect(await readOf(reader, book, march.id)).toBe(firstId);
    });

    it.each([
      ['between two reads', '2026-02-10T10:00:00Z'],
      ['after the read it was in had ended', '2026-03-25T10:00:00Z'],
    ])('leaves a session %s without a read', async (_label, startedAt) => {
      const { reader, book, march, moveMarch } = await twoReads();
      const reads = await readsOf(reader, book);
      await moveMarch(startedAt);
      expect(await readOf(reader, book, march.id)).toBeNull();
      expect(await readsOf(reader, book)).toEqual(reads);
    });

    it('stays with its own read on a day two reads share', async () => {
      const { reader, book, march, secondId, moveMarch } = await twoReads({ startedOn: '2026-01-20' });
      await moveMarch('2026-01-20T10:00:00Z');
      expect(await readOf(reader, book, march.id)).toBe(secondId);
    });

    it('takes an inferred start back with it, and only that', async () => {
      const inferred = await twoReads({ startInferred: true });
      await inferred.moveMarch('2026-02-10T10:00:00Z');
      expect(await readOf(inferred.reader, inferred.book, inferred.march.id)).toBe(inferred.secondId);
      expect((await readsOf(inferred.reader, inferred.book))[1]).toMatchObject({ startedOn: '2026-02-10', inferred: true, endedOn: '2026-03-20' });
    });

    it('leaves a session to no read when an earlier one could claim it too', async () => {
      const { reader, book, march, moveMarch } = await twoReads({ startInferred: true });
      await moveMarch('2026-01-02T10:00:00Z');
      expect(await readOf(reader, book, march.id)).toBeNull();
      expect((await readsOf(reader, book))[1]).toMatchObject({ startedOn: '2026-03-05' });
    });

    it('never moves an inferred start past the day the read ended', async () => {
      const [reader, book, first, last] = [await newReader(), nextBook(), on('03-10'), on('03-20')];
      await upload(reader, book, first, last);
      const readId = await addRead(reader, book, { startedOn: '2026-03-10', startInferred: true, endedOn: '2026-03-20', outcome: 'completed' });
      await linkTo(readId, reader, book, first.id, last.id);
      await remove(reader, book, [(await sessionNamed(reader, book, first.id)).id]);
      expect(await readsOf(reader, book)).toEqual([
        expect.objectContaining({ startedOn: '2026-03-20', endedOn: '2026-03-20', outcome: 'completed' }),
      ]);
      await remove(reader, book, [(await sessionNamed(reader, book, last.id)).id]);
      expect(await readsOf(reader, book)).toEqual([expect.objectContaining({ startedOn: '2026-03-20', endedOn: '2026-03-20', deleted: false })]);
    });

    describe('with an open read', () => {
      async function openRead(read: Read, shownStart = read.startedOn!) {
        const [reader, book, first, second] = [await newReader(), nextBook(), on('03-10'), on('03-12')];
        await upload(reader, book, first, second);
        const readId = await addRead(reader, book, read);
        await linkTo(readId, reader, book, first.id, second.id);
        await setStatus(reader, book, shownStart);
        const start = async () => [
          (await readsOf(reader, book))[0]!.startedOn,
          (await statusOf(reader, book))!.startedAt?.toISOString().slice(0, 10),
        ];
        const idOf = async (item: Upload) => (await sessionNamed(reader, book, item.id)).id;
        return { reader, book, first, second, readId, start, idOf };
      }
      const inferred: Read = { startedOn: '2026-03-10', startInferred: true };

      it('follows its earliest session through moves, additions and deletions, and leaves the rest of the state alone', async () => {
        const { reader, book, first, second, readId, start, idOf } = await openRead(inferred);
        await ctx.db.insert(schema.readingProgress).values({ userId: reader.id, bookFileId: book.fileId, percentage: 42 });
        const progress = () => ctx.db.select().from(schema.readingProgress).where(eq(schema.readingProgress.userId, reader.id));
        const [status, position] = [await statusOf(reader, book), await progress()];

        await move(reader, book, [await idOf(first)], '2026-03-14T10:00:00Z');
        expect(await start()).toEqual(['2026-03-12', '2026-03-12']);
        await move(reader, book, [await idOf(second)], '2026-03-08T10:00:00Z');
        expect(await start()).toEqual(['2026-03-08', '2026-03-08']);
        const added = await addByHand(reader, book, '2026-03-01T10:00:00Z', 30);
        expect(added.attemptId).toBe(readId);
        expect(await start()).toEqual(['2026-03-01', '2026-03-01']);
        await remove(reader, book, [added.id]);
        expect(await start()).toEqual(['2026-03-08', '2026-03-08']);
        await remove(reader, book, [await idOf(second)]);
        expect(await start()).toEqual(['2026-03-14', '2026-03-14']);

        expect(await statusOf(reader, book)).toEqual({ ...status, startedAt: new Date('2026-03-14T00:00:00Z') });
        expect(await progress()).toEqual(position);
        expect(await readsOf(reader, book)).toEqual([
          { id: readId, startedOn: '2026-03-14', inferred: true, endedOn: null, outcome: null, deleted: false },
        ]);
      });

      it('never moves a stated start', async () => {
        const { reader, book, first, second, readId, start, idOf } = await openRead({ startedOn: '2026-03-10' });
        await move(reader, book, [await idOf(second)], '2026-03-05T10:00:00Z');
        expect(await readOf(reader, book, second.id)).toBeNull();
        await remove(reader, book, [await idOf(first)]);
        const added = await addByHand(reader, book, '2026-03-02T10:00:00Z', 30);
        expect(added.attemptId).toBe(readId);
        expect(await start()).toEqual(['2026-03-10', '2026-03-10']);
      });

      it('leaves a start the book shows from elsewhere', async () => {
        const { reader, book, first, start, idOf } = await openRead(inferred, '2026-02-01');
        await remove(reader, book, [await idOf(first)]);
        expect(await start()).toEqual(['2026-03-12', '2026-02-01']);
      });

      it('counts the day in the zone of the reader', async () => {
        const [reader, book] = [await newReader('America/New_York'), nextBook()];
        const sent: Upload = { id: `zone-${randomUUID()}`, from: '2026-03-11T02:00:00Z', to: '2026-03-11T02:30:00Z' };
        await upload(reader, book, sent);
        const readId = await addRead(reader, book, inferred);
        await linkTo(readId, reader, book, sent.id);
        await move(reader, book, [(await sessionNamed(reader, book, sent.id)).id], '2026-03-13T03:00:00Z');
        expect((await readsOf(reader, book))[0]).toMatchObject({ startedOn: '2026-03-12' });
      });
    });

    it('puts an added session in the read of its date, and in none when no read is open', async () => {
      const { reader, book, firstId } = await twoReads();
      expect((await addByHand(reader, book, '2026-01-12T10:00:00Z', 30)).attemptId).toBe(firstId);
      expect((await addByHand(reader, book, '2026-02-12T10:00:00Z', 30)).attemptId).toBeNull();
    });

    it('follows the start a device upload inferred', async () => {
      const [reader, book] = [await newReader(), nextBook()];
      const opening: Upload = { ...on('03-10'), gain: 4, end: 4 };
      await upload(reader, book, opening, { ...on('03-12'), gain: 6, end: 10 });
      const [read, ...none] = await readsOf(reader, book);
      expect(none).toEqual([]);
      expect(read).toMatchObject({ startedOn: '2026-03-10', inferred: true, outcome: null });
      const status = await statusOf(reader, book);
      // The session that opened a read is stored before it and joins it when the read is finished.
      expect((await sessionsOf(reader, book)).map((row) => row.readId)).toEqual([null, read!.id]);

      await move(reader, book, [(await sessionNamed(reader, book, opening.id)).id], '2026-03-07T10:00:00Z');
      expect(await readsOf(reader, book)).toEqual([{ ...read, startedOn: '2026-03-07' }]);
      expect(await statusOf(reader, book)).toEqual({ ...status, startedAt: new Date('2026-03-07T00:00:00Z') });
      expect((await sessionsOf(reader, book)).map((row) => row.readId)).toEqual([read!.id, read!.id]);
    });

    it('leaves the start of the open read alone when a session added joins an earlier one', async () => {
      const [reader, book] = [await newReader(), nextBook()];
      const firstId = await addRead(reader, book, { startedOn: '2026-01-02', endedOn: '2026-01-20', outcome: 'completed' });
      const openId = await addRead(reader, book, { startedOn: '2026-02-01', startInferred: true });
      await setStatus(reader, book, '2026-02-01');
      await upload(reader, book, on('02-03'));
      const [reads, status] = [await readsOf(reader, book), await statusOf(reader, book)];

      expect((await addByHand(reader, book, '2026-01-05T10:00:00Z', 30)).attemptId).toBe(firstId);
      expect(await readsOf(reader, book)).toEqual(reads);
      expect(await statusOf(reader, book)).toEqual(status);

      expect((await addByHand(reader, book, '2026-01-28T10:00:00Z', 30)).attemptId).toBe(openId);
      expect((await readsOf(reader, book))[1]).toMatchObject({ startedOn: '2026-01-28', inferred: true });
    });

    it('goes back to the session that opened the read when another of that day is deleted', async () => {
      const [reader, book] = [await newReader(), nextBook()];
      const opening: Upload = { ...on('03-10'), gain: 4, end: 4 };
      const evening: Upload = { id: `evening-${randomUUID()}`, from: '2026-03-10T20:00:00Z', to: '2026-03-10T20:30:00Z', gain: 2, end: 6 };
      await upload(reader, book, opening, evening, { ...on('03-12'), gain: 4, end: 10 });

      await remove(reader, book, [(await sessionNamed(reader, book, evening.id)).id]);
      expect(await readsOf(reader, book)).toEqual([expect.objectContaining({ startedOn: '2026-03-10', inferred: true })]);
      await remove(reader, book, [(await sessionNamed(reader, book, opening.id)).id]);
      expect(await readsOf(reader, book)).toEqual([expect.objectContaining({ startedOn: '2026-03-12', inferred: true })]);
    });

    it('leaves a read where it began when the session that opened it over midnight is still there', async () => {
      const [reader, book] = [await newReader(), nextBook()];
      const opening: Upload = { id: `opening-${randomUUID()}`, from: '2026-03-10T23:40:00Z', to: '2026-03-11T00:20:00Z', gain: 4, end: 4 };
      const noon: Upload = { ...on('03-11'), gain: 2, end: 6 };
      await upload(reader, book, opening, noon, { ...on('03-13'), gain: 4, end: 10 });
      const [read] = await readsOf(reader, book);
      expect(read).toMatchObject({ startedOn: '2026-03-11', inferred: true });

      await remove(reader, book, [(await sessionNamed(reader, book, noon.id)).id]);
      expect(await readsOf(reader, book)).toEqual([read]);
      await remove(reader, book, [(await sessionNamed(reader, book, opening.id)).id]);
      expect(await readsOf(reader, book)).toEqual([{ ...read, startedOn: '2026-03-13' }]);
    });

    it('treats a start its reader states afterwards as stated, and a stated finish as nothing of the kind', async () => {
      const [reader, book] = [await newReader(), nextBook()];
      await upload(reader, book, { ...on('03-10'), gain: 4, end: 4 }, { ...on('03-12'), gain: 6, end: 10 });
      const [read] = await readsOf(reader, book);
      const patchRead = (body: object) => expectStatus(request(reader, 'PATCH', `books/${book.bookId}/reading-attempts/${read!.id}`, body), 200);

      await patchRead({ endedOn: '2026-03-14', outcome: 'completed' });
      expect((await readsOf(reader, book))[0]).toMatchObject({ startedOn: '2026-03-10', inferred: true, endedOn: '2026-03-14' });
      await patchRead({ startedOn: '2026-03-09' });
      expect((await readsOf(reader, book))[0]).toMatchObject({ startedOn: '2026-03-09', inferred: false });
    });
  });

  describe('and their progress', () => {
    const at = (day: number, end: number, gain: number): Upload => ({
      id: `gain-${randomUUID()}`,
      from: `2026-03-0${day}T10:00:00Z`,
      to: `2026-03-0${day}T10:30:00Z`,
      end,
      gain,
    });
    const gains = async (reader: Reader, book: Book) => (await sessionsOf(reader, book)).map(({ end, gain }) => [end, gain]);

    it('keeps where a device began, and works out the next one only when it was entered by hand', async () => {
      const [reader, book, first] = [await newReader(), nextBook(), at(1, 20, 10)];
      await upload(reader, book, first, at(2, 30, 10));
      await addByHand(reader, book, '2026-03-03T10:00:00Z', 30, 45);
      await upload(reader, book, at(4, 60, 15));
      const [one, two] = await sessionsOf(reader, book);

      await change(reader, book, one!.id, { endProgress: 25 });
      expect(await gains(reader, book)).toEqual([
        [25, 15],
        [30, 10],
        [45, 15],
        [60, 15],
      ]);
      await change(reader, book, two!.id, { endProgress: 40 });
      expect(await gains(reader, book)).toEqual([
        [25, 15],
        [40, 20],
        [45, 5],
        [60, 15],
      ]);
      await change(reader, book, two!.id, { endProgress: null });
      expect(await gains(reader, book)).toEqual([
        [25, 15],
        [null, null],
        [45, 20],
        [60, 15],
      ]);
      await remove(reader, book, [one!.id, two!.id]);
      expect(await gains(reader, book)).toEqual([
        [45, 45],
        [60, 15],
      ]);
    });

    it('works out one entered by hand from the session before it, wherever it goes', async () => {
      const [reader, book] = [await newReader(), nextBook()];
      await upload(reader, book, at(1, 20, 20), at(5, 60, 30));
      const added = await addByHand(reader, book, '2026-03-03T10:00:00Z', 30, 30);
      expect(added.progressDelta).toBe(10);
      expect(await change(reader, book, added.id, { endProgress: 35 })).toMatchObject({ endProgress: 35, progressDelta: 15 });
      expect(await change(reader, book, added.id, { startedAt: '2026-03-06T10:00:00Z', endProgress: 65 })).toMatchObject({ progressDelta: 5 });
    });
  });

  describe('and the days they count on', () => {
    it('splits a sitting across midnight in the zone of its reader, before and after a move of months', async () => {
      const [reader, book] = [await newReader('America/New_York'), nextBook()];
      await upload(
        reader,
        book,
        { id: `night-1-${RUN}`, from: '2026-02-11T04:30:00Z', to: '2026-02-11T05:30:00Z' },
        { id: `night-2-${RUN}`, from: '2026-02-11T05:35:00Z', to: '2026-02-11T05:55:00Z' },
      );
      expect(await dailySeconds(reader)).toEqual({ '2026-02-10': 1800, '2026-02-11': 3000 });
      const ids = (await sessionsOf(reader, book)).map((row) => row.id);

      // Summer time by then: 23:45 in New York is 03:45 UTC.
      await move(reader, book, ids, '2026-06-21T03:45:00Z');
      expect(await dailySeconds(reader)).toEqual({ '2026-06-20': 900, '2026-06-21': 3900 });

      await change(reader, book, ids[0]!, { startedAt: '2026-06-20T16:00:00Z' });
      expect(await dailySeconds(reader)).toEqual({ '2026-06-20': 3600, '2026-06-21': 1200 });

      await remove(reader, book, ids);
      expect(await dailySeconds(reader)).toEqual({});
    });

    it('recounts only what changed on days other sessions share', async () => {
      const [reader, book, other] = [await newReader('Asia/Kolkata'), nextBook(), nextBook()];
      const sent: Upload = { id: `shared-${RUN}`, from: '2026-03-01T18:00:00Z', to: '2026-03-01T19:00:00Z' };
      await upload(reader, book, sent);
      await upload(reader, other, { ...sent, id: `shared-other-${RUN}` });
      expect(await dailySeconds(reader)).toEqual({ '2026-03-01': 3600, '2026-03-02': 3600 });

      await change(reader, book, (await sessionsOf(reader, book))[0]!.id, { startedAt: '2026-03-02T06:00:00Z', durationSeconds: 600 });
      expect(await dailySeconds(reader)).toEqual({ '2026-03-01': 1800, '2026-03-02': 2400 });
    });

    it('spreads a session that is sent again, longer, over both its days', async () => {
      const [reader, book] = [await newReader(), nextBook()];
      const checkpoint: Upload = { id: `late-${RUN}`, from: '2026-03-02T23:00:00Z', to: '2026-03-02T23:50:00Z', gain: 5, end: 5 };
      await upload(reader, book, checkpoint, { ...checkpoint, to: '2026-03-03T00:50:00Z', gain: 11, end: 11 });
      expect(await dailySeconds(reader)).toEqual({ '2026-03-02': 3600, '2026-03-03': 3000 });
    });

    describe('beside time no session explains', () => {
      const day = '2026-03-02';
      const libraryDays = async (reader: Reader) => {
        const rows = await ctx.db
          .select()
          .from(schema.userReadingDailyStats)
          .where(eq(schema.userReadingDailyStats.userId, reader.id))
          .orderBy(asc(schema.userReadingDailyStats.day), asc(schema.userReadingDailyStats.libraryId));
        return rows.map((row) => [row.day, row.libraryId, row.readingSeconds, row.sessionsCount]);
      };
      const hour = (id: string): Upload => ({ id: `${id}-${randomUUID()}`, from: `${day}T10:00:00Z`, to: `${day}T11:00:00Z` });

      it('keeps the time of a removed book', async () => {
        const [reader, book, gone] = [await newReader(), nextBook(), nextBook()];
        await upload(reader, book, hour('kept'));
        await upload(reader, gone, hour('gone'));
        await ctx.db.delete(schema.readingSessions).where(eq(schema.readingSessions.bookId, gone.bookId));
        const [session] = await sessionsOf(reader, book);
        const inLibrary = (...days: [string, number, number][]) => days.map(([at, seconds, count]) => [at, library.libraryId, seconds, count]);

        await change(reader, book, session!.id, { durationSeconds: 600 });
        expect(await libraryDays(reader)).toEqual(inLibrary([day, 4200, 2]));
        await move(reader, book, [session!.id], '2026-03-05T10:00:00Z');
        expect(await libraryDays(reader)).toEqual(inLibrary([day, 3600, 1], ['2026-03-05', 600, 1]));
        const added = await addByHand(reader, book, `${day}T12:00:00Z`, 30);
        expect(await libraryDays(reader)).toEqual(inLibrary([day, 5400, 2], ['2026-03-05', 600, 1]));
        await remove(reader, book, [session!.id, added.id]);
        expect(await libraryDays(reader)).toEqual(inLibrary([day, 3600, 1]));
        readers.splice(readers.indexOf(reader), 1);
      });

      it('takes the time of a book that moved to another library along', async () => {
        const other = await createLibraryWithFolder(ctx, { name: `session-edits-other-${randomUUID().slice(0, 8)}`, mode: 'book_per_folder' });
        const [reader, book, stays] = [await newReader(), nextBook(), nextBook()];
        await grantLibraryAccess(ctx, reader.id, other.libraryId);
        await upload(reader, book, hour('moved'));
        await upload(reader, stays, hour('stays'));
        await ctx.db
          .update(schema.books)
          .set({ libraryId: other.libraryId, libraryFolderId: other.libraryFolderId })
          .where(eq(schema.books.id, book.bookId));
        const [session] = await sessionsOf(reader, book);

        await change(reader, book, session!.id, { durationSeconds: 3540 });
        expect(await libraryDays(reader)).toEqual([
          [day, library.libraryId, 3600, 1],
          [day, other.libraryId, 3540, 1],
        ]);
        await remove(reader, book, [session!.id]);
        expect(await libraryDays(reader)).toEqual([[day, library.libraryId, 3600, 1]]);
        await ctx.db
          .update(schema.books)
          .set({ libraryId: library.libraryId, libraryFolderId: library.libraryFolderId })
          .where(eq(schema.books.id, book.bookId));
      });
    });

    it('takes uploads and additions for one book at the same time', async () => {
      const [reader, book] = [await newReader(), nextBook()];
      await addRead(reader, book, { startedOn: '2026-01-01' });
      const at = (index: number) => `2026-03-${String(index + 1).padStart(2, '0')}T10:00:00Z`;
      const answers = await Promise.all(
        Array.from({ length: 20 }, (_, index) =>
          index % 2 === 0
            ? sendUpload(reader, book, { id: `both-${index}-${RUN}`, from: at(index), to: minutesAfter(at(index), 30) })
            : request(reader, 'POST', `books/${book.bookId}/sessions`, { startedAt: at(index), durationMinutes: 30 }),
        ),
      );
      expect(answers.map((answer) => answer.statusCode)).toEqual(answers.map((_, index) => (index % 2 === 0 ? 204 : 201)));
    });

    it('shows a change in statistics that were already answered', async () => {
      const [reader, book] = [await newReader(), nextBook()];
      const answer = async () => (await expectStatus(request(reader, 'GET', 'user-statistics/activity-calendar/2026'), 200)).body;
      const answers: string[] = [];
      const cached = async () => {
        answers.push(await answer());
        expect(await answer()).toBe(answers.at(-1));
      };
      await upload(
        reader,
        book,
        { id: `cached-1-${RUN}`, from: '2026-03-02T10:00:00Z', to: '2026-03-02T11:00:00Z' },
        { id: `cached-2-${RUN}`, from: '2026-03-04T10:00:00Z', to: '2026-03-04T11:00:00Z' },
      );
      const [session] = await sessionsOf(reader, book);
      await cached();
      await change(reader, book, session!.id, { durationSeconds: 600 });
      await cached();
      await move(reader, book, [session!.id], '2026-03-03T10:00:00Z');
      await cached();
      await remove(reader, book, [session!.id]);
      await cached();
      await addByHand(reader, book, '2026-03-05T10:00:00Z', 30);
      await cached();
      expect(new Set(answers).size).toBe(5);
    });
  });

  describe('refused', () => {
    const later = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

    async function twoSessions(reader: Reader, book: Book): Promise<number[]> {
      const id = randomUUID();
      await upload(
        reader,
        book,
        { id: `${id}-1`, from: '2026-03-02T10:00:00Z', to: '2026-03-02T10:30:00Z' },
        { id: `${id}-2`, from: '2026-03-02T12:00:00Z', to: '2026-03-02T12:30:00Z' },
      );
      return (await sessionsOf(reader, book)).map((row) => row.id);
    }

    it('moves and deletes all or nothing', async () => {
      const [reader, other, book, otherBook] = [await newReader(), await newReader(), nextBook(), nextBook()];
      const own = await twoSessions(reader, book);
      const [elsewhere] = await twoSessions(reader, otherBook);
      const [foreign] = await twoSessions(other, book);
      const state = async () => [await sessionsOf(reader, book), await sessionsOf(reader, otherBook), await sessionsOf(other, book)];
      const before = await state();

      for (const stray of [elsewhere!, foreign!, 2_000_000_000]) {
        const sessionIds = [...own, stray];
        await expectStatus(request(reader, 'POST', `books/${book.bookId}/sessions/move`, { sessionIds, startedAt: '2026-02-01T10:00:00Z' }), 404);
        await expectStatus(request(reader, 'POST', `books/${book.bookId}/sessions/delete`, { sessionIds }), 404);
        await expectStatus(request(reader, 'PATCH', `books/${book.bookId}/sessions/${stray}`, { durationSeconds: 60 }), 404);
        await expectStatus(request(reader, 'DELETE', `books/${book.bookId}/sessions/${stray}`), 404);
      }
      expect(await state()).toEqual(before);
      expect(await deletionsOf(reader, book)).toEqual([]);

      await remove(reader, book, own);
      await expectStatus(request(reader, 'POST', `books/${book.bookId}/sessions/delete`, { sessionIds: own }), 404);
    });

    it('starts nothing in the future', async () => {
      const [reader, book] = [await newReader(), nextBook()];
      const ids = await twoSessions(reader, book);
      const before = await sessionsOf(reader, book);
      const moveTo = (startedAt: string) => request(reader, 'POST', `books/${book.bookId}/sessions/move`, { sessionIds: ids, startedAt });

      await expectStatus(request(reader, 'PATCH', `books/${book.bookId}/sessions/${ids[0]}`, { startedAt: later(5) }), 400);
      await expectStatus(moveTo(later(5)), 400);
      // The first one would start an hour ago, and the second an hour from now.
      await expectStatus(moveTo(later(-60)), 400);
      expect(await sessionsOf(reader, book)).toEqual(before);
    });

    it.each([
      ['no sessions', { sessionIds: [] }],
      ['the same one twice', { sessionIds: [1, 1] }],
      ['a field it does not know', { sessionIds: [1], reason: 'mistake' }],
    ])('takes no request with %s', async (_label, body) => {
      const [reader, book] = [await newReader(), nextBook()];
      await expectStatus(request(reader, 'POST', `books/${book.bookId}/sessions/delete`, body), 400);
      await expectStatus(request(reader, 'POST', `books/${book.bookId}/sessions/move`, { ...body, startedAt: '2026-03-01T10:00:00Z' }), 400);
    });

    it('for another reader, with or without access to the library, and an administrator', async () => {
      const [reader, other, outsider, book] = [await newReader(), await newReader(), await newReader(), nextBook()];
      await ctx.db.delete(schema.userLibraryAccess).where(eq(schema.userLibraryAccess.userId, outsider.id));
      const sessionIds = await twoSessions(reader, book);
      const before = await sessionsOf(reader, book);

      for (const [who, statuses] of [
        [other, [404]],
        [owner, [404]],
        [outsider, [403, 404]],
      ] as const) {
        const answers = await Promise.all([
          request(who, 'PATCH', `books/${book.bookId}/sessions/${sessionIds[0]}`, { durationSeconds: 60 }),
          request(who, 'POST', `books/${book.bookId}/sessions/move`, { sessionIds, startedAt: '2026-02-01T10:00:00Z' }),
          request(who, 'POST', `books/${book.bookId}/sessions/delete`, { sessionIds }),
          request(who, 'DELETE', `books/${book.bookId}/sessions/${sessionIds[0]}`),
        ]);
        for (const answer of answers) expect(statuses).toContain(answer.statusCode);
      }
      expect(await sessionsOf(reader, book)).toEqual(before);
    });
  });
});
