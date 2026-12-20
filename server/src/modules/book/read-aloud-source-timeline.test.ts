import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { EpubMediaOverlayPlaylist } from '@bookorbit/types';

import { createZipArchiveFixture } from '../../../test/e2e/metadata-write/metadata-write-fixture-builder';
import { mappedAudioToNarration, mappedNarrationToAudio } from '../reader/epub/epub-media-overlay-timeline';
import { resolveReadAloudSourceTimeline } from './read-aloud-source-timeline';

const href = (track: number) => `OPS/Audio/00001-${String(track).padStart(5, '0')}.wav`;

function silence(seconds: number): Buffer {
  const sampleRate = 8_000;
  const byteLength = sampleRate * seconds * 2;
  const wave = Buffer.alloc(44 + byteLength);
  wave.write('RIFF', 0);
  wave.writeUInt32LE(36 + byteLength, 4);
  wave.write('WAVEfmt ', 8);
  wave.writeUInt32LE(16, 16);
  wave.writeUInt16LE(1, 20);
  wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(sampleRate, 24);
  wave.writeUInt32LE(sampleRate * 2, 28);
  wave.writeUInt16LE(2, 32);
  wave.writeUInt16LE(16, 34);
  wave.write('data', 36);
  wave.writeUInt32LE(byteLength, 40);
  return wave;
}

describe('legacy read-aloud timeline', () => {
  const clips = [
    { track: 1, begin: 0, end: 6, fragment: 'dedication' },
    { track: 3, begin: 19, end: 27, fragment: 'epigraph' },
    { track: 2, begin: 0, end: 18, fragment: 'chapter-one' },
    { track: 3, begin: 0, end: 19, fragment: 'coda' },
  ];
  const playlist: EpubMediaOverlayPlaylist = {
    bookId: 1,
    fileId: 1,
    durationSeconds: 51,
    sections: [],
    resources: [],
    items: clips.map(({ track, begin, end, fragment }, index) => ({
      index,
      sectionIndex: index,
      smilHref: `OPS/${fragment}.smil`,
      textHref: `OPS/${fragment}.xhtml`,
      textFragment: fragment,
      audioHref: href(track),
      audioMimeType: 'audio/wav',
      clipBeginSeconds: begin,
      clipEndSeconds: end,
      durationSeconds: end - begin,
      label: null,
    })),
  };
  const source = {
    id: 'job',
    input: {
      epubFileId: 3,
      audioFileIds: [2],
      sourceHashes: { 2: 'source-hash' },
      sourceBytes: 1,
      replaceFileId: null,
      language: 'en',
      granularity: 'sentence' as const,
    },
    map: null,
  };
  const audiobook = { id: 2, absolutePath: '/path/to/audiobook.wav', format: 'wav', sortOrder: 0, durationSeconds: 53, fileHash: 'source-hash' };
  let directory: string;
  let epub: { id: number; absolutePath: string; fileHash: string };

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'bookorbit-read-aloud-timeline-'));
    const absolutePath = await createZipArchiveFixture(
      directory,
      'audio.epub',
      [8, 18, 27].map((duration, index) => ({ path: href(index + 1), content: silence(duration) })),
    );
    epub = { id: 1, absolutePath, fileHash: 'epub-hash' };
  });

  afterAll(async () => {
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it('uses the embedded duration, including the two unnarrated seconds before Chapter One', async () => {
    const timeline = await resolveReadAloudSourceTimeline(playlist, epub, [audiobook], source);
    expect(timeline).toBeTruthy();
    expect(mappedNarrationToAudio(timeline!, 14)).toBe(8);
    expect(mappedAudioToNarration(timeline!, 9)).toMatchObject({ positionSeconds: 15, item: { textFragment: 'chapter-one' } });
  });

  it('declines reordered legacy audio when the measured track lengths do not explain the source file', async () => {
    await expect(resolveReadAloudSourceTimeline(playlist, epub, [{ ...audiobook, durationSeconds: 58 }], source)).resolves.toBeNull();
  });
});
