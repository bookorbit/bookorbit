import { chapterTextHash } from '../position-converter/chapter-match';
import { parseChapterDocument } from '../position-converter/position-converter.core';
import { PositionConverterService } from '../position-converter/position-converter.service';
import { type AlignmentChapter, AlignmentTimeline, encodeAlignment } from './alignment-timeline';
import type { SavedAlignment } from './read-aloud-alignment.repository';
import { ReadAloudAlignmentService } from './read-aloud-alignment.service';

const doc = (text: string) => parseChapterDocument(`<html><head><title>T</title></head><body><p>${text}</p></body></html>`);

type Book = { hrefs: string[]; texts: string[]; version?: string };

const EPUB: Book = {
  hrefs: ['cover.xhtml', 'one.xhtml', 'interlude.xhtml', 'two.xhtml', 'notes.xhtml'],
  texts: ['Cover', 'One starts. One ends.', 'An interlude.', 'Two starts. Two ends.', 'Notes'],
};
const narrated = (index: number, starts: number[], audio: number, begin: number): AlignmentChapter => ({
  href: EPUB.hrefs[index]!,
  chapterIndex: index,
  textHash: chapterTextHash(doc(EPUB.texts[index]!)),
  starts,
  audio: starts.map(() => audio),
  begins: starts.map((_, sentence) => (begin + sentence * 10) * 1000),
  durations: starts.map(() => 10_000),
});
const CHAPTERS = [narrated(1, [0, 12], 0, 5), narrated(3, [0, 12], 1, 2)];

function makeService(books: Record<number, Book>, saved: Array<Partial<SavedAlignment>> = [{}], chapters: Buffer | null = encodeAlignment(CHAPTERS)) {
  const docs = new Map(Object.entries(books).map(([id, book]) => [Number(id), book.texts.map(doc)]));
  const epubDom = {
    getSpineHrefs: vi.fn((id: number) => Promise.resolve(books[id]?.hrefs ?? null)),
    getChapter: vi.fn((id: number, index: number) => Promise.resolve(docs.get(id)?.[index] ?? null)),
    getFileVersion: vi.fn((id: number) => Promise.resolve(books[id] ? (books[id].version ?? 'v1') : null)),
  };
  const repository = {
    findByBook: vi.fn().mockResolvedValue(
      saved.map((overrides, index) => ({
        id: index + 1,
        epubFileId: 20,
        epubHash: 'epub',
        audioFileCount: 2,
        createdAt: new Date(2026, 0, index + 1),
        audio: [
          { position: 0, audioFileId: 10, fileHash: 'audio-1', durationSeconds: 100 },
          { position: 1, audioFileId: 11, fileHash: 'audio-2', durationSeconds: 80 },
        ],
        ...overrides,
      })),
    ),
    findChapters: vi.fn().mockResolvedValue(chapters),
    findRewrittenHashes: vi.fn().mockResolvedValue(new Map()),
    replace: vi.fn(),
  };
  const service = new ReadAloudAlignmentService(repository as never, new PositionConverterService(epubDom as never));
  return { service, repository, epubDom };
}

const FILES = [
  { id: 10, fileHash: 'audio-1', durationSeconds: 100 },
  { id: 11, fileHash: 'audio-2', durationSeconds: 80 },
  { id: 20, fileHash: 'epub', durationSeconds: null },
];
const withFile = (id: number, change: Partial<(typeof FILES)[number]>) => FILES.map((file) => (file.id === id ? { ...file, ...change } : file));

