import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, shallowRef, type EffectScope } from 'vue'
import type { RelocateDetail } from '../../epub/composables/useFoliate'
import type { useReaderProgress } from '../../shared/composables/useReaderProgress'
import { useFollowAlong } from './useFollowAlong'

const apiMock = vi.hoisted(() => vi.fn<(url: string) => Promise<{ ok: boolean; json: () => Promise<unknown> }>>())
vi.mock('@/lib/api', () => ({ api: apiMock }))

const player = vi.hoisted(() => ({ current: null as unknown }))
vi.mock('@/features/audio-player/composables/useAudiobookPlayer', () => ({ useAudiobookPlayer: () => player.current }))

const BOOK = 7
const FILE = 70
/** Three chapters of four sentences, ten seconds each, two to a page. Five silent seconds part the chapters. */
const CHAPTERS = [1, 2, 3]
const SENTENCES = [0, 1, 2, 3]
const PER_PAGE = 2
const textOf = (section: number, sentence: number) => `Chapter ${section} sentence ${sentence}. `
const LENGTH = textOf(1, 0).length
const chapterStart = (section: number) => (section - 1) * 45_000
const at = (section: number, sentence: number, into = 1_000) => chapterStart(section) + sentence * 10_000 + into
const cfiOf = (section: number, sentence: number) => `epubcfi(/6/${section * 2}!/4/2,/1:${sentence * LENGTH},/1:${(sentence + 1) * LENGTH - 1})`

function timingsOf(section: number) {
  return {
    sectionIndex: section,
    cfis: SENTENCES.map((sentence) => cfiOf(section, sentence)),
    startsMs: SENTENCES.map((sentence) => at(section, sentence, 0)),
    endsMs: SENTENCES.map((sentence) => at(section, sentence, 10_000)),
  }
}

/** Behaves as the page engine does, down to a new chapter reporting its layout before it reports being shown. */
function makeBook(onRelocate: (detail: RelocateDetail) => void) {
  const docs = new Map(
    CHAPTERS.map((section) => {
      const doc = document.implementation.createHTMLDocument()
      doc.body.textContent = SENTENCES.map((sentence) => textOf(section, sentence)).join('')
      return [section, doc]
    }),
  )
  const marks = new Map<number, string>()
  let shown = { section: 1, page: 0 }
  let loaded = 1
  const loading = { wait: () => Promise.resolve() }

  function rangeIn(section: number, from: number, to: number): Range {
    const doc = docs.get(section)!
    const range = doc.createRange()
    range.setStart(doc.body.firstChild!, from)
    range.setEnd(doc.body.firstChild!, Math.min(to, SENTENCES.length * LENGTH))
    return range
  }
  const pageRange = (section: number, page: number) => rangeIn(section, page * PER_PAGE * LENGTH, (page + 1) * PER_PAGE * LENGTH)
  const pageOf = (range: Range) => Math.floor(range.startOffset / (PER_PAGE * LENGTH))
  const report = (reason: string, section = shown.section, page = shown.page) =>
    onRelocate({ reason, range: pageRange(section, page), section: { current: section, total: 3 } })

  function show(section: number, page: number, reason: string) {
    shown = { section, page }
    report(reason)
  }

  async function goTo({ index, anchor }: { index: number; anchor: (doc: Document) => Range | null }) {
    await loading.wait()
    const isNew = loaded !== index
    loaded = index
    if (isNew) report('anchor', index, 0)
    await Promise.resolve()
    show(index, pageOf(anchor(docs.get(index)!) ?? pageRange(index, 0)), 'navigation')
  }

  const view = {
    resolveCFI(cfi: string) {
      const [, spine, from, to] = /\/6\/(\d+)!.*:(\d+),.*:(\d+)/.exec(cfi)!.map(Number)
      return { index: spine! / 2, anchor: (doc: Document) => (doc === docs.get(spine! / 2) ? rangeIn(spine! / 2, from!, to!) : null) }
    },
    renderer: {
      getContents: () => [
        {
          index: loaded,
          doc: docs.get(loaded)!,
          overlayer: { add: (_: string, range: Range) => marks.set(loaded, range.toString()), remove: () => marks.delete(loaded) },
        },
      ],
      goTo: vi.fn<typeof goTo>(goTo),
      scrollToAnchor: vi.fn<(range: Range) => Promise<void>>((range) => Promise.resolve(show(loaded, pageOf(range), 'navigation'))),
    },
  }

  return {
    view,
    loading,
    page: () => [shown.section, shown.page],
    marked: () => marks.get(loaded)?.trim() ?? null,
    turn: (by: number) => show(shown.section, shown.page + by, 'page'),
    jump: (section: number, sentence = 0) => goTo(view.resolveCFI(cfiOf(section, sentence))),
    layOut: (page: number) => show(shown.section, page, 'anchor'),
    select: (section: number, sentence: number) => rangeIn(section, sentence * LENGTH + 3, sentence * LENGTH + 9),
    selectOnPage(isSelected: boolean) {
      vi.spyOn(docs.get(loaded)!, 'getSelection').mockReturnValue({ isCollapsed: !isSelected } as Selection)
    },
  }
}

