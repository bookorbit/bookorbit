import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { activateI18nLocale, i18n } from '@/i18n'
import { setClockFormat } from '@/i18n/clock-format'
import { sittingSeconds, sittingStart, sittingTime } from '../lib/sitting-time'
import { session, sitting } from './fixtures'

const t = i18n.global.t as unknown as (key: string, values?: Record<string, unknown>) => string

/** 11:40 PM to 12:25 AM in two sessions, as the second day shows it: from midnight on. */
const LATE = sitting({
  startedAt: '2026-12-20T00:00:00.000Z',
  endedAt: '2026-12-20T00:25:00.000Z',
  crossesMidnight: true,
  seconds: 1500,
  sessions: [
    session({ id: 1, startedAt: '2026-12-19T23:40:00.000Z', endedAt: '2026-12-20T00:10:00.000Z', durationSeconds: 1800, secondsOnDay: 600 }),
    session({ id: 2, startedAt: '2026-12-20T00:10:00.000Z', endedAt: '2026-12-20T00:25:00.000Z', durationSeconds: 900, secondsOnDay: 900 }),
  ],
})

describe('the time of a sitting that is moved or deleted', () => {
  beforeEach(() => {
    activateI18nLocale('en')
    setClockFormat(null)
  })

  afterEach(() => setClockFormat(null))

  it('is that of the row for a sitting within its day', () => {
    expect(sittingStart(sitting()).toISOString()).toBe('2026-12-20T07:42:00.000Z')
    expect(sittingTime(sitting(), 'UTC', t)).toBe('7:42 to 8:30 AM')
  })

  it('goes back past the midnight the row is cut at', () => {
    expect(sittingStart(LATE).toISOString()).toBe('2026-12-19T23:40:00.000Z')
    expect(sittingTime(LATE, 'UTC', t)).toBe('11:40 PM to 12:25 AM')
  })

  it('starts with the earliest session and ends with the latest end, in whatever order they come', () => {
    const inside = session({ id: 3, startedAt: '2026-12-19T23:45:00.000Z', endedAt: '2026-12-19T23:50:00.000Z' })
    const mixed = { ...LATE, sessions: [LATE.sessions[1]!, inside, LATE.sessions[0]!] }
    expect(sittingTime(mixed, 'UTC', t)).toBe('11:40 PM to 12:25 AM')
  })

  it('adds up the time spent, also what fell on the other side of midnight', () => {
    expect(sittingSeconds(sitting())).toBe(48 * 60)
    expect(sittingSeconds(LATE)).toBe(45 * 60)
  })

  it("is on the account's clock and in its zone", () => {
    setClockFormat('24h')
    expect(sittingTime(LATE, 'America/New_York', t)).toBe('18:40 to 19:25')
  })
})
