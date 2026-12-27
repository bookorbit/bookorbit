import type { EpubMediaOverlayPlaylistItem } from '@bookorbit/types';

import { buildMappedAudioTimeline, mappedAudioToNarration } from '../reader/epub/epub-media-overlay-timeline';
import { type AlignmentChapter, AlignmentTimeline, decodeAlignment, encodeAlignment } from './alignment-timeline';

function chapter(
  name: string,
  chapterIndex: number,
  sentences: Array<[start: number, audio: number, begin: number, seconds: number]>,
): AlignmentChapter {
  return {
    href: `text/${name}.xhtml`,
    chapterIndex,
    textHash: name,
    starts: sentences.map(([start]) => start),
    audio: sentences.map(([, audio]) => audio),
    begins: sentences.map(([, , begin]) => begin * 1000),
    durations: sentences.map(([, , , seconds]) => seconds * 1000),
  };
}

// Two audio files. The epigraph is read after the first sentence of chapter one.
const CHAPTERS = [
  chapter('epigraph', 1, [[0, 0, 20, 5]]),
  chapter('one', 2, [
    [0, 0, 10, 8],
    [40, 0, 30, 10],
  ]),
  chapter('two', 4, [
    [0, 1, 3, 7],
    [25, 1, 12, 8],
  ]),
];
const timeline = new AlignmentTimeline(CHAPTERS);

describe('AlignmentTimeline', () => {
  it.each([
    ['inside a sentence', 0, 33, 'one', 40, 16],
    ['before the first one', 0, 2, 'one', 0, 5],
    ['in a pause, on the one about to be spoken', 0, 19, 'epigraph', 0, 0],
    ['at the end of a file, on the first of the next', 0, 45, 'two', 0, 23],
    ['before the first one of a later file', 1, 1, 'two', 0, 23],
    ['after the last one', 1, 500, 'two', 25, 38],
    ['in a file with nothing spoken after it', 2, 4, 'two', 25, 38],
  ])('finds the sentence %s', (_, audio, seconds, name, cp, narratedSeconds) => {
    expect(timeline.textAt(audio, seconds)).toEqual({
      point: { href: `text/${name}.xhtml`, chapterIndex: expect.any(Number), textHash: name, cp },
      narratedSeconds,
    });
  });

  it.each([
    ['on its first letter', 2, 25, 1, 12, 30],
    ['inside it', 2, 90, 1, 12, 30],
    ['before it', 1, 39, 0, 10, 5],
  ])('finds when a sentence is spoken for a place %s', (_, index, cp, audio, seconds, narratedSeconds) => {
    expect(timeline.audioAt(index, cp)).toEqual({ audio, seconds, narratedSeconds });
  });

  it('takes the first narrated sentence for text before any in the chapter', () => {
    const late = new AlignmentTimeline([chapter('late', 0, [[100, 0, 5, 5]])]);
    expect(late.audioAt(0, 3)).toEqual({ audio: 0, seconds: 5, narratedSeconds: 0 });
  });

  it('gives the ends of a chapter', () => {
    expect(timeline.firstOf(2)).toEqual({ audio: 1, seconds: 3, narratedSeconds: 23 });
    expect(timeline.lastOf(1)).toEqual({ audio: 0, seconds: 30, narratedSeconds: 13 });
  });

  it('knows the audio of a chapter whose text it could not place, but no place in it', () => {
    const unplaced = new AlignmentTimeline([{ ...CHAPTERS[1]!, textHash: null, starts: [] }, CHAPTERS[2]!]);
    expect(unplaced.textAt(0, 33)).toEqual({ point: null, narratedSeconds: 11 });
    expect(unplaced.textChapters).toEqual([{ href: 'text/two.xhtml', chapterIndex: 4, textHash: 'two' }]);
    expect(unplaced.audioAt(0, 10)).toBeNull();
  });

  it('answers every moment as the read-along timeline does', () => {
    const items = CHAPTERS.flatMap((entry) =>
      entry.begins.map((begin, index) => ({
        sectionIndex: entry.chapterIndex,
        textFragment: `${entry.textHash}:${entry.starts[index]}`,
        audioHref: String(entry.audio[index]),
        clipBeginSeconds: begin / 1000,
        durationSeconds: entry.durations[index]! / 1000,
      })),
    ) as EpubMediaOverlayPlaylistItem[];
    const tracks = new Map([
      ['0', { href: '0', startSeconds: 0, spanSeconds: 50 }],
      ['1', { href: '1', startSeconds: 50, spanSeconds: 30 }],
    ]);
    const readAlong = buildMappedAudioTimeline(items, tracks, 80)!;
    for (let second = 0; second < 80; second += 0.5) {
      const expected = mappedAudioToNarration(readAlong, second);
      const spoken = timeline.textAt(second < 50 ? 0 : 1, second < 50 ? second : second - 50)!;
      expect(`${second} ${spoken.point!.textHash}:${spoken.point!.cp}`).toBe(`${second} ${expected.item.textFragment}`);
      expect(spoken.narratedSeconds).toBeCloseTo(expected.positionSeconds, 6);
    }
  });
});

describe('the saved form', () => {
  it('comes back as it was written', () => {
    expect(decodeAlignment(encodeAlignment(CHAPTERS))).toEqual(CHAPTERS);
  });

  it('is not guessed at when a later version wrote it', async () => {
    const { gzipSync } = await import('node:zlib');
    expect(decodeAlignment(gzipSync(JSON.stringify({ v: 2, chapters: [] })))).toBeNull();
  });
});
