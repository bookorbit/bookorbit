import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, reactive, ref, type PropType } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import type { BookCard, SeriesDetail, SeriesIssueGroup } from '@bookorbit/types'
import { activateI18nLocale } from '@/i18n'
import MagazineDetailView from './MagazineDetailView.vue'

const mocks = vi.hoisted(() => ({
  route: null as unknown as {
    name: string
    path: string
    fullPath: string
    params: Record<string, string>
    query: Record<string, unknown>
    matched: unknown[]
  },
  push: vi.fn<(to: unknown) => Promise<void>>(),
  replace: vi.fn<(to: unknown) => Promise<void>>(),
  fetchSeriesBooks: vi.fn<(id: number, options: Record<string, unknown>) => Promise<unknown>>(),
  fetchSeriesYears: vi.fn<(id: number, options: unknown) => Promise<unknown>>(),
  canEdit: true,
  editableLibrary: null as number | null,
  runDialog: vi.fn<(book: unknown, action: unknown) => void>(),
  booksChanged: null as null | (() => Promise<void>),
}))

vi.mock('vue-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue-router')>()),
  useRoute: () => mocks.route,
  useRouter: () => ({ push: mocks.push, replace: mocks.replace, resolve: () => ({ href: '/' }) }),
}))
vi.mock('@vueuse/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@vueuse/core')>()),
  useElementSize: () => ({ width: ref(1100), height: ref(500) }),
}))
vi.mock('../api/series', () => ({ fetchSeriesBooks: mocks.fetchSeriesBooks, fetchSeriesYears: mocks.fetchSeriesYears }))
vi.mock('@/features/book/composables/useRefreshOnBookChanges', () => ({
  useRefreshOnBookChanges: (refresh: () => Promise<void>) => (mocks.booksChanged = refresh),
}))
vi.mock('@/features/library/composables/useLibraries', () => ({
  useLibraries: () => ({ libraries: ref([{ id: 3, name: 'Other' }]), fetchLibraries: async () => undefined }),
}))
vi.mock('@/features/library/composables/useLibraryPermissions', () => ({
  useLibraryPermissions: () => ({
    hasLibraryPermission: (_permission: string, library: number) => mocks.canEdit && (mocks.editableLibrary ?? library) === library,
    hasPermissionInAnyLibrary: () => mocks.canEdit,
  }),
}))
vi.mock('../components/issue-dates/IssueDatesDialog.vue', () => ({
  __esModule: true,
  __isTeleport: false,
  __isKeepAlive: false,
  default: {
    name: 'IssueDatesDialog',
    props: ['open', 'seriesId', 'seriesName', 'libraryId'],
    emits: ['update:open', 'saved'],
    template: '<div v-if="open" data-testid="dates-dialog">{{ seriesName }} {{ seriesId }} {{ libraryId }}</div>',
  },
}))

const clientHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')!
beforeAll(() => Object.defineProperty(Element.prototype, 'clientHeight', { configurable: true, get: () => 800 }))
afterAll(() => Object.defineProperty(Element.prototype, 'clientHeight', clientHeight))

let shape: Record<string, { count: number; read: number }>
let info: Partial<SeriesDetail>

const group = (year: number | null, count: number, read: number) =>
  ({
    year,
    bookCount: count,
    readCount: read,
    specialCount: 0,
    first: null,
    last: null,
    next: null,
    covers: [],
    runs: [],
  }) as unknown as SeriesIssueGroup
const datedKeys = () =>
  Object.keys(shape)
    .filter((key) => key !== 'none')
    .sort((a, b) => Number(b) - Number(a))
const total = () => Object.values(shape).reduce((sum, { count }) => sum + count, 0)

function cards(year: string): BookCard[] {
  return Array.from({ length: shape[year]?.count ?? 0 }, (_, index) => ({
    id: (year === 'none' ? 9000 : Number(year)) * 100 + index,
    title: `${year} ${index}`,
    libraryId: 1,
    files: [],
    authors: [],
    hasCover: false,
    issue: { date: year === 'none' ? null : `${year}-01-01`, precision: 'month', number: String(index + 1), special: false },
  })) as unknown as BookCard[]
}

const CardStub = defineComponent({
  name: 'BookCoverCard',
  props: { book: { type: Object as PropType<BookCard>, required: true } },
  emits: ['action', 'update:book', 'status-change'],
  template: '<article>{{ book.title }}</article>',
})
const DialogsStub = defineComponent({
  name: 'SeriesBookDialogs',
  emits: ['deleted'],
  setup: (_, { expose }) => expose({ run: mocks.runDialog }),
  template: '<i />',
})

const components = { BookCoverCard: CardStub, SeriesBookDialogs: DialogsStub, SeriesCoverFan: true, SingleSortControl: true, LibraryMenuButton: true }

let unmount = () => {}

async function mountView() {
  const wrapper = mount(MagazineDetailView, { attachTo: document.body, global: { stubs: components } })
  unmount = () => wrapper.unmount()
  await settle()
  return wrapper
}

