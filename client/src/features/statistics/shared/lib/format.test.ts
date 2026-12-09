import { beforeEach, describe, expect, it } from 'vitest'
import { i18n } from '@/i18n'
import { addDays, diffDays, formatHourShort, formatShareFloor, formatSpan, localDay, weekdayOf } from './format'

describe('statistics format helpers', () => {
  beforeEach(() => {
    i18n.global.locale.value = 'en'
  })

  it('does day arithmetic on calendar days, across a daylight-saving change', () => {
    expect(addDays('2026-03-07', 2)).toBe('2026-03-09')
    expect(diffDays('2026-03-01', '2026-04-01')).toBe(31)
    expect(weekdayOf('2026-12-07')).toBe(1)
  })

  it('writes spans the way the cards show them', () => {
    expect(formatSpan(45)).toBe('45s')
    expect(formatSpan(19 * 60)).toBe('19m')
    expect(formatSpan(3900)).toBe('1h 5m')
    expect(formatSpan(12 * 3600 + 20 * 60)).toBe('12h')
    expect(formatSpan(null)).toBe('0s')
    expect(formatSpan(22 * 3600 + 34 * 60, { minutesBelowHours: 100 })).toBe('22h 34m')
  })

  it('shows a sliver as under one percent instead of zero', () => {
    expect(formatShareFloor(1, 1000)).toBe('<1%')
    expect(formatShareFloor(0, 1000)).toBe('0%')
    expect(formatShareFloor(250, 1000)).toBe('25%')
  })

  it('shortens hour labels to a letter in English', () => {
    expect(formatHourShort(0)).toBe('12a')
    expect(formatHourShort(14)).toBe('2p')
  })

  it('finds the local day of an instant in the reader time zone', () => {
    expect(localDay('2026-01-01T03:00:00Z', 'America/New_York')).toBe('2025-12-31')
    expect(localDay('2026-01-01T03:00:00Z', 'Europe/Berlin')).toBe('2026-01-01')
  })
})
