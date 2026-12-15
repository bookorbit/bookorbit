import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import { BookmarkRepository } from './bookmark.repository';

function makeRow(overrides?: Record<string, unknown>) {
  return {
    id: 1,
    userId: 10,
    bookId: 5,
    cfi: 'epubcfi(/6/2)',
    title: 'Chapter 1',
    positionSeconds: null,
    origin: 'web',
    devicePos: null,
    pageno: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    deletedAt: null,
    ...overrides,
  };
}

function makeDb() {
  const selectResult = { from: vi.fn() };
  const fromResult = { where: vi.fn() };
  const whereResult = { orderBy: vi.fn(), limit: vi.fn() };
  const orderByResult = { limit: vi.fn() };

  selectResult.from.mockReturnValue(fromResult);
  fromResult.where.mockReturnValue(whereResult);
  whereResult.orderBy.mockResolvedValue([]);
  whereResult.limit.mockResolvedValue([]);
  orderByResult.limit.mockResolvedValue([]);

  const insertResult = { values: vi.fn() };
  const valuesResult = { onConflictDoNothing: vi.fn() };
  const conflictResult = { returning: vi.fn() };
  insertResult.values.mockReturnValue(valuesResult);
  valuesResult.onConflictDoNothing.mockReturnValue(conflictResult);
  conflictResult.returning.mockResolvedValue([]);

  const updateResult = { set: vi.fn() };
  const setResult = { where: vi.fn() };
  const updateWhereResult = { returning: vi.fn() };
  updateResult.set.mockReturnValue(setResult);
  setResult.where.mockReturnValue(updateWhereResult);
  updateWhereResult.returning.mockResolvedValue([]);

  const deleteResult = { where: vi.fn() };
  const deleteWhereResult = { returning: vi.fn() };
  deleteResult.where.mockReturnValue(deleteWhereResult);
  deleteWhereResult.returning.mockResolvedValue([]);

  const db = {
    select: vi.fn().mockReturnValue(selectResult),
    insert: vi.fn().mockReturnValue(insertResult),
    update: vi.fn().mockReturnValue(updateResult),
    delete: vi.fn().mockReturnValue(deleteResult),
    _where: whereResult,
    _orderBy: orderByResult,
    _insert: insertResult,
    _values: valuesResult,
    _conflict: conflictResult,
    _update: updateResult,
    _updateWhere: updateWhereResult,
    _deleteWhere: deleteWhereResult,
  };
  return db;
}

function makeRepository() {
  const db = makeDb();
  const repo = new BookmarkRepository(db as never);
  return { repo, db };
}

