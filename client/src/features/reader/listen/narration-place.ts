import type { MediaOverlayResumePosition } from '../media-overlay/lib/media-overlay-resume'

const storageKey = (fileId: number) => `bo:mo-pos:${fileId}`

/** Keeps the narrated sentence on this device, for a reader the server has no place for. */
export function saveNarrationPlace(fileId: number, { section, fragment }: MediaOverlayResumePosition) {
  try {
    localStorage.setItem(storageKey(fileId), JSON.stringify({ section, fragment, updatedAt: Date.now() }))
  } catch {
    // localStorage may be unavailable (private mode); resume is best-effort.
  }
}

export function loadNarrationPlace(fileId: number): MediaOverlayResumePosition | null {
  try {
    const raw = localStorage.getItem(storageKey(fileId))
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (typeof parsed?.section === 'number' && typeof parsed?.fragment === 'string') return parsed
  } catch {
    // Ignore malformed/blocked storage.
  }
  return null
}
