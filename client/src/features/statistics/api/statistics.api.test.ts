import { describe, it, expect, vi, beforeEach } from 'vitest'
import { api } from '@/lib/api'
import { fetchUserStatisticsSummary } from './statistics.api'
import type { StatisticsFilterConfig } from '@bookorbit/types'

vi.mock('@/lib/api', () => ({ api: vi.fn<(...args: unknown[]) => unknown>() }))

const mockedApi = vi.mocked(api)

function mockOkResponse(data: unknown) {
  return { ok: true, status: 200, json: () => Promise.resolve(data) } as Response
}

function mockErrorResponse(status = 500) {
  return { ok: false, status, json: () => Promise.resolve({}) } as Response
}

const filters: StatisticsFilterConfig = {
  libraryIds: [1, 2],
  booksOverTimeGranularity: 'monthly',
  booksOverTimeRange: 'last-year',
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('fetchUserStatisticsSummary', () => {
  it('returns parsed result on ok response', async () => {
    const data = { booksRead: 10 }
    mockedApi.mockResolvedValue(mockOkResponse(data))

    const result = await fetchUserStatisticsSummary(filters)

    expect(mockedApi).toHaveBeenCalledWith(expect.stringContaining('/api/v1/user-statistics/summary'))
    expect(result).toEqual(data)
  })

  it('throws on non-ok response', async () => {
    mockedApi.mockResolvedValue(mockErrorResponse(503))

    await expect(fetchUserStatisticsSummary(filters)).rejects.toThrow('User statistics summary request failed: 503')
  })
})
