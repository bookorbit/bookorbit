import type { Locale } from "./locale";
import {
  NOTIFICATION_TYPE_META,
  NotificationLevel,
  NotificationType,
  categorySupportsProblemsLevel,
  isNotificationAllowed,
  isProblemSeverity,
  type NotificationCategory,
  type NotificationSeverity,
} from "./notification";
import { Permission } from "./permissions";

/**
 * Notification channels send what happens in BookOrbit to a service outside it. A shared channel
 * belongs to the server and is set up by an admin; a personal one belongs to a reader.
 */
export const CHANNEL_SERVICES = ["webhook", "ntfy", "discord", "pushover", "apprise", "telegram", "email", "web_push"] as const;
export type ChannelService = (typeof CHANNEL_SERVICES)[number];

/** `paused` is the server's doing after failures, `off` is a person's. `unconfirmed` waits for a mailed code, or for a Telegram chat. */
export const CHANNEL_STATUSES = ["active", "off", "paused", "unconfirmed"] as const;
export type ChannelStatus = (typeof CHANNEL_STATUSES)[number];

/** `dropped` was never tried to the end: the channel was switched off, its browser went, or too much was waiting. */
export const CHANNEL_DELIVERY_STATUSES = ["waiting", "sending", "delivered", "failed", "dropped"] as const;
export type ChannelDeliveryStatus = (typeof CHANNEL_DELIVERY_STATUSES)[number];

/**
 * Why a message did not arrive, or why a channel is paused. The web words them, so none is ever
 * renamed; a code this build does not know is shown as a plain failure.
 */
export const CHANNEL_ERROR_CODES = [
  "unreachable",
  "name_not_found",
  "timed_out",
  "tls",
  "unauthorized",
  "forbidden",
  "not_found",
  "rate_limited",
  "quota_reached",
  "too_large",
  "bad_request",
  /** Never sent: once filled in, the channel's own text is too large, or no JSON. */
  "body_unusable",
  "server_error",
  "redirected",
  "private_address",
  "partly_failed",
  "secret_unreadable",
  "base_unavailable",
  "signed_out",
  /** `APP_URL` is not an https address any more, which alerts in a browser need. */
  "no_https",
  /** The service works, and does not take anything for this address, chat or key. */
  "recipient_refused",
  /** The address answered that it is gone for good. */
  "gone",
  /** Too many messages were waiting, so the oldest made room. */
  "queue_full",
  /** The channel was switched off, or the event was taken away, while the message waited. */
  "switched_off",
] as const;
export type ChannelErrorCode = (typeof CHANNEL_ERROR_CODES)[number];

/** Why a channel stops although its service works: the message, or what its owner entered. */
const OWN_FAULTS: ReadonlySet<ChannelErrorCode> = new Set([
  "bad_request",
  "body_unusable",
  "too_large",
  "secret_unreadable",
  "signed_out",
  "recipient_refused",
]);

/** Whether everybody who uses the service has the same trouble, and none of them can mend it in a channel of their own. */
export function isServiceFault(code: ChannelErrorCode | null): boolean {
  return code !== null && !OWN_FAULTS.has(code);
}

/** Where the words for a code are, best first: some services have a better sentence for it than the common one. */
export function channelErrorKeys(service: string, code: string): string[] {
  return [`notificationChannels.services.${service}.errors.${code}`, `notificationChannels.errors.${code}`];
}

/** Happen outside the bell. Never a `NotificationType`, so no client can receive one there. */
export const ChannelOnlyEvent = {
  BookRequestAutoApproved: "book_request_auto_approved",
  BooksAdded: "books_added",
} as const;
export type ChannelOnlyEvent = (typeof ChannelOnlyEvent)[keyof typeof ChannelOnlyEvent];
export type ChannelEvent = NotificationType | ChannelOnlyEvent;

export type ChannelReach = "shared_and_personal" | "personal" | "nowhere";

/** Where an event may go. Not optional: a new bell type does not compile until somebody decides. */
export const CHANNEL_REACH: Record<ChannelEvent, ChannelReach> = {
  [NotificationType.ScanCompleted]: "shared_and_personal",
  [NotificationType.ScanFailed]: "shared_and_personal",
  [NotificationType.BooksUnavailable]: "shared_and_personal",
  [NotificationType.BooksRestored]: "shared_and_personal",
  [NotificationType.MetadataFetchCompleted]: "shared_and_personal",
  [NotificationType.MetadataFetchFailed]: "shared_and_personal",
  [NotificationType.BookDockFinalized]: "shared_and_personal",
  [NotificationType.BookDockFinalizedWithErrors]: "shared_and_personal",
  [NotificationType.BookDockDigest]: "shared_and_personal",
  [NotificationType.BookDockDigestNeedsReview]: "shared_and_personal",
  [NotificationType.BookRequestSubmitted]: "shared_and_personal",
  [NotificationType.BookRequestApproved]: "shared_and_personal",
  [NotificationType.BookRequestRejected]: "shared_and_personal",
  [NotificationType.BookRequestAvailable]: "shared_and_personal",
  [NotificationType.BookRequestNeedsReview]: "shared_and_personal",
  [NotificationType.BookRequestNeedsRelease]: "shared_and_personal",
  [NotificationType.BookRequestFailed]: "shared_and_personal",
  [NotificationType.AuthorEnrichmentCompleted]: "shared_and_personal",
  [NotificationType.AuthorEnrichmentFailed]: "shared_and_personal",
  [NotificationType.EmailSent]: "shared_and_personal",
  [NotificationType.EmailFailed]: "shared_and_personal",
  [NotificationType.MigrationCompleted]: "shared_and_personal",
  [NotificationType.MigrationFailed]: "shared_and_personal",
  [NotificationType.FileWriteBackCompleted]: "shared_and_personal",
  [NotificationType.FileWriteBackFailed]: "shared_and_personal",
  [NotificationType.FileRenameCompleted]: "shared_and_personal",
  [NotificationType.FileRenameFailed]: "shared_and_personal",
  [NotificationType.BulkRenameCompleted]: "shared_and_personal",
  [NotificationType.BulkRenameFailed]: "shared_and_personal",
  [NotificationType.AchievementUnlocked]: "personal",
  [NotificationType.ReadAloudReady]: "shared_and_personal",
  [NotificationType.ReadAloudNeedsReview]: "shared_and_personal",
  [NotificationType.ReadAloudFailed]: "shared_and_personal",
  [NotificationType.ReadAloudReviewExpiring]: "shared_and_personal",
  [NotificationType.StoryGuideReady]: "shared_and_personal",
  [NotificationType.StoryGuideFailed]: "shared_and_personal",
  [NotificationType.StoryGuidesImported]: "shared_and_personal",
  [NotificationType.StoryGuidesImportedNeedsReview]: "shared_and_personal",
  [NotificationType.BulkRunCompleted]: "shared_and_personal",
  [NotificationType.BulkRunCompletedWithErrors]: "shared_and_personal",
  [NotificationType.BulkRunFailed]: "shared_and_personal",
  [NotificationType.BulkRunInterrupted]: "shared_and_personal",
  [NotificationType.NotificationChannelPaused]: "nowhere",
  [ChannelOnlyEvent.BookRequestAutoApproved]: "shared_and_personal",
  [ChannelOnlyEvent.BooksAdded]: "shared_and_personal",
};

