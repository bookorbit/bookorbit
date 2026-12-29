/** Where each step of a CFI range's start leads, such as `[6, 4, 4, 2, 1, 0]`. */
function startSteps(cfi: string): number[] {
  const [parent = '', start = ''] = cfi.replace(/\[[^\]]*\]/g, '').split(',')
  return (parent + start).match(/\d+/g)?.map(Number) ?? []
}

function compareSteps(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!
  return a.length - b.length
}

/** The places of `cfis` in the order they are written, which is not always the order they are spoken. */
export function writtenOrder(cfis: readonly string[]): number[] {
  const steps = cfis.map(startSteps)
  return cfis.map((_, index) => index).sort((a, b) => compareSteps(steps[a]!, steps[b]!) || a - b)
}

/** The sentences, or words, of one chapter in the order they are written, each resolved only when asked for. */
export interface WrittenUnits {
  order: readonly number[]
  rangeOf: (unit: number) => Range | null
}

/** How many units begin before `place` does. */
function countBefore({ order, rangeOf }: WrittenUnits, place: Range): number {
  let low = 0
  let high = order.length
  while (low < high) {
    const middle = (low + high) >> 1
    const range = rangeOf(order[middle]!)
    if (range && range.compareBoundaryPoints(Range.START_TO_START, place) >= 0) high = middle
    else low = middle + 1
  }
  return low
}

export function beginsWithin(range: Range, place: Range): boolean {
  return range.compareBoundaryPoints(Range.START_TO_START, place) >= 0 && range.compareBoundaryPoints(Range.END_TO_START, place) < 0
}

export function overlaps(range: Range, place: Range): boolean {
  return range.compareBoundaryPoints(Range.START_TO_END, place) > 0 && range.compareBoundaryPoints(Range.END_TO_START, place) < 0
}

function unitIf(units: WrittenUnits, position: number, matches: (range: Range) => boolean): number | null {
  const unit = units.order[position]
  const range = unit === undefined ? null : units.rangeOf(unit)
  return range && matches(range) ? unit! : null
}

/** The first unit that begins on the page, else the one running across it from the page before. */
export function firstUnitOnPage(units: WrittenUnits, page: Range): number | null {
  const next = countBefore(units, page)
  return unitIf(units, next, (range) => beginsWithin(range, page)) ?? unitIf(units, next - 1, (range) => overlaps(range, page))
}

/** The unit a selected passage begins in, else the next one after it. */
export function unitAtSelection(units: WrittenUnits, passage: Range): number | null {
  const next = countBefore(units, passage)
  return unitIf(units, next - 1, (range) => overlaps(range, passage)) ?? units.order[next] ?? null
}
