import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import DiscoveryCard from '../components/DiscoveryCard.vue'
import QuickRequestCard from '@/features/book-requests/components/QuickRequestCard.vue'
import { Permission, type DiscoverSuggestion } from '@bookorbit/types'
import { i18n } from '@/i18n'
import DiscoveryShelf from '../components/DiscoveryShelf.vue'
import DiscoverRow from '@/features/book/components/detail/DiscoverRow.vue'
import { forgetDiscoveryShelves } from '../composables/useDiscovery'
import { toWork } from '../lib/works'

const mocks = vi.hoisted(() => ({
  toast: vi.fn<(message: string, options: { action: { onClick: () => Promise<void> } }) => void>(),
  error: vi.fn<(message: string) => void>(),
  api: vi.fn<(url: string, options?: RequestInit) => Promise<unknown>>(),
  push: vi.fn<(location: unknown) => Promise<void>>(),
}))
const user = ref<{ id: number; permissions: Permission[]; settings: Record<string, boolean> }>({ id: 7, permissions: [], settings: {} })
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user }) }))
vi.mock('vue-sonner', () => ({ toast: Object.assign(mocks.toast, { error: mocks.error }) }))
vi.mock('@/lib/api', () => ({ api: mocks.api }))
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: mocks.push }),
  RouterLink: { props: ['to'], template: '<a :href="JSON.stringify(to)"><slot /></a>' },
}))
const global = {
  stubs: {
    ConfirmDialog: {
      props: ['open', 'description'],
      emits: ['cancel', 'confirm'],
      template:
        '<div v-if="open"><p>{{ description }}</p><button class="cancel" @click="$emit(\'cancel\')"/><button class="confirm" @click="$emit(\'confirm\')"/></div>',
    },
    Sheet: { props: ['open'], template: '<div v-if="open"><slot /></div>' },
    SheetContent: { template: '<div><slot/></div>' },
    SheetTitle: { template: '<h3><slot/></h3>' },
    SheetDescription: true,
    SheetHeader: { template: '<div><slot/></div>' },
    BookCarousel: true,
    EditionsTable: true,
    QuickRequestCard: true,
  },
}
function deferredResponse() {
  let resolve!: (value: unknown) => void
  const promise = new Promise<unknown>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const item = {
  title: 'Other',
  workKey: 'other',
  authors: ['Robin Lake'],
  links: [{ source: 'audible', id: 'B000000001', url: 'https://www.audible.com/pd/B000000001' }],
  coverShape: 'square',
  narrators: ['Jo'],
  rating: 4.5,
  coverUrl: null,
  score: 25,
  reasons: [{ kind: 'favorite', bookId: 4, title: 'First' }],
  sourceScores: { audible: 25 },
} satisfies DiscoverSuggestion
const page = { suggestions: [item], outcome: 'ok', partial: false }
const response = (value: unknown) => ({ ok: true, json: async () => value })
enableAutoUnmount(afterEach)

describe('Beyond your library', () => {
  beforeEach(() => {
    i18n.global.locale.value = 'en'
    forgetDiscoveryShelves()
    user.value = { id: 7, permissions: [Permission.DiscoverExternal], settings: {} }
    mocks.push.mockReset()
    mocks.toast.mockClear()
    mocks.error.mockClear()
    mocks.api.mockReset().mockImplementation(async (url: string) => {
      if (url.endsWith('/status')) return response({ enabled: true, book: true, sources: ['audible'] })
      if (url.endsWith('/settings')) return response({})
      if (url.includes('/discover/')) return response(page)
      return response([])
    })
  })

  it('keeps the book pill hidden when the admin enables only the dashboard', async () => {
    mocks.api.mockImplementation(async (url) => response(url.endsWith('/status') ? { enabled: true, book: false, dashboard: true } : []))
    const wrapper = mount(DiscoverRow, { props: { bookId: 5, seriesName: null, authorCount: 0 }, global })
    await flushPromises()
    expect(wrapper.find('[data-testid="discover-pill-beyond"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('keeps title, authors and rating off the cover until hover or keyboard focus', () => {
    const wrapper = mount(DiscoveryCard, { props: { item, showSources: true }, global })
    const details = wrapper.get('[data-testid="discover-card-details"]')
    expect(details.classes()).toEqual(expect.arrayContaining(['opacity-0', 'group-hover:opacity-100', 'group-focus-visible:opacity-100']))
    expect(details.text()).toContain('Other')
    expect(details.text()).toContain('Robin Lake')
    expect(details.text()).toContain('4.5 out of 5')
    expect(wrapper.get('[data-testid="discover-card-sources"]').classes()).toContain('group-hover:opacity-0')
    wrapper.unmount()
  })

  it('keeps the pill unselected even without local matches and waits for confirmation', async () => {
    const wrapper = mount(DiscoverRow, { props: { bookId: 5, seriesName: null, authorCount: 0 }, global })
    await flushPromises()
    const pill = wrapper.get('[data-testid="discover-pill-beyond"]')
    expect(pill.attributes('aria-pressed')).toBe('false')
    await pill.trigger('click')
    await flushPromises()
    await wrapper.get('.cancel').trigger('click')
    expect(mocks.api.mock.calls.map(([url]) => url)).not.toContain('/api/v1/discover/books/5')
    expect(user.value.settings.discoveryAcknowledged).toBeUndefined()
    await wrapper.get('section button').trigger('click')
    await wrapper.get('.confirm').trigger('click')
    await flushPromises()
    expect(mocks.api.mock.calls.slice(-2).map(([url]) => url)).toEqual(['/api/v1/users/me/settings', '/api/v1/discover/books/5'])
    expect(user.value.settings.discoveryAcknowledged).toBe(true)
    expect(wrapper.text()).toContain('Suggested by Audible')
    expect(wrapper.get('section').text()).not.toContain('Suggested by Audible')
    expect(JSON.parse(wrapper.get('[data-testid="discover-see-all"]').attributes('href')!)).toEqual({
      name: 'discover',
      query: { from: 'books:5' },
    })
    await wrapper.get('button.group').trigger('click')
    expect(wrapper.get('a[href^="https://"]').attributes('href')).toBe(item.links[0]!.url)
    expect(wrapper.text()).not.toContain('Request')
    wrapper.unmount()
  })

  it('names every enabled site and links each card to the sites that suggested it', async () => {
    const blended = {
      ...item,
      coverShape: 'portrait',
      links: [
        ...item.links,
        { source: 'goodreads', id: '42', url: 'https://www.goodreads.com/book/show/42' },
        { source: 'future', id: 'x', url: 'https://example.org/x' },
      ],
    }
    mocks.api.mockImplementation(async (url: string) => {
      if (url.endsWith('/status')) return response({ enabled: true, book: true, sources: ['audible', 'goodreads'] })
      if (url.endsWith('/settings')) return response({})
      if (url.includes('/discover/')) return response({ ...page, suggestions: [blended] })
      return response([])
    })
    const wrapper = mount(DiscoverRow, { props: { bookId: 5, seriesName: null, authorCount: 0 }, global })
    await flushPromises()
    await wrapper.get('[data-testid="discover-pill-beyond"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('BookOrbit sends Audible and Goodreads the ID or title and author')
    await wrapper.get('.confirm').trigger('click')
    await flushPromises()
    const card = wrapper.get('button.group')
    expect(
      card
        .get('[data-testid="discover-card-sources"]')
        .findAll('img')
        .map((icon) => icon.attributes('src')),
    ).toEqual([expect.stringContaining('audible'), expect.stringContaining('goodreads')])
    expect(card.text()).toContain('Suggested by Audible and Goodreads')
    await card.trigger('click')
    expect(wrapper.findAll('a[aria-label^="View on"]').map((link) => [link.attributes('aria-label'), link.attributes('href')])).toEqual([
      ['View on Audible', item.links[0]!.url],
      ['View on Goodreads', 'https://www.goodreads.com/book/show/42'],
    ])
    wrapper.unmount()
  })

  it('reserves shelf space during loading and only checks both formats for permitted readers', async () => {
    user.value.settings.discoveryAcknowledged = true
    user.value.permissions.push(Permission.BookRequestAccess)
    const pending = deferredResponse()
    mocks.api.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(response([{ existingRequestId: null }, { existingRequestId: 10 }]))
    const wrapper = mount(DiscoveryShelf, { props: { path: 'books/9', book: true }, global })
    await flushPromises()
    expect(wrapper.get('[role=status]').text()).toContain('Looking for related books')
    expect(wrapper.find('div[aria-hidden=true].overflow-hidden').exists()).toBe(true)
    pending.resolve(response(page))
    await flushPromises()
    expect(wrapper.find('div[aria-hidden=true].overflow-hidden').exists()).toBe(false)
    expect(mocks.api.mock.calls[1]![0]).toBe('/api/v1/book-requests/availability')
    const payload = JSON.parse(String(mocks.api.mock.calls[1]![1]?.body))
    expect(payload.items).toMatchObject([
      { mediaKind: 'ebook', title: item.title },
      { mediaKind: 'audiobook', providerKey: 'audible', providerId: item.links[0]!.id },
    ])
    expect(wrapper.get('button.group').text()).toContain('Requested')
    user.value.permissions = []
    await flushPromises()
    expect(wrapper.get('button.group').text()).not.toContain('Requested')
    wrapper.unmount()
  })

  it('hides a work immediately and undoes the change without another lookup', async () => {
    user.value.settings.discoveryAcknowledged = true
    const wrapper = mount(DiscoveryShelf, { props: { path: 'books/9', book: true }, global })
    await flushPromises()
    const pending = deferredResponse()
    mocks.api.mockReturnValueOnce(pending.promise)
    await wrapper.get('button[aria-label="Not interested in Other"]').trigger('click')
    expect(wrapper.find('button.group').exists()).toBe(false)
    expect(wrapper.get('[role=status]').text()).toBe('No more suggestions to show.')
    pending.resolve({ ok: true })
    await flushPromises()
    await mocks.toast.mock.calls[0]![1].action.onClick()
    await flushPromises()
    expect(wrapper.get('button.group').text()).toContain(item.title)
    expect(mocks.api.mock.calls.map(([url]) => url)).toEqual(['/api/v1/discover/books/9', '/api/v1/discover/dismissal', '/api/v1/discover/dismissal'])
    expect(mocks.api.mock.calls.slice(1).map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      { workKey: item.workKey, dismissed: true, reason: 'hidden', work: toWork(item) },
      { workKey: item.workKey, dismissed: false },
    ])
    wrapper.unmount()
  })

  it('offers already read, hide this author and hide this series from the details sheet', async () => {
    user.value.settings.discoveryAcknowledged = true
    const placed = { ...item, workKey: 'placed', title: 'Placed', authors: ['Mira Vale'], seriesName: 'The Long Road', seriesIndex: '2' }
    const sameSeries = { ...item, workKey: 'road', title: 'Road', authors: ['Sam Reed'], seriesName: 'the long road' }
    mocks.api.mockReset()
    mocks.api.mockResolvedValueOnce(response({ ...page, suggestions: [item, placed, sameSeries] })).mockResolvedValue({ ok: true })
    const wrapper = mount(DiscoveryShelf, { props: { path: 'books/9', book: true }, global })
    await flushPromises()
    const cards = () => wrapper.findAll('button.group').map((card) => card.text())
    const open = async (title: string) => {
      await wrapper
        .findAll('button.group')
        .find((card) => card.text().includes(title))!
        .trigger('click')
    }
    const press = async (label: string) => {
      await wrapper
        .findAll('button')
        .find((button) => button.text() === label)!
        .trigger('click')
      await flushPromises()
    }

    await open('Placed')
    expect(wrapper.get('[data-testid="discover-sheet-series"]').text()).toBe('The Long Road, book 2')
    await press('Not for you?')
    await press('Hide this series')
    expect(cards()).toEqual([expect.stringContaining('Other')])
    await open('Other')
    await press('Not for you?')
    await press('Already read')
    expect(cards()).toEqual([])
    expect(mocks.api.mock.calls.slice(1).map(([url, init]) => [url, JSON.parse(String(init?.body))])).toEqual([
      ['/api/v1/discover/mute', { kind: 'series', name: 'The Long Road', muted: true }],
      ['/api/v1/discover/dismissal', { workKey: 'other', dismissed: true, reason: 'read', work: toWork(item) }],
    ])
    wrapper.unmount()
  })

  it('rolls a failed dismissal back and never undoes a previous reader’s change under another account', async () => {
    user.value.settings.discoveryAcknowledged = true
    const wrapper = mount(DiscoveryShelf, { props: { path: 'books/9', book: true }, global })
    await flushPromises()
    mocks.api.mockResolvedValueOnce({ ok: false })
    await wrapper.get('button[aria-label="Not interested in Other"]').trigger('click')
    await flushPromises()
    expect(mocks.error).toHaveBeenCalledOnce()
    expect(wrapper.get('button.group').text()).toContain(item.title)
    await wrapper.get('button[aria-label="Not interested in Other"]').trigger('click')
    await flushPromises()
    user.value = { ...user.value, id: 8 }
    await mocks.toast.mock.calls[0]![1].action.onClick()
    expect(mocks.api).toHaveBeenCalledTimes(3)
    wrapper.unmount()
  })

  it('never starts a live lookup on mount and requests the suggested book in place', async () => {
    user.value.settings.discoveryAcknowledged = true
    user.value.permissions.push(Permission.BookRequestAccess)
    mocks.api.mockResolvedValueOnce(response({ ...page, suggestions: [], outcome: 'noMatch' }))
    const wrapper = mount(DiscoveryShelf, { props: { path: 'library' }, global })
    await flushPromises()
    expect(mocks.api.mock.calls.map(([url]) => url)).toEqual(['/api/v1/discover/library?cached=true'])
    expect(wrapper.text()).not.toContain('No matching source books')
    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(wrapper.text()).not.toContain('Because you rated First highly')
    await wrapper.get('button.group').trigger('click')
    expect(wrapper.find('ul[aria-label="Why this book?"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Because you rated First highly')
    const request = wrapper.findAll('button').find((button) => button.text() === 'Request')!
    await request.trigger('click')
    const card = wrapper.getComponent(QuickRequestCard)
    expect(card.props('work')).toEqual({ title: 'Other', authors: ['Robin Lake'], libraryId: null, choice: 'audiobook', choiceGiven: false })
    expect(mocks.push).not.toHaveBeenCalled()
    card.vm.$emit('cancel')
    await flushPromises()
    expect(wrapper.findComponent(QuickRequestCard).exists()).toBe(false)
    expect(wrapper.findAll('button').some((button) => button.text() === 'Request')).toBe(true)
    wrapper.unmount()
  })

  it('merges supporting titles across batches and clears results when access changes', async () => {
    user.value.settings.discoveryAcknowledged = true
    mocks.api
      .mockResolvedValueOnce(response({ ...page, suggestions: [], outcome: 'empty' }))
      .mockResolvedValueOnce(response({ ...page, nextCursor: 'second' }))
      .mockResolvedValueOnce(
        response({ ...page, nextCursor: 'third', suggestions: [{ ...item, reasons: [{ bookId: 8, kind: 'library', title: 'Second' }] }] }),
      )
      .mockResolvedValueOnce({ ok: false, status: 403 })
    const wrapper = mount(DiscoveryShelf, { props: { path: 'library' }, global })
    await flushPromises()
    await wrapper.get('button').trigger('click')
    await flushPromises()
    const more = wrapper.get('header button[aria-label="More suggestions"]')
    await more.trigger('click')
    await flushPromises()
    expect(wrapper.findAll('button.group')).toHaveLength(1)
    expect(wrapper.text()).not.toContain('Because you have Second')
    await wrapper.get('button.group').trigger('click')
    expect(wrapper.text()).toContain('Because you rated First highly')
    expect(wrapper.text()).toContain('Because you have Second')
    await more.trigger('click')
    await flushPromises()
    expect(wrapper.find('button.group').exists()).toBe(false)
    wrapper.unmount()
  })

  it('opens on saved suggestions only after the notice was accepted, never reaching a site', async () => {
    const first = mount(DiscoveryShelf, { props: { path: 'library' }, global })
    await flushPromises()
    expect(mocks.api).not.toHaveBeenCalled()
    first.unmount()
    user.value.settings.discoveryAcknowledged = true
    const wrapper = mount(DiscoveryShelf, { props: { path: 'library' }, global })
    await flushPromises()
    expect(mocks.api.mock.calls.map(([url]) => url)).toEqual(['/api/v1/discover/library?cached=true'])
    expect(wrapper.get('button.group').text()).toContain(item.title)
    expect(wrapper.text()).not.toContain('Show suggestions')
    wrapper.unmount()
  })

  it('keeps each shelf for the session and starts a stale list again', async () => {
    user.value.settings.discoveryAcknowledged = true
    mocks.api.mockResolvedValueOnce(response({ ...page, nextCursor: 'old' }))
    const first = mount(DiscoveryShelf, { props: { path: 'library' }, global })
    await flushPromises()
    first.unmount()
    const book = mount(DiscoveryShelf, { props: { path: 'books/9', book: true }, global })
    await flushPromises()
    book.unmount()
    const calls = mocks.api.mock.calls.length
    const again = mount(DiscoveryShelf, { props: { path: 'library' }, global })
    const bookAgain = mount(DiscoveryShelf, { props: { path: 'books/9', book: true }, global })
    await flushPromises()
    expect(mocks.api).toHaveBeenCalledTimes(calls)
    expect(again.get('button.group').text()).toContain(item.title)
    expect(bookAgain.get('button.group').text()).toContain(item.title)
    bookAgain.unmount()
    mocks.api
      .mockResolvedValueOnce({ ok: false, status: 409 })
      .mockResolvedValueOnce(response({ ...page, suggestions: [{ ...item, title: 'Fresh', workKey: 'fresh' }] }))
    await again.get('header button[aria-label="More suggestions"]').trigger('click')
    await flushPromises()
    expect(mocks.api.mock.calls.slice(calls).map(([url]) => url)).toEqual(['/api/v1/discover/library?cursor=old', '/api/v1/discover/library'])
    expect(again.findAll('button.group').map((card) => card.text())).toEqual([expect.stringContaining('Fresh')])
    again.unmount()
  })

  it('scrolls to the first new card and hands keyboard focus to the next card on dismissal', async () => {
    user.value.settings.discoveryAcknowledged = true
    const second = { ...item, title: 'Second', workKey: 'second' }
    const third = { ...item, title: 'Third', workKey: 'third' }
    mocks.api
      .mockResolvedValueOnce(response({ ...page, suggestions: [item, second], nextCursor: 'next' }))
      .mockResolvedValueOnce(response({ ...page, suggestions: [third] }))
    const scrolled: Array<string | null> = []
    const scrollIntoView = vi.fn<(this: Element) => void>(function (this: Element) {
      scrolled.push(this.getAttribute('data-work-key'))
    })
    Object.defineProperty(Element.prototype, 'scrollIntoView', { value: scrollIntoView, configurable: true })
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn<() => void>(), removeEventListener: vi.fn<() => void>() }))
    const wrapper = mount(DiscoveryShelf, { props: { path: 'library' }, global, attachTo: document.body })
    await flushPromises()
    Object.defineProperties(wrapper.get('.snap-x').element, { scrollWidth: { value: 900 }, clientWidth: { value: 300 } })
    await wrapper.get('header button[aria-label="More suggestions"]').trigger('click')
    await flushPromises()
    expect(scrolled).toEqual(['third'])
    const dismiss = wrapper.get('button[aria-label="Not interested in Other"]').element as HTMLButtonElement
    dismiss.focus()
    vi.spyOn(dismiss, 'matches').mockImplementation((selector) => selector === ':focus-visible')
    await dismiss.click()
    await flushPromises()
    expect(document.activeElement?.closest('[data-work-key]')?.getAttribute('data-work-key')).toBe('second')
    wrapper.unmount()
    vi.unstubAllGlobals()
  })
})
