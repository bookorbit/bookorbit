import { onScopeDispose, ref } from 'vue'
import { api } from '@/lib/api'
import type { BookCard, BookDockFile, BookDockFilesPage, BookQuery, BooksPage } from '@bookorbit/types'

const PAGE_SIZE = 6
const DEBOUNCE_MS = 300

export type FulfilmentSource = 'book' | 'dockFile'

export interface FulfilmentChoice {
  source: FulfilmentSource
  id: number
}

/**
 * Search behind the "close this request" step.
 *
 * The endpoint has always taken a `matchedBookId` or a `bookDockFileId`, and the drawer asked the
 * operator to type them: "Book ID, e.g. 128". Nobody knows those numbers. This turns both into a
 * search over the thing being named, and the numeric id never reaches the screen.
 */
export function useFulfilmentPicker() {
  const source = ref<FulfilmentSource>('book')
  const query = ref('')
  const books = ref<BookCard[]>([])
  const dockFiles = ref<BookDockFile[]>([])
  const searching = ref(false)
  const selected = ref<FulfilmentChoice | null>(null)
  const page = ref(1)
  const totalPages = ref(0)
  const failedPage = ref<number | null>(null)

  let timer: ReturnType<typeof setTimeout> | null = null
  let controller: AbortController | null = null
  let generation = 0

  async function fetchPage(term: string, targetPage: number, signal: AbortSignal) {
    if (source.value === 'book') {
      const body: BookQuery = {
        q: term.replace(/\s+/g, ' '),
        sort: [{ field: 'relevance', dir: 'desc' }],
        pagination: { page: targetPage - 1, size: PAGE_SIZE },
      }
      const res = await api('/api/v1/books/query?matchAllTerms=true', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = (await res.json()) as BooksPage
      return { books: data.items, dockFiles: [], total: data.total }
    }

    const params = new URLSearchParams({ search: term, page: String(targetPage), limit: String(PAGE_SIZE), sort: 'createdAt', order: 'desc' })
    const res = await api(`/api/v1/book-dock/files?${params}`, { signal })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = (await res.json()) as BookDockFilesPage
    return { books: [], dockFiles: data.items, total: data.total }
  }

  async function runSearch(term: string, targetPage: number, gen: number): Promise<void> {
    const requestController = new AbortController()
    controller = requestController
    searching.value = true
    failedPage.value = null

    try {
      let result = await fetchPage(term, targetPage, requestController.signal)
      if (gen !== generation) return
      // A library or dock change may remove the requested page between searches.
      if (targetPage > 1 && (targetPage - 1) * PAGE_SIZE >= result.total) {
        targetPage = 1
        result = await fetchPage(term, targetPage, requestController.signal)
        if (gen !== generation) return
      }
      books.value = result.books
      dockFiles.value = result.dockFiles
      page.value = targetPage
      totalPages.value = Math.ceil(result.total / PAGE_SIZE)
      selected.value = null
    } catch {
      if (gen === generation) failedPage.value = targetPage
    } finally {
      if (gen === generation) {
        controller = null
        searching.value = false
      }
    }
  }

  function cancelSearch(): void {
    generation += 1
    if (timer) clearTimeout(timer)
    timer = null
    controller?.abort()
    controller = null
  }

  /** Debounced, because this runs against the whole library and fires on every keystroke. */
  function search(term: string): void {
    cancelSearch()
    query.value = term
    books.value = []
    dockFiles.value = []
    page.value = 1
    totalPages.value = 0
    failedPage.value = null
    selected.value = null

    const trimmed = term.trim()
    searching.value = trimmed.length > 0
    if (!trimmed) return

    const gen = generation
    timer = setTimeout(() => {
      timer = null
      void runSearch(trimmed, 1, gen)
    }, DEBOUNCE_MS)
  }

  function goToPage(targetPage: number): void {
    if (searching.value || targetPage === page.value || targetPage < 1 || targetPage > totalPages.value) return
    void runSearch(query.value.trim(), targetPage, generation)
  }

  function retrySearch(): void {
    if (searching.value || failedPage.value === null) return
    void runSearch(query.value.trim(), failedPage.value, generation)
  }

  onScopeDispose(cancelSearch)

  /** Switching source drops the selection: a book id is not a dock file id and must not survive. */
  function setSource(next: FulfilmentSource): void {
    if (source.value === next) return
    source.value = next
    search(query.value)
  }

  function select(choice: FulfilmentChoice): void {
    selected.value = choice.id === selected.value?.id && choice.source === selected.value?.source ? null : choice
  }

  function isSelected(choice: FulfilmentChoice): boolean {
    return selected.value?.source === choice.source && selected.value?.id === choice.id
  }

  function reset(): void {
    source.value = 'book'
    search('')
  }

  /** Exactly the shape the fulfil endpoint takes, so the page never rebuilds it by hand. */
  function toPayload(): { matchedBookId?: number; bookDockFileId?: number } | null {
    const choice = selected.value
    if (!choice) return null
    return choice.source === 'book' ? { matchedBookId: choice.id } : { bookDockFileId: choice.id }
  }

  return {
    source,
    query,
    books,
    dockFiles,
    searching,
    page,
    totalPages,
    failedPage,
    selected,
    search,
    goToPage,
    retrySearch,
    setSource,
    select,
    isSelected,
    reset,
    toPayload,
  }
}
