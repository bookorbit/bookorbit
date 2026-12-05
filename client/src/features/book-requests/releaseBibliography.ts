import { isValidBookRequestIsbn10, isValidBookRequestIsbn13 } from '@bookorbit/types'
import type { ReleaseCandidateItem } from '@bookorbit/types'

export interface ReleaseBibliographicFact {
  field: 'bookTitle' | 'author' | 'isbn' | 'sourceIdentifier'
  value: string
}

export function releaseBibliography(release: ReleaseCandidateItem): ReleaseBibliographicFact[] {
  const facts: ReleaseBibliographicFact[] = []
  const bookTitle = release.bookTitle?.trim()
  const author = release.author?.trim()
  const identifier = release.sourceIdentifier?.trim()
  if (bookTitle) facts.push({ field: 'bookTitle', value: bookTitle })
  if (author) facts.push({ field: 'author', value: author })
  if (identifier) {
    // Strip only ISBN notation: removing arbitrary letters would turn numeric ASINs into ISBNs.
    const isbn = identifier
      .replace(/^ISBN(?:-1[03])?:?\s*/i, '')
      .replace(/[-\s]/g, '')
      .toUpperCase()
    const isIsbn = isValidBookRequestIsbn10(isbn) || isValidBookRequestIsbn13(isbn)
    facts.push({ field: isIsbn ? 'isbn' : 'sourceIdentifier', value: identifier })
  }
  return facts
}
