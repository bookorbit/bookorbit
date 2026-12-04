import { randomBytes, randomUUID } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';

import {
  Permission,
  STORY_GUIDE_EXPORT_UNREADABLE,
  STORY_GUIDE_IMPORT_MAX_BYTES,
  type AppInfoResponse,
  type StoryGuideExport,
  type StoryGuideFix,
  type StoryGuideFixesPage,
  type StoryGuideImport,
  type StoryGuideList,
  type StoryGuidePayloadV1,
  type StoryGuideStatus,
} from '@bookorbit/types';
import { and, eq, inArray } from 'drizzle-orm';
import type { MockInstance } from 'vitest';

import * as schema from '../src/db/schema';
import { StoryGuideFixesRepository } from '../src/modules/story-guides/fixes/story-guide-fixes.repository';
import { publicDomainGuide } from '../src/modules/story-guides/print/public-domain-guide.testing';
import type { GuideFileJson } from '../src/modules/story-guides/sharing/guide-file';
import { StoryGuideImportChecks } from '../src/modules/story-guides/sharing/story-guide-import-checks.service';
import { StoryGuideSharingRepository } from '../src/modules/story-guides/sharing/story-guide-sharing.repository';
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
const DAY = 24 * 60 * 60_000;

/** The fixture with every letter of its text moved on, so it shares no passage with it. */
const otherText = (name: string, text: string) =>
  name.endsWith('.xhtml')
    ? text.replace(
        /(<body[^>]*>)([\s\S]*)(<\/body>)/,
        (_all, open: string, body: string, close: string) =>
          open +
          body.replace(/>([^<]+)</g, (_part, words: string) => `>${words.replace(/[a-m]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 13))}<`) +
          close,
      )
    : text;

const unpack = (bytes: Buffer) => JSON.parse(gunzipSync(bytes).toString('utf8')) as GuideFileJson;
const pack = (json: object) => gzipSync(JSON.stringify(json));

