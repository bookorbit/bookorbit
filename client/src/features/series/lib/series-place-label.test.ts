import { describe, expect, it } from 'vitest'
import { i18n } from '@/i18n'
import { seriesLocation } from './series-location'
import { primarySeriesMembership } from './series-membership'
import { creditText, seriesPlaceLabel } from './series-place-label'

const t = i18n.global.t as (key: string, values?: Record<string, unknown>) => string
const issue = {
  date: '2026-03-01',
  precision: 'month',
  endDate: null,
  number: '34',
  numberEnd: null,
  volume: null,
  label: null,
  special: false,
} as const

describe('creditText', () => {
  it('gives the authors, else which issue of its magazine a book is', () => {
    expect(creditText(t, { authors: ['Ann Lee', 'Bo Diaz'], seriesName: 'Wired', issue })).toBe('Ann Lee, Bo Diaz')
    expect(creditText(t, { authors: [], seriesName: 'Wired', issue })).toBe('Wired · March 2026')
  })

  it('is empty for a book without authors that is no issue', () => {
    expect(creditText(t, { authors: [] })).toBe('')
    expect(creditText(t, { authors: [], seriesName: 'Dune' })).toBe('')
  })
})

describe('seriesPlaceLabel', () => {
  it('names an issue by its date and a book by its position', () => {
    expect(seriesPlaceLabel(t, { seriesName: 'Wired', seriesIndex: '34', unit: 'issue', kind: 'periodical', issue })).toBe('Wired · March 2026')
    expect(seriesPlaceLabel(t, { seriesName: 'Dune', seriesIndex: '3', unit: 'volume', kind: 'books', issue: null })).toBe('Dune Vol. 3')
  })

  it('names an undated issue by its number, and by the magazine alone when it has neither', () => {
    const undated = { ...issue, date: null, precision: null }

    expect(seriesPlaceLabel(t, { seriesName: 'Wired', seriesIndex: '34', kind: 'periodical', issue: undated })).toBe('Wired · No. 34')
    expect(seriesPlaceLabel(t, { seriesName: 'Wired', seriesIndex: null, kind: 'periodical', issue: { ...undated, number: null } })).toBe('Wired')
  })
})

describe('seriesLocation', () => {
  it('opens a magazine on its own page, and anything a server did not mark as one as a series', () => {
    expect(seriesLocation(7, 'periodical')).toEqual({ name: 'magazine-detail', params: { seriesId: 7 } })
    expect(seriesLocation(7, 'books', { tab: 'volumes' })).toEqual({ name: 'series-detail', params: { seriesId: 7 }, query: { tab: 'volumes' } })
    expect(seriesLocation(7)).toEqual({ name: 'series-detail', params: { seriesId: 7 } })
  })
})

describe('primarySeriesMembership', () => {
  it('is the first by display order, whatever order the server lists them in', () => {
    const membership = (seriesId: number, displayOrder: number) => ({
      seriesId,
      seriesName: `S${seriesId}`,
      seriesIndex: null,
      displayOrder,
      expectedBookCount: null,
    })

    expect(primarySeriesMembership({ seriesMemberships: [membership(2, 1), membership(1, 0)] })?.seriesId).toBe(1)
    expect(primarySeriesMembership({ seriesMemberships: [] })).toBeNull()
    expect(primarySeriesMembership(null)).toBeNull()
  })
})
