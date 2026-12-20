import { describe, expect, it } from 'vitest'

import { WALL_HEIGHT, WALL_ROW_GAP, coverWall, type CoverWall } from './cover-wall'

const widthOf = ({ columns, width, gap }: CoverWall) => columns * width + (columns - 1) * gap

describe('coverWall', () => {
  it('fills two rows when there is neither a goal nor a finished book', () => {
    const wall = coverWall(null, 230)

    expect(wall).toMatchObject({ columns: 4, width: 50, height: 75, places: 8 })
    expect(widthOf(wall)).toBe(230)
  })

  it.each([
    [1, 230],
    [5, 230],
    [12, 230],
    [12, 430],
    [24, 430],
  ])('shows all of %i books in %i pixels, as large as they fit', (count, width) => {
    const wall = coverWall(count, width)
    const rows = Math.ceil(count / wall.columns)

    expect(wall.places).toBe(count)
    expect(widthOf(wall)).toBeLessThanOrEqual(width + 0.01)
    expect(rows * wall.height + (rows - 1) * WALL_ROW_GAP).toBeLessThanOrEqual(WALL_HEIGHT + 0.01)
  })

  it('shows as many as fit at the smallest size when there are too many, flush with both sides', () => {
    const wall = coverWall(116, 195)

    expect(wall).toMatchObject({ columns: 5, width: 32, height: 48, places: 15 })
    expect(widthOf(wall)).toBe(195)
  })

  it.each([195, 230, 301, 388, 512])('keeps covers in their own shape at %i pixels', (width) => {
    for (const count of [null, 3, 12, 40, 200]) {
      const wall = coverWall(count, width)
      expect(wall.height / wall.width).toBeCloseTo(1.5)
    }
  })
})
