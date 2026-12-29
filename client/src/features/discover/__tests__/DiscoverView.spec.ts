import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { Permission, type DiscoverSuggestion, type DiscoveryHiddenWork } from '@bookorbit/types'
import { i18n } from '@/i18n'
import DiscoverView from '../views/DiscoverView.vue'
import { forgetDiscoveryShelves } from '../composables/useDiscovery'
import { toWork } from '../lib/works'
import { useDisplaySettings } from '@/composables/useDisplaySettings'

const mocks = vi.hoisted(() => ({
  toast: vi.fn<(message: string, options?: unknown) => void>(),
  error: vi.fn<(message: string) => void>(),
  api: vi.fn<(url: string, options?: RequestInit) => Promise<unknown>>(),
}))
const user = ref<{ id: number; permissions: Permission[]; settings: Record<string, boolean> }>({ id: 7, permissions: [], settings: {} })
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user }) }))
vi.mock('vue-sonner', () => ({ toast: Object.assign(mocks.toast, { error: mocks.error }) }))
vi.mock('@/lib/api', () => ({ api: mocks.api }))

const stubs = {
  ConfirmDialog: {
    props: ['open', 'description'],
    emits: ['cancel', 'confirm'],
    template: '<div v-if="open"><p>{{ description }}</p><button class="confirm" @click="$emit(\'confirm\')"/></div>',
  },
  Sheet: { props: ['open'], template: '<div v-if="open" data-testid="sheet"><slot /></div>' },
  SheetContent: { template: '<div><slot/></div>' },
  SheetTitle: { template: '<h3><slot/></h3>' },
  SheetDescription: true,
  SheetHeader: { template: '<div><slot/></div>' },
  DiscoverSeedPicker: { props: ['choice'], template: '<div data-testid="picker">{{ JSON.stringify(choice) }}</div>' },
}

function suggestion(title: string, overrides: Partial<DiscoverSuggestion> = {}): DiscoverSuggestion {
  return {
    title,
    workKey: title.toLowerCase(),
    authors: ['Robin Lake'],
    narrators: [],
    links: [{ source: 'audible', id: 'B000000001', url: 'https://www.audible.com/pd/B000000001' }],
    coverShape: 'square',
    coverUrl: null,
    score: 1,
    reasons: [{ kind: 'library', bookId: 4, title: 'First' }],
    sourceScores: { audible: 1 },
    ...overrides,
  }
}
const opener = suggestion('Opener', { seriesName: 'Run', seriesIndex: '1', rating: 4.5 })
const sequel = suggestion('Sequel', { seriesName: 'Run', seriesIndex: '2', rating: 4.1 })
const response = (value: unknown) => ({ ok: true, json: async () => value })
const empty = { ok: true, status: 204, json: async () => ({}) }
let status: Record<string, unknown>
let routes: Record<string, unknown>

function calls(method?: string) {
  return mocks.api.mock.calls
    .filter(([, init]) => (init?.method ?? 'GET') === (method ?? 'GET'))
    .map(([url, init]) => [url, init?.body ? JSON.parse(String(init.body)) : undefined])
}

async function open(path: string, attachTo?: HTMLElement) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/discover', name: 'discover', component: DiscoverView },
      { path: '/requests', name: 'book-requests', component: { render: () => null } },
      { path: '/book/:id', name: 'book-detail', component: { render: () => null } },
    ],
  })
  await router.push(path)
  const wrapper = mount(defineComponent({ render: () => h(RouterView) }), { attachTo, global: { plugins: [router], stubs } })
  await flushPromises()
  return { wrapper, router }
}

enableAutoUnmount(afterEach)

