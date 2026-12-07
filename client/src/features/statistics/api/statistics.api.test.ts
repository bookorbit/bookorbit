import { describe, it, expect, vi, beforeEach } from 'vitest'
import { api } from '@/lib/api'
import {
  fetchFormatDistribution,
  fetchLanguageDistribution,
  fetchBooksAddedOverTime,
  fetchStorageByFormat,
  fetchPublicationDecade,
  fetchPublicationYearTimeline,
  fetchTopAuthors,
  fetchMetadataCompleteness,
  fetchGenreDistribution,
  fetchMetadataScoreDistribution,
  fetchLibraryMetadataCompleteness,
  fetchFormatShareOverTime,
  fetchPageCountDistribution,
  fetchStatisticsSummary,
  fetchUserStatisticsSummary,
  fetchGenreCooccurrence,
  fetchMetadataFreshnessGauge,
  fetchLibraryIntegrityGauge,
  fetchAcquisitionLagScatter,
  fetchLargestBooks,
  fetchTopSeries,
} from './statistics.api'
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

function expectLibraryIdsEncoded(url: string) {
  expect(url).toContain('libraryIds=1')
  expect(url).toContain('libraryIds=2')
}

describe('fetchFormatDistribution', () => {
  it('returns parsed result on ok response', async () => {
    const data = { data: [], cached: false }
    mockedApi.mockResolvedValue(mockOkResponse(data))

    const result = await fetchFormatDistribution(filters)

    const url = mockedApi.mock.calls[0][0] as string
    expect(url).toContain('/api/v1/statistics/format-distribution')
    expectLibraryIdsEncoded(url)
    expect(result).toEqual(data)
  })

  it('throws on non-ok response', async () => {
    mockedApi.mockResolvedValue(mockErrorResponse())

    await expect(fetchFormatDistribution(filters)).rejects.toThrow('Statistics request failed: 500')
  })
})

describe('fetchLanguageDistribution', () => {
  it('returns parsed result on ok response', async () => {
    const data = { data: [], cached: false }
    mockedApi.mockResolvedValue(mockOkResponse(data))

    const result = await fetchLanguageDistribution(filters)

    expect(mockedApi).toHaveBeenCalledWith(expect.stringContaining('/api/v1/statistics/language-distribution'))
    expect(result).toEqual(data)
  })

  it('throws on non-ok response', async () => {
    mockedApi.mockResolvedValue(mockErrorResponse())

    await expect(fetchLanguageDistribution(filters)).rejects.toThrow('Statistics request failed: 500')
  })
})

describe('fetchBooksAddedOverTime', () => {
  it('returns parsed result and includes granularity and range params', async () => {
    const data = { data: [], cached: false }
    mockedApi.mockResolvedValue(mockOkResponse(data))

    const result = await fetchBooksAddedOverTime(filters)

    const url = mockedApi.mock.calls[0][0] as string
    expect(url).toContain('/api/v1/statistics/books-added-over-time')
    expect(url).toContain('granularity=monthly')
    expect(url).toContain('range=last-year')
    expect(result).toEqual(data)
  })

  it('throws on non-ok response', async () => {
    mockedApi.mockResolvedValue(mockErrorResponse())

    await expect(fetchBooksAddedOverTime(filters)).rejects.toThrow('Statistics request failed: 500')
  })
})

describe('fetchStorageByFormat', () => {
  it('returns parsed result on ok response', async () => {
    const data = { data: [], cached: false }
    mockedApi.mockResolvedValue(mockOkResponse(data))

    const result = await fetchStorageByFormat(filters)

    expect(mockedApi).toHaveBeenCalledWith(expect.stringContaining('/api/v1/statistics/storage-by-format'))
    expect(result).toEqual(data)
  })

  it('throws on non-ok response', async () => {
    mockedApi.mockResolvedValue(mockErrorResponse())

    await expect(fetchStorageByFormat(filters)).rejects.toThrow('Statistics request failed: 500')
  })
})

describe('fetchPublicationDecade', () => {
  it('returns parsed result on ok response', async () => {
    const data = { data: [], cached: false }
    mockedApi.mockResolvedValue(mockOkResponse(data))

    const result = await fetchPublicationDecade(filters)

    expect(mockedApi).toHaveBeenCalledWith(expect.stringContaining('/api/v1/statistics/publication-decade'))
    expect(result).toEqual(data)
  })

  it('throws on non-ok response', async () => {
    mockedApi.mockResolvedValue(mockErrorResponse())

    await expect(fetchPublicationDecade(filters)).rejects.toThrow('Statistics request failed: 500')
  })
})

