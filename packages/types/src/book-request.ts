import type { BookRequestVerificationReason } from "./book-request-review";
import type { BookRequestDownloadItem } from "./download-client";
import { AUDIO_FORMAT_LIST, COMIC_FORMAT_LIST, EBOOK_FORMAT_LIST } from "./book";

/** What a book can be requested as: an ebook or an audiobook, alone or as a pair. */
export const BOOK_REQUEST_MEDIA_KINDS = ["ebook", "audiobook"] as const;
export type BookRequestMediaKind = (typeof BOOK_REQUEST_MEDIA_KINDS)[number];

/** The `ebook` API kind covers readable books and comics; audio stays a separate request. */
export const BOOK_REQUEST_FORMATS_BY_MEDIA_KIND: Readonly<Record<BookRequestMediaKind, readonly string[]>> = {
  ebook: [...EBOOK_FORMAT_LIST, ...COMIC_FORMAT_LIST],
  audiobook: AUDIO_FORMAT_LIST,
};

/**
 * A medium requests no longer offer, still carried by requests made before it was retired. Those
 * rows keep loading, and can be cancelled, hidden or deleted; nothing creates one any more, and
 * nothing fetches a release for one.
 */
export type LegacyBookRequestMediaKind = "comic";

/** Every medium a stored request can carry, including the retired one. */
export type StoredBookRequestMediaKind = BookRequestMediaKind | LegacyBookRequestMediaKind;

export function isBookRequestMediaKind(value: string): value is BookRequestMediaKind {
  return (BOOK_REQUEST_MEDIA_KINDS as readonly string[]).includes(value);
}

/**
 * Whether a library lets in any format of a medium, judged by its own format list, where an empty
 * list lets in everything. A book in a library limited to other formats cannot take that medium as
 * a second format: the Library Dock would refuse the files when they arrive, and the request would
 * stop at review instead of landing anywhere.
 */
export function libraryTakesMedium(allowedFormats: readonly string[], mediaKind: string): boolean {
  const allowed = allowedFormats.map((format) => format.trim().toLowerCase()).filter(Boolean);
  if (allowed.length === 0) return true;
  if (!isBookRequestMediaKind(mediaKind)) return false;
  return BOOK_REQUEST_FORMATS_BY_MEDIA_KIND[mediaKind].some((format) => allowed.includes(format));
}

/** Bounds exact indexer passes before the title-and-author fallback. */
export const MAX_BOOK_REQUEST_SEARCH_ISBNS = 8;

/**
 * A .torrent is a few kilobytes of metadata; anything larger is not one. Shared so the grab dialog
 * refuses a file before uploading it rather than learning the ceiling from a 400.
 */
export const MAX_TORRENT_FILE_BYTES = 2 * 1024 * 1024;

export const BOOK_REQUEST_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "cancelled",
  "searching",
  "grabbed",
  "downloading",
  "importing",
  "needs_review",
  "available",
  "failed",
] as const;
export type BookRequestStatus = (typeof BOOK_REQUEST_STATUSES)[number];

/**
 * Statuses that hold a claim on the requested work. A second request for the same work is
 * folded into the existing one while it is in one of these; once it leaves, the work can be
 * requested again (a rejected request may be re-argued, an available book may be removed).
 * Kept in sync with the partial unique index on `book_requests.dedupe_key`.
 */
export const ACTIVE_BOOK_REQUEST_STATUSES: readonly BookRequestStatus[] = [
  "pending",
  "approved",
  "searching",
  "grabbed",
  "downloading",
  "importing",
  "needs_review",
];

/**
 * Grouping token for a title or an author name. Shared so the search list collapses exactly the
 * candidates the server would fold into one request, rather than approximating that rule twice.
 *
 * The allowlist is every Unicode letter and number rather than `a-z0-9`. An ASCII title tokenizes
 * identically either way; a Cyrillic, CJK, Greek or Arabic one used to lose every character and
 * come back empty, which on a multilingual app meant every non-Latin title of a medium shared one
 * key. Diacritics are still folded first, so "Les Misérables" and "les miserables" agree.
 */
