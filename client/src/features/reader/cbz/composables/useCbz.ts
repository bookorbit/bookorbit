import { onScopeDispose, ref } from 'vue'
import type { BookDetail, ComicPageCountResponse } from '@bookorbit/types'
import { api } from '@/lib/api'
import { primarySeriesMembership } from '@/features/series/lib/series-membership'

export function useCbz(fileId: number, bookId: number, source: 'cbz' | 'djvu' = 'cbz') {
  const pageCount = ref(0)
  const bookTitle = ref('')
  const seriesId = ref<number | null>(null)
  /** An issue of a magazine, whose next issue may be a PDF where this one is a CBZ. */
  const isIssue = ref(false)
  const loading = ref(true)
  const error = ref<string | null>(null)

  let controller: AbortController | null = null
  let disposed = false
  onScopeDispose(() => {
    disposed = true
    controller?.abort()
  })

  function pageUrl(n: number): string {
    return `/api/v1/${source}/files/${fileId}/pages/${n}${source === 'djvu' ? '?size=2560' : ''}`
  }

  // DjVu pages are rendered on the server, so a thumbnail asks for its smallest render.
  function thumbnailUrl(n: number): string {
    return `/api/v1/${source}/files/${fileId}/pages/${n}${source === 'djvu' ? '?size=1280' : ''}`
  }

  async function load(): Promise<void> {
    controller?.abort()
    const request = new AbortController()
    controller = request
    loading.value = true
    error.value = null
    try {
      // The book detail only supplies the title and series; the pages open without it.
      const [pagesRes, bookRes] = await Promise.all([
        api(`/api/v1/${source}/files/${fileId}/pages`, { signal: request.signal }),
        api(`/api/v1/books/${bookId}`, { signal: request.signal }).catch(() => null),
      ])
      if (!pagesRes.ok) throw new Error('Reader request failed')
      const [pagesData, bookData] = await Promise.all([
        pagesRes.json() as Promise<ComicPageCountResponse>,
        bookRes?.ok ? (bookRes.json() as Promise<BookDetail>).catch(() => null) : Promise.resolve(null),
      ])
      if (!Number.isInteger(pagesData.pageCount) || pagesData.pageCount < 1) throw new Error('Invalid page count')
      if (disposed || controller !== request) return
      pageCount.value = pagesData.pageCount
      bookTitle.value = bookData?.title || bookData?.files?.find((file) => file.id === fileId)?.filename?.replace(/\.[^.]+$/, '') || ''
      const primary = primarySeriesMembership(bookData)
      seriesId.value = primary?.seriesId ?? bookData?.seriesId ?? null
      isIssue.value = primary?.kind === 'periodical'
    } catch {
      if (!disposed && controller === request && !request.signal.aborted) error.value = 'reader.pageImages.loadFailed'
    } finally {
      if (!disposed && controller === request) loading.value = false
    }
  }

  return { pageCount, bookTitle, seriesId, isIssue, loading, error, pageUrl, thumbnailUrl, load }
}
