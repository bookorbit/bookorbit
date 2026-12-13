import { beforeEach, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import { useMagazineViewPreference } from './useMagazineViewPreference'

const KEY = 'bookorbit:magazine-detail:views'
const stored = () => JSON.parse(localStorage.getItem(KEY) ?? '[]') as { id: number }[]

beforeEach(() => localStorage.clear())

describe('useMagazineViewPreference', () => {
  it('starts newest first, in years', () => {
    const { sort, order, byYear } = useMagazineViewPreference(7)
    expect([sort.value, order.value, byYear.value]).toEqual(['seriesIndex', 'desc', true])
  })

  it('remembers each magazine on its own', async () => {
    const first = useMagazineViewPreference(7)
    first.order.value = 'asc'
    first.byYear.value = false
    await nextTick()

    const again = useMagazineViewPreference(7)
    expect([again.order.value, again.byYear.value]).toEqual(['asc', false])
    expect(useMagazineViewPreference(8).order.value).toBe('desc')
  })

  it('forgets a magazine that is back to how it starts', async () => {
    const view = useMagazineViewPreference(7)
    view.order.value = 'asc'
    await nextTick()
    expect(stored()).toHaveLength(1)
    view.order.value = 'desc'
    await nextTick()
    expect(stored()).toEqual([])
  })

  it('keeps one entry of bounded size', async () => {
    for (let id = 1; id <= 130; id++) {
      useMagazineViewPreference(id).order.value = 'asc'
      await nextTick()
    }
    expect(stored()).toHaveLength(100)
    expect(stored()[0]!.id).toBe(130)
  })

  it('ignores what it cannot read', () => {
    localStorage.setItem(KEY, JSON.stringify([{ id: 7, sort: 'colour', order: 'up', byYear: 3 }, null, 'x']))
    expect(useMagazineViewPreference(7).sort.value).toBe('seriesIndex')
    localStorage.setItem(KEY, '{"a":1}')
    expect(useMagazineViewPreference(7).order.value).toBe('desc')
  })
})
