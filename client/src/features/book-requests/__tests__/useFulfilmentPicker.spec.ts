// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, type EffectScope } from 'vue'

const { apiMock } = vi.hoisted(() => ({ apiMock: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>() }))
vi.mock('@/lib/api', () => ({ api: apiMock }))

import { useFulfilmentPicker } from '../composables/useFulfilmentPicker'

function ok(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as Response
}

/** The composable debounces, so every search assertion has to let the timer run. */
async function settle(ms = 400) {
  await vi.advanceTimersByTimeAsync(ms)
}

describe('useFulfilmentPicker', () => {
  let scope: EffectScope

  beforeEach(() => {
    vi.resetAllMocks()
    vi.useFakeTimers()
    scope = effectScope()
  })

  afterEach(() => {
    scope.stop()
    vi.useRealTimers()
  })

  it('builds the payload the fulfil endpoint takes, never a raw id on screen', () => {
    const picker = scope.run(useFulfilmentPicker)!

    expect(picker.toPayload()).toBeNull()

    picker.select({ source: 'book', id: 128 })
    expect(picker.toPayload()).toEqual({ matchedBookId: 128 })

    picker.setSource('dockFile')
    picker.select({ source: 'dockFile', id: 42 })
    expect(picker.toPayload()).toEqual({ bookDockFileId: 42 })
  })

  it('drops the selection when the source changes, because a book id is not a dock file id', () => {
    const picker = scope.run(useFulfilmentPicker)!

    picker.select({ source: 'book', id: 128 })
    picker.setSource('dockFile')

    expect(picker.selected.value).toBeNull()
    expect(picker.toPayload()).toBeNull()
  })

  it('toggles a selected row off when it is picked again', () => {
    const picker = scope.run(useFulfilmentPicker)!

    picker.select({ source: 'book', id: 128 })
    expect(picker.isSelected({ source: 'book', id: 128 })).toBe(true)

    picker.select({ source: 'book', id: 128 })
    expect(picker.selected.value).toBeNull()
  })

  it('searches the library for books and the dock for files', async () => {
    apiMock.mockResolvedValue(ok({ items: [{ id: 1, title: 'Watchers' }], total: 1, page: 0, size: 6 }))
    const picker = scope.run(useFulfilmentPicker)!

    picker.search('watchers')
    await settle()
    expect(apiMock.mock.calls[0]?.[0]).toBe('/api/v1/books/query?matchAllTerms=true')
    expect(picker.books.value).toHaveLength(1)

    apiMock.mockResolvedValue(ok({ items: [{ id: 9, fileName: 'watchers.epub' }], total: 1, page: 1, size: 6 }))
    picker.setSource('dockFile')
    await settle()
    expect(apiMock.mock.calls[1]?.[0]).toContain('/api/v1/book-dock/files?')
    expect(picker.dockFiles.value).toHaveLength(1)
  })

  it('clears results for an emptied box without spending a request on it', async () => {
    apiMock.mockResolvedValue(ok({ items: [{ id: 1, title: 'Watchers' }], total: 1, page: 0, size: 6 }))
    const picker = scope.run(useFulfilmentPicker)!

    picker.search('watchers')
    await settle()
    expect(picker.books.value).toHaveLength(1)

    picker.search('   ')
    await settle()
    expect(picker.books.value).toEqual([])
    expect(apiMock).toHaveBeenCalledTimes(1)
  })

  it('keeps only the last search when a fast typist outruns the debounce', async () => {
    apiMock.mockResolvedValue(ok({ items: [], total: 0, page: 0, size: 6 }))
    const picker = scope.run(useFulfilmentPicker)!

    picker.search('w')
    picker.search('wa')
    picker.search('wat')
    await settle()

    expect(apiMock).toHaveBeenCalledTimes(1)
  })

  it('keeps the displayed page when a later page fails and retries that page', async () => {
    const firstPage = { items: [{ id: 1, title: 'Watchers' }], total: 7, page: 0, size: 6 }
    const secondPage = { items: [{ id: 7, title: 'Watchers in the Woods' }], total: 7, page: 1, size: 6 }
    apiMock.mockResolvedValueOnce(ok(firstPage)).mockRejectedValueOnce(new Error('Network error')).mockResolvedValueOnce(ok(secondPage))
    const picker = scope.run(useFulfilmentPicker)!

    picker.search('watchers')
    await settle()
    picker.select({ source: 'book', id: 1 })
    expect(picker.totalPages.value).toBe(2)

    picker.goToPage(2)
    await settle()
    expect(picker.failedPage.value).toBe(2)
    expect(picker.page.value).toBe(1)
    expect(picker.books.value).toEqual(firstPage.items)

    picker.retrySearch()
    await settle()
    expect(picker.failedPage.value).toBeNull()
    expect(picker.page.value).toBe(2)
    expect(picker.books.value).toEqual(secondPage.items)
    expect(picker.selected.value).toBeNull()
    expect(apiMock.mock.calls[1]?.[1]?.body).toBe(apiMock.mock.calls[2]?.[1]?.body)
    expect(JSON.parse(apiMock.mock.calls[2]![1]!.body as string)).toEqual({
      q: 'watchers',
      sort: [{ field: 'relevance', dir: 'desc' }],
      pagination: { page: 1, size: 6 },
    })
  })

  it('ignores an old library page that resolves after switching to the Dock', async () => {
    let resolveOutdated!: (response: Response) => void
    const outdated = new Promise<Response>((resolve) => {
      resolveOutdated = resolve
    })
    apiMock
      .mockResolvedValueOnce(ok({ items: [{ id: 1, title: 'Watchers' }], total: 7, page: 0, size: 6 }))
      .mockReturnValueOnce(outdated)
      .mockResolvedValueOnce(ok({ items: [{ id: 9, fileName: 'watchers.epub' }], total: 7, page: 1, size: 6 }))
      .mockResolvedValueOnce(ok({ items: [{ id: 10, fileName: 'watchers.m4b' }], total: 7, page: 2, size: 6 }))
    const picker = scope.run(useFulfilmentPicker)!

    picker.search('watchers')
    await settle()
    picker.goToPage(2)
    picker.setSource('dockFile')
    await settle()
    resolveOutdated(ok({ items: [{ id: 7, title: 'Watchers in the Woods' }], total: 7, page: 1, size: 6 }))
    await settle()

    expect(apiMock.mock.calls[1]?.[1]?.signal?.aborted).toBe(true)
    expect(picker.books.value).toEqual([])
    expect(picker.dockFiles.value).toEqual([{ id: 9, fileName: 'watchers.epub' }])
    expect(picker.page.value).toBe(1)

    picker.goToPage(2)
    await settle()
    const params = new URLSearchParams(apiMock.mock.calls[3]?.[0].split('?')[1])
    expect(params.get('page')).toBe('2')
    expect(picker.dockFiles.value).toEqual([{ id: 10, fileName: 'watchers.m4b' }])
  })
})
