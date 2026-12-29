import { randomBytes, randomUUID } from 'node:crypto';
import { rename, rm, utimes } from 'node:fs/promises';

import {
  Permission,
  type AppInfoResponse,
  type StoryGuideFix,
  type StoryGuideFixesPage,
  type StoryGuideHistory,
  type StoryGuideList,
  type StoryGuidePayloadV1,
  type StoryGuidesSummary,
} from '@bookorbit/types';
import { and, eq, inArray } from 'drizzle-orm';

import * as schema from '../src/db/schema';
import { StoryGuideCopiesRepository } from '../src/modules/story-guides/copies/story-guide-copies.repository';
import { StoryGuideCopiesService } from '../src/modules/story-guides/copies/story-guide-copies.service';
import { foldText } from '../src/modules/story-guides/print/fold';
import { publicDomainGuide } from '../src/modules/story-guides/print/public-domain-guide.testing';
import { guideAnchors } from '../src/modules/story-guides/print/spots';
import {
  closeAuthorizationMatrixE2EContext,
  createAuthorizationMatrixE2EContext,
  createLibraryWithFolder,
  createUserAndLogin,
  grantLibraryAccess,
  locateBookByAbsolutePath,
  triggerAndWaitForLibraryScan,
  type AuthorizationMatrixE2EContext,
  type CreatedLibrary,
  type LocatedBookFile,
  type TestUserSession,
} from './e2e/authorization-matrix/authorization-matrix-harness';
import { editedEpub, fixture, StoryGuideHarness, withoutChapter } from './e2e/story-guides/story-guide-harness';

const SCENARIO_TIMEOUT_MS = 120_000;

const letters = (text: string) => String.fromCharCode(...foldText([{ index: 0, text, blocks: [0] }], []).letters);

