import { computed, onScopeDispose, ref, shallowRef, toValue, triggerRef, watch, type MaybeRefOrGetter } from 'vue'
import type { ReadingTimelineBook, ReadingTimelineCalendar, ReadingTimelineDay, ReadingTimelineOrder } from '@bookorbit/types'
import { fetchTimelineCalendar, fetchTimelineDay, fetchTimelineDays, type TimelineFilterParams } from '../api/reading-timeline.api'
import { orderedDays, timelineRows } from '../lib/timeline-rows'

export const TIMELINE_PAGE_DAYS = 14

export interface TimelineRequest extends TimelineFilterParams {
  order: ReadingTimelineOrder
}

/** How asking for a whole day ended; `replaced` when a newer load took over from it. */
type FullDayOutcome = 'shown' | 'failed' | 'replaced'

/**
 * The list behind the Timeline. The calendar names every day up front, so months, days and quiet
 * runs are laid out and the scrollbar is right from the start; the days themselves load a page at
 * a time as they come into view, wherever the reader jumps to. A filter change keeps the old list
 * on screen until the new one lands, and cancels what was still in flight for the old one.
 */
export function useTimeline(request: MaybeRefOrGetter<TimelineRequest>) {
  const calendar = shallowRef<ReadingTimelineCalendar | null>(null)
  const order = ref<ReadingTimelineOrder>('newest')
  const loading = ref(false)
  const error = ref(false)
  // Both are replaced as a whole on every change: the list gets them as props and only sees a new map.
  const days = shallowRef<ReadonlyMap<string, ReadingTimelineDay>>(new Map())
  const fullDays = shallowRef<ReadonlyMap<string, ReadingTimelineDay>>(new Map())
  const books = shallowRef(new Map<number, ReadingTimelineBook>())
  const failedPages = ref(new Set<number>())
  const busyDays = ref(new Set<string>())
  /** Pages asked for since the calendar on screen arrived. */
  const requested = new Set<number>()
  let generation = 0
  let controller: AbortController | null = null
  let current: TimelineRequest | null = null
  let range: [number, number] | null = null

  const ordered = computed(() => (calendar.value ? orderedDays(calendar.value, order.value) : []))
  const rows = computed(() => (calendar.value ? timelineRows(calendar.value, order.value) : []))

  function daysOfPage(page: number): string[] {
    return ordered.value.slice(page * TIMELINE_PAGE_DAYS, (page + 1) * TIMELINE_PAGE_DAYS).map((entry) => entry.day)
  }

  function keepBooks(list: ReadingTimelineBook[]) {
    for (const book of list) books.value.set(book.id, book)
    triggerRef(books)
  }

  async function loadPage(page: number) {
    if (!current || requested.has(page)) return
    const gen = generation
    requested.add(page)
    if (failedPages.value.delete(page)) triggerRef(failedPages)
    const missing = new Set(daysOfPage(page))
    const last = daysOfPage(page).at(-1)
    let cursor = page === 0 ? null : (ordered.value[page * TIMELINE_PAGE_DAYS - 1]?.day ?? null)
    try {
      // An answer can hold fewer days than asked for and still not be the last one, so the page is read to its end.
      do {
        const result = await fetchTimelineDays(current, { order: current.order, cursor, limit: TIMELINE_PAGE_DAYS }, controller?.signal)
        if (gen !== generation) return
        keepBooks(result.books)
        days.value = new Map([...days.value, ...result.days.map((day) => [day.day, day] as const)])
        for (const { day } of result.days) missing.delete(day)
        cursor = result.nextCursor
      } while (missing.size && cursor && last && (order.value === 'newest' ? cursor > last : cursor < last))
      // The calendar names a day that is gone by now: it says so, and trying again reads the calendar too.
      if (missing.size) throw new Error('Timeline days are missing')
    } catch {
      if (gen !== generation) return
      requested.delete(page)
      failedPages.value.add(page)
      triggerRef(failedPages)
    }
  }

  /** Loads the days from `start` to `end`, both positions in the list of days. */
  function ensureRange(start: number, end: number) {
    range = [start, end]
    if (loading.value || !calendar.value) return
    const last = Math.min(end, ordered.value.length - 1)
    for (let page = Math.floor(Math.max(0, start) / TIMELINE_PAGE_DAYS); page <= Math.floor(last / TIMELINE_PAGE_DAYS); page++) {
      if (!failedPages.value.has(page)) void loadPage(page)
    }
  }

  /** The newest days, which a list running oldest first has not loaded yet. */
  function loadNewest() {
    const last = ordered.value.length - 1
    if (loading.value || last < 0) return
    void loadPage(order.value === 'newest' ? 0 : Math.floor(last / TIMELINE_PAGE_DAYS))
  }

  function dayFailed(index: number): boolean {
    return failedPages.value.has(Math.floor(index / TIMELINE_PAGE_DAYS))
  }

  async function reset(next: TimelineRequest) {
    const gen = ++generation
    controller?.abort()
    controller = new AbortController()
    current = { ...next }
    loading.value = true
    error.value = false
    try {
      const [nextCalendar, firstPage] = await Promise.all([
        fetchTimelineCalendar(current, controller.signal),
        fetchTimelineDays(current, { order: current.order, cursor: null, limit: TIMELINE_PAGE_DAYS }, controller.signal),
      ])
      if (gen !== generation) return
      requested.clear()
      failedPages.value = new Set()
      fullDays.value = new Map()
      books.value = new Map(firstPage.books.map((book) => [book.id, book]))
      days.value = new Map(firstPage.days.map((day) => [day.day, day]))
      order.value = current.order
      calendar.value = nextCalendar
      if (daysOfPage(0).every((day) => days.value.has(day))) requested.add(0)
    } catch {
      if (gen !== generation) return
      calendar.value = null
      error.value = true
    }
    loading.value = false
    range = null
  }

  /**
   * Reloads what is on screen after a change, keeping the old days in place until their page is back.
   * False when the calendar could not be read again, so its totals are still the old ones.
   */
  async function refresh(): Promise<boolean> {
    if (!current) return true
    if (!calendar.value || loading.value) {
      await reset(current)
      return true
    }
    const gen = ++generation
    controller?.abort()
    controller = new AbortController()
    const shown = [...fullDays.value.keys()]
    let upToDate = true
    try {
      const next = await fetchTimelineCalendar(current, controller.signal)
      if (gen !== generation) return true
      calendar.value = next
    } catch {
      if (gen !== generation) return true
      upToDate = false
    }
    requested.clear()
    failedPages.value = new Set()
    loading.value = false
    if (range) ensureRange(range[0], range[1])
    await Promise.all(shown.map((day) => loadFullDay(day)))
    return upToDate
  }

  async function loadFullDay(day: string): Promise<FullDayOutcome> {
    if (!current) return 'replaced'
    const gen = generation
    busyDays.value.add(day)
    try {
      const result = await fetchTimelineDay(current, day, current.order, controller?.signal)
      if (gen !== generation) return 'replaced'
      keepBooks(result.books)
      if (result.day) fullDays.value = new Map([...fullDays.value, [day, result.day]])
      else dropFullDay(day)
      return result.day ? 'shown' : 'failed'
    } catch {
      return gen === generation ? 'failed' : 'replaced'
    } finally {
      busyDays.value.delete(day)
    }
  }

  function dropFullDay(day: string) {
    if (fullDays.value.has(day)) fullDays.value = new Map([...fullDays.value].filter(([key]) => key !== day))
  }

  // Keyed by value: syncing the address rebuilds the filters with equal values, which must not refetch.
  watch(
    () => JSON.stringify(toValue(request)),
    () => void reset(toValue(request)),
    { immediate: true },
  )
  onScopeDispose(() => {
    generation++
    controller?.abort()
  })

  return {
    calendar,
    rows,
    loading,
    error,
    days,
    fullDays,
    busyDays,
    books,
    ensureRange,
    loadNewest,
    dayFailed,
    loadFullDay,
    dropFullDay,
    refresh,
  }
}
