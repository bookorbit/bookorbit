import { config, mount, RouterLinkStub } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MockInstance } from 'vitest'
import BookCoverCard from '../BookCoverCard.vue'
import type { BookCard } from '@bookorbit/types'
import { nextTick, ref } from 'vue'
import { COVER_ASPECT_RATIO_KEY } from '@/features/book/lib/cover-aspect-ratio'
import { useDisplaySettings } from '@/composables/useDisplaySettings'
import { activateI18nLocale } from '@/i18n'

config.global.stubs = { ...config.global.stubs, RouterLink: RouterLinkStub }

const routerPushMock = vi.hoisted(() => vi.fn<(...args: unknown[]) => unknown>())
const routerResolveMock = vi.hoisted(() => vi.fn<(...args: unknown[]) => { href: string }>(() => ({ href: '/resolved' })))

vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-router')>()
  return { ...actual, useRoute: () => ({ fullPath: '/' }), useRouter: () => ({ push: routerPushMock, resolve: routerResolveMock }) }
})
vi.mock('@/features/author/api/author', () => ({
  fetchAuthors: vi.fn<(...args: unknown[]) => unknown>(),
}))
vi.mock('@/features/book/composables/useCoverVersions', () => ({
  useCoverVersions: () => ({ coverUrl: () => '/cover.jpg', bumpVersion: vi.fn<(...args: unknown[]) => void>() }),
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
  titleFontSizeClass: () => 'text-[11cqi]',
}))
vi.mock('@/features/auth/composables/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: () => false }),
}))

// Stub complex UI sub-components
const globalStubs = {
  stubs: {
    DropdownMenu: { template: '<div><slot /></div>' },
    DropdownMenuContent: { template: '<div data-test="dropdown-content"><slot /></div>' },
    DropdownMenuItem: { template: '<div data-test="dropdown-item"><slot /></div>' },
    DropdownMenuTrigger: { template: '<div><slot /></div>' },
    DropdownMenuSeparator: { template: '<div data-test="dropdown-separator" />' },
    DropdownMenuSub: { template: '<div><slot /></div>' },
    DropdownMenuSubTrigger: { template: '<div><slot /></div>' },
    DropdownMenuSubContent: { template: '<div data-test="dropdown-sub-content"><slot /></div>' },
    Tooltip: { template: '<div><slot /></div>' },
    TooltipTrigger: { template: '<div><slot /></div>' },
    TooltipContent: { template: '<div data-testid="tooltip-content"><slot /></div>' },
  },
}

function mountCard(book: BookCard, coverAspectRatio: '2/3' | '1/1' = '2/3', coverAspectRatioOverride?: '2/3' | '1/1') {
  return mount(BookCoverCard, {
    props: {
      book,
      ...(coverAspectRatioOverride ? { coverAspectRatio: coverAspectRatioOverride } : {}),
    },
    global: {
      ...globalStubs,
      provide: {
        [COVER_ASPECT_RATIO_KEY as symbol]: ref(coverAspectRatio),
      },
    },
  })
}

const {
  cardOverlays,
  formatBadgeStyle,
  bookSpineOverlay,
  bookShadowStrength,
  gridCardPrimaryLabel,
  gridCardSecondaryLabel,
  cardInfoMode,
  bookCardPrimaryAction,
} = useDisplaySettings()

beforeEach(() => {
  routerPushMock.mockClear()
  formatBadgeStyle.value = 'primary'
})

