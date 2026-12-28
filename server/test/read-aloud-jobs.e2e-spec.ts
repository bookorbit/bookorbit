import { randomUUID } from 'crypto';
import { existsSync } from 'fs';
import { readdir } from 'fs/promises';
import { join } from 'path';
import { and, eq, inArray } from 'drizzle-orm';
import {
  Permission,
  type BookGenerationRun,
  type JobActionResponse,
  type JobList,
  type NarrationChapterTimings,
  type NarrationTimings,
  type ReadAloudCapability,
  type ReadAloudJob,
  type ReadAloudJobEventsResponse,
  type ReadAloudJobReport,
  type ReadAloudProgressSync,
} from '@bookorbit/types';

import * as schema from '../src/db/schema';
import { ReadAloudJobRepository } from '../src/modules/read-aloud/read-aloud-job.repository';
import { ReadAloudLifecycleService } from '../src/modules/read-aloud/read-aloud-lifecycle.service';
import { READ_ALOUD_MAX_ATTEMPTS } from '../src/modules/read-aloud/read-aloud.constants';
import { waitForCondition } from './e2e/app-harness';
import { writeEpubFixture } from './e2e/read-aloud/alignment-epub-fixture';
import { FakeReadAloudWorker } from './e2e/read-aloud/fake-read-aloud-worker';
import { createEpubFixture } from './e2e/metadata-write/metadata-write-fixture-builder';
import {
  authHeader,
  closeReaderStateIsolationE2EContext,
  createLibraryWithFolder,
  createReaderStateIsolationE2EContext,
  createUserAndLogin,
  grantLibraryAccess,
  locateBookByAbsolutePath,
  triggerAndWaitForLibraryScan,
  type CreatedLibrary,
  type ReaderStateIsolationE2EContext,
  type TestUserSession,
} from './e2e/reader-state-isolation/reader-state-isolation-harness';
import { writeFixtureFile } from './e2e/reader-state-isolation/reader-state-isolation-fixture-builder';

const TOKEN = `fake-worker-token-${randomUUID()}`;

/**
 * The whole job lifecycle against a fake worker that speaks the real protocol and writes real
 * output, so the repository's conditional updates, publishing, replacing and the activity log run
 * against PostgreSQL and the filesystem.
 */
