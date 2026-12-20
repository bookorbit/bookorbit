import { describe, expect, it } from 'vitest'
import type { LibraryStatsLengthCurve } from '@bookorbit/types'
import { binAtValue, lengthBins } from './length'

const pages: LibraryStatsLengthCurve = {
  count: 9,
  step: 50,
  bins: [
    { start: 0, books: 1 },
    { start: 50, books: 3 },
    { start: 100, books: 5 },
  ],
  median: 110,
  p25: 60,
  p75: 130,
}

describe('lengthBins', () => {
  it('gives each bin its edges, the last open-ended', () => {
    expect(lengthBins(pages)).toEqual([
      { low: 0, high: 50, books: 1 },
      { low: 50, high: 100, books: 3 },
      { low: 100, high: null, books: 5 },
    ])
  })

  it('turns the listening curve from seconds into whole hours', () => {
    const hours: LibraryStatsLengthCurve = { ...pages, step: 3 * 3600, bins: [0, 1, 2].map((i) => ({ start: i * 3 * 3600, books: i + 1 })) }
    expect(lengthBins(hours, 3600).map((bin) => [bin.low, bin.high])).toEqual([
      [0, 3],
      [3, 6],
      [6, null],
    ])
  })
})

describe('binAtValue', () => {
  const bins = lengthBins(pages)

  it('finds the bin under a point of the axis, the last one taking everything past its start', () => {
    expect(binAtValue(bins, 0)).toBe(0)
    expect(binAtValue(bins, 49.9)).toBe(0)
    expect(binAtValue(bins, 50)).toBe(1)
    expect(binAtValue(bins, 4000)).toBe(2)
  })

  it('finds nothing left of the axis', () => {
    expect(binAtValue(bins, -1)).toBeNull()
    expect(binAtValue([], 10)).toBeNull()
  })
})
