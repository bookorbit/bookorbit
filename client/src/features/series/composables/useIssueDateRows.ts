import { computed, shallowRef } from 'vue'
import type { IssueDateQuestion, IssueDateRow, IssueDateScope, IssueDatesPage } from '@bookorbit/types'
import { fetchIssueDates } from '../api/series'

/** The most the server gives at once. */
const PAGE_SIZE = 200
const PARALLEL_PAGES = 4

type RowList = { total: number; rows: Map<number, IssueDateRow>; pages: Set<number> }

const emptyList = (): RowList => ({ total: 0, rows: new Map(), pages: new Set() })

/**
 * The rows of the issue dates window, page by page. A magazine can have tens of thousands of undated
 * scans, so only the pages that are looked at are loaded, unless something is done to all rows.
 */
export function useIssueDateRows() {
  const scope = shallowRef<IssueDateScope>('undated')
  const questions = shallowRef<IssueDateQuestion[]>([])
  const allCount = shallowRef(0)
  const undatedCount = shallowRef(0)
  const ready = shallowRef(false)
  const failed = shallowRef(false)
  /** Counts up with every change of the lists, which are plain maps: tracking 36,500 rows one by one would cost more than it tells. */
  const version = shallowRef(0)

  let lists: Record<IssueDateScope, RowList> = { undated: emptyList(), all: emptyList() }
  let source: { seriesId: number; libraryId: number | null } | null = null
  let run = 0
  const loading = new Map<string, Promise<void>>()

  const total = computed(() => {
    void version.value
    return lists[scope.value].total
  })

  function changed() {
    version.value++
  }

  function rowAt(index: number): IssueDateRow | undefined {
    return lists[scope.value].rows.get(index)
  }

  /** Every loaded row of the shown list, in its order. */
  function loadedRows(): [number, IssueDateRow][] {
    return [...lists[scope.value].rows].sort((a, b) => a[0] - b[0])
  }

  function keep(of: IssueDateScope, data: IssueDatesPage) {
    let list = lists[of]
    // The list changed on the server since the first page, so its other pages no longer line up.
    if (list.pages.size > 0 && list.total !== data.total) list = lists[of] = emptyList()
    list.total = data.total
    list.pages.add(data.page)
    data.items.forEach((row, offset) => list.rows.set(data.page * data.size + offset, row))
    allCount.value = data.allCount
    undatedCount.value = data.undatedCount
    if (data.questions) questions.value = data.questions
    changed()
  }

  function loadPage(of: IssueDateScope, page: number): Promise<void> {
    if (!source || lists[of].pages.has(page)) return Promise.resolve()
    const started = run
    const id = `${started}:${of}:${page}`
    const running = loading.get(id)
    if (running) return running
    const request = fetchIssueDates(source.seriesId, { scope: of, page, size: PAGE_SIZE, libraryId: source.libraryId })
      .then((data) => {
        if (started === run) keep(of, data)
      })
      .finally(() => loading.delete(id))
    loading.set(id, request)
    return request
  }

  /** Loads the pages under a stretch of rows. A page that fails is asked for again with the next look at it. */
  async function ensure(from: number, to: number): Promise<void> {
    const started = run
    const of = scope.value
    const pages: number[] = []
    for (let page = Math.floor(from / PAGE_SIZE); page <= Math.floor(to / PAGE_SIZE); page++) pages.push(page)
    const results = await Promise.allSettled(pages.map((page) => loadPage(of, page)))
    if (started === run && of === scope.value) failed.value = results.some((result) => result.status === 'rejected')
  }

  /** Loads the rows between two places. Rejects when one is still missing, as after the list changed on the server meanwhile. */
  async function loadRange(from: number, to: number, onProgress?: (loaded: number) => void): Promise<void> {
    const started = run
    const of = scope.value
    const pages: number[] = []
    for (let page = Math.floor(from / PAGE_SIZE); page * PAGE_SIZE <= to; page++) if (!lists[of].pages.has(page)) pages.push(page)
    const work = async () => {
      for (let page = pages.shift(); page !== undefined && started === run; page = pages.shift()) {
        await loadPage(of, page)
        onProgress?.(lists[of].rows.size)
      }
    }
    await Promise.all(Array.from({ length: PARALLEL_PAGES }, work))
    const last = Math.min(to, lists[of].total - 1)
    for (let index = from; index <= last; index++)
      if (started === run && !lists[of].rows.has(index)) throw new Error('The list changed while it was loading')
  }

  const loadAll = (onProgress?: (loaded: number) => void) => loadRange(0, lists[scope.value].total - 1, onProgress)

  /** Starts over. The first look decides which list opens: the undated issues, or all when every issue has a date. */
  async function start(seriesId: number, libraryId: number | null, keepScope = false): Promise<void> {
    const started = ++run
    source = { seriesId, libraryId }
    lists = { undated: emptyList(), all: emptyList() }
    if (!keepScope) scope.value = 'undated'
    ready.value = failed.value = false
    changed()
    try {
      await loadPage(scope.value, 0)
      if (started !== run) return
      if (!keepScope && undatedCount.value === 0 && allCount.value > 0) {
        scope.value = 'all'
        await loadPage('all', 0)
        if (started !== run) return
      }
      ready.value = true
    } catch {
      if (started === run) failed.value = true
    }
  }

  function stop() {
    run++
    source = null
    lists = { undated: emptyList(), all: emptyList() }
    questions.value = []
    allCount.value = undatedCount.value = 0
    ready.value = failed.value = false
    changed()
  }

  async function show(next: IssueDateScope): Promise<void> {
    if (scope.value === next) return
    scope.value = next
    // Until its first page arrives the counts of the header say how long the list will be.
    if (lists[next].pages.size === 0) lists[next].total = next === 'all' ? allCount.value : undatedCount.value
    failed.value = false
    changed()
    await ensure(0, 0)
  }

  /** Rewrites the loaded rows of both lists, after a save. */
  function update(change: (row: IssueDateRow) => IssueDateRow) {
    for (const { rows } of Object.values(lists)) for (const [index, row] of rows) rows.set(index, change(row))
    changed()
  }

  return {
    scope,
    total,
    allCount,
    undatedCount,
    questions,
    ready,
    failed,
    version,
    rowAt,
    loadedRows,
    ensure,
    loadRange,
    loadAll,
    start,
    stop,
    show,
    update,
  }
}
