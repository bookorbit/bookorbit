import { defineComponent, h, ref, type Ref } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { STORY_GUIDE_IMPORT_MAX_BYTES, type StoryGuideImport } from '@bookorbit/types'
import type * as FilesApi from '../api/story-guide-files.api'
import type * as ImportsApi from '../api/story-guide-imports.api'

const mocks = vi.hoisted(() => ({
  push: vi.fn<(to: unknown) => Promise<void>>(),
  toast: {
    success: vi.fn<(title: string, options?: { description?: string; action?: { label: string; onClick: () => void } }) => void>(),
    error: vi.fn<(title: string, options?: { description?: string }) => void>(),
    info: vi.fn<(title: string, options?: { description?: string }) => void>(),
  },
}))

vi.mock('vue-router', () => ({ useRouter: () => ({ push: mocks.push }) }))
vi.mock('vue-sonner', () => ({ toast: mocks.toast }))
vi.mock('../api/story-guide-files.api', () => ({
  sendStoryGuideFile: vi.fn<typeof FilesApi.sendStoryGuideFile>(),
  getStoryGuideImport: vi.fn<typeof FilesApi.getStoryGuideImport>(),
  decideStoryGuideImport: vi.fn<typeof FilesApi.decideStoryGuideImport>(),
  moveStoryGuideImport: vi.fn<typeof FilesApi.moveStoryGuideImport>(),
  removeStoryGuideImport: vi.fn<typeof FilesApi.removeStoryGuideImport>(),
}))
vi.mock('../api/story-guide-imports.api', () => ({ keepStoryGuideImport: vi.fn<typeof ImportsApi.keepStoryGuideImport>() }))

import { ApiError } from '@/lib/api-json'
import * as filesApi from '../api/story-guide-files.api'
import { keepStoryGuideImport } from '../api/story-guide-imports.api'
import { useStoryGuideImport } from './useStoryGuideImport'

const files = vi.mocked(filesApi)
const FILE = new File(['guide'], 'Emma.storyguide')
const FACTS = { builtAt: '2026-11-28T12:00:00.000Z', models: ['m'], people: 29, places: 24, terms: 16, ties: 31, summaries: 14, fixes: 0 }

function guideImport(overrides: Partial<StoryGuideImport> = {}): StoryGuideImport {
  return {
    id: 4,
    fileName: 'Emma.storyguide',
    status: 'checking',
    createdAt: '2026-12-02T10:00:00.000Z',
    source: { title: 'Emma', authors: ['Jane Austen'] },
    book: { bookId: 7, fileId: 70, title: 'Emma' },
    guide: null,
    ...overrides,
  }
}

const CHOOSE = guideImport({
  status: 'choose',
  guide: FACTS,
  fit: { located: 1, gap: false, missing: [] },
  compare: { current: FACTS, currentLocated: 1, tag: 'tag-1', people: [] },
})
const ATTACHED = guideImport({ status: 'attached', guide: FACTS, fixesAdded: 0 })

function mountImport(bookId: Ref<number> = ref(7)) {
  let flow!: ReturnType<typeof useStoryGuideImport>
  const changed = vi.fn<() => void>()
  const wrapper = mount(
    defineComponent({
      setup() {
        flow = useStoryGuideImport({ bookId, fileId: 70, changed })
        return () => h('div')
      },
    }),
  )
  return { flow, changed, wrapper, bookId }
}

/** Lets a poll's wait pass, and its answer arrive. */
async function pass(ms = 10_000) {
  await vi.advanceTimersByTimeAsync(ms)
  await flushPromises()
}

