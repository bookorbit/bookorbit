import { gunzipSync, gzipSync } from 'node:zlib';

import type { ChapterRef, TextPoint } from '../position-converter/position-converter.service';

const PAYLOAD_VERSION = 1;
/** Far above any real book: the longest take about 100,000 sentences, or some 5 MB. */
const MAX_PAYLOAD_BYTES = 128 * 1024 * 1024;

/**
 * One narrated chapter of the EPUB that was aligned, its sentences in narration order. `textHash` is
 * null when the aligner's copy of the chapter reads differently from the EPUB's own: its audio is
 * still known to belong to it, but no place in its text is.
 */
export type AlignmentChapter = {
  href: string;
  chapterIndex: number;
  textHash: string | null;
  /** Code points into the chapter's text where each sentence starts. Empty without a `textHash`. */
  starts: number[];
  /** Which of the aligned audio files each sentence is spoken in, then when and for how long, in milliseconds. */
  audio: number[];
  begins: number[];
  durations: number[];
};

export function encodeAlignment(chapters: readonly AlignmentChapter[]): Buffer {
  return gzipSync(JSON.stringify({ v: PAYLOAD_VERSION, chapters }));
}

/** Null for a payload written by a later version, whose timings this one must not guess at. */
export function decodeAlignment(payload: Buffer): AlignmentChapter[] | null {
  const parsed = JSON.parse(gunzipSync(payload, { maxOutputLength: MAX_PAYLOAD_BYTES }).toString('utf8')) as {
    v: number;
    chapters: AlignmentChapter[];
  };
  return parsed.v === PAYLOAD_VERSION ? parsed.chapters : null;
}

type Sentence = {
  chapter: number;
  sentence: number;
  /** Seconds of narration before this sentence, in reading order. */
  narratedBefore: number;
};

/** A sentence and how far into the narration it is, which is what an EPUB's percentage is counted in. */
type Spoken<T> = T & { narratedSeconds: number };

/** Finds the sentence spoken at a moment, or the moment a place in the text is spoken. */
export class AlignmentTimeline {
  readonly narratedSeconds: number;
  /** The chapters whose text is known, which is what an EPUB is recognised by. */
  readonly textChapters: ChapterRef[];
  /** Every sentence, by audio file and then by time. */
  private readonly byAudio: Sentence[] = [];

  constructor(readonly chapters: readonly AlignmentChapter[]) {
    let elapsed = 0;
    for (const [chapter, { durations }] of chapters.entries()) {
      for (const [sentence, duration] of durations.entries()) {
        this.byAudio.push({ chapter, sentence, narratedBefore: elapsed });
        elapsed += duration / 1000;
      }
    }
    this.narratedSeconds = elapsed;
    this.byAudio.sort((a, b) => this.audioOf(a) - this.audioOf(b) || this.beginOf(a) - this.beginOf(b) || a.narratedBefore - b.narratedBefore);
    this.textChapters = chapters.flatMap(({ href, chapterIndex, textHash }) => (textHash === null ? [] : [{ href, chapterIndex, textHash }]));
  }

  /**
   * The sentence spoken at a moment. In a pause it is the one about to be spoken, which can be
   * earlier in the text, such as an epigraph; after the last one, it stays the last.
   */
  textAt(audio: number, seconds: number): Spoken<{ point: TextPoint | null }> | null {
    const at = seconds * 1000;
    let low = 0;
    let high = this.byAudio.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      const candidate = this.byAudio[middle]!;
      if (this.audioOf(candidate) < audio || (this.audioOf(candidate) === audio && this.beginOf(candidate) <= at)) low = middle + 1;
      else high = middle;
    }
    const current = this.byAudio[low - 1];
    const next = this.byAudio[low];
    const speaking = current && this.audioOf(current) === audio && at < this.beginOf(current) + this.durationOf(current);
    const spoken = speaking || !next ? current : next;
    if (!spoken) return null;

    // Past the last sentence it is spoken in full, whether the moment is in its own file or a later one.
    const heard = this.audioOf(spoken) === audio ? at - this.beginOf(spoken) : Infinity;
    const into = spoken === current ? Math.min(this.durationOf(spoken), heard) : 0;
    const { href, chapterIndex, textHash, starts } = this.chapters[spoken.chapter]!;
    const cp = starts[spoken.sentence];
    return {
      point: textHash === null || cp === undefined ? null : { href, chapterIndex, textHash, cp },
      narratedSeconds: spoken.narratedBefore + into / 1000,
    };
  }

  /** When a place in a narrated chapter is spoken: the start of the last sentence at or before it, or the first after it. */
  audioAt(chapter: number, cp: number): Spoken<{ audio: number; seconds: number }> | null {
    const { starts } = this.chapters[chapter]!;
    let before = -1;
    let after = -1;
    for (const [sentence, start] of starts.entries()) {
      if (start <= cp) {
        if (before < 0 || start > starts[before]!) before = sentence;
      } else if (after < 0 || start < starts[after]!) {
        after = sentence;
      }
    }
    return this.spokenAt(chapter, before >= 0 ? before : after);
  }

  firstOf(chapter: number): Spoken<{ audio: number; seconds: number }> | null {
    return this.spokenAt(chapter, 0);
  }

  lastOf(chapter: number): Spoken<{ audio: number; seconds: number }> | null {
    return this.spokenAt(chapter, this.chapters[chapter]!.begins.length - 1);
  }

  private spokenAt(chapter: number, sentence: number): Spoken<{ audio: number; seconds: number }> | null {
    const { audio, begins, durations } = this.chapters[chapter]!;
    if (begins[sentence] === undefined) return null;
    let narrated = 0;
    for (let index = 0; index < chapter; index += 1) narrated += sum(this.chapters[index]!.durations);
    return {
      audio: audio[sentence]!,
      seconds: begins[sentence] / 1000,
      narratedSeconds: (narrated + sum(durations.slice(0, sentence))) / 1000,
    };
  }

  private audioOf({ chapter, sentence }: Sentence): number {
    return this.chapters[chapter]!.audio[sentence]!;
  }

  private beginOf({ chapter, sentence }: Sentence): number {
    return this.chapters[chapter]!.begins[sentence]!;
  }

  private durationOf({ chapter, sentence }: Sentence): number {
    return this.chapters[chapter]!.durations[sentence]!;
  }
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
