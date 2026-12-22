import type { BookRequestMediaKind } from "./book-request";

/** What a saved setup asks for: one medium, or both together. */
export const BOOK_REQUEST_SETUP_MEDIA = ["ebook", "audiobook", "both"] as const;
export type BookRequestSetupMedia = (typeof BOOK_REQUEST_SETUP_MEDIA)[number];

/** Bounds the stored list. One setup per library, so this is far above any real number of libraries. */
export const MAX_BOOK_REQUEST_LIBRARY_SETUPS = 200;

/**
 * What this person asks for when a request is for one library: picking the library fills in the rest.
 *
 * A library that is gone, read-only or no longer shared keeps its setup stored and is simply never
 * offered, so sharing it again brings the setup back.
 */
export interface BookRequestLibrarySetup {
  libraryId: number;
  media: BookRequestSetupMedia;
  /** Formats to prefer, per medium. A medium left out has no preference. */
  preferredFormats?: Partial<Record<BookRequestMediaKind, string[]>>;
  /** Where the audiobook of a request for both goes, when that is not this library. */
  audiobookLibraryId?: number | null;
}

/**
 * What a user's requests start with, so it is not re-picked on every request.
 *
 * Where a request lands when nobody picks anywhere is deliberately not here. It was, pinned per user
 * and then per medium, but the instance default under Settings > System > Requests answers the same
 * question for everybody. A library setup does not name a destination: it says what to ask for once
 * a library has been chosen.
 */
export interface BookRequestPreferences {
  /**
   * The language a new request asks for, as a two-letter code.
   *
   * Null means "whatever the chosen edition happens to be", which is what every request did before
   * this existed: the edition's language rode along silently and decided the outcome, so a request
   * for a book could come back as a translation nobody asked for.
   *
   * Still per user, unlike the destination, because there is no instance-level answer to it: the
   * language someone reads in is theirs, not the server's.
   */
  defaultLanguage: string | null;
  /** At most one per library today. A list, so a library can hold more than one later. */
  librarySetups: BookRequestLibrarySetup[];
}

/** A save names only what it changes; a field left out keeps what is stored. */
export type UpdateBookRequestPreferences = Partial<BookRequestPreferences>;

export const DEFAULT_BOOK_REQUEST_PREFERENCES: BookRequestPreferences = {
  defaultLanguage: null,
  librarySetups: [],
};

/**
 * Fields this category used to hold: first one destination for every medium, then one per medium.
 * A client built before they were retired may still send them, and they are dropped rather than
 * refused.
 */
export const RETIRED_BOOK_REQUEST_PREFERENCE_FIELDS = ["defaultLibraryId", "defaultFolderId", "destinations"] as const;
