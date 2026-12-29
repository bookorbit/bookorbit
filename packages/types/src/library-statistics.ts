import type { ReadStatus } from "./book";
import { languageSubtagOf } from "./language";
import type { BookIssue } from "./periodical";
import type { SeriesVolumeStatus } from "./series";
import type { SeriesIndex } from "./series-index";
import type { LibraryStatisticsChartId } from "./statistics";

/**
 * The web's Library Stats tab (`/statistics?tab=library`): a band and 13 cards, one route each.
 *
 * Every card is `GET /api/v1/statistics/<route>` (see `LIBRARY_STATS_ROUTES`) and takes the
 * `libraryIds` filter exactly as the older statistics routes do: repeated `libraryIds=<id>`
 * parameters, and none for "all libraries", which leaves out libraries the reader hides from
 * Statistics. An explicit id still counts a hidden library. Every answer is scoped to the libraries
 * the reader can see and names the ones it covered in `libraryIds`, so a link built from a card can
 * carry the same set.
 *
 * Counting rules every card follows:
 * - Every book counts, each linked edition on its own.
 * - A blank string (null, empty or only whitespace) counts as missing.
 * - A page count or listening length counts only when it is over zero.
 * - Series membership comes from the membership table.
 * - Months and years are in the reader's own time zone, the one My Reading uses.
 * - Formats are lower-case file formats as stored (`epub`, `m4b`); the client upper-cases them.
 * - An audiobook is a book with a listening length (a duration over zero seconds).
 *
 * A count that stands for a set of books names, in its doc comment, the lens that lists exactly
 * those books (see `StatisticsLens`). The lens and the card count come from one SQL condition on the
 * server, so the two always agree.
 */

// ---------- routes ----------

/** Route segment of each card under the `statistics` controller: `GET /api/v1/statistics/<segment>`. */
export const LIBRARY_STATS_ROUTES = {
  overview: "library-overview",
  health: "library-health",
  formats: "library-formats",
  storage: "library-storage",
  genres: "library-genres",
  series: "library-series",
  published: "library-published",
  length: "library-length",
  languages: "library-languages",
  narrators: "library-narrators",
  read: "library-read",
  authors: "library-authors",
  publishers: "library-publishers",
  growth: "library-growth",
} as const;

export type LibraryStatsCard = keyof typeof LIBRARY_STATS_ROUTES;
export type LibraryStatsRoute = (typeof LIBRARY_STATS_ROUTES)[LibraryStatsCard];

/** The card each Library Stats chart id draws. */
export const LIBRARY_STATS_CHART_CARDS: Record<LibraryStatisticsChartId, LibraryStatsCard> = {
  "library-overview": "overview",
  "metadata-health": "health",
  "library-formats": "formats",
  "library-storage": "storage",
  "library-genres": "genres",
  "library-series": "series",
  "publication-years": "published",
  "book-length": "length",
  "library-languages": "languages",
  "library-narrators": "narrators",
  "read-so-far": "read",
  "library-authors": "authors",
  "library-publishers": "publishers",
  "library-growth": "growth",
};

/** What each card route answers, for a typed fetch keyed by card. */
export interface LibraryStatsResponses {
  overview: LibraryStatsOverviewResponse;
  health: LibraryStatsHealthResponse;
  formats: LibraryStatsFormatsResponse;
  storage: LibraryStatsStorageResponse;
  genres: LibraryStatsGenresResponse;
  series: LibraryStatsSeriesResponse;
  published: LibraryStatsPublishedResponse;
  length: LibraryStatsLengthResponse;
  languages: LibraryStatsLanguagesResponse;
  narrators: LibraryStatsNarratorsResponse;
  read: LibraryStatsReadResponse;
  authors: LibraryStatsAuthorsResponse;
  publishers: LibraryStatsPublishersResponse;
  growth: LibraryStatsGrowthResponse;
}

/**
 * The books behind a clicked number. Both are `POST /api/v1/statistics/<segment>` and take the lens
 * and the libraries in the query string (`?lens=<lens>&libraryIds=1&libraryIds=2`, library ids as
 * for the card routes). The body is the usual list body: `BookQuery` for the list, answered with
 * `BooksPage`, and `JumpBucketsQuery` for the jump rail, answered with `JumpBucketsResponse`. The
 * list keeps every linked edition on its own, so its total equals the number clicked. A lens that
 * does not parse is a 400.
 */
export const STATISTICS_BOOKS_QUERY_ROUTE = "books/query";
export const STATISTICS_BOOKS_JUMP_BUCKETS_ROUTE = "books/jump-buckets";
export const STATISTICS_LENS_PARAM = "lens";
export const STATISTICS_LIBRARY_IDS_PARAM = "libraryIds";

