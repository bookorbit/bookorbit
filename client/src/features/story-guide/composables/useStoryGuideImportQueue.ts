import { computed, ref, shallowRef } from 'vue'
import { STORY_GUIDE_IMPORT_PAGE_MAX, type StoryGuideImport } from '@bookorbit/types'

import { errorMessage } from '@/lib/api-json'
import { decideStoryGuideImport, getStoryGuideImport } from '../api/story-guide-files.api'
import { listStoryGuideImports } from '../api/story-guide-imports.api'
import type { StoryGuideImportBusy } from './useStoryGuideImport'

/** Every import that waits for a choice, the oldest first. There are ten pages of them at most. */
async function waitingForAChoice(): Promise<number[]> {
  const ids = new Set<number>()
  for (let offset = 0; ; offset += STORY_GUIDE_IMPORT_PAGE_MAX) {
    const { items } = await listStoryGuideImports({ group: 'choose', offset, limit: STORY_GUIDE_IMPORT_PAGE_MAX })
    for (const { id } of items) ids.add(id)
    if (items.length < STORY_GUIDE_IMPORT_PAGE_MAX) return [...ids]
  }
}

/**
 * The imports that wait for a choice, one book after another. A choice goes on to the next book that is
 * still open, and the dialog closes after the last one.
 */
export function useStoryGuideImportQueue(changed: () => void) {
  const open = ref(false)
  const ids = shallowRef<number[]>([])
  const decided = shallowRef<ReadonlySet<number>>(new Set())
  const at = ref(0)
  const item = shallowRef<StoryGuideImport | null>(null)
  const error = ref<string | null>(null)
  const busy = ref<StoryGuideImportBusy | null>(null)
  /** Bumped whenever another import is shown, so an answer about one before is dropped. */
  let run = 0

  const isOpen = (index: number) => !decided.value.has(ids.value[index]!)
  const before = computed(() => ids.value.reduce((last, _, index) => (index < at.value && isOpen(index) ? index : last), -1))
  const after = computed(() => ids.value.findIndex((_, index) => index > at.value && isOpen(index)))
  const position = computed(() => (ids.value.length > 0 ? { at: at.value + 1, total: ids.value.length } : null))

  /** Starts with this import, or with the one that has waited the longest. */
  async function start(first: number | null = null): Promise<void> {
    const current = ++run
    open.value = true
    ids.value = []
    decided.value = new Set()
    at.value = 0
    item.value = null
    error.value = null
    busy.value = null
    try {
      const found = await waitingForAChoice()
      if (current !== run) return
      ids.value = first === null || found.includes(first) ? found : [first, ...found]
      if (ids.value.length > 0) await show(first === null ? 0 : ids.value.indexOf(first))
      else close()
    } catch (reason) {
      if (current === run) error.value = errorMessage(reason, 'book.detail.storyGuide.import.failed.load')
    }
  }

  /** The book before it stays on screen until this one is there, so the dialog does not fold and unfold. */
  async function show(index: number): Promise<void> {
    const current = ++run
    const id = ids.value[index]!
    error.value = null
    if (item.value) busy.value ??= 'wait'
    try {
      const next = await getStoryGuideImport(id)
      if (current !== run) return
      at.value = index
      // Decided about in another window, or gone with its book.
      if (next?.status !== 'choose') return settle(id)
      item.value = next
    } catch (reason) {
      if (current !== run) return
      at.value = index
      item.value = null
      error.value = errorMessage(reason, 'book.detail.storyGuide.import.failed.load')
    }
    busy.value = null
  }

  function settle(id: number) {
    decided.value = new Set([...decided.value, id])
    goOn()
  }

  function goOn() {
    if (after.value >= 0) void show(after.value)
    else close()
  }

  function previous() {
    if (before.value >= 0 && !busy.value) void show(before.value)
  }

  /** Leaves this one as it is. After the last one, that is it. */
  function skip() {
    if (!busy.value) goOn()
  }

  async function decide(use: boolean): Promise<void> {
    const asked = item.value
    if (!asked || busy.value) return
    const current = run
    busy.value = use ? 'use' : 'keep'
    error.value = null
    try {
      await decideStoryGuideImport(asked.id, { use, tag: asked.compare?.tag ?? null })
      changed()
      if (current === run) settle(asked.id)
    } catch (reason) {
      if (current !== run) return
      busy.value = null
      error.value = errorMessage(reason, 'book.detail.storyGuide.import.failed.decide')
    }
  }

  function retry() {
    if (ids.value.length > 0) void show(at.value)
    else void start()
  }

  function close() {
    run += 1
    open.value = false
  }

  return {
    open,
    position,
    item,
    error,
    busy,
    hasPrevious: computed(() => before.value >= 0),
    hasNext: computed(() => after.value >= 0),
    start,
    previous,
    skip,
    decide,
    retry,
    close,
  }
}

export type StoryGuideImportQueue = ReturnType<typeof useStoryGuideImportQueue>
