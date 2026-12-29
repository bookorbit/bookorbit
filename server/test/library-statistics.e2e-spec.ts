import { randomUUID } from 'crypto';
import { hash } from 'bcryptjs';
import {
  LIBRARY_STATS_ROUTES,
  METADATA_FETCH_AGES,
  METADATA_HEALTH_FIELDS,
  READ_SO_FAR_GROUPS,
  STATISTICS_LENS_KINDS,
  formatStatisticsLens,
  type BooksPage,
  type JumpBucketsResponse,
  type LibraryStatsCard,
  type LibraryStatsResponses,
  type ReadSoFarGroup,
  type StatisticsLens,
} from '@bookorbit/types';
import { eq } from 'drizzle-orm';

import * as schema from '../src/db/schema';
import { closeE2EContext, createE2EContext, seedLibrary, type E2EContext } from './e2e/app-harness';

const TIMEOUT = 180_000;
const E2E_ROOT = `/tmp/bookorbit-library-stats-${randomUUID()}`;
const ZONE = 'America/New_York';
const GIB = 1024 * 1024 * 1024;

type Reader = { id: number; token: string };
type Library = { libraryId: number; libraryFolderId: number };
type Expectation = { lens: StatisticsLens; libraryIds: number[] | null; count: number; where: string };

const READ_FIELDS: Record<ReadSoFarGroup, 'finished' | 'reading' | 'paused' | 'notStarted'> = {
  finished: 'finished',
  reading: 'reading',
  paused: 'paused',
  'not-started': 'notStarted',
};

/**
 * Library Stats against real SQL. Every number a card reports for a set of books has a lens, and the
 * list that lens opens must hold exactly that many books: for one library, several, the default set
 * that leaves out a library hidden from Statistics, and a hidden library asked for by id. Another
 * reader's library and statuses never count, linked editions are listed one by one, and a library
 * with no books still answers every card.
 */
