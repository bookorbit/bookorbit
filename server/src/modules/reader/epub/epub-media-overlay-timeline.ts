import type { EpubMediaOverlayPlaylistItem } from '@bookorbit/types';

export const READ_ALOUD_MAX_DURATION_DIFF_RATIO = 0.05;
export const READ_ALOUD_MAX_DURATION_DIFF_SECONDS = 300;

type TimelineItem = Pick<EpubMediaOverlayPlaylistItem, 'audioHref' | 'clipBeginSeconds' | 'clipEndSeconds' | 'durationSeconds'>;

export interface AudioTimelineTrack {
  href: string;
  startSeconds: number;
  spanSeconds: number;
}

/**
 * The audio a read-along EPUB carries, laid end to end in the order its sentences first use each
 * track. Its length is what the audiobook's length is compared with. The narration clock the
 * playlist keeps counts only the clipped sentences, so pauses, music and unaligned audio between
 * them are missing from it and a book built from a whole audiobook always reads shorter.
 */
export interface AudioTimeline {
  tracks: AudioTimelineTrack[];
  totalSeconds: number;
}

export function readAloudDurationsMatch(audioSeconds: number, timelineSeconds: number): boolean {
  if (!(timelineSeconds > 0)) return false;
  const tolerance = Math.min(READ_ALOUD_MAX_DURATION_DIFF_SECONDS, timelineSeconds * READ_ALOUD_MAX_DURATION_DIFF_RATIO);
  return Math.abs(audioSeconds - timelineSeconds) <= tolerance;
}

export function buildAudioTimeline(items: readonly TimelineItem[]): AudioTimeline | null {
  const spans = new Map<string, number>();
  for (const item of items) {
    const reach = Math.max(item.clipBeginSeconds, item.clipEndSeconds ?? 0);
    if (!Number.isFinite(reach)) continue;
    spans.set(item.audioHref, Math.max(spans.get(item.audioHref) ?? 0, reach));
  }

  const tracks: AudioTimelineTrack[] = [];
  let totalSeconds = 0;
  for (const [href, spanSeconds] of spans) {
    tracks.push({ href, startSeconds: totalSeconds, spanSeconds });
    totalSeconds += spanSeconds;
  }
  return totalSeconds > 0 ? { tracks, totalSeconds } : null;
}

