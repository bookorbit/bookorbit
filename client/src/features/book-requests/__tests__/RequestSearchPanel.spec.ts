import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { toast } from 'vue-sonner'
import { MetadataProviderKey, Permission } from '@bookorbit/types'
import type {
  BookRequestLibrarySetup,
  BookRequestMediaKind,
  BookRequestMetadataSource,
  MetadataCandidate,
  MetadataProviderInfo,
  ResolvedRequestDestination,
} from '@bookorbit/types'
import type { Ref } from 'vue'
import type { CandidateGroup } from '../composables/useCandidateGroups'

/**
 * Refs cannot be built in `vi.hoisted`, which runs before any import. The mock factories build
 * them instead and hand them back through this holder, so a test can drive the medium and the
 * library list the component is looking at.
 */
const state = vi.hoisted(
  () =>
    ({
      hasPermission: vi.fn<(permission: string) => boolean>(),
      defaultFor: vi.fn<(mediaKind: BookRequestMediaKind) => ResolvedRequestDestination>(),
      submit: vi.fn<() => Promise<unknown>>(),
      submitPair: vi.fn<() => Promise<unknown>>(),
      submitFreeText: vi.fn<() => Promise<unknown>>(),
      submitPairFreeText: vi.fn<() => Promise<unknown>>(),
      search: vi.fn<() => void>(),
      searchFresh: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
      checkFreeText: vi.fn<() => Promise<unknown>>(),
      push: vi.fn<() => Promise<void>>(),
      routeQuery: {} as Record<string, string>,
      toastError: vi.fn<(message: string) => void>(),
      setups: [] as BookRequestLibrarySetup[],
    }) as {
      setups: BookRequestLibrarySetup[]
      hasPermission: ReturnType<typeof vi.fn>
      defaultFor: ReturnType<typeof vi.fn>
      mediaKind: Ref<BookRequestMediaKind>
      pairMode: Ref<boolean>
      libraries: Ref<
        {
          id: number
          name: string
          folders: { id: number; path: string }[]
          readOnly?: boolean
          organizationMode?: string
          allowedFormats?: string[]
        }[]
      >
      hasSearched: Ref<boolean>
      providers: Ref<MetadataProviderInfo[]>
      groups: Ref<CandidateGroup[]>
      submit: ReturnType<typeof vi.fn>
      submitPair: ReturnType<typeof vi.fn>
      submitFreeText: ReturnType<typeof vi.fn>
      submitPairFreeText: ReturnType<typeof vi.fn>
      search: ReturnType<typeof vi.fn>
      searchFresh: ReturnType<typeof vi.fn>
      checkFreeText: ReturnType<typeof vi.fn>
      push: ReturnType<typeof vi.fn>
      routeQuery: Record<string, string>
      toastError: ReturnType<typeof vi.fn>
      lastFailure: Ref<{ code: string | null; meta: Record<string, unknown> | null; message: string | null } | null>
      coverOrder: Ref<readonly string[]> | null
    },
)

vi.mock('vue-sonner', () => ({
  toast: { success: vi.fn<(message: string) => void>(), error: state.toastError },
}))

vi.mock('@/features/auth/composables/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: state.hasPermission }),
}))

// Who is signed in decides where a submitted request sends you, so the panel needs a user.
vi.mock('@/features/auth/composables/useAuth', async () => {
  const { ref } = await import('vue')
  return { useAuth: () => ({ user: ref({ id: 7, username: 'ux' }) }) }
})

vi.mock('@/features/library/composables/useLibraries', async () => {
  const { ref } = await import('vue')
  state.libraries = ref([])
  return { useLibraries: () => ({ libraries: state.libraries, fetchLibraries: vi.fn<() => Promise<void>>().mockResolvedValue(undefined) }) }
})

vi.mock('vue-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue-router')>()),
  useRouter: () => ({ push: state.push }),
  useRoute: () => ({ query: state.routeQuery }),
}))

vi.mock('@/features/book/composables/useMetadataSearch', async () => {
  const { ref } = await import('vue')
  state.hasSearched = ref(false)
  state.providers = ref([])
  return {
    useMetadataSearch: () => ({
      filteredResults: ref([]),
      coverProviderOrder: ref(['amazon', 'itunes']),
      audioCoverProviderOrder: ref(['audible', 'itunes']),
      resultProviderOrder: ref([]),
      interruptedProviders: ref([]),
      isStreaming: ref(false),
      hasSearched: state.hasSearched,
      providers: state.providers,
      loadProviders: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
      search: state.search,
      searchFresh: state.searchFresh,
      cacheSummary: ref({ cachedCount: 0, staleCount: 0, oldestFetchedAt: null }),
    }),
  }
})

vi.mock('../composables/useRequestSubmission', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../composables/useRequestSubmission')>()
  const { ref } = await import('vue')
  state.mediaKind = ref<BookRequestMediaKind>('ebook')
  state.pairMode = ref(false)
  state.lastFailure = ref(null)
  return {
    ...actual,
    useRequestSubmission: () => ({
      lastFailure: state.lastFailure,
      submitting: ref(null),
      mediaKind: state.mediaKind,
      pairMode: state.pairMode,
      annotate: vi.fn<() => void>(),
      getAvailability: vi.fn<() => null>().mockReturnValue(null),
      submit: state.submit,
      submitPair: state.submitPair,
      submitFreeText: state.submitFreeText,
      submitPairFreeText: state.submitPairFreeText,
      checkFreeText: state.checkFreeText,
      candidateKey: vi.fn<() => string>().mockReturnValue('k'),
    }),
  }
})

vi.mock('../composables/useCandidateGroups', async () => {
  const { ref } = await import('vue')
  state.groups = ref([])
  return {
    useCandidateGroups: (_results: unknown, _mediaKind: unknown, _availability: unknown, coverOrder: Ref<readonly string[]>) => {
      state.coverOrder = coverOrder
      return { groups: state.groups }
    },
  }
})

vi.mock('../composables/useRequestDestinationDefault', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../composables/useRequestDestinationDefault')>()
  const { ref } = await import('vue')
  return {
    ...actual,
    useRequestDestinationDefault: () => ({
      destinations: ref({}),
      load: vi.fn<() => Promise<boolean>>().mockResolvedValue(true),
      defaultFor: state.defaultFor,
      resolveDestination: actual.useRequestDestinationDefault().resolveDestination,
    }),
    useRequestLanguageDefault: () => ({
      defaultLanguage: ref(null),
      isSaving: ref(false),
      load: vi.fn<() => Promise<boolean>>().mockResolvedValue(true),
      setDefault: vi.fn<() => Promise<boolean>>().mockResolvedValue(true),
      resolveLanguage: () => null,
    }),
    useRequestLibrarySetups: () => ({
      isSaving: ref(false),
      setupFor: (libraryId: number | null) => state.setups.find((setup) => setup.libraryId === libraryId) ?? null,
      saveSetup: vi.fn<() => Promise<boolean>>().mockResolvedValue(true),
      forgetSetup: vi.fn<() => Promise<boolean>>().mockResolvedValue(true),
    }),
  }
})

// Static, so every mock factory above has run by the time `beforeEach` reaches for its refs.
import RequestSearchPanel from '../components/RequestSearchPanel.vue'

const NO_DEFAULT: ResolvedRequestDestination = { libraryId: null, libraryName: null, folderId: null }

async function render(attachTo?: Element) {
  const wrapper = mount(RequestSearchPanel, { attachTo })
  // The panel resolves its destination in an async `onMounted`.
  await new Promise((resolve) => setTimeout(resolve, 0))
  return wrapper
}

/** The hint the panel shows when an auto-approving requester has nowhere to put the book. */
function blockingHint(wrapper: Awaited<ReturnType<typeof render>>): boolean {
  return wrapper.text().includes('pick the library the book should land in')
}

