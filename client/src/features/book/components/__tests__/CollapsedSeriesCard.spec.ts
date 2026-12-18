import { config, mount, RouterLinkStub } from '@vue/test-utils'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { BookCard, BookIssue } from '@bookorbit/types'
import CollapsedSeriesCard from '../CollapsedSeriesCard.vue'
import { useDisplaySettings } from '@/composables/useDisplaySettings'

config.global.stubs = { ...config.global.stubs, RouterLink: RouterLinkStub }

const mockRouterPush = vi.fn<(...args: unknown[]) => unknown>()
const mockRouterResolve = vi.fn<(...args: unknown[]) => { href: string }>(() => ({ href: '/resolved' }))
const { mockFetchAuthors } = vi.hoisted(() => ({
  mockFetchAuthors: vi.fn<(...args: unknown[]) => unknown>(),
}))

vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-router')>()
  return {
    ...actual,
    useRouter: () => ({ push: mockRouterPush, resolve: mockRouterResolve }),
    useRoute: () => ({ fullPath: '/test-path' }),
  }
})

vi.mock('../BookCoverPlaceholder.vue', () => ({
  default: { template: '<div class="book-cover-placeholder" />' },
}))

vi.mock('@/features/author/api/author', () => ({
  fetchAuthors: mockFetchAuthors,
}))

function makeBook(overrides?: Partial<BookCard>): BookCard {
  const defaultCollapsed: NonNullable<BookCard['collapsedSeries']> = {
    bookCount: 5,
    readCount: 2,
    coverBookIds: [1, 2, 3, 4],
    seriesLatestAddedAt: '2024-06-01T00:00:00.000Z',
  }
  const collapsedSeries: NonNullable<BookCard['collapsedSeries']> =
    overrides?.collapsedSeries === undefined
      ? defaultCollapsed
      : {
          ...defaultCollapsed,
          ...overrides.collapsedSeries,
        }
  const coverUpdatedAtByBookId =
    collapsedSeries.coverUpdatedAtByBookId ??
    Object.fromEntries(
      [...collapsedSeries.coverBookIds, collapsedSeries.firstVolumeBookId, collapsedSeries.latestVolumeBookId, collapsedSeries.firstUnreadBookId]
        .filter((bookId): bookId is number => bookId != null)
        .map((bookId) => [bookId, '2024-01-01T00:00:00.000Z']),
    )

  return {
    id: 1,
    status: 'present',
    coverAspectRatio: '2/3',
    title: 'Book One',
    authors: ['Author A'],
    seriesId: 42,
    seriesName: 'The Arc',
    seriesIndex: '1',
    files: [],
    publishedDate: null,
    publishedYear: null,
    language: null,
    genres: [],
    tags: [],
    rating: null,
    readingProgress: null,
    readStatus: null,
    addedAt: '2024-01-01T00:00:00.000Z',
    updatedAt: null,
    coverVersion: 'legacy:2024-01-01T00:00:00.000Z',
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
    ...overrides,
    collapsedSeries: {
      ...collapsedSeries,
      coverUpdatedAtByBookId,
    },
  }
}

const expectedCoverUrl = (bookId: number, version = '2024-01-01T00:00:00.000Z') =>
  `/api/v1/books/${bookId}/thumbnail?t=${new Date(version).getTime()}`

const { bookSpineOverlay, bookCoverDisplayMode, seriesCardCoverMode, gridCardPrimaryLabel, gridCardSecondaryLabel, cardInfoMode, cardOverlays } =
  useDisplaySettings()

