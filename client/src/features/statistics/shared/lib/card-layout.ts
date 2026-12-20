import type { Component } from 'vue'
import type { ChartConfigEntry, StatisticsChartId } from '@bookorbit/types'

export interface StatisticsCardEntry {
  component: Component
  /** Takes the whole row. */
  full: boolean
}

export interface StatisticsCardSlot {
  id: StatisticsChartId
  component: Component
  wide: boolean
}

/** The visible cards in order. Half cards pair up; a half card left without a partner widens to fill its row. */
export function layoutCards(
  charts: readonly ChartConfigEntry[],
  cards: Partial<Record<StatisticsChartId, StatisticsCardEntry>>,
): StatisticsCardSlot[] {
  const items = charts.flatMap((chart) => {
    const card = cards[chart.id]
    return card ? [{ id: chart.id, component: card.component, wide: card.full }] : []
  })
  let waiting: StatisticsCardSlot | null = null
  for (const item of items) {
    if (item.wide) {
      if (waiting) waiting.wide = true
      waiting = null
    } else if (waiting) waiting = null
    else waiting = item
  }
  if (waiting) waiting.wide = true
  return items
}