beforeEach(() => {
  state.providers.value = []
  state.groups.value = []
  state.routeQuery = {}
  state.setups = []
  state.pairMode.value = false
})

describe('RequestSearchPanel library setups', () => {
  const LIBRARIES = [
    { id: 4, name: 'Cookbooks', folders: [{ id: 40, path: '/cook' }] },
    { id: 5, name: 'Audiobooks', folders: [{ id: 50, path: '/audio' }] },
    { id: 6, name: 'Reference', folders: [{ id: 60, path: '/ref' }], allowedFormats: ['epub'] },
  ]
  const chosen = (wrapper: Awaited<ReturnType<typeof render>>) =>
    ['E-book', 'Audiobook', 'Both'].find((text) =>
      wrapper.findAll('button').some((button) => button.text() === text && button.attributes('aria-pressed') === 'true'),
    )

  beforeEach(() => {
    vi.clearAllMocks()
    state.mediaKind.value = 'ebook'
    state.hasSearched.value = false
    state.hasPermission.mockReturnValue(false)
    state.defaultFor.mockReturnValue(NO_DEFAULT)
    state.libraries.value = LIBRARIES
    window.history.replaceState({}, '')
  })

  it('opens on the setup of the only library, and of the instance default', async () => {
    state.setups = [{ libraryId: 5, media: 'both' }]
    state.libraries.value = [LIBRARIES[1]!]
    expect(chosen(await render())).toBe('Both')

    state.libraries.value = LIBRARIES
    state.defaultFor.mockReturnValue({ libraryId: 5, libraryName: 'Audiobooks', folderId: null })
    const wrapper = await render()
    expect(chosen(wrapper)).toBe('Both')
    expect((wrapper.get('#request-library').element as HTMLSelectElement).value).toBe('5')
  })

  it('brings the format with the library and searches again only when it changed', async () => {
    state.setups = [{ libraryId: 5, media: 'audiobook' }]
    const wrapper = await render()
    state.hasSearched.value = true
    await wrapper.get('#request-title').setValue('The Pirate Queen')
    await wrapper.get('#request-library').setValue('5')
    expect(chosen(wrapper)).toBe('Audiobook')
    expect(state.search).toHaveBeenCalledTimes(1)
    await wrapper.get('#request-library').setValue('4')
    expect(chosen(wrapper)).toBe('Audiobook')
    expect(state.search).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('Remember for Cookbooks')
  })

  it('turns off the formats the chosen library keeps out', async () => {
    const wrapper = await render()
    await wrapper.get('#request-library').setValue('6')
    const audiobook = wrapper.findAll('button').find((button) => button.text() === 'Audiobook')!
    expect(audiobook.attributes('disabled')).toBeDefined()
    expect(audiobook.attributes('title')).toBe('Reference does not take this format')
  })

  it('keeps the format Discover was asking for', async () => {
    window.history.replaceState({ discoverRequest: { userId: 7, title: 'The Valley', author: 'Robin Lake', choice: 'pair' } }, '')
    expect(chosen(await render())).toBe('Both')
  })
})

