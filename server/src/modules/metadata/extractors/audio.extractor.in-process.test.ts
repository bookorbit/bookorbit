import { execFile, spawn } from 'child_process';
import { chmod, copyFile, mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { resolve, join } from 'path';
import { promisify } from 'util';
import { createRequire } from 'module';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { LyricsContentType, parseFile, TimestampFormat, TrackType, type IAudioMetadata, type ICommonTagsResult, type IFormat } from 'music-metadata';
import { extractAudioCover, extractAudioMetadata, probeAudioChapters, probeAudioFile } from './audio.extractor';

// Without ffprobe, a hand-over to it shows up as a failed read. ffmpeg still runs, but is counted.
vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  return {
    ...actual,
    execFile: vi.fn((...args: unknown[]) => (args.at(-1) as (error: Error) => void)(new Error('ffprobe is not available in this test'))),
    spawn: vi.fn(actual.spawn),
  };
});

vi.mock('music-metadata', async (importOriginal) => ({
  ...(await importOriginal<typeof import('music-metadata')>()),
  parseFile: vi.fn(),
}));

const mockParseFile = vi.mocked(parseFile);

function metadata(tags: Record<string, string> = {}, common: Partial<ICommonTagsResult> = {}, format: Partial<IFormat> = {}): IAudioMetadata {
  return {
    format: { tagTypes: [], trackInfo: [], hasAudio: true, duration: 3600, ...format },
    native: { iTunes: Object.entries(tags).map(([id, value]) => ({ id: `mdta:${id}`, value })) },
    nativeTyped: {},
    common: { ...common, getArtist: () => common.artist, getArtists: () => common.artists },
    quality: { warnings: [] },
    tracks: [],
  };
}

beforeEach(() => {
  mockParseFile.mockReset();
});

async function extract(tags: Record<string, string> = {}, common: Partial<ICommonTagsResult> = {}, format: Partial<IFormat> = {}) {
  mockParseFile.mockResolvedValue(metadata(tags, common, format));
  return extractAudioMetadata('/books/book.m4b');
}

