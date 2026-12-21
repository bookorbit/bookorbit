import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, shallowMount, type VueWrapper } from '@vue/test-utils'
import { computed, defineComponent, h, nextTick, reactive, ref, toValue, type MaybeRefOrGetter } from 'vue'
import type { PdfReaderSettings } from '@bookorbit/types'
import type { PdfBookmarkToggle, PdfPageBookmark } from '../composables/usePdfBookmarks'

type StageEventName = 'onPageChanged' | 'onZoomChanged' | 'onSettingsChanged'
type ZoomEvent = { level: number; previousLevel: number; mode: string }
type ZoomSetting = { mode: string } | { level: number }

const mocks = vi.hoisted(() => ({
  listeners: {} as Partial<Record<'onPageChanged' | 'onZoomChanged' | 'onSettingsChanged', (event: unknown) => void>>,
  currentPages: [0] as number[],
  goToPage: vi.fn<(page: number, options?: { behavior?: string }) => void>(),
  nextPage: vi.fn<() => void>(),
  previousPage: vi.fn<(options?: { arrivalAlign?: { y?: string } }) => void>(),
  scrollBy: vi.fn<(options: { top?: number }) => void>(),
  zoomTo: vi.fn<(level: number) => void>(),
  toastError: vi.fn<(message: string) => void>(),
  bookmarkLoad: vi.fn<() => Promise<void>>(),
  bookmarkToggleVisible: vi.fn<(title: string) => Promise<PdfBookmarkToggle>>(),
  bookmarkUpdate: vi.fn<(id: number, title: string, note: string | null) => Promise<boolean>>(),
  bookmarkRemove: vi.fn<(id: number) => Promise<boolean>>(),
  bookmarkOptions: undefined as
    { bookId: MaybeRefOrGetter<number>; fileId: MaybeRefOrGetter<number>; visiblePages: MaybeRefOrGetter<readonly number[]> } | undefined,
}))

const bookmarkState = {
  bookmarks: ref<PdfPageBookmark[]>([]),
  loading: ref(false),
  loadError: ref(false),
  currentBookmarked: ref(false),
}

const document = reactive({ status: 'loading', pageCount: 10 })
const pages = ref<{ label: string | null }[]>([])
const stageState = {
  zoomLevel: ref(1),
  zoomMode: ref('fit-page'),
  currentPageIndex: ref(0),
  pageCount: ref(10),
  viewRotation: ref(0),
}

const scrollMetrics = { scrollTop: ref(0), scrollHeight: ref(0), clientHeight: ref(0), scrollableY: ref(false) }

const stageSettings = { zoom: { mode: 'fit-page' } as ZoomSetting }

const stage = {
  goToPage: mocks.goToPage,
  nextPage: mocks.nextPage,
  previousPage: mocks.previousPage,
  scrollBy: mocks.scrollBy,
  zoomTo: mocks.zoomTo,
  getSettings: () => stageSettings,
  listCurrentPages: () => mocks.currentPages.map((index) => ({ index })),
}

vi.mock('@embedpdf/vue/stage', () => ({
  useStage: () => stage,
  useStageState: () => stageState,
  useScrollMetrics: () => scrollMetrics,
  useStageEvent: (select: (capability: Record<StageEventName, StageEventName>) => StageEventName, handler: (event: unknown) => void) => {
    const name = select({ onPageChanged: 'onPageChanged', onZoomChanged: 'onZoomChanged', onSettingsChanged: 'onSettingsChanged' })
    mocks.listeners[name] = handler
  },
}))

vi.mock('@embedpdf/vue/runtime', () => ({
  DocumentGate: defineComponent({
    name: 'DocumentGate',
    setup:
      (_, { slots }) =>
      () =>
        h('div', slots.default?.()),
  }),
  useDocument: (select: (value: typeof document) => unknown) => computed(() => select(document)),
  usePageList: () => pages,
}))

vi.mock('@embedpdf/vue/selection', () => ({
  SelectionMenu: defineComponent({
    name: 'SelectionMenu',
    setup:
      (_, { slots }) =>
      () =>
        h('div', slots.default?.()),
  }),
}))

vi.mock('../composables/usePdfInteractionMode', () => ({
  usePdfInteractionMode: () => ({ isPanning: ref(false), togglePan: vi.fn<() => void>(), activateTextSelection: vi.fn<() => void>() }),
}))
const fullscreen = ref(false)
vi.mock('../../shared/composables/useFullscreen', () => ({
  useFullscreen: () => ({ isFullscreen: fullscreen, isFullscreenSupported: ref(false), toggleFullscreen: vi.fn<() => void>() }),
}))
vi.mock('../composables/usePdfHighlights', () => ({
  usePdfHighlights: () => ({
    annotations: ref([]),
    loadError: ref(null),
    loading: ref(false),
    loadingMore: ref(false),
    hasMore: ref(false),
    popupVisible: ref(false),
    selectedText: ref(''),
    overlappingAnnotationId: ref(null),
    isSaving: ref(false),
    showNoteDialog: ref(false),
    noteText: ref(''),
  }),
}))

