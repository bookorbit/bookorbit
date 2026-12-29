import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Ref } from 'vue'
import {
  MetadataProviderKey,
  Permission,
  type BookRequestAvailability,
  type BookRequestAvailabilityQuery,
  type BookRequestLibrarySetup,
  type MetadataCandidate,
} from '@bookorbit/types'

const state = vi.hoisted(
  () =>
    ({
      api: vi.fn<(url: string, options?: RequestInit) => Promise<unknown>>(),
      search: vi.fn<(params: Record<string, unknown>) => Promise<void>>(),
    }) as unknown as {
      api: ReturnType<typeof vi.fn>
      search: ReturnType<typeof vi.fn>
      permissions: Ref<string[]>
      libraries: Ref<{ id: number; name: string; folders: { id: number; path: string }[]; allowedFormats?: string[] }[]>
      results: Ref<MetadataCandidate[]>
      isStreaming: Ref<boolean>
      hasSearched: Ref<boolean>
    },
)

vi.mock('@/lib/api', () => ({ api: state.api }))
vi.mock('@/features/auth/composables/useAuth', async () => {
  const { ref } = await import('vue')
  return { useAuth: () => ({ user: ref({ id: 7, username: 'ux' }) }) }
})
vi.mock('@/features/auth/composables/usePermissions', async () => {
  const { ref } = await import('vue')
  state.permissions = ref([])
  return { usePermissions: () => ({ hasPermission: (permission: string) => state.permissions.value.includes(permission) }) }
})
vi.mock('@/features/library/composables/useLibraries', async () => {
  const { ref } = await import('vue')
  state.libraries = ref([])
  return { useLibraries: () => ({ libraries: state.libraries, fetchLibraries: async () => {} }) }
})
vi.mock('@/features/book/composables/useMetadataSearch', async () => {
  const { ref } = await import('vue')
  state.results = ref([])
  state.isStreaming = ref(false)
  state.hasSearched = ref(false)
  return {
    useMetadataSearch: () => ({
      filteredResults: state.results,
      coverProviderOrder: ref([]),
      audioCoverProviderOrder: ref([]),
      resultProviderOrder: ref([]),
      interruptedProviders: ref([]),
      isStreaming: state.isStreaming,
      hasSearched: state.hasSearched,
      providers: ref([
        { key: 'google', label: 'Google Books', identifiable: true },
        { key: 'amazon', label: 'Amazon', identifiable: true },
      ]),
      loadProviders: async () => {},
      search: state.search,
    }),
  }
})

import { i18n } from '@/i18n'
import QuickRequestCard from '../components/QuickRequestCard.vue'
import RequestLibraryPicker from '../components/RequestLibraryPicker.vue'
import type { RequestWork } from '../quickRequest'
import { resetRequestPreferences } from '../composables/useRequestDestinationDefault'

enableAutoUnmount(afterEach)

const stubs = {
  DropdownMenu: { template: '<div><slot/></div>' },
  DropdownMenuTrigger: { template: '<button type="button"><slot/></button>' },
  DropdownMenuContent: { template: '<div data-menu><slot/></div>' },
  DropdownMenuItem: { emits: ['select'], template: '<button type="button" data-item @click="$emit(\'select\')"><slot/></button>' },
}
const WORK = { title: 'The Pirate Queen', authors: ['Ariel Lawhon'], libraryId: 1, choice: 'audiobook' } satisfies RequestWork
const candidate = (provider: MetadataProviderKey, author = 'Ariel Lawhon', title = 'The Pirate Queen'): MetadataCandidate => ({
  provider,
  providerId: `${provider}-${author}`,
  title,
  authors: [author],
  publishedYear: 2026,
})
const CLEAR = [candidate(MetadataProviderKey.GOOGLE), candidate(MetadataProviderKey.AMAZON)]

let setups: BookRequestLibrarySetup[]
let defaults: Record<string, unknown>
let availability: (query: BookRequestAvailabilityQuery) => Partial<BookRequestAvailability>
let submitted: { url: string; body: Record<string, unknown> }[]
let refusal: string | null

