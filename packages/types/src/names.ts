import type { EntityType } from "./entity-manager";

/** What can be wrong with a name. A name can be in several of these at once. */
export const NAME_STATES = ["same", "similar", "several", "empty"] as const;
export type NameState = (typeof NAME_STATES)[number];

export const NAME_FILTERS = ["all", ...NAME_STATES] as const;
export type NameFilter = (typeof NAME_FILTERS)[number];

export const NAME_SORTS = ["name", "sortName", "bookCount"] as const;
export type NameSort = (typeof NAME_SORTS)[number];

export type NameId = number | string;

/** The most names one page, one merge preview or one "select all" can carry. */
export const NAMES_MAX_PAGE_SIZE = 200;
/** The most groups one merge request can carry. A longer list is sent in parts. */
export const NAMES_MAX_MERGE_GROUPS = 50;
/** The most names one group can join. */
export const NAMES_MAX_GROUP_SIZE = 200;
export const NAMES_MAX_SPLIT = 20;
/** The most names one request can split. A longer list is sent in parts. */
export const NAMES_MAX_SPLITS = 50;

/** The kinds whose names can hold several names, so they can be split. */
export const SPLITTABLE_NAME_KINDS: readonly EntityType[] = ["author", "narrator", "genre", "tag"];
/** The kinds that exist only as a value on a book, so a name without books cannot exist. */
export const VALUE_NAME_KINDS: readonly EntityType[] = ["publisher", "language"];

export type NameCounts = Record<NameFilter, number>;

export interface NameRow {
  id: NameId;
  name: string;
  bookCount: number;
  states: NameState[];
  sortName?: string | null;
  hasPhoto?: boolean;
  /** Set only on a name that holds several names: the names, and what stands between them. */
  pieces?: string[];
  separators?: string[];
}

export interface NamesPage {
  items: NameRow[];
  total: number;
  page: number;
  pageSize: number;
  counts: NameCounts;
  /** When these names were last compared with each other. */
  checkedAt: string;
}

/** Names that are the same words, written differently. */
export interface SameNameGroup {
  /** The best written one first. */
  names: NameRow[];
  /** The books that carry any of them. */
  bookCount: number;
}

export interface SameNameGroups {
  groups: SameNameGroup[];
  total: number;
  counts: NameCounts;
  checkedAt: string;
}

export interface LookAlikePair {
  name: NameRow;
  other: NameRow;
}

export interface LookAlikes {
  pairs: LookAlikePair[];
  total: number;
  page: number;
  pageSize: number;
  counts: NameCounts;
  checkedAt: string;
}

export interface NameBook {
  id: number;
  title: string;
  /** The first author, or the series when the name is an author. */
  detail: string | null;
  coverVersion: string | null;
}

export interface SimilarName {
  id: NameId;
  name: string;
  bookCount: number;
  state: "same" | "similar";
}

export interface NameDetail extends NameRow {
  similar: SimilarName[];
  books: NameBook[];
  /** "Jemisin, N.K." for an author that has no sort name yet. */
  suggestedSortName: string | null;
}

/** How many names each kind has, and what is remembered. A null part is one the user may not see. */
export interface NamesSummary {
  kinds: Record<EntityType, number>;
  merges: number | null;
  keptApart: number;
  blockedGenres: number | null;
}

export interface NameMergeGroup {
  /** Every name that takes part, the kept one included. */
  ids: NameId[];
  keepId: NameId;
  /** A name typed by hand. When another name already has it, that one takes part too and is kept. */
  finalName?: string;
}

export interface NameMergeRequest {
  groups: NameMergeGroup[];
  updateFiles?: boolean;
  /** Left out, the setting decides. */
  remember?: boolean;
}

export interface NameMergePreview {
  /** The books that will carry the kept names. */
  books: number;
  /** The books whose names change. */
  booksChanged: number;
  namesGone: number;
  /** The book files a write-back would touch. Zero where it is switched off. */
  files: number;
  /** For a single group with a typed name: the name that already has it. */
  existing: { id: NameId; name: string; bookCount: number } | null;
}

export interface NameChangeResult {
  groups: number;
  namesGone: number;
  booksChanged: number;
  /** The names that were kept, in the order of the request. */
  kept: { id: NameId; name: string }[];
  /** Names left alone: used in a library the user cannot edit, or gone in the meantime. */
  skipped: number;
  undoId: string | null;
}

