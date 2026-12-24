import { computed, ref, watch } from 'vue'

import {
  DASHBOARD_SCROLLER_BATCH_MAX,
  SCROLLER_TYPES,
  type DashboardShelfType,
  type DashboardShelfConfig,
  type DashboardShelfLayout,
  type ScrollerConfig,
  type ScrollerType,
} from '@bookorbit/types'
import { useAuth } from '@/features/auth/composables/useAuth'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { api } from '@/lib/api'
import { listIdField, shelfListId, type ListShelfType, type ShelfList } from '../lib/list-shelf'
import { normalizeShelfRows } from '../lib/shelf-rows'

const STORAGE_KEY = 'bookorbit:dashboard:config'
const MAX_SCROLLERS = DASHBOARD_SCROLLER_BATCH_MAX

export const SHELF_LAYOUT = {
  WIDE: 'wide',
  TWO_COLUMNS: 'two-columns',
} as const

export type { DashboardShelfLayout } from '@bookorbit/types'

/** Where a page is wide enough for it, two shelves share a row until the reader says otherwise. */
export const DEFAULT_SHELF_LAYOUT: DashboardShelfLayout = SHELF_LAYOUT.TWO_COLUMNS

interface StoredDashboardConfig {
  scrollers: ScrollerConfig[]
  shelfLayout: DashboardShelfLayout
}

/** A config, and whether the reader ever chose its shelves. */
interface LoadedDashboardConfig extends StoredDashboardConfig {
  chosen: boolean
}

export const DEFAULT_SCROLLERS: readonly ScrollerConfig[] = [
  { id: '3', type: 'random', label: 'Discover Something New', enabled: true, order: 1, limit: 20, rows: 1 },
  { id: '2', type: 'recently-added', label: 'Recently Added', enabled: true, order: 2, limit: 20, rows: 1 },
  { id: '1', type: 'continue-reading', label: 'Continue Reading', enabled: true, order: 3, limit: 20, rows: 1 },
  { id: '5', type: 'continue-listening', label: 'Continue Listening', enabled: true, order: 4, limit: 20, rows: 1 },
  { id: '6', type: 'want-to-read', label: 'Want to Read', enabled: false, order: 5, limit: 20, rows: 1 },
  { id: '4', type: 'up-next-in-series', label: 'Up Next in Series', enabled: false, order: 6, limit: 20, rows: 1 },
]

// Persisted-only. Shelf headings and the type selector resolve their text from the active
// locale via useDashboardLabels(); these values just keep stored configs shaped as before.
export const SCROLLER_LABELS: Record<DashboardShelfType, string> = {
  'continue-reading': 'Continue Reading',
  'continue-listening': 'Continue Listening',
  'want-to-read': 'Want to Read',
  'up-next-in-series': 'Up Next in Series',
  'recently-added': 'Recently Added',
  random: 'Discover Something New',
  'smart-scope': 'Smart Scope',
  collection: 'Collection',
  discovery: 'Beyond your library',
}

/** Stored configs can name shelves this client no longer has; those are dropped on read and never written back. */
const VALID_SCROLLER_TYPES = new Set<DashboardShelfType>([...SCROLLER_TYPES, 'discovery'])

export function dashboardShelves(config: readonly ScrollerConfig[], discoveryEnabled: boolean): readonly ScrollerConfig[] {
  if (!discoveryEnabled) return config.filter((shelf) => shelf.type !== 'discovery')
  if (config.some((shelf) => shelf.type === 'discovery')) return config
  return [
    ...config,
    { id: 'discovery', type: 'discovery', label: SCROLLER_LABELS.discovery, enabled: true, order: config.length + 1, limit: 20, rows: 1 },
  ]
}

function cloneDefaultScrollers(): ScrollerConfig[] {
  return DEFAULT_SCROLLERS.map((scroller) => ({ ...scroller }))
}

function parseStoredScrollers(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value
  if (!value || typeof value !== 'object') return null

  const { scrollers } = value as { scrollers?: unknown }
  return Array.isArray(scrollers) ? scrollers : null
}

function normalizeShelfLayout(value: unknown): DashboardShelfLayout {
  return value === SHELF_LAYOUT.TWO_COLUMNS ? SHELF_LAYOUT.TWO_COLUMNS : SHELF_LAYOUT.WIDE
}

function normalizeBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value
  if (value === 'true') return true
  if (value === 'false') return false
  return fallback
}

