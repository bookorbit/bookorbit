import { computed, type Ref } from 'vue'
import { useStorage } from '@vueuse/core'
import type { DiscoverSuggestion, DiscoverySource } from '@bookorbit/types'
import { useAuth } from '@/features/auth/composables/useAuth'

/** An Audible link means an audiobook and a Goodreads link a book, so the format is the site. */
export type DiscoveryFormat = 'all' | 'audio' | 'book'

export interface DiscoveryFilters {
  format: DiscoveryFormat
  /** 0 for any rating. */
  minRating: number
  skipSequels: boolean
}

const DEFAULTS: DiscoveryFilters = { format: 'all', minRating: 0, skipSequels: false }
export const DISCOVERY_MIN_RATINGS = [0, 3.5, 4, 4.5] as const

/** A later book in a series the site named: "1-3" and "0.5" still count as a way in. */
export function isSequel(item: Pick<DiscoverSuggestion, 'seriesIndex'>) {
  const index = Number.parseFloat(item.seriesIndex ?? '')
  return Number.isFinite(index) && index > 1
}

/** The Discover page's filters, kept on this device. They narrow what is loaded and never ask a site. */
export function useDiscoveryFilters(sources: Ref<DiscoverySource[]>) {
  const { user } = useAuth()
  const key = computed(() => `bookorbit:${user.value?.id ?? 'anonymous'}:discover-filters`)
  const filters = useStorage<DiscoveryFilters>(key, { ...DEFAULTS }, localStorage, { mergeDefaults: true })
  const formatShown = computed(() => sources.value.includes('audible') && sources.value.includes('goodreads'))
  const format = computed<DiscoveryFormat>(() => (formatShown.value ? filters.value.format : 'all'))
  const active = computed(() => format.value !== 'all' || filters.value.minRating > 0 || filters.value.skipSequels)

  function passes(item: DiscoverSuggestion) {
    if (format.value === 'audio' && !item.links.some((link) => link.source === 'audible')) return false
    if (format.value === 'book' && !item.links.some((link) => link.source === 'goodreads')) return false
    if (filters.value.minRating > 0 && (item.rating ?? 0) < filters.value.minRating) return false
    return !(filters.value.skipSequels && isSequel(item))
  }

  function reset() {
    filters.value = { ...DEFAULTS }
  }

  return { filters, formatShown, active, passes, reset }
}
