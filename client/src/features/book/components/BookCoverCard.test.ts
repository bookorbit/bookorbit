import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { config, flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import type { BookCard, ConcreteBookMediaKind, CoverAspectRatio } from '@bookorbit/types'
import { DropdownMenu, DropdownMenuContent } from '@/components/ui/dropdown-menu'
import BookCardHoverPanel from './BookCardHoverPanel.vue'
import BookCoverArtwork from './BookCoverArtwork.vue'
import BookCoverCard from './BookCoverCard.vue'

config.global.stubs = { ...config.global.stubs, RouterLink: RouterLinkStub }

// -- module mocks (must precede imports) -------------------------------------

const mockToastError = vi.hoisted(() => vi.fn<(message: string) => void>())
vi.mock('vue-sonner', () => ({ toast: { error: mockToastError, success: vi.fn<(message: string) => void>() } }))

const mockRouterPush = vi.fn<() => void>()
vi.mock('vue-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue-router')>()),
  useRoute: () => ({ fullPath: '/' }),
  useRouter: () => ({ push: mockRouterPush }),
}))

const mockCoverUrl = vi.fn<(id: number, type?: 'thumbnail' | 'cover', sourceVersion?: string | number | Date | null) => string>(
  (id: number) => `/api/covers/${id}`,
)
const mockBumpVersion = vi.fn<() => void>()
vi.mock('@/features/book/composables/useCoverVersions', () => ({
  useCoverVersions: () => ({ coverUrl: mockCoverUrl, bumpVersion: mockBumpVersion }),
}))

const mockRefreshWithFeedback = vi.fn<() => Promise<null>>().mockResolvedValue(null)
const mockRefreshing = ref(false)
vi.mock('@/features/book/composables/useRefreshMetadata', () => ({
  useRefreshMetadata: () => ({ refreshing: mockRefreshing, refreshWithFeedback: mockRefreshWithFeedback }),
}))

const mockIsRefreshing = vi.fn<() => boolean>().mockReturnValue(false)
vi.mock('@/features/book/composables/useRefreshingBooks', () => ({
  useRefreshingBooks: () => ({ isRefreshing: mockIsRefreshing }),
}))

vi.mock('@/features/book/lib/book-card-mapper', () => ({
  mergeBookCardWithDetail: vi.fn<(_card: unknown, detail: unknown) => unknown>((_card: unknown, detail: unknown) => detail),
}))

const mockHasPermission = vi.fn<() => boolean>().mockReturnValue(true)
vi.mock('@/features/auth/composables/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: mockHasPermission, isSuperuser: ref(false) }),
}))
vi.mock('@/features/library/composables/useLibraries', () => ({
  useLibraries: () => ({ libraries: ref([{ id: 7, accessLevel: 'editor' }]) }),
}))

const mockFetchAuthors = vi.hoisted(() =>
  vi.fn<
    (params: { q?: string; page: number; size: number; sort: string; order: string }) => Promise<{
      items: Array<{ id: number; name: string; sortName: string | null; bookCount: number; lastAddedAt: string | null }>
      total: number
      page: number
      size: number
    }>
  >(),
)
vi.mock('@/features/author/api/author', () => ({
  fetchAuthors: mockFetchAuthors,
}))

const mockCardOverlays = ref<string[]>([])
const mockBookCoverDisplayMode = ref('blurred-fit')
const mockGridCardPrimaryLabel = ref('hidden')
const mockGridCardSecondaryLabel = ref('hidden')
const mockCardInfoMode = ref('hover-overlay')
const mockBookCardPrimaryAction = ref('read')
vi.mock('@/composables/useDisplaySettings', () => ({
  useDisplaySettings: () => ({
    cardOverlays: mockCardOverlays,
    formatBadgeStyle: ref('primary'),
    bookSpineOverlay: ref('off'),
    bookShadowStrength: ref('default'),
    bookCoverDisplayMode: mockBookCoverDisplayMode,
    gridCardPrimaryLabel: mockGridCardPrimaryLabel,
    gridCardSecondaryLabel: mockGridCardSecondaryLabel,
    cardInfoMode: mockCardInfoMode,
    bookCardPrimaryAction: mockBookCardPrimaryAction,
  }),
}))

type ExportScope = 'primary' | 'all' | 'audio'

const mockDownloadFile = vi.fn<(fileId: number) => void>()
const mockExportBooks = vi.fn<(bookIds: number[], allFormats: boolean, scopeOverride?: ExportScope) => void>()
vi.mock('@/features/book/composables/useBookDownload', () => ({
  useBookDownload: () => ({ downloadFile: mockDownloadFile, exportBooks: mockExportBooks }),
}))

const mockSetStatus = vi.fn<() => void>()
vi.mock('@/features/book/composables/useBookStatus', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/book/composables/useBookStatus')>()),
  useBookStatus: () => ({ setStatus: mockSetStatus }),
}))

vi.mock('@/features/book/lib/book-cover', () => ({
  bookCoverStyle: (_seed: string) => ({ background: 'oklch(50% 0.1 200)' }),
}))

vi.mock('@/features/book/lib/format-colors', () => ({
  getFormatColor: () => '#4a90e2',
  formatChipStyle: () => ({}),
}))

vi.mock('@/features/book/components/BookCoverPlaceholder.vue', () => ({
  default: defineComponent({
    name: 'BookCoverPlaceholder',
    props: ['title', 'authorLine', 'isAudio', 'seed'],
    setup(props) {
      return () => h('div', { 'data-testid': 'cover-placeholder', 'data-title': props.title })
    },
  }),
}))