function normalizePositiveNumber(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  if (typeof value === 'string') {
    const parsed = Number(value)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return fallback
}

function normalizeListId(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  if (typeof value === 'string') {
    const parsed = Number(value)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return undefined
}

function normalizeId(value: unknown, fallback: string): string {
  if (typeof value === 'string' && value.trim().length > 0) return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return fallback
}

function normalizeScroller(value: unknown, index: number): ScrollerConfig | null {
  if (!value || typeof value !== 'object') return null

  const raw = value as Partial<ScrollerConfig> & { type?: unknown }
  if (typeof raw.type !== 'string' || !VALID_SCROLLER_TYPES.has(raw.type as DashboardShelfType)) return null

  const type = raw.type as DashboardShelfType
  const label = typeof raw.label === 'string' && raw.label.trim().length > 0 ? raw.label.trim() : SCROLLER_LABELS[type]
  const listId = normalizeListId(shelfListId({ type, smartScopeId: raw.smartScopeId, collectionId: raw.collectionId }))

  return {
    id: normalizeId(raw.id, String(index + 1)),
    type,
    label,
    enabled: normalizeBoolean(raw.enabled, true),
    order: index + 1,
    limit: normalizePositiveNumber(raw.limit, 20),
    rows: normalizeShelfRows(raw.rows),
    ...listIdField(type, listId),
    ...(Number.isInteger(raw.after) && raw.after! >= 0 ? { after: raw.after } : {}),
  }
}

function normalizeScrollers(value: unknown): ScrollerConfig[] {
  const storedScrollers = parseStoredScrollers(value)
  if (!storedScrollers) return cloneDefaultScrollers()

  // Discovery has its own endpoint and takes no place in the library batch.
  let libraryShelves = 0
  let hasDiscovery = false
  const normalized = storedScrollers
    .map((scroller, index) => normalizeScroller(scroller, index))
    .filter((scroller): scroller is ScrollerConfig => scroller !== null)
    .filter((shelf) => {
      if (shelf.type !== 'discovery') return ++libraryShelves <= MAX_SCROLLERS
      if (hasDiscovery) return false
      hasDiscovery = true
      return true
    })
    .map((scroller, index) => ({ ...scroller, order: index + 1 }))

  return normalized.length > 0 ? normalized : cloneDefaultScrollers()
}

function loadConfig(): LoadedDashboardConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return { scrollers: cloneDefaultScrollers(), shelfLayout: DEFAULT_SHELF_LAYOUT, chosen: false }

    const parsed: unknown = JSON.parse(raw)
    const shelfLayout =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? normalizeShelfLayout((parsed as { shelfLayout?: unknown }).shelfLayout)
        : SHELF_LAYOUT.WIDE

    return { scrollers: normalizeScrollers(parsed), shelfLayout, chosen: parseStoredScrollers(parsed) !== null }
  } catch {
    return { scrollers: cloneDefaultScrollers(), shelfLayout: DEFAULT_SHELF_LAYOUT, chosen: false }
  }
}

function areScrollersEqual(left: ScrollerConfig[], right: ScrollerConfig[]): boolean {
  if (left.length !== right.length) return false
  return left.every((scroller, index) => {
    const other = right[index]
    if (!other) return false
    return (
      scroller.id === other.id &&
      scroller.type === other.type &&
      scroller.label === other.label &&
      scroller.enabled === other.enabled &&
      scroller.order === other.order &&
      scroller.limit === other.limit &&
      scroller.rows === other.rows &&
      scroller.smartScopeId === other.smartScopeId &&
      scroller.collectionId === other.collectionId &&
      scroller.after === other.after
    )
  })
}

// Module-level singletons - all callers share the same reactive state
const initialConfig = loadConfig()
const scrollers = ref<ScrollerConfig[]>(initialConfig.scrollers)
const shelfLayout = ref<DashboardShelfLayout>(initialConfig.shelfLayout)
const shelvesChosen = ref(initialConfig.chosen)
let hydratedUserId: number | undefined
let hydratedFromServer = false