const button = (wrapper: VueWrapper, text: string) => wrapper.findAll('button:not([data-item])').find((found) => found.text().startsWith(text))
/** What is already asked for or owned is looked up a moment after the results arrive. */
const looksUp = (wrapper: VueWrapper, text: string) => vi.waitFor(() => expect(wrapper.text()).toContain(text))

async function open(results: MetadataCandidate[] | null = CLEAR, work: RequestWork = WORK) {
  state.search.mockImplementation(async () => {
    state.hasSearched.value = true
    state.isStreaming.value = results === null
    state.results.value = results ?? []
  })
  const wrapper = mount(QuickRequestCard, { props: { work }, global: { stubs } })
  await flushPromises()
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  resetRequestPreferences()
  setups = [{ libraryId: 1, media: 'ebook' }]
  defaults = {}
  availability = () => ({})
  submitted = []
  refusal = null
  state.permissions.value = [Permission.BookRequestAccess]
  state.libraries.value = [
    { id: 1, name: 'Cookbooks', folders: [{ id: 10, path: '/cook' }] },
    { id: 2, name: 'Audiobooks', folders: [{ id: 20, path: '/audio' }] },
    { id: 3, name: 'Reference', folders: [{ id: 30, path: '/ref' }], allowedFormats: ['epub'] },
  ]
  state.results.value = []
  state.hasSearched.value = false
  state.isStreaming.value = false
  state.search.mockReset()
  state.api.mockReset().mockImplementation(async (url: string, options?: RequestInit) => {
    const json = (value: unknown, ok = true) => ({ ok, status: ok ? 200 : 400, json: async () => value })
    if (url.endsWith('/default-destinations')) return json(defaults)
    if (url.includes('/user-preferences/')) {
      if (options?.method === 'PUT') setups = JSON.parse(String(options.body)).settings.librarySetups
      return json({ settings: { defaultLanguage: 'en', librarySetups: setups } })
    }
    if (url.endsWith('/availability')) {
      const { candidates, items, queries } = JSON.parse(String(options?.body)) as Record<string, BookRequestAvailabilityQuery[]>
      return json(
        (candidates ?? items ?? queries ?? []).map((query) => ({
          ownedBookId: null,
          existingRequestId: null,
          existingRequestStatus: null,
          alreadySubscribed: false,
          ...availability(query),
        })),
      )
    }
    if (url.startsWith('/api/v1/books/')) return json({ libraryId: 1, libraryName: 'Cookbooks' })
    if (options?.method === 'POST') {
      const body = JSON.parse(String(options.body)) as Record<string, unknown>
      submitted.push({ url, body })
      if (refusal) return json({ statusCode: 400, message: refusal }, false)
      const row = (mediaKind: unknown, id: number) => ({ request: { id, mediaKind, status: 'pending', userId: 7 }, subscribed: false })
      return json(url.endsWith('/pairs') ? { ebook: row('ebook', 31), audiobook: row('audiobook', 32) } : row(body.mediaKind, 31))
    }
    return json({})
  })
})

