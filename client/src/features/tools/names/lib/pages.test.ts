import { describe, expect, it } from 'vitest'
import { pageItems } from './pages'

describe('pageItems', () => {
  it.each([
    [1, 1, [1]],
    [1, 2, [1, 2]],
    [1, 4, [1, 2, 3, 4]],
    [1, 15, [1, 2, 3, 'gap', 15]],
    [2, 15, [1, 2, 3, 'gap', 15]],
    [4, 15, [1, 2, 3, 4, 5, 'gap', 15]],
    [8, 15, [1, 'gap', 7, 8, 9, 'gap', 15]],
    [12, 15, [1, 'gap', 11, 12, 13, 14, 15]],
    [15, 15, [1, 'gap', 13, 14, 15]],
  ])('page %i of %i', (page, pages, items) => {
    expect(pageItems(page, pages)).toEqual(items)
  })

  it('never hides a single page behind a gap, and never repeats one', () => {
    for (let pages = 1; pages <= 12; pages++)
      for (let page = 1; page <= pages; page++) {
        const items = pageItems(page, pages)
        expect(items).toContain(page)
        const numbers = items.filter((item): item is number => item !== 'gap')
        expect(new Set(numbers).size).toBe(numbers.length)
        const hidden = items.flatMap((item, at) => (item === 'gap' ? [Number(items[at + 1]) - Number(items[at - 1]) - 1] : []))
        expect(hidden.every((count) => count > 1)).toBe(true)
      }
  })
})
