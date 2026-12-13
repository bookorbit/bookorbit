import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';

import {
  LIBRARY_STATS_LIMITS,
  METADATA_HEALTH_FIELDS,
  METADATA_HEALTH_GRADES,
  READ_SO_FAR_GROUPS,
  STATISTICS_LANGUAGE_RAW_PREFIX,
  statisticsLanguageKey,
  type LibraryStatsAuthorsResponse,
  type LibraryStatsFormatsResponse,
  type LibraryStatsGenresResponse,
  type LibraryStatsGrowthCounts,
  type LibraryStatsGrowthResponse,
  type LibraryStatsHealthResponse,
  type LibraryStatsLanguage,
  type LibraryStatsLanguagesResponse,
  type LibraryStatsLengthCurve,
  type LibraryStatsLengthResponse,
  type LibraryStatsNarratorsResponse,
  type LibraryStatsOverviewResponse,
  type LibraryStatsPublishedResponse,
  type LibraryStatsPublishersResponse,
  type LibraryStatsReadCounts,
  type LibraryStatsReadResponse,
  type LibraryStatsScoped,
  type LibraryStatsSeriesResponse,
  type LibraryStatsStorageFormat,
  type LibraryStatsStorageResponse,
  type ReadSoFarGroup,
  type StatisticsLens,
} from '@bookorbit/types';

import { BookChangesService } from '../../common/book-changes/book-changes.service';
import { StatsCache } from '../../common/cache/stats-cache';
import { LibraryScopeService } from '../../common/library-scope/library-scope.service';
import { hiddenLibrariesCacheKey } from '../../common/library-visibility/library-visibility';
import { principalCacheKey, type RequestUser } from '../../common/types/request-user';
import { toDateKeyInTimeZone } from '../../common/utils/timezone.utils';
import { BookQueryBuilder } from '../book/book-query-builder.service';
import { BookCoverStore } from '../book-cover-store/book-cover-store.service';
import { SeriesService } from '../series/series.service';
import type { StatisticsFilterQueryDto } from './dto/statistics-filter-query.dto';
import {
  LibraryStatsRepository,
  type HealthLibraryRow,
  type LengthSummary,
  type LibraryStatsScope,
  type MissingCounts,
} from './library-stats.repository';
import { resolveStatisticsLibraryIds, statisticsBooksWhere, statisticsTimeZone } from './library-stats-scope';
import { SECONDS_PER_HOUR } from './statistics-lens.registry';

const LIBRARY_STATS_CACHE_TTL_MS = 300_000;
const LIBRARY_STATS_CACHE_MAX_ENTRIES = 2_000;
/** About this many bins on a length curve; never more than `LIBRARY_STATS_LIMITS.lengthBins`. */
const LENGTH_TARGET_BINS = 20;
/** Steps a length curve may take, in its unit, before scaling by powers of ten. */
const LENGTH_STEP_MULTIPLIERS = [1, 2, 2.5, 5] as const;
const MAX_GENRE_LINKS = (LIBRARY_STATS_LIMITS.genreLinkGenres * (LIBRARY_STATS_LIMITS.genreLinkGenres - 1)) / 2;

type CardResult<T extends LibraryStatsScoped> = Omit<T, 'libraryIds'>;

/**
 * A round step that splits `span` into about {@link LENGTH_TARGET_BINS} bins and never more than
 * `maxBins` once the open-ended last bin is added. Whole units only.
 */
export function lengthCurveStep(span: number, maxBins: number = LIBRARY_STATS_LIMITS.lengthBins): number {
  if (!Number.isFinite(span) || span <= 0) return 1;
  let best = Number.POSITIVE_INFINITY;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let scale = 1; scale <= 1e9; scale *= 10) {
    for (const multiplier of LENGTH_STEP_MULTIPLIERS) {
      const step = multiplier * scale;
      if (!Number.isInteger(step)) continue;
      if (Math.floor(span / step) + 1 > maxBins) continue;
      const distance = Math.abs(span / step - LENGTH_TARGET_BINS);
      if (distance < bestDistance) {
        best = step;
        bestDistance = distance;
      }
    }
    if (span / scale < 1) break;
  }
  return Number.isFinite(best) ? best : 1;
}

