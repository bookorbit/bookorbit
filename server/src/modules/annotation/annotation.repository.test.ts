import { Test } from '@nestjs/testing';
import { sql, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import { DB } from '../../db';
import { AnnotationRepository, cfiStepsSortKey } from './annotation.repository';

function makeRow(overrides?: Record<string, unknown>) {
  return {
    id: 1,
    userId: 10,
    bookId: 5,
    cfi: 'epubcfi(/6/4!/4/2/1:0)',
    cfiStatus: 'exact',
    text: 'selected text',
    color: 'yellow',
    style: 'highlight',
    note: null,
    chapterTitle: null,
    origin: 'web',
    version: 1,
    deletedAt: null,
    deviceCreatedAt: null,
    deviceUpdatedAt: null,
    sourceCreatedAt: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

function compileSql(fragments: unknown[]): string {
  const dialect = new PgDialect();
  return fragments.map((fragment) => dialect.sqlToQuery(fragment as SQL).sql).join(' ');
}

type ChainQuery = Record<string, ReturnType<typeof vi.fn>> & {
  then: (resolve: (value: unknown) => unknown, reject?: (error: unknown) => unknown) => Promise<unknown>;
};

function mockQuery(result: unknown): ChainQuery {
  const query = {} as ChainQuery;
  const methods = [
    'from',
    'leftJoin',
    'innerJoin',
    'where',
    'orderBy',
    'limit',
    'offset',
    'groupBy',
    'values',
    'set',
    'returning',
    'onConflictDoUpdate',
  ];
  for (const method of methods) {
    query[method] = vi.fn().mockReturnValue(query);
  }
  query.then = (resolve, reject) => Promise.resolve(result).then(resolve, reject);
  return query;
}

function makeDb(...results: unknown[]) {
  const queue = [...results];
  const queries: ChainQuery[] = [];
  const next = () => {
    const query = mockQuery(queue.length > 0 ? queue.shift() : []);
    queries.push(query);
    return query;
  };
  const db = {
    select: vi.fn().mockImplementation(next),
    selectDistinct: vi.fn().mockImplementation(next),
    insert: vi.fn().mockImplementation(next),
    update: vi.fn().mockImplementation(next),
    delete: vi.fn().mockImplementation(next),
    transaction: vi.fn().mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn(db)),
    _queries: queries,
  };
  return db;
}

async function makeRepository(db: ReturnType<typeof makeDb>): Promise<AnnotationRepository> {
  const module = await Test.createTestingModule({
    providers: [AnnotationRepository, { provide: DB, useValue: db }],
  }).compile();
  return module.get(AnnotationRepository);
}

describe('AnnotationRepository', () => {
  describe('findByBookId', () => {
    it('queries with filters and returns the joined rows', async () => {
      const rows = [makeRow(), makeRow({ id: 2 })];
      const db = makeDb(rows);
      const repo = await makeRepository(db);

      const result = await repo.findByBookId(5, 10);

      expect(db.select).toHaveBeenCalled();
      expect(db._queries[0].leftJoin).toHaveBeenCalled();
      expect(db._queries[0].orderBy).toHaveBeenCalled();
      expect(compileSql(db._queries[0].orderBy.mock.calls[0])).toContain('coalesce("annotations"."source_created_at", "annotations"."created_at")');
      expect(result).toEqual(rows);
    });

    it('returns empty array when no annotations match', async () => {
      const db = makeDb([]);
      const repo = await makeRepository(db);

      const result = await repo.findByBookId(5, 10);

      expect(result).toEqual([]);
    });
  });

  describe('create', () => {
    it('inserts the annotation and its cfi position in a transaction', async () => {
      const row = makeRow();
      const db = makeDb([row], []);
      const repo = await makeRepository(db);

      const result = await repo.create({
        userId: 10,
        bookId: 5,
        cfi: 'epubcfi(/6/4!/4/2/1:0)',
        text: 'selected text',
        color: 'yellow',
        style: 'highlight',
        note: null,
        chapterTitle: null,
      });

      expect(db.transaction).toHaveBeenCalled();
      expect(db.insert).toHaveBeenCalledTimes(2);
      const positionValues = db._queries[1].values.mock.calls[0][0] as Record<string, unknown>;
      expect(positionValues).toMatchObject({
        annotationId: 1,
        format: 'cfi',
        pos0: 'epubcfi(/6/4!/4/2/1:0)',
        status: 'exact',
      });
      expect(result).toMatchObject({
        ...row,
        cfi: 'epubcfi(/6/4!/4/2/1:0)',
        cfiStatus: 'exact',
      });
    });

    it('does not leak the cfi into the annotations insert payload', async () => {
      const db = makeDb([makeRow()], []);
      const repo = await makeRepository(db);

      await repo.create({
        userId: 10,
        bookId: 5,
        cfi: 'epubcfi(/6/4)',
        text: 'text',
        color: 'yellow',
        style: 'highlight',
        note: 'my note',
        chapterTitle: null,
      });

      const annotationValues = db._queries[0].values.mock.calls[0][0] as Record<string, unknown>;
      expect(annotationValues).not.toHaveProperty('cfi');
      expect(annotationValues).toMatchObject({ note: 'my note' });
    });
  });

  describe('createPdf', () => {
    it('inserts the annotation and a pdf position with pageno extras in a transaction', async () => {
      const row = makeRow({ cfi: null, cfiStatus: null });
      const db = makeDb([row], []);
      const repo = await makeRepository(db);
      const pos0 = JSON.stringify({
        page: 3,
        rect: { x: 1, y: 2, width: 3, height: 4 },
        rects: [{ x: 1, y: 2, width: 3, height: 4 }],
      });

      const result = await repo.createPdf(
        {
          userId: 10,
          bookId: 5,
          bookFileId: 42,
          text: 'selected text',
          color: 'yellow',
          style: 'highlight',
          note: null,
          chapterTitle: null,
        },
        { page: 3, pos0 },
      );

      expect(db.transaction).toHaveBeenCalled();
      expect(db.insert).toHaveBeenCalledTimes(2);
      const annotationValues = db._queries[0].values.mock.calls[0][0] as Record<string, unknown>;
      expect(annotationValues).not.toHaveProperty('bookFileId');
      const positionValues = db._queries[1].values.mock.calls[0][0] as Record<string, unknown>;
      expect(positionValues).toMatchObject({
        annotationId: 1,
        format: 'pdf',
        pos0,
        status: 'exact',
        bookFileId: 42,
        extras: { pageno: 4 },
      });
      expect(result).toMatchObject({
        cfi: null,
        pageno: 4,
        jumpFileId: 42,
        pdfPos0: pos0,
        pdfStatus: 'exact',
      });
    });
  });

  describe('update', () => {
    it('bumps the version and re-reads the row with its position', async () => {
      const updated = makeRow({ note: 'updated', version: 2 });
      const db = makeDb([{ id: 1 }], [updated]);
      const repo = await makeRepository(db);

      const result = await repo.update(5, 1, 10, { note: 'updated' });

      const setCall = db._queries[0].set.mock.calls[0][0] as Record<string, unknown>;
      expect(setCall).toHaveProperty('version');
      expect(setCall).toHaveProperty('updatedAt');
      expect(result).toEqual(updated);
    });

    it('returns null when annotation does not exist or belongs to different user/book', async () => {
      const db = makeDb([]);
      const repo = await makeRepository(db);

      const result = await repo.update(5, 99, 10, { note: 'x' });

      expect(result).toBeNull();
    });

    it('writes a null note through, which is how a note is cleared', async () => {
      const db = makeDb([{ id: 1 }], [makeRow()]);
      const repo = await makeRepository(db);

      await repo.update(5, 1, 10, { note: null });

      const setCall = db._queries[0].set.mock.calls[0][0] as Record<string, unknown>;
      expect(setCall).toHaveProperty('note', null);
      expect(setCall).toHaveProperty('version');
      expect(setCall).not.toHaveProperty('starredAt');
    });

    it('stars without bumping the version devices sync from, keeping an existing star time', async () => {
      const db = makeDb([{ id: 1 }], [makeRow()]);
      const repo = await makeRepository(db);

      await repo.update(5, 1, 10, {}, { starred: true });

      const setCall = db._queries[0].set.mock.calls[0][0] as Record<string, unknown>;
      expect(setCall).not.toHaveProperty('version');
      expect(setCall).toHaveProperty('updatedAt');
      expect(compileSql([setCall.starredAt])).toBe('coalesce("annotations"."starred_at", now())');
    });

    it('unstars by clearing the star time, still without a version bump', async () => {
      const db = makeDb([{ id: 1 }], [makeRow()]);
      const repo = await makeRepository(db);

      await repo.update(5, 1, 10, {}, { starred: false });

      const setCall = db._queries[0].set.mock.calls[0][0] as Record<string, unknown>;
      expect(setCall).toHaveProperty('starredAt', null);
      expect(setCall).not.toHaveProperty('version');
    });

    it('bumps the version when a star arrives together with a content change', async () => {
      const db = makeDb([{ id: 1 }], [makeRow()]);
      const repo = await makeRepository(db);

      await repo.update(5, 1, 10, { color: '#4ADE80' }, { starred: true });

      const setCall = db._queries[0].set.mock.calls[0][0] as Record<string, unknown>;
      expect(setCall).toHaveProperty('color', '#4ADE80');
      expect(setCall).toHaveProperty('version');
      expect(setCall).toHaveProperty('starredAt');
    });
  });

  describe('softDelete', () => {
    it('marks the row deleted instead of removing it', async () => {
      const db = makeDb([{ id: 1 }]);
      const repo = await makeRepository(db);

      const result = await repo.softDelete(5, 1, 10);

      expect(db.update).toHaveBeenCalled();
      expect(db.delete).not.toHaveBeenCalled();
      const setCall = db._queries[0].set.mock.calls[0][0] as Record<string, unknown>;
      expect(setCall).toHaveProperty('deletedAt');
      expect(setCall).toHaveProperty('version');
      expect(result).toBe(true);
    });

    it('returns false when nothing matched', async () => {
      const db = makeDb([]);
      const repo = await makeRepository(db);

      const result = await repo.softDelete(5, 99, 10);

      expect(result).toBe(false);
    });
  });

  describe('restore', () => {
    it('clears deletedAt and bumps the version', async () => {
      const restored = makeRow({ version: 3 });
      const db = makeDb([restored]);
      const repo = await makeRepository(db);

      const result = await repo.restore(1, 10);

      const setCall = db._queries[0].set.mock.calls[0][0] as Record<string, unknown>;
      expect(setCall).toMatchObject({ deletedAt: null });
      expect(setCall).toHaveProperty('version');
      expect(db.transaction).toHaveBeenCalledOnce();
      expect(db.delete).toHaveBeenCalledOnce();
      expect(compileSql([db._queries[1].where.mock.calls[0][0]])).toContain('"source" =');
      expect(result).toEqual(restored);
    });

    it('returns null when the annotation is not trashed', async () => {
      const db = makeDb([]);
      const repo = await makeRepository(db);

      const result = await repo.restore(1, 10);

      expect(result).toBeNull();
      expect(db.delete).not.toHaveBeenCalled();
    });
  });

  // purge calls db.delete first, then builds the notExists subquery via db.select
  // inside .where(), so the second queued result belongs to that subquery builder.
  describe('purge', () => {
    it('hard-deletes when every device acked the deletion', async () => {
      const db = makeDb([{ id: 1 }], []);
      const repo = await makeRepository(db);

      const result = await repo.purge(1, 10);

      expect(db.delete).toHaveBeenCalled();
      expect(result).toBe('purged');
    });

    it('reports pending_device_sync when unacked device state blocks the purge', async () => {
      const db = makeDb([], [], [{ id: 1 }]);
      const repo = await makeRepository(db);

      const result = await repo.purge(1, 10);

      expect(result).toBe('pending_device_sync');
    });

    it('reports not_found when no trashed row exists', async () => {
      const db = makeDb([], [], []);
      const repo = await makeRepository(db);

      const result = await repo.purge(1, 10);

      expect(result).toBe('not_found');
    });
  });

  describe('findPaginated', () => {
    it('returns items and total count', async () => {
      const db = makeDb([makeRow()], [{ count: 1 }]);
      const repo = await makeRepository(db);

      const result = await repo.findPaginated(5, 10, {}, { by: 'position', dir: 'asc' }, 1, 25);

      expect(result.items).toHaveLength(1);
      expect(result.total).toBe(1);
    });

    it('returns empty result when no annotations match', async () => {
      const db = makeDb([], [{ count: 0 }]);
      const repo = await makeRepository(db);

      const result = await repo.findPaginated(5, 10, {}, { by: 'position', dir: 'asc' }, 1, 25);

      expect(result.items).toEqual([]);
      expect(result.total).toBe(0);
    });

    it('applies offset based on page and pageSize', async () => {
      const db = makeDb([], [{ count: 0 }]);
      const repo = await makeRepository(db);

      await repo.findPaginated(5, 10, {}, { by: 'position', dir: 'asc' }, 3, 10);

      expect(db._queries[0].offset).toHaveBeenCalledWith(20);
    });

    it('orders PDF positions by page and vertical geometry before the stable id', async () => {
      const db = makeDb([], [{ count: 0 }]);
      const repo = await makeRepository(db);

      await repo.findPaginated(5, 10, { bookFileId: 42 }, { by: 'position', dir: 'asc' }, 1, 25);

      expect(db._queries[0].orderBy.mock.calls[0]).toHaveLength(4);
    });

    it('orders CFI positions by their numeric steps rather than as strings', async () => {
      const db = makeDb([], [{ count: 0 }]);
      const repo = await makeRepository(db);

      await repo.findPaginated(5, 10, {}, { by: 'position', dir: 'desc' }, 1, 25);

      const terms = db._queries[0].orderBy.mock.calls[0].map((fragment: unknown) => compileSql([fragment]));
      expect(terms[2]).toContain('regexp_matches("annotation_positions"."pos0", \'[/:]([0-9]+)\', \'g\') with ordinality');
      expect(terms[2]).toMatch(/desc nulls last$/);
      expect(terms.some((term: string) => /^"annotation_positions"."pos0" (asc|desc)/.test(term))).toBe(false);
      expect(terms[3]).toBe('"annotations"."id" desc');
    });
  });

  describe('getStats', () => {
    it('returns aggregated stats', async () => {
      const db = makeDb(
        [
          {
            totalHighlights: 5,
            chaptersWithHighlights: 2,
            highlightsWithNotes: 3,
          },
        ],
        [
          { color: 'yellow', count: 3 },
          { color: '#4ADE80', count: 2 },
        ],
        [
          { origin: 'web', count: 4 },
          { origin: 'koreader', count: 1 },
        ],
      );
      const repo = await makeRepository(db);

      const result = await repo.getStats(5, 10, {});

      expect(result.totalHighlights).toBe(5);
      expect(result.chaptersWithHighlights).toBe(2);
      expect(result.highlightsWithNotes).toBe(3);
      expect(result.colorBreakdown).toEqual([
        { color: 'yellow', count: 3 },
        { color: '#4ADE80', count: 2 },
      ]);
      expect(result.originBreakdown).toEqual([
        { origin: 'web', count: 4 },
        { origin: 'koreader', count: 1 },
      ]);
    });

    it('folds the chapter and activity groupings into per-chapter and per-day entries', async () => {
      const db = makeDb(
        [
          {
            totalHighlights: 3,
            chaptersWithHighlights: 2,
            highlightsWithNotes: 0,
          },
        ],
        [],
        [],
        [
          {
            title: 'Cetology',
            color: 'yellow',
            count: 1,
            chapterIndex: 28,
            cfiSpineStep: 58,
            firstCreatedAt: new Date('2026-04-09T00:00:00Z'),
          },
          {
            title: 'Loomings',
            color: 'yellow',
            count: 1,
            chapterIndex: 0,
            cfiSpineStep: 2,
            firstCreatedAt: new Date('2026-04-02T00:00:00Z'),
          },
          {
            title: 'Loomings',
            color: '#38BDF8',
            count: 1,
            chapterIndex: 0,
            cfiSpineStep: 2,
            firstCreatedAt: new Date('2026-04-03T00:00:00Z'),
          },
        ],
        [
          { day: '2026-04-02', origin: 'kobo', count: 2 },
          { day: '2026-04-09', origin: 'web', count: 1 },
        ],
      );
      const repo = await makeRepository(db);

      const result = await repo.getStats(5, 10, {});

      expect(result.chapterBreakdown.map((c) => c.title)).toEqual(['Loomings', 'Cetology']);
      expect(result.chapterBreakdown[0]).toMatchObject({
        count: 2,
        chapterIndex: 0,
        order: 0,
      });
      expect(result.activity.map((a) => a.day)).toEqual(['2026-04-09', '2026-04-02']);
    });

    it('returns zero stats when no annotations exist', async () => {
      const db = makeDb(
        [
          {
            totalHighlights: 0,
            chaptersWithHighlights: 0,
            highlightsWithNotes: 0,
          },
        ],
        [],
        [],
      );
      const repo = await makeRepository(db);

      const result = await repo.getStats(5, 10, {});

      expect(result.totalHighlights).toBe(0);
      expect(result.colorBreakdown).toEqual([]);
      expect(result.originBreakdown).toEqual([]);
    });
  });

  describe('getDistinctChapters', () => {
    it('returns distinct chapter titles', async () => {
      const db = makeDb([{ chapterTitle: 'Chapter 1' }, { chapterTitle: 'Chapter 2' }]);
      const repo = await makeRepository(db);

      const result = await repo.getDistinctChapters(5, 10);

      expect(result).toEqual(['Chapter 1', 'Chapter 2']);
    });

    it('filters out null chapter titles', async () => {
      const db = makeDb([{ chapterTitle: null }, { chapterTitle: 'Chapter 1' }]);
      const repo = await makeRepository(db);

      const result = await repo.getDistinctChapters(5, 10);

      expect(result).toEqual(['Chapter 1']);
    });
  });

  describe('findHubPaginated', () => {
    it('returns hub items and total while applying the notes-only and date filters', async () => {
      const db = makeDb(
        [
          makeRow({
            bookTitle: 'Book',
            author: 'Author',
            jumpFileId: 1,
            jumpFileFormat: 'mobi',
            pageno: null,
          }),
        ],
        [{ count: 1 }],
      );
      const repo = await makeRepository(db);

      const result = await repo.findHubPaginated(
        10,
        {
          status: 'active',
          hasNote: true,
          dateFrom: new Date('2026-01-01T00:00:00Z'),
          dateTo: new Date('2026-02-01T00:00:00Z'),
          colors: ['yellow'],
          styles: ['highlight'],
          origins: ['web'],
          chapter: 'Chapter 1',
          search: 'foo',
          bookId: 5,
        },
        { by: 'createdAt', dir: 'desc' },
        1,
        25,
      );

      expect(result.total).toBe(1);
      expect(result.items).toHaveLength(1);
      expect(result.items[0].jumpFileFormat).toBe('mobi');
      expect(db.select.mock.calls[0][0]).toHaveProperty('jumpFileFormat');
      expect(db.select.mock.calls[0][0]).toHaveProperty('xpointer');
      expect(db._queries[0].where).toHaveBeenCalled();
      expect(compileSql(db._queries[0].where.mock.calls[0])).toContain('coalesce("annotations"."source_created_at", "annotations"."created_at")');
      expect(compileSql(db._queries[0].orderBy.mock.calls[0])).toContain('coalesce("annotations"."source_created_at", "annotations"."created_at")');
    });

    it('orders by book title when sort.by is book', async () => {
      const db = makeDb([], [{ count: 0 }]);
      const repo = await makeRepository(db);

      await repo.findHubPaginated(10, { status: 'active' }, { by: 'book', dir: 'asc' }, 1, 25);

      expect(db._queries[0].orderBy).toHaveBeenCalled();
    });
  });

  describe('countHub', () => {
    it('counts matching annotations without joining the book tables', async () => {
      const db = makeDb([{ total: 18000 }]);
      const repo = await makeRepository(db);

      await expect(repo.countHub(10, { status: 'active' })).resolves.toBe(18000);
      expect(db._queries[0].leftJoin).not.toHaveBeenCalled();
    });

    it('returns zero when the count query yields no row', async () => {
      const db = makeDb([]);
      const repo = await makeRepository(db);

      await expect(repo.countHub(10, { status: 'trashed' })).resolves.toBe(0);
    });
  });

  describe('getHubStats', () => {
    it('returns the aggregate row including the notes-only filter', async () => {
      const db = makeDb([{ books: 2, withNotes: 1, web: 1, koreader: 1, kobo: 0 }]);
      const repo = await makeRepository(db);

      const row = await repo.getHubStats(10, {
        status: 'active',
        hasNote: true,
      });

      expect(row).toMatchObject({ books: 2, withNotes: 1 });
    });
  });

  describe('findHubAll', () => {
    it('returns every matching hub row for export', async () => {
      const db = makeDb([makeRow(), makeRow({ id: 2 })]);
      const repo = await makeRepository(db);

      const rows = await repo.findHubAll(10, {
        status: 'active',
        hasNote: true,
        dateTo: new Date('2026-02-01T00:00:00Z'),
      });

      expect(rows).toHaveLength(2);
      expect(db.select.mock.calls[0][0]).toHaveProperty('xpointer');
      expect(compileSql(db._queries[0].orderBy.mock.calls[0])).toContain('coalesce("annotations"."source_created_at", "annotations"."created_at")');
    });

    it('orders each book by reading position, not by chapter title', async () => {
      const db = makeDb([]);
      const repo = await makeRepository(db);

      await repo.findHubAll(10, { status: 'active' });

      const terms = db._queries[0].orderBy.mock.calls[0].map((fragment: unknown) => compileSql([fragment]));
      expect(terms[0]).toBe('"book_metadata"."sort_title_key" COLLATE "C" ASC NULLS LAST');
      expect(terms[1]).toBe('"annotations"."book_id" asc');
      expect(terms.join(' ')).toContain("ap_pdf.format = 'pdf'");
      expect(terms.join(' ')).toContain('regexp_matches("annotation_positions"."pos0"');
      expect(terms.join(' ')).not.toContain('"annotations"."chapter_title"');
      expect(terms.at(-1)).toBe('"annotations"."id" asc');
      expect(db._queries[0].limit).toHaveBeenCalledWith(5000);
    });
  });

  describe('findHubById', () => {
    it('returns the hub row when found', async () => {
      const db = makeDb([makeRow({ bookTitle: 'Book' })]);
      const repo = await makeRepository(db);

      const row = await repo.findHubById(10, 1);

      expect(row).toMatchObject({ id: 1 });
    });

    it('returns null when not found', async () => {
      const db = makeDb([]);
      const repo = await makeRepository(db);

      expect(await repo.findHubById(10, 99)).toBeNull();
    });
  });

  describe('findHubBookFacets', () => {
    it('returns book facets with counts for active annotations and applies the limit', async () => {
      const db = makeDb([{ bookId: 5, bookTitle: 'Book', author: 'Author', count: 3 }]);
      const repo = await makeRepository(db);

      const rows = await repo.findHubBookFacets(10, {
        status: 'active',
        limit: 20,
      });

      expect(rows).toEqual([{ bookId: 5, bookTitle: 'Book', author: 'Author', count: 3 }]);
      expect(db._queries[0].orderBy).toHaveBeenCalled();
      expect(db._queries[0].limit).toHaveBeenCalledWith(20);
    });

    it('queries the trashed set when status is trashed', async () => {
      const db = makeDb([]);
      const repo = await makeRepository(db);

      await repo.findHubBookFacets(10, { status: 'trashed', limit: 20 });

      expect(db._queries[0].where).toHaveBeenCalled();
    });

    it('adds a search filter and forwards a custom limit when a term is provided', async () => {
      const db = makeDb([]);
      const repo = await makeRepository(db);

      await repo.findHubBookFacets(10, {
        status: 'active',
        q: 'dune',
        limit: 10,
      });

      expect(db._queries[0].where).toHaveBeenCalled();
      expect(db._queries[0].limit).toHaveBeenCalledWith(10);
    });
  });

  describe('findHubBookFacet', () => {
    it('returns the single pinned facet row', async () => {
      const db = makeDb([{ bookId: 99, bookTitle: 'Pinned', author: null, count: 7 }]);
      const repo = await makeRepository(db);

      expect(await repo.findHubBookFacet(10, 'active', 99)).toEqual({
        bookId: 99,
        bookTitle: 'Pinned',
        author: null,
        count: 7,
      });
    });

    it('returns null when the book has no annotations for the status', async () => {
      const db = makeDb([]);
      const repo = await makeRepository(db);

      expect(await repo.findHubBookFacet(10, 'active', 99)).toBeNull();
    });
  });

  describe('bulkTrash', () => {
    it('returns 0 for an empty id list without querying', async () => {
      const db = makeDb();
      const repo = await makeRepository(db);

      expect(await repo.bulkTrash(10, [])).toBe(0);
      expect(db.update).not.toHaveBeenCalled();
    });

    it('soft-deletes the given ids and returns the affected count', async () => {
      const db = makeDb([{ id: 1 }, { id: 2 }]);
      const repo = await makeRepository(db);

      const affected = await repo.bulkTrash(10, [1, 2]);

      expect(affected).toBe(2);
      expect(db._queries[0].set.mock.calls[0][0]).toHaveProperty('deletedAt');
    });
  });

  describe('bulkRestore', () => {
    it('returns 0 for an empty id list without querying', async () => {
      const db = makeDb();
      const repo = await makeRepository(db);

      expect(await repo.bulkRestore(10, [])).toBe(0);
      expect(db.transaction).not.toHaveBeenCalled();
    });

    // D-13: KOReader keeps its delete-acked state otherwise, and its next exchange reads the
    // restored rows' absence as fresh deletes.
    it('restores the rows and drops their KOReader sync state in one transaction, like a single restore', async () => {
      const db = makeDb([{ id: 1 }, { id: 2 }]);
      const repo = await makeRepository(db);

      const affected = await repo.bulkRestore(10, [1, 2, 3]);

      expect(affected).toBe(2);
      expect(db.transaction).toHaveBeenCalledOnce();
      expect(db._queries[0].set.mock.calls[0][0]).toMatchObject({ deletedAt: null });
      expect(db._queries[0].set.mock.calls[0][0]).toHaveProperty('version');
      expect(db.delete).toHaveBeenCalledOnce();
      const stateFilter = compileSql([db._queries[1].where.mock.calls[0][0]]);
      expect(stateFilter).toContain('"source" =');
      expect(stateFilter).toContain('"annotation_id" in');
    });

    it('touches no sync state when nothing was in the trash', async () => {
      const db = makeDb([]);
      const repo = await makeRepository(db);

      expect(await repo.bulkRestore(10, [1])).toBe(0);
      expect(db.delete).not.toHaveBeenCalled();
    });
  });

  describe('bulkSetStarred', () => {
    it('returns 0 for an empty id list without querying', async () => {
      const db = makeDb();
      const repo = await makeRepository(db);

      expect(await repo.bulkSetStarred(10, [], true)).toBe(0);
      expect(db.update).not.toHaveBeenCalled();
    });

    it('stars only active, unstarred rows the user owns, without a version bump', async () => {
      const db = makeDb([{ id: 1 }, { id: 2 }]);
      const repo = await makeRepository(db);

      expect(await repo.bulkSetStarred(10, [1, 2, 3], true)).toBe(2);

      const setCall = db._queries[0].set.mock.calls[0][0] as Record<string, unknown>;
      expect(setCall).not.toHaveProperty('version');
      expect(compileSql([setCall.starredAt])).toBe('coalesce("annotations"."starred_at", now())');
      const where = compileSql(db._queries[0].where.mock.calls[0]);
      expect(where).toContain('"annotations"."user_id" = $');
      expect(where).toContain('"annotations"."deleted_at" is null');
      expect(where).toContain('"annotations"."starred_at" is null');
    });

    it('unstars only rows that are starred', async () => {
      const db = makeDb([{ id: 1 }]);
      const repo = await makeRepository(db);

      expect(await repo.bulkSetStarred(10, [1], false)).toBe(1);

      expect(db._queries[0].set.mock.calls[0][0]).toHaveProperty('starredAt', null);
      expect(compileSql(db._queries[0].where.mock.calls[0])).toContain('"annotations"."starred_at" is not null');
    });
  });

  describe('cfiStepsSortKey', () => {
    it('keeps the step pattern intact through the template literal', () => {
      const compiled = compileSql([cfiStepsSortKey(sql`p.pos0`)]);
      expect(compiled).toContain("regexp_matches(p.pos0, '[/:]([0-9]+)', 'g') with ordinality as step(m, n)");
      expect(compiled).toContain('order by step.n');
      expect(compiled).toContain("'{}'::numeric[]");
    });
  });

  describe('bulkRestyle', () => {
    it('returns 0 when there are no ids or no patch fields', async () => {
      const db = makeDb();
      const repo = await makeRepository(db);

      expect(await repo.bulkRestyle(10, [], { color: 'yellow' })).toBe(0);
      expect(await repo.bulkRestyle(10, [1], {})).toBe(0);
      expect(db.update).not.toHaveBeenCalled();
    });

    it('applies the restyle patch and returns the affected count', async () => {
      const db = makeDb([{ id: 1 }, { id: 2 }]);
      const repo = await makeRepository(db);

      const affected = await repo.bulkRestyle(10, [1, 2], {
        color: '#38BDF8',
        style: 'underline',
      });

      expect(affected).toBe(2);
      expect(db._queries[0].set.mock.calls[0][0]).toMatchObject({
        color: '#38BDF8',
        style: 'underline',
      });
    });
  });

  describe('findTrashed', () => {
    it('returns trashed rows filtered by book', async () => {
      const db = makeDb([makeRow({ deletedAt: new Date('2026-01-02T00:00:00Z') })]);
      const repo = await makeRepository(db);

      const rows = await repo.findTrashed(10, 5);

      expect(rows).toHaveLength(1);
    });
  });

  describe('findPaginated with filters', () => {
    it('applies color, search, chapter and date filters with position sort', async () => {
      const db = makeDb([makeRow()], [{ count: 1 }]);
      const repo = await makeRepository(db);

      const result = await repo.findPaginated(
        5,
        10,
        {
          colors: ['yellow'],
          search: 'foo',
          chapter: 'Chapter 1',
          dateFrom: new Date('2026-01-01T00:00:00Z'),
          dateTo: new Date('2026-02-01T00:00:00Z'),
        },
        { by: 'position', dir: 'desc' },
        1,
        25,
      );

      expect(result.total).toBe(1);
      expect(result.items).toHaveLength(1);
    });

    it('orders by createdAt when sort.by is createdAt', async () => {
      const db = makeDb([], [{ count: 0 }]);
      const repo = await makeRepository(db);

      await repo.findPaginated(5, 10, {}, { by: 'createdAt', dir: 'asc' }, 1, 25);

      expect(db._queries[0].orderBy).toHaveBeenCalled();
    });
  });
});
