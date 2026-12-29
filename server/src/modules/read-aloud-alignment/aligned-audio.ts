import type { audiobookLayout } from '../../common/utils/audiobook-chapters.utils';
import type { SavedAlignment } from './read-aloud-alignment.repository';

type Track = { id: number; durationSeconds: number | null };
type Layout<T extends Track> = Pick<
  ReturnType<typeof audiobookLayout<T & { format: string | null; absolutePath: string }>>,
  'files' | 'tracks' | 'preferred'
>;
type AlignedAudio = Pick<SavedAlignment, 'audio'>;

/** Which aligned file a listener's file is: itself, or the one aligned file of the same recording in another format. Otherwise -1. */
export function alignedAudioIndex<T extends Track>(alignment: AlignedAudio, layout: Layout<T>, fileId: number): number {
  const own = alignment.audio.findIndex((file) => file.audioFileId === fileId);
  if (own >= 0) return own;
  return isAlignedInAnotherFormat(alignment, layout) && layout.files.some((file) => file.id === fileId) ? 0 : -1;
}

/** Which of the book's tracks an aligned file is heard in, or -1 when the book no longer plays it. */
export function trackIndexOfAligned<T extends Track>(alignment: AlignedAudio, layout: Layout<T>, audio: number): number {
  if (isAlignedInAnotherFormat(alignment, layout)) return 0;
  const fileId = alignment.audio[audio]?.audioFileId;
  return layout.tracks.findIndex((file) => file.id === fileId);
}

/** Where every aligned file starts on the book's clock, in the milliseconds players count in. Null for one the book no longer plays. */
export function alignedAudioOffsetsMs<T extends Track>(alignment: AlignedAudio, layout: Layout<T>): (number | null)[] {
  const starts: number[] = [];
  let elapsed = 0;
  for (const track of layout.tracks) {
    starts.push(elapsed);
    elapsed += Math.round((track.durationSeconds ?? 0) * 1000);
  }
  return alignment.audio.map((_, audio) => starts[trackIndexOfAligned(alignment, layout, audio)] ?? null);
}

function isAlignedInAnotherFormat<T extends Track>(alignment: AlignedAudio, layout: Layout<T>): boolean {
  return layout.preferred !== null && alignment.audio.length === 1 && layout.files.some((file) => file.id === alignment.audio[0]!.audioFileId);
}