export type ChannelKind = "shared" | "personal";

export function channelReaches(event: ChannelEvent, kind: ChannelKind): boolean {
  const reach = CHANNEL_REACH[event];
  return reach === "shared_and_personal" || (reach === "personal" && kind === "personal");
}

export const CHANNEL_EVENTS = Object.keys(CHANNEL_REACH) as ChannelEvent[];

/** The request events a channel picks one by one, in the order a request goes through them. */
export const CHANNEL_REQUEST_EVENTS = [
  NotificationType.BookRequestSubmitted,
  NotificationType.BookRequestApproved,
  NotificationType.BookRequestRejected,
  NotificationType.BookRequestAvailable,
  NotificationType.BookRequestNeedsRelease,
  NotificationType.BookRequestNeedsReview,
  NotificationType.BookRequestFailed,
  ChannelOnlyEvent.BookRequestAutoApproved,
] as const;
export type ChannelRequestEvent = (typeof CHANNEL_REQUEST_EVENTS)[number];

export function isChannelRequestEvent(event: ChannelEvent): event is ChannelRequestEvent {
  return (CHANNEL_REQUEST_EVENTS as readonly string[]).includes(event);
}

export function channelEventSeverity(event: ChannelEvent): NotificationSeverity {
  return NOTIFICATION_TYPE_META[event as NotificationType]?.severity ?? "success";
}

/** Everything a channel sets with one level. Requests are picked one by one, and `channels` never leaves the bell. */
export type ChannelLevelCategory = Exclude<NotificationCategory, "bookRequests" | "channels">;

/** Not optional, for the same reason as `CHANNEL_REACH`: a new category has to be placed by hand. */
const LEVEL_CATEGORY_KINDS: Record<ChannelLevelCategory, readonly ChannelKind[]> = {
  scanning: ["shared", "personal"],
  metadata: ["shared", "personal"],
  bookDock: ["shared", "personal"],
  authorEnrichment: ["shared", "personal"],
  email: ["shared", "personal"],
  migration: ["shared", "personal"],
  fileWriteBack: ["shared", "personal"],
  fileRename: ["shared", "personal"],
  bulkRename: ["shared", "personal"],
  achievements: ["personal"],
  readAloud: ["shared", "personal"],
  storyGuides: ["shared", "personal"],
  bulkActions: ["shared", "personal"],
};

export const CHANNEL_LEVEL_CATEGORIES = Object.keys(LEVEL_CATEGORY_KINDS) as ChannelLevelCategory[];

export function channelLevelCategories(kind: ChannelKind): ChannelLevelCategory[] {
  return CHANNEL_LEVEL_CATEGORIES.filter((category) => LEVEL_CATEGORY_KINDS[category].includes(kind));
}

export const CHANNEL_PRESETS = ["requests_and_problems", "problems", "everything", "custom"] as const;
export type ChannelPreset = (typeof CHANNEL_PRESETS)[number];

export interface ChannelEvents {
  /**
   * Any but `custom` decides alone, each time somebody asks: it follows what its reader may hear of at
   * the moment, and takes in what a later version adds. The rest then only says what that means today.
   */
  preset: ChannelPreset;
  /** The only place for requests. */
  requestEvents: ChannelRequestEvent[];
  /** A level that is missing means Off. */
  levels: Partial<Record<ChannelLevelCategory, NotificationLevel>>;
  /** Library ids, or everything a channel may hear of. A personal channel has `off` or `all`. */
  newBooks: "off" | "all" | number[];
}

/** Requests that went wrong or wait for somebody: what a reader's "Problems" stands for. */
export const CHANNEL_PROBLEM_REQUEST_EVENTS: readonly ChannelRequestEvent[] = CHANNEL_REQUEST_EVENTS.filter((event) =>
  isProblemSeverity(channelEventSeverity(event)),
);

/** What a reader can hear about requests of their own, as one level. */
const READER_REQUEST_EVENTS: Record<NotificationLevel, readonly ChannelRequestEvent[]> = {
  off: [],
  problems: CHANNEL_PROBLEM_REQUEST_EVENTS,
  all: CHANNEL_REQUEST_EVENTS.filter(
    (event) =>
      CHANNEL_PROBLEM_REQUEST_EVENTS.includes(event) ||
      event === NotificationType.BookRequestApproved ||
      event === NotificationType.BookRequestAvailable,
  ),
};

export function requestEventsForLevel(level: NotificationLevel): ChannelRequestEvent[] {
  return [...READER_REQUEST_EVENTS[level]];
}

/** The level a reader's form shows for a stored list, or null for one no level stands for. */
export function requestLevelOf(requestEvents: readonly ChannelRequestEvent[]): NotificationLevel | null {
  const levels = Object.keys(READER_REQUEST_EVENTS) as NotificationLevel[];
  return (
    levels.find((level) => {
      const events = READER_REQUEST_EVENTS[level];
      return events.length === new Set(requestEvents).size && events.every((event) => requestEvents.includes(event));
    }) ?? null
  );
}

function presetLevel(preset: ChannelPreset, category: ChannelLevelCategory): NotificationLevel {
  if (preset === "everything") return NotificationLevel.All;
  if (preset === "custom") return NotificationLevel.Off;
  return categorySupportsProblemsLevel(category) ? NotificationLevel.Problems : NotificationLevel.Off;
}

const PRESET_REQUEST_EVENTS: Record<ChannelPreset, readonly ChannelRequestEvent[]> = {
  requests_and_problems: CHANNEL_REQUEST_EVENTS.filter((event) => event !== ChannelOnlyEvent.BookRequestAutoApproved),
  problems: CHANNEL_PROBLEM_REQUEST_EVENTS,
  everything: CHANNEL_REQUEST_EVENTS,
  custom: [],
};

/**
 * What a preset stands for in this version. A new channel starts with `requests_and_problems`. The
 * news only approvers get is in it for every reader: who is one is asked when it happens.
 */
export function channelPresetEvents(preset: ChannelPreset, kind: ChannelKind): ChannelEvents {
  return {
    preset,
    requestEvents: [...PRESET_REQUEST_EVENTS[preset]],
    levels: Object.fromEntries(channelLevelCategories(kind).map((category) => [category, presetLevel(preset, category)])),
    newBooks: preset === "requests_and_problems" || preset === "everything" ? "all" : "off",
  };
}

