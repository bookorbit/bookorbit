import type { BookRequestMediaKind, DiscoverSuggestion } from '@bookorbit/types'

/** The library behind a suggestion, when every book that led to it is in the same one. */
export function suggestedLibraryId(item: DiscoverSuggestion): number | null {
  const [first, ...rest] = item.reasons
  const libraryId = first?.libraryId
  return libraryId !== undefined && rest.every((reason) => reason.libraryId === libraryId) ? libraryId : null
}

/** The medium of the site a book was first found on: Audible sells audiobooks, Goodreads lists books. */
export function suggestedMedium(item: DiscoverSuggestion): BookRequestMediaKind {
  return item.links[0]?.source === 'audible' ? 'audiobook' : 'ebook'
}
