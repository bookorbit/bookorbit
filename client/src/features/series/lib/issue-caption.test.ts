import { beforeEach, describe, expect, it } from 'vitest'
import type { BookIssue, SeriesIssueGroup } from '@bookorbit/types'
import { activateI18nLocale, i18n } from '@/i18n'
import { fileNameLines, yearSpanText } from './issue-caption'

const t = (key: string, values?: Record<string, unknown>) => i18n.global.t(key, values ?? {})
const issue = (overrides: Partial<BookIssue>): BookIssue => ({
  date: null,
  precision: null,
  endDate: null,
  number: null,
  numberEnd: null,
  volume: null,
  label: null,
  special: false,
  ...overrides,
})
const ends = (first: BookIssue | null, last: BookIssue | null) => ({ first, last }) as Pick<SeriesIssueGroup, 'first' | 'last'>

beforeEach(async () => {
  await activateI18nLocale('en')
})

describe('fileNameLines', () => {
  it('keeps a short name whole', () => {
    expect(fileNameLines('07-1928.pdf')).toEqual(['07-1928.pdf'])
  })

  it('splits a long name so that its end is always readable', () => {
    const lines = fileNameLines('Amazing_Stories_v03n04_Experimenter_1928-07_scan.pdf')
    expect(lines).toHaveLength(2)
    expect(lines[1]!.length).toBeLessThanOrEqual(19)
    expect(lines[1]).toMatch(/scan\.pdf$/)
    expect(lines.join('')).toBe('Amazing_Stories_v03n04_Experimenter_1928-07_scan.pdf')
  })

  it('splits a name without a single gap', () => {
    const name = `${'a'.repeat(60)}.pdf`
    expect(fileNameLines(name).join('')).toBe(name)
  })
})

describe('yearSpanText', () => {
  it('names the first and the last issue', () => {
    const text = yearSpanText(t, ends(issue({ date: '1928-01-01', precision: 'month' }), issue({ date: '1928-12-01', precision: 'month' })))
    expect(text).toBe('January to December')
  })

  it('names one date once', () => {
    const july = issue({ date: '1928-07-01', precision: 'month' })
    expect(yearSpanText(t, ends(july, july))).toBe('July')
  })

  it('says nothing when the issues only know their year', () => {
    const yearOnly = issue({ date: '1928-01-01', precision: 'year' })
    expect(yearSpanText(t, ends(yearOnly, yearOnly))).toBeNull()
    expect(yearSpanText(t, ends(null, null))).toBeNull()
  })
})
