import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'
import type { BookLinksChangedEvent } from '@bookorbit/types'

const mocks = vi.hoisted(() => ({
  refreshLibraries: vi.fn<() => Promise<void>>(),
  refreshSmartScopes: vi.fn<() => Promise<void>>(),
  refreshCollections: vi.fn<() => Promise<void>>(),
  stop: vi.fn<() => void>(),
  listener: null as ((event: BookLinksChangedEvent) => void) | null,
}))

vi.mock('@/features/library/composables/useLibraries', () => ({ useLibraries: () => ({ refreshLibraries: mocks.refreshLibraries }) }))
vi.mock('@/features/smart-scope/composables/useSmartScopes', () => ({
  useSmartScopes: () => ({ refreshSmartScopes: mocks.refreshSmartScopes }),
}))
vi.mock('@/features/collection/composables/useCollections', () => ({
  useCollections: () => ({ refreshCollections: mocks.refreshCollections }),
}))
vi.mock('@/features/book/composables/useBookEvents', () => ({
  useBookEvents: () => ({
    onBookLinksChanged: (cb: (event: BookLinksChangedEvent) => void) => {
      mocks.listener = cb
      return mocks.stop
    },
  }),
}))

const { useEditionCountsRefresh } = await import('../useEditionCountsRefresh')

const refreshes = [mocks.refreshLibraries, mocks.refreshSmartScopes, mocks.refreshCollections]

beforeEach(() => {
  vi.useFakeTimers()
  for (const refresh of refreshes) refresh.mockReset().mockResolvedValue(undefined)
  mocks.stop.mockReset()
  mocks.listener = null
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useEditionCountsRefresh', () => {
  it('re-reads every counted list once after one change reports several libraries', () => {
    const scope = effectScope()
    scope.run(() => useEditionCountsRefresh())

    mocks.listener?.({ libraryId: 3, bookIds: [1, 2] })
    mocks.listener?.({ libraryId: 4, bookIds: [1, 2] })
    for (const refresh of refreshes) expect(refresh).not.toHaveBeenCalled()

    vi.advanceTimersByTime(500)
    for (const refresh of refreshes) expect(refresh).toHaveBeenCalledOnce()
    scope.stop()
  })

  it('stops listening and drops a pending refresh when its scope ends', () => {
    const scope = effectScope()
    scope.run(() => useEditionCountsRefresh())

    mocks.listener?.({ libraryId: 3, bookIds: [1, 2] })
    scope.stop()
    vi.advanceTimersByTime(500)

    expect(mocks.stop).toHaveBeenCalledOnce()
    for (const refresh of refreshes) expect(refresh).not.toHaveBeenCalled()
  })
})
