import { config, mount, RouterLinkStub } from '@vue/test-utils'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import type { MockInstance } from 'vitest'
import BookListRow from '../BookListRow.vue'
import type { BookCard, BookIssue } from '@bookorbit/types'
import { useDisplaySettings } from '@/composables/useDisplaySettings'

config.global.stubs = { ...config.global.stubs, RouterLink: RouterLinkStub }

const routerPushMock = vi.hoisted(() => vi.fn<(...args: unknown[]) => unknown>())
const routerResolveMock = vi.hoisted(() => vi.fn<(...args: unknown[]) => { href: string }>(() => ({ href: '/resolved' })))

vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-router')>()
  return { ...actual, useRouter: () => ({ push: routerPushMock, resolve: routerResolveMock }) }
})
vi.mock('@/features/book/composables/useCoverVersions', () => ({
  useCoverVersions: () => ({ coverUrl: (bookId: number) => `/cover-${bookId}.jpg`, bumpVersion: vi.fn<(...args: unknown[]) => void>() }),
}))
vi.mock('@/features/book/lib/book-cover', () => ({
  bookCoverStyle: () => ({ background: 'oklch(0.22 0.07 200)', color: 'oklch(0.92 0.03 200)' }),
  bookCoverPalette: () => ({
    gradient: 'linear-gradient(150deg, oklch(0.22 0.07 200) 0%, oklch(0.28 0.05 220) 100%)',
    from: 'oklch(0.22 0.07 200)',
    to: 'oklch(0.28 0.05 220)',
    color: 'oklch(0.99 0.025 200)',
    accent: 'oklch(0.82 0.16 200)',
    textMuted: 'oklch(0.92 0.08 200)',
  }),
}))

const globalStubs = {
  stubs: {
    DropdownMenu: { template: '<div><slot /></div>' },
    DropdownMenuContent: { template: '<div><slot /></div>' },
    DropdownMenuItem: { template: '<div><slot /></div>' },
    DropdownMenuTrigger: { template: '<div><slot /></div>' },
    DropdownMenuSeparator: { template: '<div />' },
    DropdownMenuSub: { template: '<div><slot /></div>' },
    DropdownMenuSubTrigger: { template: '<div><slot /></div>' },
    DropdownMenuSubContent: { template: '<div><slot /></div>' },
    Tooltip: { template: '<div><slot /></div>' },
    TooltipTrigger: { template: '<div><slot /></div>' },
    TooltipContent: { template: '<div><slot /></div>' },
  },
}

const { bookSpineOverlay } = useDisplaySettings()

beforeEach(() => {
  routerPushMock.mockClear()
})

afterEach(() => {
  bookSpineOverlay.value = 'off'
})

const missingBook: BookCard = {
  id: 1,
  status: 'missing',
  coverAspectRatio: '2/3',
  title: 'Gone Book',
  authors: ['Test Author'],
  seriesName: null,
  seriesIndex: null,
  files: [],
  publishedDate: null,
  publishedYear: null,
  language: null,
  genres: [],
  tags: [],
  rating: null,
  readingProgress: null,
  readStatus: null,
  addedAt: '2026-01-01T00:00:00.000Z',
  updatedAt: null,
  coverVersion: 'legacy:2026-01-01T00:00:00.000Z',
  metadataScore: null,
  hasCover: false,
  hasMetadataLocks: false,
  lockedFields: [],
  subtitle: null,
  publisher: null,
  pageCount: null,
  isbn13: null,
  narrators: [],
  customMetadata: [],
}

const presentBook: BookCard = {
  id: 2,
  status: 'present',
  coverAspectRatio: '2/3',
  title: 'Available Book',
  authors: ['Test Author'],
  seriesName: null,
  seriesIndex: null,
  files: [{ id: 10, format: 'epub', role: 'primary', sizeBytes: null }],
  publishedDate: null,
  publishedYear: 2024,
  language: 'en',
  genres: ['Fiction'],
  tags: [],
  rating: null,
  readingProgress: null,
  readStatus: null,
  addedAt: '2026-01-01T00:00:00.000Z',
  updatedAt: null,
  coverVersion: 'legacy:2026-01-01T00:00:00.000Z',
  metadataScore: null,
  hasCover: false,
  hasMetadataLocks: false,
  lockedFields: [],
  subtitle: null,
  publisher: null,
  pageCount: null,
  isbn13: null,
  narrators: [],
  customMetadata: [],
}

