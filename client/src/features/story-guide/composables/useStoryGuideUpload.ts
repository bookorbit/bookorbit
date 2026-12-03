import { computed, readonly, ref, shallowRef } from 'vue'
import { toast } from 'vue-sonner'
import { STORY_GUIDE_BATCH_ENDED, STORY_GUIDE_IMPORTS_FULL } from '@bookorbit/types'

import { i18n } from '@/i18n'
import { NetworkError } from '@/lib/api'
import { ApiError } from '@/lib/api-json'
import { createUuid } from '@/lib/uuid'
import { listStoryGuideImports, sendStoryGuideToShelves } from '../api/story-guide-imports.api'
import { guidesIn, type PickedGuide, type PickedProblem } from '../lib/story-guide-picked-files'

/** Guides are small, so a few at a time keep a slow connection from being idle between them. */
const AT_ONCE = 3
/** Waits before a file is sent again after the connection or the server failed. */
const RETRIES = [1_000, 3_000, 8_000]
/** The server takes some hundred files a minute. */
const THROTTLED = 10_000
const THROTTLED_MAX = 30
/** How soon a full account is looked at again while its files are being checked. */
const FULL = 3_000
/** So many files in a row that the server fails on are not about the files. */
const FAILED_MAX = 5

/**
 * Why files stayed here.
 * - `connection`: the server could not be reached, or failed on one after the other.
 * - `full`: the account has as many undecided imports as it may.
 * - `ended`: they were stopped from somewhere else, or the page slept for too long.
 * - `refused`: this account may not import any more.
 * - `failed`: the server or this device failed on these alone.
 */
export type StoryGuideUnsentReason = 'connection' | 'full' | 'ended' | 'refused' | 'failed'

export interface StoryGuideUnsent {
  reason: StoryGuideUnsentReason
  guides: PickedGuide[]
}

interface Run {
  id: string
  total: number
  sent: number
}

/** One for the whole app, so that sending goes on while another page is open. */
const run = ref<Run | null>(null)
const reading = ref(false)
const unsent = shallowRef<StoryGuideUnsent | null>(null)
const problems = shallowRef<PickedProblem[]>([])
/** Nothing in what was picked last was a guide. */
const nothing = ref(false)
/** Batches this page will send nothing more of, though the server still waits for some of their files. */
const given = shallowRef<ReadonlySet<string>>(new Set())
const next: PickedGuide[][] = []
let abort: AbortController | null = null
let watched = 0

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (event) => {
    if (run.value) event.preventDefault()
  })
}

class Halt extends Error {
  constructor(readonly reason: StoryGuideUnsentReason) {
    super(reason)
  }
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer)
      reject(new DOMException('stopped', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop)
      resolve()
    }, ms)
    if (signal.aborted) stop()
    else signal.addEventListener('abort', stop, { once: true })
  })
}

/** Whether room will come by itself, as files that were sent are checked. */
async function roomComes(): Promise<boolean> {
  try {
    return (await listStoryGuideImports()).counts.checking > 0
  } catch {
    return true
  }
}

/** True once the server has it, false when it failed on this file alone. Anything that concerns the rest is thrown. */
async function sendOne(batch: { id: string; files: number }, guide: PickedGuide, signal: AbortSignal): Promise<boolean> {
  let file: Blob
  try {
    file = await guide.read()
  } catch {
    return false
  }
  let failures = 0
  let throttled = 0
  for (;;) {
    try {
      await sendStoryGuideToShelves(batch, guide.name, file, signal)
      return true
    } catch (reason) {
      signal.throwIfAborted()
      const answer = reason instanceof ApiError ? reason : null
      if (answer?.errorCode === STORY_GUIDE_BATCH_ENDED) throw new Halt('ended')
      if (answer?.errorCode === STORY_GUIDE_IMPORTS_FULL) {
        if (!(await roomComes())) throw new Halt('full')
        await pause(FULL, signal)
      } else if (answer?.status === 429) {
        if (++throttled > THROTTLED_MAX) throw new Halt('connection')
        await pause(THROTTLED, signal)
      } else if (answer && (answer.status === 401 || answer.status === 403)) {
        throw new Halt('refused')
      } else if (answer && answer.status < 500) {
        return false
      } else {
        const wait = RETRIES[failures++]
        if (wait !== undefined) await pause(wait, signal)
        else if (reason instanceof NetworkError) throw new Halt('connection')
        else return false
      }
    }
  }
}

