import { describe, expect, it } from 'vitest'
import type { TimeToReadBook } from '@bookorbit/types'

import { sittingRows } from './sitting'

const MINUTE = 60

function book(bookId: number, minutesLeft: number, progress = 0): TimeToReadBook {
  return {
    bookId,
    title: `Book ${bookId}`,
    authors: [],
    hasCover: false,
    fileId: bookId,
    fileFormat: 'epub',
    progress,
    secondsLeft: minutesLeft * MINUTE,
  }
}

const ids = (rows: ReturnType<typeof sittingRows>) => rows.map((row) => row.book.bookId)

describe('sittingRows', () => {
  it('finishes two books at most and fills up with the one being read', () => {
    const books = [book(1, 180, 40), book(2, 20), book(3, 28), book(4, 10), book(5, 45, 60)]

    const rows = sittingRows(books, 30 * MINUTE)

    expect(ids(rows)).toEqual([3, 2, 1])
    expect(rows.map((row) => row.finishes)).toEqual([true, true, false])
  })

  it('finishes three when there is nothing else to show', () => {
    expect(ids(sittingRows([book(1, 20), book(2, 28), book(3, 10), book(4, 25)], 30 * MINUTE))).toEqual([2, 4, 1])
  })

  it('finishes an open book before a longer unread one', () => {
    expect(ids(sittingRows([book(1, 28), book(2, 12, 90)], 30 * MINUTE))).toEqual([2, 1])
  })

  it('says how far a sitting moves a book and how much is left after it', () => {
    const [row] = sittingRows([book(1, 120, 40)], 30 * MINUTE)

    expect(row).toMatchObject({ gain: 15, finishes: false, seconds: 90 * MINUTE })
  })

  it('brings a finished book to its end', () => {
    expect(sittingRows([book(1, 10, 90)], 15 * MINUTE)[0]).toMatchObject({ gain: 10, finishes: true, seconds: 10 * MINUTE })
  })

  it('puts the books a sitting moves furthest after the one being read', () => {
    expect(ids(sittingRows([book(1, 600, 10), book(2, 300, 10), book(3, 90, 10)], 30 * MINUTE))).toEqual([1, 3, 2])
  })

  it('has nothing to say about an empty shelf', () => {
    expect(sittingRows([], 30 * MINUTE)).toEqual([])
  })
})