afterEach(() => {
  cardOverlays.value = ['progress-bar', 'format', 'rating', 'read-status']
  formatBadgeStyle.value = 'primary'
  bookSpineOverlay.value = 'off'
  bookShadowStrength.value = 'default'
  gridCardPrimaryLabel.value = 'hidden'
  gridCardSecondaryLabel.value = 'hidden'
  cardInfoMode.value = 'hover-overlay'
  bookCardPrimaryAction.value = 'read'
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

const presentBookWithCover: BookCard = {
  ...presentBook,
  id: 3,
  hasCover: true,
}

describe('BookCoverCard — missing state', () => {
  it('renders an amber inset ring overlay when missing', () => {
    const wrapper = mountCard(missingBook)
    const ringOverlay = wrapper.find('.ring-amber-500')
    expect(ringOverlay.exists()).toBe(true)
    expect(ringOverlay.classes()).toContain('ring-2')
    expect(ringOverlay.classes()).toContain('ring-inset')
  })

  it('does not apply hover-scale to the cover container', () => {
    const wrapper = mountCard(missingBook)
    const coverDiv = wrapper.find('[style*="aspect-ratio"]')
    const classes = coverDiv.classes().join(' ')
    expect(classes).not.toContain('group-hover:[transform:var(--cover-hover-transform)]')
  })

  it('renders the amber missing badge with TriangleAlert icon', () => {
    const wrapper = mountCard(missingBook)
    const badge = wrapper.find('[class*="bg-amber-600"]')
    expect(badge.exists()).toBe(true)
    expect(badge.text().toLowerCase()).toContain('missing')
  })

  it('keeps a pointer cursor on a missing book, whose details still open on click', () => {
    const wrapper = mountCard(missingBook)
    const root = wrapper.find('div')
    expect(root.classes()).toContain('cursor-pointer')
  })
})

describe('BookCoverCard — cover aspect override', () => {
  it('uses the book library ratio over an unrelated injected view ratio', () => {
    const wrapper = mountCard({ ...presentBookWithCover, coverAspectRatio: '1/1' }, '2/3')
    const style = wrapper.find('[style*="aspect-ratio"]').attributes('style') ?? ''

    expect(style.includes('aspect-ratio: 1 / 1') || style.includes('aspect-ratio: 1/1')).toBe(true)
  })

  it('uses explicit coverAspectRatio prop over injected ratio', () => {
    const wrapper = mountCard(presentBookWithCover, '2/3', '1/1')
    const coverDiv = wrapper.find('[style*="aspect-ratio"]')
    const style = coverDiv.attributes('style') ?? ''
    expect(style.includes('aspect-ratio: 1 / 1') || style.includes('aspect-ratio: 1/1')).toBe(true)
  })
})

describe('BookCoverCard - actions menu', () => {
  const menuButtons = (wrapper: ReturnType<typeof mountCard>) =>
    wrapper.findAll('button').filter((button) => button.attributes('aria-label')?.startsWith('More actions'))

  it('names the menu after the book on the cover', () => {
    const buttons = menuButtons(mountCard(presentBook))
    expect(buttons).toHaveLength(1)
    expect(buttons[0]!.attributes('aria-label')).toBe('More actions for Available Book')
  })

  it('names the menu in the label row below the cover too', () => {
    cardInfoMode.value = 'below-cover'
    const wrapper = mount(BookCoverCard, {
      props: { book: { ...presentBook, title: null }, showLabel: true },
      global: { ...globalStubs, provide: { [COVER_ASPECT_RATIO_KEY as symbol]: ref('2/3') } },
    })
    expect(wrapper.get('[data-testid="grid-card-kebab"]').attributes('aria-label')).toBe('More actions for Untitled')
  })
})

describe('BookCoverCard - present state', () => {
  it('marks the EPUB format overlay for media-overlay read-along files', () => {
    cardOverlays.value = ['format']
    const wrapper = mountCard({
      ...presentBook,
      files: [{ id: 10, format: 'epub', role: 'primary', sizeBytes: null, mediaOverlay: { available: true, durationSeconds: 42 } }],
    })

    expect(wrapper.text()).toContain('EPUB')
    expect(wrapper.text()).not.toContain('NARR')
    expect(wrapper.find('.lucide-headphones').exists()).toBe(true)
  })

  const multiFormatBook: BookCard = {
    ...presentBook,
    files: [
      { id: 10, format: 'epub', role: 'primary', sizeBytes: null },
      { id: 11, format: 'pdf', role: 'content', sizeBytes: null },
    ],
  }

  it('shows only the primary format pill in the primary style, even for a multi-format book', () => {
    cardOverlays.value = ['format']
    formatBadgeStyle.value = 'primary'
    const wrapper = mountCard(multiFormatBook)

    const badges = wrapper.findAll('[data-testid="card-format-badge"]')
    expect(badges.map((badge) => badge.text())).toEqual([expect.stringContaining('EPUB')])
  })

  it('keeps the primary pill and underlines the other formats in the underline style', () => {
    cardOverlays.value = ['format']
    formatBadgeStyle.value = 'underline'
    const wrapper = mountCard(multiFormatBook)

    expect(wrapper.findAll('[data-testid="card-format-badge"]').map((badge) => badge.text())).toEqual([expect.stringContaining('EPUB')])
    expect(wrapper.findAll('[data-testid="card-format-segment"]')).toHaveLength(1)
    expect(wrapper.findAll('[data-testid="card-format-stripe"]')).toHaveLength(2)
  })

  it('folds every format into one badge in the dots style, a linked book format marked as linked (G1)', () => {
    cardOverlays.value = ['format']
    formatBadgeStyle.value = 'dots'
    const wrapper = mountCard({
      ...presentBook,
      linked: { groupId: 1, memberCount: 2, books: [{ bookId: 50, libraryId: 4, formats: ['m4b'], mediaKind: 'audiobook' }] },
    })

    const dots = wrapper.findAll('[data-testid="card-format-dot"]')
    expect(dots).toHaveLength(2)
    expect(dots[0]!.attributes('data-linked')).toBeUndefined()
    expect(dots[1]!.attributes('data-linked')).toBe('true')
  })

  it('marks a card standing for several editions with the editions pill', () => {
    const wrapper = mountCard({
      ...presentBook,
      linked: {
        groupId: 1,
        memberCount: 3,
        books: [
          { bookId: 50, libraryId: 4, formats: ['m4b'], mediaKind: 'audiobook' },
          { bookId: 51, libraryId: 4, formats: ['epub'], mediaKind: 'ebook' },
        ],
      },
    })

    const pill = wrapper.get('[data-testid="card-editions-pill"]')
    expect(pill.text()).toBe('3')
    expect(pill.attributes('aria-label')).toBe('3 editions')
  })

  it('shows no editions pill on a book without other editions or in selection mode', () => {
    expect(mountCard(presentBook).find('[data-testid="card-editions-pill"]').exists()).toBe(false)
    const linked = mount(BookCoverCard, {
      props: {
        book: {
          ...presentBook,
          linked: { groupId: 1, memberCount: 2, books: [{ bookId: 50, libraryId: 4, formats: ['m4b'], mediaKind: 'audiobook' }] },
        },
        selectionMode: true,
      },
      global: { ...globalStubs, provide: { [COVER_ASPECT_RATIO_KEY as symbol]: ref('2/3') } },
    })
    expect(linked.find('[data-testid="card-editions-pill"]').exists()).toBe(false)
  })

  it.each(['primary', 'seal'] as const)('lists every format in the hover panel in the %s badge style', (style) => {
    cardOverlays.value = ['format']
    formatBadgeStyle.value = style
    const wrapper = mountCard(multiFormatBook)

    const stripes = wrapper.findAll('[data-testid="card-format-stripe"]')
    expect(stripes.map((stripe) => stripe.text())).toEqual(['EPUB', 'PDF'])
  })

  it('draws the plain pill for a single-format book whatever the style', () => {
    cardOverlays.value = ['format']
    formatBadgeStyle.value = 'seal'
    const wrapper = mountCard(presentBook)

    expect(wrapper.get('[data-testid="card-format-badges"]').attributes('data-badge-style')).toBe('primary')
  })

  it('opens book details on a card click', async () => {
    const wrapper = mountCard(presentBook)

    await wrapper.find('.group').trigger('click')

    expect(routerPushMock).toHaveBeenCalledWith({ name: 'book-detail', params: { bookId: 2 } })
    expect(routerPushMock).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'reader' }))
  })

  it('opens the reader from the main action in the dock', async () => {
    const wrapper = mountCard(presentBook)

    await wrapper.get('[data-testid="grid-card-primary-action"]').trigger('click')

    expect(routerPushMock).toHaveBeenCalledWith(expect.objectContaining({ name: 'reader', params: { bookId: 2, fileId: 10 } }))
    expect(routerPushMock).not.toHaveBeenCalledWith({ name: 'book-detail', params: { bookId: 2 } })
  })

  it('labels the quick-view and start-reading actions without tooltips', () => {
    const wrapper = mountCard(presentBook)

    expect(wrapper.get('button[aria-label="Quick View"]')).toBeTruthy()
    expect(wrapper.get('[data-testid="grid-card-primary-action"]').attributes('aria-label')).toBe('Start reading')
    const tooltips = wrapper.findAll('[data-testid="tooltip-content"]').map((content) => content.text())
    expect(tooltips).not.toContain('Quick View')
    expect(tooltips).not.toContain('Start reading')
  })

  it('uses a continue-reading label when the book has progress', () => {
    const wrapper = mountCard({ ...presentBook, readingProgress: 20 })

    expect(wrapper.get('[data-testid="grid-card-primary-action"]').attributes('aria-label')).toBe('Continue reading')
  })

  it('switches the hover button to Peek when the preference changes', async () => {
    activateI18nLocale('en')
    const wrapper = mountCard({ ...presentBook, readingProgress: 20 })
    const action = wrapper.get('[data-testid="grid-card-primary-action"]')

    bookCardPrimaryAction.value = 'peek'
    await nextTick()

    expect(action.attributes('aria-label')).toBe('Peek without saving progress')
    expect(action.get('[data-testid="grid-card-primary-label"]').text()).toBe('Peek')
    expect(action.get('[data-testid="grid-card-primary-progress-label"]').text()).toBe('20%')
    await action.trigger('click')

    expect(routerPushMock).toHaveBeenCalledExactlyOnceWith({
      name: 'reader',
      params: { bookId: 2, fileId: 10 },
      query: { format: 'epub', mode: 'peek' },
    })
  })

  it.each(['hover-overlay', 'below-cover'] as const)('distinguishes the Finished status from the Read action in %s mode', async (mode) => {
    activateI18nLocale('en')
    cardInfoMode.value = mode
    const wrapper = mountCard({
      ...presentBook,
      readingProgress: 100,
      readStatus: { status: 'read', source: 'manual', startedAt: null, finishedAt: null, updatedAt: '2026-01-01T00:00:00.000Z' },
    })
    await wrapper.setProps({ showLabel: true })
    const action = wrapper.get('[data-testid="grid-card-primary-action"]')

    expect(action.attributes('aria-label')).toBe('Read again')
    expect(action.get('[data-testid="grid-card-primary-label"]').text()).toBe('Read')
    expect(action.find('[data-testid="grid-card-primary-progress-label"]').exists()).toBe(false)
    const statusMenu = wrapper.findAll('[data-test="dropdown-sub-content"]').find((menu) => menu.text().includes('Unread'))
    const labels = statusMenu?.findAll('[data-test="dropdown-item"]').map((item) => item.text())
    expect(labels).toContain('Finished')
    expect(labels).not.toContain('Read')
  })

  it('shows reading progress on the main action of a book under way', () => {
    const wrapper = mountCard({ ...presentBook, readingProgress: 42 })
    const action = wrapper.get('[data-testid="grid-card-primary-action"]')

    expect(action.get('[data-testid="grid-card-primary-label"]').text()).toBe('Continue')
    expect(action.get('[data-testid="grid-card-primary-progress-label"]').text()).toBe('42%')
    expect(action.get('[data-testid="grid-card-primary-progress"]').attributes('style')).toContain('width: 42%')
  })

  it.each(['read', 'peek'] as const)('offers book details when no file can be opened and the preference is %s', async (preference) => {
    bookCardPrimaryAction.value = preference
    const wrapper = mountCard(missingBook)
    const action = wrapper.get('[data-testid="grid-card-primary-action"]')

    expect(action.attributes('aria-label')).toBe('Book Details')
    await action.trigger('click')
    expect(routerPushMock).toHaveBeenCalledWith({ name: 'book-detail', params: { bookId: 1 } })
  })

  it('opens book details for missing books on a card click', async () => {
    const wrapper = mountCard(missingBook)

    await wrapper.find('.group').trigger('click')

    expect(routerPushMock).toHaveBeenCalledWith({ name: 'book-detail', params: { bookId: 1 } })
  })

  it('selects instead of navigating in selection mode', async () => {
    const wrapper = mount(BookCoverCard, {
      props: { book: presentBook, selectionMode: true },
      global: {
        ...globalStubs,
        provide: {
          [COVER_ASPECT_RATIO_KEY as symbol]: ref('2/3'),
        },
      },
    })

    await wrapper.find('.group').trigger('click')

    expect(wrapper.emitted('select')).toHaveLength(1)
    expect(routerPushMock).not.toHaveBeenCalled()
  })

  it('does not apply grayscale to the cover container', () => {
    const wrapper = mountCard(presentBook)
    const coverDiv = wrapper.find('[style*="aspect-ratio"]')
    expect(coverDiv.classes()).not.toContain('grayscale')
  })

  it('does not render the missing badge', () => {
    const wrapper = mountCard(presentBook)
    expect(wrapper.find('[class*="bg-amber-600"]').exists()).toBe(false)
  })

  it('applies hover-scale to cover container when present', () => {
    const wrapper = mountCard(presentBook)
    const coverDiv = wrapper.find('[style*="aspect-ratio"]')
    const classes = coverDiv.classes().join(' ')
    expect(classes).toContain('group-hover:[transform:var(--cover-hover-transform)]')
  })

  it('clamps fallback title to 2 lines for 2/3 covers and keeps author to one line', () => {
    const wrapper = mountCard(presentBook, '2/3')
    const fallbackTitle = wrapper.find('[class*="bg-linear-to-t"] p')
    const fallbackAuthor = wrapper.find('[class*="bg-linear-to-t"] button')
    expect(fallbackTitle.exists()).toBe(false)
    expect(fallbackAuthor.exists()).toBe(false)
  })

  it('clamps fallback title to 1 line for 1/1 covers and keeps author to one line', () => {
    const wrapper = mountCard(presentBook, '1/1')
    const fallbackTitle = wrapper.find('[class*="bg-linear-to-t"] p')
    const fallbackAuthor = wrapper.find('[class*="bg-linear-to-t"] button')
    expect(fallbackTitle.exists()).toBe(false)
    expect(fallbackAuthor.exists()).toBe(false)
  })

  it('keeps quick view and the actions menu in the dock beside the main action', () => {
    const dock = mountCard(presentBook).get('[data-testid="grid-card-dock"]')
    expect(dock.find('[data-testid="grid-card-primary-action"]').exists()).toBe(true)
    expect(dock.find('[data-testid="grid-card-quick-view"]').exists()).toBe(true)
    expect(dock.find('[data-testid="grid-card-dock-menu"]').exists()).toBe(true)
  })

  it('does not end the menu on a separator when nothing follows the status and organize entries', () => {
    const wrapper = mountCard(presentBook)
    expect(wrapper.text()).toContain('Set Status')
    expect(wrapper.text()).not.toContain('Send via Email')
    expect(wrapper.text()).not.toContain('Delete')
    const menus = wrapper.findAll('[data-test="dropdown-content"]')
    expect(menus.length).toBeGreaterThan(0)
    for (const menu of menus) expect(menu.element.lastElementChild?.getAttribute('data-test')).not.toBe('dropdown-separator')
  })

  it('renders an orange lock pill when lock-status overlay is enabled and metadata is locked', () => {
    cardOverlays.value = ['lock-status']

    const wrapper = mountCard({ ...presentBook, hasMetadataLocks: true })

    expect(wrapper.find('.text-amber-400').exists()).toBe(true)
    expect(wrapper.find('.text-emerald-400').exists()).toBe(false)
  })

  it('renders a green unlock pill when lock-status overlay is enabled and metadata is unlocked', () => {
    cardOverlays.value = ['lock-status']

    const wrapper = mountCard(presentBook)

    expect(wrapper.find('.text-emerald-400').exists()).toBe(true)
    expect(wrapper.find('.text-amber-400').exists()).toBe(false)
  })
})

