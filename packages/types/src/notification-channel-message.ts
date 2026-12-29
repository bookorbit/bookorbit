import type { BulkRunKind } from "./bulk-runs";
import { NotificationType, type NotificationSeverity } from "./notification";
import {
  CHANNEL_MESSAGE_MAX_ITEMS,
  CHANNEL_TEST_EVENT,
  ChannelOnlyEvent,
  channelEventSeverity,
  hideChannelDetails,
  isChannelRequestEvent,
  type ChannelEvent,
  type ChannelFactBook,
  type ChannelFacts,
  type ChannelKind,
  type ChannelMessageEvent,
  type ChannelRequestEvent,
} from "./notification-channel";

/** Turns catalog keys into words of one language. The server and the web each bring their own. */
export interface ChannelMessageTools {
  t: (key: string, params?: Record<string, string | number>) => string;
  /** Whether a key exists at all, for the ones made from stored values. */
  has: (key: string) => boolean;
  /** A sentence-style list: "A, B and C". */
  list: (values: string[]) => string;
}

export interface ChannelMessageInput {
  event: ChannelMessageEvent;
  /** What happened, up to five things. */
  facts: readonly ChannelFacts[];
  /** How many things it stands for, also when not all of them are named. */
  count: number;
  hideDetails?: boolean;
}

export interface ChannelMessage {
  title: string;
  lines: string[];
  /** The words on the link. */
  linkLabel: string;
  /** All of it in one line, for the log. */
  summary: string;
  severity: NotificationSeverity;
}

interface Wording {
  title: string;
  lines: string[];
  summary?: string;
}

interface Context extends ChannelMessageTools {
  facts: readonly ChannelFacts[];
  first: ChannelFacts;
  count: number;
  hidden: boolean;
}

type Write = (context: Context) => Wording;

const OWN = "notificationChannels.messages";
const BELL = "notifications";

const own = (ctx: Context, key: string, params?: Record<string, string | number>) => ctx.t(`${OWN}.${key}`, params);
const bell = (ctx: Context, key: string, params?: Record<string, string | number>) => ctx.t(`${BELL}.${key}`, params);
const present = (values: (string | null | undefined)[]): string[] => values.filter((value): value is string => !!value);
/** For the title of something that went wrong. The reason itself may hold a path or an address, so it is never sent. */
const seeWhy = (ctx: Context) => own(ctx, "seeWhy");

function bookLine(ctx: Context, book: ChannelFactBook | undefined): string | null {
  if (!book?.title) return null;
  return book.author ? own(ctx, "book", { title: book.title, author: book.author }) : book.title;
}

function separated(ctx: Context, values: (string | null | undefined)[]): string | null {
  const [first, second] = present(values);
  if (!first) return null;
  return second ? own(ctx, "separated", { first, second }) : first;
}

/** The things a message names, one to a line, and how many it leaves out. */
function itemLines(ctx: Context, items: (string | null)[], total: number): string[] {
  const named = present(items).slice(0, CHANNEL_MESSAGE_MAX_ITEMS);
  const left = total - named.length;
  return named.length > 0 && left > 0 ? [...named, own(ctx, "more", { count: left })] : named;
}

/** Under a title that says nothing of how often it happened. */
const repeats = (ctx: Context) => (ctx.count > 1 ? bell(ctx, "occurrences", { count: ctx.count }) : null);

/* ---------------------------------------------------------------- requests */

interface RequestWording {
  key: string;
  /** The words that make the title. Without them it is the one that names nobody. */
  names: "person" | "book";
  /** What stands behind the format: "E-book · waiting for approval". */
  state?: string;
  /** The last line. */
  hint?: string;
}

