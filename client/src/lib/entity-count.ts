export interface CountableEntity {
  bookCount?: number | null
  /** `bookCount` with linked editions counted once. */
  workCount?: number | null
}

/**
 * An entity's book count as its own page shows it: linked editions fold into one card there, so they
 * count once. Null when it carries no count, so callers render no badge instead of a misleading zero.
 */
export function entityCount(item: CountableEntity): number | null {
  return item.workCount ?? item.bookCount ?? null
}
