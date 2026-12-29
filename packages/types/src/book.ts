import type { BookCommunityRating, MetadataFetchDiagnostics, MetadataProviderKey, MetadataSeriesMembership } from "./metadata-fetch";
import type { BookMetadataLockField } from "./metadata-lock";
import type { AudiobookChapter, AudiobookChapterSource, NarratorRef } from "./audiobook";
import type { ComicMetadataFields } from "./metadata-fetch";
import type { BookFileWriteField, FileRenameResult, WriteResult } from "./file-write";
import type { CustomMetadataBookValue } from "./custom-metadata";
import type { CoverAspectRatio } from "./library";
import { DEFAULT_FORMAT_PRIORITY } from "./library";
import type { BookIssue, SeriesKind } from "./periodical";
import type { SeriesIndex } from "./series-index";
import type { SeriesUnit } from "./series-unit";
import type { SortTextSource } from "./title-order";
import type { EpubMediaOverlayCapability } from "./epub";
import { READ_ALONG_FORMAT_PRIORITY } from "./format-priority";

export const PERSONAL_RATING_VALUES = [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5] as const;

export interface UpdatePersonalRatingRequest {
  /** Half-star increments from 0.5 to 5, or null to clear the caller's rating. */
  rating: number | null;
}

// Derived rather than duplicated: these two lists describe the same set of formats,
// and maintaining them separately let BOOK_FORMATS fall behind on azw and kepub.
export const BOOK_FORMATS = DEFAULT_FORMAT_PRIORITY;
export type BookFormat = (typeof BOOK_FORMATS)[number];

/**
 * Format filter value for EPUBs without media overlays. Only the filter knows it: no file is keyed,
 * ranked or labelled by it, so a book whose only EPUB reads along never matches it.
 */
export const PLAIN_EPUB_FILTER_FORMAT = "epub:plain";

/** Values accepted by the format filter. Read-along and plain EPUB are edition keys, not physical file formats. */
export const BOOK_FILTER_FORMATS = [...BOOK_FORMATS, READ_ALONG_FORMAT_PRIORITY, PLAIN_EPUB_FILTER_FORMAT] as const;
export type BookFilterFormat = (typeof BOOK_FILTER_FORMATS)[number];

/** Exported as an ordered list too, so a form offering these cannot drift from what matches them. */
export const AUDIO_FORMAT_LIST = ["m4b", "mp3", "m4a", "opus", "ogg", "flac"] as const;
const AUDIO_FORMATS = new Set<string>(AUDIO_FORMAT_LIST);
export function isAudioFormat(format: string): boolean {
  return AUDIO_FORMATS.has(format.toLowerCase());
}

export const COMIC_FORMAT_LIST = ["cbz", "cbr", "cb7", "cbx"] as const;
const COMIC_FORMATS = new Set<string>(COMIC_FORMAT_LIST);
export function isComicFormat(format: string): boolean {
  return COMIC_FORMATS.has(format.toLowerCase());
}

const BOOK_FORMAT_SET = new Set<string>(BOOK_FORMATS);

/** A format BookOrbit reads or plays. Covers, sidecars and anything else a book folder holds are not. */
export function isBookFormat(format: string | null | undefined): boolean {
  return format != null && BOOK_FORMAT_SET.has(format.toLowerCase());
}

/**
 * A readable or listenable edition of the book, as opposed to its cover or a sidecar such as an
 * OPF or a text file. `primary` is the role the API reports for the book's primary file.
 */
export function isContentBookFile(file: { format: string | null; role: string }): boolean {
  return (file.role === "content" || file.role === "primary") && isBookFormat(file.format);
}

/** Text and document formats, excluding comic archives and audio. */
export const EBOOK_FORMAT_LIST = ["epub", "kepub", "mobi", "azw3", "azw", "fb2", "pdf", "djvu"] as const;

export const READ_STATUSES = ["unread", "want_to_read", "reading", "on_hold", "rereading", "read", "skimmed", "abandoned"] as const;
export type ReadStatus = (typeof READ_STATUSES)[number];
export type ReadStatusSource = "auto" | "manual";

export type UserBookStatus = {
  status: ReadStatus;
  source: ReadStatusSource;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string;
};

