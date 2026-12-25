import { EventEmitter } from 'events';
import { join } from 'path';

import { BookTextError } from '../text/book-text.types';
import { startTextWorker } from '../text/text-worker';
import { TextWorkerPool } from '../text/text-worker-pool';
import { FIXTURES_DIR } from '../testing/story-guide-fixtures';
import { foldText } from './fold';
import { guideBody, mapGuideBody } from './guide-body';
import { packLandmarks, unpackLandmarks } from './pack';
import { publicDomainGuide } from './public-domain-guide.testing';
import { readStoryPrint, type StoryPrintAnswer } from './story-print-reader';
import type { StoryPrintWorkerData } from './story-print-tasks';
import { anchorKey, guideAnchors } from './spots';

const file = (format: string) => join(FIXTURES_DIR, `a-study-in-scarlet.${format}`);
const letters = (text: string) => String.fromCharCode(...foldText([{ index: 0, text, blocks: [0] }], []).letters);
const sameAnchor = (a: Parameters<typeof anchorKey>[0], b: typeof a) => anchorKey(a) === anchorKey(b);

/** A guide carried onto another file of the book, as the answer's only fit places it. */
async function carried(guide: Awaited<ReturnType<typeof publicDomainGuide>>, source: StoryPrintAnswer['print'], format: string) {
  const answer = await readStoryPrint(file(format), { sources: [source!] });
  const fit = answer.fits[0];
  const places = new Map(guideAnchors(guide).map((anchor, index) => [anchorKey(anchor), fit.anchors?.[index] ?? null]));
  const { body, losses } = mapGuideBody(guideBody(guide), (anchor) => places.get(anchorKey(anchor)) ?? null, sameAnchor);
  const sections = answer.sections.map(({ s, title, chars, h }) => ({ s, title, chars, h }));
  return { answer, fit, losses, guide: { ...guide, ...body, sections, textKey: answer.textKey } };
}

describe('a guide on every file of its book', () => {
  it.each(['azw3', 'mobi'])(
    'is carried from the EPUB to the %s and back without losing a place',
    async (format) => {
      const guide = await publicDomainGuide();
      const epub = await readStoryPrint(file('epub'), { print: { anchors: guideAnchors(guide) } });
      expect(epub.textKey).toBe(guide.textKey);
      expect(epub.fits).toEqual([]);

      const there = await carried(guide, epub.print, format);
      expect(there.answer.textKey).not.toBe(epub.textKey);
      expect(there.fit).toMatchObject({ verdict: 'accept', reason: null, gap: 0, placed: { late: 0, lost: 0 } });
      expect(there.fit.located).toBeGreaterThan(0.995);
      expect(there.losses).toEqual({ entries: 0, names: 0, lines: 0, ties: 0, summaries: 0 });
      const before = guideAnchors(guide);
      before.forEach((anchor, index) => {
        const moved = there.fit.anchors![index]!;
        if ('q' in anchor) expect(letters('q' in moved ? moved.q : '')).toBe(letters(anchor.q));
      });

      const copy = await readStoryPrint(file(format), { print: { anchors: guideAnchors(there.guide) } });
      const back = await carried(there.guide, copy.print, 'epub');
      expect(back.guide).toEqual(guide);
    },
    60_000,
  );

  it('refuses a source whose landmarks are nowhere in the text', async () => {
    const guide = await publicDomainGuide();
    const { print } = await readStoryPrint(file('epub'), { print: { anchors: guideAnchors(guide) } });
    const landmarks = unpackLandmarks(print!.landmarks, print!.letters).map(({ at, hash }) => ({ at, hash: (hash + 1) % 2 ** 48 }));
    const { fits } = await readStoryPrint(file('epub'), { sources: [{ ...print!, landmarks: packLandmarks(landmarks) }] });
    expect(fits[0]).toMatchObject({ verdict: 'refuse', reason: 'no-match', anchors: null });
  }, 60_000);

  it('fails for a source that is damaged', async () => {
    const landmarks = Buffer.alloc(9, 0xff);
    await expect(readStoryPrint(file('mobi'), { sources: [{ letters: 1000, landmarks, spots: Buffer.alloc(0) }] })).rejects.toBeInstanceOf(
      BookTextError,
    );
  }, 30_000);
});

describe('readStoryPrint', () => {
  it('fails for a missing file, a worker that dies and one that takes too long', async () => {
    await expect(readStoryPrint('/nowhere/book.epub', {})).rejects.toMatchObject({ reason: 'unreadable' });
    const worker = () =>
      Object.assign(new EventEmitter(), { terminate: vi.fn(() => Promise.resolve(0)), postMessage: vi.fn(), ref: vi.fn(), unref: vi.fn() });
    const alone = (fake: ReturnType<typeof worker>) => new TextWorkerPool<StoryPrintWorkerData, StoryPrintAnswer>(() => fake as never);
    const dying = worker();
    dying.postMessage.mockImplementation(() => queueMicrotask(() => dying.emit('exit', 1)));
    const died = readStoryPrint(file('epub'), {}, { workers: alone(dying) });
    await expect(died).rejects.toMatchObject({ reason: 'unreadable', message: 'the text worker exited with code 1' });
    const slow = worker();
    await expect(readStoryPrint(file('epub'), {}, { timeoutMs: 5, workers: alone(slow) })).rejects.toMatchObject({
      message: 'reading the book timed out',
    });
    expect(slow.terminate).toHaveBeenCalled();
  });

  it('reads book after book in one worker, each as a fresh worker reads it', async () => {
    const request = { print: { anchors: guideAnchors(await publicDomainGuide()) } };
    const own = () => {
      const create = vi.fn(() => startTextWorker(__dirname, 'story-print.worker'));
      return { create, workers: new TextWorkerPool<StoryPrintWorkerData, StoryPrintAnswer>(create) };
    };
    const fresh = await readStoryPrint(file('epub'), request, own());
    const { create, workers } = own();
    await readStoryPrint(file('mobi'), {}, { workers });
    await expect(readStoryPrint(file('epub'), request, { workers })).resolves.toEqual(fresh);
    expect(create).toHaveBeenCalledOnce();
    // A book it cannot read fails in a fresh worker too, and the next one is read as ever.
    await expect(readStoryPrint(__filename, {}, { workers })).rejects.toBeInstanceOf(BookTextError);
    expect(create).toHaveBeenCalledTimes(2);
    await expect(readStoryPrint(file('epub'), request, { workers })).resolves.toEqual(fresh);
  }, 60_000);

  it('leaves the reason a book cannot be read as it is', async () => {
    await expect(readStoryPrint(file('epub'), {}, { limits: { maxTextBytes: 10 } })).rejects.toMatchObject({ reason: 'too-large' });
  }, 30_000);
});
