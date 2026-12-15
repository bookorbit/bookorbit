import { describe, expect, it } from 'vitest'
import { segmentsFromCounts, type StatusCounts } from './status-segments'

function bars(counts: StatusCounts, limit?: number) {
  const segments = segmentsFromCounts(counts, limit)
  const of = (status: string) => segments.filter((segment) => segment.status === status).length
  return { total: segments.length, read: of('read'), reading: of('reading'), unread: of('unread') }
}

describe('segmentsFromCounts', () => {
  it('draws one bar for each while they fit, read first', () => {
    expect(segmentsFromCounts({ read: 2, reading: 1, unread: 1 }).map((segment) => segment.status)).toEqual(['read', 'read', 'reading', 'unread'])
  })

  it('draws nothing for nothing', () => {
    expect(segmentsFromCounts({ read: 0, reading: 0, unread: 0 })).toEqual([])
  })

  it('shares the limit out past it', () => {
    expect(bars({ read: 50, reading: 0, unread: 50 }, 60)).toEqual({ total: 60, read: 30, reading: 0, unread: 30 })
  })

  it('never rounds a status with an issue away, nor past the limit', () => {
    expect(bars({ read: 4999, reading: 0, unread: 1 }, 60)).toEqual({ total: 60, read: 59, reading: 0, unread: 1 })
    expect(bars({ read: 1, reading: 1, unread: 36498 }, 60)).toEqual({ total: 60, read: 1, reading: 1, unread: 58 })
  })

  it.each([61, 84, 96, 121, 639, 36500])('fills the limit exactly for %i issues', (total) => {
    for (const read of [0, 1, Math.floor(total / 3), total - 1, total]) {
      expect(bars({ read, reading: 0, unread: total - read }, 60).total).toBe(60)
    }
  })
})
