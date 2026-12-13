import type { BookDetail, BookSeriesMembership } from '@bookorbit/types'

/** The series a book is read as part of: its first membership, matching how the book pages order them. */
export function primarySeriesMembership(book: Pick<BookDetail, 'seriesMemberships'> | null): BookSeriesMembership | null {
  return [...(book?.seriesMemberships ?? [])].sort((a, b) => a.displayOrder - b.displayOrder)[0] ?? null
}
