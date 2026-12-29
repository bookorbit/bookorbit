import type { BookCard } from "./book";
import type { BookRequestStatus, StoredBookRequestMediaKind } from "./book-request";
import type { BookIssue } from "./periodical";
import type { SeriesUnit } from "./series-unit";

export const SCROLLER_TYPE = {
  RECENTLY_ADDED: "recently-added",
  CONTINUE_READING: "continue-reading",
  CONTINUE_LISTENING: "continue-listening",
  WANT_TO_READ: "want-to-read",
  UP_NEXT_IN_SERIES: "up-next-in-series",
  RANDOM: "random",
  SMART_SCOPE: "smart-scope",
  COLLECTION: "collection",
} as const;

export type ScrollerType = (typeof SCROLLER_TYPE)[keyof typeof SCROLLER_TYPE];
export const SCROLLER_TYPES = Object.values(SCROLLER_TYPE) as ReadonlyArray<ScrollerType>;

export const DASHBOARD_SCROLLER_BATCH_MAX = 8;

// The server rejects a larger per-shelf limit. Shared so the client can size a
// multi-row shelf without guessing the ceiling it will be validated against.
export const DASHBOARD_SCROLLER_MAX_LIMIT = 50;

/**
 * The single-shelf response for `GET /dashboard/scrollers/:type`.
 *
 * `total` is the size of the set the shelf speaks for, not how many books came back, so a shelf
 * capped at its limit can say what it is a window onto. What that set is belongs to the shelf:
 * the continue rows count what is in progress, `want-to-read` counts the list, and
 * `recently-added` counts this calendar month rather than the whole library, because how many
 * books you own is a different question and the library widget already answers it. Clients label
 * the figure per shelf for that reason.
 *
 * It is deliberately nullable: two shelves cannot answer it for a price worth paying, and no
 * number is better than a wrong one.
 * `up-next-in-series` would have to materialise its recursive CTE in full, and `random` would
 * anti-join the whole library to count a pool it only ever samples. Both send null, and a client
 * shows nothing rather than falling back to `books.length`, which is only the limit it asked for.
 *
 * The batch route deliberately does not carry this. Only the single-shelf route is asked for a
 * total today, and putting one on the batch would charge every shelf on the web dashboard for a
 * count query nothing there renders.
 */
export interface DashboardScrollerResponse {
  books: BookCard[];
  total: number | null;
}

export interface DashboardScrollerBatchItem {
  id: string;
  type: ScrollerType;
  limit: number;
  smartScopeId?: number;
  collectionId?: number;
  /** For `recently-added`: issues of one magazine that arrived together take one place, and the answer names them in `stacks`. */
  stackIssues?: boolean;
}

/** Issues of one magazine that arrived together, standing behind the cover of `bookId`. */
export interface DashboardIssueStack {
  bookId: number;
  seriesId: number;
  name: string;
  count: number;
}

export interface DashboardScrollerBatchRequest {
  items: DashboardScrollerBatchItem[];
}

export interface DashboardScrollerBatchResult {
  id: string;
  books: BookCard[];
  failed: boolean;
  /** Only where the item asked for `stackIssues` and something was gathered. */
  stacks?: DashboardIssueStack[];
}

export interface DashboardScrollerBatchResponse {
  items: DashboardScrollerBatchResult[];
}

// Discovery participates in layout but never in a library scroller request.
export type DashboardShelfType = ScrollerType | "discovery";

export interface ScrollerConfig {
  id: string;
  type: DashboardShelfType;
  label: string;
  enabled: boolean;
  order: number;
  // Books per row. The shelf fetches `limit * rows`, capped at DASHBOARD_SCROLLER_MAX_LIMIT.
  limit: number;
  rows: number;
  smartScopeId?: number;
  collectionId?: number;
  /** How many cards stand before this shelf. Absent until the reader arranges the page; cards and shelves then take turns. */
  after?: number;
}

export type DashboardShelfLayout = "wide" | "two-columns";

export interface DashboardShelfConfig {
  syncAcrossSessions?: boolean;
  scrollers?: ScrollerConfig[];
  shelfLayout?: DashboardShelfLayout;
}