// ---------- bounds ----------

/** How many rows each card carries at most. */
export const LIBRARY_STATS_LIMITS = {
  /** Libraries in the health card's by-library grid. */
  healthLibraries: 50,
  /** Libraries on the formats card's flow. */
  formatLibraries: 50,
  /** Biggest books named inside each format on the storage card. */
  storageBooksPerFormat: 7,
  /** The storage card's "Biggest 50" list. */
  biggestBooks: 50,
  /** Genres on the genres card. */
  genres: 12,
  /** Genres whose pairings the genres card reports: the largest this many. */
  genreLinkGenres: 10,
  /** Series on the series card. */
  series: 50,
  /** Positions of each series' ladder on the series card. */
  seriesLadder: 24,
  /** Languages on the languages card. */
  languages: 20,
  /** Narrators on the narrators card. */
  narrators: 10,
  /** Libraries on the read-so-far card. */
  readLibraries: 50,
  /** Authors on the authors card. */
  authors: 25,
  /** Publishers on the publishers card. */
  publishers: 10,
  /** Formats the growth card names; the rest are Other. */
  growthFormats: 3,
  /** Months on the growth card. */
  growthMonths: 1200,
  /** Bins on each length curve. */
  lengthBins: 30,
} as const;

// ---------- shared vocabulary ----------

/**
 * Details the health card checks, in the radar's order. A book is missing:
 * - `cover`: no cover image (the book card's `hasCover` is false);
 * - `authors`: no author linked;
 * - `description`: a blank description;
 * - `genres`: no genre linked;
 * - `publisher`: a blank publisher;
 * - `year`: no publication year;
 * - `language`: a blank language;
 * - `isbn`: both ISBN-13 and ISBN-10 blank;
 * - `pages`: no page count over zero.
 * Rating is deliberately not one of them.
 */
export const METADATA_HEALTH_FIELDS = ["cover", "authors", "description", "genres", "publisher", "year", "language", "isbn", "pages"] as const;
export type MetadataHealthField = (typeof METADATA_HEALTH_FIELDS)[number];

/** Score grades, best first. Bounds are inclusive. */
export const METADATA_HEALTH_GRADES = [
  { grade: "excellent", low: 90, high: 100 },
  { grade: "great", low: 80, high: 89 },
  { grade: "good", low: 60, high: 79 },
  { grade: "fair", low: 40, high: 59 },
  { grade: "poor", low: 0, high: 39 },
] as const;
export type MetadataHealthGrade = (typeof METADATA_HEALTH_GRADES)[number]["grade"];

/** The grade a metadata score falls in, or null for a book with no score. */
export function metadataHealthGradeOf(score: number | null | undefined): MetadataHealthGrade | null {
  if (score == null || !Number.isFinite(score)) return null;
  return METADATA_HEALTH_GRADES.find((g) => score >= g.low)?.grade ?? "poor";
}

/** Scores under this count as low on the band. Lens: `score:0-49`. */
export const LIBRARY_STATS_LOW_SCORE = 50;

/**
 * How long ago a book's metadata was last fetched from a provider: `never`, `recent` (within the last
 * six calendar months, `now() - interval '6 months'`) or `stale` (fetched, longer ago).
 */
export const METADATA_FETCH_AGES = ["never", "recent", "stale"] as const;
export type MetadataFetchAge = (typeof METADATA_FETCH_AGES)[number];
export const METADATA_RECENT_FETCH_MONTHS = 6;

/** The reader's reading-status groups on the read-so-far card. */
export const READ_SO_FAR_GROUPS = ["finished", "reading", "paused", "not-started"] as const;
export type ReadSoFarGroup = (typeof READ_SO_FAR_GROUPS)[number];

/** The statuses in each group. A book with no status row for the reader is `not-started` too. */
export const READ_SO_FAR_GROUP_STATUSES: Record<ReadSoFarGroup, readonly ReadStatus[]> = {
  finished: ["read", "skimmed"],
  reading: ["reading", "rereading"],
  paused: ["on_hold", "abandoned"],
  "not-started": ["unread", "want_to_read"],
};

export function readSoFarGroupOf(status: ReadStatus | null | undefined): ReadSoFarGroup {
  if (status == null) return "not-started";
  return READ_SO_FAR_GROUPS.find((group) => READ_SO_FAR_GROUP_STATUSES[group].includes(status)) ?? "not-started";
}

