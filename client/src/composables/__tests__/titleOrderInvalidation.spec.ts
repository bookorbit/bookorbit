import { effectScope, nextTick, ref, type EffectScope } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthorBooksPage, BookCard, BooksPage, JumpBucket, SeriesBooksPage, SeriesPage } from '@bookorbit/types'

const { apiMock, preferenceMock, fetchSeriesMock, fetchSeriesBooksMock, fetchAuthorBooksMock } = vi.hoisted(() => ({
  apiMock: vi.fn<(url: string, init?: RequestInit) => Promise<unknown>>(),
  preferenceMock: vi.fn<(url: string, init?: RequestInit) => Promise<{ ok: boolean }>>(),
  fetchSeriesMock: vi.fn<(params: { page: number }) => Promise<SeriesPage>>(),
  fetchSeriesBooksMock: vi.fn<(seriesId: number, params: { page: number }) => Promise<SeriesBooksPage>>(),
  fetchAuthorBooksMock: vi.fn<(authorId: number, params: { page: number; sort?: string }) => Promise<AuthorBooksPage>>(),
}))

vi.mock('@/lib/api', () => ({
  api: (url: string, init?: RequestInit) => (url === '/api/v1/user-preferences/title-order' ? preferenceMock(url, init) : apiMock(url, init)),
}))
vi.mock('@/features/series/api/series', () => ({ fetchSeries: fetchSeriesMock, fetchSeriesBooks: fetchSeriesBooksMock }))
vi.mock('@/features/author/api/author', () => ({ fetchAuthorBooks: fetchAuthorBooksMock }))

import { useAuthorBooks } from '@/features/author/composables/useAuthorBooks'
import { useBookWindow, type BookWindowQuery } from '@/features/book/composables/useBookWindow'
import { useJumpBuckets } from '@/features/book/composables/useJumpBuckets'
import { useSeriesDetail } from '@/features/series/composables/useSeriesDetail'
import { useSeriesList } from '@/features/series/composables/useSeriesList'
import { titleOrderEpoch, useTitleOrderPreference } from '../useTitleOrderPreference'

const LIST = '/api/v1/books/query'
const BUCKETS = '/api/v1/books/jump-buckets'

const BUCKET_LIST: JumpBucket[] = [
  { key: 'A', label: 'A', index: 0 },
  { key: 'H', label: 'H', index: 40 },
]

