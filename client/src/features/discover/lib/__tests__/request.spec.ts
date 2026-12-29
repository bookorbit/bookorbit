import { describe, expect, it } from 'vitest'
import type { DiscoverReason, DiscoverSuggestion } from '@bookorbit/types'
import { suggestedLibraryId, suggestedMedium } from '../request'

const reason = (bookId: number, libraryId?: number): DiscoverReason => ({
  kind: 'library',
  bookId,
  title: 'Book',
  ...(libraryId ? { libraryId } : {}),
})
const book = (reasons: DiscoverReason[], source: 'audible' | 'goodreads' = 'audible') =>
  ({ reasons, links: [{ source, id: '1', url: 'https://example.com' }] }) as unknown as DiscoverSuggestion

describe('suggestedLibraryId', () => {
  it('names the library only when every reason is in it', () => {
    expect(suggestedLibraryId(book([reason(1, 5), reason(2, 5)]))).toBe(5)
    expect(suggestedLibraryId(book([reason(1, 5), reason(2, 6)]))).toBeNull()
    expect(suggestedLibraryId(book([reason(1, 5), reason(2)]))).toBeNull()
  })

  it('knows nothing from an older server or without reasons', () => {
    expect(suggestedLibraryId(book([reason(1)]))).toBeNull()
    expect(suggestedLibraryId(book([]))).toBeNull()
  })
})

describe('suggestedMedium', () => {
  it('asks Audible books as audiobooks and Goodreads ones as e-books', () => {
    expect(suggestedMedium(book([], 'audible'))).toBe('audiobook')
    expect(suggestedMedium(book([], 'goodreads'))).toBe('ebook')
  })
})
