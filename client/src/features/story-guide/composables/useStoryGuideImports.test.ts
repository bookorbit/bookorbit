import { defineComponent, h } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JobsChangedEvent, StoryGuideImport, StoryGuideImportGroup, StoryGuideImportList, StoryGuideStatus } from '@bookorbit/types'
import type * as JobsApi from '@/features/jobs/api/jobs.api'
import type { JobsListener } from '@/features/jobs/lib/jobs-socket'
import type * as FilesApi from '../api/story-guide-files.api'
import type * as ImportsApi from '../api/story-guide-imports.api'

const jobs = vi.hoisted(() => ({ listener: null as JobsListener | null, stop: vi.fn<() => void>() }))

vi.mock('@/features/jobs/api/jobs.api', () => ({ actOnJobs: vi.fn<typeof JobsApi.actOnJobs>() }))
vi.mock('@/features/jobs/lib/jobs-socket', () => ({
  listenToJobs: (listener: JobsListener) => {
    jobs.listener = listener
    return jobs.stop
  },
}))
vi.mock('../api/story-guide-files.api', () => ({
  moveStoryGuideImport: vi.fn<typeof FilesApi.moveStoryGuideImport>(),
  removeStoryGuideImport: vi.fn<typeof FilesApi.removeStoryGuideImport>(),
  restoreStoryGuide: vi.fn<typeof FilesApi.restoreStoryGuide>(),
}))
vi.mock('../api/story-guide-imports.api', () => ({
  decideStoryGuideImports: vi.fn<typeof ImportsApi.decideStoryGuideImports>(),
  listStoryGuideImports: vi.fn<typeof ImportsApi.listStoryGuideImports>(),
  removeStoryGuideImports: vi.fn<typeof ImportsApi.removeStoryGuideImports>(),
  sendStoryGuideToShelves: vi.fn<typeof ImportsApi.sendStoryGuideToShelves>(),
}))

import { actOnJobs } from '@/features/jobs/api/jobs.api'
import * as filesApi from '../api/story-guide-files.api'
import * as importsApi from '../api/story-guide-imports.api'
import { STORY_GUIDE_IMPORTS_GAP_MS, STORY_GUIDE_IMPORTS_POLL_MS, useStoryGuideImports } from './useStoryGuideImports'

const files = vi.mocked(filesApi)
const imports = vi.mocked(importsApi)
const AS_OF = '2026-12-02T10:00:00.000Z'

let there: Record<StoryGuideImportGroup, number>
let runs: StoryGuideImportList['runs']

const row = (group: StoryGuideImportGroup, at: number) =>
  ({ id: at + 1000 * ['checking', 'choose', 'waiting', 'refused', 'done'].indexOf(group) }) as StoryGuideImport
/** The requests for rows since the last call. */
function read() {
  const pages = imports.listStoryGuideImports.mock.calls.flatMap(([page]) => (page ? [`${page.group} ${page.offset}+${page.limit}`] : []))
  imports.listStoryGuideImports.mockClear()
  return pages
}

async function mountList() {
  let list!: ReturnType<typeof useStoryGuideImports>
  const wrapper = mount(
    defineComponent({
      setup() {
        list = useStoryGuideImports()
        return () => h('div')
      },
    }),
  )
  jobs.listener!.live(true)
  await flushPromises()
  return { list, wrapper }
}

const push = (type: string) => jobs.listener!.changed({ type } as JobsChangedEvent)

