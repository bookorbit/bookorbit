import type { AnnotationImportBook, AnnotationImportCandidate, AnnotationImportCheck } from '@bookorbit/types'

/**
 * `need`: no book chosen. `check`: the book is a PDF, or most of the highlights are not in its text.
 * `none`: everything is there already. `skip`: the reader left it out. `pending`: a newly chosen book
 * is being looked through.
 */
export type ImportRowStatus = 'need' | 'check' | 'ready' | 'none' | 'skip' | 'pending'

export const IMPORT_FILTERS = ['all', 'need', 'check', 'ready', 'none', 'skip'] as const
export type ImportFilter = (typeof IMPORT_FILTERS)[number]

/** Fewer than this share of a book's new highlights found in its text is worth a look. */
const FOUND_ENOUGH = 0.5

export type ImportChoice = AnnotationImportCandidate | 'skip' | null

export interface ImportReviewRow {
  key: number
  file: AnnotationImportBook
  book: AnnotationImportCandidate | null
  status: ImportRowStatus
  check: AnnotationImportCheck | null
  /** Highlights this import adds or brings back. */
  fresh: number
  /** How many of `fresh` have a place in the text. */
  found: number
}

export interface ImportSummary {
  highlights: number
  books: number
  withoutPlace: number
  withoutMatch: number
}

/** The book a file entry starts with: the one that matched, or none when there was no match or a tie. */
export function initialChoice(file: AnnotationImportBook): ImportChoice {
  return file.match === 'isbn' || file.match === 'title' ? (file.candidates[0] ?? null) : null
}

export function freshCount(check: AnnotationImportCheck, restore: boolean): number {
  return check.added + (restore ? check.deleted : 0)
}

export function foundCount(check: AnnotationImportCheck, restore: boolean): number {
  return check.addedPlaced + (restore ? check.deletedPlaced : 0)
}

export function foundEnough(check: AnnotationImportCheck, restore: boolean): boolean {
  return check.searchable && foundCount(check, restore) >= freshCount(check, restore) * FOUND_ENOUGH
}

export function resolveImportRow(
  key: number,
  file: AnnotationImportBook,
  choice: ImportChoice,
  check: AnnotationImportCheck | null,
  restore: boolean,
): ImportReviewRow {
  const book = choice === 'skip' ? null : choice
  const row = { key, file, book, check: book ? check : null, fresh: 0, found: 0 }
  if (choice === 'skip') return { ...row, status: 'skip' }
  if (!book) return { ...row, status: 'need' }
  if (!check) return { ...row, status: 'pending' }
  const fresh = freshCount(check, restore)
  const found = foundCount(check, restore)
  const status = fresh === 0 ? 'none' : foundEnough(check, restore) ? 'ready' : 'check'
  return { ...row, fresh, found, status }
}

const STATUS_ORDER: Record<ImportRowStatus, number> = { need: 0, pending: 1, check: 1, ready: 2, none: 3, skip: 4 }

/** What needs an answer first, then the most highlights. Worked out once, so answering a row never moves it. */
export function importRowOrder(rows: readonly ImportReviewRow[]): number[] {
  const size = (row: ImportReviewRow) => (row.check ? row.fresh : row.file.rows.length)
  return [...rows].sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || size(b) - size(a) || a.key - b.key).map((row) => row.key)
}

export function summarizeImport(rows: readonly ImportReviewRow[]): ImportSummary {
  const going = rows.filter((row) => row.fresh > 0)
  const highlights = going.reduce((sum, row) => sum + row.fresh, 0)
  return {
    highlights,
    books: going.length,
    withoutPlace: highlights - going.reduce((sum, row) => sum + row.found, 0),
    withoutMatch: rows.filter((row) => row.status === 'need').length,
  }
}

/** One colour per state, wherever the state shows. */
export const IMPORT_STATUS_COLORS: Record<ImportRowStatus, string> = {
  need: 'var(--pill-source-red)',
  check: 'var(--pill-warning)',
  ready: 'var(--pill-success)',
  none: 'var(--pill-info)',
  skip: 'var(--muted-foreground)',
  pending: 'var(--muted-foreground)',
}
