import type { AiEffort, AiSlotEffort } from "./ai";
import type { AiJobKind, AiJobModels, AiJobQuotaWait } from "./ai-jobs";

/** The AI feature id story guides run under. */
export const STORY_GUIDE_FEATURE = "story-guides";

/** Payload formats this server can serve, oldest first. */
export const STORY_GUIDE_FORMATS = [1] as const;

/** The book file formats a story guide reads, as `book_files.format` names them. */
export const STORY_GUIDE_TEXT_FORMATS: readonly string[] = ["epub", "kepub", "mobi", "azw3", "azw"];

export function isStoryGuideTextFormat(format: string | null | undefined): boolean {
  return !!format && STORY_GUIDE_TEXT_FORMATS.includes(format.toLowerCase());
}

export const STORY_GUIDE_BUILD_REASONS = ["off", "no-text-file", "language", "too-short", "too-long", "too-large", "unreadable", "checking"] as const;
/** Why a book cannot be built now. A client that does not know a reason shows the generic sentence. */
export type StoryGuideBuildReason = (typeof STORY_GUIDE_BUILD_REASONS)[number];

export type StoryGuideBuild =
  | { allowed: true }
  | {
      allowed: false;
      /** Absent for a caller who cannot manage guides. */
      reason?: StoryGuideBuildReason;
      /** For `too-long`: the longest-book setting, in words. */
      limit?: number;
      /** For `language`: the book's language as a two-letter code, absent when it is not known. */
      language?: string;
      /** For `language`: the languages a guide can be built in, as two-letter codes. */
      languages?: string[];
    };

/** The copy of a book that another copy's guide was built from. */
export interface StoryGuideSource {
  bookId: number;
  fileId: number;
  format: string | null;
  /** The book's title, for a copy that is another book. */
  title: string | null;
}

export interface StoryGuideCounts {
  people: number;
  places: number;
  /** Everything that is neither a person, a group nor a place. */
  terms: number;
  ties: number;
  /** Chapters with a summary. */
  summaries: number;
}

export interface StoryGuideInfo {
  builtAt: string;
  /** Managers only. */
  models?: AiJobModels | null;
  coverage: number;
  /**
   * What the guide holds, as numbers and nothing more: no name, line or tie. Counted from the guide as
   * built, without the fixes made for everyone. Absent from servers without `story-guide-counts`, and
   * when the guide could not be read.
   */
  counts?: StoryGuideCounts;
  format: number;
  /** Built under other text or pipeline rules; Update is offered. */
  outdated: boolean;
  /** Built with models the slots no longer use; Update is offered. */
  modelsChanged: boolean;
  /** Managers only, on servers with `story-guide-fixes`: fixes for everyone that find no target in this guide. */
  orphanedFixes?: number;
  /**
   * On servers with `story-guide-copies`, when the guide was not built for this file's text: `copy`
   * when it came from another copy of the book here. Update and Rebuild then act on that copy's guide,
   * and this one follows; without `source` they build this file's own. `import` identifies a guide
   * brought in by an earlier server version. It can be rebuilt.
   */
  origin?: "copy" | "import";
  /** With `origin: "import"`: when it was imported. */
  importedAt?: string;
  /** Managers only, when the guide was not built here: the names of the models that built it. */
  modelNames?: string[];
  /** With `origin: "copy"`: where it came from. Absent when the caller cannot open that book, or no file holds its text any more. */
  source?: StoryGuideSource;
  /** Managers only, on servers with `story-guide-copies`: how many other copies have this guide, which Delete removes too. */
  copies?: number;
}

/** Managers only: a guide of another copy of the book that this one does not have by itself. */
export interface StoryGuideOffer {
  source: StoryGuideSource;
  /** How much of that copy's text is in this one, 0 to 1. */
  located: number;
  /** A part of that copy's text is not in this one, and what the guide says about it is left out. */
  gap: boolean;
  /** With `gap`: the titles of the chapters that are not here, as far as they are known. */
  missing: string[];
  /** Somebody said no to it here before. */
  skipped: boolean;
}

