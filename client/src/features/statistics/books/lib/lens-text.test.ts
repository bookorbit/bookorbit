import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  METADATA_FETCH_AGES,
  METADATA_HEALTH_FIELDS,
  METADATA_HEALTH_GRADES,
  READ_SO_FAR_GROUPS,
  STATISTICS_LENS_KINDS,
  type StatisticsLens,
} from '@bookorbit/types'
import { activateI18nLocale } from '@/i18n'
import { lensFilterParts, lensIcon, lensTitle } from './lens-text'

/** Every kind, and every value form each kind takes. */
const LENSES: StatisticsLens[] = [
  ...METADATA_HEALTH_FIELDS.map((field): StatisticsLens => ({ kind: 'missing', field })),
  ...METADATA_HEALTH_GRADES.map(({ low, high }): StatisticsLens => ({ kind: 'score', low, high })),
  { kind: 'score', low: 0, high: 49 },
  { kind: 'score', low: 12, high: 30 },
  ...METADATA_FETCH_AGES.map((age): StatisticsLens => ({ kind: 'fetched', age })),
  { kind: 'files', state: 'missing' },
  { kind: 'format', format: 'epub' },
  { kind: 'language', key: 'en' },
  { kind: 'language', key: 'raw:klingon' },
  { kind: 'language', key: null },
  { kind: 'decade', decade: 1990 },
  { kind: 'year', year: 1995 },
  { kind: 'year', year: null },
  { kind: 'pages', range: { low: 200, high: 250 } },
  { kind: 'pages', range: { low: 1000, high: null } },
  { kind: 'pages', range: { low: 0, high: null } },
  { kind: 'pages', range: null },
  { kind: 'hours', range: { low: 3, high: 6 } },
  { kind: 'hours', range: { low: 30, high: null } },
  { kind: 'hours', range: { low: 0, high: null } },
  { kind: 'publisher', name: 'Tor' },
  { kind: 'publisher', name: null },
  { kind: 'narrator', narratorId: 4 },
  { kind: 'narrator', narratorId: null },
  { kind: 'genre', genreId: null },
  ...READ_SO_FAR_GROUPS.map((group): StatisticsLens => ({ kind: 'read', group })),
  { kind: 'added', month: '2025-03' },
  { kind: 'added', year: 2025 },
]