const REQUEST_WORDING: Record<ChannelRequestEvent, RequestWording> = {
  [NotificationType.BookRequestSubmitted]: { key: "submitted", names: "person", state: "waitingForApproval" },
  [NotificationType.BookRequestApproved]: { key: "approved", names: "book" },
  [NotificationType.BookRequestRejected]: { key: "rejected", names: "book" },
  [NotificationType.BookRequestAvailable]: { key: "available", names: "book" },
  [NotificationType.BookRequestNeedsRelease]: { key: "needsRelease", names: "person", hint: "pickRelease" },
  [NotificationType.BookRequestNeedsReview]: { key: "needsReview", names: "person", hint: "seeWhy" },
  [NotificationType.BookRequestFailed]: { key: "failed", names: "book", hint: "seeWhy" },
  [ChannelOnlyEvent.BookRequestAutoApproved]: { key: "autoApproved", names: "person", state: "noApprovalNeeded" },
};

const FORMAT_KEYS: Record<string, string> = {
  ebook: "bookRequests.mediaKind.ebook",
  audiobook: "bookRequests.mediaKind.audiobook",
  comic: "bookRequests.mediaKind.comic",
};

function formatsOf(ctx: Context): string | null {
  const names = (ctx.first.request?.formats ?? []).filter((format) => FORMAT_KEYS[format]).map((format) => ctx.t(FORMAT_KEYS[format]));
  return names.length > 0 ? ctx.list(names) : null;
}

function request(event: ChannelRequestEvent): Write {
  const { key, names, state, hint } = REQUEST_WORDING[event];
  return (ctx) => {
    const text = (part: string, params?: Record<string, string | number>) => own(ctx, `requests.${key}.${part}`, params);
    const hintLine = hint ? own(ctx, hint) : null;

    if (ctx.count > 1) {
      const items = ctx.facts.map((facts) => {
        const book = bookLine(ctx, facts.book);
        return book && facts.requestedBy ? own(ctx, "bookFor", { book, name: facts.requestedBy }) : book;
      });
      const lines = ctx.hidden ? [hintLine ?? own(ctx, "whichOnes")] : present([...itemLines(ctx, items, ctx.count), hintLine]);
      return { title: text("many", { count: ctx.count }), lines };
    }
    if (ctx.hidden) return { title: text("plain"), lines: [hintLine ?? own(ctx, "whichOne")] };

    const { book, requestedBy: name, note } = ctx.first;
    const title = book?.title ?? null;
    const formats = formatsOf(ctx);
    if (names === "person") {
      return {
        title: name ? text("title", { name }) : text("plain"),
        lines: present([bookLine(ctx, book), separated(ctx, [formats, state ? own(ctx, state) : null]), hintLine]),
        ...(name && title && ctx.has(`${OWN}.requests.${key}.summary`) ? { summary: text("summary", { name, title }) } : {}),
      };
    }
    return {
      title: title ? text("title", { title }) : text("plain"),
      lines: present([
        separated(ctx, [book?.author, formats]),
        name ? own(ctx, "requestedBy", { name }) : null,
        note ? own(ctx, "note", { note }) : null,
        hintLine,
      ]),
    };
  };
}

/* ----------------------------------------------------------------- library */

const libraryName = (ctx: Context) => ctx.first.library?.name ?? null;

const booksAdded: Write = (ctx) => {
  const library = libraryName(ctx);
  const { count, books = [] } = ctx.first;
  // A reader with content restrictions is told neither how many nor which.
  if (count === undefined) return { title: library ? own(ctx, "booksAdded.uncounted", { library }) : own(ctx, "booksAdded.plain"), lines: [] };

  const [book] = books;
  if (count === 1 && book?.title && library) {
    return { title: own(ctx, "booksAdded.one", { title: book.title, library }), lines: present([book.author]) };
  }
  return {
    title: library ? own(ctx, "booksAdded.many", { count, library }) : own(ctx, "booksAdded.manyPlain", { count }),
    lines: itemLines(
      ctx,
      books.map((item) => bookLine(ctx, item)),
      count,
    ),
  };
};

