import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, type EffectScope } from 'vue'

const listeners = vi.hoisted(() => new Set<() => void>())

vi.mock('../useBookEvents', () => ({
  useBookEvents: () => ({
    onBooksChanged: (cb: () => void) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
  }),
}))

const { useRefreshOnBookChanges } = await import('../useRefreshOnBookChanges')

const refresh = vi.fn<() => Promise<void>>()
let scope: EffectScope
let visibility: DocumentVisibilityState

function start(loadedEarlier = false) {
  scope = effectScope()
  scope.run(() => useRefreshOnBookChanges(refresh, loadedEarlier))
}

function fire() {
  for (const listener of listeners) listener()
}

function setVisibility(next: DocumentVisibilityState) {
  visibility = next
  document.dispatchEvent(new Event('visibilitychange'))
}

/** Each count takes this long, as a large library's would. */
function countsTake(ms: number) {
  refresh.mockImplementation(() => new Promise((resolve) => setTimeout(resolve, ms)))
}

describe('useRefreshOnBookChanges', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    visibility = 'visible'
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
    refresh.mockReset().mockResolvedValue(undefined)
  })

  afterEach(() => {
    scope.stop()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('counts again at once when books change, and never on its own', async () => {
    start()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(refresh).not.toHaveBeenCalled()

    fire()
    await vi.advanceTimersByTimeAsync(0)
    expect(refresh).toHaveBeenCalledOnce()
  })

  it('counts on the way back into the shell, when the counts are already there', async () => {
    start(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(refresh).toHaveBeenCalledOnce()
  })

  it('counts once more for a change that lands while a count is on its way', async () => {
    countsTake(100)
    start()
    fire()
    await vi.advanceTimersByTimeAsync(50)
    fire()
    fire()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  it('rests in proportion to what a count costs, so a long run of changes never saturates the server', async () => {
    countsTake(2_000)
    start()
    const changes = setInterval(() => fire(), 250)
    await vi.advanceTimersByTimeAsync(110_000)
    clearInterval(changes)
    expect(refresh.mock.calls.length).toBeLessThanOrEqual(6)
    expect(refresh.mock.calls.length).toBeGreaterThanOrEqual(4)
  })

  it('never rests longer than a minute, and always counts the last change', async () => {
    countsTake(30_000)
    start()
    fire()
    await vi.advanceTimersByTimeAsync(30_000)
    fire()
    await vi.advanceTimersByTimeAsync(59_999)
    expect(refresh).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  it('waits while the tab is hidden and counts once when it is looked at', async () => {
    start()
    setVisibility('hidden')
    fire()
    fire()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(refresh).not.toHaveBeenCalled()

    setVisibility('visible')
    await vi.advanceTimersByTimeAsync(0)
    expect(refresh).toHaveBeenCalledOnce()

    setVisibility('hidden')
    setVisibility('visible')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(refresh).toHaveBeenCalledOnce()
  })

  it('keeps a change waiting when the tab is hidden during the rest', async () => {
    start()
    fire()
    await vi.advanceTimersByTimeAsync(0)
    fire()
    setVisibility('hidden')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(refresh).toHaveBeenCalledOnce()

    setVisibility('visible')
    await vi.advanceTimersByTimeAsync(0)
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  it('stops for good when the shell goes away, even in the middle of a count', async () => {
    countsTake(100)
    start()
    fire()
    await vi.advanceTimersByTimeAsync(50)
    fire()
    scope.stop()
    fire()
    setVisibility('visible')
    await vi.advanceTimersByTimeAsync(60_000)

    expect(refresh).toHaveBeenCalledOnce()
    expect(listeners.size).toBe(0)
  })
})
