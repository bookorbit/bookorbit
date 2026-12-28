import { describe, expect, it } from 'vitest'
import type { NameRow } from '@bookorbit/types'
import { canSplit, keptNames, suggestPieces, toPiece } from './pieces'

const row = (name: string, pieces?: string[]): NameRow => ({ id: 1, name, bookCount: 1, states: ['several'], pieces })
const suggested = (kind: 'genre' | 'tag' | 'author', pieces: string[]) => keptNames(suggestPieces(row(pieces.join(' / '), pieces), kind))

describe('suggestPieces', () => {
  it('leaves "General" out of genres and tags, however it is written', () => {
    expect(suggested('genre', ['Fiction', 'Horror', 'General'])).toEqual(['Fiction', 'Horror'])
    expect(suggested('tag', ['GENERAL', 'Fiction'])).toEqual(['Fiction'])
  })

  it('keeps it where there is nothing else, and in the names of people', () => {
    expect(suggested('genre', ['General', 'general'])).toEqual(['General'])
    expect(suggested('author', ['General', 'Someone'])).toEqual(['General', 'Someone'])
  })
})

describe('keptNames', () => {
  it('takes every name once, without what is empty or left out', () => {
    expect(keptNames([toPiece(' Crime '), toPiece('crime'), toPiece(''), toPiece('Horror', true)])).toEqual(['Crime'])
  })
})

describe('canSplit', () => {
  const long = row('Fiction / Crime', ['Fiction', 'Crime'])

  it('needs two names, or one where the others were left out', () => {
    expect(canSplit(long, [toPiece('Fiction'), toPiece('Crime')])).toBe(true)
    expect(canSplit(long, [toPiece('Fiction'), toPiece('fiction')])).toBe(false)
    expect(canSplit(long, [toPiece('Fiction'), toPiece('Crime', true)])).toBe(true)
    expect(canSplit(long, [toPiece('Crime', true)])).toBe(false)
  })

  it('takes a name that only repeats itself, also with the repeat put back', () => {
    const twice = row('Fiction; fiction', ['Fiction', 'fiction'])
    const pieces = suggestPieces(twice, 'genre')
    expect(pieces.map((piece) => piece.out)).toEqual([false, true])
    expect(canSplit(twice, pieces)).toBe(true)
    expect(
      canSplit(
        twice,
        pieces.map((piece) => ({ ...piece, out: false })),
      ),
    ).toBe(true)
  })

  it('never keeps the long name itself', () => {
    expect(canSplit(long, [toPiece('fiction / crime'), toPiece('Crime')])).toBe(false)
  })
})
