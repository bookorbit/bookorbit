import { beforeEach, describe, expect, it, vi } from 'vitest'

import { fetchPickForMe, fetchReadingGoal, fetchYourWeek } from '../dashboard-widget.api'

const { apiMock } = vi.hoisted(() => ({ apiMock: vi.fn<(...args: unknown[]) => unknown>() }))

vi.mock('@/lib/api', () => ({ api: apiMock }))

type Result = { type: string; data: unknown; failed: boolean }

/** An open stream the test writes to, as the server does while widgets finish one by one. */
function openStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({ start: (opened) => void (controller = opened) })
  apiMock.mockResolvedValue({ ok: true, body })
  const encoder = new TextEncoder()
  return {
    send: (result: Result) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(result)}\n\n`)),
    close: () => controller.close(),
    fail: () => controller.error(new Error('connection lost')),
  }
}

function respondWith(results: Result[]) {
  const stream = openStream()
  results.forEach(stream.send)
  stream.close()
}

describe('dashboard widget loading', () => {
  beforeEach(() => {
    apiMock.mockReset()
  })

  it('collapses widgets mounting together into a single request', async () => {
    respondWith([
      { type: 'reading-goal', data: { goalBooks: 12 }, failed: false },
      { type: 'your-week', data: { days: [] }, failed: false },
    ])

    const [goal, week] = await Promise.all([fetchReadingGoal(), fetchYourWeek()])

    expect(apiMock).toHaveBeenCalledTimes(1)
    const [url, init] = apiMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/v1/dashboard/widgets/stream')
    expect(init.method).toBe('POST')
    expect(init.body).toBe(JSON.stringify({ widgets: ['reading-goal', 'your-week'] }))
    expect(goal).toEqual({ goalBooks: 12 })
    expect(week).toEqual({ days: [] })
  })

  it('gives a widget its data while a slower one is still being worked out', async () => {
    const stream = openStream()
    const slow = fetchReadingGoal()
    const quick = fetchYourWeek()

    stream.send({ type: 'your-week', data: { days: [] }, failed: false })
    await expect(quick).resolves.toEqual({ days: [] })

    stream.send({ type: 'reading-goal', data: { goalBooks: 12 }, failed: false })
    stream.close()
    await expect(slow).resolves.toEqual({ goalBooks: 12 })
  })

  it('rejects only the widget the server could not build, or left out', async () => {
    respondWith([
      { type: 'reading-goal', data: { goalBooks: 12 }, failed: false },
      { type: 'your-week', data: null, failed: true },
    ])

    const results = await Promise.allSettled([fetchReadingGoal(), fetchYourWeek(), fetchPickForMe()])

    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected', 'rejected'])
  })

  it('rejects every widget when the request itself fails', async () => {
    apiMock.mockResolvedValue({ ok: false, status: 500 })

    const results = await Promise.allSettled([fetchReadingGoal(), fetchYourWeek()])

    expect(apiMock).toHaveBeenCalledTimes(1)
    expect(results.every((result) => result.status === 'rejected')).toBe(true)
  })

  it('keeps what arrived before the connection was lost', async () => {
    const stream = openStream()
    const goal = fetchReadingGoal()
    const week = fetchYourWeek()

    stream.send({ type: 'reading-goal', data: { goalBooks: 12 }, failed: false })
    await goal
    stream.fail()

    await expect(goal).resolves.toEqual({ goalBooks: 12 })
    await expect(week).rejects.toThrow('connection lost')
  })
})
