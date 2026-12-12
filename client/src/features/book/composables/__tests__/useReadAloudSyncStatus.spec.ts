import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, reactive } from 'vue'
import type { BookDetail, BookDetailReadAloudSyncDeferral, ReadAloudProgressSync } from '@bookorbit/types'

const mocks = vi.hoisted(() => ({
  api: vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(),
}))

vi.mock('@/lib/api', () => ({
  api: mocks.api,
}))

import { useReadAloudSyncStatus } from '../useReadAloudSyncStatus'

type Book = BookDetail & BookDetailReadAloudSyncDeferral

function makeSync(overrides: Partial<ReadAloudProgressSync> = {}): ReadAloudProgressSync {
  return {
    mode: 'auto',
    state: 'enabled',
    unavailableReason: null,
    overlayFileId: 1,
    audioDurationSeconds: 3600,
    overlayDurationSeconds: 3600,
    durationDifferenceSeconds: 0,
    durationDifferenceRatio: 0,
    koreaderDownloadAvailable: true,
    ...overrides,
  }
}

const placeholder = makeSync({ state: 'unavailable', unavailableReason: 'missing_duration', overlayDurationSeconds: null })

function makeBook(id: number, extra: Partial<Book> = {}): Book {
  return { id, readAloudSync: { ...placeholder }, readAloudSyncDeferred: true, ...extra } as Book
}

function makeResponse(data: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => data } as Response
}

function mountStatus(book: Book) {
  const state = reactive({ book })
  const scope = effectScope()
  const status = scope.run(() => useReadAloudSyncStatus(() => state.book))!
  return { state, scope, status }
}

describe('useReadAloudSyncStatus', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.api.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('takes a book that was not deferred as it is, without asking the server', async () => {
    const full = makeSync({ overlayDurationSeconds: 3590 })
    const { status, scope } = mountStatus(makeBook(7, { readAloudSync: full, readAloudSyncDeferred: undefined }))

    await vi.advanceTimersByTimeAsync(1000)

    expect(status.sync.value).toEqual(full)
    expect(status.loadState.value).toBeNull()
    expect(mocks.api).not.toHaveBeenCalled()
    scope.stop()
  })

  it('shows a checking state, then the answer, for a deferred book', async () => {
    const answer = makeSync()
    mocks.api.mockResolvedValue(makeResponse(answer))
    const { status, scope } = mountStatus(makeBook(7))

    expect(status.loadState.value).toBe('loading')
    expect(status.sync.value).toEqual(placeholder)

    await vi.advanceTimersByTimeAsync(300)

    expect(mocks.api).toHaveBeenCalledWith('/api/v1/books/7/read-aloud-sync', { signal: expect.any(AbortSignal) })
    expect(status.loadState.value).toBeNull()
    expect(status.sync.value).toEqual(answer)
    scope.stop()
  })

  it('keeps the settled answer while a refetch of the same book revalidates it', async () => {
    const first = makeSync()
    const second = makeSync({ audioDurationSeconds: 7200, overlayDurationSeconds: 7200 })
    mocks.api.mockResolvedValueOnce(makeResponse(first)).mockResolvedValueOnce(makeResponse(second))
    const { state, status, scope } = mountStatus(makeBook(7))
    await vi.advanceTimersByTimeAsync(300)
    expect(status.sync.value).toEqual(first)

    state.book = makeBook(7)
    await nextTick()

    expect(status.loadState.value).toBeNull()
    expect(status.sync.value).toEqual(first)

    await vi.advanceTimersByTimeAsync(300)
    expect(status.sync.value).toEqual(second)
    scope.stop()
  })

  it('keeps the settled answer and stays quiet when a revalidation fails', async () => {
    const first = makeSync()
    mocks.api.mockResolvedValueOnce(makeResponse(first)).mockRejectedValueOnce(new Error('Connection lost'))
    const { state, status, scope } = mountStatus(makeBook(7))
    await vi.advanceTimersByTimeAsync(300)

    state.book = makeBook(7)
    await vi.advanceTimersByTimeAsync(300)

    expect(status.loadState.value).toBeNull()
    expect(status.sync.value).toEqual(first)
    scope.stop()
  })

  it('starts over with a checking state when the reader moves to another book', async () => {
    mocks.api.mockResolvedValueOnce(makeResponse(makeSync())).mockReturnValueOnce(new Promise(() => {}))
    const { state, status, scope } = mountStatus(makeBook(7))
    await vi.advanceTimersByTimeAsync(300)

    state.book = makeBook(8)
    await nextTick()

    expect(status.loadState.value).toBe('loading')
    expect(status.sync.value).toEqual(placeholder)
    await vi.advanceTimersByTimeAsync(300)
    expect(mocks.api.mock.calls[1]?.[0]).toBe('/api/v1/books/8/read-aloud-sync')
    scope.stop()
  })

  it('reports a failed first check and retries on request', async () => {
    const answer = makeSync()
    mocks.api.mockRejectedValueOnce(new Error('Connection lost')).mockResolvedValueOnce(makeResponse(answer))
    const { status, scope } = mountStatus(makeBook(7))

    await vi.advanceTimersByTimeAsync(300)
    expect(status.loadState.value).toBe('failed')

    status.retry()
    await nextTick()
    expect(status.loadState.value).toBe('loading')

    await vi.advanceTimersByTimeAsync(300)
    expect(status.loadState.value).toBeNull()
    expect(status.sync.value).toEqual(answer)
    scope.stop()
  })

  it('treats an error status as a failed check', async () => {
    mocks.api.mockResolvedValue(makeResponse({}, 500))
    const { status, scope } = mountStatus(makeBook(7))

    await vi.advanceTimersByTimeAsync(300)

    expect(status.loadState.value).toBe('failed')
    scope.stop()
  })

  it('drops a check still in flight when a newer answer is applied', async () => {
    mocks.api.mockResolvedValueOnce(makeResponse(makeSync())).mockReturnValueOnce(new Promise(() => {}))
    const { state, status, scope } = mountStatus(makeBook(7))
    await vi.advanceTimersByTimeAsync(300)
    state.book = makeBook(7)
    await vi.advanceTimersByTimeAsync(300)
    const staleCall = mocks.api.mock.calls[1]
    expect(staleCall?.[1]?.signal?.aborted).toBe(false)

    const saved = makeSync({ mode: 'disabled', state: 'disabled' })
    status.apply(saved)

    expect(staleCall?.[1]?.signal?.aborted).toBe(true)
    expect(status.sync.value).toEqual(saved)
    expect(status.loadState.value).toBeNull()
    scope.stop()
  })

  it('cancels the check when the scope is disposed', async () => {
    mocks.api.mockReturnValue(new Promise(() => {}))
    const { status, scope } = mountStatus(makeBook(7))
    await vi.advanceTimersByTimeAsync(300)
    const call = mocks.api.mock.calls[0]

    scope.stop()

    expect(call?.[1]?.signal?.aborted).toBe(true)
    expect(status.loadState.value).toBe('loading')
  })
})
