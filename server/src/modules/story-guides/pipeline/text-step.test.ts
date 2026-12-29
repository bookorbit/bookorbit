import type { BookText, BookTextSection } from '../text/book-text.types';
import { sectionHash } from '../text/section-text';
import { storySections } from '../text/story-sections';
import { labRun, publicDomainText } from '../testing/story-guide-fixtures';
import { chapterPassages, storyLines, textAiStep, textStep, type StoryChapter } from './text-step';

describe('text step', () => {
  it('gives the public-domain book the lab pipeline chapters and passages', async () => {
    const { book, text } = await publicDomainText();
    const lab = labRun();
    expect(text.chapters).toHaveLength(14);
    expect(text.passages).toHaveLength(lab.units.length);
    expect(text.passages.map((passage) => [passage.chapter, passage.part])).toEqual(lab.units.map((unit) => [unit.chapter, unit.part]));

    for (const passage of text.passages) {
      expect(passage.text.length).toBeLessThanOrEqual(12000);
      expect(passage.text).not.toMatch(/ {2}|\n\n/);
      const raw = book.sections[passage.s].text.slice(passage.start, passage.end).replace(/\s+/g, ' ');
      expect(raw).toContain(passage.text.split('\n')[0]);
    }
    expect(text.passages[0].id).toBe('c1p1');
    expect(text.chapters.every((chapter) => chapter.parts.length === 1)).toBe(true);
  });

  it('puts each block on its own line, so a heading does not run into its paragraph', () => {
    const raw = 'CHAPTER I.\n  It was a dark night.  Rain fell.';
    expect(storyLines(raw, [0, 10], 0, raw.length)).toEqual([
      { at: 0, text: 'CHAPTER I.' },
      { at: 10, text: 'It was a dark night. Rain fell.' },
    ]);
  });

  it('cuts a long chapter into even passages at line breaks', () => {
    const lines = Array.from({ length: 40 }, (_, i) => ({ at: i * 1000, text: 'x'.repeat(999) }));
    const chapter: StoryChapter = { number: 3, s: 7, title: null, start: 0, end: 40000, lines, parts: [] };
    const passages = chapterPassages(chapter);
    expect(passages).toHaveLength(5);
    expect(passages.map((passage) => passage.id)).toEqual(['c3p1', 'c3p2', 'c3p3', 'c3p4', 'c3p5']);
    expect(passages[1].start).toBe(passages[0].end);
    expect(passages[4].end).toBe(40000);
  });
});

function section(index: number, titles: string[], lines: string[]): BookTextSection {
  const blocks = lines.reduce<number[]>((offsets, line, at) => [...offsets, at === 0 ? 0 : offsets[at - 1] + lines[at - 1].length], []);
  const text = lines.join('');
  return { index, linear: true, titles, text, blocks, hash: sectionHash(text), error: null };
}

const story = (seed: string) => Array.from({ length: 12 }, () => `${seed} `.repeat(14));
const indexLines = Array.from({ length: 60 }, (_, at) => `Bennet, Jane; Bennet, Lydia ${12 + at}, ${40 + at}`);

function book(...sections: BookTextSection[]): BookText {
  return { kind: 'epub', languages: ['en'], sections };
}