/** Marks a language key that is a stored spelling rather than a language code. */
export const STATISTICS_LANGUAGE_RAW_PREFIX = "raw:";

/** The ISO 639 code for an undetermined language, which says no more than a blank value does. */
export const STATISTICS_UNDETERMINED_LANGUAGE = "und";

/**
 * The key a stored language value folds under on the languages card, or null when it names no
 * language: a blank value, or one whose language subtag is `und` (`und`, `UND`, `und-Latn`).
 *
 * A value that names a language folds to its language subtag, two or three lower-case letters:
 * `EN`, `en-US`, `en_GB`, `eng` and `English` are all `en`. Any other value keeps its own spelling,
 * trimmed and lower-cased, behind `STATISTICS_LANGUAGE_RAW_PREFIX` (`raw:klingon`). The server folds
 * with this function, so the card and the `language:` lens agree on every spelling, and a value that
 * folds to null counts under `language:none` with the blank ones.
 */
export function statisticsLanguageKey(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  const tag = trimmed.replace(/_/g, "-");
  if (tag.split("-")[0]!.toLowerCase() === STATISTICS_UNDETERMINED_LANGUAGE) return null;
  return languageSubtagOf(tag) ?? STATISTICS_LANGUAGE_RAW_PREFIX + trimmed.toLowerCase();
}

/** Every card answer names the libraries its numbers cover, ascending. */
export interface LibraryStatsScoped {
  /** The libraries counted, after access and the Statistics visibility setting, ascending. */
  libraryIds: number[];
}

// ---------- band ----------

/** The "Your library" band. */
export interface LibraryStatsOverviewResponse extends LibraryStatsScoped {
  books: number;
  /** Books added since 1 January of the current year. */
  addedThisYear: number;
  /** Every file of every book, covers and sidecars included. */
  storageBytes: number;
  /** Distinct authors on the books. */
  authors: number;
  /** Distinct series with a member among the books. */
  series: number;
  /** Distinct non-blank publisher names, trimmed; equals the publishers card's `publisherTotal`. */
  publishers: number;
  /** 0 to 100, rounded; null when no book has a score. */
  medianScore: number | null;
  /** Books scoring under `LIBRARY_STATS_LOW_SCORE`. Lens: `score:0-49`. */
  lowScoreCount: number;
}

// ---------- metadata health ----------

export interface LibraryStatsGradeCount {
  grade: MetadataHealthGrade;
  /** Inclusive bounds, as in `METADATA_HEALTH_GRADES`. Lens: `score:<low>-<high>`. */
  low: number;
  high: number;
  books: number;
}

/** Books missing each detail. Lens: `missing:<field>`. */
export type LibraryStatsMissingCounts = Record<MetadataHealthField, number>;

export interface LibraryStatsHealthLibrary {
  libraryId: number;
  name: string;
  totalBooks: number;
  /** Lens: `missing:<field>` with this library alone in `libraryIds`. */
  missing: LibraryStatsMissingCounts;
}

export interface LibraryStatsHealthResponse extends LibraryStatsScoped {
  totalBooks: number;
  /** 0 to 100, rounded; null when no book has a score. */
  medianScore: number | null;
  /** Books with no score yet; in no grade. */
  unscoredCount: number;
  /** All five grades, best first, zeros included. */
  grades: LibraryStatsGradeCount[];
  /** Lens: `fetched:<age>`. */
  freshness: Record<MetadataFetchAge, number>;
  missing: LibraryStatsMissingCounts;
  /** Libraries that hold books, most books first, at most `LIBRARY_STATS_LIMITS.healthLibraries`. */
  libraries: LibraryStatsHealthLibrary[];
  /** Libraries with books left out of `libraries` by the limit. */
  moreLibraries: number;
  /** Books whose files are missing on disk. Lens: `files:missing`. */
  filesMissing: number;
}

// ---------- formats ----------

export interface LibraryStatsFormat {
  /** Lower-case. Lens: `format:<format>`. */
  format: string;
  /** Books holding at least one content file in the format. A book in two formats counts in both. */
  books: number;
  /** Size of the content files in the format. */
  bytes: number;
}

export interface LibraryStatsLibraryBooks {
  libraryId: number;
  name: string;
  books: number;
}

/** Books one library holds in one format, counted as in `LibraryStatsFormat.books`. */
export interface LibraryStatsFormatLink {
  libraryId: number;
  format: string;
  books: number;
}

