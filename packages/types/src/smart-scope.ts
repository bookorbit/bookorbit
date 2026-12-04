import type { CoverAspectRatio } from "./library";
import type { GroupRule, SortSpec } from "./query";

export type SmartScopeFilter = GroupRule | null;

export interface SmartScope {
  id: number;
  userId: number;
  name: string;
  icon: string | null;
  filter: SmartScopeFilter;
  defaultSort: SortSpec[];
  isPublic: boolean;
  /** The grid's tile shape, set by the owner. Square also draws each book that has an audiobook as that audiobook. */
  coverAspectRatio: CoverAspectRatio;
  /** The owner's own preference. Only the owner's devices follow it. */
  syncToKobo: boolean;
  /** Whether this scope reaches the requesting user's Kobo: the owner's flag for the owner, an explicit opt-in for everyone else. */
  koboSyncEnabled: boolean;
  isOwner: boolean;
  displayOrder: number;
  /** Matching books. Null when the filter failed to validate. */
  bookCount?: number | null;
  /** `bookCount` with linked editions counted once. */
  workCount?: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateSmartScopePayload {
  name: string;
  icon: string;
  filter?: SmartScopeFilter;
  defaultSort: SortSpec[];
  isPublic?: boolean;
  syncToKobo?: boolean;
  coverAspectRatio?: CoverAspectRatio;
}
