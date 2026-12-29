import { describe, expect, it } from 'vitest'

import { coverRow, windowAround, type CoverRow } from './cover-row'

const SIZES = { height: 84, minHeight: 76, gap: 6 }
const widthOf = ({ count, width, gap }: CoverRow) => count * width + (count - 1) * gap

describe('coverRow', () => {
  it('ends a full row flush, at every width, with whole covers in their own shape', () => {
    for (let width = 240; width < 1200; width += 7) {
      const row = coverRow(40, width, SIZES)

      expect(widthOf(row)).toBeCloseTo(width)
      expect(row.height / row.width).toBeCloseTo(1.5)
      expect(row.height).toBeLessThanOrEqual(84)
      expect(row.gap).toBeGreaterThanOrEqual(6)
    }
  })

  it('gives up a little height for another cover', () => {
    expect(coverRow(9, 300, SIZES).count).toBe(5)
    expect(coverRow(9, 300, { ...SIZES, minHeight: 84 }).count).toBe(4)
  })

  it('keeps the covers of a row that is not full together', () => {
    const row = coverRow(2, 400, SIZES)

    expect(row).toMatchObject({ count: 2, width: 56 })
    expect(row.gap).toBe(10)
  })

  it('has no covers to place without any', () => {
    expect(coverRow(0, 300, SIZES).count).toBe(0)
  })
})

describe('windowAround', () => {
  const books = [1, 2, 3, 4, 5, 6, 7, 8]

  it.each([
    [0, [1, 2, 3]],
    [1, [1, 2, 3]],
    [4, [4, 5, 6]],
    [7, [6, 7, 8]],
  ])('keeps the book at %i in view with the one before it', (focus, shown) => {
    expect(windowAround(books, focus, 3)).toEqual(shown)
  })

  it('shows all of them when they fit', () => {
    expect(windowAround(books, 5, 20)).toEqual(books)
  })
})
