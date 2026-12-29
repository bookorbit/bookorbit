export interface BlockRect {
  key: string
  /** Blocks of another kind are passed a whole row at a time, so a shelf never splits a row of cards. */
  kind: string
  left: number
  top: number
  right: number
  bottom: number
}

export interface Point {
  x: number
  y: number
}

const SAME_ROW = 4

/**
 * The order of the blocks once the one called `key` is let go at `point`. `rects` are all blocks,
 * the one being dragged included, in their present order and in the coordinates of the point.
 */
export function orderAt(rects: readonly BlockRect[], key: string, point: Point, { gap, rtl = false }: { gap: number; rtl?: boolean }): string[] {
  const order = rects.map((rect) => rect.key)
  const dragged = rects.find((rect) => rect.key === key)
  const others = rects.filter((rect) => rect.key !== key)
  if (!dragged || others.length === 0) return order

  const reach = gap / 2
  const isOver = (rect: BlockRect) =>
    point.x >= rect.left - reach && point.x <= rect.right + reach && point.y >= rect.top - reach && point.y <= rect.bottom + reach
  if (isOver(dragged)) return order

  const insert = (neighbour: BlockRect, after: boolean) => {
    const rest = others.map((rect) => rect.key)
    rest.splice(rest.indexOf(neighbour.key) + (after ? 1 : 0), 0, key)
    return rest
  }

  const over = others.find(isOver)
  if (!over) {
    if (point.y < Math.min(...rects.map((rect) => rect.top))) return insert(others[0]!, false)
    if (point.y > Math.max(...rects.map((rect) => rect.bottom))) return insert(others.at(-1)!, true)
    return order
  }

  const row = rects.filter((rect) => Math.abs(rect.top - over.top) <= SAME_ROW)
  const isBelow = point.y > (over.top + over.bottom) / 2
  if (over.kind !== dragged.kind) {
    const mates = row.filter((rect) => rect.key !== key)
    return insert(isBelow ? mates.at(-1)! : mates[0]!, isBelow)
  }
  if (row.length === 1) return insert(over, isBelow)
  return insert(over, point.x > (over.left + over.right) / 2 !== rtl)
}
