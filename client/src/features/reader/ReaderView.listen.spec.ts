import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { flushPromises, shallowMount, type VueWrapper } from '@vue/test-utils'
import { toast } from 'vue-sonner'
import TtsResumePrompt from '@/features/tts/components/TtsResumePrompt.vue'
import { useMediaOverlay } from './media-overlay/composables/useMediaOverlay'
import { MEDIA_OVERLAY_DEFAULT_ACTIVE_CLASS } from './media-overlay/lib/media-overlay-highlight'
import NewerPositionDialog from './epub/components/NewerPositionDialog.vue'
import ReaderFooter from './epub/components/ReaderFooter.vue'
import ReaderHeader from './epub/components/ReaderHeader.vue'
import SelectionPopup from './epub/components/SelectionPopup.vue'
import type { RelocateDetail } from './epub/composables/useFoliate'
import type { SelectionDetail } from './epub/composables/useFoliateSelection'
import ReaderView from './ReaderView.vue'

// Listening from the reader, from the header button to the saved position: the page engine, the
// server and the synthesized voice are stand-ins, everything between them is real.

const BOOK_ID = 5
const FILE_ID = 9

const foliate = vi.hoisted(() => ({ instance: null as unknown }))
const tts = vi.hoisted(() => ({
  player: null as unknown,
  bookPreferences: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  expanded: vi.fn<(...args: unknown[]) => void>(),
  footerVisible: vi.fn<(...args: unknown[]) => void>(),
}))
const server = vi.hoisted(() => ({
  fetchFileProgress: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  saveReadingProgress: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  api: vi.fn<(url: string) => Promise<unknown>>(),
  tts: {
    getPosition: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    savePosition: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    deletePosition: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    getChapterText: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    getProviders: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    getVoices: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  },
}))

vi.mock('vue-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue-router')>()),
  useRoute: () => ({ params: { bookId: '5', fileId: '9' }, query: { format: 'epub' } }),
  useRouter: () => ({ back: vi.fn<(...args: unknown[]) => void>(), replace: vi.fn<(...args: unknown[]) => void>() }),
}))
vi.mock('vue-sonner', () => ({
  toast: Object.assign(vi.fn<(...args: unknown[]) => void>(), {
    info: vi.fn<(...args: unknown[]) => void>(),
    error: vi.fn<(...args: unknown[]) => void>(),
    success: vi.fn<(...args: unknown[]) => void>(),
  }),
}))
vi.mock('@/lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/api')>()), api: server.api }))
vi.mock('@/lib/reading-progress', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/reading-progress')>()),
  fetchFileProgress: server.fetchFileProgress,
  saveReadingProgress: server.saveReadingProgress,
}))
vi.mock('@/features/tts/api/tts.api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/tts/api/tts.api')>()),
  ...server.tts,
}))
vi.mock('@/features/tts/composables/useTtsPlayer', () => ({ useTtsPlayer: () => tts.player }))
vi.mock('@/features/tts/composables/useTtsMiniPlayerUi', () => ({
  useTtsMiniPlayerUi: () => ({ setExpanded: tts.expanded, setReaderFooterVisible: tts.footerVisible }),
}))
vi.mock('@/features/tts/composables/useTtsPreferences', async () => {
  const { ref } = await import('vue')
  return {
    useTtsPreferences: () => ({
      loadBookPreferences: tts.bookPreferences,
      loadUserPreferences: vi.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined),
      defaultProviderId: ref(null),
      defaultVoiceId: ref(null),
      defaultSpeed: ref(null),
    }),
  }
})
vi.mock('./shared/composables/useReaderPageTitle', async () => {
  const { ref } = await import('vue')
  return { useReaderPageTitle: () => ref({ title: 'Carrie', authors: [{ name: 'Stephen King' }], coverSource: null }) }
})
vi.mock('./shared/composables/useReadingSession', async () => {
  const { ref } = await import('vue')
  return {
    useReadingSession: () => ({
      onActivity: vi.fn<(...args: unknown[]) => void>(),
      elapsedMinutes: ref(0),
      endSession: vi.fn<(...args: unknown[]) => void>(),
    }),
  }
})
vi.mock('./shared/composables/useWakeLock', () => ({ useWakeLock: vi.fn<(...args: unknown[]) => void>() }))
vi.mock('./epub/composables/useFoliate', () => ({
  useFoliate: (
    _container: unknown,
    onRelocate: FakeFoliate['relocate'],
    _onApplyStyles: unknown,
    _onMiddleTap: unknown,
    onChapterLoad: (doc: Document, view: HTMLElement) => void,
    canNavigate: () => boolean,
  ) => {
    const fake = foliate.instance as FakeFoliate
    fake.relocate = onRelocate
    fake.chapterLoad = onChapterLoad
    fake.canNavigate = canNavigate
    return fake.exposed
  },
}))