describe('fetchPublicationYearTimeline', () => {
  it('returns parsed result on ok response', async () => {
    const data = { data: [], cached: false }
    mockedApi.mockResolvedValue(mockOkResponse(data))

    const result = await fetchPublicationYearTimeline(filters)

    expect(mockedApi).toHaveBeenCalledWith(expect.stringContaining('/api/v1/statistics/publication-year-timeline'))
    expect(result).toEqual(data)
  })

  it('throws on non-ok response', async () => {
    mockedApi.mockResolvedValue(mockErrorResponse())

    await expect(fetchPublicationYearTimeline(filters)).rejects.toThrow('Statistics request failed: 500')
  })
})

describe('fetchTopAuthors', () => {
  it('returns parsed result on ok response', async () => {
    const data = { data: [], cached: false }
    mockedApi.mockResolvedValue(mockOkResponse(data))

    const result = await fetchTopAuthors(filters)

    expect(mockedApi).toHaveBeenCalledWith(expect.stringContaining('/api/v1/statistics/top-authors'))
    expect(result).toEqual(data)
  })

  it('throws on non-ok response', async () => {
    mockedApi.mockResolvedValue(mockErrorResponse())

    await expect(fetchTopAuthors(filters)).rejects.toThrow('Statistics request failed: 500')
  })
})

describe('fetchMetadataCompleteness', () => {
  it('returns parsed result on ok response', async () => {
    const data = { data: [], cached: false }
    mockedApi.mockResolvedValue(mockOkResponse(data))

    const result = await fetchMetadataCompleteness(filters)

    expect(mockedApi).toHaveBeenCalledWith(expect.stringContaining('/api/v1/statistics/metadata-completeness'))
    expect(result).toEqual(data)
  })

  it('throws on non-ok response', async () => {
    mockedApi.mockResolvedValue(mockErrorResponse())

    await expect(fetchMetadataCompleteness(filters)).rejects.toThrow('Statistics request failed: 500')
  })
})

describe('fetchGenreDistribution', () => {
  it('returns parsed result on ok response', async () => {
    const data = { data: [], cached: false }
    mockedApi.mockResolvedValue(mockOkResponse(data))

    const result = await fetchGenreDistribution(filters)

    expect(mockedApi).toHaveBeenCalledWith(expect.stringContaining('/api/v1/statistics/genre-distribution'))
    expect(result).toEqual(data)
  })

  it('throws on non-ok response', async () => {
    mockedApi.mockResolvedValue(mockErrorResponse())

    await expect(fetchGenreDistribution(filters)).rejects.toThrow('Statistics request failed: 500')
  })
})

describe('fetchMetadataScoreDistribution', () => {
  it('returns parsed result on ok response', async () => {
    const data = { buckets: [] }
    mockedApi.mockResolvedValue(mockOkResponse(data))

    const result = await fetchMetadataScoreDistribution(filters)

    const url = mockedApi.mock.calls[0][0] as string
    expect(url).toContain('/api/v1/statistics/metadata-score-distribution')
    expectLibraryIdsEncoded(url)
    expect(result).toEqual(data)
  })

  it('throws on non-ok response', async () => {
    mockedApi.mockResolvedValue(mockErrorResponse(503))

    await expect(fetchMetadataScoreDistribution(filters)).rejects.toThrow('Metadata score distribution request failed: 503')
  })
})

describe('fetchLibraryMetadataCompleteness', () => {
  it('returns parsed result on ok response', async () => {
    const data = { data: [], cached: false }
    mockedApi.mockResolvedValue(mockOkResponse(data))

    const result = await fetchLibraryMetadataCompleteness(filters)

    expect(mockedApi).toHaveBeenCalledWith(expect.stringContaining('/api/v1/statistics/library-metadata-completeness'))
    expect(result).toEqual(data)
  })

  it('throws on non-ok response', async () => {
    mockedApi.mockResolvedValue(mockErrorResponse())

    await expect(fetchLibraryMetadataCompleteness(filters)).rejects.toThrow('Statistics request failed: 500')
  })
})

describe('fetchFormatShareOverTime', () => {
  it('returns parsed result on ok response', async () => {
    const data = { data: [], cached: false }
    mockedApi.mockResolvedValue(mockOkResponse(data))

    const result = await fetchFormatShareOverTime(filters)

    expect(mockedApi).toHaveBeenCalledWith(expect.stringContaining('/api/v1/statistics/format-share-over-time'))
    expect(result).toEqual(data)
  })

  it('throws on non-ok response', async () => {
    mockedApi.mockResolvedValue(mockErrorResponse())

    await expect(fetchFormatShareOverTime(filters)).rejects.toThrow('Statistics request failed: 500')
  })
})

describe('fetchPageCountDistribution', () => {
  it('returns parsed result on ok response', async () => {
    const data = { data: [], cached: false }
    mockedApi.mockResolvedValue(mockOkResponse(data))

    const result = await fetchPageCountDistribution(filters)

    expect(mockedApi).toHaveBeenCalledWith(expect.stringContaining('/api/v1/statistics/page-count-distribution'))
    expect(result).toEqual(data)
  })

  it('throws on non-ok response', async () => {
    mockedApi.mockResolvedValue(mockErrorResponse())

    await expect(fetchPageCountDistribution(filters)).rejects.toThrow('Statistics request failed: 500')
  })
})

