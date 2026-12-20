vi.mock('fs/promises');
vi.mock('node-unrar-js');
vi.mock('../../../common/sevenzip');

import { open, readFile } from 'fs/promises';
import { getSevenZip } from '../../../common/sevenzip';
import { extractCb7Metadata, extractCbzMetadata } from './cbz-metadata';

const mockOpen = open as MockedFunction<typeof open>;
const mockReadFile = readFile as MockedFunction<typeof readFile>;
const mockGetSevenZip = getSevenZip as MockedFunction<typeof getSevenZip>;

// ── ZIP buffer builder ────────────────────────────────────────────────────────
// Builds a ZIP buffer with local file headers + central directory + EOCD.

interface ZipEntry {
  name: string;
  data: Buffer;
  dataDescriptor?: boolean;
}

function buildZip(entries: ZipEntry[], eocdComment?: Buffer): Buffer {
  const lfhChunks: Buffer[] = [];
  const cdrChunks: Buffer[] = [];
  let lfhOffset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf-8');
    const lfhCompressedSize = entry.dataDescriptor ? 0 : entry.data.length;

    const lfh = Buffer.alloc(30 + nameBuf.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(entry.dataDescriptor ? 0x0008 : 0, 6);
    lfh.writeUInt16LE(0, 8); // STORED
    lfh.writeUInt32LE(lfhCompressedSize, 18);
    lfh.writeUInt32LE(entry.data.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);
    nameBuf.copy(lfh, 30);

    const lfhBlock = Buffer.concat([lfh, entry.data]);
    lfhChunks.push(lfhBlock);

    const cdr = Buffer.alloc(46 + nameBuf.length);
    cdr.writeUInt32LE(0x02014b50, 0);
    cdr.writeUInt16LE(20, 4);
    cdr.writeUInt16LE(20, 6);
    cdr.writeUInt16LE(entry.dataDescriptor ? 0x0008 : 0, 8);
    cdr.writeUInt16LE(0, 10); // STORED
    cdr.writeUInt32LE(entry.data.length, 20);
    cdr.writeUInt32LE(entry.data.length, 24);
    cdr.writeUInt16LE(nameBuf.length, 28);
    cdr.writeUInt32LE(lfhOffset, 42);
    nameBuf.copy(cdr, 46);
    cdrChunks.push(cdr);

    lfhOffset += lfhBlock.length;
  }

  const cdData = Buffer.concat(cdrChunks);
  const comment = eocdComment ?? Buffer.alloc(0);
  const eocd = Buffer.alloc(22 + comment.length);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdData.length, 12);
  eocd.writeUInt32LE(lfhOffset, 16);
  eocd.writeUInt16LE(comment.length, 20);
  comment.copy(eocd, 22);

  return Buffer.concat([...lfhChunks, cdData, eocd]);
}

function buildZipWithComicInfo(xml: string, comment?: string, options?: { dataDescriptor?: boolean }): Buffer {
  const xmlBuf = Buffer.from(xml, 'utf-8');
  const commentBuf = comment ? Buffer.from(comment, 'utf-8') : undefined;
  return buildZip([{ name: 'ComicInfo.xml', data: xmlBuf, dataDescriptor: options?.dataDescriptor }], commentBuf);
}

function buildZipCommentOnly(comment: string): Buffer {
  return buildZip([], Buffer.from(comment, 'utf-8'));
}

function mockZipFile(buf: Buffer): void {
  mockOpen.mockImplementation(() => {
    const handle = {
      stat: vi.fn().mockResolvedValue({ size: buf.length }),
      close: vi.fn().mockResolvedValue(undefined),
      read: vi.fn((target: Buffer, targetOffset: number, length: number, position: number) => {
        if (position >= buf.length) return Promise.resolve({ bytesRead: 0, buffer: target });
        const bytesRead = buf.copy(target, targetOffset, position, Math.min(position + length, buf.length));
        return Promise.resolve({ bytesRead, buffer: target });
      }),
    };
    return Promise.resolve(handle as unknown as Awaited<ReturnType<typeof open>>);
  });
}

beforeEach(() => vi.resetAllMocks());

