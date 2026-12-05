import { books } from '../../../db/schema/books';

import { assembleBookCards, assembleCollapsedBookCards, collapseBookCards } from './assemble-book-cards';

function makeBookRow(id: number, overrides?: Partial<Parameters<typeof assembleBookCards>[0][number]>) {
  return {
    id,
    status: 'ready',
    coverAspectRatio: '2/3',
    folderPath: `/books/folder-${id}`,
    addedAt: new Date('2024-01-01T00:00:00.000Z'),
    title: `Book ${id}`,
    seriesName: null,
    seriesIndex: null,
    publishedDate: null,
    publishedYear: null,
    language: null,
    rating: null,
    coverSource: null,
    lockedFields: null,
    subtitle: null,
    publisher: null,
    editionName: null,
    pageCount: null,
    isbn13: null,
    hardcoverId: null,
    hardcoverEditionId: null,
    ...overrides,
  };
}

describe('assembleBookCards', () => {
  it('preserves each book library ID for permission checks', () => {
    const cards = assembleBookCards([makeBookRow(1, { libraryId: 7 }), makeBookRow(2, { libraryId: 8 })], [], [], [], []);
    expect(cards.map((card) => card.libraryId)).toEqual([7, 8]);
  });

  it('assembles a simple book card with authors and files', () => {
    const rows = [makeBookRow(1)];
    const authorRows = [{ bookId: 1, name: 'Author A' }];
    const fileRows = [{ bookId: 1, id: 10, format: 'epub', role: 'primary', sizeBytes: null }];

    const [card] = assembleBookCards(rows, authorRows, fileRows, [], []);

    expect(card.id).toBe(1);
    expect(card.title).toBe('Book 1');
    expect(card.authors).toEqual(['Author A']);
    expect(card.files).toEqual([{ id: 10, format: 'epub', role: 'primary', sizeBytes: null }]);
    expect(card.coverAspectRatio).toBe('2/3');
  });

  it('counts the chapters of a volume kept as one archive per chapter, a chapter in two formats once, without leaking file paths', () => {
    const chapter = (id: number, name: string) => ({
      bookId: 1,
      id,
      absolutePath: `/manga/Series/Volume 01/${name}`,
      format: name.split('.').pop()!,
      role: 'content',
      sizeBytes: null,
    });
    const fileRows = [chapter(10, 'Chapter 1.cbz'), chapter(11, 'Chapter 2.cbz'), chapter(12, 'Chapter 2.cbr'), chapter(13, 'Omake.cbz')];

    const [card] = assembleBookCards([makeBookRow(1, { primaryFileId: 10 })], [], fileRows, [], []);

    expect(card.chapterCount).toBe(3);
    expect(JSON.stringify(card.files)).not.toContain('/manga/');
  });

  it('gives a book of one comic archive no chapter count', () => {
    const fileRows = [{ bookId: 1, id: 10, absolutePath: '/comics/Issue 1.cbz', format: 'cbz', role: 'content', sizeBytes: null }];

    const [card] = assembleBookCards([makeBookRow(1)], [], fileRows, [], []);

    expect(card).not.toHaveProperty('chapterCount');
  });

  it('preserves square library cover slots independently of file format', () => {
    const rows = [makeBookRow(1, { coverAspectRatio: '1/1' })];
    const fileRows = [{ bookId: 1, id: 10, format: 'epub', role: 'primary', sizeBytes: null }];

    const [card] = assembleBookCards(rows, [], fileRows, [], []);

    expect(card.coverAspectRatio).toBe('1/1');
  });

  it('normalizes an invalid stored cover ratio to portrait', () => {
    const rows = [makeBookRow(1, { coverAspectRatio: 'invalid' })];

    const [card] = assembleBookCards(rows, [], [], [], []);

    expect(card.coverAspectRatio).toBe('2/3');
  });

  it('includes updatedAt, metadataScore, and file size when present', () => {
    const rows = [makeBookRow(1, { updatedAt: new Date('2024-02-01T00:00:00.000Z'), metadataScore: 88 })];
    const fileRows = [{ bookId: 1, id: 10, format: 'epub', role: 'primary', sizeBytes: 4096 }];

    const [card] = assembleBookCards(rows, [], fileRows, [], []);

    expect(card.updatedAt).toBe('2024-02-01T00:00:00.000Z');
    expect(card.metadataScore).toBe(88);
    expect(card.files).toEqual([{ id: 10, format: 'epub', role: 'primary', sizeBytes: 4096 }]);
  });

  // Issue #1143: a user-typed added date such as year 0025 decoded to an Invalid Date, and
  // serializing the card threw RangeError, so every listing that contained the book 500'd.
  it.each(['0025-08-25 00:00:00+00', '0013-01-01 00:00:00+00', '0050-06-15 00:00:00+00', '0001-01-01 00:00:00+00'])(
    'serializes a book whose added date came back from Postgres as %s',
    (stored) => {
      const rows = [makeBookRow(1, { addedAt: books.addedAt.mapFromDriverValue(stored) })];

      const [card] = assembleBookCards(rows, [], [], [], []);

      expect(card.addedAt).toBe(`${stored.slice(0, 10)}T00:00:00.000Z`);
    },
  );

  it('passes through Hardcover book and edition identifiers', () => {
    const rows = [makeBookRow(1, { hardcoverId: 'new-orleans-rush', hardcoverEditionId: '8941973' })];

    const [card] = assembleBookCards(rows, [], [], [], []);

    expect(card.hardcoverId).toBe('new-orleans-rush');
    expect(card.hardcoverEditionId).toBe('8941973');
  });

  it('includes EPUB media-overlay capability when present on file rows', () => {
    const rows = [makeBookRow(1)];
    const fileRows = [
      {
        bookId: 1,
        id: 10,
        format: 'epub',
        role: 'primary',
        sizeBytes: 4096,
        mediaOverlayAvailable: true,
        mediaOverlayDurationSeconds: 42,
        mediaOverlayCheckedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    ];

    const [card] = assembleBookCards(rows, [], fileRows, [], []);

    expect(card.files).toEqual([
      { id: 10, format: 'epub', role: 'primary', sizeBytes: 4096, mediaOverlay: { available: true, durationSeconds: 42 } },
    ]);
  });

  it('falls back to basename of folderPath when title is null', () => {
    const rows = [makeBookRow(2, { title: null, folderPath: '/books/my-book-folder' })];

    const [card] = assembleBookCards(rows, [], [], [], []);

    expect(card.title).toBe('my-book-folder');
  });

  it('returns reading progress from primary file', () => {
    const rows = [makeBookRow(1)];
    const fileRows = [
      { bookId: 1, id: 10, format: 'epub', role: 'primary', sizeBytes: null },
      { bookId: 1, id: 11, format: 'pdf', role: 'supplemental', sizeBytes: null },
    ];
    const progressRows = [
      { bookFileId: 10, percentage: 45 },
      { bookFileId: 11, percentage: 80 },
    ];

    const [card] = assembleBookCards(rows, [], fileRows, [], progressRows);

    expect(card.readingProgress).toBe(45);
  });

  it('falls back to the first content file for progress when no primary file exists', () => {
    const rows = [makeBookRow(1)];
    const fileRows = [
      { bookId: 1, id: 10, format: 'jpg', role: 'cover', sizeBytes: null },
      { bookId: 1, id: 11, format: 'pdf', role: 'content', sizeBytes: null },
    ];
    const progressRows = [{ bookFileId: 11, percentage: 30 }];

    const [card] = assembleBookCards(rows, [], fileRows, [], progressRows);

    expect(card.readingProgress).toBe(30);
    expect(card.files.find((file) => file.role === 'primary')?.id).toBe(11);
  });

  it('never makes a cover or sidecar the primary', () => {
    const rows = [makeBookRow(1)];
    const fileRows = [
      { bookId: 1, id: 10, format: 'jpg', role: 'cover', sizeBytes: null },
      { bookId: 1, id: 11, format: 'opf', role: 'metadata', sizeBytes: null },
    ];

    const [card] = assembleBookCards(rows, [], fileRows, [], [{ bookFileId: 10, percentage: 30 }]);

    expect(card.files.some((file) => file.role === 'primary')).toBe(false);
    expect(card.readingProgress).toBeNull();
  });

  it('returns null readingProgress when there are no files', () => {
    const rows = [makeBookRow(1)];
    const [card] = assembleBookCards(rows, [], [], [], []);
    expect(card.readingProgress).toBeNull();
  });

  it('returns null readingProgress when progress is not recorded for the file', () => {
    const rows = [makeBookRow(1)];
    const fileRows = [{ bookId: 1, id: 10, format: 'epub', role: 'primary', sizeBytes: null }];

    const [card] = assembleBookCards(rows, [], fileRows, [], []);

    expect(card.readingProgress).toBeNull();
  });

  it('assembles genres per book', () => {
    const rows = [makeBookRow(1)];
    const genreRows = [
      { bookId: 1, name: 'Fiction' },
      { bookId: 1, name: 'Sci-Fi' },
    ];

    const [card] = assembleBookCards(rows, [], [], genreRows, []);

    expect(card.genres).toEqual(['Fiction', 'Sci-Fi']);
  });

  it('processes multiple books independently', () => {
    const rows = [makeBookRow(1), makeBookRow(2)];
    const authorRows = [
      { bookId: 1, name: 'Author A' },
      { bookId: 2, name: 'Author B' },
    ];

    const cards = assembleBookCards(rows, authorRows, [], [], []);

    expect(cards[0].authors).toEqual(['Author A']);
    expect(cards[1].authors).toEqual(['Author B']);
  });

  it('returns empty arrays for books with no related data', () => {
    const rows = [makeBookRow(1)];
    const [card] = assembleBookCards(rows, [], [], [], []);

    expect(card.authors).toEqual([]);
    expect(card.files).toEqual([]);
    expect(card.genres).toEqual([]);
  });

  it('formats addedAt as ISO string', () => {
    const addedAt = new Date('2024-06-15T10:30:00.000Z');
    const rows = [makeBookRow(1, { addedAt })];

    const [card] = assembleBookCards(rows, [], [], [], []);

    expect(card.addedAt).toBe('2024-06-15T10:30:00.000Z');
  });

  it('returns an empty array when given no book rows', () => {
    const cards = assembleBookCards([], [], [], [], []);
    expect(cards).toEqual([]);
  });

  it('sets hasCover to false when coverSource is null', () => {
    const rows = [makeBookRow(1, { coverSource: null })];
    const [card] = assembleBookCards(rows, [], [], [], []);
    expect(card.hasCover).toBe(false);
  });

  it('sets hasCover to true when coverSource is non-null', () => {
    const rows = [makeBookRow(1, { coverSource: 'extracted' })];
    const [card] = assembleBookCards(rows, [], [], [], []);
    expect(card.hasCover).toBe(true);
  });

  it('marks cards with metadata locks', () => {
    const rows = [makeBookRow(1, { lockedFields: ['title'] })];

    const [card] = assembleBookCards(rows, [], [], [], []);

    expect(card.hasMetadataLocks).toBe(true);
    expect(card.lockedFields).toEqual(['title']);
  });

  it('marks cards without metadata locks as unlocked', () => {
    const rows = [makeBookRow(1, { lockedFields: [] })];

    const [card] = assembleBookCards(rows, [], [], [], []);

    expect(card.hasMetadataLocks).toBe(false);
    expect(card.lockedFields).toEqual([]);
  });

  it('returns empty lockedFields when lockedFields row is null', () => {
    const rows = [makeBookRow(1, { lockedFields: null })];

    const [card] = assembleBookCards(rows, [], [], [], []);

    expect(card.hasMetadataLocks).toBe(false);
    expect(card.lockedFields).toEqual([]);
  });

  it('normalizes lockedFields by filtering out unknown field names', () => {
    const rows = [makeBookRow(1, { lockedFields: ['title', 'unknownField', 'authors'] })];

    const [card] = assembleBookCards(rows, [], [], [], []);

    expect(card.lockedFields).toEqual(['title', 'authors']);
    expect(card.hasMetadataLocks).toBe(true);
  });

  it('returns lockedFields with multiple known fields', () => {
    const rows = [makeBookRow(1, { lockedFields: ['title', 'authors', 'seriesName', 'cover'] })];

    const [card] = assembleBookCards(rows, [], [], [], []);

    expect(card.lockedFields).toEqual(['title', 'authors', 'seriesName', 'cover']);
    expect(card.hasMetadataLocks).toBe(true);
  });

  it('includes all optional metadata fields', () => {
    const rows = [
      makeBookRow(1, { seriesName: 'Dune', seriesIndex: '1', publishedDate: '1965-08-01', publishedYear: 1965, language: 'en', rating: 5 }),
    ];

    const [card] = assembleBookCards(rows, [], [], [], []);

    expect(card.seriesName).toBe('Dune');
    expect(card.seriesIndex).toBe('1');
    expect(card.publishedDate).toBe('1965-08-01');
    expect(card.publishedYear).toBe(1965);
    expect(card.language).toBe('en');
    expect(card.rating).toBe(5);
  });

  it('returns null for all optional fields when absent', () => {
    const rows = [makeBookRow(1)];
    const [card] = assembleBookCards(rows, [], [], [], []);

    expect(card.seriesName).toBeNull();
    expect(card.seriesIndex).toBeNull();
    expect(card.publishedDate).toBeNull();
    expect(card.publishedYear).toBeNull();
    expect(card.language).toBeNull();
    expect(card.rating).toBeNull();
  });

  it('handles a book with progress percentage of 0', () => {
    const rows = [makeBookRow(1)];
    const fileRows = [{ bookId: 1, id: 10, format: 'epub', role: 'primary', sizeBytes: null }];
    const progressRows = [{ bookFileId: 10, percentage: 0 }];

    const [card] = assembleBookCards(rows, [], fileRows, [], progressRows);

    // 0 is a valid progress value, not null
    expect(card.readingProgress).toBe(0);
  });

  it('populates narrators from narratorRows', () => {
    const rows = [makeBookRow(1)];
    const narratorRows = [
      { bookId: 1, name: 'Narrator A' },
      { bookId: 1, name: 'Narrator B' },
    ];
    const [card] = assembleBookCards(rows, [], [], [], [], [], narratorRows);
    expect(card.narrators).toEqual(['Narrator A', 'Narrator B']);
  });

  it('returns empty narrators array when no narratorRows for book', () => {
    const rows = [makeBookRow(1)];
    const [card] = assembleBookCards(rows, [], [], [], []);
    expect(card.narrators).toEqual([]);
  });

  it('maps subtitle, publisher, edition name, pageCount, isbn13 from row', () => {
    const rows = [makeBookRow(1, { subtitle: 'A Subtitle', publisher: 'Pub', editionName: 'Full Cast', pageCount: 300, isbn13: '9780000000000' })];
    const [card] = assembleBookCards(rows, [], [], [], []);
    expect(card.subtitle).toBe('A Subtitle');
    expect(card.publisher).toBe('Pub');
    expect(card.editionName).toBe('Full Cast');
    expect(card.pageCount).toBe(300);
    expect(card.isbn13).toBe('9780000000000');
  });

  it('returns null for subtitle, publisher, edition name, pageCount, isbn13 when absent', () => {
    const rows = [makeBookRow(1)];
    const [card] = assembleBookCards(rows, [], [], [], []);
    expect(card.subtitle).toBeNull();
    expect(card.publisher).toBeNull();
    expect(card.editionName).toBeNull();
    expect(card.pageCount).toBeNull();
    expect(card.isbn13).toBeNull();
  });

  it('populates tags from tagRows', () => {
    const rows = [makeBookRow(1)];
    const tagRows = [
      { bookId: 1, name: 'sci-fi' },
      { bookId: 1, name: 'classic' },
    ];
    const [card] = assembleBookCards(rows, [], [], [], [], [], [], tagRows);
    expect(card.tags).toEqual(['sci-fi', 'classic']);
  });

  it('returns empty tags array when no tagRows for book', () => {
    const rows = [makeBookRow(1)];
    const [card] = assembleBookCards(rows, [], [], [], []);
    expect(card.tags).toEqual([]);
  });

  it('assigns tags to correct books in multi-book assembly', () => {
    const rows = [makeBookRow(1), makeBookRow(2)];
    const tagRows = [
      { bookId: 1, name: 'fiction' },
      { bookId: 2, name: 'non-fiction' },
      { bookId: 2, name: 'history' },
    ];
    const cards = assembleBookCards(rows, [], [], [], [], [], [], tagRows);
    expect(cards[0].tags).toEqual(['fiction']);
    expect(cards[1].tags).toEqual(['non-fiction', 'history']);
  });
});

function makeCollapsedRow(id: number, overrides?: Record<string, unknown>) {
  return {
    id,
    status: 'ready',
    coverAspectRatio: '2/3',
    primaryFileId: null,
    folderPath: `/books/folder-${id}`,
    addedAt: new Date('2024-01-01T00:00:00.000Z'),
    title: `Book ${id}`,
    seriesName: 'Test Series',
    seriesIndex: String(id),
    publishedYear: null,
    language: null,
    rating: null,
    coverSource: null,
    lockedFields: null,
    subtitle: null,
    publisher: null,
    editionName: null,
    pageCount: null,
    isbn13: null,
    bookCount: 3,
    readCount: 1,
    coverBookIds: [id],
    seriesLatestAddedAt: new Date('2024-06-01T00:00:00.000Z'),
    firstVolumeBookId: id,
    latestVolumeBookId: id,
    firstUnreadBookId: id,
    ...overrides,
  };
}

function makeBookCard(id: number, overrides?: Record<string, unknown>) {
  return {
    id,
    status: 'ready',
    coverAspectRatio: '2/3' as const,
    title: `Book ${id}`,
    authors: [] as string[],
    seriesName: null as string | null,
    seriesIndex: null as string | null,
    files: [] as { id: number; format: string | null; role: string }[],
    publishedYear: null,
    language: null,
    genres: [] as string[],
    rating: null,
    readingProgress: null,
    readStatus: null as { status: string } | null,
    addedAt: '2024-01-01T00:00:00.000Z',
    hasCover: false,
    hasMetadataLocks: false,
    lockedFields: [] as string[],
    subtitle: null as string | null,
    publisher: null as string | null,
    pageCount: null as number | null,
    isbn13: null as string | null,
    hardcoverId: null as string | null,
    hardcoverEditionId: null as string | null,
    narrators: [] as string[],
    ...overrides,
  };
}

describe('assembleCollapsedBookCards', () => {
  it('sets collapsedSeries on rows with non-null bookCount', () => {
    const rows = [makeCollapsedRow(1)];
    const [card] = assembleCollapsedBookCards(rows, [], [], [], []);

    expect(card!.collapsedSeries).toBeDefined();
    expect(card!.collapsedSeries!.bookCount).toBe(3);
    expect(card!.collapsedSeries!.readCount).toBe(1);
    expect(card!.collapsedSeries!.coverBookIds).toEqual([1]);
    expect(card!.collapsedSeries!.firstVolumeBookId).toBe(1);
    expect(card!.collapsedSeries!.latestVolumeBookId).toBe(1);
    expect(card!.collapsedSeries!.firstUnreadBookId).toBe(1);
  });

  it('does not set collapsedSeries on rows with null bookCount (standalones)', () => {
    const rows = [makeCollapsedRow(1, { bookCount: null })];
    const [card] = assembleCollapsedBookCards(rows, [], [], [], []);

    expect(card!.collapsedSeries).toBeUndefined();
  });

  it('converts seriesLatestAddedAt Date to ISO string', () => {
    const date = new Date('2024-06-15T12:00:00.000Z');
    const rows = [makeCollapsedRow(1, { seriesLatestAddedAt: date })];
    const [card] = assembleCollapsedBookCards(rows, [], [], [], []);

    expect(card!.collapsedSeries!.seriesLatestAddedAt).toBe('2024-06-15T12:00:00.000Z');
  });

  it('sets seriesLatestAddedAt to null when date is null', () => {
    const rows = [makeCollapsedRow(1, { seriesLatestAddedAt: null })];
    const [card] = assembleCollapsedBookCards(rows, [], [], [], []);

    expect(card!.collapsedSeries!.seriesLatestAddedAt).toBeNull();
  });

  it('sets coverBookIds to empty array when null', () => {
    const rows = [makeCollapsedRow(1, { coverBookIds: null })];
    const [card] = assembleCollapsedBookCards(rows, [], [], [], []);

    expect(card!.collapsedSeries!.coverBookIds).toEqual([]);
  });

  it('serializes cover timestamps for collapsed series covers', () => {
    const rows = [
      makeCollapsedRow(1, {
        updatedAt: new Date('2024-01-15T00:00:00.000Z'),
        coverBookIds: [2, 3],
        coverUpdatedAtByBookId: {
          2: new Date('2024-02-01T00:00:00.000Z'),
          3: null,
        },
      }),
    ];
    const [card] = assembleCollapsedBookCards(rows, [], [], [], []);

    expect(card!.collapsedSeries!.coverUpdatedAtByBookId).toEqual({
      1: '2024-01-15T00:00:00.000Z',
      2: '2024-02-01T00:00:00.000Z',
      3: null,
    });
  });

  it('passes through firstVolumeBookId, latestVolumeBookId, and firstUnreadBookId', () => {
    const rows = [makeCollapsedRow(5, { firstVolumeBookId: 10, latestVolumeBookId: 30, firstUnreadBookId: 20 })];
    const [card] = assembleCollapsedBookCards(rows, [], [], [], []);

    expect(card!.collapsedSeries!.firstVolumeBookId).toBe(10);
    expect(card!.collapsedSeries!.latestVolumeBookId).toBe(30);
    expect(card!.collapsedSeries!.firstUnreadBookId).toBe(20);
  });

  it('sets volume IDs to null when source values are null', () => {
    const rows = [makeCollapsedRow(1, { firstVolumeBookId: null, latestVolumeBookId: null, firstUnreadBookId: null })];
    const [card] = assembleCollapsedBookCards(rows, [], [], [], []);

    expect(card!.collapsedSeries!.firstVolumeBookId).toBeNull();
    expect(card!.collapsedSeries!.latestVolumeBookId).toBeNull();
    expect(card!.collapsedSeries!.firstUnreadBookId).toBeNull();
  });

  it('preserves base card fields alongside collapsedSeries', () => {
    const rows = [makeCollapsedRow(10, { title: 'Book Ten' })];
    const authorRows = [{ bookId: 10, name: 'Author X' }];
    const [card] = assembleCollapsedBookCards(rows, authorRows, [], [], []);

    expect(card!.title).toBe('Book Ten');
    expect(card!.authors).toEqual(['Author X']);
    expect(card!.collapsedSeries).toBeDefined();
  });
});

describe('collapseBookCards', () => {
  it('returns empty array for empty input', () => {
    expect(collapseBookCards([])).toEqual([]);
  });

  it('returns standalone books unchanged (no collapsedSeries)', () => {
    const cards = [makeBookCard(1, { title: 'Alpha' }), makeBookCard(2, { title: 'Beta' })];
    const result = collapseBookCards(cards);

    expect(result).toHaveLength(2);
    expect(result.every((c) => c.collapsedSeries === undefined)).toBe(true);
  });

  it('collapses multiple books in the same series into one card', () => {
    const cards = [
      makeBookCard(1, { seriesName: 'Dune', seriesIndex: '1' }),
      makeBookCard(2, { seriesName: 'Dune', seriesIndex: '2' }),
      makeBookCard(3, { seriesName: 'Dune', seriesIndex: '3' }),
    ];
    const result = collapseBookCards(cards);

    expect(result).toHaveLength(1);
    expect(result[0]!.collapsedSeries!.bookCount).toBe(3);
  });

  it('collapses series case-insensitively', () => {
    const cards = [makeBookCard(1, { seriesName: 'DUNE', seriesIndex: '1' }), makeBookCard(2, { seriesName: 'dune', seriesIndex: '2' })];
    const result = collapseBookCards(cards);

    expect(result).toHaveLength(1);
    expect(result[0]!.collapsedSeries!.bookCount).toBe(2);
  });

  it('treats books with null seriesName as standalones', () => {
    const cards = [makeBookCard(1, { seriesName: null }), makeBookCard(2, { seriesName: '  ' })];
    const result = collapseBookCards(cards);

    expect(result).toHaveLength(2);
    expect(result.every((c) => c.collapsedSeries === undefined)).toBe(true);
  });

  it('picks representative with lowest seriesIndex', () => {
    const cards = [
      makeBookCard(3, { seriesName: 'Mistborn', seriesIndex: '3' }),
      makeBookCard(1, { seriesName: 'Mistborn', seriesIndex: '1' }),
      makeBookCard(2, { seriesName: 'Mistborn', seriesIndex: '2' }),
    ];
    const result = collapseBookCards(cards);

    expect(result[0]!.id).toBe(1);
  });

  it('falls back to addedAt order when seriesIndex is null', () => {
    const cards = [
      makeBookCard(2, { seriesName: 'Arc', seriesIndex: null, addedAt: '2024-03-01T00:00:00.000Z' }),
      makeBookCard(1, { seriesName: 'Arc', seriesIndex: null, addedAt: '2024-01-01T00:00:00.000Z' }),
    ];
    const result = collapseBookCards(cards);

    expect(result[0]!.id).toBe(1);
  });

  it('prefers books with indexes over books without when sorting', () => {
    const cards = [makeBookCard(2, { seriesName: 'Arc', seriesIndex: null }), makeBookCard(1, { seriesName: 'Arc', seriesIndex: '1' })];
    const result = collapseBookCards(cards);

    expect(result[0]!.id).toBe(1);
  });

  it('counts readCount correctly', () => {
    const cards = [
      makeBookCard(1, { seriesName: 'Series', readStatus: { status: 'read' } }),
      makeBookCard(2, { seriesName: 'Series', readStatus: { status: 'reading' } }),
      makeBookCard(3, { seriesName: 'Series', readStatus: { status: 'read' } }),
    ];
    const result = collapseBookCards(cards);

    expect(result[0]!.collapsedSeries!.readCount).toBe(2);
  });

  it('includes bookCount equal to group size', () => {
    const cards = [makeBookCard(1, { seriesName: 'S' }), makeBookCard(2, { seriesName: 'S' }), makeBookCard(3, { seriesName: 'S' })];
    const result = collapseBookCards(cards);

    expect(result[0]!.collapsedSeries!.bookCount).toBe(3);
  });

  it('prefers books with covers for coverBookIds', () => {
    const cards = [
      makeBookCard(1, { seriesName: 'S', seriesIndex: '1', hasCover: false }),
      makeBookCard(2, { seriesName: 'S', seriesIndex: '2', hasCover: true }),
      makeBookCard(3, { seriesName: 'S', seriesIndex: '3', hasCover: true }),
    ];
    const result = collapseBookCards(cards);

    expect(result[0]!.collapsedSeries!.coverBookIds).toEqual([2, 3]);
  });

  it('includes child cover timestamps when collapsing book cards client-side', () => {
    const cards = [
      makeBookCard(1, { seriesName: 'S', seriesIndex: '1', updatedAt: '2024-02-01T00:00:00.000Z' }),
      makeBookCard(2, { seriesName: 'S', seriesIndex: '2', updatedAt: null, addedAt: '2024-03-01T00:00:00.000Z' }),
    ];
    const result = collapseBookCards(cards);

    expect(result[0]!.collapsedSeries!.coverUpdatedAtByBookId).toEqual({
      1: '2024-02-01T00:00:00.000Z',
      2: '2024-03-01T00:00:00.000Z',
    });
  });

  it('falls back to all sorted books when none have covers', () => {
    const cards = [
      makeBookCard(1, { seriesName: 'S', seriesIndex: '1', hasCover: false }),
      makeBookCard(2, { seriesName: 'S', seriesIndex: '2', hasCover: false }),
    ];
    const result = collapseBookCards(cards);

    expect(result[0]!.collapsedSeries!.coverBookIds).toEqual([1, 2]);
  });

  it('caps coverBookIds at 4', () => {
    const cards = Array.from({ length: 6 }, (_, i) => makeBookCard(i + 1, { seriesName: 'BigSeries', seriesIndex: String(i + 1), hasCover: true }));
    const result = collapseBookCards(cards);

    expect(result[0]!.collapsedSeries!.coverBookIds).toHaveLength(4);
  });

  it('returns results in first-occurrence order, preserving input sequence', () => {
    const cards = [
      makeBookCard(1, { title: 'Zephyr', seriesName: null }),
      makeBookCard(2, { seriesName: 'Amber', seriesIndex: '1', title: null }),
      makeBookCard(3, { title: 'Mango', seriesName: null }),
      makeBookCard(4, { seriesName: 'Cobalt', seriesIndex: '1', title: null }),
    ];
    const result = collapseBookCards(cards);

    const keys = result.map((c) => (c.seriesName?.trim() ?? c.title ?? '').toLowerCase());
    expect(keys).toEqual(['zephyr', 'amber', 'mango', 'cobalt']);
  });

  it('keeps multiple distinct series separate', () => {
    const cards = [
      makeBookCard(1, { seriesName: 'Alpha' }),
      makeBookCard(2, { seriesName: 'Alpha' }),
      makeBookCard(3, { seriesName: 'Beta' }),
      makeBookCard(4, { seriesName: 'Beta' }),
      makeBookCard(5, { seriesName: 'Beta' }),
    ];
    const result = collapseBookCards(cards);

    expect(result).toHaveLength(2);
    const alpha = result.find((c) => c.seriesName === 'Alpha');
    const beta = result.find((c) => c.seriesName === 'Beta');
    expect(alpha!.collapsedSeries!.bookCount).toBe(2);
    expect(beta!.collapsedSeries!.bookCount).toBe(3);
  });

  it('sets firstVolumeBookId to the first book by series index', () => {
    const cards = [
      makeBookCard(3, { seriesName: 'S', seriesIndex: '3' }),
      makeBookCard(1, { seriesName: 'S', seriesIndex: '1' }),
      makeBookCard(2, { seriesName: 'S', seriesIndex: '2' }),
    ];
    const result = collapseBookCards(cards);

    expect(result[0]!.collapsedSeries!.firstVolumeBookId).toBe(1);
  });

  it('sets latestVolumeBookId to the last book by series index', () => {
    const cards = [
      makeBookCard(1, { seriesName: 'S', seriesIndex: '1' }),
      makeBookCard(3, { seriesName: 'S', seriesIndex: '3' }),
      makeBookCard(2, { seriesName: 'S', seriesIndex: '2' }),
    ];
    const result = collapseBookCards(cards);

    expect(result[0]!.collapsedSeries!.latestVolumeBookId).toBe(3);
  });

  it('sets firstUnreadBookId to the first unread book by series index', () => {
    const cards = [
      makeBookCard(1, { seriesName: 'S', seriesIndex: '1', readStatus: { status: 'read' } }),
      makeBookCard(2, { seriesName: 'S', seriesIndex: '2', readStatus: { status: 'reading' } }),
      makeBookCard(3, { seriesName: 'S', seriesIndex: '3', readStatus: null }),
    ];
    const result = collapseBookCards(cards);

    expect(result[0]!.collapsedSeries!.firstUnreadBookId).toBe(2);
  });

  it('sets firstUnreadBookId to null when all books are read', () => {
    const cards = [
      makeBookCard(1, { seriesName: 'S', seriesIndex: '1', readStatus: { status: 'read' } }),
      makeBookCard(2, { seriesName: 'S', seriesIndex: '2', readStatus: { status: 'read' } }),
    ];
    const result = collapseBookCards(cards);

    expect(result[0]!.collapsedSeries!.firstUnreadBookId).toBeNull();
  });

  it('sets firstUnreadBookId to first volume when no read statuses exist', () => {
    const cards = [
      makeBookCard(1, { seriesName: 'S', seriesIndex: '1', readStatus: null }),
      makeBookCard(2, { seriesName: 'S', seriesIndex: '2', readStatus: null }),
    ];
    const result = collapseBookCards(cards);

    expect(result[0]!.collapsedSeries!.firstUnreadBookId).toBe(1);
  });

  it('sets all three volume IDs to the same book for single-book series', () => {
    const cards = [makeBookCard(42, { seriesName: 'Solo', seriesIndex: '1' })];
    const result = collapseBookCards(cards);

    expect(result[0]!.collapsedSeries!.firstVolumeBookId).toBe(42);
    expect(result[0]!.collapsedSeries!.latestVolumeBookId).toBe(42);
    expect(result[0]!.collapsedSeries!.firstUnreadBookId).toBe(42);
  });

  it('handles null series indices correctly for volume IDs', () => {
    const cards = [
      makeBookCard(2, { seriesName: 'S', seriesIndex: null, addedAt: '2024-03-01T00:00:00.000Z' }),
      makeBookCard(1, { seriesName: 'S', seriesIndex: '1', addedAt: '2024-01-01T00:00:00.000Z' }),
    ];
    const result = collapseBookCards(cards);

    expect(result[0]!.collapsedSeries!.firstVolumeBookId).toBe(1);
    expect(result[0]!.collapsedSeries!.latestVolumeBookId).toBe(1);
  });

  it('falls back to last sorted book when all series indices are null', () => {
    const cards = [
      makeBookCard(1, { seriesName: 'S', seriesIndex: null, addedAt: '2024-01-01T00:00:00.000Z' }),
      makeBookCard(2, { seriesName: 'S', seriesIndex: null, addedAt: '2024-03-01T00:00:00.000Z' }),
    ];
    const result = collapseBookCards(cards);

    expect(result[0]!.collapsedSeries!.firstVolumeBookId).toBe(1);
    expect(result[0]!.collapsedSeries!.latestVolumeBookId).toBe(2);
  });

  it('does not treat null-index book as latest volume when numeric indexes exist', () => {
    const cards = [
      makeBookCard(1, { seriesName: 'S', seriesIndex: '1' }),
      makeBookCard(2, { seriesName: 'S', seriesIndex: '5' }),
      makeBookCard(3, { seriesName: 'S', seriesIndex: null }),
    ];
    const result = collapseBookCards(cards);

    expect(result[0]!.collapsedSeries!.latestVolumeBookId).toBe(2);
  });
});