describe('RequestSearchPanel provider sources', () => {
  it('consumes an editable discovery prefill once without searching or submitting', async () => {
    window.history.replaceState({ discoverRequest: { userId: 7, title: 'The Valley', author: 'Robin Lake' } }, '')
    const wrapper = await render()
    expect((wrapper.get('#request-title').element as HTMLInputElement).value).toBe('The Valley')
    expect((wrapper.get('#request-author').element as HTMLInputElement).value).toBe('Robin Lake')
    await wrapper.get('#request-title').setValue('Edited title')
    expect(state.search).not.toHaveBeenCalled()
    expect(state.submit).not.toHaveBeenCalled()
    expect(window.history.state.discoverRequest).toBeNull()
    wrapper.unmount()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    state.mediaKind.value = 'ebook'
    state.libraries.value = []
    state.hasSearched.value = false
    state.hasPermission.mockReturnValue(false)
    state.defaultFor.mockReturnValue(NO_DEFAULT)
    state.providers.value = [
      { key: MetadataProviderKey.GOOGLE, label: 'Google Books', identifiable: true },
      { key: MetadataProviderKey.AMAZON, label: 'Amazon', identifiable: true },
      { key: MetadataProviderKey.COMICVINE, label: 'ComicVine', identifiable: true },
    ]
    const google: MetadataCandidate = {
      provider: MetadataProviderKey.GOOGLE,
      providerId: 'google-1',
      title: 'One Dark Window',
      isbn13: '9780441013593',
      publishedYear: 2022,
      language: 'en',
    }
    const amazon: MetadataCandidate = {
      provider: MetadataProviderKey.AMAZON,
      providerId: 'amazon-1',
      title: 'One Dark Window',
      isbn10: '0441013597',
      publishedYear: 2022,
      language: 'en',
    }
    const comicVine: MetadataCandidate = {
      provider: MetadataProviderKey.COMICVINE,
      providerId: 'comicvine-1',
      title: 'One Dark Window',
      isbn13: '9781250301697',
      publishedYear: 2023,
      language: 'en',
    }
    state.groups.value = [
      {
        key: 'one-dark-window',
        candidate: google,
        candidates: [google, amazon, comicVine],
        isbns: ['9780441013593', '9781250301697'],
        isbnChoices: [
          {
            isbn: '9780441013593',
            candidate: google,
            providers: [MetadataProviderKey.GOOGLE, MetadataProviderKey.AMAZON],
            languageRank: 1,
            agreementCount: 2,
            providerPriority: 0,
            providerResultRank: 0,
            yearDistance: 0,
          },
          {
            isbn: '9781250301697',
            candidate: comicVine,
            providers: [MetadataProviderKey.COMICVINE],
            languageRank: 1,
            agreementCount: 1,
            providerPriority: 1,
            providerResultRank: 0,
            yearDistance: 1,
          },
        ],
        recommendedIsbnChoice: {
          isbn: '9780441013593',
          candidate: google,
          providers: [MetadataProviderKey.GOOGLE, MetadataProviderKey.AMAZON],
          languageRank: 1,
          agreementCount: 2,
          providerPriority: 0,
          providerResultRank: 0,
          yearDistance: 0,
        },
        title: 'One Dark Window',
        authors: ['Rachel Gillig'],
        coverUrl: null,
        coverUrls: [],
        publishedYear: 2022,
        providers: [MetadataProviderKey.GOOGLE, MetadataProviderKey.AMAZON, MetadataProviderKey.COMICVINE],
        availability: null,
        pairAvailability: null,
        audioCoverUrls: [],
      },
    ]
  })

  it('asks every provider for a browsing page of results', async () => {
    const wrapper = await render()
    await wrapper.find('#request-author').setValue('Terry Pratchett')
    await wrapper.find('form').trigger('submit')

    expect(state.search).toHaveBeenLastCalledWith({ title: undefined, author: 'Terry Pratchett', mediaKind: 'ebook', resultsPerProvider: 20 })
  })

  it('searches for an author alone when their name on a result is pressed', async () => {
    const scrollIntoView = vi.fn<() => void>()
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView })
    const wrapper = await render()
    await wrapper.find('#request-title').setValue('One Dark Window')

    await wrapper.find('button[aria-label="Show books by Rachel Gillig"]').trigger('click')

    expect((wrapper.find('#request-title').element as HTMLInputElement).value).toBe('')
    expect((wrapper.find('#request-author').element as HTMLInputElement).value).toBe('Rachel Gillig')
    expect(state.search).toHaveBeenLastCalledWith({ title: undefined, author: 'Rachel Gillig', mediaKind: 'ebook', resultsPerProvider: 20 })
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
  })

  it('shows every contributing provider as an icon or initials badge', async () => {
    const wrapper = await render()
    const sources = wrapper.get('[role="img"]')

    expect(sources.find('img[src="/assets/provider-icons/google.svg"]').exists()).toBe(true)
    expect(sources.find('img[src="/assets/provider-icons/amazon.svg"]').exists()).toBe(true)
    expect(sources.attributes('aria-label')).toContain('Google Books, Amazon, ComicVine')
    expect(sources.text()).toContain('CO')
    expect(sources.text()).not.toContain('3 sources')
  })

  it('exposes identifier conflicts and their provider provenance on demand', async () => {
    const wrapper = await render()
    const identifierButton = wrapper.findAll('button').find((button) => button.text().includes('2 ISBNs'))!

    await identifierButton.trigger('click')

    const text = wrapper.text()
    expect(text).toContain('Metadata sources')
    expect(text).toContain('Choose one of 2 ISBNs to search, or search by title and author.')
    expect(text).toContain('9780441013593')
    expect(text).toContain('9781250301697')
    expect(text).toContain('Google Books')
    expect(text).toContain('Amazon')
    expect(text).toContain('ComicVine')
  })

  it('keeps the explicit ISBN chooser bounded when a grouped work carries many identifiers', async () => {
    state.groups.value[0]!.isbns = Array.from({ length: 9 }, (_, index) => `978000000000${index}`)
    const wrapper = await render()

    await wrapper
      .findAll('button')
      .find((button) => button.text().includes('9 ISBNs'))!
      .trigger('click')

    expect(wrapper.text()).toContain('Choose one of 8 ISBNs to search, or search by title and author.')
  })

  it('uses the representative metadata ISBN deterministically for the primary action', async () => {
    state.submit.mockResolvedValue(null)
    const wrapper = await render()

    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Request')!
      .trigger('click')

    expect(state.submit).toHaveBeenCalledWith(
      state.groups.value[0]!.candidate,
      expect.objectContaining({
        isbn10: null,
        isbn13: '9780441013593',
        providerKey: MetadataProviderKey.GOOGLE,
        providerId: 'google-1',
        metadataSources: [
          expect.objectContaining({ providerKey: MetadataProviderKey.GOOGLE, providerId: 'google-1', isbn13: '9780441013593' }),
          expect.objectContaining({ providerKey: MetadataProviderKey.AMAZON, providerId: 'amazon-1', isbn10: '0441013597' }),
          expect.objectContaining({ providerKey: MetadataProviderKey.COMICVINE, providerId: 'comicvine-1', isbn13: '9781250301697' }),
        ],
      }),
    )
  })

  it('bounds metadata sources while retaining the selected record', async () => {
    state.submit.mockResolvedValue(null)
    const selected = state.groups.value[0]!.candidates[2]!
    state.groups.value[0]!.candidates = [
      ...Array.from({ length: 20 }, (_, index): MetadataCandidate => ({
        provider: MetadataProviderKey.GOOGLE,
        providerId: `google-${index + 1}`,
        title: 'One Dark Window',
      })),
      selected,
    ]
    state.groups.value[0]!.recommendedIsbnChoice = {
      isbn: '9781250301697',
      candidate: selected,
      providers: [MetadataProviderKey.COMICVINE],
      languageRank: 1,
      agreementCount: 1,
      providerPriority: 1,
      providerResultRank: 0,
      yearDistance: 1,
    }
    const wrapper = await render()

    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Request')!
      .trigger('click')

    const payload = state.submit.mock.calls[0]![1] as { metadataSources: BookRequestMetadataSource[] }
    expect(payload.metadataSources).toHaveLength(20)
    expect(payload.metadataSources[0]).toMatchObject({ providerKey: MetadataProviderKey.COMICVINE, providerId: 'comicvine-1' })
  })

  it('sends the note and preferred formats selected in the request form', async () => {
    state.submit.mockResolvedValue(null)
    const wrapper = await render()

    await wrapper
      .findAll('button')
      .find((button) => button.text().includes('More options'))!
      .trigger('click')
    await wrapper.get('button[aria-label="Prefer EPUB"]').trigger('click')
    await wrapper.get('#request-note').setValue('Please use the illustrated edition')
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Request')!
      .trigger('click')

    expect(state.submit).toHaveBeenCalledWith(
      state.groups.value[0]!.candidate,
      expect.objectContaining({ preferredFormats: ['epub'], note: 'Please use the illustrated edition' }),
    )
  })

  it('offers comic archives beside book formats and sends them through the non-audio request', async () => {
    state.submit.mockResolvedValue(null)
    const wrapper = await render()
    await wrapper
      .findAll('button')
      .find((button) => button.text().includes('More options'))!
      .trigger('click')

    expect(wrapper.find('button[aria-label="Prefer EPUB"]').exists()).toBe(true)
    for (const format of ['CBZ', 'CBR', 'CB7', 'CBX']) {
      expect(wrapper.find(`button[aria-label="Prefer ${format}"]`).exists()).toBe(true)
    }
    expect(wrapper.find('button[aria-label="Prefer MP3"]').exists()).toBe(false)
    await wrapper.get('button[aria-label="Prefer CBZ"]').trigger('click')
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Request')!
      .trigger('click')

    expect(state.mediaKind.value).toBe('ebook')
    expect(state.submit).toHaveBeenCalledWith(state.groups.value[0]!.candidate, expect.objectContaining({ preferredFormats: ['cbz'] }))
  })

  it('shows the recommended ISBN and explains the deterministic ranking', async () => {
    state.hasPermission.mockImplementation((permission: string) => permission === Permission.BookRequestSelfFulfill)
    state.defaultFor.mockReturnValue({ libraryId: 4, libraryName: 'Novels', folderId: null })
    const wrapper = await render(document.body)
    onTestFinished(() => wrapper.unmount())

    expect(wrapper.findAll('button').find((button) => button.text() === 'Choose release')).toBeDefined()

    await wrapper.get('button[aria-label="How BookOrbit chooses the recommended ISBN"]').trigger('click')
    await vi.waitFor(() => {
      const explanation = document.body.querySelector('[role="dialog"]')?.textContent
      expect(explanation).toContain('How the recommended search is chosen')
      expect(explanation).toContain('ISBN 9780441013593')
      expect(explanation).toContain('Prefer the requested language')
    })

    await wrapper.get('button[aria-label="Choose an edition to search"]').trigger('click')
    await vi.waitFor(() => expect(document.body.querySelector('[role="menu"]')?.textContent).toContain('Recommended'))
  })

  it('makes the selected media kind visually distinct', async () => {
    const wrapper = await render()
    const ebook = wrapper.findAll('button').find((button) => button.text() === 'E-book')!
    const audiobook = wrapper.findAll('button').find((button) => button.text() === 'Audiobook')!

    expect(ebook.attributes('aria-pressed')).toBe('true')
    expect(ebook.classes()).toEqual(expect.arrayContaining(['bg-primary', 'text-primary-foreground']))
    expect(audiobook.attributes('aria-pressed')).toBe('false')
    expect(audiobook.classes()).toEqual(expect.arrayContaining(['text-foreground', 'hover:bg-accent']))

    await audiobook.trigger('click')

    expect(ebook.attributes('aria-pressed')).toBe('false')
    expect(ebook.classes()).toEqual(expect.arrayContaining(['text-foreground', 'hover:bg-accent']))
    expect(audiobook.attributes('aria-pressed')).toBe('true')
    expect(audiobook.classes()).toEqual(expect.arrayContaining(['bg-primary', 'text-primary-foreground']))
  })

  it('defaults a user with both fulfillment permissions to automation', async () => {
    state.hasPermission.mockImplementation(
      (permission: string) => permission === Permission.BookRequestAutoApprove || permission === Permission.BookRequestSelfFulfill,
    )
    state.defaultFor.mockReturnValue({ libraryId: 4, libraryName: 'Novels', folderId: null })
    state.submit.mockResolvedValue({ request: { id: 31, userId: 7, status: 'approved' }, subscribed: false })
    const wrapper = await render()

    const automatic = wrapper.findAll('button').find((button) => button.text() === 'Automatic')!
    const choose = wrapper.findAll('button').find((button) => button.text() === 'Choose a release')!
    expect(automatic.attributes('aria-pressed')).toBe('true')
    expect(automatic.classes()).toEqual(expect.arrayContaining(['bg-primary', 'text-primary-foreground']))
    expect(choose.attributes('aria-pressed')).toBe('false')
    expect(choose.classes()).toEqual(expect.arrayContaining(['text-foreground', 'hover:bg-accent']))
    expect(wrapper.find('button[aria-label="How BookOrbit chooses the recommended ISBN"]').exists()).toBe(false)

    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Get automatically')!
      .trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(state.submit).toHaveBeenCalledWith(state.groups.value[0]!.candidate, expect.objectContaining({ selfServe: false }))
    expect(state.push).not.toHaveBeenCalled()
    expect(wrapper.emitted('submitted')).toHaveLength(1)
  })

  it('lets a user with both fulfillment permissions open the release picker instead', async () => {
    state.hasPermission.mockImplementation(
      (permission: string) => permission === Permission.BookRequestAutoApprove || permission === Permission.BookRequestSelfFulfill,
    )
    state.defaultFor.mockReturnValue({ libraryId: 4, libraryName: 'Novels', folderId: null })
    state.submit.mockResolvedValue({ request: { id: 31, userId: 7, status: 'approved' }, subscribed: false })
    const wrapper = await render()

    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Choose a release')!
      .trigger('click')

    const automatic = wrapper.findAll('button').find((button) => button.text() === 'Automatic')!
    const choose = wrapper.findAll('button').find((button) => button.text() === 'Choose a release')!
    expect(automatic.attributes('aria-pressed')).toBe('false')
    expect(automatic.classes()).toEqual(expect.arrayContaining(['text-foreground', 'hover:bg-accent']))
    expect(choose.attributes('aria-pressed')).toBe('true')
    expect(choose.classes()).toEqual(expect.arrayContaining(['bg-primary', 'text-primary-foreground']))
    expect(wrapper.find('button[aria-label="How BookOrbit chooses the recommended ISBN"]').exists()).toBe(true)

    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Choose release')!
      .trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(state.submit).toHaveBeenCalledWith(state.groups.value[0]!.candidate, expect.objectContaining({ selfServe: true }))
    expect(state.push).toHaveBeenCalledWith({
      name: 'book-request-releases',
      params: { id: 31 },
      query: { isbn: '9780441013593' },
    })
  })

  it('offers a fresh search after every finished search, even when no result came from saved searches', async () => {
    const before = await render()
    expect(before.find('[data-testid="metadata-cache-search-fresh"]').exists()).toBe(false)
    before.unmount()

    state.hasSearched.value = true
    const wrapper = await render()
    await wrapper.get('[data-testid="metadata-cache-search-fresh"]').trigger('click')

    expect(wrapper.find('[data-testid="metadata-cache-notice"]').exists()).toBe(false)
    expect(state.searchFresh).toHaveBeenCalledTimes(1)
  })

  it('offers a one-off manual indexer search even when metadata results exist', async () => {
    state.hasPermission.mockImplementation(
      (permission: string) => permission === Permission.BookRequestAutoApprove || permission === Permission.BookRequestSelfFulfill,
    )
    state.defaultFor.mockReturnValue({ libraryId: 4, libraryName: 'Novels', folderId: null })
    state.hasSearched.value = true
    state.submitFreeText.mockResolvedValue({ request: { id: 32, userId: 7, status: 'approved' }, subscribed: false })
    const wrapper = await render()

    await wrapper.get('#request-title').setValue('The Ex Hex')
    await wrapper.get('#request-author').setValue('Erin Sterling')
    expect(
      wrapper
        .findAll('button')
        .find((button) => button.text() === 'Automatic')!
        .attributes('aria-pressed'),
    ).toBe('true')

    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Search indexers manually')!
      .trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(state.submitFreeText).toHaveBeenCalledWith({ title: 'The Ex Hex', author: 'Erin Sterling' }, expect.objectContaining({ selfServe: true }))
    expect(state.push).toHaveBeenCalledWith({ name: 'book-request-releases', params: { id: 32 }, query: {} })
  })

  it('lets a self-fulfilling user search the exact ISBN from a metadata row', async () => {
    state.hasPermission.mockImplementation((permission: string) => permission === Permission.BookRequestSelfFulfill)
    state.defaultFor.mockReturnValue({ libraryId: 4, libraryName: 'Novels', folderId: null })
    state.submit.mockResolvedValue({ request: { id: 31, userId: 7, status: 'approved' }, subscribed: false })
    const wrapper = await render()

    await wrapper
      .findAll('button')
      .find((button) => button.text().includes('2 ISBNs'))!
      .trigger('click')
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Find release')!
      .trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(state.submit).toHaveBeenCalledWith(
      expect.objectContaining({ providerId: 'google-1' }),
      expect.objectContaining({ isbn13: '9780441013593', providerKey: MetadataProviderKey.GOOGLE, providerId: 'google-1' }),
    )
    expect(state.push).toHaveBeenCalledWith({
      name: 'book-request-releases',
      params: { id: 31 },
      query: { isbn: '9780441013593' },
    })
  })

  /** The picker is a route on top of the list, and closing it goes back to whatever was underneath. */
  it('carries the list query into the picker and clears the ISBN of the last request', async () => {
    state.routeQuery = { tab: 'all', status: 'pending', isbn: '9780000000001' }
    state.hasPermission.mockImplementation((permission: string) => permission === Permission.BookRequestSelfFulfill)
    state.defaultFor.mockReturnValue({ libraryId: 4, libraryName: 'Novels', folderId: null })
    state.submit.mockResolvedValue({ request: { id: 31, userId: 7, status: 'approved' }, subscribed: false })
    const wrapper = await render()

    await wrapper
      .findAll('button')
      .find((button) => button.text().includes('2 ISBNs'))!
      .trigger('click')
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Find release')!
      .trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(state.push).toHaveBeenCalledWith({
      name: 'book-request-releases',
      params: { id: 31 },
      query: { tab: 'all', status: 'pending', isbn: '9780441013593' },
    })
  })
})

