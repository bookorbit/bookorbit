import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SmartScope } from '@bookorbit/types'

const apiMock = vi.hoisted(() => vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>())

vi.mock('@/lib/api', () => ({
  api: apiMock,
}))

function makeSmartScope(overrides: Partial<SmartScope> = {}): SmartScope {
  return {
    id: 11,
    userId: 3,
    name: 'Unread Sci-Fi',
    icon: null,
    filter: null,
    defaultSort: [],
    isPublic: false,
    coverAspectRatio: '2/3',
    syncToKobo: false,
    koboSyncEnabled: false,
    isOwner: true,
    displayOrder: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

function makeResponse(data?: unknown, ok = true): Response {
  return {
    ok,
    json: async () => data,
  } as Response
}

describe('useSmartScopes', () => {
  beforeEach(() => {
    vi.resetModules()
    apiMock.mockReset()
  })

  it('adds the created scope and its book count to the shared sidebar state', async () => {
    const created = makeSmartScope({ bookCount: 7 })
    apiMock.mockResolvedValueOnce(makeResponse(created))

    const { useSmartScopes } = await import('../useSmartScopes')
    const { smartScopes, createSmartScope } = useSmartScopes()
    const previous = smartScopes.value
    const sidebar = useSmartScopes()

    await createSmartScope({ name: created.name, icon: 'Aperture', defaultSort: [] })

    expect(smartScopes.value).toEqual([created])
    expect(smartScopes.value).not.toBe(previous)
    expect(sidebar.smartScopes.value[0]?.bookCount).toBe(7)
  })

  it('replaces the cached book count with the count returned after an update', async () => {
    const created = makeSmartScope({ bookCount: 7 })
    const updated = makeSmartScope({ name: 'Updated SmartScope', bookCount: 3 })
    apiMock.mockResolvedValueOnce(makeResponse(created)).mockResolvedValueOnce(makeResponse(updated))

    const { useSmartScopes } = await import('../useSmartScopes')
    const { smartScopes, createSmartScope, updateSmartScope } = useSmartScopes()
    const sidebar = useSmartScopes()

    await createSmartScope({ name: created.name, icon: 'Aperture', defaultSort: [] })
    const previous = smartScopes.value
    await updateSmartScope(created.id, { name: updated.name })

    expect(smartScopes.value).toEqual([updated])
    expect(smartScopes.value).not.toBe(previous)
    expect(sidebar.smartScopes.value[0]?.bookCount).toBe(3)
  })

  it('patches the sharing flag and reflects the shared scope returned by the server', async () => {
    const created = makeSmartScope({ isPublic: false })
    const shared = makeSmartScope({ isPublic: true })
    apiMock.mockResolvedValueOnce(makeResponse(created)).mockResolvedValueOnce(makeResponse(shared))

    const { useSmartScopes } = await import('../useSmartScopes')
    const { smartScopes, createSmartScope, updateSmartScope } = useSmartScopes()

    await createSmartScope({ name: created.name, icon: 'Aperture', defaultSort: [] })
    await updateSmartScope(created.id, { name: created.name, icon: 'Aperture', defaultSort: [], isPublic: true, syncToKobo: false })

    expect(apiMock).toHaveBeenLastCalledWith('/api/v1/smart-scopes/11', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: created.name, icon: 'Aperture', defaultSort: [], isPublic: true, syncToKobo: false }),
    })
    expect(smartScopes.value).toEqual([shared])
  })

  it('sends the Kobo sync opt-in and merges the response without dropping the cached book count', async () => {
    const shared = { ...makeSmartScope({ id: 11, userId: 4, isOwner: false, isPublic: true }), bookCount: 42 }
    apiMock
      .mockResolvedValueOnce(makeResponse([shared]))
      .mockResolvedValueOnce(makeResponse(makeSmartScope({ id: 11, userId: 4, isOwner: false, isPublic: true, koboSyncEnabled: true })))

    const { useSmartScopes } = await import('../useSmartScopes')
    const { smartScopes, fetchSmartScopes, setKoboSync } = useSmartScopes()

    await fetchSmartScopes()
    await setKoboSync(11, true)

    expect(apiMock).toHaveBeenLastCalledWith('/api/v1/smart-scopes/11/kobo-sync', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    })
    expect(smartScopes.value[0]).toEqual(expect.objectContaining({ id: 11, koboSyncEnabled: true, bookCount: 42 }))
  })

  it('leaves cached smartScopes untouched when the Kobo sync opt-in fails', async () => {
    const shared = makeSmartScope({ id: 11, userId: 4, isOwner: false, isPublic: true })
    apiMock.mockResolvedValueOnce(makeResponse([shared])).mockResolvedValueOnce({ ok: false, status: 403, json: async () => undefined } as Response)

    const { useSmartScopes } = await import('../useSmartScopes')
    const { smartScopes, fetchSmartScopes, setKoboSync } = useSmartScopes()

    await fetchSmartScopes()
    // The thrown message is user-facing copy; the status stays reachable for callers that branch on it.
    await expect(setKoboSync(11, true)).rejects.toMatchObject({ status: 403, name: 'ApiError' })

    expect(smartScopes.value).toEqual([shared])
  })

  it('resets cached smartScopes so the next fetch reloads them', async () => {
    const first = makeSmartScope({ id: 1, name: 'Owner Scope' })
    const second = makeSmartScope({ id: 2, userId: 4, name: 'Next User Scope' })
    apiMock.mockResolvedValueOnce(makeResponse([first])).mockResolvedValueOnce(makeResponse([second]))

    const { resetSmartScopes, useSmartScopes } = await import('../useSmartScopes')
    const { smartScopes, loaded, fetchSmartScopes } = useSmartScopes()

    await fetchSmartScopes()
    await fetchSmartScopes()
    expect(apiMock).toHaveBeenCalledTimes(1)
    expect(smartScopes.value).toEqual([first])
    expect(loaded.value).toBe(true)

    resetSmartScopes()

    expect(smartScopes.value).toEqual([])
    expect(loaded.value).toBe(false)

    await fetchSmartScopes()

    expect(apiMock).toHaveBeenCalledTimes(2)
    expect(smartScopes.value).toEqual([second])
    expect(loaded.value).toBe(true)
  })

  it('ignores an in-flight fetch after smartScopes are reset', async () => {
    const stale = makeSmartScope({ id: 1, name: 'Stale Scope' })
    let resolveFetch!: (response: Response) => void
    apiMock.mockReturnValueOnce(new Promise<Response>((resolve) => (resolveFetch = resolve)))

    const { resetSmartScopes, useSmartScopes } = await import('../useSmartScopes')
    const { smartScopes, loaded, loading, fetchSmartScopes } = useSmartScopes()

    const fetchPromise = fetchSmartScopes()
    expect(loading.value).toBe(true)

    resetSmartScopes()
    resolveFetch(makeResponse([stale]))
    await fetchPromise

    expect(smartScopes.value).toEqual([])
    expect(loaded.value).toBe(false)
    expect(loading.value).toBe(false)
  })

  describe('refreshSmartScopeCounts', () => {
    async function setup(scopes: SmartScope[]) {
      apiMock.mockResolvedValueOnce(makeResponse(scopes))
      const { useSmartScopes } = await import('../useSmartScopes')
      const store = useSmartScopes()
      await store.fetchSmartScopes()
      return store
    }

    it('changes the counts in place, so nothing watching a scope sees a new one', async () => {
      const { smartScopes, refreshSmartScopeCounts } = await setup([makeSmartScope({ bookCount: 42, workCount: 40 })])
      const list = smartScopes.value
      const scope = smartScopes.value[0]
      apiMock.mockResolvedValueOnce(makeResponse([makeSmartScope({ name: 'Renamed elsewhere', bookCount: 41, workCount: 39 })]))

      await refreshSmartScopeCounts()

      expect(smartScopes.value).toBe(list)
      expect(smartScopes.value[0]).toBe(scope)
      expect(scope).toMatchObject({ name: 'Unread Sci-Fi', bookCount: 41, workCount: 39 })
    })

    it('does not undo a scope created, saved, deleted or moved while the count was on its way', async () => {
      const { smartScopes, refreshSmartScopeCounts, createSmartScope, updateSmartScope, deleteSmartScope } = await setup([
        makeSmartScope({ id: 1, bookCount: 10 }),
        makeSmartScope({ id: 2, bookCount: 20 }),
        makeSmartScope({ id: 3, bookCount: 30 }),
      ])
      let answer!: (response: Response) => void
      apiMock.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
      const counting = refreshSmartScopeCounts()

      apiMock.mockResolvedValueOnce(makeResponse(makeSmartScope({ id: 1, bookCount: 5 })))
      await updateSmartScope(1, { filter: null })
      apiMock.mockResolvedValueOnce(makeResponse(undefined))
      await deleteSmartScope(2)
      apiMock.mockResolvedValueOnce(makeResponse(makeSmartScope({ id: 4, bookCount: 7 })))
      await createSmartScope({ name: 'New', icon: 'Aperture', defaultSort: [] })
      smartScopes.value = [...smartScopes.value].reverse()

      answer(makeResponse([1, 2, 3].map((id) => makeSmartScope({ id, bookCount: 99 }))))
      await counting

      expect(smartScopes.value.map((scope) => [scope.id, scope.bookCount])).toEqual([
        [4, 7],
        [3, 99],
        [1, 5],
      ])
    })

    it.each([
      ['the server refuses', () => Promise.resolve(makeResponse(undefined, false))],
      ['the request fails', () => Promise.reject(new Error('offline'))],
    ])('keeps the last counts, and shows no error, when %s', async (_label, respond) => {
      const { smartScopes, loading, error, refreshSmartScopeCounts } = await setup([makeSmartScope({ bookCount: 42 })])
      apiMock.mockImplementationOnce(respond)

      const counting = refreshSmartScopeCounts()
      expect(loading.value).toBe(false)
      await counting

      expect(smartScopes.value[0]?.bookCount).toBe(42)
      expect(error.value).toBeNull()
    })

    it('counts again after a first load still on its way, which may predate the change', async () => {
      const { useSmartScopes } = await import('../useSmartScopes')
      const { smartScopes, fetchSmartScopes, refreshSmartScopeCounts } = useSmartScopes()
      let answerLoad!: (response: Response) => void
      apiMock
        .mockReturnValueOnce(new Promise((resolve) => (answerLoad = resolve)))
        .mockResolvedValueOnce(makeResponse([makeSmartScope({ bookCount: 41 })]))

      void fetchSmartScopes()
      const counting = refreshSmartScopeCounts()
      answerLoad(makeResponse([makeSmartScope({ bookCount: 42 })]))
      await counting

      expect(smartScopes.value[0]?.bookCount).toBe(41)
    })

    it('asks nothing when there are no scopes', async () => {
      const { refreshSmartScopeCounts } = await setup([])
      await refreshSmartScopeCounts()
      expect(apiMock).toHaveBeenCalledOnce()
    })
  })
})
