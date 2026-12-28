import { computed, reactive, ref, shallowRef, watch } from 'vue'
import type {
  AudioReaderSettings,
  AudiobookClientKind,
  AudiobookManifest,
  AudiobookPlaybackState,
  BookDetail,
  BookReadingSessionListResponse,
  SeriesNextBookResponse,
} from '@bookorbit/types'
import { api, refreshAccessToken } from '@/lib/api'
import { registerAudioFocusOwner, requestAudioFocus } from '@/lib/audio-focus'
import { useAuth } from '@/features/auth/composables/useAuth'
import { useCoverVersions } from '@/features/book/composables/useCoverVersions'
import { createCoverFillArtworkUrl } from '@/features/book/lib/cover-fill-artwork'
import { useReadingSession } from '@/features/reader/shared/composables/useReadingSession'
import { useReaderDefaultSettings, useReaderSettings } from '@/features/reader/shared/composables/useReaderSettings'
import {
  DEFAULT_SKIP_BACK,
  DEFAULT_SKIP_FORWARD,
  HANDOFF_MIN_DIFFERENCE_SECONDS,
  SLEEP_EXTEND_MINUTES,
  SLEEP_FADE_SECONDS,
  UNDOABLE_JUMP_SECONDS,
  UP_NEXT_COUNTDOWN_SECONDS,
  clampSpeed,
  normalizeSkip,
  smartResumeRewind,
} from '../lib/player-options'
import { assetOffsets, chapterIndexAt, chapterSpan, finishForecast, locate, rewindWithinChapter, toTimelineChapters } from '../lib/timeline'
import { canAdjustVolume, canPlayFormat, remoteKindOf, type RemoteKind } from '../lib/media-support'
import { useAudioProgress } from './useAudioProgress'
import { useAudioBookmarks, type AudioBookmark } from './useAudioBookmarks'
import { useAudiobookUpNext } from './useAudiobookUpNext'

export type PlayerStatus = 'idle' | 'loading' | 'ready' | 'error'
export type PlayerErrorCode = 'load' | 'noAudio' | 'unsupported' | 'playback'

export interface PlayerSession {
  bookId: number
  /** The file the reader route names; settings and sessions use the book's first audio file. */
  fileId: number
  format: string
  title: string
  authors: string[]
  narrators: string[]
  seriesId: number | null
  seriesName: string | null
  coverUrl: string | null
  thumbUrl: string | null
}

export interface PlayerHandoff {
  position: number
  clientKind: AudiobookClientKind | null
  capturedAt: string
  ahead: boolean
}

export interface PlayerNextBook {
  bookId: number
  fileId: number | null
  title: string
  author: string
  fromQueue: boolean
  thumbUrl: string | null
}

export interface PlayerEndOfBook {
  next: PlayerNextBook | null
  /** Seconds before the next book plays on its own; null once the listener has stopped the countdown. */
  countdown: number | null
}

export interface PlayerJump {
  from: number
  to: number
  at: number
}

interface SessionContext {
  progress: ReturnType<typeof useAudioProgress>
  reading: ReturnType<typeof useReadingSession>
  bookSettings: ReturnType<typeof useReaderSettings>
  epoch: number
}

const LAST_SESSION_KEY = 'bookorbit.audioPlayer.lastSession'
const VOLUME_KEY = 'bookorbit.audioPlayer.volume'
const MUTED_KEY = 'bookorbit.audioPlayer.muted'
const PRELOAD_AHEAD_SECONDS = 30
const RECOVERY_COOLDOWN_MS = 5_000
const HANDOFF_CHECK_INTERVAL_MS = 15_000
const ACTIVITY_INTERVAL_MS = 60_000

// ---- State (one player for the whole app) -------------------------------------------------------

const status = ref<PlayerStatus>('idle')
const errorCode = ref<PlayerErrorCode | null>(null)
const session = ref<PlayerSession | null>(null)
const manifest = shallowRef<AudiobookManifest | null>(null)
const assetIndex = ref(0)
const position = ref(0)
const isPlaying = ref(false)
/** Whether the listener wants sound: true from play to pause, also while it buffers or moves to the next track. */
const wantPlay = ref(false)
const isBuffering = ref(false)
const speed = ref(1)
const volume = ref(readNumber(VOLUME_KEY, 1))
const muted = ref(readFlag(MUTED_KEY))
const handoff = ref<PlayerHandoff | null>(null)
const endOfBook = ref<PlayerEndOfBook | null>(null)
const lastJump = ref<PlayerJump | null>(null)
const forecast = ref<Date | null>(null)
/** Peek: listening without saving progress or a reading session, until the listener starts for real. */
const peek = ref(false)
/** The newest position the server took from this player, on the server's clock. */
const lastSave = shallowRef<{ bookId: number; at: number } | null>(null)
const bookmarkStore = shallowRef<ReturnType<typeof useAudioBookmarks> | null>(null)
const sleep = reactive({ mode: 'off' as 'off' | 'minutes' | 'chapters', remaining: 0, endsAt: null as number | null, chapters: 0 })
const remote = reactive({ kind: null as RemoteKind | null, available: false, connected: false, connecting: false })

const defaults = useReaderDefaultSettings<AudioReaderSettings>('m4b')
let defaultsLoaded: Promise<void> | null = null

let audio: HTMLAudioElement | null = null
let standby: HTMLAudioElement | null = null
let standbyIndex = -1
let ctx: SessionContext | null = null
let epoch = 0
let pendingSeek: number | null = null
let pausedAt: number | null = null
let recoveryAt = 0
let lastActivityAt = 0
let lastHandoffCheck = 0
let lastChapterIndex = -2
let sleepInterval: ReturnType<typeof setInterval> | null = null
let sleepStopTimer: ReturnType<typeof setTimeout> | null = null
let countdownTimer: ReturnType<typeof setInterval> | null = null
let artworkUrl: string | null = null
let artworkBookId: number | null = null
let initialized = false
/** Whether this book has played since it was opened: the first play takes it out of Up Next. */
let startedOnce = false