describe('QuickRequestCard', () => {
  it('opens filled in from the setup of the library the book was suggested from', async () => {
    const wrapper = await open()
    expect(wrapper.text()).toContain('Cookbooks')
    expect(wrapper.text()).toContain('Your setup')
    expect(button(wrapper, 'E-book')!.attributes('aria-pressed')).toBe('true')
    expect(wrapper.get('[data-testid="request-match"]').text()).toContain('2 sites agree')
    expect(state.search).toHaveBeenCalledTimes(1)
    expect(state.search).toHaveBeenCalledWith(expect.objectContaining({ title: 'The Pirate Queen', author: 'Ariel Lawhon', mediaKind: 'ebook' }))
    expect(submitted).toEqual([])
  })

  it('sends the matched book with the second press and hands back what was made', async () => {
    const wrapper = await open()
    await button(wrapper, 'Request e-book')!.trigger('click')
    await flushPromises()
    expect(submitted).toHaveLength(1)
    expect(submitted[0]).toMatchObject({
      url: '/api/v1/book-requests',
      body: { title: 'The Pirate Queen', mediaKind: 'ebook', targetLibraryId: 1, targetFolderId: 10, language: 'en' },
    })
    expect(wrapper.emitted('sent')).toEqual([[[expect.objectContaining({ id: 31, mediaKind: 'ebook' })]]])
  })

  it('asks for both as one pair, and searches again because the format changed', async () => {
    setups = [{ libraryId: 2, media: 'both' }]
    const wrapper = await open(CLEAR, { ...WORK, libraryId: 2 })
    expect(state.search).toHaveBeenLastCalledWith(expect.objectContaining({ mediaKinds: ['ebook', 'audiobook'] }))
    await button(wrapper, 'Request both')!.trigger('click')
    await flushPromises()
    expect(submitted[0]).toMatchObject({
      url: '/api/v1/book-requests/pairs',
      body: { ebook: { targetLibraryId: 2 }, audiobook: { targetLibraryId: 2 } },
    })
    expect((wrapper.emitted('sent')![0]![0] as unknown[]).length).toBe(2)
  })

  it('sends the narrator picked from the matched book and still names them once the details are folded', async () => {
    setups = [{ libraryId: 2, media: 'audiobook' }]
    const wrapper = await open([{ ...CLEAR[0]!, narrators: ['Simon Vance'] }, CLEAR[1]!], { ...WORK, libraryId: 2 })
    const details = wrapper.get('[data-testid="request-details-summary"]')
    await details.trigger('click')
    await button(wrapper, 'Simon Vance')!.trigger('click')
    await details.trigger('click')
    expect(wrapper.get('[data-testid="request-details-narrator"]').text()).toContain('Simon Vance')

    await button(wrapper, 'Request audiobook')!.trigger('click')
    await flushPromises()

    expect(submitted[0]).toMatchObject({ body: { mediaKind: 'audiobook', narrator: 'Simon Vance' } })
  })

  it('names only the half still to ask for when the other is already on its way', async () => {
    setups = [{ libraryId: 2, media: 'both' }]
    availability = ({ mediaKind }) =>
      mediaKind === 'audiobook' ? { existingRequestId: 5, existingRequestStatus: 'searching', alreadySubscribed: true } : {}
    const wrapper = await open(CLEAR, { ...WORK, libraryId: 2 })
    await looksUp(wrapper, 'Request e-book')
    expect(button(wrapper, 'Request both')).toBeUndefined()
    await button(wrapper, 'Request e-book')!.trigger('click')
    await flushPromises()
    expect(submitted[0]!.url).toBe('/api/v1/book-requests/pairs')
  })

  it('sends nothing while the book sites are still being asked', async () => {
    const wrapper = await open(null)
    expect(wrapper.text()).toContain('Finding the right book')
    const send = button(wrapper, 'Request e-book')!
    expect(send.attributes('disabled')).toBeDefined()
    state.results.value = [candidate(MetadataProviderKey.GOOGLE)]
    await flushPromises()
    expect(wrapper.text()).toContain('1 site has answered')
    state.results.value = CLEAR
    await flushPromises()
    expect(wrapper.find('[data-testid="request-match"]').exists()).toBe(true)
  })

  it('asks which book is meant instead of guessing, and keeps the one that was picked', async () => {
    const wrapper = await open([candidate(MetadataProviderKey.GOOGLE, 'Susan Ronald'), candidate(MetadataProviderKey.AMAZON, 'Alan Gold')])
    expect(wrapper.text()).toContain('Which of these do you mean?')
    expect(button(wrapper, 'Request e-book')!.attributes('disabled')).toBeDefined()
    await button(wrapper, 'Alan Gold')!.trigger('click')
    expect(wrapper.get('[data-testid="request-match"]').text()).toContain('Alan Gold')
    await button(wrapper, 'Request e-book')!.trigger('click')
    await flushPromises()
    expect(submitted[0]!.body).toMatchObject({ authors: ['Alan Gold'] })
  })

  it('lets the match be changed to a row that names no author', async () => {
    const wrapper = await open([...CLEAR, { ...candidate(MetadataProviderKey.GOOGLE), providerId: 'bare', title: 'The Pirate Queen', authors: [] }])
    await wrapper.get('button[aria-label="Choose a different book"]').trigger('click')
    const rows = wrapper.findAll('ul button')
    expect(rows).toHaveLength(2)
    await rows[1]!.trigger('click')
    expect(wrapper.get('[data-testid="request-match"]').text()).not.toContain('Ariel Lawhon')
  })

  it('still lets a book no site knows be asked for, or searched for by hand', async () => {
    const wrapper = await open([])
    expect(wrapper.text()).toContain('No matching books found')
    await button(wrapper, 'search yourself')!.trigger('click')
    expect(wrapper.emitted('search')).toEqual([['ebook']])
    await button(wrapper, 'Request anyway')!.trigger('click')
    await flushPromises()
    expect(submitted[0]!.body).toMatchObject({ title: 'The Pirate Queen', targetLibraryId: 1 })
  })

  it('joins a request somebody else made without asking for a library', async () => {
    availability = () => ({ existingRequestId: 5, existingRequestStatus: 'pending' })
    const wrapper = await open()
    await looksUp(wrapper, 'Already requested by someone else')
    expect(wrapper.text()).not.toContain('Cookbooks')
    await button(wrapper, 'Add me too')!.trigger('click')
    await flushPromises()
    expect(submitted).toHaveLength(1)
  })

  it('offers nothing to send for a book this person already asked for', async () => {
    state.permissions.value = [Permission.BookRequestAutoApprove, Permission.BookRequestSelfFulfill]
    availability = () => ({ existingRequestId: 5, existingRequestStatus: 'pending', alreadySubscribed: true })
    const wrapper = await open()
    await looksUp(wrapper, 'You already requested this')
    expect(button(wrapper, 'Get e-book')!.attributes('disabled')).toBeDefined()
    expect(wrapper.text()).not.toContain('Choose a release')
  })

  it('joins the new format to the copy already on the shelf', async () => {
    availability = ({ mediaKind }) => (mediaKind === 'audiobook' ? { ownedBookId: 351 } : {})
    const wrapper = await open()
    await looksUp(wrapper, 'Joins the audiobook you have here')
    expect(wrapper.get('[data-testid="request-joins"]').text()).toContain('Cookbooks')
    await button(wrapper, 'Request e-book')!.trigger('click')
    await flushPromises()
    expect(submitted[0]!.body).toMatchObject({ mediaKind: 'ebook', targetBookId: 351 })
  })

  it('shows a refusal in the card and keeps everything that was filled in', async () => {
    refusal = 'Requests are closed for now'
    const wrapper = await open()
    await button(wrapper, 'Request e-book')!.trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBe('Requests are closed for now')
    expect(wrapper.emitted('sent')).toBeUndefined()
    refusal = null
    await button(wrapper, 'Try again')!.trigger('click')
    await flushPromises()
    expect(wrapper.emitted('sent')).toHaveLength(1)
  })

  it('needs a library before a request that nobody will approve afterwards', async () => {
    state.permissions.value = [Permission.BookRequestAutoApprove]
    setups = []
    const wrapper = await open()
    expect(wrapper.text()).toContain('Needed before you can send')
    expect(button(wrapper, 'Get audiobook')).toBeUndefined()
    await wrapper.findAll('button:not([data-item])').at(-1)!.trigger('click')
    expect(wrapper.getComponent(RequestLibraryPicker).props('open')).toBe(true)
    expect(submitted).toEqual([])
    await wrapper
      .findAll('[data-item]')
      .find((item) => item.text().startsWith('Audiobooks'))!
      .trigger('click')
    expect(button(wrapper, 'Get audiobook')!.attributes('disabled')).toBeUndefined()
    expect(wrapper.text()).toContain('Remember for Audiobooks')
  })

  it('turns off the formats a library keeps out', async () => {
    const wrapper = await open()
    await wrapper
      .findAll('[data-item]')
      .find((item) => item.text().startsWith('Reference'))!
      .trigger('click')
    expect(button(wrapper, 'Audiobook')!.attributes('disabled')).toBeDefined()
    expect(button(wrapper, 'E-book')!.attributes('disabled')).toBeUndefined()
    expect(wrapper.text()).toContain('Takes e-books only')
  })
})