type SmilItem = { text: string }
class FakeMediaOverlay extends EventTarget {
  start = vi.fn<(index?: number, filter?: (item: SmilItem) => boolean) => Promise<boolean>>().mockResolvedValue(true)
  pause = vi.fn<(...args: unknown[]) => void>()
  resume = vi.fn<(...args: unknown[]) => void>()
  stop = vi.fn<(...args: unknown[]) => void>()
  next = vi.fn<(...args: unknown[]) => void>()
  prev = vi.fn<(...args: unknown[]) => void>()
  setRate = vi.fn<(...args: unknown[]) => void>()
  setVolume = vi.fn<(...args: unknown[]) => void>()

  speak(text: string, sectionIndex: number) {
    this.dispatchEvent(new CustomEvent('highlight', { detail: { text, sectionIndex } }))
  }
}

interface FakeFoliate {
  exposed: Record<string, unknown>
  relocate: (detail: RelocateDetail) => void
  chapterLoad: (doc: Document, view: HTMLElement) => void
  canNavigate: () => boolean
  select: (detail: SelectionDetail) => void
}

const CHAPTER = `<p id="p1"><span id="s1">One starts.</span> <span id="s2">One goes on.</span></p><p id="p2"><span id="s3">One ends.</span></p>`

function chapterDocument(): Document {
  const doc = document.implementation.createHTMLDocument('Chapter')
  doc.body.innerHTML = CHAPTER
  return doc
}

function rangeOver(doc: Document, from: string, to = from): Range {
  const range = doc.createRange()
  range.setStart(doc.getElementById(from)!.firstChild!, 0)
  const end = doc.getElementById(to)!.firstChild!
  range.setEnd(end, end.textContent!.length)
  return range
}

const playlist = (...sentences: [id: string, seconds: number][]) => ({
  resources: [{ size: 100 }],
  items: sentences.map(([textFragment, durationSeconds]) => ({ sectionIndex: 1, textHref: 'one.xhtml', textFragment, durationSeconds })),
})

function serve(narration: ReturnType<typeof playlist>) {
  server.api.mockImplementation(async (url) => {
    if (url.includes('/media-overlay')) return { ok: true, json: async () => narration }
    if (url.includes('/annotations')) return { ok: true, json: async () => ({ items: [], total: 0 }) }
    return { ok: true, json: async () => [] }
  })
}

const EMPTY_PROGRESS = {
  fileId: FILE_ID,
  percentage: 10,
  updatedAt: '2026-01-01T00:00:00.000Z',
  textUpdatedAt: '2026-01-01T00:00:00.000Z',
  narrationUpdatedAt: null,
  cfi: 'epubcfi(/6/4!/4/2)',
  pageNumber: null,
  positionSeconds: null,
  mediaOverlayFragment: null,
  mediaOverlaySectionIndex: null,
}

let wrapper: VueWrapper
let engine: FakeFoliate
let overlay: FakeMediaOverlay
let open: ReturnType<typeof vi.fn>
let goToSection: ReturnType<typeof vi.fn>
let doc: Document
let overlayer: { add: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> }
let player: {
  startPlayback: ReturnType<typeof vi.fn>
  primeAudioContext: ReturnType<typeof vi.fn>
  isActive: ReturnType<typeof ref<boolean>>
  currentBook: ReturnType<typeof ref<{ bookFileId: number } | null>>
  currentBlockIndex: ReturnType<typeof ref<number>>
  currentChapterIndex: ReturnType<typeof ref<number>>
  playbackState: ReturnType<typeof ref<string>>
}

const relocation = (overrides: Partial<RelocateDetail> = {}): RelocateDetail => ({
  reason: 'page',
  cfi: 'epubcfi(/6/4!/4/4)',
  fraction: 0.2,
  section: { current: 1, total: 3 },
  ...overrides,
})

