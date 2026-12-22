import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { activateI18nLocale, i18n } from '@/i18n'
import { setClockFormat } from '@/i18n/clock-format'
import { clockParts, clockSpan, dayDate, dayWithWeekday, monthTitle, progressText, timeText, zoneCity } from '../lib/timeline-format'

const NEW_YORK = 'America/New_York'
const t = (key: string, values: Record<string, unknown> = {}) => i18n.global.t(key, values)
const span = (start: string, end: string, zone = NEW_YORK) => clockSpan(start, end, zone, t)

beforeEach(() => {
  activateI18nLocale('en')
  setClockFormat(null)
})

afterEach(() => {
  activateI18nLocale('en')
  setClockFormat(null)
})

describe('clockSpan', () => {
  // New York is five hours behind UTC in December.
  it('says AM or PM once when both ends share it', () => {
    expect(span('2026-12-20T12:42:00Z', '2026-12-20T13:30:00Z')).toBe('7:42 to 8:30 AM')
    expect(span('2026-12-21T01:00:00Z', '2026-12-21T02:15:00Z')).toBe('8:00 to 9:15 PM')
  })

  it('says both when the span crosses noon or midnight', () => {
    expect(span('2026-12-20T16:50:00Z', '2026-12-20T17:20:00Z')).toBe('11:50 AM to 12:20 PM')
    expect(span('2026-12-21T04:50:00Z', '2026-12-21T05:20:00Z')).toBe('11:50 PM to 12:20 AM')
  })

  it('names midnight at either end of a sitting cut to its day', () => {
    expect(span('2026-12-21T04:50:00Z', '2026-12-21T05:00:00Z')).toBe('11:50 PM to 12:00 AM')
    expect(span('2026-12-21T05:00:00Z', '2026-12-21T05:20:00Z')).toBe('12:00 to 12:20 AM')
  })

  // "11:30 to 12:00 AM" reads as half an hour before midnight, not as twelve and a half hours.
  it('says both when the ends share AM but lie in different halves of the day', () => {
    expect(span('2026-12-20T16:30:00Z', '2026-12-21T05:00:00Z')).toBe('11:30 AM to 12:00 AM')
  })

  it('gives one time when both ends fall in the same minute', () => {
    expect(span('2026-12-20T12:42:05Z', '2026-12-20T12:42:50Z')).toBe('7:42 AM')
  })

  it('follows the account to a 24-hour clock and back at once', () => {
    const morning = () => span('2026-12-20T12:42:00Z', '2026-12-20T13:30:00Z')
    expect(morning()).toBe('7:42 to 8:30 AM')
    setClockFormat('24h')
    expect(morning()).toBe('07:42 to 08:30')
    expect(span('2026-12-20T16:50:00Z', '2026-12-20T17:20:00Z')).toBe('11:50 to 12:20')
    expect(span('2026-12-21T04:50:00Z', '2026-12-21T05:00:00Z')).toBe('23:50 to 00:00')
    setClockFormat('12h')
    expect(morning()).toBe('7:42 to 8:30 AM')
  })

  it("takes the language's own clock unless the account chose one", () => {
    activateI18nLocale('de')
    const evening = () => span('2026-12-21T01:00:00Z', '2026-12-21T02:15:00Z')
    expect(evening()).toBe('20:00 to 21:15')
    setClockFormat('12h')
    expect(evening()).toBe('8:00 to 9:15 PM')
  })

  it('keeps the period at both ends in a language that writes it first', () => {
    activateI18nLocale('zh-Hant')
    expect(span('2026-12-20T12:42:00Z', '2026-12-20T13:30:00Z')).toBe('上午7:42 to 上午8:30')
  })

  it('shows the same moment in the zone asked for', () => {
    const at = (zone: string) => span('2026-12-20T12:42:00Z', '2026-12-20T13:30:00Z', zone)
    expect(at('UTC')).toBe('12:42 to 1:30 PM')
    expect(at('Asia/Kolkata')).toBe('6:12 to 7:00 PM')
    expect(at('Pacific/Auckland')).toBe('1:42 to 2:30 AM')
  })

  it('follows a zone through its clock change', () => {
    expect(span('2026-07-20T12:00:00Z', '2026-07-20T12:30:00Z')).toBe('8:00 to 8:30 AM')
    expect(span('2026-12-20T12:00:00Z', '2026-12-20T12:30:00Z')).toBe('7:00 to 7:30 AM')
  })
})

