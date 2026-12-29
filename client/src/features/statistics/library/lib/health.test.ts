import { describe, expect, it } from 'vitest'
import type { LibraryStatsMissingCounts } from '@bookorbit/types'
import { completeness, missingByCount } from './health'

const missing: LibraryStatsMissingCounts = {
  cover: 0,
  authors: 2,
  description: 29,
  genres: 126,
  publisher: 28,
  year: 27,
  language: 11,
  isbn: 145,
  pages: 209,
}

describe('missingByCount', () => {
  it('lists the most missed detail first', () => {
    expect(missingByCount(missing).map((entry) => entry.field)).toEqual([
      'pages',
      'isbn',
      'genres',
      'description',
      'publisher',
      'year',
      'language',
      'authors',
      'cover',
    ])
  })

  it('keeps a fixed order between equal counts', () => {
    const none = Object.fromEntries(Object.keys(missing).map((field) => [field, 0])) as LibraryStatsMissingCounts
    expect(missingByCount(none).map((entry) => entry.field)).toEqual([
      'pages',
      'isbn',
      'genres',
      'description',
      'publisher',
      'year',
      'language',
      'authors',
      'cover',
    ])
  })
})

describe('completeness', () => {
  it('gives the share of books that have each detail, in the radar order', () => {
    expect(completeness(missing, 512)).toEqual([100, 100, 94, 75, 95, 95, 98, 72, 59])
  })

  it('reads zero for an empty library rather than dividing by zero', () => {
    expect(completeness(missing, 0)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0])
  })
})