describe('extractCbzMetadata', () => {
  describe('ComicInfo.xml parsing', () => {
    it('extracts title from ComicInfo.xml', async () => {
      const xml = `<ComicInfo><Title>My Comic</Title></ComicInfo>`;
      mockZipFile(buildZipWithComicInfo(xml));

      const r = await extractCbzMetadata('/book.cbz');
      expect(r?.title).toBe('My Comic');
    });

    it('does not read the entire CBZ file into memory', async () => {
      const xml = `<ComicInfo><Title>Streamed Comic</Title></ComicInfo>`;
      mockZipFile(buildZipWithComicInfo(xml));

      const r = await extractCbzMetadata('/book.cbz');

      expect(r?.title).toBe('Streamed Comic');
      expect(mockReadFile).not.toHaveBeenCalled();
    });

    it('extracts series name and issue number', async () => {
      const xml = `<ComicInfo><Series>Amazing Series</Series><Number>5.10</Number></ComicInfo>`;
      mockZipFile(buildZipWithComicInfo(xml));

      const r = await extractCbzMetadata('/book.cbz');
      expect(r?.seriesName).toBe('Amazing Series');
      expect(r?.seriesIndex).toBe('5.10');
    });

    it('extracts the series length from Count', async () => {
      const xml = `<ComicInfo><Series>Amazing Series</Series><Number>5</Number><Count>12</Count></ComicInfo>`;
      mockZipFile(buildZipWithComicInfo(xml));

      const r = await extractCbzMetadata('/book.cbz');
      expect(r?.seriesTotalBooks).toBe(12);
    });

    it('leaves the series length unset when Count is absent', async () => {
      const xml = `<ComicInfo><Series>Amazing Series</Series><Number>5</Number></ComicInfo>`;
      mockZipFile(buildZipWithComicInfo(xml));

      const r = await extractCbzMetadata('/book.cbz');
      expect(r?.seriesTotalBooks).toBeNull();
    });

    it('rejects a Count that is empty, unparseable or out of range', async () => {
      for (const count of ['', 'lots', '0', '-3', '4.5', '10001']) {
        const xml = `<ComicInfo><Series>S</Series><Count>${count}</Count></ComicInfo>`;
        mockZipFile(buildZipWithComicInfo(xml));

        const r = await extractCbzMetadata('/book.cbz');
        expect(r?.seriesTotalBooks, `Count=${count}`).toBeNull();
      }
    });

    it('extracts authors from Writer field', async () => {
      const xml = `<ComicInfo><Writer>Alan Moore</Writer></ComicInfo>`;
      mockZipFile(buildZipWithComicInfo(xml));

      const r = await extractCbzMetadata('/book.cbz');
      expect(r?.authors).toHaveLength(1);
      expect(r?.authors[0].name).toBe('Alan Moore');
      expect(r?.authors[0].sortName).toBeNull();
    });

    it('splits comma-separated writers into multiple authors', async () => {
      const xml = `<ComicInfo><Writer>Writer One, Writer Two</Writer></ComicInfo>`;
      mockZipFile(buildZipWithComicInfo(xml));

      const r = await extractCbzMetadata('/book.cbz');
      expect(r?.authors).toHaveLength(2);
      expect(r?.authors.map((a) => a.name)).toEqual(['Writer One', 'Writer Two']);
    });

    it('decodes numeric character references before splitting metadata lists', async () => {
      const xml = `<ComicInfo>
        <Title>Le r&#234;ve &#x2019;ternel</Title>
        <Summary>L&#39;histoire d&#233;bute</Summary>
        <Writer>Thierry M&#233;barki</Writer>
        <Penciller>Andr&#233; Dupont</Penciller>
        <Characters>H&#233;ros;Rival</Characters>
      </ComicInfo>`;
      mockZipFile(buildZipWithComicInfo(xml));

      const r = await extractCbzMetadata('/book.cbz');

      expect(r).toMatchObject({
        title: 'Le rêve ’ternel',
        description: "L'histoire débute",
        authors: [{ name: 'Thierry Mébarki', sortName: null }],
        comicMetadata: {
          pencillers: ['André Dupont'],
          characters: ['Héros', 'Rival'],
        },
      });
    });

    it('extracts Genre and Tags into separate deduplicated lists', async () => {
      const xml = `<ComicInfo><Genre>Superhero,Fantasy</Genre><Tags>Fantasy,Horror</Tags></ComicInfo>`;
      mockZipFile(buildZipWithComicInfo(xml));

      const r = await extractCbzMetadata('/book.cbz');
      expect(r?.genres).toContain('Superhero');
      expect(r?.genres).toContain('Fantasy');
      expect(r?.genres?.filter((t) => t === 'Fantasy')).toHaveLength(1);

      expect(r?.tags).toContain('Fantasy');
      expect(r?.tags).toContain('Horror');
      expect(r?.tags?.filter((t) => t === 'Fantasy')).toHaveLength(1);
    });

    it('extracts publisher, year, language, and summary', async () => {
      const xml = `<ComicInfo>
        <Publisher>DC Comics</Publisher>
        <Year>1986</Year>
        <LanguageISO>en</LanguageISO>
        <Summary>Watchmen summary.</Summary>
      </ComicInfo>`;
      mockZipFile(buildZipWithComicInfo(xml));

      const r = await extractCbzMetadata('/book.cbz');
      expect(r?.publisher).toBe('DC Comics');
      expect(r?.publishedYear).toBe(1986);
      expect(r?.language).toBe('en');
      expect(r?.description).toBe('Watchmen summary.');
    });

    it.each([
      ['4.5', 4.5],
      ['8', 5],
      ['-1', 0],
    ])('reads a CommunityRating of %s as %d of five stars', async (value, rating) => {
      mockZipFile(buildZipWithComicInfo(`<ComicInfo><CommunityRating>${value}</CommunityRating></ComicInfo>`));

      const r = await extractCbzMetadata('/book.cbz');
      expect(r?.rating).toBe(rating);
    });

    it('reads every provider id when Web holds several links', async () => {
      const links = 'https://www.goodreads.com/book/show/111 https://metron.cloud/issue/1/ https://comicvine.gamespot.com/a/4000-222/';
      mockZipFile(buildZipWithComicInfo(`<ComicInfo><Web>${links}</Web></ComicInfo>`));

      expect(await extractCbzMetadata('/book.cbz')).toMatchObject({ goodreadsId: '111', comicvineId: '222' });
    });

    it.each([
      ['a year and month', '<Year>1928</Year><Month>7</Month>', null, 7],
      ['a full date, which needs no month of its own', '<Year>1928</Year><Month>7</Month><Day>15</Day>', '1928-07-15', null],
      ['a day that does not exist', '<Year>1928</Year><Month>2</Month><Day>31</Day>', null, 2],
      ['a month that does not exist', '<Year>1928</Year><Month>13</Month>', null, null],
      ['a month without a year', '<Month>7</Month>', null, null],
      ['a year alone', '<Year>1928</Year>', null, null],
    ])('reads the date from %s', async (_case, elements, publishedDate, publishedMonth) => {
      mockZipFile(buildZipWithComicInfo(`<ComicInfo>${elements}</ComicInfo>`));

      expect(await extractCbzMetadata('/book.cbz')).toMatchObject({ publishedDate, publishedMonth });
    });

    it('truncates fractional year to integer', async () => {
      const xml = `<ComicInfo><Year>1986.5</Year></ComicInfo>`;
      mockZipFile(buildZipWithComicInfo(xml));

      const r = await extractCbzMetadata('/book.cbz');
      expect(r?.publishedYear).toBe(1986);
    });

    it('returns null for missing optional fields', async () => {
      const xml = `<ComicInfo><Title>Minimal</Title></ComicInfo>`;
      mockZipFile(buildZipWithComicInfo(xml));

      const r = await extractCbzMetadata('/book.cbz');
      expect(r?.publisher).toBeNull();
      expect(r?.publishedYear).toBeNull();
      expect(r?.seriesName).toBeNull();
    });

    it('extracts ComicInfo.xml when local header size is zero (data descriptor mode)', async () => {
      const xml = `<ComicInfo><Title>Descriptor Comic</Title></ComicInfo>`;
      mockZipFile(buildZipWithComicInfo(xml, undefined, { dataDescriptor: true }));

      const r = await extractCbzMetadata('/book.cbz');
      expect(r?.title).toBe('Descriptor Comic');
    });

    it('extracts RanobeDB ID from managed BookOrbit notes', async () => {
      const xml = `<ComicInfo>
        <Notes>
          Manual note
          [bookorbit:ranobedbId] ranobe-1
          [bookorbit:googleBooksId] google-1
          [bookorbit:hardcoverEditionId] 8941973
        </Notes>
      </ComicInfo>`;
      mockZipFile(buildZipWithComicInfo(xml));

      const r = await extractCbzMetadata('/book.cbz');
      expect(r?.ranobedbId).toBe('ranobe-1');
      expect(r?.googleBooksId).toBe('google-1');
      expect(r?.hardcoverEditionId).toBe('8941973');
    });

    describe('ComicVine ID extraction', () => {
      it('extracts comicvineId from a Web field containing the canonical 4000-<id> issue URL', async () => {
        const xml = `<ComicInfo><Web>https://comicvine.gamespot.com/amazing-series-1/4000-140529/</Web></ComicInfo>`;
        mockZipFile(buildZipWithComicInfo(xml));

        const r = await extractCbzMetadata('/book.cbz');
        expect(r?.comicvineId).toBe('140529');
      });

      it('extracts comicvineId when Web holds multiple space-separated URLs', async () => {
        const xml = `<ComicInfo><Web>https://www.example.com/other https://comicvine.gamespot.com/amazing-series-1/4000-140529/</Web></ComicInfo>`;
        mockZipFile(buildZipWithComicInfo(xml));

        const r = await extractCbzMetadata('/book.cbz');
        expect(r?.comicvineId).toBe('140529');
      });

      it('falls back to the "[Issue ID N]" convention in Notes when Web has no ComicVine URL', async () => {
        const xml = `<ComicInfo>
          <Notes>Tagged with ComicTagger 1.3.2a5 using info from Comic Vine on 2022-04-16. [Issue ID 140529]</Notes>
        </ComicInfo>`;
        mockZipFile(buildZipWithComicInfo(xml));

        const r = await extractCbzMetadata('/book.cbz');
        expect(r?.comicvineId).toBe('140529');
      });

      it('ignores the Notes fallback when ComicTagger sourced the issue id from another provider', async () => {
        const xml = `<ComicInfo>
          <Notes>Tagged with ComicTagger 2.10.0 using info from Metron on 2024-01-02. [Issue ID 55123]</Notes>
        </ComicInfo>`;
        mockZipFile(buildZipWithComicInfo(xml));

        const r = await extractCbzMetadata('/book.cbz');
        expect(r?.comicvineId).toBeNull();
      });

      it('prefers the Web field over the Notes fallback when both are present', async () => {
        const xml = `<ComicInfo>
          <Web>https://comicvine.gamespot.com/amazing-series-1/4000-1/</Web>
          <Notes>Tagged with ComicTagger 1.3.2a5 using info from Comic Vine on 2022-04-16. [Issue ID 999999]</Notes>
        </ComicInfo>`;
        mockZipFile(buildZipWithComicInfo(xml));

        const r = await extractCbzMetadata('/book.cbz');
        expect(r?.comicvineId).toBe('1');
      });

      it('prefers a managed [bookorbit:comicvineId] note over both Web and the Notes fallback', async () => {
        const xml = `<ComicInfo>
          <Web>https://comicvine.gamespot.com/amazing-series-1/4000-1/</Web>
          <Notes>
            [bookorbit:comicvineId] 42
            Tagged with ComicTagger 1.3.2a5 using info from Comic Vine on 2022-04-16. [Issue ID 999999]
          </Notes>
        </ComicInfo>`;
        mockZipFile(buildZipWithComicInfo(xml));

        const r = await extractCbzMetadata('/book.cbz');
        expect(r?.comicvineId).toBe('42');
      });

      it('returns null when neither Web nor Notes reference ComicVine', async () => {
        const xml = `<ComicInfo><Title>No ComicVine reference</Title></ComicInfo>`;
        mockZipFile(buildZipWithComicInfo(xml));

        const r = await extractCbzMetadata('/book.cbz');
        expect(r?.comicvineId).toBeNull();
      });

      it('does not confuse a ComicVine volume URL (4050-) with an issue URL (4000-)', async () => {
        const xml = `<ComicInfo><Web>https://comicvine.gamespot.com/amazing-series/4050-9999/</Web></ComicInfo>`;
        mockZipFile(buildZipWithComicInfo(xml));

        const r = await extractCbzMetadata('/book.cbz');
        expect(r?.comicvineId).toBeNull();
      });

      it('only matches 4000- at the start of a path segment', async () => {
        const xml = `<ComicInfo><Web>https://comicvine.gamespot.com/amazing-series/14000-777/</Web></ComicInfo>`;
        mockZipFile(buildZipWithComicInfo(xml));

        const r = await extractCbzMetadata('/book.cbz');
        expect(r?.comicvineId).toBeNull();
      });
    });
  });

  describe('ComicBookInfo/1.0 JSON comment fallback', () => {
    it('parses title and series from ComicBookInfo JSON', async () => {
      const comment = JSON.stringify({
        'ComicBookInfo/1.0': {
          title: 'JSON Comic',
          series: 'JSON Series',
          issue: 3,
          publicationYear: 2001,
          publisher: 'Image',
          credits: [],
          tags: [],
        },
      });
      mockZipFile(buildZipCommentOnly(comment));

      const r = await extractCbzMetadata('/book.cbz');
      expect(r?.title).toBe('JSON Comic');
      expect(r?.seriesName).toBe('JSON Series');
      expect(r?.seriesIndex).toBe('3');
      expect(r?.publishedYear).toBe(2001);
      expect(r?.publisher).toBe('Image');
    });

    it.each([
      [{ publicationYear: 1928, publicationMonth: 7 }, null, 7],
      [{ publicationYear: 1928, publicationMonth: 7, publicationDay: 15 }, '1928-07-15', null],
      [{ publicationYear: 1928 }, null, null],
      [{ publicationMonth: 7 }, null, null],
    ])('reads a date known to the month from %o', async (date, publishedDate, publishedMonth) => {
      mockZipFile(buildZipCommentOnly(JSON.stringify({ 'ComicBookInfo/1.0': { series: 'JSON Series', credits: [], tags: [], ...date } })));

      expect(await extractCbzMetadata('/book.cbz')).toMatchObject({ publishedDate, publishedMonth });
    });

    it('extracts the series length from numberOfIssues', async () => {
      const comment = JSON.stringify({
        'ComicBookInfo/1.0': { series: 'JSON Series', issue: 3, numberOfIssues: 24, credits: [], tags: [] },
      });
      mockZipFile(buildZipCommentOnly(comment));

      const r = await extractCbzMetadata('/book.cbz');
      expect(r?.seriesTotalBooks).toBe(24);
    });

    it('leaves the series length unset when numberOfIssues is absent or unusable', async () => {
      for (const value of [undefined, null, 0, -1, 'many']) {
        const comment = JSON.stringify({
          'ComicBookInfo/1.0': { series: 'JSON Series', numberOfIssues: value, credits: [], tags: [] },
        });
        mockZipFile(buildZipCommentOnly(comment));

        const r = await extractCbzMetadata('/book.cbz');
        expect(r?.seriesTotalBooks, `numberOfIssues=${String(value)}`).toBeNull();
      }
    });

    it('extracts Writer credits as authors', async () => {
      const comment = JSON.stringify({
        'ComicBookInfo/1.0': {
          credits: [
            { person: 'Grant Morrison', role: 'Writer' },
            { person: 'Dave McKean', role: 'Artist' },
          ],
          tags: [],
        },
      });
      mockZipFile(buildZipCommentOnly(comment));

      const r = await extractCbzMetadata('/book.cbz');
      expect(r?.authors).toHaveLength(1);
      expect(r?.authors[0].name).toBe('Grant Morrison');
    });

    it('extracts tags array', async () => {
      const comment = JSON.stringify({
        'ComicBookInfo/1.0': { tags: ['superhero', 'action'], credits: [] },
      });
      mockZipFile(buildZipCommentOnly(comment));

      const r = await extractCbzMetadata('/book.cbz');
      expect(r?.tags).toEqual(['superhero', 'action']);
    });

    it('extracts the genre string into deduplicated genres kept apart from tags', async () => {
      const comment = JSON.stringify({
        'ComicBookInfo/1.0': { genre: 'Superhero, Science Fiction, Superhero', tags: ['action'], credits: [] },
      });
      mockZipFile(buildZipCommentOnly(comment));

      const r = await extractCbzMetadata('/book.cbz');
      expect(r?.genres).toEqual(['Superhero', 'Science Fiction']);
      expect(r?.tags).toEqual(['action']);
    });

    it('leaves genres empty when genre is missing or not a string', async () => {
      for (const genre of [undefined, null, 42, ['Superhero']]) {
        const comment = JSON.stringify({ 'ComicBookInfo/1.0': { genre, tags: ['action'], credits: [] } });
        mockZipFile(buildZipCommentOnly(comment));

        const r = await extractCbzMetadata('/book.cbz');
        expect(r?.genres, `genre=${JSON.stringify(genre)}`).toEqual([]);
        expect(r?.tags).toEqual(['action']);
      }
    });

    it('preserves issue 0 as a valid series index (origin issues)', async () => {
      const comment = JSON.stringify({
        'ComicBookInfo/1.0': { issue: 0, credits: [], tags: [] },
      });
      mockZipFile(buildZipCommentOnly(comment));

      const r = await extractCbzMetadata('/book.cbz');
      expect(r?.seriesIndex).toBe('0');
    });
  });

  describe('error handling', () => {
    it('returns null when file open fails', async () => {
      mockOpen.mockRejectedValue(new Error('ENOENT'));
      expect(await extractCbzMetadata('/missing.cbz')).toBeNull();
    });

    it('returns null when ZIP has no ComicInfo.xml and no valid JSON comment', async () => {
      const emptyZip = Buffer.from([0x50, 0x4b, 0x05, 0x06, ...new Array(18).fill(0)]);
      mockZipFile(emptyZip);
      expect(await extractCbzMetadata('/empty.cbz')).toBeNull();
    });

    it('returns null when ComicInfo.xml has no ComicInfo root element', async () => {
      const xml = `<SomeOtherRoot><Title>Test</Title></SomeOtherRoot>`;
      mockZipFile(buildZipWithComicInfo(xml));
      expect(await extractCbzMetadata('/bad.cbz')).toBeNull();
    });
  });
});

