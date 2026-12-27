import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { defineComponent, ref } from 'vue'
import type { BookDetail, BookDetailReadAloudSyncDeferral } from '@bookorbit/types'
import DetailsTab from '../DetailsTab.vue'
import BookReadingActivityCard from '../../details/BookReadingActivityCard.vue'
import ReadAloudSyncMeter from '../../details/ReadAloudSyncMeter.vue'
import BookCoverStack from '../../details/BookCoverStack.vue'
import BookCoverLightbox from '@/features/book/components/BookCoverLightbox.vue'
import ReadAloudInviteChip from '@/features/read-aloud/components/ReadAloudInviteChip.vue'
import CawpileRatingControl from '@/features/book/components/cawpile/CawpileRatingControl.vue'
import PersonalRatingStars from '@/features/book/components/PersonalRatingStars.vue'
import { useDisplaySettings } from '@/composables/useDisplaySettings'
import { useProviderLinkSettings } from '@/features/book/composables/useProviderLinkSettings'

const mocks = vi.hoisted(() => ({
  api: vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(),
  push: vi.fn<(to: unknown) => void>(),
  hasPermission: vi.fn<(...args: unknown[]) => boolean>(),
  user: { value: { settings: { timezone: 'UTC' } as { timezone: string; cawpileRatings?: boolean } } },
}))

vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-router')>()
  return {
    ...actual,
    useRouter: () => ({ push: mocks.push, back: vi.fn<() => void>() }),
  }
})

vi.mock('@/lib/api', () => ({
  api: mocks.api,
}))

vi.mock('@/features/library/composables/useLibraries', () => ({
  useLibraries: () => ({
    libraries: ref([
      { id: 1, accessLevel: 'editor' },
      { id: 2, accessLevel: 'viewer' },
    ]),
  }),
}))

vi.mock('@/features/auth/composables/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: mocks.hasPermission, isSuperuser: { value: false }, isDemoRestrictedAccount: { value: false } }),
}))

vi.mock('@/features/auth/composables/useAuth', () => ({
  useAuth: () => ({ user: mocks.user }),
}))

function makeBook(overrides: Partial<BookDetail> = {}): BookDetail {
  return {
    id: 12,
    libraryId: 1,
    libraryName: 'Library',
    status: 'present',
    folderPath: '/books',
    addedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: null,
    title: 'Cover Behavior Test',
    subtitle: null,
    description: null,
    isbn10: null,
    isbn13: null,
    publisher: null,
    publishedDate: null,
    publishedYear: null,
    language: null,
    pageCount: null,
    seriesName: null,
    seriesIndex: null,
    rating: null,
    personalNote: null,
    personalNoteUpdatedAt: null,
    communityRatings: [],
    coverSource: 'extracted',
    coverMedia: ['ebook'],
    covers: { ebook: null, audio: null },
    coverVersion: 'legacy:2024-01-01T00:00:00.000Z',
    hardcoverEditionId: null,
    providerIds: {},
    authors: [{ id: 1, name: 'Author One', sortName: null }],
    genres: [],
    tags: [],
    files: [
      {
        id: 101,
        format: 'epub',
        role: 'primary',
        sizeBytes: 1234,
        absolutePath: '/books/cover-behavior-test.epub',
        createdAt: '2026-01-01T00:00:00.000Z',
        filename: 'cover-behavior-test.epub',
        durationSeconds: null,
      },
    ],
    lastWrittenAt: null,
    metadataScore: null,
    readStatus: null,
    audioMetadata: null,
    readAloudSync: {
      mode: 'auto',
      state: 'unavailable',
      unavailableReason: 'no_media_overlay_epub',
      overlayFileId: null,
      audioDurationSeconds: null,
      overlayDurationSeconds: null,
      durationDifferenceSeconds: null,
      durationDifferenceRatio: null,
      koreaderDownloadAvailable: false,
    },
    formatPriority: [],
    comicMetadata: null,
    customMetadata: [],
    lockedFields: [],
    collections: [],
    ...overrides,
  }
}

function response(data: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => data,
  } as Response
}

const RouterLinkStub = defineComponent({
  name: 'RouterLink',
  props: {
    to: {
      type: [String, Object],
      required: true,
    },
  },
  template: '<a><slot /></a>',
})

let mountedWrappers: Array<{ unmount: () => void }> = []
let resizeObserverCallbacks: ResizeObserverCallback[] = []

function mountDetails(book: BookDetail & BookDetailReadAloudSyncDeferral) {
  const wrapper = shallowMount(DetailsTab, {
    props: { book },
    global: {
      stubs: {
        BookCoverArtwork: false,
        BookCoverSurface: false,
        BookReadingActivityCard: false,
        BookTaxonomyPill: false,
        RouterLink: RouterLinkStub,
        Popover: { template: '<div><slot /><slot name="content" /></div>' },
        PopoverTrigger: { template: '<div><slot /></div>' },
        PopoverContent: { template: '<div><slot /></div>' },
        Tooltip: { template: '<div><slot /></div>' },
        TooltipTrigger: { template: '<div><slot /></div>' },
        TooltipContent: { template: '<div><slot /></div>' },
      },
    },
  })
  mountedWrappers.push(wrapper)
  return wrapper
}

async function loadCoverImages(wrapper: ReturnType<typeof mountDetails>, naturalWidth = 1000, naturalHeight = 1000) {
  const imgs = wrapper.findAll(`img[alt="${wrapper.props('book').title}"]`)
  expect(imgs.length).toBe(1)

  for (const img of imgs) {
    Object.defineProperty(img.element, 'naturalWidth', { configurable: true, value: naturalWidth })
    Object.defineProperty(img.element, 'naturalHeight', { configurable: true, value: naturalHeight })
    await img.trigger('load')
  }
}

