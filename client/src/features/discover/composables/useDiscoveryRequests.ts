import { computed, onActivated, ref, shallowRef, watch, type Ref } from 'vue'
import {
  BOOK_REQUEST_MEDIA_KINDS,
  Permission,
  type BookRequestAvailability,
  type BookRequestAvailabilityQuery,
  type BookRequestItem,
  type DiscoverSuggestion,
} from '@bookorbit/types'
import { useAuth } from '@/features/auth/composables/useAuth'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { followedRequests, type FollowedRequest } from '@/features/book-requests/followedRequest'
import { useBookRequestVisibility } from '@/features/book-requests/composables/useBookRequestVisibility'
import { api } from '@/lib/api'

/** Whether a Discover suggestion may be handed to Book Requests: the permission, and the reader not hiding Requests. */
export function useCanRequestFromDiscovery() {
  const { hasPermission } = usePermissions()
  const { showBookRequests } = useBookRequestVisibility()
  return computed(() => hasPermission(Permission.BookRequestAccess) && showBookRequests.value)
}

/** The lookup takes 50 questions, and each book is asked about once per format. */
const WORKS_PER_LOOKUP = Math.floor(50 / BOOK_REQUEST_MEDIA_KINDS.length)

/**
 * Which of these books are already asked for. `requested` marks the cards; `requestsFor` gives the
 * reader's own requests for one book, so its sheet can say how they are going.
 */
export function useDiscoveryRequests(suggestions: Ref<DiscoverSuggestion[]>, canRequest: Ref<boolean>) {
  const { user } = useAuth()
  const requested = shallowRef(new Set<string>())
  const followed = shallowRef(new Map<string, FollowedRequest[]>())
  const checked = new Set<string>()
  /** Counts returns to a kept page, where a request may have been made or settled in the meantime. */
  const returns = ref(0)
  onActivated(() => {
    if (checked.size) returns.value++
  })

  watch(
    [suggestions, () => canRequest.value && user.value?.id, returns],
    async ([books, reader, returned], [, previousReader, previousReturn], onCleanup) => {
      if (!reader || reader !== previousReader) {
        checked.clear()
        requested.value = new Set()
        followed.value = new Map()
      } else if (returned !== previousReturn) checked.clear()
      if (!reader) return
      const pending = books.filter((book) => !checked.has(book.workKey))
      const controller = new AbortController()
      onCleanup(() => controller.abort())
      for (let start = 0; start < pending.length; start += WORKS_PER_LOOKUP) {
        if (!(await look(pending.slice(start, start + WORKS_PER_LOOKUP), controller.signal))) return
      }
    },
    { immediate: true },
  )

  /** Request badges are optional, so a failed lookup leaves the shelf usable and is asked again later. */
  async function look(books: DiscoverSuggestion[], signal: AbortSignal): Promise<boolean> {
    const items: BookRequestAvailabilityQuery[] = books.flatMap((book) =>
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
        signal,
      })
      if (!response.ok) return false
      const matches = (await response.json()) as BookRequestAvailability[]
      if (signal.aborted || matches.length !== items.length) return false
      const next = new Set(requested.value)
      const mine = new Map(followed.value)
      books.forEach((book, index) => {
        const answers = matches.slice(index * BOOK_REQUEST_MEDIA_KINDS.length)
        const own = BOOK_REQUEST_MEDIA_KINDS.flatMap((mediaKind, offset) => {
          const { existingRequestId: id, existingRequestStatus: status, alreadySubscribed, ownedBookId } = answers[offset]!
          if (id !== null && status !== null && alreadySubscribed) return [{ id, mediaKind, status }]
          // A finished request no longer answers the lookup. The one followed here has arrived, and still leads to its book.
          const arrived = ownedBookId !== null && followed.value.get(book.workKey)?.find((request) => request.mediaKind === mediaKind)
          return arrived ? [{ ...arrived, status: 'available' as const }] : []
        })
        checked.add(book.workKey)
        next.delete(book.workKey)
        if (BOOK_REQUEST_MEDIA_KINDS.some((_, offset) => answers[offset]!.existingRequestId != null)) next.add(book.workKey)
        mine.delete(book.workKey)
        if (own.length) mine.set(book.workKey, own)
      })
      requested.value = next
      followed.value = mine
      return true
    } catch {
      return false
    }
  }

  function requestsFor(book: DiscoverSuggestion | null): FollowedRequest[] {
    return (book && followed.value.get(book.workKey)) ?? []
  }

  /** A request just made from the sheet, shown at once rather than after the next lookup. */
  function markRequested(book: DiscoverSuggestion, made: BookRequestItem[]) {
    const added = followedRequests(made)
    const kept = requestsFor(book).filter((request) => !added.some((other) => other.mediaKind === request.mediaKind))
    checked.add(book.workKey)
    requested.value = new Set(requested.value).add(book.workKey)
    followed.value = new Map(followed.value).set(book.workKey, [...kept, ...added])
  }

  return { requested, requestsFor, markRequested }
}