/** Opens the reader on its second chapter. `narrated` gives the EPUB its own recording. */
async function openReader({ narrated = true, progress = {} }: { narrated?: boolean; progress?: Record<string, unknown> } = {}) {
  overlay = new FakeMediaOverlay()
  overlayer = { add: vi.fn<(...args: unknown[]) => void>(), remove: vi.fn<(...args: unknown[]) => void>() }
  doc = chapterDocument()
  const hasMediaOverlay = ref(false)
  const view = document.createElement('div')
  Object.assign(view, { renderer: { getContents: () => [{ index: 1, doc, overlayer }], scrollToAnchor: vi.fn<(...args: unknown[]) => void>() } })
  open = vi.fn<() => Promise<void>>(async () => {
    engine.chapterLoad(doc, view)
    view.dispatchEvent(new CustomEvent('relocate', { detail: { range: rangeOver(doc, 's2', 's3') } }))
    engine.relocate(relocation({ restoring: true, fraction: 0.1 }))
    hasMediaOverlay.value = narrated
  })
  goToSection = vi.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined)
  engine = {
    relocate: () => {},
    chapterLoad: () => {},
    canNavigate: () => true,
    select: () => {},
    exposed: {
      loading: ref(false),
      error: ref(null),
      open,
      goTo: vi.fn<(...args: unknown[]) => Promise<{ index: number }>>().mockResolvedValue({ index: 1 }),
      goToFraction: vi.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined),
      goToSection,
      getSectionFractions: () => [0, 0.1, 0.6, 1],
      getChapters: () => [],
      getLocationContext: vi.fn<(...args: unknown[]) => void>(),
      getRenderer: () => null,
      addAnnotation: vi.fn<(...args: unknown[]) => void>(),
      addAnnotations: vi.fn<(...args: unknown[]) => void>(),
      deleteAnnotation: vi.fn<(...args: unknown[]) => void>(),
      redrawAnnotation: vi.fn<(...args: unknown[]) => void>(),
      setTextSelectedHandler: (handler: FakeFoliate['select']) => (engine.select = handler),
      setSelectionInteractionStartHandler: vi.fn<(...args: unknown[]) => void>(),
      setAnnotationClickHandler: vi.fn<(...args: unknown[]) => void>(),
      setKeyInterceptor: vi.fn<(...args: unknown[]) => void>(),
      view: ref(view),
      bookLanguage: ref('en'),
      isFixedLayout: ref(false),
      hasMediaOverlay,
      getMediaOverlay: () => (narrated ? overlay : null),
      getMediaActiveClass: () => null,
    },
  }
  foliate.instance = engine
  server.fetchFileProgress.mockResolvedValue({ ...EMPTY_PROGRESS, ...progress })

  wrapper = shallowMount(ReaderView, { attachTo: document.body, global: { stubs: { teleport: true } } })
  await flushPromises()
}

const listen = async () => {
  wrapper.findComponent(ReaderHeader).vm.$emit('startTts')
  await flushPromises()
}
const readFromHere = async (range: Range) => {
  engine.select({ text: range.toString(), cfi: 'epubcfi(/6/4!/4/2)', range, getAnchor: () => ({ x: 0, top: 0, bottom: 0 }) } as SelectionDetail)
  wrapper.findComponent(SelectionPopup).vm.$emit('readFromHere')
  await flushPromises()
}
const locked = () => wrapper.findComponent(ReaderFooter).props('navigationLocked')
/** The sentences the last start would have played, of those in the chapter. */
const acceptedBy = (filter: ((item: SmilItem) => boolean) | undefined) =>
  ['s1', 's2', 's3'].filter((id) => filter?.({ text: `one.xhtml#${id}` }) ?? true)
