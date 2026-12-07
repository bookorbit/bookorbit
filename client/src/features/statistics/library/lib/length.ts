import type { LibraryStatsLengthCurve } from '@bookorbit/types'

/** One bin of a length curve in the unit the card shows (pages, or hours). `high` is exclusive; null on the open last bin. */
export interface LengthBin {
  low: number
  high: number | null
  books: number
}

/** The curve's bins, their edges divided by `scale` (3600 turns the listening curve's seconds into hours). */
export function lengthBins(curve: LibraryStatsLengthCurve, scale = 1): LengthBin[] {
  const last = curve.bins.length - 1
  return curve.bins.map((bin, index) => ({
    low: Math.round(bin.start / scale),
    high: index === last ? null : Math.round((bin.start + curve.step) / scale),
    books: bin.books,
  }))
}

/** The bin holding a value on the curve's axis, or null left of the first bin. */
export function binAtValue(bins: readonly LengthBin[], value: number): number | null {
  if (!Number.isFinite(value) || bins.length === 0 || value < bins[0]!.low) return null
  const index = bins.findIndex((bin) => bin.high === null || value < bin.high)
  return index === -1 ? bins.length - 1 : index
}
