import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// These tests cover the in-process reader; without ffprobe, a fallback shows up as a failed read.
vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  return {
    ...actual,
    execFile: vi.fn((...args: unknown[]) => (args.at(-1) as (error: Error) => void)(new Error('ffprobe is not available in this test'))),
  };
});

import { extractAudioMetadata, probeAudioFile } from './audio.extractor';

const SAMPLE_RATE = 44_100;
const SAMPLES_PER_FRAME = 1_152;

/**
 * MPEG-1 Layer III at 32 kbit/s, 44.1 kHz, mono, with no Xing header, so the length can only come
 * from the file size. Frames are 104 or 105 bytes, padded the way an encoder keeps the bitrate exact.
 */
function constantBitrateFrames(frameCount: number): Buffer {
  const frames: Buffer[] = [];
  let remainder = 0;
  for (let index = 0; index < frameCount; index++) {
    remainder += (144 * 32_000) % SAMPLE_RATE;
    const padded = remainder >= SAMPLE_RATE;
    if (padded) remainder -= SAMPLE_RATE;
    const frame = Buffer.alloc(104 + (padded ? 1 : 0));
    frame.set([0xff, 0xfb, 0x10 | (padded ? 0x02 : 0x00), 0xc0]);
    frames.push(frame);
  }
  return Buffer.concat(frames);
}

function id3Frame(id: string, body: Buffer): Buffer {
  const header = Buffer.alloc(10);
  header.write(id, 0, 'latin1');
  header.writeUInt32BE(body.length, 4);
  return Buffer.concat([header, body]);
}

function chapterFrame(elementId: string, startMs: number, endMs: number, title?: string): Buffer {
  const times = Buffer.alloc(16);
  times.writeUInt32BE(startMs, 0);
  times.writeUInt32BE(endMs, 4);
  times.writeUInt32BE(0xffffffff, 8);
  times.writeUInt32BE(0xffffffff, 12);
  const subframes = title === undefined ? Buffer.alloc(0) : id3Frame('TIT2', Buffer.concat([Buffer.from([0]), Buffer.from(title, 'latin1')]));
  return id3Frame('CHAP', Buffer.concat([Buffer.from(`${elementId}\0`, 'latin1'), times, subframes]));
}

/** An ID3v2.3 tag around the given frames; the tag size is stored as a syncsafe integer. */
function id3Tag(frames: Buffer[]): Buffer {
  const body = Buffer.concat(frames);
  const header = Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0]);
  header[6] = (body.length >> 21) & 0x7f;
  header[7] = (body.length >> 14) & 0x7f;
  header[8] = (body.length >> 7) & 0x7f;
  header[9] = body.length & 0x7f;
  return Buffer.concat([header, body]);
}

const legacyAlbum = 'Azt meséld el, Pista!';
const legacyArtist = 'Örkény István';
const legacyComment = 'Olvasópróba';

function id3v1Tag(comment = legacyComment): Buffer {
  const tag = Buffer.alloc(128);
  tag.write('TAGTrack title', 0, 'latin1');
  tag.write(legacyArtist, 33, 'latin1');
  tag.write(legacyAlbum, 63, 'latin1');
  tag.write('1996', 93, 'latin1');
  tag.write(comment, 97, 'latin1');
  tag[127] = 255;
  return tag;
}

