import type { Mock } from 'vitest';

import {
  AudioFormatWriter,
  FlacAudioFormatWriter,
  M4aAudioFormatWriter,
  M4bAudioFormatWriter,
  Mp3AudioFormatWriter,
  testing,
} from './audio-format-writer';
import { AudioMetadataEmbedder } from './audio-metadata-embedder';

describe('AudioFormatWriter', () => {
  function makeWriter(format = 'm4b') {
    const embedder = { embedMetadata: vi.fn().mockResolvedValue(undefined) } as unknown as AudioMetadataEmbedder;
    const writer = new AudioFormatWriter(format as never, embedder);
    return { writer, embedder };
  }

  it('returns skipped when no managed audio metadata is present', async () => {
    const { writer, embedder } = makeWriter();

    await expect(writer.write('/books/audio/book.m4b', {}, { dryRun: false, fieldMask: new Set(['coverBytes']) })).resolves.toEqual(
      expect.objectContaining({ status: 'skipped', fieldsWritten: [], reason: 'no audio metadata to write' }),
    );

    expect(embedder.embedMetadata).not.toHaveBeenCalled();
  });

  it('returns skipped for dry-run without mutating the file', async () => {
    const { writer, embedder } = makeWriter();

    const result = await writer.write(
      '/books/audio/book.m4b',
      { title: 'Book', coverBytes: Buffer.from('cover') },
      { dryRun: true, fieldMask: new Set(['title', 'coverBytes']) },
    );

    expect(result).toEqual(expect.objectContaining({ status: 'skipped', fieldsWritten: ['title', 'coverBytes'], reason: 'dry-run' }));
    expect(embedder.embedMetadata).not.toHaveBeenCalled();
  });

  it.each([
    [['publishedYear', 'publishedDate'] as const, 'month' as const, '1928-07'],
    [['publishedDate'] as const, 'month' as const, '1928-07'],
    [['publishedYear', 'publishedDate'] as const, 'day' as const, '1928-07-01'],
  ])('writes the date of %o known to the %s as %s', async (fields, publishedDatePrecision, date) => {
    const { writer, embedder } = makeWriter('mp3');

    await writer.write(
      '/books/audio/issue.mp3',
      { publishedDate: '1928-07-01', publishedDatePrecision, publishedYear: 1928 },
      { dryRun: false, fieldMask: new Set(fields) },
    );

    const written = JSON.stringify((embedder.embedMetadata as Mock).mock.calls[0]);
    expect(written).toContain(`"${date}"`);
    if (publishedDatePrecision === 'month') expect(written).not.toContain('1928-07-01');
  });

  it('embeds modern audiobook tags and returns success', async () => {
    const { writer, embedder } = makeWriter('mp3');
    const coverBytes = Buffer.from('cover');

    const result = await writer.write(
      '/books/audio/book.mp3',
      {
        title: 'Dune',
        subtitle: 'Book One',
        authors: [{ name: 'Frank Herbert', sortName: null }],
        narrators: ['Scott Brick'],
        publisher: 'Macmillan Audio',
        publishedYear: 2006,
        description: 'An epic sci-fi audiobook',
        genres: ['Science Fiction', 'Adventure'],
        language: 'eng',
        seriesName: 'Dune',
        seriesIndex: '1',
        audibleId: 'B000R34YKC',
        librofmId: '9781234567890',
        coverBytes,
      },
      {
        dryRun: false,
        fieldMask: new Set([
          'title',
          'subtitle',
          'authors',
          'narrators',
          'publisher',
          'publishedYear',
          'description',
          'genres',
          'language',
          'seriesName',
          'seriesIndex',
          'audibleId',
          'librofmId',
          'coverBytes',
        ]),
      },
    );

    expect(result).toEqual(
      expect.objectContaining({
        status: 'success',
        fieldsWritten: [
          'title',
          'subtitle',
          'authors',
          'narrators',
          'publishedYear',
          'publisher',
          'description',
          'genres',
          'language',
          'seriesName',
          'seriesIndex',
          'audibleId',
          'librofmId',
          'coverBytes',
        ],
      }),
    );
    expect(embedder.embedMetadata).toHaveBeenCalledWith(
      '/books/audio/book.mp3',
      'mp3',
      expect.objectContaining({
        coverBytes,
        metadata: expect.arrayContaining([
          { key: 'album', value: 'Dune' },
          { key: 'title', value: 'Dune' },
          { key: 'subtitle', value: 'Book One' },
          { key: 'album_artist', value: 'Frank Herbert' },
          { key: 'albumartist', value: 'Frank Herbert' },
          { key: 'artist', value: 'Frank Herbert' },
          { key: 'composer', value: 'Scott Brick' },
          { key: 'publisher', value: 'Macmillan Audio' },
          { key: 'date', value: '2006' },
          { key: 'year', value: '2006' },
          { key: 'description', value: 'An epic sci-fi audiobook' },
          { key: 'comment', value: 'An epic sci-fi audiobook' },
          { key: 'genre', value: 'Science Fiction; Adventure' },
          { key: 'language', value: 'eng' },
          { key: 'language', value: 'eng', specifier: 's:a:0' },
          { key: 'series', value: 'Dune' },
          { key: 'series-part', value: '1' },
          { key: 'asin', value: 'B000R34YKC' },
          { key: 'audible_asin', value: 'B000R34YKC' },
          { key: 'librofm_isbn', value: '9781234567890' },
        ]),
      }),
    );
  });

  it('writes multi-track title and track number from target context', async () => {
    const { writer, embedder } = makeWriter('m4a');

    const result = await writer.write(
      '/books/audio/01.mp3',
      { title: 'Book', authors: [{ name: 'Author', sortName: null }] },
      {
        dryRun: false,
        fieldMask: new Set(['title', 'authors']),
        isMultiTrackAudio: true,
        trackNumber: 2,
        trackTotal: 3,
        trackTitle: 'Disc 1 - Track 02',
      },
    );

    expect(result.fieldsWritten).toEqual(['title', 'authors', 'track']);
    expect(embedder.embedMetadata).toHaveBeenCalledWith(
      '/books/audio/01.mp3',
      'm4a',
      expect.objectContaining({
        coverBytes: null,
        metadata: expect.arrayContaining([
          { key: 'album', value: 'Book' },
          { key: 'title', value: 'Disc 1 - Track 02' },
          { key: 'track', value: '2/3' },
        ]),
      }),
    );
  });

  it('preserves existing cover when cover bytes are unavailable', async () => {
    const { writer, embedder } = makeWriter('flac');

    await writer.write('/books/audio/book.flac', { title: 'Book', coverBytes: null }, { dryRun: false, fieldMask: new Set(['title', 'coverBytes']) });

    expect(embedder.embedMetadata).toHaveBeenCalledWith('/books/audio/book.flac', 'flac', expect.objectContaining({ coverBytes: null }));
  });

  it('writes only the chapters when a chapter write passes them with an empty field mask', async () => {
    const { writer, embedder } = makeWriter('m4b');
    const chapters = [
      { title: 'One', startMs: 0, endMs: 1_000 },
      { title: 'Two', startMs: 1_000, endMs: 2_000 },
    ];

    const result = await writer.write('/books/audio/Part 1.m4b', {}, { dryRun: false, fieldMask: new Set(), chapters });

    expect(result).toEqual(expect.objectContaining({ status: 'success', fieldsWritten: ['chapters'] }));
    expect(embedder.embedMetadata).toHaveBeenCalledWith('/books/audio/Part 1.m4b', 'm4b', { coverBytes: null, metadata: [], chapters });
  });

  it('lists the chapters after the tags written alongside them', async () => {
    const { writer } = makeWriter('mp3');

    const result = await writer.write(
      '/books/audio/book.mp3',
      { title: 'Dune' },
      { dryRun: false, fieldMask: new Set(['title']), chapters: [{ title: 'One', startMs: 0, endMs: 1_000 }] },
    );

    expect(result.fieldsWritten).toEqual(['title', 'chapters']);
  });

  it('reports chapters for a dry run without touching the file', async () => {
    const { writer, embedder } = makeWriter('m4b');

    const result = await writer.write('/books/audio/book.m4b', {}, { dryRun: true, fieldMask: new Set(), chapters: [] });

    expect(result).toEqual(expect.objectContaining({ status: 'skipped', reason: 'dry-run', fieldsWritten: ['chapters'] }));
    expect(embedder.embedMetadata).not.toHaveBeenCalled();
  });

  it('passes no chapters on an ordinary metadata write, so the file keeps its own', async () => {
    const { writer, embedder } = makeWriter('m4b');

    const result = await writer.write('/books/audio/book.m4b', { title: 'Dune' }, { dryRun: false, fieldMask: new Set(['title']) });

    expect(result.fieldsWritten).toEqual(['title']);
    expect(embedder.embedMetadata).toHaveBeenCalledWith('/books/audio/book.m4b', 'm4b', expect.objectContaining({ chapters: null }));
  });

  describe('track argument snapshots', () => {
    const payload = { title: 'The Book', authors: [{ name: 'An Author', sortName: null }] };
    const fieldMask = new Set(['title', 'authors'] as const);

    it('writes the album but keeps the file title and track when its track identity is preserved', async () => {
      const { writer, embedder } = makeWriter('mp3');

      const result = await writer.write('/books/audio/bonus.mp3', payload, {
        dryRun: false,
        fieldMask: new Set(fieldMask),
        preserveTrackIdentity: true,
      });

      expect(result.fieldsWritten).toEqual(['title', 'authors']);
      expect(embedder.embedMetadata).toHaveBeenCalledWith(
        '/books/audio/bonus.mp3',
        'mp3',
        expect.objectContaining({
          metadata: [
            { key: 'album', value: 'The Book' },
            { key: 'album_artist', value: 'An Author' },
            { key: 'albumartist', value: 'An Author' },
            { key: 'artist', value: 'An Author' },
          ],
        }),
      );
    });

    it('writes the book title and no track for a single-track audiobook', () => {
      expect(
        testing.buildAudioMetadataArgs(
          payload,
          { dryRun: false, fieldMask: new Set(fieldMask), isMultiTrackAudio: false, trackNumber: 1, trackTotal: 1, trackTitle: 'the-book' },
          'm4b',
        ),
      ).toEqual([
        { key: 'album', value: 'The Book' },
        { key: 'title', value: 'The Book' },
        { key: 'album_artist', value: 'An Author' },
        { key: 'albumartist', value: 'An Author' },
        { key: 'artist', value: 'An Author' },
      ]);
    });

    it('swaps in the track title and numbers each track of a three-track audiobook', () => {
      const argsFor = (trackNumber: number) =>
        testing.buildAudioMetadataArgs(
          payload,
          { dryRun: false, fieldMask: new Set(fieldMask), isMultiTrackAudio: true, trackNumber, trackTotal: 3, trackTitle: `Part ${trackNumber}` },
          'mp3',
        );

      expect([1, 2, 3].map(argsFor)).toEqual(
        [1, 2, 3].map((trackNumber) => [
          { key: 'album', value: 'The Book' },
          { key: 'title', value: `Part ${trackNumber}` },
          { key: 'track', value: `${trackNumber}/3` },
          { key: 'album_artist', value: 'An Author' },
          { key: 'albumartist', value: 'An Author' },
          { key: 'artist', value: 'An Author' },
        ]),
      );
    });
  });

  it('clears nullable fields by writing empty managed tag values', () => {
    const metadata = testing.buildAudioMetadataArgs(
      {
        title: null,
        subtitle: null,
        authors: [],
        narrators: [],
        publishedYear: null,
        publisher: null,
        description: null,
        genres: [],
        language: null,
        seriesName: null,
        seriesIndex: null,
        audibleId: null,
        librofmId: null,
      },
      {
        dryRun: false,
        fieldMask: new Set([
          'title',
          'subtitle',
          'authors',
          'narrators',
          'publishedYear',
          'publisher',
          'description',
          'genres',
          'language',
          'seriesName',
          'seriesIndex',
          'audibleId',
          'librofmId',
        ]),
      },
    );

    expect(metadata).toEqual(
      expect.arrayContaining([
        { key: 'album', value: '' },
        { key: 'subtitle', value: '' },
        { key: 'album_artist', value: '' },
        { key: 'composer', value: '' },
        { key: 'date', value: '' },
        { key: 'publisher', value: '' },
        { key: 'description', value: '' },
        { key: 'genre', value: '' },
        { key: 'language', value: '' },
        { key: 'series', value: '' },
        { key: 'series-part', value: '' },
        { key: 'asin', value: '' },
        { key: 'librofm_isbn', value: '' },
      ]),
    );
  });

  it.each(['m4b', 'm4a'])('writes artwork-safe MP4 series aliases for %s', (format) => {
    const metadata = testing.buildAudioMetadataArgs(
      { seriesName: 'The Murderbot Diaries', seriesIndex: '2.5' },
      { dryRun: false, fieldMask: new Set(['seriesName', 'seriesIndex']) },
      format,
    );

    expect(metadata).toEqual([
      { key: 'series', value: 'The Murderbot Diaries' },
      { key: 'show', value: 'The Murderbot Diaries' },
      { key: 'series-part', value: '2.5' },
      { key: 'episode_id', value: '2.5' },
    ]);
  });

  it.each(['m4b', 'm4a'])('clears custom and MP4-native series tags for %s', (format) => {
    const metadata = testing.buildAudioMetadataArgs(
      { seriesName: null, seriesIndex: null },
      { dryRun: false, fieldMask: new Set(['seriesName', 'seriesIndex']) },
      format,
    );

    expect(metadata).toEqual([
      { key: 'series', value: '' },
      { key: 'show', value: '' },
      { key: 'series-part', value: '' },
      { key: 'episode_id', value: '' },
    ]);
  });

  it.each(['mp3', 'flac'])('does not write MP4 series aliases for %s', (format) => {
    const metadata = testing.buildAudioMetadataArgs(
      { seriesName: 'The Murderbot Diaries', seriesIndex: '2' },
      { dryRun: false, fieldMask: new Set(['seriesName', 'seriesIndex']) },
      format,
    );

    expect(metadata).toEqual([
      { key: 'series', value: 'The Murderbot Diaries' },
      { key: 'series-part', value: '2' },
    ]);
  });

  it('exposes one concrete writer per supported audio format', () => {
    const embedder = { embedMetadata: vi.fn() } as unknown as AudioMetadataEmbedder;

    expect(new M4bAudioFormatWriter(embedder).format).toBe('m4b');
    expect(new M4aAudioFormatWriter(embedder).format).toBe('m4a');
    expect(new Mp3AudioFormatWriter(embedder).format).toBe('mp3');
    expect(new FlacAudioFormatWriter(embedder).format).toBe('flac');
  });
});
