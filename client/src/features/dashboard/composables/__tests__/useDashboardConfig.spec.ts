import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Permission, type AuthUser, type ScrollerConfig } from '@bookorbit/types'
import { effectScope, ref } from 'vue'
import type { api } from '@/lib/api'

const mocks = vi.hoisted(() => ({ api: vi.fn<typeof api>() }))
const user = ref<AuthUser | null>(null)

vi.mock('@/lib/api', () => ({ api: mocks.api }))
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user }) }))

function signedIn(settings: AuthUser['settings'] = {}, id = 1) {
  user.value = { id, settings } as AuthUser
}

const STORAGE_KEY = 'bookorbit:dashboard:config'

function storedConfig(): { scrollers: ScrollerConfig[]; shelfLayout: string } {
  return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as { scrollers: ScrollerConfig[]; shelfLayout: string }
}

describe('useDashboardConfig', () => {
  beforeEach(() => {
    vi.resetModules()
    localStorage.clear()
    user.value = null
    mocks.api.mockReset()
    mocks.api.mockResolvedValue(new Response(null, { status: 200 }))
  })

  it.each([false, true])('keeps a removed Discovery shelf alongside eight library shelves after reload (sync %s)', async (sync) => {
    signedIn()
    const { useDashboardConfig, dashboardShelves } = await import('../useDashboardConfig')
    const config = useDashboardConfig()
    const library = Array.from({ length: config.MAX_SCROLLERS }, (_, index) => ({
      ...config.scrollers.value[0]!,
      id: String(index + 1),
      order: index + 1,
      type: 'smart-scope' as const,
      smartScopeId: index + 1,
    }))
    const defaults = dashboardShelves(library, true)
    expect(defaults.at(-1)).toMatchObject({ type: 'discovery', enabled: true })
    const removed = { ...defaults.at(-1)!, enabled: false }
    await config.saveShelfSettings([...library, removed, removed], 'wide', sync)
    vi.resetModules()
    const fresh = (await import('../useDashboardConfig')).useDashboardConfig()
    expect(dashboardShelves(fresh.scrollers.value, true)).toEqual([...library, removed])
    expect(dashboardShelves(fresh.scrollers.value, false)).toEqual(library)
  })

  it('keeps shelves browser-local by default without a settings request', async () => {
    signedIn()
    const { useDashboardConfig, SHELF_LAYOUT } = await import('../useDashboardConfig')
    const config = useDashboardConfig()

    await config.saveShelfSettings([...config.scrollers.value].reverse(), SHELF_LAYOUT.TWO_COLUMNS)

    expect(config.syncAcrossSessions.value).toBe(false)
    expect(storedConfig().shelfLayout).toBe('two-columns')
    expect(mocks.api).not.toHaveBeenCalled()
  })

  it('ignores account shelf sync and forced opt-in for a demo-restricted account', async () => {
    signedIn({ dashboardShelfConfig: { syncAcrossSessions: true, shelfLayout: 'wide' } })
    user.value!.permissions = [Permission.DemoRestricted]
    const { useDashboardConfig, SHELF_LAYOUT } = await import('../useDashboardConfig')
    const config = useDashboardConfig()

    expect(config.syncAcrossSessions.value).toBe(false)
    expect(config.shelfLayout.value).toBe('two-columns')
    await config.saveShelfSettings(config.scrollers.value, SHELF_LAYOUT.TWO_COLUMNS, true)

    expect(mocks.api).not.toHaveBeenCalled()
    expect(storedConfig().shelfLayout).toBe('two-columns')
  })

  it('uploads the current layout on opt-in and restores it in a fresh session', async () => {
    signedIn({ dashboardConfig: { readingGoal: 12 } })
    const { useDashboardConfig, SHELF_LAYOUT } = await import('../useDashboardConfig')
    const config = useDashboardConfig()
    const shelves = [...config.scrollers.value].reverse().map((scroller) => ({ ...scroller, rows: 2, enabled: false }))

    await config.saveShelfSettings(shelves, SHELF_LAYOUT.TWO_COLUMNS, true)

    const body = JSON.parse(String(mocks.api.mock.calls[0]![1]?.body))
    expect(mocks.api.mock.calls[0]![0]).toBe('/api/v1/users/me/settings')
    expect(body.settings.dashboardShelfConfig.syncAcrossSessions).toBe(true)
    expect(body.settings.dashboardConfig).toBeUndefined()
    expect(user.value?.settings.dashboardConfig).toEqual({ readingGoal: 12 })
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()

    localStorage.clear()
    vi.resetModules()
    const fresh = (await import('../useDashboardConfig')).useDashboardConfig()
    expect(fresh.syncAcrossSessions.value).toBe(true)
    expect(fresh.shelfLayout.value).toBe('two-columns')
    expect(fresh.scrollers.value).toEqual(body.settings.dashboardShelfConfig.scrollers)
  })

  it('keeps the current layout locally after disabling sync', async () => {
    signedIn({ dashboardShelfConfig: { syncAcrossSessions: true, shelfLayout: 'two-columns' } })
    const config = (await import('../useDashboardConfig')).useDashboardConfig()

    await config.saveShelfSettings(config.scrollers.value, config.shelfLayout.value, false)

    expect(config.syncAcrossSessions.value).toBe(false)
    expect(storedConfig().shelfLayout).toBe('two-columns')
    expect(JSON.parse(String(mocks.api.mock.calls[0]![1]?.body)).settings.dashboardShelfConfig.syncAcrossSessions).toBe(false)
  })

  it('preserves local settings and leaves sync off when opt-in fails', async () => {
    signedIn()
    const { useDashboardConfig, SHELF_LAYOUT } = await import('../useDashboardConfig')
    const config = useDashboardConfig()
    config.saveScrollers(config.scrollers.value)
    const original = localStorage.getItem(STORAGE_KEY)
    mocks.api.mockResolvedValue(new Response(null, { status: 500 }))

    await expect(config.saveShelfSettings([...config.scrollers.value].reverse(), SHELF_LAYOUT.TWO_COLUMNS, true)).rejects.toThrow(
      'Failed to save dashboard shelves: 500',
    )

    expect(config.syncAcrossSessions.value).toBe(false)
    expect(config.shelfLayout.value).toBe('two-columns')
    expect(localStorage.getItem(STORAGE_KEY)).toBe(original)
  })

  it('does not carry synced shelves into another account or overwrite the browser layout', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ shelfLayout: 'wide' }))
    signedIn({ dashboardShelfConfig: { syncAcrossSessions: true, shelfLayout: 'two-columns' } })
    const config = (await import('../useDashboardConfig')).useDashboardConfig()
    expect(config.shelfLayout.value).toBe('two-columns')

    signedIn({}, 2)

    expect(config.syncAcrossSessions.value).toBe(false)
    expect(config.shelfLayout.value).toBe('wide')
    expect(storedConfig().shelfLayout).toBe('wide')
  })

  it('ignores a completed save after the signed-in account changes', async () => {
    signedIn()
    const { useDashboardConfig, SHELF_LAYOUT } = await import('../useDashboardConfig')
    const config = useDashboardConfig()
    let resolve!: (response: Response) => void
    mocks.api.mockReturnValue(
      new Promise<Response>((done) => {
        resolve = done
      }),
    )
    const pending = config.saveShelfSettings(config.scrollers.value, SHELF_LAYOUT.TWO_COLUMNS, true)
    signedIn({}, 2)
    resolve(new Response(null, { status: 200 }))
    await pending

    expect(user.value?.id).toBe(2)
    expect(config.syncAcrossSessions.value).toBe(false)
    expect(config.shelfLayout.value).toBe('two-columns')
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
  })

  it('restores browser settings when an account changes while the dashboard is unmounted', async () => {
    signedIn({ dashboardShelfConfig: { syncAcrossSessions: true, shelfLayout: 'wide' } })
    const { useDashboardConfig } = await import('../useDashboardConfig')
    const scope = effectScope()
    scope.run(() => useDashboardConfig())
    scope.stop()
    signedIn({}, 2)

    expect(useDashboardConfig().shelfLayout.value).toBe('two-columns')
  })

  it('normalizes legacy object storage into a scroller array', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        scrollers: [
          {
            id: 99,
            type: 'smart-scope',
            label: 'Unread Favorites',
            enabled: 'false',
            order: 7,
            limit: '12',
            smartScopeId: '42',
          },
        ],
      }),
    )

    const { useDashboardConfig } = await import('../useDashboardConfig')
    const { scrollers, shelfLayout } = useDashboardConfig()

    expect(scrollers.value).toEqual([
      {
        id: '99',
        type: 'smart-scope',
        label: 'Unread Favorites',
        enabled: false,
        order: 1,
        limit: 12,
        rows: 1,
        smartScopeId: 42,
      },
    ])
    expect(shelfLayout.value).toBe('wide')
  })

  it('keeps the collection of a collection shelf, and no list id on a shelf that shows none', async () => {
    const stored = { enabled: true, order: 1, limit: 20, rows: 1 }
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([
        { ...stored, id: '1', type: 'collection', label: 'Summer 2026', collectionId: '6', smartScopeId: 9 },
        { ...stored, id: '2', type: 'random', label: 'Random', collectionId: 6 },
      ]),
    )
    const { useDashboardConfig } = await import('../useDashboardConfig')

    expect(useDashboardConfig().scrollers.value).toEqual([
      { ...stored, id: '1', type: 'collection', label: 'Summer 2026', collectionId: 6 },
      { ...stored, id: '2', type: 'random', label: 'Random', order: 2 },
    ])
  })

  it('keeps shelves one to a row for a reader who arranged them before two to a row was the default', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([{ id: '1', type: 'random', enabled: true }]))
    const { useDashboardConfig } = await import('../useDashboardConfig')

    expect(useDashboardConfig().shelfLayout.value).toBe('wide')
  })

  it('clones the default config before applying mutations', async () => {
    const { DEFAULT_SCROLLERS, useDashboardConfig } = await import('../useDashboardConfig')
    const { scrollers, addScroller } = useDashboardConfig()

    expect(scrollers.value).toEqual(DEFAULT_SCROLLERS)
    expect(scrollers.value).not.toBe(DEFAULT_SCROLLERS)
    expect(DEFAULT_SCROLLERS.map((scroller) => [scroller.type, scroller.label, scroller.enabled, scroller.order])).toEqual([
      ['random', 'Discover Something New', true, 1],
      ['recently-added', 'Recently Added', true, 2],
      ['continue-reading', 'Continue Reading', true, 3],
      ['continue-listening', 'Continue Listening', true, 4],
      ['want-to-read', 'Want to Read', false, 5],
      ['up-next-in-series', 'Up Next in Series', false, 6],
    ])

    addScroller('smart-scope')

    expect(scrollers.value).toHaveLength(7)
    expect(DEFAULT_SCROLLERS).toHaveLength(6)
  })

  it('drops stored shelves of a type this client no longer has and never writes them back', async () => {
    const retired = { id: '7', type: 'retired-shelf', label: 'Retired', enabled: true, order: 2, limit: 20, rows: 1 }
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        scrollers: [{ id: '1', type: 'recently-added', label: 'Recently Added', enabled: true, order: 1, limit: 20, rows: 1 }, retired],
        shelfLayout: 'wide',
      }),
    )
    const { useDashboardConfig } = await import('../useDashboardConfig')
    const local = useDashboardConfig()

    expect(local.scrollers.value.map((scroller) => scroller.type)).toEqual(['recently-added'])
    local.saveScrollers(local.scrollers.value)
    expect(storedConfig().scrollers.map((scroller) => scroller.type)).toEqual(['recently-added'])

    localStorage.clear()
    vi.resetModules()
    signedIn({
      dashboardShelfConfig: {
        syncAcrossSessions: true,
        shelfLayout: 'wide',
        scrollers: [
          retired,
          { id: '2', type: 'random', label: 'Discover', enabled: true, order: 1, limit: 20, rows: 1 },
        ] as unknown as ScrollerConfig[],
      },
    })
    const synced = (await import('../useDashboardConfig')).useDashboardConfig()

    expect(synced.scrollers.value.map((scroller) => scroller.type)).toEqual(['random'])
    await synced.saveShelfSettings(synced.scrollers.value, 'wide')
    const body = JSON.parse(String(mocks.api.mock.calls[0]![1]?.body))
    expect(body.settings.dashboardShelfConfig.scrollers.map((scroller: ScrollerConfig) => scroller.type)).toEqual(['random'])
  })

  it('drops the shelves of deleted Smart Scopes, renames those of renamed ones, and leaves collections alone', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([
        { id: '1', type: 'recently-added', label: 'Recently Added', enabled: true, order: 1, limit: 20 },
        { id: '2', type: 'smart-scope', label: 'Unread', enabled: true, order: 2, limit: 20, smartScopeId: 41 },
        { id: '3', type: 'smart-scope', label: 'Favorites', enabled: true, order: 3, limit: 20, smartScopeId: 42 },
        { id: '4', type: 'collection', label: 'Summer', enabled: true, order: 4, limit: 20, collectionId: 41 },
        { id: '5', type: 'collection', label: 'Winter', enabled: true, order: 5, limit: 20, collectionId: 43 },
      ]),
    )

    const { useDashboardConfig } = await import('../useDashboardConfig')
    const { scrollers, reconcileListShelves } = useDashboardConfig()

    reconcileListShelves('smart-scope', [{ id: 42, name: ' Best of all ' }])

    expect(scrollers.value).toEqual([
      { id: '1', type: 'recently-added', label: 'Recently Added', enabled: true, order: 1, limit: 20, rows: 1 },
      { id: '3', type: 'smart-scope', label: 'Best of all', enabled: true, order: 2, limit: 20, rows: 1, smartScopeId: 42 },
      { id: '4', type: 'collection', label: 'Summer', enabled: true, order: 3, limit: 20, rows: 1, collectionId: 41 },
      { id: '5', type: 'collection', label: 'Winter', enabled: true, order: 4, limit: 20, rows: 1, collectionId: 43 },
    ])

    reconcileListShelves('collection', [{ id: 43, name: 'Winter' }])

    expect(scrollers.value.map((shelf) => shelf.label)).toEqual(['Recently Added', 'Best of all', 'Winter'])
    expect(storedConfig()).toEqual({ scrollers: scrollers.value, shelfLayout: 'wide' })
  })

  it('falls back to defaults when stored JSON is malformed', async () => {
    localStorage.setItem(STORAGE_KEY, '{bad json')

    const { DEFAULT_SCROLLERS, useDashboardConfig } = await import('../useDashboardConfig')
    const { scrollers } = useDashboardConfig()

    expect(scrollers.value).toEqual(DEFAULT_SCROLLERS)
  })

  it('normalizes saveScrollers input and reset clears local storage', async () => {
    const { DEFAULT_SCROLLERS, useDashboardConfig } = await import('../useDashboardConfig')
    const { scrollers, saveScrollers, reset } = useDashboardConfig()

    const malformedScrollers = [
      {
        id: '  ',
        type: 'recently-added',
        label: '   ',
        enabled: 'sometimes',
        order: 99,
        limit: 'oops',
      },
      {
        id: 17,
        type: 'smart-scope',
        label: '',
        enabled: 'true',
        order: 42,
        limit: 0,
        smartScopeId: 23,
      },
    ] as unknown as ScrollerConfig[]

    saveScrollers(malformedScrollers)

    expect(scrollers.value).toEqual([
      { id: '1', type: 'recently-added', label: 'Recently Added', enabled: true, order: 1, limit: 20, rows: 1 },
      { id: '17', type: 'smart-scope', label: 'Smart Scope', enabled: true, order: 2, limit: 20, rows: 1, smartScopeId: 23 },
    ])
    expect(storedConfig()).toEqual({ scrollers: scrollers.value, shelfLayout: 'two-columns' })

    reset()

    expect(scrollers.value).toEqual(DEFAULT_SCROLLERS)
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
  })

  it('uses the default label for up-next-in-series when a custom label is empty', async () => {
    const { useDashboardConfig } = await import('../useDashboardConfig')
    const { scrollers, saveScrollers } = useDashboardConfig()

    saveScrollers([
      {
        id: '12',
        type: 'up-next-in-series',
        label: '   ',
        enabled: true,
        order: 1,
        limit: 20,
        rows: 1,
      },
    ])

    expect(scrollers.value).toEqual([
      {
        id: '12',
        type: 'up-next-in-series',
        label: 'Up Next in Series',
        enabled: true,
        order: 1,
        limit: 20,
        rows: 1,
      },
    ])
  })

  it('keeps the place of a shelf among the cards, and only a place that can be one', async () => {
    const { useDashboardConfig } = await import('../useDashboardConfig')
    const { scrollers, saveScrollers } = useDashboardConfig()
    const shelf = { type: 'recently-added', label: 'Recently Added', enabled: true, order: 1, limit: 20, rows: 1 } as const

    saveScrollers([
      { ...shelf, id: '1', after: 0 },
      { ...shelf, id: '2', after: 4 },
      { ...shelf, id: '3', after: -1 },
      { ...shelf, id: '4', after: 1.5 },
    ])

    expect(scrollers.value.map((scroller) => scroller.after)).toEqual([0, 4, undefined, undefined])
  })

  it('tells shelves the reader chose from the defaults, and gives them back when asked', async () => {
    const { DEFAULT_SCROLLERS, useDashboardConfig } = await import('../useDashboardConfig')
    const { scrollers, shelfLayout, shelvesChosen, saveShelfSettings } = useDashboardConfig()
    expect(shelvesChosen.value).toBe(false)

    await saveShelfSettings([...scrollers.value].reverse(), 'wide')
    expect(shelvesChosen.value).toBe(true)

    await saveShelfSettings(null, 'two-columns')
    expect(shelvesChosen.value).toBe(false)
    expect(scrollers.value).toEqual(DEFAULT_SCROLLERS)
    expect(shelfLayout.value).toBe('two-columns')

    vi.resetModules()
    const reloaded = (await import('../useDashboardConfig')).useDashboardConfig()
    expect(reloaded.shelfLayout.value).toBe('two-columns')
    expect(reloaded.shelvesChosen.value).toBe(false)
  })

  it('persists the two-column shelf layout with the shelf configuration', async () => {
    const { SHELF_LAYOUT, useDashboardConfig } = await import('../useDashboardConfig')
    const { scrollers, shelfLayout, saveShelfSettings } = useDashboardConfig()

    saveShelfSettings(scrollers.value, SHELF_LAYOUT.TWO_COLUMNS)

    expect(shelfLayout.value).toBe(SHELF_LAYOUT.TWO_COLUMNS)
    expect(storedConfig()).toEqual({ scrollers: scrollers.value, shelfLayout: SHELF_LAYOUT.TWO_COLUMNS })
  })

  it('normalizes an unknown stored shelf layout to wide rows', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        scrollers: [{ id: '1', type: 'recently-added', label: 'Recently Added', enabled: true, order: 1, limit: 20 }],
        shelfLayout: 'unsupported-layout',
      }),
    )

    const { useDashboardConfig } = await import('../useDashboardConfig')
    const { shelfLayout } = useDashboardConfig()

    expect(shelfLayout.value).toBe('wide')
  })

  it('preserves and normalizes continue-listening and want-to-read shelves', async () => {
    const { useDashboardConfig } = await import('../useDashboardConfig')
    const { scrollers, saveScrollers } = useDashboardConfig()

    saveScrollers([
      {
        id: '21',
        type: 'continue-listening',
        label: '',
        enabled: 'true',
        order: 10,
        limit: '9',
      },
      {
        id: '22',
        type: 'want-to-read',
        label: 'Reading Queue',
        enabled: 'false',
        order: 11,
        limit: 12,
      },
    ] as unknown as ScrollerConfig[])

    expect(scrollers.value).toEqual([
      {
        id: '21',
        type: 'continue-listening',
        label: 'Continue Listening',
        enabled: true,
        order: 1,
        limit: 9,
        rows: 1,
      },
      {
        id: '22',
        type: 'want-to-read',
        label: 'Reading Queue',
        enabled: false,
        order: 2,
        limit: 12,
        rows: 1,
      },
    ])
  })

  it('defaults every shelf to a single row', async () => {
    const { DEFAULT_SCROLLERS, useDashboardConfig } = await import('../useDashboardConfig')
    const { scrollers, addScroller } = useDashboardConfig()

    expect(DEFAULT_SCROLLERS.map((scroller) => scroller.rows)).toEqual([1, 1, 1, 1, 1, 1])

    addScroller('random')

    expect(scrollers.value.at(-1)?.rows).toBe(1)
  })

  it('backfills a single row for configs stored before multi-row shelves', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        scrollers: [{ id: '1', type: 'recently-added', label: 'Recently Added', enabled: true, order: 1, limit: 20 }],
        shelfLayout: 'wide',
      }),
    )

    const { useDashboardConfig } = await import('../useDashboardConfig')
    const { scrollers } = useDashboardConfig()

    expect(scrollers.value[0]?.rows).toBe(1)
  })

  it('persists a configured row count and clamps it to the supported range', async () => {
    const { useDashboardConfig } = await import('../useDashboardConfig')
    const { scrollers, saveScrollers } = useDashboardConfig()

    saveScrollers([
      { id: '1', type: 'recently-added', label: 'Recently Added', enabled: true, order: 1, limit: 20, rows: 3 },
      { id: '2', type: 'random', label: 'Discover Something New', enabled: true, order: 2, limit: 20, rows: 9 },
      { id: '3', type: 'continue-reading', label: 'Continue Reading', enabled: true, order: 3, limit: 20, rows: 0 },
    ])

    expect(scrollers.value.map((scroller) => scroller.rows)).toEqual([3, 3, 1])
    expect(storedConfig().scrollers.map((scroller) => scroller.rows)).toEqual([3, 3, 1])
  })

  it('parses a stringified row count the way stored limits are parsed', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([{ id: '1', type: 'recently-added', label: 'Recently Added', enabled: true, order: 1, limit: 20, rows: '2' }]),
    )

    const { useDashboardConfig } = await import('../useDashboardConfig')
    const { scrollers } = useDashboardConfig()

    expect(scrollers.value[0]?.rows).toBe(2)
  })

  it('does not rewrite storage when the lists are the ones the shelves know', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([
        { id: '1', type: 'recently-added', label: 'Recently Added', enabled: true, order: 1, limit: 20 },
        { id: '2', type: 'smart-scope', label: 'Unread', enabled: true, order: 2, limit: 20, smartScopeId: 42 },
      ]),
    )

    const { useDashboardConfig } = await import('../useDashboardConfig')
    const { scrollers, reconcileListShelves } = useDashboardConfig()
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem')

    reconcileListShelves('smart-scope', [{ id: 42, name: 'Unread ' }])
    reconcileListShelves('collection', [])

    expect(scrollers.value).toEqual([
      { id: '1', type: 'recently-added', label: 'Recently Added', enabled: true, order: 1, limit: 20, rows: 1 },
      { id: '2', type: 'smart-scope', label: 'Unread', enabled: true, order: 2, limit: 20, rows: 1, smartScopeId: 42 },
    ])
    expect(setItemSpy).not.toHaveBeenCalled()

    setItemSpy.mockRestore()
  })
})
