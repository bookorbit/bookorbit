import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { writeEpubFixture } from '../../../test/e2e/read-aloud/alignment-epub-fixture';
import { buildAlignment } from './alignment-builder';

const TRACKS = [
  { name: '00001-00001.mp4', sourceFileId: 71, startSeconds: 0, endSeconds: 100 },
  { name: '00001-00002.mp4', sourceFileId: 71, startSeconds: 100, endSeconds: 160 },
  { name: '00002-00001.mp4', sourceFileId: 72, startSeconds: 0, endSeconds: 90 },
];

describe('buildAlignment', () => {
  let directory: string;
  let epubPath: string;
  const aligned = (name: string, chapters: Parameters<typeof writeEpubFixture>[2]) => writeEpubFixture(directory, name, chapters);
  const build = (alignedEpubPath: string) => buildAlignment({ alignedEpubPath, epubPath, audioFileIds: [71, 72], sourceTracks: TRACKS });

  const ONE = {
    file: 'one.xhtml',
    body: '<p><span id="one-1">One starts.</span> <span id="one-2">One ends.</span></p>',
    clips: [
      { id: 'one-1', track: '00001-00001.mp4', begin: 2, end: 5.5 },
      { id: 'one-2', track: '00001-00002.mp4', begin: 1.25, end: 4 },
    ],
  };
  const TWO = {
    file: 'two.xhtml',
    body: '<p><span id="two-1">Two starts.</span> <span id="two-2">Two ends.</span></p>',
    clips: [
      { id: 'two-1', track: '00002-00001.mp4', begin: 0, end: 3 },
      { id: 'two-2', track: '00002-00001.mp4', begin: 3, end: 3 },
    ],
  };

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'bookorbit-alignment-'));
    epubPath = await writeEpubFixture(directory, 'plain.epub', [
      { file: 'cover.xhtml', body: '<p>Cover</p>' },
      { file: 'one.xhtml', body: '<p>One starts. One ends.</p>' },
      { file: 'two.xhtml', body: '<p>Two starts. Two ends.</p>' },
    ]);
  });

  afterAll(async () => {
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it('carries each sentence onto the plain EPUB and the audio file it came from, past pages only the aligned copy has', async () => {
    const path = await aligned('shifted.epub', [
      { file: 'cover.xhtml', body: '<p>Cover</p>' },
      { file: 'audio-1.xhtml', body: '<p id="credits">Narration</p>', clips: [{ id: 'credits', track: '00001-00001.mp4', begin: 0, end: 2 }] },
      ONE,
      TWO,
    ]);
    await expect(build(path)).resolves.toEqual([
      {
        href: 'OPS/text/one.xhtml',
        chapterIndex: 1,
        textHash: expect.stringMatching(/^[0-9a-f]{32}$/),
        starts: [0, 12],
        ends: [11, 21],
        audio: [0, 0],
        begins: [2000, 101_250],
        durations: [3500, 2750],
      },
      {
        href: 'OPS/text/two.xhtml',
        chapterIndex: 2,
        textHash: expect.stringMatching(/^[0-9a-f]{32}$/),
        starts: [0],
        ends: [11],
        audio: [1],
        begins: [0],
        durations: [3000],
      },
    ]);
  });

  it('keeps the audio of a chapter that reads differently, without a place in its text', async () => {
    const path = await aligned('reworded.epub', [{ ...ONE, body: ONE.body.replace('One ends', 'It ends') }, TWO]);
    const [one, two] = await build(path);
    expect(one).toMatchObject({ textHash: null, starts: [], begins: [2000, 101_250] });
    expect(one).not.toHaveProperty('ends');
    expect(two).toMatchObject({ starts: [0] });
  });

  it('keeps which word opens each sentence of a chapter timed by the word', async () => {
    const path = await aligned('words.epub', [
      {
        file: 'one.xhtml',
        body:
          '<p><span id="one-s1"><span id="one-s1-w1">One</span> <span id="one-s1-w2">starts</span>.</span> ' +
          '<span id="one-s2"><span id="one-s2-w1">One</span> <span id="one-s2-w2">ends</span>.</span></p>',
        clips: ['one-s1-w1', 'one-s1-w2', 'one-s2-w1', 'one-s2-w2'].map((id, index) => ({
          id,
          track: '00001-00001.mp4',
          begin: index,
          end: index + 1,
        })),
      },
    ]);
    await expect(build(path)).resolves.toMatchObject([{ starts: [0, 4, 12, 16], ends: [3, 10, 15, 20], sentences: [0, 2] }]);
  });

  it('refuses timings on audio the job never had', async () => {
    const clips = [{ id: 'one-1', track: '00009-00001.mp4', begin: 0, end: 1 }];
    await expect(build(await aligned('foreign.epub', [{ ...ONE, clips }]))).rejects.toThrow('audio the job was not given');
  });
});