describe('audio metadata field policies', () => {
  it.each([
    [{ albumartist: 'Author', artist: 'Author', composer: 'Narrator' }, ['Author'], ['Narrator']],
    [{ albumartist: 'Author', artist: 'Narrator' }, ['Author'], ['Narrator']],
    [{ albumartist: 'Author', artist: 'author' }, ['Author'], []],
    [{ artist: 'Author' }, ['Author'], []],
    [{ artist: 'Author', composer: 'Narrator' }, ['Author'], ['Narrator']],
    [{ album_artist: 'Author', artist: 'Narrator' }, ['Author'], ['Narrator']],
    [
      { albumartist: 'Last, First; Second / Third', composer: 'One, Two; Three / Four' },
      ['Last, First', 'Second', 'Third'],
      ['One', 'Two', 'Three', 'Four'],
    ],
    [{ albumartist: 'Author; author; Other', composer: 'Narrator; narrator' }, ['Author', 'Other'], ['Narrator']],
    [{}, [], []],
  ])('preserves authors and narrators for %j', async (tags, authors, narrators) => {
    const result = await extract(tags);
    expect(result?.authors).toEqual(authors.map((name) => ({ name, sortName: null })));
    expect(result?.narrators).toEqual(narrators);
  });

  it.each([
    ['ID3v2.4', 'TPE2', 'TPE1'],
    ['ID3v2.3', 'TPE2', 'TPE1'],
    ['ID3v2.2', 'TP2', 'TP1'],
    ['vorbis', 'ALBUMARTIST', 'ARTIST'],
    ['APEv2', 'Album Artist', 'Artist'],
    ['iTunes', 'aART', '©ART'],
    ['iTunes', 'mdta:album_artist', 'mdta:artist'],
  ])('keeps primary credits distinct from supplementary lists in %s', async (type, albumId, artistId) => {
    const combined = 'Last, First & Second';
    const input = metadata(
      {},
      {
        albumArtist: combined,
        albumArtists: [combined, 'Last, First', 'Second'],
        artist: combined,
        artists: ['Last, First', 'Second'],
      },
    );
    input.native = {
      [type]: [
        { id: albumId, value: combined },
        { id: artistId, value: combined },
      ],
    };
    mockParseFile.mockResolvedValue(input);
    expect(await extractAudioMetadata('/books/book')).toMatchObject({ authors: [{ name: combined }], narrators: [] });
  });

  it('preserves repeated primary author and narrator tags without alias enrichment', async () => {
    const input = metadata(
      {},
      {
        albumArtist: 'First Author',
        albumArtists: ['First Author', 'Second Author', 'Alias Author'],
        artist: 'First Reader',
        artists: ['First Reader', 'Second Reader', 'Alias Reader'],
      },
    );
    input.native = {
      vorbis: [
        { id: 'ALBUMARTIST', value: 'First Author' },
        { id: 'ALBUMARTIST', value: 'Second Author' },
        { id: 'ALBUMARTIST', value: 'first author' },
        { id: 'ARTIST', value: 'First Reader' },
        { id: 'ARTIST', value: 'Second Reader' },
      ],
    };
    mockParseFile.mockResolvedValue(input);
    expect(await extractAudioMetadata('/books/book')).toMatchObject({
      authors: [{ name: 'First Author' }, { name: 'Second Author' }],
      narrators: ['First Reader', 'Second Reader'],
    });
  });

  it('uses supplementary credits when the preferred source has no primary tags', async () => {
    const input = metadata({}, { artist: 'First & Second', artists: ['First', 'Second'] });
    input.native = {
      ID3v1: [{ id: 'artist', value: 'Old Artist' }],
      'ID3v2.3': [
        { id: 'TXXX:Artists', value: 'First' },
        { id: 'TXXX:Artists', value: 'Second' },
      ],
    };
    mockParseFile.mockResolvedValue(input);
    expect(await extractAudioMetadata('/books/book')).toMatchObject({ authors: [{ name: 'First' }, { name: 'Second' }], narrators: [] });
  });

  it('retains literal common credits when native fields are unrecognized', async () => {
    const combined = 'Last, First & Second';
    const input = metadata(
      {},
      {
        albumArtist: combined,
        albumArtists: ['Last, First', 'Second'],
        artist: combined,
        artists: ['Last, First', 'Second'],
      },
    );
    input.native = {
      asf: [
        { id: 'WM/AlbumArtist', value: combined },
        { id: 'Author', value: combined },
      ],
    };
    mockParseFile.mockResolvedValue(input);
    expect(await extractAudioMetadata('/books/book')).toMatchObject({ authors: [{ name: combined }], narrators: [] });
  });

  it('uses supplementary MP4 artist lists when no primary credit exists', async () => {
    const input = metadata({}, { artist: 'First & Second', artists: ['First', 'Second'] });
    input.native = {
      iTunes: [
        { id: '----:com.apple.iTunes:ARTISTS', value: 'First' },
        { id: '----:com.apple.iTunes:ARTISTS', value: 'Second' },
      ],
    };
    mockParseFile.mockResolvedValue(input);
    expect(await extractAudioMetadata('/books/book')).toMatchObject({ authors: [{ name: 'First' }, { name: 'Second' }], narrators: [] });
  });

  it('keeps primary person source precedence and composer priority', async () => {
    const input = metadata({}, { composers: ['Composer Reader'] });
    input.native = {
      ID3v1: [{ id: 'artist', value: 'Old Reader' }],
      'ID3v2.3': [
        { id: 'TPE2', value: 'ID3 Author' },
        { id: 'TPE1', value: 'ID3 Reader' },
      ],
      vorbis: [
        { id: 'ALBUMARTIST', value: 'Vorbis Author' },
        { id: 'ARTIST', value: 'Vorbis Reader' },
      ],
      APEv2: [
        { id: 'Album Artist', value: 'APE Author' },
        { id: 'Artist', value: 'APE Reader' },
      ],
    };
    mockParseFile.mockResolvedValue(input);
    expect(await extractAudioMetadata('/books/book')).toMatchObject({ authors: [{ name: 'APE Author' }], narrators: ['Composer Reader'] });
  });

  it('reads normalized common tags, including repeated people', async () => {
    const result = await extract(
      {},
      {
        title: 'Track',
        album: 'Book',
        albumArtists: ['Author', 'Other'],
        artists: ['Reader'],
        composers: ['Narrator', 'Second'],
        labels: ['Publisher'],
        subtitles: ['Subtitle'],
        date: '2024-02-03',
        description: ['Description'],
        language: 'eng',
        genres: ['Fantasy', 'Adventure'],
        asin: 'B000TEST',
      },
    );
    expect(result).toMatchObject({
      title: 'Book',
      authors: [{ name: 'Author' }, { name: 'Other' }],
      narrators: ['Narrator', 'Second'],
      publisher: 'Publisher',
      subtitle: 'Subtitle',
      publishedDate: '2024-02-03',
      publishedYear: 2024,
      description: 'Description',
      language: 'eng',
      genres: ['Fantasy', 'Adventure'],
      audibleId: 'B000TEST',
    });
  });

  it.each([
    [{ album: 'Book', title: 'Track' }, 'Book'],
    [{ album: ' ', title: 'Track' }, 'Track'],
    [{ title: 'Track' }, 'Track'],
    [{}, null],
  ])('selects book title for %j', async (tags, title) => {
    expect((await extract(tags))?.title).toBe(title);
  });

  it.each([
    [{ series: 'Custom', show: 'Native', 'series-part': '4.5', episode_id: '9' }, 'Custom', '4.5'],
    [{ show: 'Native', episode_id: '9' }, 'Native', '9'],
    [{ series: 'Custom', series_part: '1.5' }, 'Custom', '1.5'],
    [{ series: 'Custom', seriespart: '2' }, 'Custom', '2'],
    [{ series: 'Custom', part: '3' }, 'Custom', '3'],
  ])('preserves series alias precedence for %j', async (tags, seriesName, seriesIndex) => {
    expect(await extract(tags)).toMatchObject({ seriesName, seriesIndex });
  });

  it.each(['mdta:', '----:com.apple.iTunes:', 'TXXX:', ''])('reads custom tags from %s keys', async (prefix) => {
    const input = metadata();
    input.native = {
      iTunes: Object.entries({
        SERIES: 'Series',
        'SERIES-PART': '1.5',
        PUBLISHER: 'Publisher',
        SUBTITLE: 'Subtitle',
        AUDIBLE_ASIN: 'B000TEST',
        LIBROFM_ISBN: '9780000000000',
      }).map(([id, value]) => ({ id: prefix + id, value })),
    };
    mockParseFile.mockResolvedValue(input);
    expect(await extractAudioMetadata('/books/book')).toMatchObject({
      seriesName: 'Series',
      seriesIndex: '1.5',
      publisher: 'Publisher',
      subtitle: 'Subtitle',
      audibleId: 'B000TEST',
      librofmId: '9780000000000',
    });
  });

  it('keeps parser source precedence and repeated standard values', async () => {
    const input = metadata({}, { title: 'ID3v2 title', artist: 'First', artists: ['First', 'Second'] });
    input.native = {
      'ID3v2.3': [
        { id: 'TPE1', value: 'First' },
        { id: 'TPE1', value: 'Second' },
      ],
      ID3v1: [
        { id: 'title', value: 'Old title' },
        { id: 'artist', value: 'First' },
      ],
    };
    mockParseFile.mockResolvedValue(input);
    expect(await extractAudioMetadata('/books/book')).toMatchObject({ title: 'ID3v2 title', authors: [{ name: 'First' }, { name: 'Second' }] });
  });

  it('keeps every genre when a tagger writes one tag per genre', async () => {
    const input = metadata({}, { genres: ['Fantasy'] });
    input.native = {
      iTunes: [
        { id: '©gen', value: 'Fantasy' },
        { id: '----:com.apple.iTunes:GENRE', value: 'Science Fiction' },
        { id: '----:com.apple.iTunes:GENRE', value: 'fantasy' },
        { id: '----:com.apple.iTunes:GENRE', value: 'Adventure' },
      ],
    };
    mockParseFile.mockResolvedValue(input);
    expect((await extractAudioMetadata('/books/book'))?.genres).toEqual(['Fantasy', 'Science Fiction', 'Adventure']);
  });

  it('prefers ASIN over its alternate and keeps genre splitting', async () => {
    expect(await extract({ asin: 'Primary', audible_asin: 'Alternate', genre: 'Fantasy; Fantasy; Adventure' })).toMatchObject({
      audibleId: 'Primary',
      genres: ['Fantasy', 'Adventure'],
    });
  });

  it.each(['comment', 'description', 'lyrics', 'synopsis'])('selects the longest description including %s', async (key) => {
    expect((await extract({ comment: 'Short', [key]: 'A longer description' }))?.description).toBe('A longer description');
  });

  it('selects the longest text across normalized description fields', async () => {
    expect(
      (
        await extract(
          {},
          {
            comments: [{ text: 'Short' }],
            description: ['Medium text'],
            lyrics: [
              {
                text: 'A much longer description',
                contentType: LyricsContentType.lyrics,
                timeStampFormat: TimestampFormat.notSynchronized,
                syncText: [],
              },
            ],
            longDescription: 'Synopsis',
          },
        )
      )?.description,
    ).toBe('A much longer description');
  });

  it.each([
    ['2024-02-03', '2024-02-03', 2024],
    ['2024', null, 2024],
    ['unknown', null, null],
  ])('preserves publication date precision for %s', async (date, publishedDate, publishedYear) => {
    expect(await extract({ date })).toMatchObject({ publishedDate, publishedYear });
  });

  it('uses common year when no date is available', async () => {
    expect((await extract({}, { year: 2024 }))?.publishedYear).toBe(2024);
  });

  it.each([
    ['a release date', { releaseDate: '2020-06-29T00:00:00.000Z' }, '2020-06-29', 2020],
    ['a recording date', { recordingDate: '2017-01-16' }, '2017-01-16', 2017],
    ['the explicit date before a separate release year', { date: '2019-05-01', releaseDate: '1998' }, '2019-05-01', 2019],
    ['the general date when the release date is blank', { date: '2021-03-04', releaseDate: ' ' }, '2021-03-04', 2021],
    ['the general date before a recording date', { date: '2021-03-04', recordingDate: '2017-01-16' }, '2021-03-04', 2021],
    ['a release year before a recording date', { year: 2024, recordingDate: '2017-01-16' }, null, 2024],
  ])('uses %s as the publication date', async (_source, common, publishedDate, publishedYear) => {
    expect(await extract({}, common)).toMatchObject({ publishedDate, publishedYear });
  });

  it.each([
    ['an ID3v2.4 tag, which maps the recording time to date, by its release date', ['ID3v2.4'], '2021-03-02'],
    ['an ID3v2.4 tag with an ID3v1 footer by its release date', ['ID3v2.4', 'ID3v1'], '2021-03-02'],
    ['an ID3v2.3 tag by its date', ['ID3v2.3'], '2019-05-01'],
    ['Vorbis comments by their date', ['vorbis'], '2019-05-01'],
    ['an ID3v2.4 tag in front of Vorbis comments by the date, as the release date may be a Vorbis one', ['ID3v2.4', 'vorbis'], '2019-05-01'],
  ])('dates %s', async (_case, tagTypes, publishedDate) => {
    const input = metadata({}, { date: '2019-05-01', releaseDate: '2021-03-02' });
    input.format.tagTypes = tagTypes as IFormat['tagTypes'];
    mockParseFile.mockResolvedValue(input);
    expect(await extractAudioMetadata('/books/book.mp3')).toMatchObject({ publishedDate });
  });

  it('takes the language of the audio track when no tag names one', async () => {
    const result = await extract(
      { language: 'und' },
      {},
      {
        trackInfo: [
          { type: TrackType.video, language: 'deu' },
          { type: TrackType.audio, language: 'fra' },
        ],
      },
    );
    expect(result?.language).toBe('fra');
  });

  it('prefers the language tag over the language of the audio track', async () => {
    const result = await extract({ language: 'nld' }, {}, { trackInfo: [{ type: TrackType.audio, language: 'eng' }] });
    expect(result?.language).toBe('nld');
  });

  it('takes the series index from the episode number of an MP4', async () => {
    expect((await extract({}, { tvEpisode: 3 }))?.seriesIndex).toBe('3');
  });

  it('ignores an undetermined audio track language', async () => {
    const result = await extract({}, {}, { trackInfo: [{ type: TrackType.audio, language: 'und' }] });
    expect(result?.language).toBeNull();
  });

  it('returns null for unknown language placeholders', async () => {
    expect((await extract({ language: 'unknown' }))?.language).toBeNull();
  });
});

