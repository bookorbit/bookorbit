import { computed, ref, type Ref } from 'vue'
import { SCROLLER_TYPES, WIDGET_TYPE, type DashboardShelfLayout, type ScrollerConfig, type DashboardShelfType } from '@bookorbit/types'

import { usePermissions } from '@/features/auth/composables/usePermissions'
import { cardItem, orderBoard, shelfItem, splitOrder, type BoardItem } from '../lib/board-order'
import { DASHBOARD_WIDGET_TYPES, DEFAULT_WIDGETS, type DashboardWidgetType } from '../lib/widget-lineup'
import { isListShelfType, listIdField, shelfListId, type ListShelfType, type ShelfList } from '../lib/list-shelf'
import { dashboardShelves, DEFAULT_SCROLLERS, DEFAULT_SHELF_LAYOUT, SCROLLER_LABELS, useDashboardConfig } from './useDashboardConfig'
import { useDashboardWidgets } from './useDashboardWidgets'

export interface DashboardOptions {
  libraryIds: number[] | null
  shelfLayout: DashboardShelfLayout
  syncShelves: boolean
}

const DEFAULT_COLUMNS = 3

/** The page while it is being arranged. Nothing is kept until it is saved. */
export function useDashboardDraft(discoveryEnabled: Ref<boolean> = ref(false)) {
  const { widgets, libraryIds, saveWidgets, resetWidgets, saveLibraryScope } = useDashboardWidgets()
  const { scrollers, shelfLayout, shelvesChosen, syncAcrossSessions, saveShelfSettings, MAX_SCROLLERS } = useDashboardConfig()
  const { hasPermission } = usePermissions()

  const items = ref<BoardItem[]>([])
  /** Shelves off the page that keep the name and size they had. */
  const spareShelves = ref<ScrollerConfig[]>([])
  const options = ref<DashboardOptions>({ libraryIds: null, shelfLayout: DEFAULT_SHELF_LAYOUT, syncShelves: false })
  const isArranged = ref(false)
  const isReset = ref(false)

  function begin(arrangement: BoardItem[]) {
    items.value = arrangement
    spareShelves.value = scrollers.value.filter((shelf) => !shelf.enabled).map((shelf) => ({ ...shelf }))
    options.value = {
      libraryIds: libraryIds.value ? [...libraryIds.value] : null,
      shelfLayout: shelfLayout.value,
      syncShelves: syncAcrossSessions.value,
    }
    isArranged.value = false
    isReset.value = false
  }

  // The access check can finish after the reader has started arranging the page.
  function updateDiscovery(arrangement: BoardItem[]) {
    const isDiscovery = (item: BoardItem) => item.kind === 'shelf' && item.shelf.type === 'discovery'
    const next = items.value.filter((item) => !isDiscovery(item))
    const index = arrangement.findIndex(isDiscovery)
    if (index >= 0) next.splice(index, 0, arrangement[index]!)
    items.value = next
  }

  /** Puts back an order the page had before. */
  function restore(previous: BoardItem[]) {
    items.value = previous
  }

  function arrange(next: BoardItem[]) {
    items.value = next
    isArranged.value = true
    isReset.value = false
  }

  const shelfCount = computed(() => items.value.filter((item) => item.kind === 'shelf' && item.shelf.type !== 'discovery').length)
  const isFull = computed(() => shelfCount.value >= MAX_SCROLLERS)

  const spareCards = computed<DashboardWidgetType[]>(() =>
    DASHBOARD_WIDGET_TYPES.filter(
      (type) =>
        !items.value.some((item) => item.key === cardItem(type).key) && (type !== WIDGET_TYPE.ON_ITS_WAY || hasPermission('book_request_access')),
    ),
  )
  const spareShelfTypes = computed<DashboardShelfType[]>(() =>
    [...SCROLLER_TYPES, ...(discoveryEnabled.value ? ['discovery' as const] : [])].filter(
      (type) => !isListShelfType(type) && !items.value.some((item) => item.kind === 'shelf' && item.shelf.type === type),
    ),
  )

  function showsList(type: ListShelfType, listId: number): boolean {
    return items.value.some((item) => item.kind === 'shelf' && item.shelf.type === type && shelfListId(item.shelf) === listId)
  }

  function insert(item: BoardItem, at: number): string {
    const next = [...items.value]
    next.splice(at, 0, item)
    arrange(next)
    return item.key
  }

  function addCard(type: DashboardWidgetType, at: number): string {
    return insert(cardItem(type), at)
  }

  function addShelf(type: DashboardShelfType, at: number, list?: ShelfList): string | null {
    if (type === 'discovery' ? !spareShelfTypes.value.includes(type) : isFull.value) return null
    const spare = list ? undefined : spareShelves.value.find((shelf) => shelf.type === type)
    spareShelves.value = spareShelves.value.filter((shelf) => shelf !== spare)
    const known = [...scrollers.value, ...spareShelves.value, ...items.value.flatMap((item) => (item.kind === 'shelf' ? [item.shelf] : []))]
    const id = String(Math.max(0, ...known.map((shelf) => Number(shelf.id) || 0)) + 1)
    const fresh: ScrollerConfig = { id, type, label: SCROLLER_LABELS[type], enabled: true, order: 0, limit: 20, rows: 1 }
    return insert(
      shelfItem(spare ? { ...spare, enabled: true } : { ...fresh, ...(list ? { label: list.name, ...listIdField(type, list.id) } : {}) }),
      at,
    )
  }

  function remove(key: string) {
    const gone = items.value.find((item) => item.key === key)
    if (gone?.kind === 'shelf' && !isListShelfType(gone.shelf.type)) {
      const { after: _place, ...shelf } = gone.shelf
      spareShelves.value = [...spareShelves.value, { ...shelf, enabled: false }]
    }
    arrange(items.value.filter((item) => item.key !== key))
  }

  function reorder(keys: readonly string[]) {
    const byKey = new Map(items.value.map((item) => [item.key, item]))
    arrange(keys.flatMap((key) => byKey.get(key) ?? []))
  }

  function setShelfRows(key: string, rows: number) {
    arrange(items.value.map((item) => (item.kind === 'shelf' && item.key === key ? shelfItem({ ...item.shelf, rows }) : item)))
  }

  /** The default page, laid out for `perRow` shelves a row, which is what the default layout gives on this page. */
  function reset(perRow: (layout: DashboardShelfLayout) => number = () => 1) {
    options.value = { ...options.value, shelfLayout: DEFAULT_SHELF_LAYOUT }
    items.value = orderBoard(
      DEFAULT_WIDGETS.filter((widget) => widget.enabled).map((widget) => widget.type),
      dashboardShelves(DEFAULT_SCROLLERS, discoveryEnabled.value).filter((shelf) => shelf.enabled),
      { columns: DEFAULT_COLUMNS, shelvesPerRow: perRow(DEFAULT_SHELF_LAYOUT) },
    )
    spareShelves.value = DEFAULT_SCROLLERS.filter((shelf) => !shelf.enabled).map((shelf) => ({ ...shelf }))
    isArranged.value = true
    isReset.value = true
  }

  const optionsChanged = computed(() => options.value.shelfLayout !== shelfLayout.value || options.value.syncShelves !== syncAcrossSessions.value)
  const isDirty = computed(() => isArranged.value || librariesChanged.value || optionsChanged.value)
  const librariesChanged = computed(() => JSON.stringify(options.value.libraryIds) !== JSON.stringify(libraryIds.value))

  async function save() {
    const { libraryIds: libraries, shelfLayout: layout, syncShelves } = options.value
    if (isReset.value) {
      await resetWidgets(libraries)
      await saveShelfSettings(null, layout, syncShelves)
      return
    }
    if (isArranged.value) {
      const { cards, shelves } = splitOrder(items.value)
      const shown = new Set<string>(cards)
      const off = widgets.value.filter((widget) => !shown.has(widget.type)).map((widget) => ({ ...widget, enabled: false }))
      const on = cards.map((type) => ({ id: type, type: type as DashboardWidgetType, enabled: true, order: 0 }))
      await saveWidgets(
        [...on, ...off].map((widget, index) => ({ ...widget, order: index + 1 })),
        libraries,
      )
      const next = [...shelves, ...spareShelves.value]
      // Editing while Discovery is unavailable should preserve its saved position.
      const previous = scrollers.value.find((shelf) => shelf.type === 'discovery')
      if (previous && !next.some((shelf) => shelf.type === 'discovery')) next.splice(previous.order - 1, 0, previous)
      await saveShelfSettings(next, layout, syncShelves)
      return
    }
    if (librariesChanged.value) await saveLibraryScope(libraries)
    if (optionsChanged.value) {
      await saveShelfSettings(shelvesChosen.value ? scrollers.value : null, layout, syncShelves)
    }
  }

  return {
    items,
    options,
    isFull,
    isDirty,
    librariesChanged,
    spareCards,
    spareShelfTypes,
    showsList,
    begin,
    updateDiscovery,
    restore,
    addCard,
    addShelf,
    remove,
    reorder,
    setShelfRows,
    reset,
    save,
  }
}
