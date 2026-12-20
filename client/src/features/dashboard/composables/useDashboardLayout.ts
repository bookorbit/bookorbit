import { computed, watch, type Ref } from 'vue'
import { SCROLLER_TYPE, WIDGET_TYPE, type ScrollerConfig } from '@bookorbit/types'

import { usePermissions } from '@/features/auth/composables/usePermissions'
import { useDiscoverySources } from '@/features/discover/composables/useDiscovery'
import { discoveryCoverShape } from '@/features/discover/lib/sources'
import { cardItem, isPlaced, orderBoard, type BoardItem, type DashboardCardType } from '../lib/board-order'
import { firstVisitOrder } from '../lib/widget-lineup'
import type { WidgetGrid } from '../lib/widget-rows'
import { dashboardShelves, SHELF_LAYOUT, useDashboardConfig } from './useDashboardConfig'
import { useDashboardStart } from './useDashboardStart'
import { useDashboardWidgets } from './useDashboardWidgets'
import { useIncomingBooks } from './useIncomingBooks'

/** A default shelf of open books waits for this many; the card above already shows the first ones. */
const DEFAULT_SHELF_BOOKS = 3

/** What stands on the page and in what order, with the cards that have nothing to show yet left out. */
export function useDashboardLayout(grid: Ref<WidgetGrid>, arranging: Ref<boolean>, discoveryEnabled: Ref<boolean>) {
  const { hasPermission } = usePermissions()
  const { enabledWidgets, widgetsChosen, isGetStartedClosed, readingGoal } = useDashboardWidgets()
  const { scrollers, shelfLayout, shelvesChosen } = useDashboardConfig()
  const { isKnown, waiting, openBooks, steps, refresh } = useDashboardStart()
  const incoming = useIncomingBooks(
    () => hasPermission('book_request_access') && (arranging.value || enabledWidgets.value.some((widget) => widget.type === WIDGET_TYPE.ON_ITS_WAY)),
  )
  // Setting a goal is one of the first steps.
  watch(readingGoal, () => void refresh())

  const hidden = computed<ReadonlySet<DashboardCardType>>(
    () => new Set([...(waiting.value as ReadonlySet<DashboardCardType>), ...(incoming.value === null ? [WIDGET_TYPE.ON_ITS_WAY] : [])]),
  )
  const cards = computed(() => {
    const types = enabledWidgets.value.map((widget) => widget.type)
    return !widgetsChosen.value && waiting.value.has(WIDGET_TYPE.CURRENTLY_READING) ? firstVisitOrder(types) : types
  })
  const shelves = computed(() =>
    dashboardShelves(scrollers.value, discoveryEnabled.value)
      .filter((scroller) => scroller.enabled)
      .sort((a, b) => a.order - b.order),
  )

  const stepsAhead = computed(() => {
    if (isGetStartedClosed.value || steps.value.every((step) => step.done)) return []
    return steps.value.filter((step) => step.id !== 'set-goal' || cards.value.includes(WIDGET_TYPE.READING_GOAL))
  })

  function hasBooks({ type }: ScrollerConfig): boolean {
    const needed = shelvesChosen.value ? 1 : DEFAULT_SHELF_BOOKS
    if (type === SCROLLER_TYPE.CONTINUE_READING) return openBooks.value.reading >= needed
    if (type === SCROLLER_TYPE.CONTINUE_LISTENING) return openBooks.value.listening >= needed
    return true
  }

  const shelvesPerRow = computed(() => perRow(shelfLayout.value))
  const discoverySources = useDiscoverySources()
  const discoveryShape = computed(() => discoveryCoverShape(discoverySources.value))

  function perRow(layout: string): number {
    return layout === SHELF_LAYOUT.TWO_COLUMNS && !grid.value.swipes && grid.value.columns >= 3 ? 2 : 1
  }

  const items = computed<BoardItem[]>(() => {
    const options = { columns: grid.value.columns, shelvesPerRow: shelvesPerRow.value, hidden: hidden.value, discoveryShape: discoveryShape.value }
    const hasSteps = stepsAhead.value.length > 0
    const isArranged = isPlaced(shelves.value)
    const order = orderBoard(hasSteps && !isArranged ? [...cards.value, 'get-started'] : cards.value, shelves.value, options)
    // The first steps have no place of their own in an arranged page; they join its last cards.
    if (hasSteps && isArranged)
      order.splice(
        order.reduce((after, item, at) => (item.kind === 'card' ? at + 1 : after), 0),
        0,
        cardItem('get-started'),
      )
    return order.filter((item) => item.kind === 'card' || hasBooks(item.shelf))
  })

  /** The page as the reader arranges it: all of it, with a place for every card and shelf that is still waiting. */
  function arrangement(): BoardItem[] {
    const options = { columns: grid.value.columns, shelvesPerRow: shelvesPerRow.value, discoveryShape: discoveryShape.value }
    if (isPlaced(shelves.value)) return orderBoard(cards.value, shelves.value, options)

    const order = orderBoard(cards.value, shelves.value, { ...options, hidden: hidden.value })
    cards.value.forEach((type, index) => {
      if (!hidden.value.has(type)) return
      const previous = cards.value[index - 1]
      order.splice(previous === undefined ? 0 : order.findIndex((item) => item.key === cardItem(previous).key) + 1, 0, cardItem(type))
    })
    return order
  }

  return { items, hidden, incoming, stepsAhead, isKnown, shelvesPerRow, discoveryShape, perRow, arrangement }
}