export interface LibraryStatsFormatsResponse extends LibraryStatsScoped {
  totalBooks: number;
  /** Every format with content files, most books first. */
  formats: LibraryStatsFormat[];
  /** Libraries that hold books, most books first, at most `LIBRARY_STATS_LIMITS.formatLibraries`. */
  libraries: LibraryStatsLibraryBooks[];
  moreLibraries: number;
  /** One per listed library and format it holds; links of unlisted libraries are left out. */
  links: LibraryStatsFormatLink[];
}

// ---------- storage ----------

export interface LibraryStatsStorageBook {
  bookId: number;
  title: string | null;
  /** The book's content files in this format. */
  bytes: number;
}

export interface LibraryStatsStorageFormat {
  /** Lower-case. */
  format: string;
  /** Content files in the format; `topBooks` plus `restBytes`. */
  bytes: number;
  /** Books with the most bytes in the format, biggest first, at most `LIBRARY_STATS_LIMITS.storageBooksPerFormat`. */
  topBooks: LibraryStatsStorageBook[];
  /** The format's bytes outside `topBooks`. */
  restBytes: number;
}

export interface LibraryStatsBiggestBook {
  bookId: number;
  title: string | null;
  /** Author names in display order. */
  authors: string[];
  /** Lower-case format of the primary file, or null when the book has none. */
  format: string | null;
  /** Every file of the book. */
  bytes: number;
  hasCover: boolean;
  coverVersion: string | null;
  /** The issue this book is of the magazine in `seriesName`. Both absent for any other book. */
  issue?: BookIssue;
  seriesName?: string;
}

export interface LibraryStatsStorageResponse extends LibraryStatsScoped {
  /** Every file of every book; equals the band's `storageBytes`. */
  totalBytes: number;
  /** Every format with content files, most bytes first. */
  formats: LibraryStatsStorageFormat[];
  /** `totalBytes` outside `formats`: covers, sidecars, supplements, files of no known format. */
  otherBytes: number;
  /** Biggest books by `bytes`, at most `LIBRARY_STATS_LIMITS.biggestBooks`. Each opens its book page. */
  biggest: LibraryStatsBiggestBook[];
}

// ---------- genres ----------

export interface LibraryStatsGenre {
  /** Opens the genre page. */
  id: number;
  name: string;
  /** Books carrying the genre. */
  books: number;
}

/** Books carrying both genres. */
export interface LibraryStatsGenreLink {
  /** The lower id first. */
  genreIds: [number, number];
  books: number;
}

export interface LibraryStatsGenresResponse extends LibraryStatsScoped {
  totalBooks: number;
  /** Most books first, then by name, at most `LIBRARY_STATS_LIMITS.genres`. */
  genres: LibraryStatsGenre[];
  /** Distinct genres on the books. */
  genreTotal: number;
  /** Lens: `genre:none`. */
  noGenreCount: number;
  /**
   * Every pair among the first `LIBRARY_STATS_LIMITS.genreLinkGenres` of `genres` that shares a book,
   * most books first: at most 45.
   */
  links: LibraryStatsGenreLink[];
}

// ---------- series ----------

export interface LibraryStatsSeriesSlot {
  /** The whole series number, or null for a book numbered between two of them or not at all. */
  index: number | null;
  /** The number of a book `index` cannot hold, such as "3.1". */
  seriesIndex?: SeriesIndex;
  /** `missing` is a number the series should have and the libraries lack. */
  status: SeriesVolumeStatus;
}

export interface LibraryStatsSeries {
  /** Opens the series page. */
  id: number;
  name: string;
  /** Books in the series, each linked edition on its own. */
  books: number;
  /** Missing numbers, uncapped: the Series page's `gapCount`. */
  missingCount: number;
  /**
   * The start of the Series page's volume ladder, in its order (missing numbers and decimals in place,
   * unnumbered books last), at most `LIBRARY_STATS_LIMITS.seriesLadder` positions.
   */
  ladder: LibraryStatsSeriesSlot[];
  /** The ladder goes on past `ladder`, or the series could not be read in full and `ladder` is empty. */
  truncated: boolean;
}

/** Gaps follow the Series page's rule, judged over the libraries in `libraryIds`. */
export interface LibraryStatsSeriesResponse extends LibraryStatsScoped {
  /** Series with a member among the books. */
  total: number;
  /** Series with at least one missing number: the Series page's `hasGaps` facet. */
  withGaps: number;
  /** Most books first, then by name, at most `LIBRARY_STATS_LIMITS.series`. */
  series: LibraryStatsSeries[];
}

// ---------- published ----------

export interface LibraryStatsYearCount {
  /** Lens: `year:<year>`; a decade (`decade:<year>`) is the sum of its ten years. */
  year: number;
  books: number;
}