const collapsedSeriesBook: BookCard = {
  ...presentBook,
  id: 20,
  title: 'Representative Volume',
  authors: ['Series Author'],
  seriesId: 99,
  seriesName: 'The Trilogy',
  seriesIndex: '1',
  readingProgress: 33,
  collapsedSeries: {
    bookCount: 4,
    readCount: 1,
    coverBookIds: [20, 21, 22, 23],
    coverUpdatedAtByBookId: {
      20: '2026-01-01T00:00:00.000Z',
      21: '2026-01-02T00:00:00.000Z',
      22: '2026-01-03T00:00:00.000Z',
      23: '2026-01-04T00:00:00.000Z',
    },
    seriesLatestAddedAt: '2026-01-04T00:00:00.000Z',
    firstVolumeBookId: 20,
    latestVolumeBookId: 23,
    firstUnreadBookId: 21,
  },
}

describe('BookListRow - missing state', () => {
  it('applies grayscale and opacity-60 to the root row', () => {
    const wrapper = mount(BookListRow, { props: { book: missingBook }, global: globalStubs })
    const root = wrapper.find('.flex.items-center')
    expect(root.classes()).toContain('grayscale')
    expect(root.classes()).toContain('opacity-60')
  })

  it('renders the amber missing badge', () => {
    const wrapper = mount(BookListRow, { props: { book: missingBook }, global: globalStubs })
    const badge = wrapper.find('[class*="bg-amber-500"]')
    expect(badge.exists()).toBe(true)
    expect(badge.text().toLowerCase()).toContain('missing')
  })

  it('does not apply hover:bg-muted on the row when missing', () => {
    const wrapper = mount(BookListRow, { props: { book: missingBook }, global: globalStubs })
    const root = wrapper.find('.flex.items-center')
    expect(root.classes().join(' ')).not.toContain('hover:bg-muted')
  })

  it('opens book details on row click for missing books', async () => {
    const wrapper = mount(BookListRow, { props: { book: missingBook }, global: globalStubs })

    await wrapper.find('.flex.items-center').trigger('click')

    expect(routerPushMock).toHaveBeenCalledWith({ name: 'book-detail', params: { bookId: 1 } })
  })
})

