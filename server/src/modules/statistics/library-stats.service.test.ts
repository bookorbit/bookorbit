import { sql } from 'drizzle-orm';

import { EMPTY_CONTENT_FILTER_RULES, LIBRARY_STATS_LIMITS, METADATA_HEALTH_FIELDS, type StatisticsLens } from '@bookorbit/types';

import type { BookChange } from '../../common/book-changes/book-changes.service';
import type { RequestUser } from '../../common/types/request-user';
import type { HealthLibraryRow, MissingCounts, ScopeSummary } from './library-stats.repository';
import { LibraryStatsService, lengthBinLenses, lengthBinStarts, lengthCurveStep, monthsBetween } from './library-stats.service';

function reader(overrides: Partial<RequestUser> = {}): RequestUser {
  return {
    id: 5,
    username: 'reader',
    name: 'Reader',
    email: null,
    active: true,
    isSuperuser: false,
    isDefaultPassword: false,
    tokenVersion: 1,
    settings: { timezone: 'UTC', libraryVisibility: { hidden: { stats: [3] } } },
    avatarUrl: null,
    provisioningMethod: 'local',
    permissions: [],
    contentFilters: EMPTY_CONTENT_FILTER_RULES,
    ...overrides,
  };
}

function missing(values: Partial<MissingCounts> = {}): MissingCounts {
  return { ...(Object.fromEntries(METADATA_HEALTH_FIELDS.map((field) => [field, 0])) as MissingCounts), ...values };
}

function healthRow(libraryId: number, name: string, total: number, extra: Partial<HealthLibraryRow> = {}): HealthLibraryRow {
  return {
    libraryId,
    name,
    total,
    unscored: 0,
    filesMissing: 0,
    missing: missing(),
    grades: { excellent: 0, great: 0, good: 0, fair: 0, poor: 0 },
    freshness: { never: 0, recent: 0, stale: 0 },
    ...extra,
  };
}

const unmeasured = { measured: 0, p25: null, median: null, p75: null, p99: null };

function summaryOf(values: Partial<ScopeSummary> = {}): ScopeSummary {
  return {
    books: 0,
    addedThisYear: 0,
    medianScore: null,
    lowScoreCount: 0,
    publishers: 0,
    noPublisher: 0,
    noGenre: 0,
    noYear: 0,
    pages: unmeasured,
    pagesUnknown: 0,
    listening: unmeasured,
    audioSeconds: 0,
    noNarrator: 0,
    ...values,
  };
}

function makeService() {
  const repo = {
    scopeSummary: vi.fn().mockResolvedValue(summaryOf()),
    creatorCounts: vi.fn().mockResolvedValue({ authors: 0, series: 0 }),
    healthByLibrary: vi.fn().mockResolvedValue([]),
    formatsByLibrary: vi.fn(),
    totalBytes: vi.fn().mockResolvedValue(0),
    storageTopBooks: vi.fn(),
    biggestBooks: vi.fn(),
    authorNames: vi.fn(),
    topGenres: vi.fn(),
    genrePairs: vi.fn(),
    publishedYearCounts: vi.fn().mockResolvedValue([]),
    countLenses: vi.fn(),
    bookCount: vi.fn(),
    languageSpellings: vi.fn(),
    longestAudiobook: vi.fn().mockResolvedValue(null),
    topNarrators: vi.fn(),
    readGroupsByLibrary: vi.fn(),
    topAuthors: vi.fn(),
    topPublishers: vi.fn(),
    addedByMonthAndFormat: vi.fn(),
  };
  const libraryScope = { visibleIds: vi.fn().mockResolvedValue([1, 2, 3]) };
  const queryBuilder = { buildWhere: vi.fn().mockReturnValue(sql`scope`) };
  const seriesService = { findPageForLibraries: vi.fn() };
  const coverStore = { versionsFor: vi.fn().mockResolvedValue(new Map()) };
  let listener: ((change: BookChange) => void) | null = null;
  const bookChanges = {
    listen: vi.fn((fn: (change: BookChange) => void) => {
      listener = fn;
      return () => {
        listener = null;
      };
    }),
  };
  const service = new LibraryStatsService(
    repo as never,
    libraryScope as never,
    queryBuilder as never,
    seriesService as never,
    coverStore as never,
    bookChanges as never,
  );
  service.onModuleInit();
  return { service, repo, libraryScope, queryBuilder, seriesService, coverStore, notify: (change: BookChange) => listener?.(change) };
}

