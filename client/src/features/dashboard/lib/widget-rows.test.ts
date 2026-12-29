import { describe, expect, it } from 'vitest'

import type { DashboardWidgetType } from './widget-lineup'
import { cardBasis, widgetGrid, widgetRows } from './widget-rows'

const TYPES: DashboardWidgetType[] = [
  'currently-reading',
  'reading-goal',
  'time-to-read',
  'pick-for-me',
  'your-week',
  'reading-streak',
  'your-series',
  'highlight-of-the-day',
]

describe('widgetGrid', () => {
  it.each([
    [360, { columns: 3, swipes: true }],
    [700, { columns: 2, swipes: false }],
    [1152, { columns: 3, swipes: false }],
    [1520, { columns: 4, swipes: false }],
    [4000, { columns: 6, swipes: false }],
  ])('lays a page %i pixels wide out as %j', (width, grid) => {
    expect(widgetGrid(width)).toEqual(grid)
  })
})

describe('widgetRows', () => {
  it('gives every card one place and keeps the order', () => {
    const rows = widgetRows(TYPES, 3)

    expect(rows.map((row) => row.length)).toEqual([3, 3, 2])
    expect(rows.flat()).toEqual(TYPES)
  })

  it.each([
    [4, 3, [2, 2]],
    [5, 4, [3, 2]],
    [7, 3, [3, 2, 2]],
    [1, 3, [1]],
    [0, 3, []],
  ])('spreads %i cards over %i columns without leaving one alone', (count, columns, sizes) => {
    expect(widgetRows(TYPES.slice(0, count), columns).map((row) => row.length)).toEqual(sizes)
  })
})

describe('cardBasis', () => {
  it('shares a row evenly between its cards', () => {
    expect(cardBasis(3)).toBe('calc((100% - 32px) / 3 - 1px)')
    expect(cardBasis(1)).toBe('calc((100% - 0px) / 1 - 1px)')
  })
})
