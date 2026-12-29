import type { BooksPage } from "./book";
import type { BookIssue, IssueDate, IssueNameAnswer, IssueNameFields, IssueNameShape, IssueNameTwoWay, IssueNaming, SeriesKind } from "./periodical";
import type { SeriesIndex } from "./series-index";
import type { SortTextSource } from "./title-order";
import type { SeriesUnit, SeriesUnitCounts } from "./series-unit";

export const SERIES_BOOK_SORTS = ["seriesIndex", "title", "addedAt", "publishedDate"] as const;
export type SeriesBookSort = (typeof SERIES_BOOK_SORTS)[number];

export type SeriesVolumeStatus = "read" | "reading" | "unread" | "missing";

/**
 * One position on a series' volume ladder. A `missing` slot is a number the series should
 * have and the library does not; every other slot has a book behind it. Slots come in series order:
 * a book numbered between two whole numbers, such as 3.1, sits between them with `index: null` and
 * its number in `seriesIndex`, and books with no number follow the numbered ones. The ladder holds
 * volumes and unclassified books only; chapters and issues are counted in `SeriesSummary.unitCounts`.
 */
export type SeriesVolumeSlot = {
  index: number | null;
  /**
   * The number of a book that has one `index` cannot hold. Text, because 5.10 and 5.1 are different
   * positions. Absent from every other slot, and from older servers, which put these books last.
   */
  seriesIndex?: SeriesIndex;
  /**
   * The run a chapter or issue slot belongs to, in a series whose numbers restart in each volume.
   * Absent from servers without `series-runs`.
   */
  volumeIndex?: SeriesIndex | null;
  bookId: number | null;
  title: string | null;
  status: SeriesVolumeStatus;
};

/** A missing chapter or issue, with the run it is missing from (null for chapters that name no volume). */
export type SeriesGapPosition = {
  index: number;
  volumeIndex: SeriesIndex | null;
};

/**
 * Upper bound on the ladder a list row carries. A longer series still reports its true counts;
 * only the per-slot detail is cut, flagged by `volumesTruncated`.
 */
export const SERIES_VOLUME_SLOT_LIMIT = 60;

/** Missing numbers named in a list row before the rest collapse into `gapCount`. */
export const SERIES_GAP_PREVIEW_LIMIT = 8;

/**
 * Covers a series card draws. `SeriesSummary.coverVersionByBookId` names a version for this many
 * of a series' books, so a card never has to ask for a cover by its bare, cache-forever URL.
 */
export const SERIES_COVER_PREVIEW_LIMIT = 5;

export type SeriesSummary = {
  id: number;
  name: string;
  bookCount: number;
  /** Books counted once per work: linked editions count as one. Absent from servers without `book-editions`. */
  workCount?: number;
  readCount: number;
  authors: string[];
  coverBookIds: number[];
  /**
   * Cover version of each book a series card can draw, the same token a book card carries as
   * `coverVersion`. Asking for `?t=<version>` makes a cover that changed a new URL, so no cache
   * serves the old image. Covers {@link SERIES_COVER_PREVIEW_LIMIT} books from `volumes` and from
   * `coverBookIds`. Absent from servers without `cover-versions`.
   */
  coverVersionByBookId?: Record<number, string>;
  lastAddedAt: string | null;
  /** Books the user has in progress. */
  readingCount: number;
  /** Libraries the series spans, in name order. Usually one. */
  libraryNames: string[];
  /** Total a metadata provider reports for the series, or null when no provider has said. */
  expectedBookCount: number | null;
  /**
   * Logical volumes owned across the whole series, collapsing book records that share a
   * whole-numbered position. Unlike `volumes`, never capped; falls back to `bookCount` when the
   * members could not all be read.
   */
  ownedVolumeCount: number;
  /** Owned logical volumes whose furthest status is read. */
  readVolumeCount: number;
  /** Owned logical volumes whose furthest status is reading. */
  readingVolumeCount: number;
  volumes: SeriesVolumeSlot[];
  volumesTruncated: boolean;
  /** Missing numbers, capped at {@link SERIES_GAP_PREVIEW_LIMIT}. */
  gaps: number[];
  gapCount: number;
  /** The volume to open next: the one in progress, else the first unread. */
  nextBookId: number | null;
  nextIndex: SeriesIndex | null;
  nextTitle: string | null;
  /** The unit of the next book, so a client can say "Ch. 93". Absent from servers without `series-units`. */
  nextUnit?: SeriesUnit | null;
  /** The run of the next chapter or issue, so a client can say "v2 #3". Absent from servers without `series-runs`. */
  nextVolumeIndex?: SeriesIndex | null;
  /** Books per unit. Absent from servers without `series-units`. */
  unitCounts?: SeriesUnitCounts;
  /** Chapters and issues the user has read. Absent from servers without `series-units`. */
  chapterReadCount?: number;
  /**
   * Chapter or issue numbers missing between the lowest and highest owned, capped at
   * {@link SERIES_GAP_PREVIEW_LIMIT}. `gaps` covers volumes only. Absent from servers without `series-units`.
   * Empty when the chapters' numbers restart in more than one run, where a bare number cannot say
   * which run it is missing from: `chapterGapPositions` names those.
   */
  chapterGaps?: number[];
  chapterGapCount?: number;
  /**
   * Missing chapters or issues with their run, capped at {@link SERIES_GAP_PREVIEW_LIMIT}; set whether
   * the series has one run or several. Absent from servers without `series-runs`.
   */
  chapterGapPositions?: SeriesGapPosition[];
  chapterGapPositionCount?: number;
  /**
   * `periodical` for a magazine, whose rows carry the fields below and never a ladder, gaps or a next
   * book, and whose covers are newest first. Absent from servers without `magazines`.
   */
  kind?: SeriesKind;
  /** The newest issue of a magazine. Null when none has a date and in a book series. */
  latestIssue?: SeriesIssue | null;
  /** Years of the first and last dated issue. */
  firstYear?: number | null;
  lastYear?: number | null;
};

