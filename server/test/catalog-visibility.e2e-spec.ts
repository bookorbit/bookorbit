import { randomUUID } from 'crypto';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { ZipArchive } from 'archiver';
import { eq } from 'drizzle-orm';

import { Permission } from '@bookorbit/types';
import * as schema from '../src/db/schema';
import {
  authHeader,
  closeAuthorizationMatrixE2EContext,
  createAuthorizationMatrixE2EContext,
  createLibraryWithFolder,
  createUserAndLogin,
  grantLibraryAccess,
  type AuthorizationMatrixE2EContext,
  type CreatedLibrary,
  type TestUserSession,
} from './e2e/authorization-matrix/authorization-matrix-harness';

const SCENARIO_TIMEOUT_MS = 60_000;

async function writeMinimalEpub(path: string): Promise<void> {
  const archive = new ZipArchive();
  const chunks: Buffer[] = [];
  archive.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<void>((resolve) => archive.on('end', resolve));
  archive.append('application/epub+zip', { name: 'mimetype', store: true });
  archive.append(
    '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    { name: 'META-INF/container.xml' },
  );
  archive.append(
    '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">urn:uuid:filtered</dc:identifier><dc:title>Filtered</dc:title></metadata><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>',
    { name: 'OEBPS/content.opf' },
  );
  archive.append('<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Chapter</p></body></html>', { name: 'OEBPS/c.xhtml' });
  await archive.finalize();
  await done;
  await writeFile(path, Buffer.concat(chunks));
}

interface CatalogNames {
  authors: string;
  genres: string;
  'story-arcs': string;
  tags: string;
  narrators: string;
  publishers: string;
  series: string;
  languages: string;
}

interface SeededCatalogBook {
  bookId: number;
  tagId: number;
  genreId: number;
  names: CatalogNames;
}

async function seedCatalogBook(
  ctx: AuthorizationMatrixE2EContext,
  library: CreatedLibrary,
  queryToken: string,
  label: string,
): Promise<SeededCatalogBook> {
  const names: CatalogNames = {
    authors: `${queryToken} ${label} Author`,
    genres: `${queryToken} ${label} Genre`,
    'story-arcs': `${queryToken} ${label} Arc`,
    tags: `${queryToken} ${label} Tag`,
    narrators: `${queryToken} ${label} Narrator`,
    publishers: `${queryToken} ${label} Publisher`,
    series: `${queryToken} ${label} Series`,
    languages: `${queryToken} ${label} Language`,
  };
  const uniquePath = `${label.toLowerCase()}-${randomUUID()}`;

  const [book] = await ctx.db
    .insert(schema.books)
    .values({
      libraryId: library.libraryId,
      libraryFolderId: library.libraryFolderId,
      folderPath: `${library.folderPath}/${uniquePath}`,
      status: 'present',
    })
    .returning({ id: schema.books.id });
  const [author] = await ctx.db.insert(schema.authors).values({ name: names.authors }).returning({ id: schema.authors.id });
  const [genre] = await ctx.db.insert(schema.genres).values({ name: names.genres }).returning({ id: schema.genres.id });
  const [tag] = await ctx.db.insert(schema.tags).values({ name: names.tags }).returning({ id: schema.tags.id });
  const [narrator] = await ctx.db.insert(schema.narrators).values({ name: names.narrators }).returning({ id: schema.narrators.id });
  const [series] = await ctx.db
    .insert(schema.bookSeries)
    .values({ name: names.series, normalizedName: names.series.toLowerCase() })
    .returning({ id: schema.bookSeries.id });

  await ctx.db.insert(schema.bookMetadata).values({
    bookId: book!.id,
    title: `${queryToken} ${label} Book`,
    publisher: names.publishers,
    language: names.languages,
  });
  await Promise.all([
    ctx.db.insert(schema.comicMetadata).values({ bookId: book!.id, storyArcs: [names['story-arcs'], 'Another Arc'] }),
    ctx.db.insert(schema.bookAuthors).values({ bookId: book!.id, authorId: author!.id }),
    ctx.db.insert(schema.bookGenres).values({ bookId: book!.id, genreId: genre!.id }),
    ctx.db.insert(schema.bookTags).values({ bookId: book!.id, tagId: tag!.id }),
    ctx.db.insert(schema.bookNarrators).values({ bookId: book!.id, narratorId: narrator!.id }),
    ctx.db.insert(schema.bookSeriesMemberships).values({ bookId: book!.id, seriesId: series!.id }),
  ]);

  return { bookId: book!.id, tagId: tag!.id, genreId: genre!.id, names };
}