describe('LibraryStatsService', () => {
  it('counts the Statistics libraries, leaving hidden ones out unless asked for', async () => {
    const { service, queryBuilder } = makeService();

    await expect(service.getPublished(reader(), {})).resolves.toMatchObject({ libraryIds: [1, 2] });
    expect(queryBuilder.buildWhere).toHaveBeenLastCalledWith(undefined, expect.objectContaining({ accessibleLibraryIds: [1, 2], userId: 5 }));

    await expect(service.getPublished(reader(), { libraryIds: [3, 7] })).resolves.toMatchObject({ libraryIds: [3] });
    expect(queryBuilder.buildWhere).toHaveBeenLastCalledWith(undefined, expect.objectContaining({ accessibleLibraryIds: [3] }));
  });

  it('caches a card per scope and drops it on the reader’s own change', async () => {
    const { service, repo, notify } = makeService();
    repo.publishedYearCounts.mockResolvedValue([{ year: 2001, books: 1 }]);

    await service.getPublished(reader(), { libraryIds: [2, 1] });
    await service.getPublished(reader(), { libraryIds: [1, 2] });
    expect(repo.publishedYearCounts).toHaveBeenCalledTimes(1);

    notify({ userId: 99 });
    await service.getPublished(reader(), { libraryIds: [1, 2] });
    expect(repo.publishedYearCounts).toHaveBeenCalledTimes(1);

    notify({ userId: 5 });
    await service.getPublished(reader(), { libraryIds: [1, 2] });
    expect(repo.publishedYearCounts).toHaveBeenCalledTimes(2);

    await service.getPublished(reader({ id: 6 }), { libraryIds: [1, 2] });
    expect(repo.publishedYearCounts).toHaveBeenCalledTimes(3);
  });

  it('answers with the last card across a book change and reloads it behind', async () => {
    const { service, repo, notify } = makeService();
    repo.publishedYearCounts.mockResolvedValueOnce([{ year: 2001, books: 1 }]).mockResolvedValue([{ year: 2002, books: 4 }]);
    repo.scopeSummary.mockResolvedValueOnce(summaryOf({ books: 1 })).mockResolvedValue(summaryOf({ books: 4 }));

    await expect(service.getPublished(reader(), {})).resolves.toMatchObject({ totalBooks: 1 });
    notify({ bookIds: [10] });

    await expect(service.getPublished(reader(), {})).resolves.toMatchObject({ totalBooks: 1, years: [{ year: 2001, books: 1 }] });
    await vi.waitFor(() => expect(repo.publishedYearCounts).toHaveBeenCalledTimes(2));
    await vi.waitFor(async () =>
      expect(await service.getPublished(reader(), {})).toMatchObject({ totalBooks: 4, years: [{ year: 2002, books: 4 }] }),
    );
  });

  it('waits for a fresh card when the reader no longer sees the libraries it counted', async () => {
    const { service, repo, libraryScope, notify } = makeService();
    repo.scopeSummary.mockResolvedValueOnce(summaryOf({ books: 9 })).mockResolvedValue(summaryOf({ books: 2 }));

    await expect(service.getPublished(reader(), {})).resolves.toMatchObject({ totalBooks: 9, libraryIds: [1, 2] });
    notify({ libraryIds: [2] });
    libraryScope.visibleIds.mockResolvedValue([1]);

    await expect(service.getPublished(reader(), {})).resolves.toMatchObject({ totalBooks: 2, libraryIds: [1] });
  });

  it('runs a pass several cards read once for all of them', async () => {
    const { service, repo } = makeService();
    repo.topGenres.mockResolvedValue({ genres: [], total: 0 });
    repo.genrePairs.mockResolvedValue([]);
    repo.topPublishers.mockResolvedValue({ publishers: [], total: 0 });
    repo.formatsByLibrary.mockResolvedValue([]);

    await Promise.all([
      service.getPublished(reader(), {}),
      service.getGenres(reader(), {}),
      service.getPublishers(reader(), {}),
      service.getHealth(reader(), {}),
      service.getFormats(reader(), {}),
    ]);

    expect(repo.scopeSummary).toHaveBeenCalledTimes(1);
    expect(repo.healthByLibrary).toHaveBeenCalledTimes(1);
  });

  it('loads at most three cards at once', async () => {
    const { service, repo } = makeService();
    let running = 0;
    let most = 0;
    const slow = async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return [];
    };
    repo.publishedYearCounts.mockImplementation(slow);
    repo.readGroupsByLibrary.mockImplementation(slow);
    repo.addedByMonthAndFormat.mockImplementation(slow);
    repo.countLenses.mockImplementation(slow);
    repo.languageSpellings.mockImplementation(slow);
    repo.bookCount.mockResolvedValue({ books: 0, matching: 0 });

    await Promise.all([
      service.getPublished(reader(), {}),
      service.getRead(reader(), {}),
      service.getGrowth(reader(), {}),
      service.getLength(reader(), {}),
      service.getLanguages(reader(), {}),
      service.getPublished(reader(), { libraryIds: [1] }),
    ]);

    expect(most).toBe(3);
  });

  it('stops listening for book changes on shutdown', () => {
    const { service, notify } = makeService();
    service.onModuleDestroy();
    expect(() => notify({ everyone: true })).not.toThrow();
  });

  it('rounds the band median and passes the start of the reader’s year', async () => {
    const { service, repo } = makeService();
    repo.scopeSummary.mockResolvedValue(summaryOf({ books: 3, addedThisYear: 1, medianScore: 80.5, lowScoreCount: 1, publishers: 2 }));
    repo.creatorCounts.mockResolvedValue({ authors: 2, series: 1 });
    repo.totalBytes.mockResolvedValue(4096);

    const result = await service.getOverview(reader(), {});

    expect(result).toEqual({
      books: 3,
      addedThisYear: 1,
      storageBytes: 4096,
      authors: 2,
      series: 1,
      publishers: 2,
      medianScore: 81,
      lowScoreCount: 1,
      libraryIds: [1, 2],
    });
    expect(repo.scopeSummary.mock.calls[0]![1]).toMatch(/^\d{4}-01-01$/);
  });

  it('adds up health over libraries and lists the biggest libraries first', async () => {
    const { service, repo } = makeService();
    const rows = [
      healthRow(1, 'Small', 2, { missing: missing({ isbn: 1 }), grades: { excellent: 1, great: 0, good: 0, fair: 0, poor: 1 }, filesMissing: 1 }),
      healthRow(2, 'Big', 5, { missing: missing({ isbn: 2, cover: 1 }), unscored: 1, freshness: { never: 4, recent: 1, stale: 0 } }),
      ...Array.from({ length: LIBRARY_STATS_LIMITS.healthLibraries }, (_, index) => healthRow(100 + index, `L${index}`, 1)),
    ];
    repo.healthByLibrary.mockResolvedValue(rows);

    const result = await service.getHealth(reader(), {});

    expect(result.totalBooks).toBe(2 + 5 + LIBRARY_STATS_LIMITS.healthLibraries);
    expect(result.medianScore).toBeNull();
    expect(result.missing).toMatchObject({ isbn: 3, cover: 1 });
    expect(result.grades.map((grade) => grade.grade)).toEqual(['excellent', 'great', 'good', 'fair', 'poor']);
    expect(result.grades[0]).toEqual({ grade: 'excellent', low: 90, high: 100, books: 1 });
    expect(result.freshness).toEqual({ never: 4, recent: 1, stale: 0 });
    expect(result.filesMissing).toBe(1);
    expect(result.unscoredCount).toBe(1);
    expect(result.libraries).toHaveLength(LIBRARY_STATS_LIMITS.healthLibraries);
    expect(result.libraries[0]).toMatchObject({ libraryId: 2, name: 'Big', totalBooks: 5 });
    expect(result.moreLibraries).toBe(2);
  });

  it('folds formats over libraries and links only the listed libraries', async () => {
    const { service, repo } = makeService();
    repo.healthByLibrary.mockResolvedValue([healthRow(1, 'A', 3), healthRow(2, 'B', 1)]);
    repo.formatsByLibrary.mockResolvedValue([
      { libraryId: 1, format: 'epub', books: 2, bytes: 10 },
      { libraryId: 2, format: 'epub', books: 1, bytes: 5 },
      { libraryId: 1, format: 'm4b', books: 1, bytes: 100 },
    ]);

    const result = await service.getFormats(reader(), {});

    expect(result.totalBooks).toBe(4);
    expect(result.formats).toEqual([
      { format: 'epub', books: 3, bytes: 15 },
      { format: 'm4b', books: 1, bytes: 100 },
    ]);
    expect(result.libraries.map((library) => library.libraryId)).toEqual([1, 2]);
    expect(result.links).toEqual([
      { libraryId: 1, format: 'epub', books: 2 },
      { libraryId: 1, format: 'm4b', books: 1 },
      { libraryId: 2, format: 'epub', books: 1 },
    ]);
  });

  it('splits storage into the biggest books per format and the rest', async () => {
    const { service, repo, coverStore } = makeService();
    repo.totalBytes.mockResolvedValue(1000);
    repo.storageTopBooks.mockResolvedValue([
      { format: 'm4b', bookId: 1, bytes: 500, formatBytes: 600, title: 'Long' },
      { format: 'm4b', bookId: 2, bytes: 60, formatBytes: 600, title: null },
      { format: 'epub', bookId: 3, bytes: 50, formatBytes: 50, title: 'Short' },
    ]);
    const issue = { date: '1928-07-01', precision: 'month', endDate: null, number: '4', numberEnd: null, volume: null, label: null, special: false };
    repo.biggestBooks.mockResolvedValue([
      { bookId: 1, bytes: 520, title: 'Long', hasCover: true, format: 'm4b' },
      { bookId: 4, bytes: 90, title: 'scan', hasCover: false, format: 'pdf', issue, seriesName: 'Amazing Stories' },
    ]);
    repo.authorNames.mockResolvedValue(new Map([[1, ['Ann', 'Bo']]]));
    coverStore.versionsFor.mockResolvedValue(new Map([[1, 'v1']]));

    const result = await service.getStorage(reader(), {});

    expect(result.totalBytes).toBe(1000);
    expect(result.formats[0]).toMatchObject({ format: 'm4b', bytes: 600, restBytes: 40 });
    expect(result.formats[0]!.topBooks).toHaveLength(2);
    expect(result.otherBytes).toBe(350);
    expect(result.biggest).toEqual([
      { bookId: 1, title: 'Long', authors: ['Ann', 'Bo'], format: 'm4b', bytes: 520, hasCover: true, coverVersion: 'v1' },
      {
        bookId: 4,
        title: 'scan',
        authors: [],
        format: 'pdf',
        bytes: 90,
        hasCover: false,
        coverVersion: null,
        issue,
        seriesName: 'Amazing Stories',
      },
    ]);
  });

  it('links genres among the largest ten only', async () => {
    const { service, repo } = makeService();
    const genres = Array.from({ length: 12 }, (_, index) => ({ id: index + 1, name: `G${index + 1}`, books: 20 - index }));
    repo.scopeSummary.mockResolvedValue(summaryOf({ books: 30, noGenre: 4 }));
    repo.topGenres.mockResolvedValue({ genres, total: 40 });
    repo.genrePairs.mockResolvedValue([{ low: 1, high: 2, books: 7 }]);

    const result = await service.getGenres(reader(), {});

    expect(repo.genrePairs.mock.calls[0]![1]).toEqual(genres.slice(0, 10).map((genre) => genre.id));
    expect(result).toMatchObject({ totalBooks: 30, genreTotal: 40, noGenreCount: 4, links: [{ genreIds: [1, 2], books: 7 }] });
    expect(result.genres).toHaveLength(12);
  });

  it('reads series through the Series page list over the Statistics libraries', async () => {
    const { service, seriesService } = makeService();
    const volumes = Array.from({ length: 30 }, (_, index) => ({ index: index + 1, bookId: index + 1, title: null, status: 'unread' as const }));
    seriesService.findPageForLibraries.mockResolvedValue({
      items: [
        { id: 9, name: 'Long', bookCount: 30, gapCount: 2, volumes, volumesTruncated: false },
        { id: 8, name: 'Short', bookCount: 2, gapCount: 0, volumes: volumes.slice(0, 2), volumesTruncated: false },
      ],
      facets: { all: 12, hasGaps: 3, notStarted: 0, inProgress: 0, complete: 0 },
      total: 12,
      page: 0,
      size: 50,
    });

    const result = await service.getSeries(reader(), {});

    expect(seriesService.findPageForLibraries).toHaveBeenCalledWith(expect.objectContaining({ id: 5 }), [1, 2], {
      kind: 'books',
      sort: 'bookCount',
      order: 'desc',
      page: 0,
      size: LIBRARY_STATS_LIMITS.series,
    });
    expect(result.total).toBe(12);
    expect(result.withGaps).toBe(3);
    expect(result.series[0]!.ladder).toHaveLength(LIBRARY_STATS_LIMITS.seriesLadder);
    expect(result.series[0]!.ladder[0]).toEqual({ index: 1, status: 'unread' });
    expect(result.series[0]!.truncated).toBe(true);
    expect(result.series[1]).toMatchObject({ id: 8, books: 2, missingCount: 0, truncated: false });
  });

  it('keeps a decimal number beside its place on a series ladder', async () => {
    const { service, seriesService } = makeService();
    const volumes = [
      { index: 3, bookId: 1, title: null, status: 'read' as const },
      { index: null, seriesIndex: '3.10', bookId: 2, title: null, status: 'unread' as const },
      { index: null, bookId: 3, title: null, status: 'unread' as const },
    ];
    seriesService.findPageForLibraries.mockResolvedValue({
      items: [{ id: 9, name: 'Tenths', bookCount: 3, gapCount: 0, volumes, volumesTruncated: false }],
      facets: { all: 1, hasGaps: 0, notStarted: 0, inProgress: 1, complete: 0 },
      total: 1,
      page: 0,
      size: 50,
    });

    expect((await service.getSeries(reader(), {})).series[0]!.ladder).toEqual([
      { index: 3, status: 'read' },
      { index: null, seriesIndex: '3.10', status: 'unread' },
      { index: null, status: 'unread' },
    ]);
  });

  it('counts each length bin with its own lens', async () => {
    const { service, repo } = makeService();
    repo.scopeSummary.mockResolvedValue(
      summaryOf({
        pages: { measured: 10, p25: 100.4, median: 200.5, p75: 300, p99: 395 },
        pagesUnknown: 3,
        listening: { measured: 2, p25: 3600, median: 7200, p75: 9000, p99: 36_000 },
      }),
    );
    repo.countLenses.mockImplementation((_scope: unknown, lenses: StatisticsLens[]) => Promise.resolve(lenses.map((_, index) => index)));

    const result = await service.getLength(reader(), {});

    const lenses = repo.countLenses.mock.calls[0]![1] as StatisticsLens[];
    const pageLenses = lenses.filter((lens) => lens.kind === 'pages');
    const hourLenses = lenses.filter((lens) => lens.kind === 'hours');
    expect(result.pages.step).toBe(20);
    expect(result.pages.bins).toHaveLength(pageLenses.length);
    expect(pageLenses[0]).toEqual({ kind: 'pages', range: { low: 0, high: 20 } });
    expect(pageLenses.at(-1)).toEqual({ kind: 'pages', range: { low: 380, high: null } });
    expect(result.pages).toMatchObject({ count: 10, median: 201, p25: 100, p75: 300 });
    expect(result.pagesUnknown).toBe(3);
    expect(result.listening.step).toBe(3600);
    expect(result.listening.bins[1]).toEqual({ start: 3600, books: pageLenses.length + 1 });
    expect(hourLenses.at(-1)).toEqual({ kind: 'hours', range: { low: 10, high: null } });
  });

  it('returns empty curves when nothing is measured', async () => {
    const { service, repo } = makeService();
    repo.scopeSummary.mockResolvedValue(summaryOf({ pagesUnknown: 4 }));
    repo.countLenses.mockResolvedValue([]);

    const result = await service.getLength(reader(), {});

    expect(result.pages).toEqual({ count: 0, step: 1, bins: [], median: null, p25: null, p75: null });
    expect(result.listening).toEqual({ count: 0, step: 3600, bins: [], median: null, p25: null, p75: null });
  });

  it('folds language spellings into keys and counts the spellings', async () => {
    const { service, repo } = makeService();
    repo.bookCount.mockResolvedValue({ books: 20, matching: 5 });
    repo.languageSpellings.mockResolvedValue([
      { spelling: 'en', books: 5 },
      { spelling: 'English', books: 3 },
      { spelling: 'EN-us', books: 1 },
      { spelling: 'und', books: 1 },
      { spelling: 'UND', books: 2 },
      { spelling: 'fr', books: 6 },
      { spelling: 'Klingon', books: 1 },
    ]);

    const result = await service.getLanguages(reader(), {});

    expect(result.languages).toEqual([
      { key: 'en', spelling: null, books: 9 },
      { key: 'fr', spelling: null, books: 6 },
      { key: 'raw:klingon', spelling: 'Klingon', books: 1 },
    ]);
    expect(result).toMatchObject({ totalBooks: 20, noLanguageCount: 5, languageTotal: 3, spellingCount: 5 });
  });

  it('counts an undetermined language as none, with the spellings the none lens resolves', async () => {
    const { service, repo } = makeService();
    repo.bookCount.mockResolvedValue({ books: 20, matching: 5 });
    repo.languageSpellings.mockResolvedValue([
      { spelling: 'en', books: 5 },
      { spelling: 'und', books: 1 },
      { spelling: 'UND', books: 2 },
    ]);

    await service.getLanguages(reader(), {});

    const [scope, lens] = repo.bookCount.mock.calls[0]!;
    expect(lens).toEqual({ kind: 'language', key: null });
    expect(scope.lens.languageSpellings).toEqual(['und', 'UND']);
  });

  it('groups the reader’s statuses per library', async () => {
    const { service, repo } = makeService();
    repo.readGroupsByLibrary.mockResolvedValue([
      { libraryId: 1, name: 'A', group: 'finished', books: 2 },
      { libraryId: 1, name: 'A', group: 'not-started', books: 3 },
      { libraryId: 2, name: 'B', group: 'paused', books: 1 },
      { libraryId: 2, name: 'B', group: 'reading', books: 1 },
    ]);

    const result = await service.getRead(reader(), {});

    expect(result.counts).toEqual({ finished: 2, reading: 1, paused: 1, notStarted: 3, total: 7 });
    expect(result.libraries.map((library) => [library.libraryId, library.total])).toEqual([
      [1, 5],
      [2, 2],
    ]);
    expect(result.moreLibraries).toBe(0);
  });

  it('passes authors, narrators and publishers through in the repository’s order', async () => {
    const { service, repo } = makeService();
    repo.topAuthors.mockResolvedValue({ authors: [{ id: 1, name: 'Zed', books: 2 }], total: 4, single: 3 });
    repo.topPublishers.mockResolvedValue({ publishers: [{ name: 'Tor', books: 3 }], total: 5 });
    repo.scopeSummary.mockResolvedValue(
      summaryOf({ books: 9, noPublisher: 2, listening: { ...unmeasured, measured: 2 }, audioSeconds: 100, noNarrator: 1 }),
    );
    repo.longestAudiobook.mockResolvedValue({ bookId: 3, title: 'L', seconds: 90 });
    repo.topNarrators.mockResolvedValue({ narrators: [{ id: 4, name: 'N', books: 1, seconds: 90 }], total: 1 });

    await expect(service.getAuthors(reader(), {})).resolves.toMatchObject({ authorTotal: 4, singleBookAuthors: 3 });
    await expect(service.getPublishers(reader(), {})).resolves.toMatchObject({ totalBooks: 9, publisherTotal: 5, noPublisherCount: 2 });
    await expect(service.getNarrators(reader(), {})).resolves.toMatchObject({
      audiobookCount: 2,
      totalSeconds: 100,
      noNarratorCount: 1,
      narratorTotal: 1,
      longest: { bookId: 3, title: 'L', seconds: 90 },
    });
  });
});