export type StoryGuideJobState = "queued" | "running" | "paused" | "failed";

export interface StoryGuideJob {
  kind: AiJobKind;
  state: StoryGuideJobState;
  /**
   * Managers only: why a job is paused or failed. A job waiting on a used-up AI quota reads
   * `provider-down` here, which apps released before `quota` existed already show; `quota` says more.
   */
  reason?: string | null;
  /**
   * Managers only: the job waits (paused) or stopped (failed) on a used-up AI quota. `until` is absent
   * once it failed, or while no time is known.
   */
  quota?: Partial<AiJobQuotaWait>;
  /** Managers only, queued: this job's place, 1 for next. */
  position?: number;
  /** Managers only, queued: when builds may run again, sent only outside their allowed hours. */
  startsAt?: string;
  phase?: string | null;
  /** Managers only, running. */
  done?: number;
  total?: number;
  /** Null until a finished build has shown how fast the job's models are. */
  minutesLeft?: number | null;
  /** Dollars this job has spent so far, sent only to callers who manage app settings; absent while no call has a price. */
  spentCost?: number;
}

export interface StoryGuideEstimate {
  words?: number;
  /** Null until a finished build has shown how fast the slots' models are. */
  minutes: number | null;
  /** Dollars, sent only to callers who manage app settings; null when the slots have no prices. */
  cost?: number | null;
}

export interface StoryGuideStatus {
  /** The file the status is for; null when the book has none a story guide can read. */
  fileId: number | null;
  /** Null until the key job has read the file. */
  textKey: string | null;
  canManage: boolean;
  build: StoryGuideBuild;
  guide: StoryGuideInfo | null;
  job: StoryGuideJob | null;
  /** Managers: Build and Rebuild. */
  estimate?: StoryGuideEstimate;
  /** Managers: Update, when the guide is outdated or its models changed. */
  updateEstimate?: StoryGuideEstimate;
  /** On servers with `story-guide-copies`, when there is no guide: answer with `POST .../story-guide/match`. */
  offer?: StoryGuideOffer;
}

export type StoryGuideBuildKind = AiJobKind;

/**
 * On the `/story-guides` socket, to sockets watching the book: its story guide status may have
 * changed. It carries no status; the page asks the status route, which shapes it for the viewer.
 */
export interface StoryGuideChangedEvent {
  bookId: number;
}

export interface StoryGuideBuildRequest {
  fileId?: number;
  kind: StoryGuideBuildKind;
}

export interface StoryGuideFileRequest {
  fileId?: number;
}

/** `POST books/:bookId/story-guide/match`: use the guide the status offers, or never on this copy. */
export interface StoryGuideMatchRequest extends StoryGuideFileRequest {
  use: boolean;
}

export type StoryGuideFixesChoice = "keep" | "delete";

/**
 * What `DELETE books/:bookId/story-guide` removes: the guide from every copy that has it (`all`, the
 * default), or from this copy alone, where it then stays away.
 */
export type StoryGuideCopiesChoice = "all" | "this";

export interface StoryGuideDeleteAllRequest {
  fixes: StoryGuideFixesChoice;
  /** Must equal the number of guides now, so a stale page cannot delete more than it showed. */
  count: number;
}

export interface StoryGuideDeleteAllResponse {
  deleted: number;
  cancelled: number;
}

export interface StoryGuidesSummary {
  /** Guides stored now. */
  count: number;
  bytes: number;
  /** Fixes made for everyone, live now; absent on servers without `story-guide-fixes`. */
  fixes?: number;
}

/** How `GET admin/ai/features/story-guides/guides` can order the stored guides. */
export const STORY_GUIDE_LIST_SORTS = ["built", "title", "cost", "time", "size"] as const;
export type StoryGuideListSort = (typeof STORY_GUIDE_LIST_SORTS)[number];
export const STORY_GUIDE_LIST_DIRECTIONS = ["asc", "desc"] as const;
export type StoryGuideListDirection = (typeof STORY_GUIDE_LIST_DIRECTIONS)[number];
export const STORY_GUIDE_LIST_MAX_LIMIT = 100;
/** Longest title search the guide list accepts. */
export const STORY_GUIDE_LIST_MAX_QUERY = 200;

