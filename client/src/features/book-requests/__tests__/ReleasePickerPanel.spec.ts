import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import type { DOMWrapper, VueWrapper } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Permission } from '@bookorbit/types'
import type { BookRequestItem, IndexerSearchStatus, ReleaseCandidateItem } from '@bookorbit/types'

const api = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>()
vi.mock('@/lib/api', () => ({ api: (...args: [string, RequestInit?]) => api(...args) }))
// The panel reads whether the viewer moderates the queue, which decides whether it asks the admin
// or the self-fulfil endpoint. Stubbed rather than pulled in: the real composable reaches `useAuth`,
// which builds the router at module scope.
const hasPermission = vi.fn<(permission: string) => boolean>()
vi.mock('@/features/auth/composables/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: (permission: string) => hasPermission(permission) }),
}))
// A route that can move, so a pair's tabs and the hop after a send can be followed. Pushing to a
// release picker moves it the way the router would; every other destination is only recorded.
const nav = vi.hoisted(() => ({
  route: null as unknown as { params: { id: string }; query: Record<string, string> },
  push: vi.fn<(to: { name: string; params?: { id: number } }) => void>(),
}))
vi.mock('vue-router', async () => {
  const { reactive } = await import('vue')
  nav.route = reactive({ params: { id: '7' }, query: {} })
  return { useRoute: () => nav.route, useRouter: () => ({ push: nav.push }) }
})
// The real composable builds the router at module scope.
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: { value: { id: 1 } } }) }))

import ReleasePickerPanel from '../components/ReleasePickerPanel.vue'
import { clearReleaseSearchCache } from '../composables/useReleasePicker'

function request(overrides: Partial<BookRequestItem> = {}): BookRequestItem {
  return {
    id: 7,
    userId: 1,
    requesterUsername: 'neon',
    requesterName: 'Neon',
    mediaKind: 'ebook',
    status: 'approved',
    preferredFormats: ['epub'],
    note: null,
    targetLibraryId: 1,
    targetLibraryName: 'Books',
    targetFolderId: null,
    decidedByUserId: null,
    decidedByUsername: null,
    decidedByName: null,
    decidedAt: null,
    decisionNote: null,
    matchedBookId: null,
    bookDockFileId: null,
    selfServe: false,
    fulfillerUserId: null,
    statusReason: null,
    failureCode: null,
    failureMeta: null,
    subscribers: [],
    download: null,
    dismissed: false,
    companionRequestId: null,
    targetBookId: null,
    createdAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:00:00.000Z',
    title: 'Spark of the Everflame',
    subtitle: null,
    authors: ['Penn Cole'],
    seriesName: null,
    seriesIndex: null,
    isbn10: null,
    isbn13: null,
    publishedYear: 2024,
    language: null,
    coverUrl: null,
    providerKey: null,
    providerId: null,
    metadataSources: [],
    ...overrides,
  }
}

function release(overrides: Partial<ReleaseCandidateItem> = {}): ReleaseCandidateItem {
  return {
    indexerId: 1,
    indexerName: 'MyAnonaMouse',
    guid: 'g1',
    title: 'Spark of the Everflame',
    infoUrl: null,
    sizeBytes: 3_100_000,
    seeders: 506,
    leechers: 2,
    format: 'epub',
    formats: ['epub', 'azw3', 'mobi'],
    language: 'ENG',
    narrators: [],
    series: [],
    abridged: null,
    dramatized: false,
    grabs: null,
    hasCover: false,
    fileCount: null,
    freeleech: false,
    vipOnly: false,
    alreadyGrabbed: false,
    publishedAt: '2023-08-05T00:00:00.000Z',
    audio: null,
    score: 89,
    tier: null,
    tierName: null,
    profileMismatch: null,
    reasons: [{ code: 'titleMatch', points: 55 }],
    ...overrides,
  }
}

function audio(bitrateKbps: number) {
  return { bitrateKbps, bitrateMode: 'CBR', channels: 2, samplingRateHz: 44100, durationSeconds: 3600, chapterCount: null }
}

function status(overrides: Partial<IndexerSearchStatus> = {}): IndexerSearchStatus {
  return {
    indexerId: 1,
    indexerName: 'MyAnonaMouse',
    color: null,
    ok: true,
    count: 1,
    filtered: 0,
    query: { kind: 'titleAuthor', value: 'Spark of the Everflame Penn Cole' },
    seedsBack: true,
    delivery: 'torrent',
    ...overrides,
  }
}

/** A tracker release and a plain HTTP library release, which is the mix that exposed the bugs. */
const MIXED = {
  releases: [release(), release({ indexerId: 2, indexerName: 'Library Genesis', guid: 'g2', seeders: null, format: 'epub', formats: ['epub'] })],
  criteria: {
    title: 'Spark of the Everflame',
    authors: ['Penn Cole'],
    isbn10: '1234567890',
    isbn13: '9781234567897',
    activeIsbn: '9781234567897',
    isbns: ['9781234567897'],
    mediaKind: 'ebook',
    language: 'en',
    preferredFormats: ['epub'],
  },
  indexers: [
    status(),
    status({
      indexerId: 2,
      indexerName: 'Library Genesis',
      query: { kind: 'isbn', value: '9781234567897' },
      seedsBack: false,
      delivery: 'file',
    }),
  ],
  uncoveredIndexerCount: 0,
  enabledIndexerCount: 2,
  configuredIndexerCount: 2,
  profileActive: false,
  searchedAt: '2026-08-20T00:00:00.000Z',
  cached: false,
}

function respond(body: unknown) {
  return Promise.resolve({ ok: true, json: () => Promise.resolve(body) } as Response)
}

function refuse(body: unknown) {
  return Promise.resolve({ ok: false, status: 400, json: () => Promise.resolve(body) } as Response)
}

/** Whatever the picker asks about a release's files, so a click reaches the grab it is testing. */
const READY_INSPECTION = {
  source: 'torrent_file',
  status: 'ready',
  files: [{ path: 'book.epub', sizeBytes: 100, bookFile: true }],
  totalFiles: 1,
  primaryFileCount: 1,
  truncated: false,
  units: [],
  unitCount: 1,
  ignoredFileCount: 0,
  containerCount: 0,
}

/** One box per release; the group headings around them are not releases. */
function releaseRows(wrapper: VueWrapper): DOMWrapper<Element>[] {
  return wrapper.findAll('li[data-release]')
}

async function openDetails(wrapper: VueWrapper) {
  for (const row of releaseRows(wrapper)) {
    const toggle = row.get('button[aria-label="Show release metadata and score details"]')
    if (toggle.attributes('aria-expanded') === 'false') await toggle.trigger('click')
  }
}

/** Menus render in place, so a filter's options can be read and clicked without opening a portal. */
const passthrough = defineComponent({
  setup:
    (_, { slots }) =>
    () =>
      h('div', slots.default?.()),
})

const menuItem = defineComponent({
  setup:
    (_, { slots }) =>
    () =>
      h('button', { type: 'button' }, slots.default?.()),
})

const STUBS = {
  RouterLink: RouterLinkStub,
  Popover: passthrough,
  PopoverTrigger: passthrough,
  PopoverContent: passthrough,
  DropdownMenu: passthrough,
  DropdownMenuTrigger: passthrough,
  DropdownMenuContent: passthrough,
  DropdownMenuItem: menuItem,
}

function formatLabels(row: DOMWrapper<Element>): string[] {
  return row.findAll('[data-format]').map((pill) => pill.text().replace(/^\/\s*/, ''))
}

function changeSearch(wrapper: VueWrapper): DOMWrapper<Element> {
  return wrapper.findAll('button').find((button) => button.text().includes('Change search'))!
}

function editFields(wrapper: VueWrapper): DOMWrapper<Element> {
  return wrapper.findAll('button').find((button) => button.text().includes('Edit fields'))!
}