const scanCompleted: Write = (ctx) => {
  const library = libraryName(ctx);
  const { added = 0, updated, missing = 0, removed = 0 } = ctx.first;
  const removedLine = removed > 0 ? bell(ctx, "scanning.removed", { count: removed }) : null;
  if (updated === undefined) {
    const parts = present([added > 0 ? bell(ctx, "scanning.added", { count: added }) : null, removedLine]);
    return {
      title: library ? bell(ctx, "scanning.watcherTitle", { library }) : bell(ctx, "scanning.watcherTitleUnknown"),
      lines: parts.length > 0 ? [ctx.list(parts)] : [],
    };
  }
  return {
    title: library ? own(ctx, "scanCompleted", { library }) : bell(ctx, "scanning.completedTitle"),
    lines: present([bell(ctx, "scanning.completedMessage", { added, updated, missing }), removedLine]),
  };
};

const scanFailed: Write = (ctx) => {
  const library = libraryName(ctx);
  if (!library) return { title: bell(ctx, "scanning.failedTitle"), lines: present([repeats(ctx), seeWhy(ctx)]) };
  return {
    title: ctx.count > 1 ? own(ctx, "scanFailedTimes", { count: ctx.count, library }) : own(ctx, "scanFailed", { library }),
    lines: [seeWhy(ctx)],
  };
};

const booksOnDisk =
  (key: "unavailable" | "restored"): Write =>
  (ctx) => {
    const { count = 1 } = ctx.first;
    const library = libraryName(ctx);
    const title = bell(ctx, `scanning.${key}Title`, { count });
    return {
      title: library ? own(ctx, "withName", { title, name: library }) : title,
      lines: [bell(ctx, `scanning.${key}Message`, { count })],
    };
  };

const progress =
  (group: "metadata" | "authorEnrichment", withErrors: boolean): Write =>
  (ctx) => {
    const { done, total, failed = 0 } = ctx.first;
    const counted = done !== undefined && total !== undefined;
    return {
      title: bell(ctx, `${group}.${withErrors ? "withErrorsTitle" : "completedTitle"}`),
      lines: counted ? [bell(ctx, `${group}.${withErrors ? "processedWithFailures" : "processed"}`, { done, total, failed })] : [],
    };
  };

/* -------------------------------------------------------------------- dock */

function dockTitle(ctx: Context): string {
  const { library } = ctx.first;
  if (library === null) return bell(ctx, "bookDock.digestTitleUnsorted");
  return library?.name ? bell(ctx, "bookDock.digestTitle", { library: library.name }) : bell(ctx, "bookDock.digestTitleUnknown");
}

const dockDigest: Write = (ctx) => {
  const { filed = 0, held = 0 } = ctx.first;
  const key = held === 0 ? "digestFiled" : filed === 0 ? "digestHeld" : "digestFiledAndHeld";
  return { title: dockTitle(ctx), lines: [bell(ctx, `bookDock.${key}`, { filed, held })] };
};

const dockFinalized =
  (withErrors: boolean): Write =>
  (ctx) => {
    const { filed, succeeded, failed } = ctx.first;
    if (filed !== undefined) return dockDigest(ctx);
    return {
      title: bell(ctx, `bookDock.${withErrors ? "finalizedWithErrorsTitle" : "finalizedTitle"}`),
      lines: succeeded !== undefined && failed !== undefined ? [bell(ctx, "bookDock.finalizedMessage", { succeeded, failed })] : [],
    };
  };

/* -------------------------------------------------------------------- jobs */

const renamed =
  (withErrors: boolean): Write =>
  (ctx) => {
    const { moved, succeeded, failed = 0 } = ctx.first;
    if (moved) {
      const library = libraryName(ctx);
      return {
        title: bell(ctx, `bulkRename.${withErrors ? "moveWithErrorsTitle" : "moveCompletedTitle"}`),
        lines: library && succeeded !== undefined ? [bell(ctx, "bulkRename.moveMessage", { moved: succeeded, library, failed })] : [],
      };
    }
    if (succeeded === undefined && withErrors) {
      return { title: bell(ctx, "bulkRename.failedTitle"), lines: present([repeats(ctx), seeWhy(ctx)]) };
    }
    return {
      title: bell(ctx, `bulkRename.${withErrors ? "withErrorsTitle" : "completedTitle"}`),
      lines: succeeded === undefined ? [] : [bell(ctx, "bulkRename.message", { succeeded, failed })],
    };
  };

