import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { SeriesPage } from '@bookorbit/types'

vi.mock('../api/series', () => ({
  fetchSeries: vi.fn<typeof import('../api/series').fetchSeries>(),
}))

import { fetchSeries } from '../api/series'
import { useSeriesList } from './useSeriesList'

const mockFetchSeries = vi.mocked(fetchSeries)

const EMPTY_FACETS: SeriesPage['facets'] = { all: 0, notStarted: 0, inProgress: 0, complete: 0, hasGaps: 0 }

function makeSeries(overrides: Partial<SeriesPage['items'][number]> = {}): SeriesPage['items'][number] {
  return {
    id: 42,
    name: 'Series',
    bookCount: 1,
    readCount: 0,
    readingCount: 0,
    authors: [],
    coverBookIds: [],
    lastAddedAt: null,
    libraryNames: [],
    expectedBookCount: null,
    ownedVolumeCount: 1,
    readVolumeCount: 0,
    readingVolumeCount: 0,
    volumes: [],
    volumesTruncated: false,
    gaps: [],
    gapCount: 0,
    nextBookId: null,
    nextIndex: null,
    nextTitle: null,
    ...overrides,
  }
}

function makePage(overrides: Partial<SeriesPage> = {}): SeriesPage {
  return { items: [], total: 0, page: 0, size: 50, facets: { ...EMPTY_FACETS }, ...overrides }
}

