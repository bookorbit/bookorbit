import type { Ref } from 'vue'
import type { Locale } from '@bookorbit/types'
import { i18n } from '@/i18n'
import { withClockFormat } from './clock-format'

const numberFormatters = new Map<string, Intl.NumberFormat>()
const dateTimeFormatters = new Map<string, Intl.DateTimeFormat>()
const relativeTimeFormatters = new Map<string, Intl.RelativeTimeFormat>()
const languageNameFormatters = new Map<Locale, Intl.DisplayNames>()
const listFormatters = new Map<string, Intl.ListFormat>()

function activeLocale(): Locale {
  return (i18n.global.locale as Ref<Locale>).value
}

function formatterKey(locale: Locale, options: object): string {
  return `${locale}:${JSON.stringify(options)}`
}

export function formatNumber(value: number, options: Intl.NumberFormatOptions = {}): string {
  const locale = activeLocale()
  const key = formatterKey(locale, options)
  let formatter = numberFormatters.get(key)
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, options)
    numberFormatters.set(key, formatter)
  }
  return formatter.format(value)
}

/**
 * Percentages of a whole. Takes the fraction (0.128), not the percentage (12.8), so the locale
 * decides where the sign goes and whether it gets a space.
 */
export function formatPercent(fraction: number, fractionDigits = 0): string {
  return formatNumber(fraction, {
    style: 'percent',
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  })
}

/**
 * Short form for counts in tight spots such as sidebar badges: 1000 becomes 1K, 1234 becomes 1.2K.
 * Locales without a short thousands form (German) keep the grouped number, which is the correct
 * rendering for them.
 */
export function formatCompactNumber(value: number): string {
  return formatNumber(value, { notation: 'compact' })
}

/** Joins values into a locale-aware list: "Audiobooks, Comics, Novels" in English. */
function listFormatter(options: Intl.ListFormatOptions, locale: Locale = activeLocale()): Intl.ListFormat {
  const key = formatterKey(locale, options)
  let formatter = listFormatters.get(key)
  if (!formatter) {
    formatter = new Intl.ListFormat(locale, options)
    listFormatters.set(key, formatter)
  }
  return formatter
}

export function formatList(values: string[]): string {
  return listFormatter({ style: 'short', type: 'unit' }).format(values)
}

/** A sentence-style list: "A, B and C" in English. Pass a locale for a text in another language than the page. */
export function formatConjunctionList(values: string[], locale?: Locale): string {
  return listFormatter({ style: 'long', type: 'conjunction' }, locale).format(values)
}

export interface ListPart {
  type: 'element' | 'literal'
  value: string
}

/**
 * A sentence-style list ("A, B and C") split into its items and the locale's joining words,
 * so a template can render each item as a control without hardcoding English separators.
 */
export function formatListParts(values: string[]): ListPart[] {
  return listFormatter({ style: 'long', type: 'conjunction' }).formatToParts(values)
}

function dateTimeFormatter(requested: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const locale = activeLocale()
  const options = withClockFormat(requested)
  const key = formatterKey(locale, options)
  let formatter = dateTimeFormatters.get(key)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options)
    dateTimeFormatters.set(key, formatter)
  }
  return formatter
}

export function formatDate(value: Date | number, options: Intl.DateTimeFormatOptions = {}): string {
  return dateTimeFormatter(options).format(value)
}

/** "Jul-Aug 1923" or "Nov 8-14, 2025": the locale's own range, with a plain hyphen for its dash. */
export function formatDateRange(start: Date | number, end: Date | number, options: Intl.DateTimeFormatOptions = {}): string {
  return dateTimeFormatter(options)
    .formatRange(start, end)
    .replace(/\s*[\u2010-\u2015]\s*/g, '-')
}

function sameLocalDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

const WEEK_AHEAD_MS = 6 * 24 * 60 * 60_000

/**
 * A moment later on, as short as it can be without leaving the reader to guess the day: the time
 * alone today, the weekday within the week, and the date beyond it.
 */
