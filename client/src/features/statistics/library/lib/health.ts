import { METADATA_HEALTH_FIELDS, type LibraryStatsMissingCounts, type MetadataHealthField } from '@bookorbit/types'

/** "What is missing" lists the details most often missed first; equal counts keep this order. */
const LIST_ORDER: readonly MetadataHealthField[] = ['pages', 'isbn', 'genres', 'description', 'publisher', 'year', 'language', 'authors', 'cover']

export interface MissingEntry {
  field: MetadataHealthField
  count: number
}

export function missingByCount(missing: LibraryStatsMissingCounts): MissingEntry[] {
  return LIST_ORDER.map((field) => ({ field, count: missing[field] ?? 0 })).sort((a, b) => b.count - a.count)
}

/** The share of books that have each detail, 0 to 100, in the radar's order (`METADATA_HEALTH_FIELDS`). */
export function completeness(missing: LibraryStatsMissingCounts, totalBooks: number): number[] {
  return METADATA_HEALTH_FIELDS.map((field) => (totalBooks > 0 ? Math.round((1 - Math.min(missing[field] ?? 0, totalBooks) / totalBooks) * 100) : 0))
}
