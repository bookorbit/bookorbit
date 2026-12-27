import { randomUUID } from 'crypto';

import { and, eq, inArray } from 'drizzle-orm';
import { readdir, rm, stat } from 'fs/promises';
import { join } from 'path';

import * as unzipper from 'unzipper';
import { Permission, type BooksPage } from '@bookorbit/types';

import { postgresErrorCode } from '../src/common/utils/db-error.utils';
import { appSettings } from '../src/db/schema/auth';
import { bookCovers } from '../src/db/schema/book-covers';
import { bookFiles, books } from '../src/db/schema/books';
import { authors, bookAuthors, bookMetadata } from '../src/db/schema/metadata';
import { bookSeries, bookSeriesMemberships } from '../src/db/schema/series';
import { CoverSlotBackfillService } from '../src/modules/cover/cover-slot-backfill.service';

import {
  authHeader,
  closeMetadataWriteE2EContext,
  createLibraryWithFolder,
  createMetadataWriteE2EContext,
  createUserAndLogin,
  grantLibraryAccess,
  locateBookFileByRelPath,
  triggerAndWaitForLibraryScan,
  type LocatedBookFile,
  type MetadataWriteE2EContext,
  type TestUserSession,
} from './e2e/metadata-write/metadata-write-harness';
import { createCbzFixture, createEpubFixture, createPdfFixture, writeFixtureFile } from './e2e/metadata-write/metadata-write-fixture-builder';
import { createSlotCoverArtifacts } from './e2e/slot-cover-artifacts';

type InjectResponse = Awaited<ReturnType<MetadataWriteE2EContext['app']['inject']>>;

const SCENARIO_TIMEOUT_MS = 120_000;
const READ_ALONG_SECONDS = 3600;

function responseMessage(response: { message?: string | string[] }): string {
  if (Array.isArray(response.message)) return response.message.join(' ');
  return String(response.message ?? '');
}

function expectError(response: InjectResponse, status: number, messageFragment?: string): void {
  expect(response.statusCode).toBe(status);
  if (!messageFragment) return;
  expect(responseMessage(response.json() as { message?: string | string[] })).toContain(messageFragment);
}

function zipBuffer(response: InjectResponse): Buffer {
  const rawPayload = (response as unknown as { rawPayload?: unknown }).rawPayload;
  if (Buffer.isBuffer(rawPayload)) return rawPayload;
  return Buffer.from(response.body, 'binary');
}

async function listZipEntries(response: InjectResponse): Promise<string[]> {
  const zip = await unzipper.Open.buffer(zipBuffer(response));
  return zip.files.map((file) => file.path).sort();
}

