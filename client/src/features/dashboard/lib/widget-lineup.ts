import { WIDGET_TYPE, type WidgetConfig, type WidgetType } from '@bookorbit/types'

/**
 * The widgets this dashboard draws, in their default order, and whether a new account starts with
 * each. `WIDGET_TYPES` holds more: the ones an earlier dashboard had, which the server still
 * answers for other clients.
 */
const LINEUP = [
  { type: WIDGET_TYPE.CURRENTLY_READING, enabled: true },
  { type: WIDGET_TYPE.HIGHLIGHT_OF_THE_DAY, enabled: true },
  { type: WIDGET_TYPE.READING_GOAL, enabled: true },
  { type: WIDGET_TYPE.PICK_FOR_ME, enabled: true },
  { type: WIDGET_TYPE.READING_STREAK, enabled: true },
  { type: WIDGET_TYPE.YOUR_AUTHORS, enabled: true },
  { type: WIDGET_TYPE.YOUR_WEEK, enabled: true },
  { type: WIDGET_TYPE.TIME_TO_READ, enabled: true },
  { type: WIDGET_TYPE.YOUR_SERIES, enabled: true },
  { type: WIDGET_TYPE.MONTHLY_CHALLENGE, enabled: false },
  { type: WIDGET_TYPE.WHERE_WERE_WE, enabled: false },
  { type: WIDGET_TYPE.ON_ITS_WAY, enabled: false },
] as const

export type DashboardWidgetType = (typeof LINEUP)[number]['type']
export type DashboardWidgetConfig = Omit<WidgetConfig, 'type'> & { type: DashboardWidgetType }

export const DASHBOARD_WIDGET_TYPES: readonly DashboardWidgetType[] = LINEUP.map((entry) => entry.type)

export const DEFAULT_WIDGETS: readonly DashboardWidgetConfig[] = numbered(LINEUP.map((entry) => ({ ...entry })))

/**
 * The order until the first book is opened: after the place kept for that book, what a full library
 * can already show, led by a book to start with.
 */
const FIRST_VISIT_ORDER: readonly DashboardWidgetType[] = [
  WIDGET_TYPE.CURRENTLY_READING,
  WIDGET_TYPE.PICK_FOR_ME,
  WIDGET_TYPE.TIME_TO_READ,
  WIDGET_TYPE.READING_GOAL,
  WIDGET_TYPE.YOUR_AUTHORS,
  WIDGET_TYPE.YOUR_SERIES,
]

export function firstVisitOrder(types: readonly DashboardWidgetType[]): DashboardWidgetType[] {
  return [...FIRST_VISIT_ORDER.filter((type) => types.includes(type)), ...types.filter((type) => !FIRST_VISIT_ORDER.includes(type))]
}

/** The earlier dashboard's default order, for the widgets that are still drawn. */
const EARLIER_ORDER: readonly DashboardWidgetType[] = [
  WIDGET_TYPE.READING_STREAK,
  WIDGET_TYPE.CURRENTLY_READING,
  WIDGET_TYPE.READING_GOAL,
  WIDGET_TYPE.MONTHLY_CHALLENGE,
  WIDGET_TYPE.HIGHLIGHT_OF_THE_DAY,
]

const drawn = new Set<unknown>(DASHBOARD_WIDGET_TYPES)
const earlier = new Set<DashboardWidgetType>(EARLIER_ORDER)

function numbered(entries: Array<{ type: DashboardWidgetType; enabled: boolean }>): DashboardWidgetConfig[] {
  return entries.map((entry, index) => ({ id: entry.type, type: entry.type, enabled: entry.enabled, order: index + 1 }))
}

function savedEntries(raw: unknown): Array<{ type: DashboardWidgetType; enabled: boolean }> {
  if (!Array.isArray(raw)) return []
  const seen = new Set<DashboardWidgetType>()
  return raw.flatMap((value: unknown) => {
    if (value === null || typeof value !== 'object') return []
    const { type, enabled } = value as { type?: WidgetType; enabled?: unknown }
    if (!drawn.has(type) || seen.has(type as DashboardWidgetType)) return []
    seen.add(type as DashboardWidgetType)
    return [{ type: type as DashboardWidgetType, enabled: typeof enabled === 'boolean' ? enabled : true }]
  })
}

/** Whether `saved` lists the earlier dashboard's widgets in the order that dashboard came with. */
function keepsEarlierOrder(saved: ReadonlyArray<{ type: DashboardWidgetType }>): boolean {
  if (saved.some((entry) => !earlier.has(entry.type))) return false
  const places = saved.map((entry) => EARLIER_ORDER.indexOf(entry.type))
  return places.every((place, index) => index === 0 || places[index - 1]! < place)
}

/**
 * A saved layout as this dashboard can draw it. Widgets it no longer has are left out, and ones the
 * layout has never heard of follow at the end. A layout saved on the earlier dashboard without
 * moving anything takes the new order, with what the reader had switched off still off.
 */
export function normalizeWidgets(raw: unknown): DashboardWidgetConfig[] {
  const saved = savedEntries(raw)
  if (saved.length === 0) return DEFAULT_WIDGETS.map((widget) => ({ ...widget }))

  const chosen = new Map(saved.map((entry) => [entry.type, entry.enabled]))
  if (keepsEarlierOrder(saved)) {
    return numbered(LINEUP.map(({ type, enabled }) => ({ type, enabled: chosen.get(type) ?? enabled })))
  }
  return numbered([...saved, ...LINEUP.filter((entry) => !chosen.has(entry.type)).map((entry) => ({ ...entry }))])
}
