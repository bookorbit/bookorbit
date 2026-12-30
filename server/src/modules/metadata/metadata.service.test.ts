vi.mock('fs/promises', () => ({
  readFile: vi.fn(),
  stat: vi.fn(),
}));

vi.mock('./lib/cbz-metadata', () => ({
  extractCbzMetadata: vi.fn(),
  extractCbrMetadata: vi.fn(),
  extractCb7Metadata: vi.fn(),
}));

vi.mock('./lib/epub', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./lib/epub')>()),
  extractEpubMetadata: vi.fn(),
}));

vi.mock('./lib/cover-epub', () => ({
  extractEpubCover: vi.fn().mockImplementation(() => Promise.resolve(null)),
  extractEpubAudioCover: vi.fn().mockImplementation(() => Promise.resolve(null)),
}));

vi.mock('./lib/cover-fb2', () => ({
  extractFb2Cover: vi.fn().mockImplementation(() => Promise.resolve(null)),
}));

vi.mock('./lib/cover-cbz', () => ({
  extractCbzCover: vi.fn().mockImplementation(() => Promise.resolve(null)),
}));

vi.mock('./lib/cover-cbr', () => ({
  extractCbrCover: vi.fn().mockImplementation(() => Promise.resolve(null)),
}));

vi.mock('./lib/cover-cb7', () => ({
  extractCb7Cover: vi.fn().mockImplementation(() => Promise.resolve(null)),
}));

vi.mock('./lib/filename-parser', () => ({
  parseBookFilename: vi.fn(),
}));

vi.mock('./lib/fb2-parser', () => ({
  parseFb2File: vi.fn(),
}));

vi.mock('./lib/mobi-parser', () => ({
  parseMobiFile: vi.fn(),
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  extractMobiCover: (_path: string) => Promise.resolve(null),
}));

vi.mock('./lib/pdf-parser', () => ({
  parsePdfFile: vi.fn(),
}));

vi.mock('./extractors/audio.extractor', () => ({
  extractAudioMetadata: vi.fn().mockImplementation(() =>
    Promise.resolve({
      title: null,
      subtitle: null,
      authors: [],
      narrators: [],
      publisher: null,
      publishedYear: null,
      description: null,
      language: null,
      seriesName: null,
      seriesIndex: null,
      genres: [],
      audibleId: null,
      durationSeconds: null,
      chapters: [],
      coverBytes: null,
    }),
  ),
  probeAudioFile: vi.fn().mockImplementation(() => Promise.resolve(null)),
  probeAudioChapters: vi.fn().mockImplementation(() => Promise.resolve({ chapters: [], durationMs: null })),
}));

vi.mock('dns/promises', () => ({ lookup: vi.fn() }));
vi.mock('undici', async (importOriginal) => ({ ...(await importOriginal<typeof import('undici')>()), fetch: vi.fn() }));

import { readIssuePath } from '@bookorbit/types';
import { lookup } from 'dns/promises';
import { fetch as undiciFetch } from 'undici';
import sharp from 'sharp';
import { PgDialect } from 'drizzle-orm/pg-core';
import { readFile, stat } from 'fs/promises';
import { Logger } from '@nestjs/common';

import { authors, bookAuthors, bookGenres, bookTags, genres, tags } from '../../db/schema';
import { extractCbzMetadata, type ParsedCbzMetadata } from './lib/cbz-metadata';
import { extractCbzCover } from './lib/cover-cbz';
import { compressedTextChunks, pngChunk, pngChunkTypes, pngClaimingSize, progressiveJpeg, withPngChunks } from './lib/cover-test-fixtures';
import { extractEpubAudioCover, extractEpubCover } from './lib/cover-epub';
import { extractEpubMetadata } from './lib/epub';
import { parseBookFilename } from './lib/filename-parser';
import { parseMobiFile } from './lib/mobi-parser';
import { parsePdfFile } from './lib/pdf-parser';
import { extractAudioMetadata, probeAudioChapters, probeAudioFile, type AudioFileProbe } from './extractors/audio.extractor';
import { METADATA_AUTHORS_REPLACED } from './metadata-events.service';
import { MetadataService } from './metadata.service';
import { MetadataExtractionService } from './metadata-extraction.service';
import { NameRuleSet } from '../name-rules/name-rule-set';

const mockReadFile = readFile as MockedFunction<typeof readFile>;
const mockParseBookFilename = parseBookFilename as MockedFunction<typeof parseBookFilename>;
const mockParseMobiFile = parseMobiFile as MockedFunction<typeof parseMobiFile>;
const mockParsePdfFile = parsePdfFile as MockedFunction<typeof parsePdfFile>;
const mockExtractEpubCover = extractEpubCover as MockedFunction<typeof extractEpubCover>;
const mockExtractEpubAudioCover = extractEpubAudioCover as MockedFunction<typeof extractEpubAudioCover>;
const mockExtractEpubMetadata = extractEpubMetadata as MockedFunction<typeof extractEpubMetadata>;
const mockExtractCbzMetadata = extractCbzMetadata as MockedFunction<typeof extractCbzMetadata>;
const mockExtractCbzCover = extractCbzCover as MockedFunction<typeof extractCbzCover>;
const mockExtractAudioMetadata = extractAudioMetadata as MockedFunction<typeof extractAudioMetadata>;
const mockProbeAudioFile = probeAudioFile as MockedFunction<typeof probeAudioFile>;
const audioProbe = (durationSeconds: number | null): AudioFileProbe | null =>
  durationSeconds === null ? null : { durationSeconds, durationMs: durationSeconds * 1000, chapters: [] };
const mockProbeAudioChapters = probeAudioChapters as MockedFunction<typeof probeAudioChapters>;
// A file read writes all of a book's name lists in one transaction and announces the authors after it.
const IN_RELATION_TRANSACTION = expect.objectContaining({ executor: expect.anything() });
const AUTHORS_IN_RELATION_TRANSACTION = expect.objectContaining({ executor: expect.anything(), emitEvent: false });

const makeDb = () => {
  const updateWhere = vi.fn().mockResolvedValue(undefined);
  const updateSet = vi.fn().mockReturnValue({ where: updateWhere });

  const deleteWhere = vi.fn().mockResolvedValue(undefined);
  const deleteBuilder = { where: deleteWhere };

  const selectLimit = vi.fn().mockResolvedValue([]);
  const selectWhereResult = {
    limit: selectLimit,
    then: (onFulfilled: (value: unknown[]) => unknown, onRejected?: (reason: unknown) => unknown) =>
      Promise.resolve([]).then(onFulfilled, onRejected),
  };
  const selectWhere = vi.fn().mockReturnValue(selectWhereResult);
  const selectFrom = vi.fn().mockReturnValue({ where: selectWhere, leftJoin: vi.fn().mockReturnValue({ where: selectWhere }) });

  const insertReturning = vi.fn().mockResolvedValue([]);
  const insertOnConflictDoNothing = vi.fn().mockResolvedValue(undefined);
  const insertValues = vi.fn().mockReturnValue({
    returning: insertReturning,
    onConflictDoNothing: insertOnConflictDoNothing,
  });

  const db: any = {
    update: vi.fn().mockReturnValue({ set: updateSet }),
    delete: vi.fn().mockReturnValue(deleteBuilder),
    select: vi.fn().mockReturnValue({ from: selectFrom }),
    insert: vi.fn().mockReturnValue({ values: insertValues }),
    execute: vi.fn().mockResolvedValue({ rowCount: 0, rows: [] }),
  };
  const transaction = vi.fn().mockImplementation(async (callback: (tx: typeof db) => Promise<unknown>) => callback(db));
  db.transaction = transaction;

  return {
    db,
    updateSet,
    updateWhere,
    deleteWhere,
    selectLimit,
    insertValues,
    transaction,
  };
};