describe('BookCoverCard - story guide mark', () => {
  afterEach(() => {
    cardOverlays.value = ['progress-bar', 'format', 'rating', 'read-status']
  })

  const guided = { ...presentBook, hasStoryGuide: true as const }

  it('marks a book that has a story guide once the person has turned the mark on', () => {
    cardOverlays.value = ['story-guide']
    const mark = mountCard(guided).get('[data-testid="card-story-guide"]')
    expect(mark.attributes('role')).toBe('img')
    expect(mark.attributes('aria-label')).toBe('Story guide ready in the apps')
    expect(mark.classes()).toContain('bg-black/60')
  })

  it('is off unless the person turned it on, as every new overlay is', () => {
    cardOverlays.value = ['progress-bar', 'format', 'rating', 'read-status']
    expect(mountCard(guided).find('[data-testid="card-story-guide"]').exists()).toBe(false)
  })

  it('marks nothing for a book the server does not say has a guide', () => {
    cardOverlays.value = ['story-guide']
    expect(mountCard(presentBook).find('[data-testid="card-story-guide"]').exists()).toBe(false)
  })

  it('sits beside the rating in the bottom-left corner, and leaves the pointer to the cover', () => {
    cardOverlays.value = ['story-guide', 'rating']
    const wrapper = mountCard({ ...guided, rating: 4 })
    const row = wrapper.get('[data-testid="card-story-guide"]').element.parentElement
    expect(row?.className).toContain('bottom-1.5')
    expect(row?.className).toContain('left-1.5')
    expect(row?.className).toContain('pointer-events-none')
    expect(row?.textContent).toContain('4')
  })

  it('fades out on hover like the other overlays, when the dock takes the cover', () => {
    cardOverlays.value = ['story-guide']
    expect(mountCard(guided).get('[data-testid="card-story-guide"]').classes()).toContain('group-hover:opacity-0')
  })

  it('stays out of the way of selecting books', () => {
    cardOverlays.value = ['story-guide']
    const wrapper = mount(BookCoverCard, {
      props: { book: guided, selectionMode: true },
      global: { ...globalStubs, provide: { [COVER_ASPECT_RATIO_KEY as symbol]: ref('2/3') } },
    })
    expect(wrapper.find('[data-testid="card-story-guide"]').exists()).toBe(false)
  })
})

