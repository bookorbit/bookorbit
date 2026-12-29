import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchReadingHistoryPage, fetchReadingHistorySummary, type ReadingHistoryListParams } from '../api/reading-history.api'

const mocks = vi.hoisted(() => ({ api: vi.fn<(url: string) => Promise<Response>>() }))

vi.mock('@/lib/api', () => ({ api: mocks.api }))

const ALL: ReadingHistoryListParams = {
  year: null,
  quarter: null,
  outcomes: ['completed'],
  search: '',
  bookId: null,
  libraryId: null,
  sort: 'newest',
}

function asked() {
  const { pathname, searchParams } = new URL(mocks.api.mock.calls[0]![0], 'http://localhost')
  return { pathname, query: Object.fromEntries(searchParams) }
}

beforeEach(() => {
  mocks.api.mockReset()
  mocks.api.mockImplementation(async () => Response.json({}))
})

describe('reading history requests', () => {
  it('narrow the list and the summary to a library', async () => {
    await fetchReadingHistoryPage({ ...ALL, year: 2026, quarter: 2, libraryId: 3 }, 0, 50)
    expect(asked()).toEqual({
      pathname: '/api/v1/reading-history',
      query: { year: '2026', quarter: '2', libraryId: '3', outcomes: 'completed', sort: 'newest', offset: '0', limit: '50' },
    })

    mocks.api.mockClear()
    await fetchReadingHistorySummary({ year: 2026, quarter: null, libraryId: 3 })
    expect(asked()).toEqual({ pathname: '/api/v1/reading-history/summary', query: { year: '2026', libraryId: '3' } })
  })

  it('leave the library out when every one is meant, for servers that do not know it', async () => {
    await fetchReadingHistoryPage(ALL, 0, 50)
    expect(asked().query).not.toHaveProperty('libraryId')

    mocks.api.mockClear()
    await fetchReadingHistorySummary({ year: null, quarter: null, libraryId: null })
    expect(mocks.api.mock.calls[0]![0]).toBe('/api/v1/reading-history/summary')
  })
})