const lastSave = () => server.saveReadingProgress.mock.lastCall?.[0]
const press = (key: string) => window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  localStorage.clear()
  vi.clearAllMocks()
  player = {
    startPlayback: vi.fn<(book: { bookFileId: number }) => Promise<void>>(async (book) => {
      player.currentBook.value = book
      player.isActive.value = true
      player.playbackState.value = 'playing'
    }),
    primeAudioContext: vi.fn<(...args: unknown[]) => void>(),
    isActive: ref<boolean>(false),
    currentBook: ref<{ bookFileId: number } | null>(null),
    currentBlockIndex: ref<number>(0),
    currentChapterIndex: ref<number>(1),
    playbackState: ref<string>('idle'),
  }
  tts.player = player
  server.saveReadingProgress.mockResolvedValue({ ok: true, headers: new Headers({ Date: new Date().toUTCString() }) })
  serve(playlist(['s1', 2], ['s2', 2], ['s3', 2]))
  server.tts.getPosition.mockResolvedValue(null)
  server.tts.deletePosition.mockResolvedValue(undefined)
  tts.bookPreferences.mockResolvedValue({ providerId: 'kokoro', voiceId: 'heart', speed: 1.25 })
  server.tts.getProviders.mockResolvedValue([])
  server.tts.getVoices.mockResolvedValue([])
})

afterEach(() => {
  wrapper.unmount()
  vi.useRealTimers()
})

