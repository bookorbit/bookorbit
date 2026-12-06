/**
 * Highlights: one note per book + an index note.
 *
 * Data source: the annotation hub API (`/annotations`, paginated). Each
 * annotation already carries its book title + author, so we group by bookId
 * and render completely structured notes - no reliance on the raw Markdown
 * export.
 *
 * File layout (inside the vault output dir):
 *   Highlights.md                              <- index
 *   Highlights/<slug>-<bookId>.md              <- one per annotated book
 *
 * Notes written by this module carry `bookorbit-generated: true` in their
 * frontmatter. On every sync, generated notes whose book no longer has
 * highlights are pruned, so deleted highlights never leave ghost files.
 */

import { readdir, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { BookOrbitClient } from '../api.js';
import { frontmatter, mdTable, slugifyTitle, type FmValue } from '../markdown.js';
import { assertInsideRoot } from '../paths.js';
import type { AnnotationHubItem } from '../types.js';
import { writeFileAtomic } from '../writer.js';

export interface AnnotatedBook {
  bookId: number;
  title: string | null;
  author: string | null;
  highlights: AnnotationHubItem[];
}

export interface HighlightsData {
  latest: AnnotationHubItem | null;
  books: AnnotatedBook[]; // sorted by title, then bookId
  totalHighlights: number;
  totalWithNotes: number;
}

export async function fetchHighlightsData(client: BookOrbitClient): Promise<HighlightsData> {
  // Do not swallow a failed fetch here: an empty result drives the prune pass,
  // which would delete every generated note after a transient API error.
  const all = await client.listAllAnnotations();

  const byBook = new Map<number, AnnotationHubItem[]>();
  let withNotes = 0;
  for (const item of all) {
    const list = byBook.get(item.bookId) ?? [];
    list.push(item);
    byBook.set(item.bookId, list);
    if (item.note) withNotes += 1;
  }

  const books: AnnotatedBook[] = [...byBook.entries()]
    .map(([bookId, highlights]) => {
      const first = highlights[0];
      highlights.sort((a, b) => a.highlightedAt.localeCompare(b.highlightedAt));
      return {
        bookId,
        title: first.bookTitle,
        author: first.author,
        highlights,
      };
    })
    .sort((a, b) => (a.title ?? '').localeCompare(b.title ?? '') || a.bookId - b.bookId);

  const latest = all.reduce<AnnotationHubItem | null>((newest, item) => (!newest || item.highlightedAt > newest.highlightedAt ? item : newest), null);

  return { latest, books, totalHighlights: all.length, totalWithNotes: withNotes };
}

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

/** Maps BookOrbit/KOReader/Kobo color names + hex codes to emoji. */
const COLOR_EMOJI: Record<string, string> = {
  yellow: '🟨',
  green: '🟩',
  blue: '🟦',
  pink: '🟪',
  purple: '🟪',
  orange: '🟧',
  red: '🟥',
  olive: '🟢',
  cyan: '🟦',
  gray: '⬜',
  '#ff3300': '🟥',
  '#ff8800': '🟧',
  '#ffff33': '🟨',
  '#00aa66': '🟩',
  '#88ff77': '🟢',
  '#00ffee': '🟦',
  '#0066ff': '🟦',
  '#ee00ff': '🟪',
  '#808080': '⬜',
};

function colorEmoji(color: string | null | undefined): string {
  const key = (color ?? '').toLowerCase();
  return COLOR_EMOJI[key] ?? '▪';
}

function highlightBlockquote(item: AnnotationHubItem): string {
  const lines: string[] = [`> “${item.text.replace(/\n+/g, ' ').trim()}”`];
  const attributions: string[] = [];
  if (item.chapterTitle) attributions.push(`*${item.chapterTitle}*`);
  attributions.push(item.highlightedAt.slice(0, 10));
  attributions.push(`_${item.origin}_ ${colorEmoji(item.color)}`);
  lines.push('>', `> - ${attributions.join(' · ')}`);
  if (item.note) lines.push('>', `> 📝 ${item.note.replace(/\n+/g, ' ').trim()}`);
  return lines.join('\n');
}

function bookFileName(book: AnnotatedBook): string {
  return `${slugifyTitle(book.title ?? `Book ${book.bookId}`)}-${book.bookId}.md`;
}

/** The index note: points at every per-book note, Dataview-friendly. */
export function renderHighlightsIndex(data: HighlightsData, generatedAt: string): string {
  const { latest, books } = data;
  const parts: string[] = [];

  parts.push(
    frontmatter({
      tags: ['bookorbit', 'highlights'],
      generated: generatedAt,
      'bookorbit-note': 'highlights',
      'highlight-total': data.totalHighlights,
      'highlight-books': books.length,
    }),
    '# 🖍 Highlights',
    '',
    `> Synced ${generatedAt.replace('T', ' ').replace(/\.\d+Z$/, ' UTC')}.`,
    '',
  );

  if (latest) {
    parts.push('## ✨ Latest Highlight', '');
    parts.push(`> ${latest.text.replace(/\n+/g, ' ').trim()}`);
    if (latest.note) parts.push('', `> - *${latest.note.replace(/\n+/g, ' ').trim()}*`);
    if (latest.bookId) {
      const book = books.find((candidate) => candidate.bookId === latest.bookId);
      const title = latest.bookTitle ?? '(untitled)';
      const link = book ? `[[${bookFileName(book).replace(/\.md$/, '')}|${title}]]` : title;
      parts.push('', `- ${link}${latest.chapterTitle ? ` · ${latest.chapterTitle}` : ''}`);
    }
    parts.push('');
  }

  parts.push('## Books', '');
  if (books.length) {
    const rows = books.map((b) => {
      const file = bookFileName(b).replace(/\.md$/, '');
      const link = `[[${file}|${b.title ?? '(untitled)'}]]`;
      const notes = b.highlights.filter((h) => h.note).length;
      const first = b.highlights[0]?.highlightedAt.slice(0, 10) ?? '-';
      const last = b.highlights[b.highlights.length - 1]?.highlightedAt.slice(0, 10) ?? '-';
      return [link, b.author ?? '-', b.highlights.length, notes, first, last];
    });
    parts.push(mdTable(['Book', 'Author', 'Highlights', 'Notes', 'First', 'Last'], rows), '');
  } else {
    parts.push('_No highlights yet - highlight something in BookOrbit and re-sync._', '');
  }

  return parts.join('\n');
}

/** One note per book. Frontmatter is Dataview-queryable; `aliases` lets Obsidian
 * resolve [[Plain Book Title]] links despite the id-suffixed filename. */
export function renderBookHighlightNote(book: AnnotatedBook, generatedAt: string): string {
  const title = book.title ?? '(untitled)';
  const notes = book.highlights.filter((h) => h.note).length;
  const first = book.highlights[0]?.highlightedAt.slice(0, 10);
  const last = book.highlights[book.highlights.length - 1]?.highlightedAt.slice(0, 10);

  const fm: Record<string, FmValue> = {
    tags: ['bookorbit', 'highlight'],
    'bookorbit-generated': true,
    generated: generatedAt,
    'book-id': book.bookId,
    'book-author': book.author ?? '',
    'highlight-count': book.highlights.length,
    'note-count': notes,
    'first-highlight': first ?? '',
    'last-highlight': last ?? '',
  };
  // The plain-language alias: filename is "<slug>-<bookId>.md", alias is the real title.
  if (book.title) fm.aliases = [book.title];

  const parts: string[] = [
    frontmatter(fm),
    `# ✍️ ${title}`,
    '',
    `*${book.highlights.length} highlights${notes ? ` · ${notes} notes` : ''}${book.author ? ` · ${book.author}` : ''}*`,
    '',
  ];

  const body = book.highlights.map(highlightBlockquote).join('\n\n');
  parts.push(body, '', '---', '', '[[Highlights|← All highlights]]');
  return parts.join('\n');
}

/* ------------------------------------------------------------------ */
/* Orchestration                                                       */
/* ------------------------------------------------------------------ */

const GENERATED_MARKER = 'bookorbit-generated';

/**
 * Write the index + per-book notes into `outDir` and prune stale generated
 * notes. Returns the path of the index note.
 */
export async function writeHighlights(
  data: HighlightsData,
  outDir: string,
  generatedAt: string,
  vaultRoot = outDir,
  client?: BookOrbitClient,
): Promise<string> {
  const highlightsDir = join(outDir, 'Highlights');
  const indexPath = join(outDir, 'Highlights.md');
  await assertInsideRoot(vaultRoot, outDir);
  await assertInsideRoot(vaultRoot, highlightsDir);

  // Publish the index only after every book note is safely written, so a failed
  // write cannot replace the previous index with links to missing notes.
  const indexContent = renderHighlightsIndex(data, generatedAt);
  const freshFiles = new Set(data.books.map((book) => bookFileName(book)));
  for (const book of data.books) {
    await writeFileAtomic(join(highlightsDir, bookFileName(book)), renderBookHighlightNote(book, generatedAt), vaultRoot);
  }
  await writeFileAtomic(indexPath, indexContent, vaultRoot);

  // Prune stale generated notes (deleted highlights or a changed title).
  const freshBookIds = new Set(data.books.map((book) => book.bookId));
  await pruneStaleNotes(highlightsDir, freshFiles, freshBookIds, vaultRoot, client);

  return indexPath;
}

async function pruneStaleNotes(
  dir: string,
  freshFiles: Set<string>,
  freshBookIds: Set<number>,
  vaultRoot: string,
  client?: BookOrbitClient,
): Promise<void> {
  await assertInsideRoot(vaultRoot, dir);
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return; // nothing to prune
  }
  const candidates = entries.filter((name) => name.endsWith('.md') && !freshFiles.has(name));
  const CONCURRENCY = 16;
  for (let index = 0; index < candidates.length; index += CONCURRENCY) {
    await Promise.all(
      candidates.slice(index, index + CONCURRENCY).map(async (name) => {
        const path = join(dir, name);
        try {
          const head = await readFile(path, 'utf8');
          const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(head)?.[1];
          if (!frontmatter) return;
          if (!new RegExp(`^${GENERATED_MARKER}:\\s*true\\s*$`, 'm').test(frontmatter)) return;
          const idMatch = /^book-id:\s*(\d+)\s*$/m.exec(frontmatter);
          if (!idMatch) return;
          const bookId = Number(idMatch[1]);
          if (!client) {
            await unlink(path);
            return;
          }

          // A current filename for an exported book is handled by freshFiles.
          // This is either a renamed book or one missing from the export.
          if (freshBookIds.has(bookId)) {
            await unlink(path);
            return;
          }

          const effectiveId = await client.resolveBookId(bookId);
          if (effectiveId === null) return; // deleted or no longer visible: keep
          if (effectiveId !== bookId) {
            // Merged away: the old note goes once the target is exported or has
            // no annotations left. A failed target lookup keeps the note.
            if (freshBookIds.has(effectiveId) || (await client.getBookAnnotationCount(effectiveId)) === 0) {
              await unlink(path);
            }
            return;
          }

          const active = await client.getBookAnnotationCount(bookId);
          if (active === 0) await unlink(path);
        } catch {
          // Unreadable/unremovable - leave it alone rather than failing the sync.
        }
      }),
    );
  }
}