/**
 * What a preset stands for in a shared channel of somebody who does not see every library: theirs
 * are named, so it is a choice made by hand and hears of no other.
 */
export function presetWithinLibraries(preset: ChannelPreset, libraryIds: readonly number[]): ChannelEvents {
  const events = channelPresetEvents(preset, "shared");
  if (events.newBooks === "off") return events;
  return { ...events, preset: "custom", newBooks: libraryIds.length > 0 ? [...libraryIds] : "off" };
}

/** What a saved channel sends today. Only a choice made by hand is the list that was saved. */
export function currentChannelEvents(events: ChannelEvents, kind: ChannelKind): ChannelEvents {
  return events.preset === "custom" ? events : channelPresetEvents(events.preset, kind);
}

const NOTIFICATION_LEVELS: readonly string[] = Object.values(NotificationLevel);

/** The opposite of the bell: a channel never starts sending something nobody chose. */
export function channelLevel(events: ChannelEvents, category: ChannelLevelCategory): NotificationLevel {
  const level = events.levels?.[category];
  return level !== undefined && NOTIFICATION_LEVELS.includes(level) ? level : NotificationLevel.Off;
}

/** Whether a channel that is set up like this wants to hear of an event. */
export function channelWants(saved: ChannelEvents, event: ChannelEvent, facts: ChannelFacts = {}): boolean {
  if ((CHANNEL_REACH[event] ?? "nowhere") === "nowhere") return false;
  const events = currentChannelEvents(saved, "personal");
  if (isChannelRequestEvent(event)) return events.requestEvents?.includes(event) ?? false;
  if (event === ChannelOnlyEvent.BooksAdded) {
    const libraryId = facts.library?.id;
    return Array.isArray(events.newBooks) ? libraryId !== undefined && events.newBooks.includes(libraryId) : events.newBooks === "all";
  }
  const { category, severity } = NOTIFICATION_TYPE_META[event as NotificationType];
  return isNotificationAllowed(channelLevel(events, category as ChannelLevelCategory), severity);
}

/** One thing a reader can switch in a channel of their own. */
export type ChannelOffer = ChannelLevelCategory | "bookRequests" | "newBooks";

/** Without one of these an event would tell a reader about work that is not theirs. Null is for everybody. */
const OFFER_NEEDS: Record<ChannelOffer, readonly Permission[] | null> = {
  bookRequests: [Permission.BookRequestAccess],
  newBooks: null,
  scanning: [Permission.ManageLibraries],
  metadata: [Permission.ManageMetadataConfig],
  authorEnrichment: [Permission.ManageMetadataConfig],
  bookDock: [Permission.BookDockAccess],
  // Read-alouds and story guides for many books are bulk actions too.
  bulkActions: [Permission.LibraryEditMetadata, Permission.LibraryGenerateReadAloud, Permission.LibraryGenerateStoryGuide],
  fileWriteBack: [Permission.LibraryEditMetadata],
  fileRename: [Permission.LibraryEditMetadata],
  // Moving books needs the first, renaming the files of a library the second.
  bulkRename: [Permission.LibraryEditMetadata, Permission.ManageLibraries],
  readAloud: [Permission.LibraryGenerateReadAloud],
  storyGuides: [Permission.LibraryGenerateStoryGuide],
  email: [Permission.EmailSend],
  migration: [Permission.ManageAppSettings],
  achievements: null,
};

export const CHANNEL_OFFERS = Object.keys(OFFER_NEEDS) as ChannelOffer[];

export interface ChannelOfferReader {
  isSuperuser: boolean;
  permissions: readonly string[];
  /** False for a reader who switched the request pages off. */
  showBookRequests?: boolean;
}

/** Whether a personal channel of this reader may carry it. Used by the form, and again by the server when it sends. */
export function mayBeOffered(offer: ChannelOffer, reader: ChannelOfferReader): boolean {
  if (offer === "bookRequests" && reader.showBookRequests === false) return false;
  const needed = OFFER_NEEDS[offer];
  return needed === null || reader.isSuperuser || needed.some((permission) => reader.permissions.includes(permission));
}

export function channelOfferOf(event: ChannelEvent): ChannelOffer | null {
  if (isChannelRequestEvent(event)) return "bookRequests";
  if (event === ChannelOnlyEvent.BooksAdded) return "newBooks";
  const category = NOTIFICATION_TYPE_META[event as NotificationType]?.category;
  return category === undefined || category === "channels" ? null : (category as ChannelLevelCategory);
}

/* ------------------------------------------------------------------ facts */

export interface ChannelFactBook {
  id?: number;
  title?: string | null;
  author?: string | null;
}

export interface ChannelFactLibrary {
  id: number;
  name: string | null;
}

export interface ChannelFactRequest {
  id: number;
  status: string;
  /** The media asked for: `ebook`, `audiobook`, or both for a pair. */
  formats: string[];
}

/**
 * What a message may say, given by whoever causes the event. Never a path, an address or the text
 * of an error: the title and message of the bell are not sent anywhere, and neither is its `meta`.
 */
export interface ChannelFacts {
  request?: ChannelFactRequest;
  book?: ChannelFactBook;
  bookId?: number;
  requestedBy?: string | null;
  note?: string | null;
  /** A stable code, never a sentence. */
  reason?: string | null;
  /** Null when the event belongs to no library, such as the dock's unsorted files. */
  library?: ChannelFactLibrary | null;
  count?: number;
  /** Five at most. */
  books?: ChannelFactBook[];
  added?: number;
  updated?: number;
  missing?: number;
  removed?: number;
  done?: number;
  total?: number;
  succeeded?: number;
  failed?: number;
  skipped?: number;
  filed?: number;
  held?: number;
  attached?: number;
  choose?: number;
  waiting?: number;
  refused?: number;
  matched?: number;
  unresolved?: number;
  /** The kind of a bulk action. */
  kind?: string;
  /** An achievement. */
  key?: string;
  name?: string;

  // The rest stays inside BookOrbit and is never part of a webhook.
  /** Book moves share their bell types with bulk renames. */
  moved?: boolean;
  /** Where a picture can be found: the book itself, or the address a request came with. */
  cover?: ChannelCoverSource;
  /** The page the message links to. Set by the dispatcher. */
  path?: string;
}

export interface ChannelCoverSource {
  bookId?: number;
  url?: string;
}

/** How many things one message can name. */
export const CHANNEL_MESSAGE_MAX_ITEMS = 5;

/* ---------------------------------------------------------------- webhook */

type WebhookField = Exclude<keyof ChannelFacts, "moved" | "cover" | "path">;

interface WebhookContract {
  type: string;
  fields: readonly WebhookField[];
}