// ---- Derived ------------------------------------------------------------------------------------

const assets = computed(() => manifest.value?.assets ?? [])
const offsets = computed(() => assetOffsets(assets.value))
const totalSeconds = computed(() => (manifest.value?.totalDurationMs ?? 0) / 1000)
const chapters = computed(() => toTimelineChapters(manifest.value?.chapters ?? [], totalSeconds.value))
const chapterIndex = computed(() => chapterIndexAt(chapters.value, position.value))
const chapter = computed(() => (chapterIndex.value >= 0 ? (chapters.value[chapterIndex.value] ?? null) : null))
const span = computed(() => chapterSpan(chapters.value, chapterIndex.value, totalSeconds.value))
const chapterLength = computed(() => Math.max(0, span.value.end - span.value.start))
const chapterElapsed = computed(() => Math.min(chapterLength.value, Math.max(0, position.value - span.value.start)))
const chapterLeftWall = computed(() => Math.max(0, chapterLength.value - chapterElapsed.value) / speed.value)
const bookLeftWall = computed(() => Math.max(0, totalSeconds.value - position.value) / speed.value)
const progress = computed(() => (totalSeconds.value > 0 ? Math.min(1, position.value / totalSeconds.value) : 0))
const skipBackSeconds = computed(() => normalizeSkip(defaults.effective.value.skipBackSeconds, DEFAULT_SKIP_BACK))
const skipForwardSeconds = computed(() => normalizeSkip(defaults.effective.value.skipForwardSeconds, DEFAULT_SKIP_FORWARD))
const bookmarks = computed<AudioBookmark[]>(() => bookmarkStore.value?.bookmarks.value ?? [])
const isActive = computed(() => session.value !== null)
const sleepLeftWall = computed(() => {
  if (sleep.mode === 'minutes') return sleep.remaining
  if (sleep.mode === 'chapters' && sleep.endsAt !== null) return Math.max(0, sleep.endsAt - position.value) / speed.value
  return 0
})
const volumeAdjustable = canAdjustVolume()

// ---- Small helpers ------------------------------------------------------------------------------

function readNumber(key: string, fallback: number): number {
  try {
    const raw = localStorage.getItem(key)
    const value = raw === null ? NaN : Number(raw)
    return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback
  } catch {
    return fallback
  }
}

function readFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1'
  } catch {
    return false
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // Private windows can refuse storage; the player works without it.
  }
}

function assetUrl(index: number): string {
  return `/api/v1/audiobooks/${session.value!.bookId}/assets/${assets.value[index]!.assetId}/content`
}

function offsetIn(index: number, absolute: number): number {
  return Math.max(0, absolute - (offsets.value[index] ?? 0))
}

function absoluteOf(assetId: string, positionMs: number): number | null {
  const index = assets.value.findIndex((asset) => asset.assetId === assetId)
  if (index < 0) return null
  return (offsets.value[index] ?? 0) + positionMs / 1000
}

function fadeFactor(): number {
  if (sleep.mode === 'off') return 1
  const left = sleepLeftWall.value
  return left >= SLEEP_FADE_SECONDS ? 1 : Math.max(0, left / SLEEP_FADE_SECONDS)
}

function applyVolume() {
  if (!audio) return
  audio.muted = muted.value
  if (volumeAdjustable) audio.volume = Math.max(0, Math.min(1, volume.value * fadeFactor()))
}

// ---- Audio elements -------------------------------------------------------------------------------

function createElement(): HTMLAudioElement {
  const element = new Audio()
  element.preload = 'auto'
  element.crossOrigin = null
  element.addEventListener('loadedmetadata', () => onLoadedMetadata(element))
  element.addEventListener('timeupdate', () => onTimeUpdate(element))
  element.addEventListener('play', () => element === audio && (isPlaying.value = true))
  element.addEventListener('playing', () => {
    if (element !== audio) return
    isPlaying.value = true
    isBuffering.value = false
    updatePositionState()
  })
  element.addEventListener('pause', () => {
    if (element !== audio) return
    isPlaying.value = false
    isBuffering.value = false
    updatePlaybackState()
  })
  element.addEventListener('waiting', () => element === audio && wantPlay.value && (isBuffering.value = true))
  element.addEventListener('stalled', () => element === audio && wantPlay.value && (isBuffering.value = true))
  element.addEventListener('canplay', () => element === audio && (isBuffering.value = false))
  element.addEventListener('ended', () => onEnded(element))
  element.addEventListener('error', () => onError(element))
  return element
}

function ensureAudio(): HTMLAudioElement {
  if (!audio) {
    audio = createElement()
    watchRemote(audio)
  }
  return audio
}

function onLoadedMetadata(element: HTMLAudioElement) {
  if (element !== audio) return
  if (pendingSeek !== null) {
    try {
      element.currentTime = pendingSeek
    } catch {
      // Some browsers refuse a seek this early; the next timeupdate keeps the position honest.
    }
    pendingSeek = null
  }
  element.playbackRate = speed.value
  applyVolume()
  if (wantPlay.value) void startElement(element)
}

function onTimeUpdate(element: HTMLAudioElement) {
  if (element !== audio || pendingSeek !== null) return
  position.value = (offsets.value[assetIndex.value] ?? 0) + element.currentTime
  if (!isPlaying.value) return
  const asset = assets.value[assetIndex.value]
  if (asset) ctx?.progress.update(asset.assetId, element.currentTime)
  const now = Date.now()
  if (now - lastActivityAt > ACTIVITY_INTERVAL_MS) {
    lastActivityAt = now
    ctx?.reading.onActivity()
  }
  checkChapterChange()
  checkSleep()
  preloadNext(element)
}

