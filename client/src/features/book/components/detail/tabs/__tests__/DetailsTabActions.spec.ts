import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { defineComponent, h, nextTick, ref } from 'vue'
import type { BookDetail, LinkedBookSummary } from '@bookorbit/types'
import { i18n } from '@/i18n'

const mocks = vi.hoisted(() => ({
  push: vi.fn<(to: unknown) => void>(),
  back: vi.fn<() => void>(),
  hasPermission: vi.fn<(permission: string) => boolean>(),
  api: vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(),
  onDeleted: null as ((id: number) => void) | null,
  libraries: null as unknown as { value: { id: number; accessLevel: string }[] },
}))

vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-router')>()
  return { ...actual, useRouter: () => ({ push: mocks.push, back: mocks.back }) }
})

vi.mock('@/lib/api', () => ({ api: mocks.api, setOnAuthFailure: vi.fn<(callback: () => void) => void>() }))
vi.mock('@/features/auth/composables/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: mocks.hasPermission, isSuperuser: ref(false), isDemoRestrictedAccount: ref(false) }),
}))
vi.mock('@/features/library/composables/useLibraries', async () => {
  const { ref: vueRef } = await import('vue')
  mocks.libraries = vueRef([{ id: 3, accessLevel: 'editor' }])
  return { useLibraries: () => ({ libraries: mocks.libraries }) }
})

vi.mock('@/features/book/composables/useDeleteBook', () => ({
  useDeleteBook: (onDeleted: (id: number) => void) => {
    mocks.onDeleted = onDeleted
    return {
      pendingId: { value: null },
      deleting: { value: false },
      promptDelete: vi.fn<(id: number) => void>(),
      cancelDelete: vi.fn<() => void>(),
      confirmDelete: vi.fn<() => void>(),
    }
  },
}))

const DetailsTab = (await import('../DetailsTab.vue')).default

