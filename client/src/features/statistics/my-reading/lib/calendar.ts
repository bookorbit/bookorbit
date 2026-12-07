import type { ReadingCalendarPart } from '@bookorbit/types'

/** Shade steps: under 15 minutes, 30, an hour, two hours, then more. */
export const CALENDAR_LEVELS = [15 * 60, 30 * 60, 60 * 60, 120 * 60]
export const CALENDAR_OPACITIES = [0.25, 0.45, 0.65, 0.82, 1]

export function calendarLevel(seconds: number): number {
  if (seconds <= 0) return -1
  const index = CALENDAR_LEVELS.findIndex((limit) => seconds < limit)
  return index === -1 ? CALENDAR_LEVELS.length : index
}

export type CalendarDimension = 'medium' | 'device' | 'format'
export const OTHER_CATEGORY = '__other'

const KEEP: Record<CalendarDimension, number> = { medium: 2, device: 8, format: 5 }

export interface CalendarBreakdown {
  dimension: CalendarDimension
  /** Kept categories by total time, then "other" when some were folded. */
  categories: string[]
  foldedCount: number
  totals: Map<string, number>
  byDay: Map<string, Map<string, number>>
  /** Days each category had the most time on. */
  ledDays: Map<string, number>
  /** Days each category had any time on. */
  activeDays: Map<string, number>
}

function categoryOf(part: ReadingCalendarPart, dimension: CalendarDimension): string {
  if (dimension === 'medium') return part.medium
  if (dimension === 'device') return part.device
  return part.format || 'unknown'
}

export function leadingCategory(values: Map<string, number>): string | null {
  let best: string | null = null
  let bestValue = -1
  for (const [key, value] of values) {
    if (value > bestValue) {
      best = key
      bestValue = value
    }
  }
  return best
}

/** How a day's time splits by medium, device or format, with the long tail folded into "other". */
export function buildBreakdown(parts: ReadingCalendarPart[], dimension: CalendarDimension): CalendarBreakdown {
  const raw = new Map<string, number>()
  for (const part of parts) raw.set(categoryOf(part, dimension), (raw.get(categoryOf(part, dimension)) ?? 0) + part.seconds)
  const ranked = [...raw.entries()].sort((a, b) => b[1] - a[1])
  const keep = KEEP[dimension]
  const kept = new Set(ranked.slice(0, keep).map(([key]) => key))
  const foldedCount = Math.max(0, ranked.length - keep)
  const fold = (key: string) => (kept.has(key) ? key : OTHER_CATEGORY)

  const totals = new Map<string, number>()
  const byDay = new Map<string, Map<string, number>>()
  for (const part of parts) {
    const key = fold(categoryOf(part, dimension))
    totals.set(key, (totals.get(key) ?? 0) + part.seconds)
    let day = byDay.get(part.day)
    if (!day) {
      day = new Map()
      byDay.set(part.day, day)
    }
    day.set(key, (day.get(key) ?? 0) + part.seconds)
  }

  const ledDays = new Map<string, number>()
  const activeDays = new Map<string, number>()
  for (const values of byDay.values()) {
    const top = leadingCategory(values)
    if (top !== null) ledDays.set(top, (ledDays.get(top) ?? 0) + 1)
    for (const [key, value] of values) if (value > 0) activeDays.set(key, (activeDays.get(key) ?? 0) + 1)
  }

  return {
    dimension,
    categories: [...ranked.slice(0, keep).map(([key]) => key), ...(foldedCount > 0 ? [OTHER_CATEGORY] : [])],
    foldedCount,
    totals,
    byDay,
    ledDays,
    activeDays,
  }
}

/** Longest run of consecutive days in a sorted list of YYYY-MM-DD days. */
export function longestRun(days: string[], next: (day: string) => string): number {
  let best = 0
  let run = 0
  let previous: string | null = null
  for (const day of days) {
    run = previous !== null && next(previous) === day ? run + 1 : 1
    best = Math.max(best, run)
    previous = day
  }
  return best
}
