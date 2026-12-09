import { describe, expect, it } from 'vitest'
import type { LibraryStatsGrowthMonth, LibraryStatsGrowthResponse } from '@bookorbit/types'
import { growthView, peakMonth, runningTotals } from './growth'

function month(key: string, byFormat: number[]): LibraryStatsGrowthMonth {
  return { month: key, added: byFormat.reduce((a, b) => a + b, 0), byFormat }
}

/** Monthly history from `from` to `to`, with `added(i)` books in the i-th month, split epub / m4b / other. */
function history(from: string, to: string, added: (i: number) => [number, number, number]): LibraryStatsGrowthResponse {
  const months: LibraryStatsGrowthMonth[] = []
  let year = Number(from.slice(0, 4))
  let m = Number(from.slice(5, 7))
  for (let i = 0; ; i++) {
    const key = `${year}-${String(m).padStart(2, '0')}`
    months.push(month(key, added(i)))
    if (key === to) break
    m += 1
    if (m === 13) {
      m = 1
      year += 1
    }
  }
  return { libraryIds: [1], formats: ['epub', 'm4b'], before: { added: 5, byFormat: [3, 1, 1] }, months }
}

describe('growthView', () => {
  it('always shows twelve months for one year, padding a young library with empty months', () => {
    const growth = history('2026-10', '2026-12', () => [1, 0, 0])
    const view = growthView(growth, '1y', 'total')
    expect(view.byYear).toBe(false)
    expect(view.buckets.map((bucket) => bucket.key)).toEqual([
      '2026-01',
      '2026-02',
      '2026-03',
      '2026-04',
      '2026-05',
      '2026-06',
      '2026-07',
      '2026-08',
      '2026-09',
      '2026-10',
      '2026-11',
      '2026-12',
    ])
    expect(view.buckets.at(-1)).toMatchObject({ month: '2026-12', added: 1, counts: [1] })
    expect(view.before).toEqual([5])
    expect(runningTotals(view).at(-1)).toBe(8)
  })

  it('folds months before the window into the starting total', () => {
    const growth = history('2024-01', '2026-12', () => [2, 1, 0])
    const view = growthView(growth, '1y', 'format')
    expect(view.groups).toBe(3)
    expect(view.buckets).toHaveLength(12)
    expect(view.before).toEqual([3 + 24 * 2, 1 + 24, 1])
    expect(runningTotals(view, 0).at(-1)).toBe(3 + 36 * 2)
    expect(runningTotals(view).at(-1)).toBe(5 + 36 * 3)
  })

  it('counts by year once a range passes two years of months, and the bars then name their year', () => {
    const growth = { ...history('2019-07', '2026-12', (i) => [i === 0 ? 4 : 0, 0, 0]), before: { added: 0, byFormat: [0, 0, 0] } }
    const view = growthView(growth, 'all', 'total')
    expect(view.byYear).toBe(true)
    expect(view.buckets.map((bucket) => bucket.key)).toEqual(['2019', '2020', '2021', '2022', '2023', '2024', '2025', '2026'])
    expect(view.buckets.every((bucket) => bucket.month === null)).toBe(true)
    expect(view.buckets.map((bucket) => bucket.year)).toEqual([2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026])
    expect(view.buckets[0]?.added).toBe(4)
  })

  it('names no year for a first bar whose earlier months the server counted before the history', () => {
    const view = growthView(
      history('2019-07', '2026-12', () => [1, 0, 0]),
      'all',
      'total',
    )
    expect(view.buckets[0]).toMatchObject({ key: '2019', year: null, added: 6 })
    expect(view.buckets[1]).toMatchObject({ key: '2020', year: 2020, added: 12 })
  })

  it('keeps five years to the last sixty months', () => {
    const growth = history('2015-01', '2026-12', () => [1, 0, 0])
    const view = growthView(growth, '5y', 'total')
    expect(view.byYear).toBe(true)
    expect(view.buckets[0]?.key).toBe('2022')
    expect(view.before).toEqual([5 + 7 * 12])
  })

  it('starts five years in January, so the first bar holds its whole year', () => {
    const growth = history('2015-01', '2026-03', () => [1, 0, 0])
    const view = growthView(growth, '5y', 'total')
    expect(view.buckets.map((bucket) => bucket.key)).toEqual(['2021', '2022', '2023', '2024', '2025', '2026'])
    expect(view.buckets[0]).toMatchObject({ year: 2021, added: 12 })
    expect(view.buckets.at(-1)).toMatchObject({ year: 2026, added: 3 })
    expect(view.before).toEqual([5 + 6 * 12])
    expect(runningTotals(view).at(-1)).toBe(5 + 11 * 12 + 3)
  })

  it('draws nothing for a library with no books', () => {
    const view = growthView({ libraryIds: [], formats: [], before: { added: 0, byFormat: [0] }, months: [] }, '1y', 'total')
    expect(view.buckets).toEqual([])
  })
})

describe('peakMonth', () => {
  it('finds the month with the most books added', () => {
    const growth = history('2026-01', '2026-12', (i) => (i === 7 ? [400, 36, 0] : [1, 0, 0]))
    expect(peakMonth(growth)).toEqual({ month: '2026-08', added: 436 })
  })
})