describe('useStoryGuideImports', () => {
  enableAutoUnmount(afterEach)

  beforeEach(() => {
    vi.useFakeTimers()
    vi.resetAllMocks()
    there = { checking: 0, choose: 0, waiting: 0, refused: 0, done: 0 }
    runs = []
    imports.listStoryGuideImports.mockImplementation(async (page) => ({
      items: page
        ? Array.from({ length: Math.max(0, Math.min(page.limit, there[page.group] - page.offset)) }, (_, at) => row(page.group, page.offset + at))
        : [],
      counts: { ...there },
      attached: 1,
      runs,
      asOf: AS_OF,
    }))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('reads a few rows of each group there is, and more when asked', async () => {
    Object.assign(there, { choose: 3, done: 240 })
    const { list } = await mountList()
    expect(list.groups.value).toEqual(['choose', 'done'])
    expect([list.rows.value.choose.length, list.rows.value.done.length, list.loading.value, list.empty.value]).toEqual([3, 5, false, false])
    expect(read()).toEqual(['choose 0+3', 'done 0+5'])
    await list.more('done')
    expect(read()).toEqual(['choose 0+3', 'done 0+55'])
    await list.more('done')
    expect(read()).toEqual(['choose 0+3', 'done 0+100', 'done 100+5'])
    expect(list.rows.value.done).toHaveLength(105)
  })

  it('says when there is nothing, and when it could not be read', async () => {
    expect((await mountList()).list.empty.value).toBe(true)
    imports.listStoryGuideImports.mockRejectedValue(new Error('x'))
    const { list } = await mountList()
    expect([list.failed.value, list.empty.value, list.loading.value]).toEqual([true, false, false])
    imports.listStoryGuideImports.mockReset().mockResolvedValue({ items: [], counts: there, attached: 0, runs: [], asOf: AS_OF })
    await list.load()
    expect([list.failed.value, list.empty.value]).toEqual([false, true])
  })

  it('reads again when imports changed, once for many changes', async () => {
    await mountList()
    await vi.advanceTimersByTimeAsync(STORY_GUIDE_IMPORTS_GAP_MS)
    imports.listStoryGuideImports.mockClear()
    push('story-guide')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(imports.listStoryGuideImports).not.toHaveBeenCalled()
    for (let at = 0; at < 20; at++) push('story-guide-import')
    await vi.advanceTimersByTimeAsync(10)
    expect(imports.listStoryGuideImports).toHaveBeenCalledOnce()
    push('story-guide-import')
    await vi.advanceTimersByTimeAsync(STORY_GUIDE_IMPORTS_GAP_MS / 2)
    expect(imports.listStoryGuideImports).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(STORY_GUIDE_IMPORTS_GAP_MS / 2)
    expect(imports.listStoryGuideImports).toHaveBeenCalledTimes(2)
  })

  it('looks by itself while the socket is down, and not at all once the page is closed', async () => {
    const { wrapper } = await mountList()
    await vi.advanceTimersByTimeAsync(STORY_GUIDE_IMPORTS_GAP_MS)
    imports.listStoryGuideImports.mockClear()
    jobs.listener!.live(false)
    await vi.advanceTimersByTimeAsync(STORY_GUIDE_IMPORTS_POLL_MS + 10)
    expect(imports.listStoryGuideImports).toHaveBeenCalledOnce()
    wrapper.unmount()
    expect(jobs.stop).toHaveBeenCalledOnce()
    push('story-guide-import')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(imports.listStoryGuideImports).toHaveBeenCalledOnce()
  })

  it('counts files on their way and those being checked as one', async () => {
    there.checking = 4
    runs = [
      { id: 'a', done: 6, total: 10 },
      { id: 'b', done: 1, total: 5 },
    ]
    const { list } = await mountList()
    expect(list.progress.value).toEqual({ done: 7, total: 15, stoppable: true })
    runs = []
    await list.load()
    expect(list.progress.value).toEqual({ done: 0, total: 4, stoppable: false })
    there.checking = 0
    await list.load()
    expect(list.progress.value).toBeNull()
  })

  it('decides only about what was listed, and lists the rest again', async () => {
    there.choose = 3
    const { list } = await mountList()
    imports.decideStoryGuideImports.mockImplementation(async () => {
      there.choose = 1
      return { changed: 2 }
    })
    const deciding = list.decideAll(true)
    expect(list.acting.value).toBe('use')
    await expect(list.removeAll('choose')).resolves.toBeNull()
    await expect(deciding).resolves.toEqual({ changed: 2 })
    expect(imports.decideStoryGuideImports).toHaveBeenCalledExactlyOnceWith(true, AS_OF)
    expect(imports.removeStoryGuideImports).not.toHaveBeenCalled()
    expect([list.rows.value.choose.length, list.acting.value]).toEqual([1, null])
  })

  it('lists what there is after something failed, too', async () => {
    const { list } = await mountList()
    files.removeStoryGuideImport.mockRejectedValue(new Error('gone'))
    imports.listStoryGuideImports.mockClear()
    await expect(list.remove(row('done', 1))).rejects.toThrow('gone')
    expect(imports.listStoryGuideImports).toHaveBeenCalled()
    expect(list.acting.value).toBeNull()
  })

  it('tries a guide on another book, with the file when it is the same once more', async () => {
    const { list } = await mountList()
    await list.moveTo(row('waiting', 1), 7)
    await list.moveTo(row('refused', 1), 7, 70)
    expect(files.moveStoryGuideImport.mock.calls.map(([, target]) => target)).toEqual([{ bookId: 7 }, { bookId: 7, fileId: 70 }])
  })

  it('tells whether a guide was really put back', async () => {
    const { list } = await mountList()
    const item = { id: 4, book: { bookId: 7, fileId: 70, title: 'Emma' }, previous: { tag: 'old' } } as StoryGuideImport
    files.restoreStoryGuide.mockResolvedValueOnce({ previous: { tag: 'other' } } as StoryGuideStatus)
    await expect(list.putBack(item)).resolves.toBe(true)
    expect(files.restoreStoryGuide).toHaveBeenCalledWith(7, 70, 'old')
    files.restoreStoryGuide.mockResolvedValueOnce({ previous: { tag: 'old' } } as StoryGuideStatus)
    await expect(list.putBack(item)).resolves.toBe(false)
    await expect(list.putBack({ ...item, previous: undefined })).resolves.toBeNull()
  })

  it('stops every batch there is', async () => {
    runs = [
      { id: 'a', done: 6, total: 10 },
      { id: 'b', done: 1, total: 5 },
    ]
    const { list } = await mountList()
    await list.stop()
    expect(actOnJobs).toHaveBeenCalledExactlyOnceWith({ action: 'cancel', ids: ['story-guide-import:a', 'story-guide-import:b'] })
  })
})
