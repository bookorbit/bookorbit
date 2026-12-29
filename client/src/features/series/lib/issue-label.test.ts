import { afterEach, describe, expect, it } from 'vitest'
import type { BookIssue } from '@bookorbit/types'
import { i18n, setI18nLocale } from '@/i18n'
import { issueDateText, issueNameText, issueNumberText, issueNumberValue, issueSpanText, issueTitleText } from './issue-label'

const t = i18n.global.t
const issue = (fields: Partial<BookIssue> = {}): BookIssue => ({
  date: null,
  precision: null,
  endDate: null,
  number: null,
  numberEnd: null,
  volume: null,
  label: null,
  special: false,
  ...fields,
})
const month = (date: string, endDate: string | null = null) => issue({ date: `${date}-01`, precision: 'month', endDate: endDate && `${endDate}-01` })
const day = (date: string, endDate: string | null = null) => issue({ date, precision: 'day', endDate })
const year = (value: number) => issue({ date: `${value}-01-01`, precision: 'year' })

describe('issue labels', () => {
  afterEach(() => setI18nLocale('en'))

  it('writes a date as exactly as it is known', () => {
    expect(issueDateText(month('1930-12'))).toBe('December 1930')
    expect(issueDateText(month('1930-12'), { short: true })).toBe('Dec 1930')
    expect(issueDateText(day('1930-12-15'))).toBe('Dec 15, 1930')
    expect(issueDateText(year(1931))).toBe('1931')
    expect(issueDateText(issue())).toBeNull()
  })

  it('writes double issues as one range', () => {
    expect(issueDateText(month('1923-07', '1923-08'))).toBe('Jul-Aug 1923')
    expect(issueDateText(month('1923-12', '1924-01'))).toBe('Dec 1923-Jan 1924')
    expect(issueDateText(day('2025-11-08', '2025-11-14'))).toBe('Nov 8-14, 2025')
  })

  it('leaves the year out inside its year', () => {
    expect(issueDateText(month('1930-12'), { inYear: true })).toBe('December')
    expect(issueDateText(day('1930-12-15'), { inYear: true })).toBe('Dec 15')
    expect(issueDateText(month('1923-12', '1924-01'), { inYear: true })).toBe('Dec-Jan')
  })

  it('names an issue by its cover before its date, number or file', () => {
    const fall = { ...month('1930-10'), label: 'Fall Quarterly' }
    expect(issueNameText(fall)).toBe('Fall Quarterly 1930')
    expect(issueNameText(fall, { inYear: true })).toBe('Fall Quarterly')
    expect(issueNameText({ ...fall, label: 'Best of 1930' })).toBe('Best of 1930')
    expect(issueTitleText(t, issue({ number: '57' }), 'scan.pdf')).toBe('No. 57')
    expect(issueTitleText(t, issue(), 'scan.pdf')).toBe('scan.pdf')
  })

  it('writes numbers, double numbers and volumes', () => {
    expect(issueNumberText(t, issue({ number: '7', numberEnd: '8' }))).toBe('No. 7-8')
    expect(issueNumberText(t, issue({ number: '6', volume: '4' }))).toBe('Vol. 4 No. 6')
    expect(issueNumberText(t, issue())).toBeNull()
    expect(issueNumberValue(issue({ number: '7', numberEnd: '8' }))).toBe('7-8')
    expect(issueNumberValue(issue({ number: '57' }))).toBe('57')
    expect(issueNumberValue(issue())).toBe('')
  })

  it('writes a run of dates with what they share said once', () => {
    expect(issueSpanText(t, month('1929-01'), month('1929-04'))).toBe('January to April 1929')
    expect(issueSpanText(t, month('1929-11'), month('1930-02'))).toBe('November 1929 to February 1930')
    expect(issueSpanText(t, day('1927-09-17'), day('1927-09-24'))).toBe('Sep 17 to 24, 1927')
    expect(issueSpanText(t, year(1929), year(1932))).toBe('1929 to 1932')
    expect(issueSpanText(t, month('1923-07', '1923-08'), month('1923-11', '1923-12'))).toBe('July to December 1923')
    expect(issueSpanText(t, month('1929-01'), month('1929-01'))).toBe('January 1929')
  })

  it('follows the order and the signs of the language', async () => {
    await setI18nLocale('de')
    expect(issueDateText(day('1930-12-15'))).toBe('15. Dez. 1930')
    await setI18nLocale('ja')
    expect(issueDateText(month('1930-12'))).toBe('1930年12月')
    expect(issueSpanText(t, month('1929-01'), month('1929-04'))).not.toContain('to')
  })
})
