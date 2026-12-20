import { computed, type Ref } from 'vue'
import { useStorage } from '@vueuse/core'
import type { DiscoverSuggestion, DiscoverySource } from '@bookorbit/types'
import { useAuth } from '@/features/auth/composables/useAuth'
import { discoverySiteRatings } from '../lib/sources'

/** An Audible link means an audiobook and a Goodreads link a book, so the format is the site. */
export type DiscoveryFormat = 'all' | 'audio' | 'book'
export const DISCOVERY_RATING_MATCH_MODES = ['available', 'all', 'any'] as const
type DiscoveryRatingMatch = (typeof DISCOVERY_RATING_MATCH_MODES)[number]

export interface DiscoveryFilters {
  format: DiscoveryFormat
  minRatings?: Partial<Record<DiscoverySource, number>>
  minRating?: number
  ratingSource?: DiscoverySource | null
  ratingMatch: DiscoveryRatingMatch
  skipSequels: boolean
}

const DEFAULTS: DiscoveryFilters = { format: 'all', ratingMatch: 'available', skipSequels: false }
const RATING_SOURCE_ORDER: readonly DiscoverySource[] = ['goodreads', 'audible']

/** A later book in a series the site named: "1-3" and "0.5" still count as a way in. */
export function isSequel(item: Pick<DiscoverSuggestion, 'seriesIndex'>) {
  const index = Number.parseFloat(item.seriesIndex ?? '')
  return Number.isFinite(index) && index > 1
}

/** The Discover page's filters, kept on this device. They narrow what is loaded and never ask a site. */
export function useDiscoveryFilters(sources: Ref<DiscoverySource[]>, suggestions: Ref<DiscoverSuggestion[]>) {
  const { user } = useAuth()
  const key = computed(() => `bookorbit:${user.value?.id ?? 'anonymous'}:discover-filters`)
  const filters = useStorage<DiscoveryFilters>(key, { ...DEFAULTS }, localStorage, { mergeDefaults: true })
  const formatShown = computed(() => sources.value.includes('audible') && sources.value.includes('goodreads'))
  const format = computed<DiscoveryFormat>(() => (formatShown.value ? filters.value.format : 'all'))
  const ratingSources = computed(() => {
    if (sources.value.length) return RATING_SOURCE_ORDER.filter((source) => sources.value.includes(source))
    // Older servers can omit the sites from status. Their suggestions still identify the links.
    const linked = new Set(suggestions.value.flatMap((item) => item.links.map((link) => link.source)))
    return RATING_SOURCE_ORDER.filter((source) => linked.has(source))
  })
  const minRatings = computed<Partial<Record<DiscoverySource, number>>>(() => {
    const saved = filters.value
    if (saved.minRatings) return saved.minRatings
    // Older preferences stored one cutoff, sometimes without a source.
    const source = saved.ratingSource ?? ratingSources.value[0]
    return source && saved.minRating ? { [source]: saved.minRating } : {}
  })
  const ratingCutoffs = computed(() =>
    ratingSources.value.flatMap((source) => {
      const minimum = minRatings.value[source] ?? 0
      return minimum > 0 ? [{ source, minimum }] : []
    }),
  )
  const active = computed(() => format.value !== 'all' || ratingCutoffs.value.length > 0 || filters.value.skipSequels)

  function setMinRating(source: DiscoverySource, minimum: number) {
    const { format, ratingMatch, skipSequels } = filters.value
    filters.value = { format, ratingMatch, skipSequels, minRatings: { ...minRatings.value, [source]: minimum } }
  }

  function passes(item: DiscoverSuggestion) {
    if (format.value === 'audio' && !item.links.some((link) => link.source === 'audible')) return false
    if (format.value === 'book' && !item.links.some((link) => link.source === 'goodreads')) return false
    if (filters.value.skipSequels && isSequel(item)) return false
    if (!ratingCutoffs.value.length) return true
    const ratings = discoverySiteRatings(item).filter(({ source }) => ratingSources.value.includes(source))
    const match = filters.value.ratingMatch
    if (match === 'available') {
      return ratings.length > 0 && ratings.every(({ source, rating }) => rating >= (minRatings.value[source] ?? 0))
    }
    const meetsCutoff = ({ source, minimum }: (typeof ratingCutoffs.value)[number]) =>
      ratings.some((entry) => entry.source === source && entry.rating >= minimum)
    return match === 'any' ? ratingCutoffs.value.some(meetsCutoff) : ratingCutoffs.value.every(meetsCutoff)
  }

  function reset() {
    filters.value = { ...DEFAULTS }
  }

  return { filters, formatShown, ratingSources, minRatings, ratingCutoffs, active, passes, setMinRating, reset }
}