/** One guide on every copy of its book, against PostgreSQL and real files in three formats. */
describe('Story guides on other copies (e2e)', { timeout: SCENARIO_TIMEOUT_MS }, () => {
  let ctx!: AuthorizationMatrixE2EContext;
  let copies!: StoryGuideHarness['copies'];
  let texts!: StoryGuideHarness['texts'];
  let call!: StoryGuideHarness['call'];
  let status!: StoryGuideHarness['status'];
  let content!: StoryGuideHarness['content'];
  let act!: StoryGuideHarness['act'];
  let artifact!: StoryGuideHarness['artifact'];
  let settle!: StoryGuideHarness['settle'];
  let build!: StoryGuideHarness['build'];
  let add!: StoryGuideHarness['add'];
  let keyOf!: StoryGuideHarness['keyOf'];
  let clear!: StoryGuideHarness['clear'];
  let turnOn!: StoryGuideHarness['turnOn'];
  let first!: CreatedLibrary;
  let second!: CreatedLibrary;
  let superuser!: TestUserSession;
  let builder!: TestUserSession;
  let reader!: TestUserSession;
  let secondOnly!: TestUserSession;
  let epub!: LocatedBookFile;
  let azw3!: LocatedBookFile;
  let mobi!: LocatedBookFile;
  let guide!: StoryGuidePayloadV1;
  let epubKey = '';
  let azw3Key = '';
  let mobiKey = '';
  const previousKey = process.env.AI_ENCRYPTION_KEY;

  const match = async (textKey: string, sourceKey: string) => {
    const [row] = await ctx.db
      .select()
      .from(schema.storyGuideMatches)
      .where(and(eq(schema.storyGuideMatches.textKey, textKey), eq(schema.storyGuideMatches.sourceKey, sourceKey)));
    return row ?? null;
  };

  /** Puts the three copies back to one guide, built for the EPUB, with no choices or fixes. */
  const reset = async () => {
    await clear();
    await build(epubKey, guide);
  };

  beforeAll(async () => {
    process.env.AI_ENCRYPTION_KEY = randomBytes(32).toString('hex');
    ctx = await createAuthorizationMatrixE2EContext({ stubAppAttest: true });
    ({ copies, texts, call, status, content, act, artifact, settle, build, add, keyOf, clear, turnOn } = new StoryGuideHarness(ctx));
    await clear();
    guide = await publicDomainGuide();

    first = await createLibraryWithFolder(ctx, { name: `copies-a-${randomUUID()}` });
    second = await createLibraryWithFolder(ctx, { name: `copies-b-${randomUUID()}` });
    epub = await add(first, 'scarlet.epub', fixture('epub'));
    azw3 = await add(second, 'scarlet-kindle.azw3', fixture('azw3'));
    mobi = await add(second, 'scarlet-old.mobi', fixture('mobi'));

    superuser = await createUserAndLogin(ctx, { isSuperuser: true });
    builder = await createUserAndLogin(ctx, { permissions: [Permission.LibraryGenerateStoryGuide] });
    reader = await createUserAndLogin(ctx, { permissions: [] });
    secondOnly = await createUserAndLogin(ctx, { permissions: [Permission.LibraryGenerateStoryGuide] });
    for (const user of [builder, reader]) {
      await grantLibraryAccess(ctx, user.userId, first.libraryId);
      await grantLibraryAccess(ctx, user.userId, second.libraryId);
    }
    await grantLibraryAccess(ctx, secondOnly.userId, second.libraryId);
    await turnOn(superuser);

    epubKey = await keyOf(epub);
    azw3Key = await keyOf(azw3);
    mobiKey = await keyOf(mobi);
    expect(epubKey).toBe(guide.textKey);
    expect(new Set([epubKey, azw3Key, mobiKey]).size).toBe(3);
  }, SCENARIO_TIMEOUT_MS);

  afterAll(async () => {
    await copies?.idle();
    await closeAuthorizationMatrixE2EContext(ctx);
    if (previousKey === undefined) delete process.env.AI_ENCRYPTION_KEY;
    else process.env.AI_ENCRYPTION_KEY = previousKey;
  });

  describe('carrying', () => {
    beforeAll(reset, SCENARIO_TIMEOUT_MS);

    it('gives every copy that was read already the guide, with every place in its own text', async () => {
      const there = await content(reader, azw3);
      const old = await content(reader, mobi);
      expect(there).toMatchObject({ textKey: azw3Key, format: 1, builtAt: guide.builtAt, fixesRevision: 0 });
      expect(old).toMatchObject({ textKey: mobiKey });
      for (const carried of [there!, old!]) {
        expect(carried.entities.map((entity) => entity.key)).toEqual(guide.entities.map((entity) => entity.key));
        expect(carried.ties).toHaveLength(guide.ties.length);
        expect(carried.summaries).toHaveLength(guide.summaries.length);
        const before = guideAnchors(guide);
        const after = guideAnchors(carried);
        expect(after).toHaveLength(before.length);
        before.forEach((anchor, index) => {
          if ('q' in anchor) expect(letters((after[index] as { q: string }).q)).toBe(letters(anchor.q));
        });
      }
      expect(there!.sections).not.toEqual(guide.sections);
      // A quote is at its place in the copy, as phones check it.
      const answer = await texts.read((await texts.file(azw3.bookFileId))!);
      for (const anchor of guideAnchors(there!)) {
        if (!('q' in anchor)) continue;
        const section = answer.book.sections.find((candidate) => candidate.index === anchor.s)!;
        expect(section.text.slice(anchor.o, anchor.o + anchor.q.length)).toBe(anchor.q);
      }
    });

    it('says where it came from to those who can open that copy, and nothing of it to others', async () => {
      const managed = await status(builder, azw3);
      expect(managed.guide).toMatchObject({
        origin: 'copy',
        source: { bookId: epub.bookId, fileId: epub.bookFileId, format: 'epub' },
        copies: 2,
        models: { fast: { model: 'fast-model' } },
      });
      expect(managed.textKey).toBe(azw3Key);
      expect((await status(builder, epub)).guide).toMatchObject({ copies: 2 });
      expect((await status(builder, epub)).guide).not.toHaveProperty('origin');
      expect((await status(reader, azw3)).guide).toMatchObject({ origin: 'copy', source: { fileId: epub.bookFileId } });

      const alone = (await status(secondOnly, azw3)).guide!;
      expect(alone).toMatchObject({ origin: 'copy', models: null, outdated: false, modelsChanged: false });
      expect(alone).not.toHaveProperty('source');
      expect(alone).not.toHaveProperty('copies');
      expect(await content(secondOnly, azw3)).not.toBeNull();
      expect((await call(reader, 'GET', '/app-info')).json<AppInfoResponse>().features).toContain('story-guide-copies');
    });

    it('counts and lists a guide once, however many copies have it', async () => {
      const summary = (await call(superuser, 'GET', '/admin/ai/features/story-guides')).json<StoryGuidesSummary>();
      expect(summary.count).toBe(1);
      const list = (await call(superuser, 'GET', '/admin/ai/features/story-guides/guides')).json<StoryGuideList>();
      expect(list.total).toBe(1);
      expect(list.items[0]).toMatchObject({ bookId: epub.bookId, copies: 2 });
      expect((await call(superuser, 'GET', '/admin/ai/features/story-guides/history')).statusCode).toBe(200);
    });

    it('does nothing more when asked again', async () => {
      const before = await ctx.db.select().from(schema.aiArtifacts).orderBy(schema.aiArtifacts.subjectKey);
      const pairs = await ctx.db.select().from(schema.storyGuideMatches).orderBy(schema.storyGuideMatches.textKey);
      await settle();
      expect(await ctx.db.select().from(schema.aiArtifacts).orderBy(schema.aiArtifacts.subjectKey)).toEqual(before);
      expect(await ctx.db.select().from(schema.storyGuideMatches).orderBy(schema.storyGuideMatches.textKey)).toEqual(pairs);
    });

    it('brings a rebuilt guide to the copies, which keep the old one until then', async () => {
      const newer: StoryGuidePayloadV1 = {
        ...guide,
        builtAt: '2026-11-20T10:00:00.000Z',
        summaries: guide.summaries.map((summary) => ({ ...summary, text: `Again: ${summary.text}` })),
      };
      const sha = await build(epubKey, newer);
      for (const file of [azw3, mobi]) {
        const carried = (await content(reader, file))!;
        expect(carried.builtAt).toBe('2026-11-20T10:00:00.000Z');
        expect(carried.summaries.every((summary) => summary.text.startsWith('Again: '))).toBe(true);
      }
      expect(await match(azw3Key, epubKey)).toMatchObject({ verdict: 'accept', carriedSha256: sha, attempts: 0, lastError: null });
      expect((await artifact(azw3Key))!.origin).toMatchObject({ kind: 'copy', sourceSha256: sha });
    });

    it('never writes over a guide that was built for the copy, and takes nothing with it', async () => {
      const own: StoryGuidePayloadV1 = { ...(await artifact(mobiKey))!.guide, builtAt: '2026-11-21T10:00:00.000Z' };
      const ownSha = await build(mobiKey, own);
      await build(epubKey, guide);
      expect((await artifact(mobiKey))!.sha256).toBe(ownSha);
      const state = await status(builder, mobi);
      expect(state.guide).not.toHaveProperty('origin');
      expect(state.guide).toMatchObject({ copies: 0 });
      expect((await status(builder, epub)).guide).toMatchObject({ copies: 1 });
      const removed = await act(builder, 'DELETE', mobi, `?fileId=${mobi.bookFileId}`);
      expect(removed).toMatchObject({ code: 200, status: { guide: null } });
      expect(await artifact(epubKey)).not.toBeNull();
      expect(await artifact(azw3Key)).not.toBeNull();
    });
  });

  describe('building on a copy', () => {
    beforeEach(reset, SCENARIO_TIMEOUT_MS);

    it('updates, rebuilds and cancels the guide it follows, as a released app asks it to', async () => {
      await build(epubKey, guide, 'x0.old');
      expect((await status(builder, azw3)).guide).toMatchObject({ outdated: true });
      const update = await act(builder, 'POST', azw3, '', { kind: 'update', fileId: azw3.bookFileId });
      expect(update.code).toBe(202);
      expect(update.status.job).toMatchObject({ kind: 'update' });
      const [job] = await ctx.db.select().from(schema.aiJobs);
      expect(job).toMatchObject({ subjectKey: epubKey, kind: 'update', subjectRef: { bookId: epub.bookId, fileId: epub.bookFileId } });
      expect((await status(builder, epub)).job).toMatchObject({ kind: 'update' });
      expect((await status(builder, mobi)).job).toMatchObject({ kind: 'update' });
      expect((await status(secondOnly, azw3)).job).toBeNull();
      const cancelled = await act(builder, 'POST', azw3, '/cancel', { fileId: azw3.bookFileId });
      expect(cancelled.status).toMatchObject({ job: null, guide: { origin: 'copy' } });
      expect((await status(builder, epub)).job).toBeNull();
    });

    it('builds the copy by itself for somebody who cannot open the other, and never as an update', async () => {
      await build(epubKey, guide, 'x0.old');
      expect((await act(secondOnly, 'POST', azw3, '', { kind: 'update' })).code).toBe(409);
      expect((await act(secondOnly, 'POST', azw3, '', { kind: 'rebuild' })).code).toBe(202);
      const [job] = await ctx.db.select().from(schema.aiJobs);
      expect(job).toMatchObject({ subjectKey: azw3Key, kind: 'rebuild' });
      // What is being built here is left alone, whatever happens to the other copy meanwhile.
      const before = (await artifact(azw3Key))!.sha256;
      await build(epubKey, { ...guide, builtAt: '2026-11-22T10:00:00.000Z' });
      expect((await artifact(azw3Key))!.sha256).toBe(before);
      expect((await artifact(mobiKey))!.guide.builtAt).toBe('2026-11-22T10:00:00.000Z');
      await act(secondOnly, 'POST', azw3, '/cancel', {});
      await settle();
      expect((await artifact(azw3Key))!.guide.builtAt).toBe('2026-11-22T10:00:00.000Z');
    });

    it('steps back from a copy whose build was asked for while its guide was being written', async () => {
      const repository = ctx.app.get(StoryGuideCopiesRepository);
      await ctx.db.delete(schema.aiArtifacts).where(eq(schema.aiArtifacts.subjectKey, azw3Key));
      const markCarried = vi.spyOn(repository, 'markCarried').mockRejectedValueOnce(new Error('the server stopped here'));
      await settle();
      expect(markCarried).toHaveBeenCalled();
      markCarried.mockRestore();
      expect(await artifact(azw3Key)).toBeNull();
      expect(await match(azw3Key, epubKey)).toMatchObject({ verdict: 'accept', attempts: 1, lastError: 'the server stopped here' });
      await settle();
      expect(await artifact(azw3Key)).toBeNull();
      // The next server does not wait for what this one had in hand.
      Object.assign(ctx.app.get(StoryGuideCopiesService), { resumed: false });
      await settle();
      expect((await artifact(azw3Key))!.copyOf).toBe(epubKey);
      expect(await match(azw3Key, epubKey)).toMatchObject({ attempts: 0, lastError: null });
    });
  });

  describe('deleting', () => {
    beforeEach(reset, SCENARIO_TIMEOUT_MS);

    it('takes the guide from every copy, as a released app asks, and it does not come back', async () => {
      const removed = await act(builder, 'DELETE', azw3, `?fileId=${azw3.bookFileId}`);
      expect(removed).toMatchObject({ code: 200, status: { guide: null, job: null, build: { allowed: true } } });
      await settle();
      for (const key of [epubKey, azw3Key, mobiKey]) expect(await artifact(key)).toBeNull();
      for (const file of [epub, azw3, mobi]) expect((await status(builder, file)).guide).toBeNull();
      await settle();
      expect(await artifact(azw3Key)).toBeNull();
      // A new one is for every copy again.
      await build(epubKey, guide);
      expect((await artifact(azw3Key))!.copyOf).toBe(epubKey);
    });

    it('takes it from one copy when only that is asked for, which can have it back', async () => {
      const removed = await act(builder, 'DELETE', azw3, `?fileId=${azw3.bookFileId}&copies=this`);
      expect(removed.status.guide).toBeNull();
      expect(removed.status.offer).toMatchObject({ skipped: true, source: { fileId: epub.bookFileId } });
      await settle();
      await build(epubKey, { ...guide, builtAt: '2026-11-23T10:00:00.000Z' });
      expect(await artifact(azw3Key)).toBeNull();
      expect((await artifact(mobiKey))!.guide.builtAt).toBe('2026-11-23T10:00:00.000Z');
      expect((await status(reader, azw3)).offer).toBeUndefined();

      expect((await act(reader, 'POST', azw3, '/match', { use: true })).code).toBe(403);
      expect((await act(builder, 'POST', azw3, '/match', { use: 'yes' })).code).toBe(400);
      const back = await act(builder, 'POST', azw3, '/match', { use: true, fileId: azw3.bookFileId });
      expect(back).toMatchObject({ code: 200, status: { guide: { origin: 'copy', builtAt: expect.any(String) } } });
      expect(back.status).not.toHaveProperty('offer');
    });

    it('takes only the copy from somebody who cannot open where it came from', async () => {
      const removed = await act(secondOnly, 'DELETE', azw3, '');
      expect(removed.status.guide).toBeNull();
      expect(removed.status).not.toHaveProperty('offer');
      await settle();
      expect(await artifact(azw3Key)).toBeNull();
      expect(await artifact(epubKey)).not.toBeNull();
      expect(await artifact(mobiKey)).not.toBeNull();
    });

    it('does not put another guide in its place', async () => {
      // The MOBI has its own; deleting the EPUB's must not fill the gap with it.
      await build(mobiKey, (await artifact(mobiKey))!.guide);
      await act(builder, 'DELETE', epub, '');
      await settle();
      expect(await artifact(epubKey)).toBeNull();
      expect(await artifact(azw3Key)).toBeNull();
      expect(await artifact(mobiKey)).not.toBeNull();
      expect((await status(builder, epub)).offer).toMatchObject({ skipped: true, source: { fileId: mobi.bookFileId } });
    });

    it('deletes every guide at the count shown, and all that was kept for copies', async () => {
      expect((await call(superuser, 'POST', '/admin/ai/features/story-guides/delete-all', { fixes: 'keep', count: 3 })).statusCode).toBe(409);
      const all = await call(superuser, 'POST', '/admin/ai/features/story-guides/delete-all', { fixes: 'keep', count: 1 });
      expect(all.statusCode).toBe(200);
      expect(all.json()).toMatchObject({ deleted: 1 });
      expect(await ctx.db.select().from(schema.aiArtifacts)).toEqual([]);
      expect(await ctx.db.select().from(schema.storyGuidePrints)).toEqual([]);
      expect(await ctx.db.select().from(schema.storyGuideMatches)).toEqual([]);
    });
  });

  describe('fixes for everyone', () => {
    beforeEach(reset, SCENARIO_TIMEOUT_MS);

    const put = async (file: LocatedBookFile, id: string, body: Partial<StoryGuideFix> & { updatedAt: string }) => {
      const response = await call(builder, 'PUT', `/mobile/books/files/${file.bookFileId}/story-guide/fixes/${id}`, { data: {}, ...body });
      expect(response.statusCode).toBe(200);
    };
    const fixesOf = async (file: LocatedBookFile) =>
      (await call(builder, 'GET', `/mobile/books/files/${file.bookFileId}/story-guide/fixes`)).json<StoryGuideFixesPage>().fixes;

    it('are the same on every copy, whichever they were made on', async () => {
      const person = guide.entities[1];
      const other = guide.entities[2];
      const rename = randomUUID();
      const hide = randomUUID();
      await put(azw3, rename, {
        kind: 'rename',
        target: { key: person.key, names: [] },
        data: { name: 'A New Name' },
        updatedAt: '2026-12-01T10:00:00.000Z',
      });
      await put(epub, hide, { kind: 'hide', target: { key: other.key, names: [] }, updatedAt: '2026-12-01T10:01:00.000Z' });
      for (const file of [epub, azw3, mobi]) {
        expect((await fixesOf(file)).map((fix) => fix.id).sort()).toEqual([rename, hide].sort());
        const served = (await content(reader, file))!;
        expect(served.entities.find((entity) => entity.key === person.key)?.name).toBe('A New Name');
        expect(served.entities.find((entity) => entity.key === other.key)).toBeUndefined();
      }
      // The newer change wins, wherever it is made, and a delete is one.
      await put(mobi, rename, {
        kind: 'rename',
        target: { key: person.key, names: [] },
        data: { name: 'Newest' },
        updatedAt: '2026-12-01T11:00:00.000Z',
      });
      await put(epub, rename, {
        kind: 'rename',
        target: { key: person.key, names: [] },
        data: { name: 'Late and old' },
        updatedAt: '2026-12-01T10:30:00.000Z',
      });
      await put(azw3, hide, { kind: 'hide', target: { key: other.key, names: [] }, deleted: true, updatedAt: '2026-12-01T12:00:00.000Z' });
      for (const file of [epub, azw3, mobi]) {
        const served = (await content(reader, file))!;
        expect(served.entities.find((entity) => entity.key === person.key)?.name).toBe('Newest');
        expect(served.entities.find((entity) => entity.key === other.key)).toBeDefined();
      }
    });

    it('come along when a copy gets the guide later, a line at its own place', async () => {
      await act(builder, 'DELETE', azw3, `?copies=this`);
      const person = guide.entities.find((entity) => entity.lines.length > 3)!;
      const line = person.lines[3];
      const id = randomUUID();
      await put(epub, id, {
        kind: 'line-hide',
        target: { key: person.key, names: [] },
        data: { through: line.through },
        updatedAt: '2026-12-01T10:00:00.000Z',
      });
      expect(await fixesOf(azw3)).toEqual([]);
      const back = await act(builder, 'POST', azw3, '/match', { use: true });
      expect(back.status.guide).toMatchObject({ orphanedFixes: 0 });
      const carried = (await artifact(azw3Key))!.guide.entities.find((entity) => entity.key === person.key)!;
      const served = (await content(reader, azw3))!.entities.find((entity) => entity.key === person.key)!;
      expect(served.lines).toHaveLength(carried.lines.length - 1);
      expect(served.lines.map((item) => item.text)).not.toContain(line.text);
    });

    it('go with the guide from every copy when asked', async () => {
      const id = randomUUID();
      await put(epub, id, { kind: 'hide', target: { key: guide.entities[2].key, names: [] }, updatedAt: '2026-12-01T10:00:00.000Z' });
      await act(builder, 'DELETE', mobi, '?fixes=delete');
      const rows = await ctx.db.select().from(schema.storyGuideFixes);
      expect(rows).toHaveLength(3);
      expect(rows.every((row) => row.deleted)).toBe(true);
      await build(epubKey, guide);
      expect((await content(reader, azw3))!.entities).toHaveLength(guide.entities.length);
    });
  });

  describe('a copy that arrives later or differs', () => {
    beforeEach(reset, SCENARIO_TIMEOUT_MS);

    it('gets its guide as soon as it is read, and holds back a build until then', async () => {
      const late = await add(second, 'scarlet-late.epub', (path) =>
        editedEpub(path, (_name, text) => text.replace(/Baker Street/, 'Baker  Street, yes')),
      );
      const textKey = await keyOf(late);
      expect(textKey).not.toBe(epubKey);
      expect((await status(builder, late)).build).toEqual({ allowed: false, reason: 'checking' });
      await copies.idle();
      const state = await status(builder, late);
      expect(state).toMatchObject({ build: { allowed: true }, guide: { origin: 'copy', copies: 3 } });

      // A better release replaces the file: another text, and the guide is there again.
      await editedEpub(late.absolutePath, (_name, text) => text.replace(/Baker Street/g, 'Baker Str.'));
      const soon = new Date(Date.now() + 60_000);
      await utimes(late.absolutePath, soon, soon);
      await triggerAndWaitForLibraryScan(ctx, second.libraryId);
      const again = await locateBookByAbsolutePath(ctx, late.absolutePath);
      const newKey = await keyOf(again);
      expect(newKey).not.toBe(textKey);
      await copies.idle();
      expect((await status(builder, again)).guide).toMatchObject({ origin: 'copy' });
      await rm(late.absolutePath);
      await triggerAndWaitForLibraryScan(ctx, second.libraryId);
    });

    it('is asked about when a chapter is missing, and never given the ending of one cut short', async () => {
      const gap = await add(second, 'scarlet-gap.epub', (path) => editedEpub(path, withoutChapter(5)));
      const cut = await add(second, 'scarlet-cut.epub', (path) =>
        editedEpub(path, (name, text) => [9, 10, 11, 12, 13, 14].reduce((changed, number) => withoutChapter(number)(name, changed), text)),
      );
      const gapKey = await keyOf(gap);
      const cutKey = await keyOf(cut);
      await copies.idle();
      expect(await match(gapKey, epubKey)).toMatchObject({ verdict: 'ask', reason: 'gap', choice: null });
      expect(await artifact(gapKey)).toBeNull();
      const asked = await status(builder, gap);
      expect(asked).toMatchObject({
        guide: null,
        build: { allowed: true },
        offer: { skipped: false, gap: true, source: { fileId: epub.bookFileId } },
      });
      expect(asked.offer!.missing).toHaveLength(1);
      expect(asked.offer!.missing[0]).toMatch(/chapter v\b/i);
      expect((await status(reader, gap)).offer).toBeUndefined();
      expect((await status(secondOnly, gap)).offer).toBeUndefined();

      expect(await match(cutKey, epubKey)).toMatchObject({ verdict: 'refuse', reason: 'no-match' });
      expect((await status(builder, cut)).offer).toBeUndefined();

      const no = await act(builder, 'POST', gap, '/match', { use: false });
      expect(no.status).toMatchObject({ guide: null, offer: { skipped: true } });
      const yes = await act(builder, 'POST', gap, '/match', { use: true });
      expect(yes.status).toMatchObject({ guide: { origin: 'copy' } });
      const carried = (await artifact(gapKey))!.guide;
      expect(carried.entities.length).toBeGreaterThan(0);
      expect(carried.summaries.length).toBeLessThan(guide.summaries.length);
      // It follows its source from now on without being asked again.
      await build(epubKey, { ...guide, builtAt: '2026-11-25T10:00:00.000Z' });
      expect((await artifact(gapKey))!.guide.builtAt).toBe('2026-11-25T10:00:00.000Z');
      await rm(gap.absolutePath);
      await rm(cut.absolutePath);
      await triggerAndWaitForLibraryScan(ctx, second.libraryId);
    });

    it('is read when it is linked with a book that has a guide, or in the same book, and only then', async () => {
      const linked = await add(second, 'unread-linked.epub', (path) =>
        editedEpub(path, (_name, text) => text.replace('Afghanistan', 'Afghanistan!!')),
      );
      const unread = await add(second, 'unread.epub', (path) => editedEpub(path, (_name, text) => text.replace('Afghanistan', 'Afghanistan, ah')));
      await texts.idle();
      await ctx.db.delete(schema.bookFileTexts).where(inArray(schema.bookFileTexts.fileId, [linked.bookFileId, unread.bookFileId]));
      const [group] = await ctx.db.insert(schema.bookLinkGroups).values({}).returning();
      await ctx.db.insert(schema.bookLinks).values([
        { bookId: epub.bookId, groupId: group.id },
        { bookId: linked.bookId, groupId: group.id },
      ]);
      const compute = vi.spyOn(texts, 'compute');
      await ctx.db.update(schema.storyGuidePrints).set({ candidatesAt: null });
      await settle();
      expect(compute.mock.calls.map(([fileId]) => fileId)).toEqual([linked.bookFileId]);
      compute.mockRestore();
      expect((await status(builder, linked)).guide).toMatchObject({ origin: 'copy', source: { bookId: epub.bookId } });
      await ctx.db.delete(schema.bookLinkGroups).where(eq(schema.bookLinkGroups.id, group.id));
      await rm(linked.absolutePath);
      await rm(unread.absolutePath);
      await triggerAndWaitForLibraryScan(ctx, second.libraryId);
    });

    it('that cannot be read is tried again later and does not hold up the others', async () => {
      await ctx.db.delete(schema.aiArtifacts).where(inArray(schema.aiArtifacts.subjectKey, [azw3Key, mobiKey]));
      const away = `${azw3.absolutePath}.away`;
      await rename(azw3.absolutePath, away);
      await settle();
      expect(await artifact(mobiKey)).not.toBeNull();
      const failed = (await match(azw3Key, epubKey))!;
      expect(failed).toMatchObject({ attempts: 1, carriedSha256: expect.any(String) });
      expect(failed.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now() + 60_000);
      expect((await texts.file(azw3.bookFileId))?.id).toBe(azw3.bookFileId);
      await rename(away, azw3.absolutePath);
      await settle();
      expect(await artifact(azw3Key)).toBeNull();
      await ctx.db
        .update(schema.storyGuideMatches)
        .set({ nextAttemptAt: new Date(Date.now() - 1000) })
        .where(eq(schema.storyGuideMatches.textKey, azw3Key));
      await settle();
      expect(await artifact(azw3Key)).not.toBeNull();
    });

    it('keeps its guide when the book it came from is gone, and is then on its own', async () => {
      const gone = await add(first, 'soon-gone.epub', (path) => editedEpub(path, (_name, text) => text.replace('Afghanistan', 'Afghanistan. Ah')));
      const goneKey = await keyOf(gone);
      await copies.idle();
      await ctx.db.delete(schema.aiArtifacts);
      await ctx.db.delete(schema.storyGuideMatches);
      await ctx.db.delete(schema.storyGuidePrints);
      await build(goneKey, guide);
      expect((await artifact(azw3Key))!.copyOf).toBe(goneKey);
      await ctx.db.delete(schema.books).where(eq(schema.books.id, gone.bookId));
      await rm(gone.absolutePath);
      const state = await status(builder, azw3);
      expect(state.guide).toMatchObject({ origin: 'copy', outdated: false });
      expect(state.guide).not.toHaveProperty('source');
      expect(await content(reader, azw3)).not.toBeNull();
      const list = (await call(superuser, 'GET', '/admin/ai/features/story-guides/guides')).json<StoryGuideList>();
      expect(list.total).toBe(1);
      expect([azw3.bookId, mobi.bookId, epub.bookId]).toContain(list.items[0].bookId);
      expect(state.guide).toMatchObject({ copies: 2 });
      expect((await act(builder, 'POST', azw3, '', { kind: 'rebuild' })).code).toBe(202);
      expect((await ctx.db.select().from(schema.aiJobs))[0].subjectKey).toBe(azw3Key);
      await act(builder, 'POST', azw3, '/cancel', {});
      await act(builder, 'DELETE', azw3, '');
      expect(await ctx.db.select().from(schema.aiArtifacts)).toEqual([]);
    });
  });

  it('gives a text read before there were sketches one, without touching anything else of it', async () => {
    const [before] = await ctx.db.select().from(schema.bookFileTexts).where(eq(schema.bookFileTexts.fileId, mobi.bookFileId));
    await ctx.db.update(schema.bookFileTexts).set({ sketch: null, sketchVersion: null });
    expect((await status(builder, mobi)).build.reason).not.toBe('checking');
    await texts.fillSketches();
    const [after] = await ctx.db.select().from(schema.bookFileTexts).where(eq(schema.bookFileTexts.fileId, mobi.bookFileId));
    expect({ ...after, updatedAt: before.updatedAt }).toEqual(before);
  });

  it('answers the list, history and summary of a server with no copies as before', async () => {
    await ctx.db.delete(schema.aiArtifacts);
    const history = (await call(superuser, 'GET', '/admin/ai/features/story-guides/history')).json<StoryGuideHistory>();
    expect(history).toEqual({ cost: 0, medianSeconds: null, models: [] });
  });
});
