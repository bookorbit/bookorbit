import { describe, expect, it } from 'vitest'
import type { LibraryStatsSeriesSlot } from '@bookorbit/types'
import { seriesDots } from './series-dots'

function ladder(spec: string): LibraryStatsSeriesSlot[] {
  const status = { r: 'read', g: 'reading', u: 'unread', m: 'missing' } as const
  return [...spec].map((letter, i) => ({
    index: letter === 'x' ? null : i + 1,
    status: letter === 'x' ? 'unread' : status[letter as keyof typeof status],
  }))
}

describe('seriesDots', () => {
  it('draws the ladder in its own order, missing numbers in place and unnumbered books last', () => {
    const slots = ladder('rgmmux')
    const { dots, more } = seriesDots(slots, 14)
    expect(dots.map((slot) => slot.status)).toEqual(['read', 'reading', 'missing', 'missing', 'unread', 'unread'])
    expect(dots.at(-1)?.index).toBeNull()
    expect(more).toBe(0)
  })

  it('stops at the cap and counts the positions it leaves out', () => {
    const { dots, more } = seriesDots(ladder('r'.repeat(24)), 8)
    expect(dots).toHaveLength(8)
    expect(more).toBe(16)
  })

  it('draws nothing for a series whose ladder could not be read', () => {
    expect(seriesDots([], 14)).toEqual({ dots: [], more: 0 })
  })
})
