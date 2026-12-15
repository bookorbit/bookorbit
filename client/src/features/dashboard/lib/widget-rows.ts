import type { DashboardCardType } from './board-order'

export const WIDGET_GAP = 16
/** Cards side by side are at least this wide, which is what their fullest headers need. */
const SMALLEST_CARD = 336
/** Narrower than this, a page shows one card at a time. */
const SINGLE_COLUMN_BELOW = 2 * SMALLEST_CARD + WIDGET_GAP
const THREE_COLUMNS_FROM = 3 * SMALLEST_CARD + 2 * WIDGET_GAP
const CARD_WIDTH = 360
const MAX_COLUMNS = 6

/** Rows are planned for three cards on a phone too, where they are swiped sideways. */
export interface WidgetGrid {
  columns: number
  swipes: boolean
}

export function widgetGrid(width: number): WidgetGrid {
  if (width < SINGLE_COLUMN_BELOW) return { columns: 3, swipes: true }
  if (width < THREE_COLUMNS_FROM) return { columns: 2, swipes: false }
  const fitting = Math.floor((width + WIDGET_GAP) / (CARD_WIDTH + WIDGET_GAP))
  return { columns: Math.min(MAX_COLUMNS, Math.max(3, fitting)), swipes: false }
}

/** Splits cards over as few rows as hold them, evenly, fuller rows first, so no card ends up alone. */
export function widgetRows(types: readonly DashboardCardType[], columns: number): DashboardCardType[][] {
  const rowCount = Math.ceil(types.length / columns)
  const rows: DashboardCardType[][] = []
  let at = 0
  for (let row = 0; row < rowCount; row += 1) {
    const size = Math.ceil((types.length - at) / (rowCount - row))
    rows.push(types.slice(at, at + size))
    at += size
  }
  return rows
}

/** A swiped card leaves this much of the next one in view. */
export const SWIPE_PEEK = 24

/** The `flex-basis` of each card in a row of `count`, a pixel short so rounding never pushes the last one onto a new line. */
export function cardBasis(count: number): string {
  return `calc((100% - ${(count - 1) * WIDGET_GAP}px) / ${count} - 1px)`
}