describe('Library statistics (docker e2e)', { timeout: TIMEOUT }, () => {
  let ctx: E2EContext;
  let libA: Library;
  let libB: Library;
  let libC: Library;
  let libEmpty: Library;
  let libStranger: Library;
  let reader: Reader;
  let stranger: Reader;
  let sequence = 0;
  const tag = randomUUID().slice(0, 8);
  const ids = {} as Record<'a1' | 'a2' | 'a3' | 'a4' | 'a5' | 'a6' | 'b1' | 'b2' | 'c1' | 'c2' | 'x1', number>;
  const narratorIds = {} as Record<'n1' | 'n2', number>;

  async function createUser(username: string, libraryIds: number[], settings: Record<string, unknown>): Promise<Reader> {
    const password = 'LibraryStats123!';
    const [user] = await ctx.db
      .insert(schema.users)
      .values({
        username,
        name: 'Library Stats',
        passwordHash: await hash(password, 4),
        isDefaultPassword: false,
        provisioningMethod: 'local',
        settings,
      })
      .returning({ id: schema.users.id });
    for (const libraryId of libraryIds) {
      await ctx.db.insert(schema.userLibraryAccess).values({ userId: user.id, libraryId, accessLevel: 'viewer' });
    }
    const login = await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username, password } });
    expect(login.statusCode).toBe(200);
    return { id: user.id, token: (login.json() as { accessToken: string }).accessToken };
  }

  async function named<T extends typeof schema.authors | typeof schema.genres | typeof schema.narrators>(table: T, name: string): Promise<number> {
    const [row] = await ctx.db
      .insert(table as typeof schema.genres)
      .values({ name })
      .returning({ id: (table as typeof schema.genres).id });
    return row.id;
  }

  async function createBook(
    library: Library,
    input: {
      files: { format: string | null; bytes: number; role?: string }[];
      metadata?: Partial<typeof schema.bookMetadata.$inferInsert> | null;
      addedAt: string;
      status?: 'present' | 'missing' | 'processing';
      authorIds?: number[];
      genreIds?: number[];
      narratorIds?: number[];
    },
  ): Promise<number> {
    sequence++;
    const [book] = await ctx.db
      .insert(schema.books)
      .values({
        libraryId: library.libraryId,
        libraryFolderId: library.libraryFolderId,
        folderPath: `library-stats-${sequence}`,
        addedAt: new Date(input.addedAt),
        status: input.status ?? 'present',
      })
      .returning({ id: schema.books.id });
    let primaryFileId: number | null = null;
    for (const [index, file] of input.files.entries()) {
      const [row] = await ctx.db
        .insert(schema.bookFiles)
        .values({
          bookId: book.id,
          libraryFolderId: library.libraryFolderId,
          absolutePath: `${E2E_ROOT}/library-stats-${sequence}-${index}.${file.format ?? 'bin'}`,
          relPath: `library-stats-${sequence}-${index}.${file.format ?? 'bin'}`,
          ino: BigInt(700_000 + sequence * 10 + index),
          sizeBytes: file.bytes,
          format: file.format,
          role: file.role ?? 'content',
        })
        .returning({ id: schema.bookFiles.id });
      if (primaryFileId === null && (file.role ?? 'content') === 'content') primaryFileId = row.id;
    }
    if (primaryFileId !== null) await ctx.db.update(schema.books).set({ primaryFileId }).where(eq(schema.books.id, book.id));
    if (input.metadata !== null)
      await ctx.db.insert(schema.bookMetadata).values({ bookId: book.id, title: `Book ${sequence} ${tag}`, ...input.metadata });
    for (const [displayOrder, authorId] of (input.authorIds ?? []).entries()) {
      await ctx.db.insert(schema.bookAuthors).values({ bookId: book.id, authorId, displayOrder });
    }
    for (const genreId of input.genreIds ?? []) await ctx.db.insert(schema.bookGenres).values({ bookId: book.id, genreId });
    for (const [displayOrder, narratorId] of (input.narratorIds ?? []).entries()) {
      await ctx.db.insert(schema.bookNarrators).values({ bookId: book.id, narratorId, displayOrder });
    }
    return book.id;
  }

  function query(libraryIds: number[] | null, extra: Record<string, string> = {}): string {
    const params = new URLSearchParams(extra);
    for (const id of libraryIds ?? []) params.append('libraryIds', String(id));
    const text = params.toString();
    return text ? `?${text}` : '';
  }

  async function card<C extends LibraryStatsCard>(who: Reader, name: C, libraryIds: number[] | null): Promise<LibraryStatsResponses[C]> {
    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/statistics/${LIBRARY_STATS_ROUTES[name]}${query(libraryIds)}`,
      headers: { authorization: `Bearer ${who.token}` },
    });
    expect(response.statusCode, `${name}: ${response.body}`).toBe(200);
    return response.json() as LibraryStatsResponses[C];
  }

  async function list(who: Reader, lens: string | null, libraryIds: number[] | null, body: Record<string, unknown> = {}) {
    return ctx.app.inject({
      method: 'POST',
      url: `/api/v1/statistics/books/query${query(libraryIds, lens === null ? {} : { lens })}`,
      headers: { authorization: `Bearer ${who.token}` },
      payload: { sort: [{ field: 'title', dir: 'asc' }], pagination: { page: 0, size: 200 }, ...body },
    });
  }

  async function listed(who: Reader, lens: StatisticsLens, libraryIds: number[] | null, body: Record<string, unknown> = {}): Promise<BooksPage> {
    const response = await list(who, formatStatisticsLens(lens), libraryIds, body);
    expect(response.statusCode, `${formatStatisticsLens(lens)}: ${response.body}`).toBe(201);
    return response.json() as BooksPage;
  }

  /** Every lens a card names, with the count the card gave it. */
  async function expectationsFor(libraryIds: number[] | null): Promise<{ covered: number[]; expectations: Expectation[] }> {
    const expectations: Expectation[] = [];
    const add = (lens: StatisticsLens, count: number, where: string, scope: number[] | null = libraryIds) =>
      expectations.push({ lens, libraryIds: scope, count, where });

    const overview = await card(reader, 'overview', libraryIds);
    const health = await card(reader, 'health', libraryIds);
    const formats = await card(reader, 'formats', libraryIds);
    const published = await card(reader, 'published', libraryIds);
    const length = await card(reader, 'length', libraryIds);
    const languages = await card(reader, 'languages', libraryIds);
    const narrators = await card(reader, 'narrators', libraryIds);
    const genres = await card(reader, 'genres', libraryIds);
    const read = await card(reader, 'read', libraryIds);
    const publishers = await card(reader, 'publishers', libraryIds);
    const growth = await card(reader, 'growth', libraryIds);

    add({ kind: 'score', low: 0, high: 49 }, overview.lowScoreCount, 'overview.lowScoreCount');
    for (const field of METADATA_HEALTH_FIELDS) add({ kind: 'missing', field }, health.missing[field], `health.missing.${field}`);
    for (const grade of health.grades) add({ kind: 'score', low: grade.low, high: grade.high }, grade.books, `health.grades.${grade.grade}`);
    for (const age of METADATA_FETCH_AGES) add({ kind: 'fetched', age }, health.freshness[age], `health.freshness.${age}`);
    add({ kind: 'files', state: 'missing' }, health.filesMissing, 'health.filesMissing');
    for (const library of health.libraries) {
      for (const field of METADATA_HEALTH_FIELDS) {
        add({ kind: 'missing', field }, library.missing[field], `health.libraries[${library.libraryId}].${field}`, [library.libraryId]);
      }
    }
    for (const format of formats.formats) add({ kind: 'format', format: format.format }, format.books, `formats.${format.format}`);
    for (const link of formats.links)
      add({ kind: 'format', format: link.format }, link.books, `formats.links[${link.libraryId}].${link.format}`, [link.libraryId]);
    const decades = new Map<number, number>();
    for (const year of published.years) {
      add({ kind: 'year', year: year.year }, year.books, `published.${year.year}`);
      const decade = Math.floor(year.year / 10) * 10;
      decades.set(decade, (decades.get(decade) ?? 0) + year.books);
    }
    for (const [decade, books] of decades) add({ kind: 'decade', decade }, books, `published.decade.${decade}`);
    add({ kind: 'year', year: null }, published.unknownCount, 'published.unknownCount');
    for (const [index, bin] of length.pages.bins.entries()) {
      const high = index === length.pages.bins.length - 1 ? null : bin.start + length.pages.step;
      add({ kind: 'pages', range: { low: bin.start, high } }, bin.books, `length.pages[${bin.start}]`);
    }
    add({ kind: 'pages', range: null }, length.pagesUnknown, 'length.pagesUnknown');
    for (const [index, bin] of length.listening.bins.entries()) {
      const low = bin.start / 3600;
      const high = index === length.listening.bins.length - 1 ? null : low + length.listening.step / 3600;
      add({ kind: 'hours', range: { low, high } }, bin.books, `length.listening[${low}h]`);
    }
    for (const language of languages.languages) add({ kind: 'language', key: language.key }, language.books, `languages.${language.key}`);
    add({ kind: 'language', key: null }, languages.noLanguageCount, 'languages.noLanguageCount');
    for (const publisher of publishers.publishers) add({ kind: 'publisher', name: publisher.name }, publisher.books, `publishers.${publisher.name}`);
    add({ kind: 'publisher', name: null }, publishers.noPublisherCount, 'publishers.noPublisherCount');
    for (const narrator of narrators.narrators) add({ kind: 'narrator', narratorId: narrator.id }, narrator.books, `narrators.${narrator.name}`);
    add({ kind: 'narrator', narratorId: null }, narrators.noNarratorCount, 'narrators.noNarratorCount');
    add({ kind: 'genre', genreId: null }, genres.noGenreCount, 'genres.noGenreCount');
    for (const group of READ_SO_FAR_GROUPS) {
      add({ kind: 'read', group }, read.counts[READ_FIELDS[group]], `read.${group}`);
      for (const library of read.libraries)
        add({ kind: 'read', group }, library[READ_FIELDS[group]], `read.libraries[${library.libraryId}].${group}`, [library.libraryId]);
    }
    const years = new Map<number, number>();
    for (const month of growth.months) {
      add({ kind: 'added', month: month.month }, month.added, `growth.${month.month}`);
      const year = Number(month.month.slice(0, 4));
      years.set(year, (years.get(year) ?? 0) + month.added);
    }
    // The card's year bars sum their months; with nothing before the first month, that is the whole year.
    if (growth.before.added === 0) for (const [year, books] of years) add({ kind: 'added', year }, books, `growth.year.${year}`);

    return { covered: overview.libraryIds, expectations };
  }

  async function assertParity(libraryIds: number[] | null): Promise<number[]> {
    const { covered, expectations } = await expectationsFor(libraryIds);
    expect(new Set(expectations.map((expectation) => expectation.lens.kind))).toEqual(new Set(STATISTICS_LENS_KINDS));
    expect(expectations.filter((expectation) => expectation.count > 0).length).toBeGreaterThanOrEqual(15);
    const failures: string[] = [];
    for (const expectation of expectations) {
      const page = await listed(reader, expectation.lens, expectation.libraryIds);
      if (page.total !== expectation.count) {
        failures.push(`${expectation.where} (${formatStatisticsLens(expectation.lens)}): card ${expectation.count}, list ${page.total}`);
      }
      if (expectation.libraryIds === libraryIds && libraryIds === null) {
        const explicit = await listed(reader, expectation.lens, covered);
        if (explicit.total !== expectation.count)
          failures.push(`${expectation.where} with the covered ids: card ${expectation.count}, list ${explicit.total}`);
      }
    }
    expect(failures).toEqual([]);
    return covered;
  }

  beforeAll(async () => {
    ctx = await createE2EContext({ isolateAppData: true });
    libA = await seedLibrary(ctx.db, { name: `stats-a-${tag}`, rootPath: `${E2E_ROOT}/a`, mode: 'book_per_file', watch: false });
    libB = await seedLibrary(ctx.db, { name: `stats-b-${tag}`, rootPath: `${E2E_ROOT}/b`, mode: 'book_per_file', watch: false });
    libC = await seedLibrary(ctx.db, { name: `stats-c-${tag}`, rootPath: `${E2E_ROOT}/c`, mode: 'book_per_file', watch: false });
    libEmpty = await seedLibrary(ctx.db, { name: `stats-empty-${tag}`, rootPath: `${E2E_ROOT}/e`, mode: 'book_per_file', watch: false });
    libStranger = await seedLibrary(ctx.db, { name: `stats-x-${tag}`, rootPath: `${E2E_ROOT}/x`, mode: 'book_per_file', watch: false });

    reader = await createUser(`library-stats-${tag}`, [libA.libraryId, libB.libraryId, libC.libraryId, libEmpty.libraryId], {
      timezone: ZONE,
      libraryVisibility: { hidden: { stats: [libC.libraryId] } },
    });
    stranger = await createUser(`library-stats-stranger-${tag}`, [libStranger.libraryId], { timezone: 'UTC' });

    const ada = await named(schema.authors, `Ada Stats ${tag}`);
    const ben = await named(schema.authors, `Ben Stats ${tag}`);
    const g1 = await named(schema.genres, `Gamma ${tag}`);
    const g2 = await named(schema.genres, `Delta ${tag}`);
    const g3 = await named(schema.genres, `Epsilon ${tag}`);
    narratorIds.n1 = await named(schema.narrators, `Nora Stats ${tag}`);
    narratorIds.n2 = await named(schema.narrators, `Ned Stats ${tag}`);
    const recent = new Date(Date.now() - 7 * 24 * 3600 * 1000);
    const stale = new Date('2024-01-01T00:00:00Z');

    ids.a1 = await createBook(libA, {
      files: [
        { format: 'epub', bytes: 2_000_000 },
        { format: 'jpg', bytes: 50_000, role: 'cover' },
      ],
      metadata: {
        language: 'en',
        publisher: 'Tor',
        publishedYear: 1995,
        pageCount: 320,
        metadataScore: 95,
        lastMetadataFetchAt: recent,
        coverSource: 'extracted',
        isbn13: '9780000000001',
        description: 'A real description.',
      },
      addedAt: '2025-03-15T12:00:00Z',
      authorIds: [ada],
      genreIds: [g1, g2],
    });
    // 03:00 UTC on 1 March is still 28 February in New York.
    ids.a2 = await createBook(libA, {
      files: [
        { format: 'epub', bytes: 1_000_000 },
        { format: 'pdf', bytes: 3_000_000 },
      ],
      metadata: { language: 'English', publisher: ' Tor ', publishedYear: 1999, pageCount: 150, metadataScore: 85, lastMetadataFetchAt: stale },
      addedAt: '2025-03-01T03:00:00Z',
      authorIds: [ada, ben],
      genreIds: [g1],
    });
    ids.a3 = await createBook(libA, {
      files: [{ format: 'm4b', bytes: 1.5 * GIB }],
      metadata: { language: 'EN-us', publisher: 'tor', durationSeconds: 5 * 3600, metadataScore: 45, isbn10: '0000000001' },
      addedAt: '2025-03-20T12:00:00Z',
      narratorIds: [narratorIds.n1],
    });
    ids.a4 = await createBook(libA, {
      files: [{ format: 'M4B', bytes: 2 * GIB }],
      metadata: {
        language: 'und',
        publisher: '   ',
        publishedYear: 2024,
        pageCount: 0,
        durationSeconds: 12 * 3600 + 5,
        description: ' \n\t ',
        isbn13: ' ',
      },
      addedAt: '2025-04-01T12:00:00Z',
      status: 'missing',
    });
    ids.a5 = await createBook(libA, {
      files: [{ format: 'epub', bytes: 500_000 }],
      metadata: { publishedYear: 2003, pageCount: 1200, metadataScore: 30 },
      addedAt: '2025-04-10T12:00:00Z',
      genreIds: [g2],
    });
    ids.a6 = await createBook(libA, {
      files: [{ format: 'epub', bytes: 900_000 }],
      metadata: { language: 'en', publisher: 'Tor', publishedYear: 1995, metadataScore: 10 },
      addedAt: '2025-04-11T12:00:00Z',
      status: 'processing',
    });
    ids.b1 = await createBook(libB, {
      files: [{ format: 'epub', bytes: 700_000 }],
      metadata: { language: 'fr', publisher: 'Gallimard', publishedYear: 2003, pageCount: 410, metadataScore: 70, coverSource: 'custom' },
      addedAt: '2025-05-05T12:00:00Z',
      authorIds: [ben],
      narratorIds: [narratorIds.n1],
    });
    ids.b2 = await createBook(libB, {
      files: [{ format: 'cbz', bytes: 40_000_000 }],
      metadata: { language: 'Español', publisher: 'none', publishedYear: 2010, pageCount: 24, metadataScore: 60 },
      addedAt: '2025-05-20T12:00:00Z',
      genreIds: [g3],
    });
    ids.c1 = await createBook(libC, {
      files: [{ format: 'epub', bytes: 600_000 }],
      metadata: { language: 'de', publisher: 'Hidden Press', publishedYear: 1990, pageCount: 200, metadataScore: 99 },
      addedAt: '2025-06-01T12:00:00Z',
      authorIds: [ada],
    });
    ids.c2 = await createBook(libC, {
      files: [{ format: 'm4b', bytes: 3 * GIB }],
      metadata: { durationSeconds: 30 * 3600 },
      addedAt: '2025-06-02T12:00:00Z',
      narratorIds: [narratorIds.n2],
    });
    ids.x1 = await createBook(libStranger, {
      files: [{ format: 'epub', bytes: 800_000 }],
      metadata: { language: 'ja', publisher: `Stranger Press ${tag}`, publishedYear: 1990, pageCount: 200, metadataScore: 20 },
      addedAt: '2025-06-03T12:00:00Z',
      authorIds: [ada],
      narratorIds: [narratorIds.n1],
    });
    // A book with no metadata row at all is still a book, missing every detail.
    await createBook(libB, { files: [], metadata: null, addedAt: '2025-07-01T12:00:00Z' });

    const [group] = await ctx.db.insert(schema.bookLinkGroups).values({}).returning({ id: schema.bookLinkGroups.id });
    await ctx.db.insert(schema.bookLinks).values([
      { bookId: ids.a5, groupId: group.id },
      { bookId: ids.b1, groupId: group.id },
    ]);

    await ctx.db.insert(schema.userBookStatus).values([
      { userId: reader.id, bookId: ids.a1, status: 'read', source: 'manual' },
      { userId: reader.id, bookId: ids.a2, status: 'reading', source: 'manual' },
      { userId: reader.id, bookId: ids.a3, status: 'on_hold', source: 'manual' },
      { userId: reader.id, bookId: ids.a4, status: 'want_to_read', source: 'manual' },
      { userId: reader.id, bookId: ids.b1, status: 'skimmed', source: 'manual' },
      { userId: reader.id, bookId: ids.b2, status: 'rereading', source: 'manual' },
      { userId: reader.id, bookId: ids.c1, status: 'abandoned', source: 'manual' },
      { userId: stranger.id, bookId: ids.a3, status: 'read', source: 'manual' },
      { userId: stranger.id, bookId: ids.a5, status: 'read', source: 'manual' },
      { userId: stranger.id, bookId: ids.x1, status: 'read', source: 'manual' },
    ]);
  });

  afterAll(async () => {
    await closeE2EContext(ctx);
  });

  it('lists exactly the books every card counts, for one library', async () => {
    expect(await assertParity([libA.libraryId])).toEqual([libA.libraryId]);
  });

  it('lists exactly the books every card counts, for several libraries', async () => {
    expect(await assertParity([libB.libraryId, libA.libraryId])).toEqual([libA.libraryId, libB.libraryId]);
  });

  it('leaves a library hidden from Statistics out of the default set, and keeps the lists in step', async () => {
    expect(await assertParity(null)).toEqual([libA.libraryId, libB.libraryId, libEmpty.libraryId].sort((a, b) => a - b));
  });

  it('counts a hidden library asked for by id, alone and with others', async () => {
    expect(await assertParity([libC.libraryId])).toEqual([libC.libraryId]);
    expect(await assertParity([libA.libraryId, libB.libraryId, libC.libraryId])).toEqual([libA.libraryId, libB.libraryId, libC.libraryId]);
  });

  it('counts by the contract’s rules', async () => {
    const scope = [libA.libraryId, libB.libraryId];
    const overview = await card(reader, 'overview', scope);
    // The processing book is not counted; the book with no metadata is.
    expect(overview.books).toBe(8);
    expect(overview.addedThisYear).toBe(0);

    // `und` says no more than a blank value: it counts under no language, not as a language of its own.
    const languages = await card(reader, 'languages', [libA.libraryId]);
    expect(languages.languages).toEqual([{ key: 'en', spelling: null, books: 3 }]);
    expect(languages).toMatchObject({ noLanguageCount: 2, spellingCount: 3, languageTotal: 1 });
    const noLanguage = await listed(reader, { kind: 'language', key: null }, [libA.libraryId]);
    expect(noLanguage.items.map((book) => book.id).sort((a, b) => a - b)).toEqual([ids.a4, ids.a5].sort((a, b) => a - b));
    expect((await listed(reader, { kind: 'language', key: 'raw:und' }, [libA.libraryId])).total).toBe(0);

    const publishers = await card(reader, 'publishers', scope);
    expect(publishers.publishers).toEqual(
      expect.arrayContaining([
        { name: 'Tor', books: 2 },
        { name: 'tor', books: 1 },
        { name: 'none', books: 1 },
      ]),
    );
    expect(publishers.noPublisherCount).toBe(3);
    expect((await listed(reader, { kind: 'publisher', name: 'none' }, scope)).total).toBe(1);
    expect(overview.publishers).toBe(publishers.publisherTotal);

    const formats = await card(reader, 'formats', [libA.libraryId]);
    expect(formats.formats.find((format) => format.format === 'm4b')?.books).toBe(2);
    expect(formats.formats.find((format) => format.format === 'pdf')?.books).toBe(1);

    const growth = await card(reader, 'growth', [libA.libraryId]);
    expect(growth.months[0]).toMatchObject({ month: '2025-02', added: 1 });
    expect((await listed(reader, { kind: 'added', year: 2025 }, [libA.libraryId])).total).toBe(5);
    expect((await listed(reader, { kind: 'added', year: 2024 }, [libA.libraryId])).total).toBe(0);

    const read = await card(reader, 'read', [libA.libraryId]);
    expect(read.counts).toEqual({ finished: 1, reading: 1, paused: 1, notStarted: 2, total: 5 });

    const health = await card(reader, 'health', scope);
    // The health card's missing language stays blank values only; `und` is a stored value there.
    expect(health.missing.language).toBe(2);
    expect(health.missing.isbn).toBe(6);
    expect(health.missing.description).toBe(7);
    expect(health.filesMissing).toBe(1);

    const narrators = await card(reader, 'narrators', scope);
    expect(narrators).toMatchObject({ audiobookCount: 2, noNarratorCount: 1, totalSeconds: 17 * 3600 + 5 });
    expect(narrators.narrators).toEqual([{ id: narratorIds.n1, name: `Nora Stats ${tag}`, books: 2, seconds: 5 * 3600 }]);

    const storage = await card(reader, 'storage', [libA.libraryId]);
    expect(storage.biggest[0]).toMatchObject({ bookId: ids.a4, format: 'm4b', hasCover: false, bytes: 2 * GIB });
    expect(storage.totalBytes).toBe(storage.formats.reduce((total, format) => total + format.bytes, 0) + storage.otherBytes);
    expect(storage.otherBytes).toBe(50_000);
  });

  it('lists every linked edition on its own, whatever the body asks', async () => {
    const page = await listed(reader, { kind: 'year', year: 2003 }, [libA.libraryId, libB.libraryId], { collapseLinked: true });
    expect(page.total).toBe(2);
    expect(page.items.map((book) => book.id).sort((a, b) => a - b)).toEqual([ids.a5, ids.b1].sort((a, b) => a - b));
  });

  it('narrows a lens with the reader’s own search and answers the jump rail with the same total', async () => {
    const lens = formatStatisticsLens({ kind: 'format', format: 'epub' });
    const searched = await list(reader, lens, [libA.libraryId], { q: 'zzz-no-such-title' });
    expect((searched.json() as BooksPage).total).toBe(0);

    const rail = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/statistics/books/jump-buckets${query([libA.libraryId], { lens })}`,
      headers: { authorization: `Bearer ${reader.token}` },
      payload: { sort: [{ field: 'title', dir: 'asc' }], pagination: { page: 0, size: 50 }, maxBuckets: 32 },
    });
    expect(rail.statusCode, rail.body).toBe(201);
    expect((rail.json() as JumpBucketsResponse).total).toBe((await listed(reader, { kind: 'format', format: 'epub' }, [libA.libraryId])).total);
  });

  it('never counts or lists another reader’s books or statuses', async () => {
    for (const libraryIds of [null, [libA.libraryId, libB.libraryId, libC.libraryId]]) {
      const publishers = await card(reader, 'publishers', libraryIds);
      expect(publishers.publishers.map((publisher) => publisher.name)).not.toContain(`Stranger Press ${tag}`);
      const narrators = await card(reader, 'narrators', libraryIds);
      expect(narrators.narrators.find((narrator) => narrator.id === narratorIds.n1)?.books ?? 0).toBeLessThanOrEqual(2);
    }

    const foreign = await card(reader, 'overview', [libStranger.libraryId]);
    expect(foreign).toMatchObject({ libraryIds: [], books: 0, storageBytes: 0 });
    expect((await listed(reader, { kind: 'year', year: 1990 }, [libStranger.libraryId])).total).toBe(0);
    expect((await listed(reader, { kind: 'publisher', name: `Stranger Press ${tag}` }, null)).total).toBe(0);
    expect((await listed(reader, { kind: 'read', group: 'finished' }, [libA.libraryId])).items.map((book) => book.id)).toEqual([ids.a1]);

    const own = await card(stranger, 'read', null);
    expect(own).toMatchObject({ libraryIds: [libStranger.libraryId], counts: { finished: 1, total: 1 } });
  });

  it('refuses a lens that does not parse', async () => {
    for (const lens of [null, '', 'missing:rating', 'language:EN', 'publisher:%20Tor', 'score:60-50', 'year:2201', 'added:202503', 'added:999']) {
      const response = await list(reader, lens, [libA.libraryId]);
      expect(response.statusCode, `${lens}: ${response.body}`).toBe(400);
    }
  });

  it('answers every card for a library with no books', async () => {
    for (const name of Object.keys(LIBRARY_STATS_ROUTES) as LibraryStatsCard[]) {
      const answer = (await card(reader, name, [libEmpty.libraryId])) as { libraryIds: number[] };
      expect(answer.libraryIds, name).toEqual([libEmpty.libraryId]);
    }
    expect(await card(reader, 'overview', [libEmpty.libraryId])).toMatchObject({ books: 0, medianScore: null, storageBytes: 0 });
    expect(await card(reader, 'length', [libEmpty.libraryId])).toMatchObject({ pages: { count: 0, bins: [] }, listening: { count: 0, bins: [] } });
    expect(await card(reader, 'growth', [libEmpty.libraryId])).toMatchObject({ months: [], formats: [] });
    expect(await card(reader, 'series', [libEmpty.libraryId])).toMatchObject({ total: 0, withGaps: 0, series: [] });
    expect((await listed(reader, { kind: 'genre', genreId: null }, [libEmpty.libraryId])).total).toBe(0);
  });
});
