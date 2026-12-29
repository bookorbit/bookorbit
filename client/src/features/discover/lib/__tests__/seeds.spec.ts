import { describe, expect, it } from 'vitest'
import { DISCOVERY_MAX_PICKED } from '@bookorbit/types'
import { parseSeedChoice, seedPath, seedQuery, type DiscoverySeedChoice } from '../seeds'

describe('Discover seed choices', () => {
  it('round-trips every choice through the address and names its API path', () => {
    const choices: Array<[DiscoverySeedChoice, string]> = [
      [{ kind: 'library' }, 'library'],
      [{ kind: 'collection', id: 3 }, 'collections/3'],
      [{ kind: 'scope', id: 9 }, 'scopes/9'],
      [{ kind: 'books', ids: [4, 2] }, 'picked/4,2'],
      [
        { kind: 'like', source: 'goodreads', id: '42', title: 'Dune & Co', author: 'Frank Herbert' },
        'like/goodreads/42?title=Dune+%26+Co&author=Frank+Herbert',
      ],
    ]
    for (const [choice, path] of choices) {
      expect(parseSeedChoice(seedQuery(choice) as Record<string, string>)).toEqual(choice)
      expect(seedPath(choice)).toBe(path)
    }
  })

  it('falls back to your reading for anything it cannot trust', () => {
    for (const from of ['collection:0', 'scope:x', 'books:', 'books:-1,abc', 'like:amazon:1', 'nonsense', '']) {
      expect(parseSeedChoice({ from, title: 'T' })).toEqual({ kind: 'library' })
    }
    expect(parseSeedChoice({ from: 'like:audible:B000000001' })).toEqual({ kind: 'library' })
  })

  it('drops repeated books and keeps no more than the server takes', () => {
    const ids = Array.from({ length: DISCOVERY_MAX_PICKED + 5 }, (_, index) => index + 1)
    expect(parseSeedChoice({ from: `books:1,1,${ids.join(',')}` })).toEqual({ kind: 'books', ids: ids.slice(0, DISCOVERY_MAX_PICKED) })
  })
})