describe('ReadAloudAlignmentService.findForBook', () => {
  it('takes an alignment at its word while every file is the one aligned', async () => {
    const { service, repository, epubDom } = makeService({ 20: EPUB });
    await expect(service.findForBook(1, FILES, null)).resolves.toMatchObject([{ id: 1, current: true }]);
    expect(repository.findRewrittenHashes).toHaveBeenCalledWith([]);
    expect(epubDom.getChapter).not.toHaveBeenCalled();
  });

  it('keeps one whose audio BookOrbit itself rewrote', async () => {
    const { service, repository } = makeService({ 20: EPUB });
    const files = withFile(10, { fileHash: 'audio-1-with-cover' });
    await expect(service.findForBook(1, files, null)).resolves.toMatchObject([{ current: false }]);
    repository.findRewrittenHashes.mockResolvedValue(new Map([[10, new Set(['audio-1'])]]));
    await expect(service.findForBook(1, files, null)).resolves.toMatchObject([{ current: true }]);
    expect(repository.findRewrittenHashes).toHaveBeenLastCalledWith([10]);
  });

  it.each([
    ['its audio was replaced', withFile(11, { fileHash: 'other' }), {}],
    ['its audio has no hash to check', withFile(11, { fileHash: null }), {}],
    ['its audio changed length', withFile(11, { durationSeconds: 83 }), {}],
    ['an audio file left the book', FILES.filter((file) => file.id !== 11), {}],
    ['an audio file was deleted', FILES, { audioFileCount: 3 }],
  ])('is stale when %s', async (_, files, saved) => {
    const { service } = makeService({ 20: EPUB }, [saved]);
    await expect(service.findForBook(1, files, null)).resolves.toMatchObject([{ current: false }]);
  });

  it('keeps one whose EPUB changed but still reads the same, and checks each version of it once', async () => {
    const { service, epubDom } = makeService({ 20: { ...EPUB, texts: ['Another cover', ...EPUB.texts.slice(1)] } });
    const files = withFile(20, { fileHash: 'epub-again' });
    await expect(service.findForBook(1, files, null)).resolves.toMatchObject([{ current: true }]);
    const reads = epubDom.getChapter.mock.calls.length;
    await service.findForBook(1, files, null);
    expect(epubDom.getChapter).toHaveBeenCalledTimes(reads);
  });

  it('is stale when a narrated chapter was reworded, or the timings cannot be read', async () => {
    const files = withFile(20, { fileHash: 'epub-2nd-edition' });
    const reworded = makeService({ 20: { ...EPUB, texts: EPUB.texts.with(3, 'Two begins. Two ends.') } });
    await expect(reworded.service.findForBook(1, files, null)).resolves.toMatchObject([{ current: false }]);
    const unreadable = makeService({ 20: EPUB }, [{}], null);
    await expect(unreadable.service.findForBook(1, files, null)).resolves.toMatchObject([{ current: false }]);
  });

  it("puts the primary EPUB's first, then the newest", async () => {
    const { service } = makeService({ 20: EPUB }, [{ epubFileId: 20 }, { epubFileId: 21 }, { epubFileId: 22 }]);
    const files = [...FILES, { ...FILES[2]!, id: 21 }, { ...FILES[2]!, id: 22 }];
    expect((await service.findForBook(1, files, 20)).map(({ epubFileId }) => epubFileId)).toEqual([20, 22, 21]);
  });
});

describe('ReadAloudAlignmentService.audioAt', () => {
  const timeline = new AlignmentTimeline(CHAPTERS);
  const place = (book: Book, chapterIndex: number, cp: number) => ({
    href: book.hrefs[chapterIndex]!,
    chapterIndex,
    textHash: chapterTextHash(doc(book.texts[chapterIndex]!)),
    cp,
  });
  const at = (books: Record<number, Book>, fileId: number, chapterIndex: number, cp: number) =>
    makeService(books).service.audioAt(timeline, fileId, place(books[fileId]!, chapterIndex, cp));

  it('finds the sentence being read', async () => {
    await expect(at({ 20: EPUB }, 20, 3, 15)).resolves.toEqual({ audio: 1, seconds: 12, narratedSeconds: 30 });
  });

  it.each([
    ['the cover, by the first sentence after it', 0, { audio: 0, seconds: 5 }],
    ['an unread chapter, by the one after it', 2, { audio: 1, seconds: 2 }],
    ['the notes, by the last sentence before them', 4, { audio: 1, seconds: 12 }],
  ])('places %s', async (_, chapterIndex, expected) => {
    await expect(at({ 20: EPUB }, 20, chapterIndex, 0)).resolves.toMatchObject(expected);
  });

  it('answers for another copy of the book with more pages in it', async () => {
    const copy = { hrefs: ['cover.xhtml', 'ad.xhtml', ...EPUB.hrefs.slice(1)], texts: ['Cover', 'An advert', ...EPUB.texts.slice(1)] };
    await expect(at({ 20: EPUB, 21: copy }, 21, 4, 15)).resolves.toMatchObject({ audio: 1, seconds: 12 });
    await expect(at({ 20: EPUB, 21: copy }, 21, 1, 0)).resolves.toMatchObject({ audio: 0, seconds: 5 });
  });

  it('says nothing about another edition, even where its chapters have the same names', async () => {
    const edition = { hrefs: EPUB.hrefs, texts: ['Umschlag', 'Eins beginnt.', 'Ein Zwischenspiel.', 'Zwei beginnt.', 'Noten'] };
    for (const chapterIndex of [0, 1, 2, 3, 4]) await expect(at({ 21: edition }, 21, chapterIndex, 0)).resolves.toBeNull();
  });
});

describe('ReadAloudAlignmentService.timelineOf', () => {
  it('reads the timings once, and again after a failure', async () => {
    const { service, repository } = makeService({ 20: EPUB });
    repository.findChapters.mockRejectedValueOnce(new Error('connection lost'));
    await expect(service.timelineOf({ id: 1 })).rejects.toThrow('connection lost');
    const timeline = await service.timelineOf({ id: 1 });
    await expect(service.timelineOf({ id: 1 })).resolves.toBe(timeline);
    expect(repository.findChapters).toHaveBeenCalledTimes(2);
  });
});