describe('Read-aloud jobs (e2e)', { timeout: 240_000 }, () => {
  let ctx!: ReaderStateIsolationE2EContext;
  let worker!: FakeReadAloudWorker;
  let library!: CreatedLibrary;
  let owner!: TestUserSession;
  let other!: TestUserSession;
  const previousEnv = { url: process.env.READ_ALOUD_WORKER_URL, token: process.env.READ_ALOUD_WORKER_TOKEN };

  beforeAll(async () => {
    worker = new FakeReadAloudWorker(TOKEN, []);
    await worker.start();
    process.env.READ_ALOUD_WORKER_URL = worker.url;
    process.env.READ_ALOUD_WORKER_TOKEN = TOKEN;
    ctx = await createReaderStateIsolationE2EContext();
    worker.libraryRoots = [ctx.fixture.booksPath];
    library = await createLibraryWithFolder(ctx, { mode: 'book_per_folder' });
    // Replacing a read-along overwrites a file for good, so it takes the delete permission too.
    owner = await createUserAndLogin(ctx, {
      permissions: [Permission.LibraryUpload, Permission.LibraryGenerateReadAloud, Permission.LibraryDeleteBooks],
    });
    other = await createUserAndLogin(ctx, { permissions: [Permission.LibraryUpload, Permission.LibraryGenerateReadAloud] });
    await grantLibraryAccess(ctx, owner.userId, library.libraryId, 'editor');
    await grantLibraryAccess(ctx, other.userId, library.libraryId, 'editor');
  });

  afterAll(async () => {
    await closeReaderStateIsolationE2EContext(ctx);
    await worker.stop();
    restore('READ_ALOUD_WORKER_URL', previousEnv.url);
    restore('READ_ALOUD_WORKER_TOKEN', previousEnv.token);
  });

  async function writeBook(): Promise<{ bookId: number; epubFileId: number; audioFileId: number; folder: string }> {
    const folder = `Author ${randomUUID().slice(0, 6)}/Title`;
    const epubPath = await createEpubFixture(library.folderPath, `${folder}/Title.epub`, { title: `Title ${randomUUID().slice(0, 6)}` });
    const audioPath = await writeFixtureFile(library.folderPath, `${folder}/01.mp3`, Buffer.alloc(2048, 3));
    await triggerAndWaitForLibraryScan(ctx, library.libraryId);
    const epub = await locateBookByAbsolutePath(ctx, epubPath);
    const audio = await locateBookByAbsolutePath(ctx, audioPath);
    expect(audio.bookId).toBe(epub.bookId);
    return { bookId: epub.bookId, epubFileId: epub.bookFileId, audioFileId: audio.bookFileId, folder: join(library.folderPath, folder) };
  }

  async function call<T>(
    user: TestUserSession,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    payload?: unknown,
  ): Promise<{ status: number; body: T }> {
    const response = await ctx.app.inject({ method, url: `/api/v1${url}`, headers: authHeader(user.accessToken), payload: payload as never });
    return { status: response.statusCode, body: (response.body ? response.json() : null) as T };
  }

  async function waitForJob(jobId: string, predicate: (job: ReadAloudJob) => boolean): Promise<ReadAloudJob> {
    let latest: ReadAloudJob | null = null;
    await waitForCondition(
      async () => {
        latest = (await call<ReadAloudJob>(owner, 'GET', `/read-aloud-jobs/${jobId}`)).body;
        if (!predicate(latest)) {
          const [row] = await ctx.db
            .select({ lastError: schema.readAloudJobs.lastError })
            .from(schema.readAloudJobs)
            .where(eq(schema.readAloudJobs.id, jobId));
          throw new Error(`job is ${latest.status}/${latest.stage} errorCode=${latest.errorCode} lastError=${row?.lastError ?? 'none'}`);
        }
      },
      60_000,
      250,
    );
    return latest!;
  }

  it('generates, validates and publishes a read-along into the book', async () => {
    const book = await writeBook();
    const capability = await call<ReadAloudCapability>(owner, 'GET', `/books/${book.bookId}/read-aloud`);
    expect(capability.status).toBe(200);
    expect(capability.body).toMatchObject({ workerConfigured: true, workerAvailable: true, eligible: true, reason: null });

    worker.outcome = 'aligned';
    const created = await call<ReadAloudJob>(owner, 'POST', `/books/${book.bookId}/read-aloud-jobs`, {
      epubFileId: book.epubFileId,
      audioFileIds: [book.audioFileId],
      language: 'en',
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ status: 'queued', canManage: true });

    const done = await waitForJob(created.body.id, (job) => job.status === 'completed');
    expect(done.outputFileId).toEqual(expect.any(Number));
    expect(await readdir(book.folder)).toContain('Title.readaloud.epub');
    const [file] = await ctx.db.select().from(schema.bookFiles).where(eq(schema.bookFiles.id, done.outputFileId!));
    expect(file).toMatchObject({ bookId: book.bookId, mediaOverlayAvailable: true });
    const [job] = await ctx.db
      .select({ sourceMap: schema.readAloudJobs.audioSourceMap })
      .from(schema.readAloudJobs)
      .where(eq(schema.readAloudJobs.id, done.id));
    expect(job?.sourceMap).toEqual({
      outputHash: file?.fileHash,
      tracks: [{ name: '00001-00001.mp3', sourceFileId: book.audioFileId, startSeconds: 0, endSeconds: 30 }],
    });
    expect(existsSync(join(ctx.fixture.booksPath, 'read-aloud', 'jobs', done.id))).toBe(false);
    // The work folder is gone, but the chapter report and coverage stay with the job.
    expect(done.coverage).toMatchObject({ outsideSentences: 0, storyUnmatchedSentences: 0 });
    const kept = await call<ReadAloudJobReport>(owner, 'GET', `/read-aloud-jobs/${done.id}/report`);
    expect(kept.body.chapters).toHaveLength(3);

    let lastEventId = 0;
    await waitForCondition(async () => {
      const events = await call<ReadAloudJobEventsResponse>(owner, 'GET', `/read-aloud-jobs/${done.id}/events`);
      expect(events.body.events.map((event) => event.code)).toEqual(
        expect.arrayContaining(['job_created', 'claimed', 'job_started', 'output_validated', 'published']),
      );
      lastEventId = events.body.events.at(-1)!.id;
    });
    const later = await call<ReadAloudJobEventsResponse>(owner, 'GET', `/read-aloud-jobs/${done.id}/events?after=${lastEventId}`);
    expect(later.body.events).toEqual([]);

    const after = await call<ReadAloudCapability>(owner, 'GET', `/books/${book.bookId}/read-aloud`);
    expect(after.body.existingReadAlongs).toEqual([expect.objectContaining({ fileId: done.outputFileId, generatedByJobId: done.id })]);
    expect(after.body.latestJob).toMatchObject({ id: done.id, status: 'completed' });

    const dismissed = await call<ReadAloudJob>(owner, 'POST', `/read-aloud-jobs/${done.id}/dismiss`);
    expect(dismissed.body.dismissedAt).toEqual(expect.any(String));
    expect((await call<ReadAloudCapability>(owner, 'GET', `/books/${book.bookId}/read-aloud`)).body.latestJob).toBeNull();
  });

  it('holds a weak alignment for review, re-syncs it, and replaces the read-along in place', async () => {
    const book = await writeBook();
    worker.outcome = 'aligned';
    const first = await call<ReadAloudJob>(owner, 'POST', `/books/${book.bookId}/read-aloud-jobs`, { epubFileId: book.epubFileId, language: 'en' });
    const published = await waitForJob(first.body.id, (job) => job.status === 'completed');
    const readAlongId = published.outputFileId!;
    await ctx.db.insert(schema.readingProgress).values({ bookFileId: readAlongId, userId: owner.userId, percentage: 0.42 });

    const refused = await call(other, 'POST', `/books/${book.bookId}/read-aloud-jobs`, {
      epubFileId: book.epubFileId,
      language: 'en',
      replaceFileId: readAlongId,
    });
    expect(refused.status).toBe(403);

    worker.outcome = 'weak';
    const second = await call<ReadAloudJob>(owner, 'POST', `/books/${book.bookId}/read-aloud-jobs`, {
      epubFileId: book.epubFileId,
      language: 'en',
      replaceFileId: readAlongId,
    });
    expect(second.status).toBe(201);
    const review = await waitForJob(second.body.id, (job) => job.status === 'awaiting_review');
    expect(review.expiresAt).toEqual(expect.any(String));
    const report = await call<ReadAloudJobReport>(owner, 'GET', `/read-aloud-jobs/${review.id}/report`);
    expect(report.body.chapters.filter((chapter) => chapter.status === 'not-found')).toHaveLength(2);

    worker.outcome = 'aligned';
    const resync = await call<ReadAloudJob>(owner, 'POST', `/read-aloud-jobs/${review.id}/resync`, {
      decisions: { chapters: { 'OPS/c2.xhtml': 'excluded', 'OPS/c3.xhtml': 'excluded' }, audio: [] },
    });
    expect(resync.status).toBe(200);
    const done = await waitForJob(review.id, (job) => job.status === 'completed');
    const resubmitted = worker.requests.filter((request) => request.method === 'POST' && request.body?.jobId === review.id).at(-1)!.body!;
    expect(resubmitted).toMatchObject({
      resumeFrom: 'aligning',
      decisions: { chapters: { 'OPS/c2.xhtml': 'excluded', 'OPS/c3.xhtml': 'excluded' } },
    });

    expect(done.outputFileId).toBe(readAlongId);
    const readAlongs = await ctx.db
      .select({ id: schema.bookFiles.id })
      .from(schema.bookFiles)
      .where(and(eq(schema.bookFiles.bookId, book.bookId), eq(schema.bookFiles.mediaOverlayAvailable, true)));
    expect(readAlongs).toEqual([{ id: readAlongId }]);
    const [progress] = await ctx.db.select().from(schema.readingProgress).where(eq(schema.readingProgress.bookFileId, readAlongId));
    expect(progress?.percentage).toBeCloseTo(0.42);
    const history = await ctx.db.select().from(schema.bookFileHashHistory).where(eq(schema.bookFileHashHistory.bookFileId, readAlongId));
    expect(history.map((row) => row.reason)).toContain('read_aloud_replace');

    // Dismissing the newest finished job hides the card; the older, undismissed one stays hidden too.
    await call(owner, 'POST', `/read-aloud-jobs/${done.id}/dismiss`);
    expect((await call<ReadAloudCapability>(owner, 'GET', `/books/${book.bookId}/read-aloud`)).body.latestJob).toBeNull();
  });

  it('finishes adding reviewed output after a restart instead of asking for the same review again', async () => {
    const book = await writeBook();
    worker.outcome = 'weak';
    const created = await call<ReadAloudJob>(owner, 'POST', `/books/${book.bookId}/read-aloud-jobs`, { epubFileId: book.epubFileId, language: 'en' });
    const review = await waitForJob(created.body.id, (job) => job.status === 'awaiting_review');

    // The state "Add anyway" leaves when the server dies mid-copy: approved, publishing, lease lapsed.
    const jobs = ctx.app.get(ReadAloudJobRepository);
    expect(await jobs.claimForPublishing(review.id)).toMatchObject({ stage: 'publishing', publishApproved: true });
    await ctx.db
      .update(schema.readAloudJobs)
      .set({ leaseUntil: new Date(Date.now() - 1_000) })
      .where(eq(schema.readAloudJobs.id, review.id));
    await ctx.app.get(ReadAloudLifecycleService).recoverExpiredJobs();

    const done = await waitForJob(review.id, (job) => job.status === 'completed_with_warnings' || job.status === 'awaiting_review');
    expect(done.status).toBe('completed_with_warnings');
    expect(done.outputFileId).toEqual(expect.any(Number));
    const events = await call<ReadAloudJobEventsResponse>(owner, 'GET', `/read-aloud-jobs/${review.id}/events`);
    expect(events.body.events.filter((event) => event.code === 'needs_review')).toHaveLength(1);
  });

  it('lets only the requester manage a job, and keeps failed work for a resuming retry', async () => {
    const book = await writeBook();
    worker.outcome = 'fail';
    const created = await call<ReadAloudJob>(owner, 'POST', `/books/${book.bookId}/read-aloud-jobs`, { epubFileId: book.epubFileId, language: 'en' });
    const failed = await waitForJob(created.body.id, (job) => job.status === 'failed');
    expect(failed).toMatchObject({ errorCode: 'inference_failed', retryableUntil: expect.any(String) });
    expect(existsSync(join(ctx.fixture.booksPath, 'read-aloud', 'jobs', failed.id))).toBe(true);

    const seenByOther = await call<ReadAloudJob>(other, 'GET', `/read-aloud-jobs/${failed.id}`);
    expect(seenByOther.body.canManage).toBe(false);
    expect((await call(other, 'POST', `/read-aloud-jobs/${failed.id}/retry`)).status).toBe(403);
    expect((await call(other, 'POST', `/read-aloud-jobs/${failed.id}/dismiss`)).status).toBe(403);
    expect((await call<ReadAloudCapability>(other, 'GET', `/books/${book.bookId}/read-aloud`)).body.latestJob).toBeNull();

    worker.outcome = 'aligned';
    const retried = await call<ReadAloudJob>(owner, 'POST', `/read-aloud-jobs/${failed.id}/retry`);
    expect(retried.body.status).toBe('queued');
    await waitForJob(failed.id, (job) => job.status === 'completed');
  });

  it('stops a running job on the worker when it is cancelled', async () => {
    const book = await writeBook();
    worker.outcome = 'hang';
    const created = await call<ReadAloudJob>(owner, 'POST', `/books/${book.bookId}/read-aloud-jobs`, { epubFileId: book.epubFileId, language: 'en' });
    await waitForJob(created.body.id, (job) => job.status === 'processing' && job.stage !== 'queued');
    expect((await call(other, 'DELETE', `/read-aloud-jobs/${created.body.id}`)).status).toBe(403);

    const cancelling = await call<ReadAloudJob>(owner, 'DELETE', `/read-aloud-jobs/${created.body.id}`);
    expect(cancelling.body).toMatchObject({ status: 'processing', cancelRequested: true });
    await waitForJob(created.body.id, (job) => job.status === 'cancelled');
    expect(worker.requests.some((request) => request.method === 'DELETE' && request.path.endsWith(created.body.id))).toBe(true);
    expect(existsSync(join(ctx.fixture.booksPath, 'read-aloud', 'jobs', created.body.id))).toBe(false);
  });

  it('resumes a job when the worker forgets it mid-run', async () => {
    const book = await writeBook();
    worker.outcome = 'hang';
    const created = await call<ReadAloudJob>(owner, 'POST', `/books/${book.bookId}/read-aloud-jobs`, { epubFileId: book.epubFileId, language: 'en' });
    await waitForJob(created.body.id, (job) => job.status === 'processing' && job.stage !== 'queued');
    // A claimed job leaves the queued stage before it is sent, so forgetting earlier would let the
    // worker receive it afterwards and finish it as if nothing had been lost.
    await waitForCondition(() =>
      worker.requests.some((request) => request.method === 'POST' && request.body?.jobId === created.body.id)
        ? Promise.resolve()
        : Promise.reject(new Error('the worker has not received the job yet')),
    );
    worker.outcome = 'aligned';
    worker.forgetJobs();
    await waitForJob(created.body.id, (job) => job.status === 'completed');
    const events = await call<ReadAloudJobEventsResponse>(owner, 'GET', `/read-aloud-jobs/${created.body.id}/events`);
    expect(events.body.events.map((event) => event.code)).toContain('worker_lost_job');
  });

  async function insertJob(
    book: { bookId: number; epubFileId: number; audioFileId: number },
    values: Partial<typeof schema.readAloudJobs.$inferInsert>,
  ): Promise<typeof schema.readAloudJobs.$inferSelect> {
    const [row] = await ctx.db
      .insert(schema.readAloudJobs)
      .values({
        bookId: book.bookId,
        requestedByUserId: owner.userId,
        input: {
          epubFileId: book.epubFileId,
          audioFileIds: [book.audioFileId],
          language: 'en',
          granularity: 'sentence',
          sourceBytes: 1,
          replaceFileId: null,
          sourceHashes: {},
        },
        ...values,
      })
      .returning();
    return row!;
  }

  async function jobState(jobId: string) {
    const [row] = await ctx.db.select().from(schema.readAloudJobs).where(eq(schema.readAloudJobs.id, jobId));
    return row!;
  }

  describe('the fair line across requesters', () => {
    let first!: TestUserSession;
    let second!: TestUserSession;
    let third!: TestUserSession;
    const later = () => new Date(Date.now() + 60 * 60_000);

    beforeAll(async () => {
      [first, second, third] = await Promise.all(
        [0, 1, 2].map(() => createUserAndLogin(ctx, { permissions: [Permission.LibraryUpload, Permission.LibraryGenerateReadAloud] })),
      );
      for (const user of [first, second, third]) await grantLibraryAccess(ctx, user.userId, library.libraryId, 'editor');
    });

    async function order(ids: string[]): Promise<string[]> {
      const positions = await ctx.app.get(ReadAloudJobRepository).queuePositions(ids);
      return ids.filter((id) => positions.has(id)).sort((a, b) => positions.get(a)! - positions.get(b)!);
    }

    it('takes one job from each requester in turn, longest unserved first, and honours reorders', async () => {
      // One at a time: each write scans the library, and scans of one library do not overlap.
      const books: Awaited<ReturnType<typeof writeBook>>[] = [];
      for (let index = 0; index < 6; index++) books.push(await writeBook());
      const day = 24 * 60 * 60_000;
      // The second requester was last served two days ago, the third an hour ago; the first never.
      await insertJob(books[0]!, {
        requestedByUserId: second.userId,
        status: 'completed',
        startedAt: new Date(Date.now() - 2 * day),
        completedAt: new Date(),
      });
      await insertJob(books[0]!, {
        requestedByUserId: third.userId,
        status: 'completed',
        startedAt: new Date(Date.now() - 60 * 60_000),
        completedAt: new Date(),
      });
      // Not due, so the dispatcher leaves them be while their places are read.
      const job = async (index: number, user: TestUserSession) =>
        (await insertJob(books[index]!, { requestedByUserId: user.userId, nextAttemptAt: later() })).id;
      const a1 = await job(0, first);
      const b1 = await job(1, second);
      const c1 = await job(2, third);
      const a2 = await job(3, first);
      const b2 = await job(4, second);
      const c2 = await job(5, third);
      const ids = [a1, a2, b1, b2, c1, c2];
      const repository = ctx.app.get(ReadAloudJobRepository);
      try {
        expect(await order(ids)).toEqual([a1, b1, c1, a2, b2, c2]);
        // A retry backoff keeps a job's place, but nothing is claimed until a job is due.
        expect(await repository.claimNext()).toBeNull();

        const moved = await call<JobActionResponse>(third, 'POST', '/jobs/actions', { action: 'move-to-top', ids: [`read-along:${c2}`] });
        expect(moved.body.results).toEqual([{ id: `read-along:${c2}`, outcome: 'done', status: 'queued' }]);
        expect(await order(ids)).toEqual([a1, b1, c2, a2, b2, c1]);

        // Only a manager moves a job ahead of everyone's; the requester is refused.
        const refused = await call<JobActionResponse>(second, 'POST', '/jobs/actions', { action: 'prioritize', ids: [`read-along:${b2}`] });
        expect(refused.body.results[0]).toMatchObject({ outcome: 'refused' });
        const boosted = await ctx.app.inject({
          method: 'POST',
          url: '/api/v1/jobs/actions',
          headers: authHeader(ctx.adminToken),
          payload: { action: 'prioritize', ids: [`read-along:${b2}`] },
        });
        expect(boosted.json<JobActionResponse>().results[0]).toMatchObject({ outcome: 'done', status: 'queued' });
        expect(await order(ids)).toEqual([b2, a1, b1, c2, a2, c1]);

        const paused = await call<ReadAloudJob>(first, 'POST', `/read-aloud-jobs/${a1}/pause`);
        expect(paused.body).toMatchObject({ status: 'queued', queuePosition: null, pausedAt: expect.any(String) });
        expect(await order(ids)).toEqual([b2, a2, b1, c2, c1]);
        // A paused job is never claimed, but a worker already running it takes it back.
        expect(await repository.claimQueued(a1)).toBeNull();

        // The book card counts the jobs ahead; the Jobs area numbers places from 1.
        const page = await ctx.app.inject({
          method: 'GET',
          url: '/api/v1/jobs?view=queue&type=read-along&scope=everyone',
          headers: authHeader(ctx.adminToken),
        });
        const items = page.json<JobList>().items.filter((item) => ids.includes(item.id.slice('read-along:'.length)));
        expect(items.map((item) => item.id.slice('read-along:'.length))).toEqual([b2, a2, b1, c2, c1, a1]);
        expect(items.at(-1)).toMatchObject({ status: 'paused', position: null, reason: 'user' });
        const running = (
          await ctx.db.select({ id: schema.readAloudJobs.id }).from(schema.readAloudJobs).where(eq(schema.readAloudJobs.status, 'processing'))
        ).length;
        const card = await call<ReadAloudJob>(first, 'GET', `/read-aloud-jobs/${a2}`);
        expect(card.body.queuePosition).toBe(items[1]!.position! - 1 + running);

        // Someone else's queue stays out of a requester's own view, and their job is not theirs to touch.
        const mine = await call<JobList>(second, 'GET', '/jobs?view=queue&type=read-along&scope=mine');
        expect(
          mine.body.items
            .map((item) => item.id.slice('read-along:'.length))
            .filter((id) => ids.includes(id))
            .sort(),
        ).toEqual([b1, b2].sort());
        const foreign = await call<JobActionResponse>(second, 'POST', '/jobs/actions', { action: 'cancel', ids: [`read-along:${a2}`] });
        expect(foreign.body.results[0]).toMatchObject({ outcome: 'not-found' });

        const resumed = await call<ReadAloudJob>(first, 'POST', `/read-aloud-jobs/${a1}/resume`);
        expect(resumed.body).toMatchObject({ status: 'queued', pausedAt: null, queuePosition: expect.any(Number) });
        expect(await order(ids)).toEqual([b2, a1, b1, c2, a2, c1]);

        await call(first, 'POST', `/read-aloud-jobs/${a1}/pause`);
        const adopted = await repository.claimQueued(a1, { adopt: true, leaseMs: 60 * 60_000 });
        expect(adopted).toMatchObject({ status: 'processing', pausedAt: null });
      } finally {
        await ctx.db
          .update(schema.readAloudJobs)
          .set({ status: 'cancelled', stage: 'queued', leaseUntil: null, completedAt: new Date() })
          .where(inArray(schema.readAloudJobs.id, ids));
      }
    });

    it('refuses to pause a job that already left the queue', async () => {
      const book = await writeBook();
      const running = await insertJob(book, { requestedByUserId: first.userId, status: 'processing', stage: 'aligning', leaseUntil: later() });
      try {
        expect((await call(first, 'POST', `/read-aloud-jobs/${running.id}/pause`)).status).toBe(409);
        expect((await call(second, 'POST', `/read-aloud-jobs/${running.id}/pause`)).status).toBe(403);
        expect(await jobState(running.id)).toMatchObject({ status: 'processing', pausedAt: null });
      } finally {
        await ctx.db
          .update(schema.readAloudJobs)
          .set({ status: 'cancelled', leaseUntil: null, completedAt: new Date() })
          .where(eq(schema.readAloudJobs.id, running.id));
      }
    });
  });

  it('shows the job that finished last, however recently housekeeping touched an older one', async () => {
    const book = await writeBook();
    const day = 24 * 60 * 60_000;
    const older = await insertJob(book, {
      status: 'failed',
      stage: 'generating_emissions',
      errorCode: 'inference_failed',
      completedAt: new Date(Date.now() - 9 * day),
      updatedAt: new Date(Date.now() - 9 * day),
      workExpiresAt: new Date(Date.now() - 2 * day),
    });
    const newer = await insertJob(book, {
      status: 'completed',
      stage: 'completed',
      progress: 100,
      completedAt: new Date(Date.now() - day),
      updatedAt: new Date(Date.now() - day),
    });

    // The hourly sweep closes the older job's retry window, which restamps its updated_at.
    await ctx.app.get(ReadAloudJobRepository).clearExpiredWorkWindows(new Date());
    expect((await jobState(older.id)).updatedAt.getTime()).toBeGreaterThan((await jobState(newer.id)).updatedAt.getTime());

    const capability = await call<ReadAloudCapability>(owner, 'GET', `/books/${book.bookId}/read-aloud`);
    expect(capability.body.latestJob).toMatchObject({ id: newer.id, status: 'completed' });

    await call(owner, 'POST', `/read-aloud-jobs/${newer.id}/dismiss`);
    expect((await call<ReadAloudCapability>(owner, 'GET', `/books/${book.bookId}/read-aloud`)).body.latestJob).toBeNull();
  });

  it('refuses a cancel once publishing has begun, and lets an earlier cancel keep the job from publishing', async () => {
    const jobs = ctx.app.get(ReadAloudJobRepository);
    const lease = new Date(Date.now() + 60 * 60_000);
    const publishingBook = await writeBook();
    const validatingBook = await writeBook();
    const publishing = await insertJob(publishingBook, { status: 'processing', stage: 'publishing', progress: 99, leaseUntil: lease });
    const validating = await insertJob(validatingBook, { status: 'processing', stage: 'validating', progress: 97, leaseUntil: lease });
    try {
      const refused = await call<{ message: string }>(owner, 'DELETE', `/read-aloud-jobs/${publishing.id}`);
      expect(refused.status).toBe(409);
      expect(await jobState(publishing.id)).toMatchObject({ status: 'processing', stage: 'publishing', cancelRequested: false, errorCode: null });

      const accepted = await call<ReadAloudJob>(owner, 'DELETE', `/read-aloud-jobs/${validating.id}`);
      expect(accepted.status).toBe(200);
      expect(accepted.body).toMatchObject({ status: 'processing', cancelRequested: true });
      expect(await jobs.beginPublishing(validating.id)).toBeNull();
      expect(await jobState(validating.id)).toMatchObject({ status: 'processing', stage: 'validating' });

      await ctx.db.update(schema.readAloudJobs).set({ cancelRequested: false }).where(eq(schema.readAloudJobs.id, validating.id));
      expect(await jobs.beginPublishing(validating.id)).toMatchObject({ status: 'processing', stage: 'publishing', progress: 99 });
      expect(await jobs.requestCancellation(validating.id)).toBeNull();
    } finally {
      await ctx.db
        .update(schema.readAloudJobs)
        .set({ status: 'cancelled', stage: 'queued', leaseUntil: null, completedAt: new Date() })
        .where(inArray(schema.readAloudJobs.id, [publishing.id, validating.id]));
    }
  });

  it('refuses a cancel for an approved job a restart put back in the queue', async () => {
    const book = await writeBook();
    // Scheduled far ahead so the dispatcher leaves it alone while the cancel is tried.
    const requeued = await insertJob(book, { status: 'queued', publishApproved: true, nextAttemptAt: new Date(Date.now() + 60 * 60_000) });
    try {
      expect((await call(owner, 'DELETE', `/read-aloud-jobs/${requeued.id}`)).status).toBe(409);
      expect(await jobState(requeued.id)).toMatchObject({ status: 'queued', cancelRequested: false });
    } finally {
      await ctx.db.update(schema.readAloudJobs).set({ status: 'cancelled', completedAt: new Date() }).where(eq(schema.readAloudJobs.id, requeued.id));
    }
  });

  it('fails a job that keeps losing its server instead of requeueing it forever, keeping its work for Retry', async () => {
    const book = await writeBook();
    const stuck = await insertJob(book, {
      status: 'processing',
      stage: 'aligning',
      attemptCount: READ_ALOUD_MAX_ATTEMPTS,
      leaseUntil: new Date(Date.now() - 1_000),
    });
    await ctx.app.get(ReadAloudLifecycleService).recoverExpiredJobs();

    const state = await jobState(stuck.id);
    expect(state).toMatchObject({ status: 'failed', errorCode: 'unknown', leaseUntil: null });
    expect(state.workExpiresAt!.getTime()).toBeGreaterThan(Date.now());
    const events = await call<ReadAloudJobEventsResponse>(owner, 'GET', `/read-aloud-jobs/${stuck.id}/events`);
    expect(events.body.events).toEqual([expect.objectContaining({ level: 'error', code: 'unknown' })]);
  });

  it('only ever raises the stored worker event sequence, and only while the job runs', async () => {
    const jobs = ctx.app.get(ReadAloudJobRepository);
    const book = await writeBook();
    const running = await insertJob(book, {
      status: 'processing',
      stage: 'aligning',
      workerEventSeq: 5,
      leaseUntil: new Date(Date.now() + 60 * 60_000),
    });
    try {
      await jobs.advanceWorkerEventSeq(running.id, 3);
      expect((await jobState(running.id)).workerEventSeq).toBe(5);
      await jobs.advanceWorkerEventSeq(running.id, 9);
      expect((await jobState(running.id)).workerEventSeq).toBe(9);

      await ctx.db.update(schema.readAloudJobs).set({ status: 'failed', completedAt: new Date() }).where(eq(schema.readAloudJobs.id, running.id));
      await jobs.advanceWorkerEventSeq(running.id, 20);
      expect((await jobState(running.id)).workerEventSeq).toBe(9);
    } finally {
      await ctx.db
        .update(schema.readAloudJobs)
        .set({ status: 'cancelled', leaseUntil: null, completedAt: new Date() })
        .where(eq(schema.readAloudJobs.id, running.id));
    }
  });

  describe('progress sync only', () => {
    /** The plain EPUB the fake worker's chapters come from, behind a cover, with its narration split over two files. */
    async function writeSplitBook(into: CreatedLibrary) {
      const folder = `Author ${randomUUID().slice(0, 6)}/Split`;
      const epubPath = await writeEpubFixture(into.folderPath, `${folder}/Split.epub`, [
        { file: 'cover.xhtml', body: '<p>Cover</p>' },
        ...[1, 2, 3].map((n) => ({ file: `c${n}.xhtml`, body: `<p>Sentence ${n}.</p>` })),
      ]);
      const audioPaths = [];
      for (const n of [1, 2]) audioPaths.push(await writeFixtureFile(into.folderPath, `${folder}/0${n}.mp3`, Buffer.alloc(2048, n)));
      await triggerAndWaitForLibraryScan(ctx, into.libraryId);
      const epub = await locateBookByAbsolutePath(ctx, epubPath);
      const audio = [];
      for (const path of audioPaths) audio.push((await locateBookByAbsolutePath(ctx, path)).bookFileId);
      await ctx.db.update(schema.bookFiles).set({ durationSeconds: 30 }).where(inArray(schema.bookFiles.id, audio));
      return { bookId: epub.bookId, epubFileId: epub.bookFileId, audio, folder: join(into.folderPath, folder) };
    }
    type SplitBook = Awaited<ReturnType<typeof writeSplitBook>>;

    const listen = async (user: TestUserSession, book: SplitBook, file: number, positionSeconds: number) => {
      const payload = { currentFileId: book.audio[file], positionSeconds, percentage: 1 };
      expect((await call(user, 'PATCH', `/books/${book.bookId}/audio-progress`, payload)).status).toBeLessThan(300);
    };
    const readTo = async (user: TestUserSession, book: SplitBook, chapter: number) => {
      const payload = { cfi: `epubcfi(/6/${(chapter + 1) * 2}!/4/2/1:0)`, percentage: 10, source: 'text' };
      expect((await call(user, 'POST', `/books/files/${book.epubFileId}/progress`, payload)).status).toBeLessThan(300);
    };
    const ebookPlace = async (user: TestUserSession, book: SplitBook) =>
      (await call<{ cfi: string | null; percentage: number } | null>(user, 'GET', `/books/files/${book.epubFileId}/progress`)).body;
    const audioPlace = async (user: TestUserSession, book: SplitBook) =>
      (await call<{ currentFileId: number; positionSeconds: number } | null>(user, 'GET', `/books/${book.bookId}/audio-progress`)).body;
    const timings = async (user: TestUserSession, book: SplitBook) =>
      (await call<NarrationTimings>(user, 'GET', `/books/${book.bookId}/narration-timings?fileId=${book.epubFileId}`)).body;
    const syncStatus = async (user: TestUserSession, book: SplitBook) =>
      (await call<ReadAloudProgressSync>(user, 'GET', `/books/${book.bookId}/read-aloud-sync`)).body;

    async function rewriteFile(fileId: number, reason: 'file_write' | 'external_change') {
      const [file] = await ctx.db.select({ hash: schema.bookFiles.fileHash }).from(schema.bookFiles).where(eq(schema.bookFiles.id, fileId));
      await ctx.db.insert(schema.bookFileHashHistory).values({ bookFileId: fileId, fileHash: file!.hash!, reason });
      await ctx.db
        .update(schema.bookFiles)
        .set({ fileHash: randomUUID().replaceAll('-', '') })
        .where(eq(schema.bookFiles.id, fileId));
    }

    it('syncs a book in a read-only library both ways without adding a file, each reader on their own', async () => {
      const readOnly = await createLibraryWithFolder(ctx, { mode: 'book_per_folder' });
      await grantLibraryAccess(ctx, owner.userId, readOnly.libraryId, 'editor');
      await grantLibraryAccess(ctx, other.userId, readOnly.libraryId, 'editor');
      const book = await writeSplitBook(readOnly);
      await ctx.db.update(schema.libraries).set({ readOnly: true }).where(eq(schema.libraries.id, readOnly.libraryId));
      const filesBefore = await readdir(book.folder);

      const before = await call<ReadAloudCapability>(owner, 'GET', `/books/${book.bookId}/read-aloud`);
      expect(before.body).toMatchObject({
        eligible: false,
        reason: 'library_read_only',
        syncOnly: { eligible: true, reason: null },
        workerOmitsAudio: true,
        alignedAt: null,
      });
      expect(await syncStatus(owner, book)).toMatchObject({ state: 'unavailable', source: null });

      worker.outcome = 'aligned';
      const jobs = `/books/${book.bookId}/read-aloud-jobs`;
      expect((await call(owner, 'POST', jobs, { language: 'en' })).status).toBe(403);
      expect((await call(owner, 'POST', jobs, { language: 'en', output: 'subtitles' })).status).toBe(400);
      const created = await call<ReadAloudJob>(owner, 'POST', jobs, { language: 'en', granularity: 'word', output: 'sync_only' });
      expect(created.status).toBe(201);
      expect(created.body.input).toMatchObject({ output: 'sync_only', granularity: 'word', audioFileIds: book.audio });

      const done = await waitForJob(created.body.id, (job) => job.status === 'completed');
      expect(done.outputFileId).toBeNull();
      const sent = worker.requests.find((request) => request.method === 'POST' && request.body?.jobId === done.id)!.body!;
      expect(sent.omitAudio).toBe(true);
      expect(await readdir(book.folder)).toEqual(filesBefore);
      const files = await ctx.db.select({ id: schema.bookFiles.id }).from(schema.bookFiles).where(eq(schema.bookFiles.bookId, book.bookId));
      expect(files).toHaveLength(3);
      const events = await call<ReadAloudJobEventsResponse>(owner, 'GET', `/read-aloud-jobs/${done.id}/events`);
      expect(events.body.events.find((event) => event.code === 'alignment_saved')?.data).toEqual({ chapters: 3, sentences: 3 });

      expect((await call<ReadAloudCapability>(owner, 'GET', `/books/${book.bookId}/read-aloud`)).body).toMatchObject({
        existingReadAlongs: [],
        alignedAt: expect.any(String),
      });
      expect(await syncStatus(owner, book)).toMatchObject({ state: 'enabled', source: 'alignment', overlayFileId: null });

      expect(await timings(owner, book)).toEqual({
        status: 'ready',
        syncsProgress: true,
        spans: [
          { sectionIndex: 1, startMs: 0, endMs: 10_000, hasText: true },
          { sectionIndex: 2, startMs: 30_000, endMs: 40_000, hasText: true },
          { sectionIndex: 3, startMs: 40_000, endMs: 50_000, hasText: true },
        ],
      });
      const chapterUrl = `/books/${book.bookId}/narration-timings/3?fileId=${book.epubFileId}`;
      const chapter = await call<NarrationChapterTimings>(owner, 'GET', chapterUrl);
      expect(chapter.body).toEqual({
        sectionIndex: 3,
        cfis: [expect.stringMatching(/^epubcfi\(\/6\/8!/)],
        startsMs: [40_000],
        endsMs: [50_000],
      });

      await listen(owner, book, 1, 12);
      await waitForCondition(async () => {
        const place = await ebookPlace(owner, book);
        expect(place?.cfi).toMatch(/^epubcfi\(\/6\/8!/);
        expect(place?.percentage).toBeCloseTo((22 / 30) * 100, 3);
      });

      await readTo(owner, book, 2);
      await waitForCondition(async () => expect(await audioPlace(owner, book)).toMatchObject({ currentFileId: book.audio[1], positionSeconds: 0 }));
      await readTo(owner, book, 1);
      await waitForCondition(async () => expect(await audioPlace(owner, book)).toMatchObject({ currentFileId: book.audio[0], positionSeconds: 0 }));

      // One alignment serves every reader; where each one is, and whether it syncs, stays their own.
      expect((await audioPlace(other, book))?.currentFileId).toBeUndefined();
      expect((await call(other, 'PATCH', `/books/${book.bookId}/read-aloud-sync`, { mode: 'disabled' })).status).toBe(200);
      expect(await syncStatus(other, book)).toMatchObject({ state: 'disabled', source: 'alignment' });
      expect(await timings(other, book)).toMatchObject({ status: 'ready', syncsProgress: false });
      expect(await syncStatus(owner, book)).toMatchObject({ state: 'enabled' });
    });

    it("survives BookOrbit's own metadata writes, and stops moving bookmarks once a source really changes", async () => {
      worker.outcome = 'aligned';
      const book = await writeSplitBook(library);
      const url = `/books/${book.bookId}/read-aloud-jobs`;
      const created = await call<ReadAloudJob>(owner, 'POST', url, { language: 'en', output: 'sync_only' });
      await waitForJob(created.body.id, (job) => job.status === 'completed');

      for (const fileId of [book.epubFileId, ...book.audio]) await rewriteFile(fileId, 'file_write');
      expect(await syncStatus(owner, book)).toMatchObject({ state: 'enabled', source: 'alignment' });
      await listen(owner, book, 1, 2);
      await waitForCondition(async () => expect((await ebookPlace(owner, book))?.cfi).toMatch(/^epubcfi\(\/6\/6!/));

      await rewriteFile(book.audio[1]!, 'external_change');
      expect(await syncStatus(owner, book)).toMatchObject({ state: 'unavailable', unavailableReason: 'source_changed', source: 'alignment' });
      expect(await timings(owner, book)).toEqual({ status: 'outdated' });
      const stale = await ebookPlace(owner, book);
      await listen(owner, book, 0, 1);
      await readTo(other, book, 3);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      expect((await ebookPlace(owner, book))?.cfi).toBe(stale?.cfi);
      expect((await audioPlace(other, book))?.currentFileId).toBeUndefined();

      const again = await call<ReadAloudJob>(owner, 'POST', url, { language: 'en', output: 'sync_only' });
      await waitForJob(again.body.id, (job) => job.status === 'completed');
      expect(await syncStatus(owner, book)).toMatchObject({ state: 'enabled', source: 'alignment' });
      const saved = await ctx.db.select().from(schema.readAloudAlignments).where(eq(schema.readAloudAlignments.epubFileId, book.epubFileId));
      expect(saved).toEqual([expect.objectContaining({ jobId: again.body.id, audioFileCount: 2 })]);
    });

    it('queues it for a selection, skipping a book it already covers', async () => {
      worker.outcome = 'aligned';
      const book = await writeSplitBook(library);
      const run = async () => {
        const submitted = await call<BookGenerationRun>(owner, 'POST', '/books/generation/read-aloud', {
          bookIds: [book.bookId],
          language: 'en',
          output: 'sync_only',
        });
        expect(submitted.status).toBe(202);
        let result: BookGenerationRun | null = null;
        await waitForCondition(async () => {
          result = (await call<BookGenerationRun>(owner, 'GET', `/books/generation/${submitted.body.id}`)).body;
          expect(result.status).toBe('completed');
        }, 30_000);
        return result!;
      };
      expect(await run()).toMatchObject({ queued: 1, skipped: 0 });
      const [row] = await ctx.db.select().from(schema.readAloudJobs).where(eq(schema.readAloudJobs.bookId, book.bookId));
      expect(row?.input.output).toBe('sync_only');
      await waitForJob(row!.id, (job) => job.status === 'completed');
      expect(await run()).toMatchObject({ queued: 0, skipped: 1, issues: [{ bookId: book.bookId, reason: 'already-aligned' }] });
    });

    it('waits for review like a read-along when little matched, then keeps the timings', async () => {
      worker.outcome = 'weak';
      const book = await writeSplitBook(library);
      const created = await call<ReadAloudJob>(owner, 'POST', `/books/${book.bookId}/read-aloud-jobs`, { language: 'en', output: 'sync_only' });
      await waitForJob(created.body.id, (job) => job.status === 'awaiting_review');
      expect(await syncStatus(owner, book)).toMatchObject({ state: 'unavailable', source: null });
      expect((await call(owner, 'POST', `/read-aloud-jobs/${created.body.id}/publish`)).status).toBeLessThan(300);
      await waitForJob(created.body.id, (job) => job.status === 'completed_with_warnings');
      expect(await syncStatus(owner, book)).toMatchObject({ state: 'enabled', source: 'alignment' });
    });
  });

  it('explains up front when the library is not mounted in the worker', async () => {
    const book = await writeBook();
    worker.libraryRoots = ['/somewhere/else'];
    try {
      await waitForCondition(async () => {
        const capability = await call<ReadAloudCapability>(owner, 'GET', `/books/${book.bookId}/read-aloud`);
        expect(capability.body.reason).toBe('library_not_mounted');
      }, 20_000);
      const created = await call(owner, 'POST', `/books/${book.bookId}/read-aloud-jobs`, { epubFileId: book.epubFileId, language: 'en' });
      expect(created.status).toBe(400);
    } finally {
      worker.libraryRoots = [ctx.fixture.booksPath];
    }
  });

  it('queues a selection with saved highlighting and a fallback only for books without a language', async () => {
    worker.outcome = 'aligned';
    const fallback = await writeBook();
    const supported = await writeBook();
    const unsupported = await writeBook();
    const epubOnly = await createEpubFixture(library.folderPath, `${randomUUID()}/No Audio/Title.epub`, { title: 'No audio' });
    await triggerAndWaitForLibraryScan(ctx, library.libraryId);
    const missingAudio = await locateBookByAbsolutePath(ctx, epubOnly);
    for (const [bookId, language] of [
      [fallback.bookId, null],
      [supported.bookId, 'French'],
      [unsupported.bookId, 'ko'],
    ] as const) {
      await ctx.db
        .insert(schema.bookMetadata)
        .values({ bookId, language })
        .onConflictDoUpdate({ target: schema.bookMetadata.bookId, set: { language } });
    }
    const prefs = '/user-preferences/read-aloud';
    expect((await call(owner, 'PUT', prefs, { settings: { defaultGranularity: 'word' } })).status).toBe(204);
    expect((await call(owner, 'PUT', prefs, { settings: { defaultLanguage: 'de' } })).status).toBe(204);
    expect((await call(owner, 'GET', prefs)).body).toEqual({ settings: { defaultLanguage: 'de', defaultGranularity: 'word' } });

    const url = '/books/generation/read-aloud';
    const selection = { bookIds: [fallback.bookId, supported.bookId, unsupported.bookId, missingAudio.bookId, fallback.bookId] };
    expect((await call(owner, 'POST', url, { ...selection, replaceFileId: fallback.epubFileId })).status).toBe(400);
    const submitted = await call<BookGenerationRun>(owner, 'POST', url, selection);
    expect(submitted.status).toBe(202);
    const resultUrl = `/books/generation/${submitted.body.id}`;
    expect((await call(other, 'GET', resultUrl)).status).toBe(404);
    await waitForCondition(async () => {
      expect((await call<BookGenerationRun>(owner, 'GET', resultUrl)).body).toMatchObject({
        status: 'completed',
        total: 4,
        queued: 2,
        skipped: 2,
        failed: 0,
        issues: [
          { bookId: unsupported.bookId, reason: 'unsupported_language' },
          { bookId: missingAudio.bookId, reason: 'no_audiobook' },
        ],
      });
    }, 30_000);

    const rows = await ctx.db.select().from(schema.readAloudJobs).where(inArray(schema.readAloudJobs.bookId, selection.bookIds));
    expect(rows).toHaveLength(2);
    expect((await call<ReadAloudJob>(owner, 'GET', `/read-aloud-jobs/${rows[0]!.id}`)).status).toBe(200);
    expect(rows.find((row) => row.bookId === fallback.bookId)).toMatchObject({ input: { language: 'de', granularity: 'word', replaceFileId: null } });
    expect(rows.find((row) => row.bookId === supported.bookId)).toMatchObject({
      input: { language: 'fr', granularity: 'word', replaceFileId: null },
    });

    const repeat = await call<BookGenerationRun>(owner, 'POST', url, { bookIds: [fallback.bookId] });
    expect(repeat.status).toBe(202);
    await waitForCondition(async () => {
      expect((await call<BookGenerationRun>(owner, 'GET', `/books/generation/${repeat.body.id}`)).body).toMatchObject({
        status: 'completed',
        queued: 0,
        skipped: 1,
        failed: 0,
      });
    }, 30_000);
  });
});

function restore(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}
