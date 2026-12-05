import type { FoldedText, LetterRange } from './fold';
import { scanWindows } from './hashes';
import type { StoryLandmark } from './landmarks';
import {
  ACCEPT_LOCATED,
  ASK_GAP_MAX,
  ASK_GAP_MIN,
  ASK_GAP_SHARE,
  ASK_LOCATED,
  MIN_COVERS,
  MIN_LANDMARKS,
  STRETCH_LANDMARKS,
  WINDOW_LETTERS,
} from './print-rules';

/** A landmark found in another text, in the same order as the others. */
export interface FoundLandmark {
  /** Its place in the list of landmarks. */
  index: number;
  /** The letter it starts at in the source, and in the target. */
  source: number;
  target: number;
}

export interface StoryMatch {
  found: FoundLandmark[];
  /** Share of the source's stretches with a landmark found: the score. */
  located: number;
  /** Share of the target's own story that lies inside the matched part. */
  covers: number;
  /** The longest run of stretches with none found, and the source letters it spans. */
  gap: number;
  gapRange: LetterRange | null;
}

export type StoryMatchVerdict = 'accept' | 'ask' | 'refuse';
/** Why a match is not accepted outright. */
export type StoryMatchReason = 'no-match' | 'box-set' | 'gap' | 'close';

const BLOOM_BITS = 1 << 20;

/** The longest run of pairs whose target letters go up with their source letters. */
function longestInOrder(pairs: FoundLandmark[]): FoundLandmark[] {
  const tails: number[] = [];
  const before = new Int32Array(pairs.length).fill(-1);
  for (let i = 0; i < pairs.length; i++) {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pairs[tails[middle]].target < pairs[i].target) low = middle + 1;
      else high = middle;
    }
    if (low > 0) before[i] = tails[low - 1];
    tails[low] = i;
  }
  const run: FoundLandmark[] = [];
  for (let i = tails.length > 0 ? tails[tails.length - 1] : -1; i >= 0; i = before[i]) run.push(pairs[i]);
  return run.reverse();
}

/**
 * Looks for a source's landmarks in a target text, all of it: contents pages that point at the
 * wrong places can leave chapters out of a target's story, but not out of its text. A landmark found
 * twice says nothing about where it is, and only the longest run in reading order counts.
 */
export function matchLandmarks(landmarks: readonly StoryLandmark[], target: Pick<FoldedText, 'letters' | 'story'>): StoryMatch {
  const wanted = new Map<number, number>();
  const bloom = new Uint8Array(BLOOM_BITS);
  landmarks.forEach((landmark, index) => {
    wanted.set(landmark.hash, index);
    bloom[landmark.hash % BLOOM_BITS] = 1;
  });
  const NOT_FOUND = -1;
  const FOUND_TWICE = -2;
  const places = new Int32Array(landmarks.length).fill(NOT_FOUND);
  scanWindows(target.letters, (hash, at) => {
    if (bloom[hash % BLOOM_BITS] === 0) return;
    const index = wanted.get(hash);
    if (index !== undefined) places[index] = places[index] === NOT_FOUND ? at : FOUND_TWICE;
  });
  const pairs: FoundLandmark[] = [];
  landmarks.forEach((landmark, index) => {
    if (places[index] >= 0) pairs.push({ index, source: landmark.at, target: places[index] });
  });
  const found = longestInOrder(pairs);

  const stretches = Math.ceil(landmarks.length / STRETCH_LANDMARKS);
  const located = new Uint8Array(stretches);
  for (const landmark of found) located[Math.floor(landmark.index / STRETCH_LANDMARKS)] = 1;
  let count = 0;
  let gap = 0;
  let gapEnd = 0;
  let run = 0;
  for (let stretch = 0; stretch < stretches; stretch++) {
    if (located[stretch]) {
      count++;
      run = 0;
      continue;
    }
    run++;
    if (run > gap) {
      gap = run;
      gapEnd = stretch + 1;
    }
  }

  const story = target.story;
  const from = found.length > 0 ? Math.max(story.from, found[0].target) : 0;
  const to = found.length > 0 ? Math.min(story.to, found[found.length - 1].target + WINDOW_LETTERS) : 0;
  return {
    found,
    located: stretches > 0 ? count / stretches : 0,
    covers: story.to > story.from ? Math.max(0, to - from) / (story.to - story.from) : 0,
    gap,
    gapRange:
      gap > 0
        ? {
            from: landmarks[(gapEnd - gap) * STRETCH_LANDMARKS].at,
            to: landmarks[Math.min(landmarks.length, gapEnd * STRETCH_LANDMARKS) - 1].at + WINDOW_LETTERS,
          }
        : null,
  };
}

/** The run of missing stretches from which a book this long is missing a chapter. */
export function askGap(landmarks: number): number {
  const stretches = Math.ceil(landmarks / STRETCH_LANDMARKS);
  return Math.min(ASK_GAP_MAX, Math.max(ASK_GAP_MIN, Math.ceil(stretches * ASK_GAP_SHARE)));
}

export function judgeMatch(
  match: Pick<StoryMatch, 'located' | 'covers' | 'gap'>,
  landmarks: number,
): { verdict: StoryMatchVerdict; reason: StoryMatchReason | null } {
  if (landmarks < MIN_LANDMARKS || match.located < ASK_LOCATED) return { verdict: 'refuse', reason: 'no-match' };
  if (match.covers < MIN_COVERS) return { verdict: 'refuse', reason: 'box-set' };
  if (match.gap >= askGap(landmarks)) return { verdict: 'ask', reason: 'gap' };
  return match.located >= ACCEPT_LOCATED ? { verdict: 'accept', reason: null } : { verdict: 'ask', reason: 'close' };
}
