import { computed, onScopeDispose, ref, watch } from 'vue'
import { WIDGET_TYPES, type GetStartedWidgetData, type WidgetType } from '@bookorbit/types'

import { useAuth } from '@/features/auth/composables/useAuth'
import { fetchGetStarted } from '../api/dashboard-widget.api'
import { useWidgetData } from './useWidgetData'

const STORAGE_KEY = 'bookorbit:dashboard:start'
/** How long a first visit waits to hear what is empty before it draws every card. */
const PATIENCE_MS = 1_500

type Known = Pick<GetStartedWidgetData, 'waiting' | 'openBooks'>

const NOTHING_WAITING: Known = { waiting: [], openBooks: { reading: Number.POSITIVE_INFINITY, listening: Number.POSITIVE_INFINITY } }

function remembered(userId: number | undefined): Known | null {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as (Known & { userId: number }) | null
    if (!stored || stored.userId !== userId || !Array.isArray(stored.waiting)) return null
    const { reading, listening } = stored.openBooks ?? {}
    if (typeof reading !== 'number' || typeof listening !== 'number') return null
    return { waiting: stored.waiting.filter((type) => WIDGET_TYPES.includes(type)), openBooks: { reading, listening } }
  } catch {
    return null
  }
}

/**
 * Which cards would come up empty, and the first steps still ahead of a new reader. The last answer
 * is kept on the device, so the page opens in its final shape instead of closing gaps as it loads.
 */
export function useDashboardStart() {
  const { user } = useAuth()
  const { data, error, refresh } = useWidgetData(fetchGetStarted)

  const memory = remembered(user.value?.id)
  const gaveUp = ref(false)
  const timer = setTimeout(() => (gaveUp.value = true), PATIENCE_MS)
  onScopeDispose(() => clearTimeout(timer))

  watch(data, (start) => {
    if (!start || !user.value) return
    const { waiting, openBooks } = start
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ userId: user.value.id, waiting, openBooks }))
  })

  const known = computed<Known | null>(() => data.value ?? memory ?? (gaveUp.value || error.value ? NOTHING_WAITING : null))

  return {
    /** False until there is an answer, or no point in waiting for one. */
    isKnown: computed(() => known.value !== null),
    waiting: computed<ReadonlySet<WidgetType>>(() => new Set(known.value?.waiting ?? [])),
    openBooks: computed(() => (known.value ?? NOTHING_WAITING).openBooks),
    steps: computed(() => data.value?.steps ?? []),
    refresh,
  }
}
