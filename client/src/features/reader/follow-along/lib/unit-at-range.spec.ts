import { describe, expect, it, vi } from 'vitest'
import { firstUnitOnPage, unitAtSelection, writtenOrder, type WrittenUnits } from './unit-at-range'

const TEXT = 'One starts. Two goes on. Three waits. Four ends.'
const node = document.createTextNode(TEXT)
document.body.append(node)

function rangeOf(from: number, to: number): Range {
  const range = document.createRange()
  range.setStart(node, from)
  range.setEnd(node, to)
  return range
}
const passage = (from: string, to = from) => rangeOf(TEXT.indexOf(from), TEXT.indexOf(to) + to.length)

/** Spoken as Two, One, Three, Four. */
const spoken = ['Two goes on.', 'One starts.', 'Three waits.', 'Four ends.']
const units: WrittenUnits = { order: [1, 0, 2, 3], rangeOf: (unit) => passage(spoken[unit]!) }

describe('writtenOrder', () => {
  it('puts passages in the order of the text, whatever order they are spoken in', () => {
    expect(
      writtenOrder([
        'epubcfi(/6/4!/4/2,/1:20,/1:30)',
        'epubcfi(/6/4!/4/2,/1:3,/1:9)',
        'epubcfi(/6/4!/4/10,/1:0,/1:4)',
        'epubcfi(/6/4!/4/4,/1:0,/1:4)',
      ]),
    ).toEqual([1, 0, 3, 2])
  })

  it('looks past the names of elements, digits and all', () => {
    expect(writtenOrder(['epubcfi(/6/4[c02]!/4/6[p99],/1:0,/1:4)', 'epubcfi(/6/4[c02]!/4/4[p100],/1:0,/1:4)'])).toEqual([1, 0])
  })

  it('puts an element before what is inside it', () => {
    expect(writtenOrder(['epubcfi(/6/4!/4/2/3:0,,:4)', 'epubcfi(/6/4!/4/2,,/9:4)'])).toEqual([1, 0])
  })
})

describe('firstUnitOnPage', () => {
  it('takes the first one that begins on the page', () => {
    expect(firstUnitOnPage(units, passage('starts.', 'Three waits.'))).toBe(0)
    expect(firstUnitOnPage(units, passage('One', 'Four'))).toBe(1)
  })

  it('takes the one running across the page when none begins there', () => {
    expect(firstUnitOnPage(units, passage('goes'))).toBe(0)
  })

  it('finds none where nothing is spoken', () => {
    expect(firstUnitOnPage({ order: [1], rangeOf: units.rangeOf }, passage('Four'))).toBeNull()
    expect(firstUnitOnPage({ order: [], rangeOf: units.rangeOf }, passage('Four'))).toBeNull()
  })

  it('looks at a handful of passages, not at all of them', () => {
    const long = document.createTextNode('ab '.repeat(5_000))
    document.body.append(long)
    const rangeAt = vi.fn<(unit: number) => Range>((unit) => {
      const range = document.createRange()
      range.setStart(long, unit * 3)
      range.setEnd(long, unit * 3 + 2)
      return range
    })
    const page = document.createRange()
    page.setStart(long, 9_001)
    page.setEnd(long, 9_300)
    expect(firstUnitOnPage({ order: Array.from({ length: 5_000 }, (_, i) => i), rangeOf: rangeAt }, page)).toBe(3_001)
    expect(rangeAt.mock.calls.length).toBeLessThan(20)
  })
})

describe('unitAtSelection', () => {
  it('takes the sentence the selection begins in', () => {
    expect(unitAtSelection(units, passage('goes', 'Three'))).toBe(0)
    expect(unitAtSelection(units, passage('Three'))).toBe(2)
  })

  it('takes the next one when the selection is not spoken, and none after the last', () => {
    const withoutTwo = { ...units, order: [1, 2] }
    expect(unitAtSelection(withoutTwo, passage('goes'))).toBe(2)
    expect(unitAtSelection(withoutTwo, passage('ends.'))).toBeNull()
  })
})