function makePlayer() {
  const position = ref(0)
  const wantPlay = ref(false)
  const status = ref<'idle' | 'loading' | 'ready'>('idle')
  const session = shallowRef<{ bookId: number } | null>(null)
  const seek = (seconds: number) => {
    position.value = seconds
  }
  return {
    position,
    wantPlay,
    status,
    session,
    peek: ref(false),
    speed: ref(1),
    lastSave: shallowRef<{ bookId: number; at: number } | null>(null),
    livePosition: () => position.value,
    open: vi.fn<(bookId: number, fileId: null, options: { peek: boolean }) => Promise<void>>((bookId) => {
      session.value = { bookId }
      status.value = 'ready'
      return Promise.resolve()
    }),
    play: vi.fn<() => void>(() => {
      wantPlay.value = true
    }),
    pause: vi.fn<() => void>(() => {
      wantPlay.value = false
    }),
    playFrom: vi.fn<(seconds: number) => void>((seconds) => {
      seek(seconds)
      wantPlay.value = true
    }),
    movePaused: vi.fn<(seconds: number) => void>(seek),
    seekTo: vi.fn<(seconds: number) => void>(seek),
    toggle: vi.fn<() => void>(),
    setSpeed: vi.fn<(speed: number) => void>(),
    dismissHandoff: vi.fn<() => void>(),
  }
}

let scope: EffectScope

