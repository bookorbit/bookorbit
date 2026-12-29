import type { ReadingTimelineCalendar, ReadingTimelineCalendarDay, ReadingTimelineMonth, ReadingTimelineOrder } from '@bookorbit/types'
import { addDays, diffDays } from '@/features/statistics/shared/lib/format'

export type TimelineRow =
  | { kind: 'month'; key: string; month: ReadingTimelineMonth }
  | { kind: 'gap'; key: string; from: string; to: string; days: number }
  | { kind: 'day'; key: string; day: string; index: number; lines: number }

/** Every day with something to show, in the order asked for. */
export function orderedDays(calendar: ReadingTimelineCalendar, order: ReadingTimelineOrder): ReadingTimelineCalendarDay[] {
  return order === 'newest' ? [...calendar.days].reverse() : calendar.days
}

function gapRow(from: string, to: string, today: string): TimelineRow[] {
  const start = from === today ? addDays(from, 1) : from
  const end = to === today ? addDays(to, -1) : to
  return start > end ? [] : [{ kind: 'gap', key: `gap-${start}`, from: start, to: end, days: diffDays(start, end) + 1 }]
}

/**
 * The whole list: month headings, days, and one line per run of quiet days. A run across months
 * is one line, and a month with nothing in it gets no heading. Today only counts as quiet once
 * it is over.
 */
export function timelineRows(calendar: ReadingTimelineCalendar, order: ReadingTimelineOrder): TimelineRow[] {
  const newest = order === 'newest'
  const { today } = calendar
  const months = new Map(calendar.months.map((month) => [month.month, month]))
  const rows: TimelineRow[] = []
  let previous: string | null = newest ? today : null
  let current = ''

  orderedDays(calendar, order).forEach((entry, index) => {
    const gap =
      previous === null
        ? []
        : newest
          ? gapRow(addDays(entry.day, 1), addDays(previous, -1), today)
          : gapRow(addDays(previous, 1), addDays(entry.day, -1), today)
    const key = entry.day.slice(0, 7)
    const month = months.get(key)
    if (key !== current && month) {
      if (current) rows.push(...gap)
      rows.push({ kind: 'month', key: `month-${key}`, month })
      if (!current) rows.push(...gap)
      current = key
    } else rows.push(...gap)
    rows.push({ kind: 'day', key: entry.day, day: entry.day, index, lines: entry.lines })
    previous = entry.day
  })
  if (!newest && previous) rows.push(...gapRow(addDays(previous, 1), today, today))
  return rows
}

/** The row a jump to `target` lands on: the day itself, the quiet run it falls in, or the nearest day. A month lands on its heading. */
export function rowForDay(rows: TimelineRow[], target: string): number {
  if (target.length === 7) {
    const month = rows.findIndex((row) => row.kind === 'month' && row.month.month === target)
    return month === -1 ? rowForDay(rows, `${target}-01`) : month
  }
  const exact = rows.findIndex((row) => (row.kind === 'day' ? row.day === target : row.kind === 'gap' && row.from <= target && target <= row.to))
  if (exact !== -1) return exact
  let best = -1
  let distance = Number.POSITIVE_INFINITY
  rows.forEach((row, index) => {
    if (row.kind !== 'day') return
    const away = Math.abs(diffDays(target, row.day))
    if (away < distance) {
      distance = away
      best = index
    }
  })
  return best
}

/** Shading of a day: nothing, then under 20 minutes, 45 minutes, an hour and a half, and more. */
export function shadeLevel(seconds: number): 0 | 1 | 2 | 3 | 4 {
  if (seconds < 60) return 0
  if (seconds < 1200) return 1
  if (seconds < 2700) return 2
  return seconds < 5400 ? 3 : 4
}
