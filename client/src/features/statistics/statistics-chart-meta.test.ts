import { describe, expect, it } from 'vitest'

import { DEFAULT_LIBRARY_CHART_ORDER, DEFAULT_USER_CHART_ORDER } from '@bookorbit/types'
import en from '@/locales/en.json'
import { LIBRARY_CHART_IDS, STATISTICS_CHART_META, USER_CHART_IDS } from './statistics-chart-meta'

function messageAt(key: string): unknown {
  return key.split('.').reduce<unknown>((node, part) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined), en)
}

describe('statistics chart meta', () => {
  it('opens My Reading with the reading year and the calendar', () => {
    expect(USER_CHART_IDS.slice(0, 2)).toEqual(['reading-year', 'reading-calendar'])
  })

  it('gives every My Reading card a translated name', () => {
    expect(USER_CHART_IDS).toEqual(DEFAULT_USER_CHART_ORDER)
    for (const id of USER_CHART_IDS) expect(STATISTICS_CHART_META[id].labelKey).toMatch(/^statistics\.myReading\./)
  })

  it('lists Library Stats as the band and its thirteen cards, health first and growth last', () => {
    expect(LIBRARY_CHART_IDS).toEqual(DEFAULT_LIBRARY_CHART_ORDER)
    expect(LIBRARY_CHART_IDS).toHaveLength(14)
    expect(LIBRARY_CHART_IDS.slice(0, 2)).toEqual(['library-overview', 'metadata-health'])
    expect(LIBRARY_CHART_IDS.at(-1)).toBe('library-growth')
  })

  it('gives every Library Stats card a translated name that exists in English', () => {
    for (const id of LIBRARY_CHART_IDS) {
      const { labelKey, category } = STATISTICS_CHART_META[id]
      expect(category).toBe('library')
      expect(labelKey).toMatch(/^statistics\.library\./)
      expect(typeof messageAt(labelKey)).toBe('string')
    }
  })
})
