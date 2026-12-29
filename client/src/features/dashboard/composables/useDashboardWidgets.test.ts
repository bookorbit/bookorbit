import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import type { AuthUser } from '@bookorbit/types'

vi.mock('@/features/auth/composables/useAuth', () => ({
  useAuth: vi.fn<() => unknown>(),
}))

vi.mock('@/lib/api', () => ({
  api: vi.fn<() => unknown>(),
}))

import { useAuth } from '@/features/auth/composables/useAuth'
import { api } from '@/lib/api'
import { DASHBOARD_WIDGET_TYPES, type DashboardWidgetConfig } from '../lib/widget-lineup'
import { useDashboardWidgets } from './useDashboardWidgets'

const mockUseAuth = vi.mocked(useAuth)
const mockApi = vi.mocked(api)

function makeUser(settings: Record<string, unknown> = {}): AuthUser {
  return {
    id: 1,
    username: 'tester',
    name: 'Tester',
    email: undefined,
    active: true,
    isSuperuser: false,
    isDefaultPassword: false,
    settings,
    avatarUrl: null,
    provisioningMethod: 'local',
    permissions: [],
  }
}

function setupAuth(settings: Record<string, unknown> = {}) {
  const userRef = ref<AuthUser | null>(makeUser(settings))
  const me = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
  mockUseAuth.mockReturnValue({ user: userRef, me } as unknown as ReturnType<typeof useAuth>)
  return { userRef, me }
}