describe('fetchStatisticsSummary', () => {
  it('returns parsed result on ok response', async () => {
    const data = { totalBooks: 100 }
    mockedApi.mockResolvedValue(mockOkResponse(data))

    const result = await fetchStatisticsSummary(filters)

    const url = mockedApi.mock.calls[0][0] as string
    expect(url).toContain('/api/v1/statistics/summary')
    expectLibraryIdsEncoded(url)
    expect(result).toEqual(data)
  })

  it('throws on non-ok response', async () => {
    mockedApi.mockResolvedValue(mockErrorResponse(503))

    await expect(fetchStatisticsSummary(filters)).rejects.toThrow('Statistics summary request failed: 503')
  })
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

describe('fetchGenreCooccurrence', () => {
  it('returns parsed result on ok response', async () => {
    const data = { nodes: [], links: [] }
    mockedApi.mockResolvedValue(mockOkResponse(data))

    const result = await fetchGenreCooccurrence(filters)

    expect(mockedApi).toHaveBeenCalledWith(expect.stringContaining('/api/v1/statistics/genre-cooccurrence'))
    expect(result).toEqual(data)
  })

  it('throws on non-ok response', async () => {
    mockedApi.mockResolvedValue(mockErrorResponse(503))

    await expect(fetchGenreCooccurrence(filters)).rejects.toThrow('Genre co-occurrence request failed: 503')
  })
})

describe('fetchMetadataFreshnessGauge', () => {
  it('returns parsed result on ok response', async () => {
    const data = { freshPercent: 80 }
    mockedApi.mockResolvedValue(mockOkResponse(data))

    const result = await fetchMetadataFreshnessGauge(filters)

    expect(mockedApi).toHaveBeenCalledWith(expect.stringContaining('/api/v1/statistics/metadata-freshness-gauge'))
    expect(result).toEqual(data)
  })

  it('throws on non-ok response', async () => {
    mockedApi.mockResolvedValue(mockErrorResponse(503))

    await expect(fetchMetadataFreshnessGauge(filters)).rejects.toThrow('Metadata freshness gauge request failed: 503')
  })
})

describe('fetchLibraryIntegrityGauge', () => {
  it('returns parsed result on ok response', async () => {
    const data = { integrityScore: 95 }
    mockedApi.mockResolvedValue(mockOkResponse(data))

    const result = await fetchLibraryIntegrityGauge(filters)

    expect(mockedApi).toHaveBeenCalledWith(expect.stringContaining('/api/v1/statistics/library-integrity-gauge'))
    expect(result).toEqual(data)
  })

  it('throws on non-ok response', async () => {
    mockedApi.mockResolvedValue(mockErrorResponse(503))

    await expect(fetchLibraryIntegrityGauge(filters)).rejects.toThrow('Library integrity gauge request failed: 503')
  })
})

describe('fetchAcquisitionLagScatter', () => {
  it('returns parsed result on ok response', async () => {
    const data = { data: [], cached: false }
    mockedApi.mockResolvedValue(mockOkResponse(data))

    const result = await fetchAcquisitionLagScatter(filters)

    expect(mockedApi).toHaveBeenCalledWith(expect.stringContaining('/api/v1/statistics/acquisition-lag-scatter'))
    expect(result).toEqual(data)
  })

  it('throws on non-ok response', async () => {
    mockedApi.mockResolvedValue(mockErrorResponse())

    await expect(fetchAcquisitionLagScatter(filters)).rejects.toThrow('Statistics request failed: 500')
  })
})

describe('fetchLargestBooks', () => {
  it('returns parsed result on ok response', async () => {
    const data = { data: [], cached: false }
    mockedApi.mockResolvedValue(mockOkResponse(data))

    const result = await fetchLargestBooks(filters)

    expect(mockedApi).toHaveBeenCalledWith(expect.stringContaining('/api/v1/statistics/largest-books'))
    expect(result).toEqual(data)
  })

  it('throws on non-ok response', async () => {
    mockedApi.mockResolvedValue(mockErrorResponse())

    await expect(fetchLargestBooks(filters)).rejects.toThrow('Statistics request failed: 500')
  })
})

describe('fetchTopSeries', () => {
  it('returns parsed result on ok response', async () => {
    const data = { data: [], cached: false }
    mockedApi.mockResolvedValue(mockOkResponse(data))

    const result = await fetchTopSeries(filters)

    expect(mockedApi).toHaveBeenCalledWith(expect.stringContaining('/api/v1/statistics/top-series'))
    expect(result).toEqual(data)
  })

  it('throws on non-ok response', async () => {
    mockedApi.mockResolvedValue(mockErrorResponse())

    await expect(fetchTopSeries(filters)).rejects.toThrow('Statistics request failed: 500')
  })
})
