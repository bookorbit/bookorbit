import { computed, ref, toValue, type MaybeRefOrGetter } from 'vue'
import { api } from '@/lib/api'
import { jsonBody } from '@/lib/api-json'

/** A bookmark on one page of a PDF. Not a PDF outline entry, which the viewer calls a bookmark. */
export interface PdfPageBookmark {
  id: number
  bookId: number
  bookFileId: number | null
  /** Zero-based. */
  pageIndex: number
  title: string
  note: string | null
  createdAt: string
}

interface PageBookmarkResponse {
  id: number
  bookId: number
  bookFileId?: number | null
  pageIndex?: number | null
  title: string
  note?: string | null
  createdAt: string
}

export interface PdfBookmarkToggle {
  action: 'add' | 'remove'
  ok: boolean
}

interface UsePdfBookmarksOptions {
  bookId: MaybeRefOrGetter<number>
  fileId: MaybeRefOrGetter<number>
  /** Zero-based indexes of the pages on screen, first page first. */
  visiblePages: MaybeRefOrGetter<readonly number[]>
}

async function send(path: string, init?: RequestInit): Promise<Response | null> {
  try {
    return await (init ? api(path, init) : api(path))
  } catch {
    return null
  }
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return null
  }
}

// A server that predates page bookmarks answers with rows that carry no page, which must not reach the list.
function toPageBookmark(raw: PageBookmarkResponse | null | undefined): PdfPageBookmark | null {
  if (!raw || typeof raw.pageIndex !== 'number' || !Number.isInteger(raw.pageIndex) || raw.pageIndex < 0) return null
  return {
    id: raw.id,
    bookId: raw.bookId,
    bookFileId: raw.bookFileId ?? null,
    pageIndex: raw.pageIndex,
    title: raw.title,
    note: raw.note ?? null,
    createdAt: raw.createdAt,
  }
}

function sortByPage(items: PdfPageBookmark[]): PdfPageBookmark[] {
  return [...items].sort((a, b) => a.pageIndex - b.pageIndex || a.id - b.id)
}

/**
 * The page bookmarks of one PDF file, kept in page order. Every request runs after the one before
 * it, so pressing the toggle twice quickly adds and then removes instead of racing two requests.
 */
export function usePdfBookmarks(options: UsePdfBookmarksOptions) {
  const bookmarks = ref<PdfPageBookmark[]>([])
  const loading = ref(false)
  const loadError = ref(false)
  let loadGeneration = 0
  let queue: Promise<unknown> = Promise.resolve()

  const visibleBookmarks = computed(() => {
    const visible = new Set(toValue(options.visiblePages))
    return bookmarks.value.filter((bookmark) => visible.has(bookmark.pageIndex))
  })
  const currentBookmarked = computed(() => visibleBookmarks.value.length > 0)

  function scope() {
    return { bookId: toValue(options.bookId), fileId: toValue(options.fileId) }
  }

  function inScope(bookId: number, fileId: number) {
    const current = scope()
    return current.bookId === bookId && current.fileId === fileId
  }

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task)
    queue = run.catch(() => undefined)
    return run
  }

  function isBookmarked(pageIndex: number) {
    return bookmarks.value.some((bookmark) => bookmark.pageIndex === pageIndex)
  }

  function load(): Promise<void> {
    const generation = ++loadGeneration
    loading.value = true
    loadError.value = false
    bookmarks.value = []
    return enqueue(async () => {
      if (generation !== loadGeneration) return
      const { bookId, fileId } = scope()
      const response = await send(`/api/v1/books/${bookId}/bookmarks?kind=page&readerFileId=${fileId}`)
      const body = response?.ok ? await readJson(response) : null
      if (generation !== loadGeneration) return
      loading.value = false
      if (!Array.isArray(body)) {
        loadError.value = true
        return
      }
      bookmarks.value = sortByPage(body.map(toPageBookmark).filter((bookmark): bookmark is PdfPageBookmark => bookmark !== null))
    })
  }

  async function create(pageIndex: number, title: string): Promise<boolean> {
    const { bookId, fileId } = scope()
    const response = await send(`/api/v1/books/${bookId}/bookmarks`, jsonBody('POST', { bookFileId: fileId, page: pageIndex, title }))
    if (!response?.ok) return false
    const created = toPageBookmark((await readJson(response)) as PageBookmarkResponse | null)
    if (!created) return false
    if (inScope(bookId, fileId)) bookmarks.value = sortByPage([...bookmarks.value, created])
    return true
  }

  async function destroy(ids: readonly number[]): Promise<boolean> {
    const { bookId, fileId } = scope()
    let ok = true
    for (const id of ids) {
      const response = await send(`/api/v1/books/${bookId}/bookmarks/${id}`, { method: 'DELETE' })
      // A bookmark already deleted elsewhere is as good as deleted here.
      if (!response || (!response.ok && response.status !== 404)) {
        ok = false
        continue
      }
      if (inScope(bookId, fileId)) bookmarks.value = bookmarks.value.filter((bookmark) => bookmark.id !== id)
    }
    return ok
  }

  function toggleOn(pages: readonly number[], title: string): Promise<PdfBookmarkToggle> {
    const anchor = pages[0]
    return enqueue(async () => {
      const marked = bookmarks.value.filter((bookmark) => pages.includes(bookmark.pageIndex))
      if (marked.length > 0) return { action: 'remove', ok: await destroy(marked.map((bookmark) => bookmark.id)) }
      if (anchor === undefined) return { action: 'add', ok: true }
      return { action: 'add', ok: await create(anchor, title) }
    })
  }

  /** Adds a bookmark on the page, or removes the one it has. */
  function toggle(pageIndex: number, title: string) {
    return toggleOn([pageIndex], title)
  }

  /**
   * A spread has two pages and a scrolled view can show several, but the button is one: it reads as
   * marked when any of them is, removes every mark on them, and otherwise marks the first.
   */
  function toggleVisible(title: string) {
    return toggleOn([...toValue(options.visiblePages)], title)
  }

  // Both fields are always sent: an omitted note would leave the old one in place.
  function update(id: number, title: string, note: string | null): Promise<boolean> {
    return enqueue(async () => {
      const { bookId, fileId } = scope()
      const response = await send(`/api/v1/books/${bookId}/bookmarks/${id}`, jsonBody('PATCH', { title, note }))
      if (!response?.ok) return false
      const updated = (await readJson(response)) as Pick<PageBookmarkResponse, 'title' | 'note'> | null
      if (!updated || !inScope(bookId, fileId)) return true
      bookmarks.value = bookmarks.value.map((bookmark) =>
        bookmark.id === id ? { ...bookmark, title: updated.title, note: updated.note ?? null } : bookmark,
      )
      return true
    })
  }

  function remove(id: number): Promise<boolean> {
    return enqueue(() => destroy([id]))
  }

  return {
    bookmarks,
    loading,
    loadError,
    visibleBookmarks,
    currentBookmarked,
    isBookmarked,
    load,
    toggle,
    toggleVisible,
    update,
    remove,
  }
}
