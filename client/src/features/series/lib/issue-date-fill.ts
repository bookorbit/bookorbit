import type { IssueDate } from '@bookorbit/types'

/** How far apart the issues of a magazine come out, in days or in months. */
const STEPS = {
  day: { days: 1 },
  week: { days: 7 },
  twoWeeks: { days: 14 },
  month: { months: 1 },
  twoMonths: { months: 2 },
  quarter: { months: 3 },
  year: { months: 12 },
} as const satisfies Record<string, { days: number } | { months: number }>

export type IssueInterval = keyof typeof STEPS
export const ISSUE_INTERVALS = Object.keys(STEPS) as IssueInterval[]

const DAY_MS = 86_400_000
/** Last year the server stores. */
const MAX_YEAR = 2199

const time = (date: string) => Date.parse(`${date}T00:00:00Z`)
const key = (value: number) => new Date(value).toISOString().slice(0, 10)

/** Moves a day by whole months and keeps it in the month it lands in: a month after January 31 is February 28. */
function addMonths(date: string, months: number): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number]
  const lastDay = new Date(Date.UTC(year, month + months, 0)).getUTCDate()
  return key(Date.UTC(year, month - 1 + months, Math.min(day, lastDay)))
}

/** The start at the precision an interval can count in: weeks need a day, and months need at least a month. */
function startFor(start: IssueDate, interval: IssueInterval): IssueDate {
  if ('days' in STEPS[interval]) return start.precision === 'day' ? start : { date: start.date, precision: 'day', endDate: null }
  return start.precision === 'year' && interval !== 'year' ? { ...start, precision: 'month' } : start
}

/**
 * The date of the issue `index` places after the first. Counted from the first every time, so a short
 * month in between does not pull the later dates forward. Null past the last year that can be stored.
 */
export function issueDateAfter(start: IssueDate, interval: IssueInterval, index: number): IssueDate | null {
  const first = startFor(start, interval)
  const step = STEPS[interval]
  if (time(first.date) + index * ('days' in step ? step.days : step.months * 28) * DAY_MS > Date.UTC(MAX_YEAR + 1, 0, 1)) return null
  const move = (date: string) => ('days' in step ? key(time(date) + index * step.days * DAY_MS) : addMonths(date, index * step.months))
  const moved = { date: move(first.date), precision: first.precision, endDate: first.endDate && move(first.endDate) }
  return Number((moved.endDate ?? moved.date).slice(0, 4)) > MAX_YEAR ? null : moved
}

const GAPS_IN_DAYS: Partial<Record<number, IssueInterval>> = { 1: 'day', 7: 'week', 14: 'twoWeeks' }
const GAPS_IN_MONTHS: Partial<Record<number, IssueInterval>> = { 1: 'month', 2: 'twoMonths', 3: 'quarter', 12: 'year' }

/** How often the magazine seems to come out: the commonest step between dates it already has, else what their precision suggests. */
export function usualInterval(dates: readonly IssueDate[], near: IssueDate | null): IssueInterval {
  const precision = near?.precision ?? dates[0]?.precision ?? 'month'
  if (precision === 'year') return 'year'
  const sorted = dates.filter((date) => date.precision === precision).map(({ date }) => time(date))
  sorted.sort((a, b) => a - b)
  const counts = new Map<IssueInterval, number>()
  for (let index = 1; index < sorted.length; index++) {
    const days = Math.round((sorted[index]! - sorted[index - 1]!) / DAY_MS)
    const interval = precision === 'day' ? GAPS_IN_DAYS[days] : GAPS_IN_MONTHS[Math.round(days / 30.4)]
    if (interval) counts.set(interval, (counts.get(interval) ?? 0) + 1)
  }
  const [usual] = [...counts].sort((a, b) => b[1] - a[1])
  return usual?.[0] ?? (precision === 'day' ? 'week' : 'month')
}
