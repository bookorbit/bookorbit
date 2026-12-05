import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

import {
  NotificationType,
  Permission,
  STORY_GUIDE_BATCH_ENDED,
  STORY_GUIDE_FEATURE,
  STORY_GUIDE_IMPORTS_FULL,
  STORY_GUIDE_IMPORTS_MAX,
  type JobList,
  type StoryGuideExportPreview,
  type StoryGuideImport,
  type StoryGuideImportGroup,
  type StoryGuideImportList,
} from '@bookorbit/types';
import { TextWriter, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, type FileEntry } from '@zip.js/zip.js';
import { and, eq, like, sql } from 'drizzle-orm';

import * as schema from '../src/db/schema';
import { StoryGuideCopiesRepository } from '../src/modules/story-guides/copies/story-guide-copies.repository';
import { GuideBookFinder } from '../src/modules/story-guides/sharing/guide-book-finder.service';
import type { GuideFileJson } from '../src/modules/story-guides/sharing/guide-file';
import { readGuideFile } from '../src/modules/story-guides/sharing/guide-file-reader';
import { StoryGuideImportBatches } from '../src/modules/story-guides/sharing/story-guide-import-batches.service';
import { StoryGuideImportChecks } from '../src/modules/story-guides/sharing/story-guide-import-checks.service';
import { StoryGuideWaiting } from '../src/modules/story-guides/sharing/story-guide-waiting.service';
import { FIXTURES_DIR } from '../src/modules/story-guides/testing/story-guide-fixtures';
import {
  authHeader,
  closeAuthorizationMatrixE2EContext,
  createAuthorizationMatrixE2EContext,
  createLibraryWithFolder,
  createUserAndLogin,
  grantLibraryAccess,
  type AuthorizationMatrixE2EContext,
  type CreatedLibrary,
  type LocatedBookFile,
  type TestUserSession,
} from './e2e/authorization-matrix/authorization-matrix-harness';
import { editedEpub, fixture, StoryGuideHarness, withoutChapter } from './e2e/story-guides/story-guide-harness';

const SCENARIO_TIMEOUT_MS = 120_000;
const TITLE = 'A Study in Scarlet';

const rot13 = (name: string, text: string) =>
  name.endsWith('.xhtml')
    ? text.replace(/>([^<]+)</g, (_part, words: string) => `>${words.replace(/[a-m]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 13))}<`)
    : text;

const unpack = (bytes: Uint8Array) => JSON.parse(gunzipSync(bytes).toString('utf8')) as GuideFileJson;
const pack = (json: object) => gzipSync(JSON.stringify(json));

