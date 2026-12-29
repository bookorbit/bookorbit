import { computed, ref, watch, type ComputedRef } from 'vue'
import type { OnItsWayWidgetData } from '@bookorbit/types'

import { useBookRequestProgress } from '@/features/book-requests/composables/useBookRequestProgress'
import { fetchOnItsWay } from '../api/dashboard-widget.api'

/**
 * The reader's requests on their way in, or null while there are none. The page reads it rather
 * than the card, because the card gives up its place when nothing is coming.
 */
export function useIncomingBooks(enabled: () => boolean): ComputedRef<OnItsWayWidgetData | null> {
  const data = ref<OnItsWayWidgetData | null>(null)

  async function load() {
    if (!enabled()) return
    try {
      data.value = await fetchOnItsWay()
    } catch {
      // The card is an extra: with no answer it stays away, and the next change asks again.
    }
  }

  watch(enabled, load, { immediate: true })
  useBookRequestProgress().onRequestsChanged(() => void load())
  return computed(() => (enabled() && data.value?.books.length ? data.value : null))
}
