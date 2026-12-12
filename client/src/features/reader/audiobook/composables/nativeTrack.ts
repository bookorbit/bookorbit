export type TrackState = 'unloaded' | 'loading' | 'loaded'

export interface NativeTrackOptions {
  src: string
  rate: number
  volume: number
  onload?: () => void
  onloaderror?: (id: number, code: number) => void
  onplay?: () => void
  onpause?: () => void
  onstop?: () => void
  onend?: () => void
}

const TRACK_ID = 1

export class NativeTrack {
  private readonly el: HTMLAudioElement
  private readonly opts: NativeTrackOptions
  private readonly listeners = new AbortController()
  private loadHandlers: Array<() => void> = []
  private current: TrackState = 'unloaded'
  private playbackRate: number
  private playbackVolume: number

  constructor(opts: NativeTrackOptions) {
    this.opts = opts
    this.playbackRate = opts.rate
    this.playbackVolume = opts.volume
    this.el = new Audio()
    this.el.preload = 'none'
    this.applySettings()

    const signal = this.listeners.signal
    this.el.addEventListener('loadedmetadata', () => this.handleLoaded(), { signal })
    this.el.addEventListener('error', () => this.opts.onloaderror?.(TRACK_ID, this.el.error?.code ?? 0), { signal })
    this.el.addEventListener('ended', () => this.opts.onend?.(), { signal })
    this.el.addEventListener(
      'pause',
      () => {
        // The element also pauses when it reaches the end; report that only as `end`, so the queue keeps its playing state.
        if (!this.el.ended) this.opts.onpause?.()
      },
      { signal },
    )
  }

  state(): TrackState {
    return this.current
  }

  load(): this {
    if (this.current !== 'unloaded') return this
    this.current = 'loading'
    this.el.preload = 'auto'
    this.el.src = this.opts.src
    this.el.load()
    this.applySettings()
    return this
  }

  once(_event: 'load', fn: () => void): this {
    this.loadHandlers.push(fn)
    return this
  }

  play(): void {
    if (this.current === 'unloaded') this.load()
    const signal = this.listeners.signal
    void this.el
      .play()
      .then(() => {
        if (!signal.aborted) this.opts.onplay?.()
      })
      .catch(() => {})
  }

  pause(): this {
    this.el.pause()
    return this
  }

  stop(): this {
    this.el.pause()
    this.el.currentTime = 0
    this.opts.onstop?.()
    return this
  }

  seek(): number
  seek(seconds: number): this
  seek(seconds?: number): number | this {
    if (seconds === undefined) return this.el.currentTime
    this.el.currentTime = seconds
    return this
  }

  duration(): number {
    return Number.isNaN(this.el.duration) ? 0 : this.el.duration
  }

  rate(rate: number): this {
    this.playbackRate = rate
    this.applySettings()
    return this
  }

  volume(volume: number): this {
    this.playbackVolume = volume
    this.applySettings()
    return this
  }

  unload(): void {
    this.listeners.abort()
    this.loadHandlers = []
    this.el.pause()
    this.el.removeAttribute('src')
    this.el.load()
    this.current = 'unloaded'
  }

  private applySettings() {
    this.el.defaultPlaybackRate = this.playbackRate
    this.el.playbackRate = this.playbackRate
    this.el.volume = this.playbackVolume
  }

  private handleLoaded() {
    this.current = 'loaded'
    this.opts.onload?.()
    const handlers = this.loadHandlers
    this.loadHandlers = []
    for (const fn of handlers) fn()
  }
}
