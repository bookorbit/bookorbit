import { computed } from 'vue'

import type { DashboardConfig } from '@bookorbit/types'
import { api } from '@/lib/api'
import { useAuth } from '@/features/auth/composables/useAuth'
import { DEFAULT_WIDGETS, normalizeWidgets, type DashboardWidgetConfig } from '../lib/widget-lineup'

function normalizeLibraryIds(raw: unknown): number[] | null {
  if (!Array.isArray(raw)) return null
  const libraryIds = [...new Set(raw.filter((id): id is number => Number.isSafeInteger(id) && id > 0))]
  return libraryIds.length > 0 ? libraryIds : null
}

function withLibraryIds(config: DashboardConfig, libraryIds: readonly number[] | null): DashboardConfig {
  const { libraryIds: _ignored, ...rest } = config
  const normalized = normalizeLibraryIds(libraryIds)
  return normalized ? { ...rest, libraryIds: normalized } : rest
}

export function useDashboardWidgets() {
  const { user, me } = useAuth()

  const dashboardConfig = computed<DashboardConfig>(() => {
    return (user.value?.settings?.dashboardConfig as DashboardConfig) ?? {}
  })

  const widgets = computed<DashboardWidgetConfig[]>(() => {
    return normalizeWidgets(dashboardConfig.value.widgets)
  })

  /** Whether the reader ever arranged the cards. Until then they come and go with what there is to show. */
  const widgetsChosen = computed(() => Array.isArray(dashboardConfig.value.widgets) && dashboardConfig.value.widgets.length > 0)

  const enabledWidgets = computed(() => widgets.value.filter((w) => w.enabled).sort((a, b) => a.order - b.order))

  const readingGoal = computed(() => dashboardConfig.value.readingGoal ?? null)

  const libraryIds = computed<number[] | null>(() => normalizeLibraryIds(dashboardConfig.value.libraryIds))

  async function saveConfig(updatedConfig: DashboardConfig, failureMessage: string): Promise<void> {
    const res = await api('/api/v1/users/me/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ settings: { dashboardConfig: updatedConfig } }),
    })
    if (!res.ok) throw new Error(`${failureMessage}: ${res.status}`)
    await me()
  }

  async function saveWidgets(newWidgets: DashboardWidgetConfig[], nextLibraryIds: readonly number[] | null = libraryIds.value): Promise<void> {
    const normalized = normalizeWidgets(newWidgets)
    const updatedConfig = withLibraryIds(
      {
        ...dashboardConfig.value,
        widgets: normalized,
      },
      nextLibraryIds,
    )

    await saveConfig(updatedConfig, 'Failed to save widgets')
  }

  /** Gives the cards back to the defaults. */
  async function resetWidgets(nextLibraryIds: readonly number[] | null = libraryIds.value): Promise<void> {
    const { widgets: _dropped, ...rest } = dashboardConfig.value
    await saveConfig(withLibraryIds(rest, nextLibraryIds), 'Failed to reset widgets')
  }

  async function closeGetStarted(): Promise<void> {
    await saveConfig({ ...dashboardConfig.value, getStartedClosed: true }, 'Failed to close the first steps')
  }

  async function saveLibraryScope(nextLibraryIds: readonly number[] | null): Promise<void> {
    await saveConfig(withLibraryIds(dashboardConfig.value, nextLibraryIds), 'Failed to save dashboard libraries')
  }

  async function saveReadingGoal(goalBooks: number): Promise<void> {
    const updatedConfig: DashboardConfig = {
      ...dashboardConfig.value,
      readingGoal: goalBooks,
    }

    await saveConfig(updatedConfig, 'Failed to save reading goal')
  }

  return {
    widgets,
    widgetsChosen,
    isGetStartedClosed: computed(() => dashboardConfig.value.getStartedClosed === true),
    enabledWidgets,
    readingGoal,
    libraryIds,
    saveWidgets,
    resetWidgets,
    closeGetStarted,
    saveLibraryScope,
    saveReadingGoal,
    DEFAULT_WIDGETS,
  }
}
