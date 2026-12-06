import type { BookSelectionPayload } from "./book-selection";

/**
 * Story guides as files, on servers with `story-guide-files`: `GET books/:bookId/story-guide/export`
 * says what a file would hold, `GET books/:bookId/story-guide/file` is the file, and
 * `POST story-guides/imports` takes one, for a book or for whichever book it fits. An import is checked
 * in the background: ask for it again while it is `checking`.
 */

/** The ending of an exported guide's file name. The file itself is described in `docs/STORY_GUIDE_FILE.md`. */
export const STORY_GUIDE_FILE_EXTENSION = ".storyguide";
/** The largest file an import takes. */
export const STORY_GUIDE_IMPORT_MAX_BYTES = 2 * 1024 * 1024;
/** Imports with a file that one account can have: being checked, to be decided about or waiting for their book. */
export const STORY_GUIDE_IMPORTS_MAX = 1000;
/** Guides that one ZIP holds. */
export const STORY_GUIDE_EXPORT_MAX = 5000;
/** How long a guide that an import replaced can be put back. */
export const STORY_GUIDE_PREVIOUS_DAYS = 30;

/**
 * - `checking`: being read and compared with the book.
 * - `choose`: a person has to decide, see `compare` and `fit`.
 * - `attached`: the book uses the guide.
 * - `unchanged`: the book had this very guide already.
 * - `kept`: a person kept things as they were.
 * - `refused`: it cannot be used, see `reason`.
 * - `waiting`: no book here is the one it was made for. It is looked at again when books arrive, when
 *   one is opened and once a day. With a `reason`, that is why `book` did not take it.
 */
export const STORY_GUIDE_IMPORT_STATUSES = ["checking", "choose", "attached", "unchanged", "kept", "refused", "waiting"] as const;
export type StoryGuideImportStatus = (typeof STORY_GUIDE_IMPORT_STATUSES)[number];

/** Why a guide cannot be used. A client that does not know a reason shows a generic sentence. */
export const STORY_GUIDE_IMPORT_REASONS = [
  /** Another kind of file. */
  "not-a-guide",
  "damaged",
  "too-large",
  /** Made by a newer server in a way this one cannot read; `detail` is its version. */
  "newer-version",
  /** Story guides do not support the book's language; `detail` is its code. */
  "language",
  /** It was made for another book; `suggestion` is that book when it is here. */
  "no-match",
  /** The copy holds several books. */
  "box-set",
  /** Too many of its lines name people before the book does. */
  "spoilers",
  /** A guide is being built for the book. */
  "building",
  /** The book's file cannot be read, or is not one a story guide reads. */
  "unreadable",
  /** The book is gone, or the person who imported it can no longer open it. */
  "no-access",
  "failed",
] as const;
export type StoryGuideImportReason = (typeof STORY_GUIDE_IMPORT_REASONS)[number];

/** How much of each kind a guide holds. A kind it holds none of is zero. */
export interface StoryGuideCounts {
  people: number;
  places: number;
  /** Everything that is neither a person, a group nor a place. */
  terms: number;
  ties: number;
  /** Chapters with a summary. */
  summaries: number;
}

/** What a guide holds, for an export and for choosing between two. */
export interface StoryGuideFacts extends StoryGuideCounts {
  builtAt: string;
  /** Names of the models that built it. */
  models: string[];
  /** Fixes for everyone. */
  fixes: number;
}

/** `GET books/:bookId/story-guide/export`. */
export interface StoryGuideExport {
  /** The name the file gets. */
  fileName: string;
  /** With its fixes. */
  bytes: number;
  guide: StoryGuideFacts;
}

/** `include` takes the guide's fixes for everyone along, `skip` leaves them out. */
export type StoryGuideExportFixes = "include" | "skip";

/** A book an import belongs to. */
export interface StoryGuideImportBook {
  bookId: number;
  fileId: number | null;
  title: string | null;
  /** Its authors. */
  byline?: string | null;
  /** A small picture of its cover. */
  image?: string | null;
}

/** How much of the file's book is in this copy. */
export interface StoryGuideImportFit {
  /** 0 to 1. */
  located: number;
  /** Part of the book is not in this copy, and what the guide says about it is left out. */
  gap: boolean;
  /** With `gap`: the titles of the chapters that are not here, as far as they are known. */
  missing: string[];
  /** With `gap`: the chapters the guide was made from, in order. */
  chapters?: StoryGuideImportChapter[];
}

export interface StoryGuideImportChapter {
  /** Of the text of all of them, 0 to 1. */
  share: number;
  here: boolean;
}

/** Somebody both guides describe, as far as the person who imports has read. */
export interface StoryGuideComparedPerson {
  name: string;
  current: string;
  imported: string;
}

export interface StoryGuideCompare {
  /** Its `fixes` are those that stay when the imported guide takes its place. */
  current: StoryGuideFacts;
  /** How much of the book the current guide was made from is in this copy, 0 to 1. */
  currentLocated: number;
  /** The guide that was compared: send it back with the decision. */
  tag: string;
  /** Empty for somebody who has not read far enough to meet anyone, and in the list of imports. */
  people: StoryGuideComparedPerson[];
}