export const READING_ATTEMPT_OUTCOMES = ["completed", "skimmed", "abandoned"] as const;
export type ReadingAttemptOutcome = (typeof READING_ATTEMPT_OUTCOMES)[number];

export const READING_ATTEMPT_ORIGINS = ["manual", "bookorbit", "kobo", "koreader", "hardcover", "migration"] as const;
export type ReadingAttemptOrigin = (typeof READING_ATTEMPT_ORIGINS)[number];

export type ReadingAttempt = {
  id: number;
  bookId: number;
  startedOn: string | null;
  endedOn: string | null;
  outcome: ReadingAttemptOutcome | null;
  origin: ReadingAttemptOrigin;
  externalProvider: string | null;
  externalId: string | null;
  /** This read's own stars; null when unrated. */
  rating: number | null;
  ratingExact?: number | null;
  /** This read's own CAWPILE scores; null when it has none, absent from servers without `cawpile-ratings`. */
  cawpile?: import("./cawpile").CawpileRating | null;
  totalSessions: number;
  totalSeconds: number;
  createdAt: string;
  updatedAt: string;
};

export type ReadingAttemptListResponse = {
  items: ReadingAttempt[];
  page: number;
  pageSize: number;
  total: number;
};

export type ReadingAttemptPatch = {
  startedOn?: string | null;
  endedOn?: string | null;
  outcome?: ReadingAttemptOutcome | null;
};

export type ResetBookReadingStateResponse = {
  readStatus: UserBookStatus;
};

export type BookFileRef = {
  id: number;
  format: string | null;
  role: string;
  sizeBytes: number | null;
  mediaOverlay?: EpubMediaOverlayCapability | null;
};

/** The kinds a real file can be. `BookMediaKind` adds the case where no format identifies one. */
export const CONCRETE_BOOK_MEDIA_KINDS = ["ebook", "audiobook", "comic"] as const;
export type ConcreteBookMediaKind = (typeof CONCRETE_BOOK_MEDIA_KINDS)[number];

export type BookMediaKind = ConcreteBookMediaKind | "unknown";

export type BookMediaProfile = {
  primaryMediaKind: BookMediaKind;
  hasEbook: boolean;
  hasAudio: boolean;
  hasComic: boolean;
};

type BookMediaFile = Pick<BookFileRef, "format" | "role">;

export const COVER_MEDIA = ["ebook", "audio"] as const;
export type CoverMedium = (typeof COVER_MEDIA)[number];

/** `size` on the cover route. `display` is a screen-sized copy for pages that show the cover large. */
export const COVER_IMAGE_SIZES = ["display"] as const;
export type CoverImageSize = (typeof COVER_IMAGE_SIZES)[number];

type CoverMediaFile = BookMediaFile & {
  mediaOverlay?: Pick<EpubMediaOverlayCapability, "available"> | null;
  mediaOverlayAvailable?: boolean | null;
};

export type CoverMedia = {
  hasEbook: boolean;
  hasAudio: boolean;
};

export function getCoverMedia(files: readonly CoverMediaFile[]): CoverMedia {
  let hasEbook = false;
  let hasAudio = false;

  for (const file of files) {
    if (file.role !== "content" && file.role !== "primary") continue;
    const format = file.format?.trim().toLowerCase();
    if (!format) continue;
    if (isAudioFormat(format)) hasAudio = true;
    else hasEbook = true;
    if (format === "epub" && (file.mediaOverlay?.available === true || file.mediaOverlayAvailable === true)) hasAudio = true;
  }

  return { hasEbook, hasAudio };
}

export function getPrimaryBookFile<T extends BookMediaFile>(files: readonly T[]): T | null {
  return (
    files.find((file) => file.role === "primary") ??
    files.find((file) => isContentBookFile(file)) ??
    files.find((file) => file.format != null) ??
    files[0] ??
    null
  );
}

export function getBookMediaKind(format: string | null | undefined): BookMediaKind {
  const normalized = format?.trim().toLowerCase();
  if (!normalized) return "unknown";
  if (isAudioFormat(normalized)) return "audiobook";
  if (isComicFormat(normalized)) return "comic";
  return "ebook";
}