/** Bin starts, in units, for a curve whose bins cover `span`: the last one is open-ended. */
export function lengthBinStarts(span: number, step: number): number[] {
  const count = Math.min(LIBRARY_STATS_LIMITS.lengthBins, Math.floor(Math.max(0, span) / step) + 1);
  return Array.from({ length: count }, (_, index) => index * step);
}

/** The lens of each bin, edges in the lens's unit. */
export function lengthBinLenses(kind: 'pages' | 'hours', starts: number[], step: number): StatisticsLens[] {
  return starts.map((low, index) => {
    const range = { low, high: index === starts.length - 1 ? null : low + step };
    return kind === 'pages' ? { kind: 'pages', range } : { kind: 'hours', range };
  });
}

/** Every `YYYY-MM` from `first` to `last`, inclusive. */
export function monthsBetween(first: string, last: string): string[] {
  const months: string[] = [];
  let year = Number(first.slice(0, 4));
  let month = Number(first.slice(5, 7));
  const endYear = Number(last.slice(0, 4));
  const endMonth = Number(last.slice(5, 7));
  while (year < endYear || (year === endYear && month <= endMonth)) {
    months.push(`${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`);
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return months;
}

function roundOrNull(value: number | null): number | null {
  return value === null ? null : Math.round(value);
}

function emptyMissing(): MissingCounts {
  return Object.fromEntries(METADATA_HEALTH_FIELDS.map((field) => [field, 0])) as MissingCounts;
}

/**
 * The Library Stats tab's cards. Each answer is aggregated in SQL over the reader's Statistics
 * libraries and cached for five minutes per reader and scope; a book change drops the cache, a
 * reader's own change (a status) drops only theirs.
 */
@Injectable()
export class LibraryStatsService implements OnModuleInit, OnModuleDestroy {
  private readonly cache = new StatsCache({ ttlMs: LIBRARY_STATS_CACHE_TTL_MS, maxEntries: LIBRARY_STATS_CACHE_MAX_ENTRIES });
  private stopListening: (() => void) | null = null;

  constructor(
    private readonly repo: LibraryStatsRepository,
    private readonly libraryScope: LibraryScopeService,
    private readonly queryBuilder: BookQueryBuilder,
    private readonly seriesService: SeriesService,
    private readonly coverStore: BookCoverStore,
    private readonly bookChanges: BookChangesService,
  ) {}

  onModuleInit(): void {
    this.stopListening = this.bookChanges.listen((change) => {
      if ('userId' in change) this.cache.clearForScope(String(change.userId));
      else this.cache.clear();
    });
  }

  onModuleDestroy(): void {
    this.stopListening?.();
    this.stopListening = null;
  }

  getOverview(user: RequestUser, query: StatisticsFilterQueryDto): Promise<LibraryStatsOverviewResponse> {
    const today = toDateKeyInTimeZone(new Date(), statisticsTimeZone(user));
    return this.card('overview', user, query, { today }, async (scope): Promise<CardResult<LibraryStatsOverviewResponse>> => {
      const row = await this.repo.overview(scope, `${today.slice(0, 4)}-01-01`);
      return {
        books: row.books,
        addedThisYear: row.addedThisYear,
        storageBytes: row.storageBytes,
        authors: row.authors,
        series: row.series,
        publishers: row.publishers,
        medianScore: roundOrNull(row.medianScore),
        lowScoreCount: row.lowScoreCount,
      };
    });
  }

  getHealth(user: RequestUser, query: StatisticsFilterQueryDto): Promise<LibraryStatsHealthResponse> {
    return this.card('health', user, query, {}, async (scope): Promise<CardResult<LibraryStatsHealthResponse>> => {
      const [rows, median] = await Promise.all([this.repo.healthByLibrary(scope), this.repo.medianScore(scope)]);
      const sorted = rows
        .filter((row) => row.total > 0)
        .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name) || a.libraryId - b.libraryId);
      const listed = sorted.slice(0, LIBRARY_STATS_LIMITS.healthLibraries);
      const sum = (pick: (row: HealthLibraryRow) => number) => rows.reduce((total, row) => total + pick(row), 0);
      const missing = emptyMissing();
      for (const field of METADATA_HEALTH_FIELDS) missing[field] = sum((row) => row.missing[field]);
      return {
        totalBooks: sum((row) => row.total),
        medianScore: roundOrNull(median),
        unscoredCount: sum((row) => row.unscored),
        grades: METADATA_HEALTH_GRADES.map(({ grade, low, high }) => ({ grade, low, high, books: sum((row) => row.grades[grade]) })),
        freshness: {
          never: sum((row) => row.freshness.never),
          recent: sum((row) => row.freshness.recent),
          stale: sum((row) => row.freshness.stale),
        },
        missing,
        libraries: listed.map((row) => ({ libraryId: row.libraryId, name: row.name, totalBooks: row.total, missing: row.missing })),
        moreLibraries: sorted.length - listed.length,
        filesMissing: sum((row) => row.filesMissing),
      };
    });
  }

  getFormats(user: RequestUser, query: StatisticsFilterQueryDto): Promise<LibraryStatsFormatsResponse> {
    return this.card('formats', user, query, {}, async (scope): Promise<CardResult<LibraryStatsFormatsResponse>> => {
      const [libraries, links] = await Promise.all([this.repo.booksByLibrary(scope), this.repo.formatsByLibrary(scope)]);
      const formats = new Map<string, { format: string; books: number; bytes: number }>();
      for (const link of links) {
        const entry = formats.get(link.format) ?? { format: link.format, books: 0, bytes: 0 };
        entry.books += link.books;
        entry.bytes += link.bytes;
        formats.set(link.format, entry);
      }
      const sortedLibraries = libraries
        .filter((library) => library.books > 0)
        .sort((a, b) => b.books - a.books || a.name.localeCompare(b.name) || a.libraryId - b.libraryId);
      const listed = sortedLibraries.slice(0, LIBRARY_STATS_LIMITS.formatLibraries);
      const listedIds = new Set(listed.map((library) => library.libraryId));
      return {
        totalBooks: libraries.reduce((total, library) => total + library.books, 0),
        formats: [...formats.values()].sort((a, b) => b.books - a.books || b.bytes - a.bytes || a.format.localeCompare(b.format)),
        libraries: listed,
        moreLibraries: sortedLibraries.length - listed.length,
        links: links
          .filter((link) => listedIds.has(link.libraryId))
          .sort((a, b) => a.libraryId - b.libraryId || b.books - a.books || a.format.localeCompare(b.format))
          .map(({ libraryId, format, books }) => ({ libraryId, format, books })),
      };
    });
  }

  getStorage(user: RequestUser, query: StatisticsFilterQueryDto): Promise<LibraryStatsStorageResponse> {
    return this.card('storage', user, query, {}, async (scope): Promise<CardResult<LibraryStatsStorageResponse>> => {
      const [totalBytes, topRows, biggestRows] = await Promise.all([
        this.repo.totalBytes(scope),
        this.repo.storageTopBooks(scope, LIBRARY_STATS_LIMITS.storageBooksPerFormat),
        this.repo.biggestBooks(scope, LIBRARY_STATS_LIMITS.biggestBooks),
      ]);
      const formats = new Map<string, LibraryStatsStorageFormat>();
      for (const row of topRows) {
        const entry = formats.get(row.format) ?? { format: row.format, bytes: row.formatBytes, topBooks: [], restBytes: row.formatBytes };
        entry.topBooks.push({ bookId: row.bookId, title: row.title, bytes: row.bytes });
        entry.restBytes -= row.bytes;
        formats.set(row.format, entry);
      }
      const ids = biggestRows.map((row) => row.bookId);
      const [authorNames, coverVersions] = await Promise.all([this.repo.authorNames(ids), this.coverStore.versionsFor(ids)]);
      const sortedFormats = [...formats.values()].sort((a, b) => b.bytes - a.bytes || a.format.localeCompare(b.format));
      return {
        totalBytes,
        formats: sortedFormats,
        otherBytes: Math.max(0, totalBytes - sortedFormats.reduce((total, format) => total + format.bytes, 0)),
        biggest: biggestRows.map((row) => ({
          bookId: row.bookId,
          title: row.title,
          authors: authorNames.get(row.bookId) ?? [],
          format: row.format,
          bytes: row.bytes,
          hasCover: row.hasCover,
          coverVersion: coverVersions.get(row.bookId) ?? null,
          ...(row.issue ? { issue: row.issue, seriesName: row.seriesName } : {}),
        })),
      };
    });
  }

  getGenres(user: RequestUser, query: StatisticsFilterQueryDto): Promise<LibraryStatsGenresResponse> {
    return this.card('genres', user, query, {}, async (scope): Promise<CardResult<LibraryStatsGenresResponse>> => {
      const [summary, top] = await Promise.all([this.repo.genreSummary(scope), this.repo.topGenres(scope, LIBRARY_STATS_LIMITS.genres)]);
      const linkIds = top.genres.slice(0, LIBRARY_STATS_LIMITS.genreLinkGenres).map((genre) => genre.id);
      const pairs = await this.repo.genrePairs(scope, linkIds);
      return {
        totalBooks: summary.books,
        genres: top.genres,
        genreTotal: top.total,
        noGenreCount: summary.noGenre,
        links: pairs.slice(0, MAX_GENRE_LINKS).map((pair) => ({ genreIds: [pair.low, pair.high], books: pair.books })),
      };
    });
  }

  getSeries(user: RequestUser, query: StatisticsFilterQueryDto): Promise<LibraryStatsSeriesResponse> {
    return this.card('series', user, query, {}, async (_scope, libraryIds): Promise<CardResult<LibraryStatsSeriesResponse>> => {
      const page = await this.seriesService.findPageForLibraries(user, libraryIds, {
        kind: 'books',
        sort: 'bookCount',
        order: 'desc',
        page: 0,
        size: LIBRARY_STATS_LIMITS.series,
      });
      return {
        total: page.facets.all,
        withGaps: page.facets.hasGaps,
        series: page.items.map((item) => ({
          id: item.id,
          name: item.name,
          books: item.bookCount,
          missingCount: item.gapCount,
          ladder: item.volumes.slice(0, LIBRARY_STATS_LIMITS.seriesLadder).map((slot) => ({ index: slot.index, status: slot.status })),
          truncated: item.volumesTruncated || item.volumes.length > LIBRARY_STATS_LIMITS.seriesLadder,
        })),
      };
    });
  }

  getPublished(user: RequestUser, query: StatisticsFilterQueryDto): Promise<LibraryStatsPublishedResponse> {
    return this.card('published', user, query, {}, async (scope): Promise<CardResult<LibraryStatsPublishedResponse>> => {
      const result = await this.repo.publishedYears(scope);
      return { totalBooks: result.books, years: result.years, unknownCount: result.unknown };
    });
  }

  getLength(user: RequestUser, query: StatisticsFilterQueryDto): Promise<LibraryStatsLengthResponse> {
    return this.card('length', user, query, {}, async (scope): Promise<CardResult<LibraryStatsLengthResponse>> => {
      const summary = await this.repo.lengthSummary(scope);
      const pageStep = lengthCurveStep(Math.ceil(summary.pages.p99 ?? 0));
      const hourStep = lengthCurveStep(Math.ceil((summary.listening.p99 ?? 0) / SECONDS_PER_HOUR));
      const pageStarts = summary.pages.measured > 0 ? lengthBinStarts(Math.ceil(summary.pages.p99 ?? 0), pageStep) : [];
      const hourStarts = summary.listening.measured > 0 ? lengthBinStarts(Math.ceil((summary.listening.p99 ?? 0) / SECONDS_PER_HOUR), hourStep) : [];
      const pageLenses = lengthBinLenses('pages', pageStarts, pageStep);
      const hourLenses = lengthBinLenses('hours', hourStarts, hourStep);
      const counts = await this.repo.countLenses(scope, [...pageLenses, ...hourLenses]);
      return {
        pages: this.lengthCurve(summary.pages, pageStep, pageStarts, counts.slice(0, pageLenses.length), 1),
        pagesUnknown: summary.pagesUnknown,
        listening: this.lengthCurve(summary.listening, hourStep, hourStarts, counts.slice(pageLenses.length), SECONDS_PER_HOUR),
      };
    });
  }

  getLanguages(user: RequestUser, query: StatisticsFilterQueryDto): Promise<LibraryStatsLanguagesResponse> {
    return this.card('languages', user, query, {}, async (scope): Promise<CardResult<LibraryStatsLanguagesResponse>> => {
      const spellings = await this.repo.languageSpellings(scope);
      const byKey = new Map<string, { books: number; spellings: Map<string, number> }>();
      const noneSpellings: string[] = [];
      for (const { spelling, books } of spellings) {
        const key = statisticsLanguageKey(spelling);
        if (key === null) {
          noneSpellings.push(spelling);
          continue;
        }
        const entry = byKey.get(key) ?? { books: 0, spellings: new Map<string, number>() };
        entry.books += books;
        entry.spellings.set(spelling, (entry.spellings.get(spelling) ?? 0) + books);
        byKey.set(key, entry);
      }
      // Counted with the lens the "no language" link opens, over the same spellings it resolves.
      const summary = await this.repo.bookCount(
        { ...scope, lens: { ...scope.lens, languageSpellings: noneSpellings } },
        { kind: 'language', key: null },
      );
      const languages: LibraryStatsLanguage[] = [...byKey.entries()]
        .map(([key, entry]) => ({
          key,
          spelling: key.startsWith(STATISTICS_LANGUAGE_RAW_PREFIX) ? this.commonestSpelling(entry.spellings) : null,
          books: entry.books,
        }))
        .sort((a, b) => b.books - a.books || a.key.localeCompare(b.key));
      return {
        totalBooks: summary.books,
        languages: languages.slice(0, LIBRARY_STATS_LIMITS.languages),
        languageTotal: languages.length,
        noLanguageCount: summary.matching,
        spellingCount: spellings.length - noneSpellings.length,
      };
    });
  }

  getNarrators(user: RequestUser, query: StatisticsFilterQueryDto): Promise<LibraryStatsNarratorsResponse> {
    return this.card('narrators', user, query, {}, async (scope): Promise<CardResult<LibraryStatsNarratorsResponse>> => {
      const [audio, top] = await Promise.all([this.repo.audioSummary(scope), this.repo.topNarrators(scope, LIBRARY_STATS_LIMITS.narrators)]);
      return {
        audiobookCount: audio.audiobooks,
        totalSeconds: audio.seconds,
        longest: audio.longest,
        narrators: top.narrators,
        narratorTotal: top.total,
        noNarratorCount: audio.noNarrator,
      };
    });
  }

  getRead(user: RequestUser, query: StatisticsFilterQueryDto): Promise<LibraryStatsReadResponse> {
    return this.card('read', user, query, {}, async (scope): Promise<CardResult<LibraryStatsReadResponse>> => {
      const rows = await this.repo.readGroupsByLibrary(scope);
      const counts = this.emptyReadCounts();
      const perLibrary = new Map<number, LibraryStatsReadCounts & { libraryId: number; name: string }>();
      for (const row of rows) {
        const library = perLibrary.get(row.libraryId) ?? { libraryId: row.libraryId, name: row.name, ...this.emptyReadCounts() };
        this.addReadCount(library, row.group, row.books);
        this.addReadCount(counts, row.group, row.books);
        perLibrary.set(row.libraryId, library);
      }
      const sorted = [...perLibrary.values()]
        .filter((library) => library.total > 0)
        .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name) || a.libraryId - b.libraryId);
      const listed = sorted.slice(0, LIBRARY_STATS_LIMITS.readLibraries);
      return { counts, libraries: listed, moreLibraries: sorted.length - listed.length };
    });
  }

  getAuthors(user: RequestUser, query: StatisticsFilterQueryDto): Promise<LibraryStatsAuthorsResponse> {
    return this.card('authors', user, query, {}, async (scope): Promise<CardResult<LibraryStatsAuthorsResponse>> => {
      const top = await this.repo.topAuthors(scope, LIBRARY_STATS_LIMITS.authors);
      return { authors: top.authors, authorTotal: top.total, singleBookAuthors: top.single };
    });
  }

  getPublishers(user: RequestUser, query: StatisticsFilterQueryDto): Promise<LibraryStatsPublishersResponse> {
    return this.card('publishers', user, query, {}, async (scope): Promise<CardResult<LibraryStatsPublishersResponse>> => {
      const top = await this.repo.topPublishers(scope, LIBRARY_STATS_LIMITS.publishers);
      return { totalBooks: top.books, publishers: top.publishers, publisherTotal: top.total, noPublisherCount: top.none };
    });
  }

  getGrowth(user: RequestUser, query: StatisticsFilterQueryDto): Promise<LibraryStatsGrowthResponse> {
    const today = toDateKeyInTimeZone(new Date(), statisticsTimeZone(user));
    return this.card('growth', user, query, { month: today.slice(0, 7) }, async (scope): Promise<CardResult<LibraryStatsGrowthResponse>> => {
      const rows = await this.repo.addedByMonthAndFormat(scope);
      return this.growth(rows, today.slice(0, 7));
    });
  }

  /** Assembles the growth card from per-month, per-format counts. */
  growth(rows: { month: string; format: string | null; books: number }[], currentMonth: string): CardResult<LibraryStatsGrowthResponse> {
    const formatTotals = new Map<string, number>();
    for (const row of rows) if (row.format !== null) formatTotals.set(row.format, (formatTotals.get(row.format) ?? 0) + row.books);
    const formats = [...formatTotals.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, LIBRARY_STATS_LIMITS.growthFormats)
      .map(([format]) => format);
    const slot = (format: string | null) => {
      const index = format === null ? -1 : formats.indexOf(format);
      return index === -1 ? formats.length : index;
    };
    const empty = (): LibraryStatsGrowthCounts => ({ added: 0, byFormat: Array.from({ length: formats.length + 1 }, () => 0) });
    if (rows.length === 0) return { formats, before: empty(), months: [] };

    const monthKeys = rows.map((row) => row.month).sort();
    const lastMonth = monthKeys[monthKeys.length - 1]! > currentMonth ? monthKeys[monthKeys.length - 1]! : currentMonth;
    const allMonths = monthsBetween(monthKeys[0]!, lastMonth);
    const shown = allMonths.slice(-LIBRARY_STATS_LIMITS.growthMonths);
    const firstShown = shown[0]!;
    const months = new Map(shown.map((month) => [month, { month, ...empty() }]));
    const before = empty();
    for (const row of rows) {
      const target = row.month < firstShown ? before : months.get(row.month);
      if (!target) continue;
      target.added += row.books;
      target.byFormat[slot(row.format)]! += row.books;
    }
    return { formats, before, months: [...months.values()] };
  }

  private lengthCurve(summary: LengthSummary, stepUnits: number, starts: number[], counts: number[], unit: number): LibraryStatsLengthCurve {
    if (summary.measured === 0) return { count: 0, step: stepUnits * unit, bins: [], median: null, p25: null, p75: null };
    return {
      count: summary.measured,
      step: stepUnits * unit,
      bins: starts.map((start, index) => ({ start: start * unit, books: counts[index] ?? 0 })),
      median: roundOrNull(summary.median),
      p25: roundOrNull(summary.p25),
      p75: roundOrNull(summary.p75),
    };
  }

  private commonestSpelling(spellings: Map<string, number>): string | null {
    let best: string | null = null;
    let bestBooks = -1;
    for (const [spelling, books] of spellings) {
      if (books > bestBooks || (books === bestBooks && best !== null && spelling.localeCompare(best) < 0)) {
        best = spelling;
        bestBooks = books;
      }
    }
    return best;
  }

  private emptyReadCounts(): LibraryStatsReadCounts {
    return { finished: 0, reading: 0, paused: 0, notStarted: 0, total: 0 };
  }

  private addReadCount(counts: LibraryStatsReadCounts, group: ReadSoFarGroup, books: number): void {
    const field: Record<ReadSoFarGroup, Exclude<keyof LibraryStatsReadCounts, 'total'>> = {
      finished: 'finished',
      reading: 'reading',
      paused: 'paused',
      'not-started': 'notStarted',
    };
    if (!READ_SO_FAR_GROUPS.includes(group)) return;
    counts[field[group]] += books;
    counts.total += books;
  }

  /**
   * One card, cached per reader on everything that changes its answer: the libraries asked for, the
   * libraries hidden from Statistics, content filters, the reader's zone and anything the card adds.
   * The libraries are resolved inside the load, so a cache hit costs no lookup.
   */
  private card<T extends LibraryStatsScoped>(
    card: string,
    user: RequestUser,
    query: StatisticsFilterQueryDto,
    extraKey: Record<string, string>,
    load: (scope: LibraryStatsScope, libraryIds: number[]) => Promise<CardResult<T>>,
  ): Promise<T> {
    const timeZone = statisticsTimeZone(user);
    const key = JSON.stringify({
      card,
      su: user.isSuperuser,
      libraryIds: [...new Set(query.libraryIds ?? [])].sort((a, b) => a - b),
      hidden: hiddenLibrariesCacheKey(user, 'stats'),
      contentFilters: user.isSuperuser ? null : this.normalizeContentFilters(user.contentFilters),
      timeZone,
      ...extraKey,
    });
    return this.cache.get(String(user.id), principalCacheKey(user, key), async () => {
      const libraryIds = await resolveStatisticsLibraryIds(this.libraryScope, user, query.libraryIds);
      const scope: LibraryStatsScope = {
        where: statisticsBooksWhere(this.queryBuilder, user, libraryIds),
        lens: { userId: user.id, timeZone },
      };
      const result = await load(scope, libraryIds);
      return { ...result, libraryIds } as T;
    });
  }

  private normalizeContentFilters(contentFilters: RequestUser['contentFilters']) {
    const sorted = (ids: number[] | undefined) => [...new Set(ids ?? [])].sort((a, b) => a - b);
    return {
      includeTagIds: sorted(contentFilters.includeTagIds),
      excludeTagIds: sorted(contentFilters.excludeTagIds),
      includeGenreIds: sorted(contentFilters.includeGenreIds),
      excludeGenreIds: sorted(contentFilters.excludeGenreIds),
      exemptRequestsFromUserId: contentFilters.exemptRequestsFromUserId ?? null,
    };
  }
}