describe('extractCb7Metadata', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockReadFile.mockResolvedValue(Buffer.from('7z') as unknown as Buffer);
  });

  it('parses ComicInfo.xml and cleans up wasm VFS artifacts', async () => {
    const fsApi = {
      open: vi.fn().mockReturnValue(1),
      write: vi.fn(),
      close: vi.fn(),
      mkdir: vi.fn(),
      readFile: vi.fn().mockReturnValue(Uint8Array.from(Buffer.from('<ComicInfo><Title>CB7 Comic</Title></ComicInfo>'))),
      readdir: vi.fn().mockReturnValue(['.', '..', 'ComicInfo.xml']),
      unlink: vi.fn(),
      rmdir: vi.fn(),
    };

    mockGetSevenZip.mockResolvedValue({ FS: fsApi, callMain: vi.fn() } as any);

    const result = await extractCb7Metadata('/book.cb7');

    expect(result?.title).toBe('CB7 Comic');
    expect(fsApi.rmdir).toHaveBeenCalled();
    expect(fsApi.unlink).toHaveBeenCalled();
  });

  it('cleans up artifacts even when extraction command throws', async () => {
    const fsApi = {
      open: vi.fn().mockReturnValue(1),
      write: vi.fn(),
      close: vi.fn(),
      mkdir: vi.fn(),
      readFile: vi.fn(),
      readdir: vi.fn().mockReturnValue(['.', '..']),
      unlink: vi.fn(),
      rmdir: vi.fn(),
    };
    const callMain = vi.fn().mockImplementation(() => {
      throw new Error('extract failed');
    });

    mockGetSevenZip.mockResolvedValue({ FS: fsApi, callMain } as any);

    await expect(extractCb7Metadata('/book.cb7')).resolves.toBeNull();
    expect(fsApi.rmdir).toHaveBeenCalled();
    expect(fsApi.unlink).toHaveBeenCalled();
  });
});
