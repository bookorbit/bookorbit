import { formatDate } from '@/i18n/formatters'

const sameDay = (a: Date, b: Date): boolean => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()

/** Which words a day takes: its own for the last two, else the date, with the year once it is another one. */
export function describeDay(iso: string, now: Date = new Date()): { day: 'today' | 'yesterday' } | { day: null; date: string } {
  const value = new Date(iso)
  if (sameDay(value, now)) return { day: 'today' }
  if (sameDay(value, new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return { day: 'yesterday' }
  const year: Intl.DateTimeFormatOptions = value.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }
  return { day: null, date: formatDate(value, { day: 'numeric', month: 'short', ...year }) }
}