export function getBookMediaProfile(files: readonly BookMediaFile[]): BookMediaProfile {
  // Covers and sidecars such as a folder image or an .nfo fall through getBookMediaKind as "ebook".
  const mediaKinds = files.filter((file) => file.role === "content" || file.role === "primary").map((file) => getBookMediaKind(file.format));
  return {
    primaryMediaKind: getBookMediaKind(getPrimaryBookFile(files)?.format),
    hasEbook: mediaKinds.includes("ebook"),
    hasAudio: mediaKinds.includes("audiobook"),
    hasComic: mediaKinds.includes("comic"),
  };
}

export type BookSeriesMembership = {
  seriesId: number;
  seriesName: string;
  seriesIndex: SeriesIndex | null;
  /** Volume, chapter or issue; null when unclassified. Absent from servers without `series-units`. */
  unit?: SeriesUnit | null;
  /**
   * The volume a chapter or issue belongs to, its run, read from its file or folder name. Absent from
   * servers without `series-units`; editable on servers with `series-runs`.
   */
  volumeIndex?: SeriesIndex | null;
  displayOrder: number;
  /** Series-level, shared by every book in the series and by every user. */
  expectedBookCount: number | null;
  /** `periodical` when the series is a magazine and the book one of its issues. Absent from servers without `magazines`. */
  kind?: SeriesKind;
};

export type BookCard = {
  id: number;
  libraryId?: number;
  status: string;
  /** The frame of the cover the book shows by default, which follows its primary file's medium rather than its library. A read-along EPUB takes its library's shape. */
  coverAspectRatio: CoverAspectRatio;
  title: string | null;
  authors: string[];
  seriesId?: number | null;
  seriesName: string | null;
  seriesIndex: SeriesIndex | null;
  /**
   * The unit of the position in `seriesIndex`: the primary series, or the series a series page lists.
   * Absent from servers without `series-units`.
   */
  seriesUnit?: SeriesUnit | null;
  /** The run of a chapter or issue in `seriesIndex`'s series. Absent from servers without `series-runs`. */
  seriesVolumeIndex?: SeriesIndex | null;
  seriesMemberships?: BookSeriesMembership[];
  files: BookFileRef[];
  publishedDate: string | null;
  publishedYear: number | null;
  language: string | null;
  genres: string[];
  rating: number | null;
  /** Fractional personal rating when present. Fall back to rating. */
  ratingExact?: number | null;
  readingProgress: number | null;
  readStatus: UserBookStatus | null;
  addedAt: string;
  updatedAt: string | null;
  coverVersion: string;
  metadataScore: number | null;
  hasCover: boolean;
  hasMetadataLocks: boolean;
  lockedFields: BookMetadataLockField[];
  subtitle: string | null;
  publisher: string | null;
  /** The edition's own name, such as "Full Cast". Sent by servers with `book-editions`. */
  editionName?: string | null;
  pageCount: number | null;
  isbn13: string | null;
  hardcoverId?: string | null;
  hardcoverEditionId?: string | null;
  narrators: string[];
  tags: string[];
  customMetadata: CustomMetadataBookValue[];
  collapsedSeries?: import("./series-collapse").CollapsedSeriesInfo;
  /** The issue this book is, when it is in a magazine: the one a series page lists, else the first. Sent only by servers with `magazines`. */
  issue?: BookIssue;
  /** The name of an undated issue's file, which is all that tells it apart. Sent with `issue`. */
  issueFileName?: string;
  /** Present when the book is linked with others the viewer can see. Sent only by servers with `book-links`. */
  linked?: import("./book-link").BookCardLinkInfo;
  /** `true` when a file of the book has a built story guide. Absent, never `false`, otherwise. Sent only by servers with `story-guide-counts`. */
  hasStoryGuide?: true;
};

export type BookDetailFile = {
  fileHash?: string | null;
  contentVersion?: string;
  id: number;
  format: string | null;
  role: string;
  sizeBytes: number | null;
  absolutePath: string;
  createdAt: string;
  filename: string | null;
  durationSeconds: number | null;
  mediaOverlay?: EpubMediaOverlayCapability | null;
};

export type ProviderIds = Partial<Record<MetadataProviderKey, string | null>>;

