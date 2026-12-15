import { describe, expect, it } from 'vitest'

import { readingCalendar, readingLevel } from './reading-calendar'

const key = (date: Date | null) => date?.toISOString().slice(0, 10)

describe('readingLevel', () => {
  it.each([
    [0, 0],
    [1, 1],
    [10, 2],
    [30, 3],
    [90, 4],
  ])('puts %i minutes at level %i', (minutes, level) => {
    expect(readingLevel(minutes)).toBe(level)
  })
})

describe('readingCalendar', () => {
  // 2026-12-14 is a Monday, so the 16th is the third day of the last week.
  const minutes = [5, 0, 45, 120]
  const calendar = readingCalendar('2026-12-13', minutes, 3)

  it('starts every week on Monday and ends today', () => {
    expect(calendar.days).toHaveLength(2 * 7 + 3)
    expect(key(calendar.days[0]!.date)).toBe('2026-11-30')
    expect(calendar.days.at(-1)).toMatchObject({ minutes: 120, level: 4, isToday: true })
    expect(calendar.days.filter((day) => day.isToday)).toHaveLength(1)
  })

  it('lines the minutes up with their days and reads a day before them as empty', () => {
    expect(calendar.days.slice(-4).map((day) => day.minutes)).toEqual(minutes)
    expect(calendar.days[0]!.minutes).toBe(0)
  })

  it('names a month where its first whole week begins, and not where the name has no room', () => {
    const { months } = readingCalendar('2026-12-13', minutes, 5)

    expect(months.map(key)).toEqual(['2026-11-16', undefined, undefined, '2026-12-07', undefined])
  })
})
