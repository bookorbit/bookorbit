import { ref, watch } from 'vue'
import type { SeriesBookSort } from '@bookorbit/types'
import { storage } from '@/services/storage'
import type { SortDirection } from '../types/series'

const STORAGE_KEY = 'bookorbit:magazine-detail:views'
/** Magazines remembered at once; the one left alone longest makes room. */
const REMEMBERED_MAGAZINES = 100

/** The sorts of a magazine's page. Its series order is by issue date, so a publication date sort would only repeat it. */
export const MAGAZINE_SORTS = ['seriesIndex', 'title', 'addedAt'] as const satisfies readonly SeriesBookSort[]
export type MagazineSort = (typeof MAGAZINE_SORTS)[number]

type MagazineView = { sort: MagazineSort; order: SortDirection; byYear: boolean }
type StoredView = MagazineView & { id: number }

const DEFAULT_VIEW: MagazineView = { sort: 'seriesIndex', order: 'desc', byYear: true }

function isStoredView(value: unknown): value is StoredView {
  const view = value as Partial<StoredView> | null
  return (
    typeof view === 'object' &&
    view !== null &&
    Number.isInteger(view.id) &&
    MAGAZINE_SORTS.includes(view.sort as MagazineSort) &&
    (view.order === 'asc' || view.order === 'desc') &&
    typeof view.byYear === 'boolean'
  )
}

function readViews(): StoredView[] {
  const stored = storage.get<unknown>(STORAGE_KEY, [])
  return Array.isArray(stored) ? stored.filter(isStoredView) : []
}

function saveView(id: number, view: MagazineView) {
  const others = readViews().filter((stored) => stored.id !== id)
  const isDefault = view.sort === DEFAULT_VIEW.sort && view.order === DEFAULT_VIEW.order && view.byYear === DEFAULT_VIEW.byYear
  try {
    storage.set(STORAGE_KEY, isDefault ? others : [{ id, ...view }, ...others].slice(0, REMEMBERED_MAGAZINES))
  } catch {
    // Without storage the choice still holds for this visit.
  }
}

/** How one magazine is listed, remembered on this device. */
export function useMagazineViewPreference(seriesId: number | null) {
  const { sort: initialSort, order: initialOrder, byYear: initialByYear } = readViews().find((view) => view.id === seriesId) ?? DEFAULT_VIEW
  const sort = ref<MagazineSort>(initialSort)
  const order = ref<SortDirection>(initialOrder)
  const byYear = ref(initialByYear)

  watch([sort, order, byYear], () => {
    if (seriesId !== null) saveView(seriesId, { sort: sort.value, order: order.value, byYear: byYear.value })
  })

  return { sort, order, byYear }
}
