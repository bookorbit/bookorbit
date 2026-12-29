import { describe, expect, it } from 'vitest'
import { describeDay } from './since'

const at = (year: number, month: number, day: number, hour = 12) => new Date(year, month - 1, day, hour)

describe('describeDay', () => {
  const now = at(2026, 1, 1, 9)

  it('has words for today and yesterday, across a new year too', () => {
    expect(describeDay(at(2026, 1, 1, 1).toISOString(), now)).toEqual({ day: 'today' })
    expect(describeDay(at(2025, 12, 31, 23).toISOString(), now)).toEqual({ day: 'yesterday' })
  })

  it('adds the year only to another one', () => {
    const later = at(2026, 6, 10)
    expect(describeDay(at(2026, 6, 2).toISOString(), later)).toEqual({ day: null, date: expect.not.stringContaining('2026') })
    expect(describeDay(at(2025, 6, 2).toISOString(), later)).toEqual({ day: null, date: expect.stringContaining('2025') })
  })
})
