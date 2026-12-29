import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useNarrationTimings } from './useNarrationTimings'

const apiMock = vi.hoisted(() => vi.fn<(url: string) => Promise<{ ok: boolean; json: () => Promise<unknown> }>>())
vi.mock('@/lib/api', () => ({ api: apiMock }))

const SPANS = [{ sectionIndex: 4, startMs: 0, endMs: 9_000, hasText: true }]
const CHAPTER = {
  sectionIndex: 4,
  cfis: ['epubcfi(/6/10!/4/4,/1:0,/1:4)', 'epubcfi(/6/10!/4/2,/1:0,/1:4)'],
  startsMs: [0, 5_000],
  endsMs: [5_000, 9_000],
}
const answer = (body: unknown, ok = true) => Promise.resolve({ ok, json: () => Promise.resolve(body) })

beforeEach(() => {
  vi.useFakeTimers()
  apiMock.mockReset()
})
afterEach(() => vi.useRealTimers())

describe('useNarrationTimings', () => {
  it('asks once, and knows what is spoken when', async () => {
    apiMock.mockReturnValue(answer({ status: 'ready', syncsProgress: true, spans: SPANS }))
    const timings = useNarrationTimings(7, 70)
    expect(timings.isKnown.value).toBe(false)
    await Promise.all([timings.load(), timings.load()])

    expect(apiMock.mock.calls).toEqual([['/api/v1/books/7/narration-timings?fileId=70']])
    expect([timings.isKnown.value, timings.spans.value, timings.syncsProgress.value]).toEqual([true, SPANS, true])
  })

  it('takes a book without timings, an older server and no connection for the same thing', async () => {
    for (const reply of [answer({ status: 'none' }), answer(null, false), Promise.reject(new TypeError('offline'))]) {
      apiMock.mockReturnValueOnce(reply)
      const timings = useNarrationTimings(7, 70)
      await timings.load()
      expect([timings.isKnown.value, timings.spans.value, timings.syncsProgress.value]).toEqual([true, [], false])
    }
  })

  it('fetches a chapter once, with its sentences in written order beside the spoken one', async () => {
    apiMock.mockReturnValue(answer(CHAPTER))
    const timings = useNarrationTimings(7, 70)
    const [chapter] = await Promise.all([timings.loadChapter(4), timings.loadChapter(4)])

    expect(apiMock.mock.calls).toEqual([['/api/v1/books/7/narration-timings/4?fileId=70']])
    expect(chapter!.written).toEqual([1, 0])
    expect(timings.chapters.value.get(4)).toBe(chapter)
  })

  it('tries a chapter that failed again, but not at every sentence', async () => {
    apiMock.mockReturnValueOnce(answer(null, false)).mockReturnValue(answer(CHAPTER))
    const timings = useNarrationTimings(7, 70)
    expect(await timings.loadChapter(4)).toBeNull()
    expect(await timings.loadChapter(4)).toBeNull()
    expect(apiMock).toHaveBeenCalledOnce()

    vi.advanceTimersByTime(10_000)
    expect(await timings.loadChapter(4)).not.toBeNull()
  })
})