describe('RequestSearchPanel destination', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.mediaKind.value = 'ebook'
    state.libraries.value = [
      { id: 4, name: 'Novels', folders: [{ id: 9, path: '/books' }] },
      { id: 5, name: 'Audiobooks', folders: [{ id: 10, path: '/audio' }] },
    ]
    state.hasPermission.mockImplementation((permission: string) => permission === Permission.BookRequestAutoApprove)
    state.defaultFor.mockReturnValue(NO_DEFAULT)
  })

  /**
   * The regression this exists for. Nothing is preselected any more, so an auto-approving
   * requester sits on an unpicked select by default; reading that as "no destination" disabled
   * every Request button on any instance that had defaults configured.
   */
  it('lets an auto-approving requester submit on the instance default alone', async () => {
    state.defaultFor.mockReturnValue({ libraryId: 4, libraryName: 'Novels', folderId: 9 })

    const wrapper = await render()

    expect(blockingHint(wrapper)).toBe(false)
  })

  it('names the instance default rather than leaving the select blank', async () => {
    state.defaultFor.mockReturnValue({ libraryId: 4, libraryName: 'Novels', folderId: 9 })

    const wrapper = await render()

    expect(wrapper.get('#request-library').text()).toContain('Default (Novels)')
  })

  it('still blocks an auto-approving requester when there is no default either', async () => {
    const wrapper = await render()

    expect(blockingHint(wrapper)).toBe(true)
  })

  it('stops blocking once a library is picked by hand', async () => {
    const wrapper = await render()
    expect(blockingHint(wrapper)).toBe(true)

    await wrapper.get('#request-library').setValue('4')

    expect(blockingHint(wrapper)).toBe(false)
  })

  /** Only the auto-approving requester is stuck; everyone else has an approver to decide. */
  it('never blocks a requester whose requests go to an approver', async () => {
    state.hasPermission.mockReturnValue(false)

    const wrapper = await render()

    expect(blockingHint(wrapper)).toBe(false)
  })

  /** The default is per medium, so the answer has to follow the segmented control. */
  it('reads the default for the medium currently selected', async () => {
    state.defaultFor.mockImplementation((kind: BookRequestMediaKind) =>
      kind === 'audiobook' ? { libraryId: 5, libraryName: 'Audiobooks', folderId: 10 } : NO_DEFAULT,
    )

    const wrapper = await render()
    expect(blockingHint(wrapper)).toBe(true)

    state.mediaKind.value = 'audiobook'
    await wrapper.vm.$nextTick()

    expect(blockingHint(wrapper)).toBe(false)
    expect(wrapper.get('#request-library').text()).toContain('Default (Audiobooks)')
  })

  /**
   * The folder a request carries is what it is filed into, so an untouched form must not stamp
   * every request with whichever folder a library lists first when the operator chose another.
   */
  describe('folder inside the chosen library', () => {
    const NOVELS_DEFAULT = { libraryId: 4, libraryName: 'Novels', folderId: 9 }

    beforeEach(() => {
      state.libraries.value = [
        {
          id: 4,
          name: 'Novels',
          folders: [
            { id: 8, path: '/books/first' },
            { id: 9, path: '/books/default' },
          ],
        },
        {
          id: 5,
          name: 'Audiobooks',
          folders: [
            { id: 10, path: '/audio/first' },
            { id: 11, path: '/audio/default' },
          ],
        },
      ]
      state.defaultFor.mockImplementation((kind: BookRequestMediaKind) =>
        kind === 'audiobook' ? { libraryId: 5, libraryName: 'Audiobooks', folderId: 11 } : NOVELS_DEFAULT,
      )
      state.submit.mockResolvedValue({ request: { id: 31, userId: 7, status: 'approved' }, subscribed: false })

      const candidate: MetadataCandidate = {
        provider: MetadataProviderKey.GOOGLE,
        providerId: 'google-1',
        title: 'One Dark Window',
        isbn13: '9780441013593',
        publishedYear: 2022,
        language: 'en',
      }
      const choice = {
        isbn: '9780441013593',
        candidate,
        providers: [MetadataProviderKey.GOOGLE],
        languageRank: 1,
        agreementCount: 1,
        providerPriority: 0,
        providerResultRank: 0,
        yearDistance: 0,
      }
      state.groups.value = [
        {
          key: 'one-dark-window',
          candidate,
          candidates: [candidate],
          isbns: ['9780441013593'],
          isbnChoices: [choice],
          recommendedIsbnChoice: choice,
          title: 'One Dark Window',
          authors: ['Rachel Gillig'],
          coverUrl: null,
          coverUrls: [],
          publishedYear: 2022,
          providers: [MetadataProviderKey.GOOGLE],
          availability: null,
          pairAvailability: null,
          audioCoverUrls: [],
        },
      ]
    })

    async function submit(wrapper: Awaited<ReturnType<typeof render>>) {
      await wrapper
        .findAll('button')
        .find((button) => button.text() === 'Get automatically')!
        .trigger('click')
      await new Promise((resolve) => setTimeout(resolve, 0))
    }

    function submitted() {
      return state.submit.mock.calls[0]![1] as { targetLibraryId: number | null; targetFolderId: number | null }
    }

    it('submits the only writable library for manual approval without an instance default', async () => {
      state.hasPermission.mockImplementation((permission: string) => permission === Permission.BookRequestAccess)
      state.defaultFor.mockReturnValue(NO_DEFAULT)
      state.libraries.value[1]!.readOnly = true
      const wrapper = await render()

      expect((wrapper.get('#request-library').element as HTMLSelectElement).value).toBe('4')
      await wrapper
        .findAll('button')
        .find((button) => button.text() === 'Request')!
        .trigger('click')
      expect(submitted()).toMatchObject({ targetLibraryId: 4, targetFolderId: 8 })
    })

    it('allows the requester to leave the choice to the approver even after a library refresh', async () => {
      state.hasPermission.mockReturnValue(false)
      state.defaultFor.mockReturnValue(NO_DEFAULT)
      state.libraries.value = [state.libraries.value[0]!]
      const wrapper = await render()
      await wrapper.get('#request-library').setValue('')
      state.libraries.value = [...state.libraries.value]
      await wrapper.vm.$nextTick()
      await wrapper
        .findAll('button')
        .find((button) => button.text() === 'Request')!
        .trigger('click')
      expect(submitted()).toMatchObject({ targetLibraryId: null, targetFolderId: null })
    })

    /** The reported case: one library the requester can see, preselected, with a default folder that is not its first. */
    it('starts a preselected single library on the default folder instead of its first', async () => {
      state.libraries.value = [state.libraries.value[0]!]

      const wrapper = await render()

      expect((wrapper.get('#request-folder').element as HTMLSelectElement).value).toBe('9')
      await submit(wrapper)
      expect(submitted()).toMatchObject({ targetLibraryId: 4, targetFolderId: 9 })
    })

    it('starts the default library on the default folder when it is picked by hand', async () => {
      const wrapper = await render()

      await wrapper.get('#request-library').setValue('4')

      expect((wrapper.get('#request-folder').element as HTMLSelectElement).value).toBe('9')
      await submit(wrapper)
      expect(submitted()).toMatchObject({ targetLibraryId: 4, targetFolderId: 9 })
    })

    it('starts any other library on its first folder', async () => {
      const wrapper = await render()

      await wrapper.get('#request-library').setValue('5')

      expect((wrapper.get('#request-folder').element as HTMLSelectElement).value).toBe('10')
      await submit(wrapper)
      expect(submitted()).toMatchObject({ targetLibraryId: 5, targetFolderId: 10 })
    })

    it('sends no folder while no library is chosen, so the server applies the default itself', async () => {
      const wrapper = await render()

      await submit(wrapper)

      expect(submitted()).toMatchObject({ targetLibraryId: null, targetFolderId: null })
    })

    it('keeps a folder the requester picked, including the first one', async () => {
      const wrapper = await render()
      await wrapper.get('#request-library').setValue('4')

      await wrapper.get('#request-folder').setValue('8')

      await submit(wrapper)
      expect(submitted()).toMatchObject({ targetLibraryId: 4, targetFolderId: 8 })
    })

    it('forgets a folder pick when the library changes, even if the library is chosen again', async () => {
      const wrapper = await render()
      await wrapper.get('#request-library').setValue('4')
      await wrapper.get('#request-folder').setValue('8')

      await wrapper.get('#request-library').setValue('5')
      await wrapper.get('#request-library').setValue('4')

      expect((wrapper.get('#request-folder').element as HTMLSelectElement).value).toBe('9')
    })

    /** Both defaults can sit in one library, and an untouched folder has to follow the medium. */
    it('moves an untouched folder to the default of the medium the requester switches to', async () => {
      state.libraries.value = [
        {
          id: 4,
          name: 'Library',
          folders: [
            { id: 8, path: '/a' },
            { id: 9, path: '/b' },
            { id: 10, path: '/c' },
          ],
        },
      ]
      state.defaultFor.mockImplementation((kind: BookRequestMediaKind) => ({
        libraryId: 4,
        libraryName: 'Library',
        folderId: kind === 'ebook' ? 9 : 10,
      }))
      const wrapper = await render()
      expect((wrapper.get('#request-folder').element as HTMLSelectElement).value).toBe('9')

      state.mediaKind.value = 'audiobook'
      await wrapper.vm.$nextTick()

      expect((wrapper.get('#request-folder').element as HTMLSelectElement).value).toBe('10')
    })

    it('keeps a folder the requester picked when they switch medium', async () => {
      state.libraries.value = [
        {
          id: 4,
          name: 'Library',
          folders: [
            { id: 8, path: '/a' },
            { id: 9, path: '/b' },
            { id: 10, path: '/c' },
          ],
        },
      ]
      state.defaultFor.mockImplementation((kind: BookRequestMediaKind) => ({
        libraryId: 4,
        libraryName: 'Library',
        folderId: kind === 'ebook' ? 9 : 10,
      }))
      const wrapper = await render()
      await wrapper.get('#request-folder').setValue('8')

      state.mediaKind.value = 'audiobook'
      await wrapper.vm.$nextTick()

      expect((wrapper.get('#request-folder').element as HTMLSelectElement).value).toBe('8')
    })

    it('ignores a default folder the library does not list', async () => {
      state.defaultFor.mockReturnValue({ ...NOVELS_DEFAULT, folderId: 99 })
      const wrapper = await render()

      await wrapper.get('#request-library').setValue('4')

      expect((wrapper.get('#request-folder').element as HTMLSelectElement).value).toBe('8')
    })
  })
})

