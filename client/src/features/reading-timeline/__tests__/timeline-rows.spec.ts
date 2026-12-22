import { describe, expect, it } from 'vitest'
import type { ReadingTimelineOrder } from '@bookorbit/types'
import { orderedDays, rowForDay, shadeLevel, timelineRows, type TimelineRow } from '../lib/timeline-rows'
import { calendarOf } from './fixtures'

const TODAY = '2026-12-21'
const DAYS = ['2026-11-28', '2026-12-15', '2026-12-18', '2026-12-20']

/** One short line per row, in the order the reader meets them. */
function outline(rows: TimelineRow[]): string[] {
  return rows.map((row) => {
    if (row.kind === 'month') return `month ${row.month.month}`
    return row.kind === 'gap' ? `quiet ${row.from} to ${row.to}: ${row.days}` : `day ${row.day}`
  })
}

function rowsOf(days: string[], order: ReadingTimelineOrder = 'newest', today = TODAY) {
  return timelineRows(calendarOf(days, today), order)
}

function landing(rows: TimelineRow[], target: string) {
  return outline(rows)[rowForDay(rows, target)]
}

describe('timelineRows', () => {
  it('lists days newest first, with one line per quiet run and a heading where a month begins', () => {
    expect(outline(rowsOf(DAYS))).toEqual([
      'month 2026-12',
      'day 2026-12-20',
      'quiet 2026-12-19 to 2026-12-19: 1',
      'day 2026-12-18',
      'quiet 2026-12-16 to 2026-12-17: 2',
      'day 2026-12-15',
      'quiet 2026-11-29 to 2026-12-14: 16',
      'month 2026-11',
      'day 2026-11-28',
    ])
  })

  it('lists the same days and quiet runs oldest first', () => {
    expect(outline(rowsOf(DAYS, 'oldest'))).toEqual([
      'month 2026-11',
      'day 2026-11-28',
      'quiet 2026-11-29 to 2026-12-14: 16',
      'month 2026-12',
      'day 2026-12-15',
      'quiet 2026-12-16 to 2026-12-17: 2',
      'day 2026-12-18',
      'quiet 2026-12-19 to 2026-12-19: 1',
      'day 2026-12-20',
    ])
  })

  it.each([
    ['newest', ['month 2026-11', 'day 2026-11-02', 'quiet 2026-08-31 to 2026-11-01: 63', 'month 2026-08', 'day 2026-08-30']],
    ['oldest', ['month 2026-08', 'day 2026-08-30', 'quiet 2026-08-31 to 2026-11-01: 63', 'month 2026-11', 'day 2026-11-02']],
  ] as const)('keeps a quiet run across whole months on one line and gives those months no heading, %s first', (order, expected) => {
    expect(outline(rowsOf(['2026-08-30', '2026-11-02'], order, '2026-11-02'))).toEqual(expected)
  })

  it('counts quiet days over New Year, a leap day and a clock change', () => {
    expect(outline(rowsOf(['2025-12-30', '2026-01-02'], 'oldest'))[2]).toBe('quiet 2025-12-31 to 2026-01-01: 2')
    expect(outline(rowsOf(['2028-02-27', '2028-03-01'], 'oldest', '2028-03-01'))[2]).toBe('quiet 2028-02-28 to 2028-02-29: 2')
    expect(outline(rowsOf(['2026-03-06', '2026-03-10'], 'oldest'))[2]).toBe('quiet 2026-03-07 to 2026-03-09: 3')
  })

  it('has no quiet line between two days in a row, also across a month', () => {
    expect(outline(rowsOf(['2026-11-30', '2026-12-01'], 'oldest', '2026-12-01'))).toEqual([
      'month 2026-11',
      'day 2026-11-30',
      'month 2026-12',
      'day 2026-12-01',
    ])
  })

  it('counts today as quiet only once it is over', () => {
    expect(outline(rowsOf(['2026-12-18']))).toEqual(['month 2026-12', 'quiet 2026-12-19 to 2026-12-20: 2', 'day 2026-12-18'])
    expect(outline(rowsOf(['2026-12-20']))).toEqual(['month 2026-12', 'day 2026-12-20'])
    expect(outline(rowsOf(['2026-12-21']))).toEqual(['month 2026-12', 'day 2026-12-21'])
  })

  it('has no quiet line before the first recorded day', () => {
    expect(outline(rowsOf(['2026-12-18'])).at(-1)).toBe('day 2026-12-18')
    expect(outline(rowsOf(['2026-12-18'], 'oldest')).slice(0, 2)).toEqual(['month 2026-12', 'day 2026-12-18'])
  })

  // The plan has one line per quiet run and sends a click on a quiet day to it, whichever way the list runs.
  it('says how long ago the last day was when the list runs oldest first', () => {
    expect(outline(rowsOf(['2026-12-18'], 'oldest'))).toEqual(['month 2026-12', 'day 2026-12-18', 'quiet 2026-12-19 to 2026-12-20: 2'])
  })

  // A read dated tomorrow, set in a zone ahead of the account's, makes the unfinished today a quiet day.
  it('does not call today quiet when a day after it has something', () => {
    expect(outline(rowsOf(['2026-12-20', '2026-12-22']))).toEqual(['month 2026-12', 'day 2026-12-22', 'day 2026-12-20'])
  })

  it('is empty when nothing was recorded', () => {
    expect(rowsOf([])).toEqual([])
    expect(rowsOf([], 'oldest')).toEqual([])
  })

  it('gives each day its place among the days and the height the calendar expects, and every row its own key', () => {
    const calendar = calendarOf(DAYS, TODAY)
    calendar.days[3]!.lines = 7
    const rows = timelineRows(calendar, 'newest')

    expect(rows.flatMap((row) => (row.kind === 'day' ? [[row.day, row.index, row.lines]] : []))).toEqual([
      ['2026-12-20', 0, 7],
      ['2026-12-18', 1, 1],
      ['2026-12-15', 2, 1],
      ['2026-11-28', 3, 1],
    ])
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length)
  })

  it('leaves the calendar in its own order', () => {
    const calendar = calendarOf(DAYS, TODAY)
    expect(orderedDays(calendar, 'newest').map((day) => day.day)).toEqual(['2026-12-20', '2026-12-18', '2026-12-15', '2026-11-28'])
    expect(orderedDays(calendar, 'oldest').map((day) => day.day)).toEqual(DAYS)
    expect(calendar.days.map((day) => day.day)).toEqual(DAYS)
  })
})