async function go(guides: PickedGuide[]): Promise<void> {
  const current: Run = { id: createUuid(), total: guides.length, sent: 0 }
  const controller = new AbortController()
  abort = controller
  run.value = current
  const batch = { id: current.id, files: guides.length }
  const sent = new Set<PickedGuide>()
  let at = 0
  let failedInARow = 0
  let reason: StoryGuideUnsentReason | null = null
  const work = async () => {
    while (at < guides.length && !controller.signal.aborted) {
      const guide = guides[at++]!
      try {
        if (await sendOne(batch, guide, controller.signal)) {
          sent.add(guide)
          failedInARow = 0
          if (run.value?.id === current.id) run.value = { ...current, sent: sent.size }
        } else if (++failedInARow >= FAILED_MAX) {
          throw new Halt('connection')
        }
      } catch (error) {
        // The first one to find out stops the others; those it stops have nothing to add.
        if (!controller.signal.aborted) reason = error instanceof Halt ? error.reason : 'connection'
        controller.abort()
      }
    }
  }
  await Promise.all(Array.from({ length: AT_ONCE }, work))
  if (run.value?.id !== current.id) return
  run.value = null
  abort = null
  const left = guides.filter((guide) => !sent.has(guide))
  if (left.length > 0) {
    given.value = new Set([...given.value, current.id])
    keep({ reason: reason ?? 'failed', guides: left })
  }
  const more = next.shift()
  if (more) void go(more)
}

function keep(now: StoryGuideUnsent) {
  unsent.value = { reason: now.reason, guides: [...(unsent.value?.guides ?? []), ...now.guides] }
  if (watched > 0) return
  const t = i18n.global.t
  toast.error(t('storyGuideImports.unsent.title', { count: unsent.value.guides.length }), { description: t('storyGuideImports.unsent.elsewhere') })
}

function start(guides: PickedGuide[]) {
  if (guides.length === 0) return
  if (run.value) next.push(guides)
  else void go(guides)
}

/** Sends story guides and ZIPs of them. Files picked while others are on their way follow them. */
async function send(files: readonly File[]): Promise<void> {
  // Files that were not sent before can still be.
  problems.value = []
  nothing.value = false
  reading.value = true
  try {
    const found = await guidesIn(files)
    problems.value = found.problems
    nothing.value = found.guides.length === 0 && found.problems.length === 0
    start(found.guides)
  } finally {
    reading.value = false
  }
}

function sendRest() {
  const rest = unsent.value?.guides ?? []
  unsent.value = null
  start(rest)
}

/** Forgets what went wrong, and the files that were not sent. */
function dismiss() {
  unsent.value = null
  problems.value = []
  nothing.value = false
}

/** Sends nothing more. What the server has is not touched. */
export function stopStoryGuideUpload(): void {
  next.length = 0
  if (run.value) given.value = new Set([...given.value, run.value.id])
  run.value = null
  abort?.abort()
  abort = null
  dismiss()
}

/** While a page shows how sending goes, nothing else has to say so. */
function watchUpload(): () => void {
  watched += 1
  return () => {
    watched -= 1
  }
}

/** Story guides on their way to the server, whichever page is open. */
export function useStoryGuideUpload() {
  return {
    run: readonly(run),
    sending: computed(() => run.value !== null),
    reading: readonly(reading),
    unsent,
    problems,
    nothing: readonly(nothing),
    given,
    send,
    sendRest,
    dismiss,
    stop: stopStoryGuideUpload,
    watchUpload,
  }
}