export function formatUpcomingTime(value: Date, now: Date = new Date()): string {
  const time: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' }
  if (sameLocalDay(value, now)) return formatDate(value, time)
  if (value.getTime() - now.getTime() < WEEK_AHEAD_MS) return formatDate(value, { weekday: 'short', ...time })
  const year: Intl.DateTimeFormatOptions = value.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }
  return formatDate(value, { month: 'short', day: 'numeric', ...year, ...time })
}

export function formatDateTime(value: Date | number): string {
  return formatDate(value, {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  })
}

export function formatRelativeTime(
  value: number,
  unit: Intl.RelativeTimeFormatUnit,
  options: Intl.RelativeTimeFormatOptions = { numeric: 'auto' },
): string {
  const locale = activeLocale()
  const key = formatterKey(locale, options)
  let formatter = relativeTimeFormatters.get(key)
  if (!formatter) {
    formatter = new Intl.RelativeTimeFormat(locale, options)
    relativeTimeFormatters.set(key, formatter)
  }
  return formatter.format(value, unit)
}

const MINUTE_MS = 60_000
const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000
const MONTH_MS = 2_592_000_000
const YEAR_MS = 31_536_000_000

/**
 * Picks the unit a timestamp reads best in relative to now. Pass `now` to drive it from a
 * reactive clock, and `smallestUnit: 'minute'` where second-by-second precision is noise.
 */
export function formatRelativeTimeFromNow(value: Date | number | string, options: { now?: number; smallestUnit?: 'second' | 'minute' } = {}): string {
  const target = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : new Date(value).getTime()
  const difference = target - (options.now ?? Date.now())
  const absolute = Math.abs(difference)
  if (absolute < MINUTE_MS && options.smallestUnit !== 'minute') return formatRelativeTime(Math.round(difference / 1000), 'second')
  if (absolute < HOUR_MS) return formatRelativeTime(Math.round(difference / MINUTE_MS), 'minute')
  if (absolute < DAY_MS) return formatRelativeTime(Math.round(difference / HOUR_MS), 'hour')
  if (absolute < MONTH_MS) return formatRelativeTime(Math.round(difference / DAY_MS), 'day')
  if (absolute < YEAR_MS) return formatRelativeTime(Math.round(difference / MONTH_MS), 'month')
  return formatRelativeTime(Math.round(difference / YEAR_MS), 'year')
}

export function formatLanguageName(value: string): string {
  const locale = activeLocale()
  let formatter = languageNameFormatters.get(locale)
  if (!formatter) {
    formatter = new Intl.DisplayNames([locale], { type: 'language', fallback: 'none' })
    languageNameFormatters.set(locale, formatter)
  }
  try {
    return formatter.of(value) ?? value
  } catch {
    return value
  }
}

/** Largest unit whose threshold the elapsed time clears, so "2 minutes ago" beats "120 seconds ago". */
const RELATIVE_UNITS: Array<{ unit: Intl.RelativeTimeFormatUnit; ms: number }> = [
  { unit: 'year', ms: 31_536_000_000 },
  { unit: 'month', ms: 2_592_000_000 },
  { unit: 'week', ms: 604_800_000 },
  { unit: 'day', ms: 86_400_000 },
  { unit: 'hour', ms: 3_600_000 },
  { unit: 'minute', ms: 60_000 },
]

/**
 * "4 minutes ago" rather than a timestamp, for values whose recency is the point: when an indexer
 * was last reached, when a request was asked for. Anything under a minute reads as "now", because
 * a connection tested 12 seconds ago and one tested 41 seconds ago are the same fact.
 */
export function formatRelativeFromNow(value: Date | number, now: Date | number = Date.now()): string {
  const elapsed = new Date(value).getTime() - new Date(now).getTime()
  const magnitude = Math.abs(elapsed)

  for (const { unit, ms } of RELATIVE_UNITS) {
    if (magnitude >= ms) return formatRelativeTime(Math.round(elapsed / ms), unit)
  }
  return formatRelativeTime(0, 'second')
}
