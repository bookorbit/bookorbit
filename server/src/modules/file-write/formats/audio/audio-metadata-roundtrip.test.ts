import { execFile as execFileCallback } from 'child_process';
import { createHash } from 'crypto';
import { copyFile, chmod, mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';

import { createRequire } from 'module';

import { createBookWriteFieldMask } from '../../file-write.constants';
import { FlacAudioFormatWriter, M4aAudioFormatWriter, M4bAudioFormatWriter, Mp3AudioFormatWriter } from './audio-format-writer';
import { AudioMetadataEmbedder } from './audio-metadata-embedder';
import { writeMp4FreeformTags } from './mp4-freeform-tags';

const execFile = promisify(execFileCallback);
const requireInstaller = createRequire(__filename);

interface InstallerPackage {
  path: string;
}

describe('audio metadata round-trip', () => {
  let tempDir: string;
  let ffmpegPath: string;
  let ffprobePath: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'bookorbit-audio-roundtrip-'));
    const ffmpegInstaller = requireInstaller('@ffmpeg-installer/ffmpeg') as InstallerPackage;
    const ffprobeInstaller = requireInstaller('@ffprobe-installer/ffprobe') as InstallerPackage;
    ffmpegPath = ffmpegInstaller.path;
    ffprobePath = join(tempDir, 'ffprobe');
    await copyFile(ffprobeInstaller.path, ffprobePath);
    await chmod(ffprobePath, 0o755);
    vi.stubEnv('FFMPEG_PATH', ffmpegPath);
    vi.stubEnv('FFPROBE_PATH', ffprobePath);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.resetModules();
    await rm(tempDir, { recursive: true, force: true });
  });

  it('writes tags with ffmpeg and rescans them with the audio extractor', async () => {
    const filePath = join(tempDir, 'fixture.mp3');
    await generateAudioFixture(filePath);

    const writer = new Mp3AudioFormatWriter(new AudioMetadataEmbedder({ ffmpegPath, ffprobePath }));
    await writer.write(
      filePath,
      {
        title: 'Roundtrip Title',
        subtitle: 'Roundtrip Subtitle',
        authors: [{ name: 'Author One', sortName: null }],
        narrators: ['Narrator One'],
        publisher: 'Roundtrip Publisher',
        publishedYear: 2025,
        description: 'Roundtrip Description',
        genres: ['Fantasy', 'Adventure'],
        language: 'eng',
        seriesName: 'Roundtrip Series',
        seriesIndex: '4',
        audibleId: 'B0ROUNDTRIP',
        librofmId: '9781234567890',
      },
      { dryRun: false, fieldMask: createBookWriteFieldMask() },
    );

    const tags = await probeFormatTags(filePath);
    expect(tags.album).toBe('Roundtrip Title');
    expect(tags.title).toBe('Roundtrip Title');
    expect(tags.subtitle).toBe('Roundtrip Subtitle');
    expect(tags.album_artist ?? tags.albumartist).toBe('Author One');
    expect(tags.artist).toBe('Author One');
    expect(tags.composer).toBe('Narrator One');
    expect(tags.publisher).toBe('Roundtrip Publisher');
    expect(tags.date ?? tags.year).toContain('2025');
    expect(tags.description ?? tags.comment).toBe('Roundtrip Description');
    expect(tags.genre).toBe('Fantasy; Adventure');
    expect(tags.series).toBe('Roundtrip Series');
    expect(tags['series-part']).toBe('4');
    expect(tags.asin ?? tags.audible_asin).toBe('B0ROUNDTRIP');
    expect(tags.librofm_isbn).toBe('9781234567890');

    vi.resetModules();
    const { extractAudioMetadata } = await import('../../../metadata/extractors/audio.extractor');
    const extracted = await extractAudioMetadata(filePath);

    expect(extracted).toEqual(
      expect.objectContaining({
        title: 'Roundtrip Title',
        subtitle: 'Roundtrip Subtitle',
        narrators: ['Narrator One'],
        publisher: 'Roundtrip Publisher',
        publishedYear: 2025,
        description: 'Roundtrip Description',
        language: 'eng',
        seriesName: 'Roundtrip Series',
        seriesIndex: '4',
        genres: ['Fantasy', 'Adventure'],
        audibleId: 'B0ROUNDTRIP',
        librofmId: '9781234567890',
      }),
    );
    expect(extracted.authors).toEqual([{ name: 'Author One', sortName: null }]);
  });

  it.each([
    ['flac', FlacAudioFormatWriter],
    ['mp3', Mp3AudioFormatWriter],
  ] as const)('reads back the edited date despite an older RELEASEDATE tag in %s', async (extension, Writer) => {
    const filePath = join(tempDir, 'date.' + extension);
    await execFile(ffmpegPath, [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=44100:cl=mono',
      '-t',
      '1',
      '-metadata',
      'releasedate=1998',
      filePath,
    ]);
    const writer = new Writer(new AudioMetadataEmbedder({ ffmpegPath, ffprobePath, scanReader: 'builtin' }));
    await writer.write(
      filePath,
      { publishedDate: '2025-09-08', publishedYear: 2025 },
      { dryRun: false, fieldMask: new Set(['publishedDate', 'publishedYear']) },
    );

    const { extractAudioMetadata } = await import('../../../metadata/extractors/audio.extractor.js');
    expect(await extractAudioMetadata(filePath)).toMatchObject({ publishedDate: '2025-09-08', publishedYear: 2025 });
  });

  it('preserves MP3 chapter boundaries across repeated metadata writes', async () => {
    const filePath = join(tempDir, 'chaptered.mp3');
    await generateChapteredMp3Fixture(filePath);
    const chaptersBefore = await probeChapters(filePath);
    const writer = new Mp3AudioFormatWriter(new AudioMetadataEmbedder({ ffmpegPath, ffprobePath }));

    expect(chaptersBefore).toEqual([
      { title: 'One', startMs: 0, endMs: 1_500 },
      { title: 'Two', startMs: 1_500, endMs: 3_000 },
    ]);

    for (const title of ['First write', 'Second write']) {
      await writer.write(filePath, { title }, { dryRun: false, fieldMask: new Set(['title']) });
      expect(await probeChapters(filePath)).toEqual(chaptersBefore);
    }
  });

  it.each([
    ['m4b', M4bAudioFormatWriter],
    ['m4a', M4aAudioFormatWriter],
  ] as const)('round-trips extended metadata for %s files', async (format, Writer) => {
    const filePath = join(tempDir, `fixture.${format}`);
    await generateAudioFixture(filePath, 'aac');

    const writer = new Writer(new AudioMetadataEmbedder({ ffmpegPath, ffprobePath }));
    await writer.write(
      filePath,
      {
        title: 'Extended Title',
        subtitle: 'Extended Subtitle',
        authors: [{ name: 'Author One', sortName: null }],
        narrators: ['Narrator One', 'Narrator Two'],
        publisher: 'Extended Publisher',
        publishedYear: 2026,
        description: 'Extended Description',
        genres: ['Sci-Fi', 'Adventure'],
        language: 'eng',
        seriesName: 'Extended Series',
        seriesIndex: '7',
        audibleId: 'B0EXTENDED',
        librofmId: '9780987654321',
      },
      { dryRun: false, fieldMask: createBookWriteFieldMask() },
    );

    const tags = await probeFormatTags(filePath);
    expect(tags.album).toBe('Extended Title');
    expect(tags.title).toBe('Extended Title');
    expect(tags.subtitle).toBe('Extended Subtitle');
    expect(tags.album_artist ?? tags.albumartist).toBe('Author One');
    expect(tags.artist).toBe('Author One');
    expect(tags.composer).toBe('Narrator One; Narrator Two');
    expect(tags.publisher).toBe('Extended Publisher');
    expect(tags.year ?? tags.date).toContain('2026');
    expect(tags.language).toBe('eng');
    expect(tags.series).toBe('Extended Series');
    expect(tags['series-part']).toBe('7');
    expect(tags.asin ?? tags.audible_asin).toBe('B0EXTENDED');
    expect(tags.librofm_isbn).toBe('9780987654321');

    vi.resetModules();
    const { extractAudioMetadata } = await import('../../../metadata/extractors/audio.extractor');
    const extracted = await extractAudioMetadata(filePath);

    expect(extracted).toEqual(
      expect.objectContaining({
        title: 'Extended Title',
        subtitle: 'Extended Subtitle',
        narrators: ['Narrator One', 'Narrator Two'],
        publisher: 'Extended Publisher',
        publishedYear: 2026,
        language: 'eng',
        seriesName: 'Extended Series',
        seriesIndex: '7',
        audibleId: 'B0EXTENDED',
        librofmId: '9780987654321',
      }),
    );
    expect(extracted.authors).toEqual([{ name: 'Author One', sortName: null }]);
  });

  it.each([
    ['m4b', M4bAudioFormatWriter],
    ['m4a', M4aAudioFormatWriter],
  ] as const)('round-trips extended metadata for %s files with cover art', async (format, Writer) => {
    const filePath = join(tempDir, `covered.${format}`);
    const coverPath = join(tempDir, 'cover.jpg');
    await generateAudioFixture(filePath, 'aac');
    await generateCoverFixture(coverPath);

    const writer = new Writer(new AudioMetadataEmbedder({ ffmpegPath, ffprobePath }));
    await writer.write(
      filePath,
      {
        title: 'Covered Title',
        subtitle: 'Covered Subtitle',
        authors: [{ name: 'Author One', sortName: null }],
        publisher: 'Covered Publisher',
        publishedYear: 2026,
        language: 'deu',
        seriesName: 'Covered Series',
        seriesIndex: '2',
        audibleId: 'B0COVERED',
        librofmId: '9781111111111',
        coverBytes: await readFile(coverPath),
      },
      { dryRun: false, fieldMask: createBookWriteFieldMask() },
    );

    const tags = await probeFormatTags(filePath);
    expect(tags).toEqual(
      expect.objectContaining({
        subtitle: 'Covered Subtitle',
        publisher: 'Covered Publisher',
        language: 'deu',
        series: 'Covered Series',
        'series-part': '2',
        asin: 'B0COVERED',
        audible_asin: 'B0COVERED',
        librofm_isbn: '9781111111111',
      }),
    );
    const coverStream = (await probeStreams(filePath)).find((stream) => stream.codec_type === 'video');
    expect(coverStream?.disposition?.attached_pic).toBe(1);

    vi.resetModules();
    const { extractAudioMetadata } = await import('../../../metadata/extractors/audio.extractor');
    const extracted = await extractAudioMetadata(filePath);
    expect(extracted).toEqual(
      expect.objectContaining({
        title: 'Covered Title',
        subtitle: 'Covered Subtitle',
        publisher: 'Covered Publisher',
        language: 'deu',
        seriesName: 'Covered Series',
        seriesIndex: '2',
        audibleId: 'B0COVERED',
        librofmId: '9781111111111',
      }),
    );
    expect(extracted.coverBytes?.length).toBeGreaterThan(0);
  });

  it('keeps tags it does not manage and replaces stale ones when rewriting a tagged m4b', async () => {
    const filePath = join(tempDir, 'audible.m4b');
    const coverPath = join(tempDir, 'cover.jpg');
    await generateAudioFixture(filePath, 'aac');
    await generateCoverFixture(coverPath);
    const writer = new M4bAudioFormatWriter(new AudioMetadataEmbedder({ ffmpegPath, ffprobePath }));
    await writer.write(
      filePath,
      { title: 'Old Title', coverBytes: await readFile(coverPath) },
      { dryRun: false, fieldMask: createBookWriteFieldMask() },
    );
    await writeMp4FreeformTags(filePath, [
      { name: 'AUDIBLE_ACR', value: 'CR!ABC' },
      { name: 'SUBTITLE', value: 'Old Subtitle' },
      { name: 'PART', value: '9' },
    ]);

    await writer.write(
      filePath,
      { title: 'New Title', subtitle: 'New Subtitle', seriesIndex: '3' },
      { dryRun: false, fieldMask: new Set(['title', 'subtitle', 'seriesIndex']) },
    );

    const tags = await probeFormatTags(filePath);
    expect(tags).toEqual(expect.objectContaining({ title: 'New Title', subtitle: 'New Subtitle', 'series-part': '3', audible_acr: 'CR!ABC' }));
    expect(tags.part).toBeUndefined();
    expect((await probeStreams(filePath)).find((stream) => stream.codec_type === 'video')?.disposition?.attached_pic).toBe(1);

    vi.resetModules();
    const { extractAudioMetadata } = await import('../../../metadata/extractors/audio.extractor');
    expect(await extractAudioMetadata(filePath)).toEqual(expect.objectContaining({ title: 'New Title', subtitle: 'New Subtitle', seriesIndex: '3' }));
  });

  it.each([
    ['m4b', M4bAudioFormatWriter],
    ['m4a', M4aAudioFormatWriter],
  ] as const)('round-trips series metadata while replacing and preserving cover art for %s files', async (format, Writer) => {
    const filePath = join(tempDir, `fixture.${format}`);
    const coverPath = join(tempDir, 'cover.jpg');
    await generateAudioFixture(filePath, 'aac');
    await generateCoverFixture(coverPath);

    const writer = new Writer(new AudioMetadataEmbedder({ ffmpegPath, ffprobePath }));
    await writer.write(
      filePath,
      {
        title: 'Covered Title',
        seriesName: 'Covered Series',
        seriesIndex: '5.10',
        coverBytes: await readFile(coverPath),
      },
      { dryRun: false, fieldMask: createBookWriteFieldMask() },
    );

    const streams = await probeStreams(filePath);
    const coverStream = streams.find((stream) => stream.codec_type === 'video');
    expect(coverStream).toEqual(expect.objectContaining({ codec_name: 'mjpeg' }));
    expect(coverStream?.disposition?.attached_pic).toBe(1);
    const coveredTags = await probeFormatTags(filePath);
    expect(coveredTags.show).toBe('Covered Series');
    expect(coveredTags.episode_id).toBe('5.10');

    vi.resetModules();
    const { extractAudioMetadata } = await import('../../../metadata/extractors/audio.extractor');
    const extracted = await extractAudioMetadata(filePath);
    expect(extracted.coverBytes?.length).toBeGreaterThan(0);
    expect(extracted.seriesName).toBe('Covered Series');
    expect(extracted.seriesIndex).toBe('5.10');

    await writer.write(
      filePath,
      { title: 'Retitled Covered Book', seriesName: 'Preserved Cover Series', seriesIndex: '3.5' },
      { dryRun: false, fieldMask: new Set(['title', 'seriesName', 'seriesIndex']) },
    );

    const streamsAfterTextOnlyWrite = await probeStreams(filePath);
    const preservedCoverStream = streamsAfterTextOnlyWrite.find((stream) => stream.codec_type === 'video');
    expect(preservedCoverStream).toEqual(expect.objectContaining({ codec_name: 'mjpeg' }));
    expect(preservedCoverStream?.disposition?.attached_pic).toBe(1);
    const extractedAfterTextOnlyWrite = await extractAudioMetadata(filePath);
    expect(extractedAfterTextOnlyWrite.coverBytes?.length).toBeGreaterThan(0);
    expect(extractedAfterTextOnlyWrite.seriesName).toBe('Preserved Cover Series');
    expect(extractedAfterTextOnlyWrite.seriesIndex).toBe('3.5');

    await writer.write(filePath, { seriesName: null, seriesIndex: null }, { dryRun: false, fieldMask: new Set(['seriesName', 'seriesIndex']) });

    const extractedAfterClear = await extractAudioMetadata(filePath);
    expect(extractedAfterClear.coverBytes?.length).toBeGreaterThan(0);
    expect(extractedAfterClear.seriesName).toBeNull();
    expect(extractedAfterClear.seriesIndex).toBeNull();
  });

  it.each([
    ['m4b', M4bAudioFormatWriter],
    ['m4a', M4aAudioFormatWriter],
  ] as const)('writes tags into a %s with chapters without a cover, keeping chapters and existing art', async (format, Writer) => {
    const filePath = join(tempDir, `chapters.${format}`);
    const coverPath = join(tempDir, 'cover.jpg');
    await generateCoverFixture(coverPath);
    await generateChapteredAudioFixture(filePath, coverPath);
    const artBefore = await extractArt(filePath);

    const writer = new Writer(new AudioMetadataEmbedder({ ffmpegPath, ffprobePath }));
    await expect(
      writer.write(filePath, { title: 'Chaptered Title', coverBytes: null }, { dryRun: false, fieldMask: createBookWriteFieldMask() }),
    ).resolves.toEqual(expect.objectContaining({ status: 'success' }));

    expect((await probeFormatTags(filePath)).title).toBe('Chaptered Title');
    expect(await probeChapterTitles(filePath)).toEqual(['One', 'Two']);
    expect(await extractArt(filePath)).toEqual(artBefore);
  });

  // Audiobookshelf's merge stream-copies MP3 tracks into an MP4, leaving MP3 audio the ipod muxer rejects.
  describe.each([
    ['m4b', M4bAudioFormatWriter],
    ['m4a', M4aAudioFormatWriter],
  ] as const)('a %s whose audio is MP3', (format, Writer) => {
    it('takes new tags and a replacement cover, keeping the MP3 audio and the chapters', async () => {
      const filePath = join(tempDir, `merged.${format}`);
      const coverPath = join(tempDir, 'cover.jpg');
      await generateCoverFixture(coverPath);
      await generateChapteredAudioFixture(filePath, coverPath, 'libmp3lame');

      const writer = new Writer(new AudioMetadataEmbedder({ ffmpegPath, ffprobePath }));
      await expect(
        writer.write(
          filePath,
          {
            title: 'Merged Title',
            subtitle: 'Merged Subtitle',
            seriesName: 'Merged Series',
            seriesIndex: '3',
            coverBytes: await readFile(coverPath),
          },
          { dryRun: false, fieldMask: createBookWriteFieldMask() },
        ),
      ).resolves.toEqual(expect.objectContaining({ status: 'success' }));

      const streams = await probeStreams(filePath);
      expect(streams.find((stream) => stream.codec_type === 'audio')?.codec_name).toBe('mp3');
      expect(streams.find((stream) => stream.codec_type === 'video')?.disposition?.attached_pic).toBe(1);
      expect(await probeChapterTitles(filePath)).toEqual(['One', 'Two']);

      vi.resetModules();
      const { extractAudioMetadata } = await import('../../../metadata/extractors/audio.extractor');
      const extracted = await extractAudioMetadata(filePath);
      expect(extracted).toEqual(
        expect.objectContaining({ title: 'Merged Title', subtitle: 'Merged Subtitle', seriesName: 'Merged Series', seriesIndex: '3' }),
      );
      expect(extracted.coverBytes?.length).toBeGreaterThan(0);
    });

    it('takes new tags without a cover, keeping its chapters and existing art', async () => {
      const filePath = join(tempDir, `merged.${format}`);
      const coverPath = join(tempDir, 'cover.jpg');
      await generateCoverFixture(coverPath);
      await generateChapteredAudioFixture(filePath, coverPath, 'libmp3lame');
      const artBefore = await extractArt(filePath);

      const writer = new Writer(new AudioMetadataEmbedder({ ffmpegPath, ffprobePath }));
      await expect(
        writer.write(
          filePath,
          { title: 'Tag Only', subtitle: 'Tag Only Subtitle', coverBytes: null },
          { dryRun: false, fieldMask: createBookWriteFieldMask() },
        ),
      ).resolves.toEqual(expect.objectContaining({ status: 'success' }));

      expect(await probeChapterTitles(filePath)).toEqual(['One', 'Two']);
      expect(await extractArt(filePath)).toEqual(artBefore);
      expect(await probeFormatTags(filePath)).toEqual(expect.objectContaining({ title: 'Tag Only', subtitle: 'Tag Only Subtitle' }));
    });

    it('takes new tags and a replacement cover even when ffprobe cannot read it', async () => {
      const filePath = join(tempDir, `merged.${format}`);
      const coverPath = join(tempDir, 'cover.jpg');
      await generateCoverFixture(coverPath);
      await generateChapteredAudioFixture(filePath, coverPath, 'libmp3lame');
      vi.stubEnv('FFPROBE_PATH', join(tempDir, 'missing-ffprobe'));

      const writer = new Writer(new AudioMetadataEmbedder({ ffmpegPath, ffprobePath }));
      await expect(
        writer.write(
          filePath,
          { title: 'Unprobed Title', coverBytes: await readFile(coverPath) },
          { dryRun: false, fieldMask: createBookWriteFieldMask() },
        ),
      ).resolves.toEqual(expect.objectContaining({ status: 'success' }));

      const streams = await probeStreams(filePath);
      expect(streams.find((stream) => stream.codec_type === 'audio')?.codec_name).toBe('mp3');
      expect(streams.find((stream) => stream.codec_type === 'video')?.disposition?.attached_pic).toBe(1);
      expect((await probeFormatTags(filePath)).title).toBe('Unprobed Title');
      expect(await probeChapterTitles(filePath)).toEqual(['One', 'Two']);
    });

    it('takes new tags when it carries no art at all', async () => {
      const filePath = join(tempDir, `bare.${format}`);
      await execFile(ffmpegPath, [
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=1000:duration=0.2',
        '-c:a',
        'libmp3lame',
        '-f',
        'mp4',
        filePath,
      ]);

      const writer = new Writer(new AudioMetadataEmbedder({ ffmpegPath, ffprobePath }));
      await expect(
        writer.write(filePath, { title: 'Bare Title', subtitle: 'Bare Subtitle' }, { dryRun: false, fieldMask: createBookWriteFieldMask() }),
      ).resolves.toEqual(expect.objectContaining({ status: 'success' }));

      expect(await probeFormatTags(filePath)).toEqual(expect.objectContaining({ title: 'Bare Title', subtitle: 'Bare Subtitle' }));
      expect((await probeStreams(filePath)).find((stream) => stream.codec_type === 'audio')?.codec_name).toBe('mp3');
    });
  });

  it('keeps the iTunes file type when rewriting an AAC m4b', async () => {
    const filePath = join(tempDir, 'itunes.m4b');
    const coverPath = join(tempDir, 'cover.jpg');
    await generateCoverFixture(coverPath);
    await generateChapteredAudioFixture(filePath, coverPath, 'aac');

    const writer = new M4bAudioFormatWriter(new AudioMetadataEmbedder({ ffmpegPath, ffprobePath }));
    await writer.write(
      filePath,
      { title: 'Branded', coverBytes: await readFile(coverPath) },
      { dryRun: false, fieldMask: createBookWriteFieldMask() },
    );

    expect((await probeFormatTags(filePath)).major_brand?.trim()).toBe('M4A');
  });

  async function generateChapteredAudioFixture(filePath: string, coverPath: string, audioCodec = 'aac'): Promise<void> {
    const chaptersPath = join(tempDir, 'chapters.txt');
    await writeFile(
      chaptersPath,
      ';FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=500\ntitle=One\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=500\nEND=1000\ntitle=Two\n',
    );
    await execFile(ffmpegPath, [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=1000:duration=1',
      '-i',
      coverPath,
      '-i',
      chaptersPath,
      '-map',
      '0:a',
      '-map',
      '1:v',
      '-map_metadata',
      '2',
      '-map_chapters',
      '2',
      '-c:a',
      audioCodec,
      '-b:a',
      '64k',
      '-c:v',
      'mjpeg',
      '-disposition:v:0',
      'attached_pic',
      '-f',
      'mp4',
      filePath,
    ]);
  }

  async function generateChapteredMp3Fixture(filePath: string): Promise<void> {
    const chaptersPath = join(tempDir, 'mp3-chapters.txt');
    await writeFile(
      chaptersPath,
      ';FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1500\ntitle=One\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=1500\nEND=3000\ntitle=Two\n',
    );
    await execFile(ffmpegPath, [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=1000:duration=3:sample_rate=44100',
      '-i',
      chaptersPath,
      '-map_metadata',
      '1',
      '-map_chapters',
      '1',
      '-c:a',
      'libmp3lame',
      filePath,
    ]);
  }

  async function probeChapterTitles(filePath: string): Promise<string[]> {
    return (await probeChapters(filePath)).map((chapter) => chapter.title);
  }

  async function probeChapters(filePath: string): Promise<Array<{ title: string; startMs: number; endMs: number }>> {
    const { stdout } = await execFile(ffprobePath, ['-v', 'quiet', '-print_format', 'json', '-show_chapters', filePath]);
    const parsed = JSON.parse(stdout) as {
      chapters?: Array<{ start_time: string; end_time: string; tags?: { title?: string } }>;
    };
    return (parsed.chapters ?? []).map((chapter) => ({
      title: chapter.tags?.title ?? '',
      startMs: Math.round(Number(chapter.start_time) * 1000),
      endMs: Math.round(Number(chapter.end_time) * 1000),
    }));
  }

  async function extractArt(filePath: string): Promise<string> {
    const { stdout } = await execFile(ffmpegPath, ['-v', 'error', '-i', filePath, '-map', '0:v:0', '-c', 'copy', '-f', 'image2pipe', '-'], {
      encoding: 'buffer',
    });
    return createHash('sha256').update(stdout).digest('hex');
  }

  async function generateAudioFixture(filePath: string, codec = 'libmp3lame'): Promise<void> {
    const args = ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=1000:duration=0.2', '-c:a', codec];
    if (codec === 'libmp3lame' || codec === 'aac') {
      args.push('-b:a', '64k');
    }
    args.push(filePath);
    await execFile(ffmpegPath, args);
  }

  async function generateCoverFixture(filePath: string): Promise<void> {
    await execFile(ffmpegPath, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=32x32', '-frames:v', '1', filePath]);
  }

  async function probeFormatTags(filePath: string): Promise<Record<string, string>> {
    const { stdout } = await execFile(ffprobePath, ['-v', 'quiet', '-print_format', 'json', '-show_format', filePath]);
    const parsed = JSON.parse(stdout) as { format?: { tags?: Record<string, string> } };
    return Object.fromEntries(Object.entries(parsed.format?.tags ?? {}).map(([key, value]) => [key.toLowerCase(), value]));
  }

  async function probeStreams(
    filePath: string,
  ): Promise<Array<{ codec_name?: string; codec_type?: string; disposition?: { attached_pic?: number } }>> {
    const { stdout } = await execFile(ffprobePath, ['-v', 'quiet', '-print_format', 'json', '-show_streams', filePath]);
    const parsed = JSON.parse(stdout) as { streams?: Array<{ codec_name?: string; codec_type?: string; disposition?: { attached_pic?: number } }> };
    return parsed.streams ?? [];
  }
});