describe('DetailsTab cover surface', () => {
  const { bookSpineOverlay, bookCoverDisplayMode } = useDisplaySettings()

  beforeEach(() => {
    resizeObserverCallbacks = []
    mocks.api.mockReset()
    mocks.push.mockReset()
    mocks.hasPermission.mockReset()
    mocks.hasPermission.mockReturnValue(true)
    mocks.user.value.settings.timezone = 'UTC'
    delete mocks.user.value.settings.cawpileRatings
    useProviderLinkSettings().settings.value = { amazonDomain: 'amazon.com' }

    mocks.api.mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes('/metadata-preferences/provider-links')) return response({ amazonDomain: 'amazon.com' })
      if (url.includes('/metadata-score/weights')) return response({})
      if (url.includes('/playback-state')) return response(null)
      if (url.includes('/collections/membership')) return response([])
      if (url.includes('/kobo-state')) {
        return response({
          eligibleForKoboSync: false,
          syncCollections: [],
          readingState: null,
          snapshots: [],
        })
      }
      if (url.includes('/koreader/books/')) return response(null)
      if (url.startsWith('/api/v1/reading-progress')) return response({ items: [] })
      if (url.includes('/progress')) return response([])
      return response({})
    })

    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          resizeObserverCallbacks.push(callback)
        }

        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0)
      return 1
    })
    vi.stubGlobal('cancelAnimationFrame', () => undefined)
  })

  afterEach(() => {
    for (const wrapper of mountedWrappers) wrapper.unmount()
    mountedWrappers = []
    bookSpineOverlay.value = 'off'
    bookCoverDisplayMode.value = 'blurred-fit'
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('applies configured spine mode and renders fitted spine layer for details covers', async () => {
    bookSpineOverlay.value = 'strong'

    const wrapper = mountDetails(makeBook())
    await flushPromises()

    const surfaces = wrapper.findAll('.book-cover-surface')
    expect(surfaces.length).toBe(1)
    expect(surfaces.every((surface) => surface.attributes('data-cover-spine') === 'strong')).toBe(true)
    expect(wrapper.findAll('.book-cover-spine-layer').length).toBe(0)

    await loadCoverImages(wrapper)

    const spineLayers = wrapper.findAll('.book-cover-spine-layer')
    expect(spineLayers.length).toBe(1)
    expect(spineLayers[0]!.attributes('style')).toContain('translateY(-50%)')
  })

  it('shrinks natural-bottom detail cover surfaces to the loaded cover ratio', async () => {
    bookCoverDisplayMode.value = 'natural-bottom'

    const wrapper = mountDetails(makeBook())
    await flushPromises()
    await loadCoverImages(wrapper, 1200, 600)

    const surfaces = wrapper.findAll('.book-cover-surface')
    expect(surfaces.length).toBe(1)
    expect(surfaces.every((surface) => surface.attributes('style')?.includes('aspect-ratio: 2 / 1'))).toBe(true)
  })

  it('sizes the cover from its column width, never from the height of the column that contains it', async () => {
    const wrapper = mountDetails(makeBook())
    await flushPromises()

    const surface = wrapper.get('.book-cover-surface')
    const frame = surface.element.parentElement as HTMLElement
    const column = wrapper.get<HTMLElement>('[data-test="cover-column"]')
    const actions = wrapper.get<HTMLElement>('[data-test="cover-actions"]')

    const readColumnHeight = vi.fn<() => number>(() => 320)
    Object.defineProperty(column.element, 'clientHeight', { configurable: true, get: readColumnHeight })
    vi.spyOn(actions.element, 'getBoundingClientRect').mockReturnValue({ height: 84 } as DOMRect)

    for (const callback of resizeObserverCallbacks) callback([], {} as ResizeObserver)
    await flushPromises()

    expect(readColumnHeight).not.toHaveBeenCalled()
    expect(frame.style.getPropertyValue('--detail-cover-max-width')).toBe('')
    expect(frame.className).not.toContain('detail-cover-max-width')
    expect(frame.classList).toContain('w-full')
  })

  it('anchors wide-layout covers beside the top of the metadata column', async () => {
    const wrapper = mountDetails(makeBook())
    await flushPromises()

    const surface = wrapper.get('.book-cover-surface')
    const slot = surface.element.parentElement?.parentElement as HTMLElement

    expect(slot.classList).toContain('@min-[46rem]/book-detail:items-start')
    expect(slot.classList).toContain('@min-[46rem]/book-detail:justify-end')
    expect(slot.classList).not.toContain('@min-[46rem]/book-detail:items-center')
  })

  it('keeps wide-layout actions immediately after the cover instead of at the bottom of the column', async () => {
    const wrapper = mountDetails(makeBook())
    await flushPromises()

    const column = wrapper.get<HTMLElement>('[data-test="cover-column"]')
    const actions = wrapper.get<HTMLElement>('[data-test="cover-actions"]')
    const coverRow = column.element.firstElementChild as HTMLElement

    expect(actions.element.parentElement).toBe(column.element)
    expect(coverRow.nextElementSibling).toBe(actions.element)
    expect(coverRow.classList).not.toContain('@min-[46rem]/book-detail:flex-1')
  })

  it('lets the discovery shelf follow the natural height of the detail content', async () => {
    const wrapper = mountDetails(makeBook())
    await flushPromises()

    const layout = wrapper.get<HTMLElement>('[data-test="details-layout"]')
    const shelf = wrapper.get<HTMLElement>('[data-test="discovery-shelf"]')

    expect(shelf.element.parentElement).toBe(layout.element)
    expect(layout.element.classList).toContain('@min-[46rem]/book-detail:content-start')
    expect(layout.element.classList).not.toContain('@min-[46rem]/book-detail:h-full')
    expect(layout.element.classList).not.toContain('@min-[46rem]/book-detail:grid-rows-[minmax(0,1fr)_clamp(11.25rem,29%,17.5rem)]')
  })

  it('styles the synopsis with the same description rules as the editor', async () => {
    const wrapper = mountDetails(makeBook({ description: '<p>First paragraph.</p><p>Second paragraph.</p>' }))
    await flushPromises()

    const synopsis = wrapper.get('[data-test="synopsis-copy"]')

    expect(synopsis.classes()).toContain('description-content')
    expect(synopsis.findAll('p').map((paragraph) => paragraph.text())).toEqual(['First paragraph.', 'Second paragraph.'])
  })

  it('uses the responsive synopsis clamp until the full description is opened', async () => {
    const wrapper = mountDetails(makeBook({ description: '<p>A synopsis</p>' }))
    await flushPromises()

    const synopsis = wrapper.get<HTMLElement>('[data-test="synopsis-copy"]')

    expect(synopsis.element.classList).toContain('synopsis-copy--clamped')
    await wrapper.get(`[aria-controls="book-${wrapper.props('book').id}-synopsis"]`).trigger('click')
    expect(synopsis.element.classList).not.toContain('synopsis-copy--clamped')
  })

  it('forces spine overlay off for audiobook details covers', async () => {
    bookSpineOverlay.value = 'strong'

    const wrapper = mountDetails(
      makeBook({
        files: [
          {
            id: 102,
            format: 'm4b',
            role: 'primary',
            sizeBytes: 2048,
            absolutePath: '/books/cover-behavior-test.m4b',
            createdAt: '2026-01-01T00:00:00.000Z',
            filename: 'cover-behavior-test.m4b',
            durationSeconds: 3600,
          },
        ],
      }),
    )
    await flushPromises()

    const surfaces = wrapper.findAll('.book-cover-surface')
    expect(surfaces.length).toBe(1)
    expect(surfaces.every((surface) => surface.attributes('data-cover-spine') === 'off')).toBe(true)

    await loadCoverImages(wrapper)

    expect(wrapper.findAll('.book-cover-spine-layer').length).toBe(0)
  })

  it('links authors to their author detail pages', async () => {
    const wrapper = mountDetails(
      makeBook({
        authors: [
          { id: 41, name: 'Author One', sortName: null },
          { id: 42, name: 'Author Two', sortName: null },
        ],
      }),
    )
    await flushPromises()

    const authorLinks = wrapper.findAllComponents(RouterLinkStub).filter((link) => link.text() === 'Author One' || link.text() === 'Author Two')

    expect(authorLinks).toHaveLength(4)
    expect(authorLinks.map((link) => link.props('to'))).toEqual([
      { name: 'author-detail', params: { id: 41 } },
      { name: 'author-detail', params: { id: 42 } },
      { name: 'author-detail', params: { id: 41 } },
      { name: 'author-detail', params: { id: 42 } },
    ])
    expect(wrapper.text()).toContain('Author One, Author Two')
  })

  it('keeps genres on one line and moves genres that do not fit into the overflow popover', async () => {
    const wrapper = mountDetails(
      makeBook({
        genres: ['Fantasy', 'Adventure', 'Romance', 'Mystery'],
      }),
    )
    await flushPromises()

    const measureButton = wrapper.get<HTMLElement>('[data-genre-more-measure="true"]')
    const measureContainer = measureButton.element.parentElement as HTMLElement
    Object.defineProperty(measureContainer, 'clientWidth', { configurable: true, value: 300 })

    for (const pill of wrapper.findAll<HTMLElement>('[data-genre-pill="true"]')) {
      vi.spyOn(pill.element, 'getBoundingClientRect').mockReturnValue({ width: 80 } as DOMRect)
    }
    vi.spyOn(measureButton.element, 'getBoundingClientRect').mockReturnValue({ width: 40 } as DOMRect)

    window.dispatchEvent(new Event('resize'))
    await flushPromises()

    const row = wrapper.get('[data-test="genre-row"]')
    expect(row.classes()).toContain('whitespace-nowrap')
    expect(row.classes()).not.toContain('flex-wrap')
    expect(wrapper.findAll('[data-test="visible-genre"]').map((pill) => pill.text())).toEqual(['Fantasy', 'Adventure', 'Romance'])
    expect(wrapper.get('[data-test="genre-overflow-trigger"]').text()).toBe('+1')
    expect(wrapper.get('[data-test="genre-overflow-trigger"]').attributes('aria-label')).toBe('+1 more')
    expect(wrapper.get('[data-test="hidden-genres"]').text()).toContain('Mystery')
  })

  it('links genres and tags to their pages and leaves a name without an id as text', async () => {
    const wrapper = mountDetails(
      makeBook({
        genres: ['Fantasy', 'Unlisted'],
        genreRefs: [{ id: 31, name: 'Fantasy' }],
        tags: ['favorites'],
        tagRefs: [{ id: 4, name: 'favorites' }],
      }),
    )
    await flushPromises()

    const links = wrapper.findAllComponents(RouterLinkStub).filter((link) => ['Fantasy', '#favorites', 'Unlisted'].includes(link.text()))
    expect(links.map((link) => [link.text(), link.props('to')])).toEqual([
      ['Fantasy', { name: 'genre-detail', params: { id: 31 } }],
      ['#favorites', { name: 'tag-detail', params: { id: 4 } }],
    ])
    expect(wrapper.findAll('[data-test="visible-genre"]').map((pill) => [pill.element.tagName, pill.text()])).toEqual([
      ['A', 'Fantasy'],
      ['SPAN', 'Unlisted'],
    ])
    expect(wrapper.findAll('[data-genre-pill="true"]').every((pill) => pill.element.tagName === 'SPAN')).toBe(true)
  })

  it('keeps genres and tags as text for a server that sends no ids', async () => {
    const wrapper = mountDetails(makeBook({ genres: ['Fantasy'], tags: ['favorites'] }))
    await flushPromises()

    expect(wrapper.findAllComponents(RouterLinkStub).filter((link) => ['Fantasy', '#favorites'].includes(link.text()))).toHaveLength(0)
    expect(wrapper.text()).toContain('#favorites')
  })

  it('fully expands the synopsis without creating a nested scroll area', async () => {
    const wrapper = mountDetails(
      makeBook({
        description: '<p>First paragraph.</p><p>Second paragraph with enough content to continue beyond the collapsed preview.</p>',
      }),
    )
    await flushPromises()

    const synopsis = wrapper.get('[data-test="synopsis-copy"]')
    expect(synopsis.html()).toContain('Second paragraph')

    const toggle = wrapper.findAll('button').find((button) => button.text() === 'Show more')
    expect(toggle).toBeDefined()
    expect(toggle!.attributes('aria-controls')).toBe('book-12-synopsis')
    expect(toggle!.attributes('aria-expanded')).toBe('false')
    expect(synopsis.attributes('id')).toBe('book-12-synopsis')
    await toggle!.trigger('click')

    expect(synopsis.classes()).not.toContain('synopsis-copy--clamped')
    expect(synopsis.classes()).not.toContain('max-h-44')
    expect(synopsis.classes()).not.toContain('overflow-y-auto')
    expect(toggle!.text()).toBe('Show less')
    expect(toggle!.attributes('aria-expanded')).toBe('true')

    await toggle!.trigger('click')

    expect(synopsis.classes()).toContain('synopsis-copy--clamped')
    expect(toggle!.text()).toBe('Show more')
    expect(toggle!.attributes('aria-expanded')).toBe('false')
  })

  it('keeps each wide-layout column at its own height instead of stretching the cards to the tallest', async () => {
    const wrapper = mountDetails(makeBook())
    await flushPromises()

    const layout = wrapper.get<HTMLElement>('[data-test="details-layout"]')
    const columns = [...layout.element.children].slice(0, 3)
    for (const column of columns) expect(column.classList).toContain('@min-[46rem]/book-detail:self-start')

    const activityCard = wrapper.getComponent(BookReadingActivityCard)
    expect(activityCard.classes().some((className) => className.includes('flex-1'))).toBe(false)
    expect(activityCard.classes().some((className) => className.includes('min-h-0'))).toBe(false)
  })

  it('places Story Guide in the rail right after Formats at every width, mounted once', async () => {
    const wrapper = mountDetails(makeBook())
    await flushPromises()

    const column = wrapper.get<HTMLElement>('[data-test="cover-column"]')
    const storyGuide = wrapper.findAllComponents({ name: 'StoryGuideCard' })
    const editions = wrapper.findAllComponents({ name: 'BookEditionsCard' })

    expect(storyGuide).toHaveLength(1)
    expect(column.element.contains(storyGuide[0]!.element)).toBe(false)
    expect(storyGuide[0]!.element.previousElementSibling).toBe(editions[0]!.element)
  })

  it('hands Your reading the status and dates, and saves edited dates through the status route in one request', async () => {
    const readStatus = {
      status: 'read' as const,
      source: 'manual' as const,
      startedAt: '2026-09-27T00:00:00.000Z',
      finishedAt: '2026-10-26T00:00:00.000Z',
      updatedAt: '2026-10-26T00:00:00.000Z',
    }
    const wrapper = mountDetails(makeBook({ readStatus }))
    await flushPromises()

    const card = wrapper.getComponent(BookReadingActivityCard)
    expect(card.props('bookId')).toBe(12)
    expect(card.props('status')).toBe('read')
    expect(card.props('dates')).toEqual({ startedAt: '2026-09-27', finishedAt: '2026-10-26' })

    const updated = { ...readStatus, startedAt: '2026-09-20T00:00:00.000Z', finishedAt: '2026-10-30T00:00:00.000Z' }
    mocks.api.mockImplementationOnce(async () => response(updated))
    const save = card.props('saveDates')!
    await expect(save({ startedAt: '2026-09-20', finishedAt: '2026-10-30' })).resolves.toBeNull()

    expect(mocks.api).toHaveBeenCalledWith('/api/v1/books/12/status', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ startedAt: '2026-09-20', finishedAt: '2026-10-30' }),
    })
    expect(wrapper.emitted('saved')!.at(-1)![0]).toMatchObject({ readStatus: updated })
  })

  it('refuses reading dates in the wrong order before asking the server', async () => {
    const wrapper = mountDetails(makeBook())
    await flushPromises()
    mocks.api.mockClear()

    const save = wrapper.getComponent(BookReadingActivityCard).props('saveDates')!
    await expect(save({ startedAt: '2026-05-10', finishedAt: '2026-05-01' })).resolves.toContain('May 10, 2026')
    expect(mocks.api).not.toHaveBeenCalledWith('/api/v1/books/12/status', expect.anything())
  })

  it('keeps the review in one place: no toggle, no review card, and the full text behind Read review', async () => {
    const wrapper = mountDetails(makeBook({ personalNote: 'Read it in one sitting.', personalNoteUpdatedAt: '2026-09-30T00:00:00.000Z' }))
    await flushPromises()

    expect(wrapper.find('[aria-label="Toggle personal review"]').exists()).toBe(false)
    const summary = wrapper.get('[data-test="review-summary"]')
    expect(summary.text()).toContain('Read it in one sitting.')
    expect(wrapper.get('[data-test="review-open"]').text()).toBe('Read review')
    expect(wrapper.find('[data-test="review-text"]').exists()).toBe(false)
  })

  it('leaves file size and the reading dates out of the Details list', async () => {
    const wrapper = mountDetails(makeBook())
    await flushPromises()

    const details = wrapper.get('section[aria-label="Details"]')
    expect(details.text()).not.toContain('File Size')
    expect(details.text()).not.toContain('Date Started')
    expect(details.text()).not.toContain('Date Finished')
  })

  it('summarizes pending Kobo sync state for each affected device', async () => {
    mocks.api.mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes('/metadata-score/weights')) return response({})
      if (url.includes('/playback-state')) return response(null)
      if (url.includes('/collections/membership')) return response([])
      if (url.includes('/kobo-state')) {
        return response({
          eligibleForKoboSync: true,
          syncCollections: ['Favorites'],
          readingState: null,
          snapshots: [
            {
              deviceId: 1,
              deviceName: 'Libra',
              snapshotId: 11,
              snapshotUpdatedAt: '2026-01-01T00:00:00.000Z',
              inSnapshot: true,
              synced: false,
              pendingDelete: true,
              isNew: false,
              removedByDevice: false,
              fileHash: null,
              metadataHash: null,
            },
            {
              deviceId: 2,
              deviceName: 'Elipsa',
              snapshotId: 12,
              snapshotUpdatedAt: '2026-01-01T00:00:00.000Z',
              inSnapshot: true,
              synced: false,
              pendingDelete: true,
              isNew: false,
              removedByDevice: false,
              fileHash: null,
              metadataHash: null,
            },
          ],
        })
      }
      if (url.includes('/koreader/books/')) return response(null)
      if (url.startsWith('/api/v1/reading-progress')) return response({ items: [] })
      if (url.includes('/progress')) return response([])
      return response({})
    })

    const wrapper = mountDetails(makeBook())
    await flushPromises()

    expect(mocks.api).toHaveBeenCalledWith('/api/v1/books/12/kobo-state')
    expect(wrapper.text()).toContain('Pending delete on Libra and Elipsa')
  })

  it('links every series membership to its series detail page', async () => {
    const wrapper = mountDetails(
      makeBook({
        seriesId: 20,
        seriesName: 'Mistborn Era 2',
        seriesIndex: '4',
        seriesMemberships: [
          { seriesId: 22, seriesName: 'Cosmere', seriesIndex: null, displayOrder: 2, expectedBookCount: null },
          { seriesId: 20, seriesName: 'Mistborn Era 2', seriesIndex: '4', displayOrder: 0, expectedBookCount: null },
          { seriesId: 21, seriesName: 'Mistborn Saga', seriesIndex: '7.5', displayOrder: 1, expectedBookCount: null },
        ],
      }),
    )
    await flushPromises()

    const expectedLinks = [
      { text: 'Mistborn Era 2 #4', to: { name: 'series-detail', params: { seriesId: 20 } } },
      { text: 'Mistborn Saga #7.5', to: { name: 'series-detail', params: { seriesId: 21 } } },
      { text: 'Cosmere', to: { name: 'series-detail', params: { seriesId: 22 } } },
    ]
    const seriesLinks = wrapper.findAllComponents(RouterLinkStub).filter((link) => expectedLinks.some((expected) => expected.text === link.text()))

    expect(seriesLinks).toHaveLength(6)
    expect(seriesLinks.map((link) => ({ text: link.text(), to: link.props('to') }))).toEqual([...expectedLinks, ...expectedLinks])
  })

  it('names a magazine issue by its date and links it to the magazine page', async () => {
    const issue = {
      date: '1930-12-01',
      precision: 'month',
      endDate: null,
      number: '57',
      numberEnd: null,
      volume: null,
      label: null,
      special: false,
    } as const
    const wrapper = mountDetails(
      makeBook({
        seriesId: 191,
        seriesName: 'Amazing Stories',
        seriesIndex: '57',
        issue,
        seriesMemberships: [
          {
            seriesId: 191,
            seriesName: 'Amazing Stories',
            seriesIndex: '57',
            unit: 'issue',
            displayOrder: 0,
            expectedBookCount: null,
            kind: 'periodical',
          },
        ],
      }),
    )
    await flushPromises()

    const links = wrapper.findAllComponents(RouterLinkStub).filter((link) => link.text().includes('December 1930'))
    expect(links.map((link) => [link.text(), link.props('to')])).toEqual(
      Array(2).fill(['Amazing Stories · December 1930', { name: 'magazine-detail', params: { seriesId: 191 } }]),
    )
  })

  it('falls back to primary series fields when memberships are absent', async () => {
    const wrapper = mountDetails(
      makeBook({
        seriesId: 20,
        seriesName: 'Mistborn Era 2',
        seriesIndex: '4',
      }),
    )
    await flushPromises()

    const seriesLinks = wrapper.findAllComponents(RouterLinkStub).filter((link) => link.text() === 'Mistborn Era 2 #4')

    expect(seriesLinks).toHaveLength(2)
    expect(seriesLinks.map((link) => link.props('to'))).toEqual([
      { name: 'series-detail', params: { seriesId: 20 } },
      { name: 'series-detail', params: { seriesId: 20 } },
    ])
  })

  it('renders community rating badges with score and tooltip per provider', async () => {
    const wrapper = mountDetails(
      makeBook({
        communityRatings: [
          { provider: 'amazon', rating: 4.8, ratingCount: 104451, updatedAt: '2026-06-25T00:00:00.000Z' },
          { provider: 'hardcover', rating: 4.25, ratingCount: 12345, updatedAt: '2026-06-24T00:00:00.000Z' },
        ],
      }),
    )
    await flushPromises()

    // Scores are visible as text in the badges
    expect(wrapper.text()).toContain('4.8')
    expect(wrapper.text()).toContain('4.3')

    // Full detail is in the title tooltip (not in visible text)
    const titledEls = wrapper.findAll('[title]')
    const tooltips = titledEls.map((el) => el.attributes('title') ?? '')
    expect(tooltips.some((t) => t.includes('4.8 / 5') && t.includes('104,451'))).toBe(true)
    expect(tooltips.some((t) => t.includes('4.3 / 5') && t.includes('12,345'))).toBe(true)
  })

  it('keeps the compact personal stars interactive while CAWPILE is off', async () => {
    const wrapper = mountDetails(makeBook({ rating: 4 }))
    await flushPromises()

    const row = wrapper.get('[data-test="compact-rating-row"]')
    expect(row.getComponent(PersonalRatingStars).props()).toMatchObject({ rating: 4, interactive: true })
    expect(wrapper.findAllComponents(CawpileRatingControl)).toHaveLength(0)
  })

  it('puts the CAWPILE chip beside the compact stars and saves through the book route', async () => {
    mocks.user.value.settings.cawpileRatings = true
    const cawpile = { variant: 'fiction' as const, scores: { c: 9, a: 8, w: 9, p: 7, i: 8, l: 8, e: 10 }, score: 8.4 }
    const saved = makeBook({ rating: 4, cawpile })
    const defaultImplementation = mocks.api.getMockImplementation()!
    mocks.api.mockImplementation(async (input, init) => (String(input).endsWith('/cawpile') ? response(saved) : defaultImplementation(input, init)))

    const wrapper = mountDetails(makeBook({ rating: 2, cawpile: null }))
    await flushPromises()

    const row = wrapper.get('[data-test="compact-rating-row"]')
    expect(row.getComponent(PersonalRatingStars).props('rating')).toBe(2)
    const control = row.getComponent(CawpileRatingControl)
    expect(wrapper.findAllComponents(CawpileRatingControl)).toHaveLength(2)
    expect(control.props()).toMatchObject({ cawpile: null, stars: 2, readonly: false })

    await expect(control.props('persist')({ variant: 'fiction', scores: cawpile.scores })).resolves.toBe(true)
    await flushPromises()

    expect(mocks.api).toHaveBeenCalledWith('/api/v1/books/12/cawpile', expect.objectContaining({ method: 'PUT' }))
    expect(wrapper.emitted('saved')?.at(-1)).toEqual([saved])
    for (const control of wrapper.findAllComponents(CawpileRatingControl)) expect(control.props()).toMatchObject({ cawpile, stars: 4 })
  })

  it('uses the configured Amazon domain for the book provider link', async () => {
    const defaultImplementation = mocks.api.getMockImplementation()!
    mocks.api.mockImplementation(async (input, init) => {
      if (String(input).includes('/metadata-preferences/provider-links')) return response({ amazonDomain: 'amazon.de' })
      return defaultImplementation(input, init)
    })

    const wrapper = mountDetails(makeBook({ providerIds: { amazon: 'B012345678' } }))
    await flushPromises()

    expect(wrapper.find('a[href="https://www.amazon.de/dp/B012345678"]').exists()).toBe(true)
  })

  it('places the sync grid items with the current book id', async () => {
    const wrapper = mountDetails(makeBook())
    await flushPromises()

    const hardcoverItem = wrapper.findComponent({ name: 'HardcoverBookSyncGridItem' })
    expect(hardcoverItem.exists()).toBe(true)
    expect(hardcoverItem.props('bookId')).toBe(12)

    const storygraphItem = wrapper.findComponent({ name: 'StorygraphBookSyncGridItem' })
    expect(storygraphItem.exists()).toBe(true)
    expect(storygraphItem.props('bookId')).toBe(12)
  })

  it('renders a Send via Email action button and opens dialog when user has email_send permission', async () => {
    mocks.hasPermission.mockImplementation((perm) => perm === 'email_send')
    const wrapper = mountDetails(makeBook())
    await flushPromises()

    const sendButtons = wrapper.findAll('button[aria-label="Send via Email"]')
    expect(sendButtons).toHaveLength(1)

    // Find the stubbed SendBookDialog
    const sendDialog = wrapper.findComponent({ name: 'SendBookDialog' })
    expect(sendDialog.exists()).toBe(true)
    expect(sendDialog.props('open')).toBe(false)

    await sendButtons[0]!.trigger('click')
    expect(sendDialog.props('open')).toBe(true)
  })

  it('does not render Send via Email button when user lacks email_send permission', async () => {
    mocks.hasPermission.mockImplementation((perm) => perm !== 'email_send')
    const wrapper = mountDetails(makeBook())
    await flushPromises()

    const sendButtons = wrapper.findAll('button[aria-label="Send via Email"]')
    expect(sendButtons.length).toBe(0)
  })

  it('offers reset in the overflow menu and refreshes supplemental reading state after confirmation', async () => {
    mocks.hasPermission.mockImplementation(
      (permission) => permission === 'library_edit_metadata' || permission === 'kobo_sync' || permission === 'koreader_sync',
    )
    const wrapper = mountDetails(makeBook())
    await flushPromises()

    const resetButtons = wrapper.findAll('button').filter((button) => button.text().includes('Reset reading state'))
    expect(resetButtons).toHaveLength(1)

    const resetDialog = wrapper.findComponent({ name: 'ResetReadingStateDialog' })
    expect(resetDialog.exists()).toBe(true)
    expect(resetDialog.props('open')).toBe(false)

    await resetButtons[0]!.trigger('click')
    expect(resetDialog.props('open')).toBe(true)

    mocks.api.mockClear()
    mocks.api.mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/reset-reading-state')) {
        return response({
          readStatus: {
            status: 'unread',
            source: 'manual',
            startedAt: null,
            finishedAt: null,
            updatedAt: '2026-07-09T12:00:00.000Z',
          },
        })
      }
      if (url.includes('/collections/membership')) return response([])
      if (url.includes('/kobo-state')) {
        return response({ eligibleForKoboSync: false, syncCollections: [], readingState: null, snapshots: [] })
      }
      if (url.includes('/koreader/books/')) return response(null)
      if (url.startsWith('/api/v1/reading-progress')) return response({ items: [] })
      if (url.includes('/progress')) return response([])
      return response({})
    })

    resetDialog.vm.$emit('confirm')
    await flushPromises()

    expect(mocks.api).toHaveBeenNthCalledWith(1, '/api/v1/books/12/reset-reading-state', { method: 'POST' })
    expect(mocks.api).toHaveBeenCalledWith('/api/v1/reading-progress?bookId=12')
    expect(mocks.api).toHaveBeenCalledWith('/api/v1/books/12/kobo-state')
    expect(mocks.api).toHaveBeenCalledWith('/api/v1/koreader/books/12/progress')
    expect(wrapper.emitted('saved')).toEqual([
      [
        expect.objectContaining({
          readStatus: {
            status: 'unread',
            source: 'manual',
            startedAt: null,
            finishedAt: null,
            updatedAt: '2026-07-09T12:00:00.000Z',
          },
        }),
      ],
    ])
    expect(wrapper.emitted('refetch')).toBeUndefined()
  })

  it('takes the server view of a book with editions again after its reading state is reset', async () => {
    mocks.hasPermission.mockImplementation((permission) => permission === 'library_edit_metadata')
    const linked = {
      bookId: 13,
      libraryId: 1,
      libraryName: 'Audio',
      title: 'Dune',
      formats: ['m4b'],
      mediaKind: 'audiobook' as const,
      status: 'present',
      isLead: false,
    }
    const wrapper = mountDetails(makeBook({ linkedBooks: [linked] }))
    await flushPromises()

    mocks.api.mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/reset-reading-state')) {
        return response({
          readStatus: { status: 'unread', source: 'manual', startedAt: null, finishedAt: null, updatedAt: '2026-07-09T12:00:00.000Z' },
        })
      }
      if (url.includes('/kobo-state')) return response({ eligibleForKoboSync: false, syncCollections: [], readingState: null, snapshots: [] })
      if (url.includes('/koreader/books/')) return response(null)
      if (url.startsWith('/api/v1/reading-progress')) return response({ items: [] })
      if (url.includes('/progress') || url.includes('/collections/membership')) return response([])
      return response({})
    })

    wrapper.findComponent({ name: 'ResetReadingStateDialog' }).vm.$emit('confirm')
    await flushPromises()

    expect(wrapper.emitted('refetch')).toHaveLength(1)
  })

  it('hands held KOReader devices to the reset hold notice and releases them for this book', async () => {
    const heldDevice = { device: 'Kindle', deviceId: 'kindle-1', percentage: 26.67, updatedAt: '2026-10-12T00:00:00.000Z' }
    let held = [heldDevice]
    const baseRoute = mocks.api.getMockImplementation()!
    mocks.api.mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/reset-hold/release')) {
        held = []
        return { ok: true, status: 204, json: async () => ({}) } as Response
      }
      if (url.includes('/koreader/books/')) return response({ bookId: 12, heldByReset: held })
      return baseRoute(input, init)
    })
    const wrapper = mountDetails(makeBook())
    await flushPromises()

    const notice = wrapper.findComponent({ name: 'KoreaderResetHoldNotice' })
    expect(notice.props('held')).toEqual([heldDevice])

    const released = await (notice.props('release') as (deviceId: string) => Promise<boolean>)('kindle-1')
    await flushPromises()

    expect(released).toBe(true)
    expect(mocks.api).toHaveBeenCalledWith(
      '/api/v1/koreader/books/12/reset-hold/release',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ deviceId: 'kindle-1' }) }),
    )
    expect(wrapper.findComponent({ name: 'KoreaderResetHoldNotice' }).exists()).toBe(false)
  })

  it('shows no reset hold notice without the KOReader permission', async () => {
    mocks.hasPermission.mockImplementation((permission) => permission !== 'koreader_sync')
    const baseRoute = mocks.api.getMockImplementation()!
    mocks.api.mockImplementation(async (input, init) => {
      if (String(input).includes('/koreader/books/'))
        return response({ bookId: 12, heldByReset: [{ device: 'Kindle', deviceId: 'k', percentage: 40, updatedAt: '' }] })
      return baseRoute(input, init)
    })
    const wrapper = mountDetails(makeBook())
    await flushPromises()

    expect(wrapper.findComponent({ name: 'KoreaderResetHoldNotice' }).exists()).toBe(false)
  })

  it('hides reset reading state when the user cannot edit metadata', async () => {
    mocks.hasPermission.mockReturnValue(false)
    const wrapper = mountDetails(makeBook())
    await flushPromises()

    expect(wrapper.findAll('button').some((button) => button.text().includes('Reset reading state'))).toBe(false)
  })

  it('keeps personal reading reset available to viewers while hiding library metadata controls', async () => {
    mocks.hasPermission.mockImplementation((permission) => permission === 'library_edit_metadata')
    const wrapper = mountDetails(makeBook({ libraryId: 2 }))
    await flushPromises()

    expect(wrapper.findAll('button').some((button) => button.text().includes('Reset reading state'))).toBe(true)
    expect(wrapper.find('button[aria-label="Edit date added"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="Edit cover"]').exists()).toBe(false)
  })

  it('edits and saves the added date inline', async () => {
    const updated = makeBook({ addedAt: '2020-06-15T00:00:00.000Z', updatedAt: '2026-08-05T12:00:00.000Z' })
    mocks.api.mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/added-at')) return response(updated)
      if (url.includes('/metadata-score/weights')) return response({})
      if (url.includes('/playback-state')) return response(null)
      if (url.includes('/collections/membership')) return response([])
      if (url.includes('/kobo-state')) return response({ eligibleForKoboSync: false, syncCollections: [], readingState: null, snapshots: [] })
      if (url.includes('/koreader/books/')) return response(null)
      if (url.startsWith('/api/v1/reading-progress')) return response({ items: [] })
      if (url.includes('/progress')) return response([])
      return response({})
    })
    const wrapper = mountDetails(makeBook())
    await flushPromises()

    await wrapper.get('button[aria-label="Edit date added"]').trigger('click')
    const input = wrapper.get('input[aria-label="Added"]')
    await input.setValue('2020-06-15')
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Save')!
      .trigger('click')
    await flushPromises()

    expect(mocks.api).toHaveBeenCalledWith('/api/v1/books/12/added-at', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ addedAt: '2020-06-15' }),
    })
    expect(wrapper.emitted('saved')).toEqual([[updated]])
  })

  it('keeps the added calendar date in the configured account timezone', async () => {
    mocks.user.value.settings.timezone = 'Europe/Rome'
    const wrapper = mountDetails(makeBook({ addedAt: '2022-07-12T22:00:00.000Z' }))
    await flushPromises()

    expect(wrapper.text()).toContain('Jul 13, 2022')

    await wrapper.get('button[aria-label="Edit date added"]').trigger('click')

    expect((wrapper.get('input[aria-label="Added"]').element as HTMLInputElement).value).toBe('2022-07-13')
  })

  it('keeps projected reading dates on their canonical day west of UTC', async () => {
    mocks.user.value.settings.timezone = 'America/Sao_Paulo'
    const wrapper = mountDetails(
      makeBook({
        readStatus: {
          status: 'read',
          source: 'auto',
          startedAt: '2026-09-07T00:00:00.000Z',
          finishedAt: '2026-09-07T00:00:00Z',
          updatedAt: '2026-09-07T00:00:00.000Z',
        },
      }),
    )
    await flushPromises()

    expect(wrapper.getComponent(BookReadingActivityCard).props('dates')).toEqual({ startedAt: '2026-09-07', finishedAt: '2026-09-07' })
  })

  it('hides added date editing when the user cannot edit metadata', async () => {
    mocks.hasPermission.mockReturnValue(false)
    const wrapper = mountDetails(makeBook())
    await flushPromises()

    expect(wrapper.find('button[aria-label="Edit date added"]').exists()).toBe(false)
  })

  it('renders the book while sync is loading and discards the response after navigation', async () => {
    vi.useFakeTimers()
    const plainBook = makeBook()
    const overlay = { ...plainBook.files[0]!, mediaOverlay: { available: true, durationSeconds: 3600 } }
    const audiobook = { ...plainBook.files[0]!, id: 102, format: 'm4b', role: 'content', durationSeconds: 3600 }
    const book = makeBook({ files: [overlay, audiobook] })
    const deferredBook = { ...book, readAloudSyncDeferred: true as const }
    const originalApi = mocks.api.getMockImplementation()!
    let resolveSync!: (value: Response) => void
    const pending = new Promise<Response>((resolve) => {
      resolveSync = resolve
    })
    mocks.api.mockImplementation((input, init) => (String(input).endsWith('/read-aloud-sync') ? pending : originalApi(input, init)))

    const wrapper = mountDetails(deferredBook)

    expect(wrapper.get('h1').text()).toBe(book.title)
    expect(wrapper.get('[data-test="read-aloud-sync-trigger"]').text()).toBe('Checking sync…')
    expect(wrapper.find('[data-test="read-aloud-sync-toggle"]').exists()).toBe(false)

    await vi.advanceTimersByTimeAsync(300)
    const syncCall = mocks.api.mock.calls.find(([input]) => String(input).endsWith('/read-aloud-sync'))
    expect(syncCall?.[0]).toBe('/api/v1/books/12/read-aloud-sync')

    const nextBook = makeBook({ ...book, id: 13, title: 'Next book', readAloudSync: { ...book.readAloudSync, mode: 'disabled', state: 'disabled' } })
    await wrapper.setProps({ book: nextBook })
    expect(syncCall?.[1]?.signal?.aborted).toBe(true)

    resolveSync(response({ ...book.readAloudSync, state: 'enabled' }))
    await vi.advanceTimersByTimeAsync(300)
    expect(wrapper.get('h1').text()).toBe('Next book')
    expect(wrapper.get('[data-test="read-aloud-sync-trigger"]').text()).toBe('Sync off')
  })

  it('retries a failed sync check, shows the result, and persists the toggle', async () => {
    vi.useFakeTimers()
    const book = makeBook({
      files: [
        {
          ...makeBook().files[0]!,
          mediaOverlay: { available: true, durationSeconds: 3600 },
        },
        {
          id: 102,
          format: 'm4b',
          role: 'content',
          sizeBytes: 5000,
          absolutePath: '/books/cover-behavior-test.m4b',
          createdAt: '2026-01-01T00:00:00.000Z',
          filename: 'cover-behavior-test.m4b',
          durationSeconds: 3600,
        },
      ],
      readAloudSync: {
        mode: 'auto',
        state: 'enabled',
        unavailableReason: null,
        overlayFileId: 101,
        audioDurationSeconds: 3600,
        overlayDurationSeconds: 3600,
        durationDifferenceSeconds: 0,
        durationDifferenceRatio: 0,
        koreaderDownloadAvailable: true,
      },
    })
    const updated = makeBook({ ...book, readAloudSync: { ...book.readAloudSync, mode: 'disabled', state: 'disabled' } })
    const originalApi = mocks.api.getMockImplementation()!
    const loadSync = vi
      .fn<() => Promise<Response>>()
      .mockRejectedValueOnce(new Error('Connection lost'))
      .mockResolvedValue(response(book.readAloudSync))
    mocks.api.mockImplementation(async (input, init) => {
      if (!String(input).endsWith('/read-aloud-sync')) return originalApi(input, init)
      return init?.method === 'PATCH' ? response(updated) : loadSync()
    })
    const wrapper = mountDetails({ ...book, readAloudSyncDeferred: true })
    await vi.advanceTimersByTimeAsync(300)

    const syncPanel = wrapper.get('[data-test="read-aloud-sync"]')
    expect(syncPanel.get('[role="status"]').text()).toBe('Could not check read-aloud progress sync.')
    await syncPanel.get('button').trigger('click')
    expect(syncPanel.get('[role="status"]').text()).toBe('Checking sync…')
    await vi.advanceTimersByTimeAsync(300)

    const trigger = wrapper.get('[data-test="read-aloud-sync-trigger"]')
    expect(trigger.text()).toBe('Synced')
    expect(trigger.attributes('aria-label')).toBe('Read-aloud progress sync: Synced')
    expect(wrapper.getComponent(ReadAloudSyncMeter).props()).toEqual({ aligned: true, muted: false })
    expect(wrapper.find('[data-test="read-aloud-sync-attention"]').exists()).toBe(false)
    expect(wrapper.get('[data-test="read-aloud-sync"]').text()).toContain('Enabled')
    await wrapper.get('[data-test="read-aloud-sync-toggle"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)

    expect(mocks.api).toHaveBeenCalledWith('/api/v1/books/12/read-aloud-sync', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'disabled' }),
    })
    expect(wrapper.get('[data-test="read-aloud-sync"]').text()).toContain('Disabled')
    expect(wrapper.get('[data-test="read-aloud-sync-trigger"]').text()).toBe('Sync off')
    expect(wrapper.getComponent(ReadAloudSyncMeter).props()).toEqual({ aligned: false, muted: true })
    expect(wrapper.emitted('saved')).toEqual([[updated]])
  })

  it('explains a duration mismatch and exposes a localized save failure', async () => {
    const book = makeBook({
      files: [
        { ...makeBook().files[0]!, mediaOverlay: { available: true, durationSeconds: 3600 } },
        {
          id: 102,
          format: 'mp3',
          role: 'content',
          sizeBytes: 5000,
          absolutePath: '/books/audio.mp3',
          createdAt: '2026-01-01T00:00:00.000Z',
          filename: 'audio.mp3',
          durationSeconds: 4000,
        },
      ],
      readAloudSync: {
        mode: 'auto',
        state: 'unavailable',
        unavailableReason: 'duration_mismatch',
        overlayFileId: 101,
        audioDurationSeconds: 4000,
        overlayDurationSeconds: 3600,
        durationDifferenceSeconds: 400,
        durationDifferenceRatio: 400 / 3600,
        koreaderDownloadAvailable: true,
      },
    })
    const wrapper = mountDetails(book)
    await flushPromises()

    expect(wrapper.get('[data-test="read-aloud-sync-trigger"]').text()).toBe('Sync issue')
    expect(wrapper.find('[data-test="read-aloud-sync-attention"]').exists()).toBe(true)
    expect(wrapper.get('[data-test="read-aloud-sync"]').text()).toContain('audiobook 1h 6m, read-aloud EPUB 1h')
    mocks.api.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) } as Response)
    await wrapper.get('[data-test="read-aloud-sync-toggle"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[role="status"]').text()).toBe('Could not update read-aloud progress sync.')
    expect(wrapper.emitted('saved')).toBeUndefined()
  })

  describe('read-aloud sync with a second EPUB beside the read-along file', () => {
    const readAlongEpub = { ...makeBook().files[0]!, mediaOverlay: { available: true, durationSeconds: 3600 } }
    const originalEpub = {
      id: 103,
      format: 'epub',
      role: 'content',
      sizeBytes: 1200,
      absolutePath: '/books/Title.epub',
      createdAt: '2026-01-01T00:00:00.000Z',
      filename: 'Title.epub',
      durationSeconds: null,
    }
    const unavailable = (unavailableReason: 'no_audio_files' | 'duration_mismatch', audioDurationSeconds: number | null) => ({
      mode: 'auto' as const,
      state: 'unavailable' as const,
      unavailableReason,
      overlayFileId: 101,
      audioDurationSeconds,
      overlayDurationSeconds: 3600,
      durationDifferenceSeconds: audioDurationSeconds === null ? null : audioDurationSeconds - 3600,
      durationDifferenceRatio: audioDurationSeconds === null ? null : (audioDurationSeconds - 3600) / 3600,
      koreaderDownloadAvailable: true,
    })

    it('reports the EPUB copies as in sync when no audiobook is imported', async () => {
      const wrapper = mountDetails(makeBook({ files: [readAlongEpub, originalEpub], readAloudSync: unavailable('no_audio_files', null) }))
      await flushPromises()

      const panel = wrapper.get('[data-test="read-aloud-sync"]').text()
      expect(panel).toContain('EPUB copies only')
      expect(panel).toContain('Web reader, Kobo, and KOReader positions stay in sync across the EPUB copies.')
      expect(panel).not.toContain('Unavailable')
      expect(wrapper.get('[data-test="read-aloud-sync-trigger"]').text()).toBe('Synced')
      expect(wrapper.find('[data-test="read-aloud-sync-attention"]').exists()).toBe(false)
      // A missing audiobook is already what the description asks for, so there is nothing to add.
      expect(wrapper.find('[data-test="read-aloud-sync-audiobook-note"]').exists()).toBe(false)
    })

    it('keeps the reason an existing audiobook is left out beside the EPUB copies status', async () => {
      const audiobook = { ...originalEpub, id: 104, format: 'mp3', absolutePath: '/books/audio.mp3', filename: 'audio.mp3', durationSeconds: 4000 }
      const wrapper = mountDetails(
        makeBook({ files: [readAlongEpub, originalEpub, audiobook], readAloudSync: unavailable('duration_mismatch', 4000) }),
      )
      await flushPromises()

      expect(wrapper.get('[data-test="read-aloud-sync"]').text()).toContain('EPUB copies only')
      expect(wrapper.get('[data-test="read-aloud-sync-trigger"]').text()).toBe('Partly synced')
      expect(wrapper.getComponent(ReadAloudSyncMeter).props()).toEqual({ aligned: false, muted: false })
      expect(wrapper.get('[data-test="read-aloud-sync-audiobook-note"]').text()).toContain('audiobook 1h 6m, read-aloud EPUB 1h')
      expect(wrapper.find('[data-test="read-aloud-sync-attention"]').exists()).toBe(true)
    })

    it('shows no sync control for a lone read-along EPUB, which has nothing to sync with', async () => {
      const wrapper = mountDetails(makeBook({ files: [readAlongEpub], readAloudSync: unavailable('no_audio_files', null) }))
      await flushPromises()

      expect(wrapper.find('[data-test="read-aloud-sync-trigger"]').exists()).toBe(false)
      expect(wrapper.find('[data-test="read-aloud-sync"]').exists()).toBe(false)
    })
  })

  it('shows no sync control for an audiobook without a read-along EPUB', async () => {
    const wrapper = mountDetails(
      makeBook({
        files: [
          {
            id: 102,
            format: 'm4b',
            role: 'primary',
            sizeBytes: 5000,
            absolutePath: '/books/audio.m4b',
            createdAt: '2026-01-01T00:00:00.000Z',
            filename: 'audio.m4b',
            durationSeconds: 3600,
          },
        ],
        readAloudSync: {
          mode: 'auto',
          state: 'unavailable',
          unavailableReason: 'no_media_overlay_epub',
          overlayFileId: null,
          audioDurationSeconds: 3600,
          overlayDurationSeconds: null,
          durationDifferenceSeconds: null,
          durationDifferenceRatio: null,
          koreaderDownloadAvailable: false,
        },
      }),
    )
    await flushPromises()

    expect(wrapper.find('[data-test="read-aloud-sync-trigger"]').exists()).toBe(false)
  })

  describe('read-aloud invitation and cover stack', () => {
    const epub = makeBook().files[0]!
    const m4b = { ...epub, id: 102, format: 'm4b', role: 'content', absolutePath: '/books/audio.m4b', filename: 'audio.m4b', durationSeconds: 3600 }
    const slot = { source: 'extracted' as const, updatedAt: '2026-01-01T00:00:00.000Z', width: null, height: null }
    const createRoute = { name: 'book-detail', params: { bookId: 12 }, query: { tab: 'files', readAloud: 'create' } }

    function answerCapability(capability: Record<string, unknown>) {
      const previous = mocks.api.getMockImplementation()!
      mocks.api.mockImplementation(async (input, init) =>
        String(input).endsWith('/books/12/read-aloud') ? response(capability) : previous(input, init),
      )
    }

    const canCreate = { workerConfigured: true, eligible: true, reason: null, existingReadAlongs: [] }

    it('offers a read-aloud beside the format chips and in the sync row, and sends both to the Files tab', async () => {
      answerCapability(canCreate)
      const wrapper = mountDetails(makeBook({ files: [epub, m4b] }))
      await flushPromises()

      const sync = wrapper.get('[data-test="read-aloud-sync"]')
      expect(sync.text()).toContain('No read-aloud EPUB yet')
      expect(sync.text()).not.toContain('A read-aloud EPUB with media overlays is required.')
      expect(wrapper.find('[data-test="read-aloud-sync-toggle"]').exists()).toBe(false)

      await wrapper.get('[data-test="read-aloud-sync-create"]').trigger('click')
      expect(mocks.push).toHaveBeenLastCalledWith(createRoute)

      wrapper.findComponent(ReadAloudInviteChip).vm.$emit('create')
      expect(mocks.push).toHaveBeenLastCalledWith(createRoute)
    })

    it.each([
      ['the worker is offline', { workerConfigured: true, eligible: false, reason: 'worker_unavailable', existingReadAlongs: [] }],
      ['no worker is configured', { workerConfigured: false, eligible: false, reason: 'worker_not_configured', existingReadAlongs: [] }],
      ['a read-aloud already exists', { ...canCreate, existingReadAlongs: [{ fileId: 9 }] }],
    ])('keeps the unavailable sync control hidden when %s', async (_name, capability) => {
      answerCapability(capability)
      const wrapper = mountDetails(makeBook({ files: [epub, m4b] }))
      await flushPromises()

      expect(wrapper.findComponent(ReadAloudInviteChip).exists()).toBe(false)
      expect(wrapper.find('[data-test="read-aloud-sync-create"]').exists()).toBe(false)
      expect(wrapper.find('[data-test="read-aloud-sync"]').exists()).toBe(false)
    })

    describe('progress sync from saved timings', () => {
      const plainEpub = { ...epub, id: 103, absolutePath: '/books/other.epub', filename: 'other.epub' }
      const saved = (overrides: Partial<BookDetail['readAloudSync']> = {}): BookDetail['readAloudSync'] => ({
        mode: 'auto',
        state: 'enabled',
        unavailableReason: null,
        overlayFileId: null,
        audioDurationSeconds: 3600,
        overlayDurationSeconds: null,
        durationDifferenceSeconds: null,
        durationDifferenceRatio: null,
        koreaderDownloadAvailable: false,
        source: 'alignment',
        ...overrides,
      })
      const mountSynced = async (readAloudSync: BookDetail['readAloudSync'], capability: Record<string, unknown>) => {
        answerCapability(capability)
        const wrapper = mountDetails(makeBook({ files: [epub, plainEpub, m4b], readAloudSync }))
        await flushPromises()
        return wrapper
      }

      it('shows the book as synced, and can be turned off, without a read-aloud EPUB', async () => {
        const wrapper = await mountSynced(saved(), { ...canCreate, alignedAt: '2026-11-20T12:00:00.000Z' })
        expect(wrapper.get('[data-test="read-aloud-sync-trigger"]').text()).toBe('Synced')
        expect(wrapper.find('[data-test="read-aloud-sync-toggle"]').exists()).toBe(true)
        expect(wrapper.findComponent(ReadAloudInviteChip).exists()).toBe(false)
      })

      it('says a source changed and offers to set it up again, never claiming the EPUB copies are in sync', async () => {
        const stale = saved({ state: 'unavailable', unavailableReason: 'source_changed' })
        const wrapper = await mountSynced(stale, { ...canCreate, alignedAt: null })
        const panel = wrapper.get('[data-test="read-aloud-sync"]')
        expect(wrapper.get('[data-test="read-aloud-sync-trigger"]').text()).toBe('Sync issue')
        expect(panel.text()).toContain('The ebook or the audiobook changed after they were matched')
        expect(panel.text()).not.toContain('EPUB copies')

        const again = wrapper.get('[data-test="read-aloud-sync-create"]')
        expect(again.text()).toBe('Set up again')
        await again.trigger('click')
        expect(mocks.push).toHaveBeenLastCalledWith({ ...createRoute, query: { tab: 'files', readAloud: 'sync' } })
        expect(wrapper.findComponent(ReadAloudInviteChip).exists()).toBe(false)
      })

      it('leaves the reason without a button for someone who cannot set it up again', async () => {
        const offline = { ...canCreate, eligible: false, reason: 'worker_unavailable' }
        const wrapper = await mountSynced(saved({ state: 'unavailable', unavailableReason: 'source_changed' }), offline)
        expect(wrapper.find('[data-test="read-aloud-sync-create"]').exists()).toBe(false)
        expect(wrapper.get('[data-test="read-aloud-sync"]').text()).toContain('changed after they were matched')
      })

      it('offers progress sync, not a read-aloud, where the library takes no new file', async () => {
        answerCapability({ ...canCreate, eligible: false, reason: 'library_read_only', syncOnly: { eligible: true, reason: null } })
        const wrapper = mountDetails(makeBook({ files: [epub, m4b] }))
        await flushPromises()
        expect(wrapper.getComponent(ReadAloudInviteChip).props('syncOnly')).toBe(true)
        expect(wrapper.get('[data-test="read-aloud-sync-create"]').text()).toBe('Set up progress sync')
        expect(wrapper.get('[data-test="read-aloud-sync"]').text()).toContain('Nothing links the audiobook and the text yet.')
      })
    })

    it('does not ask, or offer, without the permission', async () => {
      mocks.hasPermission.mockImplementation((name) => name !== 'library_generate_read_aloud')
      answerCapability(canCreate)
      const wrapper = mountDetails(makeBook({ files: [epub, m4b] }))
      await flushPromises()

      expect(mocks.api).not.toHaveBeenCalledWith('/api/v1/books/12/read-aloud', expect.anything())
      expect(wrapper.findComponent(ReadAloudInviteChip).exists()).toBe(false)
      expect(wrapper.find('[data-test="read-aloud-sync-create"]').exists()).toBe(false)
    })

    it('stacks the two covers when both slots hold art, the audiobook in front for a square book', async () => {
      const wrapper = mountDetails(
        makeBook({ files: [epub, m4b], coverMedia: ['ebook', 'audio'], covers: { ebook: slot, audio: slot }, coverAspectRatio: '1/1' }),
      )
      await flushPromises()

      expect(wrapper.findComponent(BookCoverStack).props('face')).toBe('audio')
    })

    it('opens the lightbox on the cover that was in front when it was chosen', async () => {
      const wrapper = mountDetails(makeBook({ files: [epub, m4b], coverMedia: ['ebook', 'audio'], covers: { ebook: slot, audio: slot } }))
      await flushPromises()

      wrapper.findComponent(BookCoverStack).vm.$emit('open', 'ebook')
      await flushPromises()

      const lightbox = wrapper.findComponent(BookCoverLightbox)
      expect(lightbox.props('open')).toBe(true)
      expect(lightbox.props('medium')).toBe('ebook')
    })

    it.each([
      ['only the book', { ebook: slot, audio: null }],
      ['only the audiobook', { ebook: null, audio: slot }],
    ])('keeps the single cover with %s', async (_name, covers) => {
      const wrapper = mountDetails(makeBook({ files: [epub, m4b], covers }))
      await flushPromises()

      expect(wrapper.findComponent(BookCoverStack).exists()).toBe(false)
    })
  })
})