/** An issue named on a magazine's row or page: enough to draw its cover and say how far it was read. */
export type SeriesIssue = {
  bookId: number;
  title: string | null;
  issue: BookIssue;
  status: Exclude<SeriesVolumeStatus, "missing">;
  /** Percent read, 0 to 100, or null when it was never opened. */
  progress: number | null;
  hasCover: boolean;
  coverVersion: string | null;
};

/** Series of each kind the user can browse. */
export type SeriesKindCounts = { books: number; periodicals: number };

/** Consecutive issues with the same status, in date order. */
export type SeriesStatusRun = { status: Exclude<SeriesVolumeStatus, "missing">; count: number };

/** A year of a magazine, or its undated issues, as one row of its page. */
export type SeriesIssueGroup = {
  /** Null for the issues without a date. */
  year: number | null;
  bookCount: number;
  readCount: number;
  readingCount: number;
  specialCount: number;
  /** The whole group oldest to newest. Every issue has its own entry while there are at most {@link SERIES_YEAR_RUN_LIMIT}; more are summed into that many. */
  runs: SeriesStatusRun[];
  /** The oldest and newest issue, for the months a year covers. Null for the undated group. */
  first: BookIssue | null;
  last: BookIssue | null;
  /** The newest covers, at most three. */
  covers: { bookId: number; coverVersion: string | null }[];
  /** The issue in progress, else the oldest unread. Null when all are read. */
  next: SeriesIssue | null;
};

export const SERIES_YEAR_RUN_LIMIT = 60;

export type SeriesYears = {
  /** Newest year first. */
  years: SeriesIssueGroup[];
  /** Null when every issue has a date. */
  undated: SeriesUndatedGroup | null;
};

export type SeriesUndatedGroup = SeriesIssueGroup & {
  /** Names one answer would date. Null for a reader who cannot edit, and when there are too many to read. */
  needAnswerCount: number | null;
};

/** Issues the dates window lists: the ones without a date, or all of them. */
export const ISSUE_DATE_SCOPES = ["undated", "all"] as const;
export type IssueDateScope = (typeof ISSUE_DATE_SCOPES)[number];

/** Issues one request to the dates window can change. */
export const ISSUE_DATE_EDIT_LIMIT = 1000;

export type IssueDateRow = {
  bookId: number;
  coverVersion: string | null;
  hasCover: boolean;
  fileName: string;
  issue: BookIssue;
  /** The date cannot be changed here until its lock is removed on the book. */
  dateLocked: boolean;
  numberLocked: boolean;
  /** Both ways the file's name can be read, when it can be read two ways. */
  twoWay: IssueNameTwoWay | null;
  /** What the name says on its own while the issue has no date, such as for a book added to the magazine by hand. */
  suggestion: IssueNameFields | null;
};

