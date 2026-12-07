import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import type { AuthUser, ChartConfigEntry, StatisticsChartId } from '@bookorbit/types'

vi.mock('@/features/auth/composables/useAuth', () => ({
  useAuth: vi.fn<() => unknown>(),
}))

vi.mock('@/lib/api', () => ({
  api: vi.fn<() => unknown>(),
}))

vi.mock('vue-sonner', () => ({
  toast: { error: vi.fn<() => void>(), success: vi.fn<() => void>() },
}))

import { useAuth } from '@/features/auth/composables/useAuth'
import { api } from '@/lib/api'
import { toast } from 'vue-sonner'

const mockUseAuth = vi.mocked(useAuth)
const mockApi = vi.mocked(api)
const mockToast = vi.mocked(toast)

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
  mockUseAuth.mockReturnValue({ user: userRef } as unknown as ReturnType<typeof useAuth>)
  return { userRef }
}

/** Chart ids saved by builds before My Reading was rebuilt; settings still hold them. */
const RETIRED_USER_CHART_IDS = ['reading-heatmap', 'reading-source-distribution', 'peak-reading-hours', 'session-archetypes']

/** Library Stats chart ids saved before the tab was rebuilt. */
const RETIRED_LIBRARY_CHART_IDS = [
  'library-integrity-gauge',
  'format-distribution',
  'top-authors',
  'books-added-over-time',
  'publication-year-timeline',
]

function chartEntries(ids: string[]): ChartConfigEntry[] {
  return ids.map((id, order) => ({ id: id as StatisticsChartId, order, visible: true }))
}

describe('useStatisticsConfig - persist', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.useFakeTimers()
    mockApi.mockResolvedValue(new Response(null, { status: 200 }))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('sends settings to PATCH /api/v1/users/me/settings', async () => {
    setupAuth()

    const { useStatisticsConfig } = await import('./useStatisticsConfig')
    const { init, toggleVisibility } = useStatisticsConfig()
    init()

    toggleVisibility('library-formats')
    await vi.advanceTimersByTimeAsync(700)
    await flushPromises()

    expect(mockApi).toHaveBeenCalledWith(
      '/api/v1/users/me/settings',
      expect.objectContaining({
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
      }),
    )

    const body = JSON.parse((mockApi.mock.calls[0]![1] as { body: string }).body)
    expect(body).toHaveProperty('settings.statisticsConfig')
    expect(body.settings.statisticsConfig).toHaveProperty('charts')
    expect(body.settings.statisticsConfig).toHaveProperty('filters')
  })

  it('keeps a library choice when Statistics is opened again before a reload', async () => {
    const { userRef } = setupAuth()

    const { useStatisticsConfig } = await import('./useStatisticsConfig')
    const first = useStatisticsConfig()
    first.init()
    first.setLibraryFilter([3])

    const again = useStatisticsConfig()
    again.init()

    expect(again.filters.value.libraryIds).toEqual([3])
    expect(userRef.value?.settings?.statisticsConfig?.filters.libraryIds).toEqual([3])
  })

  it('shows error toast when API call throws', async () => {
    setupAuth()
    mockApi.mockRejectedValueOnce(new Error('network error'))

    const { useStatisticsConfig } = await import('./useStatisticsConfig')
    const { init, toggleVisibility } = useStatisticsConfig()
    init()

    toggleVisibility('library-formats')
    await vi.advanceTimersByTimeAsync(700)
    await flushPromises()

    expect(mockToast.error).toHaveBeenCalledWith('Failed to save chart configuration')
  })

  it('drops retired My Reading chart ids and adds the new cards in their default order', async () => {
    setupAuth({
      statisticsConfig: {
        charts: chartEntries(['library-formats', ...RETIRED_USER_CHART_IDS]),
      },
    })

    const { useStatisticsConfig } = await import('./useStatisticsConfig')
    const { DEFAULT_USER_CHART_ORDER } = await import('@bookorbit/types')
    const { init, orderedUserCharts, orderedLibraryCharts } = useStatisticsConfig()
    init()

    expect(orderedUserCharts.value.map((chart) => chart.id)).toEqual(DEFAULT_USER_CHART_ORDER)
    expect(orderedUserCharts.value.every((chart) => chart.visible)).toBe(true)
    expect(orderedLibraryCharts.value[0]?.id).toBe('library-formats')
  })

  it('replaces the retired Library Stats charts with the band and the new cards, hidden ones staying hidden', async () => {
    setupAuth({
      statisticsConfig: {
        charts: [
          ...chartEntries(RETIRED_LIBRARY_CHART_IDS),
          { id: 'library-growth', order: RETIRED_LIBRARY_CHART_IDS.length, visible: false },
          ...chartEntries(['reading-year']).map((entry) => ({ ...entry, order: RETIRED_LIBRARY_CHART_IDS.length + 1 })),
        ],
      },
    })

    const { useStatisticsConfig } = await import('./useStatisticsConfig')
    const { DEFAULT_LIBRARY_CHART_ORDER } = await import('@bookorbit/types')
    const { init, orderedLibraryCharts, visibleLibraryCharts } = useStatisticsConfig()
    init()

    const ids = orderedLibraryCharts.value.map((chart) => chart.id)
    expect(ids).toEqual(['library-growth', ...DEFAULT_LIBRARY_CHART_ORDER.filter((id) => id !== 'library-growth')])
    expect(visibleLibraryCharts.value.map((chart) => chart.id)).toEqual(DEFAULT_LIBRARY_CHART_ORDER.filter((id) => id !== 'library-growth'))
  })

  it('resets Library Stats to the band, Metadata health first and How it grew last', async () => {
    setupAuth()

    const { useStatisticsConfig } = await import('./useStatisticsConfig')
    const { DEFAULT_LIBRARY_CHART_ORDER } = await import('@bookorbit/types')
    const { init, resetToDefaults, toggleVisibility, orderedLibraryCharts } = useStatisticsConfig()
    init()
    toggleVisibility('metadata-health')
    resetToDefaults()

    expect(orderedLibraryCharts.value.map((chart) => chart.id)).toEqual(DEFAULT_LIBRARY_CHART_ORDER)
    expect(orderedLibraryCharts.value.every((chart) => chart.visible)).toBe(true)
  })
})