vi.mock('../composables/usePdfBookmarks', () => ({
  usePdfBookmarks: (options: typeof mocks.bookmarkOptions) => {
    mocks.bookmarkOptions = options
    return {
      ...bookmarkState,
      load: mocks.bookmarkLoad,
      toggleVisible: mocks.bookmarkToggleVisible,
      update: mocks.bookmarkUpdate,
      remove: mocks.bookmarkRemove,
    }
  },
}))
vi.mock('vue-sonner', () => ({ toast: { error: mocks.toastError } }))

const { default: PdfReaderContent } = await import('../components/PdfReaderContent.vue')

const settings: PdfReaderSettings = { scrollMode: 'page', spread: 'none', zoomMode: 'fit-page', customScale: 1, rotation: 0 }

const ToolbarStub = defineComponent({
  name: 'PdfReaderToolbar',
  props: { pageLabel: String, bookmarked: Boolean },
  setup:
    (_, { slots }) =>
    () =>
      h('div', slots.settings?.()),
})

const mounted: VueWrapper[] = []

function mountContent(initialPage: number | null, initialPercentage?: number) {
  const wrapper = shallowMount(PdfReaderContent, {
    props: { bookId: 42, fileId: 101, initialPage, initialPercentage, settings },
    global: { stubs: { PdfReaderToolbar: ToolbarStub } },
  })
  mounted.push(wrapper)
  return wrapper
}

function turnTo(...pageIndexes: number[]) {
  mocks.currentPages = pageIndexes
  stageState.currentPageIndex.value = pageIndexes[0] ?? 0
  mocks.listeners.onPageChanged?.({ pageIndex: pageIndexes[0] ?? 0 })
}

function zoom(event: ZoomEvent) {
  mocks.listeners.onZoomChanged?.(event)
}

// The Stage reports a settings change synchronously, from inside the call that made it.
function changeSettings(patch: { zoom?: ZoomSetting; padding?: number }) {
  const changedKeys = Object.keys(patch).filter((key) => key !== 'zoom' || JSON.stringify(patch.zoom) !== JSON.stringify(stageSettings.zoom))
  if (patch.zoom) stageSettings.zoom = patch.zoom
  if (changedKeys.length) mocks.listeners.onSettingsChanged?.({ settings: { ...stageSettings }, changedKeys })
}

// `document` is the mocked PDF document in this file, so the page comes from `window`.
const page = window.document

function press(key: string, init: KeyboardEventInit = {}, target: HTMLElement = page.body) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

