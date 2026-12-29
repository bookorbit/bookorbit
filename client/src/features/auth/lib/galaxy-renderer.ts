import type { GalaxyScene } from './galaxy'
import type { GalaxyPicture, GalaxyRequest, GalaxyResult } from './galaxy.worker'

const IDLE_MS = 10_000

type Listener = (picture: GalaxyPicture) => void

let worker: Worker | null = null
let latest: { key: string; picture: GalaxyPicture } | null = null
let requested: { id: number; key: string } = { id: 0, key: '' }
let idleTimer: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<Listener>()

const keyOf = (scene: GalaxyScene) => JSON.stringify(scene)

function handleResult({ data: { id, picture } }: MessageEvent<GalaxyResult>) {
  // A newer scene is already on its way, so this one is never shown.
  if (id !== requested.id) {
    picture.image.close()
    return
  }
  latest?.picture.image.close()
  latest = { key: requested.key, picture }
  for (const listener of listeners) listener(picture)
}

function release() {
  worker?.terminate()
  worker = null
  latest?.picture.image.close()
  latest = null
  requested = { id: requested.id + 1, key: '' }
}

/** The finished picture for a scene, when it is the one drawn last. */
export function drawnGalaxy(scene: GalaxyScene): GalaxyPicture | null {
  return latest?.key === keyOf(scene) ? latest.picture : null
}

/** Draws a scene away from the main thread. The page works without it, so a browser that cannot is left plain. */
export function requestGalaxy(scene: GalaxyScene): void {
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return
  const key = keyOf(scene)
  if (requested.key === key) return
  if (!worker) {
    worker = new Worker(new URL('./galaxy.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = handleResult
  }
  requested = { id: requested.id + 1, key }
  worker.postMessage({ id: requested.id, scene } satisfies GalaxyRequest)
}

/**
 * The worker and its last picture outlive a page by a few seconds, so moving between the sign-in pages
 * keeps the same sky instead of fading it in again.
 */
export function subscribeToGalaxy(listener: Listener): () => void {
  clearTimeout(idleTimer)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size > 0) return
    clearTimeout(idleTimer)
    idleTimer = setTimeout(release, IDLE_MS)
  }
}