describe('useDashboardWidgets', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mockApi.mockResolvedValue(new Response(null, { status: 200 }))
  })

  describe('widgets', () => {
    it('returns default widgets when user has no dashboardConfig', () => {
      setupAuth()
      const { widgets } = useDashboardWidgets()

      expect(widgets.value.map((widget) => widget.type)).toEqual(DASHBOARD_WIDGET_TYPES)
      expect(widgets.value[0]).toMatchObject({ type: 'currently-reading', enabled: true })
      expect(widgets.value.filter((widget) => !widget.enabled).map((widget) => widget.type)).toEqual([
        'monthly-challenge',
        'where-were-we',
        'on-its-way',
      ])
    })

    it('returns user-saved widgets first, then appends any missing types', () => {
      const widgets: DashboardWidgetConfig[] = [
        { id: 'a', type: 'your-week', enabled: true, order: 1 },
        { id: 'b', type: 'reading-goal', enabled: false, order: 2 },
      ]
      setupAuth({ dashboardConfig: { widgets } })
      const { widgets: result } = useDashboardWidgets()

      expect(result.value).toHaveLength(DASHBOARD_WIDGET_TYPES.length)
      expect(result.value[0]!.type).toBe('your-week')
      expect(result.value[1]).toMatchObject({ type: 'reading-goal', enabled: false })
      const appendedTypes = result.value.slice(2).map((w) => w.type)
      expect(appendedTypes).toContain('currently-reading')
      expect(appendedTypes).toContain('reading-streak')
    })

    it('falls back to defaults when widgets array is empty', () => {
      setupAuth({ dashboardConfig: { widgets: [] } })
      const { widgets } = useDashboardWidgets()

      expect(widgets.value).toHaveLength(DASHBOARD_WIDGET_TYPES.length)
    })

    it('filters out widgets with invalid types and appends all valid defaults', () => {
      setupAuth({
        dashboardConfig: {
          widgets: [
            { id: '1', type: 'invalid-type', enabled: true, order: 1 },
            { id: '2', type: 'reading-goal', enabled: true, order: 2 },
            { id: '3', type: 'currently-reading', enabled: true, order: 3 },
          ],
        },
      })
      const { widgets } = useDashboardWidgets()

      expect(widgets.value).toHaveLength(DASHBOARD_WIDGET_TYPES.length)
      expect(widgets.value[0]!.type).toBe('reading-goal')
    })

    it('normalizes missing enabled field to true', () => {
      setupAuth({
        dashboardConfig: {
          widgets: [{ id: '1', type: 'reading-goal' }],
        },
      })
      const { widgets } = useDashboardWidgets()

      const goal = widgets.value.find((w) => w.type === 'reading-goal')!
      expect(goal.enabled).toBe(true)
    })
  })

  it('knows a layout the reader chose from one that still follows the defaults', () => {
    setupAuth()
    expect(useDashboardWidgets().widgetsChosen.value).toBe(false)
    setupAuth({ dashboardConfig: { widgets: [{ id: 'a', type: 'your-week', enabled: true, order: 1 }] } })
    expect(useDashboardWidgets().widgetsChosen.value).toBe(true)
  })

  describe('enabledWidgets', () => {
    it('returns only enabled widgets sorted by order', () => {
      const widgetsList: DashboardWidgetConfig[] = DASHBOARD_WIDGET_TYPES.map((type, index) => ({
        id: String(index + 1),
        type,
        enabled: type === 'currently-reading' || type === 'reading-streak',
        order: index + 1,
      }))
      setupAuth({ dashboardConfig: { widgets: widgetsList } })
      const { enabledWidgets } = useDashboardWidgets()

      expect(enabledWidgets.value).toHaveLength(2)
      expect(enabledWidgets.value[0]!.type).toBe('currently-reading')
      expect(enabledWidgets.value[1]!.type).toBe('reading-streak')
    })
  })

  describe('readingGoal', () => {
    it('returns null when no reading goal is set', () => {
      setupAuth()
      const { readingGoal } = useDashboardWidgets()

      expect(readingGoal.value).toBeNull()
    })

    it('returns the reading goal when set', () => {
      setupAuth({ dashboardConfig: { readingGoal: 24 } })
      const { readingGoal } = useDashboardWidgets()

      expect(readingGoal.value).toBe(24)
    })
  })

  describe('libraryIds', () => {
    it('uses null for all libraries and normalizes a saved explicit selection', () => {
      setupAuth()
      expect(useDashboardWidgets().libraryIds.value).toBeNull()

      setupAuth({ dashboardConfig: { libraryIds: [5, 2, 5, 0, 1.5] } })
      expect(useDashboardWidgets().libraryIds.value).toEqual([5, 2])
    })

    it('saves an explicit selection while preserving other dashboard settings', async () => {
      const { me } = setupAuth({ dashboardConfig: { readingGoal: 12, widgets: [] } })
      const { saveLibraryScope } = useDashboardWidgets()

      await saveLibraryScope([8, 3, 8])

      const body = JSON.parse((mockApi.mock.calls[0]![1] as { body: string }).body)
      expect(body.settings.dashboardConfig).toEqual({ readingGoal: 12, widgets: [], libraryIds: [8, 3] })
      expect(me).toHaveBeenCalledOnce()
    })

    it('removes libraryIds when switching back to all libraries', async () => {
      setupAuth({ dashboardConfig: { readingGoal: 12, libraryIds: [8] } })
      const { saveLibraryScope } = useDashboardWidgets()

      await saveLibraryScope(null)

      const body = JSON.parse((mockApi.mock.calls[0]![1] as { body: string }).body)
      expect(body.settings.dashboardConfig).toEqual({ readingGoal: 12 })
    })
  })

  describe('saveWidgets', () => {
    it('calls PATCH /api/v1/users/me/settings with read-modify-write pattern, appending missing types', async () => {
      const { me } = setupAuth({ dashboardConfig: { readingGoal: 12, widgets: [] } })
      const { saveWidgets } = useDashboardWidgets()

      const newWidgets: DashboardWidgetConfig[] = [
        { id: '1', type: 'reading-goal', enabled: true, order: 1 },
        { id: '2', type: 'currently-reading', enabled: true, order: 2 },
      ]
      await saveWidgets(newWidgets)

      expect(mockApi).toHaveBeenCalledWith('/api/v1/users/me/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: expect.any(String),
      })

      const body = JSON.parse((mockApi.mock.calls[0]![1] as { body: string }).body)
      expect(body.settings.dashboardConfig.readingGoal).toBe(12)
      expect(body.settings.dashboardConfig.widgets).toHaveLength(DASHBOARD_WIDGET_TYPES.length)
      expect(body.settings.dashboardConfig.widgets[0].type).toBe('reading-goal')
      expect(me).toHaveBeenCalled()
    })

    it('saves widgets and a changed library scope atomically', async () => {
      setupAuth({ dashboardConfig: { readingGoal: 12, libraryIds: [1] } })
      const { saveWidgets } = useDashboardWidgets()

      await saveWidgets([{ id: '1', type: 'reading-goal', enabled: true, order: 1 }], [2])

      const body = JSON.parse((mockApi.mock.calls[0]![1] as { body: string }).body)
      expect(body.settings.dashboardConfig.libraryIds).toEqual([2])
      expect(body.settings.dashboardConfig.widgets).toHaveLength(DASHBOARD_WIDGET_TYPES.length)
    })

    it('throws if API returns non-ok response', async () => {
      mockApi.mockResolvedValueOnce(new Response(null, { status: 500 }))
      setupAuth({})
      const { saveWidgets } = useDashboardWidgets()

      await expect(saveWidgets([])).rejects.toThrow('500')
    })
  })

  describe('saveReadingGoal', () => {
    it('calls PATCH /api/v1/users/me/settings and preserves existing widgets', async () => {
      const existingWidgets: DashboardWidgetConfig[] = [{ id: '1', type: 'reading-goal', enabled: true, order: 1 }]
      const { me } = setupAuth({ dashboardConfig: { widgets: existingWidgets } })
      const { saveReadingGoal } = useDashboardWidgets()

      await saveReadingGoal(30)

      expect(mockApi).toHaveBeenCalledWith('/api/v1/users/me/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: expect.any(String),
      })
      const body = JSON.parse((mockApi.mock.calls[0]![1] as { body: string }).body)
      expect(body.settings.dashboardConfig.readingGoal).toBe(30)
      expect(body.settings.dashboardConfig.widgets).toEqual(existingWidgets)
      expect(me).toHaveBeenCalled()
    })

    it('throws if API returns non-ok response', async () => {
      mockApi.mockResolvedValueOnce(new Response(null, { status: 403 }))
      setupAuth({})
      const { saveReadingGoal } = useDashboardWidgets()

      await expect(saveReadingGoal(12)).rejects.toThrow('403')
    })
  })
})