const REQUEST_FIELDS = ["request", "book", "requestedBy"] as const;
const PROGRESS_FIELDS = ["done", "total", "failed"] as const;
const DOCK_FIELDS = ["succeeded", "failed", "library", "filed", "held"] as const;
const RENAME_FIELDS = ["succeeded", "failed", "library"] as const;
const BULK_RUN_FIELDS = ["kind", "total", "succeeded", "failed", "skipped"] as const;
const GUIDE_IMPORT_FIELDS = ["total", "attached", "choose", "waiting", "refused"] as const;

/**
 * PUBLIC CONTRACT. These names and fields are what every webhook receiver was written against.
 * Fields may be added. None is ever renamed or taken away, and neither is a `type`.
 */
const WEBHOOK_CONTRACT: Record<ChannelEvent, WebhookContract> = {
  [NotificationType.BookRequestSubmitted]: { type: "book_request.submitted", fields: REQUEST_FIELDS },
  [NotificationType.BookRequestApproved]: { type: "book_request.approved", fields: REQUEST_FIELDS },
  [NotificationType.BookRequestRejected]: { type: "book_request.rejected", fields: [...REQUEST_FIELDS, "note"] },
  [NotificationType.BookRequestAvailable]: { type: "book_request.available", fields: REQUEST_FIELDS },
  [NotificationType.BookRequestNeedsRelease]: { type: "book_request.needs_release", fields: REQUEST_FIELDS },
  [NotificationType.BookRequestNeedsReview]: { type: "book_request.needs_review", fields: [...REQUEST_FIELDS, "reason"] },
  [NotificationType.BookRequestFailed]: { type: "book_request.failed", fields: [...REQUEST_FIELDS, "reason"] },
  [ChannelOnlyEvent.BookRequestAutoApproved]: { type: "book_request.auto_approved", fields: REQUEST_FIELDS },
  [ChannelOnlyEvent.BooksAdded]: { type: "books.added", fields: ["library", "count", "books"] },
  [NotificationType.ScanCompleted]: { type: "scan.completed", fields: ["library", "added", "updated", "missing", "removed"] },
  [NotificationType.ScanFailed]: { type: "scan.failed", fields: ["library"] },
  [NotificationType.BooksUnavailable]: { type: "books.unavailable", fields: ["library", "count"] },
  [NotificationType.BooksRestored]: { type: "books.restored", fields: ["library", "count"] },
  [NotificationType.MetadataFetchCompleted]: { type: "metadata_fetch.completed", fields: PROGRESS_FIELDS },
  [NotificationType.MetadataFetchFailed]: { type: "metadata_fetch.completed_with_errors", fields: PROGRESS_FIELDS },
  [NotificationType.AuthorEnrichmentCompleted]: { type: "author_enrichment.completed", fields: PROGRESS_FIELDS },
  [NotificationType.AuthorEnrichmentFailed]: { type: "author_enrichment.completed_with_errors", fields: PROGRESS_FIELDS },
  [NotificationType.BookDockFinalized]: { type: "book_dock.finalized", fields: DOCK_FIELDS },
  [NotificationType.BookDockFinalizedWithErrors]: { type: "book_dock.finalized_with_errors", fields: DOCK_FIELDS },
  [NotificationType.BookDockDigest]: { type: "book_dock.digest", fields: ["library", "filed", "held"] },
  [NotificationType.BookDockDigestNeedsReview]: { type: "book_dock.digest_needs_review", fields: ["library", "filed", "held"] },
  [NotificationType.BulkRenameCompleted]: { type: "bulk_rename.completed", fields: RENAME_FIELDS },
  [NotificationType.BulkRenameFailed]: { type: "bulk_rename.completed_with_errors", fields: RENAME_FIELDS },
  [NotificationType.FileWriteBackCompleted]: { type: "file_write_back.completed", fields: ["bookId"] },
  [NotificationType.FileWriteBackFailed]: { type: "file_write_back.failed", fields: ["bookId"] },
  [NotificationType.FileRenameCompleted]: { type: "file_rename.completed", fields: ["bookId"] },
  [NotificationType.FileRenameFailed]: { type: "file_rename.failed", fields: ["bookId"] },
  [NotificationType.BulkRunCompleted]: { type: "bulk_run.completed", fields: BULK_RUN_FIELDS },
  [NotificationType.BulkRunCompletedWithErrors]: { type: "bulk_run.completed_with_errors", fields: BULK_RUN_FIELDS },
  [NotificationType.BulkRunFailed]: { type: "bulk_run.failed", fields: BULK_RUN_FIELDS },
  [NotificationType.BulkRunInterrupted]: { type: "bulk_run.interrupted", fields: BULK_RUN_FIELDS },
  [NotificationType.ReadAloudReady]: { type: "read_aloud.ready", fields: ["book"] },
  [NotificationType.ReadAloudNeedsReview]: { type: "read_aloud.needs_review", fields: ["book"] },
  [NotificationType.ReadAloudFailed]: { type: "read_aloud.failed", fields: ["book"] },
  [NotificationType.ReadAloudReviewExpiring]: { type: "read_aloud.review_expiring", fields: ["book"] },
  [NotificationType.StoryGuideReady]: { type: "story_guide.ready", fields: ["book"] },
  [NotificationType.StoryGuideFailed]: { type: "story_guide.failed", fields: ["book"] },
  [NotificationType.StoryGuidesImported]: { type: "story_guides.imported", fields: GUIDE_IMPORT_FIELDS },
  [NotificationType.StoryGuidesImportedNeedsReview]: { type: "story_guides.imported_needs_review", fields: GUIDE_IMPORT_FIELDS },
  [NotificationType.EmailSent]: { type: "email.sent", fields: [] },
  [NotificationType.EmailFailed]: { type: "email.failed", fields: [] },
  [NotificationType.MigrationCompleted]: { type: "migration.completed", fields: ["matched", "unresolved"] },
  [NotificationType.MigrationFailed]: { type: "migration.failed", fields: [] },
  [NotificationType.AchievementUnlocked]: { type: "achievement.unlocked", fields: ["key", "name"] },
  // Never leaves the bell; named so the table has no hole.
  [NotificationType.NotificationChannelPaused]: { type: "notification_channel.paused", fields: [] },
};

const MOVED_WEBHOOK_TYPES: Partial<Record<ChannelEvent, string>> = {
  [NotificationType.BulkRenameCompleted]: "books_moved.completed",
  [NotificationType.BulkRenameFailed]: "books_moved.completed_with_errors",
};

/** What a test sends in place of an event. */
export const CHANNEL_TEST_EVENT = "test";
export type ChannelMessageEvent = ChannelEvent | typeof CHANNEL_TEST_EVENT;

export function channelWebhookType(event: ChannelMessageEvent, facts: ChannelFacts = {}): string {
  if (event === CHANNEL_TEST_EVENT) return CHANNEL_TEST_EVENT;
  return (facts.moved ? MOVED_WEBHOOK_TYPES[event] : undefined) ?? WEBHOOK_CONTRACT[event].type;
}

