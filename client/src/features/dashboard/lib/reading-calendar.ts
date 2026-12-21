const DAY_MS = 86_400_000
/** A month's name needs the width of this many weeks. */
const MONTH_LABEL_WEEKS = 2

export type ReadingLevel = 0 | 1 | 2 | 3 | 4

export interface CalendarDay {
  /** Local midnight written as UTC, so it formats with `timeZone: 'UTC'`. */
  date: Date
  minutes: number
  level: ReadingLevel
  isToday: boolean
}

export interface ReadingCalendar {
  /** Monday first, one column of seven after another; the last column ends today. */
  days: CalendarDay[]
  /** One entry per week: its month where a label fits. */
  months: Array<Date | null>
}

export function readingLevel(minutes: number): ReadingLevel {
  if (minutes <= 0) return 0
  if (minutes < 10) return 1
  if (minutes < 30) return 2
  if (minutes < 90) return 3
  return 4
}

/** Lays `dailyMinutes`, which run from `startDate` to today, over the last `weeks` calendar weeks. */
export function readingCalendar(startDate: string, dailyMinutes: readonly number[], weeks: number): ReadingCalendar {
  const start = Date.parse(`${startDate}T00:00:00Z`)
  const today = start + (dailyMinutes.length - 1) * DAY_MS
  const weekday = (new Date(today).getUTCDay() + 6) % 7
  const first = today - (weekday + (weeks - 1) * 7) * DAY_MS

  const days: CalendarDay[] = []
  for (let time = first; time <= today; time += DAY_MS) {
    const minutes = dailyMinutes[(time - start) / DAY_MS] ?? 0
    days.push({ date: new Date(time), minutes, level: readingLevel(minutes), isToday: time === today })
  }

  const months: Array<Date | null> = Array.from({ length: weeks }, () => null)
  let room = 0
  for (let week = weeks - 1; week >= 0; week -= 1) {
    room += 1
    const monday = new Date(first + week * 7 * DAY_MS)
    const before = new Date(first + (week - 1) * 7 * DAY_MS)
    const starts = week === 0 || before.getUTCMonth() !== monday.getUTCMonth()
    if (!starts) continue
    if (room >= MONTH_LABEL_WEEKS) months[week] = monday
    room = 0
  }
  return { days, months }
}
