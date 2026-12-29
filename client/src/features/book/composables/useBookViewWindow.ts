import { computed, getCurrentInstance, getCurrentScope, onActivated, onDeactivated, onScopeDispose, ref, watch, type Ref } from 'vue'
import { useElementSize, useWindowSize } from '@vueuse/core'
import { SHARED_VIEW_SCOPE, type ViewScopeId } from '@/lib/view-scope'
import {
  MAX_RANDOM_SORT_SEED,
  createRandomSortSeed,
  hasRandomSort,
  jumpBucketKindForSort,
  type GroupRule,
  type JumpBucket,
  type SortSpec,
} from '@bookorbit/types'
import { useRefreshOnBookChanges } from './useRefreshOnBookChanges'
import { useBookProgressRefresh } from './useBookProgressRefresh'
import { BOOK_WINDOW_BLOCK_SIZE, useBookWindow, type BookWindowQuery } from './useBookWindow'
import { useJumpBuckets } from './useJumpBuckets'
import { useJumpRailGutter } from './useJumpRailGutter'
import { DEFAULT_SORT, copySort } from '../lib/sort-defaults'

const LETTER_TEMPLATE = ['#', ...Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i))]
const MIN_TOTAL_FOR_RAIL = 50
const LIST_CHUNK = 100
const RAIL_SLOT_PX = 20
const RAIL_VERTICAL_FRACTION = 0.85
const RAIL_VERTICAL_PADDING_PX = 16
const RAIL_RESIZE_SETTLE_MS = 250

/** A positive entity id, or the shared scope of a page that lists no single entity. */
function isValidScopeId<Id extends ViewScopeId>(value: Id | null): value is Id {
  return value === SHARED_VIEW_SCOPE || (typeof value === 'number' && Number.isInteger(value) && value > 0)
}

/**
 * One-stop wiring for the three book browsing views: the placeholder window
 * (grid + table slots, list-mode contiguous prefix) plus the grid jump rail
 * (buckets, active bucket, scrubbing). Sort/filter/search changes reset the
 * window automatically through the query key; no manual reload watching.
 */
