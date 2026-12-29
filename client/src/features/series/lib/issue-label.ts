import type { BookIssue } from '@bookorbit/types'
import { formatDate, formatDateRange } from '@/i18n/formatters'

type Translate = (key: string, values?: Record<string, unknown>) => string

type IssueDateParts = Pick<BookIssue, 'date' | 'precision' | 'endDate'>

export type IssueLabelOptions = {
  /** Inside its year an issue leaves the year out, as "#17" stands alone inside a volume. */
  inYear?: boolean
  /** "Dec 1930" rather than "December 1930", for chips and captions. */
  short?: boolean
}

/** Issue dates are calendar days. Read in UTC, no time zone can move one into the day before. */
function calendarDay(value: string): Date {
  return new Date(`${value}T00:00:00Z`)
}

/** "December 1930", "Mar 12, 1927", "Jul-Aug 1923" or "1931"; null for an issue without a date. */
export function issueDateText(issue: IssueDateParts, { inYear = false, short = false }: IssueLabelOptions = {}): string | null {
  if (!issue.date) return null
  const start = calendarDay(issue.date)
  if (issue.precision === 'year') return formatDate(start, { year: 'numeric', timeZone: 'UTC' })

  const day = issue.precision === 'day' ? ({ day: 'numeric' } as const) : {}
  const end = issue.endDate && issue.endDate !== issue.date ? calendarDay(issue.endDate) : null
  const month = short || end || issue.precision === 'day' ? 'short' : 'long'
  const options: Intl.DateTimeFormatOptions = { month, ...day, timeZone: 'UTC' }
  if (end && inYear && start.getUTCFullYear() !== end.getUTCFullYear()) {
    // A range formatter puts the years back when they differ.
    return `${formatDate(start, options)}-${formatDate(end, options)}`
  }
  if (!inYear) options.year = 'numeric'
  return end ? formatDateRange(start, end, options) : formatDate(start, options)
}

/**
 * What an issue is called: the name on its cover when it has one of its own, else its date. The name
 * is text from the file or a person and stays as written, with the year added where nothing around
 * it says the year. Null for an issue with neither, which callers show by number or file name.
 */
export function issueNameText(issue: BookIssue, options: IssueLabelOptions = {}): string | null {
  const label = issue.label?.trim()
  if (!label) return issueDateText(issue, options)
  const year = issue.date?.slice(0, 4)
  return options.inYear || !year || label.includes(year) ? label : `${label} ${year}`
}

/** "January to April 1929" or "Sep 17 to 24, 1927": the first and last of a run of dates, written once where they agree. */
export function issueSpanText(t: Translate, first: IssueDateParts, last: IssueDateParts): string {
  if (!first.date || !last.date || first.date === last.date) return issueDateText(first) ?? ''
  const { precision } = first
  const month = precision === 'year' ? {} : ({ month: precision === 'day' ? 'short' : 'long' } as const)
  const day = precision === 'day' ? ({ day: 'numeric' } as const) : {}
  const span = formatDateRange(calendarDay(first.date), calendarDay(last.endDate ?? last.date), {
    year: 'numeric',
    ...month,
    ...day,
    timeZone: 'UTC',
  })
  // Languages that join the two ends with a sign or word of their own keep it.
  return span.split('-').length === 2 ? span.replace('-', ` ${t('magazines.dates.fill.to')} `) : span
}

/** "57" or "7-8", as a number is typed and shown without the word before it. */
export function issueNumberValue({ number, numberEnd }: Pick<BookIssue, 'number' | 'numberEnd'>): string {
  return numberEnd === null ? (number ?? '') : `${number}-${numberEnd}`
}

/** "No. 57", "No. 7-8", or "Vol. 4 No. 6"; null for an issue without a number. */
export function issueNumberText(t: Translate, issue: Pick<BookIssue, 'number' | 'numberEnd' | 'volume'>): string | null {
  if (issue.number == null) return null
  const number = issue.numberEnd ? `${issue.number}-${issue.numberEnd}` : String(issue.number)
  return issue.volume != null ? t('magazines.issue.volumeNumber', { volume: String(issue.volume), number }) : t('magazines.issue.number', { number })
}

/** One line for an issue anywhere: its name, else its number, else `fallback`. */
export function issueTitleText(t: Translate, issue: BookIssue, fallback: string, options: IssueLabelOptions = {}): string {
  return issueNameText(issue, options) ?? issueNumberText(t, issue) ?? fallback
}