/** `null` when links cannot be made: the server does not know its own address. */
export type ChannelWebhookData = Partial<Pick<ChannelFacts, WebhookField>> & { url: string | null };

export interface ChannelWebhookBody {
  type: string;
  /** ISO 8601, in UTC. */
  timestamp: string;
  data: ChannelWebhookData;
}

export function channelWebhookFields(event: ChannelEvent): readonly string[] {
  return WEBHOOK_CONTRACT[event].fields;
}

export function channelWebhookBody(
  event: ChannelMessageEvent,
  facts: ChannelFacts,
  context: { url: string | null; timestamp: string },
): ChannelWebhookBody {
  const fields = event === CHANNEL_TEST_EVENT ? [] : WEBHOOK_CONTRACT[event].fields;
  const data = Object.fromEntries(fields.filter((field) => facts[field] !== undefined).map((field) => [field, facts[field]]));
  return { type: channelWebhookType(event, facts), timestamp: context.timestamp, data: { ...data, url: context.url } };
}

/* ------------------------------------------------------- what may be stored */

const FACT_CODE = /^[\w.:-]{1,80}$/;
const FACT_TITLE_MAX = 500;
const FACT_NAME_MAX = 255;
const FACT_NOTE_MAX = 1000;
const FACT_PATH_MAX = 2048;

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;

/** Half of a character that needs two: PostgreSQL takes none in `jsonb`, and the event would be lost. */
const LONE_SURROGATES = /\p{Surrogate}/gu;

function factText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(LONE_SURROGATES, "\ufffd").replace(CONTROL_CHARACTERS, " ").replace(/\s+/g, " ").trim();
  if (text.length === 0) return null;
  if (text.length <= max) return text;
  return `${text
    .slice(0, max - 1)
    .replace(LONE_SURROGATES, "")
    .trimEnd()}…`;
}

/** An address of a picture, without anything that has no place in one. */
const factUrl = (value: unknown): string | undefined =>
  typeof value === "string" && value.length <= FACT_PATH_MAX && /^https?:\/\/[^\s\p{Control}\p{Surrogate}]+$/iu.test(value) ? value : undefined;

const factCode = (value: unknown): string | null => (typeof value === "string" && FACT_CODE.test(value) ? value : null);
const factId = (value: unknown): number | undefined => (Number.isSafeInteger(value) && (value as number) > 0 ? (value as number) : undefined);
const factNumber = (value: unknown): number | undefined => (Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : undefined);

function factBook(book: ChannelFactBook | undefined): ChannelFactBook | undefined {
  if (!book || typeof book !== "object") return undefined;
  const id = factId(book.id);
  return {
    ...(id === undefined ? {} : { id }),
    title: factText(book.title, FACT_TITLE_MAX),
    ...(book.author === undefined ? {} : { author: factText(book.author, FACT_TITLE_MAX) }),
  };
}

const FACT_READERS: { [K in WebhookField]: (value: ChannelFacts[K]) => ChannelFacts[K] | undefined } = {
  request: (request) =>
    request && factId(request.id) !== undefined
      ? {
          id: request.id,
          status: factCode(request.status) ?? "pending",
          formats: (Array.isArray(request.formats) ? request.formats : []).filter((format) => factCode(format) !== null),
        }
      : undefined,
  book: factBook,
  bookId: factId,
  requestedBy: (name) => factText(name, FACT_NAME_MAX),
  note: (note) => factText(note, FACT_NOTE_MAX),
  reason: factCode,
  library: (library) => {
    if (library === null) return null;
    const id = factId(library?.id);
    return id === undefined ? undefined : { id, name: factText(library.name, FACT_NAME_MAX) };
  },
  count: factNumber,
  books: (books) => (Array.isArray(books) ? books.slice(0, CHANNEL_MESSAGE_MAX_ITEMS).map((book) => factBook(book) ?? {}) : undefined),
  added: factNumber,
  updated: factNumber,
  missing: factNumber,
  removed: factNumber,
  done: factNumber,
  total: factNumber,
  succeeded: factNumber,
  failed: factNumber,
  skipped: factNumber,
  filed: factNumber,
  held: factNumber,
  attached: factNumber,
  choose: factNumber,
  waiting: factNumber,
  refused: factNumber,
  matched: factNumber,
  unresolved: factNumber,
  kind: (kind) => factCode(kind) ?? undefined,
  key: (key) => factCode(key) ?? undefined,
  name: (name) => factText(name, FACT_NAME_MAX) ?? undefined,
};

/** Keeps a link inside BookOrbit: a path of its own, never another address. */
export function channelPath(value: unknown): string | undefined {
  return typeof value === "string" && value.length <= FACT_PATH_MAX && /^\/(?![/\\])[^\s\\\p{Control}\p{Surrogate}]*$/u.test(value)
    ? value
    : undefined;
}

/**
 * Only the fields this event is documented to have, each of the type it should be. Whatever else a
 * caller passed is dropped here, before anything is stored or sent.
 */
export function cleanChannelFacts(event: ChannelEvent, facts: ChannelFacts | undefined): ChannelFacts {
  const cleaned: Record<string, unknown> = {};
  if (!facts) return cleaned as ChannelFacts;
  for (const field of WEBHOOK_CONTRACT[event].fields) {
    if (facts[field] === undefined) continue;
    const value = (FACT_READERS[field] as (value: unknown) => unknown)(facts[field]);
    if (value !== undefined) cleaned[field] = value;
  }
  if (facts.moved === true && MOVED_WEBHOOK_TYPES[event]) cleaned.moved = true;
  const bookId = factId(facts.cover?.bookId);
  const url = factUrl(facts.cover?.url);
  if (bookId !== undefined || url !== undefined) {
    cleaned.cover = { ...(bookId === undefined ? {} : { bookId }), ...(url === undefined ? {} : { url }) };
  }
  const path = channelPath(facts.path);
  if (path !== undefined) cleaned.path = path;
  return cleaned as ChannelFacts;
}

/** "Hide book details": nothing of a book or a person is left. The library, the numbers and the link stay. */
export function hideChannelDetails(facts: ChannelFacts): ChannelFacts {
  const { book, books: _books, requestedBy: _requestedBy, note: _note, cover: _cover, ...rest } = facts;
  return book?.id === undefined ? rest : { ...rest, book: { id: book.id } };
}

/* --------------------------------------------------------------------- API */