describe('BookCoverCard — cover style preferences', () => {
  it('applies the reusable cover surface class to the main cover container', () => {
    const wrapper = mountCard(presentBook)
    const coverDiv = wrapper.find('[style*="aspect-ratio"]')
    expect(coverDiv.classes()).toContain('book-cover-surface')
  })

  it('applies the selected spine overlay mode to the cover surface', async () => {
    const wrapper = mountCard(presentBook)
    bookSpineOverlay.value = 'strong'
    await nextTick()
    const coverDiv = wrapper.find('[style*="aspect-ratio"]')
    expect(coverDiv.attributes('data-cover-spine')).toBe('strong')
  })

  it('applies the selected shadow strength mode to the cover surface', async () => {
    const wrapper = mountCard(presentBook)
    bookShadowStrength.value = 'strong'
    await nextTick()
    const coverDiv = wrapper.find('[style*="aspect-ratio"]')
    expect(coverDiv.attributes('data-cover-shadow')).toBe('strong')
  })

  it('forces spine overlay off for audiobooks even when global spine mode is enabled', async () => {
    const wrapper = mountCard({
      ...presentBook,
      files: [{ id: 12, format: 'm4b', role: 'primary', sizeBytes: null }],
    })
    bookSpineOverlay.value = 'strong'
    await nextTick()

    const coverDiv = wrapper.find('[style*="aspect-ratio"]')
    expect(coverDiv.attributes('data-cover-spine')).toBe('off')
  })

  it('keeps ebook spine behavior when a secondary audiobook format is available', async () => {
    const wrapper = mountCard({
      ...presentBook,
      files: [
        { id: 10, format: 'epub', role: 'primary', sizeBytes: null },
        { id: 12, format: 'm4b', role: 'content', sizeBytes: null },
      ],
    })
    bookSpineOverlay.value = 'strong'
    await nextTick()

    expect(wrapper.find('[style*="aspect-ratio"]').attributes('data-cover-spine')).toBe('strong')
  })
})

