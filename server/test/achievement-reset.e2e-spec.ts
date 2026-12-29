import { randomUUID } from 'crypto';

import { and, eq } from 'drizzle-orm';
import { NotificationType, Permission, type AchievementCatalogueResponse } from '@bookorbit/types';

import * as schema from '../src/db/schema';
import { AchievementRepository } from '../src/modules/achievement/achievement.repository';
import { AchievementService } from '../src/modules/achievement/achievement.service';
import {
  ACHIEVEMENT_EVENT_ANNOTATION_CREATED,
  ACHIEVEMENT_EVENT_BACKFILL,
  ACHIEVEMENT_EVENT_BOOK_PROGRESS_CHANGED,
  ACHIEVEMENT_EVENT_BOOK_RATING_CHANGED,
  ACHIEVEMENT_EVENT_BOOK_STATUS_CHANGED,
  ACHIEVEMENT_EVENT_COLLECTION_CREATED,
  ACHIEVEMENT_EVENT_LIBRARY_CATALOG_CHANGED,
  ACHIEVEMENT_EVENT_READING_SESSION_SAVED,
} from '../src/modules/achievement/achievement-events.service';
import {
  authHeader,
  closeAuthorizationMatrixE2EContext,
  createAuthorizationMatrixE2EContext,
  createLibraryWithFolder,
  createReadingSession,
  createUserAndLogin,
  grantLibraryAccess,
  type AuthorizationMatrixE2EContext,
  type CreatedLibrary,
  type TestUserSession,
} from './e2e/authorization-matrix/authorization-matrix-harness';

const SCENARIO_TIMEOUT_MS = 90_000;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

interface SeededBook {
  bookId: number;
  fileId: number;
}

interface BookOptions {
  title: string;
  year: number;
  pages: number;
  language: string;
  authorId?: number;
  genreId?: number;
  series?: { id: number; name: string };
}

/** A UTC day key relative to today; the reader has no timezone set, so their calendar is UTC. */
function dayKey(offsetDays: number): string {
  return new Date(Date.now() + offsetDays * DAY_MS).toISOString().slice(0, 10);
}

function startOfDay(offsetDays: number): Date {
  return new Date(`${dayKey(offsetDays)}T00:00:00.000Z`);
}

let inoSequence = 960_000;

async function seedBook(ctx: AuthorizationMatrixE2EContext, library: CreatedLibrary, options: BookOptions): Promise<SeededBook> {
  const slug = `${options.title.toLowerCase().replaceAll(' ', '-')}-${randomUUID()}`;
  const [book] = await ctx.db
    .insert(schema.books)
    .values({ libraryId: library.libraryId, libraryFolderId: library.libraryFolderId, folderPath: `${library.folderPath}/${slug}` })
    .returning({ id: schema.books.id });
  const bookId = book!.id;

  await ctx.db.insert(schema.bookMetadata).values({
    bookId,
    title: options.title,
    publishedYear: options.year,
    pageCount: options.pages,
    language: options.language,
    seriesId: options.series?.id ?? null,
    seriesName: options.series?.name ?? null,
  });

  inoSequence += 1;
  const [file] = await ctx.db
    .insert(schema.bookFiles)
    .values({
      bookId,
      libraryFolderId: library.libraryFolderId,
      absolutePath: `${library.folderPath}/${slug}/${slug}.epub`,
      relPath: `${slug}/${slug}.epub`,
      ino: BigInt(inoSequence),
      sizeBytes: 2048,
      format: 'epub',
      role: 'content',
    })
    .returning({ id: schema.bookFiles.id });
  await ctx.db.update(schema.books).set({ primaryFileId: file!.id }).where(eq(schema.books.id, bookId));

  if (options.authorId) await ctx.db.insert(schema.bookAuthors).values({ bookId, authorId: options.authorId });
  if (options.genreId) await ctx.db.insert(schema.bookGenres).values({ bookId, genreId: options.genreId });
  return { bookId, fileId: file!.id };
}

