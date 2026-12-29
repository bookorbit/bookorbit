import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => vi.fn<(path: string) => Promise<unknown>>())
const push = vi.hoisted(() => vi.fn<(to: unknown) => Promise<void>>().mockResolvedValue(undefined))
vi.mock('@/lib/api', () => ({ api }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))

const { useNextIssue } = await import('../useNextIssue')

const NEXT = { bookId: 150, fileId: 1500, format: 'cbz', title: 'October', seriesIndex: '55' }

function answer({ kind = 'periodical', next = NEXT as unknown, ok = true } = {}) {
  api.mockImplementation(async (path) => ({
    ok,
    json: async () => (path.includes('/next') ? { next } : { seriesMemberships: [{ seriesId: 191, kind, displayOrder: 0 }] }),
  }))
}

describe('useNextIssue', () => {
  const beforeOpen = vi.fn<() => Promise<void>>()

  beforeEach(() => {
    api.mockReset()
    push.mockClear()
    beforeOpen.mockReset().mockResolvedValue(undefined)
    answer()
  })

  function setup(enabled = true) {
    return useNextIssue(149, { enabled: ref(enabled), beforeOpen })
  }

  it('asks once, a page before the end, and offers the next issue only on the last page', async () => {
    const { nextIssue, followPage } = setup()

    followPage(80, 100)
    expect(api).not.toHaveBeenCalled()

    followPage(99, 100)
    await flushPromises()
    expect(nextIssue.value).toBeNull()

    followPage(100, 100)
    await flushPromises()
    expect(nextIssue.value).toEqual(NEXT)
    expect(api.mock.calls.map(([path]) => path)).toEqual(['/api/v1/books/149', '/api/v1/series/191/books/149/next?includeDjvu=true'])

    followPage(40, 100)
    expect(nextIssue.value).toBeNull()
  })

  it('offers nothing for a book that is not an issue, in a peek, or when the server fails', async () => {
    answer({ kind: 'books' })
    const book = setup()
    book.followPage(10, 10)
    await flushPromises()
    expect(book.nextIssue.value).toBeNull()
    expect(api).toHaveBeenCalledTimes(1)

    api.mockClear()
    setup(false).followPage(10, 10)
    expect(api).not.toHaveBeenCalled()

    api.mockRejectedValue(new Error('offline'))
    const offline = setup()
    offline.followPage(10, 10)
    await flushPromises()
    expect(offline.nextIssue.value).toBeNull()
  })

  it('stays away once put away', async () => {
    const { nextIssue, followPage, dismissNextIssue } = setup()
    followPage(10, 10)
    await flushPromises()
    dismissNextIssue()
    followPage(9, 10)
    followPage(10, 10)

    expect(nextIssue.value).toBeNull()
  })

  it('saves the place first, then opens the issue in its own format, once', async () => {
    const { followPage, openNextIssue } = setup()
    followPage(10, 10)
    await flushPromises()
    let saved = () => {}
    beforeOpen.mockImplementation(() => new Promise((resolve) => (saved = resolve)))

    const first = openNextIssue()
    await openNextIssue()
    expect(push).not.toHaveBeenCalled()
    saved()
    await first

    expect(push).toHaveBeenCalledExactlyOnceWith({ name: 'reader', params: { bookId: 150, fileId: 1500 }, query: { format: 'cbz' } })
  })
})
