/**
 * Shares `cells` squares out among the counts in proportion, by largest remainder, so the squares
 * always add up to `cells` and no group gets a square it is not owed. A group with any books but
 * too few for a square still gets none: the rows beside the squares carry its count.
 */
export function waffleCells(counts: readonly number[], cells = 100): number[] {
  const total = counts.reduce((sum, count) => sum + Math.max(0, count), 0)
  if (total <= 0) return counts.map(() => 0)
  const exact = counts.map((count) => (Math.max(0, count) / total) * cells)
  const result = exact.map(Math.floor)
  let left = cells - result.reduce((sum, value) => sum + value, 0)
  const order = exact
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index)
  for (const { index } of order) {
    if (left <= 0) break
    result[index]! += 1
    left -= 1
  }
  return result
}
