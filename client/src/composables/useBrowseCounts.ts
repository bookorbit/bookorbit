import { computed, ref } from 'vue'
import { api } from '@/lib/api'
import { createCoalescedFetch, createRequestGeneration } from '@/lib/async'
import { storage } from '@/services/storage'
import type { BrowseCounts } from '@bookorbit/types'

const HAS_MAGAZINES_KEY = 'bookorbit:hasMagazines'

const counts = ref<BrowseCounts | null>(null)
const session = createRequestGeneration()

// Remembered from the last visit, so the sidebar's Magazines row is there from the first paint and
// does not push the rows below it down once the counts arrive.
const hasMagazines = computed(() => (counts.value ? (counts.value.magazines ?? 0) > 0 : storage.get<unknown>(HAS_MAGAZINES_KEY, false) === true))

const loadCounts = createCoalescedFetch(async (): Promise<void> => {
  const asked = session.current()
  try {
    const res = await api('/api/v1/browse-counts')
    if (!res.ok) return
    const next: BrowseCounts = await res.json()
    if (!session.isCurrent(asked)) return
    counts.value = next
    storage.set(HAS_MAGAZINES_KEY, hasMagazines.value)
  } catch {
    // Badges are supplementary; a failure leaves them as they were.
  }
})

export function resetBrowseCounts(): void {
  session.invalidate()
  storage.remove(HAS_MAGAZINES_KEY)
  counts.value = null
  loadCounts.clear()
}

/**
 * Totals behind the sidebar Browse badges. Loaded once and kept; `useSidebarDataSync` reads them again
 * as books change. The badges stay hidden until a first load succeeds.
 */
export function useBrowseCounts() {
  async function fetchCounts(): Promise<void> {
    if (!counts.value) await loadCounts()
  }

  /** Counts again, after any request already on its way: that one may have been counted before the change. */
  async function refreshCounts(): Promise<void> {
    const asked = session.current()
    if (loadCounts.inFlight()) await loadCounts()
    if (session.isCurrent(asked)) await loadCounts()
  }

  return { counts, hasMagazines, fetchCounts, refreshCounts }
}
