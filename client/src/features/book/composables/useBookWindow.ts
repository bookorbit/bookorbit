import { computed, getCurrentScope, onScopeDispose, shallowRef, watch, type Ref } from 'vue'
import { titleOrderEpoch } from '@/composables/useTitleOrderPreference'
import { api } from '@/lib/api'
import type { BookCard, BookQuery, BooksPage } from '@bookorbit/types'

export const BOOK_WINDOW_BLOCK_SIZE = 100
const FAILED_BLOCK_RETRY_MS = 2000
const MAX_ITEMS_PER_ENSURE = 1000
/** How long a block has to stay on screen before it is worth a request. */
export const BLOCK_SETTLE_MS = 100
/** Blocks this close to the screen keep loading, so scrolling back a little does not start over. */
const KEEP_LOADING_MARGIN = 1

interface BlockLoad {
  promise: Promise<void>
  controller: AbortController
  /** Asked for by the screen alone, so it can be dropped once scrolled past. */
  forScreen: boolean
}

export type BookWindowQuery = Omit<BookQuery, 'pagination'>

export type BookPlaceholder = { id: number; placeholder: true }
export type BookSlot = BookCard | BookPlaceholder

export function isBookPlaceholder(slot: BookSlot): slot is BookPlaceholder {
  return (slot as BookPlaceholder).placeholder === true
}

function canonicalizeQueryValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeQueryValue)
  if (value === null || typeof value !== 'object') return value
  const record = value as Record<string, unknown>
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, canonicalizeQueryValue(record[key])]),
  )
}

/**
 * Placeholder-window store for book listings: holds a slot array sized to the
 * query total, where unloaded positions are placeholder objects rendered as
 * skeletons. Slot index i always equals the absolute row index i of the
 * server listing, so jumping is scroll-to-index and block fetches write at
 * block * BLOCK_SIZE. Mutations that shift indexes (remove/prepend) cancel
 * what is in flight, so responses for stale offsets are discarded.
 */