const RUN_TITLES = "jobsArea.types.bulk-run.titles";
/** The kinds the Jobs area has a name for. The rest are "Bulk action". */
const RUN_TITLE_KEYS: Partial<Record<BulkRunKind, string>> = {
  "book-refresh-metadata": `${RUN_TITLES}.book-refresh-metadata`,
  "book-re-extract-cover": `${RUN_TITLES}.book-re-extract-cover`,
  "book-embed-audio-cover": `${RUN_TITLES}.book-embed-audio-cover`,
  "author-refresh-metadata": `${RUN_TITLES}.author-refresh-metadata`,
  "book-move": `${RUN_TITLES}.book-move`,
  "book-read-aloud": `${RUN_TITLES}.book-read-aloud`,
  "book-story-guide": `${RUN_TITLES}.book-story-guide`,
};

const runName = (ctx: Context, kind: string | undefined) => ctx.t(RUN_TITLE_KEYS[kind as BulkRunKind] ?? "jobsArea.types.bulk-run.title");

const bulkRun =
  (outcome: "completed" | "completedWithErrors" | "failed" | "interrupted"): Write =>
  (ctx) => {
    const why = outcome === "failed" ? seeWhy(ctx) : outcome === "interrupted" ? ctx.t("jobsArea.types.bulk-run.reasons.interrupted") : null;
    if (ctx.count > 1) {
      const items = ctx.facts.map((facts) => runName(ctx, facts.kind));
      return { title: own(ctx, `bulkRuns.${outcome}`, { count: ctx.count }), lines: present([...itemLines(ctx, items, ctx.count), why]) };
    }
    const { kind, total, failed } = ctx.first;
    const title = bell(ctx, `bulkRuns.${outcome}Title`, { action: runName(ctx, kind) });
    if (why) return { title, lines: [why] };
    if (total === undefined) return { title, lines: [] };
    const line =
      outcome === "completed"
        ? bell(ctx, "bulkRuns.completedMessage", { count: total })
        : bell(ctx, "bulkRuns.completedWithErrorsMessage", { total, failed: failed ?? 0 });
    return { title, lines: [line] };
  };

/** Something made for one book: named after it, or counted when there are several or nothing may be named. */
const madeForBook =
  (group: "readAloud" | "storyGuides", outcome: string, message: "bell" | "seeWhy" | "none"): Write =>
  (ctx) => {
    const text = message === "seeWhy" ? seeWhy(ctx) : message === "bell" ? bell(ctx, `${group}.${outcome}Message`) : null;
    if (ctx.count > 1 || ctx.hidden) {
      const items = ctx.facts.map((facts) => facts.book?.title ?? null);
      return { title: own(ctx, `${group}.${outcome}`, { count: ctx.count }), lines: present([...itemLines(ctx, items, ctx.count), text]) };
    }
    const title = ctx.first.book?.title ?? bell(ctx, `${group}.untitledBook`);
    return { title: bell(ctx, `${group}.${outcome}Title`, { title }), lines: present([text]) };
  };

const guidesImported: Write = (ctx) => {
  const { total = 0, attached = 0, choose = 0, waiting = 0, refused = 0 } = ctx.first;
  const parts = [
    ["added", attached],
    ["choose", choose],
    ["waiting", waiting],
    ["refused", refused],
  ] as const;
  const lines = parts.filter(([, count]) => count > 0).map(([key, count]) => bell(ctx, `storyGuides.${key}`, { count }));
  return { title: bell(ctx, "storyGuides.importedTitle", { count: total }), lines: lines.length > 0 ? lines : [bell(ctx, "storyGuides.nothingNew")] };
};

