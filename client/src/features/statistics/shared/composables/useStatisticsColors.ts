import { computed, type ComputedRef } from 'vue'
import { useChartTokens } from '@/composables/useChartTokens'
import { toLegacyColor } from '@/lib/css-color'

/** Hue turn of the second colour, against the accent: listening on My Reading, the second series elsewhere. */
export const SECOND_HUE = 120

/** The accent turned by `offset` degrees, as CSS. Icon chips use it as is; charts get it resolved. */
export function hueColor(offset: number): string {
  return offset === 0 ? 'var(--primary)' : `oklch(from var(--primary) l c calc(h + ${offset}))`
}

/** Today's chip: the turned accent on a 15% wash of itself. */
export function chipStyle(offset: number): Record<string, string> {
  const color = hueColor(offset)
  return { color, backgroundColor: `color-mix(in oklch, ${color} 15%, transparent)` }
}

function resolve(expr: string): string {
  const el = document.createElement('span')
  el.style.color = expr
  document.body.appendChild(el)
  const value = getComputedStyle(el).color
  el.remove()
  return toLegacyColor(value)
}

/** `color` with its alpha replaced, for the hex and rgb forms resolved colours come in. */
export function withAlpha(color: string, alpha: number): string {
  const a = Math.max(0, Math.min(1, alpha))
  if (color.startsWith('#')) {
    const hex = color.slice(1)
    const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex.slice(0, 6)
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16))
    return `rgba(${r}, ${g}, ${b}, ${a})`
  }
  const channels = /^rgba?\(([^)]+)\)/
    .exec(color)?.[1]
    ?.split(/[\s,/]+/)
    .filter(Boolean)
  if (channels && channels.length >= 3) return `rgba(${channels[0]}, ${channels[1]}, ${channels[2]}, ${a})`
  return color
}

export interface StatisticsColors {
  key: string
  /** The accent. */
  accent: string
  /** The accent turned by `SECOND_HUE`. */
  second: string
  warning: string
  foreground: string
  muted: string
  mutedForeground: string
  border: string
  card: string
  popover: string
  popoverForeground: string
  hue(offset: number): string
}

/** Chart colours for the Statistics tabs, resolved from the live tokens and rebuilt when the appearance changes. */
export function useStatisticsColors(): ComputedRef<StatisticsColors> {
  const tokens = useChartTokens()
  return computed(() => {
    const t = tokens.value
    const hues = new Map<number, string>()
    const hue = (offset: number) => {
      let value = hues.get(offset)
      if (value === undefined) {
        value = resolve(hueColor(offset))
        hues.set(offset, value)
      }
      return value
    }
    return {
      key: t.key,
      accent: hue(0),
      second: hue(SECOND_HUE),
      warning: t.color('--warning'),
      foreground: t.color('--foreground'),
      muted: t.color('--muted'),
      mutedForeground: t.color('--muted-foreground'),
      border: t.color('--border'),
      card: t.color('--card'),
      popover: t.color('--popover'),
      popoverForeground: t.color('--popover-foreground'),
      hue,
    }
  })
}
