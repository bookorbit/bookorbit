import { i18n } from '@/i18n'
import { withClockFormat } from '@/i18n/clock-format'
import { formatDate, formatPercent } from '@/i18n/formatters'
import { formatSpan, parseDay } from '@/features/statistics/shared/lib/format'

type Translate = (key: string, values?: Record<string, unknown>) => string

const clocks = new Map<string, Intl.DateTimeFormat>()

function clockFormatter(timeZone: string): Intl.DateTimeFormat {
  const locale = String(i18n.global.locale.value)
  const options = withClockFormat({ timeZone, hour: 'numeric', minute: '2-digit' })
  const key = `${locale}:${JSON.stringify(options)}`
  let formatter = clocks.get(key)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options)
    clocks.set(key, formatter)
  }
  return formatter
}

export interface ClockParts {
  time: string
  /** AM or PM in the locale's words; empty on a 24-hour clock. */
  period: string
  periodFirst: boolean
}

export function clockParts(iso: string, timeZone: string): ClockParts {
  const parts = clockFormatter(timeZone).formatToParts(new Date(iso))
  const at = parts.findIndex((part) => part.type === 'dayPeriod')
  if (at === -1) return { time: parts.map((part) => part.value).join(''), period: '', periodFirst: false }
  const time = parts
    .filter((part) => part.type !== 'dayPeriod')
    .map((part) => part.value)
    .join('')
    .trim()
  return { time, period: parts[at]!.value, periodFirst: at === 0 }
}

const HALF_DAY_MS = 12 * 60 * 60 * 1000

/** "7:42 to 8:30 AM", "11:50 AM to 12:20 PM", or one time when both ends fall in the same minute. */
export function clockSpan(startIso: string, endIso: string, timeZone: string, t: Translate): string {
  const formatter = clockFormatter(timeZone)
  const end = formatter.format(new Date(endIso))
  const start = formatter.format(new Date(startIso))
  if (start === end) return end
  const from = clockParts(startIso, timeZone)
  const to = clockParts(endIso, timeZone)
  const sameHalf = new Date(endIso).getTime() - new Date(startIso).getTime() < HALF_DAY_MS
  const shared = sameHalf && from.period !== '' && from.period === to.period && !from.periodFirst
  return t('readingTimeline.row.clockSpan', { start: shared ? from.time : start, end })
}

function percent(value: number): string {
  return formatPercent(Math.round(value) / 100)
}

/** A position, not a sum: where the reader was, from the start to the end. Empty when neither is known. */
export function progressText(from: number | null, to: number | null, t: Translate): string {
  if (to === null) return ''
  if ((from === null || from < 1) && to < 1) return t('readingTimeline.progress.under', { percent: percent(1) })
  if (from === null) return t('readingTimeline.progress.upTo', { percent: percent(to) })
  if (Math.abs(to - from) < 1) return t('readingTimeline.progress.at', { percent: percent(to) })
  return t('readingTimeline.progress.span', { from: percent(from), to: percent(to) })
}

/** A length of time with its minutes, however long: 45h 49m. */
export function timeText(seconds: number): string {
  return formatSpan(seconds, { minutesBelowHours: Number.POSITIVE_INFINITY })
}

const UTC = { timeZone: 'UTC' } as const

export function dayDate(day: string, style: 'long' | 'short'): string {
  return formatDate(parseDay(day), { ...UTC, month: style, day: 'numeric' })
}

export function dayWithWeekday(day: string, style: 'long' | 'short'): string {
  return formatDate(parseDay(day), { ...UTC, weekday: 'long', month: style, day: 'numeric' })
}

export function monthTitle(month: string): string {
  return formatDate(parseDay(`${month}-15`), { ...UTC, month: 'long', year: 'numeric' })
}

/** "New York" for `America/New_York`: the city is what a reader recognises. */
export function zoneCity(timeZone: string): string {
  return timeZone.split('/').at(-1)!.replaceAll('_', ' ')
}