async function settle() {
  await flushPromises()
  await new Promise((resolve) => setTimeout(resolve, 80))
  await flushPromises()
}

type View = Awaited<ReturnType<typeof mountView>>
const openRows = (wrapper: View) =>
  wrapper
    .findAll('h3 button')
    .filter((button) => button.attributes('aria-expanded') === 'true')
    .map((button) => button.text())
const button = (wrapper: View, text: string) => wrapper.findAll('button').find((entry) => entry.text().startsWith(text))

afterEach(() => unmount())

beforeEach(async () => {
  localStorage.clear()
  vi.clearAllMocks()
  await activateI18nLocale('en')
  mocks.canEdit = true
  mocks.editableLibrary = null
  mocks.route = reactive({
    name: 'magazine-detail',
    path: '/magazines/5',
    fullPath: '/magazines/5',
    params: { seriesId: '5' },
    query: {},
    matched: [],
  })
  shape = { 1928: { count: 3, read: 1 }, 1927: { count: 2, read: 2 } }
  info = { kind: 'periodical', firstYear: 1927, lastYear: 1928 }
  mocks.fetchSeriesYears.mockImplementation(async () => ({
    years: datedKeys().map((year) => group(Number(year), shape[year]!.count, shape[year]!.read)),
    undated: shape.none ? { ...group(null, shape.none.count, shape.none.read), needAnswerCount: 1 } : null,
  }))
  mocks.fetchSeriesBooks.mockImplementation(async (_id, { year, page, size }) => {
    const all = year != null ? cards(String(year)) : [...datedKeys(), 'none'].flatMap(cards)
    return {
      items: all.slice(Number(page) * Number(size), (Number(page) + 1) * Number(size)),
      total: all.length,
      seriesInfo: { id: 5, name: 'Weekly', bookCount: total(), undatedCount: shape.none?.count ?? 0, readCount: 0, authors: [], ...info },
    }
  })
})