describe('BookListRow - present state', () => {
  it('opens book details on row click', async () => {
    const wrapper = mount(BookListRow, { props: { book: presentBook }, global: globalStubs })

    await wrapper.find('.flex.items-center').trigger('click')

    expect(routerPushMock).toHaveBeenCalledWith({ name: 'book-detail', params: { bookId: 2 } })
    expect(wrapper.emitted('action')).toBeUndefined()
  })

  it('selects instead of navigating in selection mode', async () => {
    const wrapper = mount(BookListRow, { props: { book: presentBook, selectionMode: true }, global: globalStubs })

    await wrapper.find('.flex.items-center').trigger('click')

    expect(wrapper.emitted('select')).toHaveLength(1)
    expect(routerPushMock).not.toHaveBeenCalled()
  })

  it('opens the reader from the format button', async () => {
    const wrapper = mount(BookListRow, { props: { book: presentBook }, global: globalStubs })

    const formatButton = wrapper.findAll('button').find((button) => button.text() === 'EPUB')
    expect(formatButton).toBeDefined()
    await formatButton!.trigger('click')

    expect(routerPushMock).toHaveBeenCalledWith(expect.objectContaining({ name: 'reader', params: { bookId: 2, fileId: 10 } }))
    expect(routerPushMock).not.toHaveBeenCalledWith({ name: 'book-detail', params: { bookId: 2 } })
  })

  it('does not apply grayscale to the root row', () => {
    const wrapper = mount(BookListRow, { props: { book: presentBook }, global: globalStubs })
    const root = wrapper.find('.flex.items-center')
    expect(root.classes()).not.toContain('grayscale')
  })

  it('does not render the missing badge', () => {
    const wrapper = mount(BookListRow, { props: { book: presentBook }, global: globalStubs })
    expect(wrapper.find('[class*="bg-amber-500"]').exists()).toBe(false)
  })

  it('marks the EPUB format button for media-overlay read-along files', () => {
    const wrapper = mount(BookListRow, {
      props: {
        book: {
          ...presentBook,
          files: [{ id: 10, format: 'epub', role: 'primary', sizeBytes: null, mediaOverlay: { available: true, durationSeconds: 42 } }],
        },
      },
      global: globalStubs,
    })

    expect(wrapper.text()).toContain('EPUB')
    expect(wrapper.text()).not.toContain('NARR')
    expect(wrapper.text()).toContain('Open read-aloud EPUB')
    expect(wrapper.find('.lucide-headphones').exists()).toBe(true)
  })

  it('applies hover:bg-muted/50 when present with a readable file', () => {
    const wrapper = mount(BookListRow, { props: { book: presentBook }, global: globalStubs })
    const root = wrapper.find('.flex.items-center')
    expect(root.classes().join(' ')).toContain('hover:bg-muted')
  })

  it('syncs the displayed star rating when the book prop changes externally', async () => {
    const wrapper = mount(BookListRow, { props: { book: presentBook }, global: globalStubs })

    expect(wrapper.findAll('.fill-lime-400')).toHaveLength(0)

    await wrapper.setProps({
      book: {
        ...presentBook,
        rating: 4,
      },
    })

    expect(wrapper.findAll('.fill-lime-400')).toHaveLength(4)
  })

  it('forces spine overlay off for audiobook rows even when global spine mode is enabled', () => {
    bookSpineOverlay.value = 'strong'
    const wrapper = mount(BookListRow, {
      props: {
        book: {
          ...presentBook,
          files: [{ id: 22, format: 'm4b', role: 'primary', sizeBytes: null }],
        },
      },
      global: globalStubs,
    })

    const cover = wrapper.find('.book-cover-surface')
    expect(cover.attributes('data-cover-spine')).toBe('off')
  })
})

describe('BookListRow collapsed series', () => {
  it('renders the series summary instead of the representative book title', () => {
    const wrapper = mount(BookListRow, { props: { book: collapsedSeriesBook }, global: globalStubs })
    const row = wrapper.get('[data-testid="collapsed-series-list-row"]')

    expect(row.text()).toContain('The Trilogy')
    expect(row.text()).toContain('4 books')
    expect(row.text()).toContain('1 read')
    expect(row.text()).toContain('Series Author')
    expect(row.text()).not.toContain('Representative Volume')
  })

  it('caps collapsed series cover thumbnails to a bounded set', () => {
    const wrapper = mount(BookListRow, { props: { book: collapsedSeriesBook }, global: globalStubs })
    const covers = wrapper.findAll('[data-testid="collapsed-series-cover"]')

    expect(covers).toHaveLength(3)
    expect(wrapper.findAll('img').map((img) => img.attributes('src'))).toEqual(['/cover-20.jpg', '/cover-21.jpg', '/cover-22.jpg'])
  })

  it('opens the series detail route on row click', async () => {
    const wrapper = mount(BookListRow, { props: { book: collapsedSeriesBook }, global: globalStubs })

    await wrapper.get('[data-testid="collapsed-series-list-row"]').trigger('click')

    expect(routerPushMock).toHaveBeenCalledWith({ name: 'series-detail', params: { seriesId: 99 } })
    expect(routerPushMock).not.toHaveBeenCalledWith({ name: 'book-detail', params: { bookId: 20 } })
    expect(wrapper.emitted('action')).toBeUndefined()
  })

  it('does not select a representative book or navigate in selection mode', async () => {
    const wrapper = mount(BookListRow, {
      props: { book: collapsedSeriesBook, selectionMode: true },
      global: globalStubs,
    })

    await wrapper.get('[data-testid="collapsed-series-list-row"]').trigger('click')

    expect(wrapper.emitted('select')).toBeUndefined()
    expect(routerPushMock).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="book-selection-checkbox"]').exists()).toBe(false)
  })

  it('renders a fallback cover when collapsed cover ids are unavailable', () => {
    const wrapper = mount(BookListRow, {
      props: {
        book: {
          ...collapsedSeriesBook,
          collapsedSeries: {
            ...collapsedSeriesBook.collapsedSeries!,
            coverBookIds: [],
          },
        },
      },
      global: globalStubs,
    })

    expect(wrapper.find('[data-testid="collapsed-series-cover-fallback"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="collapsed-series-cover"]')).toHaveLength(0)
  })

  it('uses the normal list cover width and no empty progress bar for a one-book series', () => {
    const wrapper = mount(BookListRow, {
      props: {
        book: {
          ...collapsedSeriesBook,
          collapsedSeries: {
            ...collapsedSeriesBook.collapsedSeries!,
            bookCount: 1,
            readCount: 0,
            coverBookIds: [20],
          },
        },
      },
      global: globalStubs,
    })
    const cover = wrapper.get('[data-testid="collapsed-series-cover"]')

    expect(cover.classes()).toContain('w-16')
    expect(cover.classes()).not.toContain('w-12')
    expect(wrapper.get('[data-testid="collapsed-series-list-row"]').text()).toContain('1 book')
    expect(wrapper.find('[data-testid="collapsed-series-progress"]').exists()).toBe(false)
  })
})

