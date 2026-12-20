import { ref, watch } from 'vue'
import type { BookDetail } from '@bookorbit/types'
import { api } from '@/lib/api'

type Review = { status: 'loading' } | { status: 'ready'; text: string } | { status: 'error' }

export function useHistoryPersonalReview(bookId: () => number) {
  const review = ref<Review>({ status: 'loading' })
  const retries = ref(0)

  watch(
    [bookId, retries],
    async ([id], _, onCleanup) => {
      const request = new AbortController()
      onCleanup(() => request.abort())
      review.value = { status: 'loading' }

      try {
        const response = await api(`/api/v1/books/${id}/personal-note`, { signal: request.signal })
        if (!response.ok && response.status !== 403 && response.status !== 404) {
          throw new Error(`Could not load personal review: ${response.status}`)
        }
        const result = response.ok ? ((await response.json()) as Pick<BookDetail, 'personalNote'>) : null
        if (!request.signal.aborted) review.value = { status: 'ready', text: result?.personalNote?.trim() ?? '' }
      } catch {
        if (!request.signal.aborted) review.value = { status: 'error' }
      }
    },
    { immediate: true },
  )

  function retry() {
    retries.value++
  }

  return { review, retry }
}