export const WIDGET_TYPE = {
  READING_STREAK: "reading-streak",
  CURRENTLY_READING: "currently-reading",
  READING_GOAL: "reading-goal",
  READING_DNA: "reading-dna",
  MONTHLY_CHALLENGE: "monthly-challenge",
  HIGHLIGHT_OF_THE_DAY: "highlight-of-the-day",
  NEGLECTED_GEMS: "neglected-gems",
  READING_RHYTHM: "reading-rhythm",
  DIVERSITY_SCORE: "diversity-score",
  LIBRARY_OVERVIEW: "library-overview",
  YEAR_PROJECTION: "year-projection",
  LONG_WAIT: "long-wait",
  TIME_TO_READ: "time-to-read",
  PICK_FOR_ME: "pick-for-me",
  YOUR_WEEK: "your-week",
  YOUR_SERIES: "your-series",
  YOUR_AUTHORS: "your-authors",
  WHERE_WERE_WE: "where-were-we",
  ON_ITS_WAY: "on-its-way",
  GET_STARTED: "get-started",
} as const;

export type WidgetType = (typeof WIDGET_TYPE)[keyof typeof WIDGET_TYPE];
export const WIDGET_TYPES = Object.values(WIDGET_TYPE) as ReadonlyArray<WidgetType>;

export interface WidgetConfig {
  id: string;
  type: WidgetType;
  enabled: boolean;
  order: number;
}

export interface DashboardConfig {
  readingGoal?: number;
  widgets?: WidgetConfig[];
  /** Limits dashboard shelves and book-derived widgets to these accessible libraries. Omitted means all accessible libraries. */
  libraryIds?: number[];
  /** The reader closed the card with the first steps. */
  getStartedClosed?: boolean;
}

/** A book as a dashboard widget draws it: a cover, a name and the file that opens it. */
export interface WidgetBook {
  bookId: number;
  title: string | null;
  authors: string[];
  hasCover: boolean;
  /** Cover version, as a book card's `coverVersion`. */
  coverVersion?: string;
  /** The book's primary file, whatever its format. */
  fileId: number | null;
  fileFormat: string | null;
  /** The issue this book is of the magazine in `seriesName`. Both absent for any other book. */
  issue?: BookIssue;
  seriesName?: string;
}

export interface WidgetBookInProgress extends WidgetBook {
  /** 0 to 100. */
  progress: number;
}

export interface ReadingGoalWidgetData {
  goalBooks: number | null;
  completedBooks: number;
  year: number;
  /** Books finished this year, latest first and bounded. Only the widget batch carries it. */
  finishedBooks?: WidgetBook[];
  /** Books the year ends on at the pace of the last month. Only the widget batch carries it. */
  projectedBooks?: number;
}

export interface CurrentlyReadingBook {
  bookId: number;
  title: string | null;
  authors: string[];
  progress: number;
  hasCover: boolean;
  /** Cover version, as a book card's `coverVersion`: asking for `?t=<version>` makes a changed cover a new URL. Absent from servers without `cover-versions`. */
  coverVersion?: string;
  /** The book's primary file, whatever its format. */
  fileId: number | null;
  fileFormat: string | null;
  /**
   * The three ways a book can be resumed, resolved per book so a client can offer them without a
   * detail request each. The iOS home hero is the caller: one book, three possible modes, and the
   * primary file alone cannot say which exist. An audiobook-primary book still reports its best
   * readable file here, which is why this is not simply `fileId` again.
   */
  readFileId: number | null;
  readFileFormat: string | null;
  /** The EPUB carrying media overlays, when the book has one. Null means no read-along. */
  readAlongFileId: number | null;
  hasAudio: boolean;
  /** The issue this book is of the magazine in `seriesName`. Both absent for any other book, and from servers that predate them. */
  issue?: BookIssue;
  seriesName?: string;
  /** The audio file to open for listening. Only the widget batch carries it. */
  audioFileId?: number | null;
  audioFileFormat?: string | null;
  /** Time to the end at the reader's pace, null when there is too little to go on. Only the widget batch carries it. */
  secondsLeft?: number | null;
}

export interface CurrentlyReadingWidgetData {
  books: CurrentlyReadingBook[];
  /** Average reading time a day over the last seven days. Only the widget batch carries it. */
  dailySeconds?: number;
}

export interface ReadingStreakWidgetData {
  currentStreak: number;
  longestStreak: number;
  lastSevenDays: boolean[];
  /** Minutes read on each local day from `startDate` to today, oldest first. Only the widget batch carries them. */
  startDate?: string;
  dailyMinutes?: number[];
}

export interface LibraryOverviewWidgetData {
  totalBooks: number;
  totalAuthors: number;
  totalSeries: number;
  totalStorageBytes: number;
  booksAddedThisYear: number;
}

export interface HighlightOfTheDayWidgetData {
  /** Absent on older servers. */
  annotationId?: number;
  text: string;
  note: string | null;
  bookTitle: string | null;
  bookId: number;
  hasCover: boolean;
  /** Cover version, as a book card's `coverVersion`: asking for `?t=<version>` makes a changed cover a new URL. Absent from servers without `cover-versions`. */
  coverVersion?: string;
  chapterTitle: string | null;
  createdAt: string;
  /** More of the reader's highlights, bounded, for a reader who asks for another one. Only the widget batch carries them. */
  others?: HighlightOfTheDayWidgetData[];
}