describe('useStoryGuideImport', () => {
  enableAutoUnmount(afterEach)

  beforeEach(() => {
    vi.useFakeTimers()
    vi.resetAllMocks()
    files.removeStoryGuideImport.mockResolvedValue()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('sends a file, asks until it was checked, and says what was imported', async () => {
    const { flow, changed } = mountImport()
    flow.start()
    expect([flow.open.value, flow.step.value]).toEqual([true, 'file'])
    files.sendStoryGuideFile.mockResolvedValue(guideImport())
    files.getStoryGuideImport.mockResolvedValueOnce(guideImport()).mockResolvedValueOnce(ATTACHED)
    const sent = flow.choose(FILE)
    expect(flow.step.value).toBe('sending')
    await sent
    expect(files.sendStoryGuideFile).toHaveBeenCalledWith(7, 70, FILE, expect.any(AbortSignal))
    expect(flow.step.value).toBe('checking')
    await pass()
    expect(flow.open.value).toBe(false)
    expect(mocks.toast.success).toHaveBeenCalledExactlyOnceWith('Story guide imported', {
      description: '29 people, 24 places, and 31 ties. Ready in the BookOrbit apps.',
    })
    expect(changed).toHaveBeenCalledOnce()
    expect(files.getStoryGuideImport).toHaveBeenCalledTimes(2)
    await pass()
    expect(files.getStoryGuideImport).toHaveBeenCalledTimes(2)
  })

  it('does not change what a closing dialog shows', async () => {
    const { flow } = mountImport()
    flow.start()
    files.sendStoryGuideFile.mockResolvedValue(guideImport())
    files.getStoryGuideImport.mockResolvedValue(ATTACHED)
    await flow.choose(FILE)
    await pass()
    expect([flow.open.value, flow.step.value]).toEqual([false, 'checking'])
    flow.start()
    expect([flow.open.value, flow.step.value, flow.item.value]).toEqual([true, 'file', null])
  })

  it('asks what to do when the book has a guide, and goes on with the answer', async () => {
    const { flow } = mountImport()
    flow.start()
    files.sendStoryGuideFile.mockResolvedValue(CHOOSE)
    await flow.choose(FILE)
    expect(flow.step.value).toBe('choose')
    files.decideStoryGuideImport.mockResolvedValue(guideImport())
    files.getStoryGuideImport.mockResolvedValue(ATTACHED)
    flow.decide(true)
    expect(flow.busy.value).toBe('use')
    flow.decide(false)
    await flushPromises()
    expect(files.decideStoryGuideImport).toHaveBeenCalledExactlyOnceWith(4, { use: true, tag: 'tag-1' })
    expect([flow.step.value, flow.busy.value]).toEqual(['checking', null])
    await pass()
    expect(flow.open.value).toBe(false)
    expect(mocks.toast.success).toHaveBeenCalledOnce()
  })

  it('asks again about the guide the book got in the meantime', async () => {
    const { flow } = mountImport()
    flow.start()
    files.sendStoryGuideFile.mockResolvedValue(CHOOSE)
    await flow.choose(FILE)
    files.decideStoryGuideImport.mockResolvedValue(guideImport())
    const moved = { ...CHOOSE, moved: true, compare: { ...CHOOSE.compare!, tag: 'tag-2' } }
    files.getStoryGuideImport.mockResolvedValue(moved)
    flow.decide(true)
    await pass()
    expect(flow.item.value).toEqual(moved)
    expect([flow.open.value, flow.step.value]).toEqual([true, 'choose'])
    flow.decide(true)
    await flushPromises()
    expect(files.decideStoryGuideImport).toHaveBeenLastCalledWith(4, { use: true, tag: 'tag-2' })
  })

  it('closes without a word when the guide in use is kept', async () => {
    const { flow, changed } = mountImport()
    flow.start()
    files.sendStoryGuideFile.mockResolvedValue(CHOOSE)
    await flow.choose(FILE)
    files.decideStoryGuideImport.mockResolvedValue(guideImport({ status: 'kept' }))
    flow.decide(false)
    await flushPromises()
    expect(files.decideStoryGuideImport).toHaveBeenCalledWith(4, { use: false, tag: 'tag-1' })
    expect(flow.open.value).toBe(false)
    expect(mocks.toast.success).not.toHaveBeenCalled()
    expect(changed).toHaveBeenCalledTimes(2)
  })

  it('leaves the question open when the answer could not be sent', async () => {
    const { flow } = mountImport()
    flow.start()
    files.sendStoryGuideFile.mockResolvedValue(CHOOSE)
    await flow.choose(FILE)
    files.decideStoryGuideImport.mockRejectedValue(new TypeError('offline'))
    flow.decide(true)
    await flushPromises()
    expect([flow.step.value, flow.busy.value, flow.error.value]).toEqual(['choose', null, 'offline'])
    files.decideStoryGuideImport.mockRejectedValue(new ApiError('x', 503, null, 'Busy'))
    flow.decide(true)
    await flushPromises()
    expect(flow.error.value).toBe("Couldn't save the choice. Try again.")
  })

  it('answers for a file that cannot be used, and forgets it when another is chosen or the dialog closes', async () => {
    const { flow } = mountImport()
    flow.start()
    files.sendStoryGuideFile.mockResolvedValue(guideImport({ status: 'refused', reason: 'damaged' }))
    await flow.choose(FILE)
    expect([flow.step.value, flow.answer.value?.title]).toEqual(['answer', 'This file is damaged'])
    expect(files.removeStoryGuideImport).not.toHaveBeenCalled()
    flow.another()
    expect([flow.step.value, flow.open.value]).toEqual(['file', true])
    expect(files.removeStoryGuideImport).toHaveBeenCalledExactlyOnceWith(4)
    await flow.choose(FILE)
    flow.close()
    expect(files.removeStoryGuideImport).toHaveBeenCalledTimes(2)
    files.sendStoryGuideFile.mockResolvedValue(guideImport({ status: 'unchanged', fixesAdded: 0 }))
    flow.start()
    await flow.choose(FILE)
    flow.close()
    expect(files.removeStoryGuideImport).toHaveBeenCalledTimes(2)
  })

  it('sends nothing that is empty or too large', async () => {
    const { flow } = mountImport()
    flow.start()
    await flow.choose(new File([], 'empty.storyguide'))
    expect(flow.answer.value?.title).toBe('This file is damaged')
    const large = new File(['x'], 'large.storyguide')
    Object.defineProperty(large, 'size', { value: STORY_GUIDE_IMPORT_MAX_BYTES + 1 })
    await flow.choose(large)
    expect(flow.answer.value?.title).toBe('This file is too large')
    flow.close()
    expect(files.sendStoryGuideFile).not.toHaveBeenCalled()
    expect(files.removeStoryGuideImport).not.toHaveBeenCalled()
  })

  it('tries a refused guide on the book it was made for, and links to that book', async () => {
    const { flow } = mountImport()
    flow.start()
    const suggestion = { bookId: 9, fileId: 90, title: 'Persuasion' }
    files.sendStoryGuideFile.mockResolvedValue(guideImport({ status: 'refused', reason: 'no-match', suggestion }))
    await flow.choose(FILE)
    files.moveStoryGuideImport.mockResolvedValue(guideImport({ book: suggestion }))
    files.getStoryGuideImport.mockResolvedValue({ ...ATTACHED, book: suggestion })
    flow.tryThere()
    await pass()
    expect(files.moveStoryGuideImport).toHaveBeenCalledExactlyOnceWith(4, { bookId: 9, fileId: 90 })
    const [title, options] = mocks.toast.success.mock.calls[0]!
    expect(title).toBe('Story guide imported into Persuasion')
    expect(options?.action?.label).toBe('Open')
    options?.action?.onClick()
    expect(mocks.push).toHaveBeenCalledExactlyOnceWith({ name: 'book-detail', params: { bookId: 9 } })
  })

  it('keeps a guide until its book arrives, and says where it is', async () => {
    const { flow, changed } = mountImport()
    flow.start()
    files.sendStoryGuideFile.mockResolvedValue(guideImport({ status: 'refused', reason: 'no-match' }))
    await flow.choose(FILE)
    vi.mocked(keepStoryGuideImport).mockRejectedValueOnce(new ApiError('x', 503, null, null))
    flow.keepForLater()
    await flushPromises()
    expect([flow.open.value, flow.error.value, flow.busy.value]).toEqual([true, "Couldn't keep the guide. Try again.", null])
    vi.mocked(keepStoryGuideImport).mockResolvedValueOnce(guideImport({ status: 'waiting', book: null }))
    flow.keepForLater()
    await flushPromises()
    expect(keepStoryGuideImport).toHaveBeenLastCalledWith(4)
    expect(flow.open.value).toBe(false)
    expect(changed).toHaveBeenCalled()
    const [title, options] = mocks.toast.success.mock.calls[0]!
    expect(title).toBe('The guide is kept until its book arrives')
    options?.action?.onClick()
    expect(mocks.push).toHaveBeenCalledExactlyOnceWith({ name: 'jobs-imported-guides' })
  })

  it('tries the same book again when a build was in the way', async () => {
    const { flow } = mountImport()
    flow.start()
    files.sendStoryGuideFile.mockResolvedValue(
      guideImport({ status: 'refused', reason: 'building', book: { bookId: 7, fileId: null, title: 'Emma' } }),
    )
    await flow.choose(FILE)
    files.moveStoryGuideImport.mockResolvedValue(guideImport())
    flow.tryAgain()
    await flushPromises()
    expect(files.moveStoryGuideImport).toHaveBeenCalledExactlyOnceWith(4, { bookId: 7 })
    expect(flow.step.value).toBe('checking')
  })

  it('goes on after the dialog is closed, and says how it ended', async () => {
    const { flow, changed } = mountImport()
    flow.start()
    files.sendStoryGuideFile.mockResolvedValue(guideImport())
    await flow.choose(FILE)
    flow.close()
    files.getStoryGuideImport.mockResolvedValue(guideImport({ status: 'refused', reason: 'box-set' }))
    await pass()
    expect(flow.open.value).toBe(false)
    expect(mocks.toast.error).toHaveBeenCalledExactlyOnceWith('This copy holds more than one book', {
      description: "The guide covers one of them, so it can't be used for the whole file.",
    })
    expect(files.removeStoryGuideImport).toHaveBeenCalledExactlyOnceWith(4)
    expect(changed).toHaveBeenCalled()
  })

  it('opens on the import under way instead of a new one', async () => {
    const { flow } = mountImport()
    flow.start()
    files.sendStoryGuideFile.mockResolvedValue(guideImport())
    files.getStoryGuideImport.mockResolvedValue(guideImport())
    await flow.choose(FILE)
    flow.close()
    flow.start()
    expect([flow.open.value, flow.step.value, flow.item.value?.id]).toEqual([true, 'checking', 4])
    await flow.cancel()
    expect(files.removeStoryGuideImport).toHaveBeenCalledExactlyOnceWith(4)
    expect(flow.open.value).toBe(false)
    const asked = files.getStoryGuideImport.mock.calls.length
    await pass()
    expect(files.getStoryGuideImport).toHaveBeenCalledTimes(asked)
  })

  it('takes a file back that is still being sent', async () => {
    const { flow } = mountImport()
    flow.start()
    let signal: AbortSignal | undefined
    files.sendStoryGuideFile.mockImplementation((_book, _file, _chosen, given) => {
      signal = given
      return new Promise((_resolve, reject) => given.addEventListener('abort', () => reject(new DOMException('', 'AbortError'))))
    })
    const sent = flow.choose(FILE)
    await flow.cancel()
    await sent
    expect(signal?.aborted).toBe(true)
    expect([flow.open.value, flow.error.value]).toEqual([false, null])
    expect(mocks.toast.error).not.toHaveBeenCalled()
  })

  it('opens an import that waits for a decision, and says so when it is gone', async () => {
    const { flow, changed } = mountImport()
    files.getStoryGuideImport.mockResolvedValue(CHOOSE)
    flow.resume(4)
    expect([flow.open.value, flow.step.value, flow.item.value]).toEqual([true, 'checking', null])
    await pass(0)
    expect([flow.step.value, flow.item.value]).toEqual(['choose', CHOOSE])
    flow.close()
    files.getStoryGuideImport.mockResolvedValue(null)
    flow.resume(4)
    await pass(0)
    expect([flow.open.value, flow.step.value, flow.error.value]).toEqual([true, 'file', 'This import is no longer on the server.'])
    expect(changed).toHaveBeenCalled()
  })

  it('keeps asking without a connection, further and further apart', async () => {
    const { flow } = mountImport()
    flow.start()
    files.sendStoryGuideFile.mockResolvedValue(guideImport())
    files.getStoryGuideImport.mockRejectedValue(new TypeError('offline'))
    await flow.choose(FILE)
    await pass(60_000)
    const asked = files.getStoryGuideImport.mock.calls.length
    expect(asked).toBeGreaterThan(10)
    expect(asked).toBeLessThan(22)
    files.getStoryGuideImport.mockResolvedValue(ATTACHED)
    await pass(5_000)
    expect(mocks.toast.success).toHaveBeenCalledOnce()
  })

  it('goes back to the choice of a file when one could not be sent', async () => {
    const { flow } = mountImport()
    flow.start()
    files.sendStoryGuideFile.mockRejectedValue(new ApiError('Too many imported story guides are waiting.', 409, 'STORY_GUIDE_IMPORTS_FULL', null))
    await flow.choose(FILE)
    expect([flow.step.value, flow.error.value]).toEqual(['file', 'Too many imported story guides are waiting.'])
  })

  it('lets go of everything when the page shows another book or leaves', async () => {
    const { flow, bookId, wrapper } = mountImport()
    flow.start()
    files.sendStoryGuideFile.mockResolvedValue(guideImport())
    await flow.choose(FILE)
    bookId.value = 8
    await flushPromises()
    expect(flow.open.value).toBe(false)
    await pass()
    expect(files.getStoryGuideImport).not.toHaveBeenCalled()
    flow.start()
    await flow.choose(FILE)
    wrapper.unmount()
    await pass()
    expect(files.getStoryGuideImport).not.toHaveBeenCalled()
    expect(files.removeStoryGuideImport).not.toHaveBeenCalled()
  })
})
