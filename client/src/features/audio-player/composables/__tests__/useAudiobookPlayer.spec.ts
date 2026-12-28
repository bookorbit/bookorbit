import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

const apiMock = vi.hoisted(() => vi.fn<(url: string, init?: RequestInit) => Promise<unknown>>())
vi.mock('@/lib/api', () => ({ api: apiMock, refreshAccessToken: vi.fn<() => Promise<void>>(() => Promise.resolve()) }))
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: ref({ id: 1 }) }) }))
vi.mock('@/features/book/composables/useCoverVersions', () => ({
  useCoverVersions: () => ({ coverUrl: (bookId: number, type: string) => `/covers/${bookId}/${type}` }),
}))
vi.mock('@/features/book/lib/cover-fill-artwork', () => ({ createCoverFillArtworkUrl: () => Promise.resolve(null) }))
vi.mock('@/features/reader/shared/composables/useReadingSession', () => ({
  useReadingSession: () => ({
    onActivity: vi.fn<() => void>(),
    endSession: vi.fn<() => void>(),
    dispose: vi.fn<() => void>(),
    elapsedMinutes: ref(0),
  }),
}))
const bookSpeed = vi.hoisted(() => ({ value: 1.25 }))
vi.mock('@/features/reader/shared/composables/useReaderSettings', () => ({
  useReaderSettings: () => ({
    effective: ref({ playbackSpeed: bookSpeed.value, volume: 1, skipBackSeconds: 10, skipForwardSeconds: 30 }),
    load: () => Promise.resolve(),
    updateBookSettings: vi.fn<(patch: object) => void>(),
    resetBookSettings: vi.fn<() => void>(),
  }),
  useReaderDefaultSettings: () => ({
    effective: ref({ playbackSpeed: 1, volume: 1, skipBackSeconds: 10, skipForwardSeconds: 30 }),
    load: () => Promise.resolve(),
    update: vi.fn<(patch: object) => void>(),
    reset: vi.fn<() => void>(),
  }),
}))

class FakeAudio extends EventTarget {
  static instances: FakeAudio[] = []
  src = ''
  preload = ''
  crossOrigin: string | null = null
  currentTime = 0
  duration = Number.NaN
  playbackRate = 1
  volume = 1
  muted = false
  paused = true
  readyState = 0

  constructor() {
    super()
    FakeAudio.instances.push(this)
  }
  canPlayType() {
    return 'maybe'
  }
  load() {
    this.readyState = 0
    queueMicrotask(() => {
      if (!this.src) return
      this.readyState = 1
      this.dispatchEvent(new Event('loadedmetadata'))
    })
  }
  play() {
    this.paused = false
    this.dispatchEvent(new Event('play'))
    this.dispatchEvent(new Event('playing'))
    return Promise.resolve()
  }
  pause() {
    this.paused = true
    this.dispatchEvent(new Event('pause'))
  }
  removeAttribute(name: string) {
    if (name === 'src') this.src = ''
  }
}

const ASSET_A = 'aud_a'
const ASSET_B = 'aud_b'
const REVISION = 'r'.repeat(64)

function manifest(bookId = 1) {
  return {
    schema: 'audiobook-manifest',
    schemaVersion: 1,
    revision: REVISION,
    book: { id: bookId, title: `Book ${bookId}`, authors: ['Sam Whitfield'], narrators: ['Ada Narrator'], hasCover: true },
    assets: [
      { assetId: ASSET_A, fileId: 11, sequence: 1, format: 'mp3', durationMs: 60_000, sizeBytes: 1, etag: 'a' },
      { assetId: ASSET_B, fileId: 12, sequence: 2, format: 'mp3', durationMs: 120_000, sizeBytes: 1, etag: 'b' },
    ],
    chapters: [
      { id: 'c1', title: 'One', assetId: ASSET_A, sequence: 1, startMs: 0, endMs: 60_000, assetOffsetMs: 0 },
      { id: 'c2', title: 'Two', assetId: ASSET_B, sequence: 2, startMs: 60_000, endMs: 180_000, assetOffsetMs: 0 },
    ],
    totalDurationMs: 180_000,
  }
}

