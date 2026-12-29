import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { createCapturingDb } from '../../common/test-utils/capture-sql-db';
import { sqlChunkText } from '../../common/test-utils/sql-chunk-text';
import { KoreaderRepository } from './koreader.repository';
import { DB } from '../../db';
import * as schema from '../../db/schema';

async function makeRepository(db: unknown) {
  const module = await Test.createTestingModule({ providers: [KoreaderRepository, { provide: DB, useValue: db }] }).compile();
  return module.get(KoreaderRepository);
}

function makeQueryChain(result: unknown) {
  const chain: Record<string, unknown> = {
    then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
      return Promise.resolve(result).then(resolve, reject);
    },
  };
  chain.from = vi.fn().mockReturnValue(chain);
  chain.innerJoin = vi.fn().mockReturnValue(chain);
  chain.leftJoin = vi.fn().mockReturnValue(chain);
  chain.where = vi.fn().mockReturnValue(chain);
  chain.orderBy = vi.fn().mockReturnValue(chain);
  chain.limit = vi.fn().mockResolvedValue(result);
  chain.returning = vi.fn().mockResolvedValue(result);
  return chain;
}

function makeDb() {
  const select = vi.fn();
  return {
    select,
    selectDistinctOn: vi.fn((_on, fields) => select(fields)),
    insert: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    execute: vi.fn(),
    transaction: vi.fn(),
    query: {
      users: { findFirst: vi.fn() },
      koreaderUsers: { findFirst: vi.fn() },
      koreaderUserSettings: { findFirst: vi.fn() },
      koreaderDeviceSettings: { findFirst: vi.fn() },
    },
  };
}