async function render(search: unknown = MIXED) {
  api.mockImplementation((input: string) => {
    if (input.includes('/releases')) return respond(search)
    if (input.includes('download-clients')) return respond([])
    return respond(request())
  })

  const wrapper = mount(ReleasePickerPanel, { global: { stubs: STUBS } })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  api.mockReset()
  // A moderator by default, which is the path every existing case in this file was written against.
  hasPermission.mockReturnValue(true)
  clearReleaseSearchCache()
  nav.push.mockReset()
  nav.push.mockImplementation((to) => {
    if (to.name === 'book-request-releases' && to.params) nav.route.params.id = String(to.params.id)
  })
  nav.route.params.id = '7'
  nav.route.query = {}
})

describe('ReleasePickerPanel', () => {
  it('reveals metadata and score explanations through labeled secondary actions', async () => {
    const title = 'A synthetic release with a very long title that needs two lines on a phone'
    const wrapper = await render({
      ...MIXED,
      releases: [
        release({
          title,
          author: 'A long synthetic author name',
          reasons: [
            { code: 'titleMatch', points: 61 },
            { code: 'suspiciousSize', points: -25 },
          ],
        }),
      ],
    })
    const row = releaseRows(wrapper)[0]!
    expect(row.get('[data-release-title]').text()).toBe(title)
    expect(row.find('[data-score-reason]').exists()).toBe(false)
    expect(row.get('[data-release-actions]').text()).toContain('Details')
    expect(row.get('[data-release-actions]').text()).toContain('Files')
    await openDetails(wrapper)
    expect(row.findAll('[data-score-reason]').map((reason) => reason.text())).toEqual(['Title match+61', 'Unlikely size -25'])
    expect(row.text().split('A long synthetic author name')).toHaveLength(2)
    expect(row.findAll('dt').some((label) => label.text() === 'Author')).toBe(false)
    expect(row.findAll('dt').filter((label) => label.text() === 'Added')).toHaveLength(1)
    await row.get('button[aria-label="Show release metadata and score details"]').trigger('click')
    expect(row.find('[data-score-reason]').exists()).toBe(false)
  })

  describe('release bibliography', () => {
    it('shows the source author below the title and all bibliography in the opened details', async () => {
      const wrapper = await render({
        ...MIXED,
        releases: [
          release({ title: 'Synthetic release', bookTitle: 'Pride and Prejudice', author: 'Jane Austen', sourceIdentifier: '9780141439518' }),
        ],
      })
      const row = releaseRows(wrapper)[0]!
      expect(row.get('[data-release-author]').text()).toBe('Jane Austen')
      expect(row.get('[data-release-author]').element.previousElementSibling?.textContent).toContain('Synthetic release')
      expect(row.find('[data-release-bibliography]').exists()).toBe(false)
      await row.get('button[aria-expanded]').trigger('click')
      const facts = row.get('[data-release-bibliography]')
      expect(facts.findAll('dt').map((entry) => entry.text())).toEqual(['Book title', 'ISBN'])
      expect(facts.findAll('dd').map((entry) => entry.text())).toEqual(['Pride and Prejudice', '9780141439518'])
      expect(row.text()).toContain('How this release scored')
    })

    it.each(['ASIN:B00FIXTURE1', '9780141439519'])('labels %s accurately and opens metadata-only details', async (identifier) => {
      const wrapper = await render({
        ...MIXED,
        releases: [release({ indexerName: '', sourceIdentifier: identifier, reasons: [], profileMismatch: null, publishedAt: null, grabs: null })],
      })
      const row = releaseRows(wrapper)[0]!
      const toggle = row.get('button[aria-expanded]')
      expect(toggle.attributes('aria-label')).toContain('Show release metadata and score details')
      await toggle.trigger('click')
      expect(toggle.attributes('aria-expanded')).toBe('true')
      expect(row.get('[data-release-bibliography] dt').text()).toBe('Source identifier')
      expect(row.get('[data-release-bibliography] dd').text()).toBe(identifier)
      expect(row.text()).not.toContain('How this release scored')
    })

    it('handles legacy and blank metadata without substituting the requested author or ISBN', async () => {
      const wrapper = await render({
        ...MIXED,
        releases: [release(), release({ guid: 'blank', bookTitle: ' ', author: '', sourceIdentifier: null })],
      })
      for (const row of releaseRows(wrapper)) {
        expect(row.find('[data-release-author]').exists()).toBe(false)
        await row.get('button[aria-expanded]').trigger('click')
        expect(row.find('[data-release-bibliography]').exists()).toBe(false)
        expect(row.text()).not.toContain('Penn Cole')
        expect(row.text()).not.toContain('9781234567897')
      }
    })

    it('offers an explicit source link with the same vetted destination and privacy attributes', async () => {
      const wrapper = await render({
        ...MIXED,
        releases: [release({ infoUrl: 'https://source.example/details/1' }), release({ guid: 'missing-page', infoUrl: null })],
      })
      const [linked, missing] = releaseRows(wrapper)
      const link = linked!.get('[data-release-source]')
      expect(link.text()).toBe('Source')
      expect(link.attributes('aria-label')).toMatch(/^Source page for .+ on MyAnonaMouse$/)
      expect(link.attributes('href')).toBe('https://source.example/details/1')
      expect(link.attributes('target')).toBe('_blank')
      expect(link.attributes('rel')).toBe('noopener noreferrer')
      expect(missing!.find('[data-release-source]').exists()).toBe(false)
    })
  })

  it('states the searched key once, and what every source did with it', async () => {
    const wrapper = await render()
    const panel = wrapper.get('[aria-label="Active search"]')
    const [tracker, libgen] = panel.get('ul[aria-label="Sources"]').findAll('li')

    expect(panel.text()).toContain('Searched ISBN 9781234567897')
    // The source that was handed the same key does not repeat the digits stated once above it.
    expect(libgen!.text()).toContain('Library Genesis')
    expect(libgen!.text()).toContain('1 release')
    expect(libgen!.text()).not.toContain('9781234567897')
    // The one that could not take an ISBN says so, with the string it was actually sent on hover.
    expect(tracker!.text()).toContain('by title and author')
    expect(tracker!.find('[title="Spark of the Everflame Penn Cole"]').exists()).toBe(true)
  })

  it('counts the releases a source had dropped by the hard filters', async () => {
    const wrapper = await render({
      ...MIXED,
      indexers: [MIXED.indexers[0], { ...MIXED.indexers[1], count: 0, filtered: 3 }],
    })

    const sources = wrapper.get('ul[aria-label="Sources"]').text()
    expect(sources).toContain('3 filtered out')
    expect(sources).toContain('no matches')
  })

  it('names a source that failed and offers the one fix a re-run cannot make', async () => {
    const wrapper = await render({
      ...MIXED,
      indexers: [MIXED.indexers[0], { ...MIXED.indexers[1], ok: false, count: 0, failure: 'unauthorized' }],
    })

    const sources = wrapper.get('ul[aria-label="Sources"]')
    expect(sources.text()).toContain('sign-in expired')
    expect(sources.text()).toContain('Fix in settings')
    expect(sources.findComponent(RouterLinkStub).props('to')).toEqual({ name: 'settings-admin-requests' })
  })

  it('keeps the search options shut while a search is returning releases', async () => {
    const wrapper = await render({
      ...MIXED,
      criteria: { ...MIXED.criteria, isbns: ['9781234567897', '9781250301697'] },
    })

    expect(wrapper.find('#release-search-options').exists()).toBe(false)
    await changeSearch(wrapper).trigger('click')

    const options = wrapper.get('#release-search-options').text()
    expect(options).toContain('Search this instead')
    expect(options).toContain('9781250301697')
    expect(options).toContain('Title and author')
    expect(options).toContain('Filtered locally:')
    expect(options).toContain('Media:E-book')
  })

  it('opens itself on a search that found nothing, and leads with the other keys', async () => {
    const wrapper = await render({
      ...MIXED,
      releases: [],
      criteria: { ...MIXED.criteria, isbns: ['9781234567897', '9781250301697'] },
      indexers: [{ ...MIXED.indexers[0], count: 0 }],
    })

    const panel = wrapper.get('[aria-label="Active search"]')
    expect(panel.text()).toContain('Nothing found for Spark of the Everflame Penn Cole')
    expect(wrapper.get('#release-search-options').text()).toContain('9781250301697')
    // The panel is the empty state now, so nothing repeats it under the list.
    expect(wrapper.text()).not.toContain('No release matched this request.')
  })

  /**
   * The reported bug: with nothing switched on the panel said "Nothing found for <isbn>", which
   * claims the ISBN was tried. No request was made, and the ISBN had no bearing on the outcome.
   */
  it('says nothing was searched rather than blaming the key when no source is enabled', async () => {
    const wrapper = await render({ ...MIXED, releases: [], indexers: [], enabledIndexerCount: 0, configuredIndexerCount: 0 })

    expect(wrapper.text()).not.toContain('Nothing found for')
    expect(wrapper.text()).not.toContain('Searched ISBN 9781234567897')
    // The whole search transcript goes with it: its filters and alternate keys describe a search.
    expect(wrapper.find('[aria-label="Active search"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('No search sources are set up yet.')
    expect(wrapper.text()).toContain('Add a source')
  })

  it('offers to switch a source back on rather than to add one when they are all off', async () => {
    const wrapper = await render({ ...MIXED, releases: [], indexers: [], enabledIndexerCount: 0, configuredIndexerCount: 3 })

    expect(wrapper.text()).toContain('Every search source is switched off.')
    expect(wrapper.text()).toContain('Review sources')
    expect(wrapper.text()).not.toContain('Add a source')
  })

  /** Nobody who cannot open the settings page is sent to it, in copy or in a link. */
  it('tells a requester who to ask instead of linking them to settings they cannot open', async () => {
    hasPermission.mockImplementation((permission: string) => permission !== Permission.ManageAppSettings)
    const wrapper = await render({ ...MIXED, releases: [], indexers: [], enabledIndexerCount: 0, configuredIndexerCount: 0 })

    expect(wrapper.text()).toContain('Ask an administrator to set up a search source')
    expect(wrapper.text()).not.toContain('Add a source')
  })

  it('says what an alternative key returned once this visit has spent it', async () => {
    const wrapper = await render({
      ...MIXED,
      criteria: { ...MIXED.criteria, isbns: ['9781234567897', '9781250301697'] },
    })
    await changeSearch(wrapper).trigger('click')

    const alternative = wrapper.findAll('button').find((button) => button.text().includes('9781250301697'))!
    expect(alternative.text()).not.toContain('tried')

    api.mockImplementation(() =>
      respond({
        ...MIXED,
        releases: [],
        criteria: { ...MIXED.criteria, activeIsbn: '9781250301697', isbns: ['9781234567897', '9781250301697'] },
      }),
    )
    await alternative.trigger('click')
    await flushPromises()

    const spent = wrapper.findAll('button').find((button) => button.text().includes('9781234567897'))!
    expect(wrapper.findAll('button').find((button) => button.text().includes('9781250301697'))).toBeUndefined()
    expect(spent.text()).toContain('tried, 2 releases')
  })

  it('collapses the sources that have nothing to explain, and expands them on request', async () => {
    const many = Array.from({ length: 6 }, (_, index) =>
      status({ indexerId: index + 10, indexerName: `Source ${index + 1}`, count: 2, query: { kind: 'isbn', value: '9781234567897' } }),
    )
    const wrapper = await render({ ...MIXED, indexers: [...many, status({ indexerId: 99, indexerName: 'Slow one', ok: false, failure: 'timeout' })] })

    const sources = wrapper.get('ul[aria-label="Sources"]')
    expect(sources.text()).toContain('6 sources searched')
    expect(sources.text()).toContain('12 releases')
    // A failure is never folded into a total: it is the reason the list is worth reading.
    expect(sources.text()).toContain('Slow one')
    expect(sources.text()).toContain('timed out')
    expect(sources.text()).not.toContain('Source 1')

    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Show each')!
      .trigger('click')
    expect(wrapper.get('ul[aria-label="Sources"]').text()).toContain('Source 1')
  })

  it('lets the user choose ISBNs and override every editable search field', async () => {
    const wrapper = await render()

    await changeSearch(wrapper).trigger('click')
    await editFields(wrapper).trigger('click')
    await wrapper.get('#release-search-title').setValue('Dune Messiah')
    await wrapper.get('#release-search-authors').setValue('Frank Herbert')
    await wrapper.get('#release-search-language').setValue('')
    await wrapper.get('#release-search-formats').setValue('azw3, epub')
    await wrapper.get('#release-search-custom-isbn').setValue('0593098234')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(api).toHaveBeenCalledWith('/api/v1/admin/book-requests/7/releases/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Dune Messiah',
        authors: ['Frank Herbert'],
        isbn: '9780593098233',
        language: null,
        preferredFormats: ['azw3', 'epub'],
      }),
    })
  })

  it('can send no ISBNs and search only with manually edited text fields', async () => {
    const wrapper = await render()

    await changeSearch(wrapper).trigger('click')
    await editFields(wrapper).trigger('click')
    await wrapper.get('#release-search-without-isbn').setValue(true)
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    const customCall = api.mock.calls.find(([url]) => url.endsWith('/releases/search'))
    expect(JSON.parse(String(customCall?.[1]?.body))).toEqual(expect.objectContaining({ isbn: null }))
  })

  it('searches again with the currently displayed fields instead of reverting silently', async () => {
    const current = {
      ...MIXED,
      releases: [],
      criteria: {
        ...MIXED.criteria,
        title: 'A manual title',
        authors: ['A manual author'],
        isbn10: null,
        isbn13: null,
        activeIsbn: null,
        isbns: [],
        language: null,
        preferredFormats: ['azw3'],
      },
    }
    const wrapper = await render(current)

    await wrapper
      .findAll('button')
      .find((button) => button.text().includes('Search again'))!
      .trigger('click')
    await flushPromises()

    const customCall = api.mock.calls.find(([url]) => url.endsWith('/releases/search'))
    expect(JSON.parse(String(customCall?.[1]?.body))).toEqual({
      title: 'A manual title',
      authors: ['A manual author'],
      isbn: null,
      language: null,
      preferredFormats: ['azw3'],
    })
  })

  it('keeps media visible as search context when no optional filters are set', async () => {
    const wrapper = await render({
      ...MIXED,
      criteria: { ...MIXED.criteria, isbn10: null, preferredFormats: [] },
    })
    await changeSearch(wrapper).trigger('click')

    expect(wrapper.get('[aria-labelledby="release-search-local-criteria"]').text()).toContain('Media:E-book')
    expect(wrapper.get('[aria-label="Active search"]').text()).toContain('Searched ISBN 9781234567897')
  })

  /**
   * The label that started this: MyAnonaMouse lists "azw3 epub mobi" alphabetically, so the row
   * read "AZW3" for a release that carries the requested EPUB.
   */
  it('labels a release with every format it carries, the requested one first', async () => {
    const rows = releaseRows(await render())

    expect(formatLabels(rows[0]!)).toEqual(['EPUB', 'AZW3', 'MOBI'])
  })

  it('moves the added date into details without repeating it', async () => {
    const wrapper = await render()
    const row = releaseRows(wrapper)[0]!
    expect(row.get('[data-release-summary]').text()).toContain('EPUB')
    expect(row.get('[data-release-summary]').text()).not.toContain('Added')
    expect(row.text()).not.toContain('Aug 5, 2023')
    await openDetails(wrapper)
    expect(row.get('[data-release-additional]').text()).toContain('AddedAug 5, 2023')
  })

  it('offers a format chip for every format a release carries, not just its first', async () => {
    const chips = (await render()).findAll('[aria-pressed]').map((chip) => chip.text())

    expect(chips.some((chip) => chip.startsWith('AZW3'))).toBe(true)
    expect(chips.some((chip) => chip.startsWith('MOBI'))).toBe(true)
  })

  /** A choice in a menu says it is the active one, and the menu's trigger names it with a way out. */
  it('names an active filter on its trigger and clears it in one step', async () => {
    const wrapper = await render()
    const epub = wrapper
      .get('[aria-label="Format"]')
      .findAll('[aria-pressed]')
      .find((option) => option.text().startsWith('EPUB'))!
    await epub.trigger('click')

    expect(
      wrapper
        .get('[aria-label="Format"]')
        .findAll('[aria-pressed="true"]')
        .map((option) => option.text()),
    ).toEqual([expect.stringMatching(/^EPUB/)])
    await wrapper.get('button[aria-label="Clear the Format filter"]').trigger('click')
    expect(wrapper.find('button[aria-label="Clear the Format filter"]').exists()).toBe(false)
    expect(releaseRows(wrapper)).toHaveLength(2)
  })

  /** Filtering to EPUB used to hide the very release that carries one. */
  it('keeps a multi-format release under a filter on a format it carries', async () => {
    const wrapper = await render()
    const epub = wrapper.findAll('[aria-pressed]').find((chip) => chip.text().startsWith('EPUB'))
    await epub!.trigger('click')

    expect(releaseRows(wrapper).some((row) => formatLabels(row).join(' ') === 'EPUB AZW3 MOBI')).toBe(true)
  })

  /** A plain HTTP library has no swarm, so silence there is not a missing count. */
  it('says nothing about seeders for a source that serves the file itself', async () => {
    const wrapper = await render()
    await openDetails(wrapper)
    const rows = releaseRows(wrapper)
    const libgen = rows.find((row) => row.text().includes('Library Genesis'))

    expect(libgen!.text()).not.toContain('Seeders unknown')
    expect(libgen!.text()).not.toContain('Unknown')
    expect(libgen!.text()).toContain('Direct')
  })

  /**
   * The two facts are different, and once read the same hue: a scan down the list could not tell
   * a swarm row from a direct download without reading either one.
   */
  it('keeps source delivery in details without colored protocol pills', async () => {
    const wrapper = await render()
    expect(releaseRows(wrapper)[0]!.text()).not.toContain('Torrent')
    await openDetails(wrapper)
    const rows = releaseRows(wrapper)
    expect(rows[0]!.get('[data-release-additional]').text()).toContain('Torrent')
    expect(rows[1]!.get('[data-release-additional]').text()).toContain('Direct')
  })

  it('labels a Newznab release as Usenet without showing swarm counts', async () => {
    const search = {
      ...MIXED,
      indexers: [status({ seedsBack: false, delivery: 'usenet' })],
      releases: [release({ seeders: null })],
    }

    const wrapper = await render(search)
    const row = releaseRows(wrapper)[0]!
    // One source, so the protocol is said once above the list rather than on every row.
    expect(wrapper.text()).toContain('all from MyAnonaMouse')
    expect(row.text()).not.toContain('Seeders')
    expect(row.text()).not.toContain('Unknown')
    expect(row.find('button[aria-label="Show files for Spark of the Everflame"]').exists()).toBe(true)
  })

  it('headlines the title and author query that actually returned a Newznab fallback', async () => {
    const search = {
      ...MIXED,
      indexers: [
        status({
          seedsBack: false,
          delivery: 'usenet',
          query: { kind: 'titleAuthor' as const, value: 'Spark of the Everflame Penn Cole' },
        }),
      ],
      releases: [release({ seeders: null })],
    }

    const panel = (await render(search)).get('[aria-label="Active search"]')
    expect(panel.text()).toContain('Searched title and author Spark of the Everflame Penn Cole')
    expect(panel.text()).not.toContain('Searched ISBN 9781234567897')
  })

  /** Green for a swarm worth relying on, amber for a thin one, red for none at all. */
  it('colours the seeder count by how healthy the swarm is', async () => {
    const search = {
      ...MIXED,
      releases: [release({ guid: 'many', seeders: 506 }), release({ guid: 'few', seeders: 3 }), release({ guid: 'none', seeders: 0 })],
      indexers: [status()],
    }
    const wrapper = await render(search)
    await openDetails(wrapper)
    const rows = releaseRows(wrapper)
    const seederClass = (index: number, text: string) =>
      rows[index]!.findAll('dd')
        .find((span) => span.text() === text)!
        .attributes('class')

    expect(seederClass(0, '506 seeders')).toContain('text-success')
    expect(seederClass(1, '3 seeders')).toContain('text-warning')
    expect(seederClass(2, '0 seeders')).toContain('text-destructive')
  })

  it('uses the assigned source color when every release comes from one tracker', async () => {
    const search = {
      ...MIXED,
      releases: [release(), release({ guid: 'g2' })],
      indexers: [status({ color: 'orange', count: 2 })],
    }
    const wrapper = await render(search)
    const sourceSummary = wrapper.findAll('span').find((span) => span.text() === 'all from MyAnonaMouse')

    expect(sourceSummary?.find('span[aria-hidden="true"]').classes().join(' ')).toContain('--pill-source-orange')
  })

  it('uses each source color on its indexer filter pill', async () => {
    const search = {
      ...MIXED,
      releases: [
        release({ indexerName: 'MAM' }),
        release({ indexerId: 2, indexerName: 'IPT', guid: 'g2' }),
        release({ indexerId: 3, indexerName: 'TL', guid: 'g3' }),
      ],
      indexers: [
        status({ indexerName: 'MAM', color: 'green' }),
        status({ indexerId: 2, indexerName: 'IPT', color: 'blue' }),
        status({ indexerId: 3, indexerName: 'TL', color: 'red' }),
      ],
    }
    const wrapper = await render(search)
    const buttons = wrapper.get('[aria-label="Indexer"]').findAll('button')
    const classesFor = (name: string) =>
      buttons
        .find((button) => button.text().startsWith(name))
        ?.findAll('span')[0]
        ?.classes()
        .join(' ')

    expect(classesFor('MAM')).toContain('--pill-source-green')
    expect(classesFor('IPT')).toContain('--pill-source-blue')
    expect(classesFor('TL')).toContain('--pill-source-red')
  })

  it('states the swarm on a tracker release', async () => {
    const wrapper = await render()
    await openDetails(wrapper)
    const rows = releaseRows(wrapper)
    const tracker = rows.find((row) => row.text().includes('MyAnonaMouse'))

    expect(tracker!.text()).toContain('506')
    expect(tracker!.text()).toContain('Torrent')
  })

  it('uses singular forms for one seeder and one chapter', async () => {
    const item = release({
      seeders: 1,
      audio: { ...audio(128), chapterCount: 1 },
    })
    const wrapper = await render({ ...MIXED, releases: [item], indexers: [status()] })

    await openDetails(wrapper)
    expect(releaseRows(wrapper)[0].text()).toContain('1 seeder')
    expect(releaseRows(wrapper)[0].text()).toContain('1 chapter')
  })

  /** On a tracker, a missing count really is the release omitting one, and still worth saying. */
  /**
   * The failure this exists for: a tracker refusing one release refuses the rest of its list the
   * same way, so an approver should not have to click down them collecting the same 406.
   */
  it("rules out a source's remaining releases once it has refused one", async () => {
    const search = {
      ...MIXED,
      releases: [
        release({ guid: 'mam-1' }),
        release({ guid: 'mam-2', score: 85 }),
        release({ indexerId: 2, indexerName: 'Library Genesis', guid: 'libgen-1', seeders: null, score: 70 }),
      ],
    }
    api.mockImplementation((input: string) => {
      if (input.includes('/releases/inspect')) return respond(READY_INSPECTION)
      if (input.includes('/releases')) return respond(search)
      if (input.includes('download-clients')) return respond([])
      if (input.includes('/grab')) return refuse({ message: 'the tracker answered 406', errorCode: 'GRAB_SOURCE_REFUSED' })
      return respond(request())
    })

    const wrapper = mount(ReleasePickerPanel, { global: { stubs: STUBS } })
    await flushPromises()

    const grabButton = (row: ReturnType<typeof wrapper.findAll>[number]) =>
      row.findAll('button').find((button) => /Download release|Send/.test(button.text()))!
    const rowFor = (guid: string) => releaseRows(wrapper)[search.releases.findIndex((item) => item.guid === guid)]!

    await grabButton(rowFor('mam-1')).trigger('click')
    await flushPromises()

    expect(rowFor('mam-2').text()).toContain('This source turned down an earlier release')
    expect(grabButton(rowFor('mam-2')).attributes('disabled')).toBeDefined()
    // The other source was never asked, so nothing has been established about it.
    expect(rowFor('libgen-1').text()).not.toContain('turned down')
    expect(grabButton(rowFor('libgen-1')).attributes('disabled')).toBeUndefined()
  })

  describe('the release page', () => {
    it("links the secondary source action to its source's page, out of this instance's referrer", async () => {
      const wrapper = await render({ ...MIXED, releases: [release({ infoUrl: 'https://tracker.example.com/t/42' })], indexers: [status()] })

      const link = releaseRows(wrapper)[0]!.get('a[href="https://tracker.example.com/t/42"]')
      expect(link.attributes('target')).toBe('_blank')
      expect(link.attributes('rel')).toBe('noopener noreferrer')
      // The source action names both the release and its source.
      expect(link.attributes('aria-label')).toMatch(/^Source page for .+ on MyAnonaMouse$/)
    })

    it('leaves the title as plain text when the source published no page', async () => {
      const wrapper = await render({ ...MIXED, releases: [release({ infoUrl: null })], indexers: [status()] })

      expect(releaseRows(wrapper)[0]!.find('a').exists()).toBe(false)
    })
  })

  describe('reviewing before filing', () => {
    function grabBodies(): Array<Record<string, unknown>> {
      return api.mock.calls.filter(([input]) => input.includes('/grab')).map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>)
    }

    async function renderGrabbable() {
      api.mockImplementation((input: string) => {
        if (input.includes('/releases/inspect')) return respond(READY_INSPECTION)
        if (input.includes('/releases')) return respond({ ...MIXED, releases: [release()], indexers: [status()] })
        if (input.includes('download-clients')) return respond([])
        if (input.includes('/grab')) return respond(request({ status: 'grabbed' }))
        return respond(request())
      })
      const wrapper = mount(ReleasePickerPanel, { global: { stubs: STUBS } })
      await flushPromises()
      return wrapper
    }

    function sendButton(wrapper: VueWrapper) {
      return releaseRows(wrapper)[0]!
        .findAll('button')
        .find((button) => /Download release|Send/.test(button.text()))!
    }

    it('asks the server to hold the import when the approver ticks the box', async () => {
      const wrapper = await renderGrabbable()

      await wrapper.get('footer [role="switch"]').trigger('click')
      await sendButton(wrapper).trigger('click')
      await flushPromises()

      expect(grabBodies()).toEqual([expect.objectContaining({ releaseGuid: 'g1', holdForReview: true })])
    })

    /** An older server rejects a field it does not know, so an unticked grab must not send it at all. */
    it('sends nothing new when the box is left alone', async () => {
      const wrapper = await renderGrabbable()

      await sendButton(wrapper).trigger('click')
      await flushPromises()

      expect(grabBodies()).toHaveLength(1)
      expect(grabBodies()[0]).not.toHaveProperty('holdForReview')
    })
  })

  it('still reports an unknown count on a swarm source', async () => {
    const wrapper = await render({
      ...MIXED,
      releases: [release({ seeders: null })],
      indexers: [status()],
    })

    await openDetails(wrapper)
    expect(wrapper.text()).toContain('Seeders unknown')
  })

  /**
   * The gap this set closes: the tracker states `numfiles` on every row and it used to stop at a
   * scoring penalty, so an approver could not tell one M4B from a forty-part MP3 set without
   * expanding each row, which costs a credentialed fetch per release.
   */
  describe('file count', () => {
    const AUDIO = {
      ...MIXED,
      releases: [
        release({ guid: 'one', title: 'One file m4b', formats: ['m4b'], format: 'm4b', fileCount: 1 }),
        release({ guid: 'many', title: 'Chaptered mp3', formats: ['mp3'], format: 'mp3', fileCount: 32 }),
      ],
      indexers: [status()],
    }

    it('states the file count in details', async () => {
      const wrapper = await render(AUDIO)
      await openDetails(wrapper)
      const text = wrapper.text()

      expect(text).toContain('1 file')
      expect(text).toContain('32 files')
    })

    it('says nothing where the source stated no count', async () => {
      const wrapper = await render({ ...MIXED, releases: [release({ fileCount: null })], indexers: [status()] })

      // Matched on the count itself: the panel says "View files" regardless, so a bare substring
      // check on "file" would pass whether the fact was rendered or not.
      expect(releaseRows(wrapper)[0].text()).not.toMatch(/\d+ files?/)
    })

    it('filters to a single file', async () => {
      const wrapper = await render(AUDIO)
      const chip = wrapper.findAll('[aria-pressed]').find((option) => option.text().startsWith('One listed file'))
      await chip!.trigger('click')

      const rows = releaseRows(wrapper).map((row) => row.text())
      expect(rows.some((row) => row.includes('One file m4b'))).toBe(true)
      expect(rows.some((row) => row.includes('Chaptered mp3'))).toBe(false)
    })

    /** A release whose source stated no count is not a single file, so neither chip may claim it. */
    it('leaves an unstated count out of both choices', async () => {
      const wrapper = await render({
        ...AUDIO,
        releases: [...AUDIO.releases, release({ guid: 'silent', title: 'Unstated', fileCount: null })],
      })
      const chip = wrapper.findAll('[aria-pressed]').find((option) => option.text().startsWith('Multiple listed files'))
      await chip!.trigger('click')

      expect(releaseRows(wrapper).some((row) => row.text().includes('Unstated'))).toBe(false)
    })
  })

  describe('VIP-only releases', () => {
    const WITH_VIP = {
      ...MIXED,
      releases: [release({ guid: 'open', title: 'Open release' }), release({ guid: 'vip', title: 'Locked release', vipOnly: true })],
      indexers: [status()],
    }

    /** These rows are dead ends for a non-VIP account, and today cost a grab to find that out. */
    it('hides VIP-only releases on request', async () => {
      const wrapper = await render(WITH_VIP)
      const chip = wrapper.findAll('[aria-pressed]').find((option) => option.text().startsWith('Hide VIP only'))
      await chip!.trigger('click')

      const rows = releaseRows(wrapper).map((row) => row.text())
      expect(rows.some((row) => row.includes('Open release'))).toBe(true)
      expect(rows.some((row) => row.includes('Locked release'))).toBe(false)
    })

    it('offers no such toggle when no release is VIP-only', async () => {
      const wrapper = await render({ ...MIXED, releases: [release()], indexers: [status()] })

      expect(wrapper.findAll('[aria-pressed]').some((option) => option.text().startsWith('Hide VIP only'))).toBe(false)
    })
  })

  describe('narrators', () => {
    const HOBBIT = {
      ...MIXED,
      releases: [
        release({ guid: 'serkis', title: 'The Hobbit', narrators: ['Andy Serkis'], score: 92 }),
        release({ guid: 'inglis', title: 'The Hobbit', narrators: ['Rob Inglis'], score: 84 }),
        release({
          guid: 'bbc',
          title: 'The Hobbit: BBC Radio Dramatisation',
          narrators: ['Paul Daneman', 'Anthony Jackson', 'Heron Carvic'],
          score: 71,
        }),
        release({ guid: 'unnamed', title: 'The Hobbit [Unabridged]', narrators: [], score: 49 }),
      ],
      indexers: [status()],
    }

    function chip(row: DOMWrapper<Element>) {
      return row.find('[data-narrators]')
    }

    /** Three releases with one title, told apart by nothing but who reads them. */
    it('names the reader on each release that has one, and nothing on a release that names nobody', async () => {
      const wrapper = await render(HOBBIT)
      await openDetails(wrapper)
      const rows = releaseRows(wrapper)

      expect(chip(rows[0]).text()).toBe('Andy Serkis')
      expect(chip(rows[1]).text()).toBe('Rob Inglis')
      expect(chip(rows[3]).exists()).toBe(false)
    })

    it('keeps the collapsed row quiet and discloses the full cast in details', async () => {
      const wrapper = await render(HOBBIT)
      expect(chip(releaseRows(wrapper)[2]).exists()).toBe(false)
      await openDetails(wrapper)
      expect(chip(releaseRows(wrapper)[2]).text()).toBe('Paul Daneman, Anthony Jackson, and Heron Carvic')
    })

    it('lists every reader of a cast in the opened score', async () => {
      const wrapper = await render(HOBBIT)
      const row = releaseRows(wrapper)[2]
      await row.get('button[aria-expanded]').trigger('click')

      expect(
        releaseRows(wrapper)[2]
          .findAll('dd')
          .some((p) => p.text() === 'Paul Daneman, Anthony Jackson, and Heron Carvic'),
      ).toBe(true)
    })

    it('narrows the list to one reader, keeping a pack that includes them', async () => {
      const wrapper = await render(HOBBIT)
      const option = wrapper.findAll('[aria-pressed]').find((entry) => entry.text().startsWith('Rob Inglis'))
      await option!.trigger('click')

      expect(releaseRows(wrapper).map((row) => row.text())).toHaveLength(1)
      await openDetails(wrapper)
      expect(chip(releaseRows(wrapper)[0]).text()).toBe('Rob Inglis')
    })

    /** Most books have one recording; its reader then settles nothing, so it is said once. */
    it('says a reader every release shares once, above the list, and offers no filter for it', async () => {
      const wrapper = await render({
        ...MIXED,
        releases: [
          release({ guid: 'a', title: 'Project Hail Mary', narrators: ['Ray Porter'] }),
          release({ guid: 'b', title: 'Project Hail Mary', narrators: ['Ray Porter'] }),
        ],
        indexers: [status()],
      })

      expect(wrapper.text()).toContain('all narrated by Ray Porter')
      expect(releaseRows(wrapper).some((row) => chip(row).exists())).toBe(false)
      expect(wrapper.findAll('[aria-pressed]').some((option) => option.text().startsWith('Ray Porter'))).toBe(false)
    })

    it('keeps the reader on each row when one release names nobody', async () => {
      const wrapper = await render({
        ...MIXED,
        releases: [release({ guid: 'a', narrators: ['Ray Porter'] }), release({ guid: 'b', narrators: [] })],
        indexers: [status()],
      })

      expect(wrapper.text()).not.toContain('all narrated by')
      await openDetails(wrapper)
      expect(chip(releaseRows(wrapper)[0]).text()).toBe('Ray Porter')
    })
  })

  describe('covers', () => {
    function cover(row: DOMWrapper<Element>) {
      return row.find('[data-cover]')
    }

    it('fetches available covers through the request without reserving empty space on sparse rows', async () => {
      const wrapper = await render({
        ...MIXED,
        releases: [release({ guid: 'a/b?c', indexerId: 3, hasCover: true, score: 90 }), release({ guid: 'plain', hasCover: false, score: 80 })],
        indexers: [status()],
      })
      const [withCover, without] = releaseRows(wrapper)

      const src = new URL(cover(withCover).get('img').attributes('src')!, 'http://localhost')
      expect(src.pathname).toBe('/api/v1/admin/book-requests/7/releases/cover')
      expect(src.searchParams.get('indexerId')).toBe('3')
      expect(src.searchParams.get('releaseGuid')).toBe('a/b?c')
      expect(cover(withCover).get('img').attributes('loading')).toBe('lazy')
      expect(cover(without).exists()).toBe(false)
    })

    it('asks the self-fulfilment route for a requester sending their own request', async () => {
      hasPermission.mockImplementation((permission: string) => permission !== Permission.ManageBookRequests)
      const wrapper = await render({ ...MIXED, releases: [release({ hasCover: true })], indexers: [status()] })

      expect(cover(releaseRows(wrapper)[0]).get('img').attributes('src')).toContain('/api/v1/book-request-fulfilment/7/releases/cover?')
    })

    it('falls back to the placeholder when a cover will not load', async () => {
      const wrapper = await render({ ...MIXED, releases: [release({ hasCover: true })], indexers: [status()] })
      await cover(releaseRows(wrapper)[0]).get('img').trigger('error')

      expect(cover(releaseRows(wrapper)[0]).exists()).toBe(true)
      expect(cover(releaseRows(wrapper)[0]).find('img').exists()).toBe(false)
    })

    it('keeps book and audiobook covers as labeled image-preview controls', async () => {
      for (const mediaKind of ['ebook', 'audiobook'] as const) {
        const wrapper = await render({
          ...MIXED,
          criteria: { ...MIXED.criteria, mediaKind },
          releases: [release({ hasCover: true })],
          indexers: [status()],
        })
        const slot = cover(releaseRows(wrapper)[0])
        expect(slot.get('button').attributes('aria-label')).toBe('Show the cover of Spark of the Everflame larger')
        expect(slot.get('img').attributes('src')).toContain('/api/v1/admin/book-requests/7/releases/cover?')
        expect(slot.get('img').attributes('alt')).toBe('')
        wrapper.unmount()
        clearReleaseSearchCache()
      }
    })

    it('leaves the cover column out of a list with no covers at all', async () => {
      const wrapper = await render()

      expect(releaseRows(wrapper).some((row) => cover(row).exists())).toBe(false)
    })

    it('opens a cover full size on click, naming its release and stepping through the others in list order', async () => {
      const wrapper = await render({
        ...MIXED,
        releases: [
          release({ guid: 'first', title: 'Jurassic Park', narrators: ['Scott Brick'], hasCover: true, score: 90 }),
          release({ guid: 'bare', title: 'No cover', hasCover: false, score: 85 }),
          release({ guid: 'second', title: 'Jurassic Park (Abridged)', hasCover: true, score: 60 }),
        ],
        indexers: [status()],
      })
      const opener = cover(releaseRows(wrapper)[2]).get('[data-cover-open]')
      expect(opener.attributes('aria-label')).toBe('Show the cover of Jurassic Park (Abridged) larger')
      expect(cover(releaseRows(wrapper)[1]).exists()).toBe(false)

      await opener.trigger('click')
      await flushPromises()
      const lightbox = document.body.querySelector<HTMLElement>('[data-release-cover-lightbox]')!
      const large = () => new URL(lightbox.querySelector('[data-cover-large]')!.getAttribute('src')!, 'http://localhost')

      expect(large().searchParams.get('releaseGuid')).toBe('second')
      expect(large().searchParams.get('size')).toBe('large')
      expect(lightbox.textContent).toContain('Jurassic Park (Abridged)')
      expect(lightbox.textContent).toContain('2 of 2')

      ;[...lightbox.querySelectorAll('button')].find((button) => button.getAttribute('aria-label') === 'Next cover')!.click()
      await flushPromises()
      expect(large().searchParams.get('releaseGuid')).toBe('first')
      expect(lightbox.textContent).toContain('MyAnonaMouse · Narrated by Scott Brick')
      wrapper.unmount()
    })

    it('steps only through the covers a filter leaves on show', async () => {
      const wrapper = await render({
        ...MIXED,
        releases: [
          release({ guid: 'full', title: 'Jurassic Park', abridged: false, hasCover: true, score: 90 }),
          release({ guid: 'short', title: 'Jurassic Park (Abridged)', abridged: true, hasCover: true, score: 60 }),
        ],
        indexers: [status()],
      })
      await wrapper
        .findAll('[aria-pressed]')
        .find((entry) => entry.text().startsWith('Hide abridged'))!
        .trigger('click')
      await cover(releaseRows(wrapper)[0]).get('[data-cover-open]').trigger('click')
      await flushPromises()
      const lightbox = document.body.querySelector<HTMLElement>('[data-release-cover-lightbox]')!

      expect([...lightbox.querySelectorAll('button')].some((button) => button.getAttribute('aria-label') === 'Next cover')).toBe(false)
      wrapper.unmount()
    })
  })

  describe('series', () => {
    const STAKE = {
      ...MIXED,
      releases: [
        release({ guid: 'single', title: 'Be Still My Vampire Heart', series: [{ name: 'Love at Stake', position: '3' }], score: 90 }),
        release({
          guid: 'pack',
          title: 'Love at Stake series',
          series: [
            { name: 'Love at Stake', position: '1-16, 13.5' },
            { name: 'Vampire Universe', position: null },
          ],
          score: 70,
        }),
        release({ guid: 'none', title: 'Be Still My Vampire Heart', score: 60 }),
      ],
      indexers: [status()],
    }

    function chip(row: DOMWrapper<Element>) {
      return row.find('[data-series]')
    }

    /** "#3" is one book; "1-16, 13.5" is the pack holding it, which is what an approver tells apart. */
    it('discloses each series and the run a pack holds in details', async () => {
      const wrapper = await render(STAKE)
      await openDetails(wrapper)
      const rows = releaseRows(wrapper)
      expect(chip(rows[0]).text()).toBe('Book 3 of Love at Stake')
      expect(chip(rows[1]).text()).toBe('Books 1-16, 13.5 of Love at Stake; Part of Vampire Universe')
      expect(chip(rows[2]).exists()).toBe(false)
    })

    it('lists every series of a pack in the opened score', async () => {
      const wrapper = await render(STAKE)
      await releaseRows(wrapper)[1].get('button[aria-expanded]').trigger('click')

      expect(
        releaseRows(wrapper)[1]
          .findAll('dd')
          .some((p) => p.text() === 'Books 1-16, 13.5 of Love at Stake; Part of Vampire Universe'),
      ).toBe(true)
    })

    it('narrows the list to the single book, leaving the pack out', async () => {
      const wrapper = await render(STAKE)
      const option = wrapper.findAll('[aria-pressed]').find((entry) => entry.text().startsWith('Love at Stake #3'))
      await option!.trigger('click')

      expect(releaseRows(wrapper)).toHaveLength(1)
      await openDetails(wrapper)
      expect(chip(releaseRows(wrapper)[0]).text()).toBe('Book 3 of Love at Stake')
    })

    it('says a series every release shares once, above the list, and offers no filter for it', async () => {
      const wrapper = await render({
        ...MIXED,
        releases: [
          release({ guid: 'a', series: [{ name: 'The Expanse', position: '1' }] }),
          release({ guid: 'b', series: [{ name: 'The Expanse', position: '1' }] }),
        ],
        indexers: [status()],
      })

      expect(wrapper.text()).toContain('all The Expanse #1')
      expect(releaseRows(wrapper).some((row) => chip(row).exists())).toBe(false)
      expect(wrapper.findAll('[aria-pressed]').some((option) => option.text().startsWith('The Expanse'))).toBe(false)
    })
  })

  describe('edition markers', () => {
    const EDITIONS = {
      ...MIXED,
      releases: [
        release({ guid: 'reading', title: 'Dune', abridged: false, score: 90 }),
        release({ guid: 'cast', title: 'Dune (Full Cast)', dramatized: true, score: 80 }),
        release({ guid: 'short', title: 'Dune (Abridged)', abridged: true, score: 60 }),
      ],
      indexers: [status()],
    }

    function row(wrapper: VueWrapper, title: string) {
      return releaseRows(wrapper).find((entry) => entry.find('p').text() === title)!
    }

    it('marks an abridged and a dramatized release, and says nothing of an unabridged one', async () => {
      const wrapper = await render(EDITIONS)

      expect(row(wrapper, 'Dune (Abridged)').find('[data-abridged]').text()).toBe('Abridged')
      expect(row(wrapper, 'Dune (Full Cast)').find('[data-dramatized]').text()).toBe('Dramatized')
      expect(row(wrapper, 'Dune').find('[data-abridged]').exists()).toBe(false)
      expect(row(wrapper, 'Dune').find('[data-dramatized]').exists()).toBe(false)
    })

    it('hides abridged and dramatized releases on request', async () => {
      const wrapper = await render(EDITIONS)
      await wrapper
        .findAll('[aria-pressed]')
        .find((entry) => entry.text().startsWith('Hide abridged'))!
        .trigger('click')
      expect(releaseRows(wrapper)).toHaveLength(2)

      await wrapper
        .findAll('[aria-pressed]')
        .find((entry) => entry.text().startsWith('Hide dramatized'))!
        .trigger('click')
      expect(releaseRows(wrapper).map((entry) => entry.find('p').text())).toEqual(['Dune'])
    })

    it('says once that every release is dramatized, and offers no filter that would empty the list', async () => {
      const wrapper = await render({
        ...MIXED,
        releases: [release({ guid: 'a', dramatized: true }), release({ guid: 'b', dramatized: true })],
        indexers: [status()],
      })

      expect(wrapper.text()).toContain('all dramatized')
      expect(releaseRows(wrapper).some((entry) => entry.find('[data-dramatized]').exists())).toBe(false)
      expect(wrapper.findAll('[aria-pressed]').some((entry) => entry.text().startsWith('Hide dramatized'))).toBe(false)
    })
  })

  describe('completed downloads', () => {
    const COUNTED = {
      ...MIXED,
      releases: [release({ guid: 'few', title: 'Few', grabs: 3, score: 90 }), release({ guid: 'many', title: 'Many', grabs: 1240, score: 70 })],
      indexers: [status()],
    }

    it('states how many finished downloading each release, and offers to sort by it', async () => {
      const wrapper = await render(COUNTED)
      await openDetails(wrapper)

      expect(releaseRows(wrapper)[0].text()).toContain('3 downloads')
      expect(releaseRows(wrapper)[1].text()).toContain('1,240 downloads')
      await wrapper
        .findAll('[aria-pressed]')
        .find((entry) => entry.text() === 'Downloads')!
        .trigger('click')
      expect(releaseRows(wrapper).map((entry) => entry.find('p').text())).toEqual(['Many', 'Few'])
    })

    it('offers no download sort where no source counts them', async () => {
      const wrapper = await render()

      expect(wrapper.findAll('[aria-pressed]').some((entry) => entry.text() === 'Downloads')).toBe(false)
    })

    it('shows the download count only in details', async () => {
      const wrapper = await render(COUNTED)
      await releaseRows(wrapper)[0].get('button[aria-expanded]').trigger('click')

      expect(
        releaseRows(wrapper)[0]
          .findAll('dd')
          .some((p) => p.text().includes('3 downloads')),
      ).toBe(true)
    })
  })

  it('filters to one source when several answered', async () => {
    const wrapper = await render()
    const chip = wrapper.findAll('[aria-pressed]').find((option) => option.text().startsWith('Library Genesis'))
    await chip!.trigger('click')

    expect(releaseRows(wrapper)).toHaveLength(1)
    await openDetails(wrapper)
    expect(releaseRows(wrapper)[0].text()).toContain('Library Genesis')
  })

  describe('bitrate floor', () => {
    const ENCODES = {
      ...MIXED,
      releases: [
        release({ guid: 'low', title: 'Sixty four', audio: audio(64) }),
        release({ guid: 'high', title: 'One twenty eight', audio: audio(128) }),
      ],
      indexers: [status()],
    }

    it('keeps only encodes at or above the floor', async () => {
      const wrapper = await render(ENCODES)
      const chip = wrapper.findAll('[aria-pressed]').find((option) => option.text().startsWith('96k+'))
      await chip!.trigger('click')

      const rows = releaseRows(wrapper).map((row) => row.text())
      expect(rows.some((row) => row.includes('One twenty eight'))).toBe(true)
      expect(rows.some((row) => row.includes('Sixty four'))).toBe(false)
    })

    /** A step every release clears sorts nothing, and one none clears can only empty the list. */
    it('offers no step that every release already clears', async () => {
      const wrapper = await render({
        ...ENCODES,
        releases: [release({ guid: 'a', audio: audio(128) }), release({ guid: 'b', audio: audio(192) })],
      })

      expect(wrapper.findAll('[aria-pressed]').some((option) => option.text().startsWith('64k+'))).toBe(false)
    })
  })

  describe('profile tiers', () => {
    const TIERED = {
      ...MIXED,
      releases: [
        release({ guid: 'untiered', title: 'Untiered but strong', score: 95, tier: null, tierName: null }),
        release({ guid: 'tiered', title: 'Tiered but weaker', score: 60, tier: 0, tierName: 'M4B single file' }),
      ],
      indexers: [status()],
    }

    it('groups the rows under the tier that would take them', async () => {
      const wrapper = await render(TIERED)
      const headings = wrapper.findAll('[data-release-group]').map((heading) => heading.text())

      expect(headings[0]).toContain('M4B single file')
      expect(headings[0]).toContain('Automatic download can take these')
      expect(headings[1]).toContain('Outside every tier')
    })

    /**
     * The whole point of tier being its own axis: the operator said which edition they want, and a
     * higher score on something they did not ask for must not reorder that.
     */
    it('puts a tiered release above a better-scoring untiered one', async () => {
      const rows = releaseRows(await render(TIERED))

      expect(rows[0].text()).toContain('Tiered but weaker')
      expect(rows[1].text()).toContain('Untiered but strong')
    })

    it('explains why a high-scoring release is outside the profile and links an administrator to it', async () => {
      const wrapper = await render({
        ...MIXED,
        profileActive: true,
        releases: [
          release({
            score: 73,
            indexerName: 'NZB.life',
            format: null,
            formats: [],
            profileMismatch: {
              tier: 2,
              tierName: 'EPUB fallback',
              failures: [{ code: 'formatUnknown', expected: ['epub'] }],
            },
          }),
        ],
        indexers: [status({ indexerName: 'NZB.life', seedsBack: false, delivery: 'usenet' })],
      })

      expect(wrapper.text()).toContain('1 release was found, but automatic download will skip it')
      expect(wrapper.text()).toContain('Match score and profile rules are separate checks')
      expect(wrapper.text()).not.toContain('add a tier with fewer conditions')
      // The row carries the short form; the full reason is one click away under the score.
      const row = releaseRows(wrapper)[0]!
      expect(row.text()).toContain('No format stated, tier needs EPUB')
      await row.get('button[aria-expanded]').trigger('click')
      expect(wrapper.text()).toContain('Closest tier: EPUB fallback. NZB.life did not state a format; this tier requires EPUB.')

      const link = wrapper.findAllComponents(RouterLinkStub).find((item) => item.text().includes('Review E-book profile'))
      expect(link?.props('to')).toEqual({
        name: 'settings-admin-requests',
        query: { tab: 'automation' },
        hash: '#release-profile-ebook',
      })
    })

    it('keeps the exact mismatch visible without linking a viewer who cannot manage profiles', async () => {
      hasPermission.mockImplementation((permission: string) => permission !== Permission.ManageAppSettings)
      const wrapper = await render({
        ...MIXED,
        profileActive: true,
        releases: [
          release({
            profileMismatch: {
              tier: 0,
              tierName: 'English EPUB',
              failures: [
                { code: 'format', expected: ['epub'], actual: ['pdf'] },
                { code: 'languageUnknown', expected: ['en'] },
              ],
            },
          }),
        ],
      })

      expect(releaseRows(wrapper)[0]!.text()).toContain('PDF, tier needs EPUB (+1 more)')
      await releaseRows(wrapper)[0]!.get('button[aria-expanded]').trigger('click')
      expect(wrapper.text()).toContain('Format is PDF; this tier requires EPUB')
      expect(wrapper.text()).toContain('did not state a language; this tier requires English')
      expect(wrapper.text()).not.toContain('Review E-book profile')
    })
  })
})

