import type { LibraryStatsGrowthResponse } from '@bookorbit/types'

export type GrowthRange = '1y' | '5y' | 'all'
export type GrowthSplit = 'total' | 'format'

export interface GrowthBucket {
  /** `YYYY-MM`, or `YYYY` when the view counts by year. */
  key: string
  /** The month a bar stands for, which its lens names; null for a year. */
  month: string | null
  /**
   * The year a bar stands for, which its lens names; null for a month, and for a year bar that holds
   * only part of its year's books (the server folded the rest into `before`), which has no lens.
   */
  year: number | null
  /** Books added, one count per group (one group for the total; the named formats then Other by format). */
  counts: number[]
  added: number
}

export interface GrowthView {
  buckets: GrowthBucket[]
  byYear: boolean
  /** Books added before the first bucket, per group: where the running totals start. */
  before: number[]
  groups: number
}

const RANGE_MONTHS: Record<Exclude<GrowthRange, 'all'>, number> = { '1y': 12, '5y': 60 }
/** Past this many months a range counts by year, so the bars stay wide enough to read and click. */
const MONTHS_BEFORE_YEARS = 24

function monthNumber(month: string): number {
  return Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1
}

function monthKey(value: number): string {
  return `${Math.floor(value / 12)}-${String((value % 12) + 1).padStart(2, '0')}`
}

/** The buckets the growth card draws for a range and a split. */
export function growthView(growth: LibraryStatsGrowthResponse, range: GrowthRange, split: GrowthSplit): GrowthView {
  const groups = split === 'total' ? 1 : growth.formats.length + 1
  const countsOf = (entry: { added: number; byFormat: number[] }) =>
    split === 'total' ? [entry.added] : Array.from({ length: groups }, (_, i) => entry.byFormat[i] ?? 0)
  const months = growth.months
  if (months.length === 0) return { buckets: [], byYear: false, before: countsOf(growth.before), groups }

  const last = monthNumber(months.at(-1)!.month)
  const first = monthNumber(months[0]!.month)
  // One year always shows its twelve months, so a young library still reads as a year.
  let start = range === 'all' ? first : range === '1y' ? last - RANGE_MONTHS['1y'] + 1 : Math.max(first, last - RANGE_MONTHS['5y'] + 1)
  const byYear = range !== '1y' && last - start + 1 > MONTHS_BEFORE_YEARS
  // A year bar starts in January, so it holds its whole year and opens the same books its lens lists.
  if (byYear) start = Math.max(first, start - (start % 12))
  const before = countsOf(growth.before)
  const byMonth = new Map<number, number[]>()
  for (const entry of months) {
    const at = monthNumber(entry.month)
    const counts = countsOf(entry)
    if (at < start) counts.forEach((count, i) => (before[i]! += count))
    else byMonth.set(at, counts)
  }

  const slots: GrowthBucket[] = []
  for (let at = start; at <= last; at++) {
    const counts = byMonth.get(at) ?? Array.from({ length: groups }, () => 0)
    slots.push({ key: monthKey(at), month: monthKey(at), year: null, counts, added: counts.reduce((sum, count) => sum + count, 0) })
  }

  if (!byYear) return { buckets: slots, byYear, before, groups }

  const years: GrowthBucket[] = []
  for (const [index, slot] of slots.entries()) {
    const key = slot.key.slice(0, 4)
    let bucket = years.at(-1)
    if (!bucket || bucket.key !== key) {
      // Only the first bar can start after January: then it is whole if no book came before it.
      const whole = slot.key.endsWith('-01') || (index === 0 && start === first && growth.before.added === 0)
      bucket = { key, month: null, year: whole ? Number(key) : null, counts: Array.from({ length: groups }, () => 0), added: 0 }
      years.push(bucket)
    }
    slot.counts.forEach((count, i) => (bucket!.counts[i]! += count))
    bucket.added += slot.added
  }
  return { buckets: years, byYear, before, groups }
}

/** The running total after each bucket, starting from the books added before the first. */
export function runningTotals(view: GrowthView, group?: number): number[] {
  let total = group === undefined ? view.before.reduce((sum, count) => sum + count, 0) : (view.before[group] ?? 0)
  return view.buckets.map((bucket) => (total += group === undefined ? bucket.added : (bucket.counts[group] ?? 0)))
}

/** The month with the most books added, over the whole history. */
export function peakMonth(growth: LibraryStatsGrowthResponse): { month: string; added: number } | null {
  let best: { month: string; added: number } | null = null
  for (const entry of growth.months) if (entry.added > 0 && (!best || entry.added > best.added)) best = { month: entry.month, added: entry.added }
  return best
}
