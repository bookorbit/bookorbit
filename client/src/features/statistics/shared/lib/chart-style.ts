import type { StatisticsColors } from '../composables/useStatisticsColors'
import { withAlpha } from '../composables/useStatisticsColors'

export const CHART_FONT = '"Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif'

export function escapeHtml(value: string | null | undefined): string {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

/** Tooltip and axis styles shared by the tab's charts. */
export function chartStyle(c: StatisticsColors) {
  const tooltip = {
    backgroundColor: c.popover,
    borderColor: c.border,
    borderWidth: 1,
    padding: [8, 10],
    textStyle: { color: c.popoverForeground, fontSize: 12, fontFamily: CHART_FONT },
    extraCssText: 'border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,.28);',
  }
  const axis = {
    axisLine: { show: false },
    axisTick: { show: false },
    axisLabel: { color: c.mutedForeground, fontSize: 11, fontFamily: CHART_FONT },
    splitLine: { lineStyle: { color: withAlpha(c.border, 0.6) } },
  }
  /** Category axes draw no gridlines; the app theme would otherwise add one per category. */
  const categoryAxis = { ...axis, splitLine: { show: false } }
  return { tooltip, axis, categoryAxis }
}

export function swatchHtml(color: string, round = false): string {
  return `<i style="display:inline-block;width:10px;height:10px;border-radius:${round ? '50%' : '3px'};vertical-align:-1px;margin-inline-end:6px;background:${color}"></i>`
}

export function verticalGradient(color: string, top: number) {
  return {
    type: 'linear' as const,
    x: 0,
    y: 0,
    x2: 0,
    y2: 1,
    colorStops: [
      { offset: 0, color: withAlpha(color, top) },
      { offset: 1, color: withAlpha(color, 0) },
    ],
  }
}
