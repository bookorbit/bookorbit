import { beforeEach, describe, expect, it } from 'vitest'
import { ref } from 'vue'
import { usePicked } from './usePicked'

const row = (id: number) => ({ id })
const pageOne = [row(1), row(2)]
const pageTwo = [row(3), row(4)]

describe('usePicked', () => {
  const shown = ref(pageOne)
  const total = ref(5)
  let picked: ReturnType<typeof usePicked<{ id: number }, number>>

  beforeEach(() => {
    shown.value = pageOne
    total.value = 5
    picked = usePicked(shown, total, (item) => item.id)
  })

  it('keeps ticks while pages turn', () => {
    picked.toggle(pageOne[0]!)
    shown.value = pageTwo
    picked.toggle(pageTwo[1]!)

    expect(picked.count.value).toBe(2)
    expect(picked.items.value.map((item) => item.id)).toEqual([1, 4])
    expect(picked.pageState.value).toBe('some')
  })

  it('offers all matches only once the page is ticked and there is more', () => {
    expect(picked.canPickAll.value).toBe(false)
    picked.togglePage()
    expect(picked.pageState.value).toBe('all')
    expect(picked.canPickAll.value).toBe(true)

    total.value = 2
    expect(picked.canPickAll.value).toBe(false)
  })

  it('counts every match, and falls back to the page when one is unticked', () => {
    picked.togglePage()
    picked.pickAllMatching()
    expect(picked.count.value).toBe(5)
    expect(picked.has(row(99))).toBe(true)

    picked.toggle(pageOne[0]!)
    expect(picked.allMatching.value).toBe(false)
    expect(picked.items.value.map((item) => item.id)).toEqual([2])
  })

  it('unticks only this page when others are ticked as well', () => {
    picked.togglePage()
    shown.value = pageTwo
    picked.togglePage()
    picked.togglePage()
    expect(picked.items.value.map((item) => item.id)).toEqual([1, 2])
  })

  it('unticks everything when all matches were ticked', () => {
    picked.pickAllMatching()
    picked.togglePage()
    expect(picked.count.value).toBe(0)
  })
})