export interface LibraryStatsPublishedResponse extends LibraryStatsScoped {
  totalBooks: number;
  /** Only years with books, oldest first; years run from 1000 to 2200. */
  years: LibraryStatsYearCount[];
  /** Lens: `year:unknown`. */
  unknownCount: number;
}

// ---------- book length ----------

export interface LibraryStatsLengthBin {
  /** Lower edge, inclusive, in the curve's unit. */
  start: number;
  books: number;
}

/**
 * A length curve. Bins run from 0 in steps of `step`, empty bins included, and the last one is
 * open-ended: it holds every book at or past its start. The server picks `step` as a round number so
 * the curve has about 20 bins, never more than `LIBRARY_STATS_LIMITS.lengthBins`.
 *
 * A bin's lens is `pages:<start>-<start + step>` (or `hours:` with both edges in hours), and
 * `pages:<start>-` for the last bin.
 */
export interface LibraryStatsLengthCurve {
  /** Books measured: those with a length over zero. */
  count: number;
  step: number;
  /** Empty when `count` is 0. */
  bins: LibraryStatsLengthBin[];
  /** Percentiles, rounded to whole units; null when `count` is 0. */
  median: number | null;
  p25: number | null;
  p75: number | null;
}

export interface LibraryStatsLengthResponse extends LibraryStatsScoped {
  /** In pages. */
  pages: LibraryStatsLengthCurve;
  /** Books with no page count over zero. Lens: `pages:unknown`. */
  pagesUnknown: number;
  /** Audiobooks, in seconds; `step` and every bin start are whole hours (multiples of 3600). */
  listening: LibraryStatsLengthCurve;
}

// ---------- languages ----------

export interface LibraryStatsLanguage {
  /** See `statisticsLanguageKey`. Lens: `language:<key>`. */
  key: string;
  /** For a `raw:` key, the stored spelling most of its books carry, to show as is; null for a language code. */
  spelling: string | null;
  books: number;
}

export interface LibraryStatsLanguagesResponse extends LibraryStatsScoped {
  totalBooks: number;
  /** Most books first, at most `LIBRARY_STATS_LIMITS.languages`. */
  languages: LibraryStatsLanguage[];
  /** Distinct keys, listed or not. */
  languageTotal: number;
  /** Books with a blank language or one that folds to none (`und`). Lens: `language:none`. */
  noLanguageCount: number;
  /**
   * Distinct stored spellings, trimmed but case kept, behind every key: "N spellings folded into M
   * languages". Spellings that fold to no language are not behind a key and are left out.
   */
  spellingCount: number;
}

// ---------- narrators and audio ----------

export interface LibraryStatsNarrator {
  /** Lens: `narrator:<id>`. */
  id: number;
  name: string;
  /** Books carrying the narrator. */
  books: number;
  /** Listening length of those books, summed; a book with two narrators counts in full for each. */
  seconds: number;
}

export interface LibraryStatsAudiobook {
  bookId: number;
  title: string | null;
  seconds: number;
}

export interface LibraryStatsNarratorsResponse extends LibraryStatsScoped {
  audiobookCount: number;
  totalSeconds: number;
  /** Null when there is no audiobook. */
  longest: LibraryStatsAudiobook | null;
  /** Most seconds first, then most books, then by name, at most `LIBRARY_STATS_LIMITS.narrators`. */
  narrators: LibraryStatsNarrator[];
  /** Distinct narrators on the books. */
  narratorTotal: number;
  /** Audiobooks with no narrator. Lens: `narrator:none`. */
  noNarratorCount: number;
}

// ---------- read so far ----------

/** Lens: `read:<group>`. `total` is the sum of the four. */
export interface LibraryStatsReadCounts {
  finished: number;
  reading: number;
  paused: number;
  notStarted: number;
  total: number;
}

export interface LibraryStatsReadLibrary extends LibraryStatsReadCounts {
  /** Lens: `read:<group>` with this library alone in `libraryIds`. */
  libraryId: number;
  name: string;
}

/** The signed-in reader's own statuses; see `READ_SO_FAR_GROUP_STATUSES`. */
export interface LibraryStatsReadResponse extends LibraryStatsScoped {
  counts: LibraryStatsReadCounts;
  /** Libraries that hold books, most books first, at most `LIBRARY_STATS_LIMITS.readLibraries`. */
  libraries: LibraryStatsReadLibrary[];
  moreLibraries: number;
}

// ---------- authors ----------

export interface LibraryStatsAuthor {
  /** Opens the author page. */
  id: number;
  name: string;
  books: number;
}

