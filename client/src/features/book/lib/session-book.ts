import { formatOfKey, isAudioFormat, type BookCard, type BookReadingSession, type ReadingTimelineBook } from '@bookorbit/types'
import { bookFormatEntries } from './book-formats'

/** What the session dialogs show of a book, wherever it came from. */
export interface SessionBook {
  id: number
  title: string | null
  authors: string[]
  hasCover: boolean
  coverVersion: string | null
  pageCount: number | null
  /** Formats of its files; null when the page does not know them. */
  formats: string[] | null
}

export function sessionBookFromTimeline(book: ReadingTimelineBook): SessionBook {
  const { id, title, authors, hasCover, coverVersion, pageCount } = book
  return { id, title, authors, hasCover, coverVersion, pageCount, formats: null }
}

export function sessionBookFromCard(book: BookCard): SessionBook {
  const { id, title, authors, hasCover, coverVersion, pageCount } = book
  return {
    id,
    title,
    authors,
    hasCover,
    coverVersion,
    pageCount,
    formats: [...new Set(bookFormatEntries(book.files).map((entry) => formatOfKey(entry.key)))],
  }
}

/** Text to speech counts as listening, like on the Timeline. Servers before the session type leave the format to tell. */
export function isListeningSession(session: BookReadingSession): boolean {
  return session.sessionType ? session.sessionType !== 'read' : isAudioFormat(session.format ?? '')
}
