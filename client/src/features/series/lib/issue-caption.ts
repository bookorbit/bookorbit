import type { BookIssue, SeriesIssueGroup } from '@bookorbit/types'
import { issueDateText } from './issue-label'

type Translate = (key: string, values?: Record<string, unknown>) => string

/** Longest file name two lines under a cover take as it is. */
const FILE_NAME_LIMIT = 32
/** What one of those lines holds at the smallest cover size. */
const FILE_NAME_LINE = 19

/**
 * A file name for two lines under a cover. Names of one magazine start alike and differ at the end,
 * so the second line always holds the end, and only the first can run out of room.
 */
export function fileNameLines(name: string): [string] | [string, string] {
  if (name.length <= FILE_NAME_LIMIT) return [name]
  const end = name.slice(-FILE_NAME_LINE)
  const boundary = end.slice(0, -4).search(/[\s_-]/)
  const split = name.length - FILE_NAME_LINE + (boundary < 0 ? 0 : boundary + (/\s/.test(end[boundary]!) ? 0 : 1))
  return [name.slice(0, split).trim(), name.slice(split).trim()]
}

const hasDay = (issue: BookIssue | null): issue is BookIssue => issue !== null && issue.date !== null && issue.precision !== 'year'

/** "January to December", "July" for a year with one date, or null when its issues name no month. */
export function yearSpanText(t: Translate, { first, last }: Pick<SeriesIssueGroup, 'first' | 'last'>): string | null {
  const from = hasDay(first) ? issueDateText(first, { inYear: true }) : null
  const to = hasDay(last) ? issueDateText(last, { inYear: true }) : null
  if (!from || !to) return from ?? to
  return from === to ? from : t('magazines.detail.span', { first: from, last: to })
}
