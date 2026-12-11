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

const stageSettings = { zoom: { mode: 'fit-page' } as ZoomSetting }

const stage = {
  goToPage: mocks.goToPage,
  zoomTo: mocks.zoomTo,
  getSettings: () => stageSettings,
  listCurrentPages: () => mocks.currentPages.map((index) => ({ index })),
}

vi.mock('@embedpdf/vue/stage', () => ({
  useStage: () => stage,
  useStageState: () => stageState,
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

describe('PdfReaderContent', () => {
  afterEach(() => {
    for (const wrapper of mounted.splice(0)) wrapper.unmount()
  })

  beforeEach(() => {
    vi.clearAllMocks()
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

    // `document` is the mocked PDF document in this file, so the page comes from `window`.
    const page = window.document

    function press(key: string, init: KeyboardEventInit = {}, target: HTMLElement = page.body) {
      target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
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
})
