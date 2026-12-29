import { describe, expect, it } from 'vitest'
import { defineComponent } from 'vue'
import type { ChartConfigEntry, StatisticsChartId } from '@bookorbit/types'
import { layoutCards, type StatisticsCardEntry } from './card-layout'

const Card = defineComponent({ render: () => null })
const CARDS: Partial<Record<StatisticsChartId, StatisticsCardEntry>> = {
  'library-overview': { component: Card, full: true },
  'library-formats': { component: Card, full: false },
  'library-storage': { component: Card, full: false },
  'library-genres': { component: Card, full: false },
  'read-so-far': { component: Card, full: true },
  'library-authors': { component: Card, full: false },
}

function entries(ids: StatisticsChartId[]): ChartConfigEntry[] {
  return ids.map((id, order) => ({ id, order, visible: true }))
}

function widths(ids: StatisticsChartId[]) {
  return layoutCards(entries(ids), CARDS).map((slot) => `${slot.id}:${slot.wide ? 'wide' : 'half'}`)
}

describe('layoutCards', () => {
  it('pairs half cards in order and keeps full cards wide', () => {
    expect(widths(['library-overview', 'library-formats', 'library-storage', 'read-so-far'])).toEqual([
      'library-overview:wide',
      'library-formats:half',
      'library-storage:half',
      'read-so-far:wide',
    ])
  })

  it('widens a half card left alone before a full card or at the end', () => {
    expect(widths(['library-formats', 'library-storage', 'library-genres', 'read-so-far', 'library-authors'])).toEqual([
      'library-formats:half',
      'library-storage:half',
      'library-genres:wide',
      'read-so-far:wide',
      'library-authors:wide',
    ])
  })

  it('skips charts the tab does not draw', () => {
    expect(widths(['reading-year', 'library-formats'])).toEqual(['library-formats:wide'])
  })
})
