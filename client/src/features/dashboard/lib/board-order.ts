import { SCROLLER_TYPE, WIDGET_TYPE, type ScrollerConfig, type DashboardShelfType } from '@bookorbit/types'
import type { ShelfCoverShape } from './shelf-tiles'

import type { DashboardWidgetType } from './widget-lineup'
import { cardBasis, widgetRows, type WidgetGrid } from './widget-rows'

/** Every card the page can draw: the reader's widgets, and the first steps that join them for a while. */
export type DashboardCardType = DashboardWidgetType | 'get-started'

export interface CardItem {
  kind: 'card'
  key: string
  type: DashboardCardType
}

export interface ShelfItem {
  kind: 'shelf'
  key: string
  shelf: ScrollerConfig
}

export type BoardItem = CardItem | ShelfItem

export type BoardBlock =
  /** Cards of one `row` stand side by side. */
  | { kind: 'card'; key: string; type: DashboardCardType; basis: string; row: string }
  | { kind: 'swipe'; key: string; types: DashboardCardType[] }
  | { kind: 'shelf'; key: string; item: ShelfItem; shared: boolean }

/** Rows of cards that come before the first shelf. */
const LEADING_ROWS = 2

export function cardItem(type: DashboardCardType): CardItem {
  return { kind: 'card', key: `card-${type}`, type }
}

export function shelfItem(shelf: ScrollerConfig): ShelfItem {
  return { kind: 'shelf', key: `shelf-${shelf.id}`, shelf }
}

/** The covers a shelf mostly shows: audiobooks are square, other shelves books; discovery's follow its sites. */
export function coverShapeOf(type: DashboardShelfType, discovery: ShelfCoverShape = 'square'): ShelfCoverShape {
  if (type === 'discovery') return discovery
  return type === SCROLLER_TYPE.CONTINUE_LISTENING ? 'square' : 'portrait'
}

/**
 * Shelves in rows of `perRow`. Two share a row only when their covers have one shape: beside
 * taller book covers, a row of square ones would leave a band of nothing under it.
 */
export function shelfRows<T extends ShelfItem>(shelves: readonly T[], perRow: number, discovery?: ShelfCoverShape): T[][] {
  const rows: T[][] = []
  for (const shelf of shelves) {
    const last = rows.at(-1)
    if (last && last.length < perRow && coverShapeOf(last[0]!.shelf.type, discovery) === coverShapeOf(shelf.shelf.type, discovery)) last.push(shelf)
    else rows.push([shelf])
  }
  return rows
}

/** Whether the reader has said where each shelf goes. */
export function isPlaced(shelves: readonly ScrollerConfig[]): boolean {
  return shelves.some((shelf) => shelf.after !== undefined)
}

/**
 * The page from top to bottom. Shelves stand where the reader put them; until then two rows of
 * cards lead, and after them a row of shelves and a row of cards take turns. Cards in `hidden` still count for the places, so a shelf stays put when
 * one of them joins.
 */
export function orderBoard(
  cards: readonly DashboardCardType[],
  shelves: readonly ScrollerConfig[],
  {
    columns,
    shelvesPerRow = 1,
    hidden = new Set(),
    discoveryShape,
  }: { columns: number; shelvesPerRow?: number; hidden?: ReadonlySet<DashboardCardType>; discoveryShape?: ShelfCoverShape },
): BoardItem[] {
  if (isPlaced(shelves)) {
    const last = cards.length
    const before = (place: number) => shelves.filter((shelf) => Math.min(shelf.after ?? last, last) === place).map(shelfItem)
    return [...cards.flatMap((type, place) => [...before(place), ...(hidden.has(type) ? [] : [cardItem(type)])]), ...before(last)]
  }

  const rows = widgetRows(
    cards.filter((type) => !hidden.has(type)),
    columns,
  ).map((row) => row.map(cardItem))
  const shelvesInRows = shelfRows(shelves.map(shelfItem), shelvesPerRow, discoveryShape)

  const later = rows.slice(LEADING_ROWS)
  const turns = Array.from({ length: Math.max(later.length, shelvesInRows.length) }, (_, turn): BoardItem[] => [
    ...(shelvesInRows[turn] ?? []),
    ...(later[turn] ?? []),
  ])
  return [...rows.slice(0, LEADING_ROWS), ...turns].flat()
}

