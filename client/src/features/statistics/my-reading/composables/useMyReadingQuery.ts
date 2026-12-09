import { computed, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { READING_STATS_ROLLING_PERIOD } from '@bookorbit/types'
import { api } from '@/lib/api'
import { useStatisticsConfig } from '../../composables/useStatisticsConfig'

const PERIOD_PATTERN = /^(\d{4}|last-12-months)$/

/** The tab's period lives in the address (`?period=2025`), so a link opens the same view. No value means this year. */
export function useMyReadingPeriod() {
  const route = useRoute()
  const router = useRouter()
  const period = computed<string | null>(() => {
    const raw = Array.isArray(route.query.period) ? route.query.period[0] : route.query.period
    return typeof raw === 'string' && PERIOD_PATTERN.test(raw) ? raw : null
  })
  const isRolling = computed(() => period.value === READING_STATS_ROLLING_PERIOD)

  function setPeriod(next: string | null) {
    const query = { ...route.query }
    if (next) query.period = next
    else delete query.period
    void router.replace({ query })
  }

  return { period, isRolling, setPeriod }
}

const CACHE_MS = 30_000
const cache = new Map<string, { at: number; promise: Promise<unknown> }>()

async function request<T>(url: string): Promise<T> {
  const res = await api(url)
  if (!res.ok) throw new Error(`My Reading request failed: ${res.status}`)
  return (await res.json()) as T
}

/** Cards that read the same route share one request, and coming back within half a minute reuses it. */
export function fetchMyReading<T>(url: string): Promise<T> {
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

export function clearMyReadingCache(): void {
  cache.clear()
}

export function myReadingUrl(path: string, options: { period?: string | null; libraryIds?: number[]; extra?: Record<string, string> } = {}): string {
  const params = new URLSearchParams()
  if (options.period) params.set('period', options.period)
  options.libraryIds?.forEach((id) => params.append('libraryIds', String(id)))
  if (options.extra) Object.entries(options.extra).forEach(([k, v]) => params.set(k, v))
  const query = params.toString()
  return `/api/v1/user-statistics/${path}${query ? `?${query}` : ''}`
}

/** One My Reading route for the current period and libraries. `usesPeriod: false` for routes that always show now. */
export function useMyReadingQuery<T>(path: string, options: { usesPeriod?: boolean } = {}) {
  const { filters } = useStatisticsConfig()
  const { period } = useMyReadingPeriod()
  const url = computed(() => myReadingUrl(path, { period: options.usesPeriod === false ? null : period.value, libraryIds: filters.value.libraryIds }))
  const data = shallowRef<T | null>(null)
  const loading = ref(true)
  const error = ref(false)
  let latest = 0

  async function load() {
    const id = ++latest
    loading.value = true
    error.value = false
    try {
      const next = await fetchMyReading<T>(url.value)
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