export type AudioMetadata = {
  narrators: NarratorRef[];
  durationSeconds: number | null;
  abridged: boolean;
  chapters: AudiobookChapter[] | null;
  chaptersSource?: AudiobookChapterSource | null;
  /** When the stored chapter list last changed; null for a derived or legacy list. */
  chaptersUpdatedAt?: string | null;
};

export type ReadAloudProgressSyncMode = "auto" | "disabled";

export type ReadAloudProgressSyncState = "enabled" | "disabled" | "unavailable";

export type ReadAloudProgressSyncUnavailableReason =
  | "no_media_overlay_epub"
  | "no_audio_files"
  | "missing_duration"
  | "duration_mismatch"
  /** The EPUB or the audiobook changed since the timings were made, so they are not used until it is aligned again. */
  | "source_changed";

/** What links the text to the audiobook: a narrated EPUB in the book, or timings saved without one. */
export type ReadAloudProgressSyncSource = "read_along" | "alignment";

export type ReadAloudProgressSync = {
  mode: ReadAloudProgressSyncMode;
  state: ReadAloudProgressSyncState;
  unavailableReason: ReadAloudProgressSyncUnavailableReason | null;
  overlayFileId: number | null;
  audioDurationSeconds: number | null;
  overlayDurationSeconds: number | null;
  durationDifferenceSeconds: number | null;
  durationDifferenceRatio: number | null;
  koreaderDownloadAvailable: boolean;
  /** Null when neither exists. A playable narrated EPUB is `overlayFileId`; sync alone may come from saved timings. */
  source?: ReadAloudProgressSyncSource | null;
};

/** Returned only for an opted-in book detail request when sync status requires a separate read. */
export type BookDetailReadAloudSyncDeferral = { readAloudSyncDeferred?: true };

export type BookFileWriteDisabledReason =
  "library_disabled" | "no_primary_file" | "format_not_supported" | "format_disabled" | "file_exceeds_size_limit";

/** Why one file of a book is not written. Per-file only: never reported as the book-level `reason`. */
export type BookFileWriteTargetSkipReason = "format_not_supported" | "format_disabled" | "file_exceeds_size_limit" | "not_content_file";

/** One file the book's write-back considered, with the fields its own format can hold. */
export type BookFileWriteTargetStatus = {
  fileId: number;
  format: string | null;
  writable: boolean;
  reason: BookFileWriteTargetSkipReason | null;
  writableFields: BookFileWriteField[];
};

export type BookFileWriteStatus = {
  enabled: boolean;
  reason: BookFileWriteDisabledReason | null;
  /** Union across writable files. Kept for released clients; prefer `targets` for anything per file. */
  writableFormats: BookFormat[];
  /** Union across writable files. Kept for released clients; prefer `targets` for anything per file. */
  writableFields: BookFileWriteField[];
  /** Every file write-back considered, in write order. Absent from servers that predate it. */
  targets?: BookFileWriteTargetStatus[];
};

