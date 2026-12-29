import { describe, expect, it } from 'vitest'
import type { ReadingDaySession } from '@bookorbit/types'
import { groupDaySessions } from './sittings'

let nextId = 1

function session(bookId: number, start: string, end: string, extra: Partial<ReadingDaySession> = {}): ReadingDaySession {
  const startedAt = `2026-03-04T${start}:00Z`
  const endedAt = `2026-03-04T${end}:00Z`
  return {
    id: nextId++,
    bookId,
    bookTitle: `Book ${bookId}`,
    hasCover: false,
    coverVersion: null,
    format: 'epub',
    medium: 'reading',
    device: 'kobo',
    startedAt,
    endedAt,
    secondsOnDay: (Date.parse(endedAt) - Date.parse(startedAt)) / 1000,
    progressDelta: 1,
    ...extra,
  }
}

describe('groupDaySessions', () => {
  it('keeps books in the order they were first opened and merges sessions up to ten minutes apart', () => {
    const books = groupDaySessions([
      session(1, '10:00', '10:20'),
      session(2, '10:22', '10:30', { device: 'web', format: 'pdf' }),
      session(1, '10:30', '10:40', { device: 'koreader' }),
      session(1, '11:30', '11:45', { medium: 'listening', format: 'm4b', progressDelta: null }),
    ])

    expect(books.map((b) => b.bookId)).toEqual([1, 2])
    const [first] = books
    expect(first!.sessions).toBe(3)
    expect(first!.seconds).toBe(45 * 60)
    expect(first!.progress).toBe(2)
    expect(first!.sittings).toHaveLength(2)
    expect(first!.sittings[0]).toMatchObject({ sessions: 2, seconds: 30 * 60, devices: ['kobo', 'koreader'], formats: ['EPUB'], listened: false })
    expect(first!.sittings[1]).toMatchObject({ sessions: 1, formats: ['M4B'], listened: true })
  })

  it('splits a session that ran past midnight from a morning session of the same book', () => {
    const books = groupDaySessions([
      session(1, '23:50', '00:20', { startedAt: '2026-03-03T23:50:00Z', endedAt: '2026-03-04T00:20:00Z', secondsOnDay: 20 * 60 }),
      session(1, '08:00', '08:30'),
    ])
    expect(books[0]!.sittings).toHaveLength(2)
  })

  it('merges overlapping sessions from two devices into one sitting', () => {
    const books = groupDaySessions([session(1, '09:00', '09:40'), session(1, '09:10', '09:20', { device: 'ios' })])
    expect(books[0]!.sittings).toHaveLength(1)
    expect(books[0]!.sittings[0]!.devices).toEqual(['kobo', 'ios'])
  })
})