interface Routes {
  playbackState?: unknown
  upNext?: unknown
  seriesId?: number | null
  seriesNext?: unknown
}

const SAVED_AT = 'Tue, 01 Sep 2026 10:00:00 GMT'

function respond(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return Promise.resolve({ ok: status >= 200 && status < 300, status, headers: new Headers(headers), json: () => Promise.resolve(body) })
}

const positionPuts = () => apiMock.mock.calls.filter(([url, init]) => url.endsWith('/playback-state') && init?.method === 'PUT')

function route(routes: Routes) {
  apiMock.mockImplementation((url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    const bookMatch = /^\/api\/v1\/books\/(\d+)$/.exec(url)
    if (bookMatch) {
      const id = Number(bookMatch[1])
      return respond({
        id,
        title: `Book ${id}`,
        folderPath: '/library/book',
        authors: [{ id: 1, name: 'Sam Whitfield', sortName: null }],
        seriesId: routes.seriesId ?? null,
        seriesName: routes.seriesId ? 'Saga' : null,
        coverSource: 'extracted',
        coverVersion: '1',
      })
    }
    const manifestMatch = /^\/api\/v1\/audiobooks\/(\d+)\/manifest$/.exec(url)
    if (manifestMatch) return respond(manifest(Number(manifestMatch[1])))
    if (url.endsWith('/playback-state') && method === 'GET') return respond(routes.playbackState ?? null)
    if (url.endsWith('/playback-state') && method === 'PUT')
      return respond({ revision: 2, manifestRevision: REVISION, assetId: ASSET_A, positionMs: 0 }, 200, { Date: SAVED_AT })
    if (url.endsWith('/bookmarks')) return respond([])
    if (url.startsWith('/api/v1/audiobooks/up-next')) return respond(routes.upNext ?? { items: [] })
    if (url.includes('/next?formatGroup=audio')) return respond(routes.seriesNext ?? { next: null })
    if (url.includes('/sessions')) return respond({ items: [], total: 0, page: 1, pageSize: 100, stats: {} })
    return respond(null, 404)
  })
}

