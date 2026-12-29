import { PgDialect, getTableConfig } from 'drizzle-orm/pg-core';

import {
  annotations,
  bookmarks,
  readerDefaultPreferences,
  readerPreferences,
  readingProgress,
  readingSessionSyncCursors,
  readingSessions,
  userReadingDailyStats,
} from './reader';

const fkByColumn = (table: unknown) => {
  const config = getTableConfig(table as never);
  return new Map(
    config.foreignKeys.map((fk) => [
      fk
        .reference()
        .columns.map((col) => col.name)
        .join(','),
      fk,
    ]),
  );
};

describe('reader schema', () => {
  it('uses a composite primary key for reading progress and indexes by user', () => {
    const config = getTableConfig(readingProgress);
    const pkColumns = config.primaryKeys.map((pk) => pk.columns.map((col) => col.name));
    const indexNames = config.indexes.map((idx) => idx.config.name);

    expect(pkColumns).toContainEqual(['book_file_id', 'user_id']);
    expect(indexNames).toContain('reading_progress_user_id_idx');
    expect(readingProgress.percentage.default).toBe(0);
    expect(readingProgress.updatedAt.onUpdateFn?.()).toBeInstanceOf(Date);
  });

  it('tracks last read separately from the row update timestamp', () => {
    const config = getTableConfig(readingProgress);
    const indexNames = config.indexes.map((idx) => idx.config.name);

    // Ordering by "last read" needs an always-advancing column: updated_at is deliberately
    // frozen by the KOReader sync path so it can act as a "last local write" marker.
    expect(readingProgress.lastReadAt.notNull).toBe(true);
    expect(readingProgress.lastReadAt.hasDefault).toBe(true);
    expect(readingProgress.lastReadAt.onUpdateFn?.()).toBeInstanceOf(Date);
    expect(indexNames).toContain('reading_progress_user_last_read_at_idx');
    expect(indexNames).not.toContain('reading_progress_user_updated_at_idx');
  });

  it('stores reading sessions with idempotency and time indexes', () => {
    const config = getTableConfig(readingSessions);
    const uniqueIndexes = config.indexes.filter((idx) => idx.config.unique);
    const indexNames = config.indexes.map((idx) => idx.config.name);
    const fkMap = fkByColumn(readingSessions);

    expect(uniqueIndexes.some((idx) => idx.config.name === 'rs_user_session_id_uidx')).toBe(true);
    expect(indexNames).toContain('rs_user_started_at_idx');
    expect(indexNames).toContain('rs_book_file_started_at_idx');
    expect(indexNames).toContain('rs_user_book_file_idx');
    expect(indexNames).toContain('rs_user_book_source_device_started_idx');
    expect(fkMap.get('user_id')?.onDelete).toBe('cascade');
    expect(fkMap.get('book_file_id')?.onDelete).toBe('cascade');
  });

  it('keeps cumulative sync cursors isolated by user, book, source, and device', () => {
    const config = getTableConfig(readingSessionSyncCursors);
    const pkColumns = config.primaryKeys.map((pk) => pk.columns.map((col) => col.name));
    const fkMap = fkByColumn(readingSessionSyncCursors);

    expect(pkColumns).toContainEqual(['user_id', 'book_id', 'source', 'source_device_key']);
    expect(fkMap.get('user_id')?.onDelete).toBe('cascade');
    expect(fkMap.get('book_id')?.onDelete).toBe('cascade');
  });

  it('stores user daily reading aggregates keyed by user, library, and day', () => {
    const config = getTableConfig(userReadingDailyStats);
    const pkColumns = config.primaryKeys.map((pk) => pk.columns.map((col) => col.name));
    const indexNames = config.indexes.map((idx) => idx.config.name);
    const fkMap = fkByColumn(userReadingDailyStats);

    expect(pkColumns).toContainEqual(['user_id', 'library_id', 'day']);
    expect(indexNames).toContain('urds_user_day_idx');
    expect(indexNames).not.toContain('urds_user_library_day_idx');
    expect(fkMap.get('user_id')?.onDelete).toBe('cascade');
    expect(fkMap.get('library_id')?.onDelete).toBe('cascade');
    expect(userReadingDailyStats.updatedAt.onUpdateFn?.()).toBeInstanceOf(Date);
  });

  it('enforces cascade deletes and bookmark uniqueness by logical location', () => {
    const bookmarkFks = fkByColumn(bookmarks);
    const annotationFks = fkByColumn(annotations);
    const bookmarkConfig = getTableConfig(bookmarks);
    const bookmarkIndexNames = bookmarkConfig.indexes.map((idx) => idx.config.name);

    expect(bookmarkFks.get('user_id')?.onDelete).toBe('cascade');
    expect(bookmarkFks.get('book_id')?.onDelete).toBe('cascade');
    expect(bookmarkIndexNames).toContain('bookmarks_user_book_idx');
    expect(bookmarkIndexNames).toContain('bookmarks_user_book_cfi_uidx');
    expect(bookmarkIndexNames).toContain('bookmarks_user_book_pos_uidx');
    expect(annotationFks.get('user_id')?.onDelete).toBe('cascade');
    expect(annotationFks.get('book_id')?.onDelete).toBe('cascade');
    expect(annotations.color.default).toBe('yellow');
    expect(annotations.style.default).toBe('highlight');
  });

  it('frees a deleted audio bookmark position but keeps CFI tombstones unique for KOReader revival', () => {
    const dialect = new PgDialect();
    const predicates = new Map(getTableConfig(bookmarks).indexes.map((idx) => [idx.config.name, idx.config.where]));
    const positionPredicate = dialect.sqlToQuery(predicates.get('bookmarks_user_book_pos_uidx')!).sql;
    const cfiPredicate = dialect.sqlToQuery(predicates.get('bookmarks_user_book_cfi_uidx')!).sql;

    expect(positionPredicate).toContain('"deleted_at" is null');
    expect(cfiPredicate).not.toContain('deleted_at');
  });

  it('anchors a PDF page bookmark in its own nullable column, apart from the one-based device page', () => {
    expect(bookmarks.pageIndex.name).toBe('page_index');
    expect(bookmarks.pageIndex.notNull).toBe(false);
    expect(bookmarks.pageIndex.getSQLType()).toBe('integer');
    expect(bookmarks.pageno.name).toBe('pageno');
  });

  it('keeps one live bookmark per user, book, file and page, and frees a deleted page', () => {
    const dialect = new PgDialect();
    const index = getTableConfig(bookmarks).indexes.find((idx) => idx.config.name === 'bookmarks_user_book_file_page_uidx');

    expect(index?.config.unique).toBe(true);
    expect(index?.config.columns.map((col) => (col as { name: string }).name)).toEqual(['user_id', 'book_id', 'book_file_id', 'page_index']);
    const predicate = dialect.sqlToQuery(index!.config.where!).sql;
    expect(predicate).toContain('"page_index" is not null');
    expect(predicate).toContain('"deleted_at" is null');
  });

  it('lets a bookmark hold a page index or a CFI or a position, never a mix', () => {
    const check = getTableConfig(bookmarks).checks.find((c) => c.name === 'bookmarks_page_index_chk');

    expect(check).toBeDefined();
    const sqlText = new PgDialect().sqlToQuery(check!.value).sql;
    expect(sqlText).toContain('"page_index" is null or');
    expect(sqlText).toContain('"page_index" >= 0');
    expect(sqlText).toContain('"cfi" is null');
    expect(sqlText).toContain('"position_seconds" is null');
  });

  it('keeps the CFI and audio position indexes clear of page rows', () => {
    const dialect = new PgDialect();
    const predicates = new Map(getTableConfig(bookmarks).indexes.map((idx) => [idx.config.name, idx.config.where]));

    expect(dialect.sqlToQuery(predicates.get('bookmarks_user_book_cfi_uidx')!).sql).toContain('"cfi" is not null');
    expect(dialect.sqlToQuery(predicates.get('bookmarks_user_book_pos_uidx')!).sql).toContain('"position_seconds" is not null');
  });

  it('keeps reader preference uniqueness scoped to user and format/file', () => {
    const defaultConfig = getTableConfig(readerDefaultPreferences);
    const perBookConfig = getTableConfig(readerPreferences);

    const defaultUniqueIndex = defaultConfig.indexes.find((idx) => idx.config.name === 'rdp_user_format_idx');
    const perBookUniqueIndex = perBookConfig.indexes.find((idx) => idx.config.name === 'rp_user_file_idx');

    expect(defaultUniqueIndex?.config.unique).toBe(true);
    expect(defaultUniqueIndex?.config.columns.map((col) => col.name)).toEqual(['user_id', 'format_group']);
    expect(perBookUniqueIndex?.config.unique).toBe(true);
    expect(perBookUniqueIndex?.config.columns.map((col) => col.name)).toEqual(['user_id', 'book_file_id']);
  });
});