describe('duration and chapter reads', () => {
  it('retains container duration rather than decoder padding', async () => {
    expect((await extract({}, {}, { duration: 1.274, containerDuration: 1.25 }))?.durationSeconds).toBe(1);
  });

  it.each([
    [119.994, 120],
    [7200.4, 7200],
    [undefined, null],
    [0, null],
    [Number.NaN, null],
    [Number.POSITIVE_INFINITY, null],
    [-1, null],
    [8 * 24 * 60 * 60, null],
  ])('reads a length of %s seconds as %s, leaving any other to ffprobe', async (duration, durationSeconds) => {
    const result = await extract({}, {}, { duration });
    expect(result === null ? null : result.durationSeconds).toBe(durationSeconds);
  });

  it('converts chapter time scales, and names an untitled ID3v2 chapter after its element ID, as ffprobe does', async () => {
    const result = await extract(
      {},
      {},
      {
        duration: 119.994,
        chapters: [
          { title: 'First', start: 0, timeScale: 1000 },
          { title: 'Second', start: 66150, timeScale: 44100 },
          { id: 'ch2', title: '', start: 2 },
          { title: '', start: 3000, timeScale: 1000 },
        ],
      },
    );
    expect(result?.chapters).toEqual([
      { title: 'First', startMs: 0 },
      { title: 'Second', startMs: 1500 },
      { title: 'ch2', startMs: 2000 },
      { title: '', startMs: 3000 },
    ]);
  });

  it.each([
    [
      'out of order',
      [
        { title: 'Two', start: 2 },
        { title: 'One', start: 1 },
      ],
    ],
    ['past the end', [{ title: 'Late', start: 200 }]],
    ['not a number', [{ title: 'Broken', start: Number.NaN }]],
    ['cut off at the chapter cap', Array.from({ length: 1000 }, (_, index) => ({ title: `Chapter ${index}`, start: index / 10 }))],
  ])('leaves a chapter table %s to ffprobe', async (_case, chapters) => {
    expect(await extract({}, {}, { duration: 119.994, chapters })).toBeNull();
  });

  it('asks for length, chapters and covers in one read, and for no covers when the cover is not wanted', async () => {
    mockParseFile.mockResolvedValue(metadata());
    await extractAudioMetadata('/books/book');
    expect(mockParseFile).toHaveBeenLastCalledWith(
      '/books/book',
      expect.objectContaining({ duration: true, estimateDuration: true, includeChapters: true, maxChapterCount: 1000, skipCovers: false }),
    );
    await extractAudioMetadata('/books/book', { cover: false });
    expect(mockParseFile).toHaveBeenLastCalledWith('/books/book', expect.objectContaining({ skipCovers: true }));
  });
});

