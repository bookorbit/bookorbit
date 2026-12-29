import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import type { AuthUser } from '@bookorbit/types'

const user = ref<Partial<AuthUser> | null>(null)
const meMock = vi.fn<() => Promise<void>>()
const apiMock = vi.fn<(...args: unknown[]) => Promise<{ ok: boolean }>>()

vi.mock('@/features/auth/composables/useAuth', () => ({
  useAuth: () => ({ user, me: meMock }),
}))

vi.mock('@/lib/api', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}))

async function loadModule() {
  return import('../useSidebarPrefs')
}

describe('useSidebarPrefs', () => {
  beforeEach(async () => {
    vi.resetModules()
    vi.clearAllMocks()
    localStorage.clear()
    apiMock.mockResolvedValue({ ok: true })
    meMock.mockResolvedValue(undefined)
    user.value = { id: 7, settings: {} }
  })

  describe('parseSidebarConfig', () => {
    it('falls back to open sections at the default cap for an absent config', async () => {
      const { parseSidebarConfig } = await loadModule()

      expect(parseSidebarConfig(undefined)).toEqual({
        reading: { open: true },
        browse: { open: true },
        libraries: { open: true, cap: 8 },
        smartScopes: { open: true, cap: 8 },
        collections: { open: true, cap: 8 },
      })
    })

    it.each([null, 'nonsense', 42, { sections: 'nope' }])('ignores the malformed config %s', async (raw) => {
      const { parseSidebarConfig, clampCap } = await loadModule()

      expect(parseSidebarConfig(raw).libraries).toEqual({ open: true, cap: clampCap(undefined) })
    })

    it('clamps caps outside the allowed set and coerces open to a boolean', async () => {
      const { parseSidebarConfig } = await loadModule()

      const parsed = parseSidebarConfig({
        sections: {
          libraries: { open: false, cap: 7 },
          smartScopes: { open: 'yes', cap: 'all' },
          collections: { open: false, cap: 20 },
        },
      })

      expect(parsed.libraries).toEqual({ open: false, cap: 8 })
      expect(parsed.smartScopes).toEqual({ open: true, cap: 'all' })
      expect(parsed.collections).toEqual({ open: false, cap: 20 })
    })

    it('keeps no cap on a section that has no entity list to bound', async () => {
      const { parseSidebarConfig } = await loadModule()

      expect(parseSidebarConfig({ sections: { browse: { open: false, cap: 20 } } }).browse).toEqual({ open: false })
    })

    it('drops stored sections this client no longer has', async () => {
      const { parseSidebarConfig } = await loadModule()

      const parsed = parseSidebarConfig({
        sections: {
          libraries: { open: false, cap: 12 },
          retiredSection: { open: false, cap: 5 },
          otherRetiredSection: { open: true, cap: 8 },
        },
      })

      expect(Object.keys(parsed)).toEqual(['reading', 'browse', 'libraries', 'smartScopes', 'collections'])
      expect(parsed.libraries).toEqual({ open: false, cap: 12 })
    })
  })

  describe('parseSidebarLayout', () => {
    it.each([undefined, null, 'nonsense', 42, []])('falls back to the stock layout for %s', async (raw) => {
      const { parseSidebarLayout } = await loadModule()

      expect(parseSidebarLayout(raw)).toEqual({ hidden: [], groupOrder: [], rowOrder: {}, primaryStyle: 'list', groupStyles: {} })
    })

    it.each([
      ['icons', 'icons'],
      ['list', 'list'],
      ['grid', 'list'],
      [1, 'list'],
      [undefined, 'list'],
    ])('reads primaryStyle %s as %s', async (stored, expected) => {
      const { parseSidebarLayout } = await loadModule()

      expect(parseSidebarLayout({ primaryStyle: stored }).primaryStyle).toBe(expected)
    })

    it('keeps group styles only for groups that offer icons, with a known style', async () => {
      const { parseSidebarLayout } = await loadModule()

      expect(parseSidebarLayout({ groupStyles: { reading: 'icons', browse: 'icons', libraries: 'icons' } }).groupStyles).toEqual({
        browse: 'icons',
        reading: 'icons',
      })
      expect(parseSidebarLayout({ groupStyles: { reading: 'grid' } }).groupStyles).toEqual({})
      expect(parseSidebarLayout({ groupStyles: 'icons' }).groupStyles).toEqual({})
    })

    it('keeps string ids only, once each', async () => {
      const { parseSidebarLayout } = await loadModule()

      expect(
        parseSidebarLayout({
          hidden: ['series', 7, null, 'series', '', 'annotations'],
          groupOrder: 'reading',
          rowOrder: { browse: ['series', 'authors', false], reading: 'statistics' },
        }),
      ).toEqual({
        hidden: ['series', 'annotations'],
        groupOrder: [],
        rowOrder: { browse: ['series', 'authors'], reading: [] },
        primaryStyle: 'list',
        groupStyles: {},
      })
    })

    it('bounds what it keeps from an oversized payload', async () => {
      const { parseSidebarLayout } = await loadModule()

      const parsed = parseSidebarLayout({ hidden: Array.from({ length: 500 }, (_, index) => `row-${index}`).concat('x'.repeat(65)) })

      expect(parsed.hidden).toHaveLength(200)
      expect(parsed.hidden).not.toContain('x'.repeat(65))
    })
  })

  describe('clampCap', () => {
    it.each([5, 8, 12, 20, 'all'])('keeps the allowed cap %s', async (cap) => {
      const { clampCap } = await loadModule()

      expect(clampCap(cap)).toBe(cap)
    })

    it.each([0, 7, -1, 'lots', null, undefined])('replaces the invalid cap %s with the default', async (cap) => {
      const { clampCap } = await loadModule()

      expect(clampCap(cap)).toBe(8)
    })
  })

  describe('device-local keys', () => {
    it('scopes reads and writes to the signed-in user', async () => {
      const { useSidebarPrefs } = await loadModule()
      const { readDeviceValue, writeDeviceValue } = useSidebarPrefs()

      writeDeviceValue('width', 320)

      expect(localStorage.getItem('bookorbit:u7:sidebar:width')).toBe('320')
      expect(readDeviceValue('width', 256)).toBe(320)
    })

    it('keeps two accounts in one browser separate', async () => {
      const { useSidebarPrefs } = await loadModule()
      useSidebarPrefs().writeDeviceValue('collapsed', true)

      user.value = { id: 9, settings: {} }
      await nextTick()

      expect(useSidebarPrefs().readDeviceValue('collapsed', false)).toBe(false)
    })
  })

  describe('account-scoped section state', () => {
    it('hydrates sections from the signed-in user settings', async () => {
      user.value = {
        id: 7,
        settings: { sidebarConfig: { sections: { libraries: { open: false, cap: 12 } } } } as AuthUser['settings'],
      }

      const { useSidebarPrefs } = await loadModule()
      const { sections } = useSidebarPrefs()
      await nextTick()

      expect(sections.libraries).toEqual({ open: false, cap: 12 })
    })

    it('persists a section change through PATCH /users/me/settings', async () => {
      vi.useFakeTimers()
      const { useSidebarPrefs } = await loadModule()
      const { toggleSection, setSectionCap } = useSidebarPrefs()
      await nextTick()

      toggleSection('collections')
      setSectionCap('collections', 20)
      await vi.advanceTimersByTimeAsync(1000)

      expect(apiMock).toHaveBeenCalledTimes(1)
      expect(apiMock).toHaveBeenCalledWith(
        '/api/v1/users/me/settings',
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify({
            settings: {
              sidebarConfig: {
                sections: {
                  reading: { open: true },
                  browse: { open: true },
                  libraries: { open: true, cap: 8 },
                  smartScopes: { open: true, cap: 8 },
                  collections: { open: false, cap: 20 },
                },
              },
              sidebarLayout: { hidden: [], groupOrder: [], rowOrder: {}, primaryStyle: 'list', groupStyles: {} },
            },
          }),
        }),
      )
      vi.useRealTimers()
    })

    it('persists a layout change in its own settings key', async () => {
      vi.useFakeTimers()
      const { useSidebarPrefs } = await loadModule()
      const { layout } = useSidebarPrefs()
      await nextTick()

      layout.hidden = ['series']
      layout.groupOrder = ['reading', 'browse']
      layout.primaryStyle = 'icons'
      layout.groupStyles = { reading: 'icons' }
      await vi.advanceTimersByTimeAsync(1000)

      expect(apiMock).toHaveBeenCalledTimes(1)
      const [, init] = apiMock.mock.calls[0] as [string, { body: string }]
      const body = JSON.parse(init.body)
      expect(body.settings.sidebarLayout).toEqual({
        hidden: ['series'],
        groupOrder: ['reading', 'browse'],
        rowOrder: {},
        primaryStyle: 'icons',
        groupStyles: { reading: 'icons' },
      })
      vi.useRealTimers()
    })

    it('hydrates the layout from the signed-in user settings', async () => {
      user.value = {
        id: 7,
        settings: {
          sidebarLayout: {
            hidden: ['annotations'],
            groupOrder: ['reading'],
            rowOrder: { browse: ['series', 'authors'] },
            primaryStyle: 'icons',
            groupStyles: { reading: 'icons' },
          },
        },
      }

      const { useSidebarPrefs } = await loadModule()
      const { layout } = useSidebarPrefs()
      await nextTick()

      expect(layout).toEqual({
        hidden: ['annotations'],
        groupOrder: ['reading'],
        rowOrder: { browse: ['series', 'authors'] },
        primaryStyle: 'icons',
        groupStyles: { reading: 'icons' },
      })
    })

    it('rejects a cap outside the allowed set', async () => {
      const { useSidebarPrefs } = await loadModule()
      const { sections, setSectionCap } = useSidebarPrefs()
      await nextTick()

      setSectionCap('libraries', 7 as never)

      expect(sections.libraries.cap).toBe(8)
    })
  })

  describe('legacy migration', () => {
    it('seeds section state from the unscoped keys and removes them', async () => {
      vi.useFakeTimers()
      localStorage.setItem('bookorbit:sidebar:libraries', 'false')
      localStorage.setItem('bookorbit:sidebar:smart-scopes', 'true')
      localStorage.setItem('bookorbit:sidebar:collections', 'false')

      const { useSidebarPrefs } = await loadModule()
      const { sections } = useSidebarPrefs()
      await nextTick()

      expect(sections.browse.open).toBe(true)
      expect(sections.libraries.open).toBe(false)
      expect(sections.smartScopes.open).toBe(true)
      expect(sections.collections.open).toBe(false)
      expect(localStorage.getItem('bookorbit:sidebar:libraries')).toBeNull()
      expect(localStorage.getItem('bookorbit:sidebar:smart-scopes')).toBeNull()
      expect(localStorage.getItem('bookorbit:sidebar:collections')).toBeNull()

      await vi.advanceTimersByTimeAsync(1000)
      expect(apiMock).toHaveBeenCalledTimes(1)
      vi.useRealTimers()
    })

    it('moves the unscoped width to the user-scoped key', async () => {
      localStorage.setItem('bookorbit:sidebar:width', '312')

      const { useSidebarPrefs } = await loadModule()
      useSidebarPrefs()
      await nextTick()

      expect(localStorage.getItem('bookorbit:u7:sidebar:width')).toBe('312')
      expect(localStorage.getItem('bookorbit:sidebar:width')).toBeNull()
    })

    it('does not overwrite an existing user-scoped width', async () => {
      localStorage.setItem('bookorbit:sidebar:width', '312')
      localStorage.setItem('bookorbit:u7:sidebar:width', '400')

      const { useSidebarPrefs } = await loadModule()
      useSidebarPrefs()
      await nextTick()

      expect(localStorage.getItem('bookorbit:u7:sidebar:width')).toBe('400')
    })
  })
})
