import { describe, expect, it, vi } from 'vitest'
import type { BookCard } from '@bookorbit/types'
import { createIssuePages, type IssuePageLoader } from './useIssuePages'

const book = (id: number) => ({ id }) as BookCard
const range = (from: number, count: number) => Array.from({ length: count }, (_, index) => book(from + index))

/** A magazine whose issues are numbered by their position. */
function makeLoader(total: number) {
  const state = { total, offset: 0 }
  const load = vi.fn<IssuePageLoader>(async (page) => ({
    items: range(page * 50 + state.offset, Math.max(0, Math.min(50, state.total - page * 50))),
    total: state.total,
  }))
  return { load, state }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('createIssuePages', () => {
  it('reads only the pages around the wanted positions, each once', async () => {
    const { load } = makeLoader(1000)
    const pages = createIssuePages(load, 1000)
    await Promise.all([pages.ensure(490, 510), pages.ensure(495, 505)])
    expect(load.mock.calls.map(([page]) => page)).toEqual([9, 10])
    expect(pages.at(499)?.id).toBe(499)
    expect(pages.at(400)).toBeUndefined()
    expect(pages.positionOf(510)).toBe(510)
    expect(pages.positionOf(3)).toBe(-1)
  })

  it('reads nothing past the end', async () => {
    const { load } = makeLoader(60)
    const pages = createIssuePages(load, 60)
    await pages.ensure(40, 500)
    expect(load.mock.calls.map(([page]) => page)).toEqual([0, 1])
    expect(pages.all()).toHaveLength(60)
  })

  it('keeps a bounded number of pages', async () => {
    const { load } = makeLoader(10_000)
    const pages = createIssuePages(load, 10_000)
    for (let page = 0; page < 60; page++) await pages.ensure(page * 50, page * 50)
    let held = 0
    pages.forEachLoaded(() => held++)
    expect(held).toBeLessThanOrEqual(41 * 50)
    expect(pages.at(0)).toBeUndefined()
    expect(pages.at(59 * 50)?.id).toBe(2950)
  })

  it('leaves a failed page alone until it is asked to try again', async () => {
    const { load } = makeLoader(100)
    load.mockRejectedValueOnce(new Error('offline'))
    const pages = createIssuePages(load, 100)
    await pages.ensure(0, 10)
    expect(pages.hasFailed(5)).toBe(true)
    expect(pages.hasFailed(60)).toBe(false)
    await pages.ensure(0, 10)
    expect(load).toHaveBeenCalledTimes(1)

    const before = pages.version.value
    pages.retry()
    expect(pages.version.value).toBe(before + 1)
    await pages.ensure(0, 10)
    expect(pages.hasFailed(5)).toBe(false)
    expect(pages.at(5)?.id).toBe(5)
  })

  it('shows the old issues until every newer page is there, then swaps them at once', async () => {
    const { load, state } = makeLoader(120)
    const pages = createIssuePages(load, 120)
    await pages.ensure(0, 119)
    state.offset = 1000
    const second = deferred<{ items: BookCard[]; total: number }>()
    load.mockImplementationOnce(async () => ({ items: range(1000, 50), total: 120 })).mockImplementationOnce(() => second.promise)

    pages.markStale()
    const refreshed = pages.ensure(0, 80)
    await Promise.resolve()
    expect(pages.at(0)?.id).toBe(0)
    second.resolve({ items: range(1050, 50), total: 120 })
    await refreshed
    expect(pages.at(0)?.id).toBe(1000)
    expect(pages.at(60)?.id).toBe(1060)
    expect(pages.at(110)).toBeUndefined()
  })

  it('keeps old issues when reading them again fails, and tries at the next look', async () => {
    const { load } = makeLoader(10)
    const pages = createIssuePages(load, 10)
    await pages.ensure(0, 9)
    load.mockRejectedValueOnce(new Error('offline'))
    pages.markStale()
    await pages.ensure(0, 9)
    expect(pages.at(0)?.id).toBe(0)
    expect(pages.hasFailed(0)).toBe(false)
    await pages.ensure(0, 9)
    expect(load).toHaveBeenCalledTimes(3)
  })

  it('drops an answer that a newer reading overtook', async () => {
    const slow = deferred<{ items: BookCard[]; total: number }>()
    const load = vi
      .fn<IssuePageLoader>()
      .mockImplementationOnce(() => slow.promise)
      .mockResolvedValue({ items: range(500, 10), total: 10 })
    const pages = createIssuePages(load, 10)
    const first = pages.ensure(0, 9)
    pages.markStale()
    await pages.ensure(0, 9)
    slow.resolve({ items: range(0, 10), total: 10 })
    await first
    expect(pages.at(0)?.id).toBe(500)
  })

  it('reads the pages again when the number of issues turns out to be another', async () => {
    const { load, state } = makeLoader(120)
    const pages = createIssuePages(load, 120)
    await pages.ensure(0, 49)
    state.total = 119
    await pages.ensure(50, 99)
    expect(pages.total.value).toBe(119)
    const calls = load.mock.calls.length
    await pages.ensure(0, 49)
    expect(load.mock.calls.length).toBe(calls + 1)
  })

  it('replaces one issue in place', async () => {
    const { load } = makeLoader(10)
    const pages = createIssuePages(load, 10)
    await pages.ensure(0, 9)
    pages.replace({ id: 3, title: 'New' } as BookCard)
    expect(pages.at(3)?.title).toBe('New')
    expect(pages.at(2)?.title).toBeUndefined()
  })

  it('gives every issue only while all are loaded and current', async () => {
    const { load } = makeLoader(70)
    const pages = createIssuePages(load, 70)
    await pages.ensure(0, 10)
    expect(pages.all()).toBeNull()
    await pages.ensure(60, 69)
    expect(pages.all()?.map(({ id }) => id)).toEqual(range(0, 70).map(({ id }) => id))
    pages.expect(71)
    expect(pages.all()).toBeNull()
    expect(pages.total.value).toBe(71)
  })

  it('takes issues that are already known', async () => {
    const { load } = makeLoader(70)
    const pages = createIssuePages(load, 70)
    pages.seed(range(0, 70).reverse())
    await pages.ensure(0, 69)
    expect(load).not.toHaveBeenCalled()
    expect(pages.at(0)?.id).toBe(69)
    expect(pages.at(69)?.id).toBe(0)
  })
})
