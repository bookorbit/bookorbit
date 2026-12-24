import { formatDate, formatNumber, formatPercent } from '@/i18n/formatters'
import { i18n } from '@/i18n'
import { activeClockFormat, withClockFormat } from '@/i18n/clock-format'

const DAY_MS = 86_400_000

/** Noon UTC on a YYYY-MM-DD day, so calendar arithmetic never crosses a daylight-saving edge. */
export function parseDay(day: string): Date {
  return new Date(`${day}T12:00:00Z`)
}

export function toDayKey(date: Date): string {
  return date.toISOString().slice(0, 10)
}

export function addDays(day: string, count: number): string {
  return toDayKey(new Date(parseDay(day).getTime() + count * DAY_MS))
}

export function diffDays(from: string, to: string): number {
  return Math.round((parseDay(to).getTime() - parseDay(from).getTime()) / DAY_MS)
}

/** 0 = Sunday. */
export function weekdayOf(day: string): number {
  return parseDay(day).getUTCDay()
}

export function monthOf(day: string): number {
  return parseDay(day).getUTCMonth()
}

type DurationFormatter = { format(duration: Record<string, number>): string }
type DurationFormatConstructor = new (locale: string, options: { style: 'narrow' }) => DurationFormatter
const durationFormatters = new Map<string, DurationFormatter | null>()

function durationFormatter(): DurationFormatter | null {
  const locale = String(i18n.global.locale.value)
  if (!durationFormatters.has(locale)) {
    const ctor = (Intl as unknown as { DurationFormat?: DurationFormatConstructor }).DurationFormat
    durationFormatters.set(locale, ctor ? new ctor(locale, { style: 'narrow' }) : null)
  }
  return durationFormatters.get(locale) ?? null
}

function unit(value: number, name: 'hour' | 'minute' | 'second'): string {
  return formatNumber(value, { style: 'unit', unit: name, unitDisplay: 'narrow' })
}

/**
 * A length of time the way the cards show it: 45s, 19m, 1h 5m, 12h. Minutes drop from
 * `minutesBelowHours` hours up (ten unless a card asks for more).
 */
export function formatSpan(totalSeconds: number | null | undefined, { minutesBelowHours = 10 }: { minutesBelowHours?: number } = {}): string {
  const s = Math.max(0, Math.round(totalSeconds ?? 0))
  // Intl.DurationFormat prints nothing at all for a zero duration.
  if (s === 0) return unit(0, 'second')
  let hours = 0
  let minutes = 0
  let seconds = 0
  if (s < 60) seconds = s
  else {
    hours = Math.floor(s / 3600)
    minutes = Math.round((s % 3600) / 60)
    if (minutes === 60) {
      hours += 1
      minutes = 0
    }
    if (hours >= minutesBelowHours) minutes = 0
  }
  const parts: Record<string, number> = {}
  if (seconds || (!hours && !minutes)) parts.seconds = seconds
  if (hours) parts.hours = hours
  if (minutes) parts.minutes = minutes
  const formatter = durationFormatter()
  if (formatter) return formatter.format(parts)
  return [hours ? unit(hours, 'hour') : '', minutes ? unit(minutes, 'minute') : '', 'seconds' in parts ? unit(seconds, 'second') : '']
    .filter(Boolean)
    .join(' ')
}

/** Whole minutes, for a chart axis: 20m. */
export function formatMinutes(seconds: number): string {
  return unit(Math.round(seconds / 60), 'minute')
}

/** Whole hours: 1,234h. */
export function formatHours(seconds: number): string {
  return unit(Math.round(seconds / 3600), 'hour')
}

/** Whole hours, or "<1h" when under half an hour. */
export function formatHoursOrLess(seconds: number): string {
  return seconds < 1800 ? `<${unit(1, 'hour')}` : formatHours(seconds)
}

export function share(part: number, whole: number): number {
  return whole > 0 ? part / whole : 0
}

/** Rounded share of a whole: 33%. */
export function formatShare(part: number, whole: number): string {
  return formatPercent(Math.round(share(part, whole) * 100) / 100)
}

/** Share with a floor so a sliver reads "<1%" instead of "0%". */
export function formatShareFloor(part: number, whole: number): string {
  const value = share(part, whole)
  return value > 0 && value < 0.01 ? `<${formatPercent(0.01)}` : formatPercent(Math.round(value * 100) / 100)
}

export function formatCount(value: number): string {
  return formatNumber(value)
}

const UTC = { timeZone: 'UTC' } as const

export function formatLongDay(day: string): string {
  return formatDate(parseDay(day), { ...UTC, weekday: 'long', month: 'long', day: 'numeric' })
}

export function formatShortDay(day: string): string {
  return formatDate(parseDay(day), { ...UTC, month: 'short', day: 'numeric' })
}

export function monthName(month: number, style: 'long' | 'short' = 'long'): string {
  return formatDate(new Date(Date.UTC(2024, month, 15, 12)), { ...UTC, month: style })
}

export function weekdayName(dayOfWeek: number, style: 'long' | 'short' = 'long'): string {
  // 2024-01-07 was a Sunday.
  return formatDate(new Date(Date.UTC(2024, 0, 7 + dayOfWeek, 12)), { ...UTC, weekday: style })
}

/** An hour of the day: 2 PM, or 14:00 for a reader who chose the 24-hour clock, since a bare 14 reads as a count. */
export function formatHour(hour: number): string {
  const minutes: Intl.DateTimeFormatOptions = activeClockFormat() === '24h' ? { minute: '2-digit' } : {}
  return formatDate(new Date(Date.UTC(2024, 0, 1, hour)), { ...UTC, hour: 'numeric', ...minutes })
}

/** An hour for a crowded axis: 14 on a chosen 24-hour clock, otherwise 2p in English and the locale's own hour elsewhere. */
export function formatHourShort(hour: number): string {
  if (activeClockFormat() === '24h') return formatNumber(hour, { minimumIntegerDigits: 2 })
  const parts = new Intl.DateTimeFormat(String(i18n.global.locale.value), withClockFormat({ ...UTC, hour: 'numeric' })).formatToParts(
    new Date(Date.UTC(2024, 0, 1, hour)),
  )
  const period = parts.find((p) => p.type === 'dayPeriod')?.value
  const value = parts.find((p) => p.type === 'hour')?.value ?? String(hour)
  if (period && /^[ap]\.?m\.?$/i.test(period)) return value + period.charAt(0).toLowerCase()
  return parts.map((p) => p.value).join('')
}

/** A time of day in the reader's own zone: 2:05 PM. */
export function formatClock(iso: string, timeZone: string): string {
  return formatDate(new Date(iso), { timeZone, hour: 'numeric', minute: '2-digit' })
}

/** The local day of an instant, in the reader's zone. */
export function localDay(iso: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(iso))
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}`
}
