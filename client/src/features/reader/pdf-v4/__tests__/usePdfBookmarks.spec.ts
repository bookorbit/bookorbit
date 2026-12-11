import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { usePdfBookmarks } from '../composables/usePdfBookmarks'

interface ApiResponse {
  ok: boolean
  status: number
  json: () => Promise<unknown>
}

const apiMock = vi.hoisted(() => vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<ApiResponse>>())

vi.mock('@/lib/api', () => ({
  api: apiMock,
}))

function row(id: number, pageIndex: number | null, overrides: Record<string, unknown> = {}) {
  return {
    id,
    bookId: 7,
    cfi: null,
    bookFileId: 42,
    pageIndex,
    title: `Page ${pageIndex === null ? '?' : pageIndex + 1}`,
    note: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

function response(ok: boolean, payload: unknown = null, status = ok ? 200 : 500): ApiResponse {
  return { ok, status, json: async () => payload }
}

function setup(visible: number[] = [0]) {
  const visiblePages = ref(visible)
  const store = usePdfBookmarks({ bookId: 7, fileId: 42, visiblePages })
  return { store, visiblePages }
}

async function seed(store: ReturnType<typeof usePdfBookmarks>, rows: ReturnType<typeof row>[]) {
  apiMock.mockResolvedValueOnce(response(true, rows))
  await store.load()
  apiMock.mockClear()
}

function request(call: number) {
  const [url, init] = apiMock.mock.calls[call] as [string, RequestInit | undefined]
  return { url, init, body: init?.body ? JSON.parse(String(init.body)) : undefined }
}

describe('usePdfBookmarks', () => {
  beforeEach(() => {
    apiMock.mockReset()
  })

  it('loads only the page bookmarks of this file, in page order', async () => {
    apiMock.mockResolvedValueOnce(response(true, [row(2, 9), row(1, 3), row(3, 3)]))
    const { store } = setup()

    await store.load()

    expect(request(0).url).toBe('/api/v1/books/7/bookmarks?kind=page&readerFileId=42')
    expect(store.bookmarks.value.map((bookmark) => [bookmark.id, bookmark.pageIndex])).toEqual([
      [1, 3],
      [3, 3],
      [2, 9],
    ])
    expect(store.loadError.value).toBe(false)
    expect(store.loading.value).toBe(false)
  })

  it('drops rows that carry no page, which a server without page bookmarks returns', async () => {
    apiMock.mockResolvedValueOnce(
      response(true, [row(1, null, { cfi: 'epubcfi(/6/2)' }), { id: 2, bookId: 7, title: 'Old', createdAt: '' }, row(3, 4)]),
    )
    const { store } = setup()

    await store.load()

    expect(store.bookmarks.value.map((bookmark) => bookmark.id)).toEqual([3])
  })

  it('reports a failed load and keeps the list empty', async () => {
    apiMock.mockResolvedValueOnce(response(false))
    const { store } = setup()

    await store.load()

    expect(store.loadError.value).toBe(true)
    expect(store.loading.value).toBe(false)
    expect(store.bookmarks.value).toEqual([])
  })

  it('reports a load that never reaches the server', async () => {
    apiMock.mockRejectedValueOnce(new Error('offline'))
    const { store } = setup()

    await store.load()

    expect(store.loadError.value).toBe(true)
  })

  it('clears the error when a retry succeeds', async () => {
    apiMock.mockResolvedValueOnce(response(false))
    apiMock.mockResolvedValueOnce(response(true, [row(1, 0)]))
    const { store } = setup()

    await store.load()
    await store.load()

    expect(store.loadError.value).toBe(false)
    expect(store.bookmarks.value).toHaveLength(1)
  })

  it('discards the answer of a load that a newer load has replaced', async () => {
    let releaseFirst: (value: ApiResponse) => void = () => undefined
    apiMock.mockReturnValueOnce(new Promise((resolve) => (releaseFirst = resolve)))
    apiMock.mockResolvedValueOnce(response(true, [row(2, 5)]))
    const { store } = setup()

    const first = store.load()
    await Promise.resolve()
    const second = store.load()
    releaseFirst(response(true, [row(1, 0)]))
    await Promise.all([first, second])

    expect(apiMock).toHaveBeenCalledTimes(2)
    expect(store.bookmarks.value.map((bookmark) => bookmark.id)).toEqual([2])
    expect(store.loading.value).toBe(false)
  })

  it('does not request a load that was replaced before it started', async () => {
    apiMock.mockResolvedValueOnce(response(true, [row(2, 5)]))
    const { store } = setup()

    await Promise.all([store.load(), store.load()])

    expect(apiMock).toHaveBeenCalledTimes(1)
    expect(store.bookmarks.value.map((bookmark) => bookmark.id)).toEqual([2])
  })

  it('adds a page bookmark with the zero-based page and no CFI', async () => {
    const { store } = setup()
    apiMock.mockResolvedValueOnce(response(true, row(10, 4, { title: 'Page 5' }), 201))

    const result = await store.toggle(4, 'Page 5')

    expect(result).toEqual({ action: 'add', ok: true })
    const { url, init, body } = request(0)
    expect(url).toBe('/api/v1/books/7/bookmarks')
    expect(init?.method).toBe('POST')
    expect(body).toEqual({ bookFileId: 42, page: 4, title: 'Page 5' })
    expect(store.bookmarks.value.map((bookmark) => bookmark.pageIndex)).toEqual([4])
    expect(store.isBookmarked(4)).toBe(true)
    expect(store.isBookmarked(5)).toBe(false)
  })

  it('keeps the list in page order when a bookmark is added', async () => {
    const { store } = setup()
    await seed(store, [row(1, 2), row(2, 8)])
    apiMock.mockResolvedValueOnce(response(true, row(3, 5), 201))

    await store.toggle(5, 'Page 6')

    expect(store.bookmarks.value.map((bookmark) => bookmark.pageIndex)).toEqual([2, 5, 8])
  })

  it('removes the bookmark a page already has', async () => {
    const { store } = setup()
    await seed(store, [row(1, 2), row(2, 8)])
    apiMock.mockResolvedValueOnce(response(true, null, 204))

    const result = await store.toggle(2, 'Page 3')

    expect(result).toEqual({ action: 'remove', ok: true })
    expect(request(0).url).toBe('/api/v1/books/7/bookmarks/1')
    expect(request(0).init).toEqual({ method: 'DELETE' })
    expect(store.bookmarks.value.map((bookmark) => bookmark.id)).toEqual([2])
  })

  it('adopts the existing row when another device already marked the page', async () => {
    const { store } = setup()
    apiMock.mockResolvedValueOnce(response(true, row(1, 2, { title: 'From the phone' }), 201))

    await store.toggle(2, 'Page 3')

    expect(store.bookmarks.value.map((bookmark) => [bookmark.id, bookmark.title])).toEqual([[1, 'From the phone']])
  })

  it('reports a bookmark that could not be added and leaves the list alone', async () => {
    const { store } = setup()
    apiMock.mockResolvedValueOnce(response(false))
    expect(await store.toggle(1, 'Page 2')).toEqual({ action: 'add', ok: false })

    apiMock.mockRejectedValueOnce(new Error('offline'))
    expect(await store.toggle(1, 'Page 2')).toEqual({ action: 'add', ok: false })

    expect(store.bookmarks.value).toEqual([])
  })

  it('reports a bookmark that could not be removed and keeps it', async () => {
    const { store } = setup()
    await seed(store, [row(1, 2)])
    apiMock.mockResolvedValueOnce(response(false))

    expect(await store.toggle(2, 'Page 3')).toEqual({ action: 'remove', ok: false })
    expect(store.bookmarks.value).toHaveLength(1)
  })

  describe('visible pages', () => {
    it('reads as marked when any visible page is marked', async () => {
      const { store, visiblePages } = setup([4, 5])
      await seed(store, [row(1, 5), row(2, 9)])

      expect(store.currentBookmarked.value).toBe(true)
      expect(store.visibleBookmarks.value.map((bookmark) => bookmark.id)).toEqual([1])

      visiblePages.value = [6, 7]
      expect(store.currentBookmarked.value).toBe(false)

      visiblePages.value = [9]
      expect(store.currentBookmarked.value).toBe(true)
    })

    it('marks the first visible page of a spread', async () => {
      const { store } = setup([4, 5])
      apiMock.mockResolvedValueOnce(response(true, row(1, 4), 201))

      const result = await store.toggleVisible('Page 5')

      expect(result).toEqual({ action: 'add', ok: true })
      expect(request(0).body).toEqual({ bookFileId: 42, page: 4, title: 'Page 5' })
      expect(store.currentBookmarked.value).toBe(true)
    })

    it('removes the bookmark on the second page of a spread instead of adding another', async () => {
      const { store } = setup([4, 5])
      await seed(store, [row(1, 5)])
      apiMock.mockResolvedValueOnce(response(true, null, 204))

      const result = await store.toggleVisible('Page 5')

      expect(result).toEqual({ action: 'remove', ok: true })
      expect(apiMock).toHaveBeenCalledTimes(1)
      expect(request(0).url).toBe('/api/v1/books/7/bookmarks/1')
      expect(store.bookmarks.value).toEqual([])
    })

    it('removes every bookmark on the visible pages and none elsewhere', async () => {
      const { store } = setup([4, 5])
      await seed(store, [row(1, 4), row(2, 5), row(3, 6)])
      apiMock.mockResolvedValue(response(true, null, 204))

      await store.toggleVisible('Page 5')

      expect(apiMock.mock.calls.map(([url]) => url)).toEqual(['/api/v1/books/7/bookmarks/1', '/api/v1/books/7/bookmarks/2'])
      expect(store.bookmarks.value.map((bookmark) => bookmark.id)).toEqual([3])
    })

    it('keeps the bookmarks it could not remove and reports the failure', async () => {
      const { store } = setup([4, 5])
      await seed(store, [row(1, 4), row(2, 5)])
      apiMock.mockResolvedValueOnce(response(false))
      apiMock.mockResolvedValueOnce(response(true, null, 204))

      const result = await store.toggleVisible('Page 5')

      expect(result).toEqual({ action: 'remove', ok: false })
      expect(store.bookmarks.value.map((bookmark) => bookmark.id)).toEqual([1])
    })

    it('does nothing while no page is on screen', async () => {
      const { store } = setup([])

      expect(await store.toggleVisible('Page 1')).toEqual({ action: 'add', ok: true })
      expect(apiMock).not.toHaveBeenCalled()
    })
  })

  describe('request order', () => {
    it('runs a second toggle after the first, so two presses add and then remove', async () => {
      const { store } = setup([3])
      let releasePost: (value: ApiResponse) => void = () => undefined
      apiMock.mockReturnValueOnce(new Promise((resolve) => (releasePost = resolve)))
      apiMock.mockResolvedValueOnce(response(true, null, 204))

      const first = store.toggleVisible('Page 4')
      const second = store.toggleVisible('Page 4')
      await Promise.resolve()
      expect(apiMock).toHaveBeenCalledTimes(1)

      releasePost(response(true, row(5, 3), 201))
      expect(await first).toEqual({ action: 'add', ok: true })
      expect(await second).toEqual({ action: 'remove', ok: true })

      expect(apiMock.mock.calls.map(([url, init]) => `${init?.method} ${url}`)).toEqual([
        'POST /api/v1/books/7/bookmarks',
        'DELETE /api/v1/books/7/bookmarks/5',
      ])
      expect(store.bookmarks.value).toEqual([])
    })

    it('decides a toggle only once the load before it has finished', async () => {
      const { store } = setup([3])
      let releaseLoad: (value: ApiResponse) => void = () => undefined
      apiMock.mockReturnValueOnce(new Promise((resolve) => (releaseLoad = resolve)))
      apiMock.mockResolvedValueOnce(response(true, null, 204))

      const loaded = store.load()
      const toggled = store.toggleVisible('Page 4')
      releaseLoad(response(true, [row(8, 3)]))
      await loaded

      expect(await toggled).toEqual({ action: 'remove', ok: true })
      expect(apiMock.mock.calls.map(([url]) => url)).toEqual(['/api/v1/books/7/bookmarks?kind=page&readerFileId=42', '/api/v1/books/7/bookmarks/8'])
    })
  })

  describe('update', () => {
    it('renames a bookmark and sets its note in one request', async () => {
      const { store } = setup()
      await seed(store, [row(1, 2), row(2, 4)])
      apiMock.mockResolvedValueOnce(response(true, row(1, 2, { title: 'Renamed', note: 'Why it matters' })))

      expect(await store.update(1, 'Renamed', 'Why it matters')).toBe(true)

      expect(request(0).url).toBe('/api/v1/books/7/bookmarks/1')
      expect(request(0).init?.method).toBe('PATCH')
      expect(request(0).body).toEqual({ title: 'Renamed', note: 'Why it matters' })
      expect(store.bookmarks.value.map((bookmark) => [bookmark.title, bookmark.note])).toEqual([
        ['Renamed', 'Why it matters'],
        ['Page 5', null],
      ])
    })

    it('sends a cleared note as null', async () => {
      const { store } = setup()
      await seed(store, [row(1, 2, { note: 'old' })])
      apiMock.mockResolvedValueOnce(response(true, row(1, 2, { note: null })))

      await store.update(1, 'Page 3', null)

      expect(request(0).body).toEqual({ title: 'Page 3', note: null })
      expect(store.bookmarks.value[0]!.note).toBeNull()
    })

    it('leaves the bookmark as it was when the save fails', async () => {
      const { store } = setup()
      await seed(store, [row(1, 2)])
      apiMock.mockResolvedValueOnce(response(false))

      expect(await store.update(1, 'Renamed', null)).toBe(false)
      expect(store.bookmarks.value[0]!.title).toBe('Page 3')
    })
  })

  describe('remove', () => {
    it('deletes a bookmark', async () => {
      const { store } = setup()
      await seed(store, [row(1, 2), row(2, 4)])
      apiMock.mockResolvedValueOnce(response(true, null, 204))

      expect(await store.remove(1)).toBe(true)

      expect(request(0).init).toEqual({ method: 'DELETE' })
      expect(store.bookmarks.value.map((bookmark) => bookmark.id)).toEqual([2])
    })

    it('treats a bookmark that is already gone as removed', async () => {
      const { store } = setup()
      await seed(store, [row(1, 2)])
      apiMock.mockResolvedValueOnce(response(false, null, 404))

      expect(await store.remove(1)).toBe(true)
      expect(store.bookmarks.value).toEqual([])
    })

    it('keeps the list when the request fails', async () => {
      const { store } = setup()
      await seed(store, [row(1, 2)])
      apiMock.mockRejectedValueOnce(new Error('offline'))

      expect(await store.remove(1)).toBe(false)
      expect(store.bookmarks.value).toHaveLength(1)
    })
  })

  it('ignores an answer that belongs to a file the reader has moved away from', async () => {
    const fileId = ref(42)
    const store = usePdfBookmarks({ bookId: 7, fileId, visiblePages: [3] })
    let releasePost: (value: ApiResponse) => void = () => undefined
    apiMock.mockReturnValueOnce(new Promise((resolve) => (releasePost = resolve)))

    const toggled = store.toggle(3, 'Page 4')
    await Promise.resolve()
    fileId.value = 43
    releasePost(response(true, row(1, 3), 201))
    await toggled

    expect(store.bookmarks.value).toEqual([])
  })
})