export function normalizeWorkToken(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

function fnv1a(value: string): string {
  let hash = 0x811c9dc5;
  for (const char of value) {
    hash = Math.imul(hash ^ char.codePointAt(0)!, 0x01000193) >>> 0;
  }
  return hash.toString(16);
}

/**
 * A title no allowlist can tokenize - punctuation, symbols or emoji alone - hashed so it still
 * identifies itself.
 *
 * Rare, and the alternative is what makes it worth handling: a token that comes back empty either
 * collapses every such title onto one shared key, or leaves the work with no key at all. Both are
 * wrong in the same direction, and the second requester of the day pays for it.
 */
function rawTitleToken(title: string): string {
  return `x${fnv1a(title.trim().toLowerCase())}`;
}

/**
 * The width of `book_requests.dedupe_key`. The submission DTO allows a 500-character title beside a
 * 255-character author, so an unbounded work key overflowed the column and reached the requester as
 * a Postgres 22001 dressed up as a 500.
 */
const MAX_DEDUPE_KEY = 500;

/** How much of one token a shortened work key spends, chosen so two of them plus the frame fit. */
const MAX_WORK_KEY_TOKEN = 160;

/**
 * Truncated with the full token's hash appended rather than simply cut. Two long titles sharing
 * their first hundred and sixty characters - a series with a common prefix, a subtitle-heavy
 * edition - would otherwise collapse onto one key, and dedupe would fold two different books into
 * one request. `~` cannot appear in a token, so a shortened key can never collide with a whole one.
 */
function boundToken(token: string): string {
  return token.length <= MAX_WORK_KEY_TOKEN ? token : `${token.slice(0, MAX_WORK_KEY_TOKEN)}~${fnv1a(token)}`;
}

/**
 * The key two records share when they describe the same work in the same medium.
 *
 * Shortened only when the whole key would not fit the column, rather than at a fixed token width.
 * A stored key is only useful while the probe still computes it: shortening one that already fits
 * would change what every existing request of a long-titled work is filed under, and the next
 * person to ask for that book would open a second request instead of joining theirs.
 */
export function bookRequestWorkKey(title: string, author: string | null | undefined, mediaKind: BookRequestMediaKind): string {
  const titleToken = normalizeWorkToken(title) || rawTitleToken(title);
  const authorToken = normalizeWorkToken(author ?? "");

  const key = `work:${titleToken}:${authorToken}:${mediaKind}`;
  if (key.length <= MAX_DEDUPE_KEY) return key;
  return `work:${boundToken(titleToken)}:${boundToken(authorToken)}:${mediaKind}`;
}

/**
 * Statuses a release may be grabbed from. `failed` is included so a bad release can be replaced
 * without re-approving. Shared so a card cannot offer a button the grab endpoint would refuse.
 */
export const GRABBABLE_BOOK_REQUEST_STATUSES: readonly BookRequestStatus[] = ["approved", "searching", "failed"];

export function isGrabbableBookRequestStatus(status: BookRequestStatus): boolean {
  return GRABBABLE_BOOK_REQUEST_STATUSES.includes(status);
}

/**
 * Whether one person is the one a request is theirs to fulfil.
 *
 * Usually the requester, because a self-serve row is created by the person about to fulfil it.
 * Not always: one live request per work, so a self-fulfiller whose submission collides with
 * somebody else's undriven request takes that row on rather than opening a second one, and
 * `fulfillerUserId` records that it is now theirs. Null means nobody took it on, and the
 * requester is the fulfiller by construction - which is also every row created before the
 * column existed.
 *
 * Shared so the UI cannot offer an action `assertCanFulfil` would refuse, and holds no permission
 * check: the caller still needs `book_request_self_fulfill`, or to be moderating the queue.
 */
export function isBookRequestFulfiller(request: Pick<BookRequestItem, "userId" | "fulfillerUserId">, userId: number | null | undefined): boolean {
  if (userId === null || userId === undefined) return false;
  return (request.fulfillerUserId ?? request.userId) === userId;
}

/** Statuses an approver may close by pointing at a book or Book Dock file. */
export const FULFILLABLE_BOOK_REQUEST_STATUSES: readonly BookRequestStatus[] = [
  "pending",
  "approved",
  "searching",
  "grabbed",
  "downloading",
  "importing",
  "needs_review",
  "failed",
];

export function isFulfillableBookRequestStatus(status: BookRequestStatus): boolean {
  return FULFILLABLE_BOOK_REQUEST_STATUSES.includes(status);
}

/**
 * Statuses a request can still be walked back from: everything that has not settled. Stopping a
 * grab mid-flight is the only exit a request that stalled in `downloading` or `needs_review` ever
 * gets, so the list is deliberately wider than the pending-or-approved pair it started as.
 */
export const CANCELLABLE_BOOK_REQUEST_STATUSES: readonly BookRequestStatus[] = [
  "pending",
  "approved",
  "searching",
  "grabbed",
  "downloading",
  "importing",
  "needs_review",
  "failed",
];

export function isCancellableBookRequestStatus(status: BookRequestStatus): boolean {
  return CANCELLABLE_BOOK_REQUEST_STATUSES.includes(status);
}

/**
 * Statuses background fulfilment work may still write to. The three that are missing are the
 * decisions a person made and expects to stand: a poll that was already in flight, an import that
 * was already extracting or a watchdog sweep must not drag a cancelled, rejected or already-filed
 * request back into the pipeline.
 */
export const WORKER_WRITABLE_BOOK_REQUEST_STATUSES: readonly BookRequestStatus[] = [
  "pending",
  "approved",
  "searching",
  "grabbed",
  "downloading",
  "importing",
  "needs_review",
  "failed",
];

/**
 * Statuses nothing is still working on, which is what makes hiding or deleting one safe. `failed`
 * is both settled and cancellable on purpose: it can be retried, given up on, or tidied away.
 */
export const SETTLED_BOOK_REQUEST_STATUSES: readonly BookRequestStatus[] = ["rejected", "cancelled", "available", "failed"];

export function isSettledBookRequestStatus(status: BookRequestStatus): boolean {
  return SETTLED_BOOK_REQUEST_STATUSES.includes(status);
}

/**
 * Why automation handed a request back to a person, as a stable value rather than as the prose
 * that accompanies it. The prose is written in English at the point of failure and stays as the
 * fallback for the reasons nothing has classified; the code is what the UI translates.
 *
 * Parameters live in `failureMeta` rather than being interpolated into the code, so a translator
 * can put the number wherever their language wants it.
 */
export const BOOK_REQUEST_HANDBACK_CODES = [
  /** Automatic grabbing is switched off, so nothing was ever going to look for a release. */
  "AUTOMATION_DISABLED",
  /** The request has nowhere to file a book, which grab refuses before downloading anything. */
  "NO_DESTINATION",
  /** The per-request budget of automated attempts is spent. Carries `attempts`. */
  "ATTEMPT_LIMIT",
  /** The indexer search itself failed rather than coming back empty. Carries `detail`. */
  "SEARCH_FAILED",
  /**
   * Nothing was searched, because no indexer is configured at all. Kept apart from the two states
   * below it: the score floor and the profile are both answers about releases, and reporting one
   * of those for a search that never ran sends the operator to tune a number that had no bearing
   * on anything.
   */
  "NO_SOURCES_CONFIGURED",
  /** Nothing was searched, because every configured indexer is switched off. A toggle away. */
  "NO_SOURCES_ENABLED",
  /** Indexers are enabled, but not one of them carries the requested medium. */
  "MEDIUM_UNCOVERED",
  /** A release profile is active for this medium and nothing the search returned fell in a tier. */
  "PROFILE_EXCLUDED_ALL",
  /** Releases were good enough, but none of them names the narrator asked for. Carries `narrator`. */
  "NARRATOR_NOT_FOUND",
  /** Several recordings were good enough and nobody said which narrator to take. Carries `count`. */
  "NARRATOR_UNDECIDED",
  /** Everything good enough has already been tried for this request. */
  "ALL_TRIED",
  /** Nothing cleared the operator's score floor. Carries `floor`. */
  "BELOW_SCORE_FLOOR",
  /** Everything good enough was ruled out by an earlier refusal in the same pass. */
  "ALL_BLOCKED",
  /**
   * Not automation at all: a self-serve request whose picker was opened and never acted on. Swept
   * so it stops holding the dedupe claim on a work nobody is actually fetching.
   */
  "ABANDONED",
  /**
   * Not automation either: the download finished, but BookOrbit could not read what it left on
   * disk, so nothing was imported. Carries `path`, the location BookOrbit tried to read.
   */
  "DOWNLOAD_UNREADABLE",
] as const;

export type BookRequestHandbackCode = (typeof BOOK_REQUEST_HANDBACK_CODES)[number];

/**
 * Why a finished download is waiting on a person, carried in the needs-review notification's `meta`
 * so a client can word it. Reasons without a code stay as the server's English text.
 */
export type BookRequestReviewNoticeCode =
  BookRequestVerificationReason | "held_on_request" | "multiple_books" | "release_too_large" | "no_destination_folder";

export interface BookRequestReviewNotice {
  reviewCode: BookRequestReviewNoticeCode;
  /** Separate books found, with `multiple_books`. */
  count?: number;
}

/** Values a handback message interpolates. Deliberately flat: these are message parameters. */
export type BookRequestFailureMeta = Record<string, string | number>;

/**
 * Why a submission was turned down, as a stable value rather than as the sentence beside it.
 *
 * Every refusal the submit endpoint raises is copy this application wrote about a rule this
 * instance applies, so a client that can only repeat the English is a client that cannot
 * translate any of them. A refusal that originates outside - a tracker saying no - deliberately
 * carries no code, because there is nothing to translate there either.
 *
 * Parameters live in `errorMeta` for the same reason handback parameters live in `failureMeta`:
 * a translator has to be able to put the number where their language wants it.
 */
export const BOOK_REQUEST_SUBMIT_ERROR_CODES = [
  /** The title was blank once trimmed, so there is no work to ask for. */
  "SUBMIT_TITLE_REQUIRED",
  /** Self-fulfilment was asked for by somebody who does not hold the permission. */
  "SUBMIT_SELF_FULFIL_FORBIDDEN",
  /** The requester named a destination library they cannot reach. */
  "SUBMIT_LIBRARY_FORBIDDEN",
  /** A folder was named with no library for it to sit in. */
  "SUBMIT_FOLDER_NEEDS_LIBRARY",
  /** The named folder belongs to some other library than the named destination. */
  "SUBMIT_FOLDER_NOT_IN_LIBRARY",
  /** A self-server fell through to an instance default they cannot reach. */
  "SUBMIT_DEFAULT_LIBRARY_UNREACHABLE",
  /** Nobody decides on this request later, so it needs a destination now. */
  "SUBMIT_DESTINATION_REQUIRED",
  /** The cap on self-serve downloads in flight is full. Carries `limit`. */
  "SUBMIT_SELF_SERVE_LIMIT",
  /** Somebody else was named as the requester by a caller who may not file on their behalf. */
  "SUBMIT_ON_BEHALF_FORBIDDEN",
  /** The named requester does not exist, or is not an account that could file this itself. */
  "SUBMIT_ON_BEHALF_UNKNOWN_USER",
  /** The book a request was asked to join is gone, or sits in a library the requester cannot reach. */
  "SUBMIT_TARGET_BOOK_NOT_FOUND",
  /** The book a request was asked to join already has the requested medium. Carries `mediaKind`. */
  "SUBMIT_TARGET_BOOK_HAS_MEDIUM",
] as const;

export type BookRequestSubmitErrorCode = (typeof BOOK_REQUEST_SUBMIT_ERROR_CODES)[number];

/** The code a submission was refused with, where it carried one. Null is "we do not know". */
export function bookRequestSubmitErrorCode(value: unknown): BookRequestSubmitErrorCode | null {
  return typeof value === "string" && (BOOK_REQUEST_SUBMIT_ERROR_CODES as readonly string[]).includes(value)
    ? (value as BookRequestSubmitErrorCode)
    : null;
}

/** Stable reasons an action against an existing request was refused. */
export const BOOK_REQUEST_ACTION_ERROR_CODES = [
  /** Approve and reject only apply while a request is pending. Carries `action` and `status`. */
  "BOOK_REQUEST_NOT_PENDING",
  /** The request has already reached a state that cannot be cancelled. Carries `status`. */
  "BOOK_REQUEST_NOT_CANCELLABLE",
  /** Approval cannot continue until a destination library is selected. */
  "BOOK_REQUEST_DESTINATION_REQUIRED",
  /** The caller is not allowed to perform the named lifecycle action. Carries `action`. */
  "BOOK_REQUEST_ACTION_FORBIDDEN",
  /** Another transition committed after the action read the row. Carries `action` and `status`. */
  "BOOK_REQUEST_STALE_TRANSITION",
] as const;

export type BookRequestActionErrorCode = (typeof BOOK_REQUEST_ACTION_ERROR_CODES)[number];

export function bookRequestActionErrorCode(value: unknown): BookRequestActionErrorCode | null {
  return typeof value === "string" && (BOOK_REQUEST_ACTION_ERROR_CODES as readonly string[]).includes(value)
    ? (value as BookRequestActionErrorCode)
    : null;
}

/** One metadata record that contributed to a grouped work result. */
export interface BookRequestMetadataSource {
  providerKey: string;
  providerId: string;
  providerLabel: string;
  isbn10: string | null;
  isbn13: string | null;
}

export function normalizeBookRequestIsbn(value: string | null | undefined): string | null {
  const normalized = (value ?? "").replace(/[^0-9Xx]/g, "").toUpperCase();
  return normalized || null;
}

export function isValidBookRequestIsbn10(value: string): boolean {
  if (!/^\d{9}[\dX]$/.test(value)) return false;
  let sum = 0;
  for (let index = 0; index < 10; index += 1) {
    const digit = index === 9 && value[index] === "X" ? 10 : Number(value[index]);
    sum += digit * (10 - index);
  }
  return sum % 11 === 0;
}

export function isValidBookRequestIsbn13(value: string): boolean {
  if (!/^\d{13}$/.test(value) || (!value.startsWith("978") && !value.startsWith("979"))) return false;
  let sum = 0;
  for (let index = 0; index < 13; index += 1) {
    sum += Number(value[index]) * (index % 2 === 0 ? 1 : 3);
  }
  return sum % 10 === 0;
}

export function bookRequestIsbn10To13(value: string): string {
  const body = `978${value.slice(0, 9)}`;
  let sum = 0;
  for (let index = 0; index < body.length; index += 1) {
    sum += Number(body[index]) * (index % 2 === 0 ? 1 : 3);
  }
  return `${body}${(10 - (sum % 10)) % 10}`;
}

/** Canonical ISBN-13, including a converted ISBN-10 where that is the only valid identifier. */
export function canonicalizeBookRequestIsbn(isbn10: string | null | undefined, isbn13: string | null | undefined): string | null {
  const normalized13 = normalizeBookRequestIsbn(isbn13);
  if (normalized13 && isValidBookRequestIsbn13(normalized13)) return normalized13;

  const normalized10 = normalizeBookRequestIsbn(isbn10);
  if (normalized10 && isValidBookRequestIsbn10(normalized10)) return bookRequestIsbn10To13(normalized10);
  return null;
}

/** The work as it looked at request time, so the request stays readable if the provider moves on. */
export interface BookRequestWorkSnapshot {
  title: string;
  subtitle: string | null;
  authors: string[];
  seriesName: string | null;
  seriesIndex: number | null;
  isbn10: string | null;
  isbn13: string | null;
  publishedYear: number | null;
  language: string | null;
  coverUrl: string | null;
  providerKey: string | null;
  providerId: string | null;
  metadataSources: BookRequestMetadataSource[];
}

export interface BookRequestSubscriber {
  userId: number;
  username: string;
  name: string;
}

export interface BookRequestItem extends BookRequestWorkSnapshot {
  id: number;
  userId: number;
  requesterUsername: string;
  requesterName: string;
  /** A retired medium only on a request made before it was retired; see `LegacyBookRequestMediaKind`. */
  mediaKind: StoredBookRequestMediaKind;
  status: BookRequestStatus;
  preferredFormats: string[];
  /** Who should read an audiobook, when the requester said. Always null on an ebook. */
  narrator: string | null;
  note: string | null;
  targetLibraryId: number | null;
  targetLibraryName: string | null;
  targetFolderId: number | null;
  decidedByUserId: number | null;
  decidedByUsername: string | null;
  /** The decider's display name. Null when nobody has decided, or when that account is gone. */
  decidedByName: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  matchedBookId: number | null;
  bookDockFileId: number | null;
  /**
   * Created by somebody fulfilling it themselves rather than asking for it. Badged in the
   * moderation queue, and never waiting on a decision.
   */
  selfServe: boolean;
  /**
   * Who may drive fulfilment when that is not the requester, which happens when a self-fulfiller's
   * own submission collides with somebody else's undriven request and they take it on. Null
   * everywhere else, including on a self-serve row whose requester is its own fulfiller.
   */
  fulfillerUserId: number | null;
  statusReason: string | null;
  /**
   * Set only where a failure has been classified, which today means automation handing a request
   * back or a finished download that could not be read. Null elsewhere, and the UI falls back to
   * `statusReason` when it is.
   */
  failureCode: BookRequestHandbackCode | null;
  failureMeta: BookRequestFailureMeta | null;
  subscribers: BookRequestSubscriber[];
  /** The most recent grab attempt, so a card can show live progress. Null before the first grab. */
  download: BookRequestDownloadItem | null;
  /** Whether the signed-in user has hidden this from their own list. Never shared between users. */
  dismissed: boolean;
  /**
   * The other half of an ebook and audiobook pair. Set on both halves, so either one names the
   * other; null on every request made on its own.
   */
  companionRequestId: number | null;
  /**
   * The book this request's files join when they arrive, rather than becoming a book of their own.
   * Set when a missing format was requested from a book's page, and on the second half of a pair
   * once the first half has landed.
   */
  targetBookId: number | null;
  /**
   * The companion itself, present only on a list asked for with `groupPairs`, and only when the
   * caller can see it. A pair is then one entry, led by its ebook half.
   */
  companion?: BookRequestItem | null;
  createdAt: string;
  updatedAt: string;
}

/** The medium on the other side of a pair. */
export function bookRequestCompanionKind(mediaKind: BookRequestMediaKind): BookRequestMediaKind {
  return mediaKind === "ebook" ? "audiobook" : "ebook";
}

export interface BookRequestPage {
  items: BookRequestItem[];
  total: number;
}

export interface BookRequestRequesterOption {
  userId: number;
  username: string;
  name: string;
}

export interface CreateBookRequestPayload extends Partial<BookRequestWorkSnapshot> {
  title: string;
  mediaKind: BookRequestMediaKind;
  targetLibraryId?: number | null;
  targetFolderId?: number | null;
  preferredFormats?: string[];
  /** Who should read it. Only kept on an audiobook. Advertised by the `book-request-narrator` server feature. */
  narrator?: string | null;
  note?: string | null;
  /**
   * Fulfil this one yourself instead of queueing it. Refused server-side without
   * `book_request_self_fulfill`, and never inferred from the permission.
   */
  selfServe?: boolean;
  /**
   * File this on somebody else's behalf. Refused without `manage_book_requests`, and every rule
   * the submission applies then reads from the subject rather than the caller. Omitted is the
   * ordinary case: the caller is the requester.
   */
  userId?: number;
  /**
   * The book the arriving files should join, for a format that book is missing. Advertised by the
   * `book-request-pairs` server feature.
   */
  targetBookId?: number;
}

/** What one half of a pair may set for itself; everything else about the work is shared. */
export interface BookRequestPairHalfPayload {
  targetLibraryId?: number | null;
  targetFolderId?: number | null;
  preferredFormats?: string[];
  /** The cover this half shows, when it differs from the pair's: audiobook art is square. */
  coverUrl?: string | null;
}

export interface BookRequestPairAudiobookPayload extends BookRequestPairHalfPayload {
  /** Who should read it. Advertised by the `book-request-narrator` server feature. */
  narrator?: string | null;
}

/**
 * An ebook and an audiobook of one work, asked for together. Each half is submitted under the same
 * rules a single request is, so either one may join a request that already exists or arrive
 * already available, and the two are linked whichever way each one went.
 */
export interface CreateBookRequestPairPayload extends Partial<BookRequestWorkSnapshot> {
  title: string;
  note?: string | null;
  selfServe?: boolean;
  userId?: number;
  ebook?: BookRequestPairHalfPayload;
  audiobook?: BookRequestPairAudiobookPayload;
}

export interface BookRequestPairSubmitResult {
  ebook: BookRequestSubmitResult;
  audiobook: BookRequestSubmitResult;
}

/**
 * What submitting answers with. `subscribed` is the whole reason this is not just the request:
 * one live request per work, so a submission for a work somebody already asked for attaches the
 * caller to that row rather than opening a second, and the form says something different for each.
 */
export interface BookRequestSubmitResult {
  request: BookRequestItem;
  /** True when the work was already requested and the caller was attached to it instead. */
  subscribed: boolean;
}

export interface DecideBookRequestPayload {
  decisionNote?: string | null;
  /** Approver may reroute the request to a different library than the requester picked. */
  targetLibraryId?: number | null;
  targetFolderId?: number | null;
}

export interface FulfillBookRequestPayload {
  bookDockFileId?: number | null;
  matchedBookId?: number | null;
  note?: string | null;
}

/**
 * What the request UI needs to annotate a metadata search result before anything is submitted:
 * whether the library already has it, and whether someone already asked for it.
 */
export interface BookRequestAvailabilityQuery {
  isbn13?: string | null;
  title: string;
  author?: string | null;
  mediaKind: BookRequestMediaKind;
  providerKey?: string | null;
  providerId?: string | null;
}

export interface BookRequestAvailability {
  ownedBookId: number | null;
  existingRequestId: number | null;
  existingRequestStatus: BookRequestStatus | null;
  /** True when the signed-in user is the requester or already a subscriber on that request. */
  alreadySubscribed: boolean;
}

export interface BookRequestSummary {
  pending: number;
  active: number;
  mine: number;
  /** Unfiltered, non-dismissed totals for the request-page tabs. */
  mineTotal: number;
  allTotal: number;
}

/**
 * Columns the request list can be ordered by. Shared so the table cannot offer a sort the query
 * does not know how to build, and so a rename breaks the client at compile time.
 */
export const BOOK_REQUEST_SORT_FIELDS = ["createdAt", "title", "mediaKind", "requester", "status"] as const;
export type BookRequestSortField = (typeof BOOK_REQUEST_SORT_FIELDS)[number];

export const BOOK_REQUEST_SORT_DIRECTIONS = ["asc", "desc"] as const;
export type BookRequestSortDirection = (typeof BOOK_REQUEST_SORT_DIRECTIONS)[number];

/** One page of the queue is the most a selection can hold, so the batch stays bounded. */
export const BOOK_REQUEST_BULK_LIMIT = 100;

export interface BulkBookRequestsPayload {
  ids: number[];
}

/**
 * The one bulk action that carries more than ids. A rejection is a sentence to the people who
 * asked, and refusing forty requests for the same reason is exactly when writing it forty times
 * is the wrong shape.
 */
export interface BulkRejectBookRequestsPayload extends BulkBookRequestsPayload {
  decisionNote?: string | null;
}

export interface BookRequestBulkFailure {
  id: number;
  /** Named rather than numbered, because the message that carries this is read by a person. */
  title: string;
  reason: string;
  errorCode: BookRequestActionErrorCode | BookRequestSubmitErrorCode | null;
  errorMeta: BookRequestFailureMeta | null;
}

/**
 * A bulk action is not atomic. One request may have no destination library while the rest are
 * fine, and failing the whole batch over it would be worse than reporting it, so every id comes
 * back in exactly one of the two lists.
 */
export interface BookRequestBulkResult {
  updated: BookRequestItem[];
  failed: BookRequestBulkFailure[];
  /**
   * Requests the action took off the caller's list entirely (a deletion, or leaving a request
   * somebody else made), which have no item left to report. Absent on the actions that existed
   * before it, so a released client that decodes only the two lists above is unaffected.
   */
  removed?: number[];
}

/**
 * The sections a request list can be narrowed to, as the page names them rather than as the
 * pipeline does. `hidden` holds only the rows the viewer hid; every other view leaves them out.
 * Optional on the list routes: a caller that sends none gets the list it always got.
 */
export const BOOK_REQUEST_LIST_VIEWS = ["needs_action", "in_progress", "finished", "closed", "hidden"] as const;
export type BookRequestListView = (typeof BOOK_REQUEST_LIST_VIEWS)[number];

/** The statuses behind each view other than `hidden`, shared so the counts and the list agree. */
export const BOOK_REQUEST_VIEW_STATUSES: Record<Exclude<BookRequestListView, "hidden">, readonly BookRequestStatus[]> = {
  needs_action: ["pending", "approved", "needs_review", "failed"],
  in_progress: ["searching", "grabbed", "downloading", "importing"],
  finished: ["available"],
  closed: ["rejected", "cancelled"],
};

/** The longest list search the routes accept. */
export const BOOK_REQUEST_SEARCH_MAX_LENGTH = 200;

/**
 * Row counts for one list under the filters it was asked with, one per view. `active` is every row
 * that is not hidden. `awaitingManualPick` counts the approved rows automation handed back because
 * automatic grabbing is off, which is what the list's banner reports instead of every row repeating it.
 */
export interface BookRequestViewCounts {
  active: number;
  needs_action: number;
  in_progress: number;
  finished: number;
  closed: number;
  hidden: number;
  awaitingManualPick: number;
}

/** The most requests "select all matching" will gather; a larger match is reported as truncated. */
export const BOOK_REQUEST_SELECT_ALL_LIMIT = 5000;

/**
 * One request matched by a list's filters, with just enough to decide which bulk actions reach it.
 * `rowId` is the list row it sits in: its own id, or the id of the ebook half a pair folds into.
 */
export interface BookRequestSelectionEntry {
  id: number;
  rowId: number;
  title: string;
  mediaKind: StoredBookRequestMediaKind;
  status: BookRequestStatus;
  userId: number;
  fulfillerUserId: number | null;
  /** Hidden by the caller. */
  dismissed: boolean;
  /** The caller follows this request without having made it. */
  subscribed: boolean;
}

export interface BookRequestSelection {
  items: BookRequestSelectionEntry[];
  /** Rows (not requests) the filters match, the same figure the list reports as its total. */
  totalRows: number;
  /** More matched than `BOOK_REQUEST_SELECT_ALL_LIMIT`; `items` holds the first of them in list order. */
  truncated: boolean;
}
