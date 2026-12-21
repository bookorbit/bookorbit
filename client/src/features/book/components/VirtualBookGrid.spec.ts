import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import type { BookCard } from '@bookorbit/types'
import { COVER_ASPECT_RATIO_KEY } from '../lib/cover-aspect-ratio'
import VirtualBookGrid from './VirtualBookGrid.vue'

const scrollToItemMock = vi.fn<(index: number, options?: { align?: string }) => void>()

vi.mock('vue-virtual-scroller', () => ({
  RecycleScroller: {
    name: 'RecycleScroller',
    props: ['items'],
    emits: ['update'],
    methods: {
      scrollToItem(index: number, options?: { align?: string }) {
        scrollToItemMock(index, options)
      },
    },
    template: '<div data-testid="recycle-scroller"><slot v-for="item in items" :key="item.id" :item="item" /></div>',
  },
}))

vi.mock('./BookCoverCard.vue', () => ({
  default: {
    name: 'BookCoverCard',
    props: ['book', 'selectionMode', 'selected', 'showLabel', 'coverAspectRatio', 'mediaKind'],
    emits: ['action', 'select', 'update:book'],
    template:
      '<div>' +
      '<button data-testid="book-card" :data-cover-ratio="coverAspectRatio || \'\'" :data-media-kind="mediaKind || \'\'" @click="$emit(\'action\', \'quick-view\')">' +
      '{{ book.id }}<span v-if="showLabel" data-testid="book-card-label-slot" /></button>' +
      '<button data-testid="book-card-select" @click="$emit(\'select\', $event)">select</button>' +
      '<button data-testid="book-card-update" @click="$emit(\'update:book\', { ...book, title: \'Updated\' })">update</button>' +
      '</div>',
  },
}))

vi.mock('./CollapsedSeriesCard.vue', () => ({
  default: {
    name: 'CollapsedSeriesCard',
    props: ['book', 'showLabel', 'selectionMode', 'coverAspectRatio', 'mediaKind'],
    template:
      '<div data-testid="collapsed-series-card" :data-selection-mode="String(selectionMode)" :data-cover-ratio="coverAspectRatio || \'\'" :data-media-kind="mediaKind || \'\'">{{ book.id }}<span v-if="showLabel" data-testid="series-card-label-slot" /></div>',
  },
}))

const displaySettingsState = {
  gridCardPrimaryLabel: ref('hidden'),
  gridCardSecondaryLabel: ref('hidden'),
  cardInfoMode: ref('hover-overlay'),
}

vi.mock('@/composables/useDisplaySettings', () => ({
  useDisplaySettings: () => displaySettingsState,
}))

function makeBook(id: number, overrides: Partial<BookCard> = {}): BookCard {
  return {
    id,
    status: 'present',
    coverAspectRatio: '2/3',
    title: `Book ${id}`,
    authors: [],
    seriesName: null,
    seriesIndex: String(id),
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
    ...overrides,
  }
}