function preloadNext(element: HTMLAudioElement) {
  const next = assetIndex.value + 1
  if (next >= assets.value.length || standbyIndex === next) return
  const duration = Number.isFinite(element.duration) ? element.duration : (assets.value[assetIndex.value]?.durationMs ?? 0) / 1000
  if (duration - element.currentTime > PRELOAD_AHEAD_SECONDS) return
  standby ??= createElement()
  standby.src = assetUrl(next)
  standby.preload = 'auto'
  standby.load()
  standbyIndex = next
}

function onEnded(element: HTMLAudioElement) {
  if (element !== audio) return
  const next = assetIndex.value + 1
  if (next < assets.value.length) {
    if (standby && standbyIndex === next && standby.readyState >= 1) {
      const finished = audio
      audio = standby
      standby = finished
      finished.removeAttribute('src')
      finished.load()
      standbyIndex = -1
      assetIndex.value = next
      audio.currentTime = 0
      audio.playbackRate = speed.value
      applyVolume()
      watchRemote(audio)
      if (wantPlay.value) void startElement(audio)
    } else {
      activate(next, 0)
    }
    return
  }
  finishBook()
}

function onError(element: HTMLAudioElement) {
  if (element === standby) {
    standbyIndex = -1
    return
  }
  if (element !== audio || !session.value) return
  const asset = assets.value[assetIndex.value]
  if (asset && !canPlayFormat(asset.format)) {
    fail('unsupported')
    return
  }
  const now = Date.now()
  if (now - recoveryAt < RECOVERY_COOLDOWN_MS) {
    fail('playback')
    return
  }
  // A media request has no way to refresh an expired session, so refresh it and reload once.
  recoveryAt = now
  const resumeAt = position.value
  const sessionEpoch = epoch
  void refreshAccessToken()
    .then(() => {
      if (sessionEpoch !== epoch) return
      const { index, offset } = locate(assets.value, resumeAt)
      activate(index, offset)
    })
    .catch(() => {
      if (sessionEpoch === epoch) fail('playback')
    })
}

function fail(code: PlayerErrorCode) {
  wantPlay.value = false
  isPlaying.value = false
  isBuffering.value = false
  errorCode.value = code
  if (code !== 'unsupported') status.value = status.value === 'loading' ? 'error' : status.value
  updatePlaybackState()
}

async function startElement(element: HTMLAudioElement) {
  try {
    await element.play()
  } catch (error) {
    if (element !== audio) return
    if (error instanceof DOMException && error.name === 'AbortError') return
    // NotAllowedError: the browser wants a click first. Stay paused and let the button do it.
    wantPlay.value = false
    isPlaying.value = false
    isBuffering.value = false
  }
}

function activate(index: number, offset: number) {
  const element = ensureAudio()
  assetIndex.value = index
  position.value = (offsets.value[index] ?? 0) + offset
  pendingSeek = offset
  if (standbyIndex === index) standbyIndex = -1
  element.src = assetUrl(index)
  element.load()
  if (wantPlay.value) isBuffering.value = true
}

// ---- Media Session ------------------------------------------------------------------------------

function mediaSessionAvailable(): boolean {
  return typeof navigator !== 'undefined' && 'mediaSession' in navigator
}

function releaseArtwork() {
  if (artworkUrl) URL.revokeObjectURL(artworkUrl)
  artworkUrl = null
  artworkBookId = null
}

function syncMetadata() {
  if (!mediaSessionAvailable() || !session.value) return
  const current = session.value
  const chapterTitle = chapter.value?.title ?? null
  const build = () =>
    new MediaMetadata({
      title: chapterTitle ?? current.title,
      artist: current.authors.join(', '),
      album: chapterTitle ? current.title : (current.seriesName ?? ''),
      artwork: artworkUrl ? [{ src: artworkUrl, sizes: '512x512', type: 'image/jpeg' }] : [],
    })
  navigator.mediaSession.metadata = build()
  if (artworkBookId === current.bookId || !current.coverUrl) return
  releaseArtwork()
  artworkBookId = current.bookId
  const bookId = current.bookId
  void createCoverFillArtworkUrl(current.coverUrl).then((url) => {
    if (!url) return
    if (session.value?.bookId !== bookId) {
      URL.revokeObjectURL(url)
      return
    }
    artworkUrl = url
    navigator.mediaSession.metadata = build()
  })
}

function registerMediaHandlers() {
  if (!mediaSessionAvailable()) return
  const set = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
    try {
      navigator.mediaSession.setActionHandler(action, handler)
    } catch {
      // Older browsers do not know every action.
    }
  }
  set('play', () => play())
  set('pause', () => pause())
  set('stop', () => pause())
  set('seekbackward', () => skipBack())
  set('seekforward', () => skipForward())
  set('previoustrack', () => previousChapter())
  set('nexttrack', () => nextChapter())
  set('seekto', (details) => {
    if (typeof details.seekTime === 'number') seekTo(span.value.start + details.seekTime)
  })
  syncMetadata()
  updatePlaybackState()
}

function clearMediaHandlers() {
  if (!mediaSessionAvailable()) return
  for (const action of ['play', 'pause', 'stop', 'seekbackward', 'seekforward', 'previoustrack', 'nexttrack', 'seekto'] as MediaSessionAction[]) {
    try {
      navigator.mediaSession.setActionHandler(action, null)
    } catch {
      // Unknown action on this browser.
    }
  }
  navigator.mediaSession.metadata = null
  navigator.mediaSession.playbackState = 'none'
  releaseArtwork()
}