export const CHANNEL_LIMITS = {
  shared: 50,
  perReader: 20,
  nameLength: 100,
  urlLength: 2048,
  topicLength: 64,
  tokenLength: 512,
  headers: 10,
  headerNameLength: 100,
  headerValueLength: 2000,
  bodyTemplateLength: 8192,
  /** Of a body of one's own once it is filled in, in bytes. */
  bodyBytes: 65_536,
  testsPerMinute: 10,
  testTimeoutMs: 20_000,
  logDays: 30,
  emailAddresses: 10,
  emailAddressLength: 254,
  appriseKeyLength: 128,
  appriseTagsLength: 200,
  userNameLength: 255,
  codeMinutes: 30,
  codeTries: 5,
  codesPerDay: 5,
  /** With those whose mail failed, which do not count as one of the five. */
  codesAskedPerDay: 20,
  /** How long alerts keep coming to a browser in which BookOrbit is not opened, and how long its channel is kept after they have stopped. */
  deviceDays: 90,
  linkMinutes: 15,
  linksPerDay: 30,
} as const;

/** Topics become part of an address that is called with a token, so nothing else is allowed in one. */
export const NTFY_TOPIC_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** Goes into the address that is called, like a topic. */
export const APPRISE_KEY_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
/** Tags after `,` are alternatives, tags after a space have to be there together. `1:tag:2` is a tag with a priority and retries. */
export const APPRISE_TAGS_PATTERN = /^[A-Za-z0-9_-]+(?::[A-Za-z0-9_-]+)*(?:[\s,|&+]+[A-Za-z0-9_-]+(?::[A-Za-z0-9_-]+)*)*$/;
/** Application tokens, user keys and group keys look the same. */
export const PUSHOVER_KEY_PATTERN = /^[A-Za-z0-9]{30}$/;
/** The number in front is the bot's own id. */
export const TELEGRAM_TOKEN_PATTERN = /^(\d{3,20}):[A-Za-z0-9_-]{8,200}$/;
export const TELEGRAM_CHAT_ID_PATTERN = /^-?\d{1,20}$/;
export const CHANNEL_CODE_PATTERN = /^\d{6}$/;

const DISCORD_HOSTS: ReadonlySet<string> = new Set(["discord.com", "discordapp.com"].flatMap((host) => [host, `canary.${host}`, `ptb.${host}`]));
const DISCORD_WEBHOOK_PATH = /^\/api(?:\/v\d{1,3})?\/webhooks\/\d{1,25}\/[A-Za-z0-9_-]{1,200}$/;

const DISCORD_THREAD = /^\d{1,25}$/;

/**
 * The address of a Discord webhook, with the thread it names and nothing else after it, or null when
 * it is not one. Compared as an address and not as text, since "discord.com" can stand in many places
 * of one.
 */
export function discordWebhookAddress(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  const path = url.pathname.replace(/\/+$/, "");
  const threads = url.searchParams.getAll("thread_id");
  const isWebhook =
    url.protocol === "https:" &&
    DISCORD_HOSTS.has(url.hostname) &&
    url.port === "" &&
    !url.username &&
    !url.password &&
    DISCORD_WEBHOOK_PATH.test(path) &&
    (threads.length === 0 || (threads.length === 1 && DISCORD_THREAD.test(threads[0])));
  if (!isWebhook) return null;
  return `${url.origin}${path}${threads.length > 0 ? `?thread_id=${threads[0]}` : ""}`;
}

/** `whsec_` and 24 to 64 bytes in base64, as Standard Webhooks asks for. */
export const WEBHOOK_SECRET_PREFIX = "whsec_";

/** Headers BookOrbit sets itself, or that cannot be sent at all, in lower case. `webhook-*` is refused as well. */
export const WEBHOOK_PROTECTED_HEADERS = [
  "host",
  "content-length",
  "content-type",
  "transfer-encoding",
  "connection",
  "expect",
  "keep-alive",
  "upgrade",
] as const;

export function isProtectedWebhookHeader(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return lower.startsWith("webhook-") || (WEBHOOK_PROTECTED_HEADERS as readonly string[]).includes(lower);
}

/** A header as it is sent in. A saved one without a value keeps the value it has. */
export interface WebhookHeaderInput {
  name: string;
  value?: string;
}

/**
 * Where a webhook goes. The address, the signing secret and header values are write-only.
 * `url` may be left out when a saved channel is changed; with a new `url`, `signingSecret` and
 * every header value have to come along.
 */
export interface WebhookChannelInput {
  url?: string;
  signingSecret?: string;
  /** Replaces the whole list. Left out keeps it. */
  headers?: WebhookHeaderInput[];
  /** A body of one's own, with the variables of `CHANNEL_BODY_VARIABLES`. Left out keeps it, `null` goes back to the standard one. */
  bodyTemplate?: string | null;
}

export interface WebhookChannelView {
  /** The address itself is a secret: it often holds a key. */
  host: string;
  headerNames: string[];
  hasSecret: boolean;
  /** Null for the standard body. */
  bodyTemplate: string | null;
}

/**
 * Where an ntfy message goes. `token` is write-only: left out keeps the saved one, `null` removes it.
 * A saved token is never used with another `server`, so changing that needs the token again, or `null`.
 */
export interface NtfyChannelInput {
  server?: string;
  topic?: string;
  token?: string | null;
}

export interface NtfyChannelView {
  server: string;
  topic: string;
  /** Whether an access token is saved. */
  hasSecret: boolean;
}

/** The address of the webhook is the secret: whoever has it can post. */
export interface DiscordChannelInput {
  url?: string;
}

export interface DiscordChannelView {
  hasSecret: boolean;
}

/** Both are write-only. Through a shared channel only `userKey` is sent. */
export interface PushoverChannelInput {
  applicationToken?: string;
  /** Of a user, or of a group. */
  userKey?: string;
}

export interface PushoverChannelView {
  hasSecret: boolean;
}

export type TelegramChatKind = "private" | "group" | "channel";

export interface TelegramChat {
  id: string;
  name: string;
  kind: TelegramChatKind;
}

/** `token` is write-only. A chat belongs to a bot, so the token of another bot needs `chatId` as well. */
export interface TelegramChannelInput {
  token?: string;
  chatId?: string;
}

export interface TelegramChannelView {
  /** The name of the bot, without the @. */
  bot: string;
  chat: TelegramChat;
  hasSecret: boolean;
}

export interface EmailChannelInput {
  /** One of `ChannelMailServers`. */
  mailServerId?: number;
  addresses?: string[];
  /** A reader's own, through a shared channel. The other two are the admin's. */
  address?: string;
}

export interface EmailChannelView {
  mailServerId: number;
  addresses: string[];
}

/**
 * `key` and `password` are write-only. They are never used with another `server`, so changing that
 * needs both again. `password: null` removes it. Through a shared channel only `key` is sent.
 */
export interface AppriseChannelInput {
  server?: string;
  key?: string;
  /** Empty for everything saved under the key. */
  tags?: string;
  username?: string;
  password?: string | null;
}

export interface AppriseChannelView {
  server: string;
  tags: string;
  username: string;
  hasSecret: boolean;
  hasPassword: boolean;
}