describe('BookListRow for magazines', () => {
  const december: BookIssue = {
    date: '1930-12-01',
    precision: 'month',
    endDate: null,
    number: '57',
    numberEnd: null,
    volume: null,
    label: null,
    special: false,
  }
  const membership = { seriesId: 99, seriesName: 'Amazing Stories', seriesIndex: '57', kind: 'periodical' as const }
  const issueBook: BookCard = {
    ...presentBook,
    title: 'Amazing Stories 1930-12 No 57',
    authors: [],
    seriesId: 99,
    seriesName: 'Amazing Stories',
    seriesIndex: '57',
    seriesMemberships: [membership as NonNullable<BookCard['seriesMemberships']>[number]],
    publishedDate: '1930-12-01',
    publishedYear: 1930,
    issue: december,
  }
  const collapsedMagazine: BookCard = {
    ...issueBook,
    collapsedSeries: {
      bookCount: 61,
      readCount: 37,
      coverBookIds: [152, 151, 150],
      seriesLatestAddedAt: null,
      kind: 'periodical',
      firstYear: 1926,
      lastYear: 1930,
    },
  }
  const mountRow = (book: BookCard) => mount(BookListRow, { props: { book }, global: globalStubs })

  it('counts issues and years for a collapsed magazine', () => {
    const wrapper = mountRow(collapsedMagazine)

    expect(wrapper.text()).toContain('Magazine')
    expect(wrapper.text()).toContain('61 issues · 1926-1930')
    expect(wrapper.text()).toContain('37 read')
    expect(wrapper.text()).not.toMatch(/\bbooks\b|Series/)
  })

  it('opens the magazine page', async () => {
    const wrapper = mountRow(collapsedMagazine)

    await wrapper.get('[data-testid="collapsed-series-list-row"]').trigger('click')

    expect(routerPushMock).toHaveBeenCalledWith(expect.objectContaining({ name: 'magazine-detail', params: { seriesId: 99 } }))
  })

  it('names an issue by its date instead of its place in the series', () => {
    const wrapper = mountRow(issueBook)

    expect(wrapper.get('[data-testid="issue-line"]').text()).toBe('Amazing Stories · December 1930')
    expect(wrapper.text()).not.toContain('#57')
  })

  it('does not name a day the issue does not have', () => {
    expect(mountRow(issueBook).text()).not.toMatch(/Dec 1, 1930/)
  })

  it('falls back to the number, then to the magazine alone', () => {
    const undated = { ...december, date: null, precision: null }

    expect(
      mountRow({ ...issueBook, issue: undated })
        .get('[data-testid="issue-line"]')
        .text(),
    ).toBe('Amazing Stories · No. 57')

    const nameless = mountRow({ ...issueBook, issue: { ...undated, number: null } })
    expect(nameless.find('[data-testid="issue-line"]').exists()).toBe(false)
    expect(nameless.text()).toContain('Amazing Stories')
    expect(nameless.text()).not.toContain('#57')
  })

  it('keeps the place in the series for books', () => {
    const wrapper = mountRow({ ...issueBook, issue: undefined, seriesMemberships: [{ ...membership, kind: 'books' } as never] })

    expect(wrapper.text()).toContain('#57')
    expect(wrapper.find('[data-testid="issue-line"]').exists()).toBe(false)
  })
})

