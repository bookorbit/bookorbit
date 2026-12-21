import { computed, shallowRef, watch, type Ref } from 'vue'
import {
  BOOK_REQUEST_MEDIA_KINDS,
  Permission,
  type BookRequestAvailability,
  type BookRequestAvailabilityQuery,
  type DiscoverSuggestion,
} from '@bookorbit/types'
import { useAuth } from '@/features/auth/composables/useAuth'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { useBookRequestVisibility } from '@/features/book-requests/composables/useBookRequestVisibility'
import { api } from '@/lib/api'

/** Whether a Discover suggestion may be handed to Book Requests: the permission, and the reader not hiding Requests. */
export function useCanRequestFromDiscovery() {
  const { hasPermission } = usePermissions()
  const { showBookRequests } = useBookRequestVisibility()
  return computed(() => hasPermission(Permission.BookRequestAccess) && showBookRequests.value)
}

export function useDiscoveryRequests(suggestions: Ref<DiscoverSuggestion[]>, canRequest: Ref<boolean>) {
  const { user } = useAuth()
  const requested = shallowRef(new Set<string>())
  const checked = new Set<string>()
  watch([suggestions, () => canRequest.value && user.value?.id], async ([books, reader], previous, onCleanup) => {
    if (!reader || reader !== previous[1]) {
      checked.clear()
      requested.value = new Set()
    }
    if (!reader) return
    const pending = books.filter((book) => !checked.has(book.workKey))
    if (!pending.length) return
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    const items: BookRequestAvailabilityQuery[] = pending.flatMap((book) =>
      BOOK_REQUEST_MEDIA_KINDS.map((mediaKind) => ({
        title: book.title.slice(0, 500),
        author: book.authors[0]?.slice(0, 255),
        mediaKind,
        providerKey: book.links[0]?.source,
        providerId: book.links[0]?.id,
      })),
    )
    try {
      const response = await api('/api/v1/book-requests/availability', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items }),
        signal: controller.signal,
      })
      if (!response.ok) return
      const matches = (await response.json()) as BookRequestAvailability[]
      if (controller.signal.aborted || matches.length !== items.length) return
      const next = new Set(requested.value)
      pending.forEach((book, index) => {
        checked.add(book.workKey)
        const start = index * BOOK_REQUEST_MEDIA_KINDS.length
        if (BOOK_REQUEST_MEDIA_KINDS.some((_, offset) => matches[start + offset]?.existingRequestId != null)) {
          next.add(book.workKey)
        }
      })
      requested.value = next
    } catch {
      // Request badges are optional. A failed lookup should leave the shelf usable.
    }
  })
  return requested
}
