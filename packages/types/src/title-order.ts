/**
 * Library order and original title order.
 *
 * Library Order files a book under its Sort Title and a series under its Sort Name ("Hobbit, The").
 * Original Title Order files both under the name they display ("The Hobbit"). Both modes compare
 * every run of digits as a number, so 90 comes before 100. The mode is personal: it changes only
 * how one reader's server-ordered listings are sorted and never rewrites shared metadata.
 */

export const TITLE_ORDER_MODES = ["library", "original"] as const;
export type TitleOrderMode = (typeof TITLE_ORDER_MODES)[number];

/** What an absent preference means, on a fresh installation and after an upgrade alike. */
export const DEFAULT_TITLE_ORDER_MODE: TitleOrderMode = "library";

export interface TitleOrderPreferences {
  mode: TitleOrderMode;
}

export const DEFAULT_TITLE_ORDER_PREFERENCES: TitleOrderPreferences = { mode: DEFAULT_TITLE_ORDER_MODE };

/**
 * Where a stored sort text came from. `auto` is generated from the display text and language,
 * `embedded` was read from a file or a migrated library, and `manual` was typed by a person. Only
 * `manual` survives a rename, and only `manual` is never replaced by a rebuild.
 */
export const SORT_TEXT_SOURCES = ["auto", "embedded", "manual"] as const;
export type SortTextSource = (typeof SORT_TEXT_SOURCES)[number];

/** Column bounds: the display name plus a moved article. */
export const BOOK_SORT_TITLE_MAX_LENGTH = 1100;
export const SERIES_SORT_NAME_MAX_LENGTH = 600;

/** `PUT /series/:seriesId/sort-name`. A string sets a manual Sort Name; null or blank returns it to automatic. */
export interface UpdateSeriesSortNameRequest {
  sortName: string | null;
}

export interface UpdateSeriesSortNameResult {
  sortName: string;
  sortNameSource: SortTextSource;
  sortNameLanguage: string | null;
}

/** The outcome of a bulk Reset to automatic for one book. */
export type ResetSortTitleOutcome = "reset" | "unchanged";
