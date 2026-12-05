import { flushPromises } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { STORY_GUIDE_IMPORT_PAGE_MAX, type StoryGuideCompare, type StoryGuideImport, type StoryGuideImportList } from '@bookorbit/types'
import type * as FilesApi from '../api/story-guide-files.api'
import type * as ImportsApi from '../api/story-guide-imports.api'

vi.mock('../api/story-guide-files.api', () => ({
  decideStoryGuideImport: vi.fn<typeof FilesApi.decideStoryGuideImport>(),
  getStoryGuideImport: vi.fn<typeof FilesApi.getStoryGuideImport>(),
}))
vi.mock('../api/story-guide-imports.api', () => ({ listStoryGuideImports: vi.fn<typeof ImportsApi.listStoryGuideImports>() }))

import * as filesApi from '../api/story-guide-files.api'
import * as importsApi from '../api/story-guide-imports.api'
import { useStoryGuideImportQueue } from './useStoryGuideImportQueue'

const files = vi.mocked(filesApi)
const list = vi.mocked(importsApi.listStoryGuideImports)
const changed = vi.fn<() => void>()

const waits = (id: number) => ({ id, status: 'choose', compare: { tag: `tag-${id}` } as StoryGuideCompare }) as StoryGuideImport
const listed = (...ids: number[]) => ({ items: ids.map(waits) }) as StoryGuideImportList

async function open(ids: number[], first?: number) {
  const queue = useStoryGuideImportQueue(changed)
  list.mockResolvedValue(listed(...ids))
  await queue.start(first)
  return queue
}

describe('useStoryGuideImportQueue', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    files.getStoryGuideImport.mockImplementation(async (id) => waits(id))
    files.decideStoryGuideImport.mockImplementation(async (id) => ({ ...waits(id), status: 'kept' }))
  })

  it('goes from book to book as choices are made, and closes after the last', async () => {
    const queue = await open([1, 2, 3])
    expect([queue.item.value?.id, queue.position.value, queue.hasPrevious.value]).toEqual([1, { at: 1, total: 3 }, false])
    await queue.decide(true)
    await flushPromises()
    expect(files.decideStoryGuideImport).toHaveBeenLastCalledWith(1, { use: true, tag: 'tag-1' })
    expect([queue.item.value?.id, queue.position.value, queue.hasPrevious.value]).toEqual([2, { at: 2, total: 3 }, false])
    await queue.decide(false)
    await flushPromises()
    await queue.decide(false)
    await flushPromises()
    expect(queue.open.value).toBe(false)
    expect(changed).toHaveBeenCalledTimes(3)
  })

  it('starts at the one that was clicked, and goes back over what is still open', async () => {
    const queue = await open([1, 2, 3], 2)
    expect(queue.position.value).toEqual({ at: 2, total: 3 })
    queue.skip()
    await flushPromises()
    expect([queue.item.value?.id, queue.hasNext.value]).toEqual([3, false])
    queue.previous()
    await flushPromises()
    await queue.decide(true)
    await flushPromises()
    expect(queue.item.value?.id).toBe(3)
    queue.previous()
    await flushPromises()
    expect([queue.item.value?.id, queue.hasPrevious.value]).toEqual([1, false])
  })

  it('closes when the last one is skipped', async () => {
    const queue = await open([1])
    queue.skip()
    expect(queue.open.value).toBe(false)
    expect(files.decideStoryGuideImport).not.toHaveBeenCalled()
  })

  it('leaves a book on screen until the next one is there, and takes no choice meanwhile', async () => {
    const queue = await open([1, 2])
    let show!: () => void
    files.getStoryGuideImport.mockImplementationOnce(() => new Promise((resolve) => (show = () => resolve(waits(2)))))
    queue.skip()
    await flushPromises()
    expect([queue.item.value?.id, queue.position.value?.at, queue.busy.value]).toEqual([1, 1, 'wait'])
    await queue.decide(true)
    expect(files.decideStoryGuideImport).not.toHaveBeenCalled()
    show()
    await flushPromises()
    expect([queue.item.value?.id, queue.position.value?.at, queue.busy.value]).toEqual([2, 2, null])
  })

  it('passes over what was decided somewhere else', async () => {
    files.getStoryGuideImport.mockImplementation(async (id) => (id === 2 ? null : id === 3 ? { ...waits(3), status: 'attached' } : waits(id)))
    const queue = await open([1, 2, 3, 4])
    queue.skip()
    await flushPromises()
    expect(queue.item.value?.id).toBe(4)
    expect(queue.busy.value).toBeNull()
  })

  it('keeps the choice open when it could not be saved', async () => {
    const queue = await open([1, 2])
    files.decideStoryGuideImport.mockRejectedValueOnce(new Error('x'))
    await queue.decide(true)
    expect(queue.item.value?.id).toBe(1)
    expect([queue.busy.value, queue.error.value]).toEqual([null, expect.any(String)])
    expect(changed).not.toHaveBeenCalled()
  })

  it('says when a book could not be read, and tries it again', async () => {
    const queue = await open([1, 2])
    files.getStoryGuideImport.mockRejectedValueOnce(new Error('x'))
    queue.skip()
    await flushPromises()
    expect([queue.item.value, queue.position.value?.at]).toEqual([null, 2])
    expect(queue.error.value).toBeTruthy()
    queue.retry()
    await flushPromises()
    expect([queue.item.value?.id, queue.error.value]).toEqual([2, null])
  })

  it('reads every page of them, each once', async () => {
    const page = Array.from({ length: STORY_GUIDE_IMPORT_PAGE_MAX }, (_, at) => at + 1)
    list.mockResolvedValueOnce(listed(...page)).mockResolvedValueOnce(listed(STORY_GUIDE_IMPORT_PAGE_MAX, 500))
    const queue = useStoryGuideImportQueue(changed)
    await queue.start()
    expect(queue.position.value).toEqual({ at: 1, total: STORY_GUIDE_IMPORT_PAGE_MAX + 1 })
  })

  it('drops an answer that comes after it was closed', async () => {
    const queue = await open([1, 2])
    let answer!: () => void
    files.decideStoryGuideImport.mockImplementationOnce(() => new Promise((resolve) => (answer = () => resolve(waits(1)))))
    const deciding = queue.decide(true)
    queue.close()
    answer()
    await deciding
    expect(changed).toHaveBeenCalledOnce()
    expect([queue.open.value, files.getStoryGuideImport.mock.calls.length]).toEqual([false, 1])
  })

  it('closes when there is nothing to choose about any more', async () => {
    const queue = await open([])
    expect(queue.open.value).toBe(false)
  })
})