describe('growth', () => {
  const { service } = makeService();

  it('fills every month to the current one and splits the top formats from Other', () => {
    const result = service.growth(
      [
        { month: '2025-11', format: 'epub', books: 3 },
        { month: '2025-11', format: null, books: 1 },
        { month: '2026-01', format: 'pdf', books: 2 },
        { month: '2026-01', format: 'm4b', books: 2 },
        { month: '2026-01', format: 'cbz', books: 1 },
      ],
      '2026-02',
    );

    expect(result.formats).toEqual(['epub', 'm4b', 'pdf']);
    expect(result.months.map((month) => month.month)).toEqual(['2025-11', '2025-12', '2026-01', '2026-02']);
    expect(result.months[0]).toEqual({ month: '2025-11', added: 4, byFormat: [3, 0, 0, 1] });
    expect(result.months[1]).toEqual({ month: '2025-12', added: 0, byFormat: [0, 0, 0, 0] });
    expect(result.months[2]).toEqual({ month: '2026-01', added: 5, byFormat: [0, 2, 2, 1] });
    expect(result.before).toEqual({ added: 0, byFormat: [0, 0, 0, 0] });
  });

  it('keeps the latest months within the limit and counts the rest before them', () => {
    const result = service.growth(
      [
        { month: '1900-01', format: 'epub', books: 2 },
        { month: '2026-01', format: 'epub', books: 1 },
      ],
      '2026-01',
    );

    expect(result.months).toHaveLength(LIBRARY_STATS_LIMITS.growthMonths);
    expect(result.months.at(-1)!.month).toBe('2026-01');
    expect(result.before).toEqual({ added: 2, byFormat: [2, 0] });
  });

  it('runs to a later month than the current one when a book says so', () => {
    const result = service.growth([{ month: '2026-03', format: null, books: 1 }], '2026-01');
    expect(result.months.map((month) => month.month)).toEqual(['2026-03']);
    expect(result.formats).toEqual([]);
    expect(result.months[0]!.byFormat).toEqual([1]);
  });

  it('is empty with no books', () => {
    expect(service.growth([], '2026-01')).toEqual({ formats: [], before: { added: 0, byFormat: [0] }, months: [] });
  });
});

