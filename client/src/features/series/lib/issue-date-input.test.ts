import { describe, expect, it } from 'vitest'
import { type IssueDate, type Locale, SUPPORTED_LOCALES } from '@bookorbit/types'
import { setI18nLocale } from '@/i18n'
import { issueDateText } from './issue-label'
import { readTypedIssueDate, sameIssueDate } from './issue-date-input'

const date = (value: string, precision: IssueDate['precision'], endDate: string | null = null): IssueDate => ({ date: value, precision, endDate })
const pad = (value: number) => String(value).padStart(2, '0')

const SAMPLES: IssueDate[] = [
  ...Array.from({ length: 12 }, (_, index) => index + 1).flatMap((month) => [
    date(`1928-${pad(month)}-01`, 'month'),
    date(`1928-${pad(month)}-03`, 'day'),
    date(`1928-${pad(month)}-15`, 'day'),
    date(`1928-${pad(month)}-08`, 'day', `1928-${pad(month)}-14`),
    ...(month < 12 ? [date(`1928-${pad(month)}-01`, 'month', `1928-${pad(month + 1)}-01`)] : []),
  ]),
  date('1923-12-01', 'month', '1924-01-01'),
  date('2025-11-28', 'day', '2025-12-04'),
  date('2025-12-29', 'day', '2026-01-04'),
  date('1931-01-01', 'year'),
]

describe('readTypedIssueDate', () => {
  it.each([
    ['December 1930', date('1930-12-01', 'month')],
    ['  dec 1930 ', date('1930-12-01', 'month')],
    ['12/1930', date('1930-12-01', 'month')],
    ['1930-12-04', date('1930-12-04', 'day')],
    ['Dec 4, 1930', date('1930-12-04', 'day')],
    ['4 December 1930', date('1930-12-04', 'day')],
    ['Jul-Aug 1923', date('1923-07-01', 'month', '1923-08-01')],
    ['Dec 1923-Jan 1924', date('1923-12-01', 'month', '1924-01-01')],
    ['1931', date('1931-01-01', 'year')],
    ['25/12/1930', date('1930-12-25', 'day')],
  ])('reads %s', (typed, expected) => {
    expect(readTypedIssueDate(typed, 'en')).toEqual({ date: expected })
  })

  it.each(['', 'soon', 'Smarch 1930', '31 February 1930', '13/13/1930', 'Issue 12', 'Dec 1930 or so'])('does not guess at "%s"', (typed) => {
    expect(readTypedIssueDate(typed, 'en')).toEqual({ date: null, between: null })
  })

  it('names both dates an English reader may have meant, and follows the order other languages have', () => {
    const march = date('1928-03-04', 'day')
    const april = date('1928-04-03', 'day')
    expect(readTypedIssueDate('03/04/1928', 'en')).toEqual({ date: null, between: [march, april] })
    expect(readTypedIssueDate('03.04.1928', 'de')).toEqual({ date: april })
    expect(readTypedIssueDate('3. 4. 1928', 'cs')).toEqual({ date: april })
    expect(readTypedIssueDate('04/04/1928', 'en')).toEqual({ date: date('1928-04-04', 'day') })
  })

  it.each([
    ['tr', 'Şubat 1928', date('1928-02-01', 'month')],
    ['tr', 'ARALIK 1928', date('1928-12-01', 'month')],
    ['uk', '15 січня 1928', date('1928-01-15', 'day')],
    ['el', 'Μάρτιος 1928', date('1928-03-01', 'month')],
    ['el', '15 μαρτιου 1928', date('1928-03-15', 'day')],
    ['hu', '1928. február 15.', date('1928-02-15', 'day')],
    ['ja', '1928年7月', date('1928-07-01', 'month')],
    ['ja', '１９２８年７月８日', date('1928-07-08', 'day')],
    ['ko', '1928년 7월 8일', date('1928-07-08', 'day')],
  ] as [Locale, string, IssueDate][])('reads %s "%s"', (locale, typed, expected) => {
    expect(readTypedIssueDate(typed, locale)).toEqual({ date: expected })
  })

  it.each(SUPPORTED_LOCALES.map((locale) => [locale]))('reads back every date the fields show in %s', async (locale) => {
    await setI18nLocale(locale)
    const unread = SAMPLES.filter((sample) => !sameIssueDate(readTypedIssueDate(issueDateText(sample)!, locale).date, sample))
    expect(unread.map((sample) => issueDateText(sample))).toEqual([])
    await setI18nLocale('en')
  })
})