export type BookDetail = {
  id: number;
  libraryId: number;
  libraryName: string;
  status: string;
  folderPath: string;
  addedAt: string;
  updatedAt: string | null;
  title: string | null;
  /** The text Library Order files the book under, equal to the title when nothing moves. Absent from servers without `title-sorting`. */
  sortTitle?: string | null;
  /** Where `sortTitle` came from. Absent from servers without `title-sorting`. */
  sortTitleSource?: SortTextSource;
  /** The language whose article rules generated `sortTitle`, set only while the source is automatic and a language has rules. */
  sortTitleLanguage?: string | null;
  subtitle: string | null;
  description: string | null;
  isbn10: string | null;
  isbn13: string | null;
  publisher: string | null;
  publishedDate: string | null;
  publishedYear: number | null;
  language: string | null;
  pageCount: number | null;
  seriesId?: number | null;
  seriesName: string | null;
  seriesIndex: SeriesIndex | null;
  seriesMemberships?: BookSeriesMembership[];
  rating: number | null;
  /** Fractional personal rating when present. Fall back to rating. */
  ratingExact?: number | null;
  /** The caller's CAWPILE scores beside `rating`; null when none, absent from servers without `cawpile-ratings`. */
  cawpile?: import("./cawpile").CawpileRating | null;
  personalNote: string | null;
  personalNoteUpdatedAt: string | null;
  communityRatings: BookCommunityRating[];
  coverSource: "extracted" | "custom" | null;
  coverMedia: CoverMedium[];
  covers: Record<CoverMedium, BookCoverSlot | null>;
  /** The frame of the cover the book shows by default: square when that is its audiobook art. Absent from servers that predate it. */
  coverAspectRatio?: CoverAspectRatio;
  coverVersion: string;
  hardcoverEditionId: string | null;
  providerIds: ProviderIds;
  /**
   * Record links for external providers' ids, keyed like `providerIds`: the page the id was applied
   * from, or the provider's own URL template. Built-in links stay with the client's templates.
   * Absent on older servers.
   */
  providerLinks?: Partial<Record<string, string>>;
  authors: { id: number; name: string; sortName: string | null }[];
  genres: string[];
  tags: string[];
  /** `genres` with their ids, in the same order, for linking to genre pages. Absent from older servers. */
  genreRefs?: { id: number; name: string }[];
  /** `tags` with their ids, in the same order. Absent from older servers. */
  tagRefs?: { id: number; name: string }[];
  files: BookDetailFile[];
  lastWrittenAt: string | null;
  metadataScore: number | null;
  readStatus: UserBookStatus | null;
  audioMetadata: AudioMetadata | null;
  readAloudSync: ReadAloudProgressSync;
  formatPriority: string[];
  comicMetadata: ComicMetadataFields | null;
  customMetadata: CustomMetadataBookValue[];
  lockedFields: BookMetadataLockField[];
  collections: { id: number; name: string }[];
  libraryReadOnly?: boolean;
  fileWriteStatus?: BookFileWriteStatus;
  /** Other books shown as this one, only those the viewer can see. Sent only by servers with `book-links`. */
  linkedBooks?: import("./book-link").LinkedBookSummary[];
  /** The link group this book belongs to, when it has one. */
  linkGroupId?: number | null;
  /** This book is its link group's main book. False when it is not linked. Absent from older servers. */
  linkIsLead?: boolean;
  /** This book drawn like its `linkedBooks`, to list it among them. Null when it is not linked; absent from servers without `book-editions`. */
  linkSelf?: import("./book-link").LinkedBookSummary | null;
  /** What sets this edition apart: "Full Cast", "25th Anniversary". Sent, null when unset, by servers with `book-editions`. */
  editionName?: string | null;
  /** The work's first publication year, which this edition's `publishedYear` may be later than. Sent like `editionName`. */
  originalPublishedYear?: number | null;
  /** The issue this book is, when it is in a magazine. Sent only by servers with `magazines`. */
  issue?: BookIssue;
};

export type BookCoverSlot = {
  source: "extracted" | "custom";
  updatedAt: string;
  width: number | null;
  height: number | null;
};

export type BookMetadataSaveResult = {
  book: BookDetail;
  write: WriteResult | null;
  libraryAutoWriteEnabled: boolean;
  /** Present only when the save held back a rename for a reason the client words itself. */
  rename?: FileRenameResult;
};

export type BookMetadataRefreshPreviewFields = {
  isbn10?: string | null;
  isbn13?: string | null;
  title?: string | null;
  subtitle?: string | null;
  description?: string | null;
  authors?: string[];
  genres?: string[];
  publisher?: string | null;
  publishedDate?: string | null;
  publishedYear?: number | null;
  originalPublishedYear?: number | null;
  language?: string | null;
  pageCount?: number | null;
  seriesName?: string | null;
  seriesIndex?: SeriesIndex | null;
  seriesMemberships?: MetadataSeriesMembership[] | null;
  communityRatings?: BookCommunityRating[];
  coverUrl?: string;
  audioCoverUrl?: string;
  googleBooksId?: string | null;
  goodreadsId?: string | null;
  amazonId?: string | null;
  hardcoverId?: string | null;
  hardcoverEditionId?: string | null;
  openLibraryId?: string | null;
  itunesId?: string | null;
  audibleId?: string | null;
  librofmId?: string | null;
  koboId?: string | null;
  comicvineId?: string | null;
  ranobedbId?: string | null;
  lubimyczytacId?: string | null;
  aladinId?: string | null;
  /** Ids from external providers, keyed by provider. Absent on older servers. */
  externalProviderIds?: Partial<Record<string, string | null>>;
  audioMetadata?: {
    narrators?: string[];
    durationSeconds?: number | null;
    abridged?: boolean | null;
    chapters?: AudiobookChapter[];
  };
  comicMetadata?: ComicMetadataFields;
};

