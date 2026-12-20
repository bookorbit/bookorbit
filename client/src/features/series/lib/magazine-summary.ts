import type { BookIssue, SeriesSummary } from '@bookorbit/types'
import { formatDate, formatDateRange } from '@/i18n/formatters'
import { issueDateText, issueNameText, issueNumberText, type IssueLabelOptions } from './issue-label'
import { seriesUnitProgress } from './series-summary'

type Translate = (key: string, values?: Record<string, unknown>) => string

/** Longest name a column or a chip on a cover takes before the issue's date speaks for it instead. */
const SHORT_NAME_LIMIT = 24

/** "1926-1930", or "1930" when every dated issue is of one year; null when none has a date. */
export function issueYearsText(firstYear: number | null | undefined, lastYear: number | null | undefined): string | null {
  if (firstYear == null || lastYear == null) return null
  const options = { year: 'numeric', timeZone: 'UTC' } as const
  const first = Date.UTC(firstYear, 0, 1)
  return firstYear === lastYear ? formatDate(first, options) : formatDateRange(first, Date.UTC(lastYear, 0, 1), options)
}

/** "61 issues · 1926-1930", without the years where no issue has a date. */
export function issueCountText(t: Translate, count: number, firstYear?: number | null, lastYear?: number | null): string {
  const years = issueYearsText(firstYear, lastYear)
  return years ? t('magazines.issuesInYears', { issues: count, years }) : t('magazines.issueCount', { count })
}

/** "December 1930", else "No. 57"; null for an issue with neither a name, a date nor a number. */
export function issueOrNumberText(t: Translate, issue: BookIssue | null | undefined, options: IssueLabelOptions = {}): string | null {
  return issue ? (issueNameText(issue, options) ?? issueNumberText(t, issue)) : null
}

/**
 * The newest issue where one short line has to hold it. A cover name too long for that gives way to the
 * issue's date or number, and an issue with nothing shorter is not named.
 */
export function latestIssueText(t: Translate, issue: BookIssue | null | undefined, options: IssueLabelOptions = {}): string | null {
  if (!issue) return null
  const name = issueNameText(issue, options)
  if (name && name.length <= SHORT_NAME_LIMIT) return name
  return issueDateText(issue, options) ?? issueNumberText(t, issue)
}

/** {@link latestIssueText} for a chip on a cover, which breaks between words but never inside "8-14". */
export function issueChipText(t: Translate, issue: BookIssue): string | null {
  return latestIssueText(t, issue, { short: true })?.replace(/-(?=\p{Nd})/gu, '-\u2060') ?? null
}

/** "61 issues · latest December 1930", without the second half when nothing names the newest issue. */
export function issueCountLatestText(t: Translate, count: number, issue: BookIssue | null | undefined, options: IssueLabelOptions = {}): string {
  const latest = latestIssueText(t, issue, options)
  return latest ? t('magazines.list.latest', { count, issue: latest }) : t('magazines.issueCount', { count })
}

/** What a magazine's row or card says as one link: its name, how much is read and the newest issue. */
export function magazineLabel(t: Translate, series: SeriesSummary): string {
  const { readTotal: read, ownedTotal: total } = seriesUnitProgress(series)
  const issue = issueOrNumberText(t, series.latestIssue?.issue)
  return issue
    ? t('magazines.list.rowLabelLatest', { name: series.name, read, total, issue })
    : t('magazines.list.rowLabel', { name: series.name, read, total })
}