describe('Book API contract (e2e)', { timeout: SCENARIO_TIMEOUT_MS }, () => {
  let ctx!: MetadataWriteE2EContext;

  let visibleLibrary!: Awaited<ReturnType<typeof createLibraryWithFolder>>;
  let hiddenLibrary!: Awaited<ReturnType<typeof createLibraryWithFolder>>;
  let readAlongLibrary!: Awaited<ReturnType<typeof createLibraryWithFolder>>;
  let visibleLibraryName!: string;
  let hiddenLibraryName!: string;

  let limitedUser!: TestUserSession;
  let crossLibraryUser!: TestUserSession;
  let downloadUser!: TestUserSession;

  let visibleEpub!: LocatedBookFile;
  let visiblePdf!: LocatedBookFile;
  let visibleCbz!: LocatedBookFile;
  let hiddenEpub!: LocatedBookFile;
  let readAlongEpub!: LocatedBookFile;
  let readAlongUser!: TestUserSession;

  beforeAll(async () => {
    ctx = await createMetadataWriteE2EContext();

    visibleLibraryName = `book-api-visible-${randomUUID()}`;
    hiddenLibraryName = `book-api-hidden-${randomUUID()}`;

    visibleLibrary = await createLibraryWithFolder(ctx, {
      name: visibleLibraryName,
    });
    hiddenLibrary = await createLibraryWithFolder(ctx, {
      name: hiddenLibraryName,
    });
    readAlongLibrary = await createLibraryWithFolder(ctx, {
      name: `book-api-read-along-${randomUUID()}`,
    });

    await createEpubFixture(visibleLibrary.folderPath, 'contracts/alpha-contract.epub', {
      title: 'Alpha Contract EPUB',
    });
    await createPdfFixture(visibleLibrary.folderPath, 'contracts/beta-contract.pdf', 'Beta Contract PDF');
    await createCbzFixture(visibleLibrary.folderPath, 'contracts/gamma-contract.cbz', {
      title: 'Gamma Contract Comic',
      author: 'Gamma Cartoonist',
    });
    await createEpubFixture(hiddenLibrary.folderPath, 'restricted/omega-hidden.epub', {
      title: 'Omega Hidden EPUB',
    });

    await createEpubFixture(readAlongLibrary.folderPath, 'sync/read-along-sync.epub', {
      title: 'Read Along Sync EPUB',
    });

    await triggerAndWaitForLibraryScan(ctx, visibleLibrary.libraryId);
    await triggerAndWaitForLibraryScan(ctx, hiddenLibrary.libraryId);
    await triggerAndWaitForLibraryScan(ctx, readAlongLibrary.libraryId);

    visibleEpub = await locateBookFileByRelPath(ctx, visibleLibrary.libraryId, 'contracts/alpha-contract.epub');
    visiblePdf = await locateBookFileByRelPath(ctx, visibleLibrary.libraryId, 'contracts/beta-contract.pdf');
    visibleCbz = await locateBookFileByRelPath(ctx, visibleLibrary.libraryId, 'contracts/gamma-contract.cbz');
    hiddenEpub = await locateBookFileByRelPath(ctx, hiddenLibrary.libraryId, 'restricted/omega-hidden.epub');
    readAlongEpub = await locateBookFileByRelPath(ctx, readAlongLibrary.libraryId, 'sync/read-along-sync.epub');

    await ctx.db
      .update(bookFiles)
      .set({ mediaOverlayAvailable: true, mediaOverlayDurationSeconds: READ_ALONG_SECONDS, mediaOverlayCheckedAt: new Date() })
      .where(eq(bookFiles.id, readAlongEpub.bookFileId));
    await ctx.db.insert(bookFiles).values({
      bookId: readAlongEpub.bookId,
      libraryFolderId: readAlongLibrary.libraryFolderId,
      absolutePath: join(readAlongLibrary.folderPath, 'sync/read-along-sync.m4b'),
      relPath: 'sync/read-along-sync.m4b',
      ino: 987_654_321n,
      format: 'm4b',
      role: 'content',
      durationSeconds: READ_ALONG_SECONDS,
    });

    limitedUser = await createUserAndLogin(ctx);
    crossLibraryUser = await createUserAndLogin(ctx);
    downloadUser = await createUserAndLogin(ctx, {
      permissions: [Permission.LibraryDownload],
    });
    readAlongUser = await createUserAndLogin(ctx);

    await grantLibraryAccess(ctx, limitedUser.userId, visibleLibrary.libraryId, 'viewer');
    await grantLibraryAccess(ctx, crossLibraryUser.userId, visibleLibrary.libraryId, 'viewer');
    await grantLibraryAccess(ctx, crossLibraryUser.userId, hiddenLibrary.libraryId, 'viewer');
    await grantLibraryAccess(ctx, downloadUser.userId, visibleLibrary.libraryId, 'viewer');
    await grantLibraryAccess(ctx, readAlongUser.userId, readAlongLibrary.libraryId, 'viewer');

    await createSlotCoverArtifacts(ctx, visibleEpub.bookId, {
      coverExtension: 'png',
      coverContent: Buffer.from('cover-png', 'utf8'),
      thumbnailContent: Buffer.from('thumbnail-jpg', 'utf8'),
    });
  }, 60_000);

  afterAll(async () => {
    await closeMetadataWriteE2EContext(ctx);
  });

  describe('query and search', () => {
    it('ranks an exact title ahead of author matches and optionally matches words across scoped fields', async () => {
      const reader = await createUserAndLogin(ctx);
      const library = await createLibraryWithFolder(ctx, { name: 'Fulfilment search' });
      const hidden = await createLibraryWithFolder(ctx, { name: 'Hidden fulfilment search' });
      await grantLibraryAccess(ctx, reader.userId, library.libraryId, 'viewer');

      const [lennox, carson] = await ctx.db
        .insert(authors)
        .values([{ name: 'Jules Lennox' }, { name: 'Anne Carson' }])
        .returning();
      const earlierTitles = Array.from({ length: 6 }, (_, index) => `Earlier Book ${index + 1}`);
      const fixtures = [
        ...earlierTitles.map((title) => ({ target: library, title, authorId: lennox.id })),
        { target: library, title: 'Nox', authorId: carson.id },
        { target: hidden, title: 'Nox', authorId: carson.id },
      ];
      for (const { target, title, authorId } of fixtures) {
        const [{ id }] = await ctx.db
          .insert(books)
          .values({
            libraryId: target.libraryId,
            libraryFolderId: target.libraryFolderId,
            folderPath: join(target.folderPath, title),
            status: 'present',
          })
          .returning({ id: books.id });
        await ctx.db.insert(bookMetadata).values({ bookId: id, title });
        await ctx.db.insert(bookAuthors).values({ bookId: id, authorId });
      }

      async function search(q: string, page = 0, matchAllTerms = true): Promise<BooksPage> {
        const response = await ctx.app.inject({
          method: 'POST',
          url: matchAllTerms ? '/api/v1/books/query?matchAllTerms=true' : '/api/v1/books/query',
          headers: authHeader(reader.accessToken),
          payload: { q, sort: [{ field: 'relevance', dir: 'desc' }], pagination: { page, size: 6 } },
        });
        expect(response.statusCode).toBe(201);
        return response.json();
      }

      const first = await search('nox');
      const second = await search('nox', 1);
      expect(first.total).toBe(7);
      expect(first.items.map((book) => book.title)).toEqual(['Nox', ...earlierTitles.slice(0, 5)]);
      expect(second.items.map((book) => book.title)).toEqual(['Earlier Book 6']);
      expect(await search('anne  carson nox')).toMatchObject({ total: 1, items: [{ title: 'Nox', libraryId: library.libraryId }] });
      expect(await search('nox %')).toMatchObject({ total: 0, items: [] });
      expect(await search('anne carson nox', 0, false)).toMatchObject({ total: 0, items: [] });
    });

    it('returns scoped global and library query results with filters, sorting, and pagination', async () => {
      const filteredQuery = {
        filter: {
          type: 'group',
          join: 'AND',
          rules: [{ type: 'rule', field: 'title', operator: 'contains', value: 'Contract' }],
        },
        sort: [{ field: 'title', dir: 'asc' }],
        pagination: { page: 0, size: 2 },
      };

      const limitedGlobalQuery = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/books/query',
        headers: authHeader(limitedUser.accessToken),
        payload: filteredQuery,
      });

      expect(limitedGlobalQuery.statusCode).toBe(201);
      expect(limitedGlobalQuery.json()).toMatchObject({
        total: 3,
        page: 0,
        size: 2,
        items: [
          {
            id: visibleEpub.bookId,
            title: 'Alpha Contract EPUB',
            files: [{ id: visibleEpub.bookFileId, format: 'epub', role: 'primary' }],
          },
          {
            id: visiblePdf.bookId,
            title: 'Beta Contract PDF',
            files: [{ id: visiblePdf.bookFileId, format: 'pdf', role: 'primary' }],
          },
        ],
      });

      const libraryQuery = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/libraries/${visibleLibrary.libraryId}/books`,
        headers: authHeader(limitedUser.accessToken),
        payload: {
          filter: {
            type: 'group',
            join: 'AND',
            rules: [{ type: 'rule', field: 'format', operator: 'includesAny', value: ['cbz'] }],
          },
          sort: [{ field: 'title', dir: 'asc' }],
          pagination: { page: 0, size: 10 },
        },
      });

      expect(libraryQuery.statusCode).toBe(201);
      expect(libraryQuery.json()).toMatchObject({
        total: 1,
        items: [{ id: visibleCbz.bookId, title: 'Gamma Contract Comic' }],
      });

      const inaccessibleLibraryQuery = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/libraries/${hiddenLibrary.libraryId}/books`,
        headers: authHeader(limitedUser.accessToken),
        payload: filteredQuery,
      });

      expect(inaccessibleLibraryQuery.statusCode).toBe(403);

      const crossLibraryQuery = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/books/query',
        headers: authHeader(crossLibraryUser.accessToken),
        payload: {
          filter: {
            type: 'group',
            join: 'AND',
            rules: [{ type: 'rule', field: 'title', operator: 'contains', value: 'EPUB' }],
          },
          sort: [{ field: 'title', dir: 'asc' }],
          pagination: { page: 0, size: 10 },
        },
      });

      expect(crossLibraryQuery.statusCode).toBe(201);
      expect(crossLibraryQuery.json()).toMatchObject({
        total: 2,
        items: [
          { id: visibleEpub.bookId, title: 'Alpha Contract EPUB' },
          { id: hiddenEpub.bookId, title: 'Omega Hidden EPUB' },
        ],
      });
    });

    it('returns scoped search results and validates search params', async () => {
      const limitedSearch = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/books/search?q=Contract&limit=20',
        headers: authHeader(limitedUser.accessToken),
      });

      expect(limitedSearch.statusCode).toBe(200);
      expect(limitedSearch.json()).toEqual([
        {
          id: visibleEpub.bookId,
          title: 'Alpha Contract EPUB',
          seriesName: null,
          authors: [],
          libraryId: visibleLibrary.libraryId,
          libraryName: visibleLibraryName,
          formats: ['epub'],
          updatedAt: expect.any(String),
        },
        {
          id: visiblePdf.bookId,
          title: 'Beta Contract PDF',
          seriesName: null,
          authors: [],
          libraryId: visibleLibrary.libraryId,
          libraryName: visibleLibraryName,
          formats: ['pdf'],
          updatedAt: expect.any(String),
        },
        {
          id: visibleCbz.bookId,
          title: 'Gamma Contract Comic',
          seriesName: null,
          authors: ['Gamma Cartoonist'],
          libraryId: visibleLibrary.libraryId,
          libraryName: visibleLibraryName,
          formats: ['cbz'],
          updatedAt: expect.any(String),
        },
      ]);

      const authorSearch = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/books/search?q=Cartoonist&limit=20',
        headers: authHeader(limitedUser.accessToken),
      });

      expect(authorSearch.statusCode).toBe(200);
      expect(authorSearch.json()).toEqual([
        expect.objectContaining({
          id: visibleCbz.bookId,
          title: 'Gamma Contract Comic',
          authors: ['Gamma Cartoonist'],
        }),
      ]);

      const crossLibrarySearch = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/books/search?q=Omega&limit=20',
        headers: authHeader(crossLibraryUser.accessToken),
      });

      expect(crossLibrarySearch.statusCode).toBe(200);
      expect(crossLibrarySearch.json()).toEqual([
        expect.objectContaining({
          id: hiddenEpub.bookId,
          title: 'Omega Hidden EPUB',
          libraryId: hiddenLibrary.libraryId,
          libraryName: hiddenLibraryName,
        }),
      ]);

      const invalidLimit = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/books/search?q=Contract&limit=25',
        headers: authHeader(limitedUser.accessToken),
      });

      expectError(invalidLimit, 400, 'limit must not be greater than 20');
    });

    it('finds subtitle-only matches without exposing books in inaccessible libraries', async () => {
      const [visibleMetadata] = await ctx.db
        .select({ subtitle: bookMetadata.subtitle })
        .from(bookMetadata)
        .where(eq(bookMetadata.bookId, visibleEpub.bookId));
      const [hiddenMetadata] = await ctx.db
        .select({ subtitle: bookMetadata.subtitle })
        .from(bookMetadata)
        .where(eq(bookMetadata.bookId, hiddenEpub.bookId));
      await ctx.db.update(bookMetadata).set({ subtitle: 'The Singapôre Story' }).where(eq(bookMetadata.bookId, visibleEpub.bookId));
      await ctx.db.update(bookMetadata).set({ subtitle: 'A Singapôre Chronicle' }).where(eq(bookMetadata.bookId, hiddenEpub.bookId));

      try {
        const query = await ctx.app.inject({
          method: 'POST',
          url: '/api/v1/books/query',
          headers: authHeader(limitedUser.accessToken),
          payload: { q: 'Singapore', pagination: { page: 0, size: 10 } },
        });
        expect(query.statusCode).toBe(201);
        expect(query.json()).toMatchObject({ total: 1, items: [{ id: visibleEpub.bookId }] });

        const libraryQuery = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/libraries/${visibleLibrary.libraryId}/books`,
          headers: authHeader(crossLibraryUser.accessToken),
          payload: { q: 'Singapore', pagination: { page: 0, size: 10 } },
        });
        expect(libraryQuery.statusCode).toBe(201);
        expect(libraryQuery.json()).toMatchObject({ total: 1, items: [{ id: visibleEpub.bookId }] });

        const search = await ctx.app.inject({
          method: 'GET',
          url: '/api/v1/books/search?q=Singapore&limit=10',
          headers: authHeader(limitedUser.accessToken),
        });
        expect(search.statusCode).toBe(200);
        expect(search.json()).toEqual([expect.objectContaining({ id: visibleEpub.bookId })]);
      } finally {
        await ctx.db.update(bookMetadata).set({ subtitle: visibleMetadata!.subtitle }).where(eq(bookMetadata.bookId, visibleEpub.bookId));
        await ctx.db.update(bookMetadata).set({ subtitle: hiddenMetadata!.subtitle }).where(eq(bookMetadata.bookId, hiddenEpub.bookId));
      }
    });

    it('filters books by the selected primary file size', async () => {
      const primaryFileSize = (await stat(visibleEpub.absolutePath)).size;
      const response = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/books/query',
        headers: authHeader(limitedUser.accessToken),
        payload: {
          filter: {
            type: 'group',
            join: 'AND',
            rules: [
              { type: 'rule', field: 'title', operator: 'eq', value: 'Alpha Contract EPUB' },
              { type: 'rule', field: 'fileSize', operator: 'eq', value: primaryFileSize },
            ],
          },
          sort: [{ field: 'title', dir: 'asc' }],
          pagination: { page: 0, size: 10 },
        },
      });

      expect(response.statusCode).toBe(201);
      expect(response.json()).toMatchObject({
        total: 1,
        items: [{ id: visibleEpub.bookId, files: [{ id: visibleEpub.bookFileId, role: 'primary', sizeBytes: primaryFileSize }] }],
      });
    });

    it('sorts by the size of every file a book has, while the size filter reads the primary file', async () => {
      const reader = await createUserAndLogin(ctx);
      const library = await createLibraryWithFolder(ctx, { name: `Size sort ${randomUUID()}` });
      await grantLibraryAccess(ctx, reader.userId, library.libraryId, 'viewer');

      const [series] = await ctx.db
        .insert(bookSeries)
        .values({ name: 'Size Sort Series', normalizedName: `size sort series ${randomUUID()}` })
        .returning({ id: bookSeries.id });

      const fixtures: { title: string; sizes: (number | null)[]; seriesIndex?: string }[] = [
        { title: 'One Large File', sizes: [900] },
        { title: 'Many Tracks', sizes: [200, 200, 200], seriesIndex: '1' },
        { title: 'One Medium File', sizes: [400] },
        { title: 'Two Formats', sizes: [10, null, 300] },
        { title: 'Unknown Size', sizes: [null] },
      ];
      let ino = 971_000_000n;
      for (const { title, sizes, seriesIndex } of fixtures) {
        const [{ id: bookId }] = await ctx.db
          .insert(books)
          .values({
            libraryId: library.libraryId,
            libraryFolderId: library.libraryFolderId,
            folderPath: join(library.folderPath, title),
            status: 'present',
          })
          .returning({ id: books.id });
        await ctx.db.insert(bookMetadata).values({
          bookId,
          title,
          ...(seriesIndex ? { seriesId: series!.id, seriesName: 'Size Sort Series', seriesIndex } : {}),
        });
        if (seriesIndex) await ctx.db.insert(bookSeriesMemberships).values({ bookId, seriesId: series!.id, seriesIndex });
        const files = await ctx.db
          .insert(bookFiles)
          .values(
            sizes.map((sizeBytes, index) => ({
              bookId,
              libraryFolderId: library.libraryFolderId,
              absolutePath: join(library.folderPath, title, `${index}.mp3`),
              relPath: join(title, `${index}.mp3`),
              ino: ino++,
              sizeBytes,
              format: 'mp3',
              role: 'content',
              sortOrder: index,
            })),
          )
          .returning({ id: bookFiles.id, sortOrder: bookFiles.sortOrder });
        await ctx.db
          .update(books)
          .set({ primaryFileId: files.find((file) => file.sortOrder === 0)!.id })
          .where(eq(books.id, bookId));
      }

      async function titles(payload: Record<string, unknown>): Promise<(string | null)[]> {
        const response = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/libraries/${library.libraryId}/books`,
          headers: authHeader(reader.accessToken),
          payload: { pagination: { page: 0, size: 10 }, ...payload },
        });
        expect(response.statusCode).toBe(201);
        return (response.json() as BooksPage).items.map((item) => item.title);
      }

      for (const collapseSeries of [false, true]) {
        expect(await titles({ collapseSeries, sort: [{ field: 'fileSize', dir: 'desc' }] })).toEqual([
          'One Large File',
          'Many Tracks',
          'One Medium File',
          'Two Formats',
          'Unknown Size',
        ]);
        expect(await titles({ collapseSeries, sort: [{ field: 'fileSize', dir: 'asc' }] })).toEqual([
          'Two Formats',
          'One Medium File',
          'Many Tracks',
          'One Large File',
          'Unknown Size',
        ]);
      }

      expect(
        await titles({
          filter: { type: 'group', join: 'AND', rules: [{ type: 'rule', field: 'fileSize', operator: 'gte', value: 300 }] },
          sort: [{ field: 'fileSize', dir: 'desc' }],
        }),
      ).toEqual(['One Large File', 'One Medium File']);
    });

    it('filters books with audiobook media by whether their audio cover slot is filled', async () => {
      const [pdfFile] = await ctx.db
        .select({ libraryFolderId: bookFiles.libraryFolderId })
        .from(bookFiles)
        .where(eq(bookFiles.id, visiblePdf.bookFileId));
      const [audioFile] = await ctx.db
        .insert(bookFiles)
        .values({
          bookId: visiblePdf.bookId,
          libraryFolderId: pdfFile!.libraryFolderId,
          absolutePath: join(visibleLibrary.folderPath, 'contracts/beta-contract.m4b'),
          relPath: 'contracts/beta-contract.m4b',
          ino: 987_654_321n,
          format: 'm4b',
          role: 'content',
        })
        .returning({ id: bookFiles.id });

      const audioCoverBookIds = async (operator: 'isMissing' | 'isPresent') => {
        const response = await ctx.app.inject({
          method: 'POST',
          url: '/api/v1/books/query',
          headers: authHeader(limitedUser.accessToken),
          payload: {
            filter: { type: 'group', join: 'AND', rules: [{ type: 'rule', field: 'audioCover', operator }] },
            sort: [{ field: 'title', dir: 'asc' }],
            pagination: { page: 0, size: 20 },
          },
        });
        expect(response.statusCode).toBe(201);
        return (response.json() as { items: { id: number }[] }).items.map((item) => item.id);
      };

      try {
        expect(await audioCoverBookIds('isMissing')).toEqual([visiblePdf.bookId]);
        expect(await audioCoverBookIds('isPresent')).toEqual([]);

        await ctx.db.insert(bookCovers).values({ bookId: visiblePdf.bookId, medium: 'audio', source: 'custom', origin: 'upload' });
        expect(await audioCoverBookIds('isMissing')).toEqual([]);
        expect(await audioCoverBookIds('isPresent')).toEqual([visiblePdf.bookId]);

        await ctx.db
          .update(bookCovers)
          .set({ dormantSince: new Date() })
          .where(and(eq(bookCovers.bookId, visiblePdf.bookId), eq(bookCovers.medium, 'audio')));
        expect(await audioCoverBookIds('isMissing')).toEqual([visiblePdf.bookId]);
        expect(await audioCoverBookIds('isPresent')).toEqual([]);
      } finally {
        await ctx.db.delete(bookCovers).where(and(eq(bookCovers.bookId, visiblePdf.bookId), eq(bookCovers.medium, 'audio')));
        await ctx.db.delete(bookFiles).where(eq(bookFiles.id, audioFile!.id));
      }
    });
  });

  describe('bulk query selections', () => {
    it('resolves metadata filters and search without regressing subquery or explicit selections', async () => {
      const metadataCollectionResponse = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/collections',
        headers: authHeader(limitedUser.accessToken),
        payload: { name: `Metadata selection ${randomUUID()}`, icon: 'FolderOpen' },
      });
      expect(metadataCollectionResponse.statusCode).toBe(201);
      const metadataCollection = metadataCollectionResponse.json() as { id: number };

      const metadataAdd = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/collections/${metadataCollection.id}/books`,
        headers: authHeader(limitedUser.accessToken),
        payload: {
          query: {
            libraryId: visibleLibrary.libraryId,
            filter: {
              type: 'group',
              join: 'AND',
              rules: [{ type: 'rule', field: 'title', operator: 'contains', value: 'Contract' }],
            },
          },
        },
      });
      expect(metadataAdd.statusCode).toBe(201);
      expect(metadataAdd.json()).toMatchObject({ id: metadataCollection.id, bookCount: 3 });

      const subqueryRemove = await ctx.app.inject({
        method: 'DELETE',
        url: `/api/v1/collections/${metadataCollection.id}/books`,
        headers: authHeader(limitedUser.accessToken),
        payload: {
          query: {
            libraryId: visibleLibrary.libraryId,
            filter: {
              type: 'group',
              join: 'AND',
              rules: [{ type: 'rule', field: 'format', operator: 'includesAny', value: ['pdf'] }],
            },
          },
        },
      });
      expect(subqueryRemove.statusCode).toBe(200);
      expect(subqueryRemove.json()).toMatchObject({ id: metadataCollection.id, bookCount: 2 });

      const explicitAdd = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/collections/${metadataCollection.id}/books`,
        headers: authHeader(limitedUser.accessToken),
        payload: { bookIds: [visiblePdf.bookId] },
      });
      expect(explicitAdd.statusCode).toBe(201);
      expect(explicitAdd.json()).toMatchObject({ id: metadataCollection.id, bookCount: 3 });

      const searchCollectionResponse = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/collections',
        headers: authHeader(limitedUser.accessToken),
        payload: { name: `Search selection ${randomUUID()}`, icon: 'FolderSearch' },
      });
      expect(searchCollectionResponse.statusCode).toBe(201);
      const searchCollection = searchCollectionResponse.json() as { id: number };

      const scopedSearchAdd = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/collections/${searchCollection.id}/books`,
        headers: authHeader(limitedUser.accessToken),
        payload: { query: { q: 'EPUB' } },
      });
      expect(scopedSearchAdd.statusCode).toBe(201);
      expect(scopedSearchAdd.json()).toMatchObject({ id: searchCollection.id, bookCount: 1 });
    });
  });

  describe('detail and reader state', () => {
    it('reads only the current user’s personal review and checks library access', async () => {
      const url = `/api/v1/books/${visibleEpub.bookId}/personal-note`;
      const headers = authHeader(limitedUser.accessToken);
      const note = 'A private review.\n\nA second paragraph.';
      const saved = await ctx.app.inject({ method: 'PATCH', url, headers, payload: { note } });
      expect(saved.statusCode).toBe(200);
      expect(saved.json()).toMatchObject({ personalNote: note });

      const own = await ctx.app.inject({ method: 'GET', url, headers });
      expect(own.statusCode).toBe(200);
      expect(own.headers['cache-control']).toBe('private, no-store');
      expect(own.json()).toEqual({ personalNote: note });

      const other = await ctx.app.inject({ method: 'GET', url, headers: authHeader(crossLibraryUser.accessToken) });
      expect(other.statusCode).toBe(200);
      expect(other.json()).toEqual({ personalNote: null });

      const denied = await ctx.app.inject({ method: 'GET', url: `/api/v1/books/${hiddenEpub.bookId}/personal-note`, headers });
      expect(denied.statusCode).toBe(404);
    });

    it('returns detail payload fields and keeps progress and status isolated per user', async () => {
      const saveProgress = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/books/files/${visibleEpub.bookFileId}/progress`,
        headers: authHeader(limitedUser.accessToken),
        payload: {
          cfi: 'epubcfi(/6/2!/4/1:0)',
          percentage: 42.5,
          positionSeconds: 90,
        },
      });

      expect(saveProgress.statusCode).toBe(201);

      const setStatus = await ctx.app.inject({
        method: 'PATCH',
        url: `/api/v1/books/${visibleEpub.bookId}/status`,
        headers: authHeader(limitedUser.accessToken),
        payload: { status: 'reading' },
      });

      expect(setStatus.statusCode).toBe(200);
      expect(setStatus.json()).toMatchObject({
        status: 'reading',
        source: 'manual',
        startedAt: expect.any(String),
        finishedAt: null,
        updatedAt: expect.any(String),
      });

      const getFileProgress = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/books/files/${visibleEpub.bookFileId}/progress`,
        headers: authHeader(limitedUser.accessToken),
      });

      expect(getFileProgress.statusCode).toBe(200);
      expect(getFileProgress.json()).toMatchObject({
        cfi: 'epubcfi(/6/2!/4/1:0)',
        pageNumber: null,
        percentage: 42.5,
      });

      const otherUserFileProgress = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/books/files/${visibleEpub.bookFileId}/progress`,
        headers: authHeader(crossLibraryUser.accessToken),
      });

      expect(otherUserFileProgress.statusCode).toBe(200);
      expect(otherUserFileProgress.json()).toEqual({
        cfi: null,
        pageNumber: null,
        percentage: 0,
        koboLocationSource: null,
        koboLocationType: null,
        koboLocationValue: null,
        koboContentSourceProgressPercent: null,
        koreaderProgress: null,
        positionSeconds: null,
        textUpdatedAt: null,
        narrationPercentage: null,
        narrationUpdatedAt: null,
        mediaOverlaySectionIndex: null,
        mediaOverlayFragment: null,
      });

      const limitedBookProgress = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/books/${visibleEpub.bookId}/progress`,
        headers: authHeader(limitedUser.accessToken),
      });

      expect(limitedBookProgress.statusCode).toBe(200);
      expect(limitedBookProgress.json()).toEqual([
        expect.objectContaining({
          fileId: visibleEpub.bookFileId,
          cfi: 'epubcfi(/6/2!/4/1:0)',
          pageNumber: null,
          percentage: 42.5,
        }),
      ]);

      const otherUserBookProgress = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/books/${visibleEpub.bookId}/progress`,
        headers: authHeader(crossLibraryUser.accessToken),
      });

      expect(otherUserBookProgress.statusCode).toBe(200);
      expect(otherUserBookProgress.json()).toEqual([
        {
          fileId: visibleEpub.bookFileId,
          cfi: null,
          pageNumber: null,
          percentage: 0,
          koboLocationSource: null,
          koboLocationType: null,
          koboLocationValue: null,
          koboContentSourceProgressPercent: null,
          koreaderProgress: null,
          positionSeconds: null,
          mediaOverlaySectionIndex: null,
          mediaOverlayFragment: null,
          updatedAt: null,
          textUpdatedAt: null,
        },
      ]);

      const limitedDetail = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/books/${visibleEpub.bookId}`,
        headers: authHeader(limitedUser.accessToken),
      });

      expect(limitedDetail.statusCode).toBe(200);
      expect(limitedDetail.json()).toMatchObject({
        id: visibleEpub.bookId,
        libraryId: visibleLibrary.libraryId,
        libraryName: visibleLibraryName,
        title: 'Alpha Contract EPUB',
        coverSource: 'custom',
        coverMedia: ['ebook'],
        covers: { ebook: { source: 'custom', updatedAt: expect.any(String), width: null, height: null }, audio: null },
        coverVersion: expect.stringMatching(/^ebook:/),
        files: [
          {
            id: visibleEpub.bookFileId,
            format: 'epub',
            role: 'primary',
            filename: 'alpha-contract.epub',
          },
        ],
        collections: expect.any(Array),
        readStatus: {
          status: 'reading',
          source: 'manual',
        },
      });

      const crossLibraryDetail = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/books/${visibleEpub.bookId}`,
        headers: authHeader(crossLibraryUser.accessToken),
      });

      expect(crossLibraryDetail.statusCode).toBe(200);
      expect(crossLibraryDetail.json()).toMatchObject({
        id: visibleEpub.bookId,
        title: 'Alpha Contract EPUB',
        readStatus: null,
      });

      const inaccessibleDetail = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/books/${hiddenEpub.bookId}`,
        headers: authHeader(limitedUser.accessToken),
      });

      expect(inaccessibleDetail.statusCode).toBe(404);
    });

    it('serves the same sync status separately and enforces book visibility', async () => {
      const headers = authHeader(limitedUser.accessToken);
      const bookUrl = `/api/v1/books/${visibleEpub.bookId}`;
      const [detail, sync, hidden] = await Promise.all([
        ctx.app.inject({ method: 'GET', url: `${bookUrl}?deferReadAloudSync=true`, headers }),
        ctx.app.inject({ method: 'GET', url: `${bookUrl}/read-aloud-sync`, headers }),
        ctx.app.inject({ method: 'GET', url: `/api/v1/books/${hiddenEpub.bookId}/read-aloud-sync`, headers }),
      ]);

      expect(detail.statusCode).toBe(200);
      expect(detail.json()).not.toHaveProperty('readAloudSyncDeferred');
      expect(sync.statusCode).toBe(200);
      expect(sync.json()).toEqual(detail.json().readAloudSync);
      expect(hidden.statusCode).toBe(404);
    });

    it('defers the sync status of a read-along book only for an opted-in detail request', async () => {
      const headers = authHeader(readAlongUser.accessToken);
      const bookUrl = `/api/v1/books/${readAlongEpub.bookId}`;
      const [deferred, full, sync] = await Promise.all([
        ctx.app.inject({ method: 'GET', url: `${bookUrl}?deferReadAloudSync=true`, headers }),
        ctx.app.inject({ method: 'GET', url: bookUrl, headers }),
        ctx.app.inject({ method: 'GET', url: `${bookUrl}/read-aloud-sync`, headers }),
      ]);

      expect(deferred.statusCode).toBe(200);
      expect(deferred.json().readAloudSyncDeferred).toBe(true);
      expect(deferred.json().readAloudSync).toMatchObject({ overlayFileId: readAlongEpub.bookFileId, overlayDurationSeconds: null });
      expect(deferred.json().files.find((file: { id: number }) => file.id === readAlongEpub.bookFileId).mediaOverlay).toEqual({
        available: true,
        durationSeconds: READ_ALONG_SECONDS,
      });

      expect(full.statusCode).toBe(200);
      expect(full.json()).not.toHaveProperty('readAloudSyncDeferred');
      expect(sync.statusCode).toBe(200);
      expect(sync.json()).toMatchObject({ overlayFileId: readAlongEpub.bookFileId, audioDurationSeconds: READ_ALONG_SECONDS });
      expect(sync.json()).toEqual(full.json().readAloudSync);
    });
  });

  describe('file delivery and export', () => {
    it('serves files inline and as downloads, enforces range semantics, and rejects inaccessible files', async () => {
      const inlinePdf = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/books/files/${visiblePdf.bookFileId}/serve`,
        headers: authHeader(limitedUser.accessToken),
      });

      expect(inlinePdf.statusCode).toBe(200);
      expect(inlinePdf.headers['content-type']).toContain('application/pdf');
      expect(inlinePdf.headers['accept-ranges']).toBe('bytes');
      expect(Number(inlinePdf.headers['content-length'])).toBeGreaterThan(0);
      expect(String(inlinePdf.headers['content-disposition'])).toContain('inline;');

      const rangedPdf = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/books/files/${visiblePdf.bookFileId}/serve`,
        headers: {
          ...authHeader(limitedUser.accessToken),
          range: 'bytes=0-9',
        },
      });

      expect(rangedPdf.statusCode).toBe(206);
      expect(rangedPdf.headers['content-range']).toBe(`bytes 0-9/${inlinePdf.headers['content-length']}`);
      expect(rangedPdf.headers['content-length']).toBe('10');

      const invalidRange = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/books/files/${visiblePdf.bookFileId}/serve`,
        headers: {
          ...authHeader(limitedUser.accessToken),
          range: `bytes=${Number(inlinePdf.headers['content-length']) + 10}-${Number(inlinePdf.headers['content-length']) + 20}`,
        },
      });

      expect(invalidRange.statusCode).toBe(416);
      expect(invalidRange.headers['content-range']).toBe(`bytes */${inlinePdf.headers['content-length']}`);

      const forbiddenDownloadEpub = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/books/files/${visibleEpub.bookFileId}/download`,
        headers: authHeader(limitedUser.accessToken),
      });
      expect(forbiddenDownloadEpub.statusCode).toBe(403);

      const downloadEpub = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/books/files/${visibleEpub.bookFileId}/download`,
        headers: authHeader(downloadUser.accessToken),
      });

      expect(downloadEpub.statusCode).toBe(200);
      expect(downloadEpub.headers['content-type']).toContain('application/epub+zip');
      expect(String(downloadEpub.headers['content-disposition'])).toContain('attachment;');
      expect(String(downloadEpub.headers['content-disposition'])).toContain('alpha-contract.epub');

      const inaccessibleServe = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/books/files/${hiddenEpub.bookFileId}/serve`,
        headers: authHeader(limitedUser.accessToken),
      });

      expect(inaccessibleServe.statusCode).toBe(403);
    });

    it('exports selected books as a zip and rejects unauthorized selections', async () => {
      const exportResponse = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/books/export',
        headers: authHeader(downloadUser.accessToken),
        payload: {
          bookIds: [visibleEpub.bookId, visiblePdf.bookId],
          allFormats: false,
        },
      });

      expect(exportResponse.statusCode).toBe(201);
      expect(exportResponse.headers['content-type']).toContain('application/zip');
      expect(exportResponse.headers['content-disposition']).toBe('attachment; filename="books.zip"; filename*=UTF-8\'\'books.zip');

      const zipEntries = await listZipEntries(exportResponse);
      expect(zipEntries).toEqual(['alpha-contract.epub', 'beta-contract.pdf']);

      const unauthorizedExport = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/books/export',
        headers: authHeader(downloadUser.accessToken),
        payload: {
          bookIds: [visibleEpub.bookId, hiddenEpub.bookId],
          allFormats: false,
        },
      });

      expect(unauthorizedExport.statusCode).toBe(403);
    });
  });

  describe('cover and thumbnail caching', () => {
    it('serves cover and thumbnail with ETags and returns 404 when artifacts are missing', async () => {
      const cover = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/books/${visibleEpub.bookId}/cover`,
        headers: authHeader(limitedUser.accessToken),
      });

      expect(cover.statusCode).toBe(200);
      expect(cover.headers['content-type']).toContain('image/png');
      expect(cover.headers.etag).toBeTruthy();
      expect(cover.headers['cache-control']).toBe('private, max-age=86400');

      const invalidMedium = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/books/${visibleEpub.bookId}/cover?medium=print`,
        headers: authHeader(limitedUser.accessToken),
      });
      expectError(invalidMedium, 400);

      const invalidStrict = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/books/${visibleEpub.bookId}/cover?strict=yes`,
        headers: authHeader(limitedUser.accessToken),
      });
      expectError(invalidStrict, 400);

      const cachedCover = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/books/${visibleEpub.bookId}/cover`,
        headers: {
          ...authHeader(limitedUser.accessToken),
          'if-none-match': String(cover.headers.etag),
        },
      });

      expect(cachedCover.statusCode).toBe(304);
      expect(cachedCover.headers.etag).toBe(cover.headers.etag);

      const thumbnail = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/books/${visibleEpub.bookId}/thumbnail`,
        headers: authHeader(limitedUser.accessToken),
      });

      expect(thumbnail.statusCode).toBe(200);
      expect(thumbnail.headers['content-type']).toContain('image/jpeg');
      expect(thumbnail.headers.etag).toBeTruthy();
      expect(thumbnail.headers['cache-control']).toBe('private, max-age=86400');

      const cachedThumbnail = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/books/${visibleEpub.bookId}/thumbnail`,
        headers: {
          ...authHeader(limitedUser.accessToken),
          'if-none-match': String(thumbnail.headers.etag),
        },
      });

      expect(cachedThumbnail.statusCode).toBe(304);
      expect(cachedThumbnail.headers.etag).toBe(thumbnail.headers.etag);

      await rm(join(ctx.fixture.booksPath, 'covers', String(visibleEpub.bookId)), {
        recursive: true,
        force: true,
      });

      const missingCover = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/books/${visibleEpub.bookId}/cover`,
        headers: authHeader(limitedUser.accessToken),
      });

      expectError(missingCover, 404, `No cover for book ${visibleEpub.bookId}`);

      const missingThumbnail = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/books/${visibleEpub.bookId}/thumbnail`,
        headers: authHeader(limitedUser.accessToken),
      });

      expectError(missingThumbnail, 404, `No thumbnail for book ${visibleEpub.bookId}`);
    });

    it('restores a cover summary that disagrees with the slots when the upgrade runs, without moving updated_at', async () => {
      await ctx.db.insert(bookCovers).values({ bookId: visibleCbz.bookId, medium: 'ebook', source: 'custom', origin: 'upload' });
      await ctx.db.update(bookMetadata).set({ coverSource: null }).where(eq(bookMetadata.bookId, visibleCbz.bookId));
      const [before] = await ctx.db
        .select({ updatedAt: bookMetadata.updatedAt })
        .from(bookMetadata)
        .where(eq(bookMetadata.bookId, visibleCbz.bookId));
      const marker = JSON.stringify({ version: 3, stage: 'c', lastBookId: 0 });
      await ctx.db
        .insert(appSettings)
        .values({ key: 'cover_slots_backfill', value: marker })
        .onConflictDoUpdate({ target: appSettings.key, set: { value: marker } });
      try {
        const result = await ctx.app.get(CoverSlotBackfillService).run();

        expect(result.repaired).toBeGreaterThanOrEqual(1);
        const [after] = await ctx.db
          .select({ coverSource: bookMetadata.coverSource, updatedAt: bookMetadata.updatedAt })
          .from(bookMetadata)
          .where(eq(bookMetadata.bookId, visibleCbz.bookId));
        expect(after).toEqual({ coverSource: 'custom', updatedAt: before!.updatedAt });
        await expect(ctx.app.get(CoverSlotBackfillService).run()).resolves.toMatchObject({ repaired: 0 });
      } finally {
        await ctx.db.delete(bookCovers).where(eq(bookCovers.bookId, visibleCbz.bookId));
        await ctx.db.update(bookMetadata).set({ coverSource: null }).where(eq(bookMetadata.bookId, visibleCbz.bookId));
      }
    });

    it('moves a cover left in the old root layout into its slot on first read, with no coverSource needed', async () => {
      const coverDir = join(ctx.fixture.booksPath, 'covers', String(visibleCbz.bookId));
      await writeFixtureFile(ctx.fixture.booksPath, `covers/${visibleCbz.bookId}/cover_custom.jpg`, Buffer.from('legacy-cover', 'utf8'));
      await writeFixtureFile(ctx.fixture.booksPath, `covers/${visibleCbz.bookId}/thumbnail.jpg`, Buffer.from('legacy-thumbnail', 'utf8'));
      try {
        const thumbnail = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/books/${visibleCbz.bookId}/thumbnail`,
          headers: authHeader(limitedUser.accessToken),
        });
        expect(thumbnail.statusCode).toBe(200);
        expect(thumbnail.body).toBe('legacy-thumbnail');

        const slots = await ctx.db.select().from(bookCovers).where(eq(bookCovers.bookId, visibleCbz.bookId));
        expect(slots).toEqual([expect.objectContaining({ medium: 'ebook', source: 'custom', origin: 'legacy', dormantSince: null })]);
        expect(await readdir(coverDir)).toEqual(['ebook']);
        expect((await readdir(join(coverDir, 'ebook'))).sort()).toEqual(['cover_custom.jpg', 'thumbnail.jpg']);

        const cover = await ctx.app.inject({
          method: 'GET',
          url: `/api/v1/books/${visibleCbz.bookId}/cover`,
          headers: authHeader(limitedUser.accessToken),
        });
        expect(cover.statusCode).toBe(200);
        expect(cover.body).toBe('legacy-cover');
      } finally {
        await ctx.db.delete(bookCovers).where(eq(bookCovers.bookId, visibleCbz.bookId));
        await ctx.db.update(bookMetadata).set({ coverSource: null }).where(eq(bookMetadata.bookId, visibleCbz.bookId));
        await rm(coverDir, { recursive: true, force: true });
      }
    });
  });

  describe('user-supplied added dates', () => {
    // Issue #1143: an added date the user typed, such as year 0025, came back from Postgres
    // as an Invalid Date, so serializing the card threw and every listing holding the book
    // answered 500. These are the year bands the driver's own decoder gets wrong.
    it.each(['0025-08-25', '0013-01-01', '0031-12-31', '0050-06-15', '0001-01-01'])(
      'round-trips an added date of %s through storage and back into a listing',
      async (addedAt) => {
        const bookId = hiddenEpub.bookId;
        const [original] = await ctx.db.select({ addedAt: books.addedAt }).from(books).where(eq(books.id, bookId));
        const expected = `${addedAt}T00:00:00.000Z`;

        try {
          const update = await ctx.app.inject({
            method: 'PATCH',
            url: `/api/v1/books/${bookId}/added-at`,
            headers: authHeader(ctx.adminToken),
            payload: { addedAt },
          });

          expect(update.statusCode).toBe(200);
          expect((update.json() as { addedAt: string | null }).addedAt).toBe(expected);

          const listing = await ctx.app.inject({
            method: 'POST',
            url: '/api/v1/books/query',
            headers: authHeader(ctx.adminToken),
            payload: { pagination: { page: 0, size: 200 } },
          });

          expect(listing.statusCode).toBe(201);
          const items = (listing.json() as { items: { id: number; addedAt: string }[] }).items;
          expect(items.find((item) => item.id === bookId)?.addedAt).toBe(expected);
        } finally {
          await ctx.db.update(books).set({ addedAt: original!.addedAt }).where(eq(books.id, bookId));
        }
      },
    );
  });

  describe('first published year', () => {
    // Issue #2681: a work first published before year 1000 could not be saved, by the editor or by the database.
    let bookId!: number;

    beforeAll(async () => {
      const library = await createLibraryWithFolder(ctx, { name: `book-api-first-published-${randomUUID()}` });
      await createPdfFixture(library.folderPath, 'first-published/ancient.pdf', 'First Published Ancient');
      await triggerAndWaitForLibraryScan(ctx, library.libraryId);
      bookId = (await locateBookFileByRelPath(ctx, library.libraryId, 'first-published/ancient.pdf')).bookId;
    });

    async function storedYear(): Promise<number | null> {
      const [row] = await ctx.db.select({ year: bookMetadata.originalPublishedYear }).from(bookMetadata).where(eq(bookMetadata.bookId, bookId));
      return row!.year;
    }

    function saveFromEditor(originalPublishedYear: number | null) {
      return ctx.app.inject({
        method: 'PATCH',
        url: `/api/v1/books/${bookId}/metadata-and-locks`,
        headers: authHeader(ctx.adminToken),
        payload: { metadata: { originalPublishedYear }, lockedFields: [] },
      });
    }

    it.each([1, 54, 200, 999, 1000])('stores a first published year of %i saved from the editor', async (year) => {
      const response = await saveFromEditor(year);

      expect(response.statusCode).toBe(200);
      expect((response.json() as { originalPublishedYear: number | null }).originalPublishedYear).toBe(year);
      expect(await storedYear()).toBe(year);
    });

    it.each([0, -300, 2201])('rejects a first published year of %i and keeps the stored one', async (year) => {
      expect((await saveFromEditor(200)).statusCode).toBe(200);

      const response = await saveFromEditor(year);

      expectError(response, 400, 'metadata.originalPublishedYear');
      expect(await storedYear()).toBe(200);
    });

    it('lets the database hold a first published year from 1 to 2200 and nothing else', async () => {
      const write = async (year: number) => {
        try {
          await ctx.db.update(bookMetadata).set({ originalPublishedYear: year }).where(eq(bookMetadata.bookId, bookId));
        } catch (error) {
          return postgresErrorCode(error);
        }
        return null;
      };

      expect(await write(0)).toBe('23514');
      expect(await write(-300)).toBe('23514');
      expect(await write(2201)).toBe('23514');
      expect(await write(1)).toBeNull();
      expect(await write(2200)).toBeNull();
    });
  });

  describe('updatedAt after relation edits', () => {
    const PINNED_AT = new Date('2020-01-01T00:00:00.000Z');
    let library!: Awaited<ReturnType<typeof createLibraryWithFolder>>;
    let editedId!: number;
    let siblingId!: number;
    let bystanderId!: number;
    let lockedId!: number;

    beforeAll(async () => {
      library = await createLibraryWithFolder(ctx, { name: `book-api-updated-at-${randomUUID()}` });
      const names = ['edited', 'sibling', 'bystander', 'locked'];
      for (const name of names) await createPdfFixture(library.folderPath, `updated-at/${name}.pdf`, `Updated At ${name}`);
      await triggerAndWaitForLibraryScan(ctx, library.libraryId);
      [editedId, siblingId, bystanderId, lockedId] = (
        await Promise.all(names.map((name) => locateBookFileByRelPath(ctx, library.libraryId, `updated-at/${name}.pdf`)))
      ).map((located) => located.bookId) as [number, number, number, number];

      const lock = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/books/bulk-set-metadata-lock',
        headers: authHeader(ctx.adminToken),
        payload: { bookIds: [lockedId], locked: true },
      });
      expect(lock.statusCode).toBe(204);
    });

    beforeEach(async () => {
      await ctx.db
        .update(books)
        .set({ updatedAt: PINNED_AT })
        .where(inArray(books.id, [editedId, siblingId, bystanderId, lockedId]));
    });

    async function listedUpdatedAt(): Promise<Map<number, Date | null>> {
      const listing = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/libraries/${library.libraryId}/books`,
        headers: authHeader(ctx.adminToken),
        payload: { pagination: { page: 0, size: 50 } },
      });
      expect(listing.statusCode).toBe(201);
      const items = (listing.json() as { items: { id: number; updatedAt: string | null }[] }).items;
      return new Map(items.map((item) => [item.id, item.updatedAt ? new Date(item.updatedAt) : null]));
    }

    async function expectOnlyMoved(movedIds: number[]): Promise<void> {
      const stamps = await listedUpdatedAt();
      for (const id of [editedId, siblingId, bystanderId, lockedId]) {
        const stamp = stamps.get(id);
        if (movedIds.includes(id)) {
          expect(stamp?.getTime(), `book ${id} should have moved`).toBeGreaterThan(PINNED_AT.getTime());
        } else {
          expect(stamp, `book ${id} should not have moved`).toEqual(PINNED_AT);
        }
      }
    }

    it.each([
      ['genres', { genres: ['Updated At Genre'] }],
      ['tags', { tags: ['updated-at-tag'] }],
      ['authors', { authors: ['Updated At Author'] }],
      ['series memberships', { seriesMemberships: [{ seriesName: 'Updated At Saga', seriesIndex: '1' }] }],
      ['narrators', { audioMetadata: { narrators: ['Updated At Narrator'] } }],
    ])('moves the book when only its %s change through the single edit', async (_name, payload) => {
      const response = await ctx.app.inject({
        method: 'PATCH',
        url: `/api/v1/books/${editedId}/metadata`,
        headers: authHeader(ctx.adminToken),
        payload,
      });

      expect(response.statusCode).toBe(200);
      await expectOnlyMoved([editedId]);
    });

    it.each(['genres', 'tags', 'authors', 'narrators'])('moves every unlocked selected book when %s are set in bulk', async (field) => {
      const response = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/books/bulk-set-metadata',
        headers: authHeader(ctx.adminToken),
        payload: { bookIds: [editedId, siblingId, lockedId], field, value: ['Updated At Bulk'] },
      });

      expect(response.statusCode).toBe(204);
      await expectOnlyMoved([editedId, siblingId]);
    });

    it.each(['add', 'remove', 'replace'])('moves the selected books when tags are updated in %s mode', async (mode) => {
      const response = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/books/bulk-update-tags',
        headers: authHeader(ctx.adminToken),
        payload: { bookIds: [editedId, siblingId], mode, tags: ['updated-at-bulk-tag'] },
      });

      expect(response.statusCode).toBe(204);
      await expectOnlyMoved([editedId, siblingId]);
    });

    it.each([
      ['genres', { genres: { mode: 'add', values: ['Updated At Genre'] } }],
      ['tags', { tags: { mode: 'replace', values: ['updated-at-tag'] } }],
      ['authors', { authors: { mode: 'replace', values: ['Updated At Author'] } }],
      ['narrators', { narrators: { mode: 'add', values: ['Updated At Narrator'] } }],
      ['series memberships', { seriesMemberships: [{ seriesName: 'Updated At Saga', seriesIndex: '2' }] }],
    ])('moves every unlocked selected book when %s change through the bulk editor', async (_name, fields) => {
      const response = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/books/bulk-edit-metadata',
        headers: authHeader(ctx.adminToken),
        payload: { bookIds: [editedId, siblingId, lockedId], fields },
      });

      expect(response.statusCode).toBe(201);
      expect(response.json()).toMatchObject({ updatedBooks: 2 });
      await expectOnlyMoved([editedId, siblingId]);
    });
  });
});
