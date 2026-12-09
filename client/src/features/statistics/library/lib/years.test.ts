import { describe, expect, it } from 'vitest'
import { yearLabelStep, yearRange } from './years'

describe('yearRange', () => {
  it('runs from the oldest year to this year, one place per year', () => {
    const { years, counts } = yearRange(
      [
        { year: 2020, books: 2 },
        { year: 2022, books: 5 },
      ],
      2024,
    )
    expect(years).toEqual([2020, 2021, 2022, 2023, 2024])
    expect(counts).toEqual([2, 0, 5, 0, 0])
  })

  it('keeps a year past this one', () => {
    expect(yearRange([{ year: 2030, books: 1 }], 2026).years).toEqual([2030])
  })
})

describe('yearLabelStep', () => {
  it('labels a round year every so often', () => {
    expect(yearLabelStep(78, 8)).toBe(10)
    expect(yearLabelStep(78, 4)).toBe(20)
    expect(yearLabelStep(1027, 8)).toBe(200)
  })
})