describe('Catalog visibility (e2e)', { timeout: SCENARIO_TIMEOUT_MS }, () => {
  let ctx!: AuthorizationMatrixE2EContext;
  let scopedReader!: TestUserSession;
  let noLibraryReader!: TestUserSession;
  let superuser!: TestUserSession;
  let queryToken!: string;
  let visible!: SeededCatalogBook;
  let contentFiltered!: SeededCatalogBook;
  let hiddenLibrary!: SeededCatalogBook;
  let accessibleLibrary!: CreatedLibrary;
  let inaccessibleLibrary!: CreatedLibrary;
  let orphanGenreId!: number;

  async function search(endpoint: keyof CatalogNames, token: string, q = queryToken): Promise<Array<{ id?: number; name: string }>> {
    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/metadata/${endpoint}?q=${encodeURIComponent(q)}`,
      headers: authHeader(token),
    });

    expect(response.statusCode).toBe(200);
    return response.json() as Array<{ id?: number; name: string }>;
  }

  beforeAll(async () => {
    ctx = await createAuthorizationMatrixE2EContext();
    queryToken = `CatalogScope${randomUUID().replaceAll('-', '').slice(0, 10)}`;

    accessibleLibrary = await createLibraryWithFolder(ctx, { name: `${queryToken} Accessible Library` });
    inaccessibleLibrary = await createLibraryWithFolder(ctx, { name: `${queryToken} Inaccessible Library` });

    visible = await seedCatalogBook(ctx, accessibleLibrary, queryToken, 'Visible');
    contentFiltered = await seedCatalogBook(ctx, accessibleLibrary, queryToken, 'Filtered');
    hiddenLibrary = await seedCatalogBook(ctx, inaccessibleLibrary, queryToken, 'Hidden');

    const [orphanGenre] = await ctx.db
      .insert(schema.genres)
      .values({ name: `${queryToken} Orphan Genre` })
      .returning({ id: schema.genres.id });
    orphanGenreId = orphanGenre!.id;
    await Promise.all([
      ctx.db.insert(schema.authors).values({ name: `${queryToken} Orphan Author` }),
      ctx.db.insert(schema.tags).values({ name: `${queryToken} Orphan Tag` }),
      ctx.db.insert(schema.narrators).values({ name: `${queryToken} Orphan Narrator` }),
      ctx.db.insert(schema.bookSeries).values({
        name: `${queryToken} Orphan Series`,
        normalizedName: `${queryToken} Orphan Series`.toLowerCase(),
      }),
    ]);

    scopedReader = await createUserAndLogin(ctx);
    noLibraryReader = await createUserAndLogin(ctx);
    superuser = await createUserAndLogin(ctx, { isSuperuser: true });
    await grantLibraryAccess(ctx, scopedReader.userId, accessibleLibrary.libraryId);

    await ctx.db.insert(schema.userContentFilterTags).values([
      { userId: scopedReader.userId, filterType: 'exclude', tagId: contentFiltered.tagId },
      { userId: superuser.userId, filterType: 'exclude', tagId: contentFiltered.tagId },
    ]);
  });

  afterAll(async () => {
    if (ctx) await closeAuthorizationMatrixE2EContext(ctx);
  });

  it('returns only metadata attached to books the reader can access and that pass content filters', async () => {
    for (const endpoint of Object.keys(visible.names) as Array<keyof CatalogNames>) {
      const results = await search(endpoint, scopedReader.accessToken);
      expect(results.map(({ name }) => name)).toEqual([visible.names[endpoint]]);
    }
  });

  it('counts a quick search hit once across matching fields and applies both visibility filters', async () => {
    const headers = authHeader(scopedReader.accessToken);
    for (const [url, q] of [
      ['/api/v1/books/query', queryToken],
      ['/api/v1/books/query', visible.names.narrators],
      [`/api/v1/libraries/${accessibleLibrary.libraryId}/books`, queryToken],
    ]) {
      const page = await ctx.app.inject({ method: 'POST', url, headers, payload: { q, pagination: { page: 0, size: 1 } } });
      expect(page.statusCode, page.body).toBe(201);
      expect(page.json()).toMatchObject({ total: 1, items: [{ id: visible.bookId }] });
    }
  });

  it('rejects personal ratings for hidden books and leaves a mixed bulk selection untouched', async () => {
    const headers = authHeader(scopedReader.accessToken);
    for (const { bookId } of [contentFiltered, hiddenLibrary]) {
      const response = await ctx.app.inject({
        method: 'PATCH',
        url: `/api/v1/books/${bookId}/personal-rating`,
        headers,
        payload: { rating: 5 },
      });
      expect(response.statusCode).toBe(404);
    }
    for (const { bookId } of [contentFiltered, hiddenLibrary]) {
      const bulk = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/books/bulk-set-rating',
        headers,
        payload: { bookIds: [visible.bookId, bookId], rating: 5 },
      });
      expect(bulk.statusCode).toBe(404);
    }
    expect(await ctx.db.query.userBookRatings.findMany({ where: (ratings, { eq }) => eq(ratings.userId, scopedReader.userId) })).toEqual([]);
  });

  describe('files and exports of a book a content filter hides', () => {
    let downloader!: TestUserSession;
    let epubDir!: string;

    async function attachEpub(book: SeededCatalogBook, name: string): Promise<void> {
      const path = join(epubDir, `${name}.epub`);
      await writeMinimalEpub(path);
      const [file] = await ctx.db
        .insert(schema.bookFiles)
        .values({
          bookId: book.bookId,
          libraryFolderId: accessibleLibrary.libraryFolderId,
          absolutePath: path,
          relPath: `${name}.epub`,
          ino: BigInt(Date.now() + book.bookId),
          sizeBytes: 1024,
          format: 'epub',
          role: 'content',
        })
        .returning({ id: schema.bookFiles.id });
      await ctx.db.update(schema.books).set({ primaryFileId: file!.id }).where(eq(schema.books.id, book.bookId));
    }

    beforeAll(async () => {
      epubDir = await mkdtemp(join(tmpdir(), 'bookorbit-visibility-'));
      await attachEpub(visible, 'visible');
      await attachEpub(contentFiltered, 'filtered');
      downloader = await createUserAndLogin(ctx, { permissions: [Permission.LibraryDownload] });
      await grantLibraryAccess(ctx, downloader.userId, accessibleLibrary.libraryId);
      await ctx.db.insert(schema.userContentFilterTags).values({ userId: downloader.userId, filterType: 'exclude', tagId: contentFiltered.tagId });
    });

    afterAll(async () => {
      if (epubDir) await rm(epubDir, { recursive: true, force: true });
    });

    it('serves the EPUB reader only for books the reader may see', async () => {
      const headers = authHeader(downloader.accessToken);
      const get = (bookId: number, tail: string) => ctx.app.inject({ method: 'GET', url: `/api/v1/epub/${bookId}/${tail}`, headers });

      expect((await get(visible.bookId, 'info')).statusCode).toBe(200);
      expect((await get(visible.bookId, 'file/META-INF/container.xml')).statusCode).toBe(200);
      expect((await get(contentFiltered.bookId, 'info')).statusCode).toBe(404);
      expect((await get(contentFiltered.bookId, 'file/META-INF/container.xml')).statusCode).toBe(404);
      expect((await get(contentFiltered.bookId, 'media-overlay')).statusCode).toBe(404);

      const asSuperuser = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/epub/${contentFiltered.bookId}/info`,
        headers: authHeader(superuser.accessToken),
      });
      expect(asSuperuser.statusCode).toBe(200);
    });

    it('refuses to export the files of a hidden book and does not tell it apart from a missing one', async () => {
      const headers = authHeader(downloader.accessToken);
      const exportOf = (bookIds: number[]) => ctx.app.inject({ method: 'POST', url: '/api/v1/books/export', headers, payload: { bookIds } });
      const MISSING_ID = 2_000_000_000;

      expect((await exportOf([visible.bookId])).statusCode).toBe(201);
      const hidden = await exportOf([visible.bookId, contentFiltered.bookId]);
      const missing = await exportOf([visible.bookId, MISSING_ID]);
      expect(hidden.statusCode).toBe(400);
      expect(missing.statusCode).toBe(400);
      expect(hidden.json().message).toBe(`Some selected books were not found: ${contentFiltered.bookId}`);

      const viaQuery = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/books/export/download?bookIds=${contentFiltered.bookId}&scope=all`,
        headers,
      });
      expect(viaQuery.statusCode).toBe(400);
    });

    it('keeps hidden books out of a metadata export, whether named or selected by query', async () => {
      const headers = authHeader(downloader.accessToken);
      const preflight = (payload: object, token = headers) =>
        ctx.app.inject({
          method: 'POST',
          url: '/api/v1/books/metadata-export/preflight',
          headers: token,
          payload: { format: 'json', viewType: 'library', ...payload },
        });

      expect((await preflight({ bookIds: [contentFiltered.bookId] })).statusCode).toBe(404);
      expect((await preflight({ bookIds: [visible.bookId, contentFiltered.bookId] })).statusCode).toBe(404);
      expect((await preflight({ bookIds: [visible.bookId] })).json()).toMatchObject({ rowCount: 1 });

      const everything = await preflight({ query: {} });
      expect(everything.statusCode).toBe(201);
      expect(everything.json()).toMatchObject({ rowCount: 1 });

      const download = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/books/metadata-export/download',
        headers,
        payload: { format: 'json', viewType: 'library', query: {} },
      });
      expect(download.statusCode).toBe(201);
      expect(download.body).toContain(visible.names.series.length > 0 ? `${queryToken} Visible Book` : '');
      expect(download.body).not.toContain(`${queryToken} Filtered Book`);
    });
  });

  it('returns current visible book counts when creating and updating a smart scope', async () => {
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/smart-scopes',
      headers: authHeader(scopedReader.accessToken),
      payload: {
        name: `${queryToken} Scope`,
        icon: 'Aperture',
        defaultSort: [],
        filter: { type: 'group', join: 'AND', rules: [{ type: 'rule', field: 'title', operator: 'contains', value: queryToken }] },
      },
    });
    expect(created.statusCode).toBe(201);
    const scope = created.json() as { id: number; bookCount: number };
    expect(scope.bookCount).toBe(1);

    const updated = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/smart-scopes/${scope.id}`,
      headers: authHeader(scopedReader.accessToken),
      payload: {
        filter: { type: 'group', join: 'AND', rules: [{ type: 'rule', field: 'title', operator: 'contains', value: `${queryToken} Filtered` }] },
      },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json()).toEqual(expect.objectContaining({ id: scope.id, bookCount: 0 }));

    const cleared = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/smart-scopes/${scope.id}`,
      headers: authHeader(scopedReader.accessToken),
      payload: { filter: null },
    });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json()).toEqual(expect.objectContaining({ id: scope.id, filter: null, bookCount: 0 }));
  });

  it('matches exact arc names and treats missing metadata, null arrays, and empty arrays alike', async () => {
    const library = await createLibraryWithFolder(ctx, { name: `${queryToken} Arcs` });
    const arc = 'Event "A", Part II';
    const other = 'Another event';
    const arcs = [[arc, other], [arc], [`${arc}: Aftermath`], [], null, undefined];
    const ids: number[] = [];
    for (const [index, storyArcs] of arcs.entries()) {
      const [book] = await ctx.db
        .insert(schema.books)
        .values({
          libraryId: library.libraryId,
          libraryFolderId: library.libraryFolderId,
          folderPath: `${library.folderPath}/issue-${index}`,
          status: 'present',
        })
        .returning({ id: schema.books.id });
      const id = book!.id;
      ids.push(id);
      await ctx.db.insert(schema.bookMetadata).values({ bookId: id, title: `Issue ${index}` });
      if (storyArcs !== undefined) await ctx.db.insert(schema.comicMetadata).values({ bookId: id, storyArcs });
    }

    for (const [operator, value, expected] of [
      ['includesAny', [arc], ids.slice(0, 2)],
      ['includesAll', [arc, other], ids.slice(0, 1)],
      ['excludesAll', [arc, other], ids.slice(2)],
      ['isEmpty', undefined, ids.slice(3)],
      ['isNotEmpty', undefined, ids.slice(0, 3)],
    ] as const) {
      const filter = { type: 'group', join: 'AND', rules: [{ type: 'rule', field: 'storyArc', operator, value }] };
      const page = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/libraries/${library.libraryId}/books`,
        headers: authHeader(superuser.accessToken),
        payload: { filter },
      });
      expect(page.statusCode, page.body).toBe(201);
      expect(
        page
          .json<{ items: { id: number }[] }>()
          .items.map(({ id }) => id)
          .sort((a, b) => a - b),
        operator,
      ).toEqual(expected);
    }
  });

  it('uses the same multi-arc membership for book queries and saved scopes', async () => {
    const rule = { type: 'rule', field: 'storyArc', operator: 'includesAll', value: ['Another Arc', visible.names['story-arcs']] };
    const filter = { type: 'group', join: 'AND', rules: [rule] };
    const headers = authHeader(scopedReader.accessToken);
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/smart-scopes',
      headers,
      payload: { name: `${queryToken} Story Arcs`, icon: 'BookMarked', defaultSort: [], filter },
    });
    expect(created.statusCode).toBe(201);
    const scope = created.json();
    expect(scope).toMatchObject({ bookCount: 1, filter });

    for (const [url, payload] of [
      ['/api/v1/books/query', { filter }],
      [`/api/v1/smart-scopes/${scope.id}/books/query`, {}],
    ] as const) {
      const page = await ctx.app.inject({ method: 'POST', url, headers, payload });
      expect(page.statusCode).toBe(201);
      expect(page.json()).toMatchObject({ total: 1, items: [{ id: visible.bookId }] });
    }
  });

  it('matches narrators accent-insensitively in book queries and saved scopes', async () => {
    const library = await createLibraryWithFolder(ctx, { name: `${queryToken} Narrators` });
    // Kept out of the catalog search token so the suggestion tests still see only their seeded names.
    const castToken = `Cast${randomUUID().replaceAll('-', '').slice(0, 10)}`;
    const porter = `${castToken} Ray Porter`;
    const hays = `${castToken} Jeff Hays`;
    const zoe = `${castToken} Zoë Narrator`;
    const inserted = await ctx.db
      .insert(schema.narrators)
      .values([{ name: porter }, { name: hays }, { name: zoe }])
      .returning({ id: schema.narrators.id, name: schema.narrators.name });
    const narratorId = new Map(inserted.map(({ id, name }) => [name, id]));
    const casts = [[porter, hays], [porter], [zoe], []];
    const ids: number[] = [];
    for (const [index, cast] of casts.entries()) {
      const [book] = await ctx.db
        .insert(schema.books)
        .values({
          libraryId: library.libraryId,
          libraryFolderId: library.libraryFolderId,
          folderPath: `${library.folderPath}/audiobook-${index}`,
          status: 'present',
        })
        .returning({ id: schema.books.id });
      ids.push(book!.id);
      await ctx.db.insert(schema.bookMetadata).values({ bookId: book!.id, title: `Audiobook ${index}` });
      if (cast.length) {
        await ctx.db
          .insert(schema.bookNarrators)
          .values(cast.map((name, displayOrder) => ({ bookId: book!.id, narratorId: narratorId.get(name)!, displayOrder })));
      }
    }

    const headers = authHeader(superuser.accessToken);
    for (const [operator, value, expected] of [
      ['includesAny', [porter], ids.slice(0, 2)],
      ['includesAll', [porter, hays], ids.slice(0, 1)],
      ['includesAny', [`${castToken} Zoe Narrator`], ids.slice(2, 3)],
      ['excludesAll', [porter], ids.slice(2)],
      ['isEmpty', undefined, ids.slice(3)],
      ['isNotEmpty', undefined, ids.slice(0, 3)],
    ] as const) {
      const filter = { type: 'group', join: 'AND', rules: [{ type: 'rule', field: 'narrator', operator, value }] };
      const page = await ctx.app.inject({ method: 'POST', url: `/api/v1/libraries/${library.libraryId}/books`, headers, payload: { filter } });
      expect(page.statusCode, page.body).toBe(201);
      expect(
        page
          .json<{ items: { id: number }[] }>()
          .items.map(({ id }) => id)
          .sort((a, b) => a - b),
        `${operator} ${JSON.stringify(value)}`,
      ).toEqual(expected);
    }

    const filter = { type: 'group', join: 'AND', rules: [{ type: 'rule', field: 'narrator', operator: 'includesAll', value: [porter, hays] }] };
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/smart-scopes',
      headers,
      payload: { name: `${queryToken} Narrators`, icon: 'Mic', defaultSort: [], filter },
    });
    expect(created.statusCode, created.body).toBe(201);
    const scope = created.json();
    expect(scope).toMatchObject({ bookCount: 1, filter });
    const scoped = await ctx.app.inject({ method: 'POST', url: `/api/v1/smart-scopes/${scope.id}/books/query`, headers, payload: {} });
    expect(scoped.statusCode).toBe(201);
    expect(scoped.json()).toMatchObject({ total: 1, items: [{ id: ids[0] }] });
  });

  it('returns no suggestions when the reader cannot access a library', async () => {
    for (const endpoint of Object.keys(visible.names) as Array<keyof CatalogNames>) {
      await expect(search(endpoint, noLibraryReader.accessToken)).resolves.toEqual([]);
    }
  });

  it('lets superusers search every library while bypassing their content filters', async () => {
    for (const endpoint of Object.keys(visible.names) as Array<keyof CatalogNames>) {
      const results = await search(endpoint, superuser.accessToken);
      expect(results.map(({ name }) => name)).toEqual(
        [contentFiltered.names[endpoint], hiddenLibrary.names[endpoint], visible.names[endpoint]].sort(),
      );
    }
  });

  it.each([
    ['genres', 'Genre'],
    ['tags', 'Tag'],
  ] as const)('preserves normalized exact-match ordering for %s after visibility joins', async (endpoint, label) => {
    const exactName = `${queryToken} Exact ${label}`;
    const partialName = `A ${exactName}`;

    if (endpoint === 'genres') {
      const [exact, partial] = await ctx.db
        .insert(schema.genres)
        .values([{ name: exactName }, { name: partialName }])
        .returning({ id: schema.genres.id });
      await ctx.db.insert(schema.bookGenres).values([
        { bookId: visible.bookId, genreId: exact!.id },
        { bookId: visible.bookId, genreId: partial!.id },
      ]);
    } else {
      const [exact, partial] = await ctx.db
        .insert(schema.tags)
        .values([{ name: exactName }, { name: partialName }])
        .returning({ id: schema.tags.id });
      await ctx.db.insert(schema.bookTags).values([
        { bookId: visible.bookId, tagId: exact!.id },
        { bookId: visible.bookId, tagId: partial!.id },
      ]);
    }

    const results = await search(endpoint, scopedReader.accessToken, `  ${queryToken}\u00a0 Exact ${label}  `);
    expect(results.map(({ name }) => name)).toEqual([exactName, partialName]);
  });

  describe('genre and tag pages', () => {
    const KINDS = [
      ['genres', 'genreId'],
      ['tags', 'tagId'],
    ] as const;

    function get(url: string, token: string) {
      return ctx.app.inject({ method: 'GET', url, headers: authHeader(token) });
    }

    function queryBooks(segment: string, id: number, token: string, libraryId?: number) {
      return ctx.app.inject({
        method: 'POST',
        url: `/api/v1/${segment}/${id}/books/query${libraryId ? `?libraryId=${libraryId}` : ''}`,
        headers: authHeader(token),
        payload: { pagination: { page: 0, size: 50 } },
      });
    }

    async function indexNames(
      segment: string,
      token: string,
      q: string,
    ): Promise<{ total: number; items: Array<{ name: string; bookCount: number }> }> {
      const response = await get(`/api/v1/${segment}?q=${encodeURIComponent(q)}&sort=name&order=asc`, token);
      expect(response.statusCode).toBe(200);
      return response.json() as { total: number; items: Array<{ name: string; bookCount: number }> };
    }

    it.each(KINDS)('lists %s with books the reader can see, counted over those books', async (segment) => {
      const scoped = await indexNames(segment, scopedReader.accessToken, `${queryToken} Visible`);
      expect(scoped).toEqual(expect.objectContaining({ total: 1, items: [expect.objectContaining({ name: visible.names[segment], bookCount: 1 })] }));

      await expect(indexNames(segment, scopedReader.accessToken, `${queryToken} Filtered`)).resolves.toEqual(
        expect.objectContaining({ total: 0, items: [] }),
      );
      await expect(indexNames(segment, scopedReader.accessToken, `${queryToken} Hidden`)).resolves.toEqual(
        expect.objectContaining({ total: 0, items: [] }),
      );
      await expect(indexNames(segment, noLibraryReader.accessToken, queryToken)).resolves.toEqual(expect.objectContaining({ total: 0, items: [] }));

      const all = await indexNames(segment, superuser.accessToken, `${queryToken} Hidden`);
      expect(all.items.map(({ name }) => name)).toEqual([hiddenLibrary.names[segment]]);
    });

    it.each(KINDS)('opens a %s page only when a visible book carries the name', async (segment, idKey) => {
      const page = await get(`/api/v1/${segment}/${visible[idKey]}`, scopedReader.accessToken);
      expect(page.statusCode).toBe(200);
      expect(page.json()).toEqual({
        id: visible[idKey],
        kind: segment === 'genres' ? 'genre' : 'tag',
        name: visible.names[segment],
        bookCount: 1,
        workCount: 1,
        libraries: [{ id: accessibleLibrary.libraryId, name: `${queryToken} Accessible Library`, bookCount: 1, workCount: 1 }],
      });

      for (const hidden of [contentFiltered[idKey], hiddenLibrary[idKey]]) {
        expect((await get(`/api/v1/${segment}/${hidden}`, scopedReader.accessToken)).statusCode).toBe(404);
        expect((await get(`/api/v1/${segment}/${hidden}/similar`, scopedReader.accessToken)).statusCode).toBe(404);
      }
      expect((await get(`/api/v1/${segment}/${visible[idKey]}`, noLibraryReader.accessToken)).statusCode).toBe(404);
      expect((await get(`/api/v1/${segment}/${hiddenLibrary[idKey]}`, superuser.accessToken)).statusCode).toBe(200);
    });

    it('treats a genre no book carries as missing', async () => {
      expect((await get(`/api/v1/genres/${orphanGenreId}`, superuser.accessToken)).statusCode).toBe(404);
      expect((await get(`/api/v1/genres/${orphanGenreId}/similar`, superuser.accessToken)).statusCode).toBe(404);
    });

    it.each(KINDS)('lists only visible books on a %s page, narrowed to a library on request', async (segment, idKey) => {
      const scoped = await queryBooks(segment, visible[idKey], scopedReader.accessToken);
      expect(scoped.statusCode).toBe(201);
      expect((scoped.json() as { items: Array<{ id: number }> }).items.map(({ id }) => id)).toEqual([visible.bookId]);

      const narrowed = await queryBooks(segment, visible[idKey], scopedReader.accessToken, accessibleLibrary.libraryId);
      expect((narrowed.json() as { total: number }).total).toBe(1);

      for (const response of [
        await queryBooks(segment, visible[idKey], scopedReader.accessToken, inaccessibleLibrary.libraryId),
        await queryBooks(segment, contentFiltered[idKey], scopedReader.accessToken),
        await queryBooks(segment, hiddenLibrary[idKey], scopedReader.accessToken),
      ]) {
        expect(response.statusCode).toBe(201);
        expect(response.json()).toEqual(expect.objectContaining({ items: [], total: 0 }));
      }

      const superuserBooks = await queryBooks(segment, hiddenLibrary[idKey], superuser.accessToken);
      expect((superuserBooks.json() as { items: Array<{ id: number }> }).items.map(({ id }) => id)).toEqual([hiddenLibrary.bookId]);
    });

    it('sends genre and tag ids beside the names on book detail', async () => {
      const response = await get(`/api/v1/books/${visible.bookId}`, scopedReader.accessToken);
      expect(response.statusCode).toBe(200);
      const body = response.json() as {
        genres: string[];
        tags: string[];
        genreRefs: Array<{ id: number; name: string }>;
        tagRefs: Array<{ id: number; name: string }>;
      };

      expect(body.genreRefs).toContainEqual({ id: visible.genreId, name: visible.names.genres });
      expect(body.tagRefs).toContainEqual({ id: visible.tagId, name: visible.names.tags });
      expect(body.genreRefs.map(({ name }) => name)).toEqual(body.genres);
      expect(body.tagRefs.map(({ name }) => name)).toEqual(body.tags);
    });

    it('counts visible genres for the sidebar', async () => {
      const none = await get('/api/v1/browse-counts', noLibraryReader.accessToken);
      expect(none.statusCode).toBe(200);
      expect((none.json() as { genres?: number }).genres).toBe(0);

      const scoped = await get('/api/v1/browse-counts', scopedReader.accessToken);
      expect((scoped.json() as { genres?: number }).genres).toBeGreaterThanOrEqual(1);
    });

    it.each(['/api/v1/genres', '/api/v1/tags', `/api/v1/genres/1`])('requires authentication for %s', async (url) => {
      expect((await ctx.app.inject({ method: 'GET', url })).statusCode).toBe(401);
    });
  });

  // Issue #2619: these pages offered an export that could not cover what they list.
  describe('metadata export of a listing page', () => {
    const token = `ListingExport${randomUUID().replaceAll('-', '').slice(0, 10)}`;
    const COLLECTION_ORDER = [{ field: 'collectionOrder', dir: 'asc' }];
    let exporter: TestUserSession;
    let library: CreatedLibrary;
    let otherLibrary: CreatedLibrary;
    let listed: number[];
    let listings: Record<string, { page: string; listing: object }>;

    const post = (url: string, payload: object, session = exporter) =>
      ctx.app.inject({ method: 'POST', url: `/api/v1${url}`, headers: authHeader(session.accessToken), payload });
    const exportOf = async (payload: object) => {
      const response = await post('/books/metadata-export/download', { format: 'json', ...payload });
      expect(response.statusCode, response.body).toBe(201);
      return (response.json() as { items: Array<{ bookId: number }> }).items.map(({ bookId }) => bookId);
    };
    const pageOf = async (url: string, query: object) => {
      const response = await post(url, { ...query, pagination: { page: 0, size: 50 } });
      expect(response.statusCode, response.body).toBe(201);
      return (response.json() as { items: Array<{ id: number }> }).items.map(({ id }) => id);
    };

    beforeAll(async () => {
      library = await createLibraryWithFolder(ctx, { name: `${token} Library` });
      otherLibrary = await createLibraryWithFolder(ctx, { name: `${token} Other Library` });
      const closedLibrary = await createLibraryWithFolder(ctx, { name: `${token} Closed Library` });
      exporter = await createUserAndLogin(ctx, { permissions: [Permission.LibraryDownload] });
      await grantLibraryAccess(ctx, exporter.userId, library.libraryId);
      await grantLibraryAccess(ctx, exporter.userId, otherLibrary.libraryId);

      const zebra = await seedCatalogBook(ctx, library, token, 'Zebra');
      const apple = await seedCatalogBook(ctx, library, token, 'Apple');
      const mango = await seedCatalogBook(ctx, otherLibrary, token, 'Mango');
      const filtered = await seedCatalogBook(ctx, library, token, 'Filtered');
      const closed = await seedCatalogBook(ctx, closedLibrary, token, 'Closed');
      const unlisted = await seedCatalogBook(ctx, library, token, 'Unlisted');
      await ctx.db.insert(schema.userContentFilterTags).values({ userId: exporter.userId, filterType: 'exclude', tagId: filtered.tagId });

      const members = [zebra, apple, mango, filtered, closed];
      listed = [zebra.bookId, apple.bookId, mango.bookId];
      await ctx.db.update(schema.bookMetadata).set({ publishedYear: 1999 }).where(eq(schema.bookMetadata.bookId, unlisted.bookId));
      const [genre] = await ctx.db
        .insert(schema.genres)
        .values({ name: `${token} Shared Genre` })
        .returning({ id: schema.genres.id });
      const [tag] = await ctx.db
        .insert(schema.tags)
        .values({ name: `${token} Shared Tag` })
        .returning({ id: schema.tags.id });
      const [collection] = await ctx.db
        .insert(schema.collections)
        .values({ userId: exporter.userId, name: `${token} Collection` })
        .returning({ id: schema.collections.id });
      await ctx.db.insert(schema.bookGenres).values(members.map(({ bookId }) => ({ bookId, genreId: genre!.id })));
      await ctx.db.insert(schema.bookTags).values(members.map(({ bookId }) => ({ bookId, tagId: tag!.id })));
      for (const { bookId } of members) await ctx.db.insert(schema.collectionBooks).values({ collectionId: collection!.id, bookId });
      const [scope] = await ctx.db
        .insert(schema.smartScopes)
        .values({
          userId: exporter.userId,
          name: `${token} Scope`,
          filter: {
            type: 'group',
            join: 'AND',
            rules: [{ type: 'rule', field: 'genre', operator: 'includesAny', value: [`${token} Shared Genre`] }],
          },
        })
        .returning({ id: schema.smartScopes.id });

      listings = {
        smartScope: { page: `/smart-scopes/${scope!.id}/books/query`, listing: { kind: 'smartScope', id: scope!.id } },
        collection: { page: `/collections/${collection!.id}/books/query`, listing: { kind: 'collection', id: collection!.id } },
        genre: { page: `/genres/${genre!.id}/books/query`, listing: { kind: 'genre', id: genre!.id } },
        tag: { page: `/tags/${tag!.id}/books/query`, listing: { kind: 'tag', id: tag!.id } },
        statistics: { page: '/statistics/books/query?lens=year:unknown', listing: { kind: 'statistics', lens: 'year:unknown' } },
      };
    });

    it.each(['smartScope', 'collection', 'genre', 'tag', 'statistics'])('exports exactly the books a %s page lists, in its order', async (kind) => {
      const { page, listing } = listings[kind]!;
      const search = { q: `${token} Apple Book` };
      const descending = { sort: [{ field: 'title', dir: 'desc' }] };

      const shown = await pageOf(page, descending);
      expect(shown).toEqual([listed[0], listed[2], listed[1]]);
      expect(await exportOf({ query: descending, listing })).toEqual(shown);

      expect(await pageOf(page, { ...descending, ...search })).toEqual([listed[1]]);
      expect(await exportOf({ query: { ...descending, ...search }, listing })).toEqual([listed[1]]);

      const preflight = await post('/books/metadata-export/preflight', { query: descending, listing, format: 'csv' });
      expect(preflight.json()).toMatchObject({ rowCount: 3, scope: 'all-matching' });
      expect((preflight.json() as { fileName: string }).fileName).toContain(`bookorbit-${kind}-all-matching-`);
    });

    it('exports a collection in the order books were added, whole or as selected rows', async () => {
      const { page, listing } = listings.collection!;
      expect(await pageOf(page, { sort: COLLECTION_ORDER })).toEqual(listed);
      expect(await exportOf({ query: { sort: COLLECTION_ORDER }, listing })).toEqual(listed);
      expect(await exportOf({ bookIds: [listed[2], listed[0]], sort: COLLECTION_ORDER, listing })).toEqual([listed[0], listed[2]]);
    });

    it('keeps an export within the one library its page is narrowed to', async () => {
      const inLibrary = { libraryId: library.libraryId };
      const query = { sort: [{ field: 'title', dir: 'asc' }] };
      for (const kind of ['genre', 'tag']) {
        expect(await exportOf({ query, listing: { ...listings[kind]!.listing, ...inLibrary } })).toEqual([listed[1], listed[0]]);
      }
      const lens = { ...listings.statistics!.listing, libraryIds: [otherLibrary.libraryId] };
      expect(await exportOf({ query, listing: lens })).toEqual([listed[2]]);
    });

    it('refuses a private listing of someone else and one it cannot read', async () => {
      const outsider = await createUserAndLogin(ctx, { permissions: [Permission.LibraryDownload] });
      await grantLibraryAccess(ctx, outsider.userId, library.libraryId);
      const preflight = (listing: unknown, session?: TestUserSession) =>
        post('/books/metadata-export/preflight', { query: {}, format: 'csv', listing }, session);

      expect((await preflight(listings.smartScope!.listing, outsider)).statusCode).toBe(403);
      expect((await preflight(listings.collection!.listing, outsider)).statusCode).toBe(403);
      expect((await preflight({ kind: 'collection', id: 2_000_000_000 })).statusCode).toBe(404);
      for (const listing of [
        null,
        {},
        { kind: 'series', id: 1 },
        { kind: 'statistics', lens: 'nonsense' },
        { ...listings.collection!.listing, libraryId: 1 },
      ]) {
        expect((await preflight(listing)).statusCode, JSON.stringify(listing)).toBe(400);
      }
    });
  });

  it('still requires authentication', async () => {
    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/metadata/tags?q=${encodeURIComponent(queryToken)}`,
    });

    expect(response.statusCode).toBe(401);
  });
});
