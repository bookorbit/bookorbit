import { computed, ref, shallowRef, watch } from 'vue'
import { LIBRARY_STATS_ROUTES, type LibraryStatsCard, type LibraryStatsResponses } from '@bookorbit/types'
import { api } from '@/lib/api'
import { useStatisticsConfig } from '../../composables/useStatisticsConfig'

const CACHE_MS = 30_000
const cache = new Map<string, { at: number; promise: Promise<unknown> }>()

async function request<T>(url: string): Promise<T> {
  const res = await api(url)
  if (!res.ok) throw new Error(`Library Stats request failed: ${res.status}`)
  return (await res.json()) as T
}

/** Cards that read the same route share one request, and coming back within half a minute reuses it. */
export function fetchLibraryStats<T>(url: string): Promise<T> {
  const now = Date.now()
  const hit = cache.get(url)
  if (hit && now - hit.at < CACHE_MS) return hit.promise as Promise<T>
  const promise = request<T>(url)
  cache.set(url, { at: now, promise })
  promise.catch(() => {
    if (cache.get(url)?.promise === promise) cache.delete(url)
  })
  return promise
}

export function clearLibraryStatsCache(): void {
  cache.clear()
}

/** A card's route with the library filter as repeated `libraryIds`; none means every library. */
export function libraryStatsUrl(card: LibraryStatsCard, libraryIds: readonly number[] = []): string {
  const params = new URLSearchParams()
  libraryIds.forEach((id) => params.append('libraryIds', String(id)))
  const query = params.toString()
  return `/api/v1/statistics/${LIBRARY_STATS_ROUTES[card]}${query ? `?${query}` : ''}`
}

/** One Library Stats card's answer for the libraries picked in the page header. */
export function useLibraryStatsQuery<K extends LibraryStatsCard>(card: K) {
  const { filters } = useStatisticsConfig()
  const url = computed(() => libraryStatsUrl(card, filters.value.libraryIds))
  const data = shallowRef<LibraryStatsResponses[K] | null>(null)
  const loading = ref(true)
  const error = ref(false)
  let latest = 0

  async function load() {
    const id = ++latest
    loading.value = true
    error.value = false
    try {
      const next = await fetchLibraryStats<LibraryStatsResponses[K]>(url.value)
      if (id === latest) data.value = next
    } catch {
      if (id === latest) error.value = true
    } finally {
      if (id === latest) loading.value = false
    }
  }

  watch(url, load, { immediate: true })
  return { data, loading, error, reload: load }
}