export function useBookViewWindow<Id extends ViewScopeId = number>(options: {
  scopeId: Ref<Id | null>
  /** Read inside a computed, so an endpoint that also depends on the host's own state follows it. */
  listEndpoint: (id: Id) => string
  bucketsEndpoint: (id: Id) => string
  viewMode: Ref<string>
  railEnabled?: Ref<boolean>
  railViewport?: Ref<HTMLElement | null>
  collapseEnabled?: Ref<boolean>
  /** Folds linked books into one card. Only the web views that show one title once ask for it. */
  collapseLinked?: boolean
  q?: Ref<string>
  enabled?: Ref<boolean>
  defaultSort?: SortSpec[]
}) {
  const filter = ref<GroupRule | undefined>(undefined)
  const sort = ref<SortSpec[]>(copySort(options.defaultSort ?? DEFAULT_SORT))

  // One shuffle per visit: the seed is minted here and travels with every page request, so
  // paging stays coherent while a reload, a different scope, or the shuffle button re-rolls it.
  const randomSeed = ref(createRandomSortSeed())
  const randomSortActive = computed(() => hasRandomSort(sort.value))

  function reshuffle() {
    const next = createRandomSortSeed()
    randomSeed.value = next === randomSeed.value ? (next + 1) % (MAX_RANDOM_SORT_SEED + 1) : next
  }

  // Registered before useBookWindow so a sort or scope change re-rolls the seed in the same flush
  // the window reads the query, rather than costing a second round trip.
  watch(randomSortActive, (active) => {
    if (active) reshuffle()
  })
  watch(options.scopeId, () => {
    reshuffle()
  })

  if (getCurrentInstance()) {
    let hasActivated = false
    onActivated(() => {
      if (hasActivated && randomSortActive.value) reshuffle()
      hasActivated = true
    })
  }

  const query = computed<BookWindowQuery>(() => ({
    sort: sort.value,
    ...(randomSortActive.value ? { randomSeed: randomSeed.value } : {}),
    ...(filter.value ? { filter: filter.value } : {}),
    ...(options.collapseEnabled?.value ? { collapseSeries: true } : {}),
    ...(options.collapseLinked ? { collapseLinked: true } : {}),
    ...(options.q?.value.trim() ? { q: options.q.value.trim() } : {}),
  }))

  const queryEnabled = computed(() => options.enabled?.value ?? true)
  const listEndpoint = computed(() =>
    queryEnabled.value && isValidScopeId(options.scopeId.value) ? options.listEndpoint(options.scopeId.value) : null,
  )
  const bucketsEndpoint = computed(() =>
    queryEnabled.value && isValidScopeId(options.scopeId.value) ? options.bucketsEndpoint(options.scopeId.value) : null,
  )

  const window = useBookWindow({ endpoint: listEndpoint, query })

  const firstVisibleIndex = ref(0)
  const { height: windowHeight } = useWindowSize()
  const fallbackRailViewport = ref<HTMLElement | null>(null)
  const { height: railViewportHeight } = useElementSize(options.railViewport ?? fallbackRailViewport)
  // The rail's height picks how many buckets to ask for, so every change is a request. A view
  // hidden by KeepAlive measures 0, which would ask again for a page nobody sees: keep the last
  // real height. A drag-resize changes it every few pixels: ask once it settles.
  const railHeight = ref(0)
  let railHeightTimer: ReturnType<typeof setTimeout> | null = null
  watch(
    railViewportHeight,
    (height) => {
      if (height <= 0) return
      if (railHeightTimer) clearTimeout(railHeightTimer)
      if (railHeight.value === 0) {
        railHeight.value = height
        return
      }
      railHeightTimer = setTimeout(() => {
        railHeightTimer = null
        railHeight.value = height
      }, RAIL_RESIZE_SETTLE_MS)
    },
    { immediate: true },
  )
  if (getCurrentScope()) {
    onScopeDispose(() => {
      if (railHeightTimer) clearTimeout(railHeightTimer)
    })
  }
  const railCapacity = computed(() => {
    const viewportHeight = railHeight.value || windowHeight.value
    const available = viewportHeight * RAIL_VERTICAL_FRACTION - RAIL_VERTICAL_PADDING_PX
    return Math.min(64, Math.max(8, Math.floor(available / RAIL_SLOT_PX)))
  })

  function handleFirstVisibleIndex(index: number) {
    firstVisibleIndex.value = index
  }

  function handleRange(startIndex: number, endIndex: number) {
    window.showRange(startIndex, endIndex)
  }

  const bucketKind = computed(() => jumpBucketKindForSort(sort.value))
  const primarySortField = computed(() => sort.value[0]?.field ?? 'title')
  const railModeActive = computed(() => options.viewMode.value === 'grid')
  const railEligible = computed(
    () => (options.railEnabled?.value ?? true) && bucketKind.value !== null && railModeActive.value && window.total.value >= MIN_TOTAL_FOR_RAIL,
  )

  const bucketsApi = useJumpBuckets({
    endpoint: bucketsEndpoint,
    query,
    enabled: railEligible,
    firstVisibleIndex,
    maxBuckets: railCapacity,
  })

  if (getCurrentInstance()) {
    let active = true
    let stale = false
    async function refreshOrder() {
      if (!active) {
        stale = true
        return
      }
      stale = false
      if (!listEndpoint.value) return
      window.reset()
      await bucketsApi.refresh()
    }
    useRefreshOnBookChanges(refreshOrder, false)
    onDeactivated(() => {
      active = false
    })
    onActivated(() => {
      active = true
      if (stale) void refreshOrder()
    })
  }

  useBookProgressRefresh(() => {
    window.reset()
    return bucketsApi.refresh()
  })

  const railVisible = computed(() => railEligible.value && bucketsApi.buckets.value.length >= 2)
  const activeBucketKey = computed(() => bucketsApi.activeBucket.value?.key ?? null)

  const letterTemplate = computed(() => {
    const dir = (sort.value[0] ?? { dir: 'asc' }).dir
    return dir === 'desc' ? [...LETTER_TEMPLATE].reverse() : LETTER_TEMPLATE
  })

  const { gutterReserved: railGutterReserved, releaseGutter: releaseRailGutter } = useJumpRailGutter(railVisible)

  let scrollToIndex: ((index: number) => void) | null = null

  function registerScroller(fn: ((index: number) => void) | null) {
    scrollToIndex = fn
  }

  function handleJump(bucket: JumpBucket) {
    scrollToIndex?.(bucket.index)
    window.showRange(bucket.index, bucket.index + BOOK_WINDOW_BLOCK_SIZE - 1, { immediate: true })
    firstVisibleIndex.value = bucket.index
  }

  // List mode keeps the sentinel-driven append feel by loading the next chunk
  // after the contiguous prefix.
  const hasMorePrefix = computed(() => window.initialized.value && window.contiguousPrefix.value.length < window.total.value)

  function loadMorePrefix() {
    const start = window.contiguousPrefix.value.length
    return window.ensureRange(start, start + LIST_CHUNK - 1)
  }

  return {
    ...window,
    filter,
    sort,
    query,
    randomSortActive,
    reshuffle,
    firstVisibleIndex,
    handleFirstVisibleIndex,
    handleRange,
    hasMorePrefix,
    loadMorePrefix,
    bucketKind,
    primarySortField,
    buckets: bucketsApi.buckets,
    temporalGranularity: bucketsApi.granularity,
    railCapacity,
    refreshBuckets: bucketsApi.refresh,
    railVisible,
    activeBucketKey,
    letterTemplate,
    railGutterReserved,
    releaseRailGutter,
    registerScroller,
    handleJump,
  }
}
