import { COVER_RATIO } from './cover-row'

export interface CoverWall {
  columns: number
  width: number
  height: number
  gap: number
  /** How many covers have room. */
  places: number
}

export const WALL_HEIGHT = 156
export const WALL_ROW_GAP = 6
const MIN_GAP = 5
/** Covers that do not fill a row keep together. */
const MAX_GAP = 12
const MAX_ROWS = 3
const ROOMY_ROWS = 2

function coverWidthFor(rows: number): number {
  return (WALL_HEIGHT - (rows - 1) * WALL_ROW_GAP) / rows / COVER_RATIO
}

function wallOf(columns: number, coverWidth: number, width: number, places: number, maxGap = MAX_GAP): CoverWall {
  const spare = columns > 1 ? (width - columns * coverWidth) / (columns - 1) : MIN_GAP
  return { columns, width: coverWidth, height: coverWidth * COVER_RATIO, gap: Math.min(maxGap, Math.max(MIN_GAP, spare)), places }
}

/** A wall filled from side to side. */
function fullWall(rows: number, width: number): CoverWall {
  const coverWidth = coverWidthFor(rows)
  const columns = Math.max(1, Math.floor((width + MIN_GAP) / (coverWidth + MIN_GAP)))
  return wallOf(columns, coverWidth, width, columns * rows, width)
}

/**
 * The largest covers that show all of `count` in a wall `width` pixels wide, or the smallest size
 * when no size shows them all. Without a count there is nothing to show all of, so two rows fill up.
 */
export function coverWall(count: number | null, width: number): CoverWall {
  if (count === null) return fullWall(ROOMY_ROWS, width)

  let best: CoverWall | null = null
  for (let rows = 1; rows <= MAX_ROWS; rows += 1) {
    const columns = Math.max(1, Math.ceil(count / rows))
    const coverWidth = Math.min((width - (columns - 1) * MIN_GAP) / columns, coverWidthFor(rows))
    if (coverWidth >= coverWidthFor(MAX_ROWS) && coverWidth > (best?.width ?? 0)) best = wallOf(columns, coverWidth, width, count)
  }
  return best ?? fullWall(MAX_ROWS, width)
}