/** Alerts in a browser. Where they go is a secret of that browser, and is never shown. */
export interface WebPushChannelView {
  /** The browser that asks: the channel belongs to the sign-in the request was made with. */
  thisDevice: boolean;
  /** BookOrbit runs there as an app of its own, as from the Home Screen of a phone. */
  installed: boolean;
  mobile: boolean;
}

/** What readers are shown of a shared channel they may use. */
export interface ChannelReaderConfig {
  /** ntfy: the address a reader's phone subscribes to. */
  server?: string;
}

/** Settings per service, under the service's own name. Exactly the one for `service` is read. */
export interface ChannelDestinationInput {
  webhook?: WebhookChannelInput;
  ntfy?: NtfyChannelInput;
  discord?: DiscordChannelInput;
  pushover?: PushoverChannelInput;
  apprise?: AppriseChannelInput;
  telegram?: TelegramChannelInput;
  email?: EmailChannelInput;
}

export interface ChannelDestinationView {
  webhook?: WebhookChannelView;
  ntfy?: NtfyChannelView;
  discord?: DiscordChannelView;
  pushover?: PushoverChannelView;
  apprise?: AppriseChannelView;
  telegram?: TelegramChannelView;
  email?: EmailChannelView;
  web_push?: WebPushChannelView;
}

export interface CreateSharedChannelRequest extends ChannelDestinationInput {
  service: ChannelService;
  name: string;
  events: ChannelEvents;
  hideDetails?: boolean;
  /** Shared messages have no single reader, so the language is set here. English when left out. */
  locale?: Locale;
  /** `off` saves a channel without starting it. */
  status?: "active" | "off";
  openToReaders?: boolean;
  readerConfig?: ChannelReaderConfig;
}

/**
 * Everything is optional; what is left out stays. `status: "active"` also starts a paused channel,
 * and so does saving another destination or a new secret on one.
 */
export type UpdateSharedChannelRequest = Partial<Omit<CreateSharedChannelRequest, "service">>;

/** Counts for the filters of the log, or for one channel of it. */
export interface ChannelDeliveryCounts {
  all: number;
  problems: number;
  waiting: number;
}

/** One line of the log. The web words it from `event` and `facts`; no finished text is stored. */
export interface ChannelDelivery {
  id: string;
  channelId: number;
  event: ChannelEvent;
  facts: ChannelFacts[];
  /** New books of a library that whoever asks cannot see, so `facts` says nothing. */
  outOfSight: boolean;
  /** How many things the message stands for. */
  count: number;
  status: ChannelDeliveryStatus;
  tries: number;
  /** Email: the one address it is for. Null for other services, where a message has one place to go. */
  recipient: string | null;
  /** The status of the last answer, when there was one. */
  responseStatus: number | null;
  errorCode: ChannelErrorCode | null;
  createdAt: string;
  /** When it goes out, or is tried again. Only while waiting. */
  nextAttemptAt: string | null;
  /** It waits for `nextAttemptAt` only to go out together with others of its kind. Nothing is wrong. */
  held: boolean;
  finishedAt: string | null;
}

/** What the lists of both kinds say about a channel. */
export interface NotificationChannel extends ChannelDestinationView {
  id: number;
  service: ChannelService;
  name: string;
  status: ChannelStatus;
  /** Why it is paused, and since when. */
  pauseReason: ChannelErrorCode | null;
  pausedAt: string | null;
  /** Set while the service does not answer as it should: messages wait and are tried again. */
  failingSince: string | null;
  nextAttemptAt: string | null;
  /** What the service answered to the message it keeps being sent. Only while it fails. */
  lastFailure: Pick<ChannelDelivery, "responseStatus" | "errorCode"> | null;
  lastSuccessAt: string | null;
  events: ChannelEvents;
  hideDetails: boolean;
  /** Messages lost because too many were waiting. */
  skippedCount: number;
  waitingCount: number;
  /** Failed since the last one that arrived. */
  undeliveredCount: number;
  lastDelivery: ChannelDelivery | null;
  createdAt: string;
  updatedAt: string;
}

export interface SharedChannel extends NotificationChannel {
  locale: Locale;
  openToReaders: boolean;
  readerConfig: ChannelReaderConfig;
}

export interface SharedChannelList {
  channels: SharedChannel[];
  /** The services this server can send to. Offer only these. */
  services: ChannelService[];
  /**
   * The address messages link to, or null when they go out without a link because `APP_URL` is not
   * set, or points to this machine only.
   */
  linkBase: string | null;
  maxChannels: number;
}

/**
 * A test of settings as they stand in the form. With `channelId`, everything left out comes from
 * the saved channel, under the same rules as saving it.
 */
export interface TestSharedChannelRequest extends ChannelDestinationInput {
  channelId?: number;
  service: ChannelService;
  locale?: Locale;
}

export interface ChannelTestResult {
  ok: boolean;
  code: ChannelErrorCode | null;
  /** The status of the answer, when there was one. */
  status: number | null;
  durationMs: number;
  /** The host that was asked. Null for a reader who uses a shared channel, since its address is the admin's. */
  host: string | null;
  /** The saved channel was paused, was tested as saved, and runs again. */
  restarted: boolean;
}

/** A shared channel an admin opened to readers, as far as they may know it. */
export interface ChannelOfferedToReaders {
  channelId: number;
  service: ChannelService;
  name: string;
  readerConfig: ChannelReaderConfig;
}

/** What a reader sets in a channel that uses a shared one, and all they are shown of where it goes. */
export interface ChannelReaderPart {
  ntfy?: { topic: string };
  pushover?: { hasSecret: boolean };
  /** Null until the reader pressed Start in the chat with the bot. */
  telegram?: { chat: Omit<TelegramChat, "id"> | null };
  email?: { address: string };
  apprise?: { hasSecret: boolean };
}

/**
 * A channel of one reader, with a destination of its own or through a shared channel. Then it has
 * a `readerPart` in place of the settings of the service.
 */
export interface PersonalChannel extends NotificationChannel {
  usesShared: boolean;
  /** The shared channel it uses. Null when it uses none, and when that one was closed or deleted. */
  sharedChannel: ChannelOfferedToReaders | null;
  readerPart?: ChannelReaderPart;
  /** False until the reader has shown that the place is theirs: with the mailed code, or by starting the bot. Until then nothing is sent there. */
  confirmed: boolean;
}

export interface PersonalChannelList {
  channels: PersonalChannel[];
  /** The services a reader can set up with a destination of their own. */
  services: ChannelService[];
  /** What this server shares. */
  offered: ChannelOfferedToReaders[];
  /** Whether this server can send alerts to browsers: only with an https address of its own in `APP_URL`. */
  deviceAlerts: boolean;
  linkBase: string | null;
  maxChannels: number;
}

/**
 * With `sharedChannelId` only the reader's part of the service is sent, such as the topic, and
 * nothing of the address. It cannot be changed later. A personal message is in its reader's language.
 */