describe('MagazineDetailView', () => {
  it('shows the magazine with its newest year open', async () => {
    const wrapper = await mountView()
    expect(wrapper.get('h1').text()).toBe('Weekly')
    expect(wrapper.get('[data-testid="magazine-count"]').text()).toBe('5 issues · 1927-1928')
    expect(wrapper.text()).toContain('3 of 5 read (60%)')
    expect(openRows(wrapper)).toEqual(['1928'])
    expect(wrapper.findAll('article')).toHaveLength(3)
    expect(wrapper.text()).toContain('5 issues in 2 years')
  })

  it('opens and closes all years', async () => {
    const wrapper = await mountView()
    const toggle = wrapper.get('[data-testid="magazine-toggle-all"]')
    expect(toggle.text()).toBe('Open all')
    await toggle.trigger('click')
    await settle()
    expect(openRows(wrapper)).toEqual(['1928', '1927'])
    expect(toggle.text()).toBe('Close all')
    await toggle.trigger('click')
    expect(openRows(wrapper)).toEqual([])
  })

  it('moves a book series to its own page in place, with the query, and never shows it', async () => {
    info = {}
    mocks.route.query = { libraryId: '3' }
    const wrapper = await mountView()
    expect(mocks.replace).toHaveBeenCalledExactlyOnceWith({ name: 'series-detail', params: { seriesId: 5 }, query: { libraryId: '3' } })
    expect(wrapper.find('h1').exists()).toBe(false)
  })

  it('goes back where the reader came from, else to the magazines', async () => {
    const wrapper = await mountView()
    await button(wrapper, 'Back')!.trigger('click')
    expect(mocks.push).toHaveBeenLastCalledWith({ name: 'magazines' })
    mocks.route.query.from = '/library/3'
    window.history.pushState({}, '', '/')
    await button(wrapper, 'Back')!.trigger('click')
    expect(mocks.push).toHaveBeenLastCalledWith('/library/3')
  })

  it('lists a magazine without dates flat, with the dates window but no count to answer', async () => {
    shape = { none: { count: 4, read: 0 } }
    info = { kind: 'periodical' }
    const wrapper = await mountView()
    expect(wrapper.find('[data-testid="magazine-years"]').exists()).toBe(false)
    expect(wrapper.findAll('article')).toHaveLength(4)
    expect(wrapper.get('[data-testid="magazine-issue-dates"]').text()).toBe('Issue dates')
    expect(wrapper.find('[data-testid="magazine-group-by-year"]').exists()).toBe(false)
  })

  it('counts the undated issues on the button and reads the page again after dates were saved, rows left open', async () => {
    shape.none = { count: 2, read: 0 }
    const wrapper = await mountView()
    const dates = wrapper.get('[data-testid="magazine-issue-dates"]')
    expect(dates.text()).toContain('2 issues without a date')
    await wrapper.findAll('h3 button')[0]!.trigger('click')
    expect(openRows(wrapper)).toEqual(['No date', '1928'])

    expect(wrapper.find('[data-testid="dates-dialog"]').exists()).toBe(false)
    await dates.trigger('click')
    await vi.waitFor(() => expect(wrapper.get('[data-testid="dates-dialog"]').text()).toBe('Weekly 5'))

    shape = { 1928: { count: 4, read: 1 }, 1927: { count: 2, read: 2 }, none: { count: 1, read: 0 } }
    wrapper.getComponent({ name: 'IssueDatesDialog' }).vm.$emit('saved', { updated: 1, skippedLocked: 0, undatedCount: 1 })
    await settle()
    expect(openRows(wrapper)).toEqual(['No date', '1928'])
    expect(wrapper.findAll('article')).toHaveLength(5)
    expect(dates.text()).toContain('1 issue without a date')
  })

  it('offers a reader who cannot edit neither dates nor metadata', async () => {
    mocks.canEdit = false
    shape.none = { count: 2, read: 0 }
    const wrapper = await mountView()
    expect(button(wrapper, 'Issue dates')).toBeUndefined()
    expect(button(wrapper, 'Edit Metadata')).toBeUndefined()
  })

  it('updates the rows after a status change and after an issue was deleted', async () => {
    const wrapper = await mountView()
    shape[1928] = { count: 3, read: 2 }
    wrapper.getComponent(CardStub).vm.$emit('status-change', { status: 'read' })
    await settle()
    expect(wrapper.text()).toContain('4 of 5 read (80%)')

    const card = wrapper.getComponent(CardStub)
    card.vm.$emit('action', 'delete')
    expect(mocks.runDialog).toHaveBeenCalledWith(card.props('book'), 'delete')
    shape[1928] = { count: 2, read: 2 }
    wrapper.getComponent(DialogsStub).vm.$emit('deleted', 192800)
    await settle()
    expect(wrapper.get('[data-testid="magazine-count"]').text()).toContain('4 issues')
    expect(wrapper.findAll('article')).toHaveLength(2)
    expect(openRows(wrapper)).toEqual(['1928'])
  })

  it('follows changes made elsewhere, down to a year that lost its last issue', async () => {
    const wrapper = await mountView()
    shape = { 1927: { count: 2, read: 2 } }
    await mocks.booksChanged!()
    await settle()
    expect(openRows(wrapper)).toEqual(['1927'])
    expect(wrapper.text()).toContain('2 issues in 1 year')
  })

  it('says so when the chosen library has no issue of it', async () => {
    shape = {}
    mocks.route.query = { libraryId: '3' }
    const wrapper = await mountView()
    expect(mocks.fetchSeriesYears).toHaveBeenCalledWith(5, { libraryId: 3 })
    expect(wrapper.text()).toContain('No issues in this library')
    expect(wrapper.findComponent({ name: 'LibraryMenuButton' }).exists()).toBe(true)
  })

  it('offers to try again when the magazine does not load', async () => {
    mocks.fetchSeriesYears.mockRejectedValueOnce(new Error('500'))
    const wrapper = await mountView()
    expect(wrapper.get('[role="alert"]').text()).toContain("Couldn't load this magazine.")
    await button(wrapper, 'Retry')!.trigger('click')
    await settle()
    expect(wrapper.get('h1').text()).toBe('Weekly')
  })

  it('shows nothing of another library under the name of one that does not load', async () => {
    const wrapper = await mountView()
    mocks.fetchSeriesYears.mockRejectedValueOnce(new Error('500'))
    wrapper.findComponent({ name: 'LibraryMenuButton' }).vm.$emit('update:libraryId', 3)
    await settle()
    expect(wrapper.get('[role="alert"]').text()).toContain("Couldn't load this magazine.")
    expect(wrapper.find('h1').exists()).toBe(false)
    expect(openRows(wrapper)).toEqual([])
    expect(wrapper.findComponent({ name: 'LibraryMenuButton' }).exists()).toBe(true)

    await button(wrapper, 'Retry')!.trigger('click')
    await settle()
    expect(wrapper.get('h1').text()).toBe('Weekly')
    expect(openRows(wrapper)).toEqual(['1928'])
  })

  it('knows an address that is no magazine', async () => {
    mocks.route.params.seriesId = 'abc'
    const wrapper = await mountView()
    expect(wrapper.text()).toContain('Magazine not found')
    expect(mocks.fetchSeriesBooks).not.toHaveBeenCalled()
  })

  it('opens the editor on the first issue in the order on screen', async () => {
    const wrapper = await mountView()
    await wrapper.get('[data-testid="magazine-edit-metadata"]').trigger('click')
    await settle()
    expect(mocks.push).toHaveBeenLastCalledWith({ name: 'book-detail', params: { bookId: 192800 }, query: { tab: 'edit' } })
  })

  it('looks for an issue in the libraries the reader can edit when none on screen is in them', async () => {
    mocks.editableLibrary = 3
    const wrapper = await mountView()
    await wrapper.get('[data-testid="magazine-edit-metadata"]').trigger('click')
    await settle()
    expect(mocks.fetchSeriesBooks).toHaveBeenLastCalledWith(5, expect.objectContaining({ libraryId: 3, size: 1 }))
    expect(mocks.push).toHaveBeenLastCalledWith({ name: 'book-detail', params: { bookId: 192800 }, query: { tab: 'edit' } })
  })
})