async function settle() {
  for (let i = 0; i < 12; i++) await Promise.resolve()
  await nextTick()
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

async function setup({ tracking = true, syncsProgress = true, status = 'ready', unreachable = 0 } = {}) {
  apiMock.mockImplementation((url) => {
    const section = /narration-timings\/(\d+)/.exec(url)?.[1]
    const spans = CHAPTERS.map((index) => ({ sectionIndex: index, startMs: at(index, 0, 0), endMs: at(index, 3, 10_000), hasText: true }))
    if (section && Number(section) === unreachable) return Promise.resolve({ ok: false, json: () => Promise.resolve(null) })
    const answer = section ? timingsOf(Number(section)) : status === 'ready' ? { status, syncsProgress, spans } : { status }
    return Promise.resolve({ ok: true, json: () => Promise.resolve(answer) })
  })
  const audio = makePlayer()
  player.current = audio
  const progress = { sectionIndex: ref(1), cancelScheduledSave: vi.fn<() => void>(), noteAudiobookSave: vi.fn<(at: number) => void>() }
  const onVoiceStarts = vi.fn<() => void>()
  const book = makeBook((detail) => {
    if (detail.reason !== 'anchor') progress.sectionIndex.value = detail.section!.current
    follow.onRelocate(detail)
  })
  scope = effectScope()
  const follow: ReturnType<typeof useFollowAlong> = scope.run(() =>
    useFollowAlong({
      bookId: BOOK,
      fileId: FILE,
      isWanted: ref(true),
      isOpen: ref(true),
      trackingEnabled: ref(tracking),
      getView: () => book.view,
      progress: progress as unknown as ReturnType<typeof useReaderProgress>,
      clearPage: vi.fn<() => void>(),
      onVoiceStarts,
    }),
  )!
  await follow.prepare()
  book.turn(0)

  async function voiceAt(ms: number) {
    audio.position.value = ms / 1000
    await settle()
  }
  /** Presses Listen with the audiobook left at `ms`. */
  async function listenFrom(ms: number) {
    audio.position.value = ms / 1000
    await follow.source.toggle()
    await settle()
  }
  async function pause() {
    await follow.source.toggle()
    await settle()
  }
  return { audio, book, follow, progress, onVoiceStarts, voiceAt, listenFrom, pause }
}

beforeEach(() => apiMock.mockReset())
afterEach(() => scope.stop())

describe('useFollowAlong', () => {
  it('offers itself only for a book with timings', async () => {
    expect((await setup()).follow.source.isAvailable.value).toBe(true)
    scope.stop()
    expect((await setup({ status: 'none' })).follow.source.isAvailable.value).toBe(false)
  })

  describe('while the voice speaks', () => {
    it('marks the sentence, and turns the page and the chapter with it', async () => {
      const { book, listenFrom, voiceAt, onVoiceStarts } = await setup()
      await listenFrom(at(1, 0))
      expect(book.marked()).toBe('Chapter 1 sentence 0.')
      expect(onVoiceStarts).toHaveBeenCalledOnce()

      await voiceAt(at(1, 1))
      expect([book.marked(), book.page()]).toEqual(['Chapter 1 sentence 1.', [1, 0]])
      await voiceAt(at(1, 2))
      expect([book.marked(), book.page()]).toEqual(['Chapter 1 sentence 2.', [1, 1]])
      await voiceAt(at(2, 0))
      expect([book.marked(), book.page()]).toEqual(['Chapter 2 sentence 0.', [2, 0]])
    })

    it('marks nothing where nobody wrote down what is said', async () => {
      const { book, listenFrom, voiceAt } = await setup()
      await listenFrom(at(1, 0))
      await voiceAt(at(1, 3))
      await voiceAt(at(1, 3, 12_000))
      expect(book.marked()).toBeNull()
      expect(book.page()).toEqual([1, 1])
    })

    it('leaves a page turned by hand alone until the reader or the voice comes back', async () => {
      const { book, follow, listenFrom, voiceAt } = await setup()
      await listenFrom(at(1, 0))
      book.turn(1)
      expect(follow.isAway.value).toBe(true)
      await voiceAt(at(1, 1))
      expect(book.page()).toEqual([1, 1])

      follow.returnToVoice()
      await settle()
      expect([follow.isAway.value, book.page()]).toEqual([false, [1, 0]])

      book.turn(1)
      await voiceAt(at(1, 2))
      expect([follow.isAway.value, book.page()]).toEqual([false, [1, 1]])
    })

    it('stays away when a sentence begins while another chapter is loading', async () => {
      const { book, follow, listenFrom, voiceAt } = await setup()
      await listenFrom(at(1, 0))
      let arrive = () => {}
      book.loading.wait = () => new Promise<void>((resolve) => (arrive = resolve))
      const jump = book.jump(3)
      await voiceAt(at(1, 1))
      arrive()
      await jump
      await voiceAt(at(1, 1, 2_000))
      expect([follow.isAway.value, book.page()]).toEqual([true, [3, 0]])
    })

    it('never turns the page under a selection', async () => {
      const { book, listenFrom, voiceAt } = await setup()
      await listenFrom(at(1, 1))
      book.selectOnPage(true)
      await voiceAt(at(1, 2))
      expect(book.page()).toEqual([1, 0])
      book.selectOnPage(false)
      await voiceAt(at(1, 3))
      expect(book.page()).toEqual([1, 1])
    })

    it('finds its sentence again after a change of font', async () => {
      const { book, follow, listenFrom, voiceAt } = await setup()
      await listenFrom(at(1, 0))
      await voiceAt(at(1, 2))
      book.layOut(0)
      await settle()
      expect([follow.isAway.value, book.page()]).toEqual([false, [1, 1]])
    })

    it('leaves saving to the audiobook, unless the two do not move together', async () => {
      const together = await setup()
      await together.listenFrom(at(1, 0))
      expect(together.progress.cancelScheduledSave).toHaveBeenCalled()
      expect(together.follow.source.relocationSource!()).toBe('audiobook')
      together.audio.lastSave.value = { bookId: BOOK, at: 5 }
      together.audio.lastSave.value = { bookId: BOOK, at: 6 }
      await settle()
      expect(together.progress.noteAudiobookSave).toHaveBeenLastCalledWith(6)
      await together.pause()
      expect(together.follow.source.relocationSource!()).toBe('text')
      scope.stop()

      const apart = await setup({ syncsProgress: false })
      await apart.listenFrom(at(1, 0))
      expect(apart.follow.source.relocationSource!()).toBe('text')
      apart.audio.lastSave.value = { bookId: BOOK, at: 5 }
      await settle()
      expect(apart.progress.noteAudiobookSave).not.toHaveBeenCalled()
    })
  })

  describe('where it starts', () => {
    it('goes on from the sentence it stopped at when that is on the page', async () => {
      const { audio, listenFrom } = await setup()
      await listenFrom(at(1, 1, 4_000))
      expect(audio.play).toHaveBeenCalledOnce()
      expect(audio.playFrom).not.toHaveBeenCalled()
    })

    it('starts at the top of the page otherwise', async () => {
      const { audio, book, listenFrom } = await setup()
      await listenFrom(at(3, 1))
      expect(audio.playFrom).toHaveBeenCalledWith(at(1, 0, 0) / 1000)
      expect(book.page()).toEqual([1, 0])
    })

    it('goes on from where it stood when the times of the page cannot be had', async () => {
      const { audio, listenFrom } = await setup({ unreachable: 1 })
      await listenFrom(at(3, 1))
      expect(audio.play).toHaveBeenCalled()
      expect(audio.playFrom).not.toHaveBeenCalled()
    })

    it('reads from the sentence a selection is in', async () => {
      const { audio, book, follow } = await setup()
      book.turn(1)
      await follow.source.playFrom(book.select(1, 3))
      await settle()
      expect(audio.playFrom).toHaveBeenCalledWith(at(1, 3, 0) / 1000)
      expect(book.marked()).toBe('Chapter 1 sentence 3.')
    })

    it('waits for the player when it is still bringing the book back', async () => {
      const { audio, follow } = await setup()
      audio.open.mockImplementation((bookId) => {
        audio.session.value = { bookId }
        audio.status.value = 'loading'
        return Promise.resolve()
      })
      const pressed = follow.source.toggle()
      await settle()
      expect(audio.play).not.toHaveBeenCalled()
      audio.status.value = 'ready'
      await pressed
      expect(audio.play).toHaveBeenCalledOnce()
    })

    it('leaves every place alone in a peek', async () => {
      const { audio, follow, listenFrom } = await setup({ tracking: false })
      await listenFrom(at(1, 0))
      expect(audio.open).toHaveBeenCalledWith(BOOK, null, { peek: true })
      expect(follow.source.relocationSource!()).toBe('text')
    })
  })

  describe('while it is paused', () => {
    it('comes along when the reader reads on, and goes back to where it stopped', async () => {
      const { audio, book, listenFrom, pause } = await setup()
      await listenFrom(at(1, 0, 4_000))
      await pause()
      book.turn(1)
      await settle()
      expect(audio.movePaused).toHaveBeenLastCalledWith(at(1, 2, 0) / 1000)
      expect(book.page()).toEqual([1, 1])
      expect(book.marked()).toBeNull()

      book.turn(-1)
      await settle()
      expect(audio.movePaused).toHaveBeenLastCalledWith(at(1, 0, 4_000) / 1000)
      expect(book.marked()).toBe('Chapter 1 sentence 0.')
    })

    it('comes along to another chapter, which reports its layout first', async () => {
      const { audio, book, listenFrom, pause } = await setup()
      await listenFrom(at(1, 0))
      await pause()
      await book.jump(3, 2)
      await settle()
      expect(book.page()).toEqual([3, 1])
      expect(audio.movePaused).toHaveBeenLastCalledWith(at(3, 2, 0) / 1000)
    })

    it('shows where a jump on the player bar leads', async () => {
      const { book, listenFrom, pause, voiceAt } = await setup()
      await listenFrom(at(1, 0))
      await pause()
      await voiceAt(at(2, 3))
      expect([book.marked(), book.page()]).toEqual(['Chapter 2 sentence 3.', [2, 1]])
    })

    it('stays where it is when the two do not move together', async () => {
      const { audio, book, listenFrom, pause } = await setup({ syncsProgress: false })
      await listenFrom(at(1, 0))
      await pause()
      book.turn(1)
      await settle()
      expect(audio.movePaused).not.toHaveBeenCalled()
    })

    it('answers the player too when the reader keeps this place over another one', async () => {
      const { audio, follow, listenFrom, pause } = await setup()
      follow.keepPlace()
      expect(audio.dismissHandoff).not.toHaveBeenCalled()
      await listenFrom(at(1, 0))
      await pause()
      follow.keepPlace()
      expect(audio.dismissHandoff).toHaveBeenCalledOnce()
    })
  })

  it('takes the mark away when the player closes', async () => {
    const { audio, book, follow, listenFrom } = await setup()
    await listenFrom(at(1, 0))
    audio.wantPlay.value = false
    audio.session.value = null
    await settle()
    expect(book.marked()).toBeNull()
    expect(follow.isEngaged.value).toBe(false)
  })

  it('steps through the sentences by key, over chapter borders too', async () => {
    const { audio, follow, listenFrom, voiceAt } = await setup()
    const press = async (key: string) => {
      const taken = follow.handleKey(new KeyboardEvent('keydown', { key }))
      await settle()
      return taken
    }
    expect(await press('.')).toBe(false)
    await listenFrom(at(1, 0))
    await voiceAt(at(1, 3))
    expect(await press('.')).toBe(true)
    expect(audio.seekTo).toHaveBeenLastCalledWith(at(2, 0, 0) / 1000)
    await press(',')
    expect(audio.seekTo).toHaveBeenLastCalledWith(at(1, 3, 0) / 1000)
    await press(' ')
    expect(audio.toggle).toHaveBeenCalledOnce()
    await press('+')
    expect(audio.setSpeed).toHaveBeenLastCalledWith(1.25)
    expect(await press('ArrowRight')).toBe(false)
  })
})