export interface StoryGuideImport {
  id: number;
  fileName: string;
  status: StoryGuideImportStatus;
  reason?: StoryGuideImportReason;
  /** What a reason names, such as a version or a language code. */
  detail?: string;
  /** With `language`: the languages a guide can be in, as two-letter codes. */
  languages?: string[];
  createdAt: string;
  /** The book as the file names it; null when the file could not be read. */
  source: { title: string | null; authors: string[] } | null;
  /** The book the guide is for here. */
  book: StoryGuideImportBook | null;
  /** The guide in the file, with what has a place in this copy. Null until it was compared with the book. */
  guide: StoryGuideFacts | null;
  fit?: StoryGuideImportFit;
  /** With `choose`, when the book has a guide. */
  compare?: StoryGuideCompare;
  /** With `no-match`: a book here that it does fit. */
  suggestion?: StoryGuideImportBook;
  /** With `choose`: the book got another guide after the last decision, so it is asked again about that one. */
  moved?: boolean;
  /** With `attached` and `unchanged`: fixes for everyone that came with it. */
  fixesAdded?: number;
  /** With `attached`: the guide it took the place of, while that can be put back. */
  previous?: StoryGuidePrevious;
  /** With `attached`: the book has another guide by now, or none. */
  superseded?: boolean;
}

/**
 * `POST story-guides/imports/:id/decide`. Using it makes the import `checking` again until the book
 * has the guide; it is back at `choose`, with `moved`, when the book has another guide by then.
 */
export interface StoryGuideImportDecision {
  use: boolean;
  /** `compare.tag`, or null when the book had no guide. */
  tag: string | null;
}

/** `POST story-guides/imports/:id/book`: tries the guide on another book. */
export interface StoryGuideImportBookRequest {
  bookId: number;
  fileId?: number;
}

/**
 * Imports by what is left to do about them: `checking`, `choose` and `waiting` are the statuses of that
 * name, `refused` is too, and `done` holds the rest.
 */
export const STORY_GUIDE_IMPORT_GROUPS = ["checking", "choose", "waiting", "refused", "done"] as const;
export type StoryGuideImportGroup = (typeof STORY_GUIDE_IMPORT_GROUPS)[number];

export const STORY_GUIDE_IMPORT_PAGE_MAX = 100;

/** Files sent together, as far as they were checked. */
export interface StoryGuideImportRun {
  id: string;
  done: number;
  total: number;
}

/** `GET story-guides/imports`: the caller's own, with `group` and `limit` and `offset` those of one group. */
export interface StoryGuideImportList {
  items: StoryGuideImport[];
  counts: Record<StoryGuideImportGroup, number>;
  /** Of those done, how many gave their book the guide. */
  attached: number;
  /** Files still being sent or checked, the newest first. */
  runs: StoryGuideImportRun[];
  /** When this was read: send it back with a decision about all of them. */
  asOf: string;
}

/**
 * `POST story-guides/imports/decide`: the same decision about every import that waited for one at
 * `asOf`. Later ones are left alone. Answers how many it was made for.
 */
export interface StoryGuideImportDecideAllRequest {
  use: boolean;
  asOf: string;
}

export interface StoryGuideImportsChanged {
  changed: number;
}

/**
 * `POST story-guides/export` and `POST story-guides/export/preview`: the guides of these books, or with
 * `all`, for those who manage the server, every guide there is.
 */
export type StoryGuideExportManyRequest = (BookSelectionPayload | { all: true; bookIds?: never; query?: never }) & {
  fixes?: StoryGuideExportFixes;
};

/** What a ZIP of these would hold. */
export interface StoryGuideExportPreview {
  /** Books asked about; null for every guide. */
  books: number | null;
  guides: number;
  /** Guides that cannot be written now, because no file holds their text. */
  unreadable: number;
  /** Roughly, without opening any guide. */
  bytes: number;
}

/** Managers only: the guide an import replaced, which `POST books/:bookId/story-guide/previous/restore` puts back. */
export interface StoryGuidePrevious {
  /** Which guide it is: send it back to put back this one, so that asking twice does it once. */
  tag: string;
  /** An imported guide that was itself replaced when an earlier one was put back. */
  imported: boolean;
  builtAt: string;
  /** When it goes. */
  until: string;
}

export interface StoryGuideRestoreRequest {
  fileId?: number;
  tag: string;
}

/** Managers only: the caller's own import for this book that is being checked or waits for a decision. */
export interface StoryGuidePendingImport {
  id: number;
  status: Extract<StoryGuideImportStatus, "checking" | "choose">;
  fileName: string;
}

/** On `409` when too many imports are kept for one account. */
export const STORY_GUIDE_IMPORTS_FULL = "STORY_GUIDE_IMPORTS_FULL";
/** On `409` for a file of a batch that was stopped or has ended. */
export const STORY_GUIDE_BATCH_ENDED = "STORY_GUIDE_BATCH_ENDED";
/** On `400` when one ZIP would hold more than `STORY_GUIDE_EXPORT_MAX` guides. */
export const STORY_GUIDE_EXPORT_TOO_MANY = "STORY_GUIDE_EXPORT_TOO_MANY";
/** On `409` from the export routes: no file holds the guide's text any more, or it cannot be read now. */
export const STORY_GUIDE_EXPORT_UNREADABLE = "STORY_GUIDE_EXPORT_UNREADABLE";