/** What `orderBoard` needs to bring back this order: the cards, and the shelves with their places. */
export function splitOrder(items: readonly BoardItem[]): { cards: DashboardCardType[]; shelves: ScrollerConfig[] } {
  const cards: DashboardCardType[] = []
  const shelves: ScrollerConfig[] = []
  for (const item of items) {
    if (item.kind === 'card') cards.push(item.type)
    else shelves.push({ ...item.shelf, enabled: true, order: shelves.length + 1, after: cards.length })
  }
  return { cards, shelves }
}

/** Runs of neighbours of one kind, in order. */
function runs(items: readonly BoardItem[]): BoardItem[][] {
  const found: BoardItem[][] = []
  for (const item of items) {
    const run = found.at(-1)
    if (run && run[0]!.kind === item.kind) run.push(item)
    else found.push([item])
  }
  return found
}

/** The cards that stand side by side, row by row. */
export function rowsOf(blocks: readonly BoardBlock[]): string[][] {
  const found = new Map<string, string[]>()
  for (const block of blocks) {
    if (block.kind !== 'card') continue
    const row = found.get(block.row)
    if (row) row.push(block.key)
    else found.set(block.row, [block.key])
  }
  return [...found.values()]
}

/** The place after the block at `index` and all that stand beside it. */
export function endOfRow(items: readonly BoardItem[], index: number, rows: readonly (readonly string[])[]): number {
  const row = rows.find((keys) => keys.includes(items[index]!.key))
  return (row ? items.findIndex((item) => item.key === row.at(-1)) : index) + 1
}

/**
 * The order once the block called `key` moves one place. A shelf passes a whole row of cards at a
 * time, as it does when it is dragged; `rows` are the cards that stand side by side.
 */
export function stepOrder(items: readonly BoardItem[], key: string, by: 1 | -1, rows: readonly (readonly string[])[]): string[] {
  const order = items.map((item) => item.key)
  const at = order.indexOf(key)
  const neighbour = order[at + by]
  if (at === -1 || neighbour === undefined) return order

  const row = items[at]!.kind === 'shelf' ? rows.find((keys) => keys.includes(neighbour)) : undefined
  const rest = order.filter((entry) => entry !== key)
  const passed = row ? (by === 1 ? row.at(-1)! : row[0]!) : neighbour
  rest.splice(rest.indexOf(passed) + (by === 1 ? 1 : 0), 0, key)
  return rest
}

/**
 * Cards stay siblings rather than sitting in row elements, so a card that changes rows moves
 * instead of loading again. A phone swipes its rows sideways, and the book being read stands on its
 * own above its row.
 */
export function layOutBoard(
  items: readonly BoardItem[],
  { grid, shelvesPerRow, discoveryShape }: { grid: WidgetGrid; shelvesPerRow: number; discoveryShape?: ShelfCoverShape },
): BoardBlock[] {
  return runs(items).flatMap((run): BoardBlock[] => {
    if (run[0]!.kind === 'shelf') {
      return shelfRows(run as ShelfItem[], shelvesPerRow, discoveryShape).flatMap((row) =>
        row.map((item): BoardBlock => ({ kind: 'shelf', key: item.key, item, shared: row.length > 1 })),
      )
    }

    const types = (run as CardItem[]).map((item) => item.type)
    return widgetRows(types, grid.columns).flatMap((row): BoardBlock[] => {
      const standing = grid.swipes ? row.filter((type) => type === WIDGET_TYPE.CURRENTLY_READING) : row
      const swiped = row.filter((type) => !standing.includes(type))
      const basis = cardBasis(standing.length)
      return [
        ...standing.map((type): BoardBlock => ({ kind: 'card', key: cardItem(type).key, type, basis, row: row[0]! })),
        ...(swiped.length > 0 ? [{ kind: 'swipe', key: `swipe-${swiped.join('-')}`, types: swiped } satisfies BoardBlock] : []),
      ]
    })
  })
}
