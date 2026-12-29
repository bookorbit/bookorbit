import { describe, expect, it } from 'vitest'
import { formatStatisticsLens } from '@bookorbit/types'
import { lensBooksEndpoint, lensJumpBucketsEndpoint, lensListing, lensQueryString, parseLensAddress, parseLensLibraryIds } from './lens-address'

describe('parseLensAddress', () => {
  it('reads the lens and the comma-joined libraries a card link carries', () => {
    expect(parseLensAddress({ lens: 'missing:pages', libraryIds: '3,1,7' })).toEqual({
      lens: { kind: 'missing', field: 'pages' },
      libraryIds: [1, 3, 7],
    })
  })

  it('reads a lens whose value was percent-encoded, as the router hands it back decoded once', () => {
    expect(parseLensAddress({ lens: 'publisher:Tor%20%26%20Forge', libraryIds: '2' })).toEqual({
      lens: { kind: 'publisher', name: 'Tor & Forge' },
      libraryIds: [2],
    })
    expect(parseLensAddress({ lens: 'added:2024' })).toEqual({ lens: { kind: 'added', year: 2024 }, libraryIds: [] })
  })

  it('treats no libraries as every library Statistics shows', () => {
    expect(parseLensAddress({ lens: 'read:finished' })?.libraryIds).toEqual([])
    expect(parseLensAddress({ lens: 'read:finished', libraryIds: '' })?.libraryIds).toEqual([])
  })

  it.each([
    ['no lens', {}],
    ['an empty lens', { lens: '' }],
    ['an unknown kind', { lens: 'rating:5' }],
    ['a lens in a form the server refuses', { lens: 'language:EN' }],
    ['a repeated lens', { lens: ['missing:pages', 'missing:isbn'] }],
    ['a lens with no value', { lens: null }],
    ['a library that is not an id', { lens: 'missing:pages', libraryIds: '1,abc' }],
    ['a library id of zero', { lens: 'missing:pages', libraryIds: '0' }],
    ['a negative library id', { lens: 'missing:pages', libraryIds: '-4' }],
  ])('refuses %s', (_label, query) => {
    expect(parseLensAddress(query)).toBeNull()
  })
})

describe('parseLensLibraryIds', () => {
  it('takes repeated values as well as comma-joined ones, sorted and once each', () => {
    expect(parseLensLibraryIds(['4', '2,4', ' 9 '])).toEqual([2, 4, 9])
    expect(parseLensLibraryIds('5,,6')).toEqual([5, 6])
    expect(parseLensLibraryIds(undefined)).toEqual([])
    expect(parseLensLibraryIds(null)).toEqual([])
  })

  it('refuses an id past a database integer', () => {
    expect(parseLensLibraryIds('2147483647')).toEqual([2147483647])
    expect(parseLensLibraryIds('2147483648')).toBeNull()
    expect(parseLensLibraryIds('1.5')).toBeNull()
  })
})

describe('lens endpoints', () => {
  const address = { lens: { kind: 'publisher' as const, name: 'Tor & Forge' }, libraryIds: [1, 3] }

  it('sends the lens once and each library as its own parameter', () => {
    expect(lensQueryString(address)).toBe('lens=publisher%3ATor%2520%2526%2520Forge&libraryIds=1&libraryIds=3')
    expect(new URLSearchParams(lensQueryString(address)).get('lens')).toBe('publisher:Tor%20%26%20Forge')
    expect(lensQueryString({ lens: { kind: 'files', state: 'missing' }, libraryIds: [] })).toBe('lens=files%3Amissing')
  })

  it('points at the statistics list and jump rail routes', () => {
    expect(lensBooksEndpoint(address)).toBe(`/api/v1/statistics/books/query?${lensQueryString(address)}`)
    expect(lensListing(address)).toEqual({ kind: 'statistics', lens: formatStatisticsLens(address.lens), libraryIds: address.libraryIds })
    expect(lensJumpBucketsEndpoint(address)).toBe(`/api/v1/statistics/books/jump-buckets?${lensQueryString(address)}`)
  })
})
