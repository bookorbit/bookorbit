import { type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it, vi } from 'vitest';

import { findDeletedSessionIds, findReaderChangedSessions, readingSessionEditMark, recordSessionDeletions } from './reading-session-edits';

const dialect = new PgDialect();
const from = new Date('2026-04-15T10:00:00.000Z');
const to = new Date('2026-04-15T10:30:00.000Z');

function makeExecutor(...answers: unknown[][]) {
  const conditions: SQL[] = [];
  const where = vi.fn((condition: SQL) => {
    conditions.push(condition);
    return Promise.resolve(answers.shift() ?? []);
  });
  const values = vi.fn().mockReturnValue({ onConflictDoNothing: vi.fn().mockResolvedValue(undefined) });
  const executor = { select: vi.fn().mockReturnValue({ from: vi.fn().mockReturnValue({ where }) }), insert: vi.fn().mockReturnValue({ values }) };
  return { executor: executor as never, select: executor.select, insert: executor.insert, values, conditions };
}

describe('readingSessionEditMark', () => {
  it('keeps an original that was recorded before over the values being replaced', () => {
    const { originalStartedAt, originalEndedAt, originalDurationSeconds } = readingSessionEditMark();
    expect([originalStartedAt, originalEndedAt, originalDurationSeconds].map((value) => dialect.sqlToQuery(value).sql)).toEqual([
      'coalesce("reading_sessions"."original_started_at", "reading_sessions"."started_at")',
      'coalesce("reading_sessions"."original_ended_at", "reading_sessions"."ended_at")',
      'coalesce("reading_sessions"."original_duration_seconds", "reading_sessions"."duration_seconds")',
    ]);
  });
});

describe('findReaderChangedSessions', () => {
  const scope = { userId: 1, bookId: 2, source: 'koreader' as const, from, to };
  const recorded = (sessionId: string) => ({ sessionId, sourceDeviceKey: null, startedAt: from, endedAt: to, durationSeconds: 1800 });

  it('answers with the changed and the deleted ones', async () => {
    const { executor } = makeExecutor([recorded('changed')], [recorded('deleted')]);
    await expect(findReaderChangedSessions(executor, scope)).resolves.toEqual([recorded('changed'), recorded('deleted')]);
  });

  it('looks for a KOReader file on every book, and without one on the book alone', async () => {
    const { executor, conditions } = makeExecutor();
    await findReaderChangedSessions(executor, scope);
    await findReaderChangedSessions(executor, { ...scope, bookFileId: 72 });

    const [onBook, , changedOnFile, deletedOnFile] = conditions.map((condition) => dialect.sqlToQuery(condition));
    expect(onBook!.sql).not.toContain('"book_file_id"');
    expect(changedOnFile!.sql).toContain('("reading_sessions"."book_id" = $2 or "reading_sessions"."book_file_id" = $3)');
    expect(deletedOnFile!.params).toContain('kor:%:72:%');
  });

  it('takes a prefix literally, wildcards in a device id included', async () => {
    const { executor, conditions } = makeExecutor();
    await findReaderChangedSessions(executor, { ...scope, sessionIdPrefixes: ['kor:v2-ab:', 'kor:my_%50:'] });

    expect(conditions).toHaveLength(2);
    for (const condition of conditions)
      expect(dialect.sqlToQuery(condition).params).toEqual(expect.arrayContaining(['kor:v2-ab:%', 'kor:my\\_\\%50:%']));
  });
});

describe('findDeletedSessionIds', () => {
  it('asks nothing about nothing', async () => {
    const { executor, select } = makeExecutor();
    await expect(findDeletedSessionIds(executor, 1, [])).resolves.toEqual(new Set());
    expect(select).not.toHaveBeenCalled();
  });
});

describe('recordSessionDeletions', () => {
  const deletion = {
    userId: 1,
    bookId: 2,
    sessionId: 'web-1',
    source: 'web' as const,
    sourceDeviceKey: null,
    startedAt: from,
    endedAt: to,
    durationSeconds: 1800,
  };
  const row = { ...deletion, originalStartedAt: null, originalEndedAt: null, originalDurationSeconds: null };

  it('leaves out what was entered by hand, and writes nothing when that is all', async () => {
    const { executor, insert, values } = makeExecutor();
    await recordSessionDeletions(executor, [{ ...row, source: 'manual' }]);
    expect(insert).not.toHaveBeenCalled();

    await recordSessionDeletions(executor, [{ ...row, source: 'manual' }, row]);
    expect(values).toHaveBeenCalledExactlyOnceWith([deletion]);
  });
});