/** One stored guide, as the AI area's Story guides tab lists it. */
export interface StoryGuideListItem {
  /** The guide's text key. */
  key: string;
  /**
   * The book and file whose text it was built from; the lowest file id when copies share the text.
   * Null when no file has that text any more.
   */
  bookId: number | null;
  fileId: number | null;
  title: string | null;
  /** The book's authors, joined for display. */
  byline: string | null;
  /** The book's cover thumbnail. */
  image: string | null;
  words: number | null;
  /** How the stored guide was built; null once its job is gone. */
  kind: AiJobKind | null;
  builtAt: string;
  /** From the build's start to its end; null once its job is gone. */
  seconds: number | null;
  /** Dollars; null when the models had no prices. */
  cost: number | null;
  bytes: number;
  /** Share of the book the guide covers, 0 to 1. */
  coverage: number;
  models: AiJobModels | null;
  /** Other copies of the book that have this guide; absent on servers without `story-guide-copies`. */
  copies?: number;
  /** It came from a file; `modelNames` then says what built it. */
  origin?: "import";
  modelNames?: string[];
}

/** `GET admin/ai/features/story-guides/guides`. */
export interface StoryGuideList {
  items: StoryGuideListItem[];
  /** Guides matching the search. */
  total: number;
}

/** Past builds of the stored guides on one pair of models. */
export interface StoryGuideModelHistory {
  fast: string | null;
  careful: string | null;
  builds: number;
  /** Over the builds that were timed; null when none were. */
  averageSeconds: number | null;
  /** Dollars, over the builds with a known cost; null when none had one. */
  averageCost: number | null;
}

/** `GET admin/ai/features/story-guides/history`: what the stored guides took to build. */
export interface StoryGuideHistory {
  /** Dollars spent on the stored guides, where known. */
  cost: number;
  /** The middle build time in seconds; null when no build was timed. */
  medianSeconds: number | null;
  /** Most builds first. */
  models: StoryGuideModelHistory[];
}

/** The model steps whose speed is learned. */
export const STORY_GUIDE_TIMED_STEPS = ["names", "review", "ties", "lines", "profiles", "summaries"] as const;
export type StoryGuideTimedStep = (typeof STORY_GUIDE_TIMED_STEPS)[number];

export interface StoryGuideStepSpeed {
  step: StoryGuideTimedStep;
  /** How long one call took, the median of the newest builds. */
  secondsPerCall: number;
  /** Builds it was learned from. */
  builds: number;
}

/** What one model on one connection has managed in story guide builds. */
export interface StoryGuideModelSpeed {
  connectionId: number;
  /** Null when the connection cannot be read. */
  connectionName: string | null;
  model: string;
  /** The slot's effort level; absent for builds that left effort to story guides. */
  effort?: AiEffort;
  /** When the newest build it was learned from finished. */
  learnedAt: string;
  steps: StoryGuideStepSpeed[];
}

/** `GET admin/ai/features/story-guides/speeds`. */
export interface StoryGuideSpeeds {
  models: StoryGuideModelSpeed[];
}

/** `POST admin/ai/features/story-guides/speeds/reset`. */
export interface StoryGuideSpeedResetRequest {
  connectionId: number;
  model: string;
  /** One effort's speeds only, `auto` for builds without one; left out, every effort's. */
  effort?: AiSlotEffort;
}

export interface StoryGuideSpeedResetResponse {
  removed: number;
}

/** In `app-info`: whether new builds are allowed and whether any guide exists. */
export interface StoryGuidesAppInfo {
  building: boolean;
  served: boolean;
}

/** `GET mobile/books/files/:fileId/story-guide` when no guide can be sent. */
export interface StoryGuideContentMissing {
  reason: "none" | "format";
}
