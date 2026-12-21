import { describe, expect, it } from 'vitest'

import { DASHBOARD_WIDGET_TYPES, DEFAULT_WIDGETS, firstVisitOrder, normalizeWidgets } from './widget-lineup'

const on = (widgets: ReturnType<typeof normalizeWidgets>) => widgets.filter((widget) => widget.enabled).map((widget) => widget.type)
const saved = (entries: Array<[string, boolean]>) =>
  entries.map(([type, enabled], index) => ({ id: String(index + 1), type, enabled, order: index + 1 }))

describe('normalizeWidgets', () => {
  it.each([undefined, null, 'nonsense', [], [null, 4, { type: 'no-such-widget' }]])('starts from the defaults for %j', (raw) => {
    expect(normalizeWidgets(raw)).toEqual(DEFAULT_WIDGETS)
  })

  it('gives a layout left as the earlier dashboard had it the new order', () => {
    const earlier = saved([
      ['reading-streak', true],
      ['currently-reading', true],
      ['reading-goal', true],
      ['reading-dna', true],
      ['monthly-challenge', true],
      ['highlight-of-the-day', false],
      ['neglected-gems', true],
    ])

    const widgets = normalizeWidgets(earlier)

    expect(widgets.map((widget) => widget.type)).toEqual(DASHBOARD_WIDGET_TYPES)
    expect(on(widgets)).toContain('monthly-challenge')
    expect(on(widgets)).toContain('time-to-read')
    expect(on(widgets)).not.toContain('highlight-of-the-day')
  })

  it('keeps an order the reader chose, drops what is no longer drawn and adds the rest after it', () => {
    const widgets = normalizeWidgets(
      saved([
        ['reading-goal', true],
        ['long-wait', true],
        ['reading-streak', false],
        ['currently-reading', true],
        ['reading-goal', false],
      ]),
    )

    expect(widgets.slice(0, 3)).toMatchObject([
      { type: 'reading-goal', enabled: true, order: 1 },
      { type: 'reading-streak', enabled: false, order: 2 },
      { type: 'currently-reading', enabled: true, order: 3 },
    ])
    expect(widgets.map((widget) => widget.type).sort()).toEqual([...DASHBOARD_WIDGET_TYPES].sort())
    expect(on(widgets)).not.toContain('where-were-we')
  })

  it('hands out copies, so a draft never edits the defaults', () => {
    normalizeWidgets(undefined)[0]!.enabled = false

    expect(DEFAULT_WIDGETS[0]!.enabled).toBe(true)
  })
})

describe('firstVisitOrder', () => {
  it('leads with what a library shows before anything was read, and loses nothing', () => {
    const types = on(normalizeWidgets(undefined))
    const order = firstVisitOrder(types)

    expect(order.slice(0, 6)).toEqual(['currently-reading', 'pick-for-me', 'time-to-read', 'reading-goal', 'your-authors', 'your-series'])
    expect([...order].sort()).toEqual([...types].sort())
  })
})
