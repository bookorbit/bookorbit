import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import type { DiscoverSuggestion, DiscoverySource } from '@bookorbit/types'
import { isSequel, useDiscoveryFilters } from '../composables/useDiscoveryFilters'

vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: ref({ id: 3 }) }) }))

function suggestion(overrides: Partial<DiscoverSuggestion>): DiscoverSuggestion {
  return {
    workKey: overrides.title ?? 'w',
    title: 'Title',
    authors: [],
    narrators: [],
    links: [],
    coverShape: 'square',
    coverUrl: null,
    score: 1,
    reasons: [],
    sourceScores: {},
    ...overrides,
  }
}
const audio = suggestion({ title: 'Audio', rating: 4.6, links: [{ source: 'audible', id: 'B000000001', url: 'https://a' }] })
const book = suggestion({ title: 'Book', rating: 3.8, seriesIndex: '2', links: [{ source: 'goodreads', id: '1', url: 'https://g' }] })
const both = suggestion({
  title: 'Both',
  rating: 4.9,
  ratingSource: 'audible',
  ratings: [
    { source: 'audible', rating: 4.9 },
    { source: 'goodreads', rating: 4.2 },
  ],
  links: [...audio.links, ...book.links],
})

describe('Discover filters', () => {
  beforeEach(() => localStorage.clear())

  it('counts only a later book in a named series as a sequel', () => {
    expect(['2', '3.5', '10'].map((seriesIndex) => isSequel({ seriesIndex }))).toEqual([true, true, true])
    expect(['1', '1-3', '0.5', '', undefined].map((seriesIndex) => isSequel({ seriesIndex }))).toEqual([false, false, false, false, false])
  })

  it('narrows by format while both sites are on and clears every filter on reset', () => {
    const sources = ref<DiscoverySource[]>(['audible'])
    const { filters, formatShown, passes, active, reset } = useDiscoveryFilters(sources, ref([audio, book]))
    filters.value = { ...filters.value, format: 'book' }
    expect(formatShown.value).toBe(false)
    expect([audio, book].filter(passes)).toEqual([audio, book])
    sources.value = ['audible', 'goodreads']
    expect([audio, book].filter(passes)).toEqual([book])
    filters.value = { ...filters.value, format: 'all', skipSequels: true }
    expect([audio, book].filter(passes)).toEqual([audio])
    filters.value = { ...filters.value, minRatings: { audible: 4.5 } }
    expect(active.value).toBe(true)
    reset()
    expect(active.value).toBe(false)
    expect(JSON.parse(localStorage.getItem('bookorbit:3:discover-filters')!)).toEqual({
      format: 'all',
      ratingMatch: 'available',
      skipSequels: false,
    })
  })

  it('applies a previously saved cutoff to Goodreads by default and never borrows the other site’s score', async () => {
    localStorage.setItem('bookorbit:3:discover-filters', JSON.stringify({ format: 'audio', minRating: 4.5, skipSequels: false }))
    const sources = ref<DiscoverySource[]>(['audible', 'goodreads'])
    const { passes, minRatings, setMinRating } = useDiscoveryFilters(sources, ref([audio, book, both]))
    expect(minRatings.value).toEqual({ goodreads: 4.5 })
    expect([audio, book, both].filter(passes)).toEqual([audio])
    setMinRating('audible', 4.5)
    expect(minRatings.value).toEqual({ goodreads: 4.5, audible: 4.5 })
    await nextTick()
    expect(JSON.parse(localStorage.getItem('bookorbit:3:discover-filters')!)).toEqual({
      format: 'audio',
      minRatings: { goodreads: 4.5, audible: 4.5 },
      ratingMatch: 'available',
      skipSequels: false,
    })
  })

  it('checks only available scores by default and restores cutoffs when a site is reenabled', () => {
    localStorage.setItem('bookorbit:3:discover-filters', JSON.stringify({ format: 'all', minRating: 4.5, ratingSource: 'audible' }))
    const belowAudible = {
      ...both,
      ratings: [
        { source: 'audible' as const, rating: 4.4 },
        { source: 'goodreads' as const, rating: 4.3 },
      ],
    }
    const goodreadsOnly = { ...book, rating: 4.2 }
    const unrated = { ...audio, rating: undefined }
    const items = [audio, book, goodreadsOnly, both, belowAudible, unrated]
    const sources = ref<DiscoverySource[]>(['audible', 'goodreads'])
    const { minRatings, passes, setMinRating } = useDiscoveryFilters(sources, ref(items))
    expect(minRatings.value).toEqual({ audible: 4.5 })
    expect(items.filter(passes)).toEqual([audio, book, goodreadsOnly, both])
    setMinRating('goodreads', 4.2)
    expect(items.filter(passes)).toEqual([audio, goodreadsOnly, both])
    setMinRating('goodreads', 4.3)
    expect(items.filter(passes)).toEqual([audio])
    sources.value = ['goodreads']
    expect(items.filter(passes)).toEqual([belowAudible])
    sources.value = ['audible', 'goodreads']
    expect(items.filter(passes)).toEqual([audio])
    setMinRating('goodreads', 0)
    expect(items.filter(passes)).toEqual([audio, book, goodreadsOnly, both])
    setMinRating('audible', 0)
    expect(items.filter(passes)).toEqual(items)
  })

  it('infers available sources from loaded suggestions on older servers without guessing a score’s source', () => {
    const unlabelled = suggestion({ rating: 4.8, links: [...audio.links, ...book.links] })
    const { passes, ratingSources, setMinRating } = useDiscoveryFilters(ref([]), ref([audio, book, unlabelled]))
    setMinRating('goodreads', 3.5)
    expect(ratingSources.value).toEqual(['goodreads', 'audible'])
    expect([audio, book, unlabelled].filter(passes)).toEqual([audio, book])
  })
})