/**
 * The escape hatch for a work no metadata provider carries. Gated twice over: only after a search
 * that found nothing, and only for somebody who will pick the release themselves, because an
 * approver handed a row that says nothing but a typed string cannot tell what was meant.
 */
describe('RequestSearchPanel free-text fallback', () => {
  const ACTION = 'Search indexers'

  beforeEach(() => {
    vi.clearAllMocks()
    state.mediaKind.value = 'ebook'
    state.libraries.value = [{ id: 4, name: 'Novels', folders: [{ id: 9, path: '/books' }] }]
    state.defaultFor.mockReturnValue({ libraryId: 4, libraryName: 'Novels', folderId: 9 })
    state.hasSearched.value = true
    state.checkFreeText.mockResolvedValue(null)
    state.hasPermission.mockImplementation((permission: string) => permission === Permission.BookRequestSelfFulfill)
  })

  /** Past the hint debounce, then let its promise resolve. */
  async function settleHint(wrapper: Awaited<ReturnType<typeof render>>) {
    await new Promise((resolve) => setTimeout(resolve, 400))
    await wrapper.vm.$nextTick()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  async function typeTitle(wrapper: Awaited<ReturnType<typeof render>>, value = 'An Untracked Novel') {
    await wrapper.find('#request-title').setValue(value)
    await new Promise((resolve) => setTimeout(resolve, 0))
    return wrapper
  }

  it('offers a direct indexer search once a provider search comes back empty', async () => {
    const wrapper = await typeTitle(await render())
    expect(wrapper.text()).toContain(ACTION)
  })

  it('never offers it to somebody who cannot fulfil their own requests', async () => {
    state.hasPermission.mockReturnValue(false)

    const wrapper = await typeTitle(await render())
    expect(wrapper.text()).not.toContain(ACTION)
  })

  describe('for a requester whose requests go to an approver', () => {
    const REQUEST_ANYWAY = 'Request anyway'

    beforeEach(() => {
      state.hasPermission.mockImplementation((permission: string) => permission === Permission.BookRequestAccess)
    })

    async function requestAnyway(wrapper: Awaited<ReturnType<typeof render>>) {
      await wrapper
        .findAll('button')
        .find((button) => button.text() === REQUEST_ANYWAY)!
        .trigger('click')
      await new Promise((resolve) => setTimeout(resolve, 0))
    }

    it('offers the typed title as a request once a provider search comes back empty', async () => {
      const wrapper = await typeTitle(await render())

      expect(wrapper.text()).toContain(REQUEST_ANYWAY)
      expect(wrapper.text()).toContain('A note for the approver under More options helps them find the right book.')
    })

    it('does not offer it before a search has been run', async () => {
      state.hasSearched.value = false

      const wrapper = await typeTitle(await render())
      expect(wrapper.text()).not.toContain(REQUEST_ANYWAY)
    })

    it('leaves out the approver for a requester whose requests approve themselves', async () => {
      state.hasPermission.mockImplementation(
        (permission: string) => permission === Permission.BookRequestAccess || permission === Permission.BookRequestAutoApprove,
      )

      const wrapper = await typeTitle(await render())
      expect(wrapper.text()).toContain(REQUEST_ANYWAY)
      expect(wrapper.text()).not.toContain('approver under More options')
    })

    it('says what the queue already has, before anything is created', async () => {
      state.checkFreeText.mockResolvedValue({ ownedBookId: null, existingRequestId: 5, alreadySubscribed: false })

      const wrapper = await typeTitle(await render())
      await settleHint(wrapper)

      expect(wrapper.text()).toContain('Already requested by someone else')
      expect(state.submitFreeText).not.toHaveBeenCalled()
    })

    it('sends it with the note to the approver and stays on the search', async () => {
      state.submitFreeText.mockResolvedValue({ request: { id: 32, userId: 7, status: 'pending' }, subscribed: false })

      const wrapper = await typeTitle(await render())
      await wrapper.find('#request-note').setValue('The 1998 paperback')
      await requestAnyway(wrapper)

      expect(state.submitFreeText).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'An Untracked Novel' }),
        expect.objectContaining({ selfServe: false, note: 'The 1998 paperback' }),
      )
      expect(state.push).not.toHaveBeenCalled()
      expect(wrapper.emitted('submitted')).toHaveLength(1)
    })

    it('requests both media as typed in pair mode', async () => {
      state.pairMode.value = true
      state.submitPairFreeText.mockResolvedValue({
        ebook: { request: { id: 40, userId: 7, status: 'pending' }, subscribed: false },
        audiobook: { request: { id: 41, userId: 7, status: 'pending' }, subscribed: false },
      })

      try {
        const wrapper = await typeTitle(await render())
        await requestAnyway(wrapper)

        expect(state.submitPairFreeText).toHaveBeenCalledWith(
          expect.objectContaining({ title: 'An Untracked Novel' }),
          expect.objectContaining({ selfServe: false }),
        )
        expect(state.push).not.toHaveBeenCalled()
      } finally {
        state.pairMode.value = false
      }
    })
  })

  it('does not offer it before a search has been run', async () => {
    state.hasSearched.value = false

    const wrapper = await typeTitle(await render())
    expect(wrapper.text()).not.toContain(ACTION)
  })

  it('says what the library already has, before anything is created', async () => {
    state.checkFreeText.mockResolvedValue({ ownedBookId: 12, existingRequestId: null, alreadySubscribed: false })

    const wrapper = await typeTitle(await render())
    await settleHint(wrapper)

    expect(wrapper.text()).toContain('Already in your library')
    expect(state.submitFreeText).not.toHaveBeenCalled()
  })

  /**
   * The empty state stays on screen while somebody keeps typing, so an unthrottled hint asked the
   * server once per keystroke.
   */
  it('asks about the typed text once, not once per keystroke', async () => {
    state.checkFreeText.mockResolvedValue(null)
    const wrapper = await render()

    for (const value of ['A', 'An', 'An U', 'An Untracked Novel']) {
      await wrapper.find('#request-title').setValue(value)
    }
    await settleHint(wrapper)

    expect(state.checkFreeText).toHaveBeenCalledTimes(1)
    expect(state.checkFreeText).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'An Untracked Novel' }))
  })

  /**
   * The refusals this endpoint raises are copy this application wrote about rules this instance
   * applies, so they have to arrive translated. The server sentence stays only for what nothing
   * classified, which is what makes the generic fallback the last resort rather than the norm.
   */
  it('shows the translated refusal rather than the English sentence beside it', async () => {
    state.submitFreeText.mockResolvedValue(null)
    state.lastFailure.value = {
      code: 'SUBMIT_SELF_SERVE_LIMIT',
      meta: { limit: 10 },
      message: 'Finish or cancel some downloads first: 10 can be in flight at once',
    }

    const wrapper = await typeTitle(await render())
    await wrapper
      .findAll('button')
      .find((button) => button.text().includes(ACTION))!
      .trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(state.toastError).toHaveBeenCalledWith('Finish or cancel some downloads first: you can have 10 in flight at once')
    expect(state.push).not.toHaveBeenCalled()
  })

  it('falls back to its own message when the server classified nothing', async () => {
    state.submitFreeText.mockResolvedValue(null)
    state.lastFailure.value = null

    const wrapper = await typeTitle(await render())
    await wrapper
      .findAll('button')
      .find((button) => button.text().includes(ACTION))!
      .trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(state.toastError).toHaveBeenCalledWith('Could not submit that request')
  })

  it('creates a self-serve request and goes straight to the picker', async () => {
    state.submitFreeText.mockResolvedValue({ request: { id: 31, userId: 7, status: 'approved' }, subscribed: false })

    const wrapper = await typeTitle(await render())
    await wrapper
      .findAll('button')
      .find((button) => button.text().includes(ACTION))!
      .trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(state.submitFreeText).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'An Untracked Novel' }),
      expect.objectContaining({ selfServe: true }),
    )
    expect(state.push).toHaveBeenCalledWith({ name: 'book-request-releases', params: { id: 31 }, query: {} })
  })

  /** Somebody else is already fetching this work, so there is nothing of ours to pick a release for. */
  it("stays put when the request folds into somebody else's live one", async () => {
    state.submitFreeText.mockResolvedValue({ request: { id: 31, userId: 99, status: 'approved' }, subscribed: true })

    const wrapper = await typeTitle(await render())
    await wrapper
      .findAll('button')
      .find((button) => button.text().includes(ACTION))!
      .trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(state.push).not.toHaveBeenCalled()
  })

  /**
   * Choosing a release twice folds you into your *own* row, which still reports `subscribed`. Being
   * told you joined a queue you are already at the front of is wrong; ownership decides, not the flag.
   */
  it('returns you to your own picker when the work folds into a request you already own', async () => {
    state.submitFreeText.mockResolvedValue({ request: { id: 31, userId: 7, status: 'approved' }, subscribed: true })

    const wrapper = await typeTitle(await render())
    await wrapper
      .findAll('button')
      .find((button) => button.text().includes(ACTION))!
      .trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(state.push).toHaveBeenCalledWith({ name: 'book-request-releases', params: { id: 31 }, query: {} })
  })

  /**
   * One live request per work, so a self-fulfiller's submission cannot open a row beside somebody
   * else's: the server hands them that row instead, and the picker is where they were going.
   */
  it('goes to the picker for a request the server handed over to the caller', async () => {
    state.submitFreeText.mockResolvedValue({
      request: { id: 31, userId: 99, fulfillerUserId: 7, status: 'approved' },
      subscribed: true,
    })

    const wrapper = await typeTitle(await render())
    await wrapper
      .findAll('button')
      .find((button) => button.text().includes(ACTION))!
      .trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(state.push).toHaveBeenCalledWith({ name: 'book-request-releases', params: { id: 31 }, query: {} })
  })

  /** Somebody else took it on, so the requester it names is no longer the one driving it either. */
  it('stays put on a request somebody else was handed', async () => {
    state.submitFreeText.mockResolvedValue({
      request: { id: 31, userId: 7, fulfillerUserId: 99, status: 'approved' },
      subscribed: true,
    })

    const wrapper = await typeTitle(await render())
    await wrapper
      .findAll('button')
      .find((button) => button.text().includes(ACTION))!
      .trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(state.push).not.toHaveBeenCalled()
  })

  /** A settled row has no picker to return to, so folding into one is just a subscription. */
  it('does not send you to a picker for a request that already finished', async () => {
    state.submitFreeText.mockResolvedValue({ request: { id: 31, userId: 7, status: 'available' }, subscribed: true })

    const wrapper = await typeTitle(await render())
    await wrapper
      .findAll('button')
      .find((button) => button.text().includes(ACTION))!
      .trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(state.push).not.toHaveBeenCalled()
  })

  it('orders an audiobook request’s cover art by the Audiobook cover rule', async () => {
    await render()

    expect(state.coverOrder?.value).toEqual(['amazon', 'itunes'])
    state.mediaKind.value = 'audiobook'
    expect(state.coverOrder?.value).toEqual(['audible', 'itunes'])
  })
})

