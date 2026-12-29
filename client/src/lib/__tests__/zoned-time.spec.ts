import { describe, expect, it } from 'vitest'
import { fromWallTime, toWallTime } from '../zoned-time'

const instant = (date: string, time: string, zone: string) => fromWallTime({ date, time }, zone)?.toISOString() ?? null

describe('toWallTime', () => {
  it.each([
    ['UTC', '2026-12-20T07:42:00Z', '2026-12-20', '07:42'],
    ['America/Los_Angeles', '2026-12-20T07:42:00Z', '2026-12-19', '23:42'],
    ['Asia/Kolkata', '2026-12-20T18:45:00Z', '2026-12-21', '00:15'],
    ['Pacific/Kiritimati', '2026-12-31T10:30:00Z', '2027-01-01', '00:30'],
  ])('reads the clock in %s, on the day it is there', (zone, at, date, time) => {
    expect(toWallTime(new Date(at), zone)).toEqual({ date, time })
  })

  it('writes midnight as 00:00 of the day that begins', () => {
    expect(toWallTime(new Date('2026-12-20T00:00:00Z'), 'UTC')).toEqual({ date: '2026-12-20', time: '00:00' })
  })

  it('leaves the seconds out without rounding them up', () => {
    expect(toWallTime(new Date('2026-12-20T07:42:59.999Z'), 'UTC').time).toBe('07:42')
  })

  it('follows the clock change', () => {
    expect(toWallTime(new Date('2026-03-08T06:59:00Z'), 'America/New_York').time).toBe('01:59')
    expect(toWallTime(new Date('2026-03-08T07:00:00Z'), 'America/New_York').time).toBe('03:00')
  })
})

describe('fromWallTime', () => {
  it.each([
    ['UTC', '2026-12-20', '07:42', '2026-12-20T07:42:00.000Z'],
    ['America/New_York', '2026-12-20', '22:30', '2026-12-21T03:30:00.000Z'],
    ['America/New_York', '2026-07-04', '22:30', '2026-07-05T02:30:00.000Z'],
    ['Asia/Kolkata', '2026-12-20', '00:15', '2026-12-19T18:45:00.000Z'],
    ['Pacific/Kiritimati', '2027-01-01', '00:30', '2026-12-31T10:30:00.000Z'],
    ['Pacific/Pago_Pago', '2026-12-31', '23:30', '2027-01-01T10:30:00.000Z'],
  ])('finds the instant a clock in %s shows %s %s', (zone, date, time, at) => {
    expect(instant(date, time, zone)).toBe(at)
    expect(toWallTime(new Date(at), zone)).toEqual({ date, time })
  })

  it.each([
    ['01:59', '2026-03-08T06:59:00.000Z'],
    ['03:00', '2026-03-08T07:00:00.000Z'],
    ['12:00', '2026-03-08T16:00:00.000Z'],
  ])('keeps %s as typed on the day the clock goes forward', (time, at) => {
    expect(instant('2026-03-08', time, 'America/New_York')).toBe(at)
  })

  it.each([
    ['00:59', '2026-11-01T04:59:00.000Z'],
    ['02:00', '2026-11-01T07:00:00.000Z'],
    ['12:00', '2026-11-01T17:00:00.000Z'],
  ])('keeps %s as typed on the day the clock goes back', (time, at) => {
    expect(instant('2026-11-01', time, 'America/New_York')).toBe(at)
  })

  it.each([
    ['America/New_York', '2026-03-08', '02:30', '2026-03-08T07:30:00.000Z', '03:30'],
    ['Europe/London', '2026-03-29', '01:30', '2026-03-29T01:30:00.000Z', '02:30'],
    ['Australia/Sydney', '2026-10-04', '02:30', '2026-10-03T16:30:00.000Z', '03:30'],
    // This one goes forward by half an hour only.
    ['Australia/Lord_Howe', '2026-10-04', '02:10', '2026-10-03T15:40:00.000Z', '02:40'],
    // The clock went forward at midnight, so the day began at one.
    ['America/Sao_Paulo', '2018-11-04', '00:00', '2018-11-04T03:00:00.000Z', '01:00'],
  ])('moves a time the clock in %s skipped on by what was skipped', (zone, date, time, at, shown) => {
    expect(instant(date, time, zone)).toBe(at)
    expect(toWallTime(new Date(at), zone)).toEqual({ date, time: shown })
  })

  it('moves a time on a day a zone left out to the day after', () => {
    expect(instant('2011-12-30', '10:00', 'Pacific/Apia')).toBe('2011-12-30T20:00:00.000Z')
    expect(toWallTime(new Date('2011-12-30T20:00:00Z'), 'Pacific/Apia')).toEqual({ date: '2011-12-31', time: '10:00' })
  })

  it.each([
    ['America/New_York', '2026-11-01', '01:30', '2026-11-01T05:30:00.000Z'],
    ['Europe/London', '2026-10-25', '01:30', '2026-10-25T00:30:00.000Z'],
    ['Australia/Sydney', '2026-04-05', '02:30', '2026-04-04T15:30:00.000Z'],
  ])('takes the first of two times the clock in %s shows twice', (zone, date, time, at) => {
    expect(instant(date, time, zone)).toBe(at)
  })

  it.each([
    ['', '07:42'],
    ['2026-12-20', ''],
    ['', ''],
    ['today', '07:42'],
    ['2026-12-20', 'noon'],
    ['2026-13-01', '07:42'],
    ['2026-12-32', '07:42'],
    ['2026-12-20', '25:00'],
    ['2026-12-20', '07:60'],
  ])('has no instant for "%s" at "%s"', (date, time) => {
    expect(fromWallTime({ date, time }, 'America/New_York')).toBeNull()
  })

  it.each([
    ['2026-02-30', '2 March'],
    ['2026-04-31', '1 May'],
  ])('has no instant for %s, a day that does not exist, rather than %s', (date) => {
    expect(fromWallTime({ date, time: '07:42' }, 'UTC')).toBeNull()
  })
})
