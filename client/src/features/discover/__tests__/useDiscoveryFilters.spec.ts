import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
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

describe('Discover filters', () => {
  beforeEach(() => localStorage.clear())

  it('counts only a later book in a named series as a sequel', () => {
    expect(['2', '3.5', '10'].map((seriesIndex) => isSequel({ seriesIndex }))).toEqual([true, true, true])
    expect(['1', '1-3', '0.5', '', undefined].map((seriesIndex) => isSequel({ seriesIndex }))).toEqual([false, false, false, false, false])
  })

  it('narrows by format only while both sites are on, and by rating and sequels always', () => {
    const sources = ref<DiscoverySource[]>(['audible'])
    const { filters, formatShown, passes, active, reset } = useDiscoveryFilters(sources)
    filters.value = { format: 'book', minRating: 0, skipSequels: false }
    expect(formatShown.value).toBe(false)
    expect([audio, book].filter(passes)).toEqual([audio, book])
    sources.value = ['audible', 'goodreads']
    expect([audio, book].filter(passes)).toEqual([book])
    filters.value = { format: 'all', minRating: 4, skipSequels: false }
    expect([audio, book].filter(passes)).toEqual([audio])
    filters.value = { format: 'all', minRating: 0, skipSequels: true }
    expect([audio, book].filter(passes)).toEqual([audio])
    expect(active.value).toBe(true)
    reset()
    expect(active.value).toBe(false)
    expect(JSON.parse(localStorage.getItem('bookorbit:3:discover-filters')!)).toEqual({ format: 'all', minRating: 0, skipSequels: false })
  })
})