/** Many story guide files at once, against PostgreSQL and real books. */
describe('Many story guides (e2e)', { timeout: SCENARIO_TIMEOUT_MS }, () => {
  let ctx!: AuthorizationMatrixE2EContext;
  let harness!: StoryGuideHarness;
  let checks!: StoryGuideImportChecks;
  let waiting!: StoryGuideWaiting;
  let shelf!: CreatedLibrary;
  let attic!: CreatedLibrary;
  let superuser!: TestUserSession;
  let builder!: TestUserSession;
  let atticOnly!: TestUserSession;
  let reader!: TestUserSession;
  let epub!: LocatedBookFile;
  let azw3!: LocatedBookFile;
  let other!: LocatedBookFile;
  let epubKey = '';
  let azw3Key = '';
  let file!: Buffer;
  const previousKey = process.env.AI_ENCRYPTION_KEY;

  /** The fixture's file with something of its own in it, so it is another guide for the same book. */
  const variant = (name: string, change: (json: GuideFileJson) => Partial<GuideFileJson> = () => ({})) => {
    const json = unpack(file);
    const summaries = (json.guide.summaries as { through: number; text: string }[]).map((line) => ({ ...line, text: `${name}: ${line.text}` }));
    return pack({ ...json, guide: { ...json.guide, summaries }, ...change(json) });
  };

  const send = async (session: TestUserSession, bytes: Buffer, query = '', name = 'guide.storyguide') => {
    const boundary = `----guide-${randomUUID()}`;
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/story-guides/imports${query}`,
      headers: { ...authHeader(session.accessToken), 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
        ),
        bytes,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    });
    return { code: response.statusCode, body: response.json<StoryGuideImport & { errorCode?: string }>() };
  };

  const sendAll = async (session: TestUserSession, files: Buffer[], batchId = randomUUID()) => {
    const rows: StoryGuideImport[] = [];
    for (const [at, bytes] of files.entries()) {
      const { code, body } = await send(session, bytes, `?batchId=${batchId}&files=${files.length}`, `guide-${at}.storyguide`);
      expect(code).toBe(201);
      rows.push(body);
    }
    return rows;
  };

  const list = async (session: TestUserSession, group?: StoryGuideImportGroup) => {
    const response = await harness.call(session, 'GET', `/story-guides/imports${group ? `?group=${group}` : ''}`);
    expect(response.statusCode).toBe(200);
    return response.json<StoryGuideImportList>();
  };
  const find = async (session: TestUserSession, id: number) =>
    (await harness.call(session, 'GET', `/story-guides/imports/${id}`)).json<StoryGuideImport>();
  const jobs = async (session: TestUserSession, view: string) =>
    (await harness.call(session, 'GET', `/jobs?view=${view}&type=story-guide-import&counts=1`)).json<JobList>();
  const rowOf = async (id: number) => (await ctx.db.select().from(schema.storyGuideImports).where(eq(schema.storyGuideImports.id, id)))[0];
  const told = async (session: TestUserSession) =>
    await ctx.db
      .select()
      .from(schema.notifications)
      .where(and(eq(schema.notifications.userId, session.userId), like(schema.notifications.type, 'story_guide%')));
  /** As if nobody was looking at the files any more when they were all checked. */
  const longAgo = () => ctx.db.update(schema.storyGuideImportBatches).set({ createdAt: new Date(Date.now() - 60_000) });

  const setTitle = (book: LocatedBookFile, title: string) =>
    ctx.db.update(schema.bookMetadata).set({ title }).where(eq(schema.bookMetadata.bookId, book.bookId));

  beforeAll(async () => {
    process.env.AI_ENCRYPTION_KEY = randomBytes(32).toString('hex');
    ctx = await createAuthorizationMatrixE2EContext();
    harness = new StoryGuideHarness(ctx);
    checks = ctx.app.get(StoryGuideImportChecks);
    waiting = ctx.app.get(StoryGuideWaiting);
    await harness.clear();
    file = await readFile(join(FIXTURES_DIR, 'a-study-in-scarlet-v1.storyguide'));
    shelf = await createLibraryWithFolder(ctx, { name: `bulk-a-${randomUUID()}` });
    attic = await createLibraryWithFolder(ctx, { name: `bulk-b-${randomUUID()}` });
    epub = await harness.add(shelf, 'scarlet.epub', fixture('epub'));
    azw3 = await harness.add(shelf, 'scarlet-kindle.azw3', fixture('azw3'));
    other = await harness.add(attic, 'another.epub', (path) => editedEpub(path, rot13));
    superuser = await createUserAndLogin(ctx, { isSuperuser: true });
    const permissions = [Permission.LibraryGenerateStoryGuide];
    builder = await createUserAndLogin(ctx, { permissions });
    atticOnly = await createUserAndLogin(ctx, { permissions });
    reader = await createUserAndLogin(ctx, { permissions: [] });
    for (const { libraryId } of [shelf, attic]) for (const { userId } of [builder, reader]) await grantLibraryAccess(ctx, userId, libraryId);
    await grantLibraryAccess(ctx, atticOnly.userId, attic.libraryId);
    await harness.turnOn(superuser);
    for (const book of [epub, azw3]) await setTitle(book, TITLE);
    await setTitle(other, 'Something Else');
    epubKey = await harness.keyOf(epub);
    azw3Key = await harness.keyOf(azw3);
    await harness.keyOf(other);
  }, SCENARIO_TIMEOUT_MS);

  beforeEach(async () => {
    await checks.idle();
    await harness.clear();
    await ctx.db.delete(schema.notifications);
  }, SCENARIO_TIMEOUT_MS);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await checks?.idle();
    await harness?.copies.idle();
    await closeAuthorizationMatrixE2EContext(ctx);
    if (previousKey === undefined) delete process.env.AI_ENCRYPTION_KEY;
    else process.env.AI_ENCRYPTION_KEY = previousKey;
  });

  describe('files that find their own book', () => {
    it('adds what has a place, keeps what has none yet, and says what is wrong with the rest', async () => {
      const noSuchBook = variant('elsewhere', (json) => ({ book: { ...json.book, title: 'Nowhere to Be Found', isbns: [], authors: ['Nobody'] } }));
      const [found, , damaged] = await sendAll(builder, [file, noSuchBook, Buffer.from('not a guide')]);
      await checks.idle();
      // By its text it is for this very book, whatever it is called. The book has a guide by then, so it is asked about.
      const shown = await list(builder, 'choose');
      expect(shown.counts).toEqual({ checking: 0, choose: 1, waiting: 0, refused: 1, done: 1 });
      expect(shown).toMatchObject({ attached: 1, runs: [] });
      expect(shown.items).toHaveLength(1);
      expect(shown.items[0]).toMatchObject({
        status: 'choose',
        source: { title: 'Nowhere to Be Found' },
        book: { title: TITLE, image: expect.stringContaining(`/thumbnail`) as string },
        compare: { people: [] },
      });
      expect(await find(builder, found.id)).toMatchObject({ status: 'attached' });
      expect(await find(builder, damaged.id)).toMatchObject({ status: 'refused', reason: 'not-a-guide', book: null });
      // Wherever it was added, the other format of the book follows.
      await harness.settle();
      expect(await harness.content(reader, epub)).not.toBeNull();
      expect(await harness.content(reader, azw3)).not.toBeNull();
    });

    it('counts a batch once, whatever is sent twice, and tells whoever has left when it is done', async () => {
      const batchId = randomUUID();
      const [first, again] = await sendAll(builder, [file, file, Buffer.from('nothing')], batchId);
      expect(again.id).toBe(first.id);
      await longAgo();
      await checks.idle();
      const [batch] = await ctx.db.select().from(schema.storyGuideImportBatches);
      expect(batch).toMatchObject({ id: batchId, files: 3, received: 3, finishedAt: expect.any(Date) as Date });
      expect(await told(builder)).toMatchObject([
        {
          type: NotificationType.StoryGuidesImported,
          actionUrl: '/jobs/imported-guides',
          meta: { total: 2, attached: 1, choose: 0, waiting: 0, refused: 1, arrived: false },
          message: "1 added, 1 can't be used.",
        },
      ]);
      expect((await send(builder, variant('late'), `?batchId=${batchId}&files=3`)).body.errorCode).toBe(STORY_GUIDE_BATCH_ENDED);
      expect((await send(atticOnly, variant('late'), `?batchId=${batchId}&files=3`)).code).toBe(409);
    });

    it('says nothing to somebody who is still there when it ends', async () => {
      await sendAll(builder, [file]);
      await checks.idle();
      expect((await list(builder)).counts.done).toBe(1);
      expect(await told(builder)).toEqual([]);
    });

    it('is in Jobs while it runs, and can be stopped there by those who may', async () => {
      const held = vi.spyOn(checks, 'wake').mockImplementation(() => undefined);
      const batchId = randomUUID();
      const [first] = await sendAll(builder, [file, variant('second')], batchId);
      expect((await list(builder)).runs).toEqual([{ id: batchId, done: 0, total: 2 }]);
      const running = await jobs(builder, 'queue');
      expect(running.items).toMatchObject([
        { id: `story-guide-import:${batchId}`, status: 'running', done: 0, total: 2, actions: ['cancel'], subject: { url: '/jobs/imported-guides' } },
      ]);
      expect(running.counts).toMatchObject({ queue: 1, running: 1, needsYou: 0 });
      const stop = async (session: TestUserSession) =>
        (await harness.call(session, 'POST', '/jobs/actions', { action: 'cancel', ids: [`story-guide-import:${batchId}`] })).json<{
          results: { outcome: string }[];
        }>().results[0].outcome;
      expect(await stop(atticOnly)).toBe('not-found');
      expect(await stop(superuser)).toBe('done');
      expect(await stop(builder)).toBe('not-found');
      expect((await harness.call(builder, 'GET', `/story-guides/imports/${first.id}`)).statusCode).toBe(404);
      expect((await jobs(builder, 'queue')).items).toEqual([]);
      expect((await send(builder, variant('third'), `?batchId=${batchId}&files=3`)).body.errorCode).toBe(STORY_GUIDE_BATCH_ENDED);
      held.mockRestore();
      checks.wake();
      await checks.idle();
      expect(await harness.artifact(epubKey)).toBeNull();
    });

    it('finds a book that could not be read before, when its drive was away', async () => {
      const texts = await ctx.db.select().from(schema.bookFileTexts);
      await ctx.db.update(schema.bookFileTexts).set({ outcome: 'unreadable', textKey: null, sketch: null, sketchVersion: null });
      const [row] = await sendAll(builder, [file]);
      await checks.idle();
      const attached = await find(builder, row.id);
      for (const text of texts) await ctx.db.update(schema.bookFileTexts).set(text).where(eq(schema.bookFileTexts.fileId, text.fileId));
      expect(attached).toMatchObject({ status: 'attached' });
    });

    it('does not wait for files that never come', async () => {
      await send(builder, file, `?batchId=${randomUUID()}&files=40`);
      await checks.idle();
      expect((await list(builder)).runs).toMatchObject([{ done: 1, total: 40 }]);
      await ctx.db.update(schema.storyGuideImportBatches).set({ lastFileAt: new Date(Date.now() - 6 * 60_000) });
      await ctx.app.get(StoryGuideImportBatches).finish();
      expect((await list(builder)).runs).toEqual([]);
    });

    it('goes on after a restart in the middle', async () => {
      const held = vi.spyOn(checks, 'wake').mockImplementation(() => undefined);
      const rows = await sendAll(builder, [file, variant('second')]);
      // Taken by a server that went down a moment ago.
      const left = { attempts: 1, nextAttemptAt: new Date(Date.now() + 14 * 60_000) };
      await ctx.db.update(schema.storyGuideImports).set(left).where(eq(schema.storyGuideImports.id, rows[0].id));
      held.mockRestore();
      checks.wake();
      await checks.idle();
      expect((await list(builder)).counts).toMatchObject({ checking: 1, done: 1 });
      Object.assign(checks, { resumed: false });
      checks.wake();
      await checks.idle();
      expect((await list(builder)).counts).toMatchObject({ checking: 0, done: 1, choose: 1 });
    });

    it('looks at a file sent from a book page before all those of a batch', async () => {
      const held = vi.spyOn(checks, 'wake').mockImplementation(() => undefined);
      await sendAll(builder, [file, variant('second')]);
      const { body } = await send(builder, variant('mine'), `?bookId=${epub.bookId}`);
      const order: number[] = [];
      const run = vi.spyOn(checks as unknown as { run: (row: { id: number }) => Promise<void> }, 'run').mockImplementation((row) => {
        order.push(row.id);
        return Promise.reject(new Error('only the order counts'));
      });
      held.mockRestore();
      checks.wake();
      await checks.idle();
      run.mockRestore();
      expect(order[0]).toBe(body.id);
    });

    it('keeps no more files than one account may have', async () => {
      const hold = {
        userId: builder.userId,
        fileName: 'x',
        size: 1,
        status: 'waiting',
        file: Buffer.from('x'),
        nextAttemptAt: new Date(Date.now() + 1e8),
      };
      await ctx.db
        .insert(schema.storyGuideImports)
        .values(Array.from({ length: STORY_GUIDE_IMPORTS_MAX }, (_, at) => ({ ...hold, fileSha256: `${at}`, anyBook: true })));
      const full = await send(builder, file);
      expect(full.code).toBe(409);
      expect(full.body.errorCode).toBe(STORY_GUIDE_IMPORTS_FULL);
      expect((await send(atticOnly, file)).code).toBe(201);
    });
  });

  describe('choosing for many', () => {
    const three = async () => {
      await sendAll(builder, [file, variant('second'), variant('third')]);
      await checks.idle();
      return await list(builder, 'choose');
    };
    const decide = async (session: TestUserSession, use: boolean, asOf: string) => {
      const response = await harness.call(session, 'POST', '/story-guides/imports/decide', { use, asOf });
      expect(response.statusCode).toBe(200);
      await checks.idle();
      return response.json<{ changed: number }>().changed;
    };

    it('asks about the second file for a book that the first one filled, and shows it in Jobs', async () => {
      const { items, counts } = await three();
      expect(counts).toMatchObject({ done: 1, choose: 2 });
      expect(items.map((item) => item.fileName)).toEqual(['guide-1.storyguide', 'guide-2.storyguide']);
      const needed = await jobs(builder, 'needs-you');
      expect(needed.items).toMatchObject([{ status: 'needs-you', extra: { review: 2 }, subject: { url: '/jobs/imported-guides' }, actions: [] }]);
      expect(needed.counts).toMatchObject({ needsYou: 1 });
      expect((await jobs(atticOnly, 'needs-you')).items).toEqual([]);
    });

    it('takes the copy of a book that has a guide for the one a second file is compared with', async () => {
      const copies = ctx.app.get(StoryGuideCopiesRepository);
      const { sketch } = await readGuideFile(file);
      const [first, second] = await copies.textsLike('', sketch);
      expect([first, second].sort()).toEqual([epubKey, azw3Key].sort());
      const gz = gzipSync('{}');
      await ctx.db.insert(schema.aiArtifacts).values({
        feature: STORY_GUIDE_FEATURE,
        subjectKey: second,
        format: 1,
        pipeline: 'test',
        generation: 1,
        payload: gz,
        sha256: '0'.repeat(64),
        size: gz.length,
        coverage: 1,
      });
      expect(await copies.textsLike('', sketch)).toEqual([second, first]);
    });

    it('keeps every current guide, and leaves alone what came after the list was read', async () => {
      const { asOf } = await three();
      const before = await harness.artifact(epubKey);
      await new Promise((resolve) => setTimeout(resolve, 20));
      await sendAll(builder, [variant('fourth')]);
      await checks.idle();
      expect(await decide(atticOnly, false, asOf)).toBe(0);
      expect(await decide(builder, false, asOf)).toBe(2);
      expect((await list(builder)).counts).toMatchObject({ choose: 1, done: 3 });
      expect((await harness.artifact(epubKey))?.sha256).toBe(before?.sha256);
    });

    it('uses every imported guide, and asks again about a book that got one of them meanwhile', async () => {
      const { asOf } = await three();
      expect(await decide(builder, true, asOf)).toBe(2);
      // Two guides for one book: the first takes its place, the second was not chosen over that one.
      const after = await list(builder, 'choose');
      expect(after.counts).toMatchObject({ choose: 1, done: 2 });
      expect(after.items[0]).toMatchObject({ moved: true });
    });

    it('says which guide can be put back, and which import its book no longer uses', async () => {
      const { asOf } = await three();
      expect(await decide(builder, true, asOf)).toBe(2);
      const before = (await list(builder, 'done')).items;
      const [used] = before.filter((item) => item.previous);
      expect(before.map((item) => [item.status, item.superseded ?? false])).toEqual([
        ['attached', false],
        ['attached', true],
      ]);
      expect(used).toMatchObject({ status: 'attached', previous: { imported: true, tag: expect.stringMatching(/^[0-9a-f]{64}$/) as string } });
      expect(new Date(used.previous!.until).getTime()).toBeGreaterThan(Date.now() + 29 * 24 * 3_600_000);
      expect((await harness.act(builder, 'POST', epub, '/previous/restore', { tag: used.previous!.tag })).code).toBe(200);
      const after = (await list(builder, 'done')).items;
      expect(after.every((item) => item.previous === undefined)).toBe(false);
      expect(after.find((item) => item.id === used.id)).toMatchObject({ superseded: true });
    });

    it('forgets a whole group', async () => {
      await three();
      const remove = async (group: string) =>
        (await harness.call(builder, 'DELETE', `/story-guides/imports?group=${group}`)).json<{ changed: number }>().changed;
      expect(await remove('done')).toBe(1);
      expect(await remove('choose')).toBe(2);
      expect((await list(builder)).counts).toEqual({ checking: 0, choose: 0, waiting: 0, refused: 0, done: 0 });
      expect(await harness.artifact(epubKey)).not.toBeNull();
      expect((await harness.call(builder, 'DELETE', '/story-guides/imports')).statusCode).toBe(400);
    });
  });

  describe('a guide whose book is not here', () => {
    const wait = async (session: TestUserSession, bytes = file) => {
      const [row] = await sendAll(session, [bytes]);
      await checks.idle();
      expect(await find(session, row.id)).toMatchObject({ status: 'waiting', book: null });
      await ctx.db.delete(schema.notifications);
      return row.id;
    };

    it('waits, costs no reading while it does, and is added when its book comes within reach', async () => {
      const id = await wait(atticOnly);
      const { details, nextAttemptAt, sketch } = await rowOf(id);
      expect(details.tried ?? []).toEqual([]);
      expect(nextAttemptAt!.getTime()).toBeGreaterThan(Date.now() + 23 * 3_600_000);
      expect(sketch).toHaveLength(64);
      expect(await waiting.look()).toBe(0);
      await grantLibraryAccess(ctx, atticOnly.userId, shelf.libraryId);
      expect(await waiting.look()).toBe(1);
      await checks.idle();
      await ctx.db
        .delete(schema.userLibraryAccess)
        .where(and(eq(schema.userLibraryAccess.userId, atticOnly.userId), eq(schema.userLibraryAccess.libraryId, shelf.libraryId)));
      expect(await rowOf(id)).toMatchObject({ status: 'attached', file: null });
      const [notice] = await told(atticOnly);
      expect(notice).toMatchObject({ type: NotificationType.StoryGuideReady, title: `Story guide ready: ${TITLE}`, meta: { kind: 'import' } });
      expect(notice.actionUrl).toMatch(/^\/book\/\d+$/);
    });

    it('is found by the text of a book that is called something else, once that is read', async () => {
      const id = await wait(atticOnly);
      const copy = await harness.add(attic, `misnamed-${randomUUID()}.epub`, fixture('epub'));
      await setTitle(copy, 'scan_0042');
      expect(await waiting.look()).toBe(0);
      await harness.keyOf(copy);
      await checks.idle();
      expect(await find(atticOnly, id)).toMatchObject({ status: 'attached', book: { bookId: copy.bookId, title: 'scan_0042' } });
      await ctx.db.delete(schema.books).where(eq(schema.books.id, copy.bookId));
    });

    it('remembers a book that is only called the same, and is not for it when picked by hand either', async () => {
      await setTitle(other, TITLE);
      const id = await wait(atticOnly);
      expect((await rowOf(id)).details.tried).toEqual([expect.stringMatching(new RegExp(`^${other.bookId}:${other.bookFileId}:`))]);
      const reads = vi.spyOn(checks as unknown as { readFile: () => Promise<unknown> }, 'readFile');
      expect(await waiting.look()).toBe(0);
      await ctx.db.update(schema.storyGuideImports).set({ nextAttemptAt: new Date(0) });
      checks.wake();
      await checks.idle();
      expect(reads).not.toHaveBeenCalled();
      expect(await find(atticOnly, id)).toMatchObject({ status: 'waiting' });

      const picked = await harness.call(atticOnly, 'POST', `/story-guides/imports/${id}/book`, { bookId: other.bookId });
      expect(picked.json<StoryGuideImport>()).toMatchObject({ status: 'checking' });
      await checks.idle();
      expect(await find(atticOnly, id)).toMatchObject({ status: 'waiting', reason: 'no-match', book: { bookId: other.bookId, title: TITLE } });
      expect((await harness.call(atticOnly, 'POST', `/story-guides/imports/${id}/book`, { bookId: epub.bookId })).statusCode).toBe(404);
      await setTitle(other, 'Something Else');
    });

    it('asks when it fits only most of the book that came', async () => {
      const id = await wait(atticOnly);
      const copy = await harness.add(attic, `short-${randomUUID()}.epub`, (path) => editedEpub(path, withoutChapter(5)));
      await setTitle(copy, TITLE);
      expect(await waiting.look()).toBe(1);
      await checks.idle();
      expect(await find(atticOnly, id)).toMatchObject({ status: 'choose', book: { bookId: copy.bookId }, fit: { gap: true } });
      expect(await told(atticOnly)).toMatchObject([{ type: NotificationType.StoryGuidesImportedNeedsReview, meta: { choose: 1, arrived: true } }]);
      await ctx.db.delete(schema.books).where(eq(schema.books.id, copy.bookId));
    });

    it('stays while its account may not build, and goes with the account', async () => {
      const id = await wait(atticOnly);
      const may = vi.spyOn(ctx.app.get(GuideBookFinder), 'find');
      const [permission] = await ctx.db.select().from(schema.userPermissions).where(eq(schema.userPermissions.userId, atticOnly.userId));
      await ctx.db.delete(schema.userPermissions).where(eq(schema.userPermissions.userId, atticOnly.userId));
      await ctx.db.update(schema.storyGuideImports).set({ nextAttemptAt: new Date(0) });
      checks.wake();
      await checks.idle();
      expect(may).not.toHaveBeenCalled();
      expect(await rowOf(id)).toMatchObject({ status: 'waiting', attempts: 0 });
      await ctx.db.insert(schema.userPermissions).values(permission);

      const leaver = await createUserAndLogin(ctx, { permissions: [Permission.LibraryGenerateStoryGuide] });
      const theirs = await wait(leaver);
      expect((await harness.call(atticOnly, 'GET', `/story-guides/imports/${theirs}`)).statusCode).toBe(404);
      await ctx.db.delete(schema.users).where(eq(schema.users.id, leaver.userId));
      expect(await rowOf(theirs)).toBeUndefined();
    });

    it('can be kept for later from a book page that it was not for', async () => {
      const { body } = await send(atticOnly, file, `?bookId=${other.bookId}`);
      await checks.idle();
      expect(await find(atticOnly, body.id)).toMatchObject({ status: 'refused', reason: 'no-match' });
      const kept = await harness.call(atticOnly, 'POST', `/story-guides/imports/${body.id}/wait`);
      expect(kept.json<StoryGuideImport>()).toMatchObject({ status: 'waiting', book: null });
      await checks.idle();
      expect(await rowOf(body.id)).toMatchObject({ status: 'waiting', anyBook: true, bookId: null });
      // The same file sent from the page of all imports is this one.
      expect((await send(atticOnly, file)).body.id).toBe(body.id);
    });

    it('waits for a build of its book to end', async () => {
      const building = vi.spyOn(checks['jobs'], 'isUnfinished').mockResolvedValue(true);
      const attach = vi.spyOn(checks['swaps'], 'attach').mockResolvedValue('building');
      const [row] = await sendAll(builder, [file]);
      await checks.idle();
      expect(await find(builder, row.id)).toMatchObject({ status: 'waiting', reason: 'building', book: { title: TITLE } });
      expect((await rowOf(row.id)).nextAttemptAt!.getTime()).toBeLessThan(Date.now() + 16 * 60_000);
      building.mockRestore();
      attach.mockRestore();
      await ctx.db.update(schema.storyGuideImports).set({ nextAttemptAt: new Date(0) });
      checks.wake();
      await checks.idle();
      expect(await find(builder, row.id)).toMatchObject({ status: 'attached' });
    });
  });

  describe('exporting many', () => {
    const preview = async (session: TestUserSession, payload: object) => {
      const response = await harness.call(session, 'POST', '/story-guides/export/preview', payload);
      return { code: response.statusCode, body: response.json<StoryGuideExportPreview>() };
    };
    const download = async (session: TestUserSession, payload: object) => {
      const response = await harness.call(session, 'POST', '/story-guides/export', payload);
      expect(response.statusCode).toBe(200);
      expect(response.headers).toMatchObject({ 'content-type': 'application/zip', 'cache-control': 'private, no-store' });
      expect(response.headers['content-disposition']).toMatch(/^attachment; filename="BookOrbit story guides \d{4}-\d{2}-\d{2}\.zip"/);
      const entries = await new ZipReader(new Uint8ArrayReader(new Uint8Array(response.rawPayload)), { useWebWorkers: false }).getEntries();
      return new Map(entries.map((entry) => [entry.filename, entry as FileEntry]));
    };
    const guideIn = async (entry: FileEntry) => unpack(await entry.getData(new Uint8ArrayWriter()));

    beforeEach(async () => {
      await sendAll(superuser, [file]);
      await checks.idle();
      await harness.settle();
    });

    it('puts each guide of the chosen books in once, as files that can be imported again', async () => {
      const bookIds = [epub.bookId, azw3.bookId, other.bookId];
      const { body } = await preview(builder, { bookIds });
      expect(body).toMatchObject({ books: 3, guides: 1, unreadable: 0 });
      expect(body.bytes).toBeGreaterThan(1_000);
      const zip = await download(builder, { bookIds });
      expect([...zip.keys()]).toEqual([expect.stringMatching(/^A Study in Scarlet.*\.storyguide$/)]);
      const [entry] = zip.values();
      expect((await guideIn(entry)).guide.summaries).toEqual(unpack(file).guide.summaries);
      await harness.clear();
      await sendAll(builder, [Buffer.from(await entry.getData(new Uint8ArrayWriter()))]);
      await checks.idle();
      expect((await list(builder)).attached).toBe(1);
    });

    it('takes every book a view shows, and only those within reach', async () => {
      expect((await preview(builder, { query: { libraryId: shelf.libraryId } })).body).toMatchObject({ books: 2, guides: 1 });
      expect((await preview(builder, { query: { libraryId: attic.libraryId } })).body).toMatchObject({ guides: 0, bytes: 0 });
      expect((await preview(atticOnly, { bookIds: [epub.bookId] })).code).toBe(403);
      expect((await preview(reader, { bookIds: [epub.bookId] })).code).toBe(403);
      expect((await preview(builder, {})).code).toBe(400);
      expect((await preview(builder, { bookIds: [] })).code).toBe(400);
    });

    it('exports every guide there is for those who manage the server, also of a book that is gone', async () => {
      const ghost = 'f'.repeat(64);
      await ctx.db.execute(
        sql`insert into ai_artifacts (feature, subject_key, format, pipeline, generation, payload, sha256, size, coverage, built_at)
          select feature, ${ghost}, format, pipeline, generation, payload, sha256, size, coverage, built_at from ai_artifacts where copy_of is null limit 1`,
      );
      expect((await preview(builder, { all: true })).code).toBe(403);
      expect((await preview(superuser, { all: true, bookIds: [epub.bookId] })).code).toBe(400);
      expect((await preview(superuser, { all: true })).body).toMatchObject({ books: null, guides: 1, unreadable: 1 });
      const zip = await download(superuser, { all: true });
      expect([...zip.keys()]).toEqual([expect.stringMatching(/\.storyguide$/), 'skipped.txt']);
      expect(await zip.get('skipped.txt')!.getData(new TextWriter())).toContain('- Untitled book');

      // With its print it needs no book.
      await ctx.db.execute(
        sql`insert into story_guide_prints (text_key, version, artifact_sha256, language, words, letters, sketch, landmarks, spots, sections, hints)
          select ${ghost}, version, artifact_sha256, language, words, letters, sketch, landmarks, spots, sections, hints from story_guide_prints limit 1`,
      );
      const both = await download(superuser, { all: true, fixes: 'skip' });
      expect([...both.keys()].sort()).toEqual([
        expect.stringMatching(/^A Study in Scarlet[^(]* \(2\)\.storyguide$/),
        expect.stringMatching(/^A Study in Scarlet[^(]*\.storyguide$/),
      ]);
    });

    it('leaves out the fixes when asked', async () => {
      const entity = unpack(file).guide.entities[0] as { key: string; name: string };
      const put = await harness.call(builder, 'PUT', `/mobile/books/files/${epub.bookFileId}/story-guide/fixes/${randomUUID()}`, {
        kind: 'rename',
        target: { key: entity.key, names: [entity.name] },
        data: { name: 'Somebody' },
        from: null,
        updatedAt: new Date().toISOString(),
      });
      expect(put.statusCode).toBe(200);
      const fixesOf = async (payload: object) =>
        (await guideIn([...(await download(builder, { bookIds: [epub.bookId], ...payload })).values()][0])).fixes;
      expect(await fixesOf({})).toHaveLength(unpack(file).fixes.length + 1);
      expect(await fixesOf({ fixes: 'skip' })).toEqual([]);
    });
  });
});