async function settle() {
  for (let i = 0; i < 8; i++) await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

async function loadPlayer() {
  const module = await import('../useAudiobookPlayer')
  return module.useAudiobookPlayer()
}

function current(): FakeAudio {
  const playing = FakeAudio.instances.find((audio) => audio.src !== '')
  if (!playing) throw new Error('no audio element with a source')
  return playing
}

beforeEach(() => {
  vi.resetModules()
  apiMock.mockReset()
  FakeAudio.instances = []
  bookSpeed.value = 1.25
  vi.stubGlobal('Audio', FakeAudio)
  vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('maybe')
  localStorage.clear()
})

afterEach(async () => {
  const player = await loadPlayer()
  await player.close({ forget: true })
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('useAudiobookPlayer', () => {
  it('opens a book where it was left, at the book speed', async () => {
    route({
      playbackState: {
        assetId: ASSET_B,
        positionMs: 30_000,
        percentage: 50,
        completed: false,
        capturedAt: new Date().toISOString(),
        revision: 4,
        manifestRevision: REVISION,
      },
    })
    const player = await loadPlayer()
    await player.open(1, 11)
    await settle()

    expect(player.status.value).toBe('ready')
    expect(player.position.value).toBe(90)
    expect(player.chapter.value?.title).toBe('Two')
    expect(player.speed.value).toBe(1.25)
    expect(current().src).toBe(`/api/v1/audiobooks/1/assets/${ASSET_B}/content`)
    expect(current().currentTime).toBe(30)
    expect(current().playbackRate).toBe(1.25)
  })

  it('opens at a requested point instead of the saved one', async () => {
    route({
      playbackState: {
        assetId: ASSET_B,
        positionMs: 30_000,
        percentage: 50,
        completed: false,
        capturedAt: new Date().toISOString(),
        revision: 4,
        manifestRevision: REVISION,
      },
    })
    const player = await loadPlayer()
    await player.open(1, 11, { atMs: 20_000 })
    await settle()
    expect(player.position.value).toBe(20)
  })

  it('steps back after a long pause, but never past the start of the chapter', async () => {
    route({
      playbackState: {
        assetId: ASSET_B,
        positionMs: 3_000,
        percentage: 1,
        completed: false,
        capturedAt: new Date().toISOString(),
        revision: 4,
        manifestRevision: REVISION,
      },
    })
    const player = await loadPlayer()
    await player.open(1, 11)
    await settle()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-16T10:00:00Z'))

    player.play()
    player.pause()
    vi.setSystemTime(new Date('2026-12-16T10:30:00Z'))
    player.play()

    // Half an hour asks for 5 s back, but the chapter began 3 s earlier.
    expect(player.position.value).toBe(60)
  })

  it('counts the sleep timer down only while audio plays', async () => {
    route({})
    const player = await loadPlayer()
    await player.open(1, 11)
    await settle()
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })

    player.setSleepMinutes(1)
    vi.advanceTimersByTime(30_000)
    expect(player.sleep.remaining).toBe(60)

    player.play()
    vi.advanceTimersByTime(30_000)
    expect(player.sleep.remaining).toBe(30)

    vi.advanceTimersByTime(30_000)
    expect(player.sleep.mode).toBe('off')
    expect(player.isPlaying.value).toBe(false)
  })

  it('offers a long jump for undoing', async () => {
    route({})
    const player = await loadPlayer()
    await player.open(1, 11)
    await settle()

    player.seekTo(150, { undoable: true })
    expect(player.lastJump.value).toMatchObject({ from: 0, to: 150 })
    player.undoJump()
    expect(player.position.value).toBe(0)
    expect(player.lastJump.value).toBeNull()

    player.seekTo(20, { undoable: true })
    expect(player.lastJump.value).toBeNull()
  })

  it('plays Up Next before the next book in the series', async () => {
    route({
      seriesId: 9,
      upNext: {
        items: [
          {
            bookId: 2,
            title: 'Queued',
            author: 'Sam Whitfield',
            hasCover: false,
            coverVersion: null,
            durationMs: 1000,
            addedAt: '2026-12-16T00:00:00Z',
          },
        ],
      },
      seriesNext: { next: { bookId: 3, fileId: 31, format: 'mp3', title: 'Series next', seriesIndex: null } },
    })
    const player = await loadPlayer()
    await player.open(1, 11, { atMs: 179_000 })
    await settle()

    current().dispatchEvent(new Event('ended'))
    await settle()

    expect(player.endOfBook.value?.next).toMatchObject({ bookId: 2, fromQueue: true })
    expect(player.endOfBook.value?.countdown).toBe(5)
  })

  it('continues the series when Up Next is empty', async () => {
    route({ seriesId: 9, seriesNext: { next: { bookId: 3, fileId: 31, format: 'mp3', title: 'Series next', seriesIndex: null } } })
    const player = await loadPlayer()
    await player.open(1, 11, { atMs: 179_000 })
    await settle()

    current().dispatchEvent(new Event('ended'))
    await settle()

    expect(player.endOfBook.value?.next).toMatchObject({ bookId: 3, fileId: 31, fromQueue: false })
  })

  it('offers a newer place from another device while paused, and moves only when asked', async () => {
    const capturedAt = new Date(Date.now() - 60_000).toISOString()
    route({
      playbackState: { assetId: ASSET_A, positionMs: 10_000, percentage: 5, completed: false, capturedAt, revision: 4, manifestRevision: REVISION },
    })
    const player = await loadPlayer()
    await player.open(1, 11)
    await settle()
    expect(player.position.value).toBe(10)

    route({
      playbackState: {
        assetId: ASSET_B,
        positionMs: 60_000,
        percentage: 66,
        completed: false,
        capturedAt: new Date().toISOString(),
        revision: 7,
        manifestRevision: REVISION,
        clientKind: 'app',
      },
    })
    await player.checkHandoff(true)

    expect(player.handoff.value).toMatchObject({ position: 120, clientKind: 'app', ahead: true })
    expect(player.position.value).toBe(10)

    player.acceptHandoff()
    expect(player.position.value).toBe(120)
    expect(player.handoff.value).toBeNull()
  })

  it('never offers another place while playing', async () => {
    route({})
    const player = await loadPlayer()
    await player.open(1, 11)
    await settle()
    player.play()

    route({
      playbackState: {
        assetId: ASSET_B,
        positionMs: 60_000,
        percentage: 66,
        completed: false,
        capturedAt: new Date().toISOString(),
        revision: 9,
        manifestRevision: REVISION,
      },
    })
    await player.checkHandoff(true)

    expect(player.handoff.value).toBeNull()
  })

  it('tells its exact place between two position updates, over file borders too', async () => {
    route({})
    const player = await loadPlayer()
    await player.open(1, 11)
    await settle()
    player.play()
    player.seekTo(90)
    await settle()
    current().currentTime = 31.25

    expect(player.livePosition()).toBe(91.25)
  })

  it('speaks from an exact point, however long it was paused', async () => {
    route({})
    const player = await loadPlayer()
    await player.open(1, 11)
    await settle()
    player.play()
    player.seekTo(50)
    player.pause()
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_000)

    player.playFrom(30)

    expect(player.wantPlay.value).toBe(true)
    expect(current().paused).toBe(false)
    expect(player.livePosition()).toBe(30)
  })

  it('goes along with a reader while paused, without saving, and drops the offer of another place', async () => {
    route({})
    const player = await loadPlayer()
    await player.open(1, 11)
    await settle()
    route({
      playbackState: {
        assetId: ASSET_B,
        positionMs: 60_000,
        percentage: 66,
        completed: false,
        capturedAt: new Date(Date.now() + 1_000).toISOString(),
        revision: 7,
        manifestRevision: REVISION,
      },
    })
    await player.checkHandoff(true)
    expect(player.handoff.value).not.toBeNull()

    player.movePaused(40)
    await settle()
    expect(player.livePosition()).toBe(40)
    expect(player.handoff.value).toBeNull()
    expect(player.wantPlay.value).toBe(false)
    expect(positionPuts()).toEqual([])

    player.play()
    player.movePaused(5)
    expect(player.livePosition()).toBe(40)
  })

  it('tells when the server took its place', async () => {
    route({})
    const player = await loadPlayer()
    await player.open(1, 11)
    await settle()
    expect(player.lastSave.value).toBeNull()

    player.play()
    player.seekTo(20)
    player.pause()
    await settle()

    expect(positionPuts().length).toBeGreaterThan(0)
    expect(player.lastSave.value).toEqual({ bookId: 1, at: Date.parse(SAVED_AT) })
  })

  it('saves nothing in peek until listening starts for real', async () => {
    route({})
    const player = await loadPlayer()
    await player.open(1, 11, { peek: true })
    await settle()

    player.seekTo(30)
    player.pause()
    await settle()
    expect(apiMock.mock.calls.some(([url, init]) => url.endsWith('/playback-state') && init?.method === 'PUT')).toBe(false)

    player.startTracking()
    await settle()
    expect(player.peek.value).toBe(false)
    expect(apiMock.mock.calls.some(([url, init]) => url.endsWith('/playback-state') && init?.method === 'PUT')).toBe(true)
  })
})