export interface LibraryStatsAuthorsResponse extends LibraryStatsScoped {
  /** Most books first, then by name, at most `LIBRARY_STATS_LIMITS.authors`. */
  authors: LibraryStatsAuthor[];
  /** Distinct authors on the books. */
  authorTotal: number;
  /** Authors with exactly one book among the books. */
  singleBookAuthors: number;
}

// ---------- publishers ----------

export interface LibraryStatsPublisher {
  /** The stored name, trimmed; names differing only in case are two publishers. Lens: `publisher:<name>`. */
  name: string;
  books: number;
}

export interface LibraryStatsPublishersResponse extends LibraryStatsScoped {
  totalBooks: number;
  /** Most books first, then by name, at most `LIBRARY_STATS_LIMITS.publishers`. */
  publishers: LibraryStatsPublisher[];
  publisherTotal: number;
  /** Lens: `publisher:none`. */
  noPublisherCount: number;
}

// ---------- growth ----------

export interface LibraryStatsGrowthCounts {
  /** Books added; the sum of `byFormat`. */
  added: number;
  /**
   * The same books by primary file format: one count per entry of the response's `formats`, in that
   * order, then Other (every other format and books with no primary file). Always
   * `formats.length + 1` entries.
   */
  byFormat: number[];
}

export interface LibraryStatsGrowthMonth extends LibraryStatsGrowthCounts {
  /** YYYY-MM. Lens: `added:<month>`; a year (`added:<year>`) is the sum of its twelve months. */
  month: string;
}

export interface LibraryStatsGrowthResponse extends LibraryStatsScoped {
  /** Up to `LIBRARY_STATS_LIMITS.growthFormats` primary formats with the most books, most first. */
  formats: string[];
  /** Books added before the first month listed: zero unless the history passes the month limit. */
  before: LibraryStatsGrowthCounts;
  /**
   * Every month, empty ones included, oldest first, from the first month with a book to the later
   * of the current month and the last month with a book; at most `LIBRARY_STATS_LIMITS.growthMonths`
   * (the latest ones). Empty when there are no books.
   */
  months: LibraryStatsGrowthMonth[];
}

// ---------- lenses ----------

/**
 * A lens names one group of books a card counts, so the clicked number can open exactly those books.
 * It travels as text, `<kind>:<value>`, in the lens page address and in the list endpoints' `lens`
 * query parameter. What each lists, always within the libraries given with it:
 *
 * - `missing:<field>`: books missing the detail (see `METADATA_HEALTH_FIELDS`).
 * - `score:<low>-<high>`: books scoring from low to high, both inclusive, 0 to 100 (`score:80-89`).
 *   Books with no score never match.
 * - `fetched:never|recent|stale`: by `MetadataFetchAge`.
 * - `files:missing`: books whose files are missing on disk.
 * - `format:<format>`: books with a content file in the lower-case format (`format:epub`).
 * - `language:<key>`: books whose language folds to the key (`language:en`, `language:raw%3Aklingon`);
 *   `language:none`: a language that folds to none, blank or `und` (see `statisticsLanguageKey`). The
 *   key is percent-encoded.
 * - `decade:<year>`: published in the ten years from a year ending in 0 (`decade:1990`).
 * - `year:<year>`: published in the year; `year:unknown`: no publication year. Years run 1000 to 2200.
 * - `pages:<low>-<high>`: page count at least low and under high (`pages:200-250`); `pages:<low>-` has
 *   no upper edge; `pages:unknown`: no page count over zero.
 * - `hours:<low>-<high>`: audiobooks at least low hours long and under high hours (`hours:3-6`);
 *   `hours:<low>-` has no upper edge. Whole hours.
 * - `publisher:<name>`: the trimmed publisher is the name, case kept; percent-encoded, and a publisher
 *   literally named `none` is written `%6Eone`. `publisher:none`: a blank publisher.
 * - `narrator:<id>`: books carrying the narrator; `narrator:none`: audiobooks with no narrator.
 * - `genre:none`: books with no genre.
 * - `read:finished|reading|paused|not-started`: by the reader's status (`READ_SO_FAR_GROUP_STATUSES`).
 * - `added:<YYYY-MM>`: added in the month, in the reader's time zone; `added:<YYYY>`: added in the
 *   year, in the same zone. Years run 1000 to 2200.
 *
 * Numbers are plain decimals with no sign or leading zero. `formatStatisticsLens` writes the one
 * accepted form of a well-formed lens; `parseStatisticsLens` accepts only that form.
 */