describe('KoreaderRepository', () => {
  let db: ReturnType<typeof makeDb>;
  let repo: KoreaderRepository;

  beforeEach(async () => {
    db = makeDb();
    repo = await makeRepository(db);
  });

  describe('progress resets', () => {
    it('returns the reset timestamp when one is outstanding', async () => {
      const resetAt = new Date('2026-02-02T12:00:00.000Z');
      db.select.mockReturnValue(makeQueryChain([{ resetAt }]));

      await expect(repo.getProgressReset(10, 7)).resolves.toEqual(resetAt);
    });

    it('returns null when no reset is outstanding', async () => {
      db.select.mockReturnValue(makeQueryChain([]));

      await expect(repo.getProgressReset(10, 7)).resolves.toBeNull();
    });

    it('records convergence per device rather than retiring the marker', async () => {
      const onConflictDoNothing = vi.fn().mockResolvedValue(undefined);
      const values = vi.fn().mockReturnValue({ onConflictDoNothing });
      db.insert.mockReturnValue({ values });

      await repo.recordResetConvergence(10, 7, 'device-1');

      // One device taking the reset says nothing about the others, so the marker stays.
      expect(values).toHaveBeenCalledWith({ userId: 7, bookFileId: 10, deviceId: 'device-1' });
      expect(db.delete).not.toHaveBeenCalled();
    });

    it('reads back the devices that have taken the reset', async () => {
      db.select.mockReturnValue(makeQueryChain([{ deviceId: 'device-1' }, { deviceId: 'device-2' }]));

      await expect(repo.getConvergedResetDeviceIds(10, 7)).resolves.toEqual(new Set(['device-1', 'device-2']));
    });

    it('retires a marker when the outcome is settled for every device', async () => {
      const where = vi.fn().mockResolvedValue(undefined);
      db.delete.mockReturnValue({ where });

      await repo.clearProgressReset(10, 7);

      expect(db.delete).toHaveBeenCalledTimes(1);
      expect(where).toHaveBeenCalledTimes(1);
    });
  });

  describe('resolveBookFileByHash', () => {
    beforeEach(() => db.select.mockReturnValue(makeQueryChain([])));

    it.each(['current', 'history'])('honors an explicit user link even when a unique %s identity exists', async (source) => {
      const intrinsic = { id: 10, bookId: 20, libraryId: 1, format: 'epub' };
      const linked = { id: 11, bookId: 21, libraryId: 1, format: 'epub' };
      db.select
        .mockReturnValueOnce(makeQueryChain(source === 'current' ? [intrinsic] : []))
        .mockReturnValueOnce(makeQueryChain(source === 'history' ? [intrinsic] : []))
        .mockReturnValueOnce(makeQueryChain([linked]));
      await expect(repo.resolveBookFileByHash('explicit', [1], 7)).resolves.toEqual(linked);
    });

    it.each([undefined, 7])('rejects a current/history collision across books for user %s', async (userId) => {
      db.select
        .mockReturnValueOnce(makeQueryChain([{ id: 10, bookId: 20, libraryId: 1, format: 'epub' }]))
        .mockReturnValueOnce(makeQueryChain([{ id: 11, bookId: 21, libraryId: 1, format: 'epub' }]));
      await expect(repo.resolveBookFileByHash('collision', [1], userId)).resolves.toBeNull();
    });

    it('allows an explicit user link to disambiguate a current/history collision', async () => {
      const linked = { id: 11, bookId: 21, libraryId: 1, format: 'epub' };
      db.select
        .mockReturnValueOnce(makeQueryChain([{ id: 10, bookId: 20, libraryId: 1, format: 'epub' }]))
        .mockReturnValueOnce(makeQueryChain([{ ...linked }]))
        .mockReturnValueOnce(makeQueryChain([linked]));
      await expect(repo.resolveBookFileByHash('collision', [1], 7)).resolves.toEqual(linked);
    });

    it.each([undefined, 7])('deduplicates a file present in current and delivered history for user %s', async (userId) => {
      const file = { id: 10, bookId: 20, libraryId: 1, format: 'pdf' };
      db.select.mockReturnValueOnce(makeQueryChain([file])).mockReturnValueOnce(makeQueryChain([{ ...file }]));
      await expect(repo.resolveBookFileByHash('unchanged', [1], userId)).resolves.toEqual({ id: 10, bookId: 20, libraryId: 1, format: 'pdf' });
      expect(db.select).toHaveBeenCalledTimes(userId === undefined ? 2 : 3);
    });

    it('preserves manual selection for different files of one book across current and history', async () => {
      const linked = { id: 11, bookId: 20, libraryId: 1, format: 'epub' };
      db.select
        .mockReturnValueOnce(makeQueryChain([{ id: 10, bookId: 20, libraryId: 1, format: 'epub' }]))
        .mockReturnValueOnce(makeQueryChain([{ ...linked }]))
        .mockReturnValueOnce(makeQueryChain([linked]));
      await expect(repo.resolveBookFileByHash('same-book', [1], 7)).resolves.toEqual(linked);
    });

    it('checks both intrinsic sources with library filters and bounded ambiguity queries', async () => {
      const captured = createCapturingDb();
      const repository = await makeRepository(captured.db);
      await repository.resolveBookFileByHash('collision', [31, 32]);
      expect(captured.queries).toHaveLength(2);
      for (const query of captured.queries) {
        expect(query.sql).toContain('"books"."library_id" in');
        expect(query.sql).toContain('limit');
        expect(query.params).toEqual(expect.arrayContaining(['collision', 31, 32, 2]));
      }
    });

    it('short-circuits when accessible libraries are empty', async () => {
      await expect(repo.resolveBookFileByHash('hash', [])).resolves.toBeNull();
      expect(db.select).not.toHaveBeenCalled();
    });

    it('returns null when accessible libraries is null and no file found', async () => {
      const emptyChain = makeQueryChain([]);
      db.select.mockReturnValueOnce(emptyChain);

      const result = await repo.resolveBookFileByHash('hash', null);

      expect(result).toBeNull();
      expect(db.select).toHaveBeenCalledTimes(2);
    });

    it('returns the book file when found by current hash', async () => {
      const file = { id: 10, bookId: 20, libraryId: 1, format: 'epub' };
      db.select.mockReturnValueOnce(makeQueryChain([file]));

      const result = await repo.resolveBookFileByHash('abc123', null);

      expect(result).toEqual(file);
      expect(db.select).toHaveBeenCalledTimes(2);
    });

    it('returns the oldest file when current hash matches stay within one book', async () => {
      const firstFile = { id: 10, bookId: 20, libraryId: 1, format: 'epub' };
      const secondFile = { id: 11, bookId: 20, libraryId: 1, format: 'epub' };
      db.select.mockReturnValueOnce(makeQueryChain([firstFile, secondFile]));

      await expect(repo.resolveBookFileByHash('abc123', null)).resolves.toEqual(firstFile);
      expect(db.select).toHaveBeenCalledTimes(2);
    });

    it('returns null when a current hash matches different books', async () => {
      db.select.mockReturnValueOnce(
        makeQueryChain([
          { id: 10, bookId: 20, libraryId: 1, format: 'epub' },
          { id: 11, bookId: 21, libraryId: 1, format: 'epub' },
        ]),
      );

      await expect(repo.resolveBookFileByHash('abc123', null)).resolves.toBeNull();
      expect(db.select).toHaveBeenCalledTimes(2);
    });

    it('uses a user-scoped manual link when a current hash matches different books', async () => {
      const manualFile = { id: 11, bookId: 21, libraryId: 1, format: 'epub' };
      db.select
        .mockReturnValueOnce(
          makeQueryChain([
            { id: 10, bookId: 20, libraryId: 1, format: 'epub' },
            { id: 11, bookId: 21, libraryId: 1, format: 'epub' },
          ]),
        )
        .mockReturnValueOnce(makeQueryChain([]))
        .mockReturnValueOnce(makeQueryChain([manualFile]));

      await expect(repo.resolveBookFileByHash('abc123', null, 7)).resolves.toEqual(manualFile);
      expect(db.select).toHaveBeenCalledTimes(3);
    });

    it('prefers a user-scoped link when a current hash matches multiple files in one book', async () => {
      const linkedFile = { id: 11, bookId: 20, libraryId: 1, format: 'epub' };
      db.select
        .mockReturnValueOnce(makeQueryChain([{ id: 10, bookId: 20, libraryId: 1, format: 'epub' }]))
        .mockReturnValueOnce(makeQueryChain([]))
        .mockReturnValueOnce(makeQueryChain([linkedFile]));

      await expect(repo.resolveBookFileByHash('abc123', null, 7)).resolves.toEqual(linkedFile);
      expect(db.select).toHaveBeenCalledTimes(3);
    });

    it('keeps the deterministic first file when a same-book duplicate has no user-scoped link', async () => {
      const firstFile = { id: 10, bookId: 20, libraryId: 1, format: 'epub' };
      db.select
        .mockReturnValueOnce(makeQueryChain([firstFile]))
        .mockReturnValueOnce(makeQueryChain([]))
        .mockReturnValueOnce(makeQueryChain([]));

      await expect(repo.resolveBookFileByHash('abc123', null, 7)).resolves.toEqual({ id: 10, bookId: 20, libraryId: 1, format: 'epub' });
      expect(db.select).toHaveBeenCalledTimes(3);
    });

    it('falls back to hash history when current hash lookup returns nothing', async () => {
      const file = { id: 10, bookId: 20, libraryId: 1, format: 'pdf' };
      db.select.mockReturnValueOnce(makeQueryChain([])).mockReturnValueOnce(makeQueryChain([file]));

      const result = await repo.resolveBookFileByHash('oldhash', null);

      expect(result).toEqual(file);
      expect(db.select).toHaveBeenCalledTimes(2);
    });

    it('returns null when a historical hash matches different books', async () => {
      db.select.mockReturnValueOnce(makeQueryChain([])).mockReturnValueOnce(
        makeQueryChain([
          { id: 10, bookId: 20, libraryId: 1, format: 'epub' },
          { id: 11, bookId: 21, libraryId: 1, format: 'epub' },
        ]),
      );

      await expect(repo.resolveBookFileByHash('oldhash', null)).resolves.toBeNull();
      expect(db.select).toHaveBeenCalledTimes(2);
    });

    it('falls back to a user-scoped manual link after direct and history lookups miss', async () => {
      const file = { id: 10, bookId: 20, libraryId: 1, format: 'cbz' };
      db.select
        .mockReturnValueOnce(makeQueryChain([]))
        .mockReturnValueOnce(makeQueryChain([]))
        .mockReturnValueOnce(makeQueryChain([file]));

      const result = await repo.resolveBookFileByHash('manualhash', [1], 7);

      expect(result).toEqual(file);
      expect(db.select).toHaveBeenCalledTimes(3);
    });

    it('selects the file format on every lookup so callers can route the position', async () => {
      db.select.mockReturnValueOnce(makeQueryChain([])).mockReturnValueOnce(makeQueryChain([])).mockReturnValueOnce(makeQueryChain([]));

      await repo.resolveBookFileByHash('manualhash', [1], 7);

      expect(db.select).toHaveBeenCalledTimes(3);
      for (const call of db.select.mock.calls) {
        expect(call[0]).toHaveProperty('format');
      }
    });

    it('returns null when a user-scoped manual link lookup also misses', async () => {
      db.select.mockReturnValueOnce(makeQueryChain([])).mockReturnValueOnce(makeQueryChain([])).mockReturnValueOnce(makeQueryChain([]));

      const result = await repo.resolveBookFileByHash('manualhash', [1], 7);

      expect(result).toBeNull();
      expect(db.select).toHaveBeenCalledTimes(3);
    });
  });

  describe('resolveBookFilesByHashes', () => {
    beforeEach(() => db.select.mockReturnValue(makeQueryChain([])));

    it.each(['current', 'history'])('honors an explicit user link over a unique %s identity in a batch', async (source) => {
      const intrinsic = { hash: 'explicit', bookFileId: 11, bookId: 21, libraryId: 31, format: 'epub' };
      const linked = { hash: 'explicit', bookFileId: 12, bookId: 22, libraryId: 31, format: 'epub' };
      db.select
        .mockReturnValueOnce(makeQueryChain(source === 'current' ? [intrinsic] : []))
        .mockReturnValueOnce(makeQueryChain(source === 'history' ? [intrinsic] : []))
        .mockReturnValueOnce(makeQueryChain([linked]));
      const result = await repo.resolveBookFilesByHashes(['explicit'], [31], 7);
      expect(result.get('explicit')).toEqual({ bookFileId: 12, bookId: 22, libraryId: 31, format: 'epub' });
    });

    it.each([undefined, 7])('omits current/history collisions without losing other batch matches for user %s', async (userId) => {
      db.select
        .mockReturnValueOnce(
          makeQueryChain([
            { hash: 'collision', bookFileId: 11, bookId: 21, libraryId: 31, format: 'epub' },
            { hash: 'safe', bookFileId: 13, bookId: 23, libraryId: 31, format: 'pdf' },
          ]),
        )
        .mockReturnValueOnce(makeQueryChain([{ hash: 'collision', bookFileId: 12, bookId: 22, libraryId: 31, format: 'epub' }]));
      const result = await repo.resolveBookFilesByHashes(['collision', 'safe'], [31], userId);
      expect(result.has('collision')).toBe(false);
      expect(result.get('safe')).toEqual({ bookFileId: 13, bookId: 23, libraryId: 31, format: 'pdf' });
    });

    it('uses a user link to resolve a current/history collision in a batch', async () => {
      const linked = { hash: 'collision', bookFileId: 12, bookId: 22, libraryId: 31, format: 'epub' };
      db.select
        .mockReturnValueOnce(makeQueryChain([{ hash: 'collision', bookFileId: 11, bookId: 21, libraryId: 31, format: 'epub' }]))
        .mockReturnValueOnce(makeQueryChain([linked]))
        .mockReturnValueOnce(makeQueryChain([linked]));
      const result = await repo.resolveBookFilesByHashes(['collision'], [31], 7);
      expect(result.get('collision')).toEqual({ bookFileId: 12, bookId: 22, libraryId: 31, format: 'epub' });
    });

    it('deduplicates current/history rows of an unchanged delivered file while checking manual links', async () => {
      const file = { hash: 'unchanged', bookFileId: 11, bookId: 21, libraryId: 31, format: 'pdf' };
      db.select.mockReturnValueOnce(makeQueryChain([file])).mockReturnValueOnce(makeQueryChain([{ ...file }]));
      const result = await repo.resolveBookFilesByHashes(['unchanged'], [31], 7);
      expect(result.get('unchanged')).toEqual({ bookFileId: 11, bookId: 21, libraryId: 31, format: 'pdf' });
      expect(db.select).toHaveBeenCalledTimes(3);
    });

    it('preserves manual selection of same-book files split across current and history in a batch', async () => {
      const linked = { hash: 'same-book', bookFileId: 12, bookId: 21, libraryId: 31, format: 'epub' };
      db.select
        .mockReturnValueOnce(makeQueryChain([{ hash: 'same-book', bookFileId: 11, bookId: 21, libraryId: 31, format: 'epub' }]))
        .mockReturnValueOnce(makeQueryChain([linked]))
        .mockReturnValueOnce(makeQueryChain([linked]));
      const result = await repo.resolveBookFilesByHashes(['same-book'], [31], 7);
      expect(result.get('same-book')).toEqual({ bookFileId: 12, bookId: 21, libraryId: 31, format: 'epub' });
    });

    it('queries every requested hash in both library-scoped intrinsic sources', async () => {
      const captured = createCapturingDb();
      const repository = await makeRepository(captured.db);
      await repository.resolveBookFilesByHashes(['current', 'delivered'], [31, 32]);
      expect(captured.queries).toHaveLength(2);
      for (const query of captured.queries) {
        expect(query.sql).toContain('"books"."library_id" in');
        expect(query.params).toEqual(expect.arrayContaining(['current', 'delivered', 31, 32]));
      }
    });

    it('returns an empty map when no hashes are provided', async () => {
      const result = await repo.resolveBookFilesByHashes([], null);

      expect(result.size).toBe(0);
      expect(db.select).not.toHaveBeenCalled();
    });

    it('returns an empty map when the user has no accessible libraries', async () => {
      const result = await repo.resolveBookFilesByHashes(['hash'], []);

      expect(result.size).toBe(0);
      expect(db.select).not.toHaveBeenCalled();
    });

    it('resolves current and historical identities in the same batch', async () => {
      db.select
        .mockReturnValueOnce(
          makeQueryChain([
            { hash: 'current', bookFileId: 11, bookId: 21, libraryId: 31, format: 'epub' },
            { hash: null, bookFileId: 12, bookId: 22, libraryId: 32, format: 'epub' },
          ]),
        )
        .mockReturnValueOnce(makeQueryChain([{ hash: 'old', bookFileId: 13, bookId: 23, libraryId: 33, format: 'pdf' }]));

      const result = await repo.resolveBookFilesByHashes(['current', 'old'], [31, 33]);

      expect(result.get('current')).toEqual({ bookFileId: 11, bookId: 21, libraryId: 31, format: 'epub' });
      expect(result.get('old')).toEqual({ bookFileId: 13, bookId: 23, libraryId: 33, format: 'pdf' });
      expect(result.size).toBe(2);
      expect(db.select).toHaveBeenCalledTimes(2);
    });

    it('checks history even when all hashes resolve directly', async () => {
      db.select.mockReturnValueOnce(makeQueryChain([{ hash: 'current', bookFileId: 11, bookId: 21, libraryId: 31, format: 'pdf' }]));

      const result = await repo.resolveBookFilesByHashes(['current'], null);

      expect(result.get('current')).toEqual({ bookFileId: 11, bookId: 21, libraryId: 31, format: 'pdf' });
      expect(db.select).toHaveBeenCalledTimes(2);
    });

    it('resolves duplicate current hash rows when they belong to one book', async () => {
      db.select.mockReturnValueOnce(
        makeQueryChain([
          { hash: 'current', bookFileId: 11, bookId: 21, libraryId: 31, format: 'epub' },
          { hash: 'current', bookFileId: 12, bookId: 21, libraryId: 31, format: 'epub' },
        ]),
      );

      const result = await repo.resolveBookFilesByHashes(['current'], null);

      expect(result.get('current')).toEqual({ bookFileId: 11, bookId: 21, libraryId: 31, format: 'epub' });
      expect(db.select).toHaveBeenCalledTimes(2);
    });

    it('omits a current hash that matches different books', async () => {
      db.select.mockReturnValueOnce(
        makeQueryChain([
          { hash: 'current', bookFileId: 11, bookId: 21, libraryId: 31, format: 'epub' },
          { hash: 'current', bookFileId: 12, bookId: 22, libraryId: 31, format: 'epub' },
        ]),
      );

      const result = await repo.resolveBookFilesByHashes(['current'], null);

      expect(result.has('current')).toBe(false);
      expect(db.select).toHaveBeenCalledTimes(2);
    });

    it('uses a user-scoped manual link for an ambiguous current hash', async () => {
      db.select
        .mockReturnValueOnce(
          makeQueryChain([
            { hash: 'current', bookFileId: 11, bookId: 21, libraryId: 31, format: 'epub' },
            { hash: 'current', bookFileId: 12, bookId: 22, libraryId: 31, format: 'epub' },
          ]),
        )
        .mockReturnValueOnce(makeQueryChain([]))
        .mockReturnValueOnce(makeQueryChain([{ hash: 'current', bookFileId: 12, bookId: 22, libraryId: 31, format: 'epub' }]));

      const result = await repo.resolveBookFilesByHashes(['current'], null, 7);

      expect(result.get('current')).toEqual({ bookFileId: 12, bookId: 22, libraryId: 31, format: 'epub' });
      expect(db.select).toHaveBeenCalledTimes(3);
    });

    it('prefers a user-scoped link for duplicate current hashes within one book', async () => {
      db.select
        .mockReturnValueOnce(
          makeQueryChain([
            { hash: 'current', bookFileId: 11, bookId: 21, libraryId: 31, format: 'epub' },
            { hash: 'current', bookFileId: 12, bookId: 21, libraryId: 31, format: 'epub' },
          ]),
        )
        .mockReturnValueOnce(makeQueryChain([]))
        .mockReturnValueOnce(makeQueryChain([{ hash: 'current', bookFileId: 12, bookId: 21, libraryId: 31, format: 'epub' }]));

      const result = await repo.resolveBookFilesByHashes(['current'], null, 7);

      expect(result.get('current')).toEqual({ bookFileId: 12, bookId: 21, libraryId: 31, format: 'epub' });
      expect(db.select).toHaveBeenCalledTimes(3);
    });

    it('keeps the deterministic first file when a same-book duplicate has no user-scoped bulk link', async () => {
      db.select
        .mockReturnValueOnce(
          makeQueryChain([
            { hash: 'current', bookFileId: 11, bookId: 21, libraryId: 31, format: 'epub' },
            { hash: 'current', bookFileId: 12, bookId: 21, libraryId: 31, format: 'epub' },
          ]),
        )
        .mockReturnValueOnce(makeQueryChain([]))
        .mockReturnValueOnce(makeQueryChain([]));

      const result = await repo.resolveBookFilesByHashes(['current'], null, 7);

      expect(result.get('current')).toEqual({ bookFileId: 11, bookId: 21, libraryId: 31, format: 'epub' });
      expect(db.select).toHaveBeenCalledTimes(3);
    });

    it('omits a historical hash that matches different books', async () => {
      db.select.mockReturnValueOnce(makeQueryChain([])).mockReturnValueOnce(
        makeQueryChain([
          { hash: 'old', bookFileId: 11, bookId: 21, libraryId: 31, format: 'epub' },
          { hash: 'old', bookFileId: 12, bookId: 22, libraryId: 31, format: 'epub' },
        ]),
      );

      const result = await repo.resolveBookFilesByHashes(['old'], null);

      expect(result.has('old')).toBe(false);
      expect(db.select).toHaveBeenCalledTimes(2);
    });

    it('resolves remaining hashes from user-scoped manual links', async () => {
      db.select
        .mockReturnValueOnce(makeQueryChain([{ hash: 'current', bookFileId: 11, bookId: 21, libraryId: 31, format: 'epub' }]))
        .mockReturnValueOnce(makeQueryChain([]))
        .mockReturnValueOnce(makeQueryChain([{ hash: 'manual', bookFileId: 12, bookId: 22, libraryId: 32, format: 'cbr' }]));

      const result = await repo.resolveBookFilesByHashes(['current', 'manual'], [31, 32], 7);

      expect(result.get('current')).toEqual({ bookFileId: 11, bookId: 21, libraryId: 31, format: 'epub' });
      expect(result.get('manual')).toEqual({ bookFileId: 12, bookId: 22, libraryId: 32, format: 'cbr' });
      expect(db.select).toHaveBeenCalledTimes(3);
    });

    it('selects the file format on every lookup so callers can route the position', async () => {
      db.select.mockReturnValueOnce(makeQueryChain([])).mockReturnValueOnce(makeQueryChain([])).mockReturnValueOnce(makeQueryChain([]));

      await repo.resolveBookFilesByHashes(['current', 'manual'], [31, 32], 7);

      expect(db.select).toHaveBeenCalledTimes(3);
      for (const call of db.select.mock.calls) {
        expect(call[0]).toHaveProperty('format');
      }
    });
  });

  describe('unmatched books and manual hash links', () => {
    it('upserts unmatched candidates with trimmed nullable metadata and no device association when deviceId is omitted', async () => {
      const onConflictDoUpdate = vi.fn().mockResolvedValue(undefined);
      const values = vi.fn().mockReturnValue({ onConflictDoUpdate });
      const txInsert = vi.fn().mockReturnValue({ values });
      const tx = { insert: txInsert };
      db.transaction.mockImplementation(async (handler: (client: typeof tx) => Promise<void>) => handler(tx));

      await repo.upsertUnmatchedBooks(7, [
        { hash: 'a'.repeat(32), title: '  Title  ', authors: '  Author  ', lastOpen: 100, source: 'file', metadataAmbiguous: true },
      ]);

      expect(db.transaction).toHaveBeenCalledTimes(1);
      expect(txInsert).toHaveBeenCalledTimes(1);
      expect(values).toHaveBeenCalledWith([
        expect.objectContaining({
          userId: 7,
          hash: 'a'.repeat(32),
          title: 'Title',
          authors: 'Author',
          lastOpen: 100,
          source: 'file',
          metadataAmbiguous: true,
          lastSeenAt: expect.any(Date),
        }),
      ]);
      expect(onConflictDoUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          target: expect.any(Array),
          set: expect.objectContaining({
            source: expect.anything(),
            metadataAmbiguous: expect.anything(),
            lastSeenAt: expect.any(Date),
          }),
        }),
      );
      const conflictSet = onConflictDoUpdate.mock.calls[0]![0].set as Record<string, unknown>;
      expect(sqlChunkText(conflictSet.source)).toContain("case excluded.source when 'current_file' then 2 when 'file' then 1 else 0 end");
      expect(sqlChunkText(conflictSet.source)).toContain('>=');
      expect(sqlChunkText(conflictSet.source)).toContain('excluded.source');
      expect(sqlChunkText(conflictSet.metadataAmbiguous)).toContain('excluded.metadata_ambiguous');
      expect(sqlChunkText(conflictSet.title)).toContain('coalesce');
    });

    it('also upserts a device association when a deviceId is provided', async () => {
      const booksOnConflict = vi.fn().mockResolvedValue(undefined);
      const booksValues = vi.fn().mockReturnValue({ onConflictDoUpdate: booksOnConflict });
      const devicesOnConflict = vi.fn().mockResolvedValue(undefined);
      const devicesValues = vi.fn().mockReturnValue({ onConflictDoUpdate: devicesOnConflict });
      const txInsert = vi.fn().mockReturnValueOnce({ values: booksValues }).mockReturnValueOnce({ values: devicesValues });
      const tx = { insert: txInsert };
      db.transaction.mockImplementation(async (handler: (client: typeof tx) => Promise<void>) => handler(tx));

      await repo.upsertUnmatchedBooks(7, [{ hash: 'a'.repeat(32), source: 'statistics' }], 'device-1');

      expect(txInsert).toHaveBeenCalledTimes(2);
      expect(devicesValues).toHaveBeenCalledWith([{ userId: 7, hash: 'a'.repeat(32), deviceId: 'device-1', lastSeenAt: expect.any(Date) }]);
      expect(devicesOnConflict).toHaveBeenCalledWith(expect.objectContaining({ target: expect.any(Array), set: { lastSeenAt: expect.any(Date) } }));
    });

    it('does not touch device associations when no candidates are given', async () => {
      await repo.upsertUnmatchedBooks(7, [], 'device-1');

      expect(db.transaction).not.toHaveBeenCalled();
    });

    it('clears unmatched books for a user and hash set', async () => {
      const where = vi.fn().mockResolvedValue(undefined);
      db.delete.mockReturnValue({ where });

      await repo.clearUnmatchedBooks(7, ['a'.repeat(32), 'b'.repeat(32)]);

      expect(db.delete).toHaveBeenCalledTimes(1);
      expect(where).toHaveBeenCalledTimes(1);
    });

    it('does not issue a delete query when clearing an empty hash set', async () => {
      await repo.clearUnmatchedBooks(7, []);

      expect(db.delete).not.toHaveBeenCalled();
    });

    it('dismisses and returns a user-scoped unmatched book', async () => {
      const chain = makeQueryChain([{ hash: 'a'.repeat(32) }]);
      db.delete.mockReturnValue(chain);

      await expect(repo.dismissUnmatchedBook(7, 'a'.repeat(32))).resolves.toEqual({ hash: 'a'.repeat(32) });
      expect(chain.returning).toHaveBeenCalledTimes(1);
    });

    it('returns null when dismissing an unmatched book that does not exist for the user', async () => {
      db.delete.mockReturnValue(makeQueryChain([]));

      await expect(repo.dismissUnmatchedBook(7, 'a'.repeat(32))).resolves.toBeNull();
    });

    it('dismisses all visible unmatched books for a user and returns the count', async () => {
      const chain = makeQueryChain([{ hash: 'a'.repeat(32) }, { hash: 'b'.repeat(32) }, { hash: 'c'.repeat(32) }]);
      db.delete.mockReturnValue(chain);

      await expect(repo.dismissAllUnmatchedBooks(7)).resolves.toBe(3);
      expect(chain.returning).toHaveBeenCalledTimes(1);
    });

    it('returns zero when there are no unmatched books to dismiss', async () => {
      db.delete.mockReturnValue(makeQueryChain([]));

      await expect(repo.dismissAllUnmatchedBooks(7)).resolves.toBe(0);
    });

    it('lists unmatched books newest first with the requested limit', async () => {
      const rows = [{ hash: 'a'.repeat(32), lastSeenAt: new Date() }];
      const chain = makeQueryChain(rows);
      db.select.mockReturnValue(chain);

      await expect(repo.listUnmatchedBooks(7, 25)).resolves.toBe(rows);
      expect(chain.orderBy).toHaveBeenCalledTimes(1);
      expect(chain.limit).toHaveBeenCalledWith(25);
    });

    it('returns one unmatched book for a user and hash', async () => {
      const row = { hash: 'a'.repeat(32), title: 'Stats title' };
      db.select.mockReturnValue(makeQueryChain([row]));

      await expect(repo.getUnmatchedBook(7, 'a'.repeat(32))).resolves.toBe(row);
    });

    it('returns null when no unmatched book exists for the user and hash', async () => {
      db.select.mockReturnValue(makeQueryChain([]));

      await expect(repo.getUnmatchedBook(7, 'a'.repeat(32))).resolves.toBeNull();
    });

    it('lists manual hash links with aggregated BookOrbit authors', async () => {
      const linkRows = [
        {
          hash: 'a'.repeat(32),
          bookFileId: 44,
          bookId: 55,
          bookTitle: 'BookOrbit Title',
          koreaderTitle: 'KOReader Title',
          koreaderAuthors: 'KOReader Author',
          koreaderLastOpen: 100,
          createdAt: new Date('2026-06-01T10:00:00.000Z'),
          updatedAt: new Date('2026-06-02T10:00:00.000Z'),
        },
      ];
      db.select.mockReturnValueOnce(makeQueryChain(linkRows)).mockReturnValueOnce(makeQueryChain([{ bookId: 55, name: 'BookOrbit Author' }]));

      await expect(repo.listBookHashLinks(7, 25, [1])).resolves.toEqual([{ ...linkRows[0], bookAuthors: ['BookOrbit Author'] }]);
      expect(db.select).toHaveBeenCalledTimes(2);
    });

    it('does not query manual hash links when accessible libraries are empty', async () => {
      await expect(repo.listBookHashLinks(7, 25, [])).resolves.toEqual([]);

      expect(db.select).not.toHaveBeenCalled();
    });

    it('upserts a user-scoped manual hash link with KOReader metadata', async () => {
      const onConflictDoUpdate = vi.fn().mockResolvedValue(undefined);
      const values = vi.fn().mockReturnValue({ onConflictDoUpdate });
      db.insert.mockReturnValue({ values });

      await repo.upsertBookHashLink(7, 'a'.repeat(32), 44, { title: '  KOReader Title  ', authors: '  Author  ', lastOpen: 100 });

      expect(values).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 7,
          hash: 'a'.repeat(32),
          bookFileId: 44,
          koreaderTitle: 'KOReader Title',
          koreaderAuthors: 'Author',
          koreaderLastOpen: 100,
          updatedAt: expect.any(Date),
        }),
      );
      expect(onConflictDoUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          target: expect.any(Array),
          set: expect.objectContaining({ bookFileId: 44, updatedAt: expect.any(Date) }),
        }),
      );
    });

    it('creates automatic candidate links without replacing manual links or reviving pending corrections', async () => {
      const { db: capturedDb, queries } = createCapturingDb();
      const repository = await makeRepository(capturedDb);
      await repository.createBookHashLinkIfAbsent(7, 'a'.repeat(32), 44, { title: '  Title  ', authors: '  Author  ', lastOpen: 100 });
      expect(queries).toHaveLength(1);
      const query = queries[0]!;
      expect(query.sql).toContain('on conflict (user_id, hash) do nothing');
      expect(query.sql).toContain('where not exists');
      expect(query.sql).toContain('manual_link_requested = true');
      expect(query.sql).not.toContain('do update');
      expect(query.params).toEqual([7, 'a'.repeat(32), 44, 'Title', 'Author', 100, 7, 'a'.repeat(32)]);
    });

    it('upserts a manual hash link with null metadata when none is provided', async () => {
      const onConflictDoUpdate = vi.fn().mockResolvedValue(undefined);
      const values = vi.fn().mockReturnValue({ onConflictDoUpdate });
      db.insert.mockReturnValue({ values });

      await repo.upsertBookHashLink(7, 'a'.repeat(32), 44);

      expect(values).toHaveBeenCalledWith(
        expect.objectContaining({
          koreaderTitle: null,
          koreaderAuthors: null,
          koreaderLastOpen: null,
        }),
      );
    });

    it('returns an existing manual hash link for the user', async () => {
      db.select.mockReturnValue(makeQueryChain([{ bookFileId: 44 }]));

      await expect(repo.getBookHashLink(7, 'a'.repeat(32))).resolves.toEqual({ bookFileId: 44 });
    });

    it('returns null when no manual hash link exists for the user', async () => {
      db.select.mockReturnValue(makeQueryChain([]));

      await expect(repo.getBookHashLink(7, 'a'.repeat(32))).resolves.toBeNull();
    });

    it('deletes and returns a user-scoped manual hash link', async () => {
      const row = { hash: 'a'.repeat(32), bookFileId: 44, koreaderTitle: 'Title', koreaderAuthors: 'Author', koreaderLastOpen: 100 };
      db.execute.mockResolvedValue({ rows: [row] });
      await expect(repo.unlinkBookHashLink(7, 'a'.repeat(32))).resolves.toEqual(row);
      const query = sqlChunkText(db.execute.mock.calls[0]![0]);
      expect(query).toContain('with deleted as');
      expect(query).toContain('manual_link_requested');
    });
  });

  describe('pending manual override protection', () => {
    it.each([false, true])('only clears pending manual requests when explicitly requested (%s)', async (includeManual) => {
      const captured = createCapturingDb();
      const module = await Test.createTestingModule({ providers: [KoreaderRepository, { provide: DB, useValue: captured.db }] }).compile();
      await module.get(KoreaderRepository).clearUnmatchedBooks(7, ['a'.repeat(32)], includeManual);
      const query = captured.queries[0]!;
      expect(query.sql).toContain('"user_id" =');
      expect(query.sql.includes('"manual_link_requested" =')).toBe(!includeManual);
    });

    it('restores a relinkable request atomically with user-scoped link deletion', async () => {
      const captured = createCapturingDb();
      const module = await Test.createTestingModule({ providers: [KoreaderRepository, { provide: DB, useValue: captured.db }] }).compile();
      await expect(module.get(KoreaderRepository).unlinkBookHashLink(7, 'a'.repeat(32))).resolves.toBeNull();
      expect(captured.queries).toHaveLength(1);
      const query = captured.queries[0]!;
      expect(query.sql).toContain('with deleted as');
      expect(query.sql).toContain('where user_id = $1 and hash = $2');
      expect(query.sql).toContain('insert into "koreader_unmatched_books"');
      expect(query.sql).toContain('manual_link_requested = true');
      expect(query.params).toEqual([7, 'a'.repeat(32)]);
    });
  });

  describe('koreader user records', () => {
    it('finds a koreader user by app user id', async () => {
      const row = { userId: 42, username: 'reader' };
      db.query.koreaderUsers.findFirst.mockResolvedValue(row);

      await expect(repo.findKoreaderUser(42)).resolves.toBe(row);
      expect(db.query.koreaderUsers.findFirst).toHaveBeenCalledTimes(1);
    });

    it('finds a koreader user by username', async () => {
      const row = { userId: 42, username: 'reader' };
      db.query.koreaderUsers.findFirst.mockResolvedValue(row);

      await expect(repo.findKoreaderUserByUsername('reader')).resolves.toBe(row);
      expect(db.query.koreaderUsers.findFirst).toHaveBeenCalledTimes(1);
    });

    it('creates a koreader user and returns the inserted row', async () => {
      const data = { userId: 42, username: 'reader', passwordHash: 'hash', passwordMd5: 'md5' };
      const returning = vi.fn().mockResolvedValue([data]);
      const values = vi.fn().mockReturnValue({ returning });
      db.insert.mockReturnValue({ values });

      await expect(repo.createKoreaderUser(data)).resolves.toEqual(data);
      expect(values).toHaveBeenCalledWith(data);
      expect(returning).toHaveBeenCalledTimes(1);
    });

    it('updates a koreader user', async () => {
      const where = vi.fn().mockResolvedValue(undefined);
      const set = vi.fn().mockReturnValue({ where });
      db.update.mockReturnValue({ set });

      await repo.updateKoreaderUser(42, { syncEnabled: false });

      expect(db.update).toHaveBeenCalledTimes(1);
      expect(set).toHaveBeenCalledWith({ syncEnabled: false });
      expect(where).toHaveBeenCalledTimes(1);
    });
  });

  describe('deleteKoreaderUser', () => {
    it('deletes the koreader user record for the given userId', async () => {
      const deleteChain = { where: vi.fn().mockResolvedValue(undefined) };
      db.delete.mockReturnValue(deleteChain);

      await repo.deleteKoreaderUser(42);

      expect(db.delete).toHaveBeenCalledTimes(1);
      expect(deleteChain.where).toHaveBeenCalledTimes(1);
    });
  });

  describe('device progress records', () => {
    it('upserts device progress as non-orphaned progress', async () => {
      const onConflictDoUpdate = vi.fn().mockResolvedValue(undefined);
      const values = vi.fn().mockReturnValue({ onConflictDoUpdate });
      db.insert.mockReturnValue({ values });

      await repo.upsertDeviceProgress({
        bookFileId: 10,
        userId: 42,
        device: 'Kobo',
        deviceId: 'device-1',
        percentage: 57.5,
        progress: '/body/1',
        chapterIndex: 2,
        syncTimestamp: 12345,
      });

      expect(values).toHaveBeenCalledWith(
        expect.objectContaining({
          bookFileId: 10,
          userId: 42,
          device: 'Kobo',
          deviceId: 'device-1',
          percentage: 57.5,
          orphaned: false,
          orphanedHash: null,
        }),
      );
      expect(onConflictDoUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          target: expect.any(Array),
          targetWhere: expect.any(Object),
          set: expect.objectContaining({
            percentage: 57.5,
            progress: '/body/1',
            chapterIndex: 2,
            syncTimestamp: 12345,
            updatedAt: expect.any(Date),
          }),
        }),
      );
    });

    it('upserts many device progress rows in one statement using the excluded values', async () => {
      const onConflictDoUpdate = vi.fn().mockResolvedValue(undefined);
      const values = vi.fn().mockReturnValue({ onConflictDoUpdate });
      db.insert.mockReturnValue({ values });
      const updatedAt = new Date('2026-06-01T00:00:00.000Z');

      await repo.upsertDeviceProgressMany(
        [
          {
            bookFileId: 10,
            userId: 42,
            device: 'Kobo',
            deviceId: 'device-1',
            percentage: 0.5,
            progress: '/body/1',
            chapterIndex: 2,
            syncTimestamp: 1,
          },
          {
            bookFileId: 11,
            userId: 42,
            device: 'Kobo',
            deviceId: 'device-1',
            percentage: 0.1,
            progress: null,
            chapterIndex: null,
            syncTimestamp: null,
          },
        ],
        updatedAt,
      );

      expect(db.insert).toHaveBeenCalledTimes(1);
      expect(values).toHaveBeenCalledWith([
        expect.objectContaining({ bookFileId: 10, orphaned: false, orphanedHash: null, updatedAt }),
        expect.objectContaining({ bookFileId: 11, syncTimestamp: null, updatedAt }),
      ]);
      expect(onConflictDoUpdate).toHaveBeenCalledWith(expect.objectContaining({ targetWhere: expect.any(Object) }));
    });

    it('issues no statement for an empty device progress batch', async () => {
      await repo.upsertDeviceProgressMany([]);

      expect(db.insert).not.toHaveBeenCalled();
    });

    it('groups device progress rows by book file, newest first', async () => {
      const older = new Date('2026-01-01T00:00:00.000Z');
      const newer = new Date('2026-02-01T00:00:00.000Z');
      db.select.mockReturnValue(
        makeQueryChain([
          { bookFileId: 10, device: 'Kobo', deviceId: 'device-1', percentage: 0.5, syncTimestamp: 2, updatedAt: newer },
          { bookFileId: 10, device: 'Kindle', deviceId: 'device-2', percentage: 0.2, syncTimestamp: 1, updatedAt: older },
          { bookFileId: 11, device: 'Kobo', deviceId: 'device-1', percentage: 0.9, syncTimestamp: null, updatedAt: older },
        ]),
      );

      const result = await repo.getDeviceProgressForFiles([10, 11, 10], 42);

      expect(db.select).toHaveBeenCalledTimes(1);
      expect(result.get(10)).toEqual([
        { device: 'Kobo', deviceId: 'device-1', percentage: 0.5, syncTimestamp: 2, updatedAt: newer },
        { device: 'Kindle', deviceId: 'device-2', percentage: 0.2, syncTimestamp: 1, updatedAt: older },
      ]);
      expect(result.get(11)).toHaveLength(1);
    });

    it('returns reading progress timestamps keyed by book file', async () => {
      const updatedAt = new Date('2026-03-01T00:00:00.000Z');
      db.select.mockReturnValue(makeQueryChain([{ bookFileId: 10, updatedAt }]));

      await expect(repo.getReadingProgressUpdatedAtForFiles([10, 11], 42)).resolves.toEqual(new Map([[10, updatedAt]]));
    });

    it('issues no query for an empty book file list', async () => {
      await expect(repo.getDeviceProgressForFiles([], 42)).resolves.toEqual(new Map());
      await expect(repo.getReadingProgressUpdatedAtForFiles([], 42)).resolves.toEqual(new Map());
      expect(db.select).not.toHaveBeenCalled();
    });

    it('returns the latest device progress row or null', async () => {
      const row = { id: 1, bookFileId: 10, userId: 42 };
      db.select.mockReturnValueOnce(makeQueryChain([row])).mockReturnValueOnce(makeQueryChain([]));

      await expect(repo.getLatestDeviceProgress(10, 42)).resolves.toBe(row);
      await expect(repo.getLatestDeviceProgress(10, 42)).resolves.toBeNull();
    });

    it('returns all device progress rows ordered by update time', async () => {
      const rows = [{ id: 1 }, { id: 2 }];
      db.select.mockReturnValue(makeQueryChain(rows));

      await expect(repo.getAllDeviceProgress(10, 42)).resolves.toBe(rows);
    });

    it('maps device list rows from raw SQL results, carrying the retirement marker', async () => {
      const lastSync = new Date('2026-01-01T00:00:00.000Z');
      const retiredAt = new Date('2026-02-01T00:00:00.000Z');
      db.execute.mockResolvedValue({
        rows: [
          { device: 'Kobo', device_id: 'device-1', last_sync_at: lastSync, last_book_title: 'Book', retired_at: null },
          { device: 'Phone', device_id: 'device-2', last_sync_at: lastSync, last_book_title: null, retired_at: retiredAt },
        ],
      });

      await expect(repo.getDevicesList(42)).resolves.toEqual([
        { device: 'Kobo', deviceId: 'device-1', lastSyncAt: lastSync, lastBookTitle: 'Book', retiredAt: null },
        { device: 'Phone', deviceId: 'device-2', lastSyncAt: lastSync, lastBookTitle: null, retiredAt: retiredAt },
      ]);
    });

    it('counts total synced books and defaults missing results to zero', async () => {
      db.select.mockReturnValueOnce(makeQueryChain([{ count: '3' }])).mockReturnValueOnce(makeQueryChain([]));

      await expect(repo.getTotalSyncedBooks(42)).resolves.toBe(3);
      await expect(repo.getTotalSyncedBooks(42)).resolves.toBe(0);
    });

    it('removeDevice deletes annotation sync state with the device data and sums every removed row', async () => {
      const returning = vi
        .fn()
        .mockResolvedValueOnce([{ id: 1 }, { id: 2 }]) // device progress
        .mockResolvedValueOnce([{ deviceId: 'device-1' }]) // device sweeps
        .mockResolvedValueOnce([{ id: 5 }]) // page stats
        .mockResolvedValueOnce([{ hash: 'a'.repeat(32) }]) // unmatched-book device links
        .mockResolvedValueOnce([]) // device settings
        .mockResolvedValueOnce([{ id: 8 }, { id: 9 }]) // annotation sync state
        .mockResolvedValueOnce([{ id: 11 }]) // bookmark links under the device's rendition ids
        .mockResolvedValueOnce([{ hash: 'a'.repeat(32) }]); // orphaned unmatched books cleanup
      const txDeleteBuilder = { where: vi.fn().mockReturnValue({ returning }) };
      const txSelectBuilder = { from: vi.fn().mockReturnValue({ where: vi.fn().mockReturnValue('SUBQUERY') }) };
      const tx = { delete: vi.fn().mockReturnValue(txDeleteBuilder), select: vi.fn().mockReturnValue(txSelectBuilder) };
      db.transaction.mockImplementation(async (handler: (client: typeof tx) => Promise<number>) => handler(tx));

      await expect(repo.removeDevice(42, 'device-1')).resolves.toBe(9);

      expect(db.transaction).toHaveBeenCalledTimes(1);
      // Delivery configuration, retirement markers and names are cleared without changing the data-row count.
      expect(tx.delete).toHaveBeenCalledTimes(11);
      expect(txDeleteBuilder.where).toHaveBeenCalledTimes(11);
      expect(tx.delete).toHaveBeenCalledWith(schema.koreaderDeviceNames);
      expect(returning).toHaveBeenCalledTimes(8);
      expect(tx.select).toHaveBeenCalledTimes(1);

      const annotationStateFilter = txDeleteBuilder.where.mock.calls[5]![0] as SQL;
      const annotationStateQuery = new PgDialect().sqlToQuery(annotationStateFilter);
      expect(annotationStateQuery.sql).toContain('"annotation_sync_state"."user_id" = $1');
      expect(annotationStateQuery.sql).toContain('"annotation_sync_state"."source" = $2');
      expect(annotationStateQuery.sql).toContain('"annotation_sync_state"."device_id" = $3');
      expect(annotationStateQuery.sql).toContain(`'rendition:' || encode(sha256(`);
      expect(annotationStateQuery.params.slice(0, 3)).toEqual([42, 'koreader', 'device-1']);
      const bookmarkLinkQuery = new PgDialect().sqlToQuery(txDeleteBuilder.where.mock.calls[6]![0] as SQL);
      expect(bookmarkLinkQuery.sql).toContain('"koreader_bookmark_links"."device_id" in (with synced_books');
    });

    it('removeDevice skips the orphaned unmatched-book cleanup when the device had no unmatched-book links', async () => {
      const returning = vi
        .fn()
        .mockResolvedValueOnce([{ id: 1 }])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]) // no unmatched-book device links removed
        .mockResolvedValueOnce([]) // no device settings removed
        .mockResolvedValueOnce([]) // no annotation sync state removed
        .mockResolvedValueOnce([]); // no bookmark links removed
      const txDeleteBuilder = { where: vi.fn().mockReturnValue({ returning }) };
      const tx = { delete: vi.fn().mockReturnValue(txDeleteBuilder), select: vi.fn() };
      db.transaction.mockImplementation(async (handler: (client: typeof tx) => Promise<number>) => handler(tx));

      await expect(repo.removeDevice(42, 'device-1')).resolves.toBe(1);

      expect(tx.delete).toHaveBeenCalledTimes(10);
      expect(tx.select).not.toHaveBeenCalled();
    });

    it('removeDevice returns zero when nothing matched the given user and device', async () => {
      const returning = vi.fn().mockResolvedValue([]);
      const txDeleteBuilder = { where: vi.fn().mockReturnValue({ returning }) };
      const tx = { delete: vi.fn().mockReturnValue(txDeleteBuilder), select: vi.fn() };
      db.transaction.mockImplementation(async (handler: (client: typeof tx) => Promise<number>) => handler(tx));

      await expect(repo.removeDevice(42, 'unknown-device')).resolves.toBe(0);
      expect(tx.select).not.toHaveBeenCalled();
    });
  });

  describe('device retirement', () => {
    it('retireDevice inserts a marker and tolerates one that already exists', async () => {
      const onConflictDoNothing = vi.fn().mockResolvedValue(undefined);
      const values = vi.fn().mockReturnValue({ onConflictDoNothing });
      db.insert.mockReturnValue({ values });

      await repo.retireDevice(42, 'device-1');

      expect(values).toHaveBeenCalledWith({ userId: 42, deviceId: 'device-1' });
      expect(onConflictDoNothing).toHaveBeenCalledTimes(1);
    });

    it('restoreDevice deletes the marker for the given user and device', async () => {
      const where = vi.fn().mockResolvedValue(undefined);
      db.delete.mockReturnValue({ where });

      await repo.restoreDevice(42, 'device-1');

      expect(db.delete).toHaveBeenCalledTimes(1);
      expect(where).toHaveBeenCalledTimes(1);
    });

    it('listRetiredDeviceIds returns a device-to-timestamp map', async () => {
      const retiredAt = new Date('2026-02-01T00:00:00.000Z');
      db.select.mockReturnValue(makeQueryChain([{ deviceId: 'device-1', retiredAt }]));

      await expect(repo.listRetiredDeviceIds(42)).resolves.toEqual(new Map([['device-1', retiredAt]]));
    });

    it('deviceExists reports a device known to any device-keyed table', async () => {
      db.execute.mockResolvedValueOnce({ rows: [{ device_exists: true }] }).mockResolvedValueOnce({ rows: [{ device_exists: false }] });

      await expect(repo.deviceExists(42, 'device-1')).resolves.toBe(true);
      await expect(repo.deviceExists(42, 'device-2')).resolves.toBe(false);
    });

    it('deviceExists treats an empty result as unknown rather than throwing', async () => {
      db.execute.mockResolvedValue({ rows: [] });

      await expect(repo.deviceExists(42, 'device-1')).resolves.toBe(false);
    });
  });

  describe('device names', () => {
    it('getDeviceNames maps device ids to names, scoped to the user and the requested devices', async () => {
      const chain = makeQueryChain([{ deviceId: 'device-1', name: 'Pixel 8' }]);
      db.select.mockReturnValue(chain);

      await expect(repo.getDeviceNames(42, ['device-1', 'device-2', 'device-1'])).resolves.toEqual(new Map([['device-1', 'Pixel 8']]));

      const query = new PgDialect().sqlToQuery((chain.where as ReturnType<typeof vi.fn>).mock.calls[0]![0] as SQL);
      expect(query.sql).toContain('"koreader_device_names"."user_id" = $1');
      expect(query.sql).toContain('"koreader_device_names"."device_id" in ($2, $3)');
      expect(query.params).toEqual([42, 'device-1', 'device-2']);
    });

    it('getDeviceNames answers an empty device list without a query', async () => {
      await expect(repo.getDeviceNames(42, [])).resolves.toEqual(new Map());
      expect(db.select).not.toHaveBeenCalled();
    });

    it('getDeviceNames without devices reads every name the user gave', async () => {
      const chain = makeQueryChain([]);
      db.select.mockReturnValue(chain);

      await repo.getDeviceNames(42);

      const query = new PgDialect().sqlToQuery((chain.where as ReturnType<typeof vi.fn>).mock.calls[0]![0] as SQL);
      expect(query.sql).toBe('"koreader_device_names"."user_id" = $1');
    });

    it('setDeviceName replaces an existing name for the same user and device', async () => {
      const onConflictDoUpdate = vi.fn().mockResolvedValue(undefined);
      const values = vi.fn().mockReturnValue({ onConflictDoUpdate });
      db.insert.mockReturnValue({ values });

      await repo.setDeviceName(42, 'device-1', 'Pixel 8');

      expect(db.insert).toHaveBeenCalledWith(schema.koreaderDeviceNames);
      expect(values).toHaveBeenCalledWith({ userId: 42, deviceId: 'device-1', name: 'Pixel 8' });
      expect(onConflictDoUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          target: [schema.koreaderDeviceNames.userId, schema.koreaderDeviceNames.deviceId],
          set: expect.objectContaining({ name: 'Pixel 8' }),
        }),
      );
    });

    it('clearDeviceName deletes the name for the given user and device', async () => {
      const where = vi.fn().mockResolvedValue(undefined);
      db.delete.mockReturnValue({ where });

      await repo.clearDeviceName(42, 'device-1');

      expect(db.delete).toHaveBeenCalledWith(schema.koreaderDeviceNames);
      const query = new PgDialect().sqlToQuery(where.mock.calls[0]![0] as SQL);
      expect(query.params).toEqual([42, 'device-1']);
    });
  });

  describe('reading progress records', () => {
    it('returns reading progress or null', async () => {
      const row = { id: 1, bookFileId: 10, userId: 42 };
      db.select.mockReturnValueOnce(makeQueryChain([row])).mockReturnValueOnce(makeQueryChain([]));

      await expect(repo.getReadingProgress(10, 42)).resolves.toBe(row);
      await expect(repo.getReadingProgress(10, 42)).resolves.toBeNull();
    });

    it('combines device and web reading progress for the dashboard', async () => {
      const deviceProgress = [{ id: 1 }];
      const readingProgress = { id: 2 };
      const getAllDeviceProgress = vi.spyOn(repo, 'getAllDeviceProgress').mockResolvedValue(deviceProgress as never);
      const getReadingProgress = vi.spyOn(repo, 'getReadingProgress').mockResolvedValue(readingProgress as never);

      await expect(repo.getBookProgressForDashboard(10, 42)).resolves.toEqual({ deviceProgress, readingProgress });
      expect(getAllDeviceProgress).toHaveBeenCalledWith(10, 42);
      expect(getReadingProgress).toHaveBeenCalledWith(10, 42);
    });
  });

  describe('chapters', () => {
    it('returns chapters ordered by chapter index', async () => {
      const rows = [{ chapterIndex: 1 }, { chapterIndex: 2 }];
      db.select.mockReturnValue(makeQueryChain(rows));

      await expect(repo.getChapters(10)).resolves.toBe(rows);
    });
  });

  describe('findBookFileIdByBookId', () => {
    it('returns the book file id when found', async () => {
      db.select.mockReturnValue(makeQueryChain([{ id: 5 }]));

      const result = await repo.findBookFileIdByBookId(10);

      expect(result).toBe(5);
    });

    it('returns null when no primary file exists for the book', async () => {
      db.select.mockReturnValue(makeQueryChain([]));

      const result = await repo.findBookFileIdByBookId(10);

      expect(result).toBeNull();
    });
  });

  describe('getLastFileWriteTime', () => {
    it('returns null when there are no write log entries', async () => {
      db.select.mockReturnValue(makeQueryChain([]));

      const result = await repo.getLastFileWriteTime(1);

      expect(result).toBeNull();
    });

    it('returns the writtenAt date from the latest log entry', async () => {
      const date = new Date('2026-01-01T00:00:00.000Z');
      db.select.mockReturnValue(makeQueryChain([{ writtenAt: date }]));

      const result = await repo.getLastFileWriteTime(1);

      expect(result).toBe(date);
    });
  });

  describe('upsertReadingProgress', () => {
    function mockUpsertChain() {
      const returning = vi.fn().mockResolvedValue([{ bookFileId: 44 }]);
      const onConflictDoUpdate = vi.fn().mockReturnValue({ returning });
      const values = vi.fn().mockReturnValue({ onConflictDoUpdate });
      db.insert.mockReturnValue({ values });
      return { onConflictDoUpdate, values };
    }

    function conflictSet(onConflictDoUpdate: ReturnType<typeof vi.fn>) {
      const arg = onConflictDoUpdate.mock.calls[0]?.[0] as { set?: Record<string, unknown> } | undefined;
      return arg?.set;
    }

    it('upserts percentage and clears stale web locator fields on conflict', async () => {
      const { onConflictDoUpdate, values } = mockUpsertChain();

      await repo.upsertReadingProgress({ bookFileId: 44, userId: 12, percentage: 41.25 });

      expect(db.insert).toHaveBeenCalledTimes(1);
      expect(values).toHaveBeenCalledWith(
        expect.objectContaining({
          bookFileId: 44,
          userId: 12,
          percentage: 41.25,
          cfi: null,
          pageNumber: null,
          koreaderProgress: null,
        }),
      );

      expect(onConflictDoUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          target: expect.any(Array),
          set: expect.objectContaining({
            percentage: 41.25,
            cfi: null,
            pageNumber: null,
            koreaderProgress: null,
            koboLocationSource: null,
            koboLocationType: null,
            koboLocationValue: null,
            koboContentSourceProgressPercent: null,
          }),
        }),
      );

      expect(conflictSet(onConflictDoUpdate)?.['updatedAt']).toBeDefined();
    });

    it('persists a paged position on both the insert and the conflict update', async () => {
      const { onConflictDoUpdate, values } = mockUpsertChain();

      await repo.upsertReadingProgress({ bookFileId: 44, userId: 12, percentage: 30, xpointer: '117', pageNumber: 117 });

      const position = { pageNumber: 117, cfi: null, koreaderProgress: '117', savedFrom: 'KOReader' };
      expect(values).toHaveBeenCalledWith(expect.objectContaining(position));
      expect(conflictSet(onConflictDoUpdate)).toEqual(expect.objectContaining(position));
    });

    it('stamps the text position with when the device read to it', async () => {
      const { onConflictDoUpdate, values } = mockUpsertChain();
      const readAt = new Date('2026-10-17T06:44:16.000Z');

      await repo.upsertReadingProgress({ bookFileId: 44, userId: 12, percentage: 30, readAt });

      expect(values).toHaveBeenCalledWith(expect.objectContaining({ textUpdatedAt: readAt }));
      expect(conflictSet(onConflictDoUpdate)).toEqual(expect.objectContaining({ textUpdatedAt: readAt }));
    });

    it('persists a reflowable position without touching the page column', async () => {
      const { onConflictDoUpdate, values } = mockUpsertChain();

      await repo.upsertReadingProgress({
        bookFileId: 44,
        userId: 12,
        percentage: 30,
        cfi: 'epubcfi(/6/14!/4/2/6)',
        xpointer: '/body/DocFragment[7]',
      });

      expect(values).toHaveBeenCalledWith(expect.objectContaining({ cfi: 'epubcfi(/6/14!/4/2/6)', pageNumber: null }));
      expect(conflictSet(onConflictDoUpdate)).toEqual(expect.objectContaining({ cfi: 'epubcfi(/6/14!/4/2/6)', pageNumber: null }));
    });

    it('clears a stale stored page when the sync carries no page', async () => {
      const { onConflictDoUpdate } = mockUpsertChain();

      await repo.upsertReadingProgress({ bookFileId: 44, userId: 12, percentage: 30, pageNumber: null });

      expect(conflictSet(onConflictDoUpdate)).toEqual(expect.objectContaining({ pageNumber: null }));
    });

    // Regression: sorting by "Last Read" ordered on reading_progress.updated_at, which this path
    // freezes on purpose so it stays a "last local write" marker. A KOReader-only reader therefore
    // kept the timestamp of their first ever sync forever and the sort looked random.
    describe('last-read timestamps in the compiled SQL', () => {
      type Query = { sql: string; params: unknown[] };

      async function compileUpsert(timing: { readAt?: Date; lastReadAt?: Date } = {}) {
        const { db: capturingDb, queries } = createCapturingDb();
        const capturingRepo = new KoreaderRepository(capturingDb as never);

        await capturingRepo.upsertReadingProgress({ bookFileId: 44, userId: 12, percentage: 41.25, ...timing });

        expect(queries).toHaveLength(1);
        return queries[0]!;
      }

      function paramTime({ params }: Query, placeholder: string | undefined) {
        expect(placeholder).toMatch(/^\$\d+$/);
        return new Date(String(params[Number(placeholder!.slice(1)) - 1])).getTime();
      }

      function insertedTime(query: Query, column: string) {
        const match = /^insert into "reading_progress" \(([^)]*)\) values \(([^)]*)\)/.exec(query.sql);
        expect(match).not.toBeNull();
        const columns = match![1]!.split(', ');
        return paramTime(query, match![2]!.split(', ')[columns.indexOf(`"${column}"`)]);
      }

      function conflictLastReadAt(query: Query) {
        const match = /"last_read_at" = greatest\("reading_progress"\."last_read_at", (\$\d+)::timestamptz\)/.exec(query.sql);
        expect(match).not.toBeNull();
        return paramTime(query, match![1]);
      }

      function conflictTextUpdatedAt(query: Query) {
        return paramTime(query, /"text_updated_at" = (\$\d+)/.exec(query.sql)?.[1]);
      }

      it('freezes updated_at and only ever advances last_read_at on conflict', async () => {
        const query = await compileUpsert();

        expect(query.sql).toContain('"updated_at" = "reading_progress"."updated_at"');
        expect(conflictLastReadAt(query)).not.toBeNaN();
      });

      // Regression: a sweep pushes a device's whole shelf at once, and stamping each
      // write with the server's clock ranked every book in it as read in the same few seconds.
      it('stamps last_read_at with when the device read, not when the push arrived', async () => {
        const readAt = new Date('2026-03-04T21:15:00.000Z');

        const query = await compileUpsert({ readAt });

        expect(insertedTime(query, 'last_read_at')).toBe(readAt.getTime());
        expect(conflictLastReadAt(query)).toBe(readAt.getTime());
      });

      it('keeps the reading time for last_read_at when the text position is stamped later', async () => {
        const readAt = new Date('2026-10-17T06:44:16.000Z');
        const lastReadAt = new Date('2026-10-10T17:00:00.000Z');

        const query = await compileUpsert({ readAt, lastReadAt });

        expect(insertedTime(query, 'last_read_at')).toBe(lastReadAt.getTime());
        expect(conflictLastReadAt(query)).toBe(lastReadAt.getTime());
        expect(insertedTime(query, 'text_updated_at')).toBe(readAt.getTime());
        expect(conflictTextUpdatedAt(query)).toBe(readAt.getTime());
      });

      it("falls back to the write's own time when the device gives none", async () => {
        const before = Date.now();
        const query = await compileUpsert();
        const after = Date.now();

        for (const stamped of [insertedTime(query, 'last_read_at'), conflictLastReadAt(query)]) {
          expect(stamped).toBeGreaterThanOrEqual(before);
          expect(stamped).toBeLessThanOrEqual(after);
        }
      });
    });
  });

  describe('file naming settings', () => {
    it('reads the saved account pattern and falls back to null', async () => {
      db.query.koreaderUserSettings.findFirst
        .mockResolvedValueOnce({ defaultFileNamingPattern: '{authors}/{title}' })
        .mockResolvedValueOnce(undefined);

      await expect(repo.getKoreaderUserDefaultPattern(7)).resolves.toBe('{authors}/{title}');
      await expect(repo.getKoreaderUserDefaultPattern(7)).resolves.toBeNull();
    });

    it('upserts the account-level pattern', async () => {
      const onConflictDoUpdate = vi.fn().mockResolvedValue(undefined);
      const values = vi.fn().mockReturnValue({ onConflictDoUpdate });
      db.insert.mockReturnValue({ values });

      await repo.setKoreaderUserDefaultPattern(7, '{title}');

      expect(values).toHaveBeenCalledWith({ userId: 7, defaultFileNamingPattern: '{title}' });
      expect(onConflictDoUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          set: expect.objectContaining({ defaultFileNamingPattern: '{title}', updatedAt: expect.any(Date) }),
        }),
      );
    });

    it('reads device settings and returns null when no override exists', async () => {
      const settings = {
        userId: 7,
        deviceId: 'device-1',
        fileNamingPattern: '{title}',
        seriesFileNamingPattern: '{series}/{title}',
        standaloneFileNamingPattern: 'Standalone/{title}',
      };
      db.select.mockReturnValue(makeQueryChain([settings]));
      db.query.koreaderDeviceSettings.findFirst.mockResolvedValueOnce(settings).mockResolvedValueOnce(undefined);

      await expect(repo.getDeviceFileNamingPatterns(7)).resolves.toEqual([settings]);
      await expect(repo.getDeviceFileNamingPattern(7, 'device-1')).resolves.toBe(settings);
      await expect(repo.getDeviceFileNamingPattern(7, 'missing')).resolves.toBeNull();
    });

    it('upserts and clears a device-specific override', async () => {
      const config = {
        fileNamingPattern: '{title}',
        seriesFileNamingPattern: '{series}/{title}',
        standaloneFileNamingPattern: 'Standalone/{title}',
      };
      const onConflictDoUpdate = vi.fn().mockResolvedValue(undefined);
      const values = vi.fn().mockReturnValue({ onConflictDoUpdate });
      db.insert.mockReturnValue({ values });
      const where = vi.fn().mockResolvedValue(undefined);
      db.delete.mockReturnValue({ where });

      await repo.setDeviceFileNamingPattern(7, 'device-1', config);
      await repo.clearDeviceFileNamingPattern(7, 'device-1');

      expect(values).toHaveBeenCalledWith({ userId: 7, deviceId: 'device-1', ...config });
      expect(onConflictDoUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ set: expect.objectContaining({ ...config, updatedAt: expect.any(Date) }) }),
      );
      expect(db.delete).toHaveBeenCalledTimes(1);
      expect(where).toHaveBeenCalledTimes(1);
    });
  });
});

