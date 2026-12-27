import { BookRepository } from './book.repository';
import { sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { workCountSql } from '../../db/book-work-key';
import { audiobookProgress, bookLinks, bookMetadata, books, koreaderDeviceProgress, koreaderProgressResets, readingProgress } from '../../db/schema';

function makeSelectChain<T>(terminalMethod: string, terminalResult: T) {
  const chain: Record<string, vi.Mock> = {
    from: vi.fn(),
    leftJoin: vi.fn(),
    innerJoin: vi.fn(),
    where: vi.fn(),
    orderBy: vi.fn(),
    limit: vi.fn(),
    offset: vi.fn(),
    for: vi.fn(),
  };

  chain.from.mockReturnValue(chain);
  chain.leftJoin.mockReturnValue(chain);
  chain.innerJoin.mockReturnValue(chain);
  chain.offset.mockReturnValue(chain);

  if (terminalMethod === 'for') {
    chain.where.mockReturnValue(chain);
    chain.orderBy.mockReturnValue(chain);
    chain.for.mockResolvedValue(terminalResult);
  } else if (terminalMethod === 'where') {
    chain.where.mockResolvedValue(terminalResult);
    chain.orderBy.mockReturnValue(chain);
    chain.limit.mockReturnValue(chain);
  } else if (terminalMethod === 'offset') {
    chain.where.mockReturnValue(chain);
    chain.orderBy.mockReturnValue(chain);
    chain.limit.mockReturnValue(chain);
    chain.offset.mockResolvedValue(terminalResult);
  } else if (terminalMethod === 'orderBy') {
    chain.where.mockReturnValue(chain);
    chain.orderBy.mockResolvedValue(terminalResult);
    chain.limit.mockReturnValue(chain);
  } else {
    chain.where.mockReturnValue(chain);
    chain.orderBy.mockReturnValue(chain);
    chain.limit.mockResolvedValue(terminalResult);
  }

  return chain;
}

const CAWPILE = { variant: 'fiction' as const, scores: { c: 9, a: 8, w: 9, p: 7, i: 8, l: 8, e: 10 } };

function makeInsertChain() {
  const onConflictDoUpdate = vi.fn().mockResolvedValue(undefined);
  const values = vi.fn().mockReturnValue({ onConflictDoUpdate });
  return { values, onConflictDoUpdate };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function makeTrackedSelectChain<T>(terminalMethod: string, terminalResult: T, gate: Promise<void>, onStart: () => void) {
  const chain = makeSelectChain(terminalMethod, terminalResult);
  chain[terminalMethod].mockImplementation(() => {
    onStart();
    return gate.then(() => terminalResult);
  });
  return chain;
}

describe('BookRepository', () => {
  it('updates absolute and relative book file paths together', async () => {
    const where = vi.fn().mockResolvedValue(undefined);
    const set = vi.fn().mockReturnValue({ where });
    const db = { update: vi.fn().mockReturnValue({ set }) };
    const repo = new BookRepository(db as never);

    await repo.updateBookFile(9, {
      absolutePath: '/library/Author/new.epub',
      relPath: 'Author/new.epub',
    });

    expect(set).toHaveBeenCalledWith({
      absolutePath: '/library/Author/new.epub',
      relPath: 'Author/new.epub',
      updatedAt: expect.any(Date),
    });
    expect(where).toHaveBeenCalledOnce();
  });

  it('runs callbacks inside db transactions', async () => {
    const db = {
      transaction: vi.fn((callback: (tx: { id: string }) => Promise<string>) => callback({ id: 'tx-1' })),
    };
    const repo = new BookRepository(db as never);

    await expect(repo.withTransaction((tx: { id: string }) => Promise.resolve(`seen-${tx.id}`))).resolves.toBe('seen-tx-1');
    expect(db.transaction).toHaveBeenCalledTimes(1);
  });

  it('updates a book added date and modification timestamp together', async () => {
    const where = vi.fn().mockResolvedValue(undefined);
    const set = vi.fn().mockReturnValue({ where });
    const db = { update: vi.fn().mockReturnValue({ set }) };
    const repo = new BookRepository(db as never);
    const addedAt = new Date('2020-06-15T00:00:00.000Z');

    await repo.updateAddedAt(9, addedAt);

    expect(db.update).toHaveBeenCalledWith(books);
    expect(set).toHaveBeenCalledWith({ addedAt, updatedAt: expect.any(Date) });
    expect(where).toHaveBeenCalledOnce();
  });

  it('setHardcoverEditionIdIfEmpty only fills a missing shared edition id', async () => {
    const returning = vi.fn().mockResolvedValue([{ bookId: 5 }]);
    const where = vi.fn().mockReturnValue({ returning });
    const set = vi.fn().mockReturnValue({ where });
    const db = { update: vi.fn().mockReturnValue({ set }) };
    const repo = new BookRepository(db as never);

    await expect(repo.setHardcoverEditionIdIfEmpty(5, '200')).resolves.toBe(true);

    expect(db.update).toHaveBeenCalledWith(bookMetadata);
    expect(set).toHaveBeenCalledWith({ hardcoverEditionId: '200', updatedAt: expect.any(Date) });
  });

  it('setHardcoverEditionIdIfEmpty returns false when the shared edition id is already set', async () => {
    const returning = vi.fn().mockResolvedValue([]);
    const where = vi.fn().mockReturnValue({ returning });
    const set = vi.fn().mockReturnValue({ where });
    const db = { update: vi.fn().mockReturnValue({ set }) };
    const repo = new BookRepository(db as never);

    await expect(repo.setHardcoverEditionIdIfEmpty(5, '200')).resolves.toBe(false);
  });

  it('loads book titles for deletion audit details', async () => {
    const rows = [
      { id: 3, title: 'Dune' },
      { id: 4, title: null },
    ];
    const selectChain = makeSelectChain('where', rows);
    const db = {
      select: vi.fn().mockReturnValue(selectChain),
    };
    const repo = new BookRepository(db as never);

    await expect(repo.findDeletionAuditBooksByIds([3, 4])).resolves.toEqual(rows);
    await expect(repo.findDeletionAuditBooksByIds([])).resolves.toEqual([]);

    expect(db.select).toHaveBeenCalledTimes(1);
    expect(selectChain.leftJoin).toHaveBeenCalledTimes(1);
  });

  it('deletes books and invalidates their exact scan-state paths in one transaction', async () => {
    const bookRows = [{ id: 10, libraryFolderId: 7, folderPath: '/books/Series/Book' }];
    const bookSelect = makeSelectChain('for', bookRows);
    const folderSelect = makeSelectChain('for', [{ id: 7 }]);
    const updateWhere = vi.fn().mockResolvedValue(undefined);
    const updateSet = vi.fn().mockReturnValue({ where: updateWhere });
    const stateDeleteWhere = vi.fn().mockResolvedValue(undefined);
    const bookDeleteWhere = vi.fn().mockResolvedValue(undefined);
    const tx = {
      execute: vi.fn().mockResolvedValue({ rows: [] }),
      select: vi.fn().mockReturnValueOnce(bookSelect).mockReturnValueOnce(folderSelect),
      update: vi.fn().mockReturnValue({ set: updateSet }),
      delete: vi.fn().mockReturnValueOnce({ where: stateDeleteWhere }).mockReturnValueOnce({ where: bookDeleteWhere }),
    };
    const db = { transaction: vi.fn((callback: (executor: typeof tx) => Promise<void>) => callback(tx)) };
    const repo = new BookRepository(db as never);

    await repo.deleteByIdsAndInvalidateScanState([10, 10]);

    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(tx.update).toHaveBeenCalledTimes(1);
    expect(tx.delete).toHaveBeenCalledTimes(1);
    // Unfinished reads dropped, finished ones kept with a snapshot, then the books deleted.
    expect(tx.execute).toHaveBeenCalledTimes(3);
    expect(new PgDialect().sqlToQuery(tx.execute.mock.calls[1]![0]).sql).toContain('book_title_snapshot');
    expect(new PgDialect().sqlToQuery(tx.execute.mock.calls[2]![0]).sql).toContain('delete from "books"');
    const invalidationQuery = new PgDialect().sqlToQuery(stateDeleteWhere.mock.calls[0]![0]);
    expect(invalidationQuery.sql).toContain('"library_dir_scan_state"."library_folder_id" = $1');
    expect(invalidationQuery.sql).toContain('"library_dir_scan_state"."dir_path" in');
    expect(invalidationQuery.params).toEqual([7, '/books/Series/Book', '/books/Series', '/books', '/']);
    expect(invalidationQuery.params).not.toContain('/books/Sibling');
  });

  it('deletes only books still missing under the row lock and returns their ids', async () => {
    const bookSelect = makeSelectChain('for', [{ id: 11, libraryFolderId: 7, folderPath: '/books/Salt Road' }]);
    const folderSelect = makeSelectChain('for', [{ id: 7 }]);
    const tx = {
      execute: vi.fn().mockResolvedValue({ rows: [] }),
      select: vi.fn().mockReturnValueOnce(bookSelect).mockReturnValueOnce(folderSelect),
      update: vi.fn().mockReturnValue({ set: vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue(undefined) }) }),
      delete: vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue(undefined) }),
    };
    const db = { transaction: vi.fn((callback: (executor: typeof tx) => Promise<number[]>) => callback(tx)) };
    const repo = new BookRepository(db as never);

    await expect(repo.deleteByIdsAndInvalidateScanState([12, 11], { onlyMissing: true })).resolves.toEqual([11]);

    const lockQuery = new PgDialect().sqlToQuery(bookSelect.where.mock.calls[0]![0]);
    expect(lockQuery.sql).toContain('"books"."status" = $');
    expect(lockQuery.params).toEqual([11, 12, 'missing']);
    expect(new PgDialect().sqlToQuery(tx.execute.mock.calls[2]![0]).params).toContain(11);
  });

  it('returns no ids and writes nothing when no book is still missing', async () => {
    const bookSelect = makeSelectChain('for', []);
    const tx = { execute: vi.fn(), select: vi.fn().mockReturnValueOnce(bookSelect), update: vi.fn(), delete: vi.fn() };
    const db = { transaction: vi.fn((callback: (executor: typeof tx) => Promise<number[]>) => callback(tx)) };
    const repo = new BookRepository(db as never);

    await expect(repo.deleteByIdsAndInvalidateScanState([11], { onlyMissing: true })).resolves.toEqual([]);
    expect(tx.update).not.toHaveBeenCalled();
    expect(tx.execute).not.toHaveBeenCalled();
  });

  it('does not reach the book delete when scan-state invalidation fails', async () => {
    const bookSelect = makeSelectChain('for', [{ id: 10, libraryFolderId: 7, folderPath: '/books/Book' }]);
    const folderSelect = makeSelectChain('for', [{ id: 7 }]);
    const updateWhere = vi.fn().mockResolvedValue(undefined);
    const stateDeleteWhere = vi.fn().mockRejectedValue(new Error('invalidation failed'));
    const tx = {
      execute: vi.fn().mockResolvedValue({ rows: [] }),
      select: vi.fn().mockReturnValueOnce(bookSelect).mockReturnValueOnce(folderSelect),
      update: vi.fn().mockReturnValue({ set: vi.fn().mockReturnValue({ where: updateWhere }) }),
      delete: vi.fn().mockReturnValue({ where: stateDeleteWhere }),
    };
    const db = { transaction: vi.fn((callback: (executor: typeof tx) => Promise<void>) => callback(tx)) };
    const repo = new BookRepository(db as never);

    await expect(repo.deleteByIdsAndInvalidateScanState([10])).rejects.toThrow('invalidation failed');

    expect(tx.delete).toHaveBeenCalledTimes(1);
  });

  it('chunks scan-state invalidation paths for large deletions', async () => {
    const bookRows = Array.from({ length: 501 }, (_, index) => ({
      id: index + 1,
      libraryFolderId: 7,
      folderPath: `/books/book-${index + 1}.epub`,
    }));
    const bookSelect = makeSelectChain('for', bookRows);
    const folderSelect = makeSelectChain('for', [{ id: 7 }]);
    const tx = {
      execute: vi.fn().mockResolvedValue({ rows: [] }),
      select: vi.fn().mockReturnValueOnce(bookSelect).mockReturnValueOnce(folderSelect),
      update: vi.fn().mockReturnValue({ set: vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue(undefined) }) }),
      delete: vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue(undefined) }),
    };
    const db = { transaction: vi.fn((callback: (executor: typeof tx) => Promise<void>) => callback(tx)) };
    const repo = new BookRepository(db as never);

    await repo.deleteByIdsAndInvalidateScanState(bookRows.map((row) => row.id));

    expect(tx.delete).toHaveBeenCalledTimes(2);
    expect(tx.execute).toHaveBeenCalledTimes(3);
  });

  it('findCards loads card rows and related collections for the current user', async () => {
    const rows = [{ id: 10, primaryFileId: 1001, _total: 1 }];
    const authorRows = [{ bookId: 10, name: 'Frank Herbert' }];
    const fileRows = [{ bookId: 10, id: 1001, format: 'epub', role: 'primary' }];
    const genreRows = [{ bookId: 10, name: 'Sci-Fi' }];
    const tagRows = [{ bookId: 10, name: 'dune' }];
    const fileProgressRows = [{ bookFileId: 1001, percentage: 45, updatedAt: new Date('2026-01-01T00:00:00.000Z') }];
    const statusRows = [{ bookId: 10, status: 'reading', source: 'manual', startedAt: null, finishedAt: null, updatedAt: null }];
    const narratorRows = [{ bookId: 10, name: 'Scott Brick' }];
    const seriesMembershipRows = [{ bookId: 10, seriesId: 20, seriesName: 'Dune', seriesIndex: 1, displayOrder: 0 }];
    const progressRows = [{ bookFileId: 1001, percentage: 45 }];

    const db = {
      select: vi
        .fn()
        .mockReturnValueOnce(makeSelectChain('offset', rows))
        .mockReturnValueOnce(makeSelectChain('orderBy', authorRows))
        .mockReturnValueOnce(makeSelectChain('orderBy', fileRows))
        .mockReturnValueOnce(makeSelectChain('where', genreRows))
        .mockReturnValueOnce(makeSelectChain('where', [{ bookId: 10, formatPriority: null }]))
        .mockReturnValueOnce(makeSelectChain('where', tagRows))
        .mockReturnValueOnce(makeSelectChain('orderBy', narratorRows))
        .mockReturnValueOnce(makeSelectChain('orderBy', seriesMembershipRows))
        .mockReturnValueOnce(makeSelectChain('where', statusRows))
        .mockReturnValueOnce(makeSelectChain('where', fileProgressRows))
        .mockReturnValueOnce(makeSelectChain('where', [])),
    };
    const repo = new BookRepository(db as never);

    const result = await repo.findCards({ where: undefined as never, orderBy: [] as never, limit: 25, offset: 0, userId: 7 });

    expect(db.select).toHaveBeenNthCalledWith(1, expect.objectContaining({ hardcoverId: expect.anything(), hardcoverEditionId: expect.anything() }));
    expect(result).toEqual({
      rows,
      authorRows,
      fileRows,
      genreRows,
      tagRows,
      progressRows,
      statusRows,
      narratorRows,
      seriesMembershipRows,
      total: 1,
    });
  });

  it('findCards maps newer audiobook progress onto the primary file for cards', async () => {
    const rows = [{ id: 10, primaryFileId: 1001, _total: 1 }];
    const readingProgressRows = [{ bookFileId: 1001, percentage: 22, updatedAt: new Date('2026-01-01T00:00:00.000Z') }];
    const audiobookProgressRows = [{ bookId: 10, percentage: 48, updatedAt: new Date('2026-01-02T00:00:00.000Z') }];

    const db = {
      select: vi
        .fn()
        .mockReturnValueOnce(makeSelectChain('offset', rows))
        .mockReturnValueOnce(makeSelectChain('orderBy', []))
        .mockReturnValueOnce(makeSelectChain('orderBy', []))
        .mockReturnValueOnce(makeSelectChain('where', []))
        .mockReturnValueOnce(makeSelectChain('where', []))
        .mockReturnValueOnce(makeSelectChain('orderBy', []))
        .mockReturnValueOnce(makeSelectChain('orderBy', []))
        .mockReturnValueOnce(makeSelectChain('where', []))
        .mockReturnValueOnce(makeSelectChain('where', readingProgressRows))
        .mockReturnValueOnce(makeSelectChain('where', audiobookProgressRows)),
    };
    const repo = new BookRepository(db as never);

    const result = await repo.findCards({ where: undefined as never, orderBy: [] as never, limit: 25, offset: 0, userId: 7 });

    expect(result.progressRows).toEqual([{ bookFileId: 1001, percentage: 48 }]);
  });

  it('findCards hydrates related collections in batches of three', async () => {
    const rows = [{ id: 10, primaryFileId: 1001, _total: 1 }];
    const gates = [deferred(), deferred(), deferred()];
    let started = 0;
    const tracked = (terminalMethod: string, gateIndex: number) =>
      makeTrackedSelectChain(terminalMethod, [], gates[gateIndex].promise, () => {
        started += 1;
      });
    const db = {
      select: vi
        .fn()
        .mockReturnValueOnce(makeSelectChain('offset', rows))
        .mockReturnValueOnce(tracked('orderBy', 0))
        .mockReturnValueOnce(tracked('orderBy', 0))
        .mockReturnValueOnce(tracked('where', 0))
        .mockReturnValueOnce(tracked('where', 1))
        .mockReturnValueOnce(tracked('orderBy', 1))
        .mockReturnValueOnce(tracked('orderBy', 1))
        .mockReturnValueOnce(tracked('where', 2))
        .mockReturnValueOnce(tracked('where', 2))
        .mockReturnValueOnce(tracked('where', 2)),
    };
    const repo = new BookRepository(db as never);

    const result = repo.findCards({ where: undefined as never, orderBy: [] as never, limit: 25, offset: 0, userId: 7 });

    await vi.waitFor(() => expect(started).toBe(3));
    gates[0].resolve();
    await vi.waitFor(() => expect(started).toBe(6));
    gates[1].resolve();
    await vi.waitFor(() => expect(started).toBe(9));
    gates[2].resolve();

    await expect(result).resolves.toMatchObject({ rows, total: 1 });
  });

  it('findCardsByBookIds returns empty payload when no ids are requested', async () => {
    const db = { select: vi.fn() };
    const repo = new BookRepository(db as never);

    await expect(repo.findCardsByBookIds([], 1)).resolves.toEqual({
      rows: [],
      authorRows: [],
      fileRows: [],
      genreRows: [],
      tagRows: [],
      progressRows: [],
      statusRows: [],
      narratorRows: [],
      seriesMembershipRows: [],
      total: 0,
    });
    expect(db.select).not.toHaveBeenCalled();
  });

  it('findCardsByBookIds delegates to findCards with fixed pagination bounds', async () => {
    const repo = new BookRepository({} as never);
    const findCardsSpy = vi.spyOn(repo, 'findCards').mockResolvedValue({} as never);

    await repo.findCardsByBookIds([10, 20], 7);

    expect(findCardsSpy).toHaveBeenCalledWith({
      where: expect.anything(),
      orderBy: [],
      limit: 2,
      offset: 0,
      userId: 7,
    });
  });

  it('orders collapsed collection groups by their earliest membership position', async () => {
    const execute = vi.fn().mockResolvedValue({ rows: [] });
    const repo = new BookRepository({ execute } as never);

    await repo.findCardsCollapsed({
      where: undefined,
      sort: [{ field: 'collectionOrder', dir: 'asc' }],
      limit: 50,
      offset: 0,
      userId: 7,
      defaultCollectionId: 42,
    });

    const query = new PgDialect().sqlToQuery(execute.mock.calls[0]![0]);
    expect(query.sql).toContain('MIN(base.collection_position) AS first_collection_position');
    expect(query.sql).toContain('COALESCE(sa.first_collection_position, base.collection_position) AS sort_collection_position');
    expect(query.sql).toContain('ORDER BY sort_collection_position ASC NULLS LAST, r.id ASC');
    expect(query.params).toContain(42);
  });

  // The order by names sort_collection_position unconditionally, so the column has to be selected
  // even when no collection is in scope or the query fails to parse.
  it('selects a null membership position when no collection is in scope', async () => {
    const execute = vi.fn().mockResolvedValue({ rows: [] });
    const repo = new BookRepository({ execute } as never);

    await repo.findCardsCollapsed({
      where: undefined,
      sort: [{ field: 'title', dir: 'asc' }],
      limit: 50,
      offset: 0,
      userId: 7,
    });

    const query = new PgDialect().sqlToQuery(execute.mock.calls[0]![0]);
    expect(query.sql).toContain('NULL::bigint AS collection_position');
    expect(query.sql).not.toContain('FROM "collection_books"');
  });

  it('computes row and book totals before paging collapsed cards', async () => {
    const execute = vi.fn().mockResolvedValue({ rows: [] });
    const repo = new BookRepository({ execute } as never);

    await repo.findCardsCollapsed({
      where: undefined,
      sort: [{ field: 'title', dir: 'asc' }],
      limit: 20,
      offset: 40,
      userId: 7,
    });

    const query = new PgDialect().sqlToQuery(execute.mock.calls[0]![0]);
    expect(query.sql).toContain('COUNT(*) AS total_count');
    expect(query.sql).toContain('COALESCE(SUM(COALESCE(book_count, 1)), 0) AS book_total');
    expect(query.sql).toContain('LEFT JOIN LATERAL');
    expect(query.sql).toMatch(/LIMIT \$\d+ OFFSET \$\d+/);
    expect(query.params).toEqual(expect.arrayContaining([20, 40]));
  });

  it('returns totals from the sentinel row when a collapsed page is empty', async () => {
    const execute = vi.fn().mockResolvedValue({
      rows: [{ id: null, total_count: '30', work_total: '180', book_total: '200' }],
    });
    const repo = new BookRepository({ execute } as never);

    const result = await repo.findCardsCollapsed({
      where: undefined,
      sort: [{ field: 'title', dir: 'asc' }],
      limit: 50,
      offset: 1_000,
      userId: 7,
    });

    expect(result.rows).toEqual([]);
    expect(result.total).toBe(30);
    expect(result.workTotal).toBe(180);
    expect(result.bookTotal).toBe(200);
  });

  it('returns zero totals when the collapsed scope has no books', async () => {
    const execute = vi.fn().mockResolvedValue({
      rows: [{ id: null, total_count: '0', work_total: '0', book_total: '0' }],
    });
    const repo = new BookRepository({ execute } as never);

    const result = await repo.findCardsCollapsed({
      where: undefined,
      sort: [{ field: 'title', dir: 'asc' }],
      limit: 50,
      offset: 0,
      userId: 7,
    });

    expect(result.rows).toEqual([]);
    expect(result.total).toBe(0);
    expect(result.workTotal).toBe(0);
    expect(result.bookTotal).toBe(0);
  });

  it('rejects an unusable collection id on the collapsed path', async () => {
    const execute = vi.fn().mockResolvedValue({ rows: [] });
    const repo = new BookRepository({ execute } as never);

    await expect(
      repo.findCardsCollapsed({
        where: undefined,
        sort: [{ field: 'collectionOrder', dir: 'asc' }],
        limit: 50,
        offset: 0,
        userId: 7,
        defaultCollectionId: 0,
      }),
    ).rejects.toThrow('Invalid default collection id');
    expect(execute).not.toHaveBeenCalled();
  });

  it('findCardIds applies card query pagination without running enrichment queries', async () => {
    const chain = makeSelectChain('offset', [{ id: 9 }, { id: 3 }]);
    const db = { select: vi.fn().mockReturnValue(chain) };
    const repo = new BookRepository(db as never);

    await expect(repo.findCardIds({ where: undefined, orderBy: [], limit: 20, offset: 40, userId: 7 })).resolves.toEqual([9, 3]);

    expect(db.select).toHaveBeenCalledOnce();
    expect(chain.limit).toHaveBeenCalledWith(20);
    expect(chain.offset).toHaveBeenCalledWith(40);
  });

  it('findById returns null when no matching book exists', async () => {
    const db = {
      select: vi.fn().mockReturnValue(makeSelectChain('limit', [])),
    };
    const repo = new BookRepository(db as never);

    await expect(repo.findById(99)).resolves.toBeNull();
  });

  it('findById returns full joined payload when the book exists', async () => {
    const joinedBook = [{ books: { id: 10 }, book_metadata: { title: 'Dune' }, libraries: { name: 'Main' } }];
    const authorRows = [{ id: 1, name: 'Frank Herbert', sortName: 'Herbert, Frank' }];
    const genreRows = [{ name: 'Sci-Fi' }];
    const tagRows = [{ name: 'classic' }];
    const fileRows = [
      { id: 99, format: 'epub', role: 'primary', sizeBytes: 1, absolutePath: '/books/dune.epub', createdAt: new Date(), durationSeconds: null },
    ];
    const narratorRows = [{ id: 4, name: 'Narrator', sortName: null, displayOrder: 0 }];
    const seriesMembershipRows = [{ seriesId: 20, seriesName: 'Dune', seriesIndex: 1, displayOrder: 0 }];
    const communityRatingRows = [{ provider: 'amazon', rating: 4.8, ratingCount: 104451, updatedAt: new Date() }];
    const db = {
      select: vi
        .fn()
        .mockReturnValueOnce(makeSelectChain('limit', joinedBook))
        .mockReturnValueOnce(makeSelectChain('orderBy', authorRows))
        .mockReturnValueOnce(makeSelectChain('where', genreRows))
        .mockReturnValueOnce(makeSelectChain('where', tagRows))
        .mockReturnValueOnce(makeSelectChain('orderBy', fileRows))
        .mockReturnValueOnce(makeSelectChain('orderBy', narratorRows))
        .mockReturnValueOnce(makeSelectChain('orderBy', seriesMembershipRows))
        .mockReturnValueOnce(makeSelectChain('orderBy', communityRatingRows)),
    };
    const repo = new BookRepository(db as never);

    const result = await repo.findById(10);

    expect(result).toEqual({
      book: joinedBook[0],
      authorRows,
      genreRows,
      tagRows,
      fileRows,
      narratorRows,
      seriesMembershipRows,
      communityRatingRows,
    });
  });

  it('findIdsByWhere joins metadata before applying selection predicates', async () => {
    const rows = [{ id: 10 }, { id: 11 }];
    const chain = makeSelectChain('where', rows);
    const db = { select: vi.fn().mockReturnValue(chain) };
    const repo = new BookRepository(db as never);

    const result = await repo.findIdsByWhere(sql`${bookMetadata.title} is not null`);

    expect(chain.from).toHaveBeenCalledWith(books);
    expect(chain.leftJoin).toHaveBeenCalledWith(bookMetadata, expect.anything());

    const dialect = new PgDialect();
    const joinSql = dialect.sqlToQuery(chain.leftJoin.mock.calls[0]![1]).sql;
    const whereSql = dialect.sqlToQuery(chain.where.mock.calls[0]![0]).sql;
    expect(joinSql).toBe('"book_metadata"."book_id" = "books"."id"');
    expect(whereSql).toContain('"book_metadata"."title" is not null');
    expect(whereSql).toContain('"books"."status" <>');
    expect(result).toEqual([10, 11]);
  });

  it('fetches per-book and per-file progress helpers with null-safe fallbacks', async () => {
    const findCollectionsChain = makeSelectChain('orderBy', [{ id: 1, name: 'Favorites' }]);
    const libraryIdChain = makeSelectChain('limit', [{ libraryId: 5 }]);
    const missingLibraryChain = makeSelectChain('limit', []);
    const fileByIdChain = makeSelectChain('limit', [
      {
        id: 9,
        absolutePath: '/books/a.epub',
        relPath: 'a.epub',
        libraryFolderPath: '/books',
        format: 'epub',
        bookId: 1,
        libraryId: 2,
        fileHash: null,
        sizeBytes: null,
      },
    ]);
    const missingFileChain = makeSelectChain('limit', []);
    const progressChain = makeSelectChain('limit', [{ percentage: 12 }]);
    const missingProgressChain = makeSelectChain('limit', []);
    const progressByBookChain = makeSelectChain('orderBy', [
      {
        fileId: 1,
        cfi: null,
        pageNumber: null,
        percentage: 0,
        koboLocationSource: null,
        koboLocationType: null,
        koboLocationValue: null,
        koboContentSourceProgressPercent: null,
        koreaderProgress: null,
        updatedAt: null,
      },
    ]);
    const koboReadingChain = makeSelectChain('limit', [{ createdAtKobo: null }]);
    const koboSnapshotChain = makeSelectChain('orderBy', [{ deviceId: 3, deviceName: 'Libra', snapshotId: 8 }]);
    const koboCollectionsChain = makeSelectChain('where', [{ name: 'Sync Me' }]);
    const db = {
      select: vi
        .fn()
        .mockReturnValueOnce(findCollectionsChain)
        .mockReturnValueOnce(libraryIdChain)
        .mockReturnValueOnce(missingLibraryChain)
        .mockReturnValueOnce(fileByIdChain)
        .mockReturnValueOnce(missingFileChain)
        .mockReturnValueOnce(progressChain)
        .mockReturnValueOnce(missingProgressChain)
        .mockReturnValueOnce(progressByBookChain)
        .mockReturnValueOnce(koboReadingChain)
        .mockReturnValueOnce(koboSnapshotChain)
        .mockReturnValueOnce(koboCollectionsChain),
    };
    const repo = new BookRepository(db as never);

    await expect(repo.findCollectionsByBookId(10, 1)).resolves.toEqual([{ id: 1, name: 'Favorites' }]);
    await expect(repo.findLibraryIdByBookId(10)).resolves.toBe(5);
    await expect(repo.findLibraryIdByBookId(11)).resolves.toBeNull();
    await expect(repo.findFileById(9)).resolves.toEqual({
      id: 9,
      absolutePath: '/books/a.epub',
      relPath: 'a.epub',
      libraryFolderPath: '/books',
      format: 'epub',
      bookId: 1,
      libraryId: 2,
      fileHash: null,
      sizeBytes: null,
    });
    await expect(repo.findFileById(10)).resolves.toBeNull();
    await expect(repo.findProgress(1, 9)).resolves.toEqual({ percentage: 12 });
    await expect(repo.findProgress(1, 10)).resolves.toBeNull();
    await expect(repo.findProgressByBook(1, 10)).resolves.toEqual([
      {
        fileId: 1,
        cfi: null,
        pageNumber: null,
        percentage: 0,
        koboLocationSource: null,
        koboLocationType: null,
        koboLocationValue: null,
        koboContentSourceProgressPercent: null,
        koreaderProgress: null,
        updatedAt: null,
      },
    ]);
    await expect(repo.findKoboReadingState(1, 10)).resolves.toEqual({ createdAtKobo: null });
    await expect(repo.findKoboSnapshotStates(1, 10)).resolves.toEqual([{ deviceId: 3, deviceName: 'Libra', snapshotId: 8 }]);
    await expect(repo.findKoboSyncCollectionNamesForBook(1, 10)).resolves.toEqual(['Sync Me']);
  });

  it('returns empty arrays for id-list helpers when input is empty', async () => {
    const db = { select: vi.fn() };
    const repo = new BookRepository(db as never);

    await expect(repo.findLibraryIdsByBookIds([])).resolves.toEqual([]);
    await expect(repo.findRecommendationTitlesByBookIds([])).resolves.toEqual([]);
    await expect(repo.findPrimaryFilesByBookIds([])).resolves.toEqual([]);
    await expect(repo.findAllFilesByBookIds([])).resolves.toEqual([]);
    expect(db.select).not.toHaveBeenCalled();
  });

  it('reads and upserts audiobook progress', async () => {
    const returning = vi.fn().mockResolvedValue([{ bookId: 10, percentage: 33 }]);
    const onConflictDoUpdate = vi.fn().mockReturnValue({ returning });
    const audioInsert = {
      values: vi.fn().mockReturnValue({ onConflictDoUpdate }),
    };
    const db = {
      select: vi
        .fn()
        .mockReturnValueOnce(makeSelectChain('limit', [{ percentage: 22 }]))
        .mockReturnValueOnce(makeSelectChain('limit', [])),
      insert: vi.fn().mockReturnValue(audioInsert),
    };
    const repo = new BookRepository(db as never);

    await expect(repo.findAudioProgress(1, 10)).resolves.toEqual({ percentage: 22 });
    await expect(repo.findAudioProgress(1, 11)).resolves.toBeNull();
    await expect(repo.upsertAudioProgress(1, 10, 4, 120, 33)).resolves.toEqual({ bookId: 10, percentage: 33 });
    expect(db.insert).toHaveBeenCalledTimes(1);
    expect(audioInsert.values).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 1,
        bookId: 10,
        currentFileId: 4,
        positionSeconds: 120,
        percentage: 33,
        capturedAt: expect.any(Date),
        operationId: null,
        manifestRevision: null,
        updatedAt: expect.any(Date),
      }),
    );
    expect(onConflictDoUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        set: expect.objectContaining({
          currentFileId: 4,
          positionSeconds: 120,
          percentage: 33,
          revision: expect.anything(),
          capturedAt: expect.any(Date),
          operationId: null,
          manifestRevision: null,
          updatedAt: expect.any(Date),
        }),
        setWhere: expect.anything(),
      }),
    );
  });

  it('writes bridged EPUB progress only when the source is not older', async () => {
    const returning = vi.fn().mockResolvedValue([{ fileId: 20 }]);
    const onConflictDoUpdate = vi.fn().mockReturnValue({ returning });
    const values = vi.fn().mockReturnValue({ onConflictDoUpdate });
    const resetWhere = vi.fn().mockResolvedValue(undefined);
    const db = {
      insert: vi.fn().mockReturnValue({ values }),
      delete: vi.fn().mockReturnValue({ where: resetWhere }),
    };
    const repo = new BookRepository(db as never);
    const sourceUpdatedAt = new Date('2026-09-19T12:00:00.000Z');

    await expect(
      repo.upsertSyncedEpubProgressIfNewer({
        userId: 7,
        fileId: 20,
        cfi: 'epubcfi(/6/4)',
        percentage: 42,
        positionSeconds: 120,
        mediaOverlayFragment: 'OPS/chapter.xhtml#p2',
        mediaOverlaySectionIndex: 1,
        koreaderProgress: '/body/p[2]',
        sourceUpdatedAt,
        savedFrom: 'iPhone',
      }),
    ).resolves.toBe(true);

    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 7,
        bookFileId: 20,
        percentage: 42,
        updatedAt: sourceUpdatedAt,
        lastReadAt: sourceUpdatedAt,
        textUpdatedAt: sourceUpdatedAt,
      }),
    );
    expect(onConflictDoUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        set: expect.objectContaining({ percentage: 42, updatedAt: sourceUpdatedAt, savedFrom: 'iPhone' }),
        setWhere: expect.anything(),
      }),
    );
    expect(resetWhere).toHaveBeenCalledOnce();
  });

  it('moves the narration stamp with a bridged marker', async () => {
    const returning = vi.fn().mockResolvedValue([{ fileId: 20 }]);
    const onConflictDoUpdate = vi.fn().mockReturnValue({ returning });
    const values = vi.fn().mockReturnValue({ onConflictDoUpdate });
    const db = {
      insert: vi.fn().mockReturnValue({ values }),
      delete: vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue(undefined) }),
    };
    const repo = new BookRepository(db as never);
    const sourceUpdatedAt = new Date('2026-10-13T12:00:00.000Z');
    const base = {
      userId: 7,
      fileId: 20,
      cfi: 'epubcfi(/6/4)',
      percentage: 42,
      mediaOverlayFragment: 'OPS/chapter.xhtml#p2',
      mediaOverlaySectionIndex: 1,
      koreaderProgress: null,
      sourceUpdatedAt,
    };

    await repo.upsertSyncedEpubProgressIfNewer({ ...base, positionSeconds: 120 });
    const stamp = { narrationPercentage: 42, narrationUpdatedAt: sourceUpdatedAt };
    expect(values).toHaveBeenLastCalledWith(expect.objectContaining(stamp));
    expect(onConflictDoUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ set: expect.objectContaining(stamp) }));

    await repo.upsertSyncedEpubProgressIfNewer({ ...base, positionSeconds: null });
    expect(values.mock.lastCall![0]).not.toHaveProperty('narrationUpdatedAt');
    expect(onConflictDoUpdate.mock.lastCall![0].set).not.toHaveProperty('narrationUpdatedAt');
  });

  it('keeps the stored narration marker when a write leaves it out, and clears it on an explicit null', async () => {
    const onConflictDoUpdate = vi.fn().mockResolvedValue(undefined);
    const values = vi.fn().mockReturnValue({ onConflictDoUpdate });
    const db = {
      insert: vi.fn().mockReturnValue({ values }),
      delete: vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue(undefined) }),
    };
    const repo = new BookRepository(db as never);

    await repo.upsertProgress(5, 9, 'epubcfi(/6/2)', null, 40);
    const kept = onConflictDoUpdate.mock.lastCall![0].set;
    expect(kept).not.toHaveProperty('positionSeconds');
    expect(kept).not.toHaveProperty('mediaOverlayFragment');
    expect(kept).not.toHaveProperty('mediaOverlaySectionIndex');

    await repo.upsertProgress(5, 9, 'epubcfi(/6/2)', null, 40, null, null, null);
    expect(onConflictDoUpdate.mock.lastCall![0].set).toEqual(
      expect.objectContaining({ positionSeconds: null, mediaOverlayFragment: null, mediaOverlaySectionIndex: null }),
    );
  });

  it('clears a stale narration marker when bridging to a copy without media overlays', async () => {
    const returning = vi.fn().mockResolvedValue([{ fileId: 20 }]);
    const onConflictDoUpdate = vi.fn().mockReturnValue({ returning });
    const values = vi.fn().mockReturnValue({ onConflictDoUpdate });
    const db = {
      insert: vi.fn().mockReturnValue({ values }),
      delete: vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue(undefined) }),
    };
    const repo = new BookRepository(db as never);

    await expect(
      repo.upsertSyncedEpubProgressIfNewer({
        userId: 7,
        fileId: 20,
        cfi: 'epubcfi(/6/4)',
        percentage: 42,
        positionSeconds: null,
        mediaOverlayFragment: null,
        mediaOverlaySectionIndex: null,
        koreaderProgress: '/body/DocFragment[2]/body/p[2]/text().0',
        sourceUpdatedAt: new Date('2026-09-19T12:00:00.000Z'),
      }),
    ).resolves.toBe(true);

    const cleared = { positionSeconds: null, mediaOverlayFragment: null, mediaOverlaySectionIndex: null };
    expect(values).toHaveBeenCalledWith(expect.objectContaining(cleared));
    expect(onConflictDoUpdate).toHaveBeenCalledWith(expect.objectContaining({ set: expect.objectContaining(cleared) }));
  });

  it('does not clear reset protection when a newer EPUB row rejects the bridge', async () => {
    const returning = vi.fn().mockResolvedValue([]);
    const db = {
      insert: vi.fn().mockReturnValue({
        values: vi.fn().mockReturnValue({ onConflictDoUpdate: vi.fn().mockReturnValue({ returning }) }),
      }),
      delete: vi.fn(),
    };
    const repo = new BookRepository(db as never);

    await expect(
      repo.upsertSyncedEpubProgressIfNewer({
        userId: 7,
        fileId: 20,
        cfi: 'epubcfi(/6/4)',
        percentage: 42,
        positionSeconds: 120,
        mediaOverlayFragment: 'OPS/chapter.xhtml#p2',
        mediaOverlaySectionIndex: 1,
        koreaderProgress: null,
        sourceUpdatedAt: new Date('2026-09-19T12:00:00.000Z'),
      }),
    ).resolves.toBe(false);

    expect(db.delete).not.toHaveBeenCalled();
  });

  it('maps hasCover from coverSource and aggregates authors per book in recommendation rows', async () => {
    const bookRows = [
      { id: 10, title: 'Dune', coverAspectRatio: '2/3', coverSource: 'extracted', primaryFormat: 'm4b' },
      { id: 11, title: 'Foundation', coverAspectRatio: '1/1', coverSource: null, primaryFormat: 'epub' },
    ];
    const authorRows = [
      { bookId: 10, name: 'Frank Herbert' },
      { bookId: 11, name: 'Isaac Asimov' },
      { bookId: 11, name: 'Robert Heinlein' },
    ];
    const db = {
      select: vi.fn().mockReturnValueOnce(makeSelectChain('where', bookRows)).mockReturnValueOnce(makeSelectChain('where', authorRows)),
    };
    const repo = new BookRepository(db as never);

    const result = await repo.findRecommendationTitlesByBookIds([10, 11]);

    expect(result).toEqual([
      {
        id: 10,
        title: 'Dune',
        coverAspectRatio: '2/3',
        updatedAt: null,
        hasCover: true,
        authors: ['Frank Herbert'],
        isAudiobook: true,
        isComic: false,
      },
      {
        id: 11,
        title: 'Foundation',
        coverAspectRatio: '1/1',
        updatedAt: null,
        hasCover: false,
        authors: ['Isaac Asimov', 'Robert Heinlein'],
        isAudiobook: false,
        isComic: false,
      },
    ]);
  });

  it('names an issue of a magazine in recommendation rows, with no further query', async () => {
    const row = { coverAspectRatio: '2/3', coverSource: null, primaryFormat: 'pdf', publishedYear: 1928, publishedDatePrecision: 'month' };
    const issueRow = { ...row, publishedDate: '1928-07-01', issueEndDate: null, issueNumberEnd: null, issueLabel: null, issueSpecial: false };
    const bookRows = [
      { ...issueRow, id: 20, title: 'scan', seriesKind: 'periodical', seriesName: 'Amazing Stories', seriesIndex: '4', seriesVolumeIndex: null },
      { ...issueRow, id: 21, title: 'Dune', seriesKind: 'books', seriesName: 'Dune', seriesIndex: '1', seriesVolumeIndex: null },
    ];
    const db = {
      select: vi.fn().mockReturnValueOnce(makeSelectChain('where', bookRows)).mockReturnValueOnce(makeSelectChain('where', [])),
    };
    const repo = new BookRepository(db as never);

    const [issue, book] = await repo.findRecommendationTitlesByBookIds([20, 21]);

    expect(issue).toMatchObject({
      id: 20,
      seriesName: 'Amazing Stories',
      issue: { date: '1928-07-01', precision: 'month', number: '4', special: false },
    });
    expect(book).toEqual({
      id: 21,
      title: 'Dune',
      coverAspectRatio: '2/3',
      updatedAt: null,
      hasCover: false,
      authors: [],
      isAudiobook: false,
      isComic: false,
    });
    expect(db.select).toHaveBeenCalledTimes(2);
  });

  it('returns hasCover false when coverSource is null in recommendation rows', async () => {
    const bookRows = [{ id: 5, title: 'No Cover', coverAspectRatio: '2/3', coverSource: null, primaryFormat: null }];
    const db = {
      select: vi.fn().mockReturnValueOnce(makeSelectChain('where', bookRows)).mockReturnValueOnce(makeSelectChain('where', [])),
    };
    const repo = new BookRepository(db as never);

    const result = await repo.findRecommendationTitlesByBookIds([5]);

    expect(result).toEqual([
      { id: 5, title: 'No Cover', coverAspectRatio: '2/3', updatedAt: null, hasCover: false, authors: [], isAudiobook: false, isComic: false },
    ]);
  });

  it('treats primary format checks as case-insensitive in recommendation rows', async () => {
    const bookRows = [{ id: 6, title: 'Audio Case', coverAspectRatio: '2/3', coverSource: 'custom', primaryFormat: 'MP3' }];
    const db = {
      select: vi.fn().mockReturnValueOnce(makeSelectChain('where', bookRows)).mockReturnValueOnce(makeSelectChain('where', [])),
    };
    const repo = new BookRepository(db as never);

    const result = await repo.findRecommendationTitlesByBookIds([6]);

    expect(result).toEqual([
      { id: 6, title: 'Audio Case', coverAspectRatio: '2/3', updatedAt: null, hasCover: true, authors: [], isAudiobook: true, isComic: false },
    ]);
  });

  it('flags comic primary formats as isComic in recommendation rows', async () => {
    const bookRows = [{ id: 8, title: 'Comic Case', coverAspectRatio: '1/1', coverSource: 'custom', primaryFormat: 'CBR' }];
    const db = {
      select: vi.fn().mockReturnValueOnce(makeSelectChain('where', bookRows)).mockReturnValueOnce(makeSelectChain('where', [])),
    };
    const repo = new BookRepository(db as never);

    const result = await repo.findRecommendationTitlesByBookIds([8]);

    expect(result).toEqual([
      { id: 8, title: 'Comic Case', coverAspectRatio: '1/1', updatedAt: null, hasCover: true, authors: [], isAudiobook: false, isComic: true },
    ]);
  });

  it('maps id-list helper rows and primary-file lookups', async () => {
    const libraryRows = [{ id: 1, libraryId: 7 }];
    const recommendationBookRows = [{ id: 1, title: 'Dune', coverAspectRatio: '2/3', coverSource: 'extracted', primaryFormat: 'm4b' }];
    const recommendationAuthorRows = [{ bookId: 1, name: 'Frank Herbert' }];
    const allIdsRows = [{ id: 3 }, { id: 4 }];
    const primaryFileRows = [{ absolutePath: '/books/a.epub', format: 'epub' }];
    const missingPrimaryRows: unknown[] = [];
    const primaryFilesByIds = [{ bookId: 1, absolutePath: '/books/a.epub', format: 'epub', sizeBytes: 10 }];
    const allFilesByIds = [{ bookId: 1, absolutePath: '/books/a.epub', format: 'epub', sizeBytes: 10, sortOrder: 0 }];
    const allIdsChain = {
      from: vi.fn().mockResolvedValue(allIdsRows),
    };
    const db = {
      select: vi
        .fn()
        .mockReturnValueOnce(makeSelectChain('where', libraryRows))
        .mockReturnValueOnce(makeSelectChain('where', recommendationBookRows))
        .mockReturnValueOnce(makeSelectChain('where', recommendationAuthorRows))
        .mockReturnValueOnce(makeSelectChain('orderBy', primaryFilesByIds))
        .mockReturnValueOnce(makeSelectChain('orderBy', allFilesByIds))
        .mockReturnValueOnce(allIdsChain)
        .mockReturnValueOnce(makeSelectChain('limit', primaryFileRows))
        .mockReturnValueOnce(makeSelectChain('limit', missingPrimaryRows)),
    };
    const repo = new BookRepository(db as never);

    await expect(repo.findLibraryIdsByBookIds([1])).resolves.toEqual(libraryRows);
    await expect(repo.findRecommendationTitlesByBookIds([1])).resolves.toEqual([
      {
        id: 1,
        title: 'Dune',
        coverAspectRatio: '2/3',
        updatedAt: null,
        hasCover: true,
        authors: ['Frank Herbert'],
        isAudiobook: true,
        isComic: false,
      },
    ]);
    await expect(repo.findPrimaryFilesByBookIds([1])).resolves.toEqual(primaryFilesByIds);
    await expect(repo.findAllFilesByBookIds([1])).resolves.toEqual(allFilesByIds);
    await expect(repo.findAllIds()).resolves.toEqual([3, 4]);
    await expect(repo.findPrimaryFile(1)).resolves.toEqual({ absolutePath: '/books/a.epub', format: 'epub' });
    await expect(repo.findPrimaryFile(2)).resolves.toBeNull();
  });

  it('writes deletion and metadata updates', async () => {
    const deleteWhere = vi.fn().mockResolvedValue(undefined);
    const deleteBuilder = { where: deleteWhere };
    const updateWhere = vi.fn().mockResolvedValue(undefined);
    const updateBuilder = { set: vi.fn().mockReturnValue({ where: updateWhere }) };
    const db = {
      execute: vi.fn().mockResolvedValue({ rows: [] }),
      delete: vi.fn().mockReturnValue(deleteBuilder),
      update: vi.fn().mockReturnValue(updateBuilder),
    };
    const dbWithTransaction = { ...db, transaction: vi.fn().mockImplementation((run) => run(db)) };
    const repo = new BookRepository(dbWithTransaction as never);

    await repo.deleteByIds([10, 11]);
    await repo.updateMetadataFields(10, { title: 'Updated' });
    // Three for the delete, then the title read before and after the update that regenerates the Sort Title.
    expect(db.execute).toHaveBeenCalledTimes(5);
    expect(new PgDialect().sqlToQuery(db.execute.mock.calls[2]![0]).sql).toContain('delete from "books"');
    expect(db.update).toHaveBeenCalledTimes(2);
    expect(updateBuilder.set).toHaveBeenNthCalledWith(1, { title: 'Updated' });
    expect(updateBuilder.set).toHaveBeenNthCalledWith(2, expect.objectContaining({ updatedAt: expect.any(Date) }));
    expect(updateWhere).toHaveBeenCalledTimes(2);
  });

  describe('touchUpdatedAt', () => {
    function makeUpdateDb() {
      const where = vi.fn().mockResolvedValue(undefined);
      const set = vi.fn().mockReturnValue({ where });
      return { db: { update: vi.fn().mockReturnValue({ set }) }, set, where };
    }

    it('stamps the books row once per distinct id, in batches that keep the parameter count bounded', async () => {
      const { db, set, where } = makeUpdateDb();
      const repo = new BookRepository({} as never);
      const ids = Array.from({ length: 2500 }, (_, index) => index + 1);

      await repo.touchUpdatedAt([...ids, ...ids.slice(0, 10)], db as never);

      expect(db.update).toHaveBeenCalledTimes(3);
      expect(db.update).toHaveBeenCalledWith(books);
      expect(where).toHaveBeenCalledTimes(3);
      expect(set).toHaveBeenCalledTimes(3);
      const stamps = set.mock.calls.map(([patch]) => (patch as { updatedAt: Date }).updatedAt);
      expect(stamps[0]).toBeInstanceOf(Date);
      expect(new Set(stamps.map((stamp) => stamp.getTime())).size).toBe(1);
      for (const [patch] of set.mock.calls) expect(Object.keys(patch as object)).toEqual(['updatedAt']);
    });

    it('writes through its own connection when no transaction is given', async () => {
      const { db, where } = makeUpdateDb();
      const repo = new BookRepository(db as never);

      await repo.touchUpdatedAt([4]);

      expect(db.update).toHaveBeenCalledWith(books);
      expect(where).toHaveBeenCalledTimes(1);
    });

    it('does nothing for an empty selection', async () => {
      const { db } = makeUpdateDb();
      const repo = new BookRepository(db as never);

      await repo.touchUpdatedAt([], db as never);

      expect(db.update).not.toHaveBeenCalled();
    });
  });

  it('replaces all community rating rows: deletes old then inserts new', async () => {
    const deleteWhere = vi.fn().mockResolvedValue(undefined);
    const deleteBuilder = { where: vi.fn().mockReturnValue(deleteWhere) };
    const values = vi.fn().mockResolvedValue(undefined);
    const insertBuilder = { values };
    const updateWhere = vi.fn().mockResolvedValue(undefined);
    const updateBuilder = { set: vi.fn().mockReturnValue({ where: updateWhere }) };
    const db = {
      delete: vi.fn().mockReturnValue(deleteBuilder),
      insert: vi.fn().mockReturnValue(insertBuilder),
      update: vi.fn().mockReturnValue(updateBuilder),
    };
    const repo = new BookRepository(db as never);

    await repo.replaceCommunityRatings(10, [
      { provider: 'amazon', rating: 4.8, ratingCount: 104451 },
      { provider: 'hardcover', rating: 4.25, ratingCount: 12345 },
    ]);

    expect(db.delete).toHaveBeenCalledTimes(1);
    expect(deleteBuilder.where).toHaveBeenCalledTimes(1);
    expect(values).toHaveBeenCalledWith([
      expect.objectContaining({ bookId: 10, provider: 'amazon', rating: 4.8, ratingCount: 104451, updatedAt: expect.any(Date) }),
      expect.objectContaining({ bookId: 10, provider: 'hardcover', rating: 4.25, ratingCount: 12345, updatedAt: expect.any(Date) }),
    ]);
    expect(updateBuilder.set).toHaveBeenCalledWith({ updatedAt: expect.any(Date) });
  });

  it('replaceCommunityRatings with empty array deletes all rows without inserting', async () => {
    const deleteWhere = vi.fn().mockResolvedValue(undefined);
    const deleteBuilder = { where: vi.fn().mockReturnValue(deleteWhere) };
    const updateWhere = vi.fn().mockResolvedValue(undefined);
    const updateBuilder = { set: vi.fn().mockReturnValue({ where: updateWhere }) };
    const db = {
      delete: vi.fn().mockReturnValue(deleteBuilder),
      insert: vi.fn(),
      update: vi.fn().mockReturnValue(updateBuilder),
    };
    const repo = new BookRepository(db as never);

    await repo.replaceCommunityRatings(10, []);

    expect(db.delete).toHaveBeenCalledTimes(1);
    expect(db.insert).not.toHaveBeenCalled();
    expect(updateBuilder.set).toHaveBeenCalledWith({ updatedAt: expect.any(Date) });
  });

  it('returns empty pattern metadata without hitting DB when no book ids are provided', async () => {
    const db = { select: vi.fn() };
    const repo = new BookRepository(db as never);

    const result = await repo.findPatternMetadataByBookIds([]);

    expect(result).toEqual([]);
    expect(db.select).not.toHaveBeenCalled();
  });

  it('merges metadata rows with ordered author and narrator names per book', async () => {
    const metaRows = [
      {
        bookId: 10,
        title: 'Dune',
        subtitle: null,
        publisher: 'Ace',
        publishedYear: 1965,
        language: 'en',
        seriesName: 'Dune',
        seriesIndex: 1,
        isbn13: '9780000000001',
      },
      {
        bookId: 11,
        title: 'Hyperion',
        subtitle: null,
        publisher: null,
        publishedYear: null,
        language: null,
        seriesName: null,
        seriesIndex: null,
        isbn13: null,
      },
    ];
    const authorRows = [
      { bookId: 10, name: 'Frank Herbert' },
      { bookId: 10, name: 'Coauthor' },
      { bookId: 11, name: 'Dan Simmons' },
    ];
    const narratorRows = [
      { bookId: 10, name: 'Simon Vance' },
      { bookId: 10, name: 'Scott Brick' },
    ];

    const metaChain = makeSelectChain('where', metaRows);
    const authorChain = makeSelectChain('orderBy', authorRows);
    const narratorChain = makeSelectChain('orderBy', narratorRows);
    const db = {
      select: vi.fn().mockReturnValueOnce(metaChain).mockReturnValueOnce(authorChain).mockReturnValueOnce(narratorChain),
    };

    const repo = new BookRepository(db as never);

    const result = await repo.findPatternMetadataByBookIds([10, 11]);

    expect(result).toEqual([
      {
        ...metaRows[0],
        authors: ['Frank Herbert', 'Coauthor'],
        narrators: ['Simon Vance', 'Scott Brick'],
      },
      {
        ...metaRows[1],
        authors: ['Dan Simmons'],
        narrators: [],
      },
    ]);
  });

  it('returns empty search results quickly when no library ids are given', async () => {
    const db = {
      select: vi.fn(),
      selectDistinct: vi.fn(),
    };
    const repo = new BookRepository(db as never);

    const result = await repo.searchAcrossLibraries([], 'dune', 10);

    expect(result).toEqual([]);
    expect(db.select).not.toHaveBeenCalled();
  });

  it('includes accent-insensitive subtitle matches in library-scoped global search', async () => {
    const distinctChain = {
      from: vi.fn(),
      innerJoin: vi.fn(),
      where: vi.fn(),
      as: vi.fn().mockReturnValue({ bookId: sql`1` }),
    };
    distinctChain.from.mockReturnValue(distinctChain);
    distinctChain.innerJoin.mockReturnValue(distinctChain);
    distinctChain.where.mockReturnValue(distinctChain);

    const mainChain = makeSelectChain('limit', []);
    const db = {
      selectDistinct: vi.fn().mockReturnValue(distinctChain),
      select: vi.fn().mockReturnValue(mainChain),
    };
    const repo = new BookRepository(db as never);

    await expect(repo.searchAcrossLibraries([7], 'Singapore', 10)).resolves.toEqual([]);

    const query = new PgDialect().sqlToQuery(mainChain.where.mock.calls[0]![0]);
    expect(query.sql).toContain('public.bookorbit_unaccent("book_metadata"."subtitle") ILIKE');
    expect(query.sql).toContain('"books"."library_id" in');
    expect(query.params).toContain('%Singapore%');
    expect(query.params).toContain(7);
    expect(mainChain.limit).toHaveBeenCalledWith(10);
  });

  it('combines title results with author names and unique formats', async () => {
    const rows = [
      { id: 10, title: 'Dune', seriesName: 'Dune', libraryId: 7, libraryName: 'Main' },
      { id: 11, title: 'Hyperion', seriesName: null, libraryId: 7, libraryName: 'Main' },
    ];
    const authorRows = [
      { bookId: 10, name: 'Frank Herbert' },
      { bookId: 10, name: 'F. Herbert' },
      { bookId: 11, name: 'Dan Simmons' },
    ];
    const formatRows = [
      { bookId: 10, format: 'epub' },
      { bookId: 10, format: 'epub' },
      { bookId: 10, format: 'pdf' },
      { bookId: 11, format: null },
    ];

    const distinctChain = {
      from: vi.fn(),
      innerJoin: vi.fn(),
      where: vi.fn(),
      as: vi.fn().mockReturnValue({}),
    };
    distinctChain.from.mockReturnValue(distinctChain);
    distinctChain.innerJoin.mockReturnValue(distinctChain);
    distinctChain.where.mockReturnValue(distinctChain);

    const mainChain = makeSelectChain('limit', rows);
    const authorChain = makeSelectChain('orderBy', authorRows);
    const formatChain = makeSelectChain('where', formatRows);

    const db = {
      selectDistinct: vi.fn().mockReturnValue(distinctChain),
      select: vi.fn().mockReturnValueOnce(mainChain).mockReturnValueOnce(authorChain).mockReturnValueOnce(formatChain),
    };

    const repo = new BookRepository(db as never);

    const result = await repo.searchAcrossLibraries([7], 'du', 20);

    expect(result).toEqual([
      {
        id: 10,
        title: 'Dune',
        seriesName: 'Dune',
        authors: ['Frank Herbert', 'F. Herbert'],
        libraryId: 7,
        libraryName: 'Main',
        updatedAt: null,
        formats: ['epub', 'pdf'],
      },
      {
        id: 11,
        title: 'Hyperion',
        seriesName: null,
        authors: ['Dan Simmons'],
        libraryId: 7,
        libraryName: 'Main',
        updatedAt: null,
        formats: [],
      },
    ]);
  });

  it('converts count totals to a number', async () => {
    const countChain = makeSelectChain('where', [{ total: '42' }]);
    const db = {
      select: vi.fn().mockReturnValue(countChain),
    };
    const repo = new BookRepository(db as never);

    const total = await repo.countWhere(undefined as never);

    expect(total).toBe(42);
  });

  it('counts books and works over the same visible rows', async () => {
    const countsChain = makeSelectChain('where', [{ bookCount: 42, workCount: 37 }]);
    const db = { select: vi.fn().mockReturnValue(countsChain) };
    const repo = new BookRepository(db as never);

    await expect(repo.countBooksAndWorks(undefined)).resolves.toEqual({ bookCount: 42, workCount: 37 });
    expect(db.select).toHaveBeenCalledWith(expect.objectContaining({ workCount: workCountSql }));
    expect(countsChain.leftJoin).toHaveBeenCalledWith(bookLinks, expect.anything());
  });

  it('countFormatFacets counts distinct visible books per requested format through an aliased file join', async () => {
    const db = {
      execute: vi.fn().mockResolvedValue({
        rows: [
          { format: 'epub', count: '7', work_count: 6 },
          { format: 'pdf', count: 3, work_count: 3 },
        ],
      }),
    };
    const repo = new BookRepository(db as never);

    const result = await repo.countFormatFacets(sql`${bookMetadata.title} is not null`, ['epub', 'pdf']);

    const query = new PgDialect().sqlToQuery(db.execute.mock.calls[0]![0]);
    const normalized = query.sql.replace(/\s+/g, ' ');
    expect(normalized).toContain('count(DISTINCT "books"."id")');
    expect(normalized).toContain('LEFT JOIN "book_metadata" ON "book_metadata"."book_id" = "books"."id"');
    expect(normalized).toContain('LEFT JOIN "book_links" ON "book_links"."book_id" = "books"."id"');
    expect(normalized).toContain('INNER JOIN "book_files" AS facet_file ON facet_file.book_id = "books"."id"');
    expect(normalized).toContain('CROSS JOIN LATERAL');
    expect(normalized).toContain("facet_file.format = 'epub' AND facet_file.media_overlay_available = true");
    expect(normalized).toContain("facet_file.format = 'epub' AND facet_file.media_overlay_available = false");
    expect(normalized).toContain('"book_metadata"."title" is not null');
    expect(normalized).toContain('"books"."status" <>');
    expect(normalized).toContain('facet_key.format IN ($4, $5)');
    expect(normalized).toContain('GROUP BY facet_key.format');
    expect(query.params).toEqual(['epub:readalong', 'epub:plain', 'processing', 'epub', 'pdf']);
    expect(result).toEqual([
      { format: 'epub', count: 7, workCount: 6 },
      { format: 'pdf', count: 3, workCount: 3 },
    ]);
  });

  it('countFormatFacets skips the query when no formats are requested', async () => {
    const db = { execute: vi.fn() };
    const repo = new BookRepository(db as never);

    await expect(repo.countFormatFacets(undefined, [])).resolves.toEqual([]);
    expect(db.execute).not.toHaveBeenCalled();
  });

  it('returns empty file lists without querying when bookIds are empty', async () => {
    const db = {
      select: vi.fn(),
    };
    const repo = new BookRepository(db as never);

    await expect(repo.findPrimaryFilesByBookIds([])).resolves.toEqual([]);
    await expect(repo.findAllFilesByBookIds([])).resolves.toEqual([]);
    expect(db.select).not.toHaveBeenCalled();
  });

  it('names the client only on a write that moves the text position', async () => {
    const onConflictDoUpdate = vi.fn().mockResolvedValue(undefined);
    const values = vi.fn().mockReturnValue({ onConflictDoUpdate });
    const db = { insert: vi.fn().mockReturnValue({ values }), delete: vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue(undefined) }) };
    const repo = new BookRepository(db as never);
    const save = (textUpdatedAt: Date | null, savedFrom?: string | null) =>
      repo.upsertProgress(5, 9, null, null, 80, 1, null, null, null, null, null, null, null, null, textUpdatedAt, undefined, savedFrom);
    const written = () => onConflictDoUpdate.mock.lastCall![0].set as Record<string, unknown>;

    await save(new Date(), 'iPhone');
    expect(written()).toMatchObject({ savedFrom: 'iPhone' });
    await save(new Date());
    expect(written()).toMatchObject({ savedFrom: null });
    await save(null, 'iPhone');
    expect(written()).not.toHaveProperty('savedFrom');
  });

  it('upserts reading progress with an idempotent conflict update', async () => {
    const onConflictDoUpdate = vi.fn().mockResolvedValue(undefined);
    const values = vi.fn().mockReturnValue({ onConflictDoUpdate });
    const insert = vi.fn().mockReturnValue({ values });
    const resetWhere = vi.fn().mockResolvedValue(undefined);
    const del = vi.fn().mockReturnValue({ where: resetWhere });
    const db = { insert, delete: del };
    const repo = new BookRepository(db as never);

    await repo.upsertProgress(
      5,
      9,
      'epubcfi(/6/2)',
      7,
      80,
      null,
      'OPS/ch1.xhtml#s1',
      3,
      'OEBPS/ch1.xhtml',
      'KoboSpan',
      'kobo.25.1',
      25,
      '/body/DocFragment[2]/body/p[1]/text()[1].0',
    );

    expect(insert).toHaveBeenCalledTimes(1);
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 5,
        bookFileId: 9,
        cfi: 'epubcfi(/6/2)',
        pageNumber: 7,
        percentage: 80,
        mediaOverlayFragment: 'OPS/ch1.xhtml#s1',
        mediaOverlaySectionIndex: 3,
        koboLocationSource: 'OEBPS/ch1.xhtml',
        koboLocationType: 'KoboSpan',
        koboLocationValue: 'kobo.25.1',
        koboContentSourceProgressPercent: 25,
        koreaderProgress: '/body/DocFragment[2]/body/p[1]/text()[1].0',
      }),
    );
    expect(onConflictDoUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        target: expect.any(Array),
        set: expect.objectContaining({
          cfi: 'epubcfi(/6/2)',
          pageNumber: 7,
          percentage: 80,
          koboLocationSource: 'OEBPS/ch1.xhtml',
          koboLocationType: 'KoboSpan',
          koboLocationValue: 'kobo.25.1',
          koboContentSourceProgressPercent: 25,
          koreaderProgress: '/body/DocFragment[2]/body/p[1]/text()[1].0',
        }),
      }),
    );
  });

  it.each(['epub', 'kepub'])('syncs primary %s progress into Kobo reading state and marks snapshot row pending', async (format) => {
    const insertChain = makeInsertChain();
    const db = {
      select: vi
        .fn()
        .mockReturnValueOnce(makeSelectChain('limit', [{ bookId: 10, primaryFileId: 9, format, markAsFinishedPercentComplete: 98 }]))
        .mockReturnValueOnce(
          makeSelectChain('limit', [
            {
              entitlementId: '10',
              createdAtKobo: '2026-01-01T00:00:00.000Z',
              currentBookmark: {
                LastModified: '2026-01-01T00:00:00.000Z',
                Location: { Source: 'old.xhtml', Type: 'KoboSpan', Value: 'kobo.1.1' },
                ProgressPercent: 20,
                ContentSourceProgressPercent: 2,
                ChapterProgress: 2,
              },
              statistics: { LastModified: '2026-01-01T00:00:00.000Z' },
              statusInfo: { LastModified: '2026-01-01T00:00:00.000Z', TimesStartedReading: 1 },
            },
          ]),
        ),
      insert: vi.fn().mockReturnValue(insertChain),
      execute: vi.fn().mockResolvedValue({ rows: [] }),
    };
    const repo = new BookRepository(db as never);

    await expect(repo.syncKoboReadingStateFromProgress(5, 9, 80, 'OEBPS/ch14.xhtml', 'KoboSpan', 'kobo.25.1', 33.5)).resolves.toBe(true);

    expect(insertChain.values).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 5,
        bookId: 10,
        entitlementId: '10',
        createdAtKobo: '2026-01-01T00:00:00.000Z',
        currentBookmark: expect.objectContaining({
          LastModified: expect.any(String),
          ProgressPercent: 80,
          ContentSourceProgressPercent: 33.5,
          ChapterProgress: 2,
          Location: { Source: 'OEBPS/ch14.xhtml', Type: 'KoboSpan', Value: 'kobo.25.1' },
        }),
        statusInfo: expect.objectContaining({
          TimesStartedReading: 1,
          Status: 'Reading',
        }),
      }),
    );
    expect(insertChain.onConflictDoUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        target: expect.any(Array),
        set: expect.objectContaining({
          currentBookmark: expect.objectContaining({
            LastModified: expect.any(String),
            ProgressPercent: 80,
            ContentSourceProgressPercent: 33.5,
            ChapterProgress: 2,
            Location: { Source: 'OEBPS/ch14.xhtml', Type: 'KoboSpan', Value: 'kobo.25.1' },
          }),
          statusInfo: expect.objectContaining({ Status: 'Reading' }),
        }),
      }),
    );
    expect(db.execute).toHaveBeenCalledTimes(1);
  });

  it('clears stale Kobo source-level percent while preserving device bookmark fields', async () => {
    const insertChain = makeInsertChain();
    const db = {
      select: vi
        .fn()
        .mockReturnValueOnce(makeSelectChain('limit', [{ bookId: 10, primaryFileId: 9, format: 'epub', markAsFinishedPercentComplete: 98 }]))
        .mockReturnValueOnce(
          makeSelectChain('limit', [
            {
              entitlementId: '10',
              createdAtKobo: '2026-01-01T00:00:00.000Z',
              currentBookmark: {
                LastModified: '2026-01-01T00:00:00.000Z',
                Location: { Source: 'old.xhtml', Type: 'KoboSpan', Value: 'kobo.1.1' },
                ProgressPercent: 20,
                ContentSourceProgressPercent: 2,
                ChapterProgress: 2,
              },
              statistics: { LastModified: '2026-01-01T00:00:00.000Z' },
              statusInfo: { LastModified: '2026-01-01T00:00:00.000Z' },
            },
          ]),
        ),
      insert: vi.fn().mockReturnValue(insertChain),
      execute: vi.fn().mockResolvedValue({ rows: [] }),
    };
    const repo = new BookRepository(db as never);

    await expect(repo.syncKoboReadingStateFromProgress(5, 9, 80, 'OEBPS/ch14.xhtml', 'KoboSpan', 'kobo.25.1', null)).resolves.toBe(true);

    const insertedBookmark = insertChain.values.mock.calls[0][0].currentBookmark;
    expect(insertedBookmark).toEqual(
      expect.objectContaining({
        LastModified: expect.any(String),
        ProgressPercent: 80,
        ChapterProgress: 2,
        Location: { Source: 'OEBPS/ch14.xhtml', Type: 'KoboSpan', Value: 'kobo.25.1' },
      }),
    );
    expect(insertedBookmark).not.toHaveProperty('ContentSourceProgressPercent');
  });

  // Keeping the device Location while the percent moves ships a bookmark that contradicts
  // itself, and the device resumes from Location: it opens at the stale spot and pushes that
  // percent back. The reading-state pull path re-adds a Location whenever it can convert the cfi.
  it('drops the stale device Location when percent-only progress advances past it', async () => {
    const insertChain = makeInsertChain();
    const existingState = {
      entitlementId: 'ent-1',
      createdAtKobo: '2026-06-01T00:00:00.000Z',
      currentBookmark: {
        ProgressPercent: 40,
        ContentSourceProgressPercent: 61,
        ChapterProgress: 3,
        Location: { Source: 'OEBPS/old.xhtml', Type: 'KoboSpan', Value: 'kobo.5.1' },
      },
      statistics: null,
      statusInfo: null,
    };
    const db = {
      select: vi
        .fn()
        .mockReturnValueOnce(makeSelectChain('limit', [{ bookId: 10, primaryFileId: 9, format: 'epub', markAsFinishedPercentComplete: 98 }]))
        .mockReturnValueOnce(makeSelectChain('limit', [existingState])),
      insert: vi.fn().mockReturnValue(insertChain),
      execute: vi.fn().mockResolvedValue({ rows: [] }),
    };
    const repo = new BookRepository(db as never);

    await expect(repo.syncKoboReadingStateFromProgress(5, 9, 80, 'OEBPS/ch14.xhtml', null, null, 33.5)).resolves.toBe(true);

    expect(db.insert).toHaveBeenCalledTimes(1);
    const inserted = insertChain.values.mock.calls[0][0] as { currentBookmark: Record<string, unknown> };
    expect(inserted.currentBookmark.ProgressPercent).toBe(80);
    expect(inserted.currentBookmark).not.toHaveProperty('Location');
    expect(inserted.currentBookmark).not.toHaveProperty('ContentSourceProgressPercent');
    expect(inserted.currentBookmark.ChapterProgress).toBe(3);
    const updated = insertChain.onConflictDoUpdate.mock.calls[0][0] as { set: { currentBookmark: Record<string, unknown> } };
    expect(updated.set.currentBookmark).not.toHaveProperty('Location');
    expect(db.execute).toHaveBeenCalled();
  });

  // A Kobo clock running ahead is stored verbatim from the device push. A hub write stamped at
  // wall-clock time lands behind it, loses the device conflict check, and never reaches the reader.
  it('stamps the reading state past device timestamps sitting in the future', async () => {
    const insertChain = makeInsertChain();
    const future = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const existingState = {
      entitlementId: 'ent-1',
      createdAtKobo: '2026-06-01T00:00:00.000Z',
      lastModifiedKobo: future,
      priorityTimestamp: future,
      currentBookmark: { ProgressPercent: 40, LastModified: future },
      statistics: null,
      statusInfo: { LastModified: future, Status: 'Reading' },
    };
    const db = {
      select: vi
        .fn()
        .mockReturnValueOnce(makeSelectChain('limit', [{ bookId: 10, primaryFileId: 9, format: 'epub', markAsFinishedPercentComplete: 98 }]))
        .mockReturnValueOnce(makeSelectChain('limit', [existingState])),
      insert: vi.fn().mockReturnValue(insertChain),
      execute: vi.fn().mockResolvedValue({ rows: [] }),
    };
    const repo = new BookRepository(db as never);

    await expect(repo.syncKoboReadingStateFromProgress(5, 9, 80, null, null, null, null)).resolves.toBe(true);

    const inserted = insertChain.values.mock.calls[0][0] as {
      lastModifiedKobo: string;
      priorityTimestamp: string;
      currentBookmark: { LastModified: string };
      statusInfo: { LastModified: string };
    };
    const futureMs = new Date(future).getTime();
    expect(new Date(inserted.lastModifiedKobo).getTime()).toBeGreaterThan(futureMs);
    expect(new Date(inserted.priorityTimestamp).getTime()).toBeGreaterThan(futureMs);
    expect(new Date(inserted.currentBookmark.LastModified).getTime()).toBeGreaterThan(futureMs);
    expect(new Date(inserted.statusInfo.LastModified).getTime()).toBeGreaterThan(futureMs);
  });

  it('stamps the reading state at wall-clock time when no stored timestamp is ahead of it', async () => {
    const insertChain = makeInsertChain();
    const before = Date.now();
    const db = {
      select: vi
        .fn()
        .mockReturnValueOnce(makeSelectChain('limit', [{ bookId: 10, primaryFileId: 9, format: 'epub', markAsFinishedPercentComplete: 98 }]))
        .mockReturnValueOnce(
          makeSelectChain('limit', [
            {
              entitlementId: 'ent-1',
              createdAtKobo: '2026-06-01T00:00:00.000Z',
              lastModifiedKobo: '2026-06-01T00:00:00.000Z',
              priorityTimestamp: '2026-06-01T00:00:00.000Z',
              currentBookmark: { ProgressPercent: 40, LastModified: '2026-06-01T00:00:00.000Z' },
              statistics: null,
              statusInfo: null,
            },
          ]),
        ),
      insert: vi.fn().mockReturnValue(insertChain),
      execute: vi.fn().mockResolvedValue({ rows: [] }),
    };
    const repo = new BookRepository(db as never);

    await repo.syncKoboReadingStateFromProgress(5, 9, 80, null, null, null, null);

    const inserted = insertChain.values.mock.calls[0][0] as { lastModifiedKobo: string };
    const stampedMs = new Date(inserted.lastModifiedKobo).getTime();
    expect(stampedMs).toBeGreaterThanOrEqual(before);
    expect(stampedMs).toBeLessThanOrEqual(Date.now());
  });

  it('skips the percent-only Kobo reading state write when the bookmark percent is current', async () => {
    const existingState = {
      entitlementId: 'ent-1',
      createdAtKobo: '2026-06-01T00:00:00.000Z',
      currentBookmark: { ProgressPercent: 80 },
      statistics: null,
      statusInfo: null,
    };
    const db = {
      select: vi
        .fn()
        .mockReturnValueOnce(makeSelectChain('limit', [{ bookId: 10, primaryFileId: 9, format: 'epub', markAsFinishedPercentComplete: 98 }]))
        .mockReturnValueOnce(makeSelectChain('limit', [existingState])),
      insert: vi.fn(),
      execute: vi.fn(),
    };
    const repo = new BookRepository(db as never);

    await expect(repo.syncKoboReadingStateFromProgress(5, 9, 80, null, null, null, null)).resolves.toBe(true);

    expect(db.insert).not.toHaveBeenCalled();
    expect(db.execute).not.toHaveBeenCalled();
  });

  it('does not sync Kobo reading state for non-primary EPUB files', async () => {
    const db = {
      select: vi
        .fn()
        .mockReturnValueOnce(makeSelectChain('limit', [{ bookId: 10, primaryFileId: 99, format: 'epub', markAsFinishedPercentComplete: 98 }])),
      insert: vi.fn(),
      execute: vi.fn(),
    };
    const repo = new BookRepository(db as never);

    await expect(repo.syncKoboReadingStateFromProgress(5, 9, 80)).resolves.toBe(false);

    expect(db.insert).not.toHaveBeenCalled();
    expect(db.execute).not.toHaveBeenCalled();
  });

  describe('Kobo status derived from the library finished threshold', () => {
    async function syncStatusFor(percentage: number, markAsFinishedPercentComplete: unknown): Promise<string> {
      const insertChain = makeInsertChain();
      const db = {
        select: vi
          .fn()
          .mockReturnValueOnce(makeSelectChain('limit', [{ bookId: 10, primaryFileId: 9, format: 'epub', markAsFinishedPercentComplete }]))
          .mockReturnValueOnce(makeSelectChain('limit', [])),
        insert: vi.fn().mockReturnValue(insertChain),
        execute: vi.fn().mockResolvedValue({ rows: [] }),
      };

      await new BookRepository(db as never).syncKoboReadingStateFromProgress(5, 9, percentage);

      return (insertChain.values.mock.calls[0][0] as { statusInfo: { Status: string } }).statusInfo.Status;
    }

    it.each([
      { percentage: 0, threshold: 98, expected: 'ReadyToRead' },
      { percentage: 40, threshold: 98, expected: 'Reading' },
      { percentage: 97.5, threshold: 98, expected: 'Reading' },
      { percentage: 98, threshold: 98, expected: 'Finished' },
      { percentage: 100, threshold: 98, expected: 'Finished' },
      { percentage: 95, threshold: 95, expected: 'Finished' },
      { percentage: 99, threshold: 100, expected: 'Reading' },
      { percentage: 99.94, threshold: 99.95, expected: 'Reading' },
      { percentage: Math.fround(99.95), threshold: 99.95, expected: 'Finished' },
      { percentage: 99.999995, threshold: 100, expected: 'Reading' },
    ])('reports $expected at $percentage% with a $threshold% threshold', async ({ percentage, threshold, expected }) => {
      await expect(syncStatusFor(percentage, threshold)).resolves.toBe(expected);
    });

    it('never reports an unread book as finished when the threshold is zero', async () => {
      await expect(syncStatusFor(0, 0)).resolves.toBe('ReadyToRead');
    });

    it('requires full completion when the threshold is unusable', async () => {
      await expect(syncStatusFor(98, null)).resolves.toBe('Reading');
      await expect(syncStatusFor(100, null)).resolves.toBe('Finished');
    });
  });

  it('reads whether Kobo two-way progress sync is enabled', async () => {
    const db = {
      select: vi
        .fn()
        .mockReturnValueOnce(makeSelectChain('limit', [{ twoWayProgressSync: true }]))
        .mockReturnValueOnce(makeSelectChain('limit', [])),
    };
    const repo = new BookRepository(db as never);

    await expect(repo.isKoboTwoWayProgressSyncEnabled(5)).resolves.toBe(true);
    await expect(repo.isKoboTwoWayProgressSyncEnabled(6)).resolves.toBe(false);
  });

  function makeClearProgressDb(file: { bookId: number; primaryFileId: number } | undefined, koboState: Record<string, unknown> | undefined) {
    const deleted: unknown[] = [];
    const inserted: unknown[] = [];
    const updated: unknown[] = [];
    const executed: unknown[] = [];

    const del = vi.fn().mockImplementation((table: unknown) => ({
      where: vi.fn().mockImplementation(() => {
        deleted.push(table);
        return Promise.resolve(undefined);
      }),
    }));
    // Recorded at values() so it captures both a plain insert and a chained upsert.
    const insert = vi.fn().mockImplementation((table: unknown) => ({
      values: vi.fn().mockImplementation((rows: unknown) => {
        inserted.push({ table, rows });
        return Object.assign(Promise.resolve(undefined), {
          onConflictDoUpdate: vi.fn().mockResolvedValue(undefined),
          onConflictDoNothing: vi.fn().mockResolvedValue(undefined),
        });
      }),
    }));
    const update = vi.fn().mockImplementation((table: unknown) => ({
      set: vi.fn().mockImplementation((patch: unknown) => ({
        where: vi.fn().mockImplementation(() => {
          updated.push({ table, patch });
          return Promise.resolve(undefined);
        }),
      })),
    }));
    const execute = vi.fn().mockImplementation((statement: unknown) => {
      executed.push(statement);
      return Promise.resolve(undefined);
    });

    // clearFileProgress looks the file up outside the transaction; inside it, the Kobo reset
    // reads the existing reading state and clearBookProgress lists the book's files.
    const select = vi
      .fn()
      .mockImplementation(() => makeSelectChain('limit', koboState ? [koboState] : []))
      .mockImplementationOnce(() => makeSelectChain('limit', file ? [file] : []));

    const tx = {
      delete: del,
      insert,
      update,
      execute,
      select: vi.fn().mockImplementation(() => makeSelectChain('limit', koboState ? [koboState] : [])),
    };
    const db = {
      select,
      delete: del,
      insert,
      update,
      execute,
      transaction: vi.fn().mockImplementation(async (cb: (t: unknown) => Promise<void>) => cb(tx)),
    };
    return { db, tx, deleted, inserted, updated, executed };
  }

  it('clears reading, audio and KOReader device rows for a file id and records the reset', async () => {
    const { db, deleted, inserted } = makeClearProgressDb({ bookId: 3, primaryFileId: 99 }, undefined);
    const repo = new BookRepository(db as never);

    await repo.clearFileProgress(7, 99);

    expect(deleted).toEqual([readingProgress, audiobookProgress, koreaderDeviceProgress, koreaderProgressResets]);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toEqual({ table: koreaderProgressResets, rows: [{ userId: 7, bookFileId: 99 }] });
  });

  it('leaves the Kobo bookmark alone when the cleared file is not the book primary', async () => {
    const { db, updated } = makeClearProgressDb({ bookId: 3, primaryFileId: 42 }, { lastModifiedKobo: '2026-01-01T00:00:00Z' });
    const repo = new BookRepository(db as never);

    await repo.clearFileProgress(7, 99);

    expect(updated).toEqual([]);
  });

  it('winds the Kobo bookmark back to the start when the primary file is cleared', async () => {
    const { db, updated, executed } = makeClearProgressDb({ bookId: 3, primaryFileId: 99 }, { lastModifiedKobo: '2026-01-01T00:00:00Z' });
    const repo = new BookRepository(db as never);

    await repo.clearFileProgress(7, 99);

    expect(updated).toHaveLength(1);
    const patch = (updated[0] as { patch: Record<string, unknown> }).patch;
    expect(patch.currentBookmark).toEqual(expect.objectContaining({ ProgressPercent: 0 }));
    expect(patch.statusInfo).toEqual(expect.objectContaining({ Status: 'ReadyToRead', TimesStartedReading: 0 }));
    // A Kobo bookmark only wins on a strictly newer timestamp, so the reset has to advance past
    // whatever the device last reported rather than stamping wall clock over it.
    expect(String(patch.lastModifiedKobo) > '2026-01-01T00:00:00Z').toBe(true);
    expect(executed).toHaveLength(1);
  });

  it('records a reset for every file of a book', async () => {
    const { db, inserted, deleted } = makeClearProgressDb(undefined, undefined);
    const repo = new BookRepository(db as never);
    db.transaction = vi.fn().mockImplementation(async (cb: (t: unknown) => Promise<void>) =>
      cb({
        ...db,
        select: vi
          .fn()
          .mockImplementation(() => makeSelectChain('limit', []))
          .mockImplementationOnce(() => makeSelectChain('where', [{ id: 11 }, { id: 12 }])),
      }),
    ) as never;

    await repo.clearBookProgress(7, 3);

    expect(deleted).toEqual([readingProgress, audiobookProgress, koreaderDeviceProgress, koreaderProgressResets]);
    expect(inserted).toEqual([
      {
        table: koreaderProgressResets,
        rows: [
          { userId: 7, bookFileId: 11 },
          { userId: 7, bookFileId: 12 },
        ],
      },
    ]);
  });

  it('retires a pending reset when the web reader writes progress back', async () => {
    const onConflictDoUpdate = vi.fn().mockResolvedValue(undefined);
    const insert = vi.fn().mockReturnValue({ values: vi.fn().mockReturnValue({ onConflictDoUpdate }) });
    const resetWhere = vi.fn().mockResolvedValue(undefined);
    const del = vi.fn().mockReturnValue({ where: resetWhere });
    const repo = new BookRepository({ insert, delete: del } as never);

    await repo.upsertProgress(5, 9, 'epubcfi(/6/2)', null, 40);

    expect(del).toHaveBeenCalledWith(koreaderProgressResets);
    expect(resetWhere).toHaveBeenCalledTimes(1);
  });

  describe('temporal jump buckets', () => {
    const dialect = new PgDialect();

    it('maps bounded temporal groups and the unknown tail without a full row sort', async () => {
      const execute = vi.fn().mockResolvedValue({
        rows: [
          { bucket: '2026-07', item_index: 0, total: 100_000, is_unknown: false, unit: 'month', step: 1 },
          { bucket: '__unknown__', item_index: 99_900, total: 100_000, is_unknown: true, unit: 'month', step: 1 },
        ],
      });
      const repo = new BookRepository({ execute } as never);

      const result = await repo.findTemporalJumpBuckets({
        where: undefined,
        field: 'addedAt',
        direction: 'desc',
        precision: 'date',
        userId: 7,
        timeZone: 'America/Denver',
        maxBuckets: 24,
      });

      expect(result).toEqual({
        buckets: [
          { key: '2026-07', label: '2026-07', index: 0 },
          { key: '__unknown__', label: '__unknown__', index: 99_900, isUnknown: true },
        ],
        total: 100_000,
        kind: 'temporal',
        granularity: { unit: 'month', step: 1 },
      });
      const query = dialect.sqlToQuery(execute.mock.calls[0]![0]).sql;
      expect(query).toContain('temporal_rows AS MATERIALIZED');
      expect(query).toContain('known_capacity');
      expect(query).toContain('ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING');
      expect(query).not.toContain('ROW_NUMBER()');
    });

    it('reads each book last read from one grouped row set before collapsing series', async () => {
      const execute = vi.fn().mockResolvedValue({ rows: [] });
      const repo = new BookRepository({ execute } as never);

      await repo.findTemporalJumpBucketsCollapsed({
        where: undefined,
        field: 'lastReadAt',
        direction: 'asc',
        precision: 'date',
        userId: 9,
        timeZone: 'UTC',
        maxBuckets: 32,
      });

      const query = dialect.sqlToQuery(execute.mock.calls[0]![0]).sql;
      expect(query).toContain('max(rs.started_at)');
      expect(query).toContain('max(rp.last_read_at)');
      expect(query).not.toContain('rp.updated_at');
      expect(query).toContain('SELECT ap.book_id, least(ap.captured_at, ap.updated_at) FROM audiobook_progress ap');
      expect(query).toContain('GROUP BY reads.book_id');
      expect(query).toContain('book_last_read.last_read_at AS rail_temporal_value');
      expect(query).toContain('timezone($');
      expect(query).not.toContain('ORDER BY rs.started_at DESC LIMIT 1');
      expect(query).toContain('base_rows AS MATERIALIZED');
      expect(query).toContain('representatives AS');
      expect(query).not.toContain('SELECT max(rp.updated_at)');
    });
  });

  describe('discrete jump buckets', () => {
    const dialect = new PgDialect();

    it('maps bounded categorical groups and unknown values', async () => {
      const execute = vi.fn().mockResolvedValue({
        rows: [
          { bucket: 'en', item_index: 0, total: 100_000, is_unknown: false },
          { bucket: '__unknown__', item_index: 90_000, total: 100_000, is_unknown: true },
        ],
      });
      const repo = new BookRepository({ execute } as never);

      const result = await repo.findJumpBuckets({
        where: undefined,
        field: 'language',
        kind: 'category',
        userId: 7,
        maxBuckets: 24,
        orderBy: [sql`book_metadata.language ASC NULLS LAST`],
      });

      expect(result).toEqual({
        buckets: [
          { key: 'en', label: 'en', index: 0 },
          { key: '__unknown__', label: '__unknown__', index: 90_000, isUnknown: true },
        ],
        total: 100_000,
        kind: 'category',
        granularity: null,
      });
      const query = dialect.sqlToQuery(execute.mock.calls[0]![0]).sql;
      expect(query).toContain('ordered AS MATERIALIZED');
      expect(query).toContain('bucket_count');
      expect(query).toContain('LIMIT');
    });

    it('joins primary formats and per-user statuses once instead of correlating each row', async () => {
      const execute = vi.fn().mockResolvedValue({ rows: [] });
      const repo = new BookRepository({ execute } as never);

      await repo.findJumpBuckets({
        where: undefined,
        field: 'format',
        kind: 'category',
        userId: 9,
        maxBuckets: 32,
        orderBy: [sql`books.id ASC`],
      });
      const formatQuery = dialect.sqlToQuery(execute.mock.calls[0]![0]).sql;
      expect(formatQuery).toContain('LEFT JOIN "book_files" rail_primary_file');
      expect(formatQuery).not.toContain('SELECT bf.format');

      await repo.findJumpBuckets({
        where: undefined,
        field: 'readStatus',
        kind: 'category',
        userId: 9,
        maxBuckets: 32,
        orderBy: [sql`books.id ASC`],
      });
      const statusQuery = dialect.sqlToQuery(execute.mock.calls[1]![0]).sql;
      expect(statusQuery).toContain('LEFT JOIN "user_book_status" rail_ubs');
      expect(statusQuery).toContain('rail_ubs.user_id =');
      expect(statusQuery).not.toContain('SELECT ubs.status');
    });

    it('carries categorical values through the collapsed representative query', async () => {
      const execute = vi.fn().mockResolvedValue({ rows: [] });
      const repo = new BookRepository({ execute } as never);

      await repo.findJumpBucketsCollapsed({
        where: undefined,
        field: 'readStatus',
        kind: 'category',
        sort: [{ field: 'readStatus', dir: 'asc' }],
        userId: 9,
        maxBuckets: 32,
      });

      const query = dialect.sqlToQuery(execute.mock.calls[0]![0]).sql;
      expect(query).toContain('base_rows AS MATERIALIZED');
      expect(query).toContain("coalesce(rail_ubs.status::text, 'unread') AS rail_discrete_value");
      expect(query).toContain('base.rail_discrete_value');
      expect(query).toContain('r.rail_discrete_value');
    });
  });

  describe('bulkSetRating', () => {
    it('does nothing for an empty book id list', async () => {
      const db = { insert: vi.fn(), transaction: vi.fn() };
      const repo = new BookRepository(db as never);

      await repo.bulkSetRating([], 4, 7);

      expect(db.insert).not.toHaveBeenCalled();
      expect(db.transaction).not.toHaveBeenCalled();
    });

    function ratingDb(insertChain: ReturnType<typeof makeInsertChain>) {
      const tx = { insert: vi.fn().mockReturnValue(insertChain), execute: vi.fn().mockResolvedValue({ rows: [] }) };
      return { tx, db: { transaction: vi.fn((callback: (executor: typeof tx) => Promise<void>) => callback(tx)) } };
    }

    it.each([
      { rating: 4, ratingExact: null, selectedRating: 4 },
      { rating: 4, ratingExact: 3.5, selectedRating: 3.5 },
    ])('stores $selectedRating on each book and its latest finished read', async ({ rating, ratingExact, selectedRating }) => {
      const insertChain = makeInsertChain();
      const { tx, db } = ratingDb(insertChain);
      const repo = new BookRepository(db as never);

      await repo.bulkSetRating([10, 20], selectedRating, 7);

      const readUpdate = new PgDialect().sqlToQuery(tx.execute.mock.calls[0]![0]);
      expect(readUpdate.sql).toContain('update "reading_attempts" set rating = $1, rating_exact = $2');
      expect(readUpdate.sql).toContain('order by ra.book_id, ra.ended_on desc nulls last, ra.id desc');
      expect(readUpdate.params).toEqual([rating, ratingExact, 7, 10, 20]);

      expect(insertChain.values).toHaveBeenCalledWith([
        { userId: 7, bookId: 10, rating, ratingExact, updatedAt: expect.any(Date) },
        { userId: 7, bookId: 20, rating, ratingExact, updatedAt: expect.any(Date) },
      ]);
      expect(insertChain.onConflictDoUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          set: expect.objectContaining({ rating, ratingExact }),
        }),
      );
    });

    it('upserts a null rating tombstone instead of deleting the row', async () => {
      const insertChain = makeInsertChain();
      const { db } = ratingDb(insertChain);
      const repo = new BookRepository(db as never);

      await repo.bulkSetRating([10], null, 7);

      expect(insertChain.values).toHaveBeenCalledWith([{ userId: 7, bookId: 10, rating: null, ratingExact: null, updatedAt: expect.any(Date) }]);
      expect(insertChain.onConflictDoUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          set: expect.objectContaining({ rating: null, ratingExact: null }),
        }),
      );
    });

    it('leaves stored CAWPILE scores alone when stars are set by hand, cleared included', async () => {
      for (const rating of [3, null]) {
        const insertChain = makeInsertChain();
        const { tx, db } = ratingDb(insertChain);
        const repo = new BookRepository(db as never);

        await repo.bulkSetRating([10], rating, 7);

        const set = insertChain.onConflictDoUpdate.mock.calls[0]![0].set as Record<string, unknown>;
        expect(Object.keys(set).filter((key) => key.startsWith('cawpile'))).toEqual([]);
        expect(Object.keys(insertChain.values.mock.calls[0]![0][0] as object).filter((key) => key.startsWith('cawpile'))).toEqual([]);
        expect(new PgDialect().sqlToQuery(tx.execute.mock.calls[0]![0]).sql).not.toContain('cawpile');
      }
    });

    it('stores CAWPILE scores beside the stars on the book and its latest finished read', async () => {
      const insertChain = makeInsertChain();
      const { tx, db } = ratingDb(insertChain);
      const repo = new BookRepository(db as never);

      await repo.bulkSetRating([10], 4, 7, CAWPILE);

      const columns = {
        rating: 4,
        ratingExact: null,
        cawpileVariant: 'fiction',
        cawpileC: 9,
        cawpileA: 8,
        cawpileW: 9,
        cawpileP: 7,
        cawpileI: 8,
        cawpileL: 8,
        cawpileE: 10,
      };
      expect(insertChain.values).toHaveBeenCalledWith([{ userId: 7, bookId: 10, ...columns, updatedAt: expect.any(Date) }]);
      expect(insertChain.onConflictDoUpdate).toHaveBeenCalledWith(expect.objectContaining({ set: { ...columns, updatedAt: expect.any(Date) } }));

      const readUpdate = new PgDialect().sqlToQuery(tx.execute.mock.calls[0]![0]);
      expect(readUpdate.sql).toContain(
        'update "reading_attempts" set rating = $1, rating_exact = $2, cawpile_variant = $3, cawpile_c = $4, cawpile_a = $5, cawpile_w = $6, cawpile_p = $7, cawpile_i = $8, cawpile_l = $9, cawpile_e = $10',
      );
      expect(readUpdate.sql).toContain('order by ra.book_id, ra.ended_on desc nulls last, ra.id desc');
      expect(readUpdate.params).toEqual([4, null, 'fiction', 9, 8, 9, 7, 8, 8, 10, 7, 10]);
    });
  });

  describe('bulkClearCawpile', () => {
    it('does nothing for an empty book id list', async () => {
      const db = { transaction: vi.fn() };

      await new BookRepository(db as never).bulkClearCawpile([], 7);

      expect(db.transaction).not.toHaveBeenCalled();
    });

    it('clears the scores of each book and its latest finished read, leaving stars and updated_at alone', async () => {
      const tx = { execute: vi.fn().mockResolvedValue({ rows: [] }) };
      const db = { transaction: vi.fn((callback: (executor: typeof tx) => Promise<void>) => callback(tx)) };

      await new BookRepository(db as never).bulkClearCawpile([10, 20], 7);

      const dialect = new PgDialect();
      const [book, read] = tx.execute.mock.calls.map(([query]) => dialect.sqlToQuery(query));
      for (const statement of [book!, read!]) {
        expect(statement.sql).toContain(
          'set cawpile_variant = $1, cawpile_c = $2, cawpile_a = $3, cawpile_w = $4, cawpile_p = $5, cawpile_i = $6, cawpile_l = $7, cawpile_e = $8',
        );
        expect(statement.sql).not.toMatch(/\brating\b|rating_exact|updated_at/);
        expect(statement.params.slice(0, 8)).toEqual([null, null, null, null, null, null, null, null]);
      }
      expect(book!.sql).toContain('update "user_book_ratings"');
      expect(book!.sql).toContain('"user_book_ratings"."cawpile_variant" is not null');
      expect(book!.params.slice(8)).toEqual([7, 10, 20]);
      expect(read!.sql).toContain('update "reading_attempts"');
      expect(read!.sql).toContain(`ra.outcome = 'completed' and ra.deleted_at is null`);
      expect(read!.sql).toContain('order by ra.book_id, ra.ended_on desc nulls last, ra.id desc');
      expect(read!.params.slice(8)).toEqual([7, 10, 20]);
    });
  });

  describe('findCawpileByBookAndUser', () => {
    it('answers the stored rating with its one-decimal score, or null when there is none', async () => {
      const columns = { cawpileVariant: 'fiction', cawpileC: 9, cawpileA: 8, cawpileW: 9, cawpileP: 7, cawpileI: 8, cawpileL: 8, cawpileE: 10 };
      const empty = {
        cawpileVariant: null,
        cawpileC: null,
        cawpileA: null,
        cawpileW: null,
        cawpileP: null,
        cawpileI: null,
        cawpileL: null,
        cawpileE: null,
      };
      for (const [rows, expected] of [
        [[columns], { ...CAWPILE, score: 8.4 }],
        [[empty], null],
        [[], null],
      ] as const) {
        const chain = makeSelectChain('limit', rows);
        const repo = new BookRepository({ select: vi.fn().mockReturnValue(chain) } as never);

        await expect(repo.findCawpileByBookAndUser(10, 7)).resolves.toEqual(expected);
      }
    });
  });
});