export const STATISTICS_LENS_KINDS = [
  "missing",
  "score",
  "fetched",
  "files",
  "format",
  "language",
  "decade",
  "year",
  "pages",
  "hours",
  "publisher",
  "narrator",
  "genre",
  "read",
  "added",
] as const;
export type StatisticsLensKind = (typeof STATISTICS_LENS_KINDS)[number];

/** A length range. `high` is exclusive; null means no upper edge. */
export interface StatisticsLensRange {
  low: number;
  high: number | null;
}

/** In each kind, null stands for `none` or `unknown`. */
export type StatisticsLens =
  | { kind: "missing"; field: MetadataHealthField }
  | { kind: "score"; low: number; high: number }
  | { kind: "fetched"; age: MetadataFetchAge }
  | { kind: "files"; state: "missing" }
  | { kind: "format"; format: string }
  | { kind: "language"; key: string | null }
  | { kind: "decade"; decade: number }
  | { kind: "year"; year: number | null }
  | { kind: "pages"; range: StatisticsLensRange | null }
  | { kind: "hours"; range: StatisticsLensRange }
  | { kind: "publisher"; name: string | null }
  | { kind: "narrator"; narratorId: number | null }
  | { kind: "genre"; genreId: null }
  | { kind: "read"; group: ReadSoFarGroup }
  | { kind: "added"; month: string }
  | { kind: "added"; year: number };

/** Longest stored publisher name or language spelling a lens can carry, in characters. */
export const STATISTICS_LENS_TEXT_MAX_LENGTH = 500;

/**
 * Longest lens text accepted. Room for a name of `STATISTICS_LENS_TEXT_MAX_LENGTH` characters with
 * every one percent-encoded from three UTF-8 bytes (nine characters each), plus the kind.
 */
export const STATISTICS_LENS_MAX_LENGTH = 4608;

const NONE = "none";
const UNKNOWN = "unknown";
const ESCAPED_NONE = "%6Eone";
const YEAR_MIN = 1000;
const YEAR_MAX = 2200;
const PAGES_MAX = 1_000_000;
const HOURS_MAX = 100_000;
const NARRATOR_ID_MAX = 2_147_483_647;

const KIND_SET = new Set<string>(STATISTICS_LENS_KINDS);
const HEALTH_FIELD_SET = new Set<string>(METADATA_HEALTH_FIELDS);
const FETCH_AGE_SET = new Set<string>(METADATA_FETCH_AGES);
const READ_GROUP_SET = new Set<string>(READ_SO_FAR_GROUPS);

const WHOLE_NUMBER = /^(?:0|[1-9][0-9]{0,9})$/;
const FORMAT = /^[a-z0-9]{1,20}$/;
const LANGUAGE_CODE = /^[a-z]{2,3}$/;
const MONTH = /^([0-9]{4})-(0[1-9]|1[0-2])$/;

function rangeText(range: StatisticsLensRange): string {
  return `${range.low}-${range.high ?? ""}`;
}

function publisherText(name: string): string {
  const encoded = encodeURIComponent(name);
  return encoded === NONE ? ESCAPED_NONE : encoded;
}

/** The lens as text. The lens must be well formed; for one that is not, the text will not parse. */
export function formatStatisticsLens(lens: StatisticsLens): string {
  return `${lens.kind}:${lensValueText(lens)}`;
}

function lensValueText(lens: StatisticsLens): string {
  switch (lens.kind) {
    case "missing":
      return lens.field;
    case "score":
      return `${lens.low}-${lens.high}`;
    case "fetched":
      return lens.age;
    case "files":
      return lens.state;
    case "format":
      return lens.format;
    case "language":
      return lens.key === null ? NONE : encodeURIComponent(lens.key);
    case "decade":
      return String(lens.decade);
    case "year":
      return lens.year === null ? UNKNOWN : String(lens.year);
    case "pages":
      return lens.range === null ? UNKNOWN : rangeText(lens.range);
    case "hours":
      return rangeText(lens.range);
    case "publisher":
      return lens.name === null ? NONE : publisherText(lens.name);
    case "narrator":
      return lens.narratorId === null ? NONE : String(lens.narratorId);
    case "genre":
      return NONE;
    case "read":
      return lens.group;
    case "added":
      return "year" in lens ? String(lens.year) : lens.month;
  }
}

