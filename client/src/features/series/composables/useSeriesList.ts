import { computed, ref, watch } from 'vue'

import type { SeriesFacets, SeriesKind, SeriesPage, SeriesSummary } from '@bookorbit/types'
import { titleOrderEpoch } from '@/composables/useTitleOrderPreference'
import { fetchSeries } from '../api/series'
import type { CompletionStatus, SeriesListSort, SortDirection } from '../types/series'

const PAGE_SIZE = 50
/** The server's largest page, so refreshing a long list takes few requests. */
const REFRESH_PAGE_SIZE = 100

const EMPTY_FACETS: SeriesFacets = { all: 0, notStarted: 0, inProgress: 0, complete: 0, hasGaps: 0 }

/**
 * `kind` says which kind of series to list, read before each request; null or none lists both, which is
 * all a server without magazines understands.
 */
export function useSeriesList(kind: () => SeriesKind | null = () => null) {
  const items = ref<SeriesSummary[]>([])
  const total = ref(0)
  const facets = ref<SeriesFacets>({ ...EMPTY_FACETS })
  const loading = ref(false)
  const error = ref<string | null>(null)

  const q = ref('')
  const sort = ref<SeriesListSort>('name')
  const order = ref<SortDirection>('asc')
  const libraryId = ref<number | null>(null)
  const completionStatus = ref<CompletionStatus | null>(null)
  const author = ref<string | null>(null)

  const page = ref(0)
  const hasMore = computed(() => items.value.length < total.value)

  let requestToken = 0

  function fetchPage(requestPage: number, size: number): Promise<SeriesPage> {
    return fetchSeries({
      q: q.value.trim() || undefined,
      page: requestPage,
      size,
      sort: sort.value,
      order: order.value,
      libraryId: libraryId.value,
      completionStatus: completionStatus.value,
      author: author.value?.trim() || undefined,
      kind: kind() ?? undefined,
    })
  }

  async function load(reset = false): Promise<void> {
    if (!reset && loading.value) return
    if (!reset && !hasMore.value) return

    const token = ++requestToken
    loading.value = true
    error.value = null

    const requestPage = reset ? 0 : page.value
    if (reset) {
      page.value = 0
      items.value = []
    }

    try {
      const data = await fetchPage(requestPage, PAGE_SIZE)
      if (token !== requestToken) return

      items.value = reset ? data.items : [...items.value, ...data.items]
      total.value = data.total
      facets.value = data.facets ?? { ...EMPTY_FACETS }
      page.value = requestPage + 1
    } catch (err) {
      if (token !== requestToken) return
      error.value = err instanceof Error ? err.message : 'Failed to load series'
    } finally {
      if (token === requestToken) loading.value = false
    }
  }

  /**
   * Reads the rows on screen again and swaps them in one step, so a list someone comes back to is true
   * without flashing empty or losing its place. A failure leaves the rows as they were. False when the
   * rows on screen are still the old ones.
   */
  async function refresh(): Promise<boolean> {
    if (loading.value) return false
    const token = ++requestToken
    const wanted = Math.max(items.value.length, PAGE_SIZE)
    const rows: SeriesSummary[] = []
    try {
      let data: SeriesPage
      let requestPage = 0
      do {
        data = await fetchPage(requestPage++, REFRESH_PAGE_SIZE)
        if (token !== requestToken) return false
        rows.push(...data.items)
      } while (data.items.length === REFRESH_PAGE_SIZE && rows.length < wanted)
      items.value = rows
      total.value = data.total
      facets.value = data.facets ?? { ...EMPTY_FACETS }
      page.value = Math.ceil(rows.length / PAGE_SIZE)
      error.value = null
      return true
    } catch {
      return false
    }
  }

  // Series are ordered by Sort Name or by name according to the reader's Title order, so a new mode starts the list over.
  watch(titleOrderEpoch, () => {
    void load(true)
  })

  return {
    items,
    total,
    facets,
    loading,
    error,
    hasMore,
    q,
    sort,
    order,
    libraryId,
    completionStatus,
    author,
    load,
    refresh,
  }
}