function isPositiveFinite(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/**
 * The sentence a point on the narration clock falls in, and where that sentence starts on it. A
 * point past the last sentence takes the last one.
 *
 * The clock adds up only the sentences that have a length, so a sentence without one, such as a
 * clip that ends before it begins, takes no time on it and cannot hold a point that a timed
 * sentence after it holds. Only a trailing one, with nothing timed after it, takes the time past
 * the last timed sentence.
 */
export function locateItemByNarratedSeconds<T extends Pick<EpubMediaOverlayPlaylistItem, 'durationSeconds'>>(
  items: readonly T[],
  narratedSeconds: number,
): { item: T; startSeconds: number } | null {
  const lastTimed = items.findLastIndex((item) => isPositiveFinite(item.durationSeconds));
  let elapsed = 0;
  let last: { item: T; startSeconds: number } | null = null;

  for (const [index, item] of items.entries()) {
    const duration = item.durationSeconds;
    if (typeof duration === 'number' && Number.isFinite(duration) && duration <= 0) continue;
    if (!isPositiveFinite(duration) && index < lastTimed) continue;
    const start = elapsed;
    const end = isPositiveFinite(duration) ? start + duration : null;

    if (narratedSeconds <= start || end == null || narratedSeconds < end) return { item, startSeconds: start };

    last = { item, startSeconds: start };
    elapsed = end;
  }

  return last;
}

/** Where a point on the narration clock sits on the audio timeline. */
export function narratedSecondsToTimelineSeconds(items: readonly TimelineItem[], timeline: AudioTimeline, narratedSeconds: number): number | null {
  const located = locateItemByNarratedSeconds(items, narratedSeconds);
  if (!located) return null;
  const track = timeline.tracks.find((candidate) => candidate.href === located.item.audioHref);
  if (!track) return null;

  const within = Math.min(Math.max(0, narratedSeconds - located.startSeconds), located.item.durationSeconds ?? 0);
  return Math.min(timeline.totalSeconds, track.startSeconds + located.item.clipBeginSeconds + within);
}

/**
 * Where a point on the audio timeline sits on the narration clock. A point inside a sentence lands
 * inside it; one in a pause lands where the pause ends on the clock, which is the start of the
 * sentence about to be spoken.
 */
export function timelineSecondsToNarratedSeconds(items: readonly TimelineItem[], timeline: AudioTimeline, timelineSeconds: number): number | null {
  const track = timeline.tracks.findLast((candidate) => candidate.startSeconds <= timelineSeconds) ?? timeline.tracks[0];
  if (!track) return null;
  const local = Math.max(0, timelineSeconds - track.startSeconds);

  let elapsed = 0;
  let found: { item: TimelineItem; startSeconds: number } | null = null;
  for (const item of items) {
    const duration = item.durationSeconds;
    if (typeof duration === 'number' && Number.isFinite(duration) && duration <= 0) continue;
    const start = elapsed;
    if (isPositiveFinite(duration)) elapsed += duration;

    if (item.audioHref !== track.href) continue;
    if (found && item.clipBeginSeconds > local) break;
    found = { item, startSeconds: start };
  }
  if (!found) return null;

  const into = Math.min(Math.max(0, local - found.item.clipBeginSeconds), found.item.durationSeconds ?? 0);
  return Math.min(elapsed, found.startSeconds + into);
}

type MappedClip = {
  item: EpubMediaOverlayPlaylistItem;
  narrationStart: number;
  audioStart: number;
  duration: number;
};

export type MappedAudioTimeline = {
  totalSeconds: number;
  byNarration: readonly MappedClip[];
  byAudio: readonly MappedClip[];
};

export function buildMappedAudioTimeline(
  items: readonly EpubMediaOverlayPlaylistItem[],
  tracks: ReadonlyMap<string, AudioTimelineTrack>,
  totalSeconds: number,
): MappedAudioTimeline | null {
  const byNarration: MappedClip[] = [];
  let narrationStart = 0;
  for (const item of items) {
    const duration = item.durationSeconds;
    if (duration === 0) continue;
    const track = tracks.get(item.audioHref);
    if (!track || !isPositiveFinite(duration) || !Number.isFinite(item.clipBeginSeconds) || item.clipBeginSeconds < 0) return null;
    // Splitting and encoding can leave a small difference between the source range and the clip end.
    if (item.clipBeginSeconds + duration > track.spanSeconds + 1) return null;
    byNarration.push({ item, narrationStart, audioStart: track.startSeconds + item.clipBeginSeconds, duration });
    narrationStart += duration;
  }
  if (byNarration.length === 0) return null;
  const byAudio = byNarration.toSorted((left, right) => left.audioStart - right.audioStart || left.narrationStart - right.narrationStart);
  return { totalSeconds, byNarration, byAudio };
}

function indexAt(clips: readonly MappedClip[], seconds: number, clock: 'narrationStart' | 'audioStart'): number {
  let lo = 0;
  let hi = clips.length;
  while (lo < hi) {
    const middle = (lo + hi) >>> 1;
    if (clips[middle]![clock] <= seconds) lo = middle + 1;
    else hi = middle;
  }
  return lo - 1;
}

export function mappedNarrationToAudio(timeline: MappedAudioTimeline, seconds: number): number {
  const clip = timeline.byNarration[Math.max(0, indexAt(timeline.byNarration, seconds, 'narrationStart'))]!;
  const into = Math.min(clip.duration, Math.max(0, seconds - clip.narrationStart));
  return Math.min(timeline.totalSeconds, clip.audioStart + into);
}

export function mappedAudioToNarration(
  timeline: MappedAudioTimeline,
  seconds: number,
): { item: EpubMediaOverlayPlaylistItem; positionSeconds: number } {
  const index = indexAt(timeline.byAudio, seconds, 'audioStart');
  const current = timeline.byAudio[index];
  const next = timeline.byAudio[index + 1];
  // During a gap the next spoken clip may be earlier in the EPUB, such as an epigraph.
  const clip = next && (!current || seconds >= current.audioStart + current.duration) ? next : current!;
  const into = Math.min(clip.duration, Math.max(0, seconds - clip.audioStart));
  return { item: clip.item, positionSeconds: clip.narrationStart + into };
}