/** A title the bell has, for events that say no more than that. */
const plain =
  (key: string, failure: boolean): Write =>
  (ctx) => ({ title: bell(ctx, key), lines: present([repeats(ctx), failure ? seeWhy(ctx) : null]) });

const migrated: Write = (ctx) => {
  const { matched, unresolved } = ctx.first;
  const counted = matched !== undefined && unresolved !== undefined;
  return { title: bell(ctx, "migration.completedTitle"), lines: counted ? [bell(ctx, "migration.completedMessage", { matched, unresolved })] : [] };
};

const achievement: Write = (ctx) => {
  const names = ctx.facts.map(({ key, name }) => {
    const known = key ? `serverText.achievements.${key}.name` : null;
    return known && ctx.has(known) ? ctx.t(known) : (name ?? null);
  });
  return { title: bell(ctx, "achievements.unlockedTitle"), lines: itemLines(ctx, names, ctx.count) };
};

/* ------------------------------------------------------------------- table */

type SentEvent = Exclude<ChannelEvent, typeof NotificationType.NotificationChannelPaused>;

/** Not optional: an event that may leave BookOrbit has words, or this does not compile. */
const WORDING: Record<SentEvent, Write> = {
  [NotificationType.BookRequestSubmitted]: request(NotificationType.BookRequestSubmitted),
  [NotificationType.BookRequestApproved]: request(NotificationType.BookRequestApproved),
  [NotificationType.BookRequestRejected]: request(NotificationType.BookRequestRejected),
  [NotificationType.BookRequestAvailable]: request(NotificationType.BookRequestAvailable),
  [NotificationType.BookRequestNeedsRelease]: request(NotificationType.BookRequestNeedsRelease),
  [NotificationType.BookRequestNeedsReview]: request(NotificationType.BookRequestNeedsReview),
  [NotificationType.BookRequestFailed]: request(NotificationType.BookRequestFailed),
  [ChannelOnlyEvent.BookRequestAutoApproved]: request(ChannelOnlyEvent.BookRequestAutoApproved),
  [ChannelOnlyEvent.BooksAdded]: booksAdded,
  [NotificationType.ScanCompleted]: scanCompleted,
  [NotificationType.ScanFailed]: scanFailed,
  [NotificationType.BooksUnavailable]: booksOnDisk("unavailable"),
  [NotificationType.BooksRestored]: booksOnDisk("restored"),
  [NotificationType.MetadataFetchCompleted]: progress("metadata", false),
  [NotificationType.MetadataFetchFailed]: progress("metadata", true),
  [NotificationType.AuthorEnrichmentCompleted]: progress("authorEnrichment", false),
  [NotificationType.AuthorEnrichmentFailed]: progress("authorEnrichment", true),
  [NotificationType.BookDockFinalized]: dockFinalized(false),
  [NotificationType.BookDockFinalizedWithErrors]: dockFinalized(true),
  [NotificationType.BookDockDigest]: dockDigest,
  [NotificationType.BookDockDigestNeedsReview]: dockDigest,
  [NotificationType.EmailSent]: plain("email.sentTitle", false),
  [NotificationType.EmailFailed]: plain("email.failedTitle", true),
  [NotificationType.MigrationCompleted]: migrated,
  [NotificationType.MigrationFailed]: plain("migration.failedTitle", true),
  [NotificationType.FileWriteBackCompleted]: plain("files.updatedTitle", false),
  [NotificationType.FileWriteBackFailed]: plain("files.writeFailedTitle", true),
  [NotificationType.FileRenameCompleted]: plain("files.renamedTitle", false),
  [NotificationType.FileRenameFailed]: plain("files.renameFailedTitle", true),
  [NotificationType.BulkRenameCompleted]: renamed(false),
  [NotificationType.BulkRenameFailed]: renamed(true),
  [NotificationType.AchievementUnlocked]: achievement,
  [NotificationType.ReadAloudReady]: madeForBook("readAloud", "ready", "none"),
  [NotificationType.ReadAloudNeedsReview]: madeForBook("readAloud", "needsReview", "bell"),
  [NotificationType.ReadAloudFailed]: madeForBook("readAloud", "failed", "seeWhy"),
  [NotificationType.ReadAloudReviewExpiring]: madeForBook("readAloud", "reviewExpiring", "bell"),
  [NotificationType.StoryGuideReady]: madeForBook("storyGuides", "ready", "none"),
  [NotificationType.StoryGuideFailed]: madeForBook("storyGuides", "failed", "seeWhy"),
  [NotificationType.StoryGuidesImported]: guidesImported,
  [NotificationType.StoryGuidesImportedNeedsReview]: guidesImported,
  [NotificationType.BulkRunCompleted]: bulkRun("completed"),
  [NotificationType.BulkRunCompletedWithErrors]: bulkRun("completedWithErrors"),
  [NotificationType.BulkRunFailed]: bulkRun("failed"),
  [NotificationType.BulkRunInterrupted]: bulkRun("interrupted"),
};

