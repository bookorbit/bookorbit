import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { ref } from 'vue'
import type { DiscoverSuggestion } from '@bookorbit/types'
import { i18n } from '@/i18n'
import DiscoveryCard from '../components/DiscoveryCard.vue'
import { discoveryCardLabel, type DiscoveryCardInfo } from '../lib/card-info'

vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: ref({ id: 1 }) }) }))
vi.mock('@/lib/api', () => ({ api: vi.fn<() => Promise<unknown>>() }))

const item: DiscoverSuggestion = {
  title: 'The Far Blue',
  workKey: 'far-blue',
  authors: ['Ada Stone', 'Bo Lake'],
  narrators: [],
  links: [{ source: 'audible', id: 'B000000001', url: 'https://www.audible.com/pd/B000000001' }],
  coverShape: 'square',
  coverUrl: null,
  rating: 4.25,
  score: 1,
  reasons: [],
  sourceScores: {},
  seriesName: 'Deep Water',
  seriesIndex: '2',
}
const t = i18n.global.t as (key: string, values?: Record<string, unknown>) => string

function card(info?: DiscoveryCardInfo, extra: Partial<DiscoverSuggestion> = {}, ratingAtRest = true) {
  return mount(DiscoveryCard, { props: { item: { ...item, ...extra }, ...(info ? { info } : {}), ratingAtRest } })
}

describe('Discover card info', () => {
  beforeEach(() => {
    i18n.global.locale.value = 'en'
  })

  it('reads every label choice the library grid offers from a suggestion', () => {
    expect(discoveryCardLabel(t, item, 'book-title')).toBe('The Far Blue')
    expect(discoveryCardLabel(t, item, 'author')).toBe('Ada Stone, Bo Lake')
    expect(discoveryCardLabel(t, item, 'series-title')).toBe('Deep Water')
    expect(discoveryCardLabel(t, item, 'series-title-position')).toBe('Deep Water #2')
    expect(discoveryCardLabel(t, { ...item, seriesName: undefined }, 'series-title-position')).toBe('')
    expect(discoveryCardLabel(t, item, 'hidden')).toBe('')
  })

  it('shows details on hover by default and keeps no rating on the cover unless asked', () => {
    const wrapper = card(undefined, {}, false)
    expect(wrapper.find('[data-testid="discover-card-details"]').text()).toContain('The Far Blue')
    expect(wrapper.find('[data-testid="discover-card-labels"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="discover-card-rating"]').exists()).toBe(false)
    expect(card().get('[data-testid="discover-card-rating"]').text()).toBe('4.3')
  })

  it('puts each site rating beside its icon in one chip, and the sites alone only for an unrated book', () => {
    const goodreadsLink = { source: 'goodreads' as const, id: '42', url: 'https://www.goodreads.com/book/show/42' }
    const both = mount(DiscoveryCard, {
      props: {
        item: {
          ...item,
          rating: 4.6,
          ratingSource: 'audible',
          links: [...item.links, goodreadsLink],
          ratings: [
            { source: 'audible', rating: 4.6, count: 2000 },
            { source: 'goodreads', rating: 4.1, count: 90000 },
          ],
        },
        ratingAtRest: true,
        showSources: true,
      },
    })
    const entries = both.findAll('[data-testid="discover-card-site-rating"]')
    expect(entries.map((entry) => [entry.text(), entry.get('img').attributes('src')])).toEqual([
      ['4.6', expect.stringContaining('audible')],
      ['4.1', expect.stringContaining('goodreads')],
    ])
    expect(both.find('[data-testid="discover-card-sources"]').exists()).toBe(false)
    const details = both.get('[data-testid="discover-card-details"]').text()
    expect(details).toContain('4.6 out of 5 on Audible')
    expect(details).toContain('4.1 out of 5 on Goodreads')
    expect(details).not.toContain('2,000')

    const oneSite = card()
    expect(oneSite.get('[data-testid="discover-card-rating"]').text()).toBe('4.3')
    expect(oneSite.find('[data-testid="discover-card-site-rating"]').exists()).toBe(false)

    const unrated = mount(DiscoveryCard, {
      props: { item: { ...item, rating: undefined, links: [...item.links, goodreadsLink] }, ratingAtRest: true, showSources: true },
    })
    expect(unrated.find('[data-testid="discover-card-rating"]').exists()).toBe(false)
    expect(unrated.findAll('[data-testid="discover-card-sources"] img')).toHaveLength(2)
  })

  it('puts the chosen lines below the cover, keeping a line a book has nothing for', () => {
    const wrapper = card({ mode: 'below-cover', primary: 'book-title', secondary: 'series-title-position' }, { seriesName: undefined })
    expect(wrapper.find('[data-testid="discover-card-details"]').exists()).toBe(false)
    const lines = wrapper.get('[data-testid="discover-card-labels"]').findAll(':scope > span')
    expect(lines.map((line) => line.text())).toEqual(['The Far Blue', ''])
    expect(lines.map((line) => line.classes('h-5') || line.classes('h-3.5'))).toEqual([true, true])
    expect(wrapper.get('button').text()).toContain('Ada Stone, Bo Lake')
    expect(wrapper.get('[data-testid="discover-card-rating"]').classes()).not.toContain('group-hover:opacity-0')
  })

  it('shows only the cover and its rating when card info is off, still naming the book for screen readers', () => {
    const wrapper = card({ mode: 'off', primary: 'book-title', secondary: 'author' })
    expect(wrapper.find('[data-testid="discover-card-details"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="discover-card-labels"]').exists()).toBe(false)
    expect(wrapper.get('.sr-only').text()).toContain('The Far Blue')
    expect(wrapper.find('[data-testid="discover-card-rating"]').exists()).toBe(true)
  })

  it('marks a requested and a saved book with named icons, and leaves the rating alone', () => {
    const wrapper = mount(DiscoveryCard, { props: { item: { ...item, saved: true }, requested: true, ratingAtRest: true } })
    const [requested, saved] = ['requested', 'saved'].map((mark) => wrapper.get(`[data-testid="discover-card-${mark}"]`))
    expect([requested!.attributes('title'), saved!.attributes('title')]).toEqual(['Requested', 'Saved'])
    expect(requested!.get('.sr-only').text()).toBe('Requested')
    expect(saved!.get('.sr-only').text()).toBe('Saved')
    expect(wrapper.get('[data-testid="discover-card-rating"]').text()).toBe('4.3')
    expect(card().find('[data-testid="discover-card-requested"]').exists()).toBe(false)
  })
})