export function useDashboardConfig() {
  const { user } = useAuth()
  const { isDemoRestrictedAccount } = usePermissions()
  const syncAcrossSessions = computed(() => !isDemoRestrictedAccount.value && user.value?.settings?.dashboardShelfConfig?.syncAcrossSessions === true)

  watch(
    () => [user.value?.id, user.value?.settings?.dashboardShelfConfig, isDemoRestrictedAccount.value] as const,
    ([userId, config, demoRestricted]) => {
      if (!demoRestricted && config?.syncAcrossSessions === true) {
        scrollers.value = normalizeScrollers(config.scrollers)
        shelfLayout.value = normalizeShelfLayout(config.shelfLayout)
        shelvesChosen.value = Array.isArray(config.scrollers)
      } else if (hydratedUserId !== userId || hydratedFromServer) {
        const local = loadConfig()
        scrollers.value = local.scrollers
        shelfLayout.value = local.shelfLayout
        shelvesChosen.value = local.chosen
      }
      hydratedUserId = userId
      hydratedFromServer = !demoRestricted && config?.syncAcrossSessions === true
    },
    { immediate: true, flush: 'sync' },
  )

  function save() {
    scrollers.value = normalizeScrollers(scrollers.value)
    shelfLayout.value = normalizeShelfLayout(shelfLayout.value)
    shelvesChosen.value = true
    if (syncAcrossSessions.value) return
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        scrollers: scrollers.value,
        shelfLayout: shelfLayout.value,
      } satisfies StoredDashboardConfig),
    )
  }

  function saveScrollers(newScrollers: ScrollerConfig[]) {
    scrollers.value = normalizeScrollers(newScrollers)
    save()
  }

  /** Saves the shelves as arranged, or with null gives them back to the defaults, which keep changing with what there is to show. */
  async function saveShelfSettings(newScrollers: ScrollerConfig[] | null, newShelfLayout: DashboardShelfLayout, sync = syncAcrossSessions.value) {
    sync = sync && !isDemoRestrictedAccount.value
    const nextScrollers = normalizeScrollers(newScrollers)
    const nextLayout = normalizeShelfLayout(newShelfLayout)
    if (sync || syncAcrossSessions.value) {
      const currentUser = user.value
      if (!currentUser) throw new Error('Sign in to sync dashboard shelves')
      const config: DashboardShelfConfig = {
        syncAcrossSessions: sync,
        ...(newScrollers === null ? {} : { scrollers: nextScrollers }),
        shelfLayout: nextLayout,
      }
      const response = await api('/api/v1/users/me/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings: { dashboardShelfConfig: config } }),
      })
      if (!response.ok) throw new Error(`Failed to save dashboard shelves: ${response.status}`)
      if (user.value?.id !== currentUser.id) return
      user.value = { ...user.value, settings: { ...user.value.settings, dashboardShelfConfig: config } }
    }
    if (newScrollers === null) {
      reset()
      shelfLayout.value = nextLayout
      if (nextLayout !== DEFAULT_SHELF_LAYOUT) localStorage.setItem(STORAGE_KEY, JSON.stringify({ shelfLayout: nextLayout }))
      return
    }
    scrollers.value = nextScrollers
    shelfLayout.value = nextLayout
    save()
  }

  function addScroller(type: ScrollerType) {
    scrollers.value = normalizeScrollers(scrollers.value)
    if (scrollers.value.filter((shelf) => shelf.type !== 'discovery').length >= MAX_SCROLLERS) return
    const maxId = Math.max(0, ...scrollers.value.map((s) => Number(s.id) || 0))
    scrollers.value.push({
      id: String(maxId + 1),
      type,
      label: SCROLLER_LABELS[type],
      enabled: true,
      order: scrollers.value.length + 1,
      limit: 20,
      rows: 1,
    })
    save()
  }

  /** Brings the shelves of one type in line with the lists there are: a renamed list renames its shelf, a list that is gone takes it along. */
  function reconcileListShelves(type: ListShelfType, lists: readonly ShelfList[]) {
    const names = new Map(lists.map((list) => [list.id, list.name.trim()]))
    const next = scrollers.value
      .flatMap((scroller) => {
        if (scroller.type !== type) return [scroller]
        const name = names.get(shelfListId(scroller) ?? 0)
        return name === undefined ? [] : [{ ...scroller, label: name || scroller.label }]
      })
      .map((scroller, index) => ({ ...scroller, order: index + 1 }))

    if (areScrollersEqual(scrollers.value, next)) return
    scrollers.value = next
    save()
  }

  function reset() {
    scrollers.value = cloneDefaultScrollers()
    shelfLayout.value = DEFAULT_SHELF_LAYOUT
    shelvesChosen.value = false
    localStorage.removeItem(STORAGE_KEY)
  }

  return {
    scrollers,
    shelfLayout,
    shelvesChosen,
    syncAcrossSessions,
    saveScrollers,
    saveShelfSettings,
    addScroller,
    reconcileListShelves,
    reset,
    MAX_SCROLLERS,
  }
}