function makeBook(overrides: Partial<BookDetail> = {}): BookDetail {
  return {
    id: 12,
    libraryId: 3,
    libraryName: 'Novels',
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
  return { ok: true, status: 200, json: async () => data } as unknown as Response
}

function mountTab(overrides: Partial<BookDetail> = {}) {
  return shallowMount(DetailsTab, {
    props: { book: makeBook(overrides) },
    global: {
      stubs: {
        Popover: { template: '<div><slot /><slot name="content" /></div>' },
        PopoverTrigger: { template: '<div><slot /></div>' },
        PopoverContent: { template: '<div><slot /></div>' },
        Tooltip: { template: '<div><slot /></div>' },
        TooltipTrigger: { template: '<div><slot /></div>' },
        TooltipContent: { template: '<div><slot /></div>' },
        PersonalRatingStars: false,
      },
    },
  })
}

beforeEach(() => {
  mocks.push.mockReset()
  mocks.back.mockReset()
  mocks.api.mockReset().mockResolvedValue(response({}))
  mocks.hasPermission.mockReset().mockReturnValue(true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  mocks.onDeleted = null
  mocks.libraries.value = [{ id: 3, accessLevel: 'editor' }]
})

describe('deleting from the detail page', () => {
  it('navigates to the dashboard instead of going back', () => {
    mountTab()

    mocks.onDeleted?.(12)

    // router.back() left the user on a detail page for a deleted book whenever
    // there was no previous entry, such as a deep link or a reload.
    expect(mocks.push).toHaveBeenCalledWith({ name: 'dashboard' })
    expect(mocks.back).not.toHaveBeenCalled()
  })
})

describe('personal ratings on the detail page', () => {
  function ratingButton(star: number) {
    return `button[aria-label="${i18n.global.t('book.table.rating.rate', { star })}"]`
  }

  it('saves a rating from a viewer account without metadata edit access', async () => {
    mocks.hasPermission.mockReturnValue(false)
    mocks.libraries.value = [{ id: 3, accessLevel: 'viewer' }]
    const updated = makeBook({ rating: 4, ratingExact: 3.5 })
    mocks.api.mockImplementation(async (url) => response(url === '/api/v1/books/12/personal-rating' ? updated : {}))
    const wrapper = mountTab()

    await wrapper.get(ratingButton(3.5)).trigger('click')
    await flushPromises()

    expect(mocks.api).toHaveBeenCalledWith('/api/v1/books/12/personal-rating', expect.objectContaining({ method: 'PATCH', body: '{"rating":3.5}' }))
    expect(wrapper.emitted('saved')).toEqual([[updated]])
  })

  it('displays a locked rating without offering rating buttons', () => {
    const wrapper = mountTab({ rating: 4, lockedFields: ['rating'] })

    expect(wrapper.find(ratingButton(4)).exists()).toBe(false)
  })
})

describe('moving from the detail page', () => {
  it('offers the destination sheet for the book being viewed', () => {
    const wrapper = mountTab()

    const sheet = wrapper.findComponent({ name: 'MoveToLibrarySheet' })
    expect(sheet.exists()).toBe(true)
    expect(sheet.props('selectionPayload')).toEqual({ bookIds: [12] })
    expect(sheet.props('selectedCount')).toBe(1)
    // Its own library is disabled in the picker.
    expect(sheet.props('currentLibraryId')).toBe(3)
  })

  it('starts closed and reports a completed move upward', async () => {
    const wrapper = mountTab()
    const sheet = wrapper.findComponent({ name: 'MoveToLibrarySheet' })

    expect(sheet.props('open')).toBe(false)

    await sheet.vm.$emit('moved')

    expect(wrapper.emitted('moved')).toHaveLength(1)
  })
})

function linkedBook(overrides: Partial<LinkedBookSummary> = {}): LinkedBookSummary {
  return {
    bookId: 40,
    libraryId: 5,
    libraryName: 'Audiobooks',
    title: 'Cover Behavior Test',
    formats: ['m4b'],
    mediaKind: 'audiobook',
    status: 'present',
    isLead: true,
    ...overrides,
  }
}

describe('first published year in Details', () => {
  it('shows a first published year earlier than this edition’s year (E20, E21)', () => {
    const shown = mountTab({ originalPublishedYear: 1990, publishedYear: 2012 })
    expect(shown.get('[data-testid="details-first-published"]').text()).toContain('1990')
    expect(
      mountTab({ originalPublishedYear: 1990, publishedYear: null, publishedDate: null }).find('[data-testid="details-first-published"]').exists(),
    ).toBe(true)
  })

  it('hides a missing, equal or later first published year', () => {
    for (const originalPublishedYear of [null, 2012, 2015]) {
      expect(mountTab({ originalPublishedYear, publishedYear: 2012 }).find('[data-testid="details-first-published"]').exists()).toBe(false)
    }
  })
})

describe('linking from the detail page', () => {
  const linked = { linkGroupId: 4, linkedBooks: [linkedBook()] }

  beforeEach(() => {
    mocks.libraries.value = [
      { id: 3, accessLevel: 'editor' },
      { id: 5, accessLevel: 'editor' },
    ]
  })

  function menuItems(wrapper: ReturnType<typeof mountTab>) {
    return {
      link: wrapper.find('[data-testid="detail-link-book"]'),
      unlink: wrapper.find('[data-testid="detail-unlink-book"]'),
      makeMain: wrapper.find('[data-testid="detail-make-main-book"]'),
    }
  }

  it('offers no link items without the metadata permission editions need', () => {
    mocks.hasPermission.mockImplementation((permission) => permission !== 'library_edit_metadata')
    const items = menuItems(mountTab(linked))
    expect(items.link.exists()).toBe(false)
    expect(items.unlink.exists()).toBe(false)
    expect(items.makeMain.exists()).toBe(false)
  })

  it('offers linking with the metadata permission alone', () => {
    mocks.hasPermission.mockImplementation((permission) => permission !== 'library_merge_books')
    expect(menuItems(mountTab(linked)).link.exists()).toBe(true)
  })

  it('offers no link items to a viewer of the library', () => {
    mocks.libraries.value = [{ id: 3, accessLevel: 'viewer' }]
    const items = menuItems(mountTab(linked))
    expect(items.link.exists()).toBe(false)
    expect(items.unlink.exists()).toBe(false)
  })

  it('offers only removing this edition when another edition is in a library the user cannot edit', () => {
    mocks.libraries.value = [
      { id: 3, accessLevel: 'editor' },
      { id: 5, accessLevel: 'viewer' },
    ]
    const items = menuItems(mountTab(linked))
    expect(items.link.exists()).toBe(false)
    expect(items.makeMain.exists()).toBe(false)
    expect(items.unlink.exists()).toBe(true)
  })

  it('offers only linking for a book that is not linked yet', () => {
    const wrapper = mountTab()
    const items = menuItems(wrapper)
    expect(items.link.exists()).toBe(true)
    expect(items.unlink.exists()).toBe(false)
    expect(items.makeMain.exists()).toBe(false)
    expect(wrapper.findComponent({ name: 'EditionStrip' }).exists()).toBe(false)
  })

  it('offers unlinking and making this the main book when another book leads', () => {
    const wrapper = mountTab(linked)
    const items = menuItems(wrapper)
    expect(items.link.exists()).toBe(true)
    expect(items.unlink.exists()).toBe(true)
    expect(items.makeMain.exists()).toBe(true)
    const strips = wrapper.findAllComponents({ name: 'EditionStrip' })
    expect(strips).toHaveLength(2)
    const editions = strips[0]!.props('editions') as Array<{ summary: { bookId: number }; current: boolean }>
    expect(editions.map((entry) => [entry.summary.bookId, entry.current])).toEqual([
      [linked.linkedBooks[0]!.bookId, false],
      [12, true],
    ])
  })

  it('leaves out Make this the main book when no other visible book leads', () => {
    const items = menuItems(mountTab({ linkGroupId: 4, linkedBooks: [linkedBook({ isLead: false })] }))
    expect(items.unlink.exists()).toBe(true)
    expect(items.makeMain.exists()).toBe(false)
  })

  it('uses the server flag for the main book when it sends one', () => {
    const notLead = menuItems(mountTab({ linkGroupId: 4, linkIsLead: false, linkedBooks: [linkedBook({ isLead: false })] }))
    expect(notLead.makeMain.exists()).toBe(true)
    const lead = menuItems(mountTab({ linkGroupId: 4, linkIsLead: true, linkedBooks: [linkedBook({ isLead: false })] }))
    expect(lead.makeMain.exists()).toBe(false)
  })

  it('unlinks the open book and reports the change', async () => {
    const wrapper = mountTab(linked)
    mocks.api.mockResolvedValue({ ok: true, status: 204, json: async () => null } as unknown as Response)

    await menuItems(wrapper).unlink.trigger('click')
    await vi.waitFor(() => expect(wrapper.emitted('links-changed')).toHaveLength(1))

    expect(mocks.api).toHaveBeenCalledWith('/api/v1/books/12/link', expect.objectContaining({ method: 'DELETE' }))
  })

  it('makes the open book the main book of its group', async () => {
    const wrapper = mountTab(linked)
    mocks.api.mockResolvedValue(response({ groupId: 4, leadBookId: 12, books: [] }))

    await menuItems(wrapper).makeMain.trigger('click')
    await vi.waitFor(() => expect(wrapper.emitted('links-changed')).toHaveLength(1))

    const [url, init] = mocks.api.mock.calls.at(-1)!
    expect(url).toBe('/api/v1/books/links/4')
    expect(init).toEqual(expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ leadBookId: 12 }) }))
  })

  it('gives the Editions tab every edition and what this viewer may do to each', () => {
    const shelf = mountTab(linked).findComponent({ name: 'DiscoverRow' })
    expect((shelf.props('editions') as Array<{ summary: { bookId: number } }>).map((entry) => entry.summary.bookId)).toEqual([40, 12])
    expect(shelf.props()).toMatchObject({ canAddEdition: true, canMakeMainEdition: true, removableEditionIds: [40, 12] })
  })

  it('lets the Editions tab remove only editions in libraries this viewer can edit', () => {
    mocks.libraries.value = [
      { id: 3, accessLevel: 'editor' },
      { id: 5, accessLevel: 'viewer' },
    ]
    const shelf = mountTab(linked).findComponent({ name: 'DiscoverRow' })
    expect(shelf.props()).toMatchObject({ canAddEdition: false, canMakeMainEdition: false, removableEditionIds: [12] })
  })

  it('makes another edition the main one from its row', async () => {
    const wrapper = mountTab(linked)
    mocks.api.mockResolvedValue(response({ groupId: 4, leadBookId: 40, books: [] }))

    wrapper.findComponent({ name: 'DiscoverRow' }).vm.$emit('make-main-edition', 40)
    await vi.waitFor(() => expect(wrapper.emitted('links-changed')).toHaveLength(1))

    const [url, init] = mocks.api.mock.calls.at(-1)!
    expect(url).toBe('/api/v1/books/links/4')
    expect(init).toEqual(expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ leadBookId: 40 }) }))
  })

  it('removes another edition from its row', async () => {
    const wrapper = mountTab(linked)
    mocks.api.mockResolvedValue({ ok: true, status: 204, json: async () => null } as unknown as Response)

    wrapper.findComponent({ name: 'DiscoverRow' }).vm.$emit('remove-edition', 40)
    await vi.waitFor(() => expect(wrapper.emitted('links-changed')).toHaveLength(1))

    expect(mocks.api).toHaveBeenCalledWith('/api/v1/books/40/link', expect.objectContaining({ method: 'DELETE' }))
  })

  it('opens Add edition from the Editions tab', async () => {
    const wrapper = mountTab(linked)
    wrapper.findComponent({ name: 'DiscoverRow' }).vm.$emit('add-edition')
    await nextTick()
    expect(wrapper.findComponent({ name: 'LinkBooksSheet' }).exists()).toBe(true)
  })

  it('opens the Editions tab from the strip', async () => {
    const showEditions = vi.fn<() => Promise<void>>()
    const wrapper = shallowMount(DetailsTab, {
      props: { book: makeBook(linked) },
      global: {
        stubs: {
          DiscoverRow: defineComponent({
            name: 'DiscoverRow',
            setup(_, { expose }) {
              expose({ showEditions })
              return () => h('div')
            },
          }),
        },
      },
    })
    wrapper.findComponent({ name: 'EditionStrip' }).vm.$emit('show-all')
    expect(showEditions).toHaveBeenCalledTimes(1)
  })

  it('opens the link sheet with the open book and its linked books kept out of the search', async () => {
    const wrapper = mountTab(linked)
    expect(wrapper.findComponent({ name: 'LinkBooksSheet' }).exists()).toBe(false)

    await menuItems(wrapper).link.trigger('click')
    await nextTick()

    // The sheet loads on demand, so its stub carries what it was given as attributes.
    const sheet = wrapper.findComponent({ name: 'LinkBooksSheet' })
    expect(sheet.exists()).toBe(true)
    const attrs = sheet.vm.$attrs as Record<string, unknown>
    expect(attrs['book-ids'] ?? attrs.bookIds).toEqual([12])
    expect(attrs['exclude-ids'] ?? attrs.excludeIds).toEqual([40])
    expect(attrs.picker).not.toBe(false)
    expect(attrs.open).toBe(true)
  })

  it('hands a blocked merge to Link with the same books listed, not searched for again', async () => {
    const wrapper = mountTab()
    await wrapper.get('[data-testid="detail-merge-book"]').trigger('click')
    await nextTick()

    const seeds = [
      { id: 40, title: 'Dune', libraryId: 4, formats: ['m4b'] },
      { id: 12, title: 'Dune', libraryId: 3, formats: ['epub'] },
    ]
    wrapper.findComponent({ name: 'MergeBooksSheet' }).vm.$emit('link-instead', [40, 12], seeds)
    await nextTick()

    const attrs = wrapper.findComponent({ name: 'LinkBooksSheet' }).vm.$attrs as Record<string, unknown>
    expect(attrs['book-ids'] ?? attrs.bookIds).toEqual([40, 12])
    expect(attrs['seed-books'] ?? attrs.seedBooks).toEqual(seeds)
    expect(attrs.picker).toBe(false)
    expect(attrs.open).toBe(true)
    await vi.dynamicImportSettled()
  })

  it('tells the delete dialog that linked books stay', () => {
    expect(mountTab(linked).findComponent({ name: 'DeleteBookDialog' }).props('linked')).toBe(true)
    expect(mountTab().findComponent({ name: 'DeleteBookDialog' }).props('linked')).toBe(false)
  })
})
