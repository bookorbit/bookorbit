/**
 * Generate sample Markdown output with synthetic data - no BookOrbit server
 * needed. Useful to preview the note formats before wiring real credentials.
 *
 *   pnpm --filter @bookorbit/obsidian-sync run sample
 *
 * Writes into ./sample-out/ (gitignored).
 */
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { writeHighlights, type HighlightsData } from './render/highlights.js';
import type { AnnotationHubItem } from './types.js';

const annotationsSample: AnnotationHubItem[] = [
  {
    id: 5001,
    bookId: 1,
    cfi: null,
    jumpFileId: null,
    pageno: null,
    positionStatus: null,
    chapterIndex: null,
    text: 'The only thing that makes life possible is permanent, intolerable uncertainty: not knowing what comes next.',
    note: null,
    color: 'yellow',
    style: 'highlight',
    chapterTitle: 'Chapter 3',
    origin: 'koreader',
    highlightedAt: '2026-09-12T19:02:00.000Z',
    createdAt: '2026-09-12T19:02:11.000Z',
    bookTitle: 'The Left Hand of Darkness',
    author: 'Ursula K. Le Guin',
    deletedAt: null,
    jumpFileFormat: null,
  },
  {
    id: 5002,
    bookId: 1,
    cfi: null,
    jumpFileId: null,
    pageno: null,
    positionStatus: null,
    chapterIndex: null,
    text: 'When action grows unprofitable, gather information; when information grows unprofitable, sleep.',
    note: 'A good rule for pacing long projects.',
    color: 'green',
    style: 'highlight',
    chapterTitle: 'Chapter 8',
    origin: 'koreader',
    highlightedAt: '2026-09-19T21:34:00.000Z',
    createdAt: '2026-09-19T21:34:05.000Z',
    bookTitle: 'The Left Hand of Darkness',
    author: 'Ursula K. Le Guin',
    deletedAt: null,
    jumpFileFormat: null,
  },
  {
    id: 5003,
    bookId: 2,
    cfi: null,
    jumpFileId: null,
    pageno: null,
    positionStatus: null,
    chapterIndex: null,
    text: "There's nothing in a caterpillar that tells you it's going to be a butterfly.",
    note: null,
    color: 'blue',
    style: 'highlight',
    chapterTitle: null,
    origin: 'web',
    highlightedAt: '2026-10-01T08:15:00.000Z',
    createdAt: '2026-10-01T08:15:33.000Z',
    bookTitle: 'Project Hail Mary',
    author: 'Andy Weir',
    deletedAt: null,
    jumpFileFormat: null,
  },
  {
    id: 5004,
    bookId: 2,
    cfi: null,
    jumpFileId: null,
    pageno: null,
    positionStatus: null,
    chapterIndex: null,
    text: 'I have a bad feeling about this.',
    note: 'Classic.',
    color: 'red',
    style: 'highlight',
    chapterTitle: 'Chapter 22',
    origin: 'web',
    highlightedAt: '2026-10-03T22:40:00.000Z',
    createdAt: '2026-10-03T22:40:12.000Z',
    bookTitle: 'Project Hail Mary',
    author: 'Andy Weir',
    deletedAt: null,
    jumpFileFormat: null,
  },
];

function buildHighlightsData(): HighlightsData {
  const byBook = new Map<number, AnnotationHubItem[]>();
  for (const item of annotationsSample) {
    const list = byBook.get(item.bookId) ?? [];
    list.push(item);
    byBook.set(item.bookId, list);
  }
  const books = [...byBook.entries()]
    .map(([bookId, highlights]) => {
      const first = highlights[0];
      return {
        bookId,
        title: first.bookTitle,
        author: first.author,
        highlights: [...highlights].sort((a, b) => a.highlightedAt.localeCompare(b.highlightedAt)),
      };
    })
    .sort((a, b) => (a.title ?? '').localeCompare(b.title ?? '') || a.bookId - b.bookId);
  const latest = annotationsSample.reduce((newest, item) => (item.highlightedAt > newest.highlightedAt ? item : newest));
  return {
    latest,
    books,
    totalHighlights: annotationsSample.length,
    totalWithNotes: annotationsSample.filter((a) => a.note).length,
  };
}

const generatedAt = '2026-10-05T06:00:00.000Z';
const outDir = join(process.cwd(), 'sample-out');
const highlightsData = buildHighlightsData();

console.log(`Writing sample notes into ${outDir}\n`);
await mkdir(outDir, { recursive: true });
const indexPath = await writeHighlights(highlightsData, outDir, generatedAt, outDir);
console.log(`  ✓ ${indexPath}`);
console.log(`  ✓ ${highlightsData.books.length} book note(s) in ${join(outDir, 'Highlights')}`);
console.log('\nDone. Open these in Obsidian (or any Markdown viewer) to preview the format.');