function updatePlaybackState() {
  if (!mediaSessionAvailable() || !session.value) return
  navigator.mediaSession.playbackState = isPlaying.value ? 'playing' : 'paused'
  updatePositionState()
}

/** The lock screen shows the chapter's own clock, matching the chapter name it shows as the title. */
function updatePositionState() {
  if (!mediaSessionAvailable() || typeof navigator.mediaSession.setPositionState !== 'function') return
  const duration = chapterLength.value
  if (!(duration > 0)) return
  try {
    navigator.mediaSession.setPositionState({
      duration,
      position: Math.min(duration, chapterElapsed.value),
      playbackRate: speed.value,
    })
  } catch {
    // A position past the duration while metadata settles: the next update fixes it.
  }
}

function checkChapterChange() {
  if (chapterIndex.value === lastChapterIndex) return
  lastChapterIndex = chapterIndex.value
  syncMetadata()
  updatePositionState()
}

// ---- Remote playback (Cast, AirPlay) ------------------------------------------------------------

interface WebKitTargetEvent extends Event {
  availability?: string
}

const watchedRemote = new WeakSet<HTMLMediaElement>()

function watchRemote(element: HTMLAudioElement) {
  remote.kind = remoteKindOf(element)
  if (watchedRemote.has(element)) return
  watchedRemote.add(element)
  if (remote.kind === 'airplay') {
    element.addEventListener('webkitplaybacktargetavailabilitychanged', (event) => {
      remote.available = (event as WebKitTargetEvent).availability === 'available'
    })
    element.addEventListener('webkitcurrentplaybacktargetiswirelesschanged', () => {
      remote.connected = Boolean(
        (element as HTMLMediaElement & { webkitCurrentPlaybackTargetIsWireless?: boolean }).webkitCurrentPlaybackTargetIsWireless,
      )
    })
    return
  }
  if (remote.kind === 'cast' && element.remote) {
    const playback = element.remote
    playback.addEventListener('connecting', () => {
      remote.connecting = true
    })
    playback.addEventListener('connect', () => {
      remote.connecting = false
      remote.connected = true
    })
    playback.addEventListener('disconnect', () => {
      remote.connecting = false
      remote.connected = false
    })
    playback
      .watchAvailability((available) => {
        remote.available = available
      })
      .catch(() => {
        // Not supported on this device (for example Chrome on a phone): keep the button hidden.
        remote.available = false
      })
  }
}

function promptRemote() {
  const element = audio
  if (!element) return
  if (remote.kind === 'airplay') {
    ;(element as HTMLMediaElement & { webkitShowPlaybackTargetPicker?: () => void }).webkitShowPlaybackTargetPicker?.()
    return
  }
  element.remote?.prompt().catch(() => {
    // The picker was dismissed or no device answered.
  })
}

// ---- Sleep timer --------------------------------------------------------------------------------

function clearSleepTimers() {
  if (sleepInterval) clearInterval(sleepInterval)
  if (sleepStopTimer) clearTimeout(sleepStopTimer)
  sleepInterval = null
  sleepStopTimer = null
}

function setSleepMinutes(minutes: number) {
  clearSleepTimers()
  sleep.mode = 'minutes'
  sleep.remaining = Math.max(1, Math.round(minutes * 60))
  sleep.endsAt = null
  sleep.chapters = 0
  // Counts down only while audio plays, so a pause keeps the time that is left.
  sleepInterval = setInterval(() => {
    if (!isPlaying.value) return
    sleep.remaining = Math.max(0, sleep.remaining - 1)
    applyVolume()
    if (sleep.remaining <= 0) stopForSleep()
  }, 1000)
}

function setSleepChapters(count: number) {
  if (chapterIndex.value < 0) return
  clearSleepTimers()
  const last = Math.min(chapters.value.length - 1, chapterIndex.value + Math.max(1, count) - 1)
  sleep.mode = 'chapters'
  sleep.chapters = count
  sleep.remaining = 0
  sleep.endsAt = chapterSpan(chapters.value, last, totalSeconds.value).end
}

function checkSleep() {
  if (sleep.mode !== 'chapters' || sleep.endsAt === null) return
  applyVolume()
  const left = sleepLeftWall.value
  if (left <= 0.05) {
    stopForSleep()
    return
  }
  // timeupdate fires about four times a second: a timer stops it on the chapter's last moment.
  if (left < 1.5 && !sleepStopTimer) sleepStopTimer = setTimeout(stopForSleep, left * 1000)
}

function stopForSleep() {
  clearSleepTimers()
  sleep.mode = 'off'
  sleep.remaining = 0
  sleep.endsAt = null
  pause()
  applyVolume()
}

function extendSleep() {
  if (sleep.mode !== 'minutes') return
  sleep.remaining += SLEEP_EXTEND_MINUTES * 60
  applyVolume()
}

function cancelSleep() {
  clearSleepTimers()
  sleep.mode = 'off'
  sleep.remaining = 0
  sleep.endsAt = null
  sleep.chapters = 0
  applyVolume()
}

// ---- Transport ----------------------------------------------------------------------------------

function play() {
  if (status.value !== 'ready' || !audio || errorCode.value === 'unsupported') return
  if (endOfBook.value?.next && position.value >= totalSeconds.value - 0.5) {
    void playNext()
    return
  }
  if (position.value >= totalSeconds.value - 0.5) seekTo(0)
  if (pausedAt !== null) {
    const back = rewindWithinChapter(smartResumeRewind((Date.now() - pausedAt) / 1000), position.value, chapters.value)
    if (back > 0) seekTo(position.value - back)
  }
  pausedAt = null
  errorCode.value = null
  if (!startedOnce && session.value && !peek.value) {
    startedOnce = true
    const upNext = useAudiobookUpNext()
    if (upNext.has(session.value.bookId)) void upNext.remove(session.value.bookId)
  }
  requestAudioFocus('audiobook')
  registerMediaHandlers()
  wantPlay.value = true
  audio.playbackRate = speed.value
  applyVolume()
  if (audio.readyState >= 1 && pendingSeek === null) void startElement(audio)
  else isBuffering.value = true
  lastActivityAt = Date.now()
  ctx?.reading.onActivity()
}