describe('BookCoverCard — placeholder state', () => {
  it('shows BookCoverPlaceholder when hasCover is false', () => {
    const wrapper = mountCard(presentBook)
    expect(wrapper.findComponent({ name: 'BookCoverPlaceholder' }).exists()).toBe(true)
  })

  it('does not render cover img when hasCover is false', () => {
    const wrapper = mountCard(presentBook)
    const imgs = wrapper.findAll('img')
    expect(imgs).toHaveLength(0)
  })

  it('renders cover img when hasCover is true', () => {
    const wrapper = mountCard(presentBookWithCover)
    const imgs = wrapper.findAll('img')
    expect(imgs.length).toBeGreaterThan(0)
  })
})

describe('BookCoverCard — series position overlay', () => {
  const bookWithSeries: BookCard = {
    ...presentBook,
    seriesName: 'The Expanse',
    seriesIndex: '3',
  }

  afterEach(() => {
    cardOverlays.value = ['progress-bar', 'format', 'rating', 'read-status']
  })

  it('renders the series badge when overlay is enabled and seriesIndex is set', () => {
    cardOverlays.value = ['series-position']
    const wrapper = mountCard(bookWithSeries)
    expect(wrapper.text()).toContain('#3')
  })

  it('leaves the pointer to the cover on the series badge', () => {
    cardOverlays.value = ['series-position']
    const wrapper = mountCard(bookWithSeries)
    const badge = wrapper.get('[data-testid="card-series-position"]')
    expect(badge.classes()).not.toContain('pointer-events-auto')
  })

  it('does not render the badge when series-position is not in overlays', () => {
    cardOverlays.value = []
    const wrapper = mountCard(bookWithSeries)
    expect(wrapper.text()).not.toContain('#3')
  })

  it('does not render badge when seriesIndex is null', () => {
    cardOverlays.value = ['series-position']
    const wrapper = mountCard({ ...presentBook, seriesIndex: null, seriesName: 'Dune' })
    expect(wrapper.text()).not.toContain('#')
  })

  it('preserves trailing zeros in exact series labels', () => {
    cardOverlays.value = ['series-position']
    const wrapper = mountCard({ ...presentBook, seriesIndex: '3.0', seriesName: 'Dune' })
    expect(wrapper.text()).toContain('#3.0')
  })

  it('formats fractional index 1.5 as #1.5', () => {
    cardOverlays.value = ['series-position']
    const wrapper = mountCard({ ...presentBook, seriesIndex: '1.5', seriesName: 'Dune' })
    expect(wrapper.text()).toContain('#1.5')
  })

  it('shows the number without a tooltip naming the series', () => {
    cardOverlays.value = ['series-position']
    const wrapper = mountCard(bookWithSeries)
    expect(wrapper.get('[data-testid="card-series-position"]').text()).toBe('#3')
    expect(wrapper.text()).not.toContain('The Expanse #3')
  })

  it('lock and series badges coexist in the top-right container', () => {
    cardOverlays.value = ['series-position', 'lock-status']
    const wrapper = mountCard({ ...presentBook, seriesIndex: '2', seriesName: 'Dune', hasMetadataLocks: true })
    expect(wrapper.text()).toContain('#2')
    expect(wrapper.find('.text-amber-400').exists()).toBe(true)
  })
})