/** One question about a shape of file name, which settles every name of that shape. */
export type IssueDateQuestion = {
  shape: IssueNameShape;
  /** The dated part of one of the magazine's names, as written there: "07-1928". Empty once a person has answered. */
  example: string;
  /** The one number asked about: "07" of "07-1928", "08" of "1923-07-08". Null when the question is which of two is the month. */
  asked?: string | null;
  /** Undated issues an answer would date. */
  count: number;
  /** Set when the magazine has more undated issues than were counted, so an answer dates `count` or more. */
  countIsMinimum?: boolean;
  /** Each answer with what it makes of the example. */
  options: { answer: IssueNameAnswer; reading: IssueNameFields }[];
  /** How names of this shape are read now, or null while the question is open. `count` is then 0. */
  answer: IssueNameAnswer | null;
  /** Set when no person gave the answer: the magazine's other names proved it, or it is what such names usually mean. */
  isAssumed?: boolean;
};

export type IssueDatesPage = {
  items: IssueDateRow[];
  /** Issues in the asked scope. */
  total: number;
  allCount: number;
  undatedCount: number;
  page: number;
  size: number;
  /** Sent with the first page only. */
  questions?: IssueDateQuestion[];
};

/** A part left out stays as it is; null clears it. */
export type IssueDateEdit = {
  bookId: number;
  date?: IssueDate | null;
  number?: SeriesIndex | null;
  numberEnd?: SeriesIndex | null;
  label?: string | null;
  special?: boolean;
};

export type UpdateIssueDatesRequest = { answers?: IssueNaming; edits?: IssueDateEdit[] };

export type UpdateIssueDatesResult = {
  /** Issues whose date, number or name changed. */
  updated: number;
  /** Issues left alone because the field is locked on the book. */
  skippedLocked: number;
  undatedCount: number;
};

/** Counts for the whole result set, ignoring the active completion filter. */
export type SeriesFacets = {
  all: number;
  notStarted: number;
  inProgress: number;
  complete: number;
  hasGaps: number;
};

export type SeriesPage = {
  items: SeriesSummary[];
  total: number;
  page: number;
  size: number;
  facets: SeriesFacets;
};

export type SeriesDetail = {
  id: number;
  name: string;
  /** The text Library Order files the series under. Absent from servers without `title-sorting`. */
  sortName?: string;
  /** Where `sortName` came from. Absent from servers without `title-sorting`. */
  sortNameSource?: SortTextSource;
  /** The language whose article rules generated `sortName`, set only while the source is automatic and a language has rules. */
  sortNameLanguage?: string | null;
  /** Whether the reader may edit the shared Sort Name across all libraries containing the series. */
  canEditSortName?: boolean;
  bookCount: number;
  /** Books counted once per work: linked editions count as one. Absent from servers without `book-editions`. */
  workCount?: number;
  readCount: number;
  /** Logical volumes owned, collapsing book records that share a whole-numbered series position. */
  ownedVolumeCount?: number;
  /** Owned logical volumes whose furthest status is read. */
  readVolumeCount?: number;
  authors: string[];
  /** Missing volume numbers. Chapters and issues are in `chapterGaps` on servers with `series-units`. */
  possibleGaps: number[];
  /** Total books a metadata provider reports for the series, or null when no provider has told us. */
  expectedBookCount: number | null;
  /** Books per unit in the listed libraries. Absent from servers without `series-units`. */
  unitCounts?: SeriesUnitCounts;
  /**
   * Chapter or issue numbers missing between the lowest and highest owned. Absent from servers without
   * `series-units`. Empty when the numbers restart in more than one run; see `chapterGapPositions`.
   */
  chapterGaps?: number[];
  /** Missing chapters or issues with their run. Absent from servers without `series-runs`. */
  chapterGapPositions?: SeriesGapPosition[];
  /** Chapter and issue books the user has read. Absent from servers without `series-units`. */
  chapterReadCount?: number;
  /** `periodical` for a magazine, which has no gaps and carries the fields below. Absent from servers without `magazines`. */
  kind?: SeriesKind;
  firstYear?: number | null;
  lastYear?: number | null;
  /** Issues without a date. A magazine where this equals `bookCount` has no years to list by. */
  undatedCount?: number;
  latestIssue?: SeriesIssue | null;
  /** The issue opened last of those in progress. */
  readingIssue?: SeriesIssue | null;
};

export type SeriesBooksPage = BooksPage & {
  seriesInfo: SeriesDetail;
};

/** A series book the reader can open next, already resolved down to the file it should open. */
export type SeriesNextBook = {
  bookId: number;
  fileId: number;
  format: string;
  title: string | null;
  seriesIndex: SeriesIndex | null;
  /** Absent from servers without `series-units`. */
  seriesUnit?: SeriesUnit | null;
  /** The run of a chapter or issue. Absent from servers without `series-runs`. */
  seriesVolumeIndex?: SeriesIndex | null;
  /** Set for an issue of a magazine. */
  issue?: BookIssue;
};

export type SeriesNextBookResponse = {
  next: SeriesNextBook | null;
};