function book(id: number): BookCard {
  return { id, title: `Book ${id}`, authors: [] } as unknown as BookCard
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function pageOf(response: { items: BookCard[]; total: number }): { ok: true; json: () => Promise<BooksPage> } {
  return { ok: true, json: () => Promise.resolve({ ...response, page: 0, size: 100 } as BooksPage) }
}

async function flush() {
  for (let i = 0; i < 4; i++) await Promise.resolve()
  await nextTick()
}

/** The reader saves another Title order: the same call the settings control makes. */
async function changeTitleOrder() {
  preferenceMock.mockResolvedValueOnce({ ok: true })
  const { mode, setMode } = useTitleOrderPreference()
  expect(await setMode(mode.value === 'library' ? 'original' : 'library')).toBe(true)
  await flush()
}

function callsTo(url: string) {
  return apiMock.mock.calls.filter(([target]) => target === url)
}

describe('listings after the reader saves another Title order', () => {
  let scope: EffectScope

  beforeEach(() => {
    apiMock.mockReset()
    preferenceMock.mockReset()
    fetchSeriesMock.mockReset()
    fetchSeriesBooksMock.mockReset()
    fetchAuthorBooksMock.mockReset()
    scope = effectScope()
  })

  afterEach(() => {
    scope.stop()
  })

  it('moves the shared epoch once per saved change and never for a refused one', async () => {
    const before = titleOrderEpoch.value
    await changeTitleOrder()
    expect(titleOrderEpoch.value).toBe(before + 1)

    preferenceMock.mockResolvedValueOnce({ ok: false })
    const { mode, setMode } = useTitleOrderPreference()
    await setMode(mode.value === 'library' ? 'original' : 'library')
    expect(titleOrderEpoch.value).toBe(before + 1)
  })

  describe('book windows', () => {
    function openWindow() {
      const endpoint = ref<string | null>(LIST)
      const query = ref<BookWindowQuery>({ sort: [{ field: 'title', dir: 'asc' }] })
      return scope.run(() => useBookWindow({ endpoint, query }))!
    }

    it('reads page 0 again from a clean state, without keeping the old rows on screen', async () => {
      apiMock.mockResolvedValueOnce(pageOf({ items: [book(1), book(2)], total: 2 }))
      const window = openWindow()
      await flush()
      expect(window.loadedCards.value.map((card) => card.id)).toEqual([1, 2])

      const reread = deferred<ReturnType<typeof pageOf>>()
      apiMock.mockReturnValueOnce(reread.promise)
      await changeTitleOrder()

      const requested = callsTo(LIST).map(([, init]) => (JSON.parse(String(init?.body)) as { pagination: { page: number } }).pagination.page)
      expect(requested).toEqual([0, 0])
      expect(window.slots.value).toEqual([])
      expect(window.total.value).toBe(0)
      expect(window.initialized.value).toBe(false)

      reread.resolve(pageOf({ items: [book(2), book(1)], total: 2 }))
      await flush()
      expect(window.loadedCards.value.map((card) => card.id)).toEqual([2, 1])
      expect(window.initialized.value).toBe(true)
    })

    it('does not discard the rows for a query change that is not a new Title order', async () => {
      apiMock.mockResolvedValue(pageOf({ items: [book(1)], total: 1 }))
      const endpoint = ref<string | null>(LIST)
      const query = ref<BookWindowQuery>({ sort: [{ field: 'title', dir: 'asc' }] })
      const window = scope.run(() => useBookWindow({ endpoint, query }))!
      await flush()

      const next = deferred<ReturnType<typeof pageOf>>()
      apiMock.mockReturnValueOnce(next.promise)
      query.value = { sort: [{ field: 'title', dir: 'desc' }] }
      await nextTick()

      expect(window.loadedCards.value.map((card) => card.id)).toEqual([1])
    })
  })

  describe('jump rails', () => {
    function openRail() {
      const endpoint = ref<string | null>(BUCKETS)
      const query = ref<BookWindowQuery>({ sort: [{ field: 'title', dir: 'asc' }] })
      return scope.run(() => useJumpBuckets({ endpoint, query, enabled: ref(true), firstVisibleIndex: ref(0), maxBuckets: ref(24) }))!
    }

    it('asks for the letters of the new order instead of reusing the cached ones', async () => {
      apiMock.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ buckets: BUCKET_LIST, total: 80, kind: 'letter', granularity: null }) })
      const rail = openRail()
      await flush()
      expect(rail.buckets.value).toEqual(BUCKET_LIST)

      const reordered: JumpBucket[] = [{ key: 'H', label: 'H', index: 0 }]
      apiMock.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ buckets: reordered, total: 80, kind: 'letter', granularity: null }) })
      await changeTitleOrder()

      expect(callsTo(BUCKETS)).toHaveLength(2)
      expect(rail.buckets.value).toEqual(reordered)
    })

    it('keeps reusing the cache when nothing about the order changed', async () => {
      apiMock.mockResolvedValue({ ok: true, json: () => Promise.resolve({ buckets: BUCKET_LIST, total: 80, kind: 'letter', granularity: null }) })
      const query = ref<BookWindowQuery>({ sort: [{ field: 'title', dir: 'asc' }] })
      const endpoint = ref<string | null>(BUCKETS)
      scope.run(() => useJumpBuckets({ endpoint, query, enabled: ref(true), firstVisibleIndex: ref(0), maxBuckets: ref(24) }))
      await flush()
      query.value = { sort: [{ field: 'title', dir: 'desc' }] }
      await flush()
      query.value = { sort: [{ field: 'title', dir: 'asc' }] }
      await flush()

      expect(callsTo(BUCKETS)).toHaveLength(2)
    })
  })

  describe('series', () => {
    const emptyFacets = { all: 0, notStarted: 0, inProgress: 0, complete: 0, hasGaps: 0 }

    function seriesPage(names: string[]): SeriesPage {
      return {
        items: names.map((name, index) => ({ id: index + 1, name }) as SeriesPage['items'][number]),
        total: names.length,
        page: 0,
        size: 50,
        facets: emptyFacets,
      }
    }

    it('reloads the series list from page 0', async () => {
      fetchSeriesMock.mockResolvedValueOnce(seriesPage(['The Expanse', 'Dune']))
      const list = scope.run(() => useSeriesList())!
      await list.load(true)
      expect(list.items.value.map((item) => item.name)).toEqual(['The Expanse', 'Dune'])

      fetchSeriesMock.mockResolvedValueOnce(seriesPage(['Dune', 'The Expanse']))
      await changeTitleOrder()

      expect(fetchSeriesMock).toHaveBeenCalledTimes(2)
      expect(fetchSeriesMock.mock.calls[1]![0].page).toBe(0)
      expect(list.items.value.map((item) => item.name)).toEqual(['Dune', 'The Expanse'])
    })

    function seriesBooksPage(ids: number[]): SeriesBooksPage {
      return {
        items: ids.map(book),
        total: ids.length,
        page: 0,
        size: 50,
        seriesInfo: { id: 7, name: 'Saga', bookCount: ids.length, readCount: 0, authors: [], possibleGaps: [], expectedBookCount: null },
      } as SeriesBooksPage
    }

    it('reloads the books of an open series from page 0 and keeps the header while they load', async () => {
      fetchSeriesBooksMock.mockResolvedValueOnce(seriesBooksPage([1, 2]))
      const detail = scope.run(() => useSeriesDetail(ref(7)))!
      await detail.load(true)

      const reread = deferred<SeriesBooksPage>()
      fetchSeriesBooksMock.mockReturnValueOnce(reread.promise)
      await changeTitleOrder()

      expect(fetchSeriesBooksMock).toHaveBeenCalledTimes(2)
      expect(fetchSeriesBooksMock.mock.calls[1]![0]).toBe(7)
      expect(fetchSeriesBooksMock.mock.calls[1]![1].page).toBe(0)
      expect(detail.seriesInfo.value?.name).toBe('Saga')

      reread.resolve(seriesBooksPage([2, 1]))
      await flush()
      expect(detail.items.value.map((item) => item.id)).toEqual([2, 1])
    })

    it('leaves a series that has not loaded yet to its own first load', async () => {
      scope.run(() => useSeriesDetail(ref(7)))
      await changeTitleOrder()

      expect(fetchSeriesBooksMock).not.toHaveBeenCalled()
    })
  })

  describe('author books', () => {
    function authorBooksPage(ids: number[]): AuthorBooksPage {
      return { items: ids.map(book), total: ids.length, bookTotal: ids.length, workTotal: ids.length, page: 0, size: 50 }
    }

    it('reloads an author page sorted by title from page 0', async () => {
      fetchAuthorBooksMock.mockResolvedValueOnce(authorBooksPage([1, 2]))
      const authorBooks = scope.run(() => useAuthorBooks(ref(9)))!
      authorBooks.sort.value = 'title'
      await authorBooks.load(true)

      fetchAuthorBooksMock.mockResolvedValueOnce(authorBooksPage([2, 1]))
      await changeTitleOrder()

      expect(fetchAuthorBooksMock).toHaveBeenCalledTimes(2)
      expect(fetchAuthorBooksMock.mock.calls[1]![0]).toBe(9)
      expect(fetchAuthorBooksMock.mock.calls[1]![1].page).toBe(0)
      expect(authorBooks.items.value.map((item) => item.id)).toEqual([2, 1])
    })

    it('leaves an author page sorted by addedAt alone', async () => {
      fetchAuthorBooksMock.mockResolvedValueOnce(authorBooksPage([1, 2]))
      const authorBooks = scope.run(() => useAuthorBooks(ref(9)))!
      await authorBooks.load(true)

      await changeTitleOrder()

      expect(fetchAuthorBooksMock).toHaveBeenCalledTimes(1)
    })

    it('leaves an author page that has not loaded yet to its own first load', async () => {
      const authorBooks = scope.run(() => useAuthorBooks(ref(9)))!
      authorBooks.sort.value = 'title'

      await changeTitleOrder()

      expect(fetchAuthorBooksMock).not.toHaveBeenCalled()
    })
  })
})
