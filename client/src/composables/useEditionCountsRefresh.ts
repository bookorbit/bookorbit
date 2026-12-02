import { onScopeDispose } from 'vue'
import { useBookEvents } from '@/features/book/composables/useBookEvents'
import { useCollections } from '@/features/collection/composables/useCollections'
import { useLibraries } from '@/features/library/composables/useLibraries'

const REFRESH_DEBOUNCE_MS = 500

/**
 * Re-reads the lists whose counts fold linked editions when books are linked or unlinked, which
 * changes those counts without adding or removing a book. Smart scopes are counted again with every
 * book change, see `useRefreshOnBookChanges`. Mount this once per app.
 */
export function useEditionCountsRefresh(): void {
  const { refreshLibraries } = useLibraries()
  const { refreshCollections } = useCollections()
  let timer: ReturnType<typeof setTimeout> | null = null

  const stop = useBookEvents().onBookLinksChanged(() => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      void refreshLibraries()
      void refreshCollections()
    }, REFRESH_DEBOUNCE_MS)
  })

  onScopeDispose(() => {
    stop()
    if (timer) clearTimeout(timer)
  })
}