describe('VirtualBookGrid', () => {
  it.each([
    { virtualized: true, squareCoverScale: 1 },
    { virtualized: false, squareCoverScale: 1 },
    { virtualized: false, squareCoverScale: 1.2 },
  ])('passes the media preference to collapsed cards with %o', (layout) => {
    const book = makeBook(1, {
      collapsedSeries: { bookCount: 3, readCount: 0, coverBookIds: [1, 2, 3], seriesLatestAddedAt: null },
    })
    const wrapper = mount(VirtualBookGrid, {
      props: { books: [book], coverSize: 120, gridGap: 12, mediaKind: 'audiobook', ...layout },
    })

    expect(wrapper.get('[data-testid="collapsed-series-card"]').attributes('data-media-kind')).toBe('audiobook')
  })

  it('uses the virtual scroller by default', () => {
    const wrapper = mount(VirtualBookGrid, {
      props: {
        books: [makeBook(1), makeBook(2)],
        coverSize: 120,
        gridGap: 12,
      },
    })

    expect(wrapper.find('[data-testid="recycle-scroller"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="book-grid-static"]').exists()).toBe(false)
  })

  it('renders every book directly when virtualization is disabled', () => {
    const books = Array.from({ length: 27 }, (_, index) => makeBook(index + 1))
    const wrapper = mount(VirtualBookGrid, {
      props: {
        books,
        coverSize: 120,
        gridGap: 12,
        virtualized: false,
      },
    })

    expect(wrapper.find('[data-testid="recycle-scroller"]').exists()).toBe(false)
    expect(wrapper.findAll('[data-testid="book-card"]')).toHaveLength(27)
    expect(wrapper.get('[data-testid="book-grid-static"]').classes()).toContain('items-end')
  })

  it('keeps book actions wired in direct render mode', async () => {
    const books = [makeBook(1)]
    const wrapper = mount(VirtualBookGrid, {
      props: {
        books,
        coverSize: 120,
        gridGap: 12,
        virtualized: false,
      },
    })

    await wrapper.get('[data-testid="book-card"]').trigger('click')

    expect(wrapper.emitted('action')).toEqual([[books[0], 'quick-view']])
  })

  it('forwards select and update events in direct render mode', async () => {
    const books = [makeBook(1)]
    const wrapper = mount(VirtualBookGrid, {
      props: {
        books,
        coverSize: 120,
        gridGap: 12,
        virtualized: false,
      },
    })

    await wrapper.get('[data-testid="book-card-select"]').trigger('click')
    await wrapper.get('[data-testid="book-card-update"]').trigger('click')

    expect(wrapper.emitted('select')?.[0]?.[0]).toBe(1)
    const updateEvent = wrapper.emitted('update:book')
    expect(updateEvent).toBeDefined()
    const updatedBook = updateEvent?.[0]?.[0] as BookCard | undefined
    expect(updatedBook).toBeDefined()
    expect(updatedBook?.title).toBe('Updated')
  })

  it('forwards select and update events in virtualized mode', async () => {
    const books = [makeBook(2)]
    const wrapper = mount(VirtualBookGrid, {
      props: {
        books,
        coverSize: 120,
        gridGap: 12,
      },
    })

    await wrapper.get('[data-testid="book-card-select"]').trigger('click')
    await wrapper.get('[data-testid="book-card-update"]').trigger('click')

    expect(wrapper.emitted('select')?.[0]?.[0]).toBe(2)
    const updateEvent = wrapper.emitted('update:book')
    expect(updateEvent).toBeDefined()
    const updatedBook = updateEvent?.[0]?.[0] as BookCard | undefined
    expect(updatedBook).toBeDefined()
    expect(updatedBook?.title).toBe('Updated')
  })

  it("gives every virtualized tile the grid's shape, whatever the book's own", () => {
    const series = makeBook(3, {
      coverAspectRatio: '2/3',
      collapsedSeries: { bookCount: 2, readCount: 0, coverBookIds: [3], seriesLatestAddedAt: null },
    })
    const wrapper = mount(VirtualBookGrid, {
      props: {
        books: [makeBook(1, { coverAspectRatio: '2/3' }), makeBook(2, { coverAspectRatio: '1/1' }), series],
        coverSize: 120,
        gridGap: 12,
      },
      global: { provide: { [COVER_ASPECT_RATIO_KEY as symbol]: ref('1/1') } },
    })

    expect(wrapper.findAll('[data-testid="book-card"]').map((card) => card.attributes('data-cover-ratio'))).toEqual(['1/1', '1/1'])
    expect(wrapper.get('[data-testid="collapsed-series-card"]').attributes('data-cover-ratio')).toBe('1/1')
  })

  it.each([false, true])('forwards selection mode to collapsed series cards when virtualized=%s', (virtualized) => {
    const seriesBook = makeBook(4, {
      collapsedSeries: {
        bookCount: 3,
        readCount: 0,
        coverBookIds: [4],
        seriesLatestAddedAt: null,
      },
    })
    const wrapper = mount(VirtualBookGrid, {
      props: {
        books: [seriesBook],
        coverSize: 120,
        gridGap: 12,
        selectionMode: true,
        virtualized,
      },
    })

    expect(wrapper.get('[data-testid="collapsed-series-card"]').attributes('data-selection-mode')).toBe('true')
  })

  it('scales square cover slots independently of media format in static mode', () => {
    const books = [
      makeBook(1, {
        coverAspectRatio: '2/3',
        files: [
          { id: 11, format: 'epub', role: 'primary', sizeBytes: null },
          { id: 12, format: 'm4b', role: 'content', sizeBytes: null },
        ],
      }),
      makeBook(2, { coverAspectRatio: '1/1', files: [{ id: 22, format: 'epub', role: 'primary', sizeBytes: null }] }),
    ]

    const wrapper = mount(VirtualBookGrid, {
      props: {
        books,
        coverSize: 120,
        gridGap: 12,
        virtualized: false,
        squareCoverScale: 1.25,
      },
    })

    const itemWrappers = wrapper.findAll('.min-w-0.shrink-0')
    expect(itemWrappers).toHaveLength(2)
    expect(wrapper.get('[data-testid="book-grid-static"]').classes()).toContain('content-start')
    expect(wrapper.get('[data-testid="book-grid-static"]').classes()).toContain('items-end')
    const cards = wrapper.findAll('[data-testid="book-card"]')
    expect(cards[0]!.attributes('data-cover-ratio')).toBe('2/3')
    expect(cards[1]!.attributes('data-cover-ratio')).toBe('1/1')

    const ebookWrapperStyle = itemWrappers[0]!.attributes('style')
    const audioWrapperStyle = itemWrappers[1]!.attributes('style')

    expect(ebookWrapperStyle).toContain('width: 120px;')
    expect(audioWrapperStyle).toContain('width: 150px;')
  })

  it("frames and sizes each book as the grid's medium when it has that medium", () => {
    const books = [
      makeBook(1, {
        coverAspectRatio: '2/3',
        files: [
          { id: 11, format: 'epub', role: 'primary', sizeBytes: null },
          { id: 12, format: 'm4b', role: 'content', sizeBytes: null },
        ],
      }),
      makeBook(2, { coverAspectRatio: '2/3', files: [{ id: 22, format: 'epub', role: 'primary', sizeBytes: null }] }),
    ]

    const wrapper = mount(VirtualBookGrid, {
      props: { books, coverSize: 120, gridGap: 12, virtualized: false, squareCoverScale: 1.25, mediaKind: 'audiobook' },
    })

    const cards = wrapper.findAll('[data-testid="book-card"]')
    expect(cards.map((card) => card.attributes('data-cover-ratio'))).toEqual(['1/1', '2/3'])
    expect(cards.map((card) => card.attributes('data-media-kind'))).toEqual(['audiobook', 'audiobook'])
    const itemWrappers = wrapper.findAll('.min-w-0.shrink-0')
    expect(itemWrappers[0]!.attributes('style')).toContain('width: 150px;')
    expect(itemWrappers[1]!.attributes('style')).toContain('width: 120px;')
  })

  it.each([true, false])('forwards the media kind to every card when virtualized=%s', (virtualized) => {
    const wrapper = mount(VirtualBookGrid, {
      props: { books: [makeBook(1), makeBook(2)], coverSize: 120, gridGap: 12, virtualized, mediaKind: 'comic' },
    })

    expect(wrapper.findAll('[data-testid="book-card"]').map((card) => card.attributes('data-media-kind'))).toEqual(['comic', 'comic'])
  })

  describe('while the grid scrolls', () => {
    afterEach(() => {
      vi.useRealTimers()
      document.body.innerHTML = ''
    })

    it('turns pointer events off until the scroll settles, so cards passing under the pointer do not light up', async () => {
      vi.useFakeTimers()
      const scrollBox = document.createElement('div')
      scrollBox.style.overflowY = 'auto'
      document.body.appendChild(scrollBox)
      const wrapper = mount(VirtualBookGrid, {
        props: { books: [makeBook(1)], coverSize: 120, gridGap: 12 },
        attachTo: scrollBox,
      })
      await nextTick()
      const scroller = () => wrapper.get('[data-testid="recycle-scroller"]')

      scrollBox.dispatchEvent(new Event('scroll'))
      await nextTick()
      expect(scroller().classes()).toContain('book-grid-scroller--scrolling')

      vi.advanceTimersByTime(100)
      scrollBox.dispatchEvent(new Event('scroll'))
      vi.advanceTimersByTime(100)
      await nextTick()
      expect(scroller().classes()).toContain('book-grid-scroller--scrolling')

      vi.advanceTimersByTime(60)
      await nextTick()
      expect(scroller().classes()).not.toContain('book-grid-scroller--scrolling')
      wrapper.unmount()
    })
  })

  describe('windowed slots', () => {
    it('renders skeletons for placeholder slots and cards for loaded slots', () => {
      const wrapper = mount(VirtualBookGrid, {
        props: {
          books: [makeBook(1), { id: -1, placeholder: true as const }, makeBook(2)],
          coverSize: 120,
          gridGap: 12,
        },
      })

      expect(wrapper.findAll('[data-testid="book-cover-skeleton"]')).toHaveLength(1)
      expect(wrapper.findAll('[data-testid="book-card"]')).toHaveLength(2)
    })

    it("draws a placeholder slot in the grid's cover shape, like a card still loading its cover", () => {
      const wrapper = mount(VirtualBookGrid, {
        props: { books: [{ id: -1, placeholder: true as const }], coverSize: 120, gridGap: 12 },
        global: { provide: { [COVER_ASPECT_RATIO_KEY as symbol]: ref('1/1') } },
      })

      const surface = wrapper.get('[data-testid="book-cover-skeleton"] .book-cover-surface')
      expect(surface.attributes('style')).toContain('aspect-ratio: 1 / 1')
    })

    it('re-emits the scroller update event as a range event', async () => {
      const wrapper = mount(VirtualBookGrid, {
        props: { books: [makeBook(1)], coverSize: 120, gridGap: 12 },
      })

      wrapper.getComponent({ name: 'RecycleScroller' }).vm.$emit('update', 10, 60, 20, 50)
      await wrapper.vm.$nextTick()

      expect(wrapper.emitted('range')).toEqual([[10, 60]])
    })

    it('exposes scrollToIndex which delegates to the scroller', () => {
      const wrapper = mount(VirtualBookGrid, {
        props: { books: [makeBook(1)], coverSize: 120, gridGap: 12 },
      })

      ;(wrapper.vm as unknown as { scrollToIndex: (i: number) => void }).scrollToIndex(42)
      expect(scrollToItemMock).toHaveBeenCalledWith(42, { align: 'start' })
    })

    it('reports index zero at the top and preserves a jump target within the same row', async () => {
      const scrollParent = document.createElement('div')
      scrollParent.style.overflowY = 'auto'
      document.body.append(scrollParent)
      const requestAnimationFrameSpy = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
        callback(0)
        return 0
      })
      const books = Array.from({ length: 12 }, (_, index) => makeBook(index + 1))
      const wrapper = mount(VirtualBookGrid, {
        attachTo: scrollParent,
        props: { books, coverSize: 120, gridGap: 12 },
      })
      vi.spyOn(scrollParent, 'getBoundingClientRect').mockReturnValue({
        top: 0,
        left: 0,
        right: 600,
        bottom: 800,
        width: 600,
        height: 800,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      })
      vi.spyOn(wrapper.element, 'getBoundingClientRect').mockReturnValue({
        top: 0,
        left: 0,
        right: 600,
        bottom: 1600,
        width: 600,
        height: 1600,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      })

      await nextTick()
      scrollParent.dispatchEvent(new Event('scroll'))

      expect(wrapper.emitted('first-visible-index')).toEqual([[0]])

      ;(wrapper.vm as unknown as { scrollToIndex: (index: number) => void }).scrollToIndex(3)
      scrollParent.dispatchEvent(new Event('scroll'))

      expect(wrapper.emitted('first-visible-index')).toEqual([[0], [3]])

      wrapper.unmount()
      scrollParent.remove()
      requestAnimationFrameSpy.mockRestore()
    })

    it('reserves a compact right gutter for the alphabet rail', () => {
      const wrapper = mount(VirtualBookGrid, {
        props: { books: [makeBook(1)], coverSize: 120, gridGap: 12, railGutter: true },
      })

      expect(wrapper.classes()).toContain('pr-10')
    })

    it('reserves a wider right gutter for the temporal rail', () => {
      const wrapper = mount(VirtualBookGrid, {
        props: { books: [makeBook(1)], coverSize: 120, gridGap: 12, railGutter: true, railGutterKind: 'temporal' },
      })

      expect(wrapper.classes()).toContain('pr-14')
    })

    it('reserves the widest right gutter for categorical labels', () => {
      const wrapper = mount(VirtualBookGrid, {
        props: { books: [makeBook(1)], coverSize: 120, gridGap: 12, railGutter: true, railGutterKind: 'category' },
      })

      expect(wrapper.classes()).toContain('pr-22')
    })
  })

  describe('show-label prop forwarding', () => {
    afterEach(() => {
      displaySettingsState.cardInfoMode.value = 'hover-overlay'
    })

    it('does not pass showLabel when cardInfoMode is hover-overlay', () => {
      displaySettingsState.cardInfoMode.value = 'hover-overlay'

      const wrapper = mount(VirtualBookGrid, {
        props: { books: [makeBook(1)], coverSize: 120, gridGap: 12, virtualized: false },
      })

      expect(wrapper.find('[data-testid="book-card-label-slot"]').exists()).toBe(false)
    })

    it('passes showLabel=true when cardInfoMode is below-cover', () => {
      displaySettingsState.cardInfoMode.value = 'below-cover'

      const wrapper = mount(VirtualBookGrid, {
        props: { books: [makeBook(1)], coverSize: 120, gridGap: 12, virtualized: false },
      })

      expect(wrapper.find('[data-testid="book-card-label-slot"]').exists()).toBe(true)
    })

    it('does not pass showLabel when cardInfoMode is off', () => {
      displaySettingsState.cardInfoMode.value = 'off'

      const wrapper = mount(VirtualBookGrid, {
        props: { books: [makeBook(1)], coverSize: 120, gridGap: 12, virtualized: false },
      })

      expect(wrapper.find('[data-testid="book-card-label-slot"]').exists()).toBe(false)
    })

    it('passes showLabel to CollapsedSeriesCard when cardInfoMode is below-cover', () => {
      displaySettingsState.cardInfoMode.value = 'below-cover'

      const seriesBook = makeBook(1, {
        collapsedSeries: {
          bookCount: 3,
          readCount: 0,
          coverBookIds: [],
          seriesLatestAddedAt: null,
          firstVolumeBookId: null,
          latestVolumeBookId: null,
          firstUnreadBookId: null,
        },
      })
      const wrapper = mount(VirtualBookGrid, {
        props: { books: [seriesBook], coverSize: 120, gridGap: 12, virtualized: false },
      })

      expect(wrapper.find('[data-testid="series-card-label-slot"]').exists()).toBe(true)
    })
  })
})
