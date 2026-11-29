import { randomUUID } from 'crypto';

import { eq } from 'drizzle-orm';
import type { BooksPage, GroupRule, SmartScope } from '@bookorbit/types';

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

type ProgressOperator = 'isUnread' | 'isInProgress' | 'isFinished';
type FileFormat = 'm4b' | 'mp3' | 'epub' | 'pdf' | 'opf';

describe('Reading progress filter (e2e)', { timeout: 60_000 }, () => {
  let ctx: AuthorizationMatrixE2EContext;
  let library: CreatedLibrary;
  let reader: TestUserSession;
  let otherReader: TestUserSession;
  let inode = 0n;

  async function seedBook(title: string, formats: FileFormat[], progress: { audio?: number; file?: number } = {}) {
    const folder = `${title}-${randomUUID()}`;
    const [book] = await ctx.db
      .insert(schema.books)
      .values({
        libraryId: library.libraryId,
        libraryFolderId: library.libraryFolderId,
        folderPath: `${library.folderPath}/${folder}`,
        status: 'present',
      })
      .returning({ id: schema.books.id });
    const bookId = book!.id;
    await ctx.db.insert(schema.bookMetadata).values({ bookId, title });

    const files = [];
    for (const format of formats) {
      const relPath = `${folder}/book.${format}`;
      const [file] = await ctx.db
        .insert(schema.bookFiles)
        .values({
          bookId,
          libraryFolderId: library.libraryFolderId,
          absolutePath: `${library.folderPath}/${relPath}`,
          relPath,
          ino: ++inode,
          format,
          role: format === 'opf' ? 'metadata' : 'content',
        })
        .returning({ id: schema.bookFiles.id });
      files.push({ id: file!.id, format });
    }
    await ctx.db.update(schema.books).set({ primaryFileId: files[0]!.id }).where(eq(schema.books.id, bookId));

    if (progress.audio !== undefined) {
      await ctx.db.insert(schema.audiobookProgress).values({
        bookId,
        userId: reader.userId,
        currentFileId: files.find((file) => file.format === 'm4b' || file.format === 'mp3')!.id,
        percentage: progress.audio,
      });
    }
    if (progress.file !== undefined) {
      await ctx.db.insert(schema.readingProgress).values({ bookFileId: files.at(-1)!.id, userId: reader.userId, percentage: progress.file });
    }
    return bookId;
  }

  function filterFor(operator: ProgressOperator): GroupRule {
    return { type: 'group', join: 'AND', rules: [{ type: 'rule', field: 'readProgress', operator }] };
  }

  async function post<T>(url: string, payload: Record<string, unknown>, user = reader): Promise<T> {
    const response = await ctx.app.inject({ method: 'POST', url: `/api/v1${url}`, headers: authHeader(user.accessToken), payload });
    expect(response.statusCode, response.body).toBe(201);
    return response.json<T>();
  }

  beforeAll(async () => {
    ctx = await createAuthorizationMatrixE2EContext();
    library = await createLibraryWithFolder(ctx, { name: `progress-filter-${randomUUID()}` });
    reader = await createUserAndLogin(ctx);
    otherReader = await createUserAndLogin(ctx);
    await grantLibraryAccess(ctx, reader.userId, library.libraryId);
    await grantLibraryAccess(ctx, otherReader.userId, library.libraryId);
  });

  afterAll(async () => {
    await closeAuthorizationMatrixE2EContext(ctx);
  });

  it('matches saved scope items and counts using the requesting reader’s progress', async () => {
    const noProgress = await seedBook('No progress', ['m4b']);
    const zero = await seedBook('At zero', ['mp3'], { audio: 0 });
    const listening = await seedBook('Listening with a sidecar', ['m4b', 'opf'], { audio: 50 });
    const listened = await seedBook('Listened', ['m4b'], { audio: 100 });
    const reading = await seedBook('Reading secondary format', ['epub', 'pdf'], { file: 25 });
    const read = await seedBook('Read', ['epub'], { file: 100 });
    const mixedReading = await seedBook('Mixed with ebook progress', ['m4b', 'epub'], { audio: 100, file: 25 });
    const mixedUnread = await seedBook('Mixed with only audio progress', ['epub', 'mp3'], { audio: 50 });
    const legacyPlayback = await seedBook('Legacy progress saved on the file', ['m4b'], { file: 70 });

    const expectations: [ProgressOperator, number[]][] = [
      ['isUnread', [noProgress, zero, mixedUnread]],
      ['isInProgress', [listening, reading, mixedReading, legacyPlayback]],
      ['isFinished', [listened, read]],
    ];
    const allBooks = expectations.flatMap(([, ids]) => ids);
    const pagination = { page: 0, size: 20 };
    const libraryBooksUrl = `/libraries/${library.libraryId}/books`;

    for (const [operator, expected] of expectations) {
      const filter = filterFor(operator);
      const expectedIds = [...expected].sort((a, b) => a - b);
      const scope = await post<SmartScope>('/smart-scopes', {
        name: operator,
        icon: 'library',
        filter,
        defaultSort: [{ field: 'title', dir: 'asc' }],
      });
      const page = await post<BooksPage>(`/smart-scopes/${scope.id}/books/query`, { pagination });
      expect(
        page.items.map((book) => book.id).sort((a, b) => a - b),
        operator,
      ).toEqual(expectedIds);
      expect(page.total).toBe(expected.length);

      const response = await ctx.app.inject({ method: 'GET', url: '/api/v1/smart-scopes', headers: authHeader(reader.accessToken) });
      expect(response.statusCode).toBe(200);
      expect(response.json<SmartScope[]>().find((item) => item.id === scope.id)?.bookCount).toBe(expected.length);

      const libraryPage = await post<BooksPage>(libraryBooksUrl, { filter, pagination });
      expect(
        libraryPage.items.map((book) => book.id).sort((a, b) => a - b),
        operator,
      ).toEqual(expectedIds);
      const otherPage = await post<BooksPage>(libraryBooksUrl, { filter, pagination }, otherReader);
      expect(otherPage.total, operator).toBe(operator === 'isUnread' ? allBooks.length : 0);
    }
  });
});