/** Bounded Home shelf returned by GET /dashboard/widgets/highlights. */
export type HighlightsWidgetData = HighlightOfTheDayWidgetData[];

export type ChallengeType = "short-read" | "genre-explorer" | "finish-oldest" | "streak-builder" | "new-author" | "page-milestone";

export interface MonthlyChallengeWidgetData {
  challengeType: ChallengeType;
  title: string;
  description: string;
  progress: number;
  target: number;
  completed: boolean;
  month: number;
  year: number;
  /** Books the reader owns that would move the challenge on. Only the widget batch carries them. */
  books?: ChallengeBook[];
}

export interface ChallengeBook extends WidgetBookInProgress {
  /** Time to the end at the reader's pace, null when the book's length is unknown. */
  secondsLeft: number | null;
}

export interface YearProjectionWidgetData {
  projectedBooks: number;
  projectedPages: number;
  projectedHours: number;
  booksCompletedYtd: number;
  daysRemaining: number;
  trend: "up" | "down" | "stable";
}

export interface NeglectedGem {
  bookId: number;
  title: string | null;
  hasCover: boolean;
  /** Cover version, as a book card's `coverVersion`: asking for `?t=<version>` makes a changed cover a new URL. Absent from servers without `cover-versions`. */
  coverVersion?: string;
  rating: number;
  waitingDays: number;
  genre: string | null;
}

export interface NeglectedGemsWidgetData {
  gems: NeglectedGem[];
}

export interface ReadingDnaWidgetData {
  archetype: string;
  lengthScore: number;
  varietyScore: number;
  rhythmScore: number;
  timeScore: number;
  speedScore: number;
  lengthLabel: string;
  varietyLabel: string;
  rhythmLabel: string;
  timeLabel: string;
  speedLabel: string;
  booksAnalyzed: number;
}

export interface LongWaitWidgetData {
  bookId: number;
  title: string | null;
  hasCover: boolean;
  /** Cover version, as a book card's `coverVersion`: asking for `?t=<version>` makes a changed cover a new URL. Absent from servers without `cover-versions`. */
  coverVersion?: string;
  addedAt: string;
  waitingDays: number;
  pageCount: number | null;
  genre: string | null;
  fileId: number | null;
  fileFormat: string | null;
}

export interface DiversityScoreWidgetData {
  score: number;
  label: string;
  genreScore: number;
  authorScore: number;
  eraScore: number;
  languageScore: number;
  booksAnalyzed: number;
}

export interface ReadingRhythmDay {
  date: string;
  readingSeconds: number;
}

export interface ReadingRhythmWidgetData {
  days: ReadingRhythmDay[];
  consistencyPercent: number;
  avgSecondsPerDay: number;
  activeDays: number;
  totalDays: number;
}

export interface TimeToReadBook extends WidgetBookInProgress {
  secondsLeft: number;
}

/** Open books, and short unread ones, with the time each has left. The client does the sums for a chosen sitting. */
export interface TimeToReadWidgetData {
  books: TimeToReadBook[];
}

/**
 * Why a book was picked:
 * - `longest-wait`: unread on the shelf longer than any other.
 * - `rated`: rated highly by the reader and still unread.
 * - `short`: short enough for an evening or two.
 * - `next-in-series`: follows a book of its series the reader finished.
 * - `want-to-read`: on the reader's want to read list.
 */
export type PickReason = "longest-wait" | "rated" | "short" | "next-in-series" | "want-to-read";

export interface PickForMeBook extends WidgetBook {
  reason: PickReason;
  waitingDays: number;
  rating: number | null;
  pageCount: number | null;
  /** How long the whole book takes, null when its length is unknown. */
  secondsTotal: number | null;
  seriesIndex: string | null;
}

export interface PickForMeWidgetData {
  books: PickForMeBook[];
}

export interface YourWeekDay {
  /** A local date key. */
  date: string;
  seconds: number;
  /** The books read that day, most read first, bounded, each work once. */
  books: WidgetBook[];
}

export interface YourWeekWidgetData {
  /** Seven days ending today, oldest first. */
  days: YourWeekDay[];
  totalSeconds: number;
  /** The seven days before these. */
  previousSeconds: number;
}

export interface YourSeriesSlot {
  seriesIndex: string | null;
  /** Null for a number the library does not have. */
  book: WidgetBookInProgress | null;
}