export interface NameUndoResult {
  /** The names that are back. */
  restored: number;
  /** The groups that could not be put back, because the kept name is gone. */
  skipped: number;
  booksChanged: number;
}

export interface NameSplitGroup {
  id: number;
  /** What takes its place. A single name when the other pieces were left out. */
  names: string[];
}

export interface NameSplitRequest {
  splits: NameSplitGroup[];
  updateFiles?: boolean;
  /** Left out, the setting decides. */
  remember?: boolean;
}

export interface NameSplitPreview {
  /** One per name asked about, each once, with the one that already exists under it. */
  names: { name: string; existing: { id: NameId; name: string; bookCount: number } | null }[];
  booksChanged: number;
  files: number;
  /** For a single split: a book that carries the name. */
  book: NameBook | null;
}

export interface NameSplitResult {
  /** The names that were split. */
  splits: number;
  /** The names that took their place, each once. */
  names: { id: NameId; name: string }[];
  booksChanged: number;
  /** Names left alone: used in a library the user cannot edit, or gone in the meantime. */
  skipped: number;
  undoId: string | null;
}

/** Which names a bulk action covers: a list, or everything a filter and a search match. */
export interface NameSelection {
  ids?: NameId[];
  match?: { filter: NameFilter; search?: string };
}

export interface NameDeleteRequest extends NameSelection {
  updateFiles?: boolean;
  /** Genres only: also keep imports and metadata fetches from adding them again. */
  block?: boolean;
}

export interface NameDeletePreview {
  names: number;
  booksChanged: number;
  files: number;
}

export interface NameDeleteResult {
  deleted: number;
  booksChanged: number;
  /** Names left alone: used in a library the user cannot edit, or by an account's content filter. */
  skipped: number;
  blocked: number;
}

export interface NameRule {
  id: number;
  kind: EntityType;
  /** The name as it arrives. */
  from: string;
  /** What it becomes. More than one when it was split. */
  to: string[];
  createdAt: string;
}

export interface NameRulesPage {
  items: NameRule[];
  total: number;
  page: number;
  pageSize: number;
  rememberMerges: boolean;
}

export interface KeptApartPair {
  kind: EntityType;
  idA: NameId;
  idB: NameId;
  nameA: string;
  nameB: string;
  since: string;
}

export interface KeptApartPage {
  items: KeptApartPair[];
  total: number;
  page: number;
  pageSize: number;
}

export interface BlockedGenre {
  name: string;
  /** The books it was taken off when it was blocked. */
  booksChanged: number;
  /** Null for one that was blocked before this was recorded. */
  since: string | null;
}

export interface BlockedGenresPage {
  items: BlockedGenre[];
  total: number;
  page: number;
  pageSize: number;
}

export const isPersonKind = (kind: EntityType): boolean => kind === "author" || kind === "narrator";

/** How badly a name is written, so the best written of a group is the one suggested. Zero is well written. */
export function nameUntidiness(name: string, kind: EntityType): number {
  let score = 0;
  if (/^\p{Ll}/u.test(name) && !/^(de|van|von) /.test(name)) score += 1;
  if (name.length > 3 && /\p{L}/u.test(name) && name === name.toUpperCase() && name !== name.toLowerCase()) score += 1;
  if (/[;:/]| - /.test(name)) score += 1;
  if (isPersonKind(kind)) {
    if (name.includes(",")) score += 1;
    if (/\. \p{Lu}\./u.test(name)) score += 0.5;
  }
  return score;
}

/** Whether a typed name replaces the spelling of the one it joins: "Thriller" does with "thriller", not the other way round. */
export const isWrittenBetter = (name: string, than: string, kind: EntityType): boolean => nameUntidiness(name, kind) < nameUntidiness(than, kind);

/** Sorts the name a merge should keep to the front: the best written one, then the one on most books. */
export function compareForKeeping(a: { name: string; bookCount: number }, b: { name: string; bookCount: number }, kind: EntityType): number {
  return nameUntidiness(a.name, kind) - nameUntidiness(b.name, kind) || b.bookCount - a.bookCount || a.name.localeCompare(b.name);
}
