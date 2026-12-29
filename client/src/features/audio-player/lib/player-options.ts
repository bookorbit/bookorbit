/**
 * The web player's own option set. It deliberately differs from the iOS app's (which keeps its
 * options on the device): browsers mute or distort audio above 4x, so 4x is the ceiling here.
 */
export const SPEED_MIN = 0.5
export const SPEED_MAX = 4
export const SPEED_STEP = 0.05
/** A key press moves further than the slider's buttons. */
export const SPEED_KEY_STEP = 0.25
export const SPEED_PRESETS = [1, 1.25, 1.5, 1.75, 2, 2.5] as const

export const SKIP_CHOICES = [5, 10, 15, 30, 45, 60, 90] as const
export const DEFAULT_SKIP_BACK = 10
export const DEFAULT_SKIP_FORWARD = 30

export const SLEEP_MINUTE_CHOICES = [15, 30, 45, 60] as const
export const SLEEP_CHAPTER_CHOICES = [1, 2, 3] as const
export const SLEEP_EXTEND_MINUTES = 15
export const SLEEP_CUSTOM_MAX_MINUTES = 8 * 60 + 59
/** The sleep timer fades the volume out over its last seconds instead of cutting off. */
export const SLEEP_FADE_SECONDS = 10

/** A jump further than this (by the bar, a chapter, a bookmark or a key) can be undone. */
export const UNDOABLE_JUMP_SECONDS = 60
/** Another device's position is offered only when it differs from this one by more than this. */
export const HANDOFF_MIN_DIFFERENCE_SECONDS = 30
/** Seconds the end-of-book card waits before the next book plays on its own. */
export const UP_NEXT_COUNTDOWN_SECONDS = 5

export function clampSpeed(speed: number): number {
  if (!Number.isFinite(speed)) return 1
  const stepped = Math.round(speed / SPEED_STEP) * SPEED_STEP
  return Math.round(Math.min(SPEED_MAX, Math.max(SPEED_MIN, stepped)) * 100) / 100
}

/** Snaps a stored skip length to the nearest offered choice, so older stored values still work. */
export function normalizeSkip(seconds: unknown, fallback: number): number {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return fallback
  let best: number = SKIP_CHOICES[0]
  for (const choice of SKIP_CHOICES) {
    if (Math.abs(choice - seconds) < Math.abs(best - seconds)) best = choice
  }
  return best
}

/**
 * How far to step back when playback resumes after a pause, so the listener picks up the thread.
 * The same table the iOS app uses.
 */
export function smartResumeRewind(pausedForSeconds: number): number {
  if (!Number.isFinite(pausedForSeconds) || pausedForSeconds < 10) return 0
  if (pausedForSeconds < 60) return 2
  if (pausedForSeconds < 3600) return 5
  return 10
}

export type PlayerPanelTab = 'chapters' | 'bookmarks' | 'upNext'