describe('MetadataService', () => {
  const embedder = { embedBook: vi.fn().mockResolvedValue(undefined) };
  let defaultCoverStore: ReturnType<typeof makeCoverStore>;
  let audiobookChapters: { applyFileChapters: ReturnType<typeof vi.fn>; fileChapterHints: ReturnType<typeof vi.fn> };

  function makeCoverStore() {
    return {
      mediaFor: vi.fn(),
      chooseWriteMedium: vi.fn().mockResolvedValue('ebook'),
      saveExtracted: vi.fn().mockResolvedValue(true),
      chooseSidecarMedium: vi.fn().mockResolvedValue('ebook'),
      hasActiveSlot: vi.fn().mockResolvedValue(false),
    };
  }

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(lookup).mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never);

    embedder.embedBook.mockResolvedValue(undefined);
    defaultCoverStore = makeCoverStore();
    audiobookChapters = { applyFileChapters: vi.fn().mockResolvedValue(true), fileChapterHints: vi.fn().mockResolvedValue([]) };

    mockReadFile.mockResolvedValue('');
    mockParseBookFilename.mockReturnValue({ title: 'Fallback Title', publishedYear: 2001 });
    mockParseMobiFile.mockResolvedValue(null);
    mockParsePdfFile.mockResolvedValue(null);
    mockExtractCbzMetadata.mockResolvedValue(null);
    mockExtractCbzCover.mockResolvedValue(null);
    mockExtractEpubMetadata.mockResolvedValue(null);
    mockExtractEpubCover.mockResolvedValue(null);
    mockExtractAudioMetadata.mockResolvedValue({
      title: null,
      subtitle: null,
      authors: [],
      narrators: [],
      publisher: null,
      publishedYear: null,
      description: null,
      language: null,
      seriesName: null,
      seriesIndex: null,
      genres: [],
      audibleId: null,
      durationSeconds: null,
      chapters: [],
      coverBytes: null,
    });
    mockProbeAudioFile.mockResolvedValue(null);
    mockProbeAudioChapters.mockResolvedValue({ chapters: [], durationMs: null });
  });

  function makeService(
    db: unknown,
    metadataEvents?: unknown,
    overrides?: {
      scoreService?: { calculateAndSave: ReturnType<typeof vi.fn> };
      narratorService?: { replaceForBook: ReturnType<typeof vi.fn> };
      comicMetadataRepository?: { upsert: ReturnType<typeof vi.fn> };
      bookMetadataLockService?: {
        isFieldLocked: ReturnType<typeof vi.fn>;
        filterAutomatedBookUpdate?: ReturnType<typeof vi.fn>;
      };
      embedder?: { embedBook: ReturnType<typeof vi.fn> } | null;
      seriesExpectedCount?: { record: ReturnType<typeof vi.fn> };
      seriesIdentity?: { resolveMetadataPatch: ReturnType<typeof vi.fn> };
      seriesMemberships?: { syncPrimaryFromMetadata: ReturnType<typeof vi.fn>; syncOrderDates: ReturnType<typeof vi.fn> };
      issueNaming?: { read: ReturnType<typeof vi.fn>; noteStored: ReturnType<typeof vi.fn> };
      nameRules?: { apply: (names: any) => Promise<any> };
      coverStore?: {
        mediaFor?: ReturnType<typeof vi.fn>;
        chooseWriteMedium?: ReturnType<typeof vi.fn>;
        saveExtracted: ReturnType<typeof vi.fn>;
        chooseSidecarMedium?: ReturnType<typeof vi.fn>;
        hasActiveSlot?: ReturnType<typeof vi.fn>;
      };
    },
  ) {
    return new MetadataService(
      db as never,
      new MetadataExtractionService({ extractMetadata: vi.fn(), extractCover: vi.fn() } as never),
      (overrides?.scoreService ?? { calculateAndSave: vi.fn().mockResolvedValue(undefined) }) as never,
      (overrides?.narratorService ?? { replaceForBook: vi.fn().mockResolvedValue(undefined) }) as never,
      (overrides?.comicMetadataRepository ?? { upsert: vi.fn().mockResolvedValue(undefined) }) as never,
      (overrides?.bookMetadataLockService ?? {
        isFieldLocked: vi.fn().mockResolvedValue(false),
        filterAutomatedBookUpdate: vi.fn().mockImplementation((_bookId: number, dto: unknown) => Promise.resolve({ dto, skippedFields: [] })),
      }) as never,
      (overrides?.coverStore ?? defaultCoverStore) as never,
      audiobookChapters as never,
      { ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe', scanReader: 'builtin' },
      (overrides?.embedder ?? embedder) as never,
      metadataEvents as never,
      overrides?.seriesIdentity as never,
      overrides?.seriesMemberships as never,
      overrides?.seriesExpectedCount as never,
      overrides?.issueNaming as never,
      overrides?.nameRules as never,
    );
  }

  function stubEpubCoverExtraction(cover: Buffer): void {
    mockExtractEpubMetadata.mockResolvedValueOnce({
      title: 'Refreshable book',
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
      pageCount: null,
      googleBooksId: null,
      goodreadsId: null,
      amazonId: null,
      hardcoverId: null,
      hardcoverEditionId: null,
      openLibraryId: null,
      ranobedbId: null,
      itunesId: null,
      coverBuffer: null,
    });
    mockExtractEpubCover.mockResolvedValueOnce(cover);
  }

  describe('remembered names and blocked genres', () => {
    const set = new NameRuleSet(
      [
        { kind: 'author', fromKey: 'steve king', toNames: ['Stephen King'] },
        { kind: 'series', fromKey: 'dt', toNames: ['The Dark Tower'] },
      ],
      new Set(['ebooks']),
    );
    const nameRules = { apply: (names: any) => Promise.resolve(set.apply(names)) };

    afterEach(() => vi.restoreAllMocks());

    it('saves what a file says under the remembered names, without blocked genres', async () => {
      const { db } = makeDb();
      const service = makeService(db, undefined, { nameRules });
      vi.spyOn(MetadataExtractionService.prototype, 'extract').mockResolvedValueOnce({
        authors: [{ name: 'Steve King', sortName: 'King, Steve' }],
        genres: ['Ebooks', 'Western'],
        cover: null,
      });
      const replaceAuthors = vi.spyOn(service, 'replaceAuthors').mockResolvedValue([]);
      const replaceGenres = vi.spyOn(service, 'replaceGenres').mockResolvedValue(undefined);

      await service.extractAndSaveWithRegex(9, [{ key: 'embedded', absolutePath: '/books/file.epub', format: 'epub' }], {}, ['embedded']);

      expect(replaceAuthors).toHaveBeenCalledWith(9, [{ name: 'Stephen King', sortName: null }], AUTHORS_IN_RELATION_TRANSACTION);
      expect(replaceGenres).toHaveBeenCalledWith(9, ['Western'], IN_RELATION_TRANSACTION);
    });

    it('applies them to what path rules decide for a book already in the library', async () => {
      const { db, updateSet, selectLimit } = makeDb();
      selectLimit.mockResolvedValueOnce([{ title: 'Stored', seriesName: null, seriesIndex: null, publishedYear: null, publishedDate: null }]);
      const service = makeService(db, undefined, { nameRules });
      vi.spyOn(MetadataExtractionService.prototype, 'extract').mockResolvedValueOnce({ authors: [], genres: [], cover: null });

      const changed = await service.applyRegexMetadataRules(
        9,
        [{ key: 'embedded', absolutePath: '/books/file.cbz', format: 'cbz' }],
        { seriesName: 'DT' },
        ['embedded', 'regex'],
      );

      expect(changed).toBe('updated');
      expect(updateSet.mock.calls[0][0]).toMatchObject({ seriesName: 'The Dark Tower' });
    });
  });

  describe('regex extraction persistence', () => {
    describe.each(['epub', 'm4b'])('%s relations', (format) => {
      afterEach(() => vi.restoreAllMocks());

      it.each([
        { label: 'neither relation', authors: [], genres: [] },
        { label: 'only authors', authors: [{ name: 'File Author', sortName: null }], genres: [] },
        { label: 'only genres', authors: [], genres: ['Mystery'] },
      ])('preserves omitted relations when the file supplies $label', async ({ authors, genres }) => {
        const { db, updateSet } = makeDb();
        const service = makeService(db);
        vi.spyOn(MetadataExtractionService.prototype, 'extract').mockResolvedValueOnce({ title: 'File title', authors, genres, cover: null });
        const replaceAuthors = vi.spyOn(service, 'replaceAuthors').mockResolvedValue([]);
        const replaceGenres = vi.spyOn(service, 'replaceGenres').mockResolvedValue(undefined);
        await service.extractAndSaveWithRegex(
          9,
          [{ key: 'embedded', absolutePath: `/books/file.${format}`, format }],
          { seriesName: 'Path Series' },
          ['regex', 'embedded'],
        );
        expect(updateSet).toHaveBeenCalledWith(expect.objectContaining({ title: 'File title', seriesName: 'Path Series' }));
        if (authors.length) expect(replaceAuthors).toHaveBeenCalledWith(9, authors, AUTHORS_IN_RELATION_TRANSACTION);
        else expect(replaceAuthors).not.toHaveBeenCalled();
        if (genres.length) expect(replaceGenres).toHaveBeenCalledWith(9, genres, IN_RELATION_TRANSACTION);
        else expect(replaceGenres).not.toHaveBeenCalled();
      });

      it.each([
        { fileAuthors: [], precedence: ['embedded', 'regex'], expected: 'Regex Author' },
        { fileAuthors: [{ name: 'File Author', sortName: null }], precedence: ['regex', 'embedded'], expected: 'Regex Author' },
        { fileAuthors: [{ name: 'File Author', sortName: null }], precedence: ['embedded', 'regex'], expected: 'File Author' },
      ])('merges authors using $precedence with $fileAuthors', async ({ fileAuthors, precedence, expected }) => {
        const { db } = makeDb();
        const service = makeService(db);
        vi.spyOn(MetadataExtractionService.prototype, 'extract').mockResolvedValueOnce({ authors: fileAuthors, genres: [], cover: null });
        const replaceAuthors = vi.spyOn(service, 'replaceAuthors').mockResolvedValue([]);
        const replaceGenres = vi.spyOn(service, 'replaceGenres').mockResolvedValue(undefined);
        await service.extractAndSaveWithRegex(
          9,
          [{ key: 'embedded', absolutePath: `/books/file.${format}`, format }],
          { authors: ['Regex Author'] },
          precedence,
        );
        expect(replaceAuthors).toHaveBeenCalledWith(9, [{ name: expected, sortName: null }], AUTHORS_IN_RELATION_TRANSACTION);
        expect(replaceGenres).not.toHaveBeenCalled();
      });

      it('respects relation locks after merging regex and file metadata', async () => {
        const { db } = makeDb();
        const filter = vi.fn().mockImplementation((_bookId, dto) =>
          Promise.resolve({
            dto: { ...dto, authors: undefined, genres: undefined },
            skippedFields: ['authors', 'genres'],
          }),
        );
        const service = makeService(db, undefined, { bookMetadataLockService: { isFieldLocked: vi.fn(), filterAutomatedBookUpdate: filter } });
        vi.spyOn(MetadataExtractionService.prototype, 'extract').mockResolvedValueOnce({ authors: [], genres: ['Mystery'], cover: null });
        const replaceAuthors = vi.spyOn(service, 'replaceAuthors');
        const replaceGenres = vi.spyOn(service, 'replaceGenres');
        await service.extractAndSaveWithRegex(
          9,
          [{ key: 'embedded', absolutePath: `/books/file.${format}`, format }],
          { authors: ['Regex Author'] },
          ['regex', 'embedded'],
        );
        expect(filter).toHaveBeenCalledWith(9, expect.objectContaining({ authors: ['Regex Author'], genres: ['Mystery'] }));
        expect(replaceAuthors).not.toHaveBeenCalled();
        expect(replaceGenres).not.toHaveBeenCalled();
      });

      it('retains empty relation replacement for file-only extraction', async () => {
        const { db } = makeDb();
        const service = makeService(db);
        vi.spyOn(MetadataExtractionService.prototype, 'extract').mockResolvedValueOnce({ authors: [], genres: [], cover: null });
        const replaceAuthors = vi.spyOn(service, 'replaceAuthors');
        const replaceGenres = vi.spyOn(service, 'replaceGenres');
        await service.extractAndSave(9, `/books/file.${format}`, format);
        expect(replaceAuthors).toHaveBeenCalledWith(9, [], AUTHORS_IN_RELATION_TRANSACTION);
        expect(replaceGenres).toHaveBeenCalledWith(9, [], IN_RELATION_TRANSACTION);
        expect(db.delete).toHaveBeenCalledWith(bookAuthors);
        expect(db.delete).toHaveBeenCalledWith(bookGenres);
      });
    });

    describe('series units from path rules', () => {
      const comic = [{ key: 'embedded', absolutePath: '/comics/Berserk/Berserk v03 c012.cbz', format: 'cbz' }];
      const chapter = { seriesName: 'Berserk', seriesIndex: '12', seriesUnit: 'chapter' as const, seriesVolumeIndex: '3' };

      afterEach(() => vi.restoreAllMocks());

      it('writes the unit and volume number with the number the rule read', async () => {
        const { db, updateSet } = makeDb();
        const service = makeService(db);
        vi.spyOn(MetadataExtractionService.prototype, 'extract').mockResolvedValueOnce({ authors: [], genres: [], cover: null });

        await service.extractAndSaveWithRegex(9, comic, chapter, ['regex', 'embedded'], { units: true });

        expect(updateSet).toHaveBeenCalledWith(expect.objectContaining({ seriesIndex: '12', seriesUnit: 'chapter', seriesVolumeIndex: '3' }));
      });

      it('keeps the unit when ComicInfo supplied the same number, and drops it when the numbers differ', async () => {
        for (const [fileNumber, expectUnit] of [
          ['12', true],
          ['5', false],
        ] as const) {
          const { db, updateSet } = makeDb();
          const service = makeService(db);
          vi.spyOn(MetadataExtractionService.prototype, 'extract').mockResolvedValueOnce({
            seriesName: 'Berserk',
            seriesIndex: fileNumber,
            authors: [],
            genres: [],
            cover: null,
          });

          await service.extractAndSaveWithRegex(9, comic, chapter, ['embedded', 'regex'], { units: true });

          const written = updateSet.mock.calls.map((call) => call[0]).find((patch) => 'seriesIndex' in patch);
          expect(written).toMatchObject({ seriesIndex: fileNumber });
          if (expectUnit) expect(written).toMatchObject({ seriesUnit: 'chapter' });
          else expect(written).not.toHaveProperty('seriesUnit');
          vi.restoreAllMocks();
        }
      });

      describe('when the path names no volume', () => {
        const silent = { seriesName: 'Batman', seriesIndex: '17' };
        const stored = { title: 'Knightfall', seriesName: 'Batman', seriesIndex: '17', seriesUnit: 'issue', seriesVolumeIndex: '2' };

        it.each([
          ['keeps the stored volume at the same number', '17', false],
          ['clears it when the number changed', '16', true],
        ])('a rescan %s', async (_case, seriesIndex, clears) => {
          const { db, updateSet, selectLimit } = makeDb();
          selectLimit.mockResolvedValueOnce([{ ...stored, seriesIndex }]);
          vi.spyOn(MetadataExtractionService.prototype, 'extract').mockResolvedValueOnce({ ...silent, authors: [], genres: [], cover: null });

          await makeService(db).extractAndSaveWithRegex(9, comic, silent, ['embedded', 'regex'], { units: true });

          const written = updateSet.mock.calls.map((call) => call[0]).find((patch) => 'seriesIndex' in patch);
          if (clears) expect(written).toMatchObject({ seriesUnit: null, seriesVolumeIndex: null });
          else {
            expect(written).not.toHaveProperty('seriesUnit');
            expect(written).not.toHaveProperty('seriesVolumeIndex');
          }
        });

        it('a kept issue still keeps its run Count off the series', async () => {
          const { db, selectLimit } = makeDb();
          selectLimit.mockResolvedValueOnce([stored]).mockResolvedValueOnce([{ seriesUnit: 'issue' }]);
          const seriesExpectedCount = { record: vi.fn() };
          vi.spyOn(MetadataExtractionService.prototype, 'extract').mockResolvedValueOnce({
            ...silent,
            seriesTotalBooks: 52,
            authors: [],
            genres: [],
            cover: null,
          });

          const service = makeService(db);
          Object.assign(service, { seriesExpectedCount });
          await service.extractAndSaveWithRegex(9, comic, silent, ['embedded', 'regex'], { units: true });

          expect(seriesExpectedCount.record).not.toHaveBeenCalled();
        });

        it('re-applying the rules keeps the stored volume', async () => {
          const { db, updateSet, selectLimit } = makeDb();
          selectLimit.mockResolvedValueOnce([{ ...stored, publishedYear: null, publishedDate: null }]);
          vi.spyOn(MetadataExtractionService.prototype, 'extract').mockResolvedValueOnce({ ...silent, authors: [], genres: [], cover: null });

          expect(await makeService(db).applyRegexMetadataRules(9, comic, silent, ['embedded', 'regex'], { units: true })).toBe('unchanged');
          expect(updateSet).not.toHaveBeenCalled();
        });

        it('re-applying the rules still clears a unit that has no volume', async () => {
          const { db, updateSet, selectLimit } = makeDb();
          selectLimit.mockResolvedValueOnce([{ ...stored, seriesUnit: 'volume', seriesVolumeIndex: null, publishedYear: null, publishedDate: null }]);
          vi.spyOn(MetadataExtractionService.prototype, 'extract').mockResolvedValueOnce({ ...silent, authors: [], genres: [], cover: null });

          expect(await makeService(db).applyRegexMetadataRules(9, comic, silent, ['embedded', 'regex'], { units: true })).toBe('updated');
          expect(updateSet.mock.calls[0][0]).toMatchObject({ seriesUnit: null, seriesVolumeIndex: null });
        });
      });

      it('never writes a unit for a file that is not a comic', async () => {
        const { db, updateSet } = makeDb();
        const service = makeService(db);
        vi.spyOn(MetadataExtractionService.prototype, 'extract').mockResolvedValueOnce({ authors: [], genres: [], cover: null });

        await service.extractAndSaveWithRegex(9, comic, chapter, ['regex', 'embedded'], { units: false });

        const written = updateSet.mock.calls.map((call) => call[0]).find((patch) => 'seriesIndex' in patch);
        expect(written).not.toHaveProperty('seriesUnit');
      });

      it('keeps the unit out when the series number is locked', async () => {
        const { db, updateSet } = makeDb();
        const filter = vi
          .fn()
          .mockImplementation((_bookId, dto) =>
            Promise.resolve({ dto: { ...dto, seriesName: undefined, seriesIndex: undefined }, skippedFields: ['seriesName', 'seriesIndex'] }),
          );
        const service = makeService(db, undefined, { bookMetadataLockService: { isFieldLocked: vi.fn(), filterAutomatedBookUpdate: filter } });
        vi.spyOn(MetadataExtractionService.prototype, 'extract').mockResolvedValueOnce({ title: 'Kept', authors: [], genres: [], cover: null });

        await service.extractAndSaveWithRegex(9, comic, chapter, ['regex', 'embedded'], { units: true });

        for (const [patch] of updateSet.mock.calls) expect(patch).not.toHaveProperty('seriesUnit');
      });

      it('re-applying rules sets a unit on a book that already has the number', async () => {
        const { db, updateSet, selectLimit } = makeDb();
        selectLimit.mockResolvedValueOnce([
          {
            title: 'Berserk',
            seriesName: 'Berserk',
            seriesIndex: '12',
            seriesUnit: null,
            seriesVolumeIndex: null,
            publishedYear: null,
            publishedDate: null,
          },
        ]);
        const service = makeService(db);
        vi.spyOn(MetadataExtractionService.prototype, 'extract').mockResolvedValueOnce({ authors: [], genres: [], cover: null });

        expect(await service.applyRegexMetadataRules(9, comic, chapter, ['regex', 'embedded'], { units: true })).toBe('updated');
        expect(updateSet.mock.calls[0][0]).toMatchObject({ seriesIndex: '12', seriesUnit: 'chapter', seriesVolumeIndex: '3' });
      });

      it('re-applying rules leaves a unit alone on a book whose number was changed by hand', async () => {
        const { db, updateSet, selectLimit } = makeDb();
        selectLimit.mockResolvedValueOnce([
          {
            title: 'Berserk',
            seriesName: 'Berserk',
            seriesIndex: '40',
            seriesUnit: null,
            seriesVolumeIndex: null,
            publishedYear: null,
            publishedDate: null,
          },
        ]);
        const service = makeService(db);
        vi.spyOn(MetadataExtractionService.prototype, 'extract').mockResolvedValueOnce({
          seriesName: 'Berserk',
          seriesIndex: '40',
          authors: [],
          genres: [],
          cover: null,
        });

        expect(await service.applyRegexMetadataRules(9, comic, chapter, ['embedded', 'regex'], { units: true })).toBe('unchanged');
        expect(updateSet).not.toHaveBeenCalled();
      });
    });

    describe('keeping the volume a file was filed under', () => {
      const filed = { seriesUnit: 'issue', seriesVolumeIndex: '2', seriesIndex: '17' } as const;
      const stored = { seriesName: 'Batman', seriesIndex: '17', seriesVolumeIndex: null };

      it('puts it back on a book whose new path did not name it', async () => {
        const { db, updateSet, selectLimit } = makeDb();
        selectLimit.mockResolvedValueOnce([{ ...stored, seriesIndex: '017' }]);

        await makeService(db).keepFiledVolume(9, filed);

        expect(updateSet).toHaveBeenCalledWith(expect.objectContaining({ seriesUnit: 'issue', seriesVolumeIndex: '2' }));
      });

      it.each([
        ['a volume the path named', { ...stored, seriesVolumeIndex: '3' }],
        ['a number the path changed', { ...stored, seriesIndex: '18' }],
        ['a book with no number', { ...stored, seriesIndex: null }],
        ['a book in no series', { ...stored, seriesName: null }],
      ])('leaves %s alone', async (_case, current) => {
        const { db, updateSet, selectLimit } = makeDb();
        selectLimit.mockResolvedValueOnce([current]);

        await makeService(db).keepFiledVolume(9, filed);

        expect(updateSet).not.toHaveBeenCalled();
      });

      it('leaves a locked series number alone', async () => {
        const { db, updateSet, selectLimit } = makeDb();
        selectLimit.mockResolvedValueOnce([stored]);
        const filterAutomatedBookUpdate = vi.fn().mockResolvedValue({ dto: {}, skippedFields: ['seriesIndex'] });
        const service = makeService(db, undefined, { bookMetadataLockService: { isFieldLocked: vi.fn(), filterAutomatedBookUpdate } });

        await service.keepFiledVolume(9, filed);

        expect(updateSet).not.toHaveBeenCalled();
      });
    });

    describe('applying path rules to books already in a library', () => {
      const sources = [{ key: 'embedded', absolutePath: '/comics/Saga/Saga #12.cbz', format: 'cbz' }];
      const precedence = ['embedded', 'opfFile', 'regex'];
      const stored = { title: 'Fetched title', seriesName: null, seriesIndex: null, publishedYear: null, publishedDate: null };

      afterEach(() => vi.restoreAllMocks());

      it('writes only the fields the rules decide and never reads the cover', async () => {
        const { db, updateSet, selectLimit } = makeDb();
        selectLimit.mockResolvedValueOnce([stored]);
        const scoreService = { calculateAndSave: vi.fn().mockResolvedValue(undefined) };
        const service = makeService(db, undefined, { scoreService });
        const extraction = vi
          .spyOn(MetadataExtractionService.prototype, 'extract')
          .mockResolvedValueOnce({ title: 'File title', authors: [], genres: [], cover: null });

        const changed = await service.applyRegexMetadataRules(
          9,
          sources,
          { title: 'Regex title', seriesName: 'Saga', seriesIndex: '12' },
          precedence,
        );

        expect(changed).toBe('updated');
        expect(extraction).toHaveBeenCalledWith('/comics/Saga/Saga #12.cbz', 'cbz', { cover: false });
        expect(updateSet).toHaveBeenCalledTimes(1);
        expect(updateSet.mock.calls[0][0]).toMatchObject({ seriesName: 'Saga', seriesIndex: '12' });
        expect(updateSet.mock.calls[0][0]).not.toHaveProperty('title');
        expect(scoreService.calculateAndSave).toHaveBeenCalledWith(9);
      });

      it('adds the run year to a series the file names without it', async () => {
        const { db, updateSet, selectLimit } = makeDb();
        selectLimit.mockResolvedValueOnce([{ ...stored, seriesName: 'Batman', seriesIndex: '12' }]);
        const service = makeService(db);
        vi.spyOn(MetadataExtractionService.prototype, 'extract').mockResolvedValueOnce({
          seriesName: 'Batman',
          seriesIndex: '12',
          authors: [],
          genres: [],
          cover: null,
        });

        const changed = await service.applyRegexMetadataRules(9, sources, { seriesName: 'Batman (2016)', seriesIndex: '12' }, precedence);

        expect(changed).toBe('updated');
        expect(updateSet.mock.calls[0][0]).toMatchObject({ seriesName: 'Batman (2016)' });
        expect(updateSet.mock.calls[0][0]).not.toHaveProperty('seriesIndex');
      });

      it('leaves a series the file supplies alone when the file ranks above the rules', async () => {
        const { db, updateSet } = makeDb();
        const service = makeService(db);
        vi.spyOn(MetadataExtractionService.prototype, 'extract').mockResolvedValueOnce({
          seriesName: 'Detective Comics',
          seriesIndex: '7',
          authors: [],
          genres: [],
          cover: null,
        });

        const changed = await service.applyRegexMetadataRules(9, sources, { seriesName: 'Batman (2016)', seriesIndex: '12' }, precedence);

        expect(changed).toBe('unchanged');
        expect(updateSet).not.toHaveBeenCalled();
      });

      it('reports no change when the book already carries what the rules decide', async () => {
        const { db, updateSet, selectLimit } = makeDb();
        selectLimit.mockResolvedValueOnce([{ ...stored, seriesName: 'Saga', seriesIndex: '12' }]);
        const scoreService = { calculateAndSave: vi.fn() };
        const service = makeService(db, undefined, { scoreService });
        vi.spyOn(MetadataExtractionService.prototype, 'extract').mockResolvedValueOnce({ authors: [], genres: [], cover: null });

        expect(await service.applyRegexMetadataRules(9, sources, { seriesName: 'Saga', seriesIndex: '12' }, precedence)).toBe('unchanged');
        expect(updateSet).not.toHaveBeenCalled();
        expect(scoreService.calculateAndSave).not.toHaveBeenCalled();
      });

      it('writes nothing when no file of the book can be read', async () => {
        const { db, updateSet } = makeDb();
        const service = makeService(db);
        const extraction = vi.spyOn(MetadataExtractionService.prototype, 'extract').mockRejectedValue(new Error('EIO: i/o error'));

        const result = await service.applyRegexMetadataRules(
          9,
          [...sources, { key: 'opfFile', absolutePath: '/comics/Saga/metadata.opf', format: 'opf' }],
          { title: 'Regex title', seriesName: 'Saga', seriesIndex: '12' },
          precedence,
        );

        expect(result).toBe('unreadable');
        expect(extraction).toHaveBeenCalledTimes(2);
        expect(updateSet).not.toHaveBeenCalled();
      });

      it('lets the rules lead when the files simply carry no metadata', async () => {
        const { db, updateSet, selectLimit } = makeDb();
        selectLimit.mockResolvedValueOnce([stored]);
        const service = makeService(db);
        vi.spyOn(MetadataExtractionService.prototype, 'extract').mockResolvedValueOnce(null);

        expect(await service.applyRegexMetadataRules(9, sources, { seriesName: 'Saga', seriesIndex: '12' }, precedence)).toBe('updated');
        expect(updateSet.mock.calls[0][0]).toMatchObject({ seriesName: 'Saga', seriesIndex: '12' });
      });

      it('respects locked fields', async () => {
        const { db, updateSet, selectLimit } = makeDb();
        selectLimit.mockResolvedValueOnce([stored]);
        const filter = vi.fn().mockResolvedValue({ dto: {}, skippedFields: ['seriesName', 'seriesIndex'] });
        const service = makeService(db, undefined, { bookMetadataLockService: { isFieldLocked: vi.fn(), filterAutomatedBookUpdate: filter } });
        vi.spyOn(MetadataExtractionService.prototype, 'extract').mockResolvedValueOnce({ authors: [], genres: [], cover: null });

        expect(await service.applyRegexMetadataRules(9, sources, { seriesName: 'Saga', seriesIndex: '12' }, precedence)).toBe('unchanged');
        expect(filter).toHaveBeenCalledWith(9, { seriesName: 'Saga', seriesIndex: '12' });
        expect(updateSet).not.toHaveBeenCalled();
      });
    });

    describe('a path that names a magazine issue', () => {
      const sources = [{ key: 'embedded', absolutePath: '/magazines/Edge/Edge 07-1993 No. 4.pdf', format: 'pdf' }];
      const precedence = ['embedded', 'regex'];
      const issue = readIssuePath('Edge/Edge July 1993 No. 4');
      const open = readIssuePath('Edge/Edge 07-1993');
      const fieldsOf = (reading: typeof issue) => ({ title: reading.title, seriesName: 'Edge', issue: reading });
      const exported = { title: 'Layout 1', seriesName: 'InDesign', seriesTotalBooks: 12, authors: [], genres: [], cover: null };
      const stored = {
        title: 'Layout 1',
        seriesName: null,
        seriesIndex: null,
        publishedYear: null,
        publishedDate: null,
        publishedDatePrecision: null,
        issueEndDate: null,
        issueNumberEnd: null,
        issueLabel: null,
        issueSpecial: null,
        kind: null,
      };
      const july = { publishedDate: '1993-07-01', publishedYear: 1993, publishedDatePrecision: 'month', issueEndDate: null };

      afterEach(() => vi.restoreAllMocks());

      function setup(locked: string[] = []) {
        const { db, updateSet, selectLimit } = makeDb();
        const seriesIdentity = { resolveMetadataPatch: vi.fn((patch: unknown) => Promise.resolve(patch)) };
        const seriesMemberships = { syncPrimaryFromMetadata: vi.fn().mockResolvedValue([]), syncOrderDates: vi.fn().mockResolvedValue(undefined) };
        const issueNaming = { read: vi.fn((fields: unknown) => Promise.resolve(fields)), noteStored: vi.fn().mockResolvedValue(undefined) };
        const seriesExpectedCount = { record: vi.fn().mockResolvedValue(undefined) };
        const guards: Record<string, string> = { publishedDate: 'publishedYear' };
        const service = makeService(db, undefined, {
          seriesIdentity,
          seriesMemberships,
          issueNaming,
          seriesExpectedCount,
          bookMetadataLockService: {
            isFieldLocked: vi.fn((_bookId: number, field: string) => Promise.resolve(locked.includes(field))),
            filterAutomatedBookUpdate: vi.fn((_bookId: number, dto: Record<string, unknown>) =>
              Promise.resolve({
                dto: Object.fromEntries(Object.entries(dto).filter(([field]) => !locked.includes(guards[field] ?? field))),
                skippedFields: [],
              }),
            ),
          },
        });
        const extract = vi.spyOn(MetadataExtractionService.prototype, 'extract').mockResolvedValue(exported);
        const written = () => Object.assign({}, ...updateSet.mock.calls.map(([patch]) => patch as object)) as Record<string, unknown>;
        return { service, seriesIdentity, seriesMemberships, issueNaming, seriesExpectedCount, extract, updateSet, selectLimit, written };
      }

      it('is stored as an issue with its date, number and name, whatever the file says', async () => {
        const made = setup();

        await made.service.extractAndSaveWithRegex(9, sources, fieldsOf(issue), precedence);

        expect(made.written()).toMatchObject({ title: 'Edge July 1993 No. 4', seriesName: 'Edge', seriesIndex: '4', issueNumberEnd: null, ...july });
        expect(made.seriesIdentity.resolveMetadataPatch).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
          kind: 'periodical',
          bookIds: [9],
        });
        expect(made.seriesMemberships.syncPrimaryFromMetadata).toHaveBeenCalledWith(9, expect.anything(), 'periodical');
      });

      it('gives its magazine no length and looks for no ISBN in its pages', async () => {
        const made = setup();

        await made.service.extractAndSaveWithRegex(9, sources, fieldsOf(issue), precedence);

        expect(made.seriesExpectedCount.record).not.toHaveBeenCalled();
        expect(made.extract).toHaveBeenCalledWith(sources[0]!.absolutePath, 'pdf', { isbn: false });
        expect(made.written()).not.toHaveProperty('isbn13');
      });

      it('is read by what is known of its magazine, and noted once it is stored', async () => {
        const made = setup();
        const known = { ...open, number: '7', date: { date: '1993-01-01', precision: 'year' as const, endDate: null } };
        made.issueNaming.read.mockResolvedValue({ ...fieldsOf(known), seriesName: 'Edge UK' });

        await made.service.extractAndSaveWithRegex(9, sources, fieldsOf(open), precedence);

        expect(made.written()).toMatchObject({
          seriesName: 'Edge UK',
          seriesIndex: '7',
          publishedDate: null,
          publishedYear: 1993,
          publishedDatePrecision: 'year',
        });
        expect(made.issueNaming.noteStored).toHaveBeenCalledExactlyOnceWith(9, known);
        expect(made.issueNaming.noteStored.mock.invocationCallOrder[0]).toBeGreaterThan(made.updateSet.mock.invocationCallOrder[0]!);
      });

      it('leaves what its name does not say as it is stored', async () => {
        const made = setup();

        await made.service.extractAndSaveWithRegex(9, sources, fieldsOf(readIssuePath('Edge/Scan')), precedence);

        for (const column of [
          'seriesIndex',
          'issueNumberEnd',
          'publishedDate',
          'publishedYear',
          'publishedDatePrecision',
          'issueLabel',
          'issueSpecial',
        ]) {
          expect(made.written(), column).not.toHaveProperty(column);
        }
      });

      it('keeps a locked date, and with it the name on the cover', async () => {
        const made = setup(['publishedYear']);

        await made.service.extractAndSaveWithRegex(9, sources, fieldsOf({ ...issue, label: 'Annual', special: true }), precedence);

        for (const column of [...Object.keys(july), 'issueLabel', 'issueSpecial']) expect(made.written(), column).not.toHaveProperty(column);
        expect(made.written()).toMatchObject({ seriesName: 'Edge', seriesIndex: '4' });
      });

      describe('whose file got a new name', () => {
        const before = readIssuePath('Edge/Edge No. 1207 Special');
        const after = readIssuePath('Edge/Edge 2012-07');
        const asBefore = { seriesIndex: '1207', seriesVolumeIndex: null, issueLabel: before.label, issueSpecial: before.special, kind: 'periodical' };
        const rename = async (row: Record<string, unknown>, locked: string[] = []) => {
          const made = setup(locked);
          made.selectLimit.mockResolvedValueOnce([{ ...stored, ...row }]);
          await made.service.extractAndSaveWithRegex(9, sources, fieldsOf(after), precedence, { units: false, previous: before });
          return made;
        };

        it('loses what only the old name said', async () => {
          const made = await rename(asBefore);

          expect(before).toMatchObject({ number: '1207', special: true });
          expect(made.written()).toMatchObject({ publishedDate: '2012-07-01', seriesIndex: null, issueNumberEnd: null, issueSpecial: false });
          expect(made.seriesMemberships.syncPrimaryFromMetadata).toHaveBeenLastCalledWith(9);
        });

        it('keeps what was changed since, and what is locked', async () => {
          expect((await rename({ ...asBefore, seriesIndex: '57' })).written()).not.toHaveProperty('seriesIndex');
          expect((await rename(asBefore, ['seriesIndex'])).written()).not.toHaveProperty('seriesIndex');
        });
      });

      describe('in a library that already holds the book', () => {
        it('moves it into the magazine', async () => {
          const made = setup();
          made.selectLimit.mockResolvedValueOnce([stored]);

          expect(await made.service.applyRegexMetadataRules(9, sources, fieldsOf(issue), precedence)).toBe('updated');

          expect(made.extract).toHaveBeenCalledWith(sources[0]!.absolutePath, 'pdf', { cover: false, isbn: false });
          expect(made.written()).toMatchObject({ title: 'Edge July 1993 No. 4', seriesName: 'Edge', seriesIndex: '4', ...july });
          expect(made.seriesIdentity.resolveMetadataPatch).toHaveBeenCalledWith(expect.anything(), expect.anything(), { kind: 'periodical' });
          expect(made.seriesMemberships.syncPrimaryFromMetadata).toHaveBeenCalledWith(9, expect.anything(), 'periodical');
          expect(made.issueNaming.noteStored).toHaveBeenCalledWith(9, issue);
        });

        const asRead = { ...stored, title: issue.title, seriesName: 'Edge', seriesIndex: '4', ...july };

        it('changes nothing when it says all that already', async () => {
          const made = setup();
          made.selectLimit.mockResolvedValueOnce([{ ...asRead, kind: 'periodical' }]);

          expect(await made.service.applyRegexMetadataRules(9, sources, fieldsOf(issue), precedence)).toBe('unchanged');
          expect(made.updateSet).not.toHaveBeenCalled();
        });

        it('still moves it when a book series of the same name held it', async () => {
          const made = setup();
          made.selectLimit.mockResolvedValueOnce([{ ...asRead, kind: 'books' }]);

          expect(await made.service.applyRegexMetadataRules(9, sources, fieldsOf(issue), precedence)).toBe('updated');
          expect(made.seriesMemberships.syncPrimaryFromMetadata).toHaveBeenCalledWith(9, expect.anything(), 'periodical');
        });

        const unread = readIssuePath('Edge/Scan');
        const held = { ...stored, title: unread.title, seriesName: 'Edge', kind: 'periodical' };
        const noDate = { publishedDate: null, publishedYear: null, publishedDatePrecision: null, issueEndDate: null };

        it.each([
          ['the day its file was exported', { publishedDate: '2019-03-14' }, { publishedDate: '2019-03-14', publishedYear: 2019 }, noDate],
          ['the year its file was exported', { publishedYear: 2019 }, { publishedYear: 2019 }, noDate],
        ])('takes back %s', async (_case, inFile, inBook, cleared) => {
          const made = setup();
          made.extract.mockResolvedValue({ ...exported, ...inFile } as never);
          made.selectLimit.mockResolvedValueOnce([{ ...held, ...inBook, kind: 'books' }]);

          await made.service.applyRegexMetadataRules(9, sources, fieldsOf(unread), precedence);

          expect(made.written()).toMatchObject(cleared);
        });

        it.each([
          ['another date', { publishedDate: '1993-07-01', publishedYear: 1993 }, []],
          ['a date stored as a day of its own', { publishedDate: '2019-03-14', publishedYear: 2019, publishedDatePrecision: 'day' }, []],
          ['a locked date', { publishedDate: '2019-03-14', publishedYear: 2019 }, ['publishedYear']],
        ])('leaves %s beside an undated name', async (_case, inBook, locked) => {
          const made = setup(locked);
          made.extract.mockResolvedValue({ ...exported, publishedDate: '2019-03-14' } as never);
          made.selectLimit.mockResolvedValueOnce([{ ...held, ...inBook, kind: 'books' }]);

          await made.service.applyRegexMetadataRules(9, sources, fieldsOf(unread), precedence);

          expect(made.written()).not.toHaveProperty('publishedDate');
        });

        it.each([
          ['drops the number the rule for series folders had read', 'books', '3', { seriesIndex: null, issueNumberEnd: null }],
          ['keeps a number of its own', 'books', '57', {}],
          ['keeps the same number once it is an issue', 'periodical', '3', {}],
        ] as const)('%s', async (_case, kind, seriesIndex, written) => {
          const made = setup();
          made.selectLimit.mockResolvedValueOnce([{ ...held, title: 'Layout 1', kind, seriesIndex }]);

          await made.service.applyRegexMetadataRules(9, sources, fieldsOf(unread), precedence, { units: false, seriesFolderNumber: '3' });

          if ('seriesIndex' in written) expect(made.written()).toMatchObject(written);
          else expect(made.written()).not.toHaveProperty('seriesIndex');
        });

        it('becomes a book of a series again when a rule for books names its series', async () => {
          const made = setup();
          made.selectLimit.mockResolvedValueOnce([{ ...asRead, seriesUnit: 'issue', kind: 'periodical' }]);

          expect(await made.service.applyRegexMetadataRules(9, [], { seriesName: 'Edge', seriesIndex: '4' }, precedence)).toBe('updated');

          expect(made.written()).toMatchObject({ seriesName: 'Edge', seriesUnit: null, seriesVolumeIndex: null });
          expect(made.seriesIdentity.resolveMetadataPatch).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
            kind: 'books',
            bookIds: [9],
          });
          expect(made.seriesMemberships.syncPrimaryFromMetadata).toHaveBeenCalledWith(9, expect.anything(), 'books');
        });

        it('only dates it when its series is locked', async () => {
          const made = setup(['seriesName']);
          made.selectLimit.mockResolvedValueOnce([{ ...stored, seriesName: 'Edge', kind: 'periodical' }]);

          expect(await made.service.applyRegexMetadataRules(9, sources, fieldsOf(issue), precedence)).toBe('updated');

          expect(made.written()).toMatchObject(july);
          expect(made.written()).not.toHaveProperty('seriesIndex');
          expect(made.seriesMemberships.syncPrimaryFromMetadata).not.toHaveBeenCalled();
          expect(made.seriesMemberships.syncOrderDates).toHaveBeenCalledWith([9]);
        });
      });
    });

    describe('file extraction failures', () => {
      const sources = [
        { key: 'embedded', absolutePath: '/books/file.epub', format: 'epub' },
        { key: 'opfFile', absolutePath: '/books/metadata.opf', format: 'opf' },
      ];

      afterEach(() => vi.restoreAllMocks());

      it('continues to the next file source and respects its precedence over regex', async () => {
        const { db, updateSet } = makeDb();
        const service = makeService(db);
        const extraction = vi
          .spyOn(MetadataExtractionService.prototype, 'extract')
          .mockRejectedValueOnce(new Error('unreadable file'))
          .mockResolvedValueOnce({ title: 'OPF title', authors: [{ name: 'OPF Author', sortName: null }], genres: [], cover: null });
        const replaceAuthors = vi.spyOn(service, 'replaceAuthors').mockResolvedValue([]);

        await service.extractAndSaveWithRegex(9, sources, { title: 'Regex title', seriesName: 'Path Series' }, ['embedded', 'opfFile', 'regex']);

        expect(extraction).toHaveBeenNthCalledWith(1, '/books/file.epub', 'epub');
        expect(extraction).toHaveBeenNthCalledWith(2, '/books/metadata.opf', 'opf');
        expect(updateSet).toHaveBeenCalledWith(expect.objectContaining({ title: 'OPF title', seriesName: 'Path Series' }));
        expect(replaceAuthors).toHaveBeenCalledWith(9, [{ name: 'OPF Author', sortName: null }], AUTHORS_IN_RELATION_TRANSACTION);
      });

      it('saves regex metadata and preserves omitted relations when every file source rejects', async () => {
        const { db, updateSet } = makeDb();
        const scoreService = { calculateAndSave: vi.fn().mockResolvedValue(undefined) };
        const service = makeService(db, undefined, { scoreService });
        const extraction = vi.spyOn(MetadataExtractionService.prototype, 'extract').mockRejectedValue(new Error('unreadable file'));
        const replaceAuthors = vi.spyOn(service, 'replaceAuthors');
        const replaceGenres = vi.spyOn(service, 'replaceGenres');

        await service.extractAndSaveWithRegex(9, sources, { title: 'Regex title', seriesName: 'Path Series' }, ['embedded', 'regex', 'opfFile']);

        expect(extraction).toHaveBeenCalledTimes(2);
        expect(updateSet).toHaveBeenCalledWith(expect.objectContaining({ title: 'Regex title', seriesName: 'Path Series' }));
        expect(replaceAuthors).not.toHaveBeenCalled();
        expect(replaceGenres).not.toHaveBeenCalled();
        expect(scoreService.calculateAndSave).toHaveBeenCalledWith(9);
      });

      it('propagates persistence failures without trying another file source or retrying the write', async () => {
        const { db, updateSet, updateWhere } = makeDb();
        updateWhere.mockRejectedValueOnce(new Error('database unavailable'));
        const scoreService = { calculateAndSave: vi.fn() };
        const service = makeService(db, undefined, { scoreService });
        const extraction = vi
          .spyOn(MetadataExtractionService.prototype, 'extract')
          .mockResolvedValue({ title: 'File title', authors: [], genres: [], cover: null });

        await expect(service.extractAndSaveWithRegex(9, sources, { seriesName: 'Path Series' }, ['regex', 'embedded', 'opfFile'])).rejects.toThrow(
          'database unavailable',
        );

        expect(extraction).toHaveBeenCalledTimes(1);
        expect(updateSet).toHaveBeenCalledTimes(1);
        expect(scoreService.calculateAndSave).not.toHaveBeenCalled();
      });
    });

    it('reports scoring failure after saving regex fields without rolling them back or retrying', async () => {
      const { db, updateSet } = makeDb();
      const scoreService = { calculateAndSave: vi.fn().mockRejectedValue(new Error('score storage unavailable')) };
      const service = makeService(db, undefined, { scoreService });
      await expect(service.extractAndSaveWithRegex(9, [], { title: 'Regex title' }, ['regex', 'embedded'])).rejects.toThrow(
        'score storage unavailable',
      );
      expect(updateSet).toHaveBeenCalledWith(expect.objectContaining({ title: 'Regex title' }));
      expect(scoreService.calculateAndSave).toHaveBeenCalledTimes(1);
    });

    it('preserves existing relations when regex is the only source and supplies no authors', async () => {
      const { db, updateSet } = makeDb();
      const service = makeService(db);
      const replaceAuthors = vi.spyOn(service, 'replaceAuthors');
      const replaceGenres = vi.spyOn(service, 'replaceGenres');
      await service.extractAndSaveWithRegex(9, [], { seriesName: 'Path Series' }, ['regex', 'embedded']);
      expect(updateSet).toHaveBeenCalledWith(expect.objectContaining({ seriesName: 'Path Series' }));
      expect(replaceAuthors).not.toHaveBeenCalled();
      expect(replaceGenres).not.toHaveBeenCalled();
    });

    it('merges partial regex fields with file authors before enforcing field locks', async () => {
      const { db, updateSet } = makeDb();
      const filter = vi.fn().mockImplementation((_bookId, dto) => Promise.resolve({ dto: { ...dto, title: undefined }, skippedFields: ['title'] }));
      const service = makeService(db, undefined, { bookMetadataLockService: { isFieldLocked: vi.fn(), filterAutomatedBookUpdate: filter } });
      const extraction = vi.spyOn(MetadataExtractionService.prototype, 'extract').mockResolvedValueOnce({
        title: 'Embedded title',
        authors: [{ name: 'Embedded Author', sortName: null }],
        genres: [],
        cover: null,
      });
      const replaceAuthors = vi.spyOn(service, 'replaceAuthors').mockResolvedValue([]);
      vi.spyOn(service, 'replaceGenres').mockResolvedValue(undefined);
      await service.extractAndSaveWithRegex(
        9,
        [{ key: 'embedded', absolutePath: '/books/file.epub', format: 'epub' }],
        { title: 'Regex title', seriesName: 'Path Series' },
        ['regex', 'embedded'],
      );
      expect(filter).toHaveBeenCalledWith(
        9,
        expect.objectContaining({ title: 'Regex title', authors: ['Embedded Author'], seriesName: 'Path Series' }),
      );
      expect(updateSet).toHaveBeenCalledWith(expect.objectContaining({ seriesName: 'Path Series' }));
      expect(updateSet.mock.calls[0][0]).not.toHaveProperty('title');
      expect(replaceAuthors).toHaveBeenCalledWith(9, [{ name: 'Embedded Author', sortName: null }], AUTHORS_IN_RELATION_TRANSACTION);
      extraction.mockRestore();
    });
  });

  describe('downloadAndSaveCover', () => {
    async function image(width: number, height: number): Promise<Buffer> {
      return sharp({ create: { width, height, channels: 3, background: '#336699' } })
        .jpeg()
        .toBuffer();
    }

    function serve(images: Record<string, Buffer>) {
      const fetchMock = vi.mocked(undiciFetch);
      fetchMock.mockImplementation(((url: URL | string) => {
        const bytes = images[String(url)];
        return Promise.resolve(bytes ? new Response(new Uint8Array(bytes)) : new Response(null, { status: 404 }));
      }) as never);
      return fetchMock;
    }

    function makeStore(slotFilled: boolean) {
      return {
        hasActiveSlot: vi.fn().mockResolvedValue(slotFilled),
        saveExtracted: vi.fn().mockResolvedValue(true),
      };
    }

    it('moves past a thumbnail and a wrong-shape image to the first cover that fits the slot', async () => {
      const coverStore = makeStore(true);
      const service = makeService(makeDb().db, undefined, { coverStore });
      const square = await image(600, 600);
      const fetchMock = serve({
        'https://img.example/thumb.jpg': await image(98, 98),
        'https://img.example/portrait.jpg': await image(400, 600),
        'https://img.example/square.jpg': square,
      });

      await expect(
        service.downloadAndSaveCover(
          [{ url: 'https://img.example/thumb.jpg' }, { url: 'https://img.example/portrait.jpg' }, { url: 'https://img.example/square.jpg' }],
          9,
          'audio',
        ),
      ).resolves.toBe(true);

      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(coverStore.saveExtracted).toHaveBeenCalledTimes(1);
      expect(coverStore.saveExtracted).toHaveBeenCalledWith(9, 'audio', square, { origin: 'provider', overwrite: true });
    });

    describe('cover URLs that point inside the network', () => {
      const PRIVATE_ANSWER = [{ address: '10.0.0.5', family: 4 }] as never;
      const PUBLIC_ANSWER = [{ address: '93.184.216.34', family: 4 }] as never;

      beforeEach(() => {
        vi.mocked(lookup).mockImplementation(((host: string) =>
          Promise.resolve(host === 'internal.example' ? PRIVATE_ANSWER : PUBLIC_ANSWER)) as never);
      });

      it.each([
        ['a host that resolves to a private address', 'http://internal.example/cover.jpg'],
        ['a loopback address', 'http://127.0.0.1:8080/cover.jpg'],
        ['the cloud metadata address', 'http://169.254.169.254/latest/meta-data/'],
        ['a hostname that is local by name', 'http://printer.local/cover.jpg'],
      ])('does not request %s, and moves on to the next choice', async (_name, url) => {
        const coverStore = makeStore(false);
        const service = makeService(makeDb().db, undefined, { coverStore });
        const square = await image(600, 600);
        const fetchMock = serve({ 'https://img.example/square.jpg': square });

        await expect(service.downloadAndSaveCover([{ url }, { url: 'https://img.example/square.jpg' }], 9, 'audio')).resolves.toBe(true);

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect((fetchMock.mock.calls[0]![0] as string | URL).toString()).toBe('https://img.example/square.jpg');
        expect(coverStore.saveExtracted).toHaveBeenCalledWith(9, 'audio', square, expect.anything());
      });

      it('does not follow a redirect from a public host to a private one', async () => {
        const coverStore = makeStore(false);
        const service = makeService(makeDb().db, undefined, { coverStore });
        const fetchMock = vi.mocked(undiciFetch);
        fetchMock.mockResolvedValue(new Response(null, { status: 302, headers: { location: 'http://internal.example/secret.jpg' } }) as never);

        await expect(service.downloadAndSaveCover([{ url: 'https://img.example/cover.jpg' }], 9, 'audio', { userChosen: true })).resolves.toBe(false);

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(coverStore.saveExtracted).not.toHaveBeenCalled();
      });

      it('connects at the address it checked, not at whatever the name answers next', async () => {
        const coverStore = makeStore(false);
        const service = makeService(makeDb().db, undefined, { coverStore });
        const fetchMock = serve({ 'https://img.example/square.jpg': await image(600, 600) });

        await service.downloadAndSaveCover([{ url: 'https://img.example/square.jpg' }], 9, 'audio');

        expect(fetchMock.mock.calls[0]![1]).toMatchObject({ redirect: 'manual', dispatcher: expect.anything() });
      });
    });

    it('never replaces a filled slot with a wrong-shape image', async () => {
      const coverStore = makeStore(true);
      const service = makeService(makeDb().db, undefined, { coverStore });
      serve({ 'https://img.example/portrait.jpg': await image(400, 600) });

      await expect(service.downloadAndSaveCover([{ url: 'https://img.example/portrait.jpg' }], 9, 'audio')).resolves.toBe(false);

      expect(coverStore.saveExtracted).not.toHaveBeenCalled();
    });

    it('fills an empty slot with the first wrong-shape image when nothing fits', async () => {
      const coverStore = makeStore(false);
      const service = makeService(makeDb().db, undefined, { coverStore });
      const firstPortrait = await image(400, 600);
      serve({ 'https://img.example/a.jpg': firstPortrait, 'https://img.example/b.jpg': await image(410, 600) });

      await expect(
        service.downloadAndSaveCover(
          [
            { url: 'https://img.example/a.jpg', fit: 'unknown' },
            { url: 'https://img.example/b.jpg', fit: 'mismatch' },
          ],
          9,
          'audio',
        ),
      ).resolves.toBe(true);

      expect(coverStore.saveExtracted).toHaveBeenCalledWith(9, 'audio', firstPortrait, { origin: 'provider', overwrite: true });
    });

    it('does not download art the provider already called the wrong shape when the slot is filled', async () => {
      const coverStore = makeStore(true);
      const service = makeService(makeDb().db, undefined, { coverStore });
      const fetchMock = serve({ 'https://img.example/portrait.jpg': await image(400, 600) });

      await expect(service.downloadAndSaveCover([{ url: 'https://img.example/portrait.jpg', fit: 'mismatch' }], 9, 'audio')).resolves.toBe(false);

      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('stops after three downloads', async () => {
      const coverStore = makeStore(true);
      const service = makeService(makeDb().db, undefined, { coverStore });
      const fetchMock = serve({});

      await expect(
        service.downloadAndSaveCover(
          ['a', 'b', 'c', 'd'].map((name) => ({ url: `https://img.example/${name}.jpg` })),
          9,
          'ebook',
        ),
      ).resolves.toBe(false);

      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('saves a cover the user picked whatever its shape', async () => {
      const coverStore = makeStore(true);
      const service = makeService(makeDb().db, undefined, { coverStore });
      const square = await image(600, 600);
      serve({ 'https://img.example/square.jpg': square });

      await expect(service.downloadAndSaveCover([{ url: 'https://img.example/square.jpg' }], 9, 'ebook', { userChosen: true })).resolves.toBe(true);

      expect(coverStore.hasActiveSlot).not.toHaveBeenCalled();
      expect(coverStore.saveExtracted).toHaveBeenCalledWith(9, 'ebook', square, { origin: 'provider', overwrite: true });
    });

    it('moves past a JPEG with too many scans and an image past the pixel limit to the next cover', async () => {
      const coverStore = makeStore(true);
      const service = makeService(makeDb().db, undefined, { coverStore });
      const square = await image(600, 600);
      serve({
        'https://img.example/scans.jpg': progressiveJpeg(600, 101),
        'https://img.example/huge.png': pngClaimingSize(10_000, 10_000),
        'https://img.example/square.jpg': square,
      });

      await expect(
        service.downloadAndSaveCover(
          [{ url: 'https://img.example/scans.jpg' }, { url: 'https://img.example/huge.png' }, { url: 'https://img.example/square.jpg' }],
          9,
          'audio',
        ),
      ).resolves.toBe(true);

      expect(coverStore.saveExtracted).toHaveBeenCalledTimes(1);
      expect(coverStore.saveExtracted).toHaveBeenCalledWith(9, 'audio', square, { origin: 'provider', overwrite: true });
    });

    it('stores a downloaded PNG without its text chunks, so nothing that reads the cover later inflates them', async () => {
      const coverStore = makeStore(false);
      const service = makeService(makeDb().db, undefined, { coverStore });
      const png = await sharp({ create: { width: 600, height: 600, channels: 3, background: '#336699' } })
        .png()
        .toBuffer();
      const text = [pngChunk('tEXt', Buffer.from('Comment\u0000hello', 'latin1')), ...compressedTextChunks(20, 8 * 1024 * 1024)];
      serve({ 'https://img.example/art.png': withPngChunks(png, text) });

      await expect(service.downloadAndSaveCover([{ url: 'https://img.example/art.png' }], 9, 'audio')).resolves.toBe(true);

      const stored = vi.mocked(coverStore.saveExtracted).mock.calls[0]![2] as Buffer;
      expect(pngChunkTypes(stored)).not.toEqual(expect.arrayContaining(['tEXt']));
      expect(stored.equals(png)).toBe(true);
    });

    it('skips a locked slot without downloading', async () => {
      const coverStore = makeStore(false);
      const lockService = { isFieldLocked: vi.fn((_bookId: number, field: string) => Promise.resolve(field === 'audioCover')) };
      const service = makeService(makeDb().db, undefined, { coverStore, bookMetadataLockService: lockService });
      const fetchMock = serve({});

      await expect(service.downloadAndSaveCover([{ url: 'https://img.example/square.jpg' }], 9, 'audio')).resolves.toBe(false);

      expect(lockService.isFieldLocked).toHaveBeenCalledWith(9, 'audioCover');
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it('saveExtractedCoverBytes saves into the slot the image picks and rescores the book', async () => {
    const scoreService = { calculateAndSave: vi.fn().mockResolvedValue(undefined) };
    const service = makeService(makeDb().db, undefined, { scoreService });
    defaultCoverStore.chooseWriteMedium.mockResolvedValue('audio');
    const bytes = Buffer.from('image-bytes');

    await service.saveExtractedCoverBytes(11, bytes);

    expect(defaultCoverStore.chooseWriteMedium).toHaveBeenCalledWith(11, bytes);
    expect(defaultCoverStore.saveExtracted).toHaveBeenCalledWith(11, 'audio', bytes, { origin: 'dock', overwrite: true });
    expect(scoreService.calculateAndSave).toHaveBeenCalledWith(11);
  });

  it('saveExtractedCoverBytes writes the requested slot and skips the rescore when the store declines', async () => {
    const scoreService = { calculateAndSave: vi.fn().mockResolvedValue(undefined) };
    const service = makeService(makeDb().db, undefined, { scoreService });
    defaultCoverStore.saveExtracted.mockResolvedValue(false);
    const bytes = Buffer.from('image-bytes');

    await service.saveExtractedCoverBytes(12, bytes, 'ebook');

    expect(defaultCoverStore.chooseWriteMedium).not.toHaveBeenCalled();
    expect(defaultCoverStore.saveExtracted).toHaveBeenCalledWith(12, 'ebook', bytes, { origin: 'dock', overwrite: true });
    expect(scoreService.calculateAndSave).not.toHaveBeenCalled();
  });

  it('refreshCoverForBook reports no refresh when the store declines the cover', async () => {
    const scoreService = { calculateAndSave: vi.fn().mockResolvedValue(undefined) };
    const service = makeService(makeDb().db, undefined, { scoreService });
    defaultCoverStore.saveExtracted.mockResolvedValue(false);
    stubEpubCoverExtraction(Buffer.from('image-bytes'));

    await expect(service.refreshCoverForBook(14, '/book.epub', 'epub')).resolves.toBe(false);

    expect(scoreService.calculateAndSave).not.toHaveBeenCalled();
  });

  it('downloadAndSaveCover no-ops on empty payloads and network failures', async () => {
    const { db } = makeDb();
    const service = makeService(db);

    vi.mocked(undiciFetch).mockResolvedValue(new Response(new Uint8Array(0)) as never);
    await expect(service.downloadAndSaveCover([{ url: 'https://img.example/empty.png' }], 4, 'ebook')).resolves.toBe(false);

    expect(defaultCoverStore.saveExtracted).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();

    vi.mocked(undiciFetch).mockRejectedValue(new Error('timeout'));
    await expect(service.downloadAndSaveCover([{ url: 'https://img.example/fail.png' }], 4, 'ebook')).resolves.toBe(false);
    expect(defaultCoverStore.saveExtracted).not.toHaveBeenCalled();
  });

  it('downloadAndSaveCover skips when cover is locked or HTTP response is not ok', async () => {
    const { db } = makeDb();
    const lockService = {
      isFieldLocked: vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false),
      filterAutomatedBookUpdate: vi.fn(),
    };
    const service = makeService(db, undefined, {
      bookMetadataLockService: lockService,
    });

    vi.mocked(undiciFetch).mockImplementation((() => Promise.resolve(new Response('ignored', { status: 404 }))) as never);

    await expect(service.downloadAndSaveCover([{ url: 'https://img.example/locked.png' }], 4, 'ebook')).resolves.toBe(false);
    await expect(service.downloadAndSaveCover([{ url: 'https://img.example/not-found.png' }], 4, 'ebook')).resolves.toBe(false);
    expect(defaultCoverStore.saveExtracted).not.toHaveBeenCalled();
  });

  it('uses the audio lock for provider covers on audio-only books', async () => {
    const { db } = makeDb();
    const lockService = {
      isFieldLocked: vi.fn().mockResolvedValue(true),
      filterAutomatedBookUpdate: vi.fn(),
    };
    const coverStore = {
      mediaFor: vi.fn().mockResolvedValue({ hasEbook: false, hasAudio: true }),
      chooseWriteMedium: vi.fn(),
      saveExtracted: vi.fn(),
    };
    const service = makeService(db, undefined, { bookMetadataLockService: lockService, coverStore });

    await expect(service.downloadAndSaveCover([{ url: 'https://img.example/audio.png' }], 4, 'audio')).resolves.toBe(false);

    expect(lockService.isFieldLocked).toHaveBeenCalledWith(4, 'audioCover');
    expect(undiciFetch).not.toHaveBeenCalled();
    expect(coverStore.saveExtracted).not.toHaveBeenCalled();
  });

  it('uses the audio lock for explicit audio cover refreshes', async () => {
    const { db } = makeDb();
    const lockService = {
      isFieldLocked: vi.fn().mockResolvedValue(true),
      filterAutomatedBookUpdate: vi.fn(),
    };
    const coverStore = {
      mediaFor: vi.fn(),
      chooseWriteMedium: vi.fn(),
      saveExtracted: vi.fn(),
    };
    const service = makeService(db, undefined, { bookMetadataLockService: lockService, coverStore });

    await expect(service.refreshCoverForBook(4, '/book.epub', 'epub', 'audio')).resolves.toBe(false);

    expect(lockService.isFieldLocked).toHaveBeenCalledWith(4, 'audioCover');
    expect(coverStore.saveExtracted).not.toHaveBeenCalled();
  });

  it('extractAndSave short-circuits for unsupported formats and empty parser output', async () => {
    const { db } = makeDb();
    const service = makeService(db);

    await expect(service.extractAndSave(1, '/tmp/book.unknown', 'unknown')).resolves.toBeUndefined();

    mockParsePdfFile.mockResolvedValueOnce(null);
    await expect(service.extractAndSave(2, '/tmp/book.pdf', 'pdf')).resolves.toBeUndefined();
    expect(db.update).not.toHaveBeenCalled();
  });

  it('extractAndSaveIfAvailable(opf) persists standalone sidecar OPF metadata', async () => {
    const { db, updateSet } = makeDb();
    const service = makeService(db);
    const replaceAuthorsSpy = vi.spyOn(service, 'replaceAuthors').mockResolvedValue([]);

    mockReadFile.mockResolvedValue(`
      <package xmlns="http://www.idpf.org/2007/opf" version="2.0">
        <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
          <dc:title>Sidecar Title</dc:title>
          <dc:creator opf:role="aut">Sidecar Author</dc:creator>
          <dc:identifier opf:scheme="GOOGLE">google-sidecar</dc:identifier>
        </metadata>
      </package>
    `);

    await expect(service.extractAndSaveIfAvailable(55, '/books/metadata.opf', 'opf')).resolves.toBe(true);

    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Sidecar Title',
        googleBooksId: 'google-sidecar',
        updatedAt: expect.any(Date),
      }),
    );
    expect(replaceAuthorsSpy).toHaveBeenCalledWith(55, [{ name: 'Sidecar Author', sortName: null }], AUTHORS_IN_RELATION_TRANSACTION);
  });

  it('refreshCoverForBook returns false and avoids db writes when extractor reports no cover', async () => {
    const { db } = makeDb();
    const service = makeService(db);
    // extractEpubCover is mocked to return null by default; parsePdfFile returns null → no cover
    await expect(service.refreshCoverForBook(7, '/book.epub', 'epub')).resolves.toBe(false);
    expect(db.update).not.toHaveBeenCalled();
  });

  it('refreshCoverForBook handles missing extractors, locked cover field, and successful refresh', async () => {
    const { db } = makeDb();
    const lockService = {
      isFieldLocked: vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false),
      filterAutomatedBookUpdate: vi.fn().mockImplementation((_bookId: number, dto: unknown) => Promise.resolve({ dto, skippedFields: [] })),
    };
    const service = makeService(db, undefined, {
      bookMetadataLockService: lockService,
    });

    await expect(service.refreshCoverForBook(7, '/book.unknown', 'unknown')).resolves.toBe(false);

    await expect(service.refreshCoverForBook(7, '/book.epub', 'epub')).resolves.toBe(false);

    mockExtractEpubMetadata.mockResolvedValueOnce({
      title: 'Refreshable book',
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
      pageCount: null,
      googleBooksId: null,
      goodreadsId: null,
      amazonId: null,
      hardcoverId: null,
      openLibraryId: null,
      ranobedbId: null,
      itunesId: null,
      coverBuffer: null,
    });
    mockExtractEpubCover.mockResolvedValueOnce(Buffer.from('epub-cover-2'));
    await expect(service.refreshCoverForBook(8, '/book2.epub', 'epub')).resolves.toBe(true);

    expect(defaultCoverStore.saveExtracted).toHaveBeenCalledTimes(1);
    expect(defaultCoverStore.saveExtracted).toHaveBeenCalledWith(8, 'ebook', Buffer.from('epub-cover-2'), { origin: 'embedded', overwrite: false });
  });

  it("refreshes an EPUB's audio slot from the audiobook cover it declares, never from its book cover", async () => {
    const { db } = makeDb();
    const service = makeService(db);
    mockExtractEpubCover.mockResolvedValue(Buffer.from('portrait'));
    mockExtractEpubAudioCover.mockResolvedValueOnce(Buffer.from('square'));

    await expect(service.refreshCoverForBook(9, '/book.epub', 'epub', 'audio')).resolves.toBe(true);

    expect(defaultCoverStore.saveExtracted).toHaveBeenCalledWith(9, 'audio', Buffer.from('square'), { origin: 'embedded', overwrite: false });
    expect(mockExtractEpubCover).not.toHaveBeenCalled();
  });

  it('leaves the audio slot alone when the EPUB declares no audiobook cover', async () => {
    const { db } = makeDb();
    const service = makeService(db);
    mockExtractEpubCover.mockResolvedValue(Buffer.from('portrait'));

    await expect(service.refreshCoverForBook(9, '/book.epub', 'epub', 'audio')).resolves.toBe(false);

    expect(defaultCoverStore.saveExtracted).not.toHaveBeenCalled();
  });

  it('extractAndSave propagates extractor errors', async () => {
    const { db } = makeDb();
    mockParsePdfFile.mockRejectedValue(new Error('bad metadata'));
    const service = makeService(db);

    await expect(service.extractAndSave(15, '/books/a.pdf', 'pdf')).rejects.toThrow('bad metadata');
  });

  it('extractAndSave propagates score calculation failures after persisting metadata', async () => {
    const { db } = makeDb();
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const scoreService = {
      calculateAndSave: vi.fn().mockRejectedValue(new Error('score failed')),
    };
    const failingEmbedder = {
      embedBook: vi.fn().mockRejectedValue(new Error('embed failed')),
    };
    const service = makeService(db, undefined, {
      scoreService,
      embedder: failingEmbedder,
    });

    mockParsePdfFile.mockResolvedValue({
      title: 'Warn book',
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
      pageCount: null,
      googleBooksId: null,
      goodreadsId: null,
      amazonId: null,
      hardcoverId: null,
      openLibraryId: null,
      ranobedbId: null,
      itunesId: null,
      coverBuffer: null,
    });

    await expect(service.extractAndSave(44, '/tmp/warn-book.pdf', 'pdf')).rejects.toThrow('score failed');
    await Promise.resolve();

    expect(scoreService.calculateAndSave).toHaveBeenCalledWith(44);
    expect(failingEmbedder.embedBook).toHaveBeenCalledWith(44);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('[metadata.extract_and_save] [fail]'));
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('[metadata.embedding] [fail]'));
  });

  it('extractAndSave(pdf) surfaces parser warnings in logs', async () => {
    const { db } = makeDb();
    const service = makeService(db);
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    mockParsePdfFile.mockImplementation((_absolutePath, options) => {
      options?.onWarning?.({
        code: 'cover-extraction-failed',
        absolutePath: '/tmp/warn.pdf',
        errorClass: 'Error',
        errorMessage: 'pdftoppm missing',
      });

      return Promise.resolve({
        title: 'Warn PDF',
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
        pageCount: null,
        googleBooksId: null,
        goodreadsId: null,
        amazonId: null,
        hardcoverId: null,
        openLibraryId: null,
        ranobedbId: null,
        itunesId: null,
        coverBuffer: null,
      });
    });

    await service.extractAndSave(21, '/tmp/warn.pdf', 'pdf');

    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('[metadata.pdf_parse] [fail]'));
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('pdftoppm missing'));
  });

  it('extractAndSave(pdf) persists fallback title/year, page count, and extracted cover bytes', async () => {
    const { db, updateSet } = makeDb();
    const service = makeService(db);
    const replaceAuthorsSpy = vi.spyOn(service, 'replaceAuthors').mockResolvedValue([]);
    const replaceGenresSpy = vi.spyOn(service, 'replaceGenres').mockResolvedValue(undefined);
    const replaceTagsSpy = vi.spyOn(service, 'replaceTags').mockResolvedValue(undefined);

    mockParsePdfFile.mockResolvedValue({
      title: null,
      subtitle: 'Subtitle',
      description: 'Description',
      isbn10: '1234567890',
      isbn13: '9781234567897',
      publisher: '  Publisher\t Name  ',
      publishedYear: null,
      language: 'en',
      seriesName: 'Series   Name',
      seriesIndex: '2',
      authors: [{ name: 'Author A', sortName: null }],
      narrators: [],
      genres: ['Fantasy'],
      tags: ['Shelf'],
      rating: 4.6,
      pageCount: 321,
      googleBooksId: 'google-1',
      goodreadsId: 'goodreads-1',
      amazonId: 'amazon-1',
      hardcoverId: 'hardcover-1',
      hardcoverEditionId: '8941973',
      openLibraryId: 'open-library-1',
      ranobedbId: 'ranobe-1',
      itunesId: 'itunes-1',
      coverBuffer: Buffer.from('jpeg-bytes'),
    });
    mockParseBookFilename.mockReturnValue({ title: 'Title From Filename', publishedYear: 1999 });

    await service.extractAndSave(22, '/tmp/book.pdf', 'pdf');

    expect(mockParsePdfFile).toHaveBeenCalledWith(
      '/tmp/book.pdf',
      expect.objectContaining({
        extractCover: true,
        onWarning: expect.any(Function),
      }),
    );

    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Title From Filename',
        publishedYear: 1999,
        subtitle: 'Subtitle',
        description: 'Description',
        publisher: 'Publisher Name',
        pageCount: 321,
        seriesName: 'Series Name',
        rating: 5,
        googleBooksId: 'google-1',
        goodreadsId: 'goodreads-1',
        amazonId: 'amazon-1',
        hardcoverId: 'hardcover-1',
        hardcoverEditionId: '8941973',
        openLibraryId: 'open-library-1',
        ranobedbId: 'ranobe-1',
        itunesId: 'itunes-1',
        updatedAt: expect.any(Date),
      }),
    );
    expect(defaultCoverStore.saveExtracted).toHaveBeenCalledWith(22, 'ebook', Buffer.from('jpeg-bytes'), { origin: 'embedded', overwrite: true });
    expect(replaceAuthorsSpy).toHaveBeenCalledWith(22, [{ name: 'Author A', sortName: null }], AUTHORS_IN_RELATION_TRANSACTION);
    expect(replaceGenresSpy).toHaveBeenCalledWith(22, ['Fantasy'], IN_RELATION_TRANSACTION);
    expect(replaceTagsSpy).toHaveBeenCalledWith(22, ['Shelf'], IN_RELATION_TRANSACTION);
    expect(embedder.embedBook).toHaveBeenCalledWith(22);
  });

  describe('name lists from a file read', () => {
    function stubPdfWithRelations() {
      mockParsePdfFile.mockResolvedValue({
        title: 'Title',
        authors: [{ name: 'Author A', sortName: null }],
        narrators: [],
        genres: ['Fantasy'],
        tags: ['Shelf'],
      } as never);
    }

    it('writes authors, genres and tags in one transaction and announces the authors once it commits', async () => {
      const { db, transaction } = makeDb();
      const order: string[] = [];
      transaction.mockImplementation(async (callback: (tx: unknown) => Promise<unknown>) => {
        const result = await callback(db);
        order.push('commit');
        return result;
      });
      const metadataEvents = { emit: vi.fn(() => order.push('announce')) };
      const service = makeService(db, metadataEvents);
      const replaceAuthors = vi.spyOn(service, 'replaceAuthors').mockResolvedValue([7]);
      const replaceGenres = vi.spyOn(service, 'replaceGenres').mockResolvedValue(undefined);
      const replaceTags = vi.spyOn(service, 'replaceTags').mockResolvedValue(undefined);
      stubPdfWithRelations();

      await service.extractAndSave(22, '/tmp/book.pdf', 'pdf');

      expect(transaction).toHaveBeenCalledTimes(1);
      const executor = replaceAuthors.mock.calls[0][2]?.executor;
      expect(executor).toBe(db);
      expect(replaceGenres.mock.calls[0][2]?.executor).toBe(executor);
      expect(replaceTags.mock.calls[0][2]?.executor).toBe(executor);
      expect(metadataEvents.emit).toHaveBeenCalledWith(METADATA_AUTHORS_REPLACED, { bookId: 22, authorIds: [7] });
      expect(order).toEqual(['commit', 'announce']);
    });

    it('announces no authors when a later list fails and the transaction rolls back', async () => {
      const { db } = makeDb();
      const metadataEvents = { emit: vi.fn() };
      const service = makeService(db, metadataEvents);
      vi.spyOn(service, 'replaceAuthors').mockResolvedValue([7]);
      vi.spyOn(service, 'replaceGenres').mockRejectedValue(new Error('genre write failed'));
      const replaceTags = vi.spyOn(service, 'replaceTags').mockResolvedValue(undefined);
      vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      stubPdfWithRelations();

      await expect(service.extractAndSave(22, '/tmp/book.pdf', 'pdf')).rejects.toThrow('genre write failed');

      expect(replaceTags).not.toHaveBeenCalled();
      expect(metadataEvents.emit).not.toHaveBeenCalled();
    });
  });

  it('extractAndSave(cbz) persists comicvineId parsed from the embedded ComicInfo.xml', async () => {
    const { db, updateSet } = makeDb();
    const service = makeService(db);
    vi.spyOn(service, 'replaceAuthors').mockResolvedValue([]);
    vi.spyOn(service, 'replaceGenres').mockResolvedValue(undefined);

    mockExtractCbzMetadata.mockResolvedValue({
      title: 'Amazing Series',
      subtitle: null,
      seriesName: 'Amazing Series',
      seriesIndex: '1',
      seriesTotalBooks: null,
      description: null,
      publisher: null,
      publishedDate: null,
      publishedYear: null,
      language: null,
      pageCount: null,
      rating: null,
      isbn10: null,
      isbn13: null,
      authors: [],
      genres: [],
      tags: [],
      googleBooksId: null,
      goodreadsId: null,
      amazonId: null,
      hardcoverId: null,
      hardcoverEditionId: null,
      openLibraryId: null,
      ranobedbId: null,
      koboId: null,
      comicvineId: '140529',
      lubimyczytacId: null,
      aladinId: null,
      itunesId: null,
      comicMetadata: null,
    });

    await service.extractAndSave(23, '/tmp/book.cbz', 'cbz');

    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        comicvineId: '140529',
      }),
    );
  });

  describe('extractAndSave(cbz) series length from ComicInfo Count', () => {
    function comicMetadata(overrides: Partial<ParsedCbzMetadata> = {}): ParsedCbzMetadata {
      return {
        title: 'Amazing Series',
        subtitle: null,
        seriesName: 'Amazing Series',
        seriesIndex: '1',
        seriesTotalBooks: null,
        description: null,
        publisher: null,
        publishedDate: null,
        publishedYear: null,
        language: null,
        pageCount: null,
        rating: null,
        isbn10: null,
        isbn13: null,
        authors: [],
        genres: [],
        tags: [],
        googleBooksId: null,
        goodreadsId: null,
        amazonId: null,
        hardcoverId: null,
        hardcoverEditionId: null,
        openLibraryId: null,
        ranobedbId: null,
        koboId: null,
        comicvineId: null,
        lubimyczytacId: null,
        aladinId: null,
        itunesId: null,
        comicMetadata: null,
        ...overrides,
      };
    }

    async function scanWith(metadata: ParsedCbzMetadata) {
      const { db } = makeDb();
      const seriesExpectedCount = { record: vi.fn().mockResolvedValue(1) };
      const service = makeService(db, undefined, { seriesExpectedCount });
      vi.spyOn(service, 'replaceAuthors').mockResolvedValue([]);
      vi.spyOn(service, 'replaceGenres').mockResolvedValue(undefined);
      mockExtractCbzMetadata.mockResolvedValue(metadata);

      await service.extractAndSave(24, '/tmp/book.cbz', 'cbz');
      return seriesExpectedCount;
    }

    it('records the series length the file declared', async () => {
      const seriesExpectedCount = await scanWith(comicMetadata({ seriesTotalBooks: 12 }));

      expect(seriesExpectedCount.record).toHaveBeenCalledWith('Amazing Series', 12);
    });

    it('passes the absent length through so no series is annotated', async () => {
      const seriesExpectedCount = await scanWith(comicMetadata({ seriesTotalBooks: null }));

      expect(seriesExpectedCount.record).toHaveBeenCalledWith('Amazing Series', null);
    });

    it('scans without error when the expected-count service is not provided', async () => {
      const { db } = makeDb();
      const service = makeService(db);
      vi.spyOn(service, 'replaceAuthors').mockResolvedValue([]);
      vi.spyOn(service, 'replaceGenres').mockResolvedValue(undefined);
      mockExtractCbzMetadata.mockResolvedValue(comicMetadata({ seriesTotalBooks: 12 }));

      await expect(service.extractAndSave(25, '/tmp/book.cbz', 'cbz')).resolves.toBeUndefined();
    });
  });

  it('extractAndSave(mobi) ignores malformed publishedDate values from providers', async () => {
    const { db, updateSet } = makeDb();
    const service = makeService(db);
    vi.spyOn(service, 'replaceAuthors').mockResolvedValue([]);
    vi.spyOn(service, 'replaceGenres').mockResolvedValue(undefined);

    mockParseMobiFile.mockResolvedValue({
      title: 'Mobi Title',
      description: null,
      isbn: 'isbn',
      publisher: null,
      publishedDate: '20',
      language: 'en',
      authors: ['Author'],
      tags: ['Tag'],
    });

    await service.extractAndSave(33, '/tmp/book.mobi', 'mobi');

    expect(updateSet).toHaveBeenCalledWith(expect.objectContaining({ publishedYear: null }));
  });

  it('extractAndSave(mobi) normalizes out-of-range 4-digit years to null before db writes', async () => {
    const { db, updateSet } = makeDb();
    const service = makeService(db);
    vi.spyOn(service, 'replaceAuthors').mockResolvedValue([]);
    vi.spyOn(service, 'replaceGenres').mockResolvedValue(undefined);

    mockParseMobiFile.mockResolvedValue({
      title: 'Ancient Book',
      description: null,
      isbn: 'isbn',
      publisher: null,
      publishedDate: '0101-01-01',
      language: 'en',
      authors: ['Author'],
      tags: ['Tag'],
    });

    await service.extractAndSave(34, '/tmp/ancient-book.mobi', 'mobi');

    expect(updateSet).toHaveBeenCalledWith(expect.objectContaining({ publishedYear: null }));
  });

  it('extractAndSave(audio) persists expanded audiobook metadata through lock filtering', async () => {
    const { db, updateSet } = makeDb();
    const narratorService = {
      replaceForBook: vi.fn().mockResolvedValue(undefined),
    };
    const lockService = {
      isFieldLocked: vi.fn().mockResolvedValue(false),
      filterAutomatedBookUpdate: vi.fn().mockImplementation((_bookId: number, dto: unknown) => Promise.resolve({ dto, skippedFields: [] })),
    };
    const service = makeService(db, undefined, {
      narratorService,
      bookMetadataLockService: lockService,
    });
    const replaceAuthorsSpy = vi.spyOn(service, 'replaceAuthors').mockResolvedValue([]);
    const replaceGenresSpy = vi.spyOn(service, 'replaceGenres').mockResolvedValue(undefined);

    mockExtractAudioMetadata.mockResolvedValueOnce({
      title: 'Audio Title',
      subtitle: 'Audio Subtitle',
      authors: [{ name: 'Audio Author', sortName: null }],
      narrators: ['Audio Narrator'],
      publisher: 'Audio   Publisher',
      publishedYear: 2024,
      description: 'Audio Description',
      language: 'eng',
      seriesName: 'Audio\tSeries',
      seriesIndex: '2',
      genres: ['Fantasy', 'Adventure'],
      audibleId: 'B0AUDIBLE',
      librofmId: '9781234567890',
      durationSeconds: 1234,
      chapters: [{ title: 'Chapter 1', startMs: 0 }],
      coverBytes: null,
    });

    await service.extractAndSave(41, '/tmp/audio.m4b', 'm4b');

    expect(lockService.filterAutomatedBookUpdate).toHaveBeenCalledWith(
      41,
      expect.objectContaining({
        title: 'Audio Title',
        subtitle: 'Audio Subtitle',
        seriesName: 'Audio Series',
        seriesIndex: '2',
        genres: ['Fantasy', 'Adventure'],
        audibleId: 'B0AUDIBLE',
        librofmId: '9781234567890',
        audioMetadata: expect.objectContaining({
          narrators: ['Audio Narrator'],
          durationSeconds: 1234,
          chapters: [{ title: 'Chapter 1', startMs: 0 }],
        }),
      }),
    );
    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Audio Title',
        subtitle: 'Audio Subtitle',
        publisher: 'Audio Publisher',
        publishedYear: 2024,
        language: 'eng',
        seriesName: 'Audio Series',
        seriesIndex: '2',
        audibleId: 'B0AUDIBLE',
        librofmId: '9781234567890',
        durationSeconds: 1234,
        updatedAt: expect.any(Date),
      }),
    );
    expect(updateSet).not.toHaveBeenCalledWith(expect.objectContaining({ chapters: expect.anything() }));
    expect(audiobookChapters.applyFileChapters).toHaveBeenCalledWith(41, [{ title: 'Chapter 1', startMs: 0 }]);
    expect(replaceAuthorsSpy).toHaveBeenCalledWith(41, [{ name: 'Audio Author', sortName: null }], AUTHORS_IN_RELATION_TRANSACTION);
    expect(replaceGenresSpy).toHaveBeenCalledWith(41, ['Fantasy', 'Adventure'], IN_RELATION_TRANSACTION);
    expect(narratorService.replaceForBook).toHaveBeenCalledWith(41, ['Audio Narrator'], IN_RELATION_TRANSACTION);
  });

  it('replaceAuthors normalizes names and deduplicates case-insensitively before db writes', async () => {
    const { db, deleteWhere, transaction } = makeDb();
    const service = makeService(db);
    const insertedAuthors: Array<{ name: string; sortName: string | null }> = [];
    const insertedBookAuthors: Array<{ bookId: number; authorId: number; displayOrder: number }> = [];

    db.insert.mockImplementation((table: unknown) => {
      if (table === authors) {
        return {
          values: (rows: Array<{ name: string; sortName: string | null }>) => {
            insertedAuthors.push(...rows);
            return {
              onConflictDoNothing: () => ({
                returning: () => Promise.resolve([{ id: 81, name: 'Alice Smith' }]),
              }),
            };
          },
        };
      }
      if (table === bookAuthors) {
        return {
          values: (rows: Array<{ bookId: number; authorId: number; displayOrder: number }>) => {
            insertedBookAuthors.push(...rows);
            return { onConflictDoNothing: () => Promise.resolve(undefined) };
          },
        };
      }
      throw new Error('unexpected table in insert');
    });

    await service.replaceAuthors(5, [
      { name: '  Alice\t\n Smith  ', sortName: '  Smith,\nAlice  ' },
      { name: 'alice smith', sortName: 'ignored duplicate' },
      { name: '   ', sortName: null },
    ]);

    expect(transaction).toHaveBeenCalledTimes(1);
    expect(db.delete).toHaveBeenCalledWith(bookAuthors);
    expect(deleteWhere).toHaveBeenCalledTimes(1);
    expect(db.select).toHaveBeenCalledTimes(1);
    expect(insertedAuthors).toEqual([{ name: 'Alice Smith', sortName: 'Smith, Alice' }]);
    expect(insertedBookAuthors).toEqual([{ bookId: 5, authorId: 81, displayOrder: 0 }]);
  });

  it('replaceAuthors canonicalizes a legacy whitespace variant before linking it', async () => {
    const { db, updateSet, updateWhere } = makeDb();
    const service = makeService(db);
    const insertedAuthors: Array<{ name: string; sortName: string | null }> = [];
    const insertedBookAuthors: Array<{ bookId: number; authorId: number; displayOrder: number }> = [];

    db.select.mockImplementation(() => ({
      from: () => ({
        where: () => Promise.resolve([{ id: 9, name: 'Known  Author', normalizedName: 'known author' }]),
      }),
    }));
    db.insert.mockImplementation((table: unknown) => {
      if (table === authors) {
        return {
          values: (rows: Array<{ name: string; sortName: string | null }>) => {
            insertedAuthors.push(...rows);
            return {
              onConflictDoNothing: () => ({
                returning: () => Promise.resolve([]),
              }),
            };
          },
        };
      }
      if (table === bookAuthors) {
        return {
          values: (rows: Array<{ bookId: number; authorId: number; displayOrder: number }>) => {
            insertedBookAuthors.push(...rows);
            return { onConflictDoNothing: () => Promise.resolve(undefined) };
          },
        };
      }
      throw new Error('unexpected table in insert');
    });

    await service.replaceAuthors(6, [{ name: 'Known Author', sortName: null }]);

    expect(insertedAuthors).toEqual([]);
    expect(db.update).toHaveBeenCalledWith(authors);
    expect(updateSet).toHaveBeenCalledWith({ name: 'Known Author' });
    expect(updateWhere).toHaveBeenCalledTimes(1);
    expect(db.execute).toHaveBeenCalledTimes(2);
    expect(insertedBookAuthors).toEqual([{ bookId: 6, authorId: 9, displayOrder: 0 }]);
  });

  it('replaceAuthors prefers an existing clean author row over a legacy whitespace variant', async () => {
    const { db, updateSet } = makeDb();
    const service = makeService(db);
    const insertedBookAuthors: Array<{ bookId: number; authorId: number; displayOrder: number }> = [];

    db.select.mockImplementation(() => ({
      from: () => ({
        where: () =>
          Promise.resolve([
            { id: 9, name: 'Known  Author', normalizedName: 'known author' },
            { id: 10, name: 'Known Author', normalizedName: 'known author' },
          ]),
      }),
    }));
    db.insert.mockImplementation((table: unknown) => {
      if (table === authors) {
        return {
          values: () => ({
            onConflictDoNothing: () => ({
              returning: () => Promise.resolve([]),
            }),
          }),
        };
      }
      if (table === bookAuthors) {
        return {
          values: (rows: Array<{ bookId: number; authorId: number; displayOrder: number }>) => {
            insertedBookAuthors.push(...rows);
            return { onConflictDoNothing: () => Promise.resolve(undefined) };
          },
        };
      }
      throw new Error('unexpected table in insert');
    });

    await service.replaceAuthors(6, [{ name: 'Known Author', sortName: null }]);

    expect(updateSet).not.toHaveBeenCalledWith({ name: 'Known Author' });
    expect(insertedBookAuthors).toEqual([{ bookId: 6, authorId: 10, displayOrder: 0 }]);
  });

  it('replaceAuthors emits author replaced event with linked author ids', async () => {
    const { db } = makeDb();
    const metadataEvents = { emit: vi.fn() };
    const service = makeService(db, metadataEvents);

    db.select.mockImplementation(() => ({
      from: () => ({
        where: () => Promise.resolve([]),
      }),
    }));
    db.insert.mockImplementation((table: unknown) => {
      if (table === authors) {
        return {
          values: () => ({
            onConflictDoNothing: () => ({
              returning: () => Promise.resolve([{ id: 81, name: 'New Author' }]),
            }),
          }),
        };
      }
      if (table === bookAuthors) {
        return {
          values: () => ({
            onConflictDoNothing: () => Promise.resolve(undefined),
          }),
        };
      }
      throw new Error('unexpected table in insert');
    });

    await service.replaceAuthors(7, [{ name: 'New Author', sortName: null }]);

    expect(metadataEvents.emit).toHaveBeenCalledWith(METADATA_AUTHORS_REPLACED, { bookId: 7, authorIds: [81] });
  });

  it('replaceGenres runs in transaction and normalizes unique names', async () => {
    const { db, transaction } = makeDb();
    const service = makeService(db);
    const insertedGenres: string[] = [];
    const insertedBookGenres: Array<{ bookId: number; genreId: number }> = [];

    db.insert.mockImplementation((table: unknown) => {
      if (table === genres) {
        return {
          values: (rows: Array<{ name: string }>) => {
            insertedGenres.push(...rows.map((row) => row.name));
            return {
              onConflictDoNothing: () => ({
                returning: () => Promise.resolve(rows.map((row, index) => ({ id: 77 + index, name: row.name }))),
              }),
            };
          },
        };
      }
      if (table === bookGenres) {
        return {
          values: (rows: Array<{ bookId: number; genreId: number }>) => {
            insertedBookGenres.push(...rows);
            return { onConflictDoNothing: () => Promise.resolve(undefined) };
          },
        };
      }
      throw new Error('unexpected table in insert');
    });

    // The non-breaking space and the doubled space collapse onto the plain 'Fantasy' entry;
    // stored un-collapsed they would each become a separate row that no search can reach.
    await service.replaceGenres(12, [' Fantasy ', 'Fantasy', 'Fantasy\u00A0', 'Epic  Fantasy', 'Epic\tFantasy', '', 'X'.repeat(250)]);

    expect(transaction).toHaveBeenCalledTimes(1);
    expect(db.delete).toHaveBeenCalledWith(bookGenres);
    // Inserted in name order so two books saving the same new genres cannot deadlock; links keep the book's order.
    expect(insertedGenres).toEqual(['Epic Fantasy', 'Fantasy', 'X'.repeat(200)]);
    expect(insertedBookGenres).toEqual([
      { bookId: 12, genreId: 78 },
      { bookId: 12, genreId: 77 },
      { bookId: 12, genreId: 79 },
    ]);
  });

  it('replaceTags runs in transaction and normalizes unique names', async () => {
    const { db, transaction } = makeDb();
    const service = makeService(db);
    const insertedTags: string[] = [];

    db.insert.mockImplementation((table: unknown) => {
      if (table === tags) {
        return {
          values: (rows: Array<{ name: string }>) => {
            insertedTags.push(...rows.map((row) => row.name));
            return {
              onConflictDoNothing: () => ({
                returning: () => Promise.resolve(rows.map((row, index) => ({ id: 88 + index, name: row.name }))),
              }),
            };
          },
        };
      }
      if (table === bookTags) {
        return {
          values: () => ({
            onConflictDoNothing: () => Promise.resolve(undefined),
          }),
        };
      }
      throw new Error('unexpected table in insert');
    });

    await service.replaceTags(19, [' Shelf ', 'Shelf', '', 'Y'.repeat(230)]);

    expect(transaction).toHaveBeenCalledTimes(1);
    expect(db.delete).toHaveBeenCalledWith(bookTags);
    expect(insertedTags).toEqual(['Shelf', 'Y'.repeat(200)]);
  });

  describe('narrators from a sidecar OPF', () => {
    const opfXml = (metadataBody: string) => `
      <package xmlns="http://www.idpf.org/2007/opf" version="2.0">
        <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
          <dc:title>Sidecar Title</dc:title>
          ${metadataBody}
        </metadata>
      </package>`;

    it('persists narrators declared by role nrt on a non-audio source', async () => {
      const { db } = makeDb();
      const narratorService = { replaceForBook: vi.fn().mockResolvedValue(undefined) };
      const service = makeService(db, undefined, { narratorService });
      mockReadFile.mockResolvedValue(
        opfXml(`
          <dc:creator opf:role="nrt">First Narrator</dc:creator>
          <dc:contributor opf:role="nrt">Second Narrator</dc:contributor>
        `),
      );

      await service.extractAndSave(31, '/books/Book/book.opf', 'opf');

      expect(narratorService.replaceForBook).toHaveBeenCalledWith(31, ['First Narrator', 'Second Narrator'], IN_RELATION_TRANSACTION);
    });

    it('leaves narrators untouched when the OPF declares none', async () => {
      const { db } = makeDb();
      const narratorService = { replaceForBook: vi.fn().mockResolvedValue(undefined) };
      const service = makeService(db, undefined, { narratorService });
      mockReadFile.mockResolvedValue(opfXml(`<dc:publisher>Ace</dc:publisher>`));

      await service.extractAndSave(32, '/books/Book/book.opf', 'opf');

      expect(narratorService.replaceForBook).not.toHaveBeenCalled();
    });

    it('skips narrators when the field is locked', async () => {
      const { db } = makeDb();
      const narratorService = { replaceForBook: vi.fn().mockResolvedValue(undefined) };
      const lockService = {
        isFieldLocked: vi.fn().mockResolvedValue(false),
        filterAutomatedBookUpdate: vi.fn().mockImplementation((_bookId: number, dto: Record<string, unknown>) => {
          const rest = { ...dto };
          delete rest.audioMetadata;
          return Promise.resolve({ dto: rest, skippedFields: ['narrators'] });
        }),
      };
      const service = makeService(db, undefined, { narratorService, bookMetadataLockService: lockService });
      mockReadFile.mockResolvedValue(opfXml(`<dc:creator opf:role="nrt">First Narrator</dc:creator>`));

      await service.extractAndSave(33, '/books/Book/book.opf', 'opf');

      expect(lockService.filterAutomatedBookUpdate).toHaveBeenCalledWith(
        33,
        expect.objectContaining({ audioMetadata: { narrators: ['First Narrator'] } }),
      );
      expect(narratorService.replaceForBook).not.toHaveBeenCalled();
    });
  });

  it('extractAudioChaptersAndNarrators leaves narrators alone when the audio tags name none', async () => {
    const { db } = makeDb();
    const narratorService = { replaceForBook: vi.fn().mockResolvedValue(undefined) };
    const lockService = {
      isFieldLocked: vi.fn().mockResolvedValue(false),
      filterAutomatedBookUpdate: vi.fn().mockImplementation((_bookId: number, dto: unknown) => Promise.resolve({ dto, skippedFields: [] })),
    };
    const service = makeService(db, undefined, { narratorService, bookMetadataLockService: lockService });

    mockExtractAudioMetadata.mockResolvedValueOnce({
      title: null,
      subtitle: null,
      authors: [],
      narrators: [],
      publisher: null,
      publishedYear: null,
      description: null,
      language: null,
      seriesName: null,
      seriesIndex: null,
      genres: [],
      audibleId: null,
      librofmId: null,
      durationSeconds: null,
      chapters: [{ title: 'Chapter 1', startMs: 0 }],
      coverBytes: null,
    } as never);

    await service.extractAudioChaptersAndNarrators(73, '/tmp/audio.m4b', 'm4b');

    expect(lockService.filterAutomatedBookUpdate).toHaveBeenCalledWith(
      73,
      expect.objectContaining({ audioMetadata: { chapters: [{ title: 'Chapter 1', startMs: 0 }] } }),
    );
    expect(narratorService.replaceForBook).not.toHaveBeenCalled();
    expect(audiobookChapters.applyFileChapters).toHaveBeenCalledWith(73, [{ title: 'Chapter 1', startMs: 0 }]);
  });

  it('extractAudioChaptersAndNarrators updates filtered audio fields and supports early exits', async () => {
    const { db, updateSet } = makeDb();
    const narratorService = {
      replaceForBook: vi.fn().mockResolvedValue(undefined),
    };
    const lockService = {
      isFieldLocked: vi.fn().mockResolvedValue(false),
      filterAutomatedBookUpdate: vi.fn().mockResolvedValue({
        dto: {
          audibleId: 'B0SIDE',
          librofmId: '9780987654321',
          audioMetadata: {
            chapters: [{ title: 'Chapter 1', startMs: 0 }],
            narrators: ['Narrator A'],
          },
        },
        skippedFields: [],
      }),
    };
    const service = makeService(db, undefined, {
      narratorService,
      bookMetadataLockService: lockService,
    });

    mockExtractAudioMetadata.mockResolvedValueOnce({
      title: null,
      subtitle: null,
      authors: [],
      narrators: ['Narrator A'],
      publisher: null,
      publishedYear: null,
      description: null,
      language: null,
      seriesName: null,
      seriesIndex: null,
      genres: [],
      audibleId: 'B0SIDE',
      librofmId: '9780987654321',
      durationSeconds: null,
      chapters: [{ title: 'Chapter 1', startMs: 0 }],
      coverBytes: null,
    });
    await service.extractAudioChaptersAndNarrators(70, '/tmp/audio.m4b', 'm4b');

    expect(lockService.filterAutomatedBookUpdate).toHaveBeenCalledWith(
      70,
      expect.objectContaining({
        audibleId: 'B0SIDE',
        librofmId: '9780987654321',
        audioMetadata: expect.objectContaining({
          chapters: [{ title: 'Chapter 1', startMs: 0 }],
          narrators: ['Narrator A'],
        }),
      }),
    );
    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        audibleId: 'B0SIDE',
        updatedAt: expect.any(Date),
      }),
    );
    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        librofmId: '9780987654321',
        updatedAt: expect.any(Date),
      }),
    );
    expect(audiobookChapters.applyFileChapters).toHaveBeenCalledWith(70, [{ title: 'Chapter 1', startMs: 0 }]);
    expect(narratorService.replaceForBook).toHaveBeenCalledWith(70, ['Narrator A']);

    await expect(service.extractAudioChaptersAndNarrators(71, '/tmp/audio.unknown', 'unknown')).resolves.toBeUndefined();

    await expect(service.extractAudioChaptersAndNarrators(72, '/tmp/book.pdf', 'pdf')).resolves.toBeUndefined();
  });

  it('extractAudioChaptersAndNarrators keeps the track art for the audio slot without replacing a custom cover', async () => {
    const { db } = makeDb();
    const coverStore = {
      mediaFor: vi.fn(),
      chooseWriteMedium: vi.fn(),
      saveExtracted: vi.fn().mockResolvedValue(true),
    };
    const service = makeService(db, undefined, { coverStore });
    const art = Buffer.from('square-art');
    mockExtractAudioMetadata.mockResolvedValueOnce({
      title: null,
      subtitle: null,
      authors: [],
      narrators: [],
      publisher: null,
      publishedDate: null,
      publishedYear: null,
      description: null,
      language: null,
      seriesName: null,
      seriesIndex: null,
      genres: [],
      audibleId: null,
      librofmId: null,
      durationSeconds: null,
      chapters: [],
      coverBytes: art,
    });

    await service.extractAudioChaptersAndNarrators(74, '/tmp/audio.m4b', 'm4b');

    expect(coverStore.saveExtracted).toHaveBeenCalledWith(74, 'audio', art, { origin: 'embedded', overwrite: false, skipIfUnchanged: true });
  });

  it('routes an OPF sidecar cover to the slot its shape picks, overwriting as the leading source', async () => {
    const { db } = makeDb();
    const coverStore = {
      mediaFor: vi.fn(),
      chooseWriteMedium: vi.fn(),
      saveExtracted: vi.fn().mockResolvedValue(true),
      chooseSidecarMedium: vi.fn().mockResolvedValue('audio'),
    };
    const service = makeService(db, undefined, { coverStore });
    const bytes = Buffer.from('opf-cover');

    await (service as unknown as { persistSourceCover: (id: number, format: string, cover: Buffer) => Promise<boolean> }).persistSourceCover(
      55,
      'opf',
      bytes,
    );
    await (service as unknown as { persistSourceCover: (id: number, format: string, cover: Buffer) => Promise<boolean> }).persistSourceCover(
      55,
      'm4b',
      bytes,
    );

    expect(coverStore.chooseSidecarMedium).toHaveBeenCalledWith(55, bytes);
    expect(coverStore.saveExtracted).toHaveBeenNthCalledWith(1, 55, 'audio', bytes, { origin: 'opf', overwrite: true });
    expect(coverStore.saveExtracted).toHaveBeenNthCalledWith(2, 55, 'audio', bytes, { origin: 'embedded', overwrite: true });
  });

  describe('extractMergedAudioChapters', () => {
    const partOne = '/books/Red Rising/Red Rising - 01.m4b';
    const partTwo = '/books/Red Rising/Red Rising - 02.m4b';

    function makeLockService() {
      return {
        isFieldLocked: vi.fn().mockResolvedValue(false),
        filterAutomatedBookUpdate: vi.fn().mockImplementation((_bookId: number, dto: unknown) => Promise.resolve({ dto, skippedFields: [] })),
      };
    }

    function probeReturns(probes: Record<string, { chapters: { title: string; startMs: number }[]; durationMs: number | null }>) {
      mockProbeAudioChapters.mockImplementation((absolutePath: string) =>
        Promise.resolve(probes[absolutePath] ?? { chapters: [], durationMs: null }),
      );
    }

    it.each([120, null])('keeps one chapter list when a second encoding has stored duration %s', async (durationSeconds) => {
      const { db } = makeDb();
      const service = makeService(db, undefined, { bookMetadataLockService: makeLockService() });
      const chapters = [
        { title: 'Opening', startMs: 0 },
        { title: 'Closing', startMs: 90_000 },
      ];
      audiobookChapters.fileChapterHints.mockResolvedValue([
        { absolutePath: 'Book.m4b', durationSeconds: 120, format: 'm4b' },
        { absolutePath: 'Book.opus', durationSeconds, format: 'opus' },
      ]);
      probeReturns({ 'Book.m4b': { chapters, durationMs: 120_000 }, 'Book.opus': { chapters, durationMs: 120_000 } });
      await service.extractMergedAudioChapters(42, ['Book.opus', 'Book.m4b'], { filesChanged: true });
      expect(audiobookChapters.applyFileChapters).toHaveBeenCalledWith(42, chapters);
    });

    it('stores one chapter list covering every file, offset into the combined timeline', async () => {
      const { db } = makeDb();
      const lockService = makeLockService();
      const service = makeService(db, undefined, { bookMetadataLockService: lockService });

      probeReturns({
        [partOne]: {
          chapters: [
            { title: 'Chapter 1', startMs: 0 },
            { title: 'Chapter 2', startMs: 120_000 },
          ],
          durationMs: 360_000,
        },
        [partTwo]: { chapters: [{ title: 'Chapter 3', startMs: 0 }], durationMs: 240_000 },
      });

      await service.extractMergedAudioChapters(42, [partOne, partTwo], { filesChanged: true });

      expect(mockProbeAudioChapters).toHaveBeenCalledTimes(2);
      expect(mockProbeAudioChapters).toHaveBeenNthCalledWith(1, partOne, 'builtin');
      expect(mockProbeAudioChapters).toHaveBeenNthCalledWith(2, partTwo, 'builtin');
      expect(audiobookChapters.applyFileChapters).toHaveBeenCalledWith(42, [
        { title: 'Chapter 1', startMs: 0 },
        { title: 'Chapter 2', startMs: 120_000 },
        { title: 'Chapter 3', startMs: 360_000 },
      ]);
    });

    it('probes files in the order it is given, since offsets depend on playback order', async () => {
      const { db } = makeDb();
      const service = makeService(db, undefined, { bookMetadataLockService: makeLockService() });

      probeReturns({
        [partOne]: { chapters: [{ title: 'First', startMs: 0 }], durationMs: 100_000 },
        [partTwo]: { chapters: [{ title: 'Second', startMs: 0 }], durationMs: 100_000 },
      });

      await service.extractMergedAudioChapters(42, [partTwo, partOne], { filesChanged: true });

      expect(audiobookChapters.applyFileChapters).toHaveBeenCalledWith(42, [
        { title: 'Second', startMs: 0 },
        { title: 'First', startMs: 100_000 },
      ]);
    });

    it('does nothing for a single-file audiobook, which extraction already covers', async () => {
      const { db } = makeDb();
      const service = makeService(db, undefined, { bookMetadataLockService: makeLockService() });

      await service.extractMergedAudioChapters(42, [partOne], { filesChanged: true });

      expect(mockProbeAudioChapters).not.toHaveBeenCalled();
      expect(audiobookChapters.applyFileChapters).not.toHaveBeenCalled();
    });

    it('leaves stored chapters alone when a file length cannot be read', async () => {
      const { db } = makeDb();
      const service = makeService(db, undefined, { bookMetadataLockService: makeLockService() });

      probeReturns({
        [partOne]: { chapters: [{ title: 'Chapter 1', startMs: 0 }], durationMs: null },
        [partTwo]: { chapters: [{ title: 'Chapter 2', startMs: 0 }], durationMs: 240_000 },
      });

      await service.extractMergedAudioChapters(42, [partOne, partTwo], { filesChanged: true });

      expect(audiobookChapters.applyFileChapters).not.toHaveBeenCalled();
    });

    it('writes nothing when no file carries embedded chapters', async () => {
      const { db } = makeDb();
      const service = makeService(db, undefined, { bookMetadataLockService: makeLockService() });

      probeReturns({
        [partOne]: { chapters: [], durationMs: 360_000 },
        [partTwo]: { chapters: [], durationMs: 240_000 },
      });

      await service.extractMergedAudioChapters(42, [partOne, partTwo], { filesChanged: true });

      expect(audiobookChapters.applyFileChapters).not.toHaveBeenCalled();
    });

    it('passes the merged chapters through the metadata lock filter', async () => {
      const { db } = makeDb();
      const lockService = makeLockService();
      const service = makeService(db, undefined, { bookMetadataLockService: lockService });

      probeReturns({
        [partOne]: { chapters: [{ title: 'Chapter 1', startMs: 0 }], durationMs: 360_000 },
        [partTwo]: { chapters: [{ title: 'Chapter 2', startMs: 0 }], durationMs: 240_000 },
      });

      await service.extractMergedAudioChapters(42, [partOne, partTwo], { filesChanged: true });

      expect(lockService.filterAutomatedBookUpdate).toHaveBeenCalledWith(42, {
        audioMetadata: {
          chapters: [
            { title: 'Chapter 1', startMs: 0 },
            { title: 'Chapter 2', startMs: 360_000 },
          ],
        },
      });
      expect(audiobookChapters.applyFileChapters).toHaveBeenCalled();
    });

    describe('with no file changed', () => {
      function withStoredState(db: any, chapters: unknown[], fileRows: { absolutePath: string; durationSeconds: number | null }[]) {
        let call = 0;
        db.select.mockImplementation(() => ({
          from: () => ({
            where: () => {
              call += 1;
              if (call === 1) return { limit: () => Promise.resolve([{ chapters }]) };
              return Promise.resolve(fileRows);
            },
          }),
        }));
      }

      it('rebuilds a list that stops at the first file, repairing an older scan', async () => {
        const { db } = makeDb();
        const service = makeService(db, undefined, { bookMetadataLockService: makeLockService() });
        withStoredState(
          db,
          [
            { title: 'Chapter 1', startMs: 0 },
            { title: 'Chapter 2', startMs: 240_000 },
          ],
          [
            { absolutePath: partOne, durationSeconds: 360 },
            { absolutePath: partTwo, durationSeconds: 240 },
          ],
        );
        probeReturns({
          [partOne]: {
            chapters: [
              { title: 'Chapter 1', startMs: 0 },
              { title: 'Chapter 2', startMs: 240_000 },
            ],
            durationMs: 360_000,
          },
          [partTwo]: { chapters: [{ title: 'Chapter 3', startMs: 0 }], durationMs: 240_000 },
        });

        await service.extractMergedAudioChapters(42, [partOne, partTwo], { filesChanged: false });

        expect(audiobookChapters.applyFileChapters).toHaveBeenCalledWith(42, [
          { title: 'Chapter 1', startMs: 0 },
          { title: 'Chapter 2', startMs: 240_000 },
          { title: 'Chapter 3', startMs: 360_000 },
        ]);
      });

      it('leaves an already merged list alone without probing the files again', async () => {
        const { db } = makeDb();
        const service = makeService(db, undefined, { bookMetadataLockService: makeLockService() });
        withStoredState(
          db,
          [
            { title: 'Chapter 1', startMs: 0 },
            { title: 'Chapter 3', startMs: 360_000 },
          ],
          [
            { absolutePath: partOne, durationSeconds: 360 },
            { absolutePath: partTwo, durationSeconds: 240 },
          ],
        );

        await service.extractMergedAudioChapters(42, [partOne, partTwo], { filesChanged: false });

        expect(mockProbeAudioChapters).not.toHaveBeenCalled();
        expect(audiobookChapters.applyFileChapters).not.toHaveBeenCalled();
      });

      it('leaves a book with no stored chapters to the per-file fallback', async () => {
        const { db } = makeDb();
        const service = makeService(db, undefined, { bookMetadataLockService: makeLockService() });
        withStoredState(
          db,
          [],
          [
            { absolutePath: partOne, durationSeconds: 360 },
            { absolutePath: partTwo, durationSeconds: 240 },
          ],
        );

        await service.extractMergedAudioChapters(42, [partOne, partTwo], { filesChanged: false });

        expect(mockProbeAudioChapters).not.toHaveBeenCalled();
        expect(audiobookChapters.applyFileChapters).not.toHaveBeenCalled();
      });

      it('does not rebuild when a file length is unknown, since coverage cannot be judged', async () => {
        const { db } = makeDb();
        const service = makeService(db, undefined, { bookMetadataLockService: makeLockService() });
        withStoredState(
          db,
          [{ title: 'Chapter 1', startMs: 0 }],
          [
            { absolutePath: partOne, durationSeconds: null },
            { absolutePath: partTwo, durationSeconds: 240 },
          ],
        );

        await service.extractMergedAudioChapters(42, [partOne, partTwo], { filesChanged: false });

        expect(mockProbeAudioChapters).not.toHaveBeenCalled();
        expect(audiobookChapters.applyFileChapters).not.toHaveBeenCalled();
      });
    });

    it('does not probe any file while chapters are locked', async () => {
      const { db } = makeDb();
      const lockService = makeLockService();
      lockService.isFieldLocked.mockResolvedValue(true);
      const service = makeService(db, undefined, { bookMetadataLockService: lockService });

      await service.extractMergedAudioChapters(42, [partOne, partTwo], { filesChanged: true });

      expect(lockService.isFieldLocked).toHaveBeenCalledWith(42, 'chapters');
      expect(mockProbeAudioChapters).not.toHaveBeenCalled();
      expect(audiobookChapters.applyFileChapters).not.toHaveBeenCalled();
    });

    it('never re-derives a provider list from unchanged files, even one that stops short', async () => {
      const { db } = makeDb();
      const service = makeService(db, undefined, { bookMetadataLockService: makeLockService() });
      db.select.mockImplementation(() => ({
        from: () => ({
          where: () => ({ limit: () => Promise.resolve([{ chapters: [{ title: 'Chapter 1', startMs: 0 }], source: 'provider' }]) }),
        }),
      }));

      await service.extractMergedAudioChapters(42, [partOne, partTwo], { filesChanged: false });

      expect(mockProbeAudioChapters).not.toHaveBeenCalled();
      expect(audiobookChapters.applyFileChapters).not.toHaveBeenCalled();
    });

    it('writes nothing when the lock filter drops the chapters', async () => {
      const { db } = makeDb();
      const lockService = {
        isFieldLocked: vi.fn().mockResolvedValue(false),
        filterAutomatedBookUpdate: vi.fn().mockResolvedValue({ dto: {}, skippedFields: ['chapters'] }),
      };
      const service = makeService(db, undefined, { bookMetadataLockService: lockService });

      probeReturns({
        [partOne]: { chapters: [{ title: 'Chapter 1', startMs: 0 }], durationMs: 360_000 },
        [partTwo]: { chapters: [{ title: 'Chapter 2', startMs: 0 }], durationMs: 240_000 },
      });

      await service.extractMergedAudioChapters(42, [partOne, partTwo], { filesChanged: true });

      expect(audiobookChapters.applyFileChapters).not.toHaveBeenCalled();
    });

    it('reuses files the caller already probed and probes only the rest', async () => {
      const { db } = makeDb();
      const service = makeService(db, undefined, { bookMetadataLockService: makeLockService() });
      probeReturns({ [partTwo]: { chapters: [{ title: 'Chapter 2', startMs: 0 }], durationMs: 240_000 } });

      await service.extractMergedAudioChapters(42, [partOne, partTwo], {
        filesChanged: true,
        probes: new Map([[partOne, { chapters: [{ title: 'Chapter 1', startMs: 0 }], durationMs: 360_000 }]]),
      });

      expect(mockProbeAudioChapters).toHaveBeenCalledExactlyOnceWith(partTwo, 'builtin');
      expect(audiobookChapters.applyFileChapters).toHaveBeenCalledWith(42, [
        { title: 'Chapter 1', startMs: 0 },
        { title: 'Chapter 2', startMs: 360_000 },
      ]);
    });

    it('re-reads a file holding a chapter write with ffprobe, the reading that write was verified against', async () => {
      const { db } = makeDb();
      const service = makeService(db, undefined, { bookMetadataLockService: makeLockService() });
      const written = [
        { title: 'Chapter 1', startMs: 0 },
        { title: 'Chapter 2', startMs: 61_000 },
      ];
      audiobookChapters.fileChapterHints.mockResolvedValue([
        {
          absolutePath: partOne,
          durationSeconds: 360,
          chapterWriteProvenance: { mtimeMs: 1_000, sizeBytes: 2_048, chapters: written, startsMs: [0, 61_250], continuation: false },
        },
      ]);
      vi.mocked(stat).mockResolvedValue({ size: 2_048, mtime: new Date(1_000) } as never);
      probeReturns({
        [partOne]: { chapters: written, durationMs: 360_000 },
        [partTwo]: { chapters: [{ title: 'Chapter 3', startMs: 0 }], durationMs: 240_000 },
      });

      await service.extractMergedAudioChapters(42, [partOne, partTwo], {
        filesChanged: true,
        probes: new Map([[partOne, { chapters: [{ title: 'Read in-process', startMs: 0 }], durationMs: 360_000 }]]),
      });

      expect(mockProbeAudioChapters).toHaveBeenCalledWith(partOne);
      expect(mockProbeAudioChapters).toHaveBeenCalledWith(partTwo, 'builtin');
      expect(audiobookChapters.applyFileChapters).toHaveBeenCalledWith(
        42,
        expect.arrayContaining([
          expect.objectContaining({ title: 'Chapter 2', startMs: 61_250 }),
          expect.objectContaining({ title: 'Chapter 3', startMs: 360_000 }),
        ]),
      );
    });

    it('keeps playback order when files are probed together and finish out of order', async () => {
      const { db } = makeDb();
      const service = makeService(db, undefined, { bookMetadataLockService: makeLockService() });
      const paths = Array.from({ length: 6 }, (_, index) => `/books/Long/part-${index + 1}.mp3`);
      let inFlight = 0;
      let peak = 0;
      mockProbeAudioChapters.mockImplementation(async (absolutePath: string) => {
        const index = paths.indexOf(absolutePath);
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, (paths.length - index) * 2));
        inFlight--;
        return { chapters: [{ title: `Part ${index + 1}`, startMs: 0 }], durationMs: 10_000 };
      });

      await service.extractMergedAudioChapters(42, paths, { filesChanged: true });

      expect(peak).toBe(4);
      expect(audiobookChapters.applyFileChapters).toHaveBeenCalledWith(
        42,
        paths.map((_, index) => ({ title: `Part ${index + 1}`, startMs: index * 10_000 })),
      );
    });
  });

  describe('readEmbeddedChapters', () => {
    const partOne = '/books/Red Rising/Red Rising - 01.m4b';
    const partTwo = '/books/Red Rising/Red Rising - 02.m4b';

    it('merges every file onto one timeline in the order given', async () => {
      const service = makeService(makeDb().db);
      mockProbeAudioChapters.mockImplementation((absolutePath: string) =>
        Promise.resolve(
          absolutePath === partOne
            ? { chapters: [{ title: 'One', startMs: 0 }], durationMs: 100_000 }
            : { chapters: [{ title: 'Two', startMs: 0 }], durationMs: 50_000 },
        ),
      );

      await expect(service.readEmbeddedChapters([partOne, partTwo])).resolves.toEqual([
        { title: 'One', startMs: 0 },
        { title: 'Two', startMs: 100_000 },
      ]);
    });

    it('reports a file it cannot read instead of an empty list, even the last one', async () => {
      const service = makeService(makeDb().db);
      mockProbeAudioChapters.mockImplementation((absolutePath: string) =>
        Promise.resolve(absolutePath === partOne ? { chapters: [], durationMs: 100_000 } : { chapters: [], durationMs: null }),
      );

      await expect(service.readEmbeddedChapters([partOne, partTwo])).resolves.toBeNull();
      await expect(service.readEmbeddedChapters([partTwo])).resolves.toBeNull();
      await expect(service.readEmbeddedChapters([partOne])).resolves.toEqual([]);
    });

    it('reads the files with the scan reader, so that a revert restores the chapters the scan found', async () => {
      const service = makeService(makeDb().db);
      mockProbeAudioChapters.mockResolvedValue({ chapters: [{ title: 'Opening', startMs: 0 }], durationMs: 100_000 });

      await expect(service.readEmbeddedChapters([partOne])).resolves.toEqual([{ title: 'Opening', startMs: 0 }]);
      expect(mockProbeAudioChapters).toHaveBeenCalledExactlyOnceWith(partOne, 'builtin');
    });

    it('re-reads a file holding a chapter write with ffprobe, the reading that write was verified against', async () => {
      const service = makeService(makeDb().db);
      const written = [
        { title: 'Chapter 1', startMs: 0 },
        { title: 'Chapter 2', startMs: 61_000 },
      ];
      audiobookChapters.fileChapterHints.mockResolvedValue([
        {
          absolutePath: partOne,
          durationSeconds: 360,
          chapterWriteProvenance: { mtimeMs: 1_000, sizeBytes: 2_048, chapters: written, startsMs: [0, 61_250], continuation: false },
        },
      ]);
      vi.mocked(stat).mockResolvedValue({ size: 2_048, mtime: new Date(1_000) } as never);
      mockProbeAudioChapters.mockImplementation((absolutePath: string) =>
        Promise.resolve(
          absolutePath === partOne
            ? { chapters: written, durationMs: 360_000 }
            : { chapters: [{ title: 'Chapter 3', startMs: 0 }], durationMs: 240_000 },
        ),
      );

      await expect(service.readEmbeddedChapters([partOne, partTwo], 42)).resolves.toEqual([
        { title: 'Chapter 1', startMs: 0 },
        { title: 'Chapter 2', startMs: 61_250 },
        { title: 'Chapter 3', startMs: 360_000 },
      ]);
      expect(mockProbeAudioChapters).toHaveBeenCalledWith(partOne);
      expect(mockProbeAudioChapters).toHaveBeenCalledWith(partTwo, 'builtin');
    });
  });

  describe('fixed-layout persistence', () => {
    function epubOpf(renditionLayout: string | null) {
      return {
        title: 'Manga Vol. 1',
        subtitle: null,
        description: null,
        isbn10: null,
        isbn13: null,
        publisher: null,
        publishedDate: null,
        publishedYear: null,
        language: null,
        pageCount: null,
        rating: null,
        seriesName: null,
        seriesIndex: null,
        authors: [],
        narrators: [],
        genres: [],
        tags: [],
        customMetadata: {},
        coverHref: null,
        renditionLayout,
      };
    }

    it('records a comic as fixed layout so Kobo sync can announce it as EPUB3FL', async () => {
      const { db, updateSet } = makeDb();
      const service = makeService(db);
      mockExtractEpubMetadata.mockResolvedValueOnce(epubOpf('pre-paginated') as never);

      await service.extractAndSave(42, '/books/manga.epub', 'epub');

      expect(updateSet).toHaveBeenCalledWith({ isFixedLayout: true });
    });

    it('records a reflowable novel explicitly, so it is never re-read on every sync', async () => {
      const { db, updateSet } = makeDb();
      const service = makeService(db);
      mockExtractEpubMetadata.mockResolvedValueOnce(epubOpf('reflowable') as never);

      await service.extractAndSave(42, '/books/novel.epub', 'epub');

      expect(updateSet).toHaveBeenCalledWith({ isFixedLayout: false });
    });

    it('records an EPUB that declares no layout as reflowable', async () => {
      const { db, updateSet } = makeDb();
      const service = makeService(db);
      mockExtractEpubMetadata.mockResolvedValueOnce(epubOpf(null) as never);

      await service.extractAndSave(42, '/books/plain.epub', 'epub');

      expect(updateSet).toHaveBeenCalledWith({ isFixedLayout: false });
    });

    it('writes nothing for a format whose extractor cannot report a layout', async () => {
      const { db, updateSet } = makeDb();
      const service = makeService(db);
      vi.spyOn(service, 'replaceAuthors').mockResolvedValue([]);
      vi.spyOn(service, 'replaceGenres').mockResolvedValue(undefined);
      vi.spyOn(service, 'replaceTags').mockResolvedValue(undefined);
      mockParsePdfFile.mockResolvedValueOnce({
        title: 'Scan',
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
        genres: [],
        tags: [],
        rating: null,
        pageCount: 10,
      } as never);

      await service.extractAndSave(42, '/books/scan.pdf', 'pdf');

      expect(updateSet).not.toHaveBeenCalledWith(expect.objectContaining({ isFixedLayout: expect.anything() }));
    });
  });

  it('extractAudioFileDuration writes duration only when parser returns a value', async () => {
    const { db, updateSet } = makeDb();
    const service = makeService(db);

    mockProbeAudioFile.mockResolvedValueOnce(null).mockResolvedValueOnce(audioProbe(4321));
    await service.extractAudioFileDuration(99, '/tmp/book.m4b');
    await service.extractAudioFileDuration(99, '/tmp/book.m4b');

    expect(updateSet).toHaveBeenCalledWith({ durationSeconds: 4321 });
  });

  it('extractAudioFileDuration returns the duration it wrote, or null when the file cannot be read', async () => {
    const { db } = makeDb();
    const service = makeService(db);

    mockProbeAudioFile.mockResolvedValueOnce(null).mockResolvedValueOnce(audioProbe(4321));

    await expect(service.extractAudioFileDuration(99, '/tmp/book.m4b')).resolves.toBeNull();
    await expect(service.extractAudioFileDuration(99, '/tmp/book.m4b')).resolves.toBe(4321);
  });

  it('measureAudioFile saves the length and hands back the chapters from the same probe', async () => {
    const { db, updateSet } = makeDb();
    const service = makeService(db);
    const probe = { durationSeconds: 3600, durationMs: 3_600_250, chapters: [{ title: 'Intro', startMs: 0 }] };
    mockProbeAudioFile.mockResolvedValueOnce(probe);

    await expect(service.measureAudioFile(99, '/tmp/part-01.mp3')).resolves.toEqual(probe);

    expect(mockProbeAudioFile).toHaveBeenCalledExactlyOnceWith('/tmp/part-01.mp3', 'builtin');
    expect(updateSet).toHaveBeenCalledExactlyOnceWith({ durationSeconds: 3600 });
  });

  it('measureAudioFile writes nothing for a file whose length cannot be read', async () => {
    const { db, updateSet } = makeDb();
    const service = makeService(db);
    mockProbeAudioFile.mockResolvedValueOnce({ durationSeconds: null, durationMs: null, chapters: [] }).mockResolvedValueOnce(null);

    await expect(service.measureAudioFile(99, '/tmp/part-01.mp3')).resolves.toEqual({ durationSeconds: null, durationMs: null, chapters: [] });
    await expect(service.measureAudioFile(99, '/tmp/part-02.mp3')).resolves.toBeNull();

    expect(updateSet).not.toHaveBeenCalled();
  });

  describe('measureMissingAudioDurations', () => {
    function makeDurationDb(missing: Array<{ absolutePath: string }>) {
      const selectWhere = vi.fn().mockResolvedValue(missing);
      const updateWhere = vi.fn().mockResolvedValue(undefined);
      const updateSet = vi.fn().mockReturnValue({ where: updateWhere });
      const db = {
        select: vi.fn().mockReturnValue({ from: vi.fn().mockReturnValue({ where: selectWhere }) }),
        update: vi.fn().mockReturnValue({ set: updateSet }),
      };
      return { db, selectWhere, updateSet, updateWhere };
    }

    it('looks only at the audio content files of the book that have no positive duration', async () => {
      const { db, selectWhere } = makeDurationDb([]);
      const service = makeService(db);

      await service.measureMissingAudioDurations(42);

      const query = new PgDialect().sqlToQuery(selectWhere.mock.calls[0]![0]);
      expect(query.params).toEqual([42, 'content', 'm4b', 'mp3', 'm4a', 'opus', 'ogg', 'flac', 0]);
      expect(query.sql).toMatch(/"duration_seconds" is null or "book_files"\."duration_seconds" <= \$9/);
    });

    it('measures each file, then re-totals the book from the durations it wrote', async () => {
      const { db, updateSet, updateWhere } = makeDurationDb([{ absolutePath: '/books/a/01.mp3' }, { absolutePath: '/books/a/02.mp3' }]);
      const service = makeService(db);
      mockProbeAudioFile.mockImplementation((path) => Promise.resolve(audioProbe(path.endsWith('01.mp3') ? 600 : 900)));
      const aggregate = vi.spyOn(service, 'aggregateAudioDuration').mockResolvedValue(undefined);

      await expect(service.measureMissingAudioDurations(42)).resolves.toEqual({ measured: 2, failed: 0 });

      expect(mockProbeAudioFile.mock.calls.map((call) => call[0]).sort()).toEqual(['/books/a/01.mp3', '/books/a/02.mp3']);
      expect(updateSet.mock.calls.map((call) => call[0]).sort((a, b) => a.durationSeconds - b.durationSeconds)).toEqual([
        { durationSeconds: 600 },
        { durationSeconds: 900 },
      ]);
      expect(aggregate).toHaveBeenCalledExactlyOnceWith(42);
      expect(aggregate.mock.invocationCallOrder[0]!).toBeGreaterThan(Math.max(...updateWhere.mock.invocationCallOrder));
    });

    it('leaves the total alone when a file cannot be measured, so the rest cannot shrink it', async () => {
      const { db, updateSet } = makeDurationDb([{ absolutePath: '/books/a/01.mp3' }, { absolutePath: '/books/a/02.mp3' }]);
      const service = makeService(db);
      mockProbeAudioFile.mockImplementation((path) => Promise.resolve(audioProbe(path.endsWith('01.mp3') ? 600 : null)));
      const aggregate = vi.spyOn(service, 'aggregateAudioDuration').mockResolvedValue(undefined);

      await expect(service.measureMissingAudioDurations(42)).resolves.toEqual({ measured: 1, failed: 1 });

      expect(updateSet).toHaveBeenCalledExactlyOnceWith({ durationSeconds: 600 });
      expect(aggregate).not.toHaveBeenCalled();
    });

    it('treats a duration that rounds to zero as unmeasured', async () => {
      const { db } = makeDurationDb([{ absolutePath: '/books/a/blip.m4b' }]);
      const service = makeService(db);
      mockProbeAudioFile.mockResolvedValue(audioProbe(0));
      const aggregate = vi.spyOn(service, 'aggregateAudioDuration').mockResolvedValue(undefined);

      await expect(service.measureMissingAudioDurations(42)).resolves.toEqual({ measured: 0, failed: 1 });

      expect(aggregate).not.toHaveBeenCalled();
    });

    it('probes nothing and keeps the total for a book with no missing durations', async () => {
      const { db } = makeDurationDb([]);
      const service = makeService(db);
      const aggregate = vi.spyOn(service, 'aggregateAudioDuration').mockResolvedValue(undefined);

      await expect(service.measureMissingAudioDurations(42)).resolves.toEqual({ measured: 0, failed: 0 });

      expect(mockProbeAudioFile).not.toHaveBeenCalled();
      expect(db.update).not.toHaveBeenCalled();
      expect(aggregate).not.toHaveBeenCalled();
    });

    it('probes at most four files at a time', async () => {
      const tracks = Array.from({ length: 10 }, (_, index) => ({ absolutePath: `/books/a/${String(index + 1).padStart(2, '0')}.mp3` }));
      const { db } = makeDurationDb(tracks);
      const service = makeService(db);
      let inFlight = 0;
      let peak = 0;
      mockProbeAudioFile.mockImplementation(async () => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 1));
        inFlight--;
        return audioProbe(60);
      });
      vi.spyOn(service, 'aggregateAudioDuration').mockResolvedValue(undefined);

      await expect(service.measureMissingAudioDurations(42)).resolves.toEqual({ measured: 10, failed: 0 });

      expect(peak).toBe(4);
      expect(mockProbeAudioFile).toHaveBeenCalledTimes(10);
    });
  });

  it('extractAndAggregateAudioDuration writes the per-file duration before re-aggregating the total', async () => {
    const { db } = makeDb();
    const service = makeService(db);

    const callOrder: string[] = [];
    const extractSpy = vi.spyOn(service, 'extractAudioFileDuration').mockImplementation(() => {
      callOrder.push('extract');
      return Promise.resolve(null);
    });
    const aggregateSpy = vi.spyOn(service, 'aggregateAudioDuration').mockImplementation(() => {
      callOrder.push('aggregate');
      return Promise.resolve();
    });

    await service.extractAndAggregateAudioDuration(55, '/tmp/book.m4b');

    expect(extractSpy).toHaveBeenCalledWith(55, '/tmp/book.m4b');
    expect(aggregateSpy).toHaveBeenCalledWith(55);
    expect(callOrder).toEqual(['extract', 'aggregate']);
  });

  it('replaceNarrators and upsertComicMetadata delegate to collaborators', async () => {
    const { db } = makeDb();
    const narratorService = {
      replaceForBook: vi.fn().mockResolvedValue(undefined),
    };
    const comicMetadataRepository = {
      upsert: vi.fn().mockResolvedValue(undefined),
    };
    const service = makeService(db, undefined, {
      narratorService,
      comicMetadataRepository,
    });

    await service.replaceNarrators(22, [{ name: 'N1', sortName: null }]);
    await service.upsertComicMetadata(22, { issueNumber: 3 });

    expect(narratorService.replaceForBook).toHaveBeenCalledWith(22, [{ name: 'N1', sortName: null }]);
    expect(comicMetadataRepository.upsert).toHaveBeenCalledWith(22, { issueNumber: 3 });
  });

  it('replaceGenres and replaceTags use provided executors and resolve unresolved relation names', async () => {
    const { db, transaction } = makeDb();
    const service = makeService(db);

    const genreDeleteWhere = vi.fn().mockResolvedValue(undefined);
    const tagDeleteWhere = vi.fn().mockResolvedValue(undefined);
    const bookGenreLinks: Array<{ bookId: number; genreId: number }> = [];
    const bookTagLinks: Array<{ bookId: number; tagId: number }> = [];

    const executor = {
      delete: vi.fn((table: unknown) => {
        if (table === bookGenres) return { where: genreDeleteWhere };
        if (table === bookTags) return { where: tagDeleteWhere };
        throw new Error('unexpected table in delete');
      }),
      insert: vi.fn((table: unknown) => {
        if (table === genres) {
          return {
            values: () => ({
              onConflictDoNothing: () => ({
                returning: () => Promise.resolve([]),
              }),
            }),
          };
        }
        if (table === tags) {
          return {
            values: () => ({
              onConflictDoNothing: () => ({
                returning: () => Promise.resolve([]),
              }),
            }),
          };
        }
        if (table === bookGenres) {
          return {
            values: (rows: Array<{ bookId: number; genreId: number }>) => {
              bookGenreLinks.push(...rows);
              return { onConflictDoNothing: () => Promise.resolve(undefined) };
            },
          };
        }
        if (table === bookTags) {
          return {
            values: (rows: Array<{ bookId: number; tagId: number }>) => {
              bookTagLinks.push(...rows);
              return { onConflictDoNothing: () => Promise.resolve(undefined) };
            },
          };
        }
        throw new Error('unexpected table in insert');
      }),
      select: vi.fn((fields: Record<string, unknown>) => {
        const hasGenreName = Object.values(fields).includes(genres.name);
        return {
          from: () => ({
            where: () => (hasGenreName ? Promise.resolve([{ id: 501, name: 'Mystery' }]) : Promise.resolve([{ id: 601, name: 'Shelf' }])),
          }),
        };
      }),
    };

    await service.replaceGenres(41, ['Mystery'], { executor: executor as never });
    await service.replaceTags(41, ['Shelf'], { executor: executor as never });

    expect(transaction).not.toHaveBeenCalled();
    expect(genreDeleteWhere).toHaveBeenCalledTimes(1);
    expect(tagDeleteWhere).toHaveBeenCalledTimes(1);
    expect(bookGenreLinks).toEqual([{ bookId: 41, genreId: 501 }]);
    expect(bookTagLinks).toEqual([{ bookId: 41, tagId: 601 }]);
  });

  it('aggregateAudioDuration sums only files that match the selected primary audio format', async () => {
    const primaryWhere = vi.fn().mockResolvedValue([{ format: 'm4b' }]);
    const primaryInnerJoin = vi.fn().mockReturnValue({ where: primaryWhere });
    const primaryFrom = vi.fn().mockReturnValue({ innerJoin: primaryInnerJoin });

    const aggregateWhere = vi.fn().mockReturnValue({
      groupBy: vi.fn().mockResolvedValue([{ absolutePath: 'Part 1.m4b', format: 'm4b', fileCount: 2, durationSeconds: 3600 }]),
    });
    const aggregateFrom = vi.fn().mockReturnValue({ where: aggregateWhere });

    const updateWhere = vi.fn().mockResolvedValue(undefined);
    const updateSet = vi.fn().mockReturnValue({ where: updateWhere });

    const db = {
      select: vi.fn().mockReturnValueOnce({ from: primaryFrom }).mockReturnValueOnce({ from: aggregateFrom }),
      update: vi.fn().mockReturnValue({ set: updateSet }),
    };

    const service = makeService(db);

    await service.aggregateAudioDuration(42);

    expect(primaryWhere).toHaveBeenCalledTimes(1);
    expect(aggregateWhere).toHaveBeenCalledTimes(1);
    expect(new PgDialect().sqlToQuery(aggregateWhere.mock.calls[0]![0]).params).toEqual([42, 'content', 'm4b']);
    expect(updateSet).toHaveBeenCalledWith({ durationSeconds: 3600 });
  });

  it('aggregateAudioDuration sums attached audio when an EPUB is primary', async () => {
    const primaryWhere = vi.fn().mockResolvedValue([{ format: 'epub' }]);
    const primaryInnerJoin = vi.fn().mockReturnValue({ where: primaryWhere });
    const primaryFrom = vi.fn().mockReturnValue({ innerJoin: primaryInnerJoin });

    const aggregateWhere = vi.fn().mockReturnValue({
      groupBy: vi.fn().mockResolvedValue([{ absolutePath: 'Part 1.m4b', format: 'm4b', fileCount: 2, durationSeconds: 3600 }]),
    });
    const aggregateFrom = vi.fn().mockReturnValue({ where: aggregateWhere });
    const updateWhere = vi.fn().mockResolvedValue(undefined);
    const updateSet = vi.fn().mockReturnValue({ where: updateWhere });
    const db = {
      select: vi.fn().mockReturnValueOnce({ from: primaryFrom }).mockReturnValueOnce({ from: aggregateFrom }),
      update: vi.fn().mockReturnValue({ set: updateSet }),
    };

    const service = makeService(db);

    await service.aggregateAudioDuration(99);

    expect(new PgDialect().sqlToQuery(aggregateWhere.mock.calls[0]![0]).params).toEqual([99, 'content', 'm4b', 'mp3', 'm4a', 'opus', 'ogg', 'flac']);
    expect(updateSet).toHaveBeenCalledWith({ durationSeconds: 3600 });
  });

  it('aggregateAudioDuration no-ops without a selected primary file', async () => {
    const primaryWhere = vi.fn().mockResolvedValue([]);
    const primaryInnerJoin = vi.fn().mockReturnValue({ where: primaryWhere });
    const primaryFrom = vi.fn().mockReturnValue({ innerJoin: primaryInnerJoin });
    const db = {
      select: vi.fn().mockReturnValueOnce({ from: primaryFrom }),
      update: vi.fn(),
    };

    const service = makeService(db);
    await service.aggregateAudioDuration(99);
    expect(db.update).not.toHaveBeenCalled();
  });
});