describe('RequestSearchPanel pair mode', () => {
  const dune: MetadataCandidate = {
    provider: MetadataProviderKey.GOOGLE,
    providerId: 'google-dune',
    title: 'Dune',
    authors: ['Frank Herbert'],
    coverUrl: 'https://covers.test/portrait.jpg',
  }
  const OWNED = { ownedBookId: 42, existingRequestId: null, existingRequestStatus: null, alreadySubscribed: false }

  function group(pairAvailability: CandidateGroup['pairAvailability']): CandidateGroup {
    return {
      key: 'dune',
      candidate: dune,
      candidates: [dune],
      isbns: [],
      isbnChoices: [],
      recommendedIsbnChoice: null,
      title: 'Dune',
      authors: ['Frank Herbert'],
      coverUrl: 'https://covers.test/portrait.jpg',
      coverUrls: ['https://covers.test/portrait.jpg'],
      publishedYear: 1965,
      providers: [MetadataProviderKey.GOOGLE],
      availability: null,
      pairAvailability,
      audioCoverUrls: ['https://covers.test/square.jpg'],
    }
  }

  function button(wrapper: Awaited<ReturnType<typeof render>>, text: string) {
    return wrapper.findAll('button').find((candidate) => candidate.text() === text)
  }

  beforeEach(() => {
    vi.clearAllMocks()
    state.mediaKind.value = 'ebook'
    state.pairMode.value = false
    state.hasSearched.value = false
    state.hasPermission.mockReturnValue(false)
    state.defaultFor.mockReturnValue(NO_DEFAULT)
    state.providers.value = [{ key: MetadataProviderKey.GOOGLE, label: 'Google Books', identifiable: true }]
    state.libraries.value = [
      { id: 1, name: 'Books', folders: [{ id: 11, path: '/books' }], organizationMode: 'book_per_folder' },
      { id: 2, name: 'Audiobooks', folders: [{ id: 21, path: '/audiobooks' }], organizationMode: 'book_per_folder' },
    ]
  })

  it('offers a narrator only where an audiobook is asked for, and sends the one picked from the results', async () => {
    state.groups.value = [{ ...group(null), candidates: [{ ...dune, narrators: ['Simon Vance'] }] }]
    state.submit.mockResolvedValue({ request: { id: 5, mediaKind: 'audiobook', status: 'pending', userId: 7, narrator: null }, subscribed: false })
    const wrapper = await render()
    expect(wrapper.find('[data-testid="request-narrator"]').exists()).toBe(false)

    await button(wrapper, 'Audiobook')!.trigger('click')
    await button(wrapper, 'Simon Vance')!.trigger('click')
    const field = wrapper.get<HTMLInputElement>('[data-testid="request-narrator"]')
    expect(field.element.value).toBe('Simon Vance')
    expect(button(wrapper, 'Simon Vance')!.attributes('aria-pressed')).toBe('true')

    await button(wrapper, 'Request')!.trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(state.submit).toHaveBeenCalledWith(dune, expect.objectContaining({ narrator: 'Simon Vance' }))
    // The next book has its own readers.
    expect(field.element.value).toBe('')
  })

  it('says whose recording is on its way when the book was already requested with another narrator', async () => {
    state.groups.value = [group(null)]
    state.submit.mockResolvedValue({
      request: { id: 5, mediaKind: 'audiobook', status: 'approved', userId: 9, narrator: 'Scott Brick' },
      subscribed: true,
    })
    const wrapper = await render()
    await button(wrapper, 'Audiobook')!.trigger('click')
    await wrapper.get('[data-testid="request-narrator"]').setValue('Simon Vance')

    await button(wrapper, 'Request')!.trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(toast.success).toHaveBeenCalledWith('Added you to the existing audiobook request, which asks for Scott Brick')
  })

  it('keeps the narrator out of an ebook request', async () => {
    state.groups.value = [group(null)]
    state.submit.mockResolvedValue(null)
    const wrapper = await render()
    await button(wrapper, 'Audiobook')!.trigger('click')
    await wrapper.get('[data-testid="request-narrator"]').setValue('Simon Vance')
    await button(wrapper, 'E-book')!.trigger('click')

    await button(wrapper, 'Request')!.trigger('click')

    expect(state.submit).toHaveBeenCalledWith(dune, expect.objectContaining({ narrator: null }))
  })

  it('offers Both beside the two media it combines, and searches both media at once', async () => {
    state.hasSearched.value = true
    const wrapper = await render()
    await wrapper.get('#request-title').setValue('Dune')

    const choices = wrapper
      .findAll('fieldset')[0]!
      .findAll('button')
      .map((choice) => choice.text())
    // Comics are never offered here; the server only keeps accepting them for released iOS builds.
    expect(choices).toEqual(['E-book', 'Audiobook', 'Both'])

    await button(wrapper, 'Both')!.trigger('click')

    expect(state.pairMode.value).toBe(true)
    expect(state.mediaKind.value).toBe('ebook')
    expect(button(wrapper, 'Both')!.attributes('aria-pressed')).toBe('true')
    expect(state.search).toHaveBeenLastCalledWith(expect.objectContaining({ mediaKinds: ['ebook', 'audiobook'] }))
    expect(state.search).toHaveBeenLastCalledWith(expect.not.objectContaining({ mediaKind: expect.anything() }))
  })

  it('starts both halves in the only writable library when manual approval is required', async () => {
    state.pairMode.value = true
    state.libraries.value = [state.libraries.value[0]!]
    state.groups.value = [group({ ebook: null, audiobook: null })]
    state.submitPair.mockResolvedValue(null)
    const wrapper = await render()

    await button(wrapper, 'Request both')!.trigger('click')

    const destination = expect.objectContaining({ targetLibraryId: 1, targetFolderId: 11 })
    expect(state.submitPair).toHaveBeenCalledWith(dune, expect.objectContaining({ ebook: destination, audiobook: destination }))
  })

  it('shows where each half stands and submits both, each to its own library', async () => {
    state.pairMode.value = true
    state.groups.value = [group({ ebook: null, audiobook: null })]
    state.submitPair.mockResolvedValue(null)
    const wrapper = await render()

    await wrapper.get('#request-library').setValue('1')
    await wrapper.get('#request-audio-library').setValue('2')
    expect(wrapper.text().match(/Not requested/g)).toHaveLength(2)

    await button(wrapper, 'Request both')!.trigger('click')

    expect(state.submitPair).toHaveBeenCalledWith(
      dune,
      expect.objectContaining({
        ebook: expect.objectContaining({ targetLibraryId: 1, coverUrl: 'https://covers.test/portrait.jpg' }),
        audiobook: expect.objectContaining({ targetLibraryId: 2, coverUrl: 'https://covers.test/square.jpg' }),
      }),
    )
    expect(state.submit).not.toHaveBeenCalled()
  })

  it("starts each half of a pair on the default folder of its own medium's library", async () => {
    state.pairMode.value = true
    state.libraries.value = [
      {
        id: 1,
        name: 'Books',
        folders: [
          { id: 11, path: '/books/first' },
          { id: 12, path: '/books/default' },
        ],
        organizationMode: 'book_per_folder',
      },
      {
        id: 2,
        name: 'Audiobooks',
        folders: [
          { id: 21, path: '/audio/first' },
          { id: 22, path: '/audio/default' },
        ],
        organizationMode: 'book_per_folder',
      },
    ]
    state.defaultFor.mockImplementation((kind: BookRequestMediaKind) =>
      kind === 'ebook' ? { libraryId: 1, libraryName: 'Books', folderId: 12 } : { libraryId: 2, libraryName: 'Audiobooks', folderId: 22 },
    )
    state.groups.value = [group({ ebook: null, audiobook: null })]
    state.submitPair.mockResolvedValue(null)
    const wrapper = await render()

    await wrapper.get('#request-library').setValue('1')
    await wrapper.get('#request-audio-library').setValue('2')
    await button(wrapper, 'Request both')!.trigger('click')

    expect(state.submitPair).toHaveBeenCalledWith(
      dune,
      expect.objectContaining({
        ebook: expect.objectContaining({ targetLibraryId: 1, targetFolderId: 12 }),
        audiobook: expect.objectContaining({ targetLibraryId: 2, targetFolderId: 22 }),
      }),
    )
  })

  it('asks only for the missing format, aimed at the copy already on the shelf', async () => {
    state.pairMode.value = true
    state.groups.value = [group({ ebook: OWNED, audiobook: null })]
    state.submit.mockResolvedValue(null)
    const wrapper = await render()

    expect(wrapper.text()).toContain('In your library')
    await button(wrapper, 'Request audiobook')!.trigger('click')

    expect(state.submit).toHaveBeenCalledWith(dune, expect.objectContaining({ mediaKind: 'audiobook', targetBookId: 42 }))
    expect(state.submitPair).not.toHaveBeenCalled()
  })

  it('says before submitting whether the pair will arrive as one book or two', async () => {
    state.pairMode.value = true
    state.groups.value = [group({ ebook: null, audiobook: null })]
    const wrapper = await render()

    await wrapper.get('#request-library').setValue('1')
    await wrapper.get('#request-audio-library').setValue('1')
    expect(wrapper.text()).toContain('Both formats arrive as one book in Books.')

    await wrapper.get('#request-audio-library').setValue('2')
    expect(wrapper.text()).toContain('they arrive as two books')
  })

  it('offers nothing to press once both formats are already in the library', async () => {
    state.pairMode.value = true
    state.groups.value = [group({ ebook: OWNED, audiobook: { ...OWNED, ownedBookId: 43 } })]
    const wrapper = await render()

    const owned = wrapper.findAll('button').find((candidate) => candidate.text() === 'In your library')
    expect(owned?.attributes('disabled')).toBeDefined()
  })

  it('offers a format preference row for each half', async () => {
    state.pairMode.value = true
    const wrapper = await render()

    await button(wrapper, 'More options')!.trigger('click')

    expect(wrapper.text()).toContain('Preferred e-book formats')
    expect(wrapper.text()).toContain('Preferred audiobook formats')
    expect(wrapper.find('button[aria-label="Prefer M4B"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Prefer EPUB"]').exists()).toBe(true)
  })
})