export interface YourSeriesEntry {
  seriesId: number;
  name: string;
  /** What the series counts in, null when its books say nothing. */
  unit: SeriesUnit | null;
  /** A bounded stretch of the series around the book being read, in reading order. */
  slots: YourSeriesSlot[];
  /** The book being read, or the next one to read. */
  currentBookId: number | null;
  /** Whether `currentBookId` has been started. */
  currentStarted: boolean;
  finishedCount: number;
  ownedCount: number;
  missingCount: number;
}

export interface YourSeriesWidgetData {
  series: YourSeriesEntry[];
}

export interface YourAuthorBook extends WidgetBookInProgress {
  /** Nothing read in it yet. */
  unread: boolean;
}

export interface YourAuthor {
  authorId: number;
  name: string;
  /** The author's portrait, null without one. */
  imageUrl: string | null;
  bookCount: number;
  unreadCount: number;
  /** Unread books first, bounded. */
  books: YourAuthorBook[];
}

export interface YourAuthorsWidgetData {
  authors: YourAuthor[];
}

/**
 * - `ready`: the story so far is in `beats`.
 * - `writing`: it is being written now; ask again in a few seconds.
 * - `unavailable`: the book's text cannot be read up to the reader's page, or the last try failed.
 * - `off`: the server has no AI set up for reading help.
 */
export type StoryRecapStatus = "ready" | "writing" | "unavailable" | "off";

export interface StoryRecapBeat {
  /** The title and number of the chapter the beat happens in, each null when the book does not give it. */
  chapterTitle: string | null;
  chapterNumber: number | null;
  text: string;
}

export interface WhereWereWeWidgetData {
  status: StoryRecapStatus;
  book: (WidgetBookInProgress & { secondsLeft: number | null }) | null;
  lastReadAt: string | null;
  beats: StoryRecapBeat[];
}

export interface IncomingBook {
  requestId: number;
  title: string;
  authors: string[];
  mediaKind: StoredBookRequestMediaKind;
  coverUrl: string | null;
  status: BookRequestStatus;
  /** 0 to 100 while a download runs, null otherwise. */
  downloadProgress: number | null;
  /** Set once the book is in the library. */
  book: WidgetBook | null;
}

export interface OnItsWayWidgetData {
  books: IncomingBook[];
  total: number;
}

/** Maps each widget to the payload its endpoint returns, so the batch stays type-safe per widget. */
export const GET_STARTED_STEPS = ["open-book", "set-goal", "connect-device", "use-app"] as const;
export type GetStartedStepId = (typeof GET_STARTED_STEPS)[number];

/** Where a reader stands with BookOrbit itself: their first steps, and what of a dashboard has nothing to show them yet. */
export interface GetStartedWidgetData {
  /** Empty once the account is no longer new. Steps the reader may not take are left out. */
  steps: { id: GetStartedStepId; done: boolean }[];
  /** Widgets that would come up empty. */
  waiting: WidgetType[];
  /** Books on the two shelves of open books. */
  openBooks: { reading: number; listening: number };
}

export interface WidgetDataByType {
  "reading-streak": ReadingStreakWidgetData;
  "currently-reading": CurrentlyReadingWidgetData;
  "reading-goal": ReadingGoalWidgetData;
  "reading-dna": ReadingDnaWidgetData;
  "monthly-challenge": MonthlyChallengeWidgetData;
  "highlight-of-the-day": HighlightOfTheDayWidgetData | null;
  "neglected-gems": NeglectedGemsWidgetData;
  "reading-rhythm": ReadingRhythmWidgetData;
  "diversity-score": DiversityScoreWidgetData;
  "library-overview": LibraryOverviewWidgetData;
  "year-projection": YearProjectionWidgetData;
  "long-wait": LongWaitWidgetData | null;
  "time-to-read": TimeToReadWidgetData;
  "pick-for-me": PickForMeWidgetData;
  "your-week": YourWeekWidgetData;
  "your-series": YourSeriesWidgetData;
  "your-authors": YourAuthorsWidgetData;
  "where-were-we": WhereWereWeWidgetData;
  "on-its-way": OnItsWayWidgetData;
  "get-started": GetStartedWidgetData;
}

export const DASHBOARD_WIDGET_BATCH_MAX = WIDGET_TYPES.length;

export interface DashboardWidgetBatchRequest {
  widgets: WidgetType[];
}

export interface DashboardWidgetBatchResult<T extends WidgetType = WidgetType> {
  type: T;
  data: WidgetDataByType[T] | null;
  // One widget that throws must not cost the others their data.
  failed: boolean;
}

export interface DashboardWidgetBatchResponse {
  items: DashboardWidgetBatchResult[];
}
