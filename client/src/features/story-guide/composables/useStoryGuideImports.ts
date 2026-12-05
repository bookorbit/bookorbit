import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import {
  STORY_GUIDE_IMPORT_PAGE_MAX,
  type StoryGuideImport,
  type StoryGuideImportGroup,
  type StoryGuideImportList,
  type StoryGuideImportsChanged,
} from '@bookorbit/types'

import { actOnJobs } from '@/features/jobs/api/jobs.api'
import { listenToJobs } from '@/features/jobs/lib/jobs-socket'
import { restoreStoryGuide, moveStoryGuideImport, removeStoryGuideImport } from '../api/story-guide-files.api'
import { decideStoryGuideImports, listStoryGuideImports, removeStoryGuideImports } from '../api/story-guide-imports.api'
import { useStoryGuideUpload } from './useStoryGuideUpload'

/** What is listed, in this order. Files being checked are only counted. */
export const STORY_GUIDE_LISTED_GROUPS = ['choose', 'waiting', 'refused', 'done'] as const satisfies readonly StoryGuideImportGroup[]
export type StoryGuideListedGroup = (typeof STORY_GUIDE_LISTED_GROUPS)[number]

/** Rows of a group before anybody asks for more, and how many more come then. */
export const STORY_GUIDE_ROWS_FIRST = 5
export const STORY_GUIDE_ROWS_MORE = 50
/** Changes are read at most this often, and less often while many rows are open. */
export const STORY_GUIDE_IMPORTS_GAP_MS = 2_000
export const STORY_GUIDE_IMPORTS_LONG_GAP_MS = 10_000
const MANY_ROWS = 2 * STORY_GUIDE_IMPORT_PAGE_MAX
/** While the socket is down the list is read this often instead. */
export const STORY_GUIDE_IMPORTS_POLL_MS = 10_000

type Rows = Record<StoryGuideListedGroup, StoryGuideImport[]>

export type StoryGuideImportsAction = 'use' | 'keep' | 'remove' | 'stop' | 'row'

const none = (): Rows => ({ choose: [], waiting: [], refused: [], done: [] })

/**
 * The caller's imported story guides, by what is left to do about them, while files are sent and checked
 * and long after. Read again whenever the server says that something changed.
 */