vi.mock('@/features/email/components/SendBookDialog.vue', () => ({
  default: defineComponent({
    name: 'SendBookDialog',
    props: ['open', 'selectionPayload', 'bookFiles', 'bookTitle'],
    emits: ['update:open'],
    setup() {
      return () => h('div', { 'data-testid': 'send-dialog' })
    },
  }),
}))

// -- helpers -----------------------------------------------------------------

function makeFile(overrides: Partial<{ id: number; format: string; role: string; sizeBytes: number }> = {}) {
  return {
    id: overrides.id ?? 1,
    format: overrides.format ?? 'epub',
    role: overrides.role ?? 'primary',
    sizeBytes: overrides.sizeBytes ?? 1024,
  }
}

function makeBook(overrides: Partial<BookCard> = {}): BookCard {
  return {
    id: 1,
    libraryId: 7,
    status: 'present',
    coverAspectRatio: '2/3',
    title: 'Dune',
    authors: ['Frank Herbert'],
    seriesId: null,
    seriesName: null,
    seriesIndex: null,
    files: [makeFile()],
    publishedDate: null,
    publishedYear: 1965,
    language: 'en',
    genres: ['Science Fiction'],
    rating: 4,
    readingProgress: 50,
    readStatus: null,
    addedAt: '2024-01-01T00:00:00Z',
    updatedAt: null,
    coverVersion: 'legacy:2024-01-01T00:00:00Z',
    metadataScore: 90,
    hasCover: false,
    hasMetadataLocks: false,
    lockedFields: [],
    subtitle: null,
    publisher: 'Chilton Books',
    pageCount: 412,
    isbn13: '9780441013593',
    narrators: [],
    customMetadata: [],
    tags: [],
    ...overrides,
  }
}

function makeReadStatus(status: NonNullable<BookCard['readStatus']>['status']): NonNullable<BookCard['readStatus']> {
  return {
    status,
    source: 'auto',
    startedAt: null,
    finishedAt: status === 'read' ? '2026-09-21T00:00:00.000Z' : null,
    updatedAt: '2026-09-21T00:00:00.000Z',
  }
}

function mountCard(
  props: Partial<{
    book: BookCard
    selectionMode: boolean
    selected: boolean
    showLabel: boolean
    mediaKind: ConcreteBookMediaKind
    coverAspectRatio: CoverAspectRatio
    onSelect: (e: MouseEvent) => void
  }> = {},
) {
  return mount(BookCoverCard, {
    props: { book: makeBook(), selectionMode: false, selected: false, ...props },
    global: {
      stubs: {
        DropdownMenu: { template: '<div data-testid="dropdown-menu"><slot /></div>' },
        DropdownMenuTrigger: { template: '<div data-testid="dropdown-trigger"><slot /></div>' },
        DropdownMenuContent: { template: '<div data-testid="dropdown-content"><slot /></div>' },
        DropdownMenuItem: { template: '<div data-testid="dropdown-item" @click="$emit(\'click\')"><slot /></div>', emits: ['click'] },
        DropdownMenuSeparator: true,
        DropdownMenuSub: { template: '<div data-testid="dropdown-sub"><slot /></div>' },
        DropdownMenuSubTrigger: { template: '<div><slot /></div>' },
        DropdownMenuSubContent: { template: '<div><slot /></div>' },
        Tooltip: { template: '<div><slot /></div>' },
        TooltipTrigger: { template: '<div><slot /></div>' },
        TooltipContent: { template: '<div><slot /></div>' },
        Loader2: true,
        MoreVertical: true,
        PanelRight: true,
        BookOpen: true,
        Play: true,
        Check: true,
        ExternalLink: true,
        Pencil: true,
        RefreshCw: true,
        FolderPlus: true,
        Send: true,
        Trash2: true,
        TriangleAlert: true,
        Star: true,
        Download: true,
        Image: true,
        Lock: true,
        LockOpen: true,
      },
    },
  })
}

function setTouchMode(value: boolean) {
  vi.stubGlobal('matchMedia', vi.fn<() => { matches: boolean }>().mockReturnValue({ matches: value }))
}

// -- tests -------------------------------------------------------------------

