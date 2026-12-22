import { describe, expect, it } from 'vitest'
import type { BookCard, BookReadingSession, ReadingTimelineBook } from '@bookorbit/types'
import { isListeningSession, sessionBookFromCard, sessionBookFromTimeline } from '../session-book'

const shared = { id: 10, title: 'Dune', authors: ['Frank Herbert'], hasCover: true, coverVersion: 'v2', pageCount: 412 }

const file = (id: number, format: string, extra: Record<string, unknown> = {}) => ({ id, format, role: 'content', sizeBytes: 1, ...extra })

const card = (files: unknown[]) => ({ ...shared, readStatus: null, files }) as unknown as BookCard

describe('sessionBookFromTimeline', () => {
  it('keeps what the dialogs show, and says the formats are unknown', () => {
    const book: ReadingTimelineBook = { ...shared, libraryId: 1, libraryName: 'Novels' }
    expect(sessionBookFromTimeline(book)).toEqual({ ...shared, formats: null })
  })
})

describe('sessionBookFromCard', () => {
  it('keeps what the dialogs show, with each format of its files once', () => {
    const files = [file(1, 'epub', { role: 'primary' }), file(2, 'epub', { mediaOverlay: true }), file(3, 'm4b'), file(4, 'm4b'), file(5, 'pdf')]
    expect(sessionBookFromCard(card(files))).toEqual({ ...shared, formats: expect.any(Array) })
    expect([...sessionBookFromCard(card(files)).formats!].sort()).toEqual(['epub', 'm4b', 'pdf'])
  })

  it('has no formats for a book without files', () => {
    expect(sessionBookFromCard(card([])).formats).toEqual([])
  })
})

describe('isListeningSession', () => {
  const session = (overrides: Partial<BookReadingSession>) => overrides as BookReadingSession

  it.each([
    ['listen', 'm4b', true],
    ['tts', 'epub', true],
    ['read', 'epub', false],
    // The type decides: a book can be read along with its audio file open.
    ['read', 'm4b', false],
  ] as const)('goes by how a %s session was spent, not by its %s file', (sessionType, format, expected) => {
    expect(isListeningSession(session({ sessionType, format }))).toBe(expected)
  })

  it.each([
    ['m4b', true],
    ['mp3', true],
    ['epub', false],
    [null, false],
  ])('goes by the format (%s) on a server that does not send the type', (format, expected) => {
    expect(isListeningSession(session({ format }))).toBe(expected)
  })
})