describe('CollapsedSeriesCard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    seriesCardCoverMode.value = 'mosaic'
    mockFetchAuthors.mockResolvedValue({ items: [] })
  })

  afterEach(() => {
    bookSpineOverlay.value = 'off'
    bookCoverDisplayMode.value = 'blurred-fit'
    seriesCardCoverMode.value = 'stack'
    gridCardPrimaryLabel.value = 'hidden'
    gridCardSecondaryLabel.value = 'hidden'
    cardInfoMode.value = 'hover-overlay'
    cardOverlays.value = ['progress-bar', 'format', 'rating', 'read-status', 'series-position']
  })

  it('renders four cover tiles when all books are represented by covers', () => {
    const wrapper = mount(CollapsedSeriesCard, {
      props: {
        book: makeBook({
          collapsedSeries: { bookCount: 6, readCount: 0, coverBookIds: [1, 2, 3, 4, 5, 6], seriesLatestAddedAt: null },
        }),
      },
    })

    expect(wrapper.findAll('[data-testid="series-cover-tile"]')).toHaveLength(4)
    expect(wrapper.findAll('[data-testid="series-cover-fallback"]')).toHaveLength(0)
  })

  it('renders img elements for each visible cover ID', () => {
    const wrapper = mount(CollapsedSeriesCard, {
      props: { book: makeBook({ collapsedSeries: { bookCount: 4, readCount: 0, coverBookIds: [10, 20, 30, 40], seriesLatestAddedAt: null } }) },
    })

    const imgs = wrapper.findAll('img')
    expect(imgs).toHaveLength(4)
    expect(imgs[0]!.attributes('src')).toBe(expectedCoverUrl(10))
    expect(imgs[1]!.attributes('src')).toBe(expectedCoverUrl(20))
  })

  it.each(['stack', 'mosaic', 'first-volume'] as const)('requests the preferred media for every %s cover', (mode) => {
    seriesCardCoverMode.value = mode
    const wrapper = mount(CollapsedSeriesCard, {
      props: {
        mediaKind: 'audiobook',
        book: makeBook({
          collapsedSeries: { bookCount: 2, readCount: 0, coverBookIds: [10, 20], seriesLatestAddedAt: null, firstVolumeBookId: 20 },
        }),
      },
    })

    const sources = wrapper.findAll('img').map((img) => img.attributes('src'))
    expect(sources).toEqual((mode === 'first-volume' ? [20] : [10, 20]).map((id) => `${expectedCoverUrl(id)}&preferredMediaKind=audiobook`))
  })

  it('uses the child cover timestamp instead of the collapsed representative timestamp', () => {
    const wrapper = mount(CollapsedSeriesCard, {
      props: {
        book: makeBook({
          updatedAt: '2026-01-01T00:00:00.000Z',
          collapsedSeries: {
            bookCount: 2,
            readCount: 0,
            coverBookIds: [10],
            coverUpdatedAtByBookId: { 10: '2024-02-01T00:00:00.000Z' },
            seriesLatestAddedAt: null,
          },
        }),
      },
    })

    const img = wrapper.find('img')
    expect(img.attributes('src')).toBe(expectedCoverUrl(10, '2024-02-01T00:00:00.000Z'))
  })

  it('does not pad missing slots when fewer than four covers exist', () => {
    const wrapper = mount(CollapsedSeriesCard, {
      props: {
        book: makeBook({
          collapsedSeries: { bookCount: 1, readCount: 0, coverBookIds: [5], seriesLatestAddedAt: null },
        }),
      },
    })

    expect(wrapper.findAll('[data-testid="series-cover-tile"]')).toHaveLength(1)
    expect(wrapper.findAll('[data-testid="series-cover-fallback"]')).toHaveLength(0)
    expect(wrapper.findAll('.book-cover-placeholder')).toHaveLength(1)
  })

  it('shows a single fallback tile when coverBookIds is empty', () => {
    const wrapper = mount(CollapsedSeriesCard, {
      props: {
        book: makeBook({
          collapsedSeries: { bookCount: 3, readCount: 0, coverBookIds: [], seriesLatestAddedAt: null },
        }),
      },
    })

    expect(wrapper.findAll('[data-testid="series-cover-tile"]')).toHaveLength(0)
    expect(wrapper.findAll('[data-testid="series-cover-fallback"]')).toHaveLength(1)
    expect(wrapper.findAll('.book-cover-placeholder')).toHaveLength(1)
  })

  it('shows count badge with bookCount', () => {
    const wrapper = mount(CollapsedSeriesCard, { props: { book: makeBook() } })

    const badge = wrapper.find('[data-testid="series-count-badge"]')
    expect(badge.exists()).toBe(true)
    expect(badge.text()).toBe('5')
  })

  it('shows the series name only once after removing the footer title', () => {
    const wrapper = mount(CollapsedSeriesCard, { props: { book: makeBook() } })

    const seriesNameInstances = wrapper
      .findAll('p')
      .map((node) => node.text())
      .filter((text) => text === 'The Arc')

    expect(seriesNameInstances).toHaveLength(1)
  })

  it('shows author name', () => {
    const wrapper = mount(CollapsedSeriesCard, { props: { book: makeBook() } })

    expect(wrapper.text()).toContain('Author A')
  })

  it('navigates to series detail by id on click', async () => {
    const wrapper = mount(CollapsedSeriesCard, { props: { book: makeBook() } })

    await wrapper.trigger('click')

    expect(mockRouterPush).toHaveBeenCalledWith({
      name: 'series-detail',
      params: { seriesId: 42 },
      query: { from: '/test-path' },
    })
  })

  it('opens the series page in a new tab on Ctrl+click without leaving the page', async () => {
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null)
    const wrapper = mount(CollapsedSeriesCard, { props: { book: makeBook() } })

    await wrapper.trigger('click', { ctrlKey: true })

    expect(mockRouterResolve).toHaveBeenCalledWith({ name: 'series-detail', params: { seriesId: 42 }, query: { from: '/test-path' } })
    expect(openSpy).toHaveBeenCalledWith('/resolved', '_blank', 'noopener,noreferrer')
    expect(mockRouterPush).not.toHaveBeenCalled()
    openSpy.mockRestore()
  })

  it('opens the series page in a new tab on a middle click', async () => {
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null)
    const wrapper = mount(CollapsedSeriesCard, { props: { book: makeBook() } })

    await wrapper.trigger('auxclick', { button: 1 })

    expect(openSpy).toHaveBeenCalledTimes(1)
    openSpy.mockRestore()
  })

  it('does not navigate while selection mode is replacing collapsed rows', async () => {
    gridCardPrimaryLabel.value = 'series-title'
    gridCardSecondaryLabel.value = 'author'
    cardInfoMode.value = 'below-cover'
    const wrapper = mount(CollapsedSeriesCard, {
      props: { book: makeBook(), selectionMode: true, showLabel: true },
    })

    await wrapper.trigger('click')
    await wrapper.find('[data-testid="series-hover-action"]').trigger('click')
    await wrapper.find('[data-testid="grid-card-label-primary"]').trigger('click')
    await wrapper.find('[data-testid="grid-card-label-secondary"]').trigger('click')

    expect(wrapper.attributes('inert')).toBeDefined()
    expect(mockRouterPush).not.toHaveBeenCalled()
    expect(mockFetchAuthors).not.toHaveBeenCalled()
  })

  it('uses series id even when series name has special characters', async () => {
    const wrapper = mount(CollapsedSeriesCard, {
      props: { book: makeBook({ seriesId: 43, seriesName: 'The Wheel & Time' }) },
    })

    await wrapper.trigger('click')

    expect(mockRouterPush).toHaveBeenCalledWith({
      name: 'series-detail',
      params: { seriesId: 43 },
      query: { from: '/test-path' },
    })
  })

  it('shows placeholder instead of img after @error fires', async () => {
    const wrapper = mount(CollapsedSeriesCard, {
      props: {
        book: makeBook({
          collapsedSeries: { bookCount: 2, readCount: 0, coverBookIds: [10, 20], seriesLatestAddedAt: null },
        }),
      },
    })

    const firstImg = wrapper.find('img')
    expect(firstImg.exists()).toBe(true)

    await firstImg.trigger('error')
    await wrapper.vm.$nextTick()

    expect(wrapper.findAll('.book-cover-placeholder')).toHaveLength(2)
  })

  it('uses at most 4 cover tiles even if more are provided', () => {
    const wrapper = mount(CollapsedSeriesCard, {
      props: {
        book: makeBook({
          collapsedSeries: { bookCount: 6, readCount: 0, coverBookIds: [1, 2, 3, 4, 5, 6], seriesLatestAddedAt: null },
        }),
      },
    })

    expect(wrapper.findAll('[data-testid="series-cover-tile"]')).toHaveLength(4)
    expect(wrapper.findAll('[data-testid="series-cover-fallback"]')).toHaveLength(0)
  })

  it('forces spine overlay off for audiobook series cards', () => {
    bookSpineOverlay.value = 'strong'
    const wrapper = mount(CollapsedSeriesCard, {
      props: {
        book: makeBook({
          files: [{ id: 5, format: 'm4b', role: 'primary', sizeBytes: null }],
        }),
      },
    })

    const cover = wrapper.find('.book-cover-surface')
    expect(cover.attributes('data-cover-spine')).toBe('off')
  })

  describe('stack cover mode', () => {
    beforeEach(() => {
      seriesCardCoverMode.value = 'stack'
    })

    it('renders stacked cover artwork for visible cover IDs', () => {
      const wrapper = mount(CollapsedSeriesCard, {
        props: {
          book: makeBook({
            collapsedSeries: { bookCount: 8, readCount: 0, coverBookIds: [1, 2, 3, 4, 5, 6, 7, 8], seriesLatestAddedAt: null },
          }),
        },
      })

      expect(wrapper.find('[data-testid="series-cover-stack"]').exists()).toBe(true)
      expect(wrapper.findAll('[data-testid="series-stack-cover"]')).toHaveLength(3)
      expect(wrapper.findAll('[data-testid="series-cover-tile"]')).toHaveLength(0)
      expect(wrapper.find('[data-testid="series-single-cover"]').exists()).toBe(false)
    })

    it('places the first cover front-bottom-right and later covers behind to the top-left', () => {
      const wrapper = mount(CollapsedSeriesCard, {
        props: {
          book: makeBook({
            collapsedSeries: { bookCount: 4, readCount: 0, coverBookIds: [1, 2, 3], seriesLatestAddedAt: null },
          }),
        },
      })

      const covers = wrapper.findAll('[data-testid="series-stack-cover"]')
      expect(covers[0]!.attributes('style')).toContain('right: 0%;')
      expect(covers[0]!.attributes('style')).toContain('bottom: 0%;')
      expect(covers[0]!.attributes('style')).toContain('width: 84%;')
      expect(covers[0]!.attributes('style')).toContain('z-index: 100;')
      expect(covers[1]!.attributes('style')).toContain('right: 8%;')
      expect(covers[1]!.attributes('style')).toContain('bottom: 8%;')
      expect(covers[1]!.attributes('style')).toContain('width: 84%;')
      expect(covers[1]!.attributes('style')).toContain('z-index: 99;')
      expect(covers[2]!.attributes('style')).toContain('right: 16%;')
      expect(covers[2]!.attributes('style')).toContain('bottom: 16%;')
      expect(covers[2]!.attributes('style')).toContain('width: 84%;')
      expect(covers[2]!.attributes('style')).toContain('z-index: 98;')
    })

    it('removes failed covers from the visible stack', async () => {
      const wrapper = mount(CollapsedSeriesCard, {
        props: {
          book: makeBook({
            collapsedSeries: { bookCount: 2, readCount: 0, coverBookIds: [10, 20], seriesLatestAddedAt: null },
          }),
        },
      })

      const firstImg = wrapper.find('[data-testid="series-stack-cover"] img')
      expect(firstImg.exists()).toBe(true)

      await firstImg.trigger('error')
      await wrapper.vm.$nextTick()

      expect(wrapper.findAll('[data-testid="series-stack-cover"]')).toHaveLength(1)
      expect(wrapper.find('[data-testid="series-stack-cover"] img').attributes('src')).toBe(expectedCoverUrl(20))
    })

    it('retries failed covers when the preferred medium changes', async () => {
      const wrapper = mount(CollapsedSeriesCard, {
        props: {
          mediaKind: 'audiobook',
          book: makeBook({ collapsedSeries: { bookCount: 2, readCount: 0, coverBookIds: [10, 20], seriesLatestAddedAt: null } }),
        },
      })

      await wrapper.get('[data-testid="series-stack-cover"] img').trigger('error')
      expect(wrapper.findAll('[data-testid="series-stack-cover"]').length).toBe(1)

      await wrapper.setProps({ mediaKind: null })
      expect(wrapper.findAll('[data-testid="series-stack-cover"]').length).toBe(2)
      expect(wrapper.get('[data-testid="series-stack-cover"] img').attributes('src')).toBe(expectedCoverUrl(10))
    })

    it('shows a stack fallback when coverBookIds is empty', () => {
      const wrapper = mount(CollapsedSeriesCard, {
        props: {
          book: makeBook({
            collapsedSeries: { bookCount: 3, readCount: 0, coverBookIds: [], seriesLatestAddedAt: null },
          }),
        },
      })

      expect(wrapper.findAll('[data-testid="series-stack-cover"]')).toHaveLength(0)
      expect(wrapper.find('[data-testid="series-cover-stack-fallback"]').exists()).toBe(true)
      expect(wrapper.findAll('.book-cover-placeholder')).toHaveLength(1)
    })

    it('keeps the count badge without legacy stack overlays', () => {
      const wrapper = mount(CollapsedSeriesCard, { props: { book: makeBook() } })

      expect(wrapper.find('[data-testid="series-count-badge"]').text()).toBe('5')
      expect(wrapper.find('[data-testid="series-type-badge"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="series-hover-action"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="series-progress-bar"]').exists()).toBe(false)
    })

    it('fits stacked covers to the tile shape the grid passes', async () => {
      bookCoverDisplayMode.value = 'natural-bottom'
      const wrapper = mount(CollapsedSeriesCard, {
        props: {
          coverAspectRatio: '1/1',
          book: makeBook({ coverAspectRatio: '1/1', collapsedSeries: { bookCount: 1, readCount: 0, coverBookIds: [73], seriesLatestAddedAt: null } }),
        },
      })
      const image = wrapper.find('[data-testid="series-stack-cover"] .book-cover-artwork-frame img')
      Object.defineProperty(image.element, 'naturalWidth', { configurable: true, value: 400 })
      Object.defineProperty(image.element, 'naturalHeight', { configurable: true, value: 400 })

      await image.trigger('load')

      expect(wrapper.find('[data-testid="series-stack-cover"] .book-cover-artwork-frame').attributes('style')).toContain('inset: 0')
    })
  })

  describe('single cover mode (non-mosaic)', () => {
    function mountSquareSeriesInPortraitGrid(firstVolumeBookId: number) {
      seriesCardCoverMode.value = 'first-volume'
      return mount(CollapsedSeriesCard, {
        props: {
          coverAspectRatio: '2/3',
          book: makeBook({
            coverAspectRatio: '1/1',
            collapsedSeries: { bookCount: 2, readCount: 0, coverBookIds: [firstVolumeBookId], seriesLatestAddedAt: null, firstVolumeBookId },
          }),
        },
      })
    }

    async function loadSquareCover(wrapper: ReturnType<typeof mountSquareSeriesInPortraitGrid>) {
      const image = wrapper.find('[data-testid="series-single-cover"] .book-cover-artwork-frame img')
      Object.defineProperty(image.element, 'naturalWidth', { configurable: true, value: 400 })
      Object.defineProperty(image.element, 'naturalHeight', { configurable: true, value: 400 })
      await image.trigger('load')
    }

    it('keeps the grid tile shape and fits square art inside it instead of cropping', async () => {
      bookCoverDisplayMode.value = 'blurred-fit'
      const wrapper = mountSquareSeriesInPortraitGrid(71)

      await loadSquareCover(wrapper)

      expect(wrapper.find('.book-cover-surface').attributes('style')).toContain('aspect-ratio: 2 / 3')
      expect(wrapper.find('[data-testid="series-single-cover"] .book-cover-artwork-frame img').classes()).toContain('object-contain')
    })

    it('keeps the badges on a natural-bottom cover that is shorter than the tile', async () => {
      bookCoverDisplayMode.value = 'natural-bottom'
      const wrapper = mountSquareSeriesInPortraitGrid(72)

      await loadSquareCover(wrapper)

      const overlayFrame = wrapper.find('[data-testid="series-overlay-frame"]')
      expect(overlayFrame.attributes('style')).toContain('bottom: 0')
      expect(overlayFrame.attributes('style')).toMatch(/height: 66\.6/)
      expect(overlayFrame.find('[data-testid="series-count-badge"]').exists()).toBe(true)
    })

    it('renders single cover for first-volume mode', () => {
      seriesCardCoverMode.value = 'first-volume'
      const wrapper = mount(CollapsedSeriesCard, {
        props: {
          book: makeBook({
            collapsedSeries: {
              bookCount: 5,
              readCount: 0,
              coverBookIds: [1, 2, 3, 4],
              seriesLatestAddedAt: null,
              firstVolumeBookId: 10,
              latestVolumeBookId: 40,
              firstUnreadBookId: 20,
            },
          }),
        },
      })

      expect(wrapper.find('[data-testid="series-single-cover"]').exists()).toBe(true)
      expect(wrapper.findAll('[data-testid="series-cover-tile"]')).toHaveLength(0)
      const img = wrapper.find('[data-testid="series-single-cover"] img')
      expect(img.exists()).toBe(true)
      expect(img.attributes('src')).toBe(expectedCoverUrl(10))
    })

    it('renders single cover for latest-volume mode', () => {
      seriesCardCoverMode.value = 'latest-volume'
      const wrapper = mount(CollapsedSeriesCard, {
        props: {
          book: makeBook({
            collapsedSeries: {
              bookCount: 5,
              readCount: 0,
              coverBookIds: [1, 2, 3, 4],
              seriesLatestAddedAt: null,
              firstVolumeBookId: 10,
              latestVolumeBookId: 40,
              firstUnreadBookId: 20,
            },
          }),
        },
      })

      const img = wrapper.find('[data-testid="series-single-cover"] img')
      expect(img.attributes('src')).toBe(expectedCoverUrl(40))
    })

    it('renders single cover for first-unread mode', () => {
      seriesCardCoverMode.value = 'first-unread'
      const wrapper = mount(CollapsedSeriesCard, {
        props: {
          book: makeBook({
            collapsedSeries: {
              bookCount: 5,
              readCount: 2,
              coverBookIds: [1, 2, 3, 4],
              seriesLatestAddedAt: null,
              firstVolumeBookId: 10,
              latestVolumeBookId: 40,
              firstUnreadBookId: 20,
            },
          }),
        },
      })

      const img = wrapper.find('[data-testid="series-single-cover"] img')
      expect(img.attributes('src')).toBe(expectedCoverUrl(20))
    })

    it('falls back to first coverBookId when volume ID is missing', () => {
      seriesCardCoverMode.value = 'first-volume'
      const wrapper = mount(CollapsedSeriesCard, {
        props: {
          book: makeBook({
            collapsedSeries: {
              bookCount: 3,
              readCount: 0,
              coverBookIds: [77, 88],
              seriesLatestAddedAt: null,
            },
          }),
        },
      })

      const img = wrapper.find('[data-testid="series-single-cover"] img')
      expect(img.attributes('src')).toBe(expectedCoverUrl(77))
    })

    it('first-unread falls back to firstVolumeBookId when firstUnreadBookId is missing', () => {
      seriesCardCoverMode.value = 'first-unread'
      const wrapper = mount(CollapsedSeriesCard, {
        props: {
          book: makeBook({
            collapsedSeries: {
              bookCount: 3,
              readCount: 3,
              coverBookIds: [1, 2, 3],
              seriesLatestAddedAt: null,
              firstVolumeBookId: 10,
            },
          }),
        },
      })

      const img = wrapper.find('[data-testid="series-single-cover"] img')
      expect(img.attributes('src')).toBe(expectedCoverUrl(10))
    })

    it('first-unread falls back to first coverBookId when both unread and first volume are missing', () => {
      seriesCardCoverMode.value = 'first-unread'
      const wrapper = mount(CollapsedSeriesCard, {
        props: {
          book: makeBook({
            collapsedSeries: {
              bookCount: 3,
              readCount: 3,
              coverBookIds: [77, 88],
              seriesLatestAddedAt: null,
            },
          }),
        },
      })

      const img = wrapper.find('[data-testid="series-single-cover"] img')
      expect(img.attributes('src')).toBe(expectedCoverUrl(77))
    })

    it('shows count badge in single cover mode', () => {
      seriesCardCoverMode.value = 'first-volume'
      const wrapper = mount(CollapsedSeriesCard, {
        props: {
          book: makeBook({
            collapsedSeries: {
              bookCount: 7,
              readCount: 0,
              coverBookIds: [1, 2],
              seriesLatestAddedAt: null,
              firstVolumeBookId: 1,
            },
          }),
        },
      })

      const badge = wrapper.find('[data-testid="series-count-badge"]')
      expect(badge.exists()).toBe(true)
      expect(badge.text()).toBe('7')
    })

    it('shows hover overlay with series name and author in single cover mode', () => {
      seriesCardCoverMode.value = 'latest-volume'
      const wrapper = mount(CollapsedSeriesCard, {
        props: {
          book: makeBook({
            seriesName: 'Dune Saga',
            authors: ['Frank Herbert'],
            collapsedSeries: {
              bookCount: 3,
              readCount: 0,
              coverBookIds: [1, 2, 3],
              seriesLatestAddedAt: null,
              latestVolumeBookId: 3,
            },
          }),
        },
      })

      expect(wrapper.text()).toContain('Dune Saga')
      expect(wrapper.text()).toContain('Frank Herbert')
    })

    it('shows placeholder after single cover image error', async () => {
      seriesCardCoverMode.value = 'first-volume'
      const wrapper = mount(CollapsedSeriesCard, {
        props: {
          book: makeBook({
            collapsedSeries: {
              bookCount: 2,
              readCount: 0,
              coverBookIds: [10, 20],
              seriesLatestAddedAt: null,
              firstVolumeBookId: 10,
            },
          }),
        },
      })

      const img = wrapper.find('[data-testid="series-single-cover"] img')
      expect(img.exists()).toBe(true)

      await img.trigger('error')
      await wrapper.vm.$nextTick()

      expect(wrapper.find('[data-testid="series-single-cover"] img').exists()).toBe(false)
      expect(wrapper.find('[data-testid="series-single-cover"] .book-cover-placeholder').exists()).toBe(true)
    })

    it('renders mosaic when mode is mosaic', () => {
      seriesCardCoverMode.value = 'mosaic'
      const wrapper = mount(CollapsedSeriesCard, {
        props: {
          book: makeBook({
            collapsedSeries: {
              bookCount: 4,
              readCount: 0,
              coverBookIds: [1, 2, 3, 4],
              seriesLatestAddedAt: null,
              firstVolumeBookId: 1,
              latestVolumeBookId: 4,
            },
          }),
        },
      })

      expect(wrapper.find('[data-testid="series-single-cover"]').exists()).toBe(false)
      expect(wrapper.findAll('[data-testid="series-cover-tile"]')).toHaveLength(4)
    })
  })

  describe('series type badge', () => {
    beforeEach(() => {
      seriesCardCoverMode.value = 'mosaic'
    })

    it('renders series type badge on cover', () => {
      const wrapper = mount(CollapsedSeriesCard, { props: { book: makeBook() } })

      expect(wrapper.find('[data-testid="series-type-badge"]').exists()).toBe(true)
    })
  })

  describe('hover action button', () => {
    beforeEach(() => {
      seriesCardCoverMode.value = 'mosaic'
    })

    it('renders Library action button in hover overlay', () => {
      const wrapper = mount(CollapsedSeriesCard, { props: { book: makeBook() } })

      expect(wrapper.find('[data-testid="series-hover-action"]').exists()).toBe(true)
    })

    it('hover overlay has pointer-events-none to prevent invisible clicks', () => {
      const wrapper = mount(CollapsedSeriesCard, { props: { book: makeBook() } })

      const overlay = wrapper.find('[data-testid="series-hover-action"]').element.closest('.pointer-events-none')
      expect(overlay).not.toBeNull()
    })

    it('clicking Library button navigates to series-detail', async () => {
      const wrapper = mount(CollapsedSeriesCard, { props: { book: makeBook() } })

      await wrapper.find('[data-testid="series-hover-action"]').trigger('click')

      expect(mockRouterPush).toHaveBeenCalledWith({
        name: 'series-detail',
        params: { seriesId: 42 },
        query: { from: '/test-path' },
      })
    })

    it('clicking Library button stops propagation so card handleClick does not also fire', async () => {
      const wrapper = mount(CollapsedSeriesCard, { props: { book: makeBook() } })

      await wrapper.find('[data-testid="series-hover-action"]').trigger('click')

      expect(mockRouterPush).toHaveBeenCalledTimes(1)
    })

    it('does not navigate when series id is missing', async () => {
      const wrapper = mount(CollapsedSeriesCard, { props: { book: makeBook({ seriesId: null }) } })

      await wrapper.find('[data-testid="series-hover-action"]').trigger('click')

      expect(mockRouterPush).not.toHaveBeenCalled()
    })
  })

  describe('read progress bar', () => {
    beforeEach(() => {
      seriesCardCoverMode.value = 'mosaic'
    })

    it('renders progress bar when progress-bar overlay is enabled', () => {
      cardOverlays.value = ['progress-bar']
      const wrapper = mount(CollapsedSeriesCard, { props: { book: makeBook() } })

      expect(wrapper.find('[data-testid="series-progress-bar"]').exists()).toBe(true)
    })

    it('does not render progress bar when progress-bar overlay is disabled', () => {
      cardOverlays.value = ['format', 'rating']
      const wrapper = mount(CollapsedSeriesCard, { props: { book: makeBook() } })

      expect(wrapper.find('[data-testid="series-progress-bar"]').exists()).toBe(false)
    })

    it('fill width is 0% when readCount is 0', () => {
      cardOverlays.value = ['progress-bar']
      const wrapper = mount(CollapsedSeriesCard, {
        props: { book: makeBook({ collapsedSeries: { bookCount: 5, readCount: 0, coverBookIds: [], seriesLatestAddedAt: null } }) },
      })

      const fill = wrapper.find('[data-testid="series-progress-fill"]')
      expect(fill.attributes('style')).toBe('width: 0%;')
    })

    it('fill width is 100% when all books are read', () => {
      cardOverlays.value = ['progress-bar']
      const wrapper = mount(CollapsedSeriesCard, {
        props: { book: makeBook({ collapsedSeries: { bookCount: 5, readCount: 5, coverBookIds: [], seriesLatestAddedAt: null } }) },
      })

      const fill = wrapper.find('[data-testid="series-progress-fill"]')
      expect(fill.attributes('style')).toBe('width: 100%;')
    })

    it('fill width is 40% when readCount is 2 out of 5', () => {
      cardOverlays.value = ['progress-bar']
      const wrapper = mount(CollapsedSeriesCard, {
        props: { book: makeBook({ collapsedSeries: { bookCount: 5, readCount: 2, coverBookIds: [], seriesLatestAddedAt: null } }) },
      })

      const fill = wrapper.find('[data-testid="series-progress-fill"]')
      expect(fill.attributes('style')).toBe('width: 40%;')
    })

    it('handles bookCount of 0 without crash and shows 0% width', () => {
      cardOverlays.value = ['progress-bar']
      const wrapper = mount(CollapsedSeriesCard, {
        props: { book: makeBook({ collapsedSeries: { bookCount: 0, readCount: 0, coverBookIds: [], seriesLatestAddedAt: null } }) },
      })

      const fill = wrapper.find('[data-testid="series-progress-fill"]')
      expect(fill.attributes('style')).toBe('width: 0%;')
    })

    it('clamps to 100% even if readCount exceeds bookCount', () => {
      cardOverlays.value = ['progress-bar']
      const wrapper = mount(CollapsedSeriesCard, {
        props: { book: makeBook({ collapsedSeries: { bookCount: 3, readCount: 10, coverBookIds: [], seriesLatestAddedAt: null } }) },
      })

      const fill = wrapper.find('[data-testid="series-progress-fill"]')
      expect(fill.attributes('style')).toBe('width: 100%;')
    })
  })

  describe('below-cover label buttons', () => {
    function mountWithBelowCoverLabel(overrides?: Partial<BookCard>) {
      cardInfoMode.value = 'below-cover'
      return mount(CollapsedSeriesCard, { props: { book: makeBook(overrides), showLabel: true } })
    }

    it('renders a series label as a link and an author label as a button in below-cover mode', () => {
      gridCardPrimaryLabel.value = 'series-title'
      gridCardSecondaryLabel.value = 'author'
      const wrapper = mountWithBelowCoverLabel()

      expect(wrapper.find('[data-testid="grid-card-label-primary"]').element.tagName).toBe('A')
      expect(wrapper.find('[data-testid="grid-card-label-secondary"]').element.tagName).toBe('BUTTON')
    })

    it('does not render label area when showLabel is false', () => {
      gridCardPrimaryLabel.value = 'series-title'
      cardInfoMode.value = 'below-cover'
      const wrapper = mount(CollapsedSeriesCard, { props: { book: makeBook(), showLabel: false } })

      expect(wrapper.find('[data-testid="grid-card-label-primary"]').exists()).toBe(false)
    })

    it('clicking series name label navigates to series-detail', async () => {
      gridCardPrimaryLabel.value = 'series-title'
      const wrapper = mountWithBelowCoverLabel()

      await wrapper.find('[data-testid="grid-card-label-primary"]').trigger('click')

      expect(mockRouterPush).toHaveBeenCalledWith({
        name: 'series-detail',
        params: { seriesId: 42 },
        query: { from: '/test-path' },
      })
    })

    it('clicking series name label stops propagation so card does not also navigate', async () => {
      gridCardPrimaryLabel.value = 'series-title'
      const wrapper = mountWithBelowCoverLabel()

      await wrapper.find('[data-testid="grid-card-label-primary"]').trigger('click')

      expect(mockRouterPush).toHaveBeenCalledTimes(1)
    })

    it('clicking author label calls fetchAuthors to resolve author', async () => {
      gridCardSecondaryLabel.value = 'author'
      const wrapper = mountWithBelowCoverLabel()

      await wrapper.find('[data-testid="grid-card-label-secondary"]').trigger('click')
      await wrapper.vm.$nextTick()

      expect(mockFetchAuthors).toHaveBeenCalledWith({
        q: 'Author A',
        page: 0,
        size: 5,
        sort: 'name',
        order: 'asc',
      })
    })

    it('clicking author label navigates to author-detail when author is found by API', async () => {
      gridCardSecondaryLabel.value = 'author'
      mockFetchAuthors.mockResolvedValue({ items: [{ id: 42, name: 'Author A' }] })
      const wrapper = mountWithBelowCoverLabel()

      await wrapper.find('[data-testid="grid-card-label-secondary"]').trigger('click')
      await wrapper.vm.$nextTick()
      await wrapper.vm.$nextTick()

      expect(mockRouterPush).toHaveBeenCalledWith({
        name: 'author-detail',
        params: { id: 42 },
        query: { from: '/test-path' },
      })
    })

    it('clicking author label navigates to authors list when author is not found by API', async () => {
      gridCardSecondaryLabel.value = 'author'
      mockFetchAuthors.mockResolvedValue({ items: [] })
      const wrapper = mountWithBelowCoverLabel()

      await wrapper.find('[data-testid="grid-card-label-secondary"]').trigger('click')
      await wrapper.vm.$nextTick()
      await wrapper.vm.$nextTick()

      expect(mockRouterPush).toHaveBeenCalledWith({
        name: 'authors',
        query: { q: 'Author A' },
      })
    })

    it('clicking author label falls back to authors list when fetchAuthors throws', async () => {
      gridCardSecondaryLabel.value = 'author'
      mockFetchAuthors.mockRejectedValue(new Error('network error'))
      const wrapper = mountWithBelowCoverLabel()

      await wrapper.find('[data-testid="grid-card-label-secondary"]').trigger('click')
      await wrapper.vm.$nextTick()
      await wrapper.vm.$nextTick()

      expect(mockRouterPush).toHaveBeenCalledWith({
        name: 'authors',
        query: { q: 'Author A' },
      })
    })

    it('does not navigate when clicking author label with no authors', async () => {
      gridCardSecondaryLabel.value = 'author'
      const wrapper = mountWithBelowCoverLabel({ authors: [] })

      const secondary = wrapper.find('[data-testid="grid-card-label-secondary"]')
      expect(secondary.exists()).toBe(false)
    })
  })
})

