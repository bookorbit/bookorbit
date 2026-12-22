import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, KeepAlive, nextTick, ref, shallowRef } from 'vue'
import type { BookRequestAvailability, BookRequestAvailabilityQuery, BookRequestItem, DiscoverSuggestion } from '@bookorbit/types'
import { useDiscoveryRequests } from '../composables/useDiscoveryRequests'

const mocks = vi.hoisted(() => ({ api: vi.fn<(url: string, options: RequestInit) => Promise<unknown>>() }))
vi.mock('@/lib/api', () => ({ api: mocks.api }))
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: ref({ id: 7, permissions: [], settings: {} }) }) }))

const book = (workKey: string) => ({ workKey, title: workKey, authors: ['Robin Lake'], links: [] }) as unknown as DiscoverSuggestion
const asked = () => mocks.api.mock.calls.map(([, options]) => (JSON.parse(String(options.body)) as { items: BookRequestAvailabilityQuery[] }).items)
let answer: (query: BookRequestAvailabilityQuery) => Partial<BookRequestAvailability>

function open(books: DiscoverSuggestion[]) {
  const suggestions = shallowRef(books)
  const shown = ref(true)
  let result!: ReturnType<typeof useDiscoveryRequests>
  const Page = defineComponent({
    name: 'KeptPage',
    setup() {
      result = useDiscoveryRequests(suggestions, ref(true))
      return () => h('div')
    },
  })
  const wrapper = mount(defineComponent({ setup: () => () => h(KeepAlive, null, { default: () => (shown.value ? h(Page) : null) }) }))
  return { wrapper, suggestions, shown, result }
}

beforeEach(() => {
  answer = () => ({})
  mocks.api.mockReset().mockImplementation(async (_url, options) => ({
    ok: true,
    json: async () =>
      (JSON.parse(String(options.body)) as { items: BookRequestAvailabilityQuery[] }).items.map((query) => ({
        ownedBookId: null,
        existingRequestId: null,
        existingRequestStatus: null,
        alreadySubscribed: false,
        ...answer(query),
      })),
  }))
})

describe('useDiscoveryRequests', () => {
  it("marks any request and follows only the reader's own", async () => {
    answer = ({ title, mediaKind }) =>
      mediaKind === 'audiobook'
        ? { existingRequestId: title === 'mine' ? 1 : 2, existingRequestStatus: 'pending', alreadySubscribed: title === 'mine' }
        : {}
    const { result } = open([book('mine'), book('theirs')])
    await flushPromises()
    expect([...result.requested.value]).toEqual(['mine', 'theirs'])
    expect(result.requestsFor(book('mine'))).toEqual([{ id: 1, mediaKind: 'audiobook', status: 'pending' }])
    expect(result.requestsFor(book('theirs'))).toEqual([])
    expect(result.requestsFor(null)).toEqual([])
  })

  it('looks up a list that is already there, in lookups the server accepts', async () => {
    open(Array.from({ length: 60 }, (_, index) => book(`book ${index}`)))
    await flushPromises()
    expect(asked().map((items) => items.length)).toEqual([50, 50, 20])
  })

  it('shows a request just made without asking again, beside the one already there', async () => {
    answer = ({ mediaKind }) => (mediaKind === 'ebook' ? { existingRequestId: 1, existingRequestStatus: 'approved', alreadySubscribed: true } : {})
    const { result } = open([book('mine')])
    await flushPromises()
    result.markRequested(book('mine'), [{ id: 2, mediaKind: 'audiobook', status: 'pending' } as BookRequestItem])
    expect(result.requestsFor(book('mine')).map(({ id }) => id)).toEqual([1, 2])
    expect(mocks.api).toHaveBeenCalledTimes(1)
  })

  it('asks again on coming back, so a request made or cancelled elsewhere shows', async () => {
    answer = ({ title }) => (title === 'old' ? { existingRequestId: 1, existingRequestStatus: 'pending', alreadySubscribed: true } : {})
    const { result, shown } = open([book('old'), book('new')])
    await flushPromises()
    expect([...result.requested.value]).toEqual(['old'])
    shown.value = false
    await nextTick()
    answer = ({ title }) => (title === 'new' ? { existingRequestId: 2, existingRequestStatus: 'pending', alreadySubscribed: true } : {})
    shown.value = true
    await flushPromises()
    expect([...result.requested.value]).toEqual(['new'])
    expect(result.requestsFor(book('old'))).toEqual([])
    expect(mocks.api).toHaveBeenCalledTimes(2)
  })

  it('keeps a request that arrived while the reader was away, as arrived', async () => {
    answer = ({ mediaKind }) => (mediaKind === 'ebook' ? { existingRequestId: 1, existingRequestStatus: 'pending', alreadySubscribed: true } : {})
    const { result, shown } = open([book('mine')])
    await flushPromises()
    shown.value = false
    await nextTick()
    answer = ({ mediaKind }) => (mediaKind === 'ebook' ? { ownedBookId: 44 } : {})
    shown.value = true
    await flushPromises()
    expect(result.requestsFor(book('mine'))).toEqual([{ id: 1, mediaKind: 'ebook', status: 'available' }])
    expect(result.requested.value.size).toBe(0)
  })

  it('leaves the list usable when the lookup fails', async () => {
    mocks.api.mockRejectedValue(new Error('offline'))
    const { result } = open([book('mine')])
    await flushPromises()
    expect(result.requested.value.size).toBe(0)
  })
})