/* -------------------------------------------------------------------- link */

/** The page a message leads to. Several things lead to the list they are on. */
export function channelMessagePath(event: ChannelMessageEvent, facts: readonly ChannelFacts[]): string {
  const paths = [...new Set(facts.map((item) => item.path ?? "/"))];
  if (paths.length === 1) return paths[0];
  if (event === CHANNEL_TEST_EVENT || !isChannelRequestEvent(event)) return "/";
  return paths.every((path) => path.includes("tab=all")) ? "/requests?tab=all" : "/requests";
}

const LINK_LABELS: readonly (readonly [RegExp, string])[] = [
  [/^\/requests\/\d+\/releases/, "links.release"],
  [/^\/requests\/\d+/, "links.request"],
  [/^\/requests/, "links.requests"],
  [/^\/book\/\d+/, "links.book"],
  [/^\/library\/\d+/, "links.library"],
];

function linkLabel(ctx: Context, path: string): string {
  const key = ctx.hidden ? undefined : LINK_LABELS.find(([pattern]) => pattern.test(path))?.[1];
  return own(ctx, key ?? "links.app");
}

/**
 * Words an event. The one place that does: the server when it sends, and the web for the preview
 * and the log. It reads facts only, so nothing the bell stored as text can reach a service.
 */
export function channelMessage(input: ChannelMessageInput, tools: ChannelMessageTools): ChannelMessage {
  const facts = input.hideDetails ? input.facts.map(hideChannelDetails) : input.facts;
  const ctx: Context = { ...tools, facts, first: facts[0] ?? {}, count: Math.max(1, input.count), hidden: input.hideDetails === true };
  const test = input.event === CHANNEL_TEST_EVENT;
  const write = test ? undefined : WORDING[input.event as SentEvent];
  const { title, lines, summary }: Wording = test
    ? { title: own(ctx, "test.title"), lines: [own(ctx, "test.text")] }
    : (write?.(ctx) ?? { title: own(ctx, "unknown"), lines: [] });
  return {
    title,
    lines,
    linkLabel: linkLabel(ctx, channelMessagePath(input.event, facts)),
    summary: summary ?? title,
    severity: test ? "success" : channelEventSeverity(input.event as ChannelEvent),
  };
}

/** What the form shows in its preview. */
export const CHANNEL_SAMPLES: Record<ChannelKind, ChannelMessageInput> = {
  shared: {
    event: NotificationType.BookRequestSubmitted,
    facts: [
      {
        request: { id: 214, status: "pending", formats: ["ebook"] },
        book: { title: "The Moonstone", author: "Wilkie Collins" },
        requestedBy: "Maya",
        path: "/requests/214?tab=all",
      },
    ],
    count: 1,
  },
  personal: {
    event: NotificationType.BookRequestAvailable,
    facts: [
      {
        request: { id: 214, status: "available", formats: ["ebook"] },
        book: { title: "The Moonstone", author: "Wilkie Collins" },
        path: "/book/1868",
      },
    ],
    count: 1,
  },
};
