import { describe, expect, it } from 'vitest'
import type { BookIssue, SeriesSummary } from '@bookorbit/types'
import { i18n } from '@/i18n'
import {
  issueChipText,
  issueCountLatestText,
  issueCountText,
  issueOrNumberText,
  issueYearsText,
  latestIssueText,
  magazineLabel,
} from './magazine-summary'

const t = i18n.global.t as (key: string, values?: Record<string, unknown>) => string

function issue(overrides: Partial<BookIssue> = {}): BookIssue {
  return { date: null, precision: null, endDate: null, number: null, numberEnd: null, volume: null, label: null, special: false, ...overrides }
}

const december = issue({ date: '1930-12-01', precision: 'month', number: '57' })
const longName = issue({ date: '1975-06-01', precision: 'month', label: "The Fiftieth Anniversary Collector's Issue" })

describe('issueYearsText', () => {
  it('names a span, or the one year every dated issue is of', () => {
    expect(issueYearsText(1926, 1930)).toBe('1926-1930')
    expect(issueYearsText(1930, 1930)).toBe('1930')
  })

  it('is null without dated issues, and when the server did not say', () => {
    expect(issueYearsText(null, null)).toBeNull()
    expect(issueYearsText(undefined, undefined)).toBeNull()
  })
})

describe('issueCountText', () => {
  it('counts issues and adds the years they span', () => {
    expect(issueCountText(t, 61, 1926, 1930)).toBe('61 issues · 1926-1930')
    expect(issueCountText(t, 1, 1931, 1931)).toBe('1 issue · 1931')
  })

  it('counts alone for a magazine with only undated issues', () => {
    expect(issueCountText(t, 12, null, null)).toBe('12 issues')
  })
})

describe('issueOrNumberText', () => {
  it('prefers the name, then the date, then the number', () => {
    expect(issueOrNumberText(t, issue({ date: '1930-10-01', precision: 'month', label: 'Fall Quarterly' }))).toBe('Fall Quarterly 1930')
    expect(issueOrNumberText(t, december)).toBe('December 1930')
    expect(issueOrNumberText(t, issue({ number: '57' }))).toBe('No. 57')
  })

  it('is null for an issue nothing tells apart', () => {
    expect(issueOrNumberText(t, issue())).toBeNull()
    expect(issueOrNumberText(t, null)).toBeNull()
  })
})

describe('latestIssueText', () => {
  it('lets a name too long for one line give way to the date', () => {
    expect(latestIssueText(t, longName)).toBe('June 1975')
    expect(latestIssueText(t, longName, { short: true })).toBe('Jun 1975')
  })

  it('lets a long name without a date give way to the number, or to nothing', () => {
    expect(latestIssueText(t, issue({ label: longName.label, number: '12' }))).toBe('No. 12')
    expect(latestIssueText(t, issue({ label: longName.label }))).toBeNull()
  })

  it('shows a year alone when only the year is known', () => {
    expect(latestIssueText(t, issue({ date: '1931-01-01', precision: 'year' }))).toBe('1931')
  })
})

describe('issueChipText', () => {
  it('is short and keeps a run of days on one line', () => {
    expect(issueChipText(t, december)).toBe('Dec 1930')
    expect(issueChipText(t, issue({ date: '2025-11-08', precision: 'day', endDate: '2025-11-14' }))).toBe('Nov 8-⁠14, 2025')
  })

  it('leaves the break between two months of a double issue', () => {
    expect(issueChipText(t, issue({ date: '1923-12-01', precision: 'month', endDate: '1924-01-01' }))).toBe('Dec 1923-Jan 1924')
  })

  it('is null rather than empty for an issue with neither date nor number', () => {
    expect(issueChipText(t, issue())).toBeNull()
  })
})

describe('issueCountLatestText', () => {
  it('adds the newest issue, and leaves it out when nothing names it', () => {
    expect(issueCountLatestText(t, 61, december)).toBe('61 issues · latest December 1930')
    expect(issueCountLatestText(t, 61, issue())).toBe('61 issues')
    expect(issueCountLatestText(t, 61, null)).toBe('61 issues')
  })
})

describe('magazineLabel', () => {
  const series = { kind: 'periodical', name: 'Amazing Stories', ownedVolumeCount: 61, readVolumeCount: 37 } as SeriesSummary

  it('says the name, the progress and the newest issue in words', () => {
    const label = magazineLabel(t, { ...series, latestIssue: { bookId: 1, issue: december, status: 'unread', progress: null } } as SeriesSummary)

    expect(label).toContain('Amazing Stories')
    expect(label).toContain('37')
    expect(label).toContain('61')
    expect(label).toContain('December 1930')
  })

  it('stops after the progress when nothing names the newest issue', () => {
    expect(magazineLabel(t, { ...series, latestIssue: null } as SeriesSummary)).not.toMatch(/latest|null|undefined/i)
  })
})