describe("listening to the EPUB's own narration", () => {
  it('starts with the first sentence on the page and locks the page while it speaks', async () => {
    await openReader()
    expect(wrapper.findComponent(ReaderHeader).props()).toMatchObject({ isMediaOverlay: true, isTtsActive: false })
    expect(locked()).toBe(false)
    await listen()

    const [section, filter] = overlay.start.mock.lastCall!
    expect(section).toBe(1)
    expect(acceptedBy(filter)).toEqual(['s2', 's3'])
    expect(useMediaOverlay().currentBook.value).toMatchObject({ bookId: BOOK_ID, bookFileId: FILE_ID, title: 'Carrie', author: 'Stephen King' })
    expect(wrapper.findComponent(ReaderHeader).props('isTtsActive')).toBe(true)
    expect(locked()).toBe(true)
    expect(player.startPlayback).not.toHaveBeenCalled()
  })

  it('pauses and goes on with the same button, and with the space bar', async () => {
    await openReader()
    press(' ')
    expect(overlay.pause).not.toHaveBeenCalled()
    await listen()
    await listen()
    expect(overlay.start).toHaveBeenCalledOnce()
    expect(overlay.pause).toHaveBeenCalledOnce()
    expect(locked()).toBe(false)
    press(' ')
    expect(overlay.resume).toHaveBeenCalledOnce()
    press('ArrowRight')
    expect(overlay.next).toHaveBeenCalledOnce()
  })

  it('opens at the saved sentence, marks it, and goes on from it', async () => {
    await openReader({ progress: { mediaOverlayFragment: 'one.xhtml#s2', mediaOverlaySectionIndex: 1 } })
    expect(open).toHaveBeenCalledWith(
      BOOK_ID,
      FILE_ID,
      'epub',
      expect.objectContaining({ mediaOverlayFragment: 'one.xhtml#s2', mediaOverlaySectionIndex: 1 }),
    )
    const marked = () => [...doc.querySelectorAll(`.${CSS.escape(MEDIA_OVERLAY_DEFAULT_ACTIVE_CLASS)}`)].map(({ id }) => id)
    expect(marked()).toEqual(['s2'])

    await listen()
    expect(marked()).toEqual([])
    expect(overlay.start.mock.lastCall![0]).toBe(1)
    expect(acceptedBy(overlay.start.mock.lastCall![1])).toEqual(['s2'])

    overlay.speak('one.xhtml#s3', 1)
    await nextTick()
    useMediaOverlay().stop()
    await nextTick()
    expect(marked()).toEqual(['s3'])
  })

  it('finds the sentence for a place saved only in seconds', async () => {
    await openReader({ progress: { positionSeconds: 3 } })
    await listen()
    expect(acceptedBy(overlay.start.mock.lastCall![1])).toEqual(['s2'])
  })

  it("goes on from this device's own sentence when the server has no place at all", async () => {
    localStorage.setItem(`bo:mo-pos:${FILE_ID}`, JSON.stringify({ section: 1, fragment: 'one.xhtml#s3' }))
    await openReader({ progress: { percentage: 0, cfi: null } })
    await listen()
    expect(acceptedBy(overlay.start.mock.lastCall![1])).toEqual(['s3'])
  })

  it('starts the chapter over when nothing on the page is narrated', async () => {
    await openReader()
    overlay.start.mockResolvedValue(false)
    await listen()
    expect(overlay.start.mock.calls).toEqual([[1, expect.any(Function)], [1]])
  })

  it('reads from a selected sentence', async () => {
    await openReader({ progress: { mediaOverlayFragment: 'one.xhtml#s1', mediaOverlaySectionIndex: 1 } })
    await readFromHere(rangeOver(doc, 's3'))
    expect(acceptedBy(overlay.start.mock.lastCall![1])).toEqual(['s3'])
    expect(wrapper.findComponent(SelectionPopup).props('visible')).toBe(false)
  })

  it('saves the spoken sentence as narration, and a page turned by hand as text', async () => {
    await openReader()
    await listen()
    overlay.speak('one.xhtml#s3', 1)
    engine.relocate(relocation())
    await vi.advanceTimersByTimeAsync(2000)
    expect(lastSave()).toMatchObject({ kind: 'narration', narration: { fragment: 'one.xhtml#s3', sectionIndex: 1 } })
    expect(JSON.parse(localStorage.getItem(`bo:mo-pos:${FILE_ID}`)!)).toMatchObject({ section: 1, fragment: 'one.xhtml#s3' })

    useMediaOverlay().pause()
    engine.relocate(relocation({ fraction: 0.25 }))
    await vi.advanceTimersByTimeAsync(2000)
    expect(lastSave()).toMatchObject({ kind: 'narration' })

    expect(engine.canNavigate()).toBe(true)
    engine.relocate(relocation({ fraction: 0.3 }))
    await vi.advanceTimersByTimeAsync(2000)
    expect(lastSave()).toMatchObject({ kind: 'text', percentage: 30 })
    expect(lastSave()).not.toHaveProperty('narration')
  })

  it('refuses a page turn while it speaks, and says so once', async () => {
    await openReader()
    await listen()
    expect(engine.canNavigate()).toBe(false)
    expect(engine.canNavigate()).toBe(false)
    expect(toast.info).toHaveBeenCalledWith('Pause narration to navigate pages.')
    expect(vi.mocked(toast.info).mock.calls.filter(([message]) => String(message).startsWith('Pause'))).toHaveLength(1)
  })

  describe('when another device moved the narration back', () => {
    const movedBack = { positionSeconds: null, mediaOverlaySectionIndex: 1, percentage: 1, cfi: 'epubcfi(/6/2!/4/2)' }

    beforeEach(async () => {
      serve(playlist(['s1', 90], ['s3', 5]))
      await openReader()
      await listen()
      overlay.speak('one.xhtml#s3', 1)
      await nextTick()
      server.fetchFileProgress.mockResolvedValue({
        ...EMPTY_PROGRESS,
        ...movedBack,
        mediaOverlayFragment: 'one.xhtml#s1',
        narrationUpdatedAt: '2099-01-01T00:00:00.000Z',
      })
      await vi.advanceTimersByTimeAsync(2000)
      await flushPromises()
    })

    it('pauses and asks, and goes on when the reader stays', async () => {
      const dialog = wrapper.findComponent(NewerPositionDialog)
      expect(dialog.props()).toMatchObject({ open: true, remotePercentage: 1 })
      expect(overlay.pause).toHaveBeenCalledOnce()
      dialog.vm.$emit('stay')
      await flushPromises()
      expect(overlay.resume).toHaveBeenCalledOnce()
      expect(lastSave()).toMatchObject({ kind: 'narration', narration: { fragment: 'one.xhtml#s3' } })
    })

    it('gives way to the other place when the reader follows it', async () => {
      wrapper.findComponent(NewerPositionDialog).vm.$emit('follow')
      await flushPromises()
      expect(overlay.stop).toHaveBeenCalled()
      expect(engine.exposed.goTo).toHaveBeenCalledWith('epubcfi(/6/2!/4/2)')
      expect(JSON.parse(localStorage.getItem(`bo:mo-pos:${FILE_ID}`)!)).toMatchObject({ fragment: 'one.xhtml#s1' })
    })
  })

  it('stops when the reader closes', async () => {
    await openReader()
    await listen()
    wrapper.unmount()
    expect(overlay.stop).toHaveBeenCalled()
    expect(useMediaOverlay().isActive.value).toBe(false)
  })
})