describe('length curve helpers', () => {
  it.each([
    [395, 20],
    [1, 1],
    [10, 1],
    [1200, 50],
    [20_000, 1000],
    [7, 1],
  ])('splits a span of %d into round steps of %d', (span, step) => {
    expect(lengthCurveStep(span)).toBe(step);
    expect(lengthBinStarts(span, step).length).toBeLessThanOrEqual(LIBRARY_STATS_LIMITS.lengthBins);
  });

  it('never makes more bins than the limit', () => {
    for (let span = 1; span < 100_000; span += 37) {
      const step = lengthCurveStep(span);
      expect(Number.isInteger(step)).toBe(true);
      expect(lengthBinStarts(span, step).length).toBeLessThanOrEqual(LIBRARY_STATS_LIMITS.lengthBins);
    }
    expect(lengthCurveStep(0)).toBe(1);
  });

  it('opens the last bin', () => {
    expect(lengthBinLenses('hours', [0, 2, 4], 2)).toEqual([
      { kind: 'hours', range: { low: 0, high: 2 } },
      { kind: 'hours', range: { low: 2, high: 4 } },
      { kind: 'hours', range: { low: 4, high: null } },
    ]);
  });

  it('lists months across a year end', () => {
    expect(monthsBetween('2025-11', '2026-02')).toEqual(['2025-11', '2025-12', '2026-01', '2026-02']);
    expect(monthsBetween('2026-02', '2026-02')).toEqual(['2026-02']);
  });
});
