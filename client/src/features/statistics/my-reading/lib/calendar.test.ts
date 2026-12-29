import { describe, expect, it } from 'vitest'
import type { ReadingCalendarPart } from '@bookorbit/types'
import { OTHER_CATEGORY, buildBreakdown, calendarLevel, longestRun } from './calendar'
import { addDays } from '../../shared/lib/format'

function part(day: string, seconds: number, extra: Partial<ReadingCalendarPart> = {}): ReadingCalendarPart {
  return { day, seconds, device: 'kobo', medium: 'reading', format: 'epub', ...extra }
}

describe('calendarLevel', () => {
  it('leaves empty days unshaded and steps at 15 minutes, 30 minutes, an hour and two hours', () => {
    expect(calendarLevel(0)).toBe(-1)
    expect(calendarLevel(60)).toBe(0)
    expect(calendarLevel(15 * 60)).toBe(1)
    expect(calendarLevel(45 * 60)).toBe(2)
    expect(calendarLevel(90 * 60)).toBe(3)
    expect(calendarLevel(5 * 3600)).toBe(4)
  })
})

describe('buildBreakdown', () => {
  it('ranks devices by time, totals each one and counts the days each led', () => {
    const result = buildBreakdown(
      [part('2026-01-01', 600, { device: 'kobo' }), part('2026-01-01', 300, { device: 'web' }), part('2026-01-02', 900, { device: 'web' })],
      'device',
    )
    expect(result.categories).toEqual(['web', 'kobo'])
    expect(result.totals.get('web')).toBe(1200)
    expect(result.ledDays.get('kobo')).toBe(1)
    expect(result.ledDays.get('web')).toBe(1)
    expect(result.activeDays.get('web')).toBe(2)
    expect(result.foldedCount).toBe(0)
  })

  it('folds formats past the fifth into one other category', () => {
    const formats = ['epub', 'pdf', 'cbz', 'mobi', 'azw3', 'm4b', 'mp3']
    const parts = formats.map((format, i) => part('2026-02-01', 1000 - i * 100, { format }))
    const result = buildBreakdown(parts, 'format')
    expect(result.categories).toEqual(['epub', 'pdf', 'cbz', 'mobi', 'azw3', OTHER_CATEGORY])
    expect(result.foldedCount).toBe(2)
    expect(result.totals.get(OTHER_CATEGORY)).toBe(500 + 400)
  })
})

describe('longestRun', () => {
  it('counts the longest stretch of consecutive days, across a month end', () => {
    expect(longestRun(['2026-01-30', '2026-01-31', '2026-02-01', '2026-02-03', '2026-02-04'], (day) => addDays(day, 1))).toBe(3)
    expect(longestRun([], (day) => addDays(day, 1))).toBe(0)
  })
})
