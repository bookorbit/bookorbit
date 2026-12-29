import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GalaxyScene } from '../galaxy'
import type { GalaxyPicture, GalaxyRequest } from '../galaxy.worker'

const scene: GalaxyScene = {
  width: 100,
  height: 80,
  pixelRatio: 1,
  dark: true,
  accent: [0, 200, 170],
  foreground: [250, 250, 250],
  split: true,
}
const light: GalaxyScene = { ...scene, dark: false }

let workers: WorkerMock[] = []

class WorkerMock {
  onmessage: ((event: { data: { id: number; picture: GalaxyPicture } }) => void) | null = null
  requests: GalaxyRequest[] = []
  terminate = vi.fn<() => void>()

  constructor() {
    workers.push(this)
  }

  postMessage(request: GalaxyRequest) {
    this.requests.push(request)
  }

  finish(index: number) {
    const close = vi.fn<() => void>()
    const picture: GalaxyPicture = { image: { close } as unknown as ImageBitmap, twinkles: [] }
    this.onmessage?.({ data: { id: this.requests[index]!.id, picture } })
    return { picture, close }
  }
}

beforeEach(() => {
  workers = []
  vi.resetModules()
  vi.useFakeTimers()
  vi.stubGlobal('Worker', WorkerMock)
  vi.stubGlobal('OffscreenCanvas', class {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('galaxy renderer', () => {
  it('asks once per scene and keeps the finished picture', async () => {
    const { drawnGalaxy, requestGalaxy, subscribeToGalaxy } = await import('../galaxy-renderer')
    const listener = vi.fn<(picture: GalaxyPicture) => void>()
    subscribeToGalaxy(listener)

    requestGalaxy(scene)
    requestGalaxy({ ...scene })

    expect(workers[0]!.requests).toHaveLength(1)
    expect(drawnGalaxy(scene)).toBeNull()

    const { picture } = workers[0]!.finish(0)

    expect(listener).toHaveBeenCalledWith(picture)
    expect(drawnGalaxy(scene)).toBe(picture)
    expect(drawnGalaxy(light)).toBeNull()
  })

  it('drops a picture that a newer scene has overtaken', async () => {
    const { requestGalaxy, subscribeToGalaxy } = await import('../galaxy-renderer')
    const listener = vi.fn<(picture: GalaxyPicture) => void>()
    subscribeToGalaxy(listener)
    requestGalaxy(scene)
    requestGalaxy(light)

    const stale = workers[0]!.finish(0)

    expect(stale.close).toHaveBeenCalledTimes(1)
    expect(listener).not.toHaveBeenCalled()
  })

  it('stays ready between sign-in pages and lets go once they are left', async () => {
    const { drawnGalaxy, requestGalaxy, subscribeToGalaxy } = await import('../galaxy-renderer')
    const leaveLogin = subscribeToGalaxy(vi.fn<(picture: GalaxyPicture) => void>())
    requestGalaxy(scene)
    const { picture, close } = workers[0]!.finish(0)

    leaveLogin()
    vi.advanceTimersByTime(2_000)
    const leaveReset = subscribeToGalaxy(vi.fn<(picture: GalaxyPicture) => void>())
    vi.advanceTimersByTime(60_000)

    expect(drawnGalaxy(scene)).toBe(picture)

    leaveReset()
    vi.advanceTimersByTime(60_000)

    expect(workers[0]!.terminate).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledTimes(1)
    expect(drawnGalaxy(scene)).toBeNull()
  })

  it('leaves the sky plain where it cannot be drawn off the main thread', async () => {
    vi.stubGlobal('OffscreenCanvas', undefined)
    const { requestGalaxy } = await import('../galaxy-renderer')

    requestGalaxy(scene)

    expect(workers).toHaveLength(0)
  })
})