describe('useSeriesList', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it('initializes with empty state', () => {
    const { items, total, loading, error, hasMore, q, sort, order } = useSeriesList()

    expect(items.value).toEqual([])
    expect(total.value).toBe(0)
    expect(loading.value).toBe(false)
    expect(error.value).toBeNull()
    expect(hasMore.value).toBe(false)
    expect(q.value).toBe('')
    expect(sort.value).toBe('name')
    expect(order.value).toBe('asc')
  })

  it('loads first page and populates items', async () => {
    mockFetchSeries.mockResolvedValue(
      makePage({
        items: [makeSeries({ name: 'Harry Potter', bookCount: 7, readCount: 3, authors: ['J.K. Rowling'], coverBookIds: [1] })],
        total: 1,
        page: 0,
        size: 50,
      }),
    )

    const { items, total, loading, load } = useSeriesList()
    await load(true)

    expect(loading.value).toBe(false)
    expect(items.value).toHaveLength(1)
    expect(items.value[0]!.name).toBe('Harry Potter')
    expect(total.value).toBe(1)
    expect(mockFetchSeries).toHaveBeenCalledTimes(1)
  })

  it('appends items on subsequent loads', async () => {
    mockFetchSeries
      .mockResolvedValueOnce(makePage({ items: [makeSeries({ id: 1, name: 'Series A', bookCount: 3 })], total: 2, page: 0 }))
      .mockResolvedValueOnce(makePage({ items: [makeSeries({ id: 2, name: 'Series B', bookCount: 5, readCount: 1 })], total: 2, page: 1 }))

    const { items, load } = useSeriesList()
    await load(true)
    await load()

    expect(items.value).toHaveLength(2)
    expect(items.value[0]!.name).toBe('Series A')
    expect(items.value[1]!.name).toBe('Series B')
  })

  it('resets state on load(true)', async () => {
    mockFetchSeries.mockResolvedValue(makePage(makePage({ items: [makeSeries({ name: 'Series A' })], total: 1, page: 0 })))

    const { items, load } = useSeriesList()
    await load(true)
    expect(items.value).toHaveLength(1)

    mockFetchSeries.mockResolvedValue(makePage(makePage({ items: [makeSeries({ id: 2, name: 'Series B', bookCount: 2 })], total: 1, page: 0 })))

    await load(true)
    expect(items.value).toHaveLength(1)
    expect(items.value[0]!.name).toBe('Series B')
  })

  it('sets error on fetch failure', async () => {
    mockFetchSeries.mockRejectedValue(new Error('Network error'))

    const { error, load } = useSeriesList()
    await load(true)

    expect(error.value).toBe('Network error')
  })

  it('sets generic error for non-Error rejections', async () => {
    mockFetchSeries.mockRejectedValue('unknown')

    const { error, load } = useSeriesList()
    await load(true)

    expect(error.value).toBe('Failed to load series')
  })

  it('does not load when already loading (non-reset)', async () => {
    // First load some data so hasMore becomes true
    mockFetchSeries.mockResolvedValueOnce(makePage(makePage({ items: [makeSeries({ name: 'Series A' })], total: 3, page: 0 })))

    const { loading, load } = useSeriesList()
    await load(true)

    let resolveFn!: (v: SeriesPage) => void
    mockFetchSeries.mockImplementation(
      () =>
        new Promise<SeriesPage>((resolve) => {
          resolveFn = resolve
        }),
    )

    const firstLoad = load()
    expect(loading.value).toBe(true)

    const secondLoad = load()

    resolveFn!(makePage({ total: 3, page: 1 }))
    await firstLoad
    await secondLoad

    // Only the initial load + one additional load = 2 total calls
    expect(mockFetchSeries).toHaveBeenCalledTimes(2)
  })

  it('allows reset load to supersede an in-flight non-reset load', async () => {
    let resolveFirst!: (v: SeriesPage) => void
    let resolveSecond!: (v: SeriesPage) => void
    mockFetchSeries
      .mockImplementationOnce(
        () =>
          new Promise<SeriesPage>((resolve) => {
            resolveFirst = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<SeriesPage>((resolve) => {
            resolveSecond = resolve
          }),
      )

    const { items, load } = useSeriesList()

    const firstLoad = load(true)
    const resetLoad = load(true)

    // Resolve second (reset) first
    resolveSecond!(makePage({ items: [makeSeries({ name: 'Fresh' })], total: 1, page: 0 }))
    await resetLoad

    // Resolve first (stale)
    resolveFirst!(makePage({ items: [makeSeries({ id: 2, name: 'Stale' })], total: 1, page: 0 }))
    await firstLoad

    // Stale response should be discarded
    expect(items.value).toHaveLength(1)
    expect(items.value[0]!.name).toBe('Fresh')
  })

  it('discards stale error when superseded by newer request', async () => {
    let resolveSecond!: (v: SeriesPage) => void
    mockFetchSeries
      .mockImplementationOnce(
        () =>
          new Promise<SeriesPage>((_, reject) => {
            setTimeout(() => reject(new Error('Stale error')), 10)
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<SeriesPage>((resolve) => {
            resolveSecond = resolve
          }),
      )

    const { error, items, load } = useSeriesList()

    const firstLoad = load(true)
    const resetLoad = load(true)

    resolveSecond!(makePage({ items: [makeSeries({ name: 'OK' })], total: 1, page: 0 }))
    await resetLoad
    await firstLoad

    expect(error.value).toBeNull()
    expect(items.value[0]!.name).toBe('OK')
  })

  it('does not load more when no more items', async () => {
    mockFetchSeries.mockResolvedValue(makePage(makePage({ items: [makeSeries({ name: 'Only One' })], total: 1, page: 0 })))

    const { load, hasMore } = useSeriesList()
    await load(true)
    expect(hasMore.value).toBe(false)

    await load()
    expect(mockFetchSeries).toHaveBeenCalledTimes(1)
  })

  it('passes query params to fetchSeries', async () => {
    mockFetchSeries.mockResolvedValue(makePage({ total: 0, page: 0 }))

    const { q, sort, order, libraryId, completionStatus, author, load } = useSeriesList()
    q.value = 'harry'
    sort.value = 'bookCount'
    order.value = 'desc'
    libraryId.value = 5
    completionStatus.value = 'complete'
    author.value = 'Rowling'

    await load(true)

    expect(mockFetchSeries).toHaveBeenCalledWith({
      q: 'harry',
      page: 0,
      size: 50,
      sort: 'bookCount',
      order: 'desc',
      libraryId: 5,
      completionStatus: 'complete',
      author: 'Rowling',
    })
  })

  it('trims whitespace-only query to undefined', async () => {
    mockFetchSeries.mockResolvedValue(makePage({ total: 0, page: 0 }))

    const { q, load } = useSeriesList()
    q.value = '   '
    await load(true)

    expect(mockFetchSeries).toHaveBeenCalledWith(expect.objectContaining({ q: undefined }))
  })

  it('asks for one kind of series when told to, and for none otherwise', async () => {
    mockFetchSeries.mockResolvedValue(makePage())

    await useSeriesList(() => 'periodical').load(true)
    await useSeriesList(() => null).load(true)

    expect(mockFetchSeries.mock.calls[0]![0].kind).toBe('periodical')
    expect(mockFetchSeries.mock.calls[1]![0].kind).toBeUndefined()
  })

  describe('refresh', () => {
    const rows = (from: number, count: number) => Array.from({ length: count }, (_, i) => makeSeries({ id: from + i }))

    async function loadedList(count: number) {
      const list = useSeriesList(() => 'periodical')
      for (let page = 0; page * 50 < count; page++) {
        mockFetchSeries.mockResolvedValueOnce(makePage({ items: rows(page * 50, Math.min(50, count - page * 50)), total: 200 }))
        await list.load(page === 0)
      }
      mockFetchSeries.mockClear()
      return list
    }

    it('reads as many rows again as were on screen and carries on from there', async () => {
      const list = await loadedList(150)
      mockFetchSeries.mockResolvedValueOnce(makePage({ items: rows(1000, 100), total: 200 }))
      mockFetchSeries.mockResolvedValueOnce(makePage({ items: rows(1100, 100), total: 200 }))

      expect(await list.refresh()).toBe(true)

      expect(mockFetchSeries.mock.calls.map(([query]) => [query.page, query.size])).toEqual([
        [0, 100],
        [1, 100],
      ])
      expect(list.items.value).toHaveLength(200)
      expect(list.items.value[0]!.id).toBe(1000)
      expect(list.hasMore.value).toBe(false)
    })

    it('never empties the list or shows it loading', async () => {
      const list = await loadedList(50)
      let answer!: (page: SeriesPage) => void
      mockFetchSeries.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))

      const done = list.refresh()
      expect(list.items.value).toHaveLength(50)
      expect(list.loading.value).toBe(false)

      answer(makePage({ items: rows(0, 12), total: 12 }))
      await done
      expect(list.total.value).toBe(12)
    })

    it('keeps the rows as they were when it fails', async () => {
      const list = await loadedList(50)
      mockFetchSeries.mockRejectedValueOnce(new Error('offline'))

      expect(await list.refresh()).toBe(false)

      expect(list.items.value).toHaveLength(50)
      expect(list.error.value).toBeNull()
    })

    it('gives way to a newer search', async () => {
      const list = await loadedList(50)
      let answer!: (page: SeriesPage) => void
      mockFetchSeries.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
      const done = list.refresh()

      mockFetchSeries.mockResolvedValueOnce(makePage({ items: rows(7, 1), total: 1 }))
      await list.load(true)
      answer(makePage({ items: rows(0, 50), total: 200 }))

      expect(await done).toBe(false)
      expect(list.items.value.map((series) => series.id)).toEqual([7])
    })
  })
})
