import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref, nextTick } from 'vue'

const mocks = vi.hoisted(() => ({
  api: vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(),
}))

vi.mock('@/lib/api', () => ({
  api: mocks.api,
}))

import { useBookReadingLog } from '../useBookReadingLog'

function makeResponse(data: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  } as Response
}

const emptyStats = {
  totalSessions: 0,
  totalSeconds: 0,
  avgDurationSeconds: 0,
  firstSessionAt: null,
  lastSessionAt: null,
  dailySummary: [],
  paceProgressDelta: 0,
  paceDurationSeconds: 0,
  progressSummary: [],
  latestEndProgress: null,
}

function makeSession(id: number, overrides?: Record<string, unknown>) {
  return {
    id,
    bookFileId: null,
    startedAt: '2026-04-15T10:00:00.000Z',
    endedAt: '2026-04-15T10:30:00.000Z',
    durationSeconds: 1800,
    progressDelta: null,
    endProgress: null,
    format: null,
    source: 'web',
    ...overrides,
  }
}

function makeListResponse(items: unknown[] = [], total?: number) {
  return makeResponse({
    items,
    total: total ?? items.length,
    page: 1,
    pageSize: 25,
    stats: emptyStats,
  })
}

describe('useBookReadingLog', () => {
  beforeEach(() => {
    mocks.api.mockReset()
    mocks.api.mockResolvedValue(makeListResponse())
  })

  it('fetches sessions immediately on mount', async () => {
    const bookId = ref(10)
    useBookReadingLog(bookId)
    await nextTick()
    await nextTick()
    expect(mocks.api).toHaveBeenCalledWith(expect.stringContaining('/api/v1/books/10/sessions'))
  })

  it('updates sessions and stats after fetch', async () => {
    const session = makeSession(1, { format: 'epub' })
    mocks.api.mockResolvedValue(
      makeResponse({
        items: [session],
        total: 1,
        page: 1,
        pageSize: 25,
        stats: { ...emptyStats, totalSessions: 1, totalSeconds: 1800, avgDurationSeconds: 1800 },
      }),
    )

    const bookId = ref(10)
    const { sessions, total, stats } = useBookReadingLog(bookId)
    await nextTick()
    await nextTick()

    expect(sessions.value).toHaveLength(1)
    expect(total.value).toBe(1)
    expect(stats.value?.totalSessions).toBe(1)
  })

  it('re-fetches when bookId changes', async () => {
    const bookId = ref(10)
    useBookReadingLog(bookId)
    await nextTick()
    await nextTick()

    mocks.api.mockClear()
    mocks.api.mockResolvedValue(makeListResponse())

    bookId.value = 20
    await nextTick()
    await nextTick()

    expect(mocks.api).toHaveBeenCalledWith(expect.stringContaining('/api/v1/books/20/sessions'))
  })

  it('sets error when fetch fails', async () => {
    mocks.api.mockRejectedValue(new Error('network error'))

    const bookId = ref(10)
    const { error } = useBookReadingLog(bookId)
    await nextTick()
    await nextTick()

    expect(error.value).toContain('network error')
  })

  it('deleteSession removes the item at once, then fetches the rows on screen again', async () => {
    mocks.api
      .mockResolvedValueOnce(makeListResponse([makeSession(1), makeSession(2)], 2))
      .mockResolvedValueOnce({ ok: true, status: 204, json: async () => null } as Response)
      .mockResolvedValueOnce(makeListResponse([makeSession(2)], 1))

    const bookId = ref(10)
    const { sessions, total, deleteSession } = useBookReadingLog(bookId)
    await nextTick()
    await nextTick()

    await deleteSession(1)
    await nextTick()

    expect(sessions.value.map((s) => s.id)).toEqual([2])
    expect(total.value).toBe(1)
    const refreshUrl = mocks.api.mock.calls[2]?.[0] as string
    expect(refreshUrl).toContain('page=1')
    expect(refreshUrl).toContain('pageSize=25')
  })

  it('deleteSession rolls back sessions and total on error', async () => {
    mocks.api
      .mockResolvedValueOnce(makeListResponse([makeSession(1)], 5))
      .mockResolvedValueOnce({ ok: false, status: 404, json: async () => null } as Response)

    const bookId = ref(10)
    const { sessions, total, error, deleteSession } = useBookReadingLog(bookId)
    await nextTick()
    await nextTick()

    expect(total.value).toBe(5)
    await deleteSession(1)

    expect(sessions.value).toHaveLength(1)
    expect(total.value).toBe(5)
    expect(error.value).toBeTruthy()
  })

  it('setFilters resets page to 1 and includes dateFrom in request', async () => {
    mocks.api.mockResolvedValue(makeListResponse())

    const bookId = ref(10)
    const { setFilters } = useBookReadingLog(bookId)
    await nextTick()
    await nextTick()

    mocks.api.mockClear()
    mocks.api.mockResolvedValue(makeListResponse())

    setFilters({ dateFrom: '2026-01-01T00:00:00.000Z' })
    await nextTick()
    await nextTick()

    const url = mocks.api.mock.calls[0]?.[0] as string
    expect(url).toContain('dateFrom=')
    expect(url).toContain('page=1')
  })

  it('setSort resets page to 1 and sorts by new column', async () => {
    mocks.api.mockResolvedValue(makeListResponse())

    const bookId = ref(10)
    const { setSort, page } = useBookReadingLog(bookId)
    await nextTick()
    await nextTick()

    mocks.api.mockClear()
    mocks.api.mockResolvedValue(makeListResponse())

    setSort('durationSeconds', 'asc')
    await nextTick()
    await nextTick()

    expect(page.value).toBe(1)
    const url = mocks.api.mock.calls[0]?.[0] as string
    expect(url).toContain('sortBy=durationSeconds')
    expect(url).toContain('sortDir=asc')
  })

  it('loadMore appends the next page without duplicates', async () => {
    const firstPage = Array.from({ length: 25 }, (_, i) => makeSession(i + 1))
    mocks.api.mockResolvedValueOnce(makeListResponse(firstPage, 30))

    const bookId = ref(10)
    const { sessions, hasMore, loadMore } = useBookReadingLog(bookId)
    await nextTick()
    await nextTick()

    expect(sessions.value).toHaveLength(25)
    expect(hasMore.value).toBe(true)

    mocks.api.mockClear()
    const secondPage = [makeSession(25), ...Array.from({ length: 5 }, (_, i) => makeSession(i + 26))]
    mocks.api.mockResolvedValueOnce(makeListResponse(secondPage, 30))

    await loadMore()

    const url = mocks.api.mock.calls[0]?.[0] as string
    expect(url).toContain('page=2')
    expect(sessions.value).toHaveLength(30)
    expect(hasMore.value).toBe(false)
  })

  it('loadMore is a no-op when everything is loaded', async () => {
    mocks.api.mockResolvedValueOnce(makeListResponse([makeSession(1)], 1))

    const bookId = ref(10)
    const { loadMore } = useBookReadingLog(bookId)
    await nextTick()
    await nextTick()

    mocks.api.mockClear()
    await loadMore()

    expect(mocks.api).not.toHaveBeenCalled()
  })

  it('addSession posts the payload and refetches from page 1', async () => {
    mocks.api.mockResolvedValueOnce(makeListResponse())

    const bookId = ref(10)
    const { addSession } = useBookReadingLog(bookId)
    await nextTick()
    await nextTick()

    mocks.api.mockClear()
    mocks.api
      .mockResolvedValueOnce(makeResponse({ id: 9, source: 'manual' }, 201))
      .mockResolvedValueOnce(makeListResponse([makeSession(9, { source: 'manual' })], 1))

    await addSession({ startedAt: '2026-04-15T10:00:00.000Z', durationMinutes: 30, endProgress: 50 })

    const [postUrl, postInit] = mocks.api.mock.calls[0] as [string, RequestInit]
    expect(postUrl).toBe('/api/v1/books/10/sessions')
    expect(postInit.method).toBe('POST')
    expect(JSON.parse(postInit.body as string)).toMatchObject({ durationMinutes: 30, endProgress: 50 })
    const refetchUrl = mocks.api.mock.calls[1]?.[0] as string
    expect(refetchUrl).toContain('page=1')
  })

  it('addSession says what failed in the interface language, not the server text', async () => {
    mocks.api.mockResolvedValueOnce(makeListResponse())

    const bookId = ref(10)
    const { addSession } = useBookReadingLog(bookId)
    await nextTick()
    await nextTick()

    mocks.api.mockClear()
    mocks.api.mockResolvedValueOnce(makeResponse({ message: 'startedAt cannot be in the future' }, 400))

    await expect(addSession({ startedAt: '2099-01-01T00:00:00.000Z', durationMinutes: 30 })).rejects.toMatchObject({
      message: 'The session could not be added. Try again.',
      serverMessage: 'startedAt cannot be in the future',
    })
  })

  it('exportAll pages through the full list at pageSize 100', async () => {
    mocks.api.mockResolvedValueOnce(makeListResponse())

    const bookId = ref(10)
    const { exportAll } = useBookReadingLog(bookId)
    await nextTick()
    await nextTick()

    mocks.api.mockClear()
    const pageOne = Array.from({ length: 100 }, (_, i) => makeSession(i + 1))
    const pageTwo = Array.from({ length: 20 }, (_, i) => makeSession(i + 101))
    mocks.api.mockResolvedValueOnce(makeListResponse(pageOne, 120)).mockResolvedValueOnce(makeListResponse(pageTwo, 120))

    const items = await exportAll()

    expect(items).toHaveLength(120)
    expect(mocks.api).toHaveBeenCalledTimes(2)
    const firstUrl = mocks.api.mock.calls[0]?.[0] as string
    expect(firstUrl).toContain('pageSize=100')
    expect(firstUrl).toContain('page=1')
    const secondUrl = mocks.api.mock.calls[1]?.[0] as string
    expect(secondUrl).toContain('page=2')
  })

  it('loading is true while fetching and false after', async () => {
    let resolve: (v: Response) => void
    const pending = new Promise<Response>((r) => {
      resolve = r
    })
    mocks.api.mockReturnValueOnce(pending)

    const bookId = ref(10)
    const { loading } = useBookReadingLog(bookId)
    await nextTick()

    expect(loading.value).toBe(true)

    resolve!(makeListResponse())
    await nextTick()
    await nextTick()

    expect(loading.value).toBe(false)
  })

  describe('after a session changed', () => {
    type Row = ReturnType<typeof makeSession>

    /** Stands in for the server: pages of `rows`, sorted by how long they took or by their id, newest first. */
    const log = { rows: [] as Row[], hold: null as Promise<void> | null }

    async function answer(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const { pathname, searchParams } = new URL(String(input), 'http://localhost')
      if (init?.method === 'PATCH') {
        const row = log.rows.find(({ id }) => id === Number(pathname.split('/').at(-1)))
        Object.assign(row!, JSON.parse(init.body as string))
        return makeResponse(row)
      }
      if (init?.method === 'DELETE') {
        log.rows = log.rows.filter(({ id }) => id !== Number(pathname.split('/').at(-1)))
        return makeResponse(null, 204)
      }
      const by = searchParams.get('sortBy') === 'durationSeconds' ? 'durationSeconds' : 'id'
      const sorted = [...log.rows].sort((a, b) => b[by] - a[by])
      const [page, size] = [Number(searchParams.get('page')), Number(searchParams.get('pageSize'))]
      const list = makeListResponse(sorted.slice((page - 1) * size, page * size), sorted.length)
      if (log.hold) await log.hold
      return list
    }

    const asked = () =>
      mocks.api.mock.calls
        .filter(([, init]) => !init?.method)
        .map(([input]) => {
          const { searchParams } = new URL(String(input), 'http://localhost')
          return [Number(searchParams.get('page')), Number(searchParams.get('pageSize'))]
        })

    const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

    /** A book with `count` sessions of ten minutes, of which the reader has loaded at least `shown`. */
    async function openLog(count: number, shown: number) {
      log.rows = Array.from({ length: count }, (_, index) => makeSession(index + 1, { durationSeconds: 600 }))
      log.hold = null
      mocks.api.mockImplementation(answer)
      const bookId = ref(10)
      const reading = useBookReadingLog(bookId)
      await settle()
      while (reading.sessions.value.length < shown) await reading.loadMore()
      mocks.api.mockClear()
      return { ...reading, bookId, ids: () => reading.sessions.value.map(({ id }) => id) }
    }

    it('updateSession sends the change, then fetches the rows on screen without dimming them', async () => {
      const { updateSession, sessions, ids, loading } = await openLog(60, 50)
      let dimmed = false
      const saving = updateSession(60, { durationSeconds: 1200 })
      while (mocks.api.mock.calls.length < 2) {
        await settle()
        dimmed ||= loading.value
      }
      await saving

      expect(mocks.api.mock.calls[0]).toEqual([
        '/api/v1/books/10/sessions/60',
        expect.objectContaining({ method: 'PATCH', body: '{"durationSeconds":1200}' }),
      ])
      expect(asked()).toEqual([[1, 50]])
      expect(dimmed).toBe(false)
      expect(ids()).toHaveLength(50)
      expect(sessions.value[0]).toMatchObject({ id: 60, durationSeconds: 1200 })
    })

    it('puts the changed session where it sorts now', async () => {
      const { updateSession, setSort, ids } = await openLog(3, 3)
      setSort('durationSeconds', 'desc')
      await settle()
      await updateSession(1, { durationSeconds: 5000 })
      expect(ids()).toEqual([1, 2, 3])
    })

    it('fetches more than a hundred rows on screen in pages of a hundred, all in order', async () => {
      const { updateSession, ids, hasMore, total } = await openLog(260, 125)
      await updateSession(200, { durationSeconds: 1200 })
      expect(asked()).toEqual([
        [1, 100],
        [2, 100],
      ])
      expect(ids()).toEqual(Array.from({ length: 200 }, (_, index) => 260 - index))
      expect(total.value).toBe(260)
      expect(hasMore.value).toBe(true)
    })

    it('goes on with the row after those once more are asked for', async () => {
      const { updateSession, loadMore, ids } = await openLog(260, 125)
      await updateSession(200, { durationSeconds: 1200 })
      await loadMore()
      expect(ids()).toEqual(Array.from({ length: 225 }, (_, index) => 260 - index))
    })

    it('adds the rows asked for during a refresh once that is done', async () => {
      const { updateSession, loadMore, ids, loadingMore } = await openLog(260, 125)
      let release = () => {}
      log.hold = new Promise((resolve) => (release = resolve))
      const saving = updateSession(200, { durationSeconds: 1200 })
      await settle()
      const adding = loadMore()
      await settle()
      expect(loadingMore.value).toBe(true)
      log.hold = null
      release()
      await Promise.all([saving, adding])
      expect(ids()).toEqual(Array.from({ length: 225 }, (_, index) => 260 - index))
      expect(loadingMore.value).toBe(false)
    })

    it('stops at the end when there are fewer rows left than on screen', async () => {
      const { deleteSession, ids, hasMore, total } = await openLog(101, 101)
      await deleteSession(101)
      expect(ids()).toEqual(Array.from({ length: 100 }, (_, index) => 100 - index))
      expect(total.value).toBe(100)
      expect(hasMore.value).toBe(false)
    })

    it('leaves the rows alone and says why when the change was refused', async () => {
      const { updateSession, ids, error } = await openLog(3, 3)
      mocks.api.mockResolvedValueOnce(makeResponse({ message: 'No such session' }, 404))
      await expect(updateSession(2, { durationSeconds: 1200 })).rejects.toThrow('The session could not be changed. Try again.')
      expect(asked()).toEqual([])
      expect(ids()).toEqual([3, 2, 1])
      expect(error.value).toBeNull()
    })

    it('counts as saved even when the rows cannot be fetched again', async () => {
      const { updateSession, ids, error } = await openLog(3, 3)
      mocks.api.mockImplementationOnce(answer).mockResolvedValueOnce(makeResponse(null, 500))
      await expect(updateSession(2, { durationSeconds: 1200 })).resolves.toBeUndefined()
      expect(ids()).toEqual([3, 2, 1])
      expect(error.value).toBeNull()
    })

    it('does not put the rows of a book on the page of the next one', async () => {
      const { updateSession, bookId, ids } = await openLog(3, 3)
      let release = () => {}
      log.hold = new Promise((resolve) => (release = resolve))
      const saving = updateSession(2, { durationSeconds: 1200 })
      await settle()

      log.hold = null
      log.rows = [makeSession(70, { durationSeconds: 600 })]
      bookId.value = 11
      await settle()
      expect(ids()).toEqual([70])
      release()
      await saving
      expect(ids()).toEqual([70])
    })

    it('does not put rows back in the old order when the reader sorts meanwhile', async () => {
      const { deleteSession, setSort, ids } = await openLog(4, 4)
      log.rows[0]!.durationSeconds = 5000
      let release = () => {}
      log.hold = new Promise((resolve) => (release = resolve))
      const deleting = deleteSession(4)
      await settle()

      log.hold = null
      setSort('durationSeconds', 'desc')
      await settle()
      expect(ids()).toEqual([1, 2, 3])
      release()
      await deleting
      expect(ids()).toEqual([1, 2, 3])
    })
  })
})