describe('embedded pictures and failures', () => {
  it('selects the front cover and returns its original PNG bytes', async () => {
    const picture = Uint8Array.from(
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWNgYGAAAAAEAAGjChXjAAAAAElFTkSuQmCC',
        'base64',
      ),
    );
    await extract(
      {},
      {
        picture: [
          { type: 'Cover (back)', format: 'image/jpeg', data: Uint8Array.of(1) },
          { type: 'Cover (front)', format: 'image/png', data: picture },
        ],
      },
    );
    const cover = await extractAudioCover('/books/book');
    expect(cover).toEqual(Buffer.from(picture));
    picture[0] = 0;
    expect(cover?.[0]).toBe(137);
    expect(mockParseFile).toHaveBeenLastCalledWith('/books/book', expect.objectContaining({ duration: false }));
  });

  it('converts TIFF to JPEG for both full and cover-only reads', async () => {
    const data = await sharp({ create: { width: 64, height: 48, channels: 3, background: 'red' } })
      .tiff()
      .toBuffer();
    const result = await extract({}, { picture: [{ format: 'image/tiff', data }] });
    for (const bytes of [result?.coverBytes, await extractAudioCover('/books/book')]) {
      expect(bytes).toBeTruthy();
      expect(await sharp(bytes!).metadata()).toMatchObject({ format: 'jpeg', width: 64, height: 48 });
    }
  });

  it('does not pass a truncated JPEG on as the cover', async () => {
    const jpeg = await sharp({ create: { width: 300, height: 300, channels: 3, background: '#123456' } })
      .jpeg()
      .toBuffer();
    const truncated = Uint8Array.from(jpeg.subarray(0, Math.floor(jpeg.length / 2)));
    const result = await extract({ title: 'Book' }, { picture: [{ format: 'image/jpeg', data: truncated }] });
    expect(result?.title).toBe('Book');
    expect(result?.coverBytes).not.toEqual(Buffer.from(truncated));
  });

  it.each([0, 32 * 1024 * 1024 + 1])('rejects a cover of %s bytes without losing other metadata', async (length) => {
    const result = await extract({ title: 'Book' }, { picture: [{ format: 'image/jpeg', data: new Uint8Array(length) }] });
    expect(result?.title).toBe('Book');
    expect(result?.coverBytes).toBeNull();
  });

  it('returns null for malformed artwork without discarding the tags', async () => {
    expect(await extract({ title: 'Book' }, { picture: [{ format: 'image/png', data: Uint8Array.of(1, 2) }] })).toMatchObject({
      title: 'Book',
      coverBytes: null,
    });
  });

  it('returns null for absent covers', async () => {
    mockParseFile.mockResolvedValue(metadata());
    expect(await extractAudioCover('/books/book')).toBeNull();
  });

  it('distinguishes unreadable files from untagged audio', async () => {
    expect(await extract()).toMatchObject({ title: null, authors: [], narrators: [], chapters: [], coverBytes: null });
    mockParseFile.mockRejectedValue(new Error('Unreadable input'));
    await expect(extractAudioMetadata('/books/book')).resolves.toBeNull();
    await expect(extractAudioCover('/books/book')).resolves.toBeNull();
    await expect(probeAudioFile('/books/book')).resolves.toBeNull();
    await expect(probeAudioChapters('/books/book')).resolves.toEqual({ chapters: [], durationMs: null });
  });

  it('rejects a container without audio', async () => {
    expect(await extract({}, {}, { hasAudio: false })).toBeNull();
  });
});

