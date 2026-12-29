import { computed, ref, shallowReactive, shallowRef } from 'vue'
import type { BookCard } from '@bookorbit/types'

export const ISSUE_PAGE_SIZE = 50
/** Pages one list keeps, so scrolling through decades of a daily does not hold every card it passed. */
const KEPT_PAGES = 40

export type IssuePageLoader = (page: number) => Promise<{ items: BookCard[]; total: number }>

export type IssuePages = ReturnType<typeof createIssuePages>

/**
 * The issues of one list, by position: a year of a magazine, or all of it. Every position exists from
 * the start, and a page of issues is asked for once its positions come into view, wherever that is.
 * Old issues stay on screen while newer answers for them are on their way.
 */
export function createIssuePages(load: IssuePageLoader, expectedTotal: number) {
  const pages = shallowReactive(new Map<number, readonly BookCard[]>())
  const failedPages = shallowReactive(new Set<number>())
  const total = ref(expectedTotal)
  /** Moves when positions may hold other issues than before, so that what is in view is asked for again. */
  const version = ref(0)
  const pending = shallowRef(0)
  const inFlight = new Map<number, Promise<void>>()
  let generation = 0
  let stale = false

  const loading = computed(() => pending.value > 0)
  const loadedCount = computed(() => [...pages.values()].reduce((sum, page) => sum + page.length, 0))
  const complete = computed(() => loadedCount.value === total.value)

  function pagesBetween(start: number, end: number): number[] {
    const last = Math.min(end, Math.max(0, total.value - 1))
    const first = Math.min(Math.max(0, start), last)
    const from = Math.floor(first / ISSUE_PAGE_SIZE)
    return Array.from({ length: Math.floor(last / ISSUE_PAGE_SIZE) - from + 1 }, (_, index) => from + index)
  }

  function startGeneration() {
    generation += 1
    inFlight.clear()
    pending.value = 0
  }

  function at(position: number): BookCard | undefined {
    return pages.get(Math.floor(position / ISSUE_PAGE_SIZE))?.[position % ISSUE_PAGE_SIZE]
  }

  function positionOf(bookId: number): number {
    for (const [page, books] of pages) {
      const index = books.findIndex((book) => book.id === bookId)
      if (index >= 0) return page * ISSUE_PAGE_SIZE + index
    }
    return -1
  }

  function forEachLoaded(visit: (book: BookCard, position: number) => void) {
    for (const [page, books] of pages) books.forEach((book, index) => visit(book, page * ISSUE_PAGE_SIZE + index))
  }

  function fetchPage(page: number): Promise<void> {
    const running = inFlight.get(page)
    if (running) return running
    const asked = generation
    const request = (async () => {
      try {
        const answer = await load(page)
        if (asked !== generation) return
        failedPages.delete(page)
        pages.set(page, answer.items)
        if (answer.total !== total.value) {
          // Issues came or went since the other pages were read, so their positions may have moved.
          total.value = answer.total
          if (pages.size > 1) markStale()
        }
      } catch {
        if (asked === generation) failedPages.add(page)
      } finally {
        if (asked === generation) {
          inFlight.delete(page)
          pending.value = inFlight.size
        }
      }
    })()
    inFlight.set(page, request)
    pending.value = inFlight.size
    return request
  }

  /** Reads the wanted pages again and drops the rest in the same step, so no issue shows twice. */
  async function revalidate(wanted: number[]): Promise<void> {
    stale = false
    startGeneration()
    const asked = generation
    pending.value = wanted.length
    const answers = await Promise.allSettled(wanted.map((page) => load(page)))
    if (asked !== generation) return
    pending.value = 0
    const read = answers.flatMap((answer, index) => (answer.status === 'fulfilled' ? [{ page: wanted[index]!, ...answer.value }] : []))
    if (read.length < wanted.length) {
      // What is on screen may be old, which beats an empty panel; the next look tries again.
      stale = true
      if (pages.size === 0) for (const page of wanted) failedPages.add(page)
      return
    }
    pages.clear()
    failedPages.clear()
    for (const { page, items } of read) pages.set(page, items)
    total.value = read[0]!.total
    version.value += 1
  }

  function dropFarPages(wanted: number[]) {
    if (pages.size <= KEPT_PAGES) return
    const middle = wanted[Math.floor(wanted.length / 2)] ?? 0
    const byDistance = [...pages.keys()].sort((a, b) => Math.abs(b - middle) - Math.abs(a - middle))
    for (const page of byDistance.slice(0, pages.size - KEPT_PAGES)) pages.delete(page)
  }

  /** Loads what is missing between two positions. Pages that failed wait for `retry`. */
  async function ensure(start: number, end: number): Promise<void> {
    const wanted = pagesBetween(start, end)
    if (stale) return revalidate(wanted)
    dropFarPages(wanted)
    await Promise.all(wanted.filter((page) => !pages.has(page) && !failedPages.has(page)).map(fetchPage))
  }

  function markStale() {
    stale = true
    version.value += 1
  }

  /** The number of issues changed elsewhere, such as in the row above the list. */
  function expect(count: number) {
    if (count === total.value) return
    total.value = count
    markStale()
  }

  function retry() {
    failedPages.clear()
    version.value += 1
  }

  function hasFailed(position: number): boolean {
    return failedPages.has(Math.floor(position / ISSUE_PAGE_SIZE))
  }

  function replace(updated: BookCard) {
    for (const [page, books] of pages) {
      if (!books.some((book) => book.id === updated.id)) continue
      pages.set(
        page,
        books.map((book) => (book.id === updated.id ? updated : book)),
      )
      return
    }
  }

  function seed(books: readonly BookCard[]) {
    for (let start = 0; start < books.length; start += ISSUE_PAGE_SIZE)
      pages.set(start / ISSUE_PAGE_SIZE, books.slice(start, start + ISSUE_PAGE_SIZE))
  }

  /** Every issue in order, or null while some are not loaded. */
  function all(): BookCard[] | null {
    if (stale || !complete.value) return null
    return [...pages.keys()].sort((a, b) => a - b).flatMap((page) => pages.get(page)!)
  }

  return {
    total,
    version,
    loading,
    failedPages,
    at,
    positionOf,
    forEachLoaded,
    ensure,
    markStale,
    expect,
    retry,
    hasFailed,
    replace,
    seed,
    all,
  }
}
