import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { BookRequestItem, DiscoverSuggestion } from '@bookorbit/types'
import { i18n } from '@/i18n'
import QuickRequestCard from '@/features/book-requests/components/QuickRequestCard.vue'
import RequestedCard from '@/features/book-requests/components/RequestedCard.vue'
import type { FollowedRequest } from '@/features/book-requests/followedRequest'
import DiscoveryDetailsSheet from '../components/DiscoveryDetailsSheet.vue'

const mocks = vi.hoisted(() => ({ push: vi.fn<(location: unknown) => Promise<void>>() }))
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: ref({ id: 7, permissions: [], settings: {} }) }) }))
vi.mock('@/lib/api', () => ({ api: async () => ({ ok: true, json: async () => [] }) }))
vi.mock('vue-sonner', () => ({ toast: Object.assign(() => {}, { error: () => {} }) }))
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: mocks.push }),
  RouterLink: { props: ['to'], template: '<a :href="JSON.stringify(to)"><slot /></a>' },
}))
enableAutoUnmount(afterEach)

const slot = { template: '<div><slot/></div>' }
const stubs = {
  Sheet: { props: ['open'], template: '<div v-if="open"><slot /></div>' },
  SheetContent: slot,
  SheetTitle: slot,
  SheetDescription: true,
  SheetHeader: slot,
  QuickRequestCard: true,
  RequestedCard: true,
}
const item: DiscoverSuggestion = {
  title: 'Other',
  workKey: 'other',
  authors: ['Robin Lake'],
  narrators: [],
  links: [{ source: 'goodreads', id: '1', url: 'https://www.goodreads.com/book/show/1' }],
  coverShape: 'portrait',
  coverUrl: null,
  score: 1,
  reasons: [{ kind: 'library', bookId: 4, title: 'First', libraryId: 5 }],
  sourceScores: { goodreads: 1 },
}
const made = { id: 31, mediaKind: 'ebook', status: 'pending' } as BookRequestItem

function open(props: { canRequest?: boolean; requests?: FollowedRequest[] } = {}) {
  return mount(DiscoveryDetailsSheet, { props: { item, canRequest: true, ...props }, global: { stubs } })
}
const press = (wrapper: ReturnType<typeof open>, text: string) =>
  wrapper
    .findAll('button')
    .find((button) => button.text() === text)!
    .trigger('click')

beforeEach(() => {
  i18n.global.locale.value = 'en'
  mocks.push.mockReset().mockResolvedValue(undefined)
})

describe('requesting from the Discover sheet', () => {
  it('hands the card the library and the format the suggestion points at', async () => {
    const wrapper = open()
    await press(wrapper, 'Request')
    expect(wrapper.getComponent(QuickRequestCard).props('work')).toEqual({
      title: 'Other',
      authors: ['Robin Lake'],
      libraryId: 5,
      choice: 'ebook',
      choiceGiven: false,
    })
  })

  it('stays open after sending and says where the request stands', async () => {
    const wrapper = open()
    await press(wrapper, 'Request')
    wrapper.getComponent(QuickRequestCard).vm.$emit('sent', [made])
    await wrapper.setProps({ requests: [{ id: 31, mediaKind: 'ebook', status: 'pending' }] })
    expect(wrapper.emitted('requested')).toEqual([[item, [made]]])
    expect(wrapper.emitted('close')).toBeUndefined()
    expect(wrapper.getComponent(RequestedCard).props('requests')).toHaveLength(1)
    expect(wrapper.findComponent(QuickRequestCard).exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Request another format')
    expect(mocks.push).not.toHaveBeenCalled()
  })

  it('offers the other format for a book already asked for in one, and nothing once both are', async () => {
    const wrapper = open({ requests: [{ id: 31, mediaKind: 'ebook', status: 'pending' }] })
    await press(wrapper, 'Request another format')
    expect(wrapper.getComponent(QuickRequestCard).props('work')).toMatchObject({ choice: 'audiobook', choiceGiven: true })
    const both = open({
      requests: [
        { id: 31, mediaKind: 'ebook', status: 'pending' },
        { id: 32, mediaKind: 'audiobook', status: 'pending' },
      ],
    })
    expect(both.text()).not.toContain('Request another format')
  })

  it('starts over for another book', async () => {
    const wrapper = open()
    await press(wrapper, 'Request')
    await wrapper.setProps({ item: { ...item, workKey: 'next', title: 'Next' } })
    expect(wrapper.findComponent(QuickRequestCard).exists()).toBe(false)
  })

  it('opens the request, the release picker and the request page, closing first', async () => {
    const wrapper = open({ requests: [{ id: 31, mediaKind: 'ebook', status: 'pending' }] })
    wrapper.getComponent(RequestedCard).vm.$emit('view', 31)
    await flushPromises()
    expect(mocks.push).toHaveBeenLastCalledWith({ name: 'book-request-detail', params: { id: 31 }, query: { tab: 'mine' } })
    wrapper.getComponent(RequestedCard).vm.$emit('openBook', 44)
    await flushPromises()
    expect(mocks.push).toHaveBeenLastCalledWith({ name: 'book-detail', params: { bookId: 44 } })
    await press(wrapper, 'Request another format')
    const card = wrapper.getComponent(QuickRequestCard)
    card.vm.$emit('pickRelease', { requestId: 32, searchIsbn: null })
    await flushPromises()
    expect(mocks.push).toHaveBeenLastCalledWith({
      name: 'book-request-releases',
      params: { id: 32 },
      query: { tab: 'mine', search: 'title-author' },
    })
    card.vm.$emit('search', 'pair')
    await flushPromises()
    expect(mocks.push).toHaveBeenLastCalledWith({
      name: 'book-requests',
      query: { tab: 'search' },
      state: { discoverRequest: { userId: 7, title: 'Other', author: 'Robin Lake', choice: 'pair' } },
    })
    expect(wrapper.emitted('close')).toHaveLength(4)
  })

  it('has nothing to request with for a reader who may not', () => {
    const wrapper = open({ canRequest: false })
    expect(wrapper.findAll('button').some((button) => button.text() === 'Request')).toBe(false)
  })
})
