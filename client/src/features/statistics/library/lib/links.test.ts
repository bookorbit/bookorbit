import { describe, expect, it } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { parseStatisticsLens } from '@bookorbit/types'
import { authorLink, bookLink, genreLink, lensLink, libraryLensLink, libraryLink, seriesGapsLink, STATISTICS_BOOKS_ROUTE_NAME } from './links'

const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    { path: '/statistics/books', name: STATISTICS_BOOKS_ROUTE_NAME, component: { template: '<div />' } },
    { path: '/genres/:id', name: 'genre-detail', component: { template: '<div />' } },
    { path: '/authors/:id', name: 'author-detail', component: { template: '<div />' } },
    { path: '/series', name: 'series', component: { template: '<div />' } },
    { path: '/books/:bookId', name: 'book-detail', component: { template: '<div />' } },
    { path: '/library/:id', name: 'library', component: { template: '<div />' } },
  ],
})

describe('lensLink', () => {
  it('opens the books page with the lens and the libraries the card counted', () => {
    const to = lensLink({ kind: 'missing', field: 'isbn' }, [3, 1, 7])
    expect(to).toEqual({ name: 'statistics-books', query: { lens: 'missing:isbn', libraryIds: '3,1,7' } })
    expect(router.resolve(to).fullPath).toBe('/statistics/books?lens=missing:isbn&libraryIds=3,1,7')
  })

  it('carries a lens that reads back to the same group of books after the address is decoded', () => {
    const lens = { kind: 'publisher' as const, name: 'Tor & Forge / 100%' }
    const resolved = router.resolve(lensLink(lens, [2]))
    expect(parseStatisticsLens(resolved.query.lens)).toEqual(lens)
    expect(resolved.query.libraryIds).toBe('2')
  })

  it('writes open ranges and none values in the one form the server accepts', () => {
    expect(lensLink({ kind: 'pages', range: { low: 1000, high: null } }, [1])).toMatchObject({ query: { lens: 'pages:1000-' } })
    expect(lensLink({ kind: 'language', key: null }, [1])).toMatchObject({ query: { lens: 'language:none' } })
    expect(lensLink({ kind: 'added', month: '2026-08' }, [1])).toMatchObject({ query: { lens: 'added:2026-08' } })
    expect(lensLink({ kind: 'added', year: 2026 }, [1])).toMatchObject({ query: { lens: 'added:2026' } })
  })

  it('narrows a lens to one library', () => {
    expect(libraryLensLink({ kind: 'read', group: 'finished' }, 9)).toEqual({
      name: 'statistics-books',
      query: { lens: 'read:finished', libraryIds: '9' },
    })
  })
})

describe('page links', () => {
  it('carries a single library to pages that take one, and none for several', () => {
    expect(router.resolve(genreLink(11, [4])).fullPath).toBe('/genres/11?libraryId=4')
    expect(router.resolve(genreLink(11, [4, 5])).fullPath).toBe('/genres/11')
    expect(router.resolve(authorLink(2, [])).fullPath).toBe('/authors/2')
  })

  it('opens the Series page on the series with gaps', () => {
    expect(router.resolve(seriesGapsLink([4])).fullPath).toBe('/series?libraryId=4&completionStatus=has_gaps')
  })

  it('opens a book', () => {
    expect(router.resolve(bookLink(42)).fullPath).toBe('/books/42')
  })

  it('opens a library', () => {
    expect(router.resolve(libraryLink(7)).fullPath).toBe('/library/7')
  })
})
