import { flushPromises } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'
import type { CawpileRating, ReadingAttempt } from '@bookorbit/types'
import { api } from '@/lib/api'
import { useReadingAttempts } from '../useReadingAttempts'

vi.mock('@/lib/api', () => ({ api: vi.fn<typeof api>() }))

const scored: CawpileRating = { variant: 'fiction', scores: { c: 9, a: 8, w: 9, p: 7, i: 8, l: 8, e: 10 }, score: 8.4 }
const request = { variant: scored.variant, scores: scored.scores }

function attempt(overrides: Partial<ReadingAttempt> = {}): ReadingAttempt {
  return {
    id: 5,
    bookId: 10,
    startedOn: '2026-09-01',
    endedOn: '2026-09-10',
    outcome: 'completed',
    origin: 'manual',
    externalProvider: null,
    externalId: null,
    rating: null,
    cawpile: null,
    totalSessions: 0,
    totalSeconds: 0,
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-10T00:00:00.000Z',
    ...overrides,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

/** Answers the attempts list from `items` and every other request with `write`. */
async function setup(items: ReadingAttempt[], write: (url: string, init?: RequestInit) => Promise<Response>) {
  vi.mocked(api).mockImplementation(async (input, init) => {
    const url = String(input)
    if (url.includes('/reading-attempts')) return Response.json({ items, page: 1, pageSize: 50, total: items.length })
    return write(url, init)
  })
  const scope = effectScope()
  const reads = scope.run(() => useReadingAttempts(ref(10)))!
  await flushPromises()
  return reads
}

function writes() {
  return vi.mocked(api).mock.calls.filter(([input]) => !String(input).includes('/reading-attempts'))
}

beforeEach(() => {
  vi.mocked(api).mockReset()
})

describe('useReadingAttempts CAWPILE', () => {
  it('saves a read and shows the stars and scores the server answers', async () => {
    const reads = await setup([attempt()], async () => Response.json({ rating: 4, bookRatingChanged: true, cawpile: scored }))

    await expect(reads.saveCawpile(5, request)).resolves.toBe(true)

    expect(writes()).toEqual([
      ['/api/v1/reading-history/5/cawpile', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) }],
    ])
    expect(reads.byId.value.get(5)).toMatchObject({ rating: 4, ratingExact: null, cawpile: scored })
  })

  it('removes a read and keeps its stars', async () => {
    const removed = { rating: 5, bookRatingChanged: false, cawpile: null }
    const reads = await setup([attempt({ rating: 5, cawpile: scored })], async () => Response.json(removed))

    await expect(reads.saveCawpile(5, null)).resolves.toBe(false)

    expect(writes()).toEqual([['/api/v1/reading-history/5/cawpile', { method: 'DELETE' }]])
    expect(reads.byId.value.get(5)).toMatchObject({ rating: 5, cawpile: null })
  })

  it('leaves the read as it was when the write fails', async () => {
    const reads = await setup([attempt({ rating: 4, cawpile: scored })], async () => new Response(null, { status: 500 }))

    await expect(reads.saveCawpile(5, null)).resolves.toBeNull()

    expect(reads.byId.value.get(5)).toMatchObject({ rating: 4, cawpile: scored })
    expect(reads.ratingBusyIds.has(5)).toBe(false)
  })

  it('holds a read busy while its scores are saved and refuses a second write on it', async () => {
    const answer = deferred<Response>()
    const reads = await setup([attempt(), attempt({ id: 6 })], () => answer.promise)

    const saving = reads.saveCawpile(5, request)
    expect(reads.ratingBusyIds.has(5)).toBe(true)
    expect(reads.ratingBusyIds.has(6)).toBe(false)
    await expect(reads.saveCawpile(5, null)).resolves.toBeNull()
    expect(writes()).toHaveLength(1)

    answer.resolve(Response.json({ rating: 4, bookRatingChanged: true, cawpile: scored }))
    await expect(saving).resolves.toBe(true)
    expect(reads.ratingBusyIds.has(5)).toBe(false)
  })

  it('holds a read busy while its stars are saved, so its scores wait', async () => {
    const answer = deferred<Response>()
    const reads = await setup([attempt({ cawpile: scored, rating: 4 })], () => answer.promise)

    const rating = reads.rate(5, 5)
    expect(reads.ratingBusyIds.has(5)).toBe(true)
    await expect(reads.saveCawpile(5, request)).resolves.toBeNull()
    expect(writes().map(([input]) => String(input))).toEqual(['/api/v1/reading-history/5/rating'])

    answer.resolve(Response.json({ rating: 5, bookRatingChanged: true, cawpile: scored }))
    await expect(rating).resolves.toBe(true)
    expect(reads.ratingBusyIds.has(5)).toBe(false)
    expect(reads.byId.value.get(5)).toMatchObject({ rating: 5, cawpile: scored })
  })
})

describe('useReadingAttempts merge', () => {
  /** Answers the merge with `answer`, and every list request with the next of `lists`, the last one repeating. */
  async function setupMerge(lists: ReadingAttempt[][], answer: () => Promise<Response>) {
    const remaining = [...lists]
    vi.mocked(api).mockImplementation(async (input) => {
      if (String(input).endsWith('/merge')) return answer()
      const items = remaining.length > 1 ? remaining.shift()! : remaining[0]!
      return Response.json({ items, page: 1, pageSize: 50, total: items.length })
    })
    const reads = effectScope().run(() => useReadingAttempts(ref(10)))!
    await flushPromises()
    return reads
  }

  it('asks for the pair on screen and shows what is left', async () => {
    const merged = attempt({ id: 6, startedOn: '2026-09-01', endedOn: '2026-09-12' })
    const reads = await setupMerge(
      [[attempt(), attempt({ id: 6, startedOn: '2026-09-11', endedOn: '2026-09-12' })], [merged]],
      async () => new Response(null, { status: 204 }),
    )

    const merging = reads.merge(6, 5)
    expect(reads.saving.value).toBe(true)
    await expect(merging).resolves.toBe(true)

    expect(vi.mocked(api)).toHaveBeenCalledWith('/api/v1/books/10/reading-attempts/6/merge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ previousAttemptId: 5 }),
    })
    expect(reads.attempts.value).toEqual([merged])
    expect(reads.saving.value).toBe(false)
  })

  it.each([
    ['is refused', async () => new Response(null, { status: 409 })],
    ['cannot be sent', () => Promise.reject(new Error('offline'))],
  ])('reports failure and loads the list again when it %s', async (_label, answer) => {
    const reads = await setupMerge([[attempt()], [attempt(), attempt({ id: 7 })]], answer)

    await expect(reads.merge(6, 5)).resolves.toBe(false)

    expect(reads.attempts.value.map((read) => read.id)).toEqual([5, 7])
    expect(reads.saving.value).toBe(false)
  })
})
