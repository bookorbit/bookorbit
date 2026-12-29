import type { MockedFunction } from 'vitest';

vi.mock('fs/promises', () => ({
  readFile: vi.fn(),
}));

vi.mock('../lib/epub', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/epub')>()),
  extractEpubMetadata: vi.fn(),
}));

vi.mock('../lib/cover-epub', () => ({
  extractEpubCover: vi.fn(),
}));

vi.mock('../lib/fb2-parser', () => ({
  parseFb2File: vi.fn(),
}));

vi.mock('../lib/cover-fb2', () => ({
  extractFb2Cover: vi.fn(),
}));

vi.mock('../lib/cbz-metadata', () => ({
  extractCbzMetadata: vi.fn(),
  extractCbrMetadata: vi.fn(),
  extractCb7Metadata: vi.fn(),
}));

vi.mock('../lib/cover-cbz', () => ({
  extractCbzCover: vi.fn(),
}));

vi.mock('../lib/cover-cbr', () => ({
  extractCbrCover: vi.fn(),
}));

vi.mock('../lib/cover-cb7', () => ({
  extractCb7Cover: vi.fn(),
}));

vi.mock('../lib/filename-parser', () => ({
  parseBookFilename: vi.fn(),
}));

vi.mock('../lib/mobi-parser', () => ({
  parseMobiFile: vi.fn(),
  extractMobiCover: vi.fn(),
}));

vi.mock('../lib/pdf-parser', () => ({
  parsePdfFile: vi.fn(),
}));

vi.mock('./audio.extractor', () => ({
  extractAudioMetadata: vi.fn(),
}));

vi.mock('../../../common/comic-format-detect', () => ({
  detectComicContainerFormat: vi.fn().mockImplementation((_path: string, fmt: string) => Promise.resolve(fmt)),
}));

import { extractEpubCover } from '../lib/cover-epub';
import { readFile } from 'fs/promises';
import { extractFb2Cover } from '../lib/cover-fb2';
import { extractCbrCover } from '../lib/cover-cbr';
import { extractCbzCover } from '../lib/cover-cbz';
import { extractCbrMetadata, extractCbzMetadata } from '../lib/cbz-metadata';
import { parseBookFilename } from '../lib/filename-parser';
import { parseFb2File } from '../lib/fb2-parser';
import { extractEpubMetadata } from '../lib/epub';
import { extractMobiCover, parseMobiFile } from '../lib/mobi-parser';
import { parsePdfFile } from '../lib/pdf-parser';
import { extractAudioMetadata } from './audio.extractor';
import { AudioFormatExtractor } from './audio-format.extractor';
import { ComicFormatExtractor } from './comic-format.extractor';
import { EpubFormatExtractor } from './epub-format.extractor';
import { Fb2FormatExtractor } from './fb2-format.extractor';
import { MobiFormatExtractor } from './mobi-format.extractor';
import { OpfFormatExtractor } from './opf-format.extractor';
import { PdfFormatExtractor } from './pdf-format.extractor';
import { detectComicContainerFormat } from '../../../common/comic-format-detect';

const mockReadFile = readFile as MockedFunction<typeof readFile>;
const mockExtractEpubMetadata = extractEpubMetadata as MockedFunction<typeof extractEpubMetadata>;
const mockExtractEpubCover = extractEpubCover as MockedFunction<typeof extractEpubCover>;
const mockParseFb2File = parseFb2File as MockedFunction<typeof parseFb2File>;
const mockExtractFb2Cover = extractFb2Cover as MockedFunction<typeof extractFb2Cover>;
const mockExtractCbzMetadata = extractCbzMetadata as MockedFunction<typeof extractCbzMetadata>;
const mockExtractCbrMetadata = extractCbrMetadata as MockedFunction<typeof extractCbrMetadata>;
const mockExtractCbzCover = extractCbzCover as MockedFunction<typeof extractCbzCover>;
const mockExtractCbrCover = extractCbrCover as MockedFunction<typeof extractCbrCover>;
const mockParseBookFilename = parseBookFilename as MockedFunction<typeof parseBookFilename>;
const mockParseMobiFile = parseMobiFile as MockedFunction<typeof parseMobiFile>;
const mockExtractMobiCover = extractMobiCover as MockedFunction<typeof extractMobiCover>;
const mockParsePdfFile = parsePdfFile as MockedFunction<typeof parsePdfFile>;
const mockExtractAudioMetadata = extractAudioMetadata as MockedFunction<typeof extractAudioMetadata>;
const mockDetectComicContainerFormat = detectComicContainerFormat as MockedFunction<typeof detectComicContainerFormat>;

