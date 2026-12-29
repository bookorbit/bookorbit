import { ref } from 'vue'
import type { BookDetail, BookQuery, BooksPage, LibraryStatsNarratorsResponse } from '@bookorbit/types'
import { api } from '@/lib/api'
import { fetchLibraryStats, libraryStatsUrl } from '../../library/composables/useLibraryStatsQuery'
import { lensBooksEndpoint, type StatisticsLensAddress } from '../lib/lens-address'

/** One book is enough to learn the total, and gives a narrator lens a book to read the name from. */
const SUMMARY_QUERY: BookQuery = { sort: [], pagination: { page: 0, size: 1 } }

/**
 * The narrator's name. A narrator link comes from the narrators card, whose answer for the same
 * libraries names it; a narrator that has since left the card's top ten is named by a book it reads.
 */
async function narratorName(narratorId: number, libraryIds: readonly number[], bookId: number | null): Promise<string | null> {
  try {
    const card = await fetchLibraryStats<LibraryStatsNarratorsResponse>(libraryStatsUrl('narrators', libraryIds))
    const listed = card.narrators.find((narrator) => narrator.id === narratorId)
    if (listed) return listed.name
  } catch {
    // Falls through to the book.
  }
  if (bookId === null) return null
  try {
    const res = await api(`/api/v1/books/${bookId}`)
    if (!res.ok) return null
    const detail = (await res.json()) as BookDetail
    return detail.audioMetadata?.narrators.find((narrator) => narrator.id === narratorId)?.name ?? null
  } catch {
    return null
  }
}

/**
 * What the header says about a lens before any search or filter narrows it: how many books it holds,
 * every linked edition counted, so the number matches the one clicked; and, for a narrator, the name.
 */
export function useLensSummary(address: StatisticsLensAddress | null) {
  const total = ref<number | null>(null)
  const narrator = ref<string | null>(null)
  let generation = 0

  async function load(): Promise<void> {
    if (!address) return
    const current = ++generation
    try {
      const res = await api(lensBooksEndpoint(address), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(SUMMARY_QUERY),
      })
      if (!res.ok) return
      const page = (await res.json()) as BooksPage
      if (current !== generation) return
      total.value = page.total
      const lens = address.lens
      if (lens.kind === 'narrator' && lens.narratorId !== null && narrator.value === null) {
        const name = await narratorName(lens.narratorId, address.libraryIds, page.items[0]?.id ?? null)
        if (current === generation) narrator.value = name
      }
    } catch {
      // The list reports its own failure; the header keeps what it had.
    }
  }

  return { total, narrator, load }
}