/** Story guides out to files and back in, against PostgreSQL and real books. */
describe('Story guide files (e2e)', { timeout: SCENARIO_TIMEOUT_MS }, () => {
  let ctx!: AuthorizationMatrixE2EContext;
  let harness!: StoryGuideHarness;
  let checks!: StoryGuideImportChecks;
  let sharing!: StoryGuideSharingRepository;
  let first!: CreatedLibrary;
  let second!: CreatedLibrary;
  let third!: CreatedLibrary;
  let superuser!: TestUserSession;
  let builder!: TestUserSession;
  let secondOnly!: TestUserSession;
  let thirdOnly!: TestUserSession;
  let reader!: TestUserSession;
  let epub!: LocatedBookFile;
  let azw3!: LocatedBookFile;
  let other!: LocatedBookFile;
  let guide!: StoryGuidePayloadV1;
  let doyle = '';
  let epubKey = '';
  let azw3Key = '';
  /** The fixture's guide as a file, and one with other words in it. */
  let file!: Buffer;
  let better!: Buffer;
  const previousKey = process.env.AI_ENCRYPTION_KEY;

  const upload = async (
    session: TestUserSession,
    target: LocatedBookFile,
    bytes: Buffer,
    options: { name?: string; fileId?: number | null } = {},
  ) => {
    const boundary = `----guide-${randomUUID()}`;
    const fileId = options.fileId === undefined ? target.bookFileId : options.fileId;
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/story-guides/imports?bookId=${target.bookId}${fileId === null ? '' : `&fileId=${fileId}`}`,
      headers: { ...authHeader(session.accessToken), 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${options.name ?? 'scarlet.storyguide'}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
        ),
        bytes,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    });
    return { code: response.statusCode, body: response.json<StoryGuideImport & { message?: string }>() };
  };

  const find = async (session: TestUserSession, id: number) =>
    (await harness.call(session, 'GET', `/story-guides/imports/${id}`)).json<StoryGuideImport>();

  /** Uploads a file and waits until it was compared with the book. */
  const importGuide = async (session: TestUserSession, target: LocatedBookFile, bytes: Buffer, options?: Parameters<typeof upload>[3]) => {
    const { code, body } = await upload(session, target, bytes, options);
    expect(code).toBe(201);
    await checks.idle();
    return await find(session, body.id);
  };

  const decide = async (session: TestUserSession, id: number, payload: object) => {
    const response = await harness.call(session, 'POST', `/story-guides/imports/${id}/decide`, payload);
    await checks.idle();
    return { code: response.statusCode, body: response.json<StoryGuideImport>() };
  };

  const restore = (session: TestUserSession, target: LocatedBookFile, tag: string) =>
    harness.act(session, 'POST', target, '/previous/restore', { fileId: target.bookFileId, tag });

  const exportFile = async (session: TestUserSession, target: LocatedBookFile, query = '') => {
    const response = await harness.call(session, 'GET', `/books/${target.bookId}/story-guide/file?fileId=${target.bookFileId}${query}`);
    expect(response.statusCode).toBe(200);
    return response.rawPayload;
  };

  const put = async (session: TestUserSession, target: LocatedBookFile, { id, ...fix }: Partial<StoryGuideFix> & { id: string }) => {
    const response = await harness.call(session, 'PUT', `/mobile/books/files/${target.bookFileId}/story-guide/fixes/${id}`, {
      kind: 'hide',
      data: {},
      from: null,
      updatedAt: new Date().toISOString(),
      ...fix,
    });
    expect(response.statusCode).toBe(200);
  };

  const liveFixes = async (target: LocatedBookFile) =>
    (await harness.call(superuser, 'GET', `/mobile/books/files/${target.bookFileId}/story-guide/fixes`))
      .json<StoryGuideFixesPage>()
      .fixes.filter((fix) => !fix.deleted)
      .map((fix) => fix.id);

  const row = async (id: number) => (await ctx.db.select().from(schema.storyGuideImports).where(eq(schema.storyGuideImports.id, id)))[0];
  const summaryOf = async (target: LocatedBookFile) => (await harness.content(reader, target))?.summaries?.[0].text;

  /** One built guide on the EPUB, carried to the Kindle file. */
  const reset = async () => {
    await checks.idle();
    await harness.clear();
    await harness.build(epubKey, guide);
  };
  /** No guide anywhere. */
  const empty = async () => {
    await checks.idle();
    await harness.clear();
  };

  beforeAll(async () => {
    process.env.AI_ENCRYPTION_KEY = randomBytes(32).toString('hex');
    ctx = await createAuthorizationMatrixE2EContext();
    harness = new StoryGuideHarness(ctx);
    checks = ctx.app.get(StoryGuideImportChecks);
    sharing = ctx.app.get(StoryGuideSharingRepository);
    await harness.clear();
    const replayed = await publicDomainGuide();
    // Its cast is made up of whatever the book names first; a comparison is about people.
    guide = { ...replayed, entities: replayed.entities.map((entity) => (entity.lines.length > 0 ? { ...entity, kind: 'character' } : entity)) };

    first = await createLibraryWithFolder(ctx, { name: `files-a-${randomUUID()}` });
    second = await createLibraryWithFolder(ctx, { name: `files-b-${randomUUID()}` });
    epub = await harness.add(first, 'scarlet.epub', fixture('epub'));
    azw3 = await harness.add(second, 'scarlet-kindle.azw3', fixture('azw3'));
    third = await createLibraryWithFolder(ctx, { name: `files-c-${randomUUID()}` });
    other = await harness.add(third, 'another.epub', (path) => editedEpub(path, otherText));

    superuser = await createUserAndLogin(ctx, { isSuperuser: true });
    builder = await createUserAndLogin(ctx, { permissions: [Permission.LibraryGenerateStoryGuide] });
    secondOnly = await createUserAndLogin(ctx, { permissions: [Permission.LibraryGenerateStoryGuide] });
    thirdOnly = await createUserAndLogin(ctx, { permissions: [Permission.LibraryGenerateStoryGuide] });
    reader = await createUserAndLogin(ctx, { permissions: [] });
    for (const user of [builder, reader]) {
      await grantLibraryAccess(ctx, user.userId, third.libraryId);
      await grantLibraryAccess(ctx, user.userId, first.libraryId);
      await grantLibraryAccess(ctx, user.userId, second.libraryId);
    }
    await grantLibraryAccess(ctx, secondOnly.userId, second.libraryId);
    await grantLibraryAccess(ctx, thirdOnly.userId, third.libraryId);
    await harness.turnOn(superuser);
    await ctx.db.update(schema.bookMetadata).set({ title: 'A Study in Scarlet' }).where(eq(schema.bookMetadata.bookId, epub.bookId));
    const [author] = await ctx.db
      .insert(schema.authors)
      .values({ name: `Arthur Conan Doyle ${randomUUID()}` })
      .returning();
    await ctx.db.insert(schema.bookAuthors).values({ bookId: epub.bookId, authorId: author.id });
    doyle = author.name;

    epubKey = await harness.keyOf(epub);
    azw3Key = await harness.keyOf(azw3);
    await harness.keyOf(other);
    await harness.build(epubKey, guide);
    file = await exportFile(builder, epub);
    const json = unpack(file);
    const lines = json.guide.summaries as { through: number; text: string }[];
    better = pack({
      ...json,
      guide: {
        ...json.guide,
        builtOn: '2026-11-28',
        models: { careful: 'their-model' },
        summaries: lines.map((line) => ({ ...line, text: `Theirs: ${line.text}` })),
      },
    });
  }, SCENARIO_TIMEOUT_MS);

  afterAll(async () => {
    await checks?.idle();
    await harness?.copies.idle();
    await closeAuthorizationMatrixE2EContext(ctx);
    if (previousKey === undefined) delete process.env.AI_ENCRYPTION_KEY;
    else process.env.AI_ENCRYPTION_KEY = previousKey;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('export', () => {
    beforeAll(reset, SCENARIO_TIMEOUT_MS);

    it('says what the file holds and sends it, the same for every copy', async () => {
      const described = (await harness.call(builder, 'GET', `/books/${epub.bookId}/story-guide/export`)).json<StoryGuideExport>();
      const name = `A Study in Scarlet - ${doyle}.storyguide`;
      expect(described.fileName).toBe(name);
      expect(described.guide).toMatchObject({ models: ['careful-model', 'fast-model'], fixes: 0, summaries: guide.summaries!.length });
      const response = await harness.call(builder, 'GET', `/books/${epub.bookId}/story-guide/file`);
      expect(response.headers).toMatchObject({
        'content-type': 'application/octet-stream',
        'content-disposition': expect.stringContaining(`attachment; filename="${name}"`) as string,
        'cache-control': 'private, no-store',
      });
      expect(response.headers).not.toHaveProperty('content-encoding');
      expect(response.rawPayload).toHaveLength(described.bytes);
      const own = unpack(response.rawPayload);
      const fromCopy = unpack(await exportFile(builder, azw3));
      expect(fromCopy.guide).toEqual(own.guide);
      expect(fromCopy.text).toEqual(own.text);
      expect((await harness.call(reader, 'GET', '/app-info')).json<AppInfoResponse>().features).toContain('story-guide-files');
    });

    it('takes the fixes for everyone along unless they are left out, with no account and no time', async () => {
      const entity = guide.entities[3];
      const id = randomUUID();
      await put(builder, epub, { id, kind: 'rename', target: { key: entity.key, names: [entity.name] }, data: { name: 'Somebody' } });
      const json = unpack(await exportFile(builder, epub));
      expect(json.fixes).toEqual([{ id, kind: 'rename', target: { key: entity.key, names: [entity.name] }, data: { name: 'Somebody' }, from: null }]);
      const text = JSON.stringify(json);
      expect(text).not.toContain(builder.username);
      expect(text).not.toContain(first.folderPath);
      expect(text).not.toMatch(/\d{2}:\d{2}:\d{2}/);
      expect(unpack(await exportFile(builder, epub, '&fixes=skip')).fixes).toEqual([]);
      await ctx.db.delete(schema.storyGuideFixes);
    });

    it('makes the print when there is none yet and keeps it, and says so when no file can be read for it', async () => {
      await ctx.db.delete(schema.storyGuidePrints);
      expect(unpack(await exportFile(builder, epub)).text).toEqual(unpack(file).text);
      const [own] = await ctx.db.select().from(schema.aiArtifacts).where(eq(schema.aiArtifacts.subjectKey, epubKey));
      const prints = await ctx.db.select().from(schema.storyGuidePrints);
      expect(prints).toEqual([expect.objectContaining({ textKey: epubKey, artifactSha256: own.sha256 })]);
      await harness.settle();

      const { absolutePath } = (await harness.texts.file(epub.bookFileId))!;
      await ctx.db
        .update(schema.bookFiles)
        .set({ absolutePath: `${absolutePath}.away` })
        .where(eq(schema.bookFiles.id, epub.bookFileId));
      // With the print that was kept it needs no file.
      const kept = await harness.call(builder, 'GET', `/books/${epub.bookId}/story-guide/export`);
      await ctx.db.delete(schema.storyGuidePrints);
      const refused = await harness.call(builder, 'GET', `/books/${epub.bookId}/story-guide/export`);
      await ctx.db.update(schema.bookFiles).set({ absolutePath }).where(eq(schema.bookFiles.id, epub.bookFileId));
      expect(kept.statusCode).toBe(200);
      expect(refused.statusCode).toBe(409);
      expect(refused.json()).toMatchObject({ errorCode: STORY_GUIDE_EXPORT_UNREADABLE });
    });

    it('is for those who may build, and needs a guide and a book within reach', async () => {
      const ask = async (session: TestUserSession | null, target: LocatedBookFile) =>
        (await harness.call(session, 'GET', `/books/${target.bookId}/story-guide/file`)).statusCode;
      expect(await ask(null, epub)).toBe(401);
      expect(await ask(reader, epub)).toBe(403);
      expect(await ask(secondOnly, epub)).toBe(404);
      expect(await ask(builder, other)).toBe(404);
      const audited = await ctx.db
        .select()
        .from(schema.auditLog)
        .where(and(eq(schema.auditLog.userId, builder.userId), eq(schema.auditLog.action, 'story_guide.export')));
      expect(audited.length).toBeGreaterThan(0);
      expect(audited[0]).toMatchObject({ resource: 'book', resourceId: epub.bookId });
    });
  });

  describe('a book without a guide', () => {
    beforeEach(empty, SCENARIO_TIMEOUT_MS);

    it('gets the guide at once, and so does every other copy', async () => {
      const result = await importGuide(builder, epub, better);
      expect(result).toMatchObject({
        status: 'attached',
        fileName: 'scarlet.storyguide',
        source: { title: 'A Study in Scarlet', authors: [doyle] },
        book: { bookId: epub.bookId, fileId: epub.bookFileId, title: 'A Study in Scarlet' },
        guide: { builtAt: '2026-11-28T12:00:00.000Z', models: ['their-model'] },
        fixesAdded: 0,
      });
      expect((await row(result.id)).file).toBeNull();
      const here = (await harness.status(builder, epub)).guide!;
      expect(here).toMatchObject({
        origin: 'import',
        builtAt: '2026-11-28T12:00:00.000Z',
        models: null,
        modelNames: ['their-model'],
        outdated: false,
        modelsChanged: false,
      });
      expect(Date.now() - Date.parse(here.importedAt!)).toBeLessThan(60_000);
      const read = (await harness.content(reader, epub))!;
      expect(read.entities).toEqual(guide.entities);
      expect(read.sections).toEqual(guide.sections);
      expect(read.summaries![0].text).toMatch(/^Theirs: /);

      await harness.settle();
      expect(await summaryOf(azw3)).toMatch(/^Theirs: /);
      expect((await harness.status(builder, azw3)).guide).toMatchObject({
        origin: 'copy',
        builtAt: '2026-11-28T12:00:00.000Z',
        modelNames: ['their-model'],
        source: { fileId: epub.bookFileId },
      });
      const list = (await harness.call(superuser, 'GET', '/admin/ai/features/story-guides/guides')).json<StoryGuideList>();
      expect(list.items).toHaveLength(1);
      expect(list.items[0]).toMatchObject({ origin: 'import', modelNames: ['their-model'], models: null, kind: null, cost: null, copies: 1 });
    });

    it('works for another copy than the file was made from, with every place in its own text', async () => {
      const result = await importGuide(secondOnly, azw3, better);
      expect(result).toMatchObject({ status: 'attached', fit: { gap: false, missing: [] } });
      const read = (await harness.content(secondOnly, azw3))!;
      expect(read.textKey).toBe(azw3Key);
      const { book } = await harness.texts.read((await harness.texts.file(azw3.bookFileId))!);
      for (const entity of read.entities)
        for (const { at } of entity.names) {
          if (!('q' in at)) continue;
          expect(book.sections.find((section) => section.index === at.s)!.text.slice(at.o, at.o + at.q.length)).toBe(at.q);
        }
    });

    it('is imported once, however often the same file is sent', async () => {
      const [one, two] = await Promise.all([upload(builder, epub, file), upload(builder, epub, file)]);
      expect(two.body.id).toBe(one.body.id);
      await checks.idle();
      expect(await find(builder, one.body.id)).toMatchObject({ status: 'attached' });
      expect(await ctx.db.select({ id: schema.storyGuideImports.id }).from(schema.storyGuideImports)).toHaveLength(1);
    });

    it('needs no AI to be set up', async () => {
      const off = await harness.call(superuser, 'PUT', '/admin/ai/settings/features/story-guides', { enabled: false });
      expect(off.statusCode).toBe(200);
      const result = await importGuide(builder, epub, file);
      await harness.turnOn(superuser);
      expect(result.status).toBe('attached');
    });

    it('asks when a chapter is not in this copy, and leaves out what the guide says about it', async () => {
      const short = await harness.add(second, 'scarlet-gap.epub', (path) => editedEpub(path, withoutChapter(5)));
      const asked = await importGuide(secondOnly, short, better);
      expect(asked).toMatchObject({ status: 'choose', fit: { gap: true, missing: [expect.stringMatching(/chapter v\b/i)] } });
      expect(asked).not.toHaveProperty('compare');
      const { chapters } = asked.fit!;
      expect(chapters).toHaveLength(guide.sections.length);
      expect(chapters!.filter((chapter) => !chapter.here)).toHaveLength(1);
      expect(chapters!.reduce((sum, chapter) => sum + chapter.share, 0)).toBeCloseTo(1, 2);
      expect(await harness.content(secondOnly, short)).toBeNull();
      expect((await harness.status(secondOnly, short)).pendingImport).toEqual({ id: asked.id, status: 'choose', fileName: 'scarlet.storyguide' });
      const { body } = await decide(secondOnly, asked.id, { use: true, tag: null });
      expect(body.status).toBe('checking');
      expect(await find(secondOnly, asked.id)).toMatchObject({ status: 'attached' });
      expect(await summaryOf(short)).toMatch(/^Theirs: /);
      expect(await harness.status(secondOnly, short)).not.toHaveProperty('pendingImport');
    });

    it('goes on after the server stopped in the middle, and gives up on a book that stops it each time', async () => {
      const wake = vi.spyOn(checks, 'wake').mockImplementation(() => undefined);
      const one = await upload(builder, epub, file);
      wake.mockRestore();
      const set = (values: Partial<typeof schema.storyGuideImports.$inferInsert>) =>
        ctx.db.update(schema.storyGuideImports).set(values).where(eq(schema.storyGuideImports.id, one.body.id));
      await set({ attempts: 1, nextAttemptAt: new Date(Date.now() + 10 * 60_000) });
      checks.wake();
      await checks.idle();
      expect((await find(builder, one.body.id)).status).toBe('checking');
      await set({ attempts: 3, nextAttemptAt: new Date(Date.now() - 1000) });
      checks.wake();
      await checks.idle();
      expect(await find(builder, one.body.id)).toMatchObject({ status: 'refused', reason: 'failed' });
      const again = await harness.call(builder, 'POST', `/story-guides/imports/${one.body.id}/book`, {
        bookId: epub.bookId,
        fileId: epub.bookFileId,
      });
      expect(again.json()).toMatchObject({ status: 'checking' });
      await checks.idle();
      expect(await find(builder, one.body.id)).toMatchObject({ status: 'attached' });
    });
  });

  describe('a book that has a guide', () => {
    beforeEach(reset, SCENARIO_TIMEOUT_MS);

    it('keeps it when the file holds the same one', async () => {
      const before = await harness.artifact(epubKey);
      expect(await importGuide(builder, epub, file)).toMatchObject({ status: 'unchanged', fixesAdded: 0 });
      expect(await harness.artifact(epubKey)).toEqual(before);
      expect(await harness.status(builder, epub)).not.toHaveProperty('previous');
      // The same guide, asked for the copy that follows it.
      expect(await importGuide(builder, azw3, file)).toMatchObject({ status: 'unchanged' });
    });

    it('changes nothing until somebody chooses, and shows people only as far as they have read', async () => {
      const before = await harness.artifact(epubKey);
      const asked = await importGuide(builder, epub, better);
      expect(asked).toMatchObject({
        status: 'choose',
        guide: { models: ['their-model'] },
        compare: { current: { models: ['careful-model', 'fast-model'] }, currentLocated: 1, tag: before!.sha256, people: [] },
      });
      expect(asked.fit).toEqual({ located: 1, gap: false, missing: [] });
      expect(await harness.artifact(epubKey)).toEqual(before);

      const progress = (percentage: number) =>
        ctx.db
          .insert(schema.readingProgress)
          .values({ bookFileId: epub.bookFileId, userId: builder.userId, percentage })
          .onConflictDoUpdate({ target: [schema.readingProgress.bookFileId, schema.readingProgress.userId], set: { percentage } });
      const half = pack({ ...unpack(better), exportedOn: '2026-12-01' });
      await progress(50);
      const people = (await importGuide(builder, epub, half)).compare!.people;
      expect(people.length).toBeGreaterThan(1);
      const last = guide.entities.find((entity) => entity.name === people[0].name)!.lines.at(-1)!.text;
      expect(people.map((person) => person.current)).not.toContain(last);
      await ctx.db.delete(schema.readingProgress);

      expect((await decide(builder, asked.id, { use: false, tag: before!.sha256 })).body.status).toBe('kept');
      expect(await harness.artifact(epubKey)).toEqual(before);
      expect((await row(asked.id)).file).toBeNull();
      // Saying yes afterwards comes too late, and says so.
      expect((await decide(builder, asked.id, { use: true, tag: before!.sha256 })).body.status).toBe('kept');
    });

    it('takes the new one when chosen, for every copy, and puts the old one back when asked, and back again', async () => {
      const before = (await harness.artifact(epubKey))!;
      const asked = await importGuide(builder, azw3, better);
      await decide(builder, asked.id, { use: true, tag: before.sha256 });
      expect(await find(builder, asked.id)).toMatchObject({ status: 'attached' });
      await harness.settle();
      expect(await summaryOf(epub)).toMatch(/^Theirs: /);
      expect(await summaryOf(azw3)).toMatch(/^Theirs: /);
      const imported = (await harness.artifact(epubKey))!;

      const offered = (await harness.status(builder, azw3)).previous!;
      expect(offered).toMatchObject({ tag: before.sha256, imported: false });
      expect(Date.parse(offered.until) - Date.now()).toBeGreaterThan(29 * DAY);
      expect(await harness.status(reader, azw3)).not.toHaveProperty('previous');

      const back = await restore(builder, azw3, before.sha256);
      expect(back).toMatchObject({ code: 200, status: { previous: { tag: imported.sha256, imported: true, builtAt: '2026-11-28T12:00:00.000Z' } } });
      const restored = (await harness.artifact(epubKey))!;
      expect({ ...restored, id: 0 }).toEqual({ ...before, id: 0 });
      // The same request again must not undo it.
      await restore(builder, azw3, before.sha256);
      expect((await harness.artifact(epubKey))!.sha256).toBe(before.sha256);
      await harness.settle();
      expect(await summaryOf(azw3)).toBe(guide.summaries![0].text);

      await restore(builder, epub, imported.sha256);
      expect((await harness.artifact(epubKey))!.sha256).toBe(imported.sha256);
      expect((await harness.status(builder, epub)).guide).toMatchObject({ origin: 'import', modelNames: ['their-model'] });
      const actions = await ctx.db
        .select({ action: schema.auditLog.action })
        .from(schema.auditLog)
        .where(and(eq(schema.auditLog.userId, builder.userId), inArray(schema.auditLog.action, ['story_guide.import', 'story_guide.restore'])));
      expect(new Set(actions.map(({ action }) => action))).toEqual(new Set(['story_guide.import', 'story_guide.restore']));
    });

    it('asks again when the guide changed between looking and choosing', async () => {
      const asked = await importGuide(builder, epub, better);
      const newer = await harness.build(epubKey, { ...guide, builtAt: '2026-11-30T10:00:00.000Z' });
      await decide(builder, asked.id, { use: true, tag: asked.compare!.tag });
      const again = await find(builder, asked.id);
      expect(again).toMatchObject({ status: 'choose', moved: true, compare: { tag: newer } });
      expect((await harness.artifact(epubKey))!.sha256).toBe(newer);
      await decide(builder, asked.id, { use: true, tag: newer });
      expect(await find(builder, asked.id)).toMatchObject({ status: 'attached' });
      expect((await harness.status(builder, epub)).previous).toMatchObject({ tag: newer });
    });

    it('keeps the guide that was built while others are only tried out', async () => {
      const before = (await harness.artifact(epubKey))!;
      const fixId = randomUUID();
      const entity = guide.entities[2];
      const withFix = pack({
        ...unpack(better),
        fixes: [{ id: fixId, kind: 'rename', target: { key: entity.key, names: [entity.name] }, data: { name: 'Tried out' }, from: null }],
      });
      const one = await importGuide(builder, epub, withFix);
      await decide(builder, one.id, { use: true, tag: before.sha256 });
      expect(await liveFixes(epub)).toEqual([fixId]);
      const third = unpack(better);
      const two = await importGuide(builder, epub, pack({ ...third, guide: { ...third.guide, summaries: [] } }));
      await decide(builder, two.id, { use: true, tag: two.compare!.tag });
      expect(await find(builder, two.id)).toMatchObject({ status: 'attached' });
      // What came with the first went with it.
      expect(await liveFixes(epub)).toEqual([]);
      expect((await harness.status(builder, epub)).previous).toMatchObject({ tag: before.sha256, imported: false });
      await restore(builder, epub, before.sha256);
      expect((await harness.artifact(epubKey))!.sha256).toBe(before.sha256);
    });

    it('brings fixes for everyone along, takes them away with undo, and never brings back a deleted one', async () => {
      const [a, b] = [randomUUID(), randomUUID()];
      const [one, two] = [guide.entities[2], guide.entities[4]];
      await put(builder, epub, { id: a, kind: 'rename', target: { key: one.key, names: [one.name] }, data: { name: 'Own fix' } });
      const tag = (await harness.artifact(epubKey))!.sha256;
      const json = unpack(better);
      const fixOf = (id: string, entity: typeof one, name: string) => ({
        id,
        kind: 'rename',
        target: { key: entity.key, names: [entity.name] },
        data: { name },
        from: null,
      });
      const asked = await importGuide(builder, epub, pack({ ...json, fixes: [fixOf(b, two, 'Their fix')] }));
      expect(asked).toMatchObject({ guide: { fixes: 1 }, compare: { current: { fixes: 1 } } });
      await decide(builder, asked.id, { use: true, tag });
      expect(await find(builder, asked.id)).toMatchObject({ status: 'attached', fixesAdded: 1 });
      await harness.settle();
      expect(new Set(await liveFixes(epub))).toEqual(new Set([a, b]));
      expect(new Set(await liveFixes(azw3))).toEqual(new Set([a, b]));
      const shown = (await harness.content(reader, epub))!.entities;
      expect(shown.find((entity) => entity.key === two.key)!.name).toBe('Their fix');
      expect(shown.find((entity) => entity.key === one.key)!.name).toBe('Own fix');
      // The fix that came with the guide in use would go with it, and is not counted as staying.
      const next = await importGuide(builder, epub, file);
      expect(next).toMatchObject({ status: 'choose', compare: { current: { fixes: 1 } } });
      await decide(builder, next.id, { use: false, tag: next.compare!.tag });

      await restore(builder, epub, tag);
      await harness.settle();
      expect(await liveFixes(epub)).toEqual([a]);
      expect(await liveFixes(azw3)).toEqual([a]);

      await put(builder, epub, { id: a, kind: 'rename', target: { key: one.key, names: [one.name] }, data: { name: 'Own fix' }, deleted: true });
      const own = pack({ ...unpack(file), fixes: [fixOf(a, one, 'Own fix')] });
      expect(await importGuide(builder, epub, own)).toMatchObject({ status: 'unchanged', fixesAdded: 0 });
      expect(await liveFixes(epub)).toEqual([]);
    });

    it('does not touch a book whose guide is being built, before and after looking', async () => {
      const asked = await importGuide(builder, epub, better);
      const [job] = await ctx.db
        .insert(schema.aiJobs)
        .values({
          feature: 'story-guides',
          kind: 'rebuild',
          subjectKey: epubKey,
          subjectRef: { bookId: epub.bookId, fileId: epub.bookFileId },
          pipeline: guide.pipeline,
          generation: 9,
          status: 'paused',
          requestedBy: builder.userId,
        })
        .returning({ id: schema.aiJobs.id });
      await decide(builder, asked.id, { use: true, tag: asked.compare!.tag });
      expect(await find(builder, asked.id)).toMatchObject({ status: 'refused', reason: 'building' });
      const another = await importGuide(builder, epub, pack({ ...unpack(better), exportedOn: '2026-12-02' }));
      expect(another).toMatchObject({ status: 'refused', reason: 'building' });
      await ctx.db.delete(schema.aiJobs).where(eq(schema.aiJobs.id, job.id));
      const again = await harness.call(builder, 'POST', `/story-guides/imports/${another.id}/book`, { bookId: epub.bookId, fileId: epub.bookFileId });
      expect(again.statusCode).toBe(200);
      await checks.idle();
      expect(await find(builder, another.id)).toMatchObject({ status: 'choose' });
    });

    it('cannot be updated but can be rebuilt, which nobody undoes', async () => {
      const asked = await importGuide(builder, epub, better);
      await decide(builder, asked.id, { use: true, tag: asked.compare!.tag });
      const update = await harness.act(builder, 'POST', epub, '', { kind: 'update', fileId: epub.bookFileId });
      expect(update.code).toBe(409);
      expect(await harness.status(builder, epub)).not.toHaveProperty('updateEstimate');
      await harness.build(epubKey, guide);
      const state = await harness.status(builder, epub);
      expect(state.guide).not.toHaveProperty('origin');
      expect(state).not.toHaveProperty('previous');
    });

    it('offers the earlier guide after the imported one was deleted, and forgets it after its time', async () => {
      const tag = (await harness.artifact(epubKey))!.sha256;
      const asked = await importGuide(builder, epub, better);
      await decide(builder, asked.id, { use: true, tag });
      const removed = await harness.act(builder, 'DELETE', epub, `?fileId=${epub.bookFileId}`);
      expect(removed.status).toMatchObject({ guide: null, previous: { tag } });
      await restore(builder, epub, tag);
      expect((await harness.artifact(epubKey))!.sha256).toBe(tag);

      const another = await importGuide(builder, epub, pack({ ...unpack(better), exportedOn: '2026-12-01' }));
      await decide(builder, another.id, { use: true, tag });
      await ctx.db.update(schema.storyGuidePrevious).set({ expiresAt: new Date(Date.now() - 1000) });
      expect(await harness.status(builder, epub)).not.toHaveProperty('previous');
      const late = await restore(builder, epub, tag);
      expect(late.status.guide).toMatchObject({ origin: 'import' });
      await ctx.db.update(schema.storyGuideImports).set({ updatedAt: new Date(Date.now() - 31 * DAY) });
      expect(await sharing.sweep(new Date(Date.now() - 30 * DAY))).toEqual({ previous: 1, imports: 2 });
    });

    it('is gone with everything when every guide is deleted', async () => {
      const asked = await importGuide(builder, epub, better);
      await decide(builder, asked.id, { use: true, tag: asked.compare!.tag });
      const gone = await harness.call(superuser, 'POST', '/admin/ai/features/story-guides/delete-all', { count: 1, fixes: 'keep' });
      expect(gone.statusCode).toBe(200);
      expect(await ctx.db.select().from(schema.storyGuidePrevious)).toEqual([]);
      expect(await harness.status(builder, epub)).not.toHaveProperty('previous');
    });
  });

  describe('when something goes wrong while the guide is written', () => {
    beforeEach(reset, SCENARIO_TIMEOUT_MS);

    const steps: [string, () => MockInstance][] = [
      ['taking away fixes', () => vi.spyOn(ctx.app.get(StoryGuideFixesRepository), 'setDeleted')],
      ['adding fixes', () => vi.spyOn(ctx.app.get(StoryGuideFixesRepository), 'addNew')],
      ['keeping the old guide', () => vi.spyOn(sharing, 'keep')],
      ['ending the import', () => vi.spyOn(sharing, 'settle')],
    ];

    it.each(steps)('%s: the old guide stays whole, and the next try does it', async (_step, spyOn) => {
      const before = (await harness.artifact(epubKey))!;
      const entity = guide.entities[2];
      const fixes = [{ id: randomUUID(), kind: 'rename', target: { key: entity.key, names: [entity.name] }, data: { name: 'New' }, from: null }];
      const asked = await importGuide(builder, epub, pack({ ...unpack(better), fixes }));
      const spy = spyOn();
      spy.mockRejectedValueOnce(new Error('the disk is full'));
      await decide(builder, asked.id, { use: true, tag: before.sha256 });
      expect(spy).toHaveBeenCalled();
      spy.mockRestore();
      expect(await harness.artifact(epubKey)).toEqual(before);
      expect(await liveFixes(epub)).toEqual([]);
      expect(await ctx.db.select().from(schema.storyGuidePrevious)).toEqual([]);
      const waiting = await row(asked.id);
      expect(waiting).toMatchObject({ status: 'checking', attempts: 1, lastError: 'the disk is full' });
      expect(waiting.file).not.toBeNull();

      await ctx.db.update(schema.storyGuideImports).set({ nextAttemptAt: null }).where(eq(schema.storyGuideImports.id, asked.id));
      checks.wake();
      await checks.idle();
      expect(await find(builder, asked.id)).toMatchObject({ status: 'attached', fixesAdded: 1 });
      expect((await harness.status(builder, epub)).previous).toMatchObject({ tag: before.sha256 });
    });

    it('ends without a trace when the import is taken back while it is checked', async () => {
      const before = (await harness.artifact(epubKey))!;
      const asked = await importGuide(builder, epub, better);
      const { attach } = checks['swaps'];
      vi.spyOn(checks['swaps'], 'attach').mockImplementationOnce(async (input) => {
        expect((await harness.call(builder, 'DELETE', `/story-guides/imports/${asked.id}`)).statusCode).toBe(204);
        return await attach.call(checks['swaps'], input);
      });
      await decide(builder, asked.id, { use: true, tag: before.sha256 });
      expect(await harness.artifact(epubKey)).toEqual(before);
      expect((await harness.call(builder, 'GET', `/story-guides/imports/${asked.id}`)).statusCode).toBe(404);
    });
  });

  describe('a file for another book', () => {
    beforeEach(empty, SCENARIO_TIMEOUT_MS);

    it('is refused with the book here that it does fit, and goes there when asked', async () => {
      const refused = await importGuide(builder, other, better);
      expect(refused).toMatchObject({ status: 'refused', reason: 'no-match', book: { bookId: other.bookId } });
      expect(refused.fit!.located).toBeLessThan(0.2);
      expect([epub.bookId, azw3.bookId]).toContain(refused.suggestion!.bookId);
      expect(await harness.content(reader, other)).toBeNull();
      const there = await harness.call(builder, 'POST', `/story-guides/imports/${refused.id}/book`, { bookId: epub.bookId });
      expect(there.statusCode).toBe(200);
      await checks.idle();
      expect(await find(builder, refused.id)).toMatchObject({ status: 'attached', book: { bookId: epub.bookId } });
    });

    it('never names a book the importer cannot open', async () => {
      const refused = await importGuide(thirdOnly, other, better);
      expect(refused).toMatchObject({ status: 'refused', reason: 'no-match' });
      expect(refused).not.toHaveProperty('suggestion');
      const there = await harness.call(thirdOnly, 'POST', `/story-guides/imports/${refused.id}/book`, { bookId: epub.bookId });
      expect(there.statusCode).toBe(404);
    });
  });

  describe('files that cannot be used', () => {
    beforeAll(reset, SCENARIO_TIMEOUT_MS);

    it('says why, and keeps nothing of them', async () => {
      const json = unpack(better);
      const cases: [string, Buffer, Partial<StoryGuideImport>][] = [
        ['a photo', randomBytes(2_000), { reason: 'not-a-guide' }],
        ['cut short', better.subarray(0, better.length >> 1), { reason: 'damaged' }],
        [
          'from a newer version',
          pack({ ...json, minReader: 99, app: { name: 'bookorbit', version: '9.1.0' } }),
          { reason: 'newer-version', detail: '9.1.0' },
        ],
        [
          'another language',
          pack({ ...json, book: { ...json.book, language: 'fi' } }),
          { reason: 'language', detail: 'fi', languages: ['en', 'es'] },
        ],
        ['too large', randomBytes(STORY_GUIDE_IMPORT_MAX_BYTES + 10), { reason: 'too-large' }],
      ];
      for (const [name, bytes, expected] of cases) {
        const { code, body } = await upload(builder, epub, bytes, { name });
        expect({ code, ...body }, name).toMatchObject({ code: 201, status: 'refused', fileName: name, guide: null, source: null, ...expected });
        expect((await row(body.id)).file).toBeNull();
      }
    });

    it('refuses a guide that names people before the book does', async () => {
      const json = unpack(better);
      const entities = json.guide.entities as { name: string; lines: { through: number; text: string }[] }[];
      const late = guide.entities.filter((entity) => entity.names[0].at.s > guide.sections[6].s).map((entity) => entity.name);
      expect(late.length).toBeGreaterThan(0);
      const spoiled = entities.map((entity) => ({ ...entity, lines: entity.lines.map((line) => ({ ...line, text: `Killed by ${late[0]}.` })) }));
      const result = await importGuide(builder, epub, pack({ ...json, guide: { ...json.guide, entities: spoiled } }));
      expect(result).toMatchObject({ status: 'refused', reason: 'spoilers' });
      expect(Number(result.detail)).toBeGreaterThan(2);
    });
  });

  describe('who may', () => {
    beforeAll(reset, SCENARIO_TIMEOUT_MS);

    it('is for those who may build, on books they can open, and each import is its own account’s', async () => {
      expect((await upload(reader, epub, better)).code).toBe(403);
      expect((await upload(secondOnly, epub, better)).code).toBe(404);
      expect((await upload(builder, epub, better, { fileId: azw3.bookFileId })).code).toBe(404);
      const demo = await createUserAndLogin(ctx, { permissions: [Permission.LibraryGenerateStoryGuide, Permission.DemoRestricted] });
      await grantLibraryAccess(ctx, demo.userId, first.libraryId);
      expect((await upload(demo, epub, better)).code).toBe(403);
      expect((await harness.act(demo, 'POST', epub, '/previous/restore', { tag: 'a'.repeat(64) })).code).toBe(403);

      const asked = await importGuide(builder, epub, better);
      for (const session of [superuser, secondOnly]) {
        expect((await harness.call(session, 'GET', `/story-guides/imports/${asked.id}`)).statusCode).toBe(404);
        expect((await harness.call(session, 'POST', `/story-guides/imports/${asked.id}/decide`, { use: true, tag: null })).statusCode).toBe(404);
        await harness.call(session, 'DELETE', `/story-guides/imports/${asked.id}`);
      }
      expect((await find(builder, asked.id)).status).toBe('choose');
    });

    it('checks again who is asking when the guide is written', async () => {
      const leaving = await createUserAndLogin(ctx, { permissions: [Permission.LibraryGenerateStoryGuide] });
      await grantLibraryAccess(ctx, leaving.userId, first.libraryId);
      const before = (await harness.artifact(epubKey))!;
      const asked = await importGuide(leaving, epub, better);
      const wake = vi.spyOn(checks, 'wake').mockImplementation(() => undefined);
      expect((await harness.call(leaving, 'POST', `/story-guides/imports/${asked.id}/decide`, { use: true, tag: before.sha256 })).statusCode).toBe(
        200,
      );
      wake.mockRestore();
      await ctx.db.delete(schema.userLibraryAccess).where(eq(schema.userLibraryAccess.userId, leaving.userId));
      checks.wake();
      await checks.idle();
      expect(await row(asked.id)).toMatchObject({ status: 'refused', reason: 'no-access', file: null });
      expect(await harness.artifact(epubKey)).toEqual(before);
    });

    it('answers a wrong request with what is wrong', async () => {
      const bad = async (payload: object) => (await harness.call(builder, 'POST', '/story-guides/imports/1/decide', payload)).statusCode;
      expect(await bad({ use: true })).toBe(400);
      expect(await bad({ use: 'yes', tag: null })).toBe(400);
      expect(await bad({ use: true, tag: 'short' })).toBe(400);
      expect((await harness.act(builder, 'POST', epub, '/previous/restore', {})).code).toBe(400);
      expect((await harness.call(builder, 'POST', '/story-guides/imports?bookId=none')).statusCode).toBe(400);
      expect((await harness.call(builder, 'POST', '/story-guides/imports')).statusCode).toBe(406);
      const status = (await harness.status(builder, epub)) as StoryGuideStatus;
      expect(status.canManage).toBe(true);
    });
  });
});
