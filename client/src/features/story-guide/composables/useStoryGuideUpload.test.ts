import { flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { STORY_GUIDE_BATCH_ENDED, STORY_GUIDE_IMPORTS_FULL, type StoryGuideImport, type StoryGuideImportList } from '@bookorbit/types'
import type * as ImportsApi from '../api/story-guide-imports.api'
import type * as Picked from '../lib/story-guide-picked-files'

const mocks = vi.hoisted(() => ({ toast: vi.fn<(title: string, options?: { description?: string }) => void>() }))

vi.mock('vue-sonner', () => ({ toast: { error: mocks.toast } }))
vi.mock('@/lib/api', () => ({ api: vi.fn<typeof fetch>(), NetworkError: class NetworkError extends Error {} }))
vi.mock('../api/story-guide-imports.api', () => ({
  listStoryGuideImports: vi.fn<typeof ImportsApi.listStoryGuideImports>(),
  sendStoryGuideToShelves: vi.fn<typeof ImportsApi.sendStoryGuideToShelves>(),
}))
vi.mock('../lib/story-guide-picked-files', () => ({ guidesIn: vi.fn<typeof Picked.guidesIn>() }))

import { NetworkError } from '@/lib/api'
import { ApiError } from '@/lib/api-json'
import * as importsApi from '../api/story-guide-imports.api'
import { guidesIn } from '../lib/story-guide-picked-files'
import { useStoryGuideUpload } from './useStoryGuideUpload'

const send = vi.mocked(importsApi.sendStoryGuideToShelves)
const list = vi.mocked(importsApi.listStoryGuideImports)
const upload = useStoryGuideUpload()
const ANSWER = { id: 1, status: 'checking' } as StoryGuideImport

const guide = (name: string) => ({ name, read: vi.fn<() => Promise<Blob>>(async () => new Blob([name])) })
const guides = (count: number) => Array.from({ length: count }, (_, at) => guide(`g${at}`))
const names = () => send.mock.calls.map(([, name]) => name)
const refusal = (status: number, errorCode: string | null = null) => new ApiError('no', status, errorCode, null)
const checking = (count: number) => ({ counts: { checking: count } }) as StoryGuideImportList

async function pick(picked: ReturnType<typeof guide>[]) {
  vi.mocked(guidesIn).mockResolvedValueOnce({ guides: picked, problems: [] })
  await upload.send([new File([], 'picked')])
  await flushPromises()
}

describe('useStoryGuideUpload', () => {
  let unwatch: () => void = () => {}

  beforeEach(() => {
    vi.useFakeTimers()
    vi.resetAllMocks()
    send.mockResolvedValue(ANSWER)
    unwatch = upload.watchUpload()
  })

  afterEach(() => {
    upload.stop()
    unwatch()
    vi.useRealTimers()
  })

  it('sends every file once, three at a time, as one batch', async () => {
    const open: (() => void)[] = []
    send.mockImplementation(() => new Promise((resolve) => open.push(() => resolve(ANSWER))))
    await pick(guides(5))
    expect(names()).toEqual(['g0', 'g1', 'g2'])
    expect(upload.sending.value).toBe(true)
    open.shift()!()
    await flushPromises()
    expect(names()).toEqual(['g0', 'g1', 'g2', 'g3'])
    expect(upload.run.value).toMatchObject({ total: 5, sent: 1 })
    while (open.length > 0) {
      open.shift()!()
      await flushPromises()
    }
    expect(names()).toHaveLength(5)
    const batches = new Set(send.mock.calls.map(([batch]) => JSON.stringify(batch)))
    expect([...batches].map((batch) => JSON.parse(batch) as object)).toEqual([{ id: expect.any(String) as string, files: 5 }])
    expect([upload.sending.value, upload.unsent.value]).toEqual([false, null])
  })

  it('sends files picked meanwhile afterwards, as a batch of their own', async () => {
    let finish!: () => void
    send.mockImplementationOnce(() => new Promise((resolve) => (finish = () => resolve(ANSWER))))
    await pick([guide('first')])
    await pick([guide('second')])
    expect(names()).toEqual(['first'])
    finish()
    await flushPromises()
    expect(names()).toEqual(['first', 'second'])
    expect(send.mock.calls[0]![0].id).not.toBe(send.mock.calls[1]![0].id)
  })

  it('says what is wrong with what was picked', async () => {
    const problem = { kind: 'zip-empty' as const, name: 'photos.zip' }
    vi.mocked(guidesIn).mockResolvedValueOnce({ guides: [], problems: [problem] })
    await upload.send([])
    expect([upload.problems.value, upload.nothing.value]).toEqual([[problem], false])
    vi.mocked(guidesIn).mockResolvedValueOnce({ guides: [], problems: [] })
    await upload.send([])
    expect([upload.problems.value, upload.nothing.value]).toEqual([[], true])
    upload.dismiss()
    expect(upload.nothing.value).toBe(false)
    expect(send).not.toHaveBeenCalled()
  })

  it('sends a file again after the connection or the server failed, without reading it twice', async () => {
    const file = guide('g')
    send.mockRejectedValueOnce(new NetworkError('down')).mockRejectedValueOnce(refusal(503))
    await pick([file])
    await vi.advanceTimersByTimeAsync(4_000)
    expect(send).toHaveBeenCalledTimes(3)
    expect(file.read).toHaveBeenCalledOnce()
    expect(upload.unsent.value).toBeNull()
  })

  it('keeps what did not get through when the connection stays away, and sends it when asked', async () => {
    send.mockResolvedValueOnce(ANSWER).mockRejectedValue(new NetworkError('down'))
    await pick(guides(6))
    const id = send.mock.calls[0]![0].id
    await vi.advanceTimersByTimeAsync(20_000)
    expect(upload.unsent.value?.reason).toBe('connection')
    expect(upload.unsent.value?.guides.map((left) => left.name)).toEqual(['g1', 'g2', 'g3', 'g4', 'g5'])
    expect(upload.given.value.has(id)).toBe(true)
    expect(upload.sending.value).toBe(false)
    send.mockReset().mockResolvedValue(ANSWER)
    upload.sendRest()
    await flushPromises()
    expect(names().sort()).toEqual(['g1', 'g2', 'g3', 'g4', 'g5'])
    expect(send.mock.calls[0]![0]).toMatchObject({ files: 5 })
    expect(upload.unsent.value).toBeNull()
  })

  it('does not forget the files that stayed here when others are picked', async () => {
    send.mockRejectedValueOnce(refusal(400))
    await pick([guide('refused')])
    await pick([guide('other')])
    expect(upload.unsent.value).toMatchObject({ reason: 'failed', guides: [{ name: 'refused' }] })
  })

  it('leaves out a file that cannot be read or that the server will not have, and sends the others', async () => {
    const gone = guide('gone')
    gone.read.mockRejectedValue(new DOMException('gone', 'NotFoundError'))
    send.mockImplementation(async (_batch, name) => {
      if (name === 'bad') throw refusal(400)
      return ANSWER
    })
    await pick([gone, guide('bad'), guide('good')])
    expect(names()).toEqual(['bad', 'good'])
    expect(upload.unsent.value).toMatchObject({ reason: 'failed', guides: [{ name: 'gone' }, { name: 'bad' }] })
  })

  it('gives up when the server fails on one file after the other', async () => {
    send.mockRejectedValue(refusal(500))
    await pick(guides(30))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(upload.unsent.value?.reason).toBe('connection')
    expect(upload.unsent.value?.guides).toHaveLength(30)
    expect(new Set(names()).size).toBeLessThan(10)
  })

  it('waits when it is too fast for the server', async () => {
    send.mockRejectedValueOnce(refusal(429))
    await pick([guide('g')])
    await vi.advanceTimersByTimeAsync(9_000)
    expect(send).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(send).toHaveBeenCalledTimes(2)
    expect(upload.unsent.value).toBeNull()
  })

  it('waits for room while files are being checked, and stops when none will come', async () => {
    send.mockRejectedValue(refusal(409, STORY_GUIDE_IMPORTS_FULL))
    list.mockResolvedValueOnce(checking(4)).mockResolvedValue(checking(0))
    await pick([guide('g')])
    expect(upload.sending.value).toBe(true)
    await vi.advanceTimersByTimeAsync(3_500)
    expect(send).toHaveBeenCalledTimes(2)
    expect(upload.unsent.value).toMatchObject({ reason: 'full', guides: [{ name: 'g' }] })
  })

  it.each([
    ['ended', refusal(409, STORY_GUIDE_BATCH_ENDED)],
    ['refused', refusal(403)],
    ['refused', refusal(401)],
  ])('stops at once when the batch or the account is at its end: %s', async (reason, error) => {
    send.mockRejectedValue(error)
    await pick(guides(20))
    expect(upload.unsent.value?.reason).toBe(reason)
    expect(upload.unsent.value?.guides).toHaveLength(20)
    expect(send.mock.calls.length).toBeLessThanOrEqual(3)
  })

  it('drops everything when it is stopped', async () => {
    let signal!: AbortSignal
    send.mockImplementation((_batch, _name, _file, given) => {
      signal = given
      return new Promise((_resolve, reject) => given.addEventListener('abort', () => reject(given.reason as Error)))
    })
    await pick(guides(9))
    await pick(guides(2))
    const id = upload.run.value!.id
    upload.stop()
    await flushPromises()
    expect(signal.aborted).toBe(true)
    expect(send).toHaveBeenCalledTimes(3)
    expect([upload.sending.value, upload.unsent.value, upload.given.value.has(id)]).toEqual([false, null, true])
  })

  it('asks before the page is closed only while files are on their way', async () => {
    const leaves = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    expect(leaves()).toBe(true)
    send.mockImplementation(() => new Promise(() => {}))
    await pick([guide('g')])
    expect(leaves()).toBe(false)
  })

  it('tells about files that stayed here where nothing else shows them', async () => {
    unwatch()
    unwatch = () => {}
    send.mockRejectedValue(refusal(400))
    await pick([guide('a'), guide('b')])
    expect(mocks.toast).toHaveBeenCalledExactlyOnceWith("2 files weren't sent", { description: 'Open Imported guides in Jobs to send them again.' })
    unwatch = upload.watchUpload()
    await pick([guide('c')])
    expect(mocks.toast).toHaveBeenCalledOnce()
  })
})
