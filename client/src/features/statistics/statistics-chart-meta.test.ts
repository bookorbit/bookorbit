import { describe, expect, it } from 'vitest'

import { DEFAULT_USER_CHART_ORDER } from '@bookorbit/types'
import { STATISTICS_CHART_META, USER_CHART_IDS } from './statistics-chart-meta'

describe('statistics chart meta', () => {
  it('opens My Reading with the reading year and the calendar', () => {
    expect(USER_CHART_IDS.slice(0, 2)).toEqual(['reading-year', 'reading-calendar'])
  })

  it('gives every My Reading card a translated name', () => {
    expect(USER_CHART_IDS).toEqual(DEFAULT_USER_CHART_ORDER)
    for (const id of USER_CHART_IDS) expect(STATISTICS_CHART_META[id].labelKey).toMatch(/^statistics\.myReading\./)
  })
})
