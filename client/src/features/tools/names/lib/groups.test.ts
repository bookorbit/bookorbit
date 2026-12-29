import { describe, expect, it } from 'vitest'
import type { LookAlikePair } from '@bookorbit/types'
import { canMergeCount, chunk, clusterPairs, inKeepingOrder, pairsOf } from './groups'

const name = (id: number, text: string, bookCount = 1) => ({ id, name: text, bookCount })
const pair = (a: ReturnType<typeof name>, b: ReturnType<typeof name>) => ({ name: a, other: b }) as unknown as LookAlikePair

describe('inKeepingOrder', () => {
  it('prefers a name written the usual way round over one with more books', () => {
    const names = [name(1, 'King, Stephen', 40), name(2, 'Stephen King', 2)]
    expect(inKeepingOrder(names, 'author').map((entry) => entry.name)).toEqual(['Stephen King', 'King, Stephen'])
  })

  it('goes by books where both are written well', () => {
    expect(inKeepingOrder([name(1, 'Sci-Fi', 2), name(2, 'Science Fiction', 9)], 'genre')[0]!.id).toBe(2)
  })
})

describe('clusterPairs', () => {
  const a = name(1, 'Mystery', 9)
  const b = name(2, 'Mysteries', 5)
  const c = name(3, 'Mystery & Thriller', 3)
  const d = name(4, 'Horror', 8)
  const e = name(5, 'Horrors', 1)

  it('joins pairs that share a name, whatever order they come in', () => {
    const groups = clusterPairs([pair(a, b), pair(d, e), pair(c, b)], 'genre')
    expect(groups.map((group) => group.map((entry) => entry.id))).toEqual([
      [4, 5],
      [1, 2, 3],
    ])
  })

  it('joins two groups once a later pair connects them', () => {
    expect(clusterPairs([pair(a, b), pair(c, d), pair(b, c)], 'genre')).toHaveLength(1)
  })
})

describe('pairsOf', () => {
  it('pairs every name with every other once', () => {
    expect(pairsOf([name(1, 'a'), name(2, 'b'), name(3, 'c')])).toEqual([
      { a: 1, b: 2 },
      { a: 1, b: 3 },
      { a: 2, b: 3 },
    ])
  })
})

it('cuts a list into parts and merges between 2 and 200 names', () => {
  expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]])
  expect([1, 2, 200, 201].map(canMergeCount)).toEqual([false, true, true, false])
})