describe('metadata format extractors', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockParseBookFilename.mockReturnValue({ title: 'Fallback Title', publishedYear: 2001 });
  });

  it('epub extractor returns null when metadata cannot be parsed', async () => {
    mockExtractEpubMetadata.mockResolvedValue(null);
    mockExtractEpubCover.mockResolvedValue(Buffer.from('cover'));

    await expect(new EpubFormatExtractor().extract('/books/test.epub')).resolves.toBeNull();
  });

  it('epub extractor maps all ParsedOpf fields including external IDs, pageCount, rating, and tags', async () => {
    mockExtractEpubMetadata.mockResolvedValue({
      title: 'Dune',
      subtitle: 'Book One',
      description: 'A classic',
      isbn10: null,
      isbn13: '9780441013593',
      publisher: 'Ace',
      publishedYear: 1965,
      language: 'en',
      seriesName: 'Dune Chronicles',
      seriesIndex: '1',
      authors: [{ name: 'Frank Herbert', sortName: null }],
      narrators: [],
      genres: ['Science Fiction'],
      tags: ['SF', 'Classic'],
      rating: 9,
      pageCount: 412,
      googleBooksId: 'abc123',
      goodreadsId: '234248',
      amazonId: 'B00B7NPRY8',
      hardcoverId: null,
      hardcoverEditionId: '8941973',
      openLibraryId: 'OL7353617M',
      ranobedbId: 'ranobe-1',
      itunesId: null,
    });
    mockExtractEpubCover.mockResolvedValue(Buffer.from('cover'));

    await expect(new EpubFormatExtractor().extract('/books/dune.epub')).resolves.toEqual(
      expect.objectContaining({
        title: 'Dune',
        isbn13: '9780441013593',
        genres: ['Science Fiction'],
        tags: ['SF', 'Classic'],
        rating: 9,
        pageCount: 412,
        googleBooksId: 'abc123',
        goodreadsId: '234248',
        amazonId: 'B00B7NPRY8',
        hardcoverEditionId: '8941973',
        openLibraryId: 'OL7353617M',
        ranobedbId: 'ranobe-1',
      }),
    );
  });

  it('epub extractor carries the Sort Title the file declares, and nothing when it declares none', async () => {
    const opf = {
      title: 'The Hobbit',
      subtitle: null,
      description: null,
      isbn10: null,
      isbn13: null,
      publisher: null,
      publishedYear: null,
      language: 'en',
      seriesName: null,
      seriesIndex: null,
      authors: [],
      narrators: [],
      genres: [],
      tags: [],
      rating: null,
      pageCount: null,
    };
    mockExtractEpubCover.mockResolvedValue(null);

    mockExtractEpubMetadata.mockResolvedValue({ ...opf, sortTitle: 'Hobbit, The' } as Awaited<ReturnType<typeof extractEpubMetadata>>);
    await expect(new EpubFormatExtractor().extract('/books/hobbit.epub')).resolves.toMatchObject({ title: 'The Hobbit', sortTitle: 'Hobbit, The' });

    mockExtractEpubMetadata.mockResolvedValue({ ...opf, sortTitle: null } as Awaited<ReturnType<typeof extractEpubMetadata>>);
    const without = await new EpubFormatExtractor().extract('/books/hobbit.epub');
    expect(without?.title).toBe('The Hobbit');
    expect(without?.sortTitle ?? null).toBeNull();
  });

  it('epub extractor returns genres and tags separately and tolerates cover extraction errors', async () => {
    mockExtractEpubMetadata.mockResolvedValue({
      title: 'Dune',
      subtitle: 'Book One',
      description: null,
      isbn10: null,
      isbn13: null,
      publisher: 'Ace',
      publishedYear: 1965,
      language: 'en',
      seriesName: null,
      seriesIndex: null,
      authors: [{ name: 'Frank Herbert', sortName: null }],
      narrators: [],
      genres: [],
      tags: ['Science Fiction'],
      rating: null,
      pageCount: null,
      googleBooksId: null,
      goodreadsId: null,
      amazonId: null,
      hardcoverId: null,
      hardcoverEditionId: null,
      openLibraryId: null,
      ranobedbId: null,
      itunesId: null,
    });
    mockExtractEpubCover.mockRejectedValue(new Error('cover unavailable'));

    await expect(new EpubFormatExtractor().extract('/books/test.epub')).resolves.toEqual(
      expect.objectContaining({
        title: 'Dune',
        genres: [],
        tags: ['Science Fiction'],
        cover: null,
      }),
    );
  });

  it('opf extractor parses standalone sidecar OPF metadata', async () => {
    mockReadFile.mockResolvedValue(`
      <package xmlns="http://www.idpf.org/2007/opf" version="2.0">
        <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
          <dc:title>Sidecar Title</dc:title>
          <dc:creator opf:role="aut" opf:file-as="Author, Sidecar">Sidecar Author</dc:creator>
          <dc:identifier opf:scheme="ISBN">9780441013593</dc:identifier>
          <dc:identifier opf:scheme="GOOGLE">google-sidecar</dc:identifier>
          <dc:subject>Science Fiction</dc:subject>
          <dc:publisher>Ace</dc:publisher>
          <dc:date>1965-08-01</dc:date>
          <dc:language>en</dc:language>
          <meta name="calibre:series" content="Dune Chronicles" />
          <meta name="calibre:series_index" content="1" />
          <meta name="bookorbit:tags" content="Classic, Imported" />
          <meta name="bookorbit:page_count" content="412" />
          <meta name="bookorbit:rating" content="9" />
        </metadata>
      </package>
    `);

    await expect(new OpfFormatExtractor().extract('/books/metadata.opf')).resolves.toEqual(
      expect.objectContaining({
        title: 'Sidecar Title',
        isbn13: '9780441013593',
        authors: [{ name: 'Sidecar Author', sortName: 'Author, Sidecar' }],
        genres: ['Science Fiction'],
        tags: ['Classic', 'Imported'],
        rating: 9,
        pageCount: 412,
        googleBooksId: 'google-sidecar',
        cover: null,
      }),
    );
    expect(mockReadFile).toHaveBeenCalledWith('/books/metadata.opf', 'utf8');
  });

  it('opf extractor carries the Sort Title a sidecar declares, like its title', async () => {
    mockReadFile.mockResolvedValue(`
      <package xmlns="http://www.idpf.org/2007/opf" version="3.0">
        <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
          <dc:title id="t1">The Hobbit</dc:title>
          <meta refines="#t1" property="file-as">Hobbit, The</meta>
        </metadata>
      </package>
    `);
    await expect(new OpfFormatExtractor().extract('/books/metadata.opf')).resolves.toMatchObject({ title: 'The Hobbit', sortTitle: 'Hobbit, The' });

    mockReadFile.mockResolvedValue(`
      <package xmlns="http://www.idpf.org/2007/opf" version="2.0">
        <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
          <dc:title>The Hobbit</dc:title>
          <meta name="calibre:title_sort" content="Hobbit, The"/>
        </metadata>
      </package>
    `);
    await expect(new OpfFormatExtractor().extract('/books/metadata.opf')).resolves.toMatchObject({ title: 'The Hobbit', sortTitle: 'Hobbit, The' });
  });

  it('opf extractor reports no Sort Title for a sidecar that declares a malformed or blank one', async () => {
    mockReadFile.mockResolvedValue(`
      <package xmlns="http://www.idpf.org/2007/opf" version="3.0">
        <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
          <dc:title id="t1">The Hobbit</dc:title>
          <meta refines="#elsewhere" property="file-as">Hobbit, The</meta>
          <meta name="calibre:title_sort" content="   "/>
        </metadata>
      </package>
    `);
    const parsed = await new OpfFormatExtractor().extract('/books/metadata.opf');
    expect(parsed?.title).toBe('The Hobbit');
    expect(parsed?.sortTitle ?? null).toBeNull();
  });

  it('opf extractor carries narrators declared by role nrt', async () => {
    mockReadFile.mockResolvedValue(`
      <package xmlns="http://www.idpf.org/2007/opf" version="2.0">
        <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
          <dc:title>Audiobook Title</dc:title>
          <dc:creator opf:role="aut">Sidecar Author</dc:creator>
          <dc:creator opf:role="nrt">Sidecar Narrator</dc:creator>
        </metadata>
      </package>
    `);

    await expect(new OpfFormatExtractor().extract('/books/book.opf')).resolves.toEqual(
      expect.objectContaining({
        authors: [{ name: 'Sidecar Author', sortName: null }],
        narrators: ['Sidecar Narrator'],
      }),
    );
  });

  it('opf extractor treats a narrator-only sidecar as usable metadata', async () => {
    mockReadFile.mockResolvedValue(`
      <package xmlns="http://www.idpf.org/2007/opf" version="2.0">
        <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
          <dc:contributor opf:role="nrt">Sidecar Narrator</dc:contributor>
        </metadata>
      </package>
    `);

    await expect(new OpfFormatExtractor().extract('/books/book.opf')).resolves.toEqual(expect.objectContaining({ narrators: ['Sidecar Narrator'] }));
  });

  it('opf extractor leaves narrators undefined when the sidecar names none, so nothing is wiped', async () => {
    mockReadFile.mockResolvedValue(`
      <package xmlns="http://www.idpf.org/2007/opf" version="2.0">
        <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
          <dc:title>Sidecar Title</dc:title>
          <dc:creator opf:role="aut">Sidecar Author</dc:creator>
        </metadata>
      </package>
    `);

    const parsed = await new OpfFormatExtractor().extract('/books/book.opf');
    expect(parsed?.narrators).toBeUndefined();
  });

  it('opf extractor returns null for sidecars without usable metadata', async () => {
    mockReadFile.mockResolvedValue('<package><metadata></metadata></package>');

    await expect(new OpfFormatExtractor().extract('/books/empty.opf')).resolves.toBeNull();
  });

  it('opf extractor resolves guide cover href relative to the OPF directory and passes buffer as cover', async () => {
    const coverBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
    mockReadFile
      .mockResolvedValueOnce(
        `
        <package xmlns="http://www.idpf.org/2007/opf" version="2.0">
          <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
            <dc:title>Cover Test</dc:title>
          </metadata>
          <guide>
            <reference type="cover" title="Cover" href="cover.jpg"/>
          </guide>
        </package>
      ` as any,
      )
      .mockResolvedValueOnce(coverBytes as any);

    const result = await new OpfFormatExtractor().extract('/books/metadata.opf');

    expect(result?.cover).toEqual(coverBytes);
    expect(mockReadFile).toHaveBeenNthCalledWith(1, '/books/metadata.opf', 'utf8');
    expect(mockReadFile).toHaveBeenNthCalledWith(2, '/books/cover.jpg');
  });

  it('opf extractor returns null cover when the guide cover image file cannot be read', async () => {
    mockReadFile
      .mockResolvedValueOnce(
        `
        <package xmlns="http://www.idpf.org/2007/opf" version="2.0">
          <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
            <dc:title>Missing Cover</dc:title>
          </metadata>
          <guide>
            <reference type="cover" href="missing.jpg"/>
          </guide>
        </package>
      ` as any,
      )
      .mockRejectedValueOnce(Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' }));

    const result = await new OpfFormatExtractor().extract('/books/metadata.opf');

    expect(result?.cover).toBeNull();
    expect(result?.title).toBe('Missing Cover');
  });

  it('fb2 extractor maps parsed metadata and nulls cover when extraction fails', async () => {
    mockParseFb2File.mockResolvedValue({
      title: 'Roadside Picnic',
      description: 'Sci-fi classic',
      publishedDate: null,
      publishedYear: 1972,
      language: 'ru',
      seriesName: null,
      seriesIndex: null,
      authors: [{ name: 'Arkady Strugatsky', sortName: null }],
      genres: ['Science Fiction'],
      tags: [],
      publisher: null,
      isbn13: null,
      custom: {},
    });
    mockExtractFb2Cover.mockRejectedValue(new Error('missing binary'));

    await expect(new Fb2FormatExtractor().extract('/books/test.fb2')).resolves.toEqual(
      expect.objectContaining({
        title: 'Roadside Picnic',
        genres: ['Science Fiction'],
        cover: null,
      }),
    );
  });

  it('fb2 extractor maps namespaced custom-info onto book fields', async () => {
    mockParseFb2File.mockResolvedValue({
      title: 'Nemesis',
      description: null,
      publishedDate: '2018-03-14',
      publishedYear: 2018,
      language: 'en',
      seriesName: 'Pathway',
      seriesIndex: '2',
      authors: [],
      genres: [],
      tags: ['favourite'],
      publisher: 'Painted Quill Press',
      isbn13: '9781729419007',
      custom: { subtitle: 'A Tale', rating: '4.5', pageCount: '412', goodreadsId: '12345', isbn10: '1729419001' },
    });
    mockExtractFb2Cover.mockResolvedValue(Buffer.from('cover'));

    const result = await new Fb2FormatExtractor().extract('/books/test.fb2');

    expect(result).toEqual(
      expect.objectContaining({
        subtitle: 'A Tale',
        rating: 4.5,
        pageCount: 412,
        goodreadsId: '12345',
        isbn10: '1729419001',
        isbn13: '9781729419007',
        publisher: 'Painted Quill Press',
        publishedDate: '2018-03-14',
        tags: ['favourite'],
      }),
    );
  });

  it('fb2 extractor leaves numeric custom-info null when the stored value is not a number', async () => {
    mockParseFb2File.mockResolvedValue({
      title: 'Nemesis',
      description: null,
      publishedDate: null,
      publishedYear: null,
      language: null,
      seriesName: null,
      seriesIndex: null,
      authors: [],
      genres: [],
      tags: [],
      publisher: null,
      isbn13: null,
      custom: { rating: 'not-a-number', pageCount: '' },
    });
    mockExtractFb2Cover.mockResolvedValue(null);

    const result = await new Fb2FormatExtractor().extract('/books/test.fb2');

    expect(result?.rating).toBeNull();
    expect(result?.pageCount).toBeNull();
  });

  it('comic extractor uses filename fallback when embedded metadata is missing', async () => {
    mockExtractCbzMetadata.mockResolvedValue(null);
    mockExtractCbzCover.mockResolvedValue(Buffer.from('cover'));
    mockParseBookFilename.mockReturnValue({ title: 'Saga Vol 1', publishedYear: 2014 });

    await expect(new ComicFormatExtractor('cbz').extract('/books/saga.cbz')).resolves.toEqual(
      expect.objectContaining({
        title: 'Saga Vol 1',
        publishedYear: 2014,
        isbn10: null,
        isbn13: null,
        authors: [],
        genres: [],
        tags: [],
        comicvineId: null,
      }),
    );
  });

  it('comic extractor prefers explicit metadata fields and keeps comic metadata payload', async () => {
    mockExtractCbrMetadata.mockResolvedValue({
      title: 'Batman',
      description: 'Issue details',
      isbn10: '1566199093',
      isbn13: '9781566199094',
      publisher: 'DC',
      publishedYear: 2020,
      language: 'en',
      seriesName: 'Batman',
      seriesIndex: '55',
      authors: [{ name: 'Writer', sortName: null }],
      genres: ['Comics'],
      tags: ['Superhero'],
      ranobedbId: 'comic-ranobe',
      comicvineId: '140529',
      comicMetadata: { issueNumber: '55', volumeName: 'Batman' },
    });
    mockExtractCbrCover.mockResolvedValue(null);

    await expect(new ComicFormatExtractor('cbr').extract('/books/batman.cbr')).resolves.toEqual(
      expect.objectContaining({
        title: 'Batman',
        isbn10: '1566199093',
        isbn13: '9781566199094',
        genres: ['Comics'],
        tags: ['Superhero'],
        ranobedbId: 'comic-ranobe',
        comicvineId: '140529',
        comicMetadata: { issueNumber: '55', volumeName: 'Batman' },
      }),
    );
  });

  it('comic extractor keeps Tags as tags and never promotes them to genres', async () => {
    mockExtractCbzMetadata.mockResolvedValue({
      title: 'Ninja Scroll',
      authors: [],
      genres: [],
      tags: ['ninja', 'school life'],
    } as any);
    mockExtractCbzCover.mockResolvedValue(null);

    const result = await new ComicFormatExtractor('cbz').extract('/books/ninja.cbz');

    expect(result?.genres).toEqual([]);
    expect(result?.tags).toEqual(['ninja', 'school life']);
  });

  it('comic extractor uses CBR reader when a CBZ file is actually a RAR archive', async () => {
    mockDetectComicContainerFormat.mockResolvedValue('cbr');
    mockExtractCbrMetadata.mockResolvedValue({
      title: 'Mislabelled Issue',
      description: null,
      publisher: null,
      publishedYear: null,
      language: null,
      seriesName: null,
      seriesIndex: null,
      authors: [],
      genres: [],
      tags: [],
    } as any);
    mockExtractCbrCover.mockResolvedValue(Buffer.from('cover'));

    const result = await new ComicFormatExtractor('cbz').extract('/books/mislabelled.cbz');

    expect(mockDetectComicContainerFormat).toHaveBeenCalledWith('/books/mislabelled.cbz', 'cbz');
    expect(mockExtractCbrMetadata).toHaveBeenCalledWith('/books/mislabelled.cbz');
    expect(mockExtractCbzMetadata).not.toHaveBeenCalled();
    expect(result).toEqual(expect.objectContaining({ title: 'Mislabelled Issue' }));
  });

  it('mobi extractor parses year from publishedDate and tolerates missing cover', async () => {
    mockParseMobiFile.mockResolvedValue({
      title: 'Snow Crash',
      description: null,
      isbn: '9780553380958',
      publisher: 'Bantam',
      publishedDate: '1992-06-01',
      language: 'en',
      authors: ['Neal Stephenson'],
      tags: ['Cyberpunk'],
    });
    mockExtractMobiCover.mockRejectedValue(new Error('cover unavailable'));

    await expect(new MobiFormatExtractor().extract('/books/snow-crash.mobi')).resolves.toEqual(
      expect.objectContaining({
        publishedYear: 1992,
        cover: null,
        isbn13: '9780553380958',
      }),
    );
  });

  it('puts a formatted MOBI ISBN-10 in isbn10', async () => {
    mockParseMobiFile.mockResolvedValue({ title: 'Book', isbn: '0-9752298-0-x', authors: [], tags: [] } as never);
    mockExtractMobiCover.mockResolvedValue(null);
    const result = await new MobiFormatExtractor().extract('/books/book.mobi');
    expect(result?.isbn10).toBe('097522980X');
    expect(result?.isbn13).toBeUndefined();
  });

  it('pdf extractor returns null for unparseable PDFs', async () => {
    mockParsePdfFile.mockResolvedValue(null);

    await expect(new PdfFormatExtractor().extract('/books/test.pdf')).resolves.toBeNull();
  });

  it('pdf extractor passes parser options and falls back to filename fields when title is missing', async () => {
    const onWarning = vi.fn();
    mockParsePdfFile.mockResolvedValue({
      title: null,
      subtitle: null,
      description: null,
      isbn10: null,
      isbn13: null,
      publisher: null,
      publishedYear: null,
      language: null,
      seriesName: null,
      seriesIndex: null,
      authors: [],
      narrators: [],
      genres: [],
      tags: [],
      rating: null,
      googleBooksId: null,
      goodreadsId: null,
      amazonId: null,
      hardcoverId: null,
      hardcoverEditionId: null,
      openLibraryId: null,
      ranobedbId: null,
      itunesId: null,
      coverBuffer: null,
      pageCount: 320,
    });
    mockParseBookFilename.mockReturnValue({ title: 'Filename Title', publishedYear: 2003 });

    const result = await new PdfFormatExtractor({ extractCover: true, onWarning }).extract('/books/test.pdf');

    expect(mockParsePdfFile).toHaveBeenCalledWith(
      '/books/test.pdf',
      expect.objectContaining({
        extractCover: true,
        onWarning,
      }),
    );
    expect(result).toEqual(
      expect.objectContaining({
        title: 'Filename Title',
        publishedYear: 2003,
        pageCount: 320,
      }),
    );
  });

  it('audio extractor maps core metadata, narrators, duration, and chapters', async () => {
    mockExtractAudioMetadata.mockResolvedValue({
      title: 'Project Hail Mary',
      subtitle: 'A Novel',
      description: 'Audiobook',
      publisher: 'Random House',
      publishedYear: 2021,
      language: 'en',
      seriesName: 'Project Hail Mary',
      seriesIndex: '1',
      authors: [{ name: 'Andy Weir', sortName: null }],
      genres: ['Science Fiction'],
      audibleId: 'B08G9PRS1K',
      librofmId: '9781234567890',
      narrators: ['Ray Porter'],
      durationSeconds: 3600,
      chapters: [{ title: 'Chapter 1', startMs: 0 }],
      coverBytes: Buffer.from('cover'),
    });

    await expect(new AudioFormatExtractor().extract('/books/hail-mary.m4b')).resolves.toEqual(
      expect.objectContaining({
        title: 'Project Hail Mary',
        subtitle: 'A Novel',
        seriesName: 'Project Hail Mary',
        seriesIndex: '1',
        genres: ['Science Fiction'],
        audibleId: 'B08G9PRS1K',
        librofmId: '9781234567890',
        narrators: ['Ray Porter'],
        durationSeconds: 3600,
        chapters: [{ title: 'Chapter 1', startMs: 0 }],
        cover: Buffer.from('cover'),
      }),
    );
  });

  // Applying path rules to a whole library reads only text fields; covers there are wasted work.
  it('every extractor skips the cover when told to', async () => {
    mockExtractEpubMetadata.mockResolvedValue(null);
    mockParseMobiFile.mockResolvedValue(null);
    mockParseFb2File.mockResolvedValue(null);
    mockParsePdfFile.mockResolvedValue(null);
    mockExtractAudioMetadata.mockResolvedValue(null);
    mockReadFile.mockResolvedValueOnce(
      `
        <package xmlns="http://www.idpf.org/2007/opf" version="2.0">
          <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>No Cover Read</dc:title></metadata>
          <guide><reference type="cover" href="cover.jpg"/></guide>
        </package>
      ` as any,
    );

    await new EpubFormatExtractor().extract('/books/a.epub', { cover: false });
    await new MobiFormatExtractor().extract('/books/a.mobi', { cover: false });
    await new Fb2FormatExtractor().extract('/books/a.fb2', { cover: false });
    await new PdfFormatExtractor({ extractCover: true }).extract('/books/a.pdf', { cover: false });
    await new AudioFormatExtractor().extract('/books/a.m4b', { cover: false });
    const opf = await new OpfFormatExtractor().extract('/books/metadata.opf', { cover: false });

    expect(mockExtractEpubCover).not.toHaveBeenCalled();
    expect(mockExtractMobiCover).not.toHaveBeenCalled();
    expect(mockExtractFb2Cover).not.toHaveBeenCalled();
    expect(mockParsePdfFile).toHaveBeenCalledWith('/books/a.pdf', expect.objectContaining({ extractCover: false }));
    expect(mockExtractAudioMetadata).toHaveBeenCalledWith('/books/a.m4b', { cover: false });
    expect(opf).toEqual(expect.objectContaining({ title: 'No Cover Read', cover: null }));
    expect(mockReadFile).toHaveBeenCalledTimes(1);
  });

  it('pdf extractor searches the pages for an ISBN unless told the book is a magazine issue', async () => {
    mockParsePdfFile.mockResolvedValue(null);

    await new PdfFormatExtractor().extract('/books/a.pdf');
    await new PdfFormatExtractor().extract('/books/a.pdf', { isbn: false });

    expect(mockParsePdfFile.mock.calls.map(([, options]) => options?.scanIsbn)).toEqual([true, false]);
  });

  it('comic extractor passes on a month that has no day', async () => {
    mockDetectComicContainerFormat.mockResolvedValueOnce('cbz');
    mockExtractCbzMetadata.mockResolvedValue({ publishedDate: null, publishedYear: 1928, publishedMonth: 7 } as never);

    await expect(new ComicFormatExtractor('cbz').extract('/books/a.cbz', { cover: false })).resolves.toMatchObject({
      publishedDate: null,
      publishedYear: 1928,
      publishedMonth: 7,
    });
  });

  // Persisting an unreadable file as empty metadata would wipe whatever the book already had.
  it('AudioFormatExtractor returns null when the file cannot be read', async () => {
    mockExtractAudioMetadata.mockResolvedValue(null);

    await expect(new AudioFormatExtractor().extract('/books/hail-mary.m4b')).resolves.toBeNull();
  });
});
