import type { FoldedText } from './fold';
import { scanWindows } from './hashes';
import { LANDMARK_NUDGE, LANDMARK_SLACK, LANDMARK_STEP, WINDOW_LETTERS } from './print-rules';

/** One window of a source text that occurs nowhere else in it. */
export interface StoryLandmark {
  /** The letter it starts at. */
  at: number;
  hash: number;
}

/**
 * The landmarks of a story: one unique window for every `LANDMARK_STEP` letters, moved on a little
 * where the text repeats itself, and one at the very end so the last chapter is held from both sides.
 */
export function landmarksOf({ letters, story }: Pick<FoldedText, 'letters' | 'story'>): StoryLandmark[] {
  const windows = letters.length - WINDOW_LETTERS + 1;
  if (windows <= 0) return [];
  const hashes = new Float64Array(windows);
  scanWindows(letters, (hash, at) => {
    hashes[at] = hash;
  });
  const repeated = new Set<number>();
  const sorted = Float64Array.from(hashes).sort();
  for (let i = 1; i < sorted.length; i++) if (sorted[i] === sorted[i - 1]) repeated.add(sorted[i]);

  const last = story.to - WINDOW_LETTERS;
  const landmarks: StoryLandmark[] = [];
  for (let step = story.from; step <= last; step += LANDMARK_STEP) {
    for (let at = step; at < step + LANDMARK_SLACK && at <= last; at += LANDMARK_NUDGE) {
      if (repeated.has(hashes[at])) continue;
      landmarks.push({ at, hash: hashes[at] });
      break;
    }
  }
  const previous = landmarks[landmarks.length - 1];
  for (let at = last; previous && at > previous.at && at > last - LANDMARK_SLACK; at -= LANDMARK_NUDGE) {
    if (repeated.has(hashes[at])) continue;
    landmarks.push({ at, hash: hashes[at] });
    break;
  }
  return landmarks;
}