describe('Discover page', () => {
  beforeEach(() => {
    i18n.global.locale.value = 'en'
    localStorage.clear()
    forgetDiscoveryShelves()
    user.value = { id: 7, permissions: [Permission.DiscoverExternal], settings: { discoveryAcknowledged: true } }
    mocks.toast.mockClear()
    mocks.error.mockClear()
    status = { enabled: true, book: true, dashboard: true, sources: ['audible'] }
    routes = {}
    mocks.api.mockReset().mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method && init.method !== 'GET') return empty
      if (url === '/api/v1/discover/status') return response(status)
      const key = Object.keys(routes).find((prefix) => url.startsWith(prefix))
      return key ? response(routes[key]) : response([])
    })
  })

  it('says Discover is off instead of showing tabs, and shows Coming soon only while Audible is on', async () => {
    status = { enabled: false, sources: [] }
    const off = await open('/discover')
    expect(off.wrapper.text()).toContain('Discover is turned off')
    expect(off.wrapper.find('[role="tablist"]').exists()).toBe(false)
    off.wrapper.unmount()

    forgetDiscoveryShelves()
    status = { enabled: true, sources: ['goodreads'] }
    const goodreads = await open('/discover?tab=soon')
    expect(goodreads.wrapper.findAll('[role="tab"]').map((tab) => tab.text())).toEqual(['For you', 'Saved', 'Hidden'])
    expect(goodreads.router.currentRoute.value.query.tab).toBe('for-you')
    goodreads.wrapper.unmount()

    forgetDiscoveryShelves()
    status = { enabled: true, sources: ['audible', 'goodreads'] }
    const both = await open('/discover')
    expect(both.wrapper.findAll('[role="tab"]').map((tab) => tab.text())).toEqual(['For you', 'Saved', 'Coming soon', 'Hidden'])
    expect(both.wrapper.find('[role="group"][aria-label="Format"]').exists()).toBe(true)
  })

  it('looks up chosen books at once, filters what loaded and saves, pivots and sets a book aside from the sheet', async () => {
    routes['/api/v1/discover/picked/4,2'] = { suggestions: [opener, sequel], outcome: 'ok', partial: false }
    const { wrapper, router } = await open('/discover?from=books:4,2')
    expect(calls()).toContainEqual(['/api/v1/discover/picked/4,2', undefined])
    expect(wrapper.get('[data-testid="picker"]').text()).toContain('"ids":[4,2]')
    expect(wrapper.findAll('[data-work-key]').map((card) => card.attributes('data-work-key'))).toEqual(['opener', 'sequel'])

    const skip = wrapper.findAll('button').find((button) => button.text() === 'Skip later books in a series')!
    await skip.trigger('click')
    expect(wrapper.findAll('[data-work-key]').map((card) => card.attributes('data-work-key'))).toEqual(['opener'])
    expect(wrapper.text()).toContain('Showing 1 of 2 loaded suggestions.')

    await wrapper.get('[data-work-key="opener"] button.group').trigger('click')
    expect(wrapper.findAll('[data-testid="discover-sheet-rating"] .sr-only').map((cell) => cell.text())).toEqual(['4.5 out of 5 on Audible'])
    const save = wrapper.findAll('[data-testid="sheet"] button').find((button) => button.text() === 'Save for later')!
    await save.trigger('click')
    await flushPromises()
    expect(calls('PUT')).toContainEqual(['/api/v1/discover/saved', { workKey: 'opener', saved: true, work: toWork(opener) }])
    expect(wrapper.find('[data-work-key="opener"] [data-testid="discover-card-saved"]').exists()).toBe(true)
    expect(save.text()).toBe('Saved')

    const setAside = wrapper.get('[data-testid="sheet"] button[aria-label="Stop suggesting books because of First"]')
    await setAside.trigger('click')
    await flushPromises()
    expect(calls('PUT')).toContainEqual(['/api/v1/discover/seed-exclusion', { bookId: 4, excluded: true }])
    expect(wrapper.find('[data-work-key="opener"]').exists()).toBe(false)

    await wrapper.get('[data-testid="sheet"] button[aria-pressed]').trigger('click')
    const more = wrapper.findAll('[data-testid="sheet"] button').find((button) => button.text() === 'More like this')!
    await more.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toMatchObject({ from: 'like:audible:B000000001', title: 'Opener', author: 'Robin Lake', tab: 'for-you' })
    expect(calls().map(([url]) => url)).toContain('/api/v1/discover/like/audible/B000000001?title=Opener&author=Robin+Lake')
  })

  it('follows the library grid card settings and keeps each rating on the cover', async () => {
    const settings = useDisplaySettings()
    settings.cardInfoMode.value = 'below-cover'
    settings.gridCardPrimaryLabel.value = 'author'
    settings.gridCardSecondaryLabel.value = 'series-title-position'
    try {
      routes['/api/v1/discover/library'] = { suggestions: [opener], outcome: 'ok', partial: false }
      const { wrapper } = await open('/discover')
      const card = wrapper.get('[data-work-key="opener"]')
      expect(card.get('[data-testid="discover-card-labels"]').text()).toBe('Robin LakeRun #1')
      expect(card.find('[data-testid="discover-card-details"]').exists()).toBe(false)
      expect(card.get('[data-testid="discover-card-rating"]').text()).toBe('4.5')
    } finally {
      settings.cardInfoMode.value = 'hover-overlay'
      settings.gridCardPrimaryLabel.value = 'hidden'
      settings.gridCardSecondaryLabel.value = 'hidden'
    }
  })

  it('offers three ways to combine slider cutoffs and uses ratings found on later pages', async () => {
    status = { enabled: true, sources: ['audible', 'goodreads'] }
    const audible = suggestion('Charlotte’s Web', { rating: 4.9, ratingSource: 'audible' })
    const goodreads = suggestion(audible.title, {
      rating: 4.2,
      ratingSource: 'goodreads',
      links: [{ source: 'goodreads', id: '42', url: 'https://www.goodreads.com/book/show/42' }],
    })
    routes['/api/v1/discover/library?cached=true'] = { suggestions: [audible, opener], outcome: 'ok', partial: false, nextCursor: 'next' }
    routes['/api/v1/discover/library?cursor=next'] = { suggestions: [goodreads], outcome: 'ok', partial: false }
    const { wrapper } = await open('/discover', document.body)
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Audiobooks')!
      .trigger('click')
    const trigger = wrapper.get('button[aria-haspopup="dialog"]')
    expect(trigger.text()).toBe('Any rating')
    await trigger.trigger('click')
    await flushPromises()
    expect(trigger.attributes('aria-expanded')).toBe('true')
    const panel = new DOMWrapper(document.body).get('[role="dialog"][aria-label="Minimum rating"]')
    const sliders = panel.findAll<HTMLInputElement>('input[type="range"]')
    expect(sliders.map((slider) => slider.element.labels?.[0]?.textContent)).toEqual(['Goodreads', 'Audible'])
    for (const slider of sliders) {
      expect(slider.element.min).toBe('0')
      expect(slider.element.max).toBe('5')
      expect(slider.element.step).toBe('0.1')
      expect(slider.attributes('aria-valuetext')).toBe('Any rating')
    }
    const [goodreadsSlider, audibleSlider] = sliders
    await goodreadsSlider!.setValue('4')
    await audibleSlider!.setValue('4.5')
    expect(trigger.text()).toBe('Goodreads 4.0+, Audible 4.5+')
    const match = panel.get<HTMLSelectElement>('select')
    expect(match.element.value).toBe('available')
    expect(wrapper.findAll('[data-work-key]')).toHaveLength(2)
    await match.setValue('all')
    expect(wrapper.findAll('[data-work-key]')).toHaveLength(0)
    expect(calls().map(([url]) => url)).toEqual(['/api/v1/discover/status', '/api/v1/discover/saved/count', '/api/v1/discover/library?cached=true'])

    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'More suggestions')!
      .trigger('click')
    await flushPromises()
    const card = wrapper.get(`[data-work-key="${audible.workKey}"]`)
    expect(card.findAll('[data-testid="discover-card-site-rating"]').map((score) => score.text())).toEqual(['4.9', '4.2'])
    expect(wrapper.find('[data-work-key="opener"]').exists()).toBe(false)

    await goodreadsSlider!.setValue('4.3')
    expect(wrapper.findAll('[data-work-key]')).toHaveLength(0)
    expect(goodreadsSlider!.attributes('aria-valuetext')).toBe('4.3+')
    await match.setValue('available')
    expect(wrapper.findAll('[data-work-key]').map((entry) => entry.attributes('data-work-key'))).toEqual(['opener'])
    await match.setValue('any')
    expect(wrapper.findAll('[data-work-key]')).toHaveLength(2)
    await goodreadsSlider!.setValue('0')
    expect(wrapper.findAll('[data-work-key]')).toHaveLength(2)
    expect(trigger.text()).toBe('Audible 4.5+')
    await flushPromises()
    expect(JSON.parse(localStorage.getItem('bookorbit:7:discover-filters')!)).toMatchObject({ ratingMatch: 'any' })
  })

  it('gives each site its own rating in the sheet and lifts the blurb’s capitals into a label', async () => {
    const both = suggestion('Both', {
      rating: 4.6,
      ratingSource: 'audible',
      links: [...opener.links, { source: 'goodreads', id: '42', url: 'https://www.goodreads.com/book/show/42' }],
      ratings: [
        { source: 'audible', rating: 4.6, count: 2000 },
        { source: 'goodreads', rating: 4.1, count: 90000 },
      ],
      durationSeconds: 56340,
      releaseDate: '2026-09-15',
      description: '#1 NEW YORK TIMES BESTSELLER This emotionally devastating novel',
    })
    routes['/api/v1/discover/library'] = { suggestions: [both], outcome: 'ok', partial: false }
    const { wrapper } = await open('/discover')
    await wrapper.get('[data-work-key="both"] button.group').trigger('click')
    expect(wrapper.findAll('[data-testid="discover-sheet-rating"] .sr-only').map((cell) => cell.text())).toEqual([
      '4.6 out of 5 on Audible, 2,000 ratings',
      '4.1 out of 5 on Goodreads, 90,000 ratings',
    ])
    expect(wrapper.get('[data-testid="discover-sheet-facts"]').text()).toContain('15h 39mListening time')
    expect(wrapper.get('[data-testid="discover-sheet-tagline"]').text()).toBe('#1 NEW YORK TIMES BESTSELLER')
    expect(wrapper.get('[data-testid="sheet"]').text()).toContain('This emotionally devastating novel')
    expect(wrapper.get('[data-testid="discover-sheet-release"]').text()).toBe('Released Sep 15, 2026')
    expect(wrapper.findAll('[data-testid="sheet"] a').map((link) => [link.text(), link.attributes('aria-label') ?? null])).toEqual([
      ['Read more on Audible', null],
      ['Audible', 'View on Audible'],
      ['Goodreads', 'View on Goodreads'],
    ])
  })

  it('waits to be asked before looking up your reading, and opens on saved answers', async () => {
    routes['/api/v1/discover/library'] = { suggestions: [opener], outcome: 'ok', partial: false }
    const { wrapper } = await open('/discover')
    expect(calls().map(([url]) => url)).toEqual(['/api/v1/discover/status', '/api/v1/discover/saved/count', '/api/v1/discover/library?cached=true'])
    expect(wrapper.find('[data-work-key="opener"]').exists()).toBe(true)
  })

  it('lists hidden books, names and set-aside books, and restores each', async () => {
    const hidden: DiscoveryHiddenWork = { ...toWork(opener), reason: 'read', hiddenAt: '2026-12-01T00:00:00.000Z' }
    routes['/api/v1/discover/hidden'] = { works: [hidden] }
    routes['/api/v1/discover/mutes'] = [{ kind: 'series', name: 'Run' }]
    routes['/api/v1/discover/seed-exclusions'] = [{ bookId: 4, title: 'First', author: 'Ann' }]
    const { wrapper } = await open('/discover?tab=hidden')
    expect(wrapper.get('[data-testid="discover-hidden-row"]').text()).toContain('Already read')

    await wrapper.get('button[aria-label="Show Opener again"]').trigger('click')
    await wrapper.get('button[aria-label="Show Run again"]').trigger('click')
    await wrapper.get('button[aria-label="Use First for suggestions again"]').trigger('click')
    await flushPromises()
    expect(calls('PUT')).toEqual([
      ['/api/v1/discover/dismissal', { workKey: 'opener', dismissed: false }],
      ['/api/v1/discover/mute', { kind: 'series', name: 'Run', muted: false }],
      ['/api/v1/discover/seed-exclusion', { bookId: 4, excluded: false }],
    ])
    expect(wrapper.text()).toContain('No hidden books.')
    expect(wrapper.text()).toContain('No hidden authors or series.')
    expect(wrapper.text()).toContain('Every book you liked can lead to suggestions.')
  })

  it('shows saved books and drops one when it is unsaved', async () => {
    routes['/api/v1/discover/saved'] = { works: [{ ...toWork(opener), savedAt: '2026-12-01T00:00:00.000Z' }] }
    const { wrapper } = await open('/discover?tab=saved')
    expect(wrapper.find('[data-work-key="opener"] [data-testid="discover-card-saved"]').exists()).toBe(true)
    await wrapper.get('[data-work-key="opener"] button.group').trigger('click')
    await wrapper.get('[data-testid="sheet"] button[aria-pressed="true"]').trigger('click')
    await flushPromises()
    expect(calls('PUT')).toEqual([['/api/v1/discover/saved', { workKey: 'opener', saved: false }]])
    expect(wrapper.find('[data-work-key="opener"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Books saved from a suggestion wait here')
  })

  it('splits new books into coming soon and just out, each with its date', async () => {
    const next = new Date()
    next.setFullYear(next.getFullYear() + 1, 2, 4)
    const future = `${next.getFullYear()}-03-04`
    routes['/api/v1/discover/releases'] = {
      suggestions: [
        suggestion('Later', { releaseDate: future }),
        suggestion('Earlier', { releaseDate: '2020-01-02' }),
        suggestion('Sooner', { releaseDate: `${next.getFullYear()}-01-02` }),
        suggestion('Latest', { releaseDate: '2020-05-06' }),
      ],
      outcome: 'ok',
      partial: false,
    }
    const { wrapper } = await open('/discover?tab=soon')
    const upcoming = wrapper.get('section[aria-labelledby="discover-soon-upcoming"]')
    const recent = wrapper.get('section[aria-labelledby="discover-soon-recent"]')
    expect(upcoming.findAll('[data-work-key]').map((card) => card.attributes('data-work-key'))).toEqual(['sooner', 'later'])
    expect(recent.findAll('[data-work-key]').map((card) => card.attributes('data-work-key'))).toEqual(['latest', 'earlier'])
    expect(upcoming.findAll('[data-testid="discover-card-label"]')[1]!.text()).toMatch(/Mar 4, \d{4}/)
    expect(recent.findAll('[data-testid="discover-card-label"]')[1]!.text()).toBe('Jan 2, 2020')
  })

  it('shows cached releases until a click updates the cover and date on the same card', async () => {
    const path = '/api/v1/discover/releases'
    const cached = suggestion('Upcoming', { releaseDate: '2099-01-02' })
    const coverUrl = '/api/v1/discover/covers/audible/art'
    routes[path + '?cached=true'] = { suggestions: [cached], outcome: 'ok', partial: false, nextCursor: 'next' }
    routes[path + '?cursor=next'] = { suggestions: [{ ...cached, coverUrl, releaseDate: '2099-02-03' }], outcome: 'ok', partial: false }
    const { wrapper } = await open('/discover?tab=soon')
    const releaseCalls = () => calls().filter(([url]) => url.startsWith(path))
    expect(releaseCalls()).toEqual([[path + '?cached=true', undefined]])
    expect(wrapper.find('[data-work-key="upcoming"] img').exists()).toBe(false)
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Check more authors')!
      .trigger('click')
    await flushPromises()
    expect(releaseCalls()).toHaveLength(2)
    expect(wrapper.findAll('[data-work-key="upcoming"]')).toHaveLength(1)
    expect(wrapper.get('[data-work-key="upcoming"] img').attributes('src')).toBe(coverUrl)
    expect(wrapper.get('[data-testid="discover-card-label"]').text()).toBe('Feb 3, 2099')
  })

  describe('the Saved count', () => {
    const COUNT = '/api/v1/discover/saved/count'
    const shown = (wrapper: Awaited<ReturnType<typeof open>>['wrapper']) => wrapper.find('[data-testid="discover-saved-count"]')
    const counted = () => calls().filter(([url]) => url === COUNT).length

    it('shows on every tab, is read out in full, and leaves the other tabs without one', async () => {
      routes[COUNT] = { total: 1234 }
      const { wrapper } = await open('/discover')
      expect(shown(wrapper).text()).toBe('1.2K')
      expect(shown(wrapper).attributes('aria-hidden')).toBe('true')
      expect(wrapper.findAll('[role="tab"] .sr-only').map((text) => text.text())).toEqual(['1,234'])
    })

    it('shows nothing for an empty list or while Discover is off', async () => {
      routes[COUNT] = { total: 0 }
      const { wrapper } = await open('/discover')
      expect(shown(wrapper).exists()).toBe(false)
      wrapper.unmount()
      forgetDiscoveryShelves()
      mocks.api.mockClear()
      status = { enabled: false, sources: [] }
      await open('/discover')
      expect(counted()).toBe(0)
    })

    it('moves the moment a book is unsaved, then follows the server', async () => {
      routes[COUNT] = { total: 3 }
      routes['/api/v1/discover/saved'] = { works: [{ ...toWork(opener), savedAt: '2026-12-01T00:00:00.000Z' }] }
      const { wrapper } = await open('/discover?tab=saved')
      expect(shown(wrapper).text()).toBe('3')
      const answer = mocks.api.getMockImplementation()!
      let finish!: (value: unknown) => void
      mocks.api.mockImplementation((url, init) => (init?.method === 'PUT' ? new Promise((resolve) => (finish = resolve)) : answer(url, init)))
      await wrapper.get('[data-work-key="opener"] button.group').trigger('click')
      const unsave = wrapper.findAll('[data-testid="sheet"] button').find((button) => button.text() === 'Saved')!
      await unsave.trigger('click')
      expect(shown(wrapper).text()).toBe('2')
      routes[COUNT] = { total: 1 }
      finish(empty)
      await flushPromises()
      expect(shown(wrapper).text()).toBe('1')
    })

    it('goes back when the change is refused', async () => {
      routes[COUNT] = { total: 3 }
      routes['/api/v1/discover/saved'] = { works: [{ ...toWork(opener), savedAt: '2026-12-01T00:00:00.000Z' }] }
      const { wrapper } = await open('/discover?tab=saved')
      const answer = mocks.api.getMockImplementation()!
      mocks.api.mockImplementation(async (url, init) => (init?.method === 'PUT' ? { ok: false } : answer(url, init)))
      await wrapper.get('[data-work-key="opener"] button[aria-label]').trigger('click')
      await flushPromises()
      expect(shown(wrapper).text()).toBe('3')
      expect(wrapper.find('[data-work-key="opener"] [data-testid="discover-card-saved"]').exists()).toBe(true)
    })
  })
})