describe('BookCoverCard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockRefreshing.value = false
    mockCardOverlays.value = []
    mockBookCoverDisplayMode.value = 'blurred-fit'
    mockGridCardPrimaryLabel.value = 'hidden'
    mockGridCardSecondaryLabel.value = 'hidden'
    mockCardInfoMode.value = 'hover-overlay'
    mockBookCardPrimaryAction.value = 'read'
    mockFetchAuthors.mockResolvedValue({
      items: [{ id: 7, name: 'Frank Herbert', sortName: null, bookCount: 1, lastAddedAt: '2024-01-01T00:00:00Z' }],
      total: 1,
      page: 0,
      size: 5,
    })
    setTouchMode(false)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  // ── hover overlay pointer-events (the bug fix) ────────────────────────────

  describe('hover overlay pointer events', () => {
    const overlay = (wrapper: ReturnType<typeof mountCard>) => wrapper.get('[data-testid="grid-card-hover-overlay"]')

    it('is hidden and lets clicks through until the card is hovered or focused', () => {
      const classes = overlay(mountCard()).classes()
      expect(classes).toEqual(
        expect.arrayContaining(['opacity-0', 'pointer-events-none', 'group-hover:opacity-100', 'group-hover:pointer-events-auto']),
      )
      expect(classes).toContain('group-has-[:focus-visible]:opacity-100')
      expect(classes).not.toContain('group-focus-within:opacity-100')
    })

    it('is absent in selection mode', () => {
      expect(mountCard({ selectionMode: true }).find('[data-testid="grid-card-hover-overlay"]').exists()).toBe(false)
    })

    describe('focus inside the card', () => {
      function focusDockButton(wrapper: ReturnType<typeof mountCard>, keyboard: boolean) {
        const button = wrapper.get('[data-testid="grid-card-quick-view"]').element
        vi.spyOn(button, 'matches').mockImplementation((selector) => selector === ':focus-visible' && keyboard)
        button.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
      }

      it('lights the card for keyboard focus', async () => {
        const wrapper = mountCard()
        focusDockButton(wrapper, true)
        await wrapper.vm.$nextTick()

        expect(wrapper.getComponent(BookCoverArtwork).props('hoverBlur')).toBe(true)
      })

      it('ignores focus a click or a returning sheet leaves behind', async () => {
        const wrapper = mountCard()
        focusDockButton(wrapper, false)
        await wrapper.vm.$nextTick()

        expect(wrapper.getComponent(BookCoverArtwork).props('hoverBlur')).toBe(false)
      })
    })

    describe('while the dock menu is open', () => {
      beforeEach(() => vi.useFakeTimers())
      afterEach(() => vi.useRealTimers())

      const cover = (wrapper: ReturnType<typeof mountCard>) => wrapper.get('.book-cover-surface--spine-fitted')
      const panel = (wrapper: ReturnType<typeof mountCard>) => wrapper.get('[data-testid="grid-card-hover-panel"]')

      function expectHeld(wrapper: ReturnType<typeof mountCard>) {
        expect(overlay(wrapper).classes()).toContain('opacity-100')
        expect(overlay(wrapper).classes()).not.toContain('pointer-events-none')
        expect(panel(wrapper).classes()).not.toContain('translate-y-1')
        expect(cover(wrapper).classes()).toContain('[transform:var(--cover-hover-transform)]')
      }

      it('holds the hovered card still until the closed menu has handed focus back', async () => {
        const wrapper = mountCard()
        const dockPanel = wrapper.getComponent(BookCardHoverPanel)

        dockPanel.getComponent(DropdownMenu).vm.$emit('update:open', true)
        await wrapper.vm.$nextTick()
        expectHeld(wrapper)

        dockPanel.getComponent(DropdownMenu).vm.$emit('update:open', false)
        await wrapper.vm.$nextTick()
        expectHeld(wrapper)

        dockPanel.getComponent(DropdownMenuContent).vm.$emit('closeAutoFocus', new Event('focus'))
        await wrapper.vm.$nextTick()
        expectHeld(wrapper)

        vi.runAllTimers()
        await wrapper.vm.$nextTick()

        expect(overlay(wrapper).classes()).toEqual(expect.arrayContaining(['opacity-0', 'pointer-events-none']))
        expect(panel(wrapper).classes()).toContain('translate-y-1')
        expect(cover(wrapper).classes()).not.toContain('[transform:var(--cover-hover-transform)]')
        expect(cover(wrapper).classes()).toContain('group-hover:[transform:var(--cover-hover-transform)]')
      })
    })
  })

  describe('touch long-press', () => {
    beforeEach(() => vi.useFakeTimers())
    afterEach(() => vi.useRealTimers())

    async function longPress(wrapper: ReturnType<typeof mountCard>) {
      await wrapper.get('.group').trigger('pointerdown', { pointerType: 'touch', clientX: 10, clientY: 10 })
      await vi.advanceTimersByTimeAsync(500)
      await wrapper.get('.group').trigger('pointerup', { pointerType: 'touch' })
    }

    it('reveals the hover panel on a held touch without opening anything', async () => {
      const wrapper = mountCard()

      await longPress(wrapper)
      await wrapper.get('.group').trigger('click')

      expect(wrapper.get('[data-testid="grid-card-hover-overlay"]').classes()).toContain('opacity-100')
      expect(mockRouterPush).not.toHaveBeenCalled()
    })

    it('closes the revealed panel on the next tap instead of navigating', async () => {
      const wrapper = mountCard()
      await longPress(wrapper)
      await wrapper.get('.group').trigger('click')

      await wrapper.get('.group').trigger('click')

      expect(wrapper.get('[data-testid="grid-card-hover-overlay"]').classes()).toContain('opacity-0')
      expect(mockRouterPush).not.toHaveBeenCalled()
    })

    it('ignores a press held with a mouse', async () => {
      const wrapper = mountCard()

      await wrapper.get('.group').trigger('pointerdown', { pointerType: 'mouse' })
      await vi.advanceTimersByTimeAsync(500)

      expect(wrapper.get('[data-testid="grid-card-hover-overlay"]').classes()).toContain('opacity-0')
    })

    it('cancels when the finger moves, as a scroll does', async () => {
      const wrapper = mountCard()

      await wrapper.get('.group').trigger('pointerdown', { pointerType: 'touch', clientX: 10, clientY: 10 })
      await wrapper.get('.group').trigger('pointermove', { pointerType: 'touch', clientX: 10, clientY: 40 })
      await vi.advanceTimersByTimeAsync(500)

      expect(wrapper.get('[data-testid="grid-card-hover-overlay"]').classes()).toContain('opacity-0')
    })
  })

  // ── quick view button ─────────────────────────────────────────────────────

  describe('quick view button', () => {
    it('emits action:quick-view when quick view button is clicked', async () => {
      const wrapper = mountCard()
      await wrapper.get('[data-testid="grid-card-quick-view"]').trigger('click')
      expect(wrapper.emitted('action')?.[0]).toEqual(['quick-view'])
    })
  })

  // ── card click ────────────────────────────────────────────────────────────

  describe('card click behavior', () => {
    it.each([false, true])('opens book details on a click (touch: %s)', async (touch) => {
      setTouchMode(touch)
      const book = makeBook({ id: 42, files: [makeFile({ id: 10, format: 'epub', role: 'primary' })] })
      const wrapper = mountCard({ book })

      await wrapper.find('.group').trigger('click')

      expect(mockRouterPush).toHaveBeenCalledWith({ name: 'book-detail', params: { bookId: 42 } })
      expect(mockRouterPush).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'reader' }))
    })

    it('opens book details for missing books and books without a readable file', async () => {
      await mountCard({ book: makeBook({ id: 43, status: 'missing' }) })
        .find('.group')
        .trigger('click')
      await mountCard({ book: makeBook({ id: 44, files: [] }) })
        .find('.group')
        .trigger('click')

      expect(mockRouterPush).toHaveBeenCalledWith({ name: 'book-detail', params: { bookId: 43 } })
      expect(mockRouterPush).toHaveBeenCalledWith({ name: 'book-detail', params: { bookId: 44 } })
    })

    it('leaves a click on a button to the button', async () => {
      const wrapper = mountCard()
      await wrapper.get('[data-testid="grid-card-quick-view"]').trigger('click')
      expect(mockRouterPush).not.toHaveBeenCalled()
    })

    it('emits select and does not navigate in selection mode', async () => {
      const mockSelect = vi.fn<(e: MouseEvent) => void>()
      const wrapper = mountCard({ selectionMode: true, onSelect: mockSelect })
      await wrapper.find('.group').trigger('click')
      expect(mockSelect).toHaveBeenCalled()
      expect(mockRouterPush).not.toHaveBeenCalled()
    })

    it('opens the reader from the main action in the dock', async () => {
      const book = makeBook({ id: 45, files: [makeFile({ id: 12, format: 'epub', role: 'primary' })] })
      const wrapper = mountCard({ book })

      await wrapper.get('[data-testid="grid-card-primary-action"]').trigger('click')

      expect(mockRouterPush).toHaveBeenCalledWith(expect.objectContaining({ name: 'reader', params: { bookId: 45, fileId: 12 } }))
      expect(mockRouterPush).not.toHaveBeenCalledWith({ name: 'book-detail', params: { bookId: 45 } })
    })

    it('starts an audiobook from the main action with the listening labels', async () => {
      const book = makeBook({ readingProgress: 30, files: [makeFile({ id: 13, format: 'm4b', role: 'primary' })] })
      const action = mountCard({ book }).get('[data-testid="grid-card-primary-action"]')

      expect(action.attributes('aria-label')).toBe('Continue listening')
      expect(action.get('[data-testid="grid-card-primary-label"]').text()).toBe('Resume')
    })
  })

  describe('below-cover label click behavior', () => {
    it('opens book details when the primary label text is clicked', async () => {
      mockCardInfoMode.value = 'below-cover'
      mockGridCardPrimaryLabel.value = 'book-title'
      const book = makeBook({ id: 42, files: [makeFile({ id: 10, format: 'epub', role: 'primary' })] })
      const wrapper = mountCard({ book, showLabel: true })

      await wrapper.get('[data-testid="grid-card-label-primary"]').trigger('click')

      expect(mockRouterPush).toHaveBeenCalledWith({ name: 'book-detail', params: { bookId: 42 } })
      expect(mockRouterPush).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'reader' }))
    })

    it('opens author details when the author label text is clicked', async () => {
      mockCardInfoMode.value = 'below-cover'
      mockGridCardSecondaryLabel.value = 'author'
      const book = makeBook({ id: 43, files: [makeFile({ id: 11, format: 'epub', role: 'primary' })] })
      const wrapper = mountCard({ book, showLabel: true })

      await wrapper.get('[data-testid="grid-card-label-secondary"]').trigger('click')
      await flushPromises()

      expect(mockFetchAuthors).toHaveBeenCalledWith({ q: 'Frank Herbert', page: 0, size: 5, sort: 'name', order: 'asc' })
      expect(mockRouterPush).toHaveBeenCalledWith({ name: 'author-detail', params: { id: 7 }, query: { from: '/' } })
      expect(mockRouterPush).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'reader' }))
    })

    it('opens series details when the series label text is clicked', async () => {
      mockCardInfoMode.value = 'below-cover'
      mockGridCardPrimaryLabel.value = 'series-title-position'
      const book = makeBook({
        id: 44,
        seriesId: 42,
        seriesName: 'Dune Chronicles',
        seriesIndex: '1',
        files: [makeFile({ id: 12, format: 'epub', role: 'primary' })],
      })
      const wrapper = mountCard({ book, showLabel: true })

      await wrapper.get('[data-testid="grid-card-label-primary"]').trigger('click')

      expect(mockRouterPush).toHaveBeenCalledWith({ name: 'series-detail', params: { seriesId: 42 }, query: { from: '/' } })
      expect(mockRouterPush).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'reader' }))
    })
  })

  // ── cover rendering ───────────────────────────────────────────────────────

  describe('cover rendering', () => {
    it('shows placeholder when hasCover is false', () => {
      const wrapper = mountCard({ book: makeBook({ hasCover: false }) })
      expect(wrapper.find('[data-testid="cover-placeholder"]').exists()).toBe(true)
    })

    it('shows cover image when hasCover is true', () => {
      const wrapper = mountCard({ book: makeBook({ hasCover: true }) })
      // img element for the main cover image exists
      expect(wrapper.find('img').exists()).toBe(true)
    })

    it('uses coverUrl composable for the image src', () => {
      const book = makeBook({ id: 42, hasCover: true })
      mountCard({ book })
      expect(mockCoverUrl).toHaveBeenCalledWith(42, 'thumbnail', book.coverVersion, undefined)
    })

    it('constrains overlays to the natural fitted cover frame after image load', async () => {
      mockBookCoverDisplayMode.value = 'natural-bottom'
      const wrapper = mountCard({ book: makeBook({ hasCover: true }) })
      const image = wrapper.find('img[alt="Dune"]')
      Object.defineProperty(image.element, 'naturalWidth', { configurable: true, value: 1200 })
      Object.defineProperty(image.element, 'naturalHeight', { configurable: true, value: 600 })

      await image.trigger('load')

      const frame = wrapper.find('[data-testid="cover-overlay-frame"]')
      expect(frame.attributes('style')).toContain('height:')
      expect(frame.attributes('style')).toContain('bottom: 0')
      expect(frame.attributes('style')).not.toContain('top: 50%')
    })

    it('shows missing badge when book status is missing', () => {
      const book = makeBook({ status: 'missing' })
      const wrapper = mountCard({ book })
      expect(wrapper.text()).toContain('Missing')
    })
  })

  // ── book metadata display ─────────────────────────────────────────────────

  describe('text metadata', () => {
    it.each(['2/3', '1/1'] as const)('shows the hover title over a %s cover, clamped by height in CSS', (coverAspectRatio) => {
      const wrapper = mountCard({ book: makeBook({ title: 'Foundation', hasCover: false }), coverAspectRatio })
      const title = wrapper.get('[data-testid="grid-card-hover-title"]')
      expect(title.text()).toBe('Foundation')
      expect(title.get('span').classes()).toContain('line-clamp-2')
    })

    it('does not render hover title when no cover is loaded yet', () => {
      // hasCover true but image not loaded - placeholder not shown, hover title hidden
      const book = makeBook({ hasCover: true, title: 'Foundation' })
      const wrapper = mountCard({ book })
      // coverLoaded defaults to false; showHoverText = false → title not in overlay p tag
      const overlay = wrapper.find('[data-testid="grid-card-hover-overlay"]')
      const pTags = overlay.findAll('p')
      // p with text is only rendered when showHoverText is true
      expect(pTags.filter((p) => p.text().includes('Foundation')).length).toBe(0)
    })

    it('shows author in hover overlay when no cover (placeholder shown)', () => {
      const book = makeBook({ hasCover: false, authors: ['Frank Herbert'] })
      const wrapper = mountCard({ book })
      expect(wrapper.find('[data-testid="grid-card-hover-overlay"]').text()).toContain('Frank Herbert')
    })
  })

  // ── selection mode UI ─────────────────────────────────────────────────────

  describe('selection mode', () => {
    it('offers a named selection button that emits one selection event', async () => {
      const wrapper = mountCard({ selectionMode: true, book: makeBook({ title: 'The Orchard Clock' }) })
      const selection = wrapper.get('button[aria-label="Select The Orchard Clock"]')
      expect(selection.attributes('aria-pressed')).toBe('false')
      await selection.trigger('click')
      expect(wrapper.emitted('select')).toHaveLength(1)
    })

    it('shows checkmark when selected', () => {
      const wrapper = mountCard({ selectionMode: true, selected: true })
      // Check that the selection overlay has primary styling
      const selectionOverlay = wrapper.find('.z-30')
      expect(selectionOverlay.classes()).toContain('bg-primary/20')
      expect(selectionOverlay.attributes('aria-pressed')).toBe('true')
    })

    it('does not show check in unselected state', () => {
      const wrapper = mountCard({ selectionMode: true, selected: false })
      const selectionOverlay = wrapper.find('.z-30')
      expect(selectionOverlay.classes()).not.toContain('bg-primary/20')
    })
  })

  // ── author browse navigation ──────────────────────────────────────────────

  describe('author browse', () => {
    it('navigates to authors page when author button clicked', async () => {
      const book = makeBook({ hasCover: false, authors: ['Frank Herbert'] })
      const wrapper = mountCard({ book })
      const authorBtn = wrapper.findAll('[data-testid="grid-card-hover-overlay"] button').find((b) => b.text().includes('Frank Herbert'))
      expect(authorBtn).toBeDefined()
      await authorBtn!.trigger('click')
      expect(mockRouterPush).toHaveBeenCalledWith({ name: 'authors', query: { q: 'Frank Herbert' } })
    })

    it('does not navigate when authors array is empty', async () => {
      const book = makeBook({ hasCover: false, authors: [] })
      const wrapper = mountCard({ book })
      await wrapper.find('.group').trigger('click')
      expect(mockRouterPush).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'authors' }))
    })
  })

  // ── refreshing spinner ────────────────────────────────────────────────────

  describe('refresh spinner', () => {
    it('renders refresh overlay when any refresh is active', async () => {
      mockRefreshing.value = true
      const wrapper = mountCard()
      // The refresh overlay is the absolute z-40 div
      const refreshOverlay = wrapper.find('.z-40')
      expect(refreshOverlay.exists()).toBe(true)
    })

    it('does not render refresh overlay by default', () => {
      mockRefreshing.value = false
      mockIsRefreshing.mockReturnValue(false)
      const wrapper = mountCard()
      expect(wrapper.find('.z-40').exists()).toBe(false)
    })
  })

  // ── dropdown menu actions ─────────────────────────────────────────────────

  describe('dropdown menu', () => {
    it('renders the kebab menu trigger button', () => {
      const wrapper = mountCard()
      // The dropdown trigger wraps a button with MoreVertical icon
      expect(wrapper.find('[data-testid="dropdown-trigger"]').exists()).toBe(true)
    })

    it('does not render dropdown in selection mode', () => {
      const wrapper = mountCard({ selectionMode: true })
      expect(wrapper.find('[data-testid="dropdown-menu"]').exists()).toBe(false)
    })

    it('downloads a pure multi-track audiobook as an audio ZIP', async () => {
      const book = makeBook({
        id: 42,
        files: [makeFile({ id: 10, format: 'mp3', role: 'primary' }), makeFile({ id: 11, format: 'mp3', role: 'content' })],
      })
      const wrapper = mountCard({ book })
      const downloadItem = wrapper.findAll('[data-testid="dropdown-item"]').find((item) => item.text().trim() === 'Download')

      expect(downloadItem).toBeDefined()
      await downloadItem!.trigger('click')

      expect(mockExportBooks).toHaveBeenCalledWith([42], false, 'audio')
      expect(mockDownloadFile).not.toHaveBeenCalled()
    })

    it('downloads the audio entry in a mixed multi-track audiobook as a ZIP while keeping ebook files single-file', async () => {
      const book = makeBook({
        id: 77,
        files: [
          makeFile({ id: 20, format: 'mp3', role: 'primary' }),
          makeFile({ id: 21, format: 'mp3', role: 'content' }),
          makeFile({ id: 22, format: 'epub', role: 'content' }),
        ],
      })
      const wrapper = mountCard({ book })
      const audioZipItem = wrapper.findAll('[data-testid="dropdown-item"]').find((item) => item.text().trim() === 'Audiobook (ZIP)')

      expect(audioZipItem).toBeDefined()
      await audioZipItem!.trigger('click')
      expect(mockExportBooks).toHaveBeenCalledWith([77], false, 'audio')
      expect(mockDownloadFile).not.toHaveBeenCalled()

      mockExportBooks.mockClear()
      mockDownloadFile.mockClear()

      const epubItems = wrapper.findAll('[data-testid="dropdown-item"]').filter((item) => item.text().trim() === 'EPUB e-book')
      expect(epubItems).toHaveLength(3)
      await epubItems[2]!.trigger('click')

      expect(mockDownloadFile).toHaveBeenCalledWith(22)
      expect(mockExportBooks).not.toHaveBeenCalled()
    })

    it('reports a failed cover regeneration and keeps the cached cover', async () => {
      const fetchMock = vi.fn<() => Promise<{ ok: boolean }>>().mockResolvedValue({ ok: false })
      vi.stubGlobal('fetch', fetchMock)
      const wrapper = mountCard({ book: makeBook({ id: 42 }) })
      const regenerate = wrapper.findAll('[data-testid="dropdown-item"]').find((item) => item.text().trim() === 'Regenerate Cover')

      await regenerate!.trigger('click')
      await flushPromises()

      expect(fetchMock).toHaveBeenCalledWith('/api/v1/books/42/re-extract-cover?replaceCustom=true', expect.objectContaining({ method: 'POST' }))
      expect(mockToastError).toHaveBeenCalledWith('Could not regenerate the cover')
      expect(mockBumpVersion).not.toHaveBeenCalled()
      vi.unstubAllGlobals()
    })

    it('refreshes the cover after a successful regeneration', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn<() => Promise<Response>>().mockResolvedValue(new Response(JSON.stringify({ processed: 1, updated: 1 }), { status: 201 })),
      )
      const wrapper = mountCard({ book: makeBook({ id: 42 }) })
      const regenerate = wrapper.findAll('[data-testid="dropdown-item"]').find((item) => item.text().trim() === 'Regenerate Cover')

      await regenerate!.trigger('click')
      await flushPromises()

      expect(mockBumpVersion).toHaveBeenCalledWith(42)
      expect(mockToastError).not.toHaveBeenCalled()
      vi.unstubAllGlobals()
    })

    it('reports zero updates for the displayed audiobook slot and keeps its cover', async () => {
      const fetchMock = vi
        .fn<() => Promise<Response>>()
        .mockResolvedValue(new Response(JSON.stringify({ processed: 1, updated: 0 }), { status: 201 }))
      vi.stubGlobal('fetch', fetchMock)
      const book = makeBook({
        id: 42,
        files: [makeFile({ id: 10, format: 'epub', role: 'primary' }), makeFile({ id: 11, format: 'm4b', role: 'content' })],
      })
      const wrapper = mountCard({ book, mediaKind: 'audiobook' })
      const regenerate = wrapper.findAll('[data-testid="dropdown-item"]').find((item) => item.text().trim() === 'Regenerate Cover')

      await regenerate!.trigger('click')
      await flushPromises()

      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/books/42/re-extract-cover?replaceCustom=true&medium=audio',
        expect.objectContaining({ method: 'POST' }),
      )
      expect(mockToastError).toHaveBeenCalledWith('No usable cover could be retrieved from the file. The cover was not changed.')
      expect(mockBumpVersion).not.toHaveBeenCalled()
      vi.unstubAllGlobals()
    })
  })

  // ── grid media kind ───────────────────────────────────────────────────────

  describe('grid media kind', () => {
    function dualFormatBook(primary: 'epub' | 'm4b') {
      const epub = makeFile({ id: 10, format: 'epub', role: primary === 'epub' ? 'primary' : 'content' })
      const m4b = makeFile({ id: 11, format: 'm4b', role: primary === 'm4b' ? 'primary' : 'content' })
      return makeBook({
        id: 42,
        hasCover: true,
        coverAspectRatio: primary === 'epub' ? '2/3' : '1/1',
        coverVersion: `${primary === 'epub' ? 'ebook' : 'audio'}:2026-01-01T00:00:00.000Z:2026-01-02T00:00:00.000Z`,
        files: primary === 'epub' ? [epub, m4b] : [m4b, epub],
      })
    }

    function coverFrameStyle(wrapper: ReturnType<typeof mountCard>) {
      return (wrapper.get('[style*="aspect-ratio"]').attributes('style') ?? '').replace(/\s/g, '')
    }

    beforeEach(() => {
      mockCardOverlays.value = ['format']
    })

    it.each(['read', 'peek'])('opens the audiobook in an audiobook grid with the %s action', async (action) => {
      mockBookCardPrimaryAction.value = action
      const book = dualFormatBook('epub')
      const wrapper = mountCard({ book, mediaKind: 'audiobook' })

      expect(mockCoverUrl).toHaveBeenLastCalledWith(42, 'thumbnail', book.coverVersion, 'audio')
      expect(coverFrameStyle(wrapper)).toContain('aspect-ratio:1/1')
      expect(wrapper.getComponent({ name: 'BookFormatChip' }).props('formatKey')).toBe('m4b')
      expect(wrapper.getComponent({ name: 'BookCoverArtwork' }).props('isAudio')).toBe(true)

      await wrapper.get('[data-testid="grid-card-primary-action"]').trigger('click')
      expect(mockRouterPush).toHaveBeenCalledWith({
        name: 'reader',
        params: { bookId: 42, fileId: 11 },
        query: action === 'peek' ? { format: 'm4b', mode: 'peek' } : { format: 'm4b' },
      })
    })

    it('draws an audiobook-primary book as its ebook in an ebook grid', async () => {
      const book = dualFormatBook('m4b')
      const wrapper = mountCard({ book, mediaKind: 'ebook' })

      expect(mockCoverUrl).toHaveBeenLastCalledWith(42, 'thumbnail', book.coverVersion, 'ebook')
      expect(coverFrameStyle(wrapper)).toContain('aspect-ratio:2/3')
      expect(wrapper.getComponent({ name: 'BookFormatChip' }).props('formatKey')).toBe('epub')
      expect(wrapper.getComponent({ name: 'BookCoverArtwork' }).props('isAudio')).toBe(false)

      await wrapper.get('[data-testid="grid-card-primary-action"]').trigger('click')
      expect(mockRouterPush).toHaveBeenCalledWith(expect.objectContaining({ name: 'reader', params: { bookId: 42, fileId: 10 } }))
    })

    it('keeps the default cover URL when the default face already shows that medium', () => {
      const book = dualFormatBook('epub')
      mountCard({ book, mediaKind: 'ebook' })

      expect(mockCoverUrl).toHaveBeenLastCalledWith(42, 'thumbnail', book.coverVersion, undefined)
    })

    it('keeps its own face when the book has no file of the grid medium', () => {
      const book = makeBook({ id: 42, hasCover: true, files: [makeFile({ id: 10, format: 'epub', role: 'primary' })] })
      const wrapper = mountCard({ book, mediaKind: 'audiobook' })

      expect(mockCoverUrl).toHaveBeenLastCalledWith(42, 'thumbnail', book.coverVersion, undefined)
      expect(coverFrameStyle(wrapper)).toContain('aspect-ratio:2/3')
      expect(wrapper.getComponent({ name: 'BookFormatChip' }).props('formatKey')).toBe('epub')
    })

    it('lets an explicit grid frame win over the medium frame', () => {
      const wrapper = mountCard({ book: dualFormatBook('epub'), mediaKind: 'audiobook', coverAspectRatio: '2/3' })

      expect(coverFrameStyle(wrapper)).toContain('aspect-ratio:2/3')
    })
  })

  // ── cover aspect ratio ────────────────────────────────────────────────────

  describe('cover aspect ratio', () => {
    it('applies cover aspect ratio style to the cover container', () => {
      const wrapper = mountCard()
      // The cover wrapper has style with aspectRatio
      const coverWrapper = wrapper.find('[style*="aspect-ratio"]')
      expect(coverWrapper.exists()).toBe(true)
    })
  })

  // ── reading progress bar ──────────────────────────────────────────────────

  describe('reading progress bar', () => {
    it.each([
      { percentage: 98, status: 'read' as const },
      { percentage: 99.99974, status: 'read' as const },
    ])('uses the completed color at $percentage percent when status is $status', ({ percentage, status }) => {
      mockCardOverlays.value = ['progress-bar']
      const wrapper = mountCard({
        book: makeBook({
          files: [makeFile({ format: 'mp3' })],
          readingProgress: percentage,
          readStatus: makeReadStatus(status),
        }),
      })

      const progressBar = wrapper.get('[data-testid="reading-progress-bar"]')
      expect(progressBar.classes()).toContain('bg-green-500/80')
      expect(progressBar.classes()).not.toContain('bg-primary/70')
    })

    it('uses the in-progress color below 100 percent when status is not read', () => {
      mockCardOverlays.value = ['progress-bar']
      const wrapper = mountCard({
        book: makeBook({
          readingProgress: 99.99974,
          readStatus: makeReadStatus('reading'),
        }),
      })

      const progressBar = wrapper.get('[data-testid="reading-progress-bar"]')
      expect(progressBar.classes()).toContain('bg-primary/70')
      expect(progressBar.classes()).not.toContain('bg-green-500/80')
    })

    it('updates the color when the read status changes', async () => {
      mockCardOverlays.value = ['progress-bar']
      const book = makeBook({
        readingProgress: 99.99974,
        readStatus: makeReadStatus('reading'),
      })
      const wrapper = mountCard({ book })

      await wrapper.setProps({ book: { ...book, readStatus: makeReadStatus('read') } })

      const progressBar = wrapper.get('[data-testid="reading-progress-bar"]')
      expect(progressBar.classes()).toContain('bg-green-500/80')
      expect(progressBar.classes()).not.toContain('bg-primary/70')
    })
  })

  // ── send dialog ───────────────────────────────────────────────────────────

  describe('send email dialog', () => {
    it('shows send dialog when showSendDialog is triggered', async () => {
      mockHasPermission.mockReturnValue(true)
      const wrapper = mountCard()
      // The dialog is not shown initially
      expect(wrapper.find('[data-testid="send-dialog"]').exists()).toBe(false)
    })
  })

  // ── series position overlay ───────────────────────────────────────────────

  describe('series position overlay', () => {
    it('hides badge when series-position is not in cardOverlays', () => {
      mockCardOverlays.value = []
      const wrapper = mountCard({ book: makeBook({ seriesIndex: '3', seriesName: 'Dune' }) })
      expect(wrapper.text()).not.toContain('#3')
    })

    it('shows #3 badge when seriesIndex is 3 and overlay is enabled', () => {
      mockCardOverlays.value = ['series-position']
      const wrapper = mountCard({ book: makeBook({ seriesIndex: '3', seriesName: 'Dune' }) })
      expect(wrapper.text()).toContain('#3')
    })

    it('leaves the pointer to the cover, with no tooltip of its own', () => {
      mockCardOverlays.value = ['series-position']
      const wrapper = mountCard({ book: makeBook({ seriesIndex: '3', seriesName: 'Dune' }) })
      const badge = wrapper.get('[data-testid="card-series-position"]')
      expect(badge.classes()).not.toContain('pointer-events-auto')
      expect(wrapper.text()).not.toContain('Dune #3')
    })

    it('shows #1.5 badge when seriesIndex is 1.5', () => {
      mockCardOverlays.value = ['series-position']
      const wrapper = mountCard({ book: makeBook({ seriesIndex: '1.5', seriesName: 'Dune' }) })
      expect(wrapper.text()).toContain('#1.5')
    })

    it('preserves trailing zeros in exact series labels', () => {
      mockCardOverlays.value = ['series-position']
      const wrapper = mountCard({ book: makeBook({ seriesIndex: '3.0', seriesName: 'Dune' }) })
      expect(wrapper.text()).toContain('#3.0')
    })

    it('hides badge when seriesIndex is null even if overlay is enabled', () => {
      mockCardOverlays.value = ['series-position']
      const wrapper = mountCard({ book: makeBook({ seriesIndex: null, seriesName: 'Dune' }) })
      expect(wrapper.text()).not.toContain('#')
    })

    it('hides badge in selection mode', () => {
      mockCardOverlays.value = ['series-position']
      const wrapper = mountCard({ book: makeBook({ seriesIndex: '2', seriesName: 'Dune' }), selectionMode: true })
      expect(wrapper.text()).not.toContain('#2')
    })

    it('hides badge for missing books', () => {
      mockCardOverlays.value = ['series-position']
      const wrapper = mountCard({ book: makeBook({ seriesIndex: '2', seriesName: 'Dune', status: 'missing' }) })
      expect(wrapper.text()).not.toContain('#2')
    })

    it('shows the number when seriesName is null', () => {
      mockCardOverlays.value = ['series-position']
      const wrapper = mountCard({ book: makeBook({ seriesIndex: '3', seriesName: null }) })
      expect(wrapper.get('[data-testid="card-series-position"]').text()).toBe('#3')
    })

    it('names the unit of a classified position', () => {
      mockCardOverlays.value = ['series-position']

      expect(mountCard({ book: makeBook({ seriesIndex: '3', seriesName: 'Harbor', seriesUnit: 'volume' }) }).text()).toContain('Vol. 3')
      expect(mountCard({ book: makeBook({ seriesIndex: '84', seriesName: 'Harbor', seriesUnit: 'chapter' }) }).text()).toContain('Ch. 84')
      expect(mountCard({ book: makeBook({ seriesIndex: '12', seriesName: 'Night Warden', seriesUnit: 'issue' }) }).text()).toContain('#12')
    })

    it('keeps the bare number when the position has no unit', () => {
      mockCardOverlays.value = ['series-position']
      const wrapper = mountCard({ book: makeBook({ seriesIndex: '3', seriesName: 'Sprawl', seriesUnit: null }) })

      expect(wrapper.get('[data-testid="card-series-position"]').text()).toBe('#3')
      expect(wrapper.text()).not.toContain('Vol.')
    })

    it('puts the unit in the series name and position label', () => {
      mockCardOverlays.value = []
      mockCardInfoMode.value = 'below-cover'
      mockGridCardPrimaryLabel.value = 'series-title-position'
      const wrapper = mountCard({ book: makeBook({ seriesId: 42, seriesIndex: '84', seriesName: 'Harbor', seriesUnit: 'chapter' }), showLabel: true })

      expect(wrapper.get('[data-testid="grid-card-label-primary"]').text()).toBe('Harbor Ch. 84')
    })

    it('opens book details, not the reader, when the series badge is clicked', async () => {
      setTouchMode(false)
      mockCardOverlays.value = ['series-position']
      const wrapper = mountCard({ book: makeBook({ id: 42, seriesIndex: '3', seriesName: 'Dune' }) })
      await wrapper.get('[data-testid="card-series-position"]').trigger('click')
      expect(mockRouterPush).toHaveBeenCalledWith({ name: 'book-detail', params: { bookId: 42 } })
      expect(mockRouterPush).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'reader' }))
    })
  })
})