describe('PdfReaderContent', () => {
  afterEach(() => {
    for (const wrapper of mounted.splice(0)) wrapper.unmount()
    vi.unstubAllGlobals()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn<() => void>(), removeEventListener: vi.fn<() => void>() }))
    mocks.listeners = {}
    mocks.bookmarkOptions = undefined
    fullscreen.value = false
    mocks.bookmarkLoad.mockResolvedValue(undefined)
    mocks.bookmarkToggleVisible.mockResolvedValue({ action: 'add', ok: true })
    mocks.bookmarkUpdate.mockResolvedValue(true)
    mocks.bookmarkRemove.mockResolvedValue(true)
    bookmarkState.bookmarks.value = []
    bookmarkState.loading.value = false
    bookmarkState.loadError.value = false
    bookmarkState.currentBookmarked.value = false
    mocks.currentPages = [0]
    document.status = 'ready'
    document.pageCount = 10
    pages.value = []
    stageState.pageCount.value = 10
    stageState.currentPageIndex.value = 0
    stageSettings.zoom = { mode: 'fit-page' }
    scrollMetrics.scrollTop.value = 0
    scrollMetrics.scrollHeight.value = 0
    scrollMetrics.clientHeight.value = 0
    scrollMetrics.scrollableY.value = false
    mocks.zoomTo.mockImplementation((level) => changeSettings({ zoom: { level } }))
  })

  it.each([
    { initialPage: null, percentage: 37.5, expected: 4 },
    { initialPage: null, percentage: 100, expected: 10 },
    { initialPage: null, percentage: 0.4, expected: 1 },
    { initialPage: null, percentage: 0, expected: 1 },
    { initialPage: 3, percentage: 90, expected: 3 },
    { initialPage: 25, percentage: 10, expected: 10 },
  ])('opens $initialPage / $percentage% of 10 pages at page $expected', ({ initialPage, percentage, expected }) => {
    mountContent(initialPage, percentage)

    // Page 1 is where the document already opens, so the reader only navigates for a later page.
    expect((mocks.goToPage.mock.calls[0]?.[0] ?? 0) + 1).toBe(expected)
    expect(mocks.goToPage.mock.calls.length).toBeLessThanOrEqual(1)
  })

  it('restores the opening page without animating once the document is ready', async () => {
    document.status = 'loading'
    mountContent(7)
    expect(mocks.goToPage).not.toHaveBeenCalled()

    document.status = 'ready'
    await nextTick()

    expect(mocks.goToPage).toHaveBeenCalledExactlyOnceWith(6, { behavior: 'instant' })
  })

  it('keeps a single loader over the toolbar until the viewport presents the saved page', async () => {
    document.status = 'loading'
    const wrapper = shallowMount(PdfReaderContent, {
      props: { bookId: 42, fileId: 101, initialPage: 7, settings },
      global: { stubs: { PdfReaderToolbar: ToolbarStub, DocumentGate: false } },
    })
    mounted.push(wrapper)
    expect(wrapper.findComponent(ToolbarStub).exists()).toBe(false)
    expect(wrapper.findComponent({ name: 'PdfLoading' }).exists()).toBe(true)
    document.status = 'ready'
    await nextTick()
    expect(wrapper.getComponent(ToolbarStub).attributes('inert')).toBeDefined()
    wrapper.getComponent({ name: 'PdfDocumentViewport' }).vm.$emit('presented')
    await nextTick()
    expect(wrapper.findComponent({ name: 'PdfLoading' }).exists()).toBe(false)
    expect(wrapper.getComponent(ToolbarStub).attributes('inert')).toBeUndefined()
  })

  it.each(['locked', 'error'])('allows the %s document prompt through the loading state', (status) => {
    document.status = status
    const wrapper = mountContent(1)
    expect(wrapper.findComponent({ name: 'PdfLoading' }).exists()).toBe(false)
    expect(wrapper.findComponent(ToolbarStub).exists()).toBe(false)
  })

  it('marks the opening page as restored and later turns as moves', () => {
    const wrapper = mountContent(null, 37.5)
    turnTo(3)
    turnTo(4)

    expect(wrapper.emitted('pageChange')).toEqual([
      [4, 10, true],
      [5, 10, false],
    ])
  })

  it('reports the last page of a spread as the reading position', () => {
    const wrapper = mountContent(1)
    turnTo(0)
    turnTo(1, 2)

    expect(wrapper.emitted('pageChange')?.at(-1)).toEqual([3, 10, false])
  })

  it('passes PDF labels to the toolbar while emitting physical page numbers', async () => {
    const wrapper = mountContent(1)
    const toolbar = wrapper.findComponent(ToolbarStub)
    pages.value = [{ label: 'i' }, { label: null }, { label: '24' }, { label: '4' }]
    await nextTick()
    expect(toolbar.props('pageLabel')).toBe('i')

    turnTo(1, 2)
    await nextTick()
    expect(toolbar.props('pageLabel')).toBe('2–24')
    expect(wrapper.emitted('pageChange')?.at(-1)).toEqual([3, 10, false])

    turnTo(3)
    await nextTick()
    expect(toolbar.props('pageLabel')).toBeNull()
  })

  it('saves a level as a custom scale and a fit mode as the mode, ignoring the saved mode and other settings', () => {
    const wrapper = mountContent(1)

    changeSettings({ zoom: { level: 1.5 } })
    changeSettings({ zoom: { mode: 'fit-width' } })
    changeSettings({ zoom: { mode: 'fit-page' } })
    changeSettings({ padding: 4 })

    expect(wrapper.emitted('settingsChange')).toEqual([[{ zoomMode: 'custom', customScale: 1.5 }], [{ zoomMode: 'fit-width' }]])
  })

  it('saves a step zoom out of a fit mode, which the zoom event still names as the fit mode', () => {
    const wrapper = mountContent(1)

    zoom({ level: 1.25, previousLevel: 1.08, mode: 'fit-page' })
    expect(wrapper.emitted('settingsChange')).toBeUndefined()

    changeSettings({ zoom: { level: 1.25 } })
    expect(wrapper.emitted('settingsChange')).toEqual([[{ zoomMode: 'custom', customScale: 1.25 }]])
  })

  it('saves a slider zoom once when it is committed, not while it previews', () => {
    const wrapper = mountContent(1)
    const panel = wrapper.findComponent({ name: 'PdfReaderSettingsPanel' })

    panel.vm.$emit('previewZoom', 1.75)
    expect(wrapper.emitted('settingsChange')).toBeUndefined()

    panel.vm.$emit('setZoom', 'custom', 1.75)
    expect(mocks.zoomTo).toHaveBeenLastCalledWith(1.75)
    expect(wrapper.emitted('settingsChange')).toEqual([[{ zoomMode: 'custom', customScale: 1.75 }]])
  })

  describe('page bookmarks', () => {
    function makeBookmark(id: number, pageIndex: number, overrides: Partial<PdfPageBookmark> = {}): PdfPageBookmark {
      return {
        id,
        bookId: 42,
        bookFileId: 101,
        pageIndex,
        title: `Page ${pageIndex + 1}`,
        note: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        ...overrides,
      }
    }

    function sidebarOf(wrapper: VueWrapper) {
      return wrapper.findComponent({ name: 'PdfReaderSidebar' })
    }

    it('loads the bookmarks of the open file when the reader opens', async () => {
      mountContent(1)
      await flushPromises()

      expect(mocks.bookmarkLoad).toHaveBeenCalledOnce()
      expect(toValue(mocks.bookmarkOptions!.bookId)).toBe(42)
      expect(toValue(mocks.bookmarkOptions!.fileId)).toBe(101)
      expect(mocks.toastError).not.toHaveBeenCalled()
    })

    it('reloads the bookmarks when the reader moves to another file', async () => {
      const wrapper = mountContent(1)
      await flushPromises()

      await wrapper.setProps({ fileId: 102 })

      expect(mocks.bookmarkLoad).toHaveBeenCalledTimes(2)
      expect(toValue(mocks.bookmarkOptions!.fileId)).toBe(102)
    })

    it('says so when the bookmarks could not be loaded', async () => {
      bookmarkState.loadError.value = true
      mountContent(1)
      await flushPromises()

      expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith('Could not load your highlights and bookmarks')
    })

    it('treats every page of a spread as visible', () => {
      mountContent(1)
      const visible = () => toValue(mocks.bookmarkOptions!.visiblePages)

      turnTo(4)
      expect(visible()).toEqual([4])

      turnTo(4, 5)
      expect(visible()).toEqual([4, 5])
    })

    it('shows the toolbar whether the pages on screen are bookmarked', async () => {
      const wrapper = mountContent(1)
      const toolbar = wrapper.findComponent(ToolbarStub)
      expect(toolbar.props('bookmarked')).toBe(false)

      bookmarkState.currentBookmarked.value = true
      await nextTick()

      expect(toolbar.props('bookmarked')).toBe(true)
    })

    it('hands the sidebar the bookmarks and the pages on screen', async () => {
      const bookmark = makeBookmark(1, 4)
      bookmarkState.bookmarks.value = [bookmark]
      const wrapper = mountContent(1)
      turnTo(4, 5)
      await nextTick()

      expect(sidebarOf(wrapper).props('bookmarks')).toEqual([bookmark])
      expect(sidebarOf(wrapper).props('visiblePages')).toEqual([4, 5])
    })

    it('toggles from the toolbar, naming a new bookmark after the first page on screen', async () => {
      const wrapper = mountContent(1)
      turnTo(4, 5)

      wrapper.findComponent(ToolbarStub).vm.$emit('toggleBookmark')
      await flushPromises()

      expect(mocks.bookmarkToggleVisible).toHaveBeenCalledExactlyOnceWith('Page 5')
      expect(mocks.toastError).not.toHaveBeenCalled()
    })

    it('toggles with the b key', async () => {
      mountContent(1)
      turnTo(2)

      const event = new KeyboardEvent('keydown', { key: 'b', bubbles: true, cancelable: true })
      page.body.dispatchEvent(event)
      await flushPromises()

      expect(mocks.bookmarkToggleVisible).toHaveBeenCalledExactlyOnceWith('Page 3')
      expect(event.defaultPrevented).toBe(true)
    })

    it('ignores b with a modifier, in a field or on a button', () => {
      mountContent(1)
      const field = page.createElement('input')
      const button = page.createElement('button')
      page.body.append(field, button)

      press('b', { ctrlKey: true })
      press('b', { metaKey: true })
      press('b', { altKey: true })
      press('b', {}, field)
      press('b', {}, button)
      field.remove()
      button.remove()

      expect(mocks.bookmarkToggleVisible).not.toHaveBeenCalled()
    })

    it('names the failure after what was being done', async () => {
      const wrapper = mountContent(1)
      const toolbar = wrapper.findComponent(ToolbarStub)

      mocks.bookmarkToggleVisible.mockResolvedValueOnce({ action: 'add', ok: false })
      toolbar.vm.$emit('toggleBookmark')
      await flushPromises()
      expect(mocks.toastError).toHaveBeenLastCalledWith('Could not add the bookmark')

      mocks.bookmarkToggleVisible.mockResolvedValueOnce({ action: 'remove', ok: false })
      toolbar.vm.$emit('toggleBookmark')
      await flushPromises()
      expect(mocks.toastError).toHaveBeenLastCalledWith('Could not remove the bookmark')
    })

    it('goes to a bookmarked page and puts the phone sheet away', async () => {
      const wrapper = mountContent(1)
      wrapper.findComponent(ToolbarStub).vm.$emit('toggleSidebar')
      await nextTick()
      expect(sidebarOf(wrapper).props('open')).toBe(true)

      sidebarOf(wrapper).vm.$emit('navigateBookmark', makeBookmark(1, 6))
      await nextTick()

      expect(mocks.goToPage).toHaveBeenCalledExactlyOnceWith(6)
      expect(sidebarOf(wrapper).props('open')).toBe(false)
    })

    it('stays on the last page when a bookmark points past the end of the document', () => {
      const wrapper = mountContent(1)

      sidebarOf(wrapper).vm.$emit('navigateBookmark', makeBookmark(1, 99))

      expect(mocks.goToPage).toHaveBeenCalledExactlyOnceWith(9)
    })

    it('deletes a bookmark from the sidebar and says when that fails', async () => {
      const wrapper = mountContent(1)

      sidebarOf(wrapper).vm.$emit('deleteBookmark', 7)
      await flushPromises()
      expect(mocks.bookmarkRemove).toHaveBeenCalledExactlyOnceWith(7)
      expect(mocks.toastError).not.toHaveBeenCalled()

      mocks.bookmarkRemove.mockResolvedValueOnce(false)
      sidebarOf(wrapper).vm.$emit('deleteBookmark', 8)
      await flushPromises()
      expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith('Could not remove the bookmark')
    })

    it('reloads the bookmarks on retry without another toast', async () => {
      const wrapper = mountContent(1)
      await flushPromises()
      mocks.bookmarkLoad.mockClear()

      sidebarOf(wrapper).vm.$emit('retryBookmarks')
      await flushPromises()

      expect(mocks.bookmarkLoad).toHaveBeenCalledOnce()
    })

    it('edits a bookmark in the shared dialog and saves its title and note', async () => {
      const wrapper = mountContent(1)
      expect(wrapper.findComponent({ name: 'BookmarkEditDialog' }).exists()).toBe(false)

      sidebarOf(wrapper).vm.$emit('editBookmark', makeBookmark(3, 2, { title: 'Proof', note: 'Check' }))
      await nextTick()
      const dialog = wrapper.findComponent({ name: 'BookmarkEditDialog' })
      expect(dialog.props()).toEqual({ title: 'Proof', note: 'Check' })

      dialog.vm.$emit('save', 'Proof, revised', null)
      await flushPromises()

      expect(mocks.bookmarkUpdate).toHaveBeenCalledExactlyOnceWith(3, 'Proof, revised', null)
      expect(wrapper.findComponent({ name: 'BookmarkEditDialog' }).exists()).toBe(false)
      expect(mocks.toastError).not.toHaveBeenCalled()
    })

    it('says when an edit could not be saved', async () => {
      mocks.bookmarkUpdate.mockResolvedValueOnce(false)
      const wrapper = mountContent(1)

      sidebarOf(wrapper).vm.$emit('editBookmark', makeBookmark(3, 2))
      await nextTick()
      wrapper.findComponent({ name: 'BookmarkEditDialog' }).vm.$emit('save', 'Renamed', null)
      await flushPromises()

      expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith('Could not save the bookmark')
    })

    it('closes the dialog without saving when it is cancelled', async () => {
      const wrapper = mountContent(1)
      sidebarOf(wrapper).vm.$emit('editBookmark', makeBookmark(3, 2))
      await nextTick()

      wrapper.findComponent({ name: 'BookmarkEditDialog' }).vm.$emit('cancel')
      await nextTick()

      expect(wrapper.findComponent({ name: 'BookmarkEditDialog' }).exists()).toBe(false)
      expect(mocks.bookmarkUpdate).not.toHaveBeenCalled()
    })

    it('keeps the fullscreen header up while the edit dialog is open', async () => {
      vi.useFakeTimers()
      try {
        const wrapper = mountContent(1)
        const toolbar = wrapper.findComponent(ToolbarStub)
        sidebarOf(wrapper).vm.$emit('editBookmark', makeBookmark(3, 2))
        await nextTick()

        fullscreen.value = true
        await nextTick()
        await vi.advanceTimersByTimeAsync(5000)
        expect(toolbar.attributes('style') ?? '').not.toContain('display: none')

        wrapper.findComponent({ name: 'BookmarkEditDialog' }).vm.$emit('cancel')
        await nextTick()
        await vi.advanceTimersByTimeAsync(5000)
        expect(toolbar.attributes('style')).toContain('display: none')
      } finally {
        vi.useRealTimers()
      }
    })

    it('leaves the keyboard to the edit dialog while it is open', async () => {
      const wrapper = mountContent(1)
      sidebarOf(wrapper).vm.$emit('editBookmark', makeBookmark(3, 2))
      await nextTick()

      press('b')
      press('ArrowRight')

      expect(mocks.bookmarkToggleVisible).not.toHaveBeenCalled()
    })
  })

  describe('reading a screen at a time with Space', () => {
    function view(metrics: { scrollTop: number; scrollHeight?: number; clientHeight?: number; scrollableY?: boolean }) {
      scrollMetrics.scrollTop.value = metrics.scrollTop
      scrollMetrics.scrollHeight.value = metrics.scrollHeight ?? 3000
      scrollMetrics.clientHeight.value = metrics.clientHeight ?? 900
      scrollMetrics.scrollableY.value = metrics.scrollableY ?? true
    }

    // jsdom matches :focus-visible only for the focused element, so an element that is not focused
    // when its focusin arrives is the one a pointer reached.
    function focusByPointer(element: HTMLElement) {
      element.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    }

    function attach<T extends HTMLElement>(element: T): T {
      page.body.append(element)
      return element
    }

    // The gate is a stub under shallowMount, so its slot, which holds the viewport, needs it real.
    function mountWithViewport() {
      const wrapper = shallowMount(PdfReaderContent, {
        props: { bookId: 42, fileId: 101, initialPage: 1, settings },
        global: { stubs: { PdfReaderToolbar: ToolbarStub, DocumentGate: false } },
      })
      mounted.push(wrapper)
      return wrapper
    }

    afterEach(() => {
      page.body.replaceChildren()
    })

    it('scrolls down by a screen, keeping about two lines of the last one in view', () => {
      mountContent(1)
      view({ scrollTop: 400 })

      const event = press(' ')

      expect(mocks.scrollBy).toHaveBeenCalledExactlyOnceWith({ top: 846 })
      expect(mocks.nextPage).not.toHaveBeenCalled()
      expect(event.defaultPrevented).toBe(true)
    })

    it('scrolls up by a screen with Shift', () => {
      mountContent(1)
      view({ scrollTop: 1500 })

      const event = press(' ', { shiftKey: true })

      expect(mocks.scrollBy).toHaveBeenCalledExactlyOnceWith({ top: -846 })
      expect(mocks.previousPage).not.toHaveBeenCalled()
      expect(event.defaultPrevented).toBe(true)
    })

    it('goes to the next page once the view rests on the bottom edge', () => {
      mountContent(1)
      view({ scrollTop: 2100 })

      press(' ')

      expect(mocks.nextPage).toHaveBeenCalledOnce()
      expect(mocks.scrollBy).not.toHaveBeenCalled()
    })

    it('goes back to the end of the previous page from the top edge', () => {
      mountContent(1)
      view({ scrollTop: 0 })

      press(' ', { shiftKey: true })

      expect(mocks.previousPage).toHaveBeenCalledExactlyOnceWith({ arrivalAlign: { y: 'end' } })
      expect(mocks.scrollBy).not.toHaveBeenCalled()
    })

    it('turns the page when the page fits the view', () => {
      mountContent(1)
      view({ scrollTop: 0, scrollableY: false })

      press(' ')
      press(' ', { shiftKey: true })

      expect(mocks.nextPage).toHaveBeenCalledOnce()
      expect(mocks.previousPage).toHaveBeenCalledOnce()
      expect(mocks.scrollBy).not.toHaveBeenCalled()
    })

    it('leaves Space with Ctrl, Cmd or Alt to the system', () => {
      mountContent(1)
      view({ scrollTop: 400 })

      const events = [press(' ', { ctrlKey: true }), press(' ', { metaKey: true }), press(' ', { altKey: true })]

      expect(events.map((event) => event.defaultPrevented)).toEqual([false, false, false])
      expect(mocks.scrollBy).not.toHaveBeenCalled()
      expect(mocks.nextPage).not.toHaveBeenCalled()
    })

    it('leaves Space to a key that something else already handled', () => {
      mountContent(1)
      view({ scrollTop: 400 })
      const swallow = (event: KeyboardEvent) => event.preventDefault()
      window.addEventListener('keydown', swallow, true)

      try {
        press(' ')
      } finally {
        window.removeEventListener('keydown', swallow, true)
      }

      expect(mocks.scrollBy).not.toHaveBeenCalled()
    })

    it.each([
      { name: 'a text field', make: () => page.createElement('input') },
      { name: 'a text area', make: () => page.createElement('textarea') },
      { name: 'a select', make: () => page.createElement('select') },
      {
        name: 'editable text',
        make: () => {
          const element = page.createElement('div')
          element.setAttribute('contenteditable', 'true')
          return element
        },
      },
    ])('leaves Space to $name', ({ make }) => {
      mountContent(1)
      view({ scrollTop: 400 })
      const field = attach(make())

      const event = press(' ', {}, field)

      expect(event.defaultPrevented).toBe(false)
      expect(mocks.scrollBy).not.toHaveBeenCalled()
    })

    it.each(['dialog', 'alertdialog', 'menu', 'listbox'])('leaves Space to a control inside an open %s', (role) => {
      mountContent(1)
      view({ scrollTop: 400 })
      const overlay = attach(page.createElement('div'))
      overlay.setAttribute('role', role)
      const control = page.createElement('button')
      overlay.append(control)
      focusByPointer(control)

      const event = press(' ', {}, control)

      expect(event.defaultPrevented).toBe(false)
      expect(mocks.scrollBy).not.toHaveBeenCalled()
    })

    it('leaves Space to the bookmark dialog while it is open', async () => {
      const wrapper = mountContent(1)
      view({ scrollTop: 400 })

      wrapper.findComponent({ name: 'PdfReaderSidebar' }).vm.$emit('editBookmark', {
        id: 3,
        bookId: 42,
        bookFileId: 101,
        pageIndex: 2,
        title: 'Page 3',
        note: null,
        createdAt: '2026-01-01T00:00:00.000Z',
      })
      await nextTick()
      expect(press(' ').defaultPrevented).toBe(false)
      expect(mocks.scrollBy).not.toHaveBeenCalled()

      wrapper.findComponent({ name: 'BookmarkEditDialog' }).vm.$emit('cancel')
      await nextTick()
      expect(press(' ').defaultPrevented).toBe(true)
      expect(mocks.scrollBy).toHaveBeenCalledOnce()
    })

    it('leaves Space to the external link prompt while it is open', async () => {
      const wrapper = mountWithViewport()
      view({ scrollTop: 400 })

      wrapper.findComponent({ name: 'PdfDocumentViewport' }).vm.$emit('externalLink', new URL('https://example.com/'))
      await nextTick()
      expect(press(' ').defaultPrevented).toBe(false)
      expect(mocks.scrollBy).not.toHaveBeenCalled()

      press('Escape')
      await nextTick()
      expect(press(' ').defaultPrevented).toBe(true)
      expect(mocks.scrollBy).toHaveBeenCalledOnce()
    })

    it('scrolls from a link without letting go of it', () => {
      mountContent(1)
      view({ scrollTop: 400 })
      const link = attach(page.createElement('a'))
      link.href = '#destination'
      link.focus()
      const blur = vi.spyOn(link, 'blur')

      const event = press(' ', {}, link)

      expect(event.defaultPrevented).toBe(true)
      expect(mocks.scrollBy).toHaveBeenCalledOnce()
      expect(blur).not.toHaveBeenCalled()
      expect(page.activeElement).toBe(link)
    })

    it('leaves Space to a button that the keyboard focused, so it can still be pressed', () => {
      mountContent(1)
      view({ scrollTop: 400 })
      const button = attach(page.createElement('button'))
      button.focus()

      const event = press(' ', {}, button)

      expect(event.defaultPrevented).toBe(false)
      expect(mocks.scrollBy).not.toHaveBeenCalled()
      expect(page.activeElement).toBe(button)
    })

    it('scrolls instead of pressing a button that a pointer focused, and lets go of it', () => {
      mountContent(1)
      view({ scrollTop: 400 })
      const button = attach(page.createElement('button'))
      focusByPointer(button)
      const blur = vi.spyOn(button, 'blur')

      const event = press(' ', {}, button)

      expect(event.defaultPrevented).toBe(true)
      expect(mocks.scrollBy).toHaveBeenCalledExactlyOnceWith({ top: 846 })
      expect(blur).toHaveBeenCalledOnce()
    })

    it.each(['tab', 'switch', 'checkbox', 'radio', 'button'])('treats a clicked role=%s control like a clicked button', (role) => {
      mountContent(1)
      view({ scrollTop: 400 })
      const control = attach(page.createElement('div'))
      control.setAttribute('role', role)
      control.tabIndex = 0
      focusByPointer(control)

      expect(press(' ', {}, control).defaultPrevented).toBe(true)
      expect(mocks.scrollBy).toHaveBeenCalledOnce()
    })

    it('goes by the latest way focus arrived: a button reached by pointer and then by keyboard keeps Space', () => {
      mountContent(1)
      view({ scrollTop: 400 })
      const button = attach(page.createElement('button'))
      focusByPointer(button)
      button.focus()

      expect(press(' ', {}, button).defaultPrevented).toBe(false)
      expect(mocks.scrollBy).not.toHaveBeenCalled()
    })

    it('does not carry a pointer click over to a different button', () => {
      mountContent(1)
      view({ scrollTop: 400 })
      const clicked = attach(page.createElement('button'))
      const tabbed = attach(page.createElement('button'))
      focusByPointer(clicked)
      tabbed.focus()

      expect(press(' ', {}, tabbed).defaultPrevented).toBe(false)
      expect(mocks.scrollBy).not.toHaveBeenCalled()
    })

    it('stops listening when the reader closes', () => {
      const wrapper = mountContent(1)
      view({ scrollTop: 400 })
      wrapper.unmount()
      mounted.splice(mounted.indexOf(wrapper), 1)
      const button = attach(page.createElement('button'))
      focusByPointer(button)

      expect(press(' ', {}, button).defaultPrevented).toBe(false)
      expect(mocks.scrollBy).not.toHaveBeenCalled()
    })

    it('keeps turning pages with the arrow and page keys', () => {
      mountContent(1)
      view({ scrollTop: 400 })

      press('PageDown')
      press('ArrowRight')
      press('PageUp')

      expect(mocks.nextPage).toHaveBeenCalledTimes(2)
      expect(mocks.previousPage).toHaveBeenCalledTimes(1)
      expect(mocks.scrollBy).not.toHaveBeenCalled()
    })
  })

  describe('the fullscreen toolbar', () => {
    const HIDE_AFTER_MS = 2500

    afterEach(() => {
      vi.useRealTimers()
    })

    function isHidden(toolbar: VueWrapper) {
      return (toolbar.attributes('style') ?? '').includes('display: none')
    }

    async function readInFullscreen() {
      vi.useFakeTimers()
      const wrapper = mountContent(1)
      const toolbar = wrapper.findComponent(ToolbarStub)
      fullscreen.value = true
      await nextTick()
      await vi.advanceTimersByTimeAsync(HIDE_AFTER_MS)
      expect(isHidden(toolbar)).toBe(true)
      return { wrapper, toolbar }
    }

    async function settle() {
      await nextTick()
      await vi.advanceTimersByTimeAsync(0)
    }

    const readingInteractions: { name: string; act: (wrapper: VueWrapper) => void }[] = [
      {
        name: 'moving the mouse over the page',
        act: (w) => {
          void w.trigger('mousemove', { clientY: 400 })
          void w.trigger('pointermove', { clientY: 400, pointerType: 'mouse' })
        },
      },
      { name: 'clicking the page', act: (w) => void w.trigger('pointerdown', { clientY: 400, pointerType: 'mouse' }) },
      { name: 'tapping the page', act: (w) => void w.trigger('pointerdown', { clientY: 400, pointerType: 'touch' }) },
      { name: 'dragging a finger across the top edge', act: (w) => void w.trigger('pointermove', { clientY: 10, pointerType: 'touch' }) },
      { name: 'scrolling the wheel', act: (w) => void w.findComponent({ name: 'DocumentGate' }).trigger('wheel', { clientY: 10 }) },
      { name: 'pressing an arrow key', act: () => void press('ArrowDown') },
      { name: 'pressing a letter key', act: () => void press('x') },
      { name: 'turning a page by keyboard', act: () => void press('ArrowRight') },
      { name: 'turning a page', act: (w) => void w.findComponent(ToolbarStub).vm.$emit('nextPage') },
      { name: 'turning back a page', act: (w) => void w.findComponent(ToolbarStub).vm.$emit('previousPage') },
    ]

    it.each(readingInteractions)('stays hidden while $name', async ({ act }) => {
      const { wrapper, toolbar } = await readInFullscreen()

      act(wrapper)
      await settle()

      expect(isHidden(toolbar)).toBe(true)
    })

    it('shows when the mouse reaches the top edge, and only within the top zone', async () => {
      const { wrapper, toolbar } = await readInFullscreen()

      await wrapper.trigger('pointermove', { clientY: 81, pointerType: 'mouse' })
      expect(isHidden(toolbar)).toBe(true)

      await wrapper.trigger('pointermove', { clientY: 80, pointerType: 'mouse' })
      expect(isHidden(toolbar)).toBe(false)
    })

    it('shows on a tap or click near the top edge, then hides again', async () => {
      const { wrapper, toolbar } = await readInFullscreen()

      await wrapper.trigger('pointerdown', { clientY: 20, pointerType: 'touch' })
      expect(isHidden(toolbar)).toBe(false)
      await vi.advanceTimersByTimeAsync(HIDE_AFTER_MS)
      expect(isHidden(toolbar)).toBe(true)

      await wrapper.trigger('pointerdown', { clientY: 20, pointerType: 'mouse' })
      expect(isHidden(toolbar)).toBe(false)
    })

    it('stays up while the pointer rests in the top zone and hides once it has left', async () => {
      const { wrapper, toolbar } = await readInFullscreen()

      await wrapper.trigger('pointermove', { clientY: 20, pointerType: 'mouse' })
      await vi.advanceTimersByTimeAsync(10 * HIDE_AFTER_MS)
      expect(isHidden(toolbar)).toBe(false)

      await wrapper.trigger('pointermove', { clientY: 400, pointerType: 'mouse' })
      await vi.advanceTimersByTimeAsync(HIDE_AFTER_MS - 1)
      expect(isHidden(toolbar)).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(isHidden(toolbar)).toBe(true)
    })

    it('shows when Tab starts moving focus, so the keyboard can reach it', async () => {
      const { toolbar } = await readInFullscreen()

      press('Tab')
      await settle()

      expect(isHidden(toolbar)).toBe(false)
      await vi.advanceTimersByTimeAsync(HIDE_AFTER_MS)
      expect(isHidden(toolbar)).toBe(true)
    })

    it('keeps the toolbar up while keys are pressed on it', async () => {
      const { toolbar } = await readInFullscreen()
      press('Tab')
      await settle()

      await vi.advanceTimersByTimeAsync(HIDE_AFTER_MS - 500)
      await toolbar.trigger('keydown', { key: 'Enter' })
      await vi.advanceTimersByTimeAsync(HIDE_AFTER_MS - 500)
      expect(isHidden(toolbar)).toBe(false)

      await vi.advanceTimersByTimeAsync(500)
      expect(isHidden(toolbar)).toBe(true)
    })

    it('forgets where the pointer was when fullscreen starts', async () => {
      vi.useFakeTimers()
      const wrapper = mountContent(1)
      const toolbar = wrapper.findComponent(ToolbarStub)
      await wrapper.trigger('pointermove', { clientY: 20, pointerType: 'mouse' })

      fullscreen.value = true
      await settle()
      await vi.advanceTimersByTimeAsync(HIDE_AFTER_MS)

      expect(isHidden(toolbar)).toBe(true)
    })
  })
})