const exec = async (file: string, args: string[]) => {
  const actual = await vi.importActual<typeof import('child_process')>('child_process');
  return promisify(actual.execFile)(file, args);
};
const fixture = (name: string) => resolve(__dirname, '../../../../test/fixtures/audio', name);

describe('real audio metadata', () => {
  beforeEach(async () => {
    const actual = await vi.importActual<typeof import('music-metadata')>('music-metadata');
    mockParseFile.mockImplementation(actual.parseFile);
  });

  it.each(['person-tags-primary.mp3', 'person-tags-primary.flac'])('retains primary combined credits in %s', async (name) => {
    expect(await extractAudioMetadata(fixture(name))).toMatchObject({
      authors: [{ name: 'Last, First & Second', sortName: null }],
      narrators: [],
    });
  });

  it('retains repeated primary author and narrator tags in playable FLAC', async () => {
    expect(await extractAudioMetadata(fixture('person-tags-repeated.flac'))).toMatchObject({
      authors: [{ name: 'First Author' }, { name: 'Second Author' }],
      narrators: ['First Reader', 'Second Reader'],
    });
  });

  it('reads the chapters of a FLAC cue sheet, from index 1 of each audio track, without ffprobe', async () => {
    const file = join(dir, 'cue.flac');
    const flac = await readFile(fixture('person-tags-repeated.flac'));
    // 8 kHz, 800 samples: track 1 at 0, track 2 with a pre-gap until 400 samples (50 ms), a data track, the lead-out at the end.
    const tracks: [number: number, offset: number, indexes: [number, number][], isData?: boolean][] = [
      [1, 0, [[1, 0]]],
      [
        2,
        200,
        [
          [0, 0],
          [1, 200],
        ],
      ],
      [3, 600, [[1, 0]], true],
      [170, 800, []],
    ];
    const header = Buffer.alloc(396);
    header[136] = 0x80;
    header[395] = tracks.length;
    const payload = Buffer.concat([
      header,
      ...tracks.flatMap(([number, offset, indexes, isData]) => {
        const track = Buffer.alloc(36);
        track.writeBigUInt64BE(BigInt(offset), 0);
        track[8] = number;
        track[21] = isData ? 0x80 : 0;
        track[35] = indexes.length;
        return [
          track,
          ...indexes.map(([indexNumber, indexOffset]) => {
            const index = Buffer.alloc(12);
            index.writeBigUInt64BE(BigInt(indexOffset), 0);
            index[8] = indexNumber;
            return index;
          }),
        ];
      }),
    ]);
    const block = Buffer.concat([Buffer.from([5, 0, 0, 0]), payload]);
    block.writeUIntBE(payload.length, 1, 3);
    const streamInfoEnd = 8 + flac.readUIntBE(5, 3);
    await writeFile(file, Buffer.concat([flac.subarray(0, streamInfoEnd), block, flac.subarray(streamInfoEnd)]));
    vi.mocked(execFile).mockClear();
    const chapters = [
      { title: '', startMs: 0 },
      { title: '', startMs: 50 },
    ];

    expect(await extractAudioMetadata(file)).toMatchObject({ chapters, authors: [{ name: 'First Author' }, { name: 'Second Author' }] });
    expect((await probeAudioFile(file, 'builtin'))?.chapters).toEqual(chapters);
    expect(vi.mocked(execFile)).not.toHaveBeenCalled();
  });

  // Cut from the LibriVox recording of The Happy Prince and Other Tales (public domain): the opening of each story.
  const happyPrinceTags = {
    title: 'The Happy Prince and Other Tales',
    subtitle: 'Five stories for children',
    authors: [{ name: 'Oscar Wilde', sortName: null }],
    narrators: ['Phil Chenevert'],
    publisher: 'LibriVox',
    publishedDate: '2014-11-08',
    publishedYear: 2014,
    description: expect.stringMatching(/^A collection of five stories by Oscar Wilde/),
    seriesName: 'Fairy Tales of Oscar Wilde',
    seriesIndex: '1',
    genres: ['Fairy Tales'],
    language: 'eng',
  };
  const happyPrinceChapters = (secondsEach: number) =>
    ['The Happy Prince', 'The Nightingale and the Rose', 'The Selfish Giant', 'The Devoted Friend', 'The Remarkable Rocket'].map((title, index) => ({
      title,
      startMs: index * secondsEach * 1000,
    }));

  it.each([
    // 6 s of each story as VBR without a Xing header, tagged as ID3v2.3; ffprobe estimates 29.07 s from the file size.
    // A full decode: 1151 frames of 576 samples at 22.05 kHz.
    ['a VBR MP3 without a Xing header', 'vbr-without-header.mp3', (1151 * 576 * 1000) / 22_050, 6],
    // 2 s of each story written to a pipe, so that STREAMINFO states 0 samples; ffprobe states no length.
    // A full decode: 80,000 samples at 8 kHz.
    ['a FLAC without a sample count', 'flac-without-sample-count.flac', (80_000 * 1000) / 8000, 2],
    // 2 s of each story as AAC, with the cover only as a track of JPEG images, not as a covr atom.
    // A full decode: 220,500 samples at 22.05 kHz.
    ['an M4B with its cover as a track of JPEG images', 'cover-image-track.m4b', (220_500 * 1000) / 22_050, 2],
  ])('reads the length, tags, chapters and cover of %s without ffprobe or ffmpeg', async (_case, name, exactMs, secondsEach) => {
    const file = fixture(name);
    const toleranceMs = 500;
    const chapters = happyPrinceChapters(secondsEach);
    vi.mocked(execFile).mockClear();
    vi.mocked(spawn).mockClear();

    const result = await extractAudioMetadata(file);
    expect(result).toMatchObject({ ...happyPrinceTags, durationSeconds: Math.round(exactMs / 1000), chapters });
    // The same generated 5,218-byte JPEG in each file, kept as stored.
    expect(result?.coverBytes?.length).toBe(5218);
    const probe = await probeAudioFile(file, 'builtin');
    expect(probe).toMatchObject({ durationSeconds: Math.round(exactMs / 1000), chapters });
    expect(Math.abs(probe!.durationMs! - exactMs)).toBeLessThanOrEqual(toleranceMs);
    expect(vi.mocked(execFile)).not.toHaveBeenCalled();
    expect(vi.mocked(spawn)).not.toHaveBeenCalled();
  });

  it('reads ID3v2 chapter starts in seconds and names untitled chapters after their element ID', async () => {
    expect((await extractAudioMetadata(fixture('id3v2.3-untitled-chapters.mp3')))?.chapters).toEqual([
      { title: 'bare', startMs: 0 },
      { title: 'url', startMs: 250 },
      { title: 'empty', startMs: 500 },
      { title: 'Named chapter', startMs: 750 },
    ]);
  });

  it('leaves ID3v2 chapters stored out of order to ffprobe', async () => {
    vi.mocked(execFile).mockClear();
    expect(await extractAudioMetadata(fixture('id3v2.4-untitled-chapters.mp3'))).toBeNull();
    expect(vi.mocked(execFile)).toHaveBeenCalled();
  });

  it('keeps the comments of an MP4 chapter track out of the description', async () => {
    expect(await extractAudioMetadata(fixture('chapter-track-comments.m4b'))).toMatchObject({
      description: 'Blurb',
      chapters: [
        { title: 'Chapter 1', startMs: 0 },
        { title: 'Chapter 10', startMs: 1000 },
      ],
    });
  });

  it('keeps every genre of an MP4 file with one tag per genre', async () => {
    expect((await extractAudioMetadata(fixture('genre-repeated.m4b')))?.genres).toEqual(['Fantasy', 'Science Fiction']);
  });
  it('reads indexed mdta fields with the published music-metadata package', async () => {
    expect(await extractAudioMetadata(fixture('mdta-tags.m4b'))).toMatchObject({
      title: 'Metadata Audiobook',
      authors: [{ name: 'Sample Author', sortName: null }],
      narrators: ['Sample Narrator'],
      publisher: 'Sample Publisher',
      subtitle: 'A playable regression sample',
      publishedDate: '2024-02-03',
      publishedYear: 2024,
      description: 'An original generated tone for MP4 metadata regression testing.',
      seriesName: 'Sample Series',
      seriesIndex: '4.5',
      audibleId: 'B000TEST',
      librofmId: '9780000000000',
    });
  });

  it.each(['chapters-nero.m4b', 'chapters-trailing.m4b'])('reads chapters from %s', async (name) => {
    expect((await probeAudioChapters(fixture(name), 'builtin')).chapters).toEqual([
      { title: 'Opening Credits', startMs: 0 },
      { title: 'Chapter 1', startMs: 3000 },
      { title: 'Chapter 2', startMs: 7000 },
    ]);
    expect((await extractAudioMetadata(fixture(name)))?.chapters).toHaveLength(3);
  });

  let dir: string;
  let ffmpeg: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'bookorbit-audio-metadata-'));
    const requirePackage = createRequire(__filename);
    const installer = requirePackage('@ffmpeg-installer/ffmpeg') as { path: string };
    ffmpeg = join(dir, 'ffmpeg');
    await copyFile(installer.path, ffmpeg);
    await chmod(ffmpeg, 0o755);
  });
  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it.each([
    ['mp3', 'libmp3lame'],
    ['flac', 'flac'],
    ['ogg', 'libvorbis'],
    ['opus', 'libopus'],
    ['m4a', 'aac'],
  ])('reads common tags from a playable %s file', async (extension, codec) => {
    const file = join(dir, `tagged.${extension}`);
    await exec(ffmpeg, [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=1.25',
      '-c:a',
      codec,
      '-metadata',
      'title=Track',
      '-metadata',
      'album=Book',
      '-metadata',
      'artist=Author',
      '-metadata',
      'composer=Narrator',
      '-metadata',
      'genre=Fiction',
      file,
    ]);
    expect(await extractAudioMetadata(file)).toMatchObject({
      title: 'Book',
      authors: [{ name: 'Author', sortName: null }],
      narrators: ['Narrator'],
      genres: ['Fiction'],
      durationSeconds: 1,
    });
    expect((await probeAudioFile(file, 'builtin'))?.durationSeconds).toBe(1);
  });

  it('extracts original PNG artwork from MP3 without encoding it as JPEG', async () => {
    const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#123456' } })
      .png()
      .toBuffer();
    const pngPath = join(dir, 'cover.png');
    const file = join(dir, 'cover.mp3');
    await writeFile(pngPath, png);
    await exec(ffmpeg, [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=1.25',
      '-i',
      pngPath,
      '-map',
      '0:a',
      '-map',
      '1:v',
      '-c:a',
      'libmp3lame',
      '-c:v',
      'copy',
      '-id3v2_version',
      '3',
      '-metadata:s:v',
      'comment=Cover (front)',
      file,
    ]);
    expect(await extractAudioCover(file)).toEqual(png);
    expect((await extractAudioMetadata(file))?.coverBytes).toEqual(png);
  });
});
