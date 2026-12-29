import { reactive, watch } from 'vue'
import { onBeforeRouteLeave, useRoute, useRouter, type LocationQuery, type LocationQueryRaw } from 'vue-router'
import {
  READING_SESSION_SOURCES,
  READING_TIMELINE_ORDERS,
  type ActivityMediaBucket,
  type ReadingStatsDevice,
  type ReadingTimelineOrder,
} from '@bookorbit/types'

export interface TimelineFilters {
  libraryId: number | null
  search: string
  bookId: number | null
  medium: ActivityMediaBucket | null
  device: ReadingStatsDevice | null
  order: ReadingTimelineOrder
}

/** The longest search the server takes. */
export const TIMELINE_SEARCH_MAX = 200
const SEARCH_WRITE_DELAY_MS = 300
const DAY = /^\d{4}-\d{2}-\d{2}$/

function first(value: LocationQuery[string] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value
  return typeof raw === 'string' ? raw : undefined
}

function positiveInt(value: string | undefined): number | null {
  const parsed = Number(value)
  return value && Number.isInteger(parsed) && parsed > 0 ? parsed : null
}

function oneOf<T extends string>(values: readonly T[], value: string | undefined): T | null {
  return values.find((candidate) => candidate === value) ?? null
}

/** Reads the filters from a URL query, ignoring anything unknown or malformed. */
export function filtersFromQuery(query: LocationQuery): TimelineFilters {
  return {
    libraryId: positiveInt(first(query.library)),
    search: (first(query.search) ?? '').slice(0, TIMELINE_SEARCH_MAX),
    bookId: positiveInt(first(query.book)),
    medium: oneOf(['reading', 'listening'], first(query.medium)),
    device: oneOf<ReadingStatsDevice>([...READING_SESSION_SOURCES, 'unknown'], first(query.device)),
    order: oneOf(READING_TIMELINE_ORDERS, first(query.order)) ?? 'newest',
  }
}

/** Writes the filters back as a minimal query: defaults are left out. */
export function queryFromFilters(filters: TimelineFilters): LocationQueryRaw {
  const query: LocationQueryRaw = {}
  if (filters.libraryId !== null) query.library = String(filters.libraryId)
  if (filters.search.trim()) query.search = filters.search.trim()
  if (filters.bookId !== null) query.book = String(filters.bookId)
  if (filters.medium) query.medium = filters.medium
  if (filters.device) query.device = filters.device
  if (filters.order !== 'newest') query.order = filters.order
  return query
}

/** The day a link asks to open on. It is used once and then leaves the address. */
export function dayFromQuery(query: LocationQuery): string | null {
  const day = first(query.day)
  return day && DAY.test(day) ? day : null
}

function sameQuery(next: LocationQueryRaw, current: LocationQuery): boolean {
  const keys = Object.keys(next)
  if (keys.length !== Object.keys(current).length) return false
  return keys.every((key) => first(current[key]) === next[key])
}

/** The page's filters, kept in the address so a view can be bookmarked or linked to. */
export function useTimelineFilters() {
  const route = useRoute()
  const router = useRouter()
  const filters = reactive<TimelineFilters>(filtersFromQuery(route.query))
  let searchTimer: ReturnType<typeof setTimeout> | null = null

  function write() {
    if (route.name !== 'reading-timeline') return
    const next = queryFromFilters(filters)
    const day = dayFromQuery(route.query)
    if (day) next.day = day
    if (!sameQuery(next, route.query)) void router.replace({ query: next })
  }

  function dropDay() {
    if (route.name === 'reading-timeline' && route.query.day !== undefined) void router.replace({ query: queryFromFilters(filters) })
  }

  watch(() => [filters.libraryId, filters.bookId, filters.medium, filters.device, filters.order], write)
  watch(
    () => filters.search,
    () => {
      if (searchTimer) clearTimeout(searchTimer)
      searchTimer = setTimeout(write, SEARCH_WRITE_DELAY_MS)
    },
  )
  watch(
    () => route.query,
    (query) => {
      if (route.name !== 'reading-timeline') return
      const next = filtersFromQuery(query)
      // The address holds the trimmed words, so writing them must not take back a space just typed.
      if (next.search === filters.search.trim()) next.search = filters.search
      Object.assign(filters, next)
    },
  )

  // Writing the address would cancel the way to the next page while that one is still loading.
  onBeforeRouteLeave(() => {
    if (searchTimer) clearTimeout(searchTimer)
  })

  function clear() {
    Object.assign(filters, { libraryId: null, search: '', bookId: null, medium: null, device: null })
  }

  return { filters, clear, dropDay }
}
