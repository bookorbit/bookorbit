import { computed, ref, watch } from 'vue'
import type { BookDetail, BookDetailReadAloudSyncDeferral, ReadAloudProgressSync } from '@bookorbit/types'
import { api } from '@/lib/api'

const SYNC_CHECK_DELAY_MS = 300

export function useReadAloudSyncStatus(getBook: () => BookDetail & BookDetailReadAloudSyncDeferral) {
  const sync = ref(getBook().readAloudSync)
  const loadState = ref<'loading' | 'failed' | null>(null)
  const retryCount = ref(0)
  /** The book whose `sync` holds a real answer; a refetch of that book revalidates quietly instead of showing "checking" again. */
  let settledBookId: number | null = null
  let cancelPending: (() => void) | null = null

  watch(
    [() => getBook().id, () => getBook().readAloudSync, () => getBook().readAloudSyncDeferred, retryCount],
    ([bookId, initialSync, deferred], _previous, onCleanup) => {
      if (!deferred) {
        sync.value = initialSync
        loadState.value = null
        settledBookId = bookId
        return
      }

      const revalidating = settledBookId === bookId
      if (!revalidating) {
        settledBookId = null
        sync.value = initialSync
        loadState.value = 'loading'
      }

      const request = new AbortController()
      async function load() {
        try {
          const response = await api(`/api/v1/books/${bookId}/read-aloud-sync`, { signal: request.signal })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          const result = (await response.json()) as ReadAloudProgressSync
          if (request.signal.aborted) return
          sync.value = result
          loadState.value = null
          settledBookId = bookId
        } catch {
          if (!request.signal.aborted && !revalidating) loadState.value = 'failed'
        }
      }

      const timer = setTimeout(load, SYNC_CHECK_DELAY_MS)
      const cancel = () => {
        clearTimeout(timer)
        request.abort()
      }
      cancelPending = cancel
      onCleanup(() => {
        cancel()
        if (cancelPending === cancel) cancelPending = null
      })
    },
    { immediate: true },
  )

  /** Takes an authoritative answer (such as a save response) and drops any check still in flight, which could only be older. */
  function apply(value: ReadAloudProgressSync) {
    cancelPending?.()
    sync.value = value
    loadState.value = null
  }

  function retry() {
    retryCount.value += 1
  }

  return { sync: computed(() => sync.value), loadState, apply, retry }
}
