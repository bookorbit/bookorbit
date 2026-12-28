import { NotFoundException } from '@nestjs/common';

import { chapterTextHash } from '../../position-converter/chapter-match';
import { parseChapterDocument } from '../../position-converter/position-converter.core';
import { PositionConverterService } from '../../position-converter/position-converter.service';
import { type AlignmentChapter, encodeAlignment } from '../../read-aloud-alignment/alignment-timeline';
import { ReadAloudAlignmentService } from '../../read-aloud-alignment/read-aloud-alignment.service';
import { NarrationTimingsService } from './narration-timings.service';

const USER = { id: 7 } as never;
const doc = (body: string) => parseChapterDocument(`<html><head><title>T</title></head><body><p>${body}</p></body></html>`);
const HREFS = ['cover.xhtml', 'one.xhtml', 'two.xhtml'];
const TEXTS = ['Cover', 'One <em>starts</em>. One ends.', 'Two starts.'];

const CHAPTERS: AlignmentChapter[] = [
  {
    href: 'one.xhtml',
    chapterIndex: 1,
    textHash: chapterTextHash(doc(TEXTS[1]!)),
    starts: [0, 4, 12, 16],
    ends: [3, 10, 15, 20],
    sentences: [0, 2],
    audio: [0, 0, 0, 0],
    begins: [1000, 2000, 3000, 4000],
    durations: [500, 500, 500, 500],
  },
  { href: 'two.xhtml', chapterIndex: 2, textHash: null, starts: [], audio: [1], begins: [0], durations: [4000] },
];

function makeService({ texts = TEXTS, hrefs = HREFS, epubHash = 'epub', syncMode = 'auto', chapters = CHAPTERS } = {}) {
  const docs = texts.map(doc);
  const epubDom = {
    getSpineHrefs: () => Promise.resolve(hrefs),
    getChapter: (_: number, index: number) => Promise.resolve(docs[index] ?? null),
    getFileVersion: () => Promise.resolve('v1'),
  };
  const positionConverter = new PositionConverterService(epubDom as never);
  const alignments = new ReadAloudAlignmentService(
    {
      findByBook: () =>
        Promise.resolve([
          {
            id: 1,
            epubFileId: 20,
            epubHash: 'epub',
            audioFileCount: 2,
            createdAt: new Date(),
            audio: [
              { position: 0, audioFileId: 10, fileHash: 'a', durationSeconds: 100 },
              { position: 1, audioFileId: 11, fileHash: 'b', durationSeconds: 50 },
            ],
          },
        ]),
      findChapters: () => Promise.resolve(encodeAlignment(chapters)),
      findRewrittenHashes: () => Promise.resolve(new Map()),
    } as never,
    positionConverter,
  );
  const bookService = { verifyBookAccess: vi.fn().mockResolvedValue(undefined) };
  const file = (id: number, name: string, fileHash: string, durationSeconds: number | null = null) => ({
    id,
    absolutePath: `/books/${name}`,
    format: name.split('.').pop()!,
    sortOrder: id,
    fileHash,
    durationSeconds,
  });
  const bookRepo = {
    findAudioEbookProgressSyncFiles: vi.fn().mockResolvedValue({
      primaryFileId: 20,
      files: [file(10, '1.mp3', 'a', 100), file(11, '2.mp3', 'b', 50), file(20, 'book.epub', epubHash), file(21, 'copy.epub', 'copy')],
    }),
    findReadAloudSyncMode: vi.fn().mockResolvedValue(syncMode),
  };
  const service = new NarrationTimingsService(bookService as never, bookRepo as never, alignments, positionConverter);
  return { service, bookService, bookRepo };
}

describe('NarrationTimingsService', () => {
  it("says which chapter is spoken when, on the book's clock", async () => {
    await expect(makeService().service.getTimings(1, 20, USER)).resolves.toEqual({
      status: 'ready',
      syncsProgress: true,
      spans: [
        { sectionIndex: 1, startMs: 1000, endMs: 4500, hasText: true },
        { sectionIndex: 2, startMs: 100_000, endMs: 104_000, hasText: false },
      ],
    });
  });

  it("gives a chapter's words as places in the EPUB, with the word that opens each sentence", async () => {
    const chapter = await makeService().service.getChapter(1, 1, 20, USER);
    expect(chapter).toMatchObject({ sectionIndex: 1, startsMs: [1000, 2000, 3000, 4000], endsMs: [1500, 2500, 3500, 4500], sentences: [0, 2] });
    expect(chapter.cfis).toEqual([
      'epubcfi(/6/4!/4/2,/1:0,/1:3)',
      'epubcfi(/6/4!/4/2/2,/1:0,/1:6)',
      'epubcfi(/6/4!/4/2,/3:2,/3:5)',
      'epubcfi(/6/4!/4/2,/3:6,/3:10)',
    ]);
  });

  it('opens a sentence at its next word when the first has no place in the text', async () => {
    const chapters = [{ ...CHAPTERS[0]!, ends: [3, 10, 12, 20] }, CHAPTERS[1]!];
    const chapter = await makeService({ chapters }).service.getChapter(1, 1, 20, USER);
    expect(chapter).toMatchObject({ startsMs: [1000, 2000, 4000], sentences: [0, 2] });
  });

  it.each([
    ['nobody narrates', 0],
    ['reads differently from what was timed', 2],
    ['does not exist', 99],
  ])('has nothing for a chapter that %s', async (_, sectionIndex) => {
    await expect(makeService().service.getChapter(1, sectionIndex, 20, USER)).resolves.toEqual({ sectionIndex, cfis: [], startsMs: [], endsMs: [] });
  });

  it('serves another copy with the same text by its own chapter numbers', async () => {
    const copy = makeService({ hrefs: ['cover.xhtml', 'ad.xhtml', 'one.xhtml', 'two.xhtml'], texts: ['Cover', 'Advert', ...TEXTS.slice(1)] });
    await expect(copy.service.getTimings(1, 21, USER)).resolves.toMatchObject({ spans: [{ sectionIndex: 2 }, { sectionIndex: 3 }] });
    expect((await copy.service.getChapter(1, 2, 21, USER)).cfis[0]).toBe('epubcfi(/6/6!/4/2,/1:0,/1:3)');
  });

  it('has none for another edition, and calls timings outdated once their own EPUB changed', async () => {
    const reworded = ['Cover', 'Quite another text.', 'And another.'];
    await expect(makeService({ texts: reworded }).service.getTimings(1, 21, USER)).resolves.toEqual({ status: 'none' });
    await expect(makeService({ texts: reworded, epubHash: 'new' }).service.getTimings(1, 20, USER)).resolves.toEqual({ status: 'outdated' });
  });

  it('tells a reader who turned sync off', async () => {
    await expect(makeService({ syncMode: 'disabled' }).service.getTimings(1, 20, USER)).resolves.toMatchObject({ syncsProgress: false });
  });

  it('answers only for an EPUB of a book the reader may open', async () => {
    const { service, bookService } = makeService();
    await expect(service.getTimings(1, 10, USER)).rejects.toThrow(NotFoundException);
    await expect(service.getTimings(1, 99, USER)).rejects.toThrow(NotFoundException);
    bookService.verifyBookAccess.mockRejectedValue(new NotFoundException());
    await expect(service.getTimings(1, 20, USER)).rejects.toThrow(NotFoundException);
    await expect(service.getChapter(1, 1, 20, USER)).rejects.toThrow(NotFoundException);
  });
});
