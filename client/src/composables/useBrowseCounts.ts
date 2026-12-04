import { ref } from 'vue'
import { api } from '@/lib/api'
import { createCoalescedFetch, createRequestGeneration } from '@/lib/async'
import type { BrowseCounts } from '@bookorbit/types'

const counts = ref<BrowseCounts | null>(null)
const session = createRequestGeneration()

const loadCounts = createCoalescedFetch(async (): Promise<void> => {
  const asked = session.current()
  try {
    const res = await api('/api/v1/browse-counts')
    if (!res.ok) return
    const next: BrowseCounts = await res.json()
    if (session.isCurrent(asked)) counts.value = next
  } catch {
    // Badges are supplementary; a failure leaves them as they were.
  }
})

export function resetBrowseCounts(): void {
  session.invalidate()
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

  return { counts, fetchCounts, refreshCounts }
}