describe('BookListRow - opening in a new tab', () => {
  let openSpy: MockInstance<typeof window.open>

  beforeEach(() => {
    routerResolveMock.mockClear()
    openSpy = vi.spyOn(window, 'open').mockReturnValue(null)
  })

  afterEach(() => {
    openSpy.mockRestore()
  })

  it('opens the book details in a new tab on Ctrl+click', async () => {
    const wrapper = mount(BookListRow, { props: { book: presentBook }, global: globalStubs })

    await wrapper.find('.flex.items-center').trigger('click', { ctrlKey: true })

    expect(routerResolveMock).toHaveBeenCalledWith({ name: 'book-detail', params: { bookId: 2 } })
    expect(openSpy).toHaveBeenCalledWith('/resolved', '_blank', 'noopener,noreferrer')
    expect(wrapper.emitted('action')).toBeUndefined()
    expect(routerPushMock).not.toHaveBeenCalled()
  })

  it('opens the book details in a new tab on a middle click', async () => {
    const wrapper = mount(BookListRow, { props: { book: presentBook }, global: globalStubs })

    await wrapper.find('.flex.items-center').trigger('auxclick', { button: 1 })

    expect(openSpy).toHaveBeenCalledTimes(1)
  })

  it('does not open a tab when the middle click lands on a control inside the row', async () => {
    const wrapper = mount(BookListRow, { props: { book: presentBook }, global: globalStubs })

    await wrapper.get('button').trigger('auxclick', { button: 1 })

    expect(openSpy).not.toHaveBeenCalled()
  })

  it('keeps Ctrl+click as selection while selecting', async () => {
    const wrapper = mount(BookListRow, { props: { book: presentBook, selectionMode: true }, global: globalStubs })

    await wrapper.find('.flex.items-center').trigger('click', { ctrlKey: true })

    expect(wrapper.emitted('select')).toHaveLength(1)
    expect(openSpy).not.toHaveBeenCalled()
  })

  it('opens the series page in a new tab for a collapsed series row', async () => {
    const wrapper = mount(BookListRow, { props: { book: collapsedSeriesBook }, global: globalStubs })

    await wrapper.get('[data-testid="collapsed-series-list-row"]').trigger('click', { metaKey: true })

    expect(routerResolveMock).toHaveBeenCalledWith({ name: 'series-detail', params: { seriesId: 99 } })
    expect(openSpy).toHaveBeenCalledTimes(1)
  })

  it('renders the title as a link to the book page that opens the details on a plain click', async () => {
    const wrapper = mount(BookListRow, { props: { book: presentBook }, global: globalStubs })
    const title = wrapper.findAll('a').find((link) => link.text() === 'Available Book')

    expect(wrapper.findComponent(RouterLinkStub).props('to')).toEqual({ name: 'book-detail', params: { bookId: 2 } })
    await title!.trigger('click')
    expect(routerPushMock).toHaveBeenCalledWith({ name: 'book-detail', params: { bookId: 2 } })
    expect(wrapper.emitted('action')).toBeUndefined()
  })

  it('renders the title as plain text while selecting', () => {
    const wrapper = mount(BookListRow, { props: { book: presentBook, selectionMode: true }, global: globalStubs })

    expect(wrapper.find('a').exists()).toBe(false)
  })
})
