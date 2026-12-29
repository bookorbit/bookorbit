import { computed, ref, watch, type Ref } from 'vue'
import type { BookReadingSession, BookReadingSessionListResponse, BookReadingSessionStats } from '@bookorbit/types'
import { api } from '@/lib/api'
import { createReadingSession, updateReadingSession, type NewReadingSession, type ReadingSessionPatch } from '../api/reading-sessions.api'

/** The most rows one request may ask for. */
const MAX_PAGE_SIZE = 100
const EXPORT_MAX_PAGES = 50

export function useBookReadingLog(bookIdRef: Ref<number>) {
  const sessions = ref<BookReadingSession[]>([])
  const total = ref(0)
  const stats = ref<BookReadingSessionStats | null>(null)
  const loading = ref(false)
  const loadingMore = ref(false)
  const error = ref<string | null>(null)
  const page = ref(1)
  const pageSize = ref(25)
  const sortBy = ref<'startedAt' | 'durationSeconds' | 'progressDelta' | 'endProgress'>('startedAt')
  const sortDir = ref<'asc' | 'desc'>('desc')
  const dateFrom = ref<string | undefined>(undefined)
  const dateTo = ref<string | undefined>(undefined)
  const format = ref<string | undefined>(undefined)

  /** Counts whole loads of the rows, so an answer to an older question never replaces a newer one. */
  let generation = 0
  let refreshing: Promise<void> | null = null

  const hasMore = computed(() => sessions.value.length < total.value)

  function buildParams(overrides?: { page?: number; pageSize?: number }) {
    const params = new URLSearchParams({
      page: String(overrides?.page ?? page.value),
      pageSize: String(overrides?.pageSize ?? pageSize.value),
      sortBy: sortBy.value,
      sortDir: sortDir.value,
    })
    if (dateFrom.value) params.set('dateFrom', dateFrom.value)
    if (dateTo.value) params.set('dateTo', dateTo.value)
    if (format.value) params.set('format', format.value)
    return params
  }

  /**
   * `silent` refetches without raising `loading`, so a revalidation behind already-rendered rows
   * cannot dim or skeleton them. Only a load with nothing on screen yet is worth announcing.
   */
  async function fetchSessions(opts?: { append?: boolean; silent?: boolean }) {
    const bookId = bookIdRef.value
    const append = opts?.append ?? false
    const current = append ? generation : ++generation
    if (append) loadingMore.value = true
    else if (!opts?.silent) loading.value = true
    error.value = null
    try {
      const res = await api(`/api/v1/books/${bookId}/sessions?${buildParams().toString()}`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data: BookReadingSessionListResponse = await res.json()
      if (current !== generation) return
      if (append) {
        const seen = new Set(sessions.value.map((s) => s.id))
        sessions.value = [...sessions.value, ...data.items.filter((item) => !seen.has(item.id))]
      } else {
        sessions.value = data.items
      }
      total.value = data.total
      stats.value = data.stats
    } catch (e) {
      if (current === generation) error.value = e instanceof Error ? e.message : 'Failed to load reading sessions'
    } finally {
      if (append) loadingMore.value = false
      else if (current === generation) loading.value = false
    }
  }

  async function loadMore() {
    if (loading.value || loadingMore.value || !hasMore.value) return
    // A refresh replaces the rows it began with, so more of them only come after it.
    if (refreshing) {
      loadingMore.value = true
      await refreshing
      loadingMore.value = false
      if (loading.value || !hasMore.value) return
    }
    // Derive the next page from the accumulated length so a prior delete
    // (which shifts server page boundaries) cannot skip rows.
    page.value = Math.floor(sessions.value.length / pageSize.value) + 1
    await fetchSessions({ append: true })
  }

  /**
   * Fetches every row on screen again, behind them. A change to one session can reach others: where
   * it sorts, the read it belongs to, and the progress of an added one after it.
   */
  async function refreshLoaded() {
    const run = refetchLoaded()
    refreshing = run
    await run
    if (refreshing === run) refreshing = null
  }

  async function refetchLoaded() {
    const bookId = bookIdRef.value
    const current = ++generation
    const wanted = Math.max(sessions.value.length, pageSize.value)
    const size = Math.min(wanted, MAX_PAGE_SIZE)
    const items: BookReadingSession[] = []
    try {
      let data: BookReadingSessionListResponse
      do {
        const params = buildParams({ page: Math.floor(items.length / size) + 1, pageSize: size })
        const res = await api(`/api/v1/books/${bookId}/sessions?${params.toString()}`)
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        data = await res.json()
        items.push(...data.items)
      } while (items.length < wanted && data.items.length === size)
      if (current !== generation) return
      sessions.value = items
      total.value = data.total
      stats.value = data.stats
    } catch {
      // Best-effort: the change itself is saved, and the rows catch up with the next load.
    } finally {
      // This may have taken over from a load that was still running.
      if (current === generation) loading.value = false
    }
  }

  async function deleteSession(sessionId: number) {
    const bookId = bookIdRef.value
    const prev = sessions.value
    const prevTotal = total.value
    sessions.value = sessions.value.filter((s) => s.id !== sessionId)
    total.value = Math.max(0, total.value - 1)
    try {
      const res = await api(`/api/v1/books/${bookId}/sessions/${sessionId}`, { method: 'DELETE' })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      await refreshLoaded()
    } catch (e) {
      sessions.value = prev
      total.value = prevTotal
      error.value = e instanceof Error ? e.message : 'Failed to delete session'
    }
  }

  async function addSession(payload: NewReadingSession) {
    await createReadingSession(bookIdRef.value, payload)
    page.value = 1
    await fetchSessions()
  }

  async function updateSession(sessionId: number, patch: ReadingSessionPatch) {
    await updateReadingSession(bookIdRef.value, sessionId, patch)
    await refreshLoaded()
  }

  async function reload(opts?: { silent?: boolean }) {
    page.value = 1
    await fetchSessions({ silent: opts?.silent })
  }

  async function exportAll(): Promise<BookReadingSession[]> {
    const bookId = bookIdRef.value
    const items: BookReadingSession[] = []
    let expectedTotal = Number.POSITIVE_INFINITY
    for (let exportPage = 1; exportPage <= EXPORT_MAX_PAGES && items.length < expectedTotal; exportPage += 1) {
      const params = buildParams({ page: exportPage, pageSize: MAX_PAGE_SIZE })
      params.set('sortBy', 'startedAt')
      params.set('sortDir', 'desc')
      const res = await api(`/api/v1/books/${bookId}/sessions?${params.toString()}`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data: BookReadingSessionListResponse = await res.json()
      items.push(...data.items)
      expectedTotal = data.total
      if (data.items.length === 0) break
    }
    return items
  }

  function setSort(by: typeof sortBy.value, dir: typeof sortDir.value) {
    sortBy.value = by
    sortDir.value = dir
    page.value = 1
    void fetchSessions()
  }

  function setFilters(opts: { dateFrom?: string; dateTo?: string; format?: string }) {
    dateFrom.value = opts.dateFrom
    dateTo.value = opts.dateTo
    format.value = opts.format
    page.value = 1
    void fetchSessions()
  }

  watch(
    bookIdRef,
    () => {
      page.value = 1
      dateFrom.value = undefined
      dateTo.value = undefined
      format.value = undefined
      void fetchSessions()
    },
    { immediate: true },
  )

  return {
    sessions,
    total,
    stats,
    loading,
    loadingMore,
    error,
    page,
    pageSize,
    sortBy,
    sortDir,
    dateFrom,
    dateTo,
    format,
    hasMore,
    deleteSession,
    addSession,
    updateSession,
    reload,
    exportAll,
    loadMore,
    setSort,
    setFilters,
  }
}