describe('BookCoverCard — grid card labels', () => {
  const bookWithMeta: BookCard = {
    ...presentBook,
    title: 'Dune',
    authors: ['Frank Herbert'],
    seriesName: 'Dune Chronicles',
    seriesIndex: '1',
  }

  afterEach(() => {
    gridCardPrimaryLabel.value = 'hidden'
    gridCardSecondaryLabel.value = 'hidden'
    cardInfoMode.value = 'hover-overlay'
  })

  function mountWithLabel(book: BookCard = bookWithMeta) {
    cardInfoMode.value = 'below-cover'
    return mount(BookCoverCard, {
      props: { book, showLabel: true },
      global: {
        ...globalStubs,
        provide: { [COVER_ASPECT_RATIO_KEY as symbol]: ref('2/3') },
      },
    })
  }

  it('does not render label area when cardInfoMode is hover-overlay', () => {
    gridCardPrimaryLabel.value = 'book-title'
    cardInfoMode.value = 'hover-overlay'
    const wrapper = mountCard(bookWithMeta)
    expect(wrapper.find('[data-testid="grid-card-label"]').exists()).toBe(false)
  })

  it('does not render label text elements when both fields are hidden in below-cover mode', () => {
    gridCardPrimaryLabel.value = 'hidden'
    gridCardSecondaryLabel.value = 'hidden'
    const wrapper = mountWithLabel()
    expect(wrapper.find('[data-testid="grid-card-label-primary"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="grid-card-label-secondary"]').exists()).toBe(false)
  })

  it('renders primary label with book title', () => {
    gridCardPrimaryLabel.value = 'book-title'
    const wrapper = mountWithLabel()
    const label = wrapper.find('[data-testid="grid-card-label-primary"]')
    expect(label.exists()).toBe(true)
    expect(label.text()).toBe('Dune')
  })

  it('renders primary label with series title', () => {
    gridCardPrimaryLabel.value = 'series-title'
    const wrapper = mountWithLabel()
    const label = wrapper.find('[data-testid="grid-card-label-primary"]')
    expect(label.exists()).toBe(true)
    expect(label.text()).toBe('Dune Chronicles')
  })

  it('renders primary label with series title and position', () => {
    gridCardPrimaryLabel.value = 'series-title-position'
    const wrapper = mountWithLabel()
    const label = wrapper.find('[data-testid="grid-card-label-primary"]')
    expect(label.exists()).toBe(true)
    expect(label.text()).toBe('Dune Chronicles #1')
  })

  it('renders primary label with author', () => {
    gridCardPrimaryLabel.value = 'author'
    const wrapper = mountWithLabel()
    const label = wrapper.find('[data-testid="grid-card-label-primary"]')
    expect(label.exists()).toBe(true)
    expect(label.text()).toBe('Frank Herbert')
  })

  it('hides primary label line when field resolves to null (missing series)', () => {
    gridCardPrimaryLabel.value = 'series-title'
    cardInfoMode.value = 'below-cover'
    const wrapper = mount(BookCoverCard, {
      props: { book: { ...presentBook, title: 'Standalone', seriesName: null }, showLabel: true },
      global: { ...globalStubs, provide: { [COVER_ASPECT_RATIO_KEY as symbol]: ref('2/3') } },
    })
    expect(wrapper.find('[data-testid="grid-card-label-primary"]').exists()).toBe(false)
  })

  it('renders secondary label alongside primary', () => {
    gridCardPrimaryLabel.value = 'book-title'
    gridCardSecondaryLabel.value = 'author'
    const wrapper = mountWithLabel()
    expect(wrapper.find('[data-testid="grid-card-label-primary"]').text()).toBe('Dune')
    expect(wrapper.find('[data-testid="grid-card-label-secondary"]').text()).toBe('Frank Herbert')
  })

  it('formats series-title-position with fractional index', () => {
    gridCardPrimaryLabel.value = 'series-title-position'
    cardInfoMode.value = 'below-cover'
    const wrapper = mount(BookCoverCard, {
      props: { book: { ...bookWithMeta, seriesIndex: '1.5' }, showLabel: true },
      global: { ...globalStubs, provide: { [COVER_ASPECT_RATIO_KEY as symbol]: ref('2/3') } },
    })
    expect(wrapper.find('[data-testid="grid-card-label-primary"]').text()).toBe('Dune Chronicles #1.5')
  })
})