describe('extractAudioMetadata with real ID3 tags', () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'bookorbit-audio-tags-'));
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('reads Latin-1 ID3v1 text in an extensionless MP3 upload', async () => {
    const path = join(dir, 'upload');
    await writeFile(path, Buffer.concat([constantBitrateFrames(40), id3v1Tag()]));

    expect(await extractAudioMetadata(path)).toMatchObject({
      title: legacyAlbum,
      authors: [{ name: legacyArtist, sortName: null }],
      description: legacyComment,
      publishedYear: 1996,
      durationSeconds: 1,
    });
  });

  it('preserves an ID3v2 album containing a replacement character when an old ID3v1 footer exists', async () => {
    const path = join(dir, 'mixed.mp3');
    const modernAlbum = 'New \ufffd title';
    const encodedAlbum = Buffer.concat([Buffer.from([1, 0xff, 0xfe]), Buffer.from(modernAlbum, 'utf16le')]);
    const modernTag = id3Tag([id3Frame('TALB', encodedAlbum)]);
    await writeFile(path, Buffer.concat([modernTag, constantBitrateFrames(40), id3v1Tag()]));

    expect(await extractAudioMetadata(path)).toMatchObject({ title: modernAlbum, authors: [] });
  });

  it('keeps a current title and excludes stale album, narrator and volume data from the footer', async () => {
    const path = join(dir, 'legacy-footer.mp3');
    const tag = id3Tag([id3Frame('TIT2', Buffer.from('\0Current title')), id3Frame('TPE2', Buffer.from('\0Current author'))]);
    await writeFile(path, Buffer.concat([tag, constantBitrateFrames(40), id3v1Tag('000010DF 00000B5A 00007784')]));

    expect(await extractAudioMetadata(path)).toMatchObject({
      title: 'Current title',
      authors: [{ name: 'Current author' }],
      narrators: [],
      description: null,
      publishedYear: null,
    });
  });

  it('does not turn identical slash-separated ID3v2.3 credits into narrators', async () => {
    const path = join(dir, 'people.mp3');
    const people = Buffer.from('\0First Author/Second Author');
    const tag = id3Tag([id3Frame('TPE1', people), id3Frame('TPE2', people)]);
    await writeFile(path, Buffer.concat([tag, constantBitrateFrames(40)]));

    expect(await extractAudioMetadata(path)).toMatchObject({ authors: [{ name: 'First Author' }, { name: 'Second Author' }], narrators: [] });
  });

  it.each(['description', 'COMMENT', 'Synopsis', 'Lyrics'])('keeps a COMM frame named %s', async (descriptor) => {
    const path = join(dir, 'described.mp3');
    const frame = id3Frame('COMM', Buffer.from('\0eng' + descriptor + '\0Book summary'));
    await writeFile(path, Buffer.concat([id3Tag([frame]), constantBitrateFrames(40)]));

    expect((await extractAudioMetadata(path))?.description).toBe('Book summary');
  });

  it('ignores application-specific COMM descriptors', async () => {
    const path = join(dir, 'itunes.mp3');
    const comment = (descriptor: string, text: string) => id3Frame('COMM', Buffer.from(`\0eng${descriptor}\0${text}`, 'latin1'));
    const volumeData = ' 000002D4 000002D4 00002E6E 00002E6E 0001A3C4 0001A3C4 00007E2B 00007E2B 00024CA8';
    const audio = constantBitrateFrames(40);

    await writeFile(path, Buffer.concat([id3Tag([comment('iTunNORM', volumeData), comment('', 'A short blurb')]), audio]));
    expect((await extractAudioMetadata(path))?.description).toBe('A short blurb');

    await writeFile(path, Buffer.concat([id3Tag([comment('iTunNORM', volumeData)]), audio]));
    expect(await extractAudioMetadata(path)).toMatchObject({ description: null });
  });

  it('does not let an ID3v1 comment replace the comment of a newer tag', async () => {
    const path = join(dir, 'itunes-id3v1.mp3');
    const comment = (descriptor: string, text: string) => id3Frame('COMM', Buffer.from(`\0eng${descriptor}\0${text}`, 'latin1'));
    // iTunes also leaves volume levels in the ID3v1 comment.
    const audio = Buffer.concat([constantBitrateFrames(40), id3v1Tag('000010DF 00000B5A 00007784')]);

    await writeFile(path, Buffer.concat([id3Tag([comment('', 'A short blurb')]), audio]));
    expect((await extractAudioMetadata(path))?.description).toBe('A short blurb');

    await writeFile(path, Buffer.concat([id3Tag([comment('iTunNORM', ' 000010DF 00000B5A 00007784')]), audio]));
    expect(await extractAudioMetadata(path)).toMatchObject({ description: null });
  });
});

describe('probeAudioFile with the built-in reader, on real file bytes', () => {
  let dir: string;
  const frameCount = 4_594;
  const exactMs = Math.round(((frameCount * SAMPLES_PER_FRAME) / SAMPLE_RATE) * 1000);

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'bookorbit-audio-reader-'));
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  // At 44.1 kHz, using a single frame size to estimate duration can skew this file by 0.57 s.
  it('measures a constant-bitrate MP3 with no frame count to the millisecond', async () => {
    const path = join(dir, 'constant-bitrate.mp3');
    await writeFile(path, constantBitrateFrames(frameCount));

    const probe = await probeAudioFile(path, 'builtin');

    expect(probe).not.toBeNull();
    expect(Math.abs(probe!.durationMs! - exactMs)).toBeLessThanOrEqual(2);
    expect(probe!.durationSeconds).toBe(120);
  });

  it('reads ID3v2 chapters in seconds and names an untitled one after its element ID, as ffprobe does', async () => {
    const path = join(dir, 'chaptered.mp3');
    const tag = id3Tag([chapterFrame('ch0', 0, 61_500, 'Opening'), chapterFrame('ch1', 61_500, 120_000)]);
    await writeFile(path, Buffer.concat([tag, constantBitrateFrames(frameCount)]));

    const probe = await probeAudioFile(path, 'builtin');

    expect(probe?.chapters).toEqual([
      { title: 'Opening', startMs: 0 },
      { title: 'ch1', startMs: 61_500 },
    ]);
    expect(Math.abs(probe!.durationMs! - exactMs)).toBeLessThanOrEqual(2);
  });
});