function pause() {
  wantPlay.value = false
  if (audio && !audio.paused) audio.pause()
  isPlaying.value = false
  isBuffering.value = false
  pausedAt = Date.now()
  ctx?.progress.flush()
  updatePlaybackState()
}

function toggle() {
  if (wantPlay.value || isPlaying.value) pause()
  else play()
}

/** The book's clock this very moment; `position` moves only a few times a second. */
function livePosition(): number {
  if (!audio || pendingSeek !== null || audio.readyState < 1) return position.value
  return (offsets.value[assetIndex.value] ?? 0) + audio.currentTime
}

function moveTo(target: number): { index: number; offset: number } {
  const { index, offset } = locate(assets.value, target)
  if (index !== assetIndex.value) {
    activate(index, offset)
  } else if (audio && audio.readyState >= 1 && pendingSeek === null) {
    audio.currentTime = offset
  } else {
    pendingSeek = offset
  }
  position.value = target
  if (target < totalSeconds.value - 0.5) endOfBook.value = null
  if (sleep.mode === 'chapters' && sleep.endsAt !== null && target >= sleep.endsAt) cancelSleep()
  checkChapterChange()
  updatePositionState()
  return { index, offset }
}

function clampToBook(seconds: number): number {
  return Math.max(0, Math.min(totalSeconds.value, seconds))
}

/** Moves to a point on the book's clock. A long jump the listener made can be undone. */
function seekTo(seconds: number, options: { undoable?: boolean } = {}) {
  if (!manifest.value || !audio) return
  const target = clampToBook(seconds)
  const from = position.value
  if (options.undoable && Math.abs(target - from) >= UNDOABLE_JUMP_SECONDS) lastJump.value = { from, to: target, at: Date.now() }
  const { index, offset } = moveTo(target)
  const asset = assets.value[index]
  if (asset) ctx?.progress.update(asset.assetId, offset)
  ctx?.reading.onActivity()
}

/** Speaks from exactly this point, without the few seconds a pause usually goes back. */
function playFrom(seconds: number) {
  pausedAt = null
  seekTo(seconds, { undoable: true })
  play()
}

/**
 * Takes a paused book to where its reader has read on to. The page they turned is what gets saved,
 * so this saves nothing and counts as no listening.
 */
function movePaused(seconds: number) {
  if (!manifest.value || !audio || wantPlay.value) return
  moveTo(clampToBook(seconds))
  pausedAt = null
  handoff.value = null
  pendingHandoffState = null
}

function skipBack() {
  seekTo(position.value - skipBackSeconds.value)
}

function skipForward() {
  seekTo(position.value + skipForwardSeconds.value)
}

/** Back to the start of the chapter, or to the one before when the chapter has only just begun. */
function previousChapter() {
  if (chapters.value.length === 0) {
    seekTo(Math.max(0, (offsets.value[assetIndex.value] ?? 0) - (position.value - (offsets.value[assetIndex.value] ?? 0) > 3 ? 0 : 1)))
    return
  }
  const index = chapterIndex.value
  const start = index >= 0 ? chapters.value[index]!.start : 0
  if (position.value - start > 3 || index <= 0) seekTo(start, { undoable: true })
  else seekTo(chapters.value[index - 1]!.start, { undoable: true })
}

function nextChapter() {
  if (chapters.value.length === 0) {
    const next = offsets.value[assetIndex.value + 1]
    if (next !== undefined) seekTo(next)
    return
  }
  const next = chapters.value[chapterIndex.value + 1]
  if (next) seekTo(next.start, { undoable: true })
}

function playChapter(index: number) {
  const target = chapters.value[index]
  if (!target) return
  seekTo(target.start, { undoable: true })
  if (!wantPlay.value) play()
}

function undoJump() {
  const jump = lastJump.value
  if (!jump) return
  lastJump.value = null
  seekTo(jump.from)
}

function setSpeed(value: number, scope: 'book' | 'all' = 'book') {
  const next = clampSpeed(value)
  speed.value = next
  if (audio) audio.playbackRate = next
  if (ctx) {
    if (scope === 'all') {
      defaults.update({ playbackSpeed: next })
      ctx.bookSettings.resetBookSettings()
    } else {
      ctx.bookSettings.updateBookSettings({ playbackSpeed: next })
    }
  }
  if (sleep.mode === 'chapters') checkSleep()
  updatePositionState()
}

function setVolume(value: number) {
  volume.value = Math.max(0, Math.min(1, value))
  if (volume.value > 0 && muted.value) muted.value = false
  write(VOLUME_KEY, String(volume.value))
  write(MUTED_KEY, muted.value ? '1' : null)
  applyVolume()
}

function toggleMute() {
  muted.value = !muted.value
  write(MUTED_KEY, muted.value ? '1' : null)
  applyVolume()
}

function setSkip(direction: 'back' | 'forward', seconds: number) {
  if (direction === 'back') defaults.update({ skipBackSeconds: seconds })
  else defaults.update({ skipForwardSeconds: seconds })
}

function retry() {
  if (!session.value || !manifest.value) return
  errorCode.value = null
  if (status.value === 'error') status.value = 'ready'
  recoveryAt = 0
  const { index, offset } = locate(assets.value, position.value)
  wantPlay.value = true
  activate(index, offset)
}