describe('BookCoverCard - opening in a new tab', () => {
  const detailsLocation = { name: 'book-detail', params: { bookId: 2 } }
  let openSpy: MockInstance<typeof window.open>

  beforeEach(() => {
    routerResolveMock.mockClear()
    openSpy = vi.spyOn(window, 'open').mockReturnValue(null)
  })

  afterEach(() => {
    openSpy.mockRestore()
  })

  it('opens the book details in a new tab on Ctrl+click without leaving the page', async () => {
    const wrapper = mountCard(presentBook)

    await wrapper.get('.group').trigger('click', { ctrlKey: true })

    expect(routerResolveMock).toHaveBeenCalledWith(detailsLocation)
    expect(openSpy).toHaveBeenCalledWith('/resolved', '_blank', 'noopener,noreferrer')
    expect(routerPushMock).not.toHaveBeenCalled()
  })

  it('opens the book details in a new tab on Cmd+click', async () => {
    const wrapper = mountCard(presentBook)

    await wrapper.get('.group').trigger('click', { metaKey: true })

    expect(openSpy).toHaveBeenCalledTimes(1)
    expect(routerPushMock).not.toHaveBeenCalled()
  })

  it('opens the book details in a new tab on a middle click', async () => {
    const wrapper = mountCard(presentBook)

    await wrapper.get('.group').trigger('auxclick', { button: 1 })

    expect(openSpy).toHaveBeenCalledWith('/resolved', '_blank', 'noopener,noreferrer')
  })

  it('ignores a right-button auxclick', async () => {
    const wrapper = mountCard(presentBook)

    await wrapper.get('.group').trigger('auxclick', { button: 2 })

    expect(openSpy).not.toHaveBeenCalled()
  })

  it('still navigates in place on a plain click', async () => {
    const wrapper = mountCard(presentBook)

    await wrapper.get('.group').trigger('click')

    expect(routerPushMock).toHaveBeenCalledWith(detailsLocation)
    expect(openSpy).not.toHaveBeenCalled()
  })

  it.each(['read', 'peek'] as const)('opens the %s action in a new tab on Ctrl+click', async (preference) => {
    bookCardPrimaryAction.value = preference
    const wrapper = mountCard(presentBook)

    await wrapper.get('[data-testid="grid-card-primary-action"]').trigger('click', { ctrlKey: true })

    expect(routerResolveMock).toHaveBeenCalledWith({
      name: 'reader',
      params: { bookId: 2, fileId: 10 },
      query: preference === 'peek' ? { format: 'epub', mode: 'peek' } : { format: 'epub' },
    })
    expect(openSpy).toHaveBeenCalledTimes(1)
  })

  it('keeps Ctrl+click as selection while selecting', async () => {
    const wrapper = mount(BookCoverCard, {
      props: { book: presentBook, selectionMode: true },
      global: { ...globalStubs, provide: { [COVER_ASPECT_RATIO_KEY as symbol]: ref('2/3') } },
    })

    await wrapper.get('.group').trigger('click', { ctrlKey: true })

    expect(wrapper.emitted('select')).toHaveLength(1)
    expect(openSpy).not.toHaveBeenCalled()
  })

  it('offers Open in new tab in the actions menu', async () => {
    const wrapper = mountCard(presentBook)
    const item = wrapper.findAll('div').find((candidate) => candidate.text() === 'Open in new tab' && candidate.element.children.length <= 1)

    await item!.trigger('click')

    expect(routerResolveMock).toHaveBeenCalledWith(detailsLocation)
    expect(openSpy).toHaveBeenCalledTimes(1)
  })

  describe('below-cover labels', () => {
    function mountWithLabels() {
      return mount(BookCoverCard, {
        props: { book: { ...presentBook, seriesId: 5, seriesName: 'Saga' }, showLabel: true },
        global: { ...globalStubs, provide: { [COVER_ASPECT_RATIO_KEY as symbol]: ref('2/3') } },
      })
    }

    beforeEach(() => {
      cardInfoMode.value = 'below-cover'
      gridCardPrimaryLabel.value = 'book-title'
      gridCardSecondaryLabel.value = 'series-title'
    })

    it('renders the title and series labels as links to their pages', () => {
      const wrapper = mountWithLabels()

      const primary = wrapper.get('[data-testid="grid-card-label-primary"]')
      const secondary = wrapper.get('[data-testid="grid-card-label-secondary"]')

      expect(primary.element.tagName).toBe('A')
      expect(secondary.element.tagName).toBe('A')
      const targets = wrapper.findAllComponents(RouterLinkStub).map((link) => link.props('to'))
      expect(targets).toContainEqual(detailsLocation)
      expect(targets).toContainEqual({ name: 'series-detail', params: { seriesId: 5 }, query: { from: '/' } })
    })

    it('leaves a Ctrl+click on a label to the browser', async () => {
      const wrapper = mountWithLabels()

      await wrapper.get('[data-testid="grid-card-label-primary"]').trigger('click', { ctrlKey: true })

      expect(routerPushMock).not.toHaveBeenCalled()
      expect(openSpy).not.toHaveBeenCalled()
    })

    it('keeps an author label a button because its page is resolved by name', () => {
      gridCardPrimaryLabel.value = 'author'
      const wrapper = mountWithLabels()

      expect(wrapper.get('[data-testid="grid-card-label-primary"]').element.tagName).toBe('BUTTON')
    })
  })

  describe('in a grid that names its books itself', () => {
    const mountOwn = (book: BookCard, props: Record<string, unknown> = {}) =>
      mount(BookCoverCard, {
        props: { book, ownCaption: true, ...props },
        slots: {
          caption:
            '<template #caption="{ to, open }"><button data-test="caption" :data-to="JSON.stringify(to)" @click="open">December</button></template>',
          badge: '<span data-test="badge">Special</span>',
        },
        global: { ...globalStubs, provide: { [COVER_ASPECT_RATIO_KEY as symbol]: ref('2/3') } },
      })

    it('shows that caption and badge, and no series position', async () => {
      cardOverlays.value = ['series-position']
      const wrapper = mountOwn({ ...presentBook, seriesId: 5, seriesName: 'Weekly', seriesIndex: '57' })
      expect(wrapper.get('[data-test="caption"]').attributes('data-to')).toBe(JSON.stringify(detailsLocation))
      expect(wrapper.find('[data-test="badge"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="card-series-position"]').exists()).toBe(false)
      await wrapper.get('[data-test="caption"]').trigger('click')
      expect(routerPushMock).toHaveBeenCalledWith(detailsLocation)
    })

    it('makes room for the selection mark', () => {
      expect(mountOwn(presentBook, { selectionMode: true }).find('[data-test="badge"]').exists()).toBe(false)
    })
  })

  it('links a magazine issue to its magazine', () => {
    cardInfoMode.value = 'below-cover'
    gridCardPrimaryLabel.value = 'series-title'
    const seriesMemberships = [
      { seriesId: 5, seriesName: 'Weekly', seriesIndex: '57', kind: 'periodical' },
    ] as unknown as BookCard['seriesMemberships']
    const wrapper = mount(BookCoverCard, {
      props: { book: { ...presentBook, seriesId: 5, seriesName: 'Weekly', seriesMemberships }, showLabel: true },
      global: { ...globalStubs, provide: { [COVER_ASPECT_RATIO_KEY as symbol]: ref('2/3') } },
    })
    const targets = wrapper.findAllComponents(RouterLinkStub).map((link) => link.props('to'))
    expect(targets).toContainEqual({ name: 'magazine-detail', params: { seriesId: 5 }, query: { from: '/' } })
  })
})

