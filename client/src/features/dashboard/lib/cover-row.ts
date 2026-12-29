export interface CoverRow {
  /** How many covers the row shows. */
  count: number
  width: number
  height: number
  gap: number
}

/** Height to width. */
export const COVER_RATIO = 1.5
/** A row that is not full keeps its covers together. */
const LOOSE_GAP = 10

/**
 * One row of whole covers in their own proportions, `width` pixels wide. Covers give up a little
 * height, down to `minHeight`, when that makes room for another one, and a full row ends flush.
 */
export function coverRow(available: number, width: number, { height, minHeight, gap }: { height: number; minHeight: number; gap: number }): CoverRow {
  const placesAt = (coverHeight: number) => Math.max(1, Math.floor((width + gap) / (coverHeight / COVER_RATIO + gap)))
  const places = placesAt(minHeight)
  const count = Math.min(available, places)
  if (count === 0) return { count, width: Math.floor(height / COVER_RATIO), height, gap }
  const fitted = (width - (count - 1) * gap) / count
  const coverWidth = Math.floor(Math.min(height / COVER_RATIO, fitted))
  const spare = count > 1 ? (width - count * coverWidth) / (count - 1) : 0
  return {
    count,
    width: coverWidth,
    height: coverWidth * COVER_RATIO,
    gap: available >= places ? Math.max(gap, spare) : Math.min(LOOSE_GAP, Math.max(gap, spare)),
  }
}

/** The stretch of `items` that fits in `count` places and holds the one at `focus`, with the one before it in view. */
export function windowAround<T>(items: readonly T[], focus: number, count: number): T[] {
  const start = Math.max(0, Math.min(focus - 1, items.length - count))
  return items.slice(start, start + count)
}