describe('ReleasePickerPanel for a pair', () => {
  const ebookHalf = (overrides: Partial<BookRequestItem> = {}) => request({ id: 7, companionRequestId: 8, ...overrides })
  const audioHalf = (overrides: Partial<BookRequestItem> = {}) => request({ id: 8, mediaKind: 'audiobook', companionRequestId: 7, ...overrides })
  const AUDIO_SEARCH = {
    ...MIXED,
    releases: [release({ guid: 'audio-1', format: 'm4b', formats: ['m4b'] })],
    criteria: { ...MIXED.criteria, mediaKind: 'audiobook' },
    indexers: [status()],
  }

  async function renderPair(audio: BookRequestItem = audioHalf()) {
    api.mockImplementation((input: string) => {
      if (input.includes('/releases/inspect')) return respond(READY_INSPECTION)
      if (input.includes('/7/releases')) return respond(MIXED)
      if (input.includes('/8/releases')) return respond(AUDIO_SEARCH)
      if (input.includes('/7/grab')) return respond(ebookHalf({ status: 'grabbed' }))
      if (input.includes('download-clients')) return respond([])
      if (input.endsWith('/book-requests/8')) return respond(audio)
      return respond(ebookHalf())
    })
    const wrapper = mount(ReleasePickerPanel, { global: { stubs: STUBS } })
    await flushPromises()
    return wrapper
  }

  const tabs = (wrapper: VueWrapper) => wrapper.get('nav[aria-label="Formats to pick releases for"]')
  const searchesFor = (id: number) => api.mock.calls.filter(([input]) => input.endsWith(`/${id}/releases`)).length

  async function sendFirstRelease(wrapper: VueWrapper) {
    const send = releaseRows(wrapper)[0]!
      .findAll('button')
      .find((button) => /Download release|Send/.test(button.text()))!
    await send.trigger('click')
    await flushPromises()
  }

  it('tabs between the halves, each with its release count and what it still needs', async () => {
    const wrapper = await renderPair()

    expect(wrapper.text()).toContain('Pick releases')
    // The open half is where you are, so only the other one is a link.
    const ebook = tabs(wrapper).get('[aria-current="page"]')
    const [audiobook, ...rest] = tabs(wrapper).findAll('a')
    expect(rest).toHaveLength(0)
    expect(ebook.text()).toContain('E-book')
    expect(ebook.text()).toContain('2 releases')
    expect(ebook.text()).toContain('To choose')
    expect(audiobook!.text()).toContain('Audiobook')
    expect(audiobook!.text()).toContain('1 release')
    expect(audiobook!.text()).toContain('To choose')
  })

  it('searches the other half once, as the picker opens, and switches to it without a loading state', async () => {
    const wrapper = await renderPair()
    expect(searchesFor(8)).toBe(1)

    nav.route.params.id = '8'
    await nextTick()

    expect(releaseRows(wrapper)).toHaveLength(1)
    expect(wrapper.text()).not.toContain('Searching')
    await flushPromises()
    expect(searchesFor(8)).toBe(1)
    expect(searchesFor(7)).toBe(1)
  })

  it('moves to the other half once a release is sent for this one', async () => {
    const wrapper = await renderPair()

    await sendFirstRelease(wrapper)

    expect(nav.push).toHaveBeenCalledWith({ name: 'book-request-releases', params: { id: 8 }, query: {} })
  })

  it('ends on a closing state once neither half needs a release', async () => {
    const wrapper = await renderPair(audioHalf({ status: 'downloading' }))

    await sendFirstRelease(wrapper)

    expect(wrapper.text()).toContain('Nothing left to choose')
    expect(releaseRows(wrapper)).toHaveLength(0)
    expect(tabs(wrapper).text().match(/Sent/g)).toHaveLength(2)
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Done')!
      .trigger('click')
    expect(nav.push).toHaveBeenLastCalledWith({ name: 'book-requests', query: {} })
  })

  it('returns to the request when the other half is not waiting on a release', async () => {
    const wrapper = await renderPair(audioHalf({ status: 'pending' }))

    await sendFirstRelease(wrapper)

    expect(nav.push).toHaveBeenCalledWith({ name: 'book-request-detail', params: { id: 7 }, query: {} })
    expect(wrapper.text()).not.toContain('Nothing left to choose')
  })

  it('shows a half nobody can pick a release for yet as a label, not a link, and never searches it', async () => {
    const wrapper = await renderPair(audioHalf({ status: 'pending' }))

    expect(tabs(wrapper).findAll('a')).toHaveLength(0)
    expect(tabs(wrapper).text()).toContain('Pending')
    expect(searchesFor(8)).toBe(0)
  })

  it('leaves the ISBN one half was opened with out of the link to the other', async () => {
    nav.route.query = { tab: 'mine', isbn: '9781234567897' }
    const wrapper = await renderPair()

    const links = wrapper.findAllComponents(RouterLinkStub)
    const toAudiobook = links.find((link) => (link.props('to') as { params?: { id: number } }).params?.id === 8)!
    expect(toAudiobook.props('to')).toEqual({ name: 'book-request-releases', params: { id: 8 }, query: { tab: 'mine' } })
  })
})