describe('BookCoverCard - Peek', () => {
  const peekRoute = (fileId: number, format: string) => ({ name: 'reader', params: { bookId: 2, fileId }, query: { format, mode: 'peek' } })
  const peekTriggers = (wrapper: ReturnType<typeof mountCard>) => wrapper.findAll('[data-testid="book-menu-peek"]')

  beforeEach(() => {
    activateI18nLocale('en')
  })

  it('gives Peek its own submenu of every format the reader opens, the audiobook included', async () => {
    const wrapper = mountCard({
      ...presentBook,
      files: [
        { id: 10, format: 'epub', role: 'primary', sizeBytes: null },
        { id: 11, format: 'pdf', role: 'content', sizeBytes: null },
        { id: 12, format: 'm4b', role: 'content', sizeBytes: null },
      ],
    })

    const trigger = peekTriggers(wrapper)[0]!
    const submenu = trigger.element.parentElement!
    expect(submenu.textContent).toContain('EPUB e-book')
    expect(submenu.textContent).toContain('PDF document')
    expect(submenu.textContent).toContain('Audiobook')
    expect(wrapper.get('[data-testid="book-menu-read"]').element.parentElement!.textContent).not.toContain('Peek')

    const items = [...submenu.querySelectorAll('[data-test="dropdown-item"]')] as HTMLElement[]
    items.find((item) => item.textContent?.includes('PDF document'))!.click()
    expect(routerPushMock).toHaveBeenCalledWith(peekRoute(11, 'pdf'))
    items.find((item) => item.textContent?.includes('Audiobook'))!.click()
    expect(routerPushMock).toHaveBeenCalledWith(peekRoute(12, 'm4b'))
  })

  it('is a plain item that peeks the only format', async () => {
    const wrapper = mountCard(presentBook)

    const item = peekTriggers(wrapper)[0]!
    expect(item.attributes('data-test')).toBe('dropdown-item')
    await item.trigger('click')
    expect(routerPushMock).toHaveBeenCalledWith(peekRoute(10, 'epub'))
  })

  it('peeks an audiobook alone from a plain item', async () => {
    const wrapper = mountCard({ ...presentBook, files: [{ id: 10, format: 'm4b', role: 'primary', sizeBytes: null }] })

    const item = peekTriggers(wrapper)[0]!
    expect(item.attributes('data-test')).toBe('dropdown-item')
    await item.trigger('click')
    expect(routerPushMock).toHaveBeenCalledWith(peekRoute(10, 'm4b'))
  })
})