describe('Achievement reset (e2e)', { timeout: SCENARIO_TIMEOUT_MS }, () => {
  let ctx!: AuthorizationMatrixE2EContext;
  let reader!: TestUserSession;
  let shelf!: CreatedLibrary;
  let service!: AchievementService;
  let repository!: AchievementRepository;

  const finished: SeededBook[] = [];
  const annotationIds: number[] = [];
  let dropped!: SeededBook;
  let unread!: SeededBook;
  let laterRead!: SeededBook;
  let collectionId!: number;
  let marathonSession!: typeof schema.readingSessions.$inferSelect;

  async function earnedKeys(token = reader.accessToken): Promise<string[]> {
    const response = await ctx.app.inject({ method: 'GET', url: '/api/v1/achievements', headers: authHeader(token) });
    expect(response.statusCode).toBe(200);
    return earnedIn(response.json() as AchievementCatalogueResponse);
  }

  function earnedIn(catalogue: AchievementCatalogueResponse): string[] {
    return catalogue.categories
      .flatMap((category) => category.achievements)
      .filter((item) => item.earned)
      .map((item) => item.key)
      .sort();
  }

  async function reset(body: Record<string, unknown>, token = reader.accessToken) {
    return ctx.app.inject({ method: 'POST', url: '/api/v1/achievements/reset', headers: authHeader(token), payload: body });
  }

  /** Every event the achievement pipeline listens to, each describing reading that happened before today ended. */
  async function replayEveryEvent(): Promise<void> {
    const userId = reader.userId;
    await service.handleEvent(ACHIEVEMENT_EVENT_READING_SESSION_SAVED, {
      userId,
      bookFileId: marathonSession.bookFileId,
      durationSeconds: marathonSession.durationSeconds,
      startedAt: marathonSession.startedAt,
      endedAt: marathonSession.endedAt,
      progressDelta: marathonSession.progressDelta,
      endProgress: marathonSession.endProgress,
      timezone: 'UTC',
      source: 'web',
    });
    for (const book of finished) {
      await service.handleEvent(ACHIEVEMENT_EVENT_BOOK_STATUS_CHANGED, {
        userId,
        bookId: book.bookId,
        newStatus: 'read',
        previousStatus: 'rereading',
      });
    }
    await service.handleEvent(ACHIEVEMENT_EVENT_BOOK_STATUS_CHANGED, {
      userId,
      bookId: dropped.bookId,
      newStatus: 'abandoned',
      previousStatus: 'reading',
    });
    for (const annotationId of annotationIds) {
      await service.handleEvent(ACHIEVEMENT_EVENT_ANNOTATION_CREATED, { userId, bookId: finished[0]!.bookId, annotationId });
    }
    await service.handleEvent(ACHIEVEMENT_EVENT_BOOK_RATING_CHANGED, { userId, bookIds: [finished[0]!.bookId], rating: 5 });
    await service.handleEvent(ACHIEVEMENT_EVENT_COLLECTION_CREATED, { userId, collectionId });
    await service.handleEvent(ACHIEVEMENT_EVENT_BOOK_PROGRESS_CHANGED, { userId, bookId: finished[0]!.bookId, progress: 50, source: 'koreader' });
    await service.handleEvent(ACHIEVEMENT_EVENT_LIBRARY_CATALOG_CHANGED, { userId, libraryId: shelf.libraryId });
    await service.handleEvent(ACHIEVEMENT_EVENT_BACKFILL, { userId });
  }

  beforeAll(async () => {
    ctx = await createAuthorizationMatrixE2EContext();
    service = ctx.app.get(AchievementService);
    repository = ctx.app.get(AchievementRepository);

    shelf = await createLibraryWithFolder(ctx, { name: `reset-shelf-${randomUUID()}` });
    reader = await createUserAndLogin(ctx);
    await grantLibraryAccess(ctx, reader.userId, shelf.libraryId);
    const userId = reader.userId;

    const [author] = await ctx.db
      .insert(schema.authors)
      .values({ name: `Reset Author ${randomUUID()}` })
      .returning({ id: schema.authors.id });
    const genres = await ctx.db
      .insert(schema.genres)
      .values([1, 2, 3, 4, 5].map((n) => ({ name: `Reset Genre ${n} ${randomUUID()}` })))
      .returning({ id: schema.genres.id });
    const seriesName = `Reset Saga ${randomUUID()}`;
    const [saga] = await ctx.db
      .insert(schema.bookSeries)
      .values({ name: seriesName, normalizedName: seriesName.toLowerCase() })
      .returning({ id: schema.bookSeries.id });
    const series = { id: saga!.id, name: seriesName };
    const currentYear = new Date().getUTCFullYear();

    const longOld = await seedBook(ctx, shelf, {
      title: 'Old Classic',
      year: 1850,
      pages: 1100,
      language: 'English',
      authorId: author!.id,
      genreId: genres[0]!.id,
    });
    const midCentury = await seedBook(ctx, shelf, {
      title: 'Mid Century',
      year: 1950,
      pages: 520,
      language: 'French',
      authorId: author!.id,
      genreId: genres[1]!.id,
    });
    const nineties = await seedBook(ctx, shelf, {
      title: 'Nineties',
      year: 1995,
      pages: 320,
      language: 'Spanish',
      authorId: author!.id,
      genreId: genres[2]!.id,
    });
    const thick = await seedBook(ctx, shelf, {
      title: 'Aughts Brick',
      year: 2005,
      pages: 850,
      language: 'English',
      authorId: author!.id,
      genreId: genres[3]!.id,
    });
    const sprinted = await seedBook(ctx, shelf, {
      title: 'Teens',
      year: 2015,
      pages: 300,
      language: 'English',
      authorId: author!.id,
      genreId: genres[4]!.id,
    });
    const fresh = await seedBook(ctx, shelf, { title: 'This Year', year: currentYear, pages: 300, language: 'English' });
    finished.push(longOld, midCentury, nineties, thick, sprinted, fresh);
    for (let n = 1; n <= 5; n++) finished.push(await seedBook(ctx, shelf, { title: `Short ${n}`, year: 2010, pages: 60, language: 'English' }));
    for (let n = 1; n <= 3; n++)
      finished.push(await seedBook(ctx, shelf, { title: `Saga ${n}`, year: 2020, pages: 300, language: 'English', series }));
    dropped = await seedBook(ctx, shelf, { title: 'Dropped', year: 2000, pages: 400, language: 'English' });
    unread = await seedBook(ctx, shelf, { title: 'Unread', year: 2001, pages: 200, language: 'English' });
    laterRead = await seedBook(ctx, shelf, { title: 'Later Read', year: 2002, pages: 200, language: 'English' });

    // Everything below happened on or before yesterday, so a reset that counts from tomorrow hides all of it.
    const yesterday = dayKey(-1);
    await ctx.db.insert(schema.readingAttempts).values([
      ...finished.map((book) => ({
        userId,
        bookId: book.bookId,
        startedOn: book === sprinted ? yesterday : book === thick ? dayKey(-200) : null,
        endedOn: yesterday,
        outcome: 'completed' as const,
        origin: 'manual' as const,
      })),
      { userId, bookId: dropped.bookId, startedOn: dayKey(-30), endedOn: yesterday, outcome: 'abandoned' as const, origin: 'manual' as const },
    ]);
    await ctx.db.insert(schema.userBookStatus).values([
      ...finished.map((book) => ({
        userId,
        bookId: book.bookId,
        status: 'read' as const,
        source: 'manual' as const,
        startedAt: book === thick ? startOfDay(-200) : book === sprinted ? startOfDay(-1) : null,
        finishedAt: startOfDay(-1),
      })),
      { userId, bookId: dropped.bookId, status: 'abandoned' as const, source: 'manual' as const, startedAt: startOfDay(-30) },
    ]);
    await ctx.db
      .insert(schema.userBookRatings)
      .values(finished.slice(0, 10).map((book, index) => ({ userId, bookId: book.bookId, rating: 5 - (index % 5), updatedAt: startOfDay(-1) })));

    const morning = new Date(startOfDay(-1).getTime() + 5.5 * HOUR_MS);
    marathonSession = await createReadingSession(ctx, {
      userId,
      bookId: nineties.bookId,
      bookFileId: nineties.fileId,
      startedAt: morning,
      endedAt: new Date(morning.getTime() + 11 * HOUR_MS),
      progressDelta: 95,
      endProgress: 100,
    });
    await createReadingSession(ctx, {
      userId,
      bookId: thick.bookId,
      bookFileId: thick.fileId,
      startedAt: new Date(morning.getTime() + 12 * HOUR_MS),
      endedAt: new Date(morning.getTime() + 13 * HOUR_MS),
      progressDelta: 80,
    });
    const night = new Date(startOfDay(-2).getTime() + 2 * HOUR_MS);
    await createReadingSession(ctx, {
      userId,
      bookId: midCentury.bookId,
      bookFileId: midCentury.fileId,
      startedAt: night,
      endedAt: new Date(night.getTime() + HOUR_MS),
      progressDelta: 10,
    });
    const longAgo = startOfDay(-45);
    await createReadingSession(ctx, {
      userId,
      bookId: longOld.bookId,
      bookFileId: longOld.fileId,
      startedAt: longAgo,
      endedAt: new Date(longAgo.getTime() + HOUR_MS),
      progressDelta: 5,
    });

    await ctx.db.insert(schema.userReadingDailyStats).values(
      Array.from({ length: 15 }, (_, index) => ({
        userId,
        libraryId: shelf.libraryId,
        day: dayKey(-15 + index),
        readingSeconds: 6 * 3600,
        progressDelta: 10,
        sessionsCount: 1,
      })),
    );

    const colors = ['yellow', 'green', 'blue', 'pink', 'purple'];
    const annotations = await ctx.db
      .insert(schema.annotations)
      .values(
        Array.from({ length: 12 }, (_, index) => ({
          userId,
          bookId: longOld.bookId,
          text: `Passage ${index}`,
          color: colors[index % colors.length]!,
          note: index === 0 ? 'n'.repeat(300) : `Note ${index}`,
          createdAt: new Date(startOfDay(-1).getTime() + index * 60_000),
        })),
      )
      .returning({ id: schema.annotations.id });
    annotationIds.push(...annotations.map((row) => row.id));

    const collections = await ctx.db
      .insert(schema.collections)
      .values(Array.from({ length: 10 }, (_, index) => ({ userId, name: `Reset Shelf ${index}`, createdAt: startOfDay(-1) })))
      .returning({ id: schema.collections.id });
    collectionId = collections[0]!.id;

    await ctx.db
      .insert(schema.koreaderDeviceProgress)
      .values({ userId, bookFileId: longOld.fileId, deviceId: `device-${randomUUID()}`, percentage: 0.5, updatedAt: startOfDay(-1) });
  });

  afterAll(async () => {
    await closeAuthorizationMatrixE2EContext(ctx);
  });

  it('earns achievements across every category from the history before any reset', async () => {
    await service.handleEvent(ACHIEVEMENT_EVENT_BACKFILL, { userId: reader.userId });

    expect(await earnedKeys()).toEqual(
      expect.arrayContaining([
        'books_finished_2',
        'binge_reader',
        'monthly_reader_2',
        'sprint',
        'slow_burn',
        'reborn',
        'dnf_self_aware',
        'old_soul',
        'new_release',
        'century_span',
        'decade_sampler',
        'author_deep_dive',
        'short_story_fan',
        'thick_and_thin',
        'trilogy_master',
        'first_series',
        'genre_explorer_1',
        'polyglot_2',
        'tome_tamer',
        'marathoner',
        'early_bird',
        'all_nighter',
        'one_sitting',
        'power_hour',
        'speed_reader',
        'hours_read_1',
        'pages_read_1',
        'comeback_kid',
        'streak_1',
        'consistent_reader',
        'weekend_warrior',
        'annotator_1',
        'bookmarked',
        'deep_dive_session',
        'wordsmith',
        'box_of_crayons',
        'first_verdict',
        'critic_1',
        'standing_ovation',
        'across_the_board',
        'curator',
        'synced_up',
        'category_sweeper',
      ]),
    );
  });

  it('refuses a demo account, a day after tomorrow, an impossible date and unknown fields', async () => {
    const demo = await createUserAndLogin(ctx, { permissions: [Permission.DemoRestricted] });
    expect((await reset({}, demo.accessToken)).statusCode).toBe(403);
    expect((await reset({ countFrom: dayKey(2) })).statusCode).toBe(400);
    expect((await reset({ countFrom: '2026-02-30' })).statusCode).toBe(400);
    expect((await reset({ countFrom: dayKey(-1), keepLibrary: true })).statusCode).toBe(400);
    expect((await earnedKeys()).length).toBeGreaterThan(40);
  });

  it('removes every achievement and counts from tomorrow by default', async () => {
    const response = await reset({});

    expect(response.statusCode).toBe(200);
    const catalogue = response.json() as AchievementCatalogueResponse;
    expect(catalogue.countingFrom).toBe(dayKey(1));
    expect(earnedIn(catalogue)).toEqual([]);
    expect(catalogue.totalEarned).toBe(0);
  });

  it('earns nothing back from that history through any event, backfill or hint', async () => {
    await replayEveryEvent();

    expect(await earnedKeys()).toEqual([]);
    const hints = await ctx.app.inject({ method: 'GET', url: '/api/v1/achievements/hints', headers: authHeader(reader.accessToken) });
    expect(hints.statusCode).toBe(200);
  });

  it('ignores reading that arrives after the reset but happened before it', async () => {
    const userId = reader.userId;
    // A device catching up on an old session.
    const caughtUp = await createReadingSession(ctx, {
      userId,
      bookId: unread.bookId,
      bookFileId: unread.fileId,
      startedAt: new Date(startOfDay(-3).getTime() + 5.5 * HOUR_MS),
      endedAt: new Date(startOfDay(-3).getTime() + 8 * HOUR_MS),
      progressDelta: 99,
    });
    await service.handleEvent(ACHIEVEMENT_EVENT_READING_SESSION_SAVED, {
      userId,
      bookFileId: caughtUp.bookFileId,
      durationSeconds: caughtUp.durationSeconds,
      startedAt: caughtUp.startedAt,
      endedAt: caughtUp.endedAt,
      progressDelta: caughtUp.progressDelta,
      endProgress: null,
      timezone: 'UTC',
      source: 'koreader',
    });
    // A device annotation made yesterday that only reaches the server after the cutoff.
    const [synced] = await ctx.db
      .insert(schema.annotations)
      .values({
        userId,
        bookId: unread.bookId,
        text: 'Late',
        note: 'x'.repeat(400),
        sourceCreatedAt: startOfDay(-1),
        createdAt: new Date(startOfDay(2).getTime()),
      })
      .returning({ id: schema.annotations.id });
    await service.handleEvent(ACHIEVEMENT_EVENT_ANNOTATION_CREATED, { userId, bookId: unread.bookId, annotationId: synced!.id });
    // A book marked finished on an old date.
    const marked = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/books/${unread.bookId}/status`,
      headers: authHeader(reader.accessToken),
      payload: { status: 'read', finishedAt: dayKey(-2) },
    });
    expect(marked.statusCode).toBe(200);
    await service.handleEvent(ACHIEVEMENT_EVENT_BOOK_STATUS_CHANGED, { userId, bookId: unread.bookId, newStatus: 'read', previousStatus: null });
    await service.handleEvent(ACHIEVEMENT_EVENT_BACKFILL, { userId });

    expect(await earnedKeys()).toEqual([]);
  });

  it('drops an award decided before the reset', async () => {
    expect(await repository.award(reader.userId, 'books_finished_1', null, 0)).toBeNull();
    expect(await earnedKeys()).toEqual([]);
  });

  it('brings back what reading since an earlier day earned, and nothing from before it', async () => {
    const response = await reset({ countFrom: dayKey(-1) });

    expect(response.statusCode).toBe(200);
    const catalogue = response.json() as AchievementCatalogueResponse;
    expect(catalogue.countingFrom).toBe(dayKey(-1));
    const earned = earnedIn(catalogue);
    expect(earned).toEqual(
      expect.arrayContaining(['books_finished_2', 'binge_reader', 'marathoner', 'annotator_1', 'curator', 'critic_1', 'synced_up']),
    );
    // The night session was two days ago and the long gap began 45 days ago: both are before the cutoff.
    expect(earned).not.toContain('all_nighter');
    expect(earned).not.toContain('comeback_kid');
    // Only yesterday's reading counts toward a streak now.
    expect(earned).not.toContain('streak_1');
    expect(earned).not.toContain('consistent_reader');
  });

  it('counts reading done after the cutoff through the live path, and never notified about any of it', async () => {
    expect((await reset({ countFrom: dayKey(0) })).statusCode).toBe(200);
    expect(await earnedKeys()).not.toContain('books_finished_1');

    const marked = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/books/${laterRead.bookId}/status`,
      headers: authHeader(reader.accessToken),
      payload: { status: 'read' },
    });
    expect(marked.statusCode).toBe(200);

    await vi.waitFor(async () => expect(await earnedKeys()).toContain('books_finished_1'), { timeout: 10_000, interval: 100 });

    const unlocked = await ctx.db
      .select({ id: schema.notifications.id })
      .from(schema.notifications)
      .where(and(eq(schema.notifications.userId, reader.userId), eq(schema.notifications.type, NotificationType.AchievementUnlocked)));
    // Only the live finish above notifies; resets and backfills never do.
    expect(unlocked.length).toBeGreaterThanOrEqual(1);
    expect(unlocked.length).toBeLessThanOrEqual(2);
  });

  it('groups speed reader progress at local midnight for a saved legacy timezone', async () => {
    const { userId, accessToken } = await createUserAndLogin(ctx);
    await grantLibraryAccess(ctx, userId, shelf.libraryId);
    const headers = authHeader(accessToken);
    const saved = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/users/me/settings',
      headers,
      payload: { settings: { timezone: 'Asia/Calcutta' } },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ settings: { timezone: 'Asia/Calcutta' } });

    const book = await seedBook(ctx, shelf, { title: 'Midnight', year: 2020, pages: 200, language: 'English' });
    // Midnight in Kolkata is 18:30 UTC. A UTC fallback would count 40 pages on one day.
    const day = startOfDay(-2).getTime();
    for (const hour of [18, 19]) {
      const startedAt = new Date(day + hour * HOUR_MS);
      await createReadingSession(ctx, {
        userId,
        bookId: book.bookId,
        bookFileId: book.fileId,
        startedAt,
        endedAt: new Date(startedAt.getTime() + HOUR_MS / 4),
        progressDelta: 10,
      });
    }

    const response = await ctx.app.inject({ method: 'GET', url: '/api/v1/achievements', headers });
    expect(response.statusCode).toBe(200);
    const catalogue = response.json() as AchievementCatalogueResponse;
    const badge = catalogue.categories.flatMap((category) => category.achievements).find((item) => item.key === 'speed_reader');
    expect(badge?.currentProgress).toBe(20);
  });
});
