import { describe, expect, it } from 'vitest'
import { dateKeyInTimeZone, formatCountingFrom, isDateKey } from '../lib/achievement-reset'

describe('achievement reset dates', () => {
  it('takes the day from the account timezone, not the browser', () => {
    const instant = new Date('2026-12-01T03:00:00Z')
    expect(dateKeyInTimeZone(instant, 'America/New_York')).toBe('2026-11-30')
    expect(dateKeyInTimeZone(instant, 'Asia/Tokyo')).toBe('2026-12-01')
  })

  it('falls back to UTC for a timezone the browser does not know', () => {
    expect(dateKeyInTimeZone(new Date('2026-12-01T03:00:00Z'), 'Not/AZone')).toBe('2026-12-01')
  })

  it('accepts only real calendar days', () => {
    expect(isDateKey('2026-02-28')).toBe(true)
    expect(isDateKey('2028-02-29')).toBe(true)
    expect(isDateKey('2026-02-30')).toBe(false)
    expect(isDateKey('2026-2-3')).toBe(false)
    expect(isDateKey('')).toBe(false)
  })

  it('formats a day without shifting it across timezones', () => {
    expect(formatCountingFrom('2026-12-01')).toBe('Dec 1, 2026')
  })
})
