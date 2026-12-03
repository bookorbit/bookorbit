import { computed, onBeforeUnmount, ref, shallowRef, toValue, watch, type MaybeRefOrGetter } from 'vue'
import { useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import { STORY_GUIDE_IMPORT_MAX_BYTES, type StoryGuideImport, type StoryGuideImportBook } from '@bookorbit/types'

import { i18n } from '@/i18n'
import { errorMessage } from '@/lib/api-json'
import {
  decideStoryGuideImport,
  getStoryGuideImport,
  moveStoryGuideImport,
  removeStoryGuideImport,
  sendStoryGuideFile,
} from '../api/story-guide-files.api'
import { keepStoryGuideImport } from '../api/story-guide-imports.api'
import { storyGuideImportAnswer, storyGuideImportedText, type StoryGuideImportOutcome } from '../lib/story-guide-import-view'

export const STORY_GUIDE_IMPORT_FIRST_POLL_MS = 400
export const STORY_GUIDE_IMPORT_LONGEST_POLL_MS = 5_000

/**
 * - `file`: nothing chosen yet.
 * - `sending` and `checking`: on its way, and being compared with the book.
 * - `choose`: a person has to decide.
 * - `answer`: it is here already, or cannot be used.
 */
export type StoryGuideImportStep = 'file' | 'sending' | 'checking' | 'choose' | 'answer'
export type StoryGuideImportBusy = 'use' | 'keep' | 'again' | 'there' | 'wait' | 'cancel'

export interface StoryGuideImportInput {
  bookId: MaybeRefOrGetter<number>
  fileId: MaybeRefOrGetter<number | null>
  /** The book's status is worth asking for again. */
  changed: () => void
}

/**
 * One story guide file on its way into a book, from the choice of the file to what came of it. The
 * server checks it after the request, so closing the dialog meanwhile stops nothing: the page goes on
 * asking and says how it ended, and a guide that needs a decision waits on the book's card.
 */
export function useStoryGuideImport({ bookId, fileId, changed }: StoryGuideImportInput) {
  const t = i18n.global.t
  const router = useRouter()

  const open = ref(false)
  const step = ref<StoryGuideImportStep>('file')
  const item = shallowRef<StoryGuideImport | null>(null)
  /** What became of a file that was never sent, or of the import in `item`. */
  const outcome = shallowRef<StoryGuideImportOutcome | null>(null)
  const file = shallowRef<{ name: string; size: number } | null>(null)
  const error = ref<string | null>(null)
  const busy = ref<StoryGuideImportBusy | null>(null)
  const answer = computed(() => (outcome.value ? storyGuideImportAnswer(outcome.value) : null))

  /** Bumped whenever this import is let go, so an answer still on its way to it is dropped. */
  let run = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let sending: AbortController | null = null
  /** Something is on its way to the server or being checked there, with the dialog open or not. */
  let underWay = false

  /** What is shown stays, as a dialog that closes must not change on its way out. */
  function letGo() {
    run += 1
    if (timer) clearTimeout(timer)
    timer = null
    sending?.abort()
    sending = null
    underWay = false
  }

  function startOver() {
    letGo()
    step.value = 'file'
    item.value = null
    outcome.value = null
    file.value = null
    error.value = null
    busy.value = null
  }

  /** Opens the dialog: on the import still being checked when there is one, else on the choice of a file. */
  function start() {
    if (!underWay) startOver()
    open.value = true
  }

  /** Opens the dialog on an import the server has, such as one that waits for a decision. */
  function resume(id: number) {
    if (!underWay || item.value?.id !== id) {
      startOver()
      step.value = 'checking'
      underWay = true
      void poll(id, 0)
    }
    open.value = true
  }

  async function choose(chosen: File) {
    startOver()
    const current = run
    file.value = { name: chosen.name, size: chosen.size }
    if (chosen.size === 0 || chosen.size > STORY_GUIDE_IMPORT_MAX_BYTES) {
      outcome.value = { status: 'refused', reason: chosen.size === 0 ? 'damaged' : 'too-large' }
      step.value = 'answer'
      return
    }
    step.value = 'sending'
    underWay = true
    sending = new AbortController()
    try {
      const sent = await sendStoryGuideFile(toValue(bookId), toValue(fileId), chosen, sending.signal)
      if (current !== run) return
      sending = null
      show(sent)
    } catch (reason) {
      if (current !== run) return
      fail(reason, 'book.detail.storyGuide.import.failed.send')
    }
  }

  function fail(reason: unknown, key: string) {
    const said = errorMessage(reason, key)
    if (open.value) {
      startOver()
      error.value = said
    } else {
      letGo()
      toast.error(said)
    }
  }

  /** Goes by where the import is now: on to the next question, or to what came of it. */
  function show(next: StoryGuideImport) {
    item.value = next
    error.value = null
    busy.value = null
    underWay = next.status === 'checking'
    if (underWay) {
      step.value = 'checking'
      void poll(next.id, STORY_GUIDE_IMPORT_FIRST_POLL_MS)
      return
    }
    changed()
    if (next.status === 'choose') {
      step.value = 'choose'
      return
    }
    if (next.status === 'attached') {
      sayImported(next)
      finish()
      return
    }
    if (next.status === 'kept') {
      finish()
      return
    }
    if (next.status === 'waiting') {
      toast.success(t('book.detail.storyGuide.import.kept'), {
        action: { label: t('book.detail.storyGuide.import.keptOpen'), onClick: () => void router.push({ name: 'jobs-imported-guides' }) },
      })
      finish()
      return
    }
    outcome.value = next
    if (open.value) {
      step.value = 'answer'
      return
    }
    const said = storyGuideImportAnswer(next)
    const tell = next.status === 'unchanged' ? toast.info : toast.error
    tell(said.title, { description: said.body })
    forget()
    letGo()
  }

  function finish() {
    open.value = false
    letGo()
  }

  function sayImported(next: StoryGuideImport) {
    const book = next.book
    const elsewhere = book !== null && book.bookId !== toValue(bookId)
    const title = elsewhere
      ? t('book.detail.storyGuide.import.addedTo', { title: book.title?.trim() || t('book.untitled') })
      : t('book.detail.storyGuide.import.added')
    toast.success(title, {
      description: storyGuideImportedText(next.guide),
      ...(elsewhere
        ? {
            action: {
              label: t('book.detail.storyGuide.import.openBook'),
              onClick: () => void router.push({ name: 'book-detail', params: { bookId: book.bookId } }),
            },
          }
        : {}),
    })
  }

  /** Asks how the import is doing, less and less often. Without a connection it keeps asking. */
  async function poll(id: number, wait: number) {
    const current = run
    if (timer) clearTimeout(timer)
    await new Promise<void>((resolve) => {
      timer = setTimeout(resolve, wait)
    })
    if (current !== run) return
    timer = null
    const later = Math.min(Math.max(wait, STORY_GUIDE_IMPORT_FIRST_POLL_MS) * 1.5, STORY_GUIDE_IMPORT_LONGEST_POLL_MS)
    let next: StoryGuideImport | null
    try {
      next = await getStoryGuideImport(id)
    } catch {
      if (current === run) void poll(id, later)
      return
    }
    if (current !== run) return
    if (!next) {
      changed()
      fail(null, 'book.detail.storyGuide.import.failed.gone')
      return
    }
    if (next.status === 'checking') {
      item.value = next
      void poll(id, later)
    } else {
      show(next)
    }
  }

  /** Sends something about the import and goes by the answer; a failure leaves the question open. */
  async function send(action: StoryGuideImportBusy, request: () => Promise<StoryGuideImport>, key: string) {
    if (busy.value) return
    const current = run
    busy.value = action
    error.value = null
    underWay = true
    try {
      const next = await request()
      if (current === run) show(next)
    } catch (reason) {
      if (current !== run) return
      if (!open.value) {
        fail(reason, key)
        return
      }
      underWay = false
      busy.value = null
      error.value = errorMessage(reason, key)
    }
  }

  function decide(use: boolean) {
    const asked = item.value
    if (!asked) return
    const tag = asked.compare?.tag ?? null
    void send(use ? 'use' : 'keep', () => decideStoryGuideImport(asked.id, { use, tag }), 'book.detail.storyGuide.import.failed.decide')
  }

  function move(action: 'again' | 'there', target: StoryGuideImportBook | null | undefined) {
    const refused = item.value
    if (!refused || !target) return
    const request = { bookId: target.bookId, ...(target.fileId === null ? {} : { fileId: target.fileId }) }
    void send(action, () => moveStoryGuideImport(refused.id, request), 'book.detail.storyGuide.import.failed.send')
  }

  /** On the same book, once what was in the way is gone. */
  function tryAgain() {
    move('again', item.value?.book)
  }

  /** On the book here that the guide does fit. */
  function tryThere() {
    move('there', item.value?.suggestion)
  }

  /** Keeps the guide until a book arrives that it is for. */
  function keepForLater() {
    const refused = item.value
    if (refused) void send('wait', () => keepStoryGuideImport(refused.id), 'book.detail.storyGuide.import.failed.keep')
  }

  /** Ends it before anything is changed. */
  async function cancel() {
    const asked = item.value
    if (step.value === 'sending' || !asked) {
      finish()
      changed()
      return
    }
    if (busy.value) return
    const current = run
    busy.value = 'cancel'
    try {
      await removeStoryGuideImport(asked.id)
      if (current === run) finish()
      changed()
    } catch (reason) {
      if (current !== run) return
      busy.value = null
      error.value = errorMessage(reason, 'book.detail.storyGuide.import.failed.cancel')
    }
  }

  /** A refused file was answered for on the spot, so nothing of it has to stay. */
  function forget() {
    const refused = item.value
    if (refused?.status === 'refused') void removeStoryGuideImport(refused.id).catch(() => undefined)
  }

  /** Back to the choice of a file, after one that could not be used. */
  function another() {
    forget()
    startOver()
  }

  /** What is being sent or checked goes on; a question waits on the book's card. */
  function close() {
    open.value = false
    if (underWay) return
    if (step.value === 'answer') forget()
    letGo()
  }

  watch(
    () => toValue(bookId),
    () => {
      open.value = false
      letGo()
    },
  )
  onBeforeUnmount(letGo)

  return { open, step, item, file, answer, error, busy, start, resume, choose, decide, tryAgain, tryThere, keepForLater, cancel, another, close }
}

export type StoryGuideImportFlow = ReturnType<typeof useStoryGuideImport>