describe('clockParts', () => {
  it('splits the time from its period', () => {
    expect(clockParts('2026-12-20T12:42:00Z', NEW_YORK)).toEqual({ time: '7:42', period: 'AM', periodFirst: false })
    expect(clockParts('2026-12-21T05:05:00Z', NEW_YORK)).toEqual({ time: '12:05', period: 'AM', periodFirst: false })
  })

  it('has no period on a 24-hour clock', () => {
    setClockFormat('24h')
    expect(clockParts('2026-12-20T12:42:00Z', NEW_YORK)).toEqual({ time: '07:42', period: '', periodFirst: false })
    expect(clockParts('2026-12-21T05:05:00Z', NEW_YORK)).toEqual({ time: '00:05', period: '', periodFirst: false })
  })

  it('says when the language writes the period first', () => {
    activateI18nLocale('zh-Hant')
    expect(clockParts('2026-12-20T22:05:00Z', NEW_YORK)).toEqual({ time: '5:05', period: '下午', periodFirst: true })
  })
})

describe('progressText', () => {
  it.each([
    [41, 48, '41% to 48%'],
    [41.4, 47.6, '41% to 48%'],
    [null, 48, 'Up to 48%'],
    [48, 48, 'At 48%'],
    [47.8, 48.3, 'At 48%'],
    [0, 3, '0% to 3%'],
    [0.2, 0.6, 'Under 1%'],
    [93, 100, '93% to 100%'],
    [48, 41, '48% to 41%'],
    [null, null, ''],
  ])('writes %s to %s as "%s"', (from, to, expected) => {
    expect(progressText(from, to, t)).toBe(expected)
  })

  it("writes the sign the language's way", () => {
    activateI18nLocale('de')
    expect(progressText(41, 48, t)).toBe('41\u00a0% to 48\u00a0%')
  })
})

describe('timeText', () => {
  it.each([
    [0, '0s'],
    [45, '45s'],
    [59, '59s'],
    [60, '1m'],
    [57 * 60, '57m'],
    [3599, '1h'],
    [3600, '1h'],
    [3900, '1h 5m'],
    [12 * 3600, '12h'],
    [45 * 3600 + 49 * 60, '45h 49m'],
  ])('writes %i seconds as %s', (seconds, expected) => {
    expect(timeText(seconds)).toBe(expected)
  })
})

describe('dates and zones', () => {
  it('names a day, its weekday and its month', () => {
    expect(dayDate('2026-12-20', 'long')).toBe('December 20')
    expect(dayDate('2026-12-20', 'short')).toBe('Dec 20')
    expect(dayWithWeekday('2026-12-20', 'long')).toBe('Sunday, December 20')
    expect(dayWithWeekday('2026-12-20', 'short')).toBe('Sunday, Dec 20')
    expect(monthTitle('2026-12')).toBe('December 2026')
  })

  it('names the first and last day of a year as themselves', () => {
    expect(dayWithWeekday('2026-01-01', 'long')).toBe('Thursday, January 1')
    expect(dayWithWeekday('2026-12-31', 'long')).toBe('Thursday, December 31')
  })

  it('calls a zone by its city', () => {
    expect(zoneCity('America/New_York')).toBe('New York')
    expect(zoneCity('America/Argentina/Buenos_Aires')).toBe('Buenos Aires')
    expect(zoneCity('UTC')).toBe('UTC')
  })
})
