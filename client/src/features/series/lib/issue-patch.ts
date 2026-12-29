import type { BookCard, BookIssue } from '@bookorbit/types'

/** What an edit does to the issue shown on a card until the list is read again, matching what the server stores. */
export function patchCardIssue(book: BookCard, change: { year?: number | null; number?: string | null }): { issue?: BookIssue } {
  if (!book.issue) return {}
  const issue = { ...book.issue }
  if (change.year !== undefined) {
    issue.date = change.year === null ? null : `${change.year}-01-01`
    issue.precision = change.year === null ? null : 'year'
    issue.endDate = null
  }
  if (change.number !== undefined && change.number !== issue.number) {
    issue.number = change.number
    issue.numberEnd = null
  }
  return { issue }
}