describe('lens text', () => {
  beforeEach(() => {
    activateI18nLocale('en')
  })

  afterEach(() => {
    activateI18nLocale('en')
  })

  it('has a title, a chip and an icon for every kind and value', () => {
    expect(new Set(LENSES.map((lens) => lens.kind))).toEqual(new Set(STATISTICS_LENS_KINDS))
    const texts = LENSES.map((lens) => {
      const chip = lensFilterParts(lens, { narrator: 'Jim Dale' })
      return {
        lens,
        title: lensTitle(lens, { narrator: 'Jim Dale' }),
        chip: [chip.field, chip.operator, chip.value ?? ''].join(' '),
        field: chip.field,
      }
    })
    expect(texts.filter(({ title, field }) => !/\S/.test(title) || !/\S/.test(field))).toEqual([])
    expect(texts.filter(({ title, chip }) => /statistics\.|book\.filter|\{|\}/.test(`${title} ${chip}`))).toEqual([])
    expect(LENSES.filter((lens) => !/^[A-Z][A-Za-z]+$/.test(lensIcon(lens)))).toEqual([])
  })

  it('names a missing detail and the health grades as the cards do', () => {
    expect(lensTitle({ kind: 'missing', field: 'pages' })).toBe('Missing a page count')
    expect(lensTitle({ kind: 'missing', field: 'isbn' })).toBe('Missing an ISBN')
    expect(lensTitle({ kind: 'score', low: 90, high: 100 })).toBe('Excellent metadata')
    expect(lensTitle({ kind: 'score', low: 0, high: 49 })).toBe('Metadata score under 50')
    expect(lensTitle({ kind: 'score', low: 12, high: 30 })).toBe('Metadata score 12 to 30')
    expect(lensTitle({ kind: 'fetched', age: 'recent' })).toBe('Metadata fetched in the last 6 months')
    expect(lensTitle({ kind: 'fetched', age: 'stale' })).toBe('Metadata last fetched over 6 months ago')
  })

  it('upper-cases formats and names languages in the reader’s own language', () => {
    expect(lensTitle({ kind: 'format', format: 'm4b' })).toBe('M4B books')
    expect(lensTitle({ kind: 'language', key: 'en' })).toBe('Books in English')
    expect(lensTitle({ kind: 'language', key: 'raw:klingon' })).toBe('Books in klingon')
    expect(lensTitle({ kind: 'language', key: null })).toBe('Books with no language')
    activateI18nLocale('de')
    expect(lensTitle({ kind: 'language', key: 'en' })).toContain('Englisch')
    expect(lensFilterParts({ kind: 'language', key: 'fr' }).value).toBe('Französisch')
  })

  it('writes years plainly and months through the date formatter', () => {
    expect(lensTitle({ kind: 'decade', decade: 1990 })).toBe('Published 1990 to 1999')
    expect(lensTitle({ kind: 'year', year: 2024 })).toBe('Published in 2024')
    expect(lensTitle({ kind: 'added', month: '2025-03' })).toBe('Added in March 2025')
    expect(lensTitle({ kind: 'added', year: 2025 })).toBe('Added in 2025')
    activateI18nLocale('fr')
    expect(lensFilterParts({ kind: 'added', month: '2025-03' }).value).toBe('mars 2025')
  })

  it('counts pages and hours with a singular form', () => {
    expect(lensTitle({ kind: 'pages', range: { low: 0, high: 2 } })).toBe('0 to 1 page')
    expect(lensTitle({ kind: 'pages', range: { low: 300, high: 350 } })).toBe('300 to 349 pages')
    expect(lensTitle({ kind: 'pages', range: { low: 1000, high: 1501 } })).toBe('1,000 to 1,500 pages')
    expect(lensTitle({ kind: 'pages', range: { low: 1, high: null } })).toBe('1 page or more')
    expect(lensTitle({ kind: 'pages', range: { low: 0, high: null } })).toBe('Books with a page count')
    expect(lensTitle({ kind: 'hours', range: { low: 0, high: 1 } })).toBe('Audiobooks of 0 to 1 hour')
    expect(lensTitle({ kind: 'hours', range: { low: 1, high: null } })).toBe('Audiobooks of 1 hour or more')
    expect(lensTitle({ kind: 'hours', range: { low: 30, high: null } })).toBe('Audiobooks of 30 hours or more')
    expect(lensTitle({ kind: 'hours', range: { low: 0, high: null } })).toBe('Audiobooks')
    expect(lensFilterParts({ kind: 'hours', range: { low: 3, high: 6 } }).value).toBe('3 to 6 hours')
  })

  it('names a narrator once the page knows the name', () => {
    expect(lensTitle({ kind: 'narrator', narratorId: 4 }, { narrator: 'Jim Dale' })).toBe('Narrated by Jim Dale')
    expect(lensTitle({ kind: 'narrator', narratorId: 4 })).toBe('One narrator’s books')
    expect(lensTitle({ kind: 'narrator', narratorId: null })).toBe('Audiobooks with no narrator')
    expect(lensTitle({ kind: 'publisher', name: 'Tor' })).toBe('Published by Tor')
    expect(lensTitle({ kind: 'read', group: 'not-started' })).toBe('Books you have not started')
  })

  it('reads the chip like a Smart Scope rule', () => {
    expect(lensFilterParts({ kind: 'missing', field: 'pages' })).toEqual({ field: 'Page Count', operator: 'is missing', value: null })
    expect(lensFilterParts({ kind: 'format', format: 'epub' })).toEqual({ field: 'Format', operator: 'is', value: 'EPUB' })
    expect(lensFilterParts({ kind: 'pages', range: { low: 300, high: 350 } })).toEqual({ field: 'Page Count', operator: 'is', value: '300 to 349' })
    expect(lensFilterParts({ kind: 'read', group: 'finished' })).toEqual({ field: 'Read Status', operator: 'is', value: 'Finished' })
    expect(lensFilterParts({ kind: 'publisher', name: null })).toEqual({ field: 'Publisher', operator: 'is missing', value: null })
  })
})
