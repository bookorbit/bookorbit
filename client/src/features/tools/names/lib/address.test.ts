import { describe, expect, it } from 'vitest'
import { DEFAULT_PAGE_SIZE, formatNamesAddress, parseNamesAddress, sectionAddress } from './address'

describe('parseNamesAddress', () => {
  it('starts with all authors by name', () => {
    expect(parseNamesAddress({})).toEqual({
      section: 'author',
      filter: 'all',
      search: '',
      page: 1,
      pageSize: DEFAULT_PAGE_SIZE,
      sort: 'name',
      order: 'asc',
      openId: null,
    })
  })

  it('reads the kind and search the old page and the genre pages link with', () => {
    expect(parseNamesAddress({ type: 'genre', q: 'Fiction' })).toMatchObject({
      section: 'genre',
      search: 'Fiction',
      sort: 'bookCount',
      order: 'desc',
    })
  })

  it('ignores what it does not know', () => {
    const address = parseNamesAddress({ type: 'planet', filter: 'odd', page: '-3', size: '7', sort: 'colour', open: 'x' })
    expect(address).toEqual(parseNamesAddress({}))
  })

  it('sorts by sort name only where there is one', () => {
    expect(parseNamesAddress({ type: 'author', sort: 'sortName', order: 'desc' })).toMatchObject({ sort: 'sortName', order: 'desc' })
    expect(parseNamesAddress({ type: 'genre', sort: 'sortName', order: 'asc' })).toMatchObject({ sort: 'bookCount', order: 'desc' })
  })

  it('opens stored names by number and publishers by name', () => {
    expect(parseNamesAddress({ type: 'tag', open: '12' }).openId).toBe(12)
    expect(parseNamesAddress({ type: 'tag', open: '12a' }).openId).toBeNull()
    expect(parseNamesAddress({ type: 'publisher', open: '12' }).openId).toBe('12')
    expect(parseNamesAddress({ type: 'merges', open: '12' }).openId).toBeNull()
  })

  it('has no filters for what is remembered', () => {
    expect(parseNamesAddress({ type: 'merges', filter: 'same' })).toMatchObject({ section: 'merges', filter: 'all' })
  })
})

describe('formatNamesAddress', () => {
  it('leaves out what is as it would be anyway', () => {
    expect(formatNamesAddress(parseNamesAddress({ type: 'genre' }))).toEqual({ type: 'genre' })
  })

  it.each<Record<string, string>>([
    { type: 'genre', filter: 'empty', q: 'fan', page: '3', size: '100', open: '5' },
    { type: 'author', sort: 'bookCount', order: 'desc' },
    { type: 'publisher', open: 'Tor & Co' },
    { type: 'blocked-genres', q: 'e' },
  ])('spells %o so that it reads back the same', (query) => {
    expect(formatNamesAddress(parseNamesAddress(query))).toEqual(query)
  })
})

describe('sectionAddress', () => {
  const current = parseNamesAddress({ type: 'genre', q: 'fan', page: '3', size: '100', open: '5', sort: 'name', order: 'desc' })

  it('keeps the search for another filter of the same kind, on its first page', () => {
    expect(sectionAddress(current, 'genre', 'same')).toEqual({
      section: 'genre',
      filter: 'same',
      search: 'fan',
      page: 1,
      pageSize: 100,
      sort: 'bookCount',
      order: 'desc',
      openId: null,
    })
  })

  it('drops the search for another kind', () => {
    expect(sectionAddress(current, 'tag')).toMatchObject({ section: 'tag', filter: 'all', search: '' })
  })
})
