import { flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NativeTrack, type NativeTrackOptions } from './nativeTrack'

const created: HTMLAudioElement[] = []
const OriginalAudio = globalThis.Audio

function makeTrack(overrides: Partial<NativeTrackOptions> = {}) {
  const opts = {
    src: '/api/v1/audiobooks/7/assets/aud_example/content',
    rate: 1,
    volume: 1,
    onload: vi.fn<() => void>(),
    onloaderror: vi.fn<(id: number, code: number) => void>(),
    onplay: vi.fn<() => void>(),
    onpause: vi.fn<() => void>(),
    onstop: vi.fn<() => void>(),
    onend: vi.fn<() => void>(),
    ...overrides,
  }
  const track = new NativeTrack(opts)
  return { track, opts, el: created.at(-1)! }
}

function setDuration(el: HTMLAudioElement, value: number) {
  Object.defineProperty(el, 'duration', { configurable: true, value })
}

describe('NativeTrack', () => {
  let play: ReturnType<typeof vi.fn<() => Promise<void>>>

  beforeEach(() => {
    created.length = 0
    globalThis.Audio = class extends OriginalAudio {
      constructor() {
        super()
        created.push(this)
      }
    } as typeof Audio
    play = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play)
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  })

  afterEach(() => {
    globalThis.Audio = OriginalAudio
    vi.restoreAllMocks()
  })

  it('does not request the file before load', () => {
    const { track, el } = makeTrack()
    expect(track.state()).toBe('unloaded')
    expect(el.getAttribute('src')).toBeNull()
    expect(el.preload).toBe('none')
  })

  it('marks the track loaded on loadedmetadata and runs load handlers once', () => {
    const { track, opts, el } = makeTrack()
    const first = vi.fn<() => void>()
    const second = vi.fn<() => void>()
    track.once('load', first).once('load', second)
    track.load()
    expect(track.state()).toBe('loading')
    expect(el.src).toContain('/api/v1/audiobooks/7/assets/aud_example/content')

    el.dispatchEvent(new Event('loadedmetadata'))
    el.dispatchEvent(new Event('loadedmetadata'))

    expect(track.state()).toBe('loaded')
    expect(opts.onload).toHaveBeenCalledTimes(2)
    expect(first).toHaveBeenCalledOnce()
    expect(second).toHaveBeenCalledOnce()
  })

  it('keeps speed and volume across load', () => {
    const { track, el } = makeTrack({ rate: 1.5, volume: 0.4 })
    track.rate(1.75).volume(0.3)
    track.load()
    expect(el.playbackRate).toBe(1.75)
    expect(el.defaultPlaybackRate).toBe(1.75)
    expect(el.volume).toBe(0.3)
  })

  it('reports play only after the browser starts playback', async () => {
    const { track, opts } = makeTrack()
    track.play()
    expect(track.state()).toBe('loading')
    expect(opts.onplay).not.toHaveBeenCalled()
    await flushPromises()
    expect(opts.onplay).toHaveBeenCalledOnce()
  })

  it('does not report play when the browser rejects it', async () => {
    play.mockRejectedValue(new DOMException('blocked', 'NotAllowedError'))
    const { track, opts } = makeTrack()
    track.play()
    await flushPromises()
    expect(opts.onplay).not.toHaveBeenCalled()
  })

  it('passes the media error code to onloaderror', () => {
    const { track, opts, el } = makeTrack()
    track.load()
    Object.defineProperty(el, 'error', { configurable: true, value: { code: 4, message: 'unsupported' } })
    el.dispatchEvent(new Event('error'))
    expect(opts.onloaderror).toHaveBeenCalledWith(1, 4)
  })

  it('reports the end of the file without a separate pause', () => {
    const { opts, el } = makeTrack()
    Object.defineProperty(el, 'ended', { configurable: true, value: true })
    el.dispatchEvent(new Event('pause'))
    el.dispatchEvent(new Event('ended'))
    expect(opts.onpause).not.toHaveBeenCalled()
    expect(opts.onend).toHaveBeenCalledOnce()
  })

  it('reports a pause from outside the queue', () => {
    const { opts, el } = makeTrack()
    el.dispatchEvent(new Event('pause'))
    expect(opts.onpause).toHaveBeenCalledOnce()
  })

  it('returns 0 for an unknown duration and keeps a finite one', () => {
    const { track, el } = makeTrack()
    setDuration(el, Number.NaN)
    expect(track.duration()).toBe(0)
    setDuration(el, 159_640.336)
    expect(track.duration()).toBe(159_640.336)
  })

  it('stops at the start and reports stop', () => {
    const { track, opts, el } = makeTrack()
    track.seek(42)
    expect(track.seek()).toBe(42)
    track.stop()
    expect(el.currentTime).toBe(0)
    expect(opts.onstop).toHaveBeenCalledOnce()
  })

  it('releases the file on unload and ignores later events', async () => {
    const { track, opts, el } = makeTrack()
    track.once('load', vi.fn<() => void>())
    track.load()
    track.play()
    const loadCalls = vi.mocked(HTMLMediaElement.prototype.load).mock.calls.length

    track.unload()
    await flushPromises()
    el.dispatchEvent(new Event('loadedmetadata'))
    el.dispatchEvent(new Event('error'))
    el.dispatchEvent(new Event('ended'))

    expect(track.state()).toBe('unloaded')
    expect(el.getAttribute('src')).toBeNull()
    expect(vi.mocked(HTMLMediaElement.prototype.load).mock.calls.length).toBe(loadCalls + 1)
    expect(opts.onload).not.toHaveBeenCalled()
    expect(opts.onloaderror).not.toHaveBeenCalled()
    expect(opts.onend).not.toHaveBeenCalled()
    expect(opts.onplay).not.toHaveBeenCalled()
  })
})
