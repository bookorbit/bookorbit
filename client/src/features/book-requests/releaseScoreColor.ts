/**
 * A score has to read before its number does, so its square is tinted along one scale: red at 0,
 * amber at 50, green at 100. Continuous rather than banded, so 89 and 77 do not look the same, and
 * mixed from the theme's own tones so it holds in light and dark.
 */
export function scoreColor(score: number): string {
  const clamped = Math.round(Math.min(100, Math.max(0, score)))
  if (clamped >= 50) return `color-mix(in oklab, var(--success) ${(clamped - 50) * 2}%, var(--warning))`
  return `color-mix(in oklab, var(--warning) ${clamped * 2}%, var(--destructive))`
}

export function scoreStyle(score: number): Record<'color' | 'borderColor' | 'backgroundColor', string> {
  const color = scoreColor(score)
  return {
    color,
    borderColor: `color-mix(in oklab, ${color} 45%, transparent)`,
    backgroundColor: `color-mix(in oklab, ${color} 10%, transparent)`,
  }
}