describe('KoreaderRepository.findBooksByTitleKeys', () => {
  it('short-circuits without a title or an accessible library', async () => {
    const captured = createCapturingDb();
    const repository = await makeRepository(captured.db);

    await expect(repository.findBooksByTitleKeys([], null, null, 26)).resolves.toEqual([]);
    await expect(repository.findBooksByTitleKeys(['lab alpha'], [], null, 26)).resolves.toEqual([]);
    expect(captured.queries).toHaveLength(0);
  });

  it('looks titles up by the indexed lowercase title, capped per title and scoped to present books in the libraries', async () => {
    const captured = createCapturingDb();
    const repository = await makeRepository(captured.db);

    await repository.findBooksByTitleKeys(['lab alpha', 'lab beta'], [3, 4], null, 26);

    expect(captured.queries).toHaveLength(1);
    const query = captured.queries[0]!;
    expect(query.sql).toContain('lower("book_metadata"."title") in');
    expect(query.sql).toContain('row_number() over (partition by lower("book_metadata"."title")');
    expect(query.sql).toContain('"books"."status" =');
    expect(query.sql).toContain('"books"."library_id" in');
    expect(query.sql).toContain('"books"."primary_file_id"');
    expect(query.sql).not.toContain('"book_tags"');
    expect(query.params).toEqual(expect.arrayContaining(['lab alpha', 'lab beta', 'present', 3, 4, 26]));
  });

  it('applies the content filters it is given', async () => {
    const captured = createCapturingDb();
    const repository = await makeRepository(captured.db);

    await repository.findBooksByTitleKeys(
      ['lab alpha'],
      null,
      { includeTagIds: [9], includeGenreIds: [], excludeTagIds: [], excludeGenreIds: [] },
      26,
    );

    expect(captured.queries[0]!.sql).toContain('"book_tags"');
    expect(captured.queries[0]!.sql).not.toContain('"books"."library_id" in');
  });
});

describe('KoreaderRepository.listBookHashLinks', () => {
  it('reports whether each linked copy can place positions in the linked file', async () => {
    const captured = createCapturingDb();
    const repository = await makeRepository(captured.db);

    await repository.listBookHashLinks(7, 100, [1]);

    expect(captured.queries[0]!.sql).toContain('"book_files"."file_hash" = "koreader_book_hash_links"."hash"');
    expect(captured.queries[0]!.sql).toContain("'kobo_download'");
  });
});