export interface CreatePersonalChannelRequest extends ChannelDestinationInput {
  service: ChannelService;
  sharedChannelId?: number;
  name: string;
  events: ChannelEvents;
  hideDetails?: boolean;
  status?: "active" | "off";
}

export type UpdatePersonalChannelRequest = Partial<Omit<CreatePersonalChannelRequest, "service" | "sharedChannelId">>;

/** As for a shared channel. `sharedChannelId` is for a draft; a saved channel knows its own. */
export interface TestPersonalChannelRequest extends ChannelDestinationInput {
  channelId?: number;
  sharedChannelId?: number;
  service: ChannelService;
}

/** What a browser needs to ask its push service for an address. */
export interface DeviceKey {
  publicKey: string;
}

/** The keys as a browser gives them: a point on the P-256 curve and 16 random bytes, in base64url. */
export const DEVICE_P256DH_PATTERN = /^[A-Za-z0-9_-]{87}=?$/;
export const DEVICE_AUTH_PATTERN = /^[A-Za-z0-9_-]{22}(?:==)?$/;
/** The public key of the server, in the same writing. */
export const DEVICE_SERVER_KEY_PATTERN = /^[A-Za-z0-9_-]{87}$/;

/** Turns alerts on in the browser that sends it, or says that its address or its sign-in is a new one. */
export interface SaveDeviceRequest {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  /** The key the browser asked with. Refused with `DEVICE_ADDRESS_OUTDATED` when the server has another one by now. */
  serverKey: string;
  /** The channel this browser had before, which then goes on. */
  channelId?: number;
  /** Only when alerts are turned on: what a new channel sends. Without it none is made in place of one that is gone. */
  events?: ChannelEvents;
  installed?: boolean;
  mobile?: boolean;
}

/** An address the browser has given up. Alerts of another account may have gone there. */
export interface ForgetDeviceRequest {
  endpoint: string;
}

/** A code was mailed to the address of a channel, or could have been: whether the address takes mail is not told. */
export interface ChannelCodeSent {
  expiresAt: string;
  /** How many more this reader can ask for today. */
  codesLeft: number;
}

export interface ConfirmChannelRequest {
  code: string;
}

/** Opens the bot of a shared channel. The chat it is started in becomes the reader's. */
export interface ChannelTelegramLink {
  url: string;
  expiresAt: string;
}

export interface ChannelTelegramLinkCheck {
  found: boolean;
  /** As it is now. */
  channel: PersonalChannel;
}

/** Asks which chats a bot is in. With `channelId`, a token that is left out is the saved one. */
export interface TelegramChatsRequest {
  channelId?: number;
  token?: string;
}

export interface TelegramChatFound extends TelegramChat {
  /** People in a group, without the bot. Null for a chat with one person, and when it is not known. */
  members: number | null;
}

export interface TelegramChats {
  /** The name of the bot, without the @. */
  bot: string;
  /** Only those somebody wrote in during the last day: Telegram has no list of them. */
  chats: TelegramChatFound[];
}

export interface ChannelMailServer {
  id: number;
  name: string;
  /** The one BookOrbit itself sends with. */
  isSystem: boolean;
}

/** The mail servers a shared email channel can use. */
export interface ChannelMailServers {
  servers: ChannelMailServer[];
}

export const CHANNEL_DELIVERY_FILTERS = ["all", "problems", "waiting"] as const;
export type ChannelDeliveryFilter = (typeof CHANNEL_DELIVERY_FILTERS)[number];

/** Newest first. */
export interface ChannelDeliveryPage {
  items: ChannelDelivery[];
  /** Pass back as `cursor` for the messages before these; null on the last page. */
  nextCursor: string | null;
  /** For the filter that was asked for, on all pages. */
  total: number;
  counts: ChannelDeliveryCounts;
}

/** `errorCode` of a refused request. The web words them. */
export const CHANNEL_REQUEST_ERRORS = [
  /**
   * A saved secret cannot be used: the destination changed, or the server cannot read it any more.
   * `errorMeta.field` names the one to enter again.
   */
  "SECRET_REQUIRED",
  /** The settings for the service are missing or not usable. `errorMeta.field` names the first one. */
  "CHANNEL_INVALID",
  /** `errorMeta.limit` */
  "CHANNEL_LIMIT_REACHED",
  "SERVICE_UNAVAILABLE",
  /** Link-local and cloud metadata addresses are never called. */
  "ADDRESS_NOT_ALLOWED",
  /** Those of the home network are only called for an admin. */
  "ADDRESS_NOT_PUBLIC",
  /** `errorMeta.limit`, with `retryAfterSeconds`. */
  "TEST_LIMIT_REACHED",
  /** `NOTIFICATION_ENCRYPTION_KEY` is not usable, or the key file cannot be made. */
  "ENCRYPTION_KEY_UNUSABLE",
  /**
   * New books of a library that whoever asks cannot see: they cannot add it to a shared channel, nor
   * send a message about it again.
   */
  "LIBRARY_NOT_VISIBLE",
  /**
   * A shared channel that sends new books of such a library stays where it is. `errorMeta.field`
   * names what would have moved it.
   */
  "DESTINATION_LOCKED",
  /** Nothing is sent again through a channel that is off or paused. */
  "CHANNEL_NOT_ACTIVE",
  /** "Let readers use this" for a service that cannot be shared. */
  "SERVICE_NOT_SHAREABLE",
  /** The shared channel a personal one uses was closed to readers, or deleted. */
  "SHARED_CHANNEL_UNAVAILABLE",
  /** A shared channel sends there already. `errorMeta.field` names what to pick another one of. */
  "DESTINATION_TAKEN",
  /** Nothing is sent to an address or a chat before its reader has shown that it is theirs. */
  "CHANNEL_NOT_CONFIRMED",
  /** `errorMeta.limit`, with `retryAfterSeconds`. */
  "CODE_LIMIT_REACHED",
  /** `errorMeta.left`: how many tries this code has left. */
  "CODE_WRONG",
  /** Too old, tried too often, or for an address that was changed since. A new one is needed. */
  "CODE_EXPIRED",
  /** Something else reads what is written to this Telegram bot, so BookOrbit cannot see its chats. */
  "BOT_IN_USE",
  /** The service has to be asked for this, and gives no useful answer right now. */
  "SERVICE_UNREACHABLE",
  /** Browsers only take alerts from a server with an https address, and `APP_URL` does not have one. */
  "DEVICE_ALERTS_UNAVAILABLE",
  /** The browser was set up with a key this server no longer has, or its push service has ended the address. It has to set itself up again. */
  "DEVICE_ADDRESS_OUTDATED",
  /** The file with the key for alerts is damaged, or cannot be made. */
  "DEVICE_KEY_UNUSABLE",
] as const;
export type ChannelRequestError = (typeof CHANNEL_REQUEST_ERRORS)[number];
