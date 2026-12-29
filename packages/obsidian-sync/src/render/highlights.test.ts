import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AnnotationHubItem } from '../types.js';
import { fetchHighlightsData, writeHighlights, type HighlightsData } from './highlights.js';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bo-highlights-test-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function dataForBook(bookId: number, title: string): HighlightsData {
  const highlight: AnnotationHubItem = {
    id: bookId * 10,
    bookId,
    cfi: null,
    jumpFileId: null,
    pageno: null,
    positionStatus: null,
    chapterIndex: null,
    text: 'A line worth keeping.',
    note: null,
    color: 'yellow',
    style: 'highlight',
    chapterTitle: null,
    origin: 'web',
    highlightedAt: '2026-01-01T00:00:00.000Z',
    createdAt: '2026-01-01T00:00:00.000Z',
    bookTitle: title,
    author: null,
    deletedAt: null,
    jumpFileFormat: null,
  };
  return {
    latest: highlight,
    books: [{ bookId, title, author: null, highlights: [highlight] }],
    totalHighlights: 1,
    totalWithNotes: 0,
  };
}

describe('fetchHighlightsData', () => {
  it('propagates an API failure instead of returning an empty set', async () => {
    const client = { listAllAnnotations: () => Promise.reject(new Error('api down')) };
    await expect(fetchHighlightsData(client as never)).rejects.toThrow('api down');
  });
});

describe('writeHighlights pruning', () => {
  it('removes the old generated note when a book title changes', async () => {
    const oldPath = join(dir, 'Highlights', 'Old Title-1.md');
    await mkdir(join(dir, 'Highlights'), { recursive: true });
    await writeFile(oldPath, '---\nbookorbit-generated: true\nbook-id: 1\n---\n\nold\n');

    await writeHighlights(dataForBook(1, 'New Title'), dir, '2026-10-05T00:00:00.000Z');

    await expect(readFile(oldPath, 'utf8')).rejects.toThrow();
    await expect(readFile(join(dir, 'Highlights', 'New Title-1.md'), 'utf8')).resolves.toContain('# ✍️ New Title');
  });

  it('leaves notes it did not generate alone', async () => {
    const manual = join(dir, 'Highlights', 'Manual.md');
    await mkdir(join(dir, 'Highlights'), { recursive: true });
    await writeFile(manual, '# My own note\n');

    await writeHighlights(dataForBook(1, 'New Title'), dir, '2026-10-05T00:00:00.000Z');

    await expect(readFile(manual, 'utf8')).resolves.toContain('My own note');
  });

  it('keeps a stale note when the book still has annotations', async () => {
    const stale = join(dir, 'Highlights', 'Stale-999.md');
    await mkdir(join(dir, 'Highlights'), { recursive: true });
    await writeFile(stale, '---\nbookorbit-generated: true\nbook-id: 999\n---\n\nold\n');

    const client = { resolveBookId: async (id: number) => id, getBookAnnotationCount: async () => 1 };
    await writeHighlights(dataForBook(1, 'New Title'), dir, '2026-10-05T00:00:00.000Z', dir, client as never);
    await expect(readFile(stale, 'utf8')).resolves.toContain('old');
  });

  it('removes a stale note after confirming the book has no annotations', async () => {
    const stale = join(dir, 'Highlights', 'Stale-999.md');
    await mkdir(join(dir, 'Highlights'), { recursive: true });
    await writeFile(stale, '---\nbookorbit-generated: true\nbook-id: 999\n---\n\nold\n');

    const client = { resolveBookId: async (id: number) => id, getBookAnnotationCount: async () => 0 };
    await writeHighlights(dataForBook(1, 'New Title'), dir, '2026-10-05T00:00:00.000Z', dir, client as never);
    await expect(readFile(stale, 'utf8')).rejects.toThrow();
  });

  it('removes the old note of a book merged into an exported target', async () => {
    const stale = join(dir, 'Highlights', 'Merged-999.md');
    await mkdir(join(dir, 'Highlights'), { recursive: true });
    await writeFile(stale, '---\nbookorbit-generated: true\nbook-id: 999\n---\n\nold\n');

    const client = { resolveBookId: async () => 1, getBookAnnotationCount: async () => 2 };
    await writeHighlights(dataForBook(1, 'New Title'), dir, '2026-10-05T00:00:00.000Z', dir, client as never);
    await expect(readFile(stale, 'utf8')).rejects.toThrow();
  });

  it('keeps a note when the book resolves to a plain 404', async () => {
    const stale = join(dir, 'Highlights', 'Unknown-999.md');
    await mkdir(join(dir, 'Highlights'), { recursive: true });
    await writeFile(stale, '---\nbookorbit-generated: true\nbook-id: 999\n---\n\nold\n');

    const client = { resolveBookId: async () => null, getBookAnnotationCount: async () => 0 };
    await writeHighlights(dataForBook(1, 'New Title'), dir, '2026-10-05T00:00:00.000Z', dir, client as never);
    await expect(readFile(stale, 'utf8')).resolves.toContain('old');
  });

  it('does not delete a note whose marker is false or mentioned only in prose', async () => {
    const disabled = join(dir, 'Highlights', 'Disabled.md');
    const prose = join(dir, 'Highlights', 'Prose.md');
    await mkdir(join(dir, 'Highlights'), { recursive: true });
    await writeFile(disabled, '---\nbookorbit-generated: false\nbook-id: 999\n---\n\nkeep\n');
    await writeFile(prose, '---\ntags: [bookorbit]\n---\n\nbookorbit-generated: true\nbook-id: 999\n');

    await writeHighlights(dataForBook(1, 'New Title'), dir, '2026-10-05T00:00:00.000Z');

    await expect(readFile(disabled, 'utf8')).resolves.toContain('keep');
    await expect(readFile(prose, 'utf8')).resolves.toContain('bookorbit-generated: true');
  });
});
