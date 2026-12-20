import { describe, expect, it } from 'vitest'
import { waffleCells } from './waffle'

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)

describe('waffleCells', () => {
  it('always fills exactly a hundred squares', () => {
    for (const counts of [
      [52, 192, 1, 267],
      [1, 1, 1],
      [333, 333, 334],
      [7, 0, 0, 0],
      [99999, 1, 0, 2],
    ]) {
      expect(sum(waffleCells(counts))).toBe(100)
    }
  })

  it('rounds by largest remainder', () => {
    // 10.16, 37.5, 0.2, 52.1: the floors leave one square, which goes to the largest remainder.
    expect(waffleCells([52, 192, 1, 267])).toEqual([10, 38, 0, 52])
    expect(waffleCells([1, 1, 1])).toEqual([34, 33, 33])
  })

  it('gives no squares when there is nothing to count', () => {
    expect(waffleCells([0, 0, 0, 0])).toEqual([0, 0, 0, 0])
  })

  it('never hands a group a square it is not owed', () => {
    expect(waffleCells([1, 9999])).toEqual([0, 100])
  })
})