describe('back matter at the end of the story', () => {
  const chapters = (result: BookText) => {
    const sections = storySections(result);
    return { sections, text: textStep(result, sections, 'key') };
  };

  it('leaves out Notes, Sources and an Index when the contents end with a photo section', () => {
    const result = book(
      section(0, ['Chapter 1'], story('Mr. Bennet read in the library.')),
      section(1, ['Chapter 2'], story('Jane walked to Netherfield.')),
      section(2, ['Notes'], ['Notes', ...story('1. See the letters.')]),
      section(3, ['Sources'], ['Sources', ...story('Le Faye, Deirdre. A Family Record.')]),
      section(4, ['Index'], ['Index', ...indexLines]),
      section(5, ['Photos'], ['Photos', 'A portrait.']),
    );
    const { sections, text } = chapters(result);
    expect(sections.map((item) => item.title)).toEqual(['Chapter 1', 'Chapter 2', 'Notes', 'Sources', 'Index']);
    expect(text.chapters.map((chapter) => chapter.title)).toEqual(['Chapter 1', 'Chapter 2']);
    expect(text.passages.every((passage) => passage.chapter <= 2)).toBe(true);
  });

  it('reads a section as back matter by its opening line when the contents do not name it', () => {
    const result = book(
      section(0, ['Chapter 1'], story('Mr. Bennet read in the library.')),
      section(1, ['Chapter 2'], story('Jane walked to Netherfield.')),
      section(2, [], ['Notes to Chapter 1', ...story('1. See the letters.')]),
      section(3, [], ['Bibliography', ...story('Le Faye, Deirdre. A Family Record.')]),
    );
    expect(chapters(result).text.chapters.map((chapter) => chapter.s)).toEqual([0, 1]);
  });

  it('reads a section as an index by its lines ending in page numbers', () => {
    const result = book(
      section(0, ['Chapter 1'], story('Mr. Bennet read in the library.')),
      section(1, ['Chapter 2'], story('Jane walked to Netherfield.')),
      section(2, [], indexLines.concat(story('Padding line for length.'))),
    );
    expect(chapters(result).text.chapters.map((chapter) => chapter.s)).toEqual([0, 1]);
  });

  it('keeps a notes section that is followed by story, and chapters that only mention notes', () => {
    const result = book(
      section(0, ['Chapter 1'], story('Mr. Bennet read in the library.')),
      section(1, ['Notes'], ['Notes', ...story('Jane kept notes in a book.')]),
      section(2, ['Chapter 2'], ['Chapter 2', ...story('Notes were passed in class.')]),
    );
    expect(chapters(result).text.chapters.map((chapter) => chapter.s)).toEqual([0, 1, 2]);
  });

  it('keeps at least one chapter and the numbering of the rest', () => {
    const only = book(section(0, ['Notes'], ['Notes', ...story('Jane kept notes in a book.')]));
    expect(chapters(only).text.chapters.map((chapter) => chapter.number)).toEqual([1]);
    const result = book(
      section(0, ['Chapter 1'], story('Mr. Bennet read in the library.')),
      section(1, ['Chapter 2'], story('Jane walked to Netherfield.')),
      section(2, [], ['Index', ...indexLines]),
    );
    expect(chapters(result).text.chapters.map((chapter) => [chapter.number, chapter.s])).toEqual([
      [1, 0],
      [2, 1],
    ]);
  });
});

describe('text AiStep', () => {
  const ctx = (key: string) => ({ subject: { key, file: { id: 1 } } }) as unknown as Parameters<ReturnType<typeof textAiStep>['run']>[0];

  it('builds the chapters and passages when the text still has its key', async () => {
    const { book } = await publicDomainText();
    const { storySections, storyTextKey } = await import('../text/story-sections');
    const sections = storySections(book);
    const key = storyTextKey(book, sections, 1);
    const step = textAiStep({ read: () => Promise.resolve({ book, sections, key }) });
    const result = (await step.run(ctx(key), { id: 'book' })) as { passages: unknown[] };
    expect(result.passages).toHaveLength(35);
    expect(step.units(ctx(key) as never)).toEqual([{ id: 'book' }]);
  });

  it('fails the job when the file changed or cannot be read', async () => {
    const { book } = await publicDomainText();
    const changed = textAiStep({ read: () => Promise.resolve({ book, sections: [], key: 'other' }) });
    await expect(changed.run(ctx('key'), { id: 'book' })).rejects.toMatchObject({ reason: 'source-changed' });
    const broken = textAiStep({ read: () => Promise.reject(new Error('gone')) });
    await expect(broken.run(ctx('key'), { id: 'book' })).rejects.toMatchObject({ reason: 'unreadable' });
  });
});