export type BookMetadataRefreshPreviewResponse = {
  metadata: BookMetadataRefreshPreviewFields;
  diagnostics: MetadataFetchDiagnostics;
};

export type BookKoboReadingState = {
  status: string | null;
  progressPercent: number | null;
  createdAtKobo: string | null;
  lastModifiedKobo: string | null;
  priorityTimestamp: string | null;
  updatedAt: string;
};

export type BookKoboSnapshotState = {
  deviceId: number;
  deviceName: string;
  snapshotId: number;
  snapshotUpdatedAt: string;
  inSnapshot: boolean;
  synced: boolean | null;
  pendingDelete: boolean | null;
  isNew: boolean | null;
  removedByDevice: boolean | null;
  fileHash: string | null;
  metadataHash: string | null;
};

export type BookKoboState = {
  eligibleForKoboSync: boolean;
  syncCollections: string[];
  readingState: BookKoboReadingState | null;
  snapshots: BookKoboSnapshotState[];
};

export type BooksPage = {
  items: BookCard[];
  /** Cards: what paging counts. With a collapse flag, one card can stand for several books. */
  total: number;
  page: number;
  size: number;
  /** Books behind the cards, set when a collapse flag folded any together. Equals `total` otherwise. */
  bookTotal?: number;
  /** `bookTotal` with linked editions counted once, set when the listing folds them (`collapseLinked`). */
  workTotal?: number;
};

export type BookFormatFacet = {
  format: BookFilterFormat;
  count: number;
  /** `count` with linked editions counted once. */
  workCount: number;
};

/**
 * Counts for a library's browse header, from the same query as its listing. `total` and the
 * format counts are books, never collapsed-series cards. A format counts every book holding a
 * file in it, which is how the `format` filter matches, and it is counted without the root-level
 * format rule so picking one format still shows the others. The work counts are the same with
 * linked editions counted once, as a listing with `collapseLinked` shows them.
 */
export type LibraryBookFacets = {
  total: number;
  libraryTotal: number;
  workTotal: number;
  libraryWorkTotal: number;
  formats: BookFormatFacet[];
};

export type BookRecommendation = {
  id: number;
  title: string | null;
  coverAspectRatio: CoverAspectRatio;
  updatedAt: string | null;
  /** The book card's cover cache key. Absent from servers that predate it, where `updatedAt` serves. */
  coverVersion?: string;
  hasCover: boolean;
  authors: string[];
  readStatus: UserBookStatus | null;
  isAudiobook?: boolean;
  isComic?: boolean;
  /** The issue a similar book is of the magazine in `seriesName`. Both absent for any other book, and from servers that predate them. */
  issue?: BookIssue;
  seriesName?: string;
};

/** A recommendation row before a user's read status is attached, for lookups that have no user in scope. */
export type UnscopedBookRecommendation = Omit<BookRecommendation, "readStatus">;

export type SeriesBookRecommendation = {
  id: number;
  title: string | null;
  coverAspectRatio: CoverAspectRatio;
  updatedAt: string | null;
  /** The book card's cover cache key. Absent from servers that predate it, where `updatedAt` serves. */
  coverVersion?: string;
  seriesIndex: SeriesIndex | null;
  hasCover: boolean;
  authors: string[];
  readStatus: UserBookStatus | null;
  isAudiobook?: boolean;
  isComic?: boolean;
  /** Set when the series is a magazine. */
  issue?: BookIssue;
};

export type CoverSearchResult = {
  url: number | string; // ID for proxy or direct URL
  previewUrl: string;
  sourceUrl: string;
  width: number;
  height: number;
  source: string;
};

/** `GET /books/cover/search` answers with a bare array of results, not an envelope. */
export type CoverSearchResponse = CoverSearchResult[];