// ---- Bookmarks ----------------------------------------------------------------------------------

async function addBookmark(title: string): Promise<AudioBookmark | null> {
  const store = bookmarkStore.value
  if (!store) return null
  return store.add(position.value, title, chapter.value?.id)
}

function removeBookmark(id: string) {
  return bookmarkStore.value?.remove(id)
}

function updateBookmark(id: string, patch: { title?: string; note?: string | null }) {
  return bookmarkStore.value?.update(id, patch) ?? Promise.resolve(null)
}

// ---- Another device's position ------------------------------------------------------------------

async function checkHandoff(force = false) {
  if (!ctx || peek.value || status.value !== 'ready' || wantPlay.value || isPlaying.value) return
  const now = Date.now()
  if (!force && now - lastHandoffCheck < HANDOFF_CHECK_INTERVAL_MS) return
  lastHandoffCheck = now
  const sessionEpoch = epoch
  const state = await ctx.progress.peek()
  if (!state || sessionEpoch !== epoch || !ctx) return
  const known = ctx.progress.serverState.value
  if (known && state.revision <= known.revision) return
  if (Date.parse(state.capturedAt) <= ctx.progress.capturedSince()) return
  const target = absoluteOf(state.assetId, state.positionMs)
  if (target === null || state.manifestRevision !== manifest.value?.revision) return
  if (Math.abs(target - position.value) < HANDOFF_MIN_DIFFERENCE_SECONDS) {
    ctx.progress.adopt(state)
    return
  }
  pendingHandoffState = state
  handoff.value = { position: target, clientKind: state.clientKind ?? null, capturedAt: state.capturedAt, ahead: target > position.value }
}

let pendingHandoffState: AudiobookPlaybackState | null = null

function acceptHandoff() {
  const offer = handoff.value
  if (!offer) return
  handoff.value = null
  if (pendingHandoffState) ctx?.progress.adopt(pendingHandoffState)
  pendingHandoffState = null
  seekTo(offer.position, { undoable: true })
}

function dismissHandoff() {
  if (!handoff.value) return
  handoff.value = null
  if (pendingHandoffState && ctx) {
    ctx.progress.adopt(pendingHandoffState)
    const asset = assets.value[assetIndex.value]
    // Staying here makes this place the newest one, so the other device sees it next time.
    if (asset) ctx.progress.update(asset.assetId, offsetIn(assetIndex.value, position.value))
    ctx.progress.flush()
  }
  pendingHandoffState = null
}

// ---- End of the book and Up Next ----------------------------------------------------------------

function finishBook() {
  wantPlay.value = false
  isPlaying.value = false
  isBuffering.value = false
  position.value = totalSeconds.value
  const last = assets.value.length - 1
  const asset = assets.value[last]
  if (asset && ctx) {
    ctx.progress.update(asset.assetId, (asset.durationMs ?? 0) / 1000)
    ctx.progress.flush()
  }
  if (sleep.mode === 'chapters') cancelSleep()
  updatePlaybackState()
  void prepareNext()
}

async function prepareNext() {
  const current = session.value
  if (!current) return
  const sessionEpoch = epoch
  const upNext = useAudiobookUpNext()
  await upNext.load(true)
  if (sessionEpoch !== epoch) return
  const { coverUrl } = useCoverVersions()
  let next: PlayerNextBook | null = null
  const queued = upNext.items.value.find((item) => item.bookId !== current.bookId)
  if (queued) {
    next = {
      bookId: queued.bookId,
      fileId: null,
      title: queued.title,
      author: queued.author,
      fromQueue: true,
      thumbUrl: queued.hasCover ? coverUrl(queued.bookId, 'thumbnail', queued.coverVersion ?? undefined, 'audio') : null,
    }
  } else if (current.seriesId) {
    try {
      const res = await api(`/api/v1/series/${current.seriesId}/books/${current.bookId}/next?formatGroup=audio`)
      if (res.ok) {
        const data = (await res.json()) as SeriesNextBookResponse
        const book = data.next
        if (book) {
          next = {
            bookId: book.bookId,
            fileId: book.fileId,
            title: book.title ?? '',
            author: '',
            fromQueue: false,
            thumbUrl: coverUrl(book.bookId, 'thumbnail', undefined, 'audio'),
          }
        }
      }
    } catch {
      // Without an answer the book simply ends, as it did before Up Next.
    }
  }
  if (sessionEpoch !== epoch) return
  endOfBook.value = { next, countdown: next ? UP_NEXT_COUNTDOWN_SECONDS : null }
  if (next) startCountdown()
}

function startCountdown() {
  stopCountdown()
  countdownTimer = setInterval(() => {
    const state = endOfBook.value
    if (!state || state.countdown === null) {
      stopCountdown()
      return
    }
    if (state.countdown <= 1) {
      stopCountdown()
      void playNext()
      return
    }
    endOfBook.value = { ...state, countdown: state.countdown - 1 }
  }, 1000)
}

function stopCountdown() {
  if (countdownTimer) clearInterval(countdownTimer)
  countdownTimer = null
}

function cancelCountdown() {
  stopCountdown()
  if (endOfBook.value) endOfBook.value = { ...endOfBook.value, countdown: null }
}

async function playNext() {
  const next = endOfBook.value?.next
  stopCountdown()
  endOfBook.value = null
  if (!next) return
  if (next.fromQueue) void useAudiobookUpNext().remove(next.bookId)
  await open(next.bookId, next.fileId, { autoplay: true, restartIfFinished: true })
}

// ---- Opening and closing ------------------------------------------------------------------------