export function useStoryGuideImports() {
  const upload = useStoryGuideUpload()
  const list = shallowRef<Omit<StoryGuideImportList, 'items'> | null>(null)
  const rows = shallowRef<Rows>(none())
  const shown = ref<Record<StoryGuideListedGroup, number>>({
    choose: STORY_GUIDE_ROWS_FIRST,
    waiting: STORY_GUIDE_ROWS_FIRST,
    refused: STORY_GUIDE_ROWS_FIRST,
    done: STORY_GUIDE_ROWS_FIRST,
  })
  const loading = ref(true)
  const failed = ref(false)
  const acting = ref<StoryGuideImportsAction | null>(null)

  const counts = computed(() => list.value?.counts ?? null)
  const groups = computed(() => STORY_GUIDE_LISTED_GROUPS.filter((group) => (counts.value?.[group] ?? 0) > 0))
  /** Nothing here, and nothing on its way. */
  const empty = computed(() => list.value !== null && groups.value.length === 0 && progress.value === null)

  /** Files being checked, with those still to come. Null when there are none. */
  const progress = computed<{ done: number; total: number; stoppable: boolean } | null>(() => {
    const checking = counts.value?.checking ?? 0
    // Files that stay here are not waited for, though the server does for a while.
    const runs = (list.value?.runs ?? []).filter((run) => checking > 0 || !upload.given.value.has(run.id))
    const own = upload.run.value
    const known = own === null || runs.some((run) => run.id === own.id)
    const done = runs.reduce((sum, run) => sum + run.done, 0)
    const total = runs.reduce((sum, run) => sum + run.total, 0) + (known ? 0 : own.total)
    if (total > 0) return { done, total, stoppable: true }
    return checking > 0 ? { done: 0, total: checking, stoppable: false } : null
  })

  let generation = 0
  let mounted = false
  let live = false
  let stale = false
  let readAt = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let pollTimer: ReturnType<typeof setInterval> | null = null
  const stops: (() => void)[] = []

  async function readGroup(group: StoryGuideListedGroup, count: number): Promise<StoryGuideImport[]> {
    const pages: StoryGuideImport[] = []
    const wanted = Math.min(count, shown.value[group])
    while (pages.length < wanted) {
      const limit = Math.min(STORY_GUIDE_IMPORT_PAGE_MAX, wanted - pages.length)
      const { items } = await listStoryGuideImports({ group, offset: pages.length, limit })
      pages.push(...items)
      if (items.length < limit) break
    }
    // A row that moved up between two pages would be there twice.
    return [...new Map(pages.map((item) => [item.id, item])).values()]
  }

  async function load(): Promise<void> {
    const current = ++generation
    readAt = Date.now()
    if (timer) clearTimeout(timer)
    timer = null
    try {
      const { items: _none, ...next } = await listStoryGuideImports()
      const read = await Promise.all(STORY_GUIDE_LISTED_GROUPS.map((group) => readGroup(group, next.counts[group])))
      if (current !== generation) return
      rows.value = Object.fromEntries(STORY_GUIDE_LISTED_GROUPS.map((group, at) => [group, read[at]!])) as Rows
      list.value = next
      failed.value = false
    } catch {
      if (current === generation) failed.value = true
    } finally {
      if (current === generation) loading.value = false
    }
  }

  function soon(): void {
    if (!mounted || timer) return
    if (document.visibilityState === 'hidden') {
      stale = true
      return
    }
    const open = STORY_GUIDE_LISTED_GROUPS.reduce((sum, group) => sum + rows.value[group].length, 0)
    const gap = open > MANY_ROWS ? STORY_GUIDE_IMPORTS_LONG_GAP_MS : STORY_GUIDE_IMPORTS_GAP_MS
    timer = setTimeout(() => void load(), Math.max(0, readAt + gap - Date.now()))
  }

  function setLive(next: boolean): void {
    live = next
    if (pollTimer) clearInterval(pollTimer)
    pollTimer = null
    if (!live && mounted) pollTimer = setInterval(soon, STORY_GUIDE_IMPORTS_POLL_MS)
    // What changed while the socket was down was never pushed.
    else if (live) soon()
  }

  function handleVisibility(): void {
    if (document.visibilityState !== 'visible' || !stale) return
    stale = false
    soon()
  }

  onMounted(() => {
    mounted = true
    void load()
    stops.push(
      upload.watchUpload(),
      listenToJobs({
        changed: (event) => {
          if (event.type === 'story-guide-import') soon()
        },
        live: setLive,
      }),
    )
    if (!live) setLive(false)
    document.addEventListener('visibilitychange', handleVisibility)
  })

  onBeforeUnmount(() => {
    mounted = false
    generation += 1
    for (const stop of stops.splice(0)) stop()
    if (timer) clearTimeout(timer)
    if (pollTimer) clearInterval(pollTimer)
    document.removeEventListener('visibilitychange', handleVisibility)
  })

  async function more(group: StoryGuideListedGroup): Promise<void> {
    shown.value = { ...shown.value, [group]: shown.value[group] + STORY_GUIDE_ROWS_MORE }
    await load()
  }

  /** One thing at a time, and the list as it is afterwards, whether it worked or not. Null while something else is under way. */
  async function act<T>(action: StoryGuideImportsAction, work: () => Promise<T>): Promise<T | null> {
    if (acting.value) return null
    acting.value = action
    try {
      return await work()
    } finally {
      await load()
      acting.value = null
    }
  }

  /** Only about the imports that were counted here: what came since is left to be looked at. */
  function decideAll(use: boolean): Promise<StoryGuideImportsChanged | null> {
    const asOf = list.value?.asOf
    return asOf ? act(use ? 'use' : 'keep', () => decideStoryGuideImports(use, asOf)) : Promise.resolve(null)
  }

  function removeAll(group: StoryGuideListedGroup): Promise<StoryGuideImportsChanged | null> {
    return act('remove', () => removeStoryGuideImports(group))
  }

  function remove(item: StoryGuideImport): Promise<void | null> {
    return act('row', () => removeStoryGuideImport(item.id))
  }

  /** Tries a guide on a book: another one, or the same once more. */
  function moveTo(item: StoryGuideImport, bookId: number, fileId: number | null = null): Promise<StoryGuideImport | null> {
    return act('row', () => moveStoryGuideImport(item.id, { bookId, ...(fileId === null ? {} : { fileId }) }))
  }

  /** Puts back the guide that an import took the place of. True once the book has it. */
  async function putBack({ book, previous }: StoryGuideImport): Promise<boolean | null> {
    if (!book || !previous) return null
    const status = await act('row', () => restoreStoryGuide(book.bookId, book.fileId, previous.tag))
    return status && status.previous?.tag !== previous.tag
  }

  /** Sends no more files, and forgets those that are not checked yet. What was added stays. */
  async function stop(): Promise<void> {
    const ids = new Set((list.value?.runs ?? []).map((run) => run.id))
    if (upload.run.value) ids.add(upload.run.value.id)
    upload.stop()
    await act('stop', () => actOnJobs({ action: 'cancel', ids: [...ids].map((id) => `story-guide-import:${id}`) }))
  }

  return {
    upload,
    list,
    rows,
    counts,
    groups,
    empty,
    progress,
    loading,
    failed,
    acting,
    load,
    more,
    decideAll,
    removeAll,
    remove,
    moveTo,
    putBack,
    stop,
  }
}

export type StoryGuideImports = ReturnType<typeof useStoryGuideImports>
