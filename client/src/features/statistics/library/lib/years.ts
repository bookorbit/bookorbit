import type { LibraryStatsYearCount } from '@bookorbit/types'

/**
 * Every year from the oldest with a book to the later of this year and the newest, empty years
 * included, so the stripes keep one place per year.
 */
export function yearRange(years: readonly LibraryStatsYearCount[], currentYear: number): { years: number[]; counts: number[] } {
  if (years.length === 0) return { years: [], counts: [] }
  const byYear = new Map(years.map((entry) => [entry.year, entry.books]))
  const first = years[0]!.year
  const last = Math.max(years.at(-1)!.year, currentYear)
  const range: number[] = []
  for (let year = first; year <= last; year++) range.push(year)
  return { years: range, counts: range.map((year) => byYear.get(year) ?? 0) }
}

const LABEL_STEPS = [10, 20, 25, 50, 100, 200, 250, 500]

/** The round step between labelled years that keeps an axis of `span` years to about `labels` labels. */
export function yearLabelStep(span: number, labels: number): number {
  return LABEL_STEPS.find((step) => span / step <= labels) ?? LABEL_STEPS.at(-1)!
}