function ensureInitialized() {
  if (initialized) return
  initialized = true
  registerAudioFocusOwner('audiobook', () => {
    if (wantPlay.value || isPlaying.value) pause()
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') ctx?.progress.flush({ keepalive: true })
    else void checkHandoff()
  })
  window.addEventListener('pagehide', () => ctx?.progress.flush({ keepalive: true }))
  window.addEventListener('focus', () => void checkHandoff())
  window.addEventListener('online', () => {
    if (errorCode.value === 'playback') retry()
  })
  const { user } = useAuth()
  watch(
    () => user.value?.id ?? null,
    (id, previous) => {
      if (previous !== null && id !== previous) {
        void close({ forget: true })
        useAudiobookUpNext().reset()
      }
    },
  )
}

function rememberSession(current: PlayerSession) {
  const userId = useAuth().user.value?.id
  if (!userId) return
  write(LAST_SESSION_KEY, JSON.stringify({ userId, bookId: current.bookId, fileId: current.fileId }))
}

async function loadForecast(bookId: number, sessionEpoch: number) {
  forecast.value = null
  try {
    const res = await api(`/api/v1/books/${bookId}/sessions?page=1&pageSize=100&sortBy=startedAt&sortDir=desc`)
    if (!res.ok || sessionEpoch !== epoch) return
    const data = (await res.json()) as BookReadingSessionListResponse
    forecastSessions = data.items
    refreshForecast()
  } catch {
    forecastSessions = []
  }
}

let forecastSessions: BookReadingSessionListResponse['items'] = []

function refreshForecast() {
  forecast.value = finishForecast(forecastSessions, bookLeftWall.value)
}

export interface OpenOptions {
  /** A point on the book's clock, in milliseconds, such as a chapter picked on the book page. */
  atMs?: number | null
  autoplay?: boolean
  /** A finished book starts again from the beginning instead of at its end. */
  restartIfFinished?: boolean
  /** Listen without saving anything. Ignored for the book already playing with tracking on. */
  peek?: boolean
}

async function open(bookId: number, fileId: number | null, options: OpenOptions = {}): Promise<void> {
  ensureInitialized()
  if (session.value?.bookId === bookId && status.value !== 'idle' && status.value !== 'error') {
    if (!options.peek && peek.value && status.value === 'ready') startTracking()
    if (typeof options.atMs === 'number') seekTo(options.atMs / 1000, { undoable: true })
    if (options.autoplay) play()
    return
  }
  await close({ forget: false })
  const sessionEpoch = ++epoch
  status.value = 'loading'
  errorCode.value = null
  peek.value = options.peek === true
  try {
    defaultsLoaded ??= defaults.load()
    const [detailRes, manifestRes] = await Promise.all([api(`/api/v1/books/${bookId}`), api(`/api/v1/audiobooks/${bookId}/manifest`), defaultsLoaded])
    if (sessionEpoch !== epoch) return
    if (!detailRes.ok || !manifestRes.ok) throw new Error(`HTTP ${detailRes.ok ? manifestRes.status : detailRes.status}`)
    const detail = (await detailRes.json()) as BookDetail
    const nextManifest = (await manifestRes.json()) as AudiobookManifest
    if (sessionEpoch !== epoch) return
    const { coverUrl } = useCoverVersions()
    const firstFileId = nextManifest.assets[0]?.fileId ?? fileId ?? 0
    session.value = {
      bookId,
      fileId: fileId ?? firstFileId,
      format: nextManifest.assets[0]?.format ?? 'm4b',
      title: nextManifest.book.title || detail.title || detail.folderPath.split('/').pop() || '',
      authors: detail.authors.map((author) => author.name),
      narrators: nextManifest.book.narrators,
      seriesId: detail.seriesId ?? null,
      seriesName: detail.seriesName ?? null,
      coverUrl: detail.coverSource ? coverUrl(bookId, 'display', detail.coverVersion, 'audio') : null,
      thumbUrl: detail.coverSource ? coverUrl(bookId, 'thumbnail', detail.coverVersion, 'audio') : null,
    }
    manifest.value = nextManifest
    if (nextManifest.assets.length === 0) {
      fail('noAudio')
      status.value = 'error'
      return
    }

    const tracking = computed(() => !peek.value)
    const progressSync = useAudioProgress(bookId, {
      trackingEnabled: tracking,
      manifestRevision: computed(() => manifest.value?.revision ?? ''),
      assets,
      onManifestStale: () => void reloadStaleManifest(sessionEpoch),
      onSaved: (at) => (lastSave.value = { bookId, at }),
    })
    const bookSettings = useReaderSettings(firstFileId, 'm4b')
    const reading = useReadingSession(firstFileId, () => ({ percentage: progress.value * 100 }), { sessionType: 'listen', trackingEnabled: tracking })
    ctx = { progress: progressSync, reading, bookSettings, epoch: sessionEpoch }
    bookmarkStore.value = useAudioBookmarks(bookId)
    await Promise.all([progressSync.load(), bookSettings.load()])
    if (sessionEpoch !== epoch) return

    speed.value = clampSpeed((bookSettings.effective.value as AudioReaderSettings).playbackSpeed ?? 1)
    const start = startingPoint(progressSync.serverState.value, options, fileId)
    const element = ensureAudio()
    element.playbackRate = speed.value
    applyVolume()
    const { index, offset } = locate(assets.value, start)
    lastChapterIndex = -2
    activate(index, offset)
    status.value = 'ready'
    if (!canPlayFormat(assets.value[index]?.format)) errorCode.value = 'unsupported'
    if (!peek.value) rememberSession(session.value)
    void bookmarkStore.value.load()
    void useAudiobookUpNext().load()
    void loadForecast(bookId, sessionEpoch)
    registerMediaHandlers()
    if (options.autoplay) play()
  } catch {
    if (sessionEpoch !== epoch) return
    status.value = 'error'
    errorCode.value = 'load'
  }
}

