vi.mock('drizzle-orm', () => {
  const sqlTag = Object.assign(
    vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => ({ type: 'sql', text: strings.join(''), values })),
    {
      raw: vi.fn((value: string) => ({ type: 'raw', value })),
    },
  );

  return {
    sql: sqlTag,
  };
});

import { BadRequestException } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import { BookSortBuilder } from './book-sort-builder.service';

describe('BookSortBuilder', () => {
  let service: BookSortBuilder;

  beforeEach(() => {
    service = new BookSortBuilder();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it('returns default title sort when no sorts are provided', () => {
    const result = service.build([]);

    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ type: 'sql', text: '  ASC NULLS LAST' });
  });

  it('still falls back to title for an empty sort inside a collection query', () => {
    const result = service.build([], 7, undefined, { defaultCollectionId: 42 });

    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ type: 'sql', text: '  ASC NULLS LAST' });
    expect(result[0]?.values).not.toContain(42);
  });

  it('builds collectionOrder as a correlated lookup of the membership position', () => {
    const raw = (sql as unknown as { raw: vi.Mock }).raw;

    const result = service.build([{ field: 'collectionOrder', dir: 'asc' }], 7, undefined, { defaultCollectionId: 42 });

    expect(result).toHaveLength(2);
    expect(result[0]?.text).toContain('SELECT');
    expect(result[0]?.text).toContain('NULLS LAST');
    expect(result[0]?.values).toContain(42);
    expect(raw).toHaveBeenCalledWith('ASC');
  });

  it('honours a descending collectionOrder', () => {
    const raw = (sql as unknown as { raw: vi.Mock }).raw;

    service.build([{ field: 'collectionOrder', dir: 'desc' }], 7, undefined, { defaultCollectionId: 42 });

    expect(raw).toHaveBeenCalledWith('DESC');
  });

  it('rejects collectionOrder outside a collection scope', () => {
    expect(() => service.build([{ field: 'collectionOrder', dir: 'asc' }], 7)).toThrow(
      new BadRequestException('collectionOrder sort requires a collection scope'),
    );
  });

  it('rejects collectionOrder with an unusable collection id', () => {
    expect(() => service.build([{ field: 'collectionOrder', dir: 'asc' }], 7, undefined, { defaultCollectionId: 0 })).toThrow(
      new BadRequestException('Invalid collection id for collectionOrder sort'),
    );
  });

  it('builds simple field sorts for title asc and desc', () => {
    const raw = (sql as unknown as { raw: vi.Mock }).raw;

    const ascResult = service.build([{ field: 'title', dir: 'asc' }]);
    const descResult = service.build([{ field: 'title', dir: 'desc' }]);

    expect(ascResult).toHaveLength(2);
    expect(descResult).toHaveLength(2);
    expect(raw.mock.calls).toEqual([['COLLATE "C"'], ['ASC'], ['COLLATE "C"'], ['DESC']]);
  });

  it('builds the first published year sort on its own column', () => {
    const result = service.build([{ field: 'originalPublishedYear', dir: 'asc' }]) as unknown as Array<{ values: unknown[] }>;

    expect(result[0]?.values[0]).toMatchObject({ name: 'original_published_year' });
  });

  it('builds weighted relevance sorting when a query is present', () => {
    const raw = (sql as unknown as { raw: vi.Mock }).raw;

    const result = service.build([{ field: 'relevance', dir: 'desc' }], 42, undefined, { query: 'dune' });

    expect(result).toHaveLength(3);
    expect(result[0]).toMatchObject({ type: 'sql' });
    expect(result[1]).toMatchObject({ type: 'sql', text: '  ASC NULLS LAST' });
    expect(raw).toHaveBeenCalledWith('DESC');
  });

  it('rejects relevance sorting without a query', () => {
    expect(() => service.build([{ field: 'relevance', dir: 'desc' }], 42)).toThrow(
      new BadRequestException('relevance sort requires a non-empty search query'),
    );
  });

  it('builds author sort with the denormalized sort key', () => {
    const raw = (sql as unknown as { raw: vi.Mock }).raw;

    const result = service.build([{ field: 'author', dir: 'asc' }]);

    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ type: 'sql', text: '  NULLS LAST' });
    expect(raw).toHaveBeenCalledWith('ASC');
  });

  it('builds fileSize sort over every file of the book', () => {
    const raw = (sql as unknown as { raw: vi.Mock }).raw;

    const result = service.build([{ field: 'fileSize', dir: 'desc' }]);

    expect(result).toHaveLength(2);
    expect(raw).toHaveBeenCalledWith('(SELECT sum(bf.size_bytes) FROM book_files bf WHERE bf.book_id = books.id) DESC NULLS LAST');
  });

  it('builds format sort with a correlated subquery', () => {
    const raw = (sql as unknown as { raw: vi.Mock }).raw;

    const result = service.build([{ field: 'format', dir: 'asc' }]);

    expect(result).toHaveLength(2);
    expect(raw).toHaveBeenCalledWith(expect.stringContaining('SELECT bf.format FROM book_files'));
  });

  it('builds publishedDate sort with published year fallback', () => {
    const raw = (sql as unknown as { raw: vi.Mock }).raw;

    const result = service.build([{ field: 'publishedDate', dir: 'asc' }]);

    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ type: 'sql', text: expect.stringContaining('coalesce(') });
    expect(result[0]?.text).toContain('make_date(');
    expect(raw).toHaveBeenCalledWith('ASC');
  });

  it('builds random sort with md5 hash expression', () => {
    const raw = (sql as unknown as { raw: vi.Mock }).raw;
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-01-15T00:00:00Z'));

    const result = service.build([{ field: 'random', dir: 'desc' }], 7);

    expect(result).toHaveLength(3);
    expect(result[0]).toMatchObject({ type: 'sql', text: expect.stringContaining('md5(') });
    expect(result[0]?.values[1]).toBe(Math.floor(new Date('2025-01-15T00:00:00Z').getTime() / 86_400_000) + 7);
    expect(raw).toHaveBeenNthCalledWith(1, 'DESC');
    expect(raw).toHaveBeenNthCalledWith(2, 'DESC');
  });

  it('uses the supplied shuffle seed instead of the daily fallback', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-01-15T00:00:00Z'));

    const result = service.build([{ field: 'random', dir: 'asc' }], 7, undefined, { randomSeed: 12345 });

    expect(result[0]?.values[1]).toBe(12345);
  });

  it('falls back to the daily seed when the supplied shuffle seed is out of range', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-01-15T00:00:00Z'));

    const result = service.build([{ field: 'random', dir: 'asc' }], 7, undefined, { randomSeed: -1 });

    expect(result[0]?.values[1]).toBe(Math.floor(new Date('2025-01-15T00:00:00Z').getTime() / 86_400_000) + 7);
  });

  it('throws for readProgress sort without userId', () => {
    expect(() => service.build([{ field: 'readProgress', dir: 'asc' }])).toThrow(
      new BadRequestException('readProgress sort requires an authenticated user'),
    );
  });

  it('builds readProgress sort with userId', () => {
    const raw = (sql as unknown as { raw: vi.Mock }).raw;

    const result = service.build([{ field: 'readProgress', dir: 'asc' }], 42);

    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ type: 'sql', text: expect.stringContaining('SELECT max(rp.percentage)') });
    expect(result[0]?.values[0]).toBe(42);
    expect(raw).toHaveBeenCalledWith('ASC');
  });

  it('throws for lastReadAt sort without userId', () => {
    expect(() => service.build([{ field: 'lastReadAt', dir: 'asc' }])).toThrow(
      new BadRequestException('lastReadAt sort requires an authenticated user'),
    );
  });

  // reading_progress.updated_at is frozen by the KOReader sync path, so ordering on it left
  // KOReader-only readers with an effectively random "Last Read" order.
  it('orders lastReadAt on the joined last-read row set, not a per-row subquery', () => {
    const result = service.build([{ field: 'lastReadAt', dir: 'desc' }], 42);

    expect(result[0]?.values).toEqual([
      { type: 'raw', value: 'book_last_read.last_read_at' },
      { type: 'raw', value: 'DESC' },
    ]);
  });

  it('throws for finishedAt sort without userId', () => {
    expect(() => service.build([{ field: 'finishedAt', dir: 'asc' }])).toThrow(
      new BadRequestException('finishedAt sort requires an authenticated user'),
    );
  });

  it('throws for startedAt sort without userId', () => {
    expect(() => service.build([{ field: 'startedAt', dir: 'asc' }])).toThrow(
      new BadRequestException('startedAt sort requires an authenticated user'),
    );
  });

  it('builds startedAt sort with userId', () => {
    const raw = (sql as unknown as { raw: vi.Mock }).raw;

    const result = service.build([{ field: 'startedAt', dir: 'desc' }], 42);

    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ type: 'sql', text: expect.stringContaining('SELECT ubs.started_at FROM user_book_status ubs') });
    expect(result[0]?.values[0]).toBe(42);
    expect(raw).toHaveBeenCalledWith('DESC');
  });

  it('throws for rating sort without userId', () => {
    expect(() => service.build([{ field: 'rating', dir: 'asc' }])).toThrow(new BadRequestException('rating sort requires an authenticated user'));
  });

  it('throws for readStatus sort without userId', () => {
    expect(() => service.build([{ field: 'readStatus', dir: 'asc' }])).toThrow(
      new BadRequestException('readStatus sort requires an authenticated user'),
    );
  });

  it('builds readStatus sort that coalesces a missing status row to unread', () => {
    const raw = (sql as unknown as { raw: vi.Mock }).raw;

    const result = service.build([{ field: 'readStatus', dir: 'asc' }], 42);

    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({
      type: 'sql',
      text: expect.stringContaining('COALESCE((SELECT ubs.status FROM user_book_status ubs'),
    });
    expect(result[0]?.text).toContain("), 'unread') ");
    expect(result[0]?.values[0]).toBe(42);
    expect(raw).toHaveBeenCalledWith('ASC');
  });

  it('keeps explicit unread and missing-row books in the same sort group when sorted with a secondary author key', () => {
    const result = service.build(
      [
        { field: 'readStatus', dir: 'asc' },
        { field: 'author', dir: 'asc' },
      ],
      42,
    );

    expect(result).toHaveLength(3);
    expect(result[0]?.text).toContain('COALESCE(');
    expect(result[0]?.text).toContain("'unread'");
    expect(result[1]?.text).toContain(' NULLS LAST');
  });

  it('adds series name fallback when sorting by seriesIndex without series sort', () => {
    const raw = (sql as unknown as { raw: vi.Mock }).raw;

    const result = service.build([{ field: 'seriesIndex', dir: 'desc' }]);

    // Unit rank, issue date, run, unnumbered issue, number, literal tie break, then the series key, series id and book id.
    expect(result).toHaveLength(9);
    expect(raw.mock.calls.map(([value]) => value).filter((value) => value !== 'COLLATE "C"')).toEqual(Array(7).fill('DESC'));
    expect(raw).toHaveBeenCalledWith('COLLATE "C"');
  });

  it('does not add series name fallback when series is already sorted', () => {
    const raw = (sql as unknown as { raw: vi.Mock }).raw;

    const result = service.build([
      { field: 'series', dir: 'asc' },
      { field: 'seriesIndex', dir: 'desc' },
    ]);

    expect(result).toHaveLength(9);
    expect(raw.mock.calls.map(([value]) => value)).toEqual(['COLLATE "C"', 'ASC', 'ASC', ...Array(5).fill('DESC')]);
  });

  it('adds multiple sorts in the requested order', () => {
    const raw = (sql as unknown as { raw: vi.Mock }).raw;

    const result = service.build([
      { field: 'language', dir: 'asc' },
      { field: 'metadataScore', dir: 'desc' },
      { field: 'publisher', dir: 'asc' },
    ]);

    expect(result).toHaveLength(4);
    expect(raw).toHaveBeenNthCalledWith(1, 'ASC');
    expect(raw).toHaveBeenNthCalledWith(2, 'DESC');
    expect(raw).toHaveBeenNthCalledWith(3, 'ASC');
  });

  it('skips unknown sort fields silently', () => {
    const raw = (sql as unknown as { raw: vi.Mock }).raw;

    const result = service.build([{ field: 'unknown', dir: 'asc' } as never]);

    expect(result).toHaveLength(2);
    expect(raw).toHaveBeenCalledExactlyOnceWith('COLLATE "C"');
  });

  it('skips invalid sort directions', () => {
    const raw = (sql as unknown as { raw: vi.Mock }).raw;

    const result = service.build([{ field: 'title', dir: 'asc; DROP TABLE books' } as never]);

    expect(result).toHaveLength(2);
    expect(raw).toHaveBeenCalledExactlyOnceWith('COLLATE "C"');
  });

  describe('custom metadata field sorts', () => {
    it.each([
      ['text', 'value_text'],
      ['url', 'value_text'],
      ['number', 'value_number'],
      ['date', 'value_date'],
      ['boolean', 'value_boolean'],
    ] as const)('orders %s fields by %s', (type, column) => {
      const raw = (sql as unknown as { raw: vi.Mock }).raw;

      const result = service.build([{ field: 'custom:7', dir: 'asc' }], 42, new Map([[7, type]]));

      expect(result).toHaveLength(2);
      expect(result[0]).toMatchObject({ type: 'sql', text: expect.stringContaining('FROM book_custom_metadata_values v') });
      expect(result[0]?.text).toContain(' NULLS LAST');
      expect(raw).toHaveBeenCalledWith(column);
      expect(raw).toHaveBeenCalledWith('ASC');
    });

    it('binds the field id as a parameter rather than inlining it', () => {
      const result = service.build([{ field: 'custom:7', dir: 'desc' }], 42, new Map([[7, 'text']]));

      expect(result[0]?.values).toContain(7);
    });

    it('drops the tier when the field is archived or deleted, falling back to the default order', () => {
      const raw = (sql as unknown as { raw: vi.Mock }).raw;

      const result = service.build([{ field: 'custom:7', dir: 'asc' }], 42, new Map());

      expect(result).toHaveLength(2);
      expect(raw).toHaveBeenCalledExactlyOnceWith('COLLATE "C"');
    });

    it('drops the tier when no field types were resolved at all', () => {
      const result = service.build([{ field: 'custom:7', dir: 'asc' }], 42);

      expect(result).toHaveLength(2);
    });

    it('keeps the remaining tiers when one custom field no longer resolves', () => {
      const raw = (sql as unknown as { raw: vi.Mock }).raw;

      const result = service.build(
        [
          { field: 'custom:7', dir: 'asc' },
          { field: 'title', dir: 'desc' },
        ],
        42,
        new Map(),
      );

      expect(result).toHaveLength(2);
      expect(raw.mock.calls).toEqual([['COLLATE "C"'], ['DESC']]);
    });

    it('ignores custom-looking fields that are not valid references', () => {
      const raw = (sql as unknown as { raw: vi.Mock }).raw;

      const result = service.build([{ field: 'custom:0 OR 1=1', dir: 'asc' } as never], 42, new Map([[0, 'text']]));

      expect(result).toHaveLength(2);
      expect(raw).toHaveBeenCalledExactlyOnceWith('COLLATE "C"');
    });
  });
});
