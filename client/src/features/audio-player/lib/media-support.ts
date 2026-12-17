const MIME_BY_FORMAT: Record<string, string> = {
  m4b: 'audio/mp4',
  m4a: 'audio/mp4',
  mp4: 'audio/mp4',
  aac: 'audio/aac',
  mp3: 'audio/mpeg',
  opus: 'audio/ogg; codecs=opus',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  flac: 'audio/flac',
  wav: 'audio/wav',
  webm: 'audio/webm',
}

/**
 * Whether this browser says it can play a format. `canPlayType` answers "", "maybe" or "probably";
 * only an empty answer is a no. An unknown format is given the benefit of the doubt.
 */
export function canPlayFormat(format: string | null | undefined, probe: Pick<HTMLMediaElement, 'canPlayType'> | null = createProbe()): boolean {
  if (!format || !probe) return true
  const mime = MIME_BY_FORMAT[format.toLowerCase()]
  if (!mime) return true
  return probe.canPlayType(mime) !== ''
}

function createProbe(): HTMLAudioElement | null {
  if (typeof document === 'undefined') return null
  return document.createElement('audio')
}

let volumeAdjustable: boolean | null = null

/** iPhone and iPad Safari ignore page volume (the hardware buttons own it), so the slider is hidden there. */
export function canAdjustVolume(): boolean {
  if (volumeAdjustable !== null) return volumeAdjustable
  const probe = createProbe()
  if (!probe) return (volumeAdjustable = true)
  try {
    probe.volume = 0.5
    volumeAdjustable = Math.abs(probe.volume - 0.5) < 0.01
  } catch {
    volumeAdjustable = false
  }
  return volumeAdjustable
}

/** Chrome's Remote Playback (Cast) and Safari's AirPlay picker, whichever the element offers. */
export type RemoteKind = 'cast' | 'airplay'

interface WebKitPlaybackTargetElement extends HTMLMediaElement {
  webkitShowPlaybackTargetPicker?: () => void
}

export function remoteKindOf(element: HTMLMediaElement): RemoteKind | null {
  if (typeof (element as WebKitPlaybackTargetElement).webkitShowPlaybackTargetPicker === 'function') return 'airplay'
  if ('remote' in element && element.remote) return 'cast'
  return null
}
