import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

type Rgb = [number, number, number]

const css = (file: string) => readFileSync(resolve(process.cwd(), `src/assets/theme/${file}`), 'utf8')
const [light, dark] = css('tokens.css').split(/^\.dark \{$/m) as [string, string]

/** OKLCH as light, which is what contrast is counted in. */
function linear(lightness: number, chroma: number, hue: number): Rgb {
  const a = chroma * Math.cos((hue * Math.PI) / 180)
  const b = chroma * Math.sin((hue * Math.PI) / 180)
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3
  const parts: Rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
  return parts.map((part) => Math.min(1, Math.max(0, part))) as Rgb
}
function token(theme: string, name: string): Rgb {
  const [, ...parts] = new RegExp(`--${name}: oklch\\(([\\d.]+) ([\\d.]+) ([\\d.]+)\\)`).exec(theme)!
  return linear(...(parts.map(Number) as Rgb))
}
const encoded = (part: number) => (part <= 0.0031308 ? 12.92 * part : 1.055 * part ** (1 / 2.4) - 0.055)
const decoded = (part: number) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4)
/** A wash of 15%, as the editor paints it. */
const washed = (color: Rgb, ground: Rgb) => ground.map((part, index) => decoded(0.15 * encoded(color[index]!) + 0.85 * encoded(part))) as Rgb
const luminance = ([red, green, blue]: Rgb) => 0.2126 * red + 0.7152 * green + 0.0722 * blue
function contrast(one: Rgb, other: Rgb): number {
  const [darker, lighter] = [luminance(one), luminance(other)].sort((a, b) => a - b) as [number, number]
  return (lighter + 0.05) / (darker + 0.05)
}

/** The page of every palette the Nostalgia style can have, and that of the plain style. */
const palettes = [...css('surfaces.css').matchAll(/--surface-h: ([\d.]+);\s*--surface-c: ([\d.]+);\s*--surface-l: (-?[\d.]+);/g)].map(
  ([, hue, chroma, lightness]) => [Number(lightness), Number(chroma), Number(hue)] as const,
)
const grounds = {
  light: [linear(0.99, 0.006, 80), ...palettes.map(([l, c, h]) => linear(0.955 + l * 0.4, c * 0.6, h))],
  dark: [linear(0.145, 0.006, 80), ...palettes.map(([l, c, h]) => linear(0.167 + l, c, h))],
}

describe('the colors of JSON', () => {
  it.each([
    ['light', light],
    ['dark', dark],
  ] as const)('can be read in the %s theme, on every page and on the wash that marks a variable', (name, theme) => {
    expect(palettes.length).toBeGreaterThan(10)
    for (const ground of grounds[name]) {
      expect(contrast(token(theme, 'code-name'), ground)).toBeGreaterThan(4.5)
      expect(contrast(token(theme, 'code-value'), ground)).toBeGreaterThan(4.5)
      expect(contrast(token(theme, 'code-value'), washed(token(theme, 'success'), ground))).toBeGreaterThan(4.5)
      expect(contrast(token(theme, 'code-fault'), washed(token(theme, 'destructive'), ground))).toBeGreaterThan(4.5)
    }
  })

  it('are used where JSON is shown and typed', () => {
    for (const file of ['ChannelBodySample.vue', 'ChannelBodyEditor.vue']) {
      const source = readFileSync(resolve(process.cwd(), `src/features/notification-channels/components/${file}`), 'utf8')
      expect(source).toMatch(/text-\[var\(--code-name\)\][^]*text-\[var\(--code-value\)\]/)
      expect(source).not.toContain('--pill-source')
    }
  })
})
