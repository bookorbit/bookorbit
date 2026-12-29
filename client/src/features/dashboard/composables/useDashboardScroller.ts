import { onMounted, ref } from 'vue'

import {
  DASHBOARD_SCROLLER_BATCH_MAX,
  type BookCard,
  type DashboardIssueStack,
  type ScrollerType,
  type DashboardScrollerBatchRequest,
  type DashboardScrollerBatchResponse,
  type DashboardScrollerBatchResult,
} from '@bookorbit/types'
import { api } from '@/lib/api'
import { useBookProgressRefresh } from '@/features/book/composables/useBookProgressRefresh'
import { useCollections } from '@/features/collection/composables/useCollections'
import { listIdField } from '../lib/list-shelf'

type PendingScrollerRequest = {
  item: DashboardScrollerBatchRequest['items'][number]
  resolve: (result: DashboardScrollerBatchResult) => void
  reject: (reason?: unknown) => void
}

const pendingRequests: PendingScrollerRequest[] = []
let batchScheduled = false
let requestSequence = 0

function scheduleBatch(): void {
  if (batchScheduled) return
  batchScheduled = true
  queueMicrotask(() => void flushBatch())
}

async function flushBatch(): Promise<void> {
  batchScheduled = false
  const batch = pendingRequests.splice(0, DASHBOARD_SCROLLER_BATCH_MAX)
  if (batch.length === 0) return
  if (pendingRequests.length > 0) scheduleBatch()

  try {
    const body: DashboardScrollerBatchRequest = { items: batch.map((request) => request.item) }
    const response = await api('/api/v1/dashboard/scrollers/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!response.ok) throw new Error('Dashboard scroller batch failed')

    const payload: DashboardScrollerBatchResponse = await response.json()
    const resultsById = new Map(payload.items.map((item) => [item.id, item]))
    for (const request of batch) {
      const result = resultsById.get(request.item.id)
      if (result) request.resolve(result)
      else request.reject(new Error('Dashboard scroller batch result missing'))
    }
  } catch (error) {
    for (const request of batch) request.reject(error)
  }
}

function requestScroller(type: ScrollerType, limit: number, listId?: number): Promise<DashboardScrollerBatchResult> {
  return new Promise((resolve, reject) => {
    requestSequence += 1
    pendingRequests.push({
      item: {
        id: String(requestSequence),
        type,
        limit,
        ...listIdField(type, listId),
        ...(type === 'recently-added' ? { stackIssues: true } : {}),
      },
      resolve,
      reject,
    })
    scheduleBatch()
  })
}

/** `listId` is the Smart Scope or collection a shelf of that type shows. */
export function useDashboardScroller(type: ScrollerType, limit = 20, listId?: number) {
  const books = ref<BookCard[]>([])
  /** Issues of a magazine that arrived together, by the book whose cover they stand behind. */
  const stacks = ref<ReadonlyMap<number, DashboardIssueStack>>(new Map())
  const loading = ref(true)
  const error = ref(false)

  async function load() {
    loading.value = true
    error.value = false
    await update()
  }

  /** Swaps the covers in place, for a change the reader made on the page and is looking at. */
  async function update() {
    try {
      const result = await requestScroller(type, limit, listId)
      books.value = result.books
      stacks.value = new Map((result.stacks ?? []).map((stack) => [stack.bookId, stack]))
      error.value = result.failed
    } catch {
      error.value = true
    } finally {
      loading.value = false
    }
  }

  useBookProgressRefresh(load)
  if (type === 'collection') {
    useCollections().onBookMembershipChanged((collectionId) => {
      if (collectionId === listId) void update()
    })
  }
  onMounted(load)
  return { books, stacks, loading, error, refresh: load }
}