describe('listening to a synthesized voice', () => {
  const started = () => player.startPlayback.mock.lastCall!
  const highlighted = () => (overlayer.add.mock.lastCall?.[1] as Range | undefined)?.toString().trim()

  it('starts with the first paragraph on the page, in the chosen voice', async () => {
    await openReader({ narrated: false })
    expect(wrapper.findComponent(ReaderHeader).props()).toMatchObject({ isTtsAvailable: true, isMediaOverlay: false })
    await listen()
    expect(player.primeAudioContext).toHaveBeenCalled()
    const [book, provider, voice, speed, , chapter, block] = started()
    expect(book).toMatchObject({ bookId: BOOK_ID, bookFileId: FILE_ID, title: 'Carrie', totalChapters: 3 })
    expect([provider, voice, speed, chapter, block]).toEqual(['kokoro', 'heart', 1.25, 1, 0])
    expect(locked()).toBe(true)
    expect(engine.canNavigate()).toBe(false)
    expect(toast.info).toHaveBeenCalledWith('Pause TTS playback to navigate pages.')

    server.tts.getChapterText.mockResolvedValue({ sentences: [{ text: 'One starts.' }] })
    await expect(started()[4](2)).resolves.toEqual(['One starts.'])
    expect(server.tts.getChapterText).toHaveBeenCalledWith(FILE_ID, 2)
  })

  it('only opens the player when it is already speaking', async () => {
    await openReader({ narrated: false })
    await listen()
    await listen()
    expect(player.startPlayback).toHaveBeenCalledOnce()
    expect(tts.expanded).toHaveBeenCalledWith(true)
  })

  it('uses the first provider and voice the server has when none was chosen, and says when it has none', async () => {
    tts.bookPreferences.mockResolvedValue({ providerId: null, voiceId: null, speed: null })
    await openReader({ narrated: false })
    await listen()
    expect(toast.error).toHaveBeenCalledWith('No TTS voices are available for the selected provider')
    expect(player.startPlayback).not.toHaveBeenCalled()

    server.tts.getProviders.mockResolvedValue([{ id: 'first' }])
    server.tts.getVoices.mockResolvedValue([{ id: 'alloy' }])
    await listen()
    expect(started().slice(1, 4)).toEqual(['first', 'alloy', 1])
  })

  it('reads from the selected paragraph', async () => {
    await openReader({ narrated: false })
    await readFromHere(rangeOver(doc, 's3'))
    expect(started().slice(5)).toEqual([1, 1])
  })

  it('keeps the spoken paragraph highlighted and follows the voice into the next chapter', async () => {
    await openReader({ narrated: false })
    await listen()
    player.currentBlockIndex.value = 1
    await nextTick()
    expect(highlighted()).toBe('One ends.')
    player.currentChapterIndex.value = 2
    player.currentBlockIndex.value = 0
    await nextTick()
    expect(goToSection).toHaveBeenCalledWith(2)
  })

  describe('with a saved place', () => {
    beforeEach(async () => {
      server.tts.getPosition.mockResolvedValue({ cfi: 'tts:1:1', chapterIndex: 1 })
      await openReader({ narrated: false })
      await flushPromises()
    })

    it('marks it on opening, and asks before starting', async () => {
      expect(highlighted()).toBe('One ends.')
      await listen()
      expect(player.startPlayback).not.toHaveBeenCalled()
      expect(wrapper.findComponent(TtsResumePrompt).props('chapterIndex')).toBe(1)
    })

    it('goes on from it', async () => {
      await listen()
      wrapper.findComponent(TtsResumePrompt).vm.$emit('resume')
      await flushPromises()
      expect(started().slice(5)).toEqual([1, 1])
      expect(wrapper.findComponent(TtsResumePrompt).exists()).toBe(false)
    })

    it('starts from the page instead', async () => {
      await listen()
      wrapper.findComponent(TtsResumePrompt).vm.$emit('playFromHere')
      await flushPromises()
      expect(started().slice(5)).toEqual([1, 0])
    })

    it('forgets it', async () => {
      await listen()
      wrapper.findComponent(TtsResumePrompt).vm.$emit('clearSavedPosition')
      await flushPromises()
      expect(server.tts.deletePosition).toHaveBeenCalledWith(FILE_ID)
      expect(wrapper.findComponent(TtsResumePrompt).exists()).toBe(false)
      expect(overlayer.remove).toHaveBeenCalled()
    })

    it('closes the question', async () => {
      await listen()
      wrapper.findComponent(TtsResumePrompt).vm.$emit('cancel')
      await nextTick()
      expect(wrapper.findComponent(TtsResumePrompt).exists()).toBe(false)
    })
  })
})
