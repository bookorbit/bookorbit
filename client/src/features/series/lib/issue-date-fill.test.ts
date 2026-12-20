import { describe, expect, it } from 'vitest'
import type { IssueDate } from '@bookorbit/types'
import { issueDateAfter, type IssueInterval, usualInterval } from './issue-date-fill'

const day = (date: string, endDate: string | null = null): IssueDate => ({ date, precision: 'day', endDate })
const month = (date: string, endDate: string | null = null): IssueDate => ({
  date: `${date}-01`,
  precision: 'month',
  endDate: endDate && `${endDate}-01`,
})
const year = (value: number): IssueDate => ({ date: `${value}-01-01`, precision: 'year', endDate: null })
const fill = (start: IssueDate, interval: IssueInterval, count: number) =>
  Array.from({ length: count }, (_, index) => issueDateAfter(start, interval, index))

describe('issueDateAfter', () => {
  it('keeps months as months and weeks as days', () => {
    expect(fill(month('1929-11'), 'month', 4)).toEqual([month('1929-11'), month('1929-12'), month('1930-01'), month('1930-02')])
    expect(fill(day('1927-09-17'), 'week', 3)).toEqual([day('1927-09-17'), day('1927-09-24'), day('1927-10-01')])
    expect(fill(day('2024-02-28'), 'day', 3)).toEqual([day('2024-02-28'), day('2024-02-29'), day('2024-03-01')])
    expect(fill(day('2024-12-20'), 'twoWeeks', 2)).toEqual([day('2024-12-20'), day('2025-01-03')])
    expect(fill(month('1930-01'), 'quarter', 3)).toEqual([month('1930-01'), month('1930-04'), month('1930-07')])
    expect(fill(year(1990), 'year', 3)).toEqual([year(1990), year(1991), year(1992)])
  })

  it('stays within a short month without moving the dates after it', () => {
    expect(fill(day('2024-01-31'), 'month', 5)).toEqual(
      ['2024-01-31', '2024-02-29', '2024-03-31', '2024-04-30', '2024-05-31'].map((date) => day(date)),
    )
    expect(issueDateAfter(day('2024-02-29'), 'year', 1)).toEqual(day('2025-02-28'))
    expect(issueDateAfter(day('2024-02-29'), 'year', 4)).toEqual(day('2028-02-29'))
  })

  it('moves both ends of a double issue', () => {
    expect(fill(month('1923-11', '1923-12'), 'twoMonths', 2)).toEqual([month('1923-11', '1923-12'), month('1924-01', '1924-02')])
    expect(issueDateAfter(day('2025-11-28', '2025-12-04'), 'week', 1)).toEqual(day('2025-12-05', '2025-12-11'))
  })

  it('takes the precision an interval needs', () => {
    expect(fill(month('1929-01'), 'week', 2)).toEqual([day('1929-01-01'), day('1929-01-08')])
    expect(fill(year(1929), 'month', 2)).toEqual([month('1929-01'), month('1929-02')])
  })

  it('ends where no date can be stored', () => {
    expect(issueDateAfter(year(1990), 'year', 209)).toEqual(year(2199))
    expect(issueDateAfter(year(1990), 'year', 210)).toBeNull()
    expect(issueDateAfter(year(1990), 'year', 36_500)).toBeNull()
    expect(issueDateAfter(day('1900-01-01'), 'day', 36_500)).toEqual(day('1999-12-08'))
  })
})

describe('usualInterval', () => {
  it('follows the gaps between the dates a magazine has', () => {
    expect(usualInterval(fill(month('1928-01'), 'twoMonths', 6) as IssueDate[], month('1928-11'))).toBe('twoMonths')
    expect(usualInterval(fill(day('1928-01-01'), 'twoWeeks', 6) as IssueDate[], null)).toBe('twoWeeks')
    expect(usualInterval([month('1928-04'), month('1928-05'), month('1928-06'), month('1928-12')], null)).toBe('month')
  })

  it('falls back on how exact the dates are', () => {
    expect(usualInterval([], null)).toBe('month')
    expect(usualInterval([day('1925-05-02'), day('1926-01-09')], day('1926-01-09'))).toBe('week')
    expect(usualInterval([], year(1990))).toBe('year')
  })
})
