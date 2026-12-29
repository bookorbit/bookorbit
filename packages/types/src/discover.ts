export const AUDIBLE_DOMAINS = [
  "audible.com",
  "audible.co.uk",
  "audible.de",
  "audible.fr",
  "audible.it",
  "audible.es",
  "audible.ca",
  "audible.com.au",
  "audible.co.jp",
  "audible.in",
] as const;
export type AudibleDomain = (typeof AUDIBLE_DOMAINS)[number];

/** Sites Discover can ask for related books, in the order their links are listed. */
export const DISCOVERY_SOURCES = ["audible", "goodreads"] as const;
export type DiscoverySource = (typeof DISCOVERY_SOURCES)[number];

export interface DiscoveryStatus {
  enabled: boolean;
  book: boolean;
  dashboard: boolean;
  /** The sites a lookup may contact, empty when discovery is off. Absent from older servers. */
  sources?: DiscoverySource[];
}

export interface DiscoveryConfig {
  enabled: boolean;
  book: boolean;
  dashboard: boolean;
  audible: { enabled: boolean; domain: AudibleDomain };
  /** Read from public pages, so it can stop working without notice. Off unless an admin turns it on. */
  goodreads: { enabled: boolean };
}

export const DEFAULT_DISCOVERY_CONFIG: Readonly<DiscoveryConfig> = {
  enabled: true,
  book: true,
  dashboard: true,
  audible: { enabled: true, domain: "audible.com" },
  goodreads: { enabled: false },
};

export interface DiscoverReason {
  bookId: number;
  title: string;
  kind: "book" | "favorite" | "finished" | "library";
  /** The library the reader's book is in; absent on servers older than the field. */
  libraryId?: number;
}

export interface DiscoverLink {
  /** New sites may be added; a client should skip a link whose source it does not know. */
  source: DiscoverySource;
  /** The site's own id: an ASIN on Audible, a book id on Goodreads. */
  id: string;
  url: string;
}

/** One site's community rating for a suggested book, out of 5. */
export interface DiscoverSiteRating {
  source: DiscoverySource;
  rating: number;
  count?: number;
}

export interface DiscoverSuggestion {
  title: string;
  authors: string[];
  coverUrl: string | null;
  /** Audible covers are square and Goodreads covers portrait. */
  coverShape: "square" | "portrait";
  /** One per site that suggested the book, in `DISCOVERY_SOURCES` order. Never empty. */
  links: DiscoverLink[];
  narrators: string[];
  /** The series a site placed the book in. Goodreads' is read from its title, so it is a best guess. */
  seriesName?: string;
  seriesIndex?: string;
  description?: string;
  durationSeconds?: number;
  /**
   * The rating to show with the cover: from the site whose cover it is, else from the other site.
   * Audible's covers the narration as well as the story; Goodreads' rates the book.
   */
  rating?: number;
  ratingCount?: number;
  /** Which site `rating` comes from. */
  ratingSource?: DiscoverySource;
  /** Every site's rating, in `DISCOVERY_SOURCES` order, for books more than one site suggested. */
  ratings?: DiscoverSiteRating[];
  reasons: DiscoverReason[];
  score: number;
  /**
   * Each site's share of `score`, so a list built from several pages can merge a work found on
   * each without counting a seed twice. A seed is asked of a site on one page only.
   */
  sourceScores: Partial<Record<DiscoverySource, number>>;
  workKey: string;
  /** Present and true when the reader saved this book for later. */
  saved?: boolean;
  /** `YYYY-MM-DD`, when the site gave one. Coming soon lists sort by it. */
  releaseDate?: string;
}

/**
 * How one site's scores for a work combine across seed books: Goodreads names the same popular
 * titles under unrelated books, so its repeats count once; Audible's repeats are genuine agreement
 * and add up. The server ranks with it and the client merges pages with it.
 */
export function combineDiscoveryScores(source: DiscoverySource, scores: readonly number[]): number {
  if (!scores.length) return 0;
  return source === "goodreads" ? Math.max(...scores) : scores.reduce((sum, value) => sum + value, 0);
}

/** What a suggestion is kept as once it leaves the shelf: enough to list it, link to it and bring it back. */
export interface DiscoveryWork {
  workKey: string;
  title: string;
  authors: string[];
  coverUrl: string | null;
  coverShape: DiscoverSuggestion["coverShape"];
  links: DiscoverLink[];
  seriesName?: string;
  seriesIndex?: string;
}

/** `read`: the reader has read it elsewhere, so it is not worth suggesting. */
export const DISCOVERY_HIDE_REASONS = ["hidden", "read"] as const;
export type DiscoveryHideReason = (typeof DISCOVERY_HIDE_REASONS)[number];

export interface DiscoveryDismissal {
  workKey: string;
  dismissed: boolean;
  /** Defaults to `hidden`. */
  reason?: DiscoveryHideReason;
  /** Lets the Hidden list show the book. Without it the book is still hidden, just not listed. */
  work?: DiscoveryWork;
}

export interface DiscoveryHiddenWork extends DiscoveryWork {
  reason: DiscoveryHideReason;
  hiddenAt: string;
}

export interface DiscoveryHiddenPage {
  works: DiscoveryHiddenWork[];
  nextOffset?: number;
}

/** Keeps every book by an author, or in a series, off Discover. */
export const DISCOVERY_MUTE_KINDS = ["author", "series"] as const;
export type DiscoveryMuteKind = (typeof DISCOVERY_MUTE_KINDS)[number];

export interface DiscoveryMute {
  kind: DiscoveryMuteKind;
  name: string;
}

export interface DiscoveryMuteChange extends DiscoveryMute {
  muted: boolean;
}

export interface DiscoverySave {
  workKey: string;
  saved: boolean;
  /** Required when saving: the Saved list shows it without asking any site. */
  work?: DiscoveryWork;
}

export interface DiscoverySavedWork extends DiscoveryWork {
  savedAt: string;
}

/** Saved books, newest first. A book that has since arrived in a library the reader can open is left out. */
export interface DiscoverySavedPage {
  works: DiscoverySavedWork[];
  nextOffset?: number;
}

/** How many books the whole Saved list holds, counted as `DiscoverySavedPage` lists them. */
export interface DiscoverySavedCount {
  total: number;
}

/** A suggestion to start a new list from: "More like this". */
export interface DiscoveryLikeQuery {
  title: string;
  author?: string;
}

/** A library book the reader does not want Discover to start from. */
export interface DiscoverySeedExclusion {
  bookId: number;
  excluded: boolean;
}

export interface DiscoveryExcludedSeed {
  bookId: number;
  title: string;
  author: string | null;
}

/** Hand-picked books a Discover page can start from. */
export const DISCOVERY_MAX_PICKED = 12;

export interface DiscoverResponse {
  suggestions: DiscoverSuggestion[];
  outcome: "ok" | "noMatch" | "allOwned" | "allHidden" | "empty" | "unavailable";
  nextCursor?: string;
  retryAfterSeconds?: number;
  partial: boolean;
}