export function useBookWindow(options: { endpoint: Ref<string | null>; query: Ref<BookWindowQuery> }) {
  const slots = shallowRef<BookSlot[]>([])
  const total = shallowRef(0)
  /** Books behind the cards. Differs from `total` only when a collapse flag folded books together. */
  const bookTotal = shallowRef(0)
  /** `bookTotal` with linked editions counted once when the listing folds them. */
  const workTotal = shallowRef(0)
  const loading = shallowRef(false)
  const initialized = shallowRef(false)
  const error = shallowRef<string | null>(null)

  const inFlight = new Map<number, BlockLoad>()
  /** Missing blocks on screen that have not settled yet, with when each came into view. */
  const settling = new Map<number, number>()
  let settleTimer: ReturnType<typeof setTimeout> | null = null
  const failedAt = new Map<number, number>()
  let placeholderSeq = 0
  let loadedEndpoint: string | null = null
  // Set while the next query's first block is in flight and the previous query's rows are still on
  // screen. Whichever block lands first rebuilds the slot array instead of writing into it, so the
  // stale rows are replaced in one go rather than overwritten a block at a time.
  let swapPending = false

  function makePlaceholder(): BookPlaceholder {
    placeholderSeq += 1
    return { id: -placeholderSeq, placeholder: true }
  }

  function resizeSlots(current: BookSlot[], newTotal: number): BookSlot[] {
    if (newTotal <= current.length) return current.slice(0, newTotal)
    const next = current.slice()
    while (next.length < newTotal) next.push(makePlaceholder())
    return next
  }

  function blockFullyLoaded(block: number): boolean {
    const start = block * BOOK_WINDOW_BLOCK_SIZE
    if (start >= slots.value.length) return false
    const end = Math.min(slots.value.length, start + BOOK_WINDOW_BLOCK_SIZE)
    for (let i = start; i < end; i++) {
      if (isBookPlaceholder(slots.value[i]!)) return false
    }
    return true
  }

  // Returns the block's load promise so callers (e.g. list-mode load-more) can
  // await the fetch instead of firing it and racing the result. A block already
  // in flight returns its existing promise rather than starting a second fetch.
  function fetchBlock(block: number, forScreen = false): Promise<void> {
    const existing = inFlight.get(block)
    if (existing) {
      if (!forScreen) existing.forScreen = false
      return existing.promise
    }
    const endpoint = options.endpoint.value
    if (!endpoint) return Promise.resolve()
    const controller = new AbortController()
    const promise = loadBlock(endpoint, block, controller.signal)
    inFlight.set(block, { promise, controller, forScreen })
    return promise
  }

  async function loadBlock(endpoint: string, block: number, signal: AbortSignal) {
    loading.value = true

    try {
      const body: BookQuery = {
        ...options.query.value,
        pagination: { page: block, size: BOOK_WINDOW_BLOCK_SIZE },
      }
      const res = await api(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      })
      if (signal.aborted) return
      if (!res.ok) throw new Error(`HTTP ${res.status}`)

      const data: BooksPage = await res.json()
      if (signal.aborted) return

      const next = resizeSlots(swapPending ? [] : slots.value, data.total)
      swapPending = false
      const start = block * BOOK_WINDOW_BLOCK_SIZE
      for (let i = 0; i < data.items.length && start + i < next.length; i++) {
        next[start + i] = data.items[i]!
      }
      slots.value = next
      total.value = data.total
      bookTotal.value = data.bookTotal ?? data.total
      workTotal.value = data.workTotal ?? bookTotal.value
      error.value = null
      failedAt.delete(block)
    } catch (e) {
      if (signal.aborted) return
      // The rows still on screen belong to the query this request was replacing, so they cannot
      // stand in for one that failed.
      if (swapPending) {
        swapPending = false
        slots.value = []
        total.value = 0
        bookTotal.value = 0
        workTotal.value = 0
      }
      failedAt.set(block, Date.now())
      error.value = e instanceof Error ? e.message : 'Failed to load books'
    } finally {
      if (!signal.aborted) {
        inFlight.delete(block)
        loading.value = inFlight.size > 0
        initialized.value = true
      }
    }
  }

  function blocksIn(startIndex: number, endIndex: number): number[] {
    if (!options.endpoint.value) return []
    if (initialized.value && total.value === 0 && failedAt.size === 0) return []
    const start = Math.max(0, startIndex)
    let end = Math.max(start, endIndex)
    if (total.value > 0) end = Math.min(end, total.value - 1)
    end = Math.min(end, start + MAX_ITEMS_PER_ENSURE - 1)

    const firstBlock = Math.floor(start / BOOK_WINDOW_BLOCK_SIZE)
    const lastBlock = Math.floor(end / BOOK_WINDOW_BLOCK_SIZE)
    return Array.from({ length: Math.max(0, lastBlock - firstBlock + 1) }, (_, i) => firstBlock + i)
  }

  function needsRequest(block: number): boolean {
    if (inFlight.has(block)) return false
    const failed = failedAt.get(block)
    if (failed !== undefined && Date.now() - failed < FAILED_BLOCK_RETRY_MS) return false
    // A pending swap means every loaded block belongs to the previous query, so "already loaded"
    // is not a reason to skip it.
    return swapPending || !initialized.value || !blockFullyLoaded(block)
  }

  function ensureRange(startIndex: number, endIndex: number): Promise<void> {
    const pending = blocksIn(startIndex, endIndex)
      .filter((block) => inFlight.has(block) || needsRequest(block))
      .map((block) => fetchBlock(block))
    return pending.length > 0 ? Promise.all(pending).then(() => undefined) : Promise.resolve()
  }

  /**
   * Loads what the reader is looking at. Scrolling a large library passes hundreds of blocks, and
   * every request makes the server sort the whole listing, so a block is only requested once it has
   * stayed on screen, and a request the reader has scrolled past is cancelled. `immediate` is for a
   * jump, where the destination is already known.
   */
  function showRange(startIndex: number, endIndex: number, { immediate = false } = {}) {
    const blocks = blocksIn(startIndex, endIndex)
    if (blocks.length === 0) return
    cancelPassedBlocks(blocks[0]!, blocks[blocks.length - 1]!)

    for (const block of settling.keys()) {
      if (!blocks.includes(block)) settling.delete(block)
    }
    const now = Date.now()
    for (const block of blocks) {
      if (!needsRequest(block)) settling.delete(block)
      else if (immediate) {
        settling.delete(block)
        void fetchBlock(block, true)
      } else if (!settling.has(block)) settling.set(block, now)
    }
    scheduleSettledBlocks()
  }

  function cancelPassedBlocks(firstBlock: number, lastBlock: number) {
    for (const [block, load] of inFlight) {
      if (!load.forScreen) continue
      if (block >= firstBlock - KEEP_LOADING_MARGIN && block <= lastBlock + KEEP_LOADING_MARGIN) continue
      inFlight.delete(block)
      load.controller.abort()
    }
    loading.value = inFlight.size > 0
  }

  function scheduleSettledBlocks() {
    if (settleTimer !== null || settling.size === 0) return
    const next = Math.min(...settling.values()) + BLOCK_SETTLE_MS
    settleTimer = setTimeout(loadSettledBlocks, Math.max(0, next - Date.now()))
  }

  function loadSettledBlocks() {
    settleTimer = null
    const settledBefore = Date.now() - BLOCK_SETTLE_MS
    for (const [block, since] of settling) {
      if (since > settledBefore) continue
      settling.delete(block)
      if (needsRequest(block)) void fetchBlock(block, true)
    }
    scheduleSettledBlocks()
  }

  function forgetSettlingBlocks() {
    settling.clear()
    if (settleTimer !== null) clearTimeout(settleTimer)
    settleTimer = null
  }

  function invalidateInFlight() {
    for (const load of inFlight.values()) load.controller.abort()
    inFlight.clear()
    forgetSettlingBlocks()
    loading.value = false
  }

  if (getCurrentScope()) onScopeDispose(invalidateInFlight)

  function clearContent() {
    swapPending = false
    slots.value = []
    total.value = 0
    bookTotal.value = 0
    workTotal.value = 0
  }

  /**
   * Starts the current query. When rows are already on screen they stay there until the first block
   * of the new query lands: clearing the slots and the total collapses the virtual list to zero
   * height and back, which reads as a flash and drops the scroll position. Every query change pays
   * that cost today, including ones the user did not ask for, such as select mode suppressing
   * series collapse.
   */
  function startQuery(preserveContent: boolean) {
    invalidateInFlight()
    failedAt.clear()
    error.value = null
    loadedEndpoint = options.endpoint.value
    if (!options.endpoint.value) {
      clearContent()
      initialized.value = true
      return
    }
    if (preserveContent) {
      swapPending = true
    } else {
      clearContent()
      initialized.value = false
    }
    ensureRange(0, BOOK_WINDOW_BLOCK_SIZE - 1)
  }

  function hasContentToPreserve(): boolean {
    return initialized.value && slots.value.length > 0
  }

  function reset() {
    startQuery(hasContentToPreserve())
  }

  function retry() {
    const failedBlocks = [...failedAt.keys()]
    failedAt.clear()
    error.value = null
    if (failedBlocks.length > 0) {
      for (const block of failedBlocks) {
        if (!inFlight.has(block)) void fetchBlock(block)
      }
      return
    }
    if (!initialized.value || total.value === 0) {
      reset()
      return
    }
    ensureRange(0, BOOK_WINDOW_BLOCK_SIZE - 1)
  }

  const contiguousPrefix = computed<BookCard[]>(() => {
    const list = slots.value
    let end = 0
    while (end < list.length && !isBookPlaceholder(list[end]!)) end++
    return list.slice(0, end) as BookCard[]
  })

  const loadedCards = computed<BookCard[]>(() => slots.value.filter((slot) => !isBookPlaceholder(slot)) as BookCard[])

  function updateBooks(cards: BookCard[]) {
    if (cards.length === 0) return
    const byId = new Map(cards.map((card) => [card.id, card]))
    let changed = false
    const next = slots.value.map((slot) => {
      if (isBookPlaceholder(slot)) return slot
      const replacement = byId.get(slot.id)
      if (!replacement || replacement === slot) return slot
      changed = true
      return replacement
    })
    if (changed) slots.value = next
  }

  function updateBook(updated: BookCard) {
    updateBooks([updated])
  }

  function removeBooks(ids: ReadonlySet<number> | number[]) {
    const idSet = ids instanceof Set ? ids : new Set(ids)
    const next = slots.value.filter((slot) => isBookPlaceholder(slot) || !idSet.has(slot.id))
    const removed = slots.value.length - next.length
    if (removed === 0) return
    invalidateInFlight()
    slots.value = next
    total.value = Math.max(0, total.value - removed)
    bookTotal.value = Math.max(0, bookTotal.value - removed)
    workTotal.value = Math.max(0, workTotal.value - removed)
  }

  function prependBooks(cards: BookCard[]) {
    if (cards.length === 0) return
    const existingIds = new Set(loadedCards.value.map((card) => card.id))
    const fresh = cards.filter((card) => !existingIds.has(card.id))
    if (fresh.length === 0) return
    invalidateInFlight()
    slots.value = [...fresh, ...slots.value]
    total.value = total.value + fresh.length
    bookTotal.value = bookTotal.value + fresh.length
    workTotal.value = workTotal.value + fresh.length
  }

  // Writable view over the loaded cards so existing consumers that assign
  // books.value (bulk actions map-by-id, delete filters, live-scan prepends)
  // keep working against the window. The setter reconciles by id: missing ids
  // are removals, same-id objects are updates, unknown ids are prepends.
  const booksProxy = computed<BookCard[]>({
    get: () => loadedCards.value,
    set: (next) => {
      const current = loadedCards.value
      const nextById = new Map(next.map((card) => [card.id, card]))
      const currentById = new Map(current.map((card) => [card.id, card]))

      const removedIds = current.filter((card) => !nextById.has(card.id)).map((card) => card.id)
      if (removedIds.length > 0) removeBooks(removedIds)

      const updated = next.filter((card) => {
        const existing = currentById.get(card.id)
        return existing !== undefined && existing !== card
      })
      if (updated.length > 0) updateBooks(updated)

      const fresh = next.filter((card) => !currentById.has(card.id))
      if (fresh.length > 0) prependBooks(fresh)
    },
  })

  const queryKey = computed(
    () => `${options.endpoint.value ?? ''}|${JSON.stringify(canonicalizeQueryValue(options.query.value))}|${titleOrderEpoch.value}`,
  )
  let loadedTitleOrderEpoch = titleOrderEpoch.value

  watch(
    queryKey,
    () => {
      // Rows from another library or collection are not a useful stand-in for this one, so only a
      // query change within the same scope keeps them. A new Title order reshuffles every row, so
      // nothing on screen stands in for it either.
      const sameScope = options.endpoint.value !== null && options.endpoint.value === loadedEndpoint
      const orderChanged = loadedTitleOrderEpoch !== titleOrderEpoch.value
      loadedTitleOrderEpoch = titleOrderEpoch.value
      startQuery(sameScope && !orderChanged && hasContentToPreserve())
    },
    { immediate: true },
  )

  return {
    slots,
    total,
    bookTotal,
    workTotal,
    loading,
    initialized,
    error,
    ensureRange,
    showRange,
    reset,
    retry,
    contiguousPrefix,
    loadedCards,
    booksProxy,
    updateBook,
    updateBooks,
    removeBooks,
    prependBooks,
  }
}