describe('BookmarkRepository', () => {
  describe('findByBookId', () => {
    it('queries by book and user and applies deterministic ordering', async () => {
      const { repo, db } = makeRepository();
      const rows = [makeRow(), makeRow({ id: 2 })];
      db._where.orderBy.mockResolvedValue(rows);

      const result = await repo.findByBookId(5, 10);

      expect(result).toEqual(rows);
      expect(db._where.orderBy).toHaveBeenCalled();
    });
  });

  describe('findLiveByLocation', () => {
    it('returns first bookmark for duplicate CFI location', async () => {
      const { repo, db } = makeRepository();
      const row = makeRow();
      db._where.orderBy.mockReturnValue(db._orderBy);
      db._orderBy.limit.mockResolvedValue([row]);

      const result = await repo.findLiveByLocation(10, 5, { cfi: 'epubcfi(/6/2)', positionSeconds: null });

      expect(result).toEqual(row);
      expect(db._orderBy.limit).toHaveBeenCalledWith(1);
    });

    it('returns first bookmark for duplicate audio position', async () => {
      const { repo, db } = makeRepository();
      const row = makeRow({ id: 4, cfi: null, positionSeconds: 93.5 });
      db._where.orderBy.mockReturnValue(db._orderBy);
      db._orderBy.limit.mockResolvedValue([row]);

      const result = await repo.findLiveByLocation(10, 5, { cfi: null, positionSeconds: 93.5 });

      expect(result).toEqual(row);
      expect(db._orderBy.limit).toHaveBeenCalledWith(1);
    });

    it('returns null when no location fields are provided', async () => {
      const { repo, db } = makeRepository();

      const result = await repo.findLiveByLocation(10, 5, { cfi: null, positionSeconds: null });

      expect(result).toBeNull();
      expect(db.select).not.toHaveBeenCalled();
    });

    it('returns null when no duplicate exists', async () => {
      const { repo, db } = makeRepository();
      db._where.orderBy.mockReturnValue(db._orderBy);
      db._orderBy.limit.mockResolvedValue([]);

      const result = await repo.findLiveByLocation(10, 5, { cfi: 'epubcfi(/6/2)', positionSeconds: null });

      expect(result).toBeNull();
    });
  });

  describe('create', () => {
    it('inserts and returns created row', async () => {
      const { repo, db } = makeRepository();
      const row = makeRow({ id: 8, cfi: null, positionSeconds: 15, title: '00:00:15' });
      db._conflict.returning.mockResolvedValue([row]);

      const result = await repo.create(10, 5, { cfi: null, title: '00:00:15', positionSeconds: 15 });

      expect(db._insert.values).toHaveBeenCalledWith({ userId: 10, bookId: 5, bookFileId: null, cfi: null, title: '00:00:15', positionSeconds: 15 });
      expect(db._values.onConflictDoNothing).toHaveBeenCalledTimes(1);
      expect(result).toEqual(row);
    });

    it('returns null when a duplicate insert is ignored by the database', async () => {
      const { repo, db } = makeRepository();
      db._conflict.returning.mockResolvedValue([]);

      const result = await repo.create(10, 5, { cfi: 'epubcfi(/6/2)', title: 'Chapter 1', positionSeconds: null });

      expect(result).toBeNull();
    });
  });

  describe('restoreAtLocation', () => {
    it('clears the tombstone and rewrites the row fields', async () => {
      const { repo, db } = makeRepository();
      const row = makeRow({ deletedAt: null, origin: 'koreader', devicePos: '/body/DocFragment[2]' });
      db._updateWhere.returning.mockResolvedValue([row]);

      const result = await repo.restoreAtLocation(
        10,
        5,
        { cfi: 'epubcfi(/6/2)', positionSeconds: null },
        { title: 'Chapter 1', origin: 'koreader', devicePos: '/body/DocFragment[2]', pageno: 12 },
      );

      expect(db._update.set).toHaveBeenCalledWith({
        title: 'Chapter 1',
        origin: 'koreader',
        bookFileId: null,
        devicePos: '/body/DocFragment[2]',
        pageno: 12,
        deletedAt: null,
      });
      expect(result).toEqual(row);
    });

    it('returns null without querying when the location is empty', async () => {
      const { repo, db } = makeRepository();

      const result = await repo.restoreAtLocation(
        10,
        5,
        { cfi: null, positionSeconds: null },
        { title: 'x', origin: 'web', devicePos: null, pageno: null },
      );

      expect(result).toBeNull();
      expect(db.update).not.toHaveBeenCalled();
    });
  });

  describe('PDF page bookmarks', () => {
    const compile = (call: unknown) => new PgDialect().sqlToQuery(call as SQL);
    const whereOf = (db: ReturnType<typeof makeDb>) => {
      const fromResult = db.select.mock.results[0]!.value.from.mock.results[0]!.value as { where: ReturnType<typeof vi.fn> };
      return compile(fromResult.where.mock.calls[0]![0]);
    };
    const pageRow = (overrides?: Record<string, unknown>) =>
      makeRow({ id: 21, cfi: null, bookFileId: 31, pageIndex: 4, title: 'Page 5', ...overrides });

    it('lists only the live page rows of the user and book, in page order', async () => {
      const { repo, db } = makeRepository();
      const rows = [pageRow(), pageRow({ id: 22, pageIndex: 9 })];
      db._where.orderBy.mockResolvedValue(rows);

      await expect(repo.findPageBookmarks(5, 10)).resolves.toEqual(rows);

      const compiled = whereOf(db);
      expect(compiled.sql).toContain('"bookmarks"."book_id" = $1');
      expect(compiled.sql).toContain('"bookmarks"."user_id" = $2');
      expect(compiled.sql).toContain('"bookmarks"."page_index" is not null');
      expect(compiled.sql).toContain('"bookmarks"."deleted_at" is null');
      expect(compiled.sql).not.toContain('book_file_id');
      expect(compiled.sql).not.toContain('"bookmarks"."cfi"');
      expect(compiled.params).toEqual([5, 10]);
      expect(db._where.orderBy.mock.calls[0]!.map((order) => compile(order).sql)).toEqual([
        '"bookmarks"."page_index" asc',
        '"bookmarks"."created_at" asc',
        '"bookmarks"."id" asc',
      ]);
    });

    it('narrows the list to one file when given one', async () => {
      const { repo, db } = makeRepository();

      await repo.findPageBookmarks(5, 10, 31);

      const compiled = whereOf(db);
      expect(compiled.sql).toContain('"bookmarks"."book_file_id" = $3');
      expect(compiled.sql).toContain('"bookmarks"."page_index" is not null');
      expect(compiled.params).toEqual([5, 10, 31]);
    });

    it('finds the live row on one page of one file for the user and book', async () => {
      const { repo, db } = makeRepository();
      const row = pageRow();
      db._where.orderBy.mockReturnValue(db._orderBy);
      db._orderBy.limit.mockResolvedValue([row]);

      await expect(repo.findLivePage(10, 5, { bookFileId: 31, pageIndex: 4 })).resolves.toEqual(row);

      const compiled = whereOf(db);
      expect(compiled.sql).toContain('"bookmarks"."user_id" = $1');
      expect(compiled.sql).toContain('"bookmarks"."book_id" = $2');
      expect(compiled.sql).toContain('"bookmarks"."book_file_id" = $3');
      expect(compiled.sql).toContain('"bookmarks"."page_index" = $4');
      expect(compiled.sql).toContain('"bookmarks"."deleted_at" is null');
      expect(compiled.params).toEqual([10, 5, 31, 4]);
      expect(db._orderBy.limit).toHaveBeenCalledWith(1);
    });

    it('answers null when no live row holds the page', async () => {
      const { repo, db } = makeRepository();
      db._where.orderBy.mockReturnValue(db._orderBy);
      db._orderBy.limit.mockResolvedValue([]);

      await expect(repo.findLivePage(10, 5, { bookFileId: 31, pageIndex: 4 })).resolves.toBeNull();
    });

    it('inserts a web row with a page and neither a CFI nor a position', async () => {
      const { repo, db } = makeRepository();
      const row = pageRow();
      db._conflict.returning.mockResolvedValue([row]);

      await expect(repo.createPage(10, 5, { bookFileId: 31, pageIndex: 4, title: 'Page 5' })).resolves.toEqual(row);

      expect(db._insert.values).toHaveBeenCalledWith({
        userId: 10,
        bookId: 5,
        bookFileId: 31,
        pageIndex: 4,
        cfi: null,
        positionSeconds: null,
        title: 'Page 5',
      });
      expect(db._values.onConflictDoNothing).toHaveBeenCalledTimes(1);
    });

    it('returns null when the unique index ignores the insert', async () => {
      const { repo, db } = makeRepository();
      db._conflict.returning.mockResolvedValue([]);

      await expect(repo.createPage(10, 5, { bookFileId: 31, pageIndex: 4, title: 'Page 5' })).resolves.toBeNull();
    });

    it('lets edit and delete reach a page row, still scoped to the user, book and a live row', async () => {
      const { repo, db } = makeRepository();
      db._updateWhere.returning.mockResolvedValue([{ id: 21 }]);

      await expect(repo.softDelete(5, 21, 10)).resolves.toBe(true);

      const setResult = db._update.set.mock.results[0]!.value as { where: ReturnType<typeof vi.fn> };
      const compiled = compile(setResult.where.mock.calls[0]![0]);
      expect(compiled.sql).toContain('("bookmarks"."cfi" is not null or "bookmarks"."page_index" is not null)');
      expect(compiled.sql).toContain('"bookmarks"."deleted_at" is null');
      expect(compiled.params).toEqual([21, 5, 10]);
    });

    it('keeps an audio row out of edit and delete: it has neither a CFI nor a page', async () => {
      const { repo, db } = makeRepository();

      await repo.update(5, 99, 10, { note: null });

      const setResult = db._update.set.mock.results[0]!.value as { where: ReturnType<typeof vi.fn> };
      const compiled = compile(setResult.where.mock.calls[0]![0]);
      expect(compiled.sql).not.toContain('position_seconds');
      expect(compiled.sql).toContain('("bookmarks"."cfi" is not null or "bookmarks"."page_index" is not null)');
    });

    it('keeps the default list to CFI rows, so no page row can reach it', async () => {
      const { repo, db } = makeRepository();

      await repo.findByBookId(5, 10);

      const compiled = whereOf(db);
      expect(compiled.sql).toContain('"bookmarks"."cfi" is not null');
      expect(compiled.sql).not.toContain('page_index');
    });
  });

  describe('softDelete', () => {
    it('returns true when a live row was tombstoned', async () => {
      const { repo, db } = makeRepository();
      db._updateWhere.returning.mockResolvedValue([{ id: 1 }]);

      const result = await repo.softDelete(5, 1, 10);

      expect(result).toBe(true);
      expect(db.delete).not.toHaveBeenCalled();
    });

    it('returns false when nothing matched', async () => {
      const { repo, db } = makeRepository();
      db._updateWhere.returning.mockResolvedValue([]);

      const result = await repo.softDelete(5, 999, 10);

      expect(result).toBe(false);
    });
  });

  describe('findLive and update', () => {
    const liveConditionsSql = (call: unknown) => new PgDialect().sqlToQuery(call as SQL);

    it('finds only a live, located bookmark the user owns on that book', async () => {
      const { repo, db } = makeRepository();
      db._where.limit.mockResolvedValue([makeRow()]);

      await expect(repo.findLive(5, 1, 10)).resolves.toEqual(makeRow());

      const fromResult = db.select.mock.results[0].value.from.mock.results[0].value as { where: ReturnType<typeof vi.fn> };
      const compiled = liveConditionsSql(fromResult.where.mock.calls[0][0]);
      expect(compiled.sql).toContain('"bookmarks"."id" = $1');
      expect(compiled.sql).toContain('"bookmarks"."book_id" = $2');
      expect(compiled.sql).toContain('"bookmarks"."user_id" = $3');
      expect(compiled.sql).toContain('("bookmarks"."cfi" is not null or "bookmarks"."page_index" is not null)');
      expect(compiled.sql).toContain('"bookmarks"."deleted_at" is null');
      expect(compiled.params).toEqual([1, 5, 10]);
    });

    it('reaches a live PDF page bookmark with the same ownership checks', async () => {
      const { repo, db } = makeRepository();
      const page = makeRow({ id: 3, cfi: null, bookFileId: 31, pageIndex: 7 });
      db._where.limit.mockResolvedValue([page]);

      await expect(repo.findLive(5, 3, 10)).resolves.toEqual(page);
    });

    it('returns null from findLive when nothing matches', async () => {
      const { repo } = makeRepository();
      await expect(repo.findLive(5, 1, 10)).resolves.toBeNull();
    });

    it('updates the title and note and stamps updatedAt so device exchange can see the change', async () => {
      const { repo, db } = makeRepository();
      const updated = makeRow({ title: 'Renamed', note: 'note' });
      db._updateWhere.returning.mockResolvedValue([updated]);

      await expect(repo.update(5, 1, 10, { title: 'Renamed', note: 'note' })).resolves.toEqual(updated);

      expect(db._update.set).toHaveBeenCalledWith({ title: 'Renamed', note: 'note', updatedAt: expect.any(Date) });
      const setResult = db._update.set.mock.results[0].value as { where: ReturnType<typeof vi.fn> };
      const compiled = liveConditionsSql(setResult.where.mock.calls[0][0]);
      expect(compiled.sql).toContain('"bookmarks"."deleted_at" is null');
      expect(compiled.params).toEqual([1, 5, 10]);
    });

    it.each([
      ['captureSourceFile', (repo: BookmarkRepository) => repo.captureSourceFile(10, 1, 'epubcfi(/6/2)', 77)],
      ['captureSourceFileById', (repo: BookmarkRepository) => repo.captureSourceFileById(10, 1, 77)],
    ])('%s records the source file without moving updatedAt', async (_name, capture) => {
      const { repo, db } = makeRepository();

      await capture(repo);

      const [set] = db._update.set.mock.calls[0] as [{ bookFileId: number; updatedAt: SQL }];
      expect(set.bookFileId).toBe(77);
      expect(new PgDialect().sqlToQuery(set.updatedAt).sql).toBe('"bookmarks"."updated_at"');
    });

    it('returns null from update for a missing, tombstoned or foreign bookmark', async () => {
      const { repo } = makeRepository();
      await expect(repo.update(5, 99, 10, { note: null })).resolves.toBeNull();
    });
  });

  describe('sync operations', () => {
    it('leaves PDF page rows out of the working set so they never reach a device or use up its cap', async () => {
      const { repo, db } = makeRepository();
      db._where.orderBy.mockReturnValue(db._orderBy);

      await repo.listForSync(10, 5, 500);

      const fromResult = db.select.mock.results[0]!.value.from.mock.results[0]!.value as { where: ReturnType<typeof vi.fn> };
      const compiled = new PgDialect().sqlToQuery(fromResult.where.mock.calls[0]![0] as SQL);
      expect(compiled.sql).toContain('"bookmarks"."user_id" = $1');
      expect(compiled.sql).toContain('"bookmarks"."book_id" = $2');
      expect(compiled.sql).toContain('"bookmarks"."cfi" is not null');
      expect(compiled.sql).not.toContain('deleted_at');
      expect(compiled.params).toEqual([10, 5]);
    });

    it('lists a bounded, tombstone-inclusive working set', async () => {
      const { repo, db } = makeRepository();
      const rows = [makeRow(), makeRow({ id: 2, deletedAt: new Date('2026-02-01T00:00:00Z') })];
      db._where.orderBy.mockReturnValue(db._orderBy);
      db._orderBy.limit.mockResolvedValue(rows);

      const result = await repo.listForSync(10, 5, 500);

      expect(result).toEqual(rows);
      expect(db._orderBy.limit).toHaveBeenCalledWith(500);
    });

    it('inserts a device bookmark with its canonical device position', async () => {
      const { repo, db } = makeRepository();
      const row = makeRow({ origin: 'koreader' });
      db._conflict.returning.mockResolvedValue([row]);

      const result = await repo.createFromDevice(10, 5, {
        cfi: 'epubcfi(/6/2)',
        title: 'Chapter 1',
        devicePos: '/body/DocFragment[2]/body/p[3]/text().0',
        pageno: 12,
      });

      expect(db._insert.values).toHaveBeenCalledWith({
        userId: 10,
        bookId: 5,
        bookFileId: null,
        cfi: 'epubcfi(/6/2)',
        title: 'Chapter 1',
        origin: 'koreader',
        devicePos: '/body/DocFragment[2]/body/p[3]/text().0',
        pageno: 12,
        note: null,
      });
      expect(result).toEqual(row);
    });

    it('skips the tombstone update when no ids are given', async () => {
      const { repo, db } = makeRepository();

      expect(await repo.tombstone(10, [])).toBe(0);
      expect(db.update).not.toHaveBeenCalled();
    });

    it('counts tombstoned rows', async () => {
      const { repo, db } = makeRepository();
      db._updateWhere.returning.mockResolvedValue([{ id: 3 }, { id: 4 }]);

      expect(await repo.tombstone(10, [3, 4])).toBe(2);
    });

    it('skips the purge delete when no ids are given', async () => {
      const { repo, db } = makeRepository();

      expect(await repo.purge(10, [])).toBe(0);
      expect(db.delete).not.toHaveBeenCalled();
    });

    it('hard deletes purgeable tombstones', async () => {
      const { repo, db } = makeRepository();
      db._deleteWhere.returning.mockResolvedValue([{ id: 7 }]);

      expect(await repo.purge(10, [7])).toBe(1);
    });

    it('returns purge candidate ids oldest first', async () => {
      const { repo, db } = makeRepository();
      db._where.orderBy.mockReturnValue(db._orderBy);
      db._orderBy.limit.mockResolvedValue([{ id: 3 }, { id: 9 }]);

      const result = await repo.listPurgeableTombstones(10, new Date('2026-01-01T00:00:00Z'), 50);

      expect(result).toEqual([3, 9]);
      expect(db._orderBy.limit).toHaveBeenCalledWith(50);
    });
  });
});