function startingPoint(state: AudiobookPlaybackState | null, options: OpenOptions, fileId: number | null): number {
  if (typeof options.atMs === 'number' && options.atMs >= 0) return Math.min(totalSeconds.value, options.atMs / 1000)
  if (state) {
    if (state.completed && options.restartIfFinished) return 0
    const absolute = absoluteOf(state.assetId, state.positionMs)
    if (absolute !== null) return state.completed ? 0 : absolute
  }
  if (fileId !== null) {
    const index = assets.value.findIndex((asset) => asset.fileId === fileId)
    if (index > 0) return offsets.value[index] ?? 0
  }
  return 0
}

async function reloadStaleManifest(sessionEpoch: number) {
  if (!session.value) return
  try {
    const res = await api(`/api/v1/audiobooks/${session.value.bookId}/manifest`)
    if (!res.ok || sessionEpoch !== epoch) return
    const next = (await res.json()) as AudiobookManifest
    const current = assets.value
    // The elements play the old track list, so only a manifest with the same tracks replaces it in place.
    const sameTracks = next.assets.length === current.length && next.assets.every((asset, index) => asset.assetId === current[index]?.assetId)
    if (!sameTracks) return
    manifest.value = next
    ctx?.progress.flush()
  } catch {
    // Progress stays on hold until the manifest can be reloaded.
  }
}

/** Leaves peek: from here on the position is saved and the listening counts as a session. */
function startTracking() {
  if (!peek.value || !ctx) return
  peek.value = false
  const asset = assets.value[assetIndex.value]
  if (asset) {
    ctx.progress.update(asset.assetId, offsetIn(assetIndex.value, position.value))
    ctx.progress.flush()
  }
  if (isPlaying.value) ctx.reading.onActivity()
  if (session.value) rememberSession(session.value)
}

/** Reopens the book the listener had in the player before a reload, paused, so the bar comes back. */
async function restore(): Promise<void> {
  if (session.value || status.value === 'loading') return
  const userId = useAuth().user.value?.id
  if (!userId) return
  let saved: { userId?: number; bookId?: number; fileId?: number } | null = null
  try {
    saved = JSON.parse(localStorage.getItem(LAST_SESSION_KEY) ?? 'null')
  } catch {
    saved = null
  }
  if (!saved || saved.userId !== userId || typeof saved.bookId !== 'number') return
  await open(saved.bookId, typeof saved.fileId === 'number' ? saved.fileId : null)
  if (status.value === 'error') write(LAST_SESSION_KEY, null)
}

/** Stops the book and lets go of it. `forget` also drops it from the bar that comes back after a reload. */
async function close(options: { forget?: boolean } = {}): Promise<void> {
  epoch++
  if (audio && !audio.paused) audio.pause()
  wantPlay.value = false
  isPlaying.value = false
  isBuffering.value = false
  stopCountdown()
  clearSleepTimers()
  if (ctx) {
    ctx.progress.dispose()
    ctx.reading.dispose()
  }
  ctx = null
  for (const element of [audio, standby]) {
    if (!element) continue
    element.removeAttribute('src')
    element.load()
  }
  standbyIndex = -1
  pendingSeek = null
  pausedAt = null
  startedOnce = false
  sleep.mode = 'off'
  sleep.remaining = 0
  sleep.endsAt = null
  handoff.value = null
  pendingHandoffState = null
  endOfBook.value = null
  lastJump.value = null
  forecast.value = null
  forecastSessions = []
  peek.value = false
  bookmarkStore.value = null
  manifest.value = null
  session.value = null
  errorCode.value = null
  status.value = 'idle'
  position.value = 0
  assetIndex.value = 0
  lastChapterIndex = -2
  clearMediaHandlers()
  if (options.forget) write(LAST_SESSION_KEY, null)
}

watch(bookLeftWall, () => {
  if (forecastSessions.length) refreshForecast()
})

// A hot reload in development builds a new player: the old one must stop rather than play on unseen.
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    audio?.pause()
    standby?.pause()
    ctx?.progress.flush()
  })
}

// ---- Public API ---------------------------------------------------------------------------------

/** The app-wide audiobook player: one engine, read by the full player, the dock and the menus. */
export function useAudiobookPlayer() {
  return {
    status,
    errorCode,
    session,
    manifest,
    isActive,
    isPlaying,
    isBuffering,
    wantPlay,
    position,
    livePosition,
    lastSave,
    totalSeconds,
    progress,
    assets,
    chapters,
    chapterIndex,
    chapter,
    chapterStart: computed(() => span.value.start),
    chapterLength,
    chapterElapsed,
    chapterLeftWall,
    bookLeftWall,
    forecast,
    peek,
    speed,
    volume,
    muted,
    volumeAdjustable,
    skipBackSeconds,
    skipForwardSeconds,
    sleep,
    sleepLeftWall,
    handoff,
    endOfBook,
    lastJump,
    bookmarks,
    remote,
    open,
    restore,
    close,
    play,
    pause,
    toggle,
    seekTo,
    playFrom,
    movePaused,
    skipBack,
    skipForward,
    previousChapter,
    nextChapter,
    playChapter,
    undoJump,
    setSpeed,
    setVolume,
    toggleMute,
    setSkip,
    setSleepMinutes,
    setSleepChapters,
    extendSleep,
    cancelSleep,
    retry,
    addBookmark,
    removeBookmark,
    updateBookmark,
    checkHandoff,
    acceptHandoff,
    dismissHandoff,
    cancelCountdown,
    playNext,
    promptRemote,
    startTracking,
  }
}

export type AudiobookPlayer = ReturnType<typeof useAudiobookPlayer>
