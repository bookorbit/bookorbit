/** Red, green and blue of a resolved colour (`#rrggbb`, `#rgb` or `rgb()`/`rgba()`), or null. */
export function rgbOf(color: string): [number, number, number] | null {
  if (color.startsWith('#')) {
    const hex = color.slice(1)
    const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex.slice(0, 6)
    const channels = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16))
    return channels.every((v) => Number.isFinite(v)) ? (channels as [number, number, number]) : null
  }
  const channels = /^rgba?\(([^)]+)\)/
    .exec(color)?.[1]
    ?.split(/[\s,/]+/)
    .filter(Boolean)
    .slice(0, 3)
    .map(Number)
  return channels && channels.length === 3 && channels.every((v) => Number.isFinite(v)) ? (channels as [number, number, number]) : null
}

function luminance([r, g, b]: [number, number, number]): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
}

/**
 * Of two text colours, the one that reads on `fill` laid at `alpha` over `under`: the lighter on a
 * dark result, the darker on a light one.
 */
export function textOn(fill: string, alpha: number, under: string, a: string, b: string): string {
  const top = rgbOf(fill)
  const base = rgbOf(under)
  const first = rgbOf(a)
  const second = rgbOf(b)
  if (!top || !base || !first || !second) return a
  const mixed = top.map((v, i) => v * alpha + base[i]! * (1 - alpha)) as [number, number, number]
  const [lighter, darker] = luminance(first) >= luminance(second) ? [a, b] : [b, a]
  return luminance(mixed) < 0.5 ? lighter : darker
}