describe('rowForDay', () => {
  it.each(['newest', 'oldest'] as const)('lands on the day itself, %s first', (order) => {
    expect(landing(rowsOf(DAYS, order), '2026-12-15')).toBe('day 2026-12-15')
  })

  it.each(['2026-11-29', '2026-12-05', '2026-12-14'])('lands on the quiet line that covers %s', (target) => {
    expect(landing(rowsOf(DAYS), target)).toBe('quiet 2026-11-29 to 2026-12-14: 16')
    expect(landing(rowsOf(DAYS, 'oldest'), target)).toBe('quiet 2026-11-29 to 2026-12-14: 16')
  })

  it('lands on the heading of a month, or on the quiet line that swallowed it', () => {
    expect(landing(rowsOf(DAYS), '2026-11')).toBe('month 2026-11')
    expect(landing(rowsOf(['2026-08-30', '2026-11-02']), '2026-09')).toBe('quiet 2026-08-31 to 2026-11-01: 63')
  })

  it('lands on the nearest day for dates outside the list', () => {
    expect(landing(rowsOf(DAYS), '2019-05-01')).toBe('day 2026-11-28')
    expect(landing(rowsOf(DAYS), '2019-05')).toBe('day 2026-11-28')
    expect(landing(rowsOf(DAYS), '2027-02-01')).toBe('day 2026-12-20')
    expect(landing(rowsOf(DAYS), '2027-02')).toBe('day 2026-12-20')
    expect(landing(rowsOf(DAYS), TODAY)).toBe('day 2026-12-20')
  })

  it('finds nothing in an empty list', () => {
    expect(rowForDay([], '2026-12-20')).toBe(-1)
    expect(rowForDay([], '2026-12')).toBe(-1)
  })
})

describe('shadeLevel', () => {
  it.each([
    [0, 0],
    [59, 0],
    [60, 1],
    [19 * 60 + 59, 1],
    [20 * 60, 2],
    [44 * 60 + 59, 2],
    [45 * 60, 3],
    [89 * 60 + 59, 3],
    [90 * 60, 4],
    [12 * 3600, 4],
  ])('shades %i seconds at level %i', (seconds, level) => {
    expect(shadeLevel(seconds)).toBe(level)
  })
})
