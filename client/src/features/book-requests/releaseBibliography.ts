import { isValidBookRequestIsbn10, isValidBookRequestIsbn13 } from '@bookorbit/types'
import type { ReleaseCandidateItem } from '@bookorbit/types'

export interface ReleaseBibliographicFact {
  field: 'bookTitle' | 'isbn' | 'sourceIdentifier'
  value: string
}

export function releaseBibliography(release: ReleaseCandidateItem): ReleaseBibliographicFact[] {
  const facts: ReleaseBibliographicFact[] = []
  const bookTitle = release.bookTitle?.trim()
  const author = release.author?.trim()
  const identifier = release.sourceIdentifier?.trim()
  if (bookTitle && comparableTitle(bookTitle) !== comparableTitle(undecoratedTitle(release, author))) {
    facts.push({ field: 'bookTitle', value: bookTitle })
  }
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

function comparableTitle(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/** Remove only known release labels, retaining subtitles and other bracketed title text. */
function undecoratedTitle(release: ReleaseCandidateItem, author: string | undefined): string {
  const flags = new Set([...(release.formats ?? []), release.language ?? ''].map((value) => value.toLowerCase()))
  let title = (release.title ?? '')
    .replace(/\[([^\]]+)\]/g, (original, contents: string) => {
      return contents.split(/[\s/,]+/).every((flag) => flags.has(flag.toLowerCase())) ? '' : original
    })
    .trim()
  if (author) {
    for (const prefix of [`${author} - `, `${author}: `]) {
      if (title.toLowerCase().startsWith(prefix.toLowerCase())) title = title.slice(prefix.length)
    }
    for (const suffix of [` - ${author}`, ` by ${author}`]) {
      if (title.toLowerCase().endsWith(suffix.toLowerCase())) title = title.slice(0, -suffix.length)
    }
  }
  return title
}