/** The lens a text names, or null for anything but the exact form `formatStatisticsLens` writes. */
export function parseStatisticsLens(text: unknown): StatisticsLens | null {
  if (typeof text !== "string" || text.length > STATISTICS_LENS_MAX_LENGTH) return null;
  const colon = text.indexOf(":");
  if (colon <= 0) return null;
  const kind = text.slice(0, colon);
  const value = text.slice(colon + 1);
  if (!KIND_SET.has(kind) || value === "") return null;

  switch (kind as StatisticsLensKind) {
    case "missing":
      return HEALTH_FIELD_SET.has(value) ? { kind: "missing", field: value as MetadataHealthField } : null;
    case "score": {
      const range = parseRange(value, 100, false);
      if (!range || range.high === null || range.low > range.high) return null;
      return { kind: "score", low: range.low, high: range.high };
    }
    case "fetched":
      return FETCH_AGE_SET.has(value) ? { kind: "fetched", age: value as MetadataFetchAge } : null;
    case "files":
      return value === "missing" ? { kind: "files", state: "missing" } : null;
    case "format":
      return FORMAT.test(value) ? { kind: "format", format: value } : null;
    case "language": {
      if (value === NONE) return { kind: "language", key: null };
      const key = decodeCanonical(value, encodeURIComponent);
      return key !== null && isLanguageKey(key) ? { kind: "language", key } : null;
    }
    case "decade": {
      const decade = wholeNumber(value, YEAR_MIN, YEAR_MAX);
      return decade !== null && decade % 10 === 0 ? { kind: "decade", decade } : null;
    }
    case "year": {
      if (value === UNKNOWN) return { kind: "year", year: null };
      const year = wholeNumber(value, YEAR_MIN, YEAR_MAX);
      return year === null ? null : { kind: "year", year };
    }
    case "pages": {
      if (value === UNKNOWN) return { kind: "pages", range: null };
      const range = parseRange(value, PAGES_MAX, true);
      return range ? { kind: "pages", range } : null;
    }
    case "hours": {
      const range = parseRange(value, HOURS_MAX, true);
      return range ? { kind: "hours", range } : null;
    }
    case "publisher": {
      if (value === NONE) return { kind: "publisher", name: null };
      const name = decodeCanonical(value, publisherText);
      return name !== null && isStoredText(name) ? { kind: "publisher", name } : null;
    }
    case "narrator": {
      if (value === NONE) return { kind: "narrator", narratorId: null };
      const narratorId = wholeNumber(value, 1, NARRATOR_ID_MAX);
      return narratorId === null ? null : { kind: "narrator", narratorId };
    }
    case "genre":
      return value === NONE ? { kind: "genre", genreId: null } : null;
    case "read":
      return READ_GROUP_SET.has(value) ? { kind: "read", group: value as ReadSoFarGroup } : null;
    case "added": {
      if (!value.includes("-")) {
        const year = wholeNumber(value, YEAR_MIN, YEAR_MAX);
        return year === null ? null : { kind: "added", year };
      }
      const match = MONTH.exec(value);
      const year = match ? Number(match[1]) : 0;
      return year >= YEAR_MIN && year <= YEAR_MAX ? { kind: "added", month: value } : null;
    }
  }
}

function wholeNumber(text: string, min: number, max: number): number | null {
  if (!WHOLE_NUMBER.test(text)) return null;
  const n = Number(text);
  return n >= min && n <= max ? n : null;
}

/**
 * `<low>-<high>`, or `<low>-` when `openEnded` allows it. An open-ended range has a null `high`;
 * otherwise, for open-ended kinds, `high` must be above `low` (an exclusive edge).
 */
function parseRange(text: string, max: number, openEnded: boolean): StatisticsLensRange | null {
  const dash = text.indexOf("-");
  if (dash <= 0) return null;
  const low = wholeNumber(text.slice(0, dash), 0, max);
  if (low === null) return null;
  const highText = text.slice(dash + 1);
  if (highText === "") return openEnded ? { low, high: null } : null;
  const high = wholeNumber(highText, 0, max);
  if (high === null) return null;
  if (openEnded && high <= low) return null;
  return { low, high };
}

function decodeCanonical(text: string, encode: (value: string) => string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(text);
    if (encode(decoded) !== text) return null;
  } catch {
    return null;
  }
  return decoded;
}

/** Non-empty, already trimmed, and no longer than a stored value can be. */
function isStoredText(value: string): boolean {
  return value !== "" && value === value.trim() && value.length <= STATISTICS_LENS_TEXT_MAX_LENGTH;
}

function isLanguageKey(key: string): boolean {
  if (LANGUAGE_CODE.test(key)) return true;
  if (!key.startsWith(STATISTICS_LANGUAGE_RAW_PREFIX)) return false;
  const spelling = key.slice(STATISTICS_LANGUAGE_RAW_PREFIX.length);
  return isStoredText(spelling) && spelling === spelling.toLowerCase();
}