describe('CollapsedSeriesCard for a magazine', () => {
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
  const undated: BookIssue = { ...december, date: null, precision: null }

  function makeMagazine(overrides: Partial<BookCard> = {}): BookCard {
    return makeBook({
      id: 152,
      title: 'Amazing Stories 1930-12 No 57',
      seriesName: 'Amazing Stories',
      hasCover: true,
      issue: december,
      collapsedSeries: {
        bookCount: 61,
        readCount: 37,
        coverBookIds: [152, 151, 150, 149],
        seriesLatestAddedAt: null,
        kind: 'periodical',
        firstVolumeBookId: 152,
        latestVolumeBookId: 152,
        firstUnreadBookId: 120,
        firstYear: 1926,
        lastYear: 1930,
      },
      ...overrides,
    })
  }

  function mountMagazine(overrides: Partial<BookCard> = {}, props: { showLabel?: boolean } = {}) {
    return mount(CollapsedSeriesCard, { props: { book: makeMagazine(overrides), ...props } })
  }

  const chip = (wrapper: ReturnType<typeof mountMagazine>) => wrapper.find('[data-testid="latest-issue-chip"]')

  beforeEach(() => {
    vi.clearAllMocks()
    seriesCardCoverMode.value = 'stack'
  })

  afterEach(() => {
    seriesCardCoverMode.value = 'stack'
    gridCardPrimaryLabel.value = 'hidden'
    gridCardSecondaryLabel.value = 'hidden'
    cardInfoMode.value = 'hover-overlay'
  })

  it('dates the newest issue on the front cover, beside the count', () => {
    const front = mountMagazine().findAll('[data-testid="series-stack-cover"]')[0]!

    expect(front.get('[data-testid="latest-issue-chip"]').text()).toBe('Dec 1930')
    expect(front.get('[data-testid="series-count-badge"]').text()).toBe('61')
    expect(front.get('img').attributes('src')).toContain('/152/')
  })

  it('shows the number of an undated issue, and no empty chip for one without either', () => {
    expect(chip(mountMagazine({ issue: undated })).text()).toBe('No. 57')
    expect(chip(mountMagazine({ issue: { ...undated, number: null } })).exists()).toBe(false)
    expect(chip(mountMagazine({ issue: undefined })).exists()).toBe(false)
  })

  it('keeps the newest issue in front even without a cover, so its date is on its own place', () => {
    const wrapper = mountMagazine({
      hasCover: false,
      collapsedSeries: { bookCount: 61, readCount: 0, coverBookIds: [151, 150, 149], seriesLatestAddedAt: null, kind: 'periodical' },
    })
    const covers = wrapper.findAll('[data-testid="series-stack-cover"]')

    expect(covers).toHaveLength(3)
    expect(covers[0]!.find('img').exists()).toBe(false)
    expect(covers[1]!.get('img').attributes('src')).toContain('/151/')
  })

  it('moves the date under the cover when names are shown there', () => {
    cardInfoMode.value = 'below-cover'
    gridCardPrimaryLabel.value = 'series-title'
    gridCardSecondaryLabel.value = 'author'
    const wrapper = mountMagazine({}, { showLabel: true })

    expect(chip(wrapper).exists()).toBe(false)
    expect(wrapper.get('.magazine-label').text()).toMatch(/^Amazing Stories\s*December 1930$/)
  })

  it('keeps the date on the cover when only one line is shown below', () => {
    cardInfoMode.value = 'below-cover'
    gridCardPrimaryLabel.value = 'series-title'
    const wrapper = mountMagazine({}, { showLabel: true })

    expect(wrapper.get('.magazine-label').text()).toBe('Amazing Stories')
    expect(chip(wrapper).text()).toBe('Dec 1930')
  })

  it('never dates the cover of another issue', () => {
    seriesCardCoverMode.value = 'first-unread'
    expect(chip(mountMagazine()).exists()).toBe(false)

    seriesCardCoverMode.value = 'latest-volume'
    expect(chip(mountMagazine()).text()).toBe('Dec 1930')
  })

  it('opens the magazine page', async () => {
    await mountMagazine().trigger('click')

    expect(mockRouterPush).toHaveBeenCalledWith({ name: 'magazine-detail', params: { seriesId: 42 }, query: { from: '/test-path' } })
  })

  it('leaves book series without a date', () => {
    const wrapper = mount(CollapsedSeriesCard, { props: { book: makeBook() } })

    expect(chip(wrapper).exists()).toBe(false)
    expect(wrapper.find('.magazine-label').exists()).toBe(false)
  })
})
