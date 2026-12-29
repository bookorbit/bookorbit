import { computed, ref, type Ref } from 'vue'
import { useRouter } from 'vue-router'
import type { BookDetail } from '@bookorbit/types'
import { api } from '@/lib/api'
import { primarySeriesMembership } from '@/features/series/lib/series-membership'
import { useSeriesNextBook } from '../../shared/composables/useSeriesNextBook'

/**
 * Offers the next issue of a magazine on the last page of a PDF. The magazine is looked up one page
 * before the end, so a PDF that is not an issue costs one request, and only when it is finished.
 */
export function useNextIssue(bookId: number, { enabled, beforeOpen }: { enabled: Ref<boolean>; beforeOpen: () => Promise<void> }) {
  const router = useRouter()
  const { nextBook, load } = useSeriesNextBook(null)
  const atLastPage = ref(false)
  const dismissed = ref(false)
  let asked = false
  let opening = false

  const nextIssue = computed(() => (enabled.value && atLastPage.value && !dismissed.value ? nextBook.value : null))

  async function find() {
    asked = true
    try {
      const res = await api(`/api/v1/books/${bookId}`)
      if (!res.ok) return
      const primary = primarySeriesMembership((await res.json()) as BookDetail)
      if (primary?.kind === 'periodical') await load(primary.seriesId, bookId)
    } catch {
      // Without an answer the reader ends at the last page, as it does for any other PDF.
    }
  }

  function followPage(pageNumber: number, totalPages: number) {
    atLastPage.value = totalPages > 0 && pageNumber >= totalPages
    if (enabled.value && !asked && totalPages > 0 && pageNumber >= totalPages - 1) void find()
  }

  async function openNextIssue() {
    const target = nextBook.value
    if (!target || opening) return
    opening = true
    try {
      await beforeOpen()
      await router.push({ name: 'reader', params: { bookId: target.bookId, fileId: target.fileId }, query: { format: target.format } })
    } finally {
      opening = false
    }
  }

  function dismissNextIssue() {
    dismissed.value = true
  }

  return { nextIssue, followPage, openNextIssue, dismissNextIssue }
}
