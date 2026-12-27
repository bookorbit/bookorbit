import 'reflect-metadata';
import { BadRequestException, ConflictException, ForbiddenException, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { Permission, READ_ALOUD_LANGUAGES, READ_ALOUD_MAX_AUDIO_FILES, READ_ALOUD_QUARTZNET_LANGUAGES } from '@bookorbit/types';

import { FORBIDDEN_PERMISSION_KEY } from '../../common/decorators/forbid-permission.decorator';
import { PERMISSION_KEY } from '../../common/decorators/require-permission.decorator';
import { GeneratedFileError } from '../upload/generated-book-file.service';
import { CreateReadAloudJobDto } from './dto/create-read-aloud-job.dto';
import { ResyncReadAloudJobDto } from './dto/resync-read-aloud-job.dto';
import { ReadAloudController } from './read-aloud.controller';
import { classifyReadAloudError, ReadAloudJobError } from './read-aloud-errors';
import { ReadAloudPresenter } from './read-aloud-presenter.service';
import { ReadAloudService } from './read-aloud.service';
import { ADMIN, bookDetail, COVERAGE, DELETER, JOB_ID, jobRow, okHealth, OTHER, OWNER, REPORT_TOTALS, sourceFiles } from './test-helpers';

function makeService(
  options: {
    book?: ReturnType<typeof bookDetail>;
    health?: unknown;
    organizationMode?: string;
    allowedFormats?: string[];
    folderPath?: string;
    readOnly?: boolean;
  } = {},
) {
  const jobs = {
    findActiveForBook: vi.fn().mockResolvedValue(null),
    findLatestFinishedForViewer: vi.fn().mockResolvedValue(null),
    findReadAlongFiles: vi.fn().mockResolvedValue([]),
    findBookPlacement: vi
      .fn()
      .mockResolvedValue({ folderPath: options.folderPath ?? '/library/novel', allowedFormats: options.allowedFormats ?? ['epub', 'mp3'] }),
    findSourceFiles: vi.fn().mockResolvedValue(sourceFiles()),
    findById: vi.fn().mockResolvedValue(jobRow()),
    findRequesterName: vi.fn().mockResolvedValue('Owner'),
    findReportChapters: vi.fn().mockResolvedValue(null),
    queuePositions: vi.fn().mockImplementation((ids: string[]) => Promise.resolve(new Map(ids.map((id) => [id, 0])))),
    pause: vi.fn(),
    resume: vi.fn(),
    moveToTop: vi.fn(),
    prioritize: vi.fn(),
    create: vi
      .fn()
      .mockImplementation((values: { input: unknown; replaceFileId: number | null }) =>
        Promise.resolve(jobRow({ input: values.input as never, replaceFileId: values.replaceFileId })),
      ),
    createForBatch: vi
      .fn()
      .mockImplementation((_id: string, values: { input: unknown; replaceFileId: number | null }) =>
        Promise.resolve(jobRow({ input: values.input as never, replaceFileId: values.replaceFileId })),
      ),
    requestCancellation: vi.fn(),
    claimForPublishing: vi.fn(),
    complete: vi.fn(),
    fail: vi.fn(),
    retry: vi.fn(),
    resync: vi.fn(),
    dismiss: vi.fn(),
  };
  const worker = {
    healthState: vi.fn().mockResolvedValue(options.health ?? okHealth()),
    lastKnownHealthState: vi.fn().mockResolvedValue(options.health ?? okHealth()),
    cancel: vi.fn().mockResolvedValue(undefined),
  };
  const books = { getDetail: vi.fn().mockResolvedValue(options.book ?? bookDetail()), verifyBookAccess: vi.fn().mockResolvedValue(undefined) };
  const users = { findByIdWithPermissions: vi.fn().mockResolvedValue(OWNER) };
  const libraries = {
    findOne: vi.fn().mockResolvedValue({ organizationMode: options.organizationMode ?? 'book_per_folder', readOnly: options.readOnly ?? false }),
  };
  const activity = { record: vi.fn().mockResolvedValue(undefined), list: vi.fn().mockResolvedValue([]) };
  const notifier = { pushUpdate: vi.fn().mockResolvedValue(undefined), notify: vi.fn().mockResolvedValue(undefined), jobsChanged: vi.fn() };
  const publisher = {
    withHeartbeat: vi.fn().mockImplementation((_id: string, fn: () => Promise<unknown>) => fn()),
    validate: vi
      .fn()
      .mockResolvedValue({ report: REPORT_TOTALS, coverage: COVERAGE, warnings: [], requiresReview: false, outputBytes: 10, sourceTracks: null }),
    publish: vi.fn().mockResolvedValue(555),
  };
  const workspace = {
    dir: vi.fn((id: string) => `/data/read-aloud/jobs/${id}`),
    remove: vi.fn().mockResolvedValue(undefined),
    readReport: vi.fn().mockResolvedValue(null),
  };
  const alignments = { findForBook: vi.fn().mockResolvedValue([]) };
  const presenter = new ReadAloudPresenter(jobs as never);
  const service = new ReadAloudService(
    jobs as never,
    worker as never,
    books as never,
    users as never,
    libraries as never,
    presenter,
    activity as never,
    notifier as never,
    publisher as never,
    workspace as never,
    alignments as never,
  );
  return { service, jobs, worker, books, activity, notifier, publisher, workspace, alignments };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

/** A book split into more audio files than one job takes. */
function oversplitBook() {
  const epub = bookDetail().files[0]!;
  const tracks = Array.from({ length: READ_ALOUD_MAX_AUDIO_FILES + 1 }, (_, index) => ({
    id: 1_000 + index,
    role: 'content',
    format: 'mp3',
    filename: `${index}.mp3`,
    absolutePath: `/library/novel/${index}.mp3`,
    sizeBytes: 10,
    durationSeconds: 1,
  }));
  return bookDetail({ files: [epub, ...tracks] });
}

describe('read-aloud HTTP contract', () => {
  it('requires the dedicated permission and the demo restriction on every endpoint', () => {
    expect(Reflect.getMetadata(PERMISSION_KEY, ReadAloudController)).toBe(Permission.LibraryGenerateReadAloud);
    expect(Reflect.getMetadata(FORBIDDEN_PERMISSION_KEY, ReadAloudController)).toEqual({
      permission: Permission.DemoRestricted,
      message: 'Demo-restricted account cannot generate read-aloud books',
    });
  });

  it('validates the create body', async () => {
    const empty = await validate(plainToInstance(CreateReadAloudJobDto, { epubFileId: 101, audioFileIds: [] }));
    expect(empty.some((error) => error.property === 'audioFileIds')).toBe(true);
    const bad = await validate(
      plainToInstance(CreateReadAloudJobDto, {
        audioFileIds: Array.from({ length: READ_ALOUD_MAX_AUDIO_FILES + 1 }, (_, index) => index + 1),
        language: '../en',
        replaceFileId: -1,
      }),
    );
    expect(bad.map((error) => error.property)).toEqual(expect.arrayContaining(['audioFileIds', 'language', 'replaceFileId']));
    expect(await validate(plainToInstance(CreateReadAloudJobDto, { output: 'sync_only' }))).toEqual([]);
    expect(await validate(plainToInstance(CreateReadAloudJobDto, { output: 'audio_only' }))).toHaveLength(1);
  });

  it('accepts only known chapter decisions for a re-sync', async () => {
    const ok = await validate(plainToInstance(ResyncReadAloudJobDto, { decisions: { chapters: { 'OEBPS/c1.xhtml': 'excluded' }, audio: [] } }));
    expect(ok).toEqual([]);
    const bad = await validate(plainToInstance(ResyncReadAloudJobDto, { decisions: { chapters: { 'OEBPS/c1.xhtml': 'maybe' } } }));
    expect(bad).not.toEqual([]);
  });
});

describe('ReadAloudService.capability', () => {
  it('is eligible for a plain EPUB with audio in a mounted library', async () => {
    const { service } = makeService();
    const capability = await service.capability(12, OWNER);
    expect(capability).toMatchObject({
      workerConfigured: true,
      workerAvailable: true,
      workerDevice: 'cpu',
      workerFreeBytes: 1e12,
      eligible: true,
      reason: null,
    });
    expect(capability.epubFiles.map((file) => file.id)).toEqual([101]);
    expect(capability.audioFiles.map((file) => file.id)).toEqual([102]);
  });

  it.each([
    [{ health: { state: 'not_configured' } }, 'worker_not_configured'],
    [{ health: { state: 'unreachable' } }, 'worker_unavailable'],
    [{ health: { state: 'incompatible', health: okHealth().health } }, 'worker_incompatible'],
    [{ organizationMode: 'book_per_file' }, 'single_file_library'],
    [{ allowedFormats: ['mp3'] }, 'epub_not_allowed'],
    [{ folderPath: '/elsewhere/novel' }, 'library_not_mounted'],
    [{ book: bookDetail({ status: 'missing' }) }, 'book_missing'],
  ])('reports %j as %s', async (options, reason) => {
    const { service } = makeService(options as never);
    const capability = await service.capability(12, OWNER);
    expect(capability.reason).toBe(reason);
    expect(capability.eligible).toBe(false);
  });

  it('offers the MMS languages only when the worker runs MMS', async () => {
    const quartznetOnly = await makeService().service.capability(12, OWNER);
    expect(quartznetOnly.supportedLanguages.sort()).toEqual([...READ_ALOUD_QUARTZNET_LANGUAGES].sort());

    const withMms = await makeService({ health: okHealth({ models: ['quartznet15x5', 'mms'] }) }).service.capability(12, OWNER);
    expect(withMms.supportedLanguages).toEqual([...READ_ALOUD_LANGUAGES]);
    expect(withMms.supportedLanguages).toContain('nl');

    const mmsOnly = await makeService({ health: okHealth({ models: ['mms'] }) }).service.capability(12, OWNER);
    expect(mmsOnly.supportedLanguages).toContain('nl');
    expect(mmsOnly.supportedLanguages).not.toContain('en');
  });

  it('offers only the QuartzNet languages while the worker has not answered', async () => {
    const capability = await makeService({ health: { state: 'unreachable' } }).service.capability(12, OWNER);
    expect(capability.supportedLanguages.sort()).toEqual([...READ_ALOUD_QUARTZNET_LANGUAGES].sort());
  });

  it('says up front when the audiobook has more files than a job takes', async () => {
    const { service } = makeService({ book: oversplitBook() });
    await expect(service.capability(12, OWNER)).resolves.toMatchObject({ eligible: false, reason: 'too_many_audio_files' });
  });

  it('treats an empty format list as allowing EPUB', async () => {
    const { service } = makeService({ allowedFormats: [] });
    await expect(service.capability(12, OWNER)).resolves.toMatchObject({ eligible: true });
  });

  it('marks existing read-alongs and shows the active job to anyone with access', async () => {
    const { service, jobs } = makeService();
    jobs.findReadAlongFiles.mockResolvedValue([{ fileId: 300, filename: 'novel.readaloud.epub', sizeBytes: 9, generatedByJobId: JOB_ID }]);
    jobs.findActiveForBook.mockResolvedValue(jobRow({ status: 'processing', stage: 'aligning' }));
    const capability = await service.capability(12, OTHER);
    expect(capability.reason).toBe('job_active');
    expect(capability.existingReadAlongs).toEqual([{ fileId: 300, filename: 'novel.readaloud.epub', sizeBytes: 9, generatedByJobId: JOB_ID }]);
    expect(capability.latestJob).toMatchObject({ status: 'processing', canManage: false, requestedBy: { id: OWNER.id, name: 'Owner' } });
    expect(jobs.findLatestFinishedForViewer).not.toHaveBeenCalled();
  });
});

describe('ReadAloudService.capability for progress sync only', () => {
  it.each([
    ['is read-only', { readOnly: true }, 'library_read_only'],
    ['takes no EPUB uploads', { allowedFormats: ['mp3'] }, 'epub_not_allowed'],
  ])('allows it in a library that %s, where a read-along is refused', async (_, options, reason) => {
    const capability = await makeService(options).service.capability(12, OWNER);
    expect(capability).toMatchObject({ eligible: false, reason, syncOnly: { eligible: true, reason: null } });
  });

  it.each([
    [{ health: { state: 'not_configured' } }, 'worker_not_configured'],
    [{ organizationMode: 'book_per_file' }, 'single_file_library'],
    [{ folderPath: '/elsewhere/novel' }, 'library_not_mounted'],
  ])('refuses it like a read-along for %j', async (options, reason) => {
    const capability = await makeService(options as never).service.capability(12, OWNER);
    expect(capability.syncOnly).toEqual({ eligible: false, reason });
  });

  it('says when the timings in use were saved, and nothing of stale ones', async () => {
    const { service, jobs, alignments } = makeService({ health: okHealth({ omitsAudio: true }) });
    const stale = { current: false, createdAt: new Date('2026-05-01T00:00:00Z') };
    alignments.findForBook.mockResolvedValue([stale, { current: true, createdAt: new Date('2026-04-01T00:00:00Z') }]);
    await expect(service.capability(12, OWNER)).resolves.toMatchObject({ workerOmitsAudio: true, alignedAt: '2026-04-01T00:00:00.000Z' });
    expect(jobs.findSourceFiles).toHaveBeenCalledWith(12, [101, 102]);
    alignments.findForBook.mockResolvedValue([stale]);
    await expect(service.capability(12, OWNER)).resolves.toMatchObject({ alignedAt: null });
  });
});

describe('ReadAloudService.create for progress sync only', () => {
  const create = (t: ReturnType<typeof makeService>, dto: Partial<CreateReadAloudJobDto> = {}, user = OWNER) =>
    t.service.create(12, Object.assign(new CreateReadAloudJobDto(), { output: 'sync_only', ...dto }), user);

  it('starts one in a library a read-along may not be added to, always by the sentence', async () => {
    const t = makeService({ readOnly: true, allowedFormats: ['mp3'] });
    await expect(create(t, { granularity: 'word' })).resolves.toMatchObject({ input: { output: 'sync_only', granularity: 'sentence' } });
    expect(t.jobs.create).toHaveBeenCalledWith(
      expect.objectContaining({ replaceFileId: null, input: expect.objectContaining({ output: 'sync_only', granularity: 'sentence' }) }),
    );
    await expect(t.service.create(12, new CreateReadAloudJobDto(), OWNER)).rejects.toThrow();
  });

  it('refuses a file to replace, having none to put in its place', async () => {
    const t = makeService();
    t.jobs.findReadAlongFiles.mockResolvedValue([{ fileId: 300, filename: 'x', sizeBytes: 1, generatedByJobId: null }]);
    await expect(create(t, { replaceFileId: 300 }, DELETER)).rejects.toThrow(BadRequestException);
    expect(t.jobs.create).not.toHaveBeenCalled();
  });

  it.each([
    ['EPUB has no hash', 101, { fileHash: null }],
    ['audio has no hash', 102, { fileHash: null }],
    ['audio has no length', 102, { durationSeconds: null }],
  ])('refuses up front when the %s, since its timings could never be used', async (_, id, change) => {
    const t = makeService();
    t.jobs.findSourceFiles.mockResolvedValue(sourceFiles().map((file) => (file.id === id ? { ...file, ...change } : file)));
    await expect(create(t)).rejects.toThrow('Rescan the library');
    await expect(t.service.create(12, new CreateReadAloudJobDto(), OWNER)).resolves.toBeDefined();
  });

  it('asks the worker to leave the narration out, and only then', async () => {
    const { service } = makeService();
    const syncOnly = await service.resolveProcessingContext(jobRow({ input: { ...jobRow().input, output: 'sync_only' } }));
    expect(syncOnly.request.omitAudio).toBe(true);
    expect((await service.resolveProcessingContext(jobRow())).request).not.toHaveProperty('omitAudio');
  });

  it('completes a reviewed job without a file', async () => {
    const { service, jobs, publisher } = makeService();
    const row = jobRow({ status: 'processing', stage: 'publishing', input: { ...jobRow().input, output: 'sync_only' } });
    jobs.claimForPublishing.mockResolvedValue(row);
    publisher.publish.mockResolvedValue(null);
    await service.publish(JOB_ID, OWNER);
    await flush();
    expect(jobs.complete).toHaveBeenCalledWith(JOB_ID, null, REPORT_TOTALS, [], COVERAGE, null);
    expect(jobs.fail).not.toHaveBeenCalled();
  });
});

describe('ReadAloudService.create', () => {
  it('defaults to one encoding but accepts an explicitly selected alternate source', async () => {
    const [epub, mp3] = sourceFiles();
    const opus = { ...mp3!, id: 103, format: 'opus', absolutePath: '/library/novel/01.opus', filename: '01.opus' };
    const { service, jobs } = makeService({ book: bookDetail({ files: [epub, opus, mp3] }) });
    expect((await service.capability(12, OWNER)).audioFiles.map((file) => file.id)).toEqual([102]);
    await service.create(12, new CreateReadAloudJobDto(), OWNER);
    expect(jobs.findSourceFiles).toHaveBeenCalledWith(12, [101, 102]);
    jobs.findSourceFiles.mockResolvedValue([epub, opus]);
    await service.create(12, Object.assign(new CreateReadAloudJobDto(), { audioFileIds: [103] }), OWNER);
    expect(jobs.findSourceFiles).toHaveBeenLastCalledWith(12, [101, 103]);
  });

  it('stores the listening order, source hashes, and replace target', async () => {
    const { service, jobs } = makeService();
    jobs.findReadAlongFiles.mockResolvedValue([{ fileId: 300, filename: 'x', sizeBytes: 1, generatedByJobId: null }]);
    const job = await service.create(
      12,
      Object.assign(new CreateReadAloudJobDto(), { epubFileId: 101, audioFileIds: [102], language: 'en-US', replaceFileId: 300 }),
      DELETER,
    );

    expect(job).toMatchObject({ status: 'queued', canManage: true, input: { replaceFileId: 300 } });
    expect(jobs.create).toHaveBeenCalledWith({
      bookId: 12,
      requestedByUserId: OWNER.id,
      replaceFileId: 300,
      input: {
        epubFileId: 101,
        audioFileIds: [102],
        language: 'en-US',
        granularity: 'sentence',
        sourceBytes: 7_000,
        replaceFileId: 300,
        output: 'read_along',
        sourceHashes: { '101': 'epub-hash', '102': 'audio-hash' },
      },
    });
  });

  it('refuses a default selection with more audio files than a job takes', async () => {
    const { service, jobs } = makeService({ book: oversplitBook() });
    await expect(service.create(12, Object.assign(new CreateReadAloudJobDto(), { epubFileId: 101, language: 'en' }), OWNER)).rejects.toThrow(
      BadRequestException,
    );
    expect(jobs.create).not.toHaveBeenCalled();
  });

  it('refuses to replace a read-along without permission to delete books', async () => {
    const { service, jobs } = makeService();
    jobs.findReadAlongFiles.mockResolvedValue([{ fileId: 300, filename: 'x', sizeBytes: 1, generatedByJobId: null }]);
    await expect(
      service.create(12, Object.assign(new CreateReadAloudJobDto(), { epubFileId: 101, audioFileIds: [102], replaceFileId: 300 }), OWNER),
    ).rejects.toThrow(ForbiddenException);
    expect(jobs.create).not.toHaveBeenCalled();
  });

  it('rejects a replace target that is not a read-along on the book', async () => {
    const { service, jobs } = makeService();
    await expect(service.create(12, Object.assign(new CreateReadAloudJobDto(), { replaceFileId: 999 }), DELETER)).rejects.toThrow(
      BadRequestException,
    );
    expect(jobs.create).not.toHaveBeenCalled();
  });

  it('reads a book language stated as a name when the request names none', async () => {
    const { service, jobs } = makeService({ book: bookDetail({ language: 'English' }) });
    await service.create(12, Object.assign(new CreateReadAloudJobDto(), { epubFileId: 101, audioFileIds: [102] }), OWNER);

    expect(jobs.create).toHaveBeenCalledWith(expect.objectContaining({ input: expect.objectContaining({ language: 'en' }) }));
  });

  it('accepts a language without a QuartzNet model when the worker runs MMS', async () => {
    const { service, jobs } = makeService({ book: bookDetail({ language: 'nl-NL' }), health: okHealth({ models: ['quartznet15x5', 'mms'] }) });
    await service.create(12, new CreateReadAloudJobDto(), OWNER);

    expect(jobs.create).toHaveBeenCalledWith(expect.objectContaining({ input: expect.objectContaining({ language: 'nl' }) }));
  });

  it('refuses a language no model on the worker covers', async () => {
    const mms = okHealth({ models: ['quartznet15x5', 'mms'] });
    await expect(
      makeService({ book: bookDetail({ language: 'gd' }), health: mms }).service.create(12, new CreateReadAloudJobDto(), OWNER),
    ).rejects.toThrow(BadRequestException);
  });

  it('refuses unsupported languages, unmounted libraries, and an unavailable worker', async () => {
    await expect(makeService({ book: bookDetail({ language: 'nl-NL' }) }).service.create(12, new CreateReadAloudJobDto(), OWNER)).rejects.toThrow(
      BadRequestException,
    );
    await expect(makeService({ folderPath: '/other' }).service.create(12, new CreateReadAloudJobDto(), OWNER)).rejects.toThrow(BadRequestException);
    await expect(makeService({ health: { state: 'unreachable' } }).service.create(12, new CreateReadAloudJobDto(), OWNER)).rejects.toThrow(
      ServiceUnavailableException,
    );
  });

  it('reports a conflict when another job is already active', async () => {
    const { service, jobs } = makeService();
    jobs.create.mockResolvedValue(null);
    await expect(service.create(12, new CreateReadAloudJobDto(), OWNER)).rejects.toThrow(ConflictException);
  });
});

describe('ReadAloudService job actions', () => {
  it.each(['cancel', 'publish', 'retry', 'dismiss'] as const)('lets only the requester or a superuser %s', async (action) => {
    const { service } = makeService();
    await expect(service[action](JOB_ID, OTHER)).rejects.toThrow(ForbiddenException);
  });

  it('lets a superuser act on anyone’s job', async () => {
    const { service, jobs } = makeService();
    jobs.dismiss.mockResolvedValue(jobRow({ status: 'failed', dismissedAt: new Date() }));
    await expect(service.dismiss(JOB_ID, ADMIN)).resolves.toMatchObject({ canManage: true });
  });

  it('removes the work at once when a queued or review job is cancelled', async () => {
    const { service, jobs, workspace, worker } = makeService();
    jobs.findById.mockResolvedValue(jobRow({ status: 'awaiting_review' }));
    jobs.requestCancellation.mockResolvedValue(jobRow({ status: 'cancelled', cancelRequested: true, errorCode: 'discarded' }));
    await service.cancel(JOB_ID, OWNER);
    expect(workspace.remove).toHaveBeenCalledWith(JOB_ID);
    expect(worker.cancel).not.toHaveBeenCalled();
  });

  it('asks the worker to stop a processing job and reports it as stopping', async () => {
    const { service, jobs, workspace, worker } = makeService();
    jobs.findById.mockResolvedValue(jobRow({ status: 'processing', stage: 'generating_emissions' }));
    jobs.requestCancellation.mockResolvedValue(
      jobRow({ status: 'processing', stage: 'generating_emissions', cancelRequested: true, errorCode: 'cancelled' }),
    );
    const job = await service.cancel(JOB_ID, OWNER);
    expect(worker.cancel).toHaveBeenCalledWith(JOB_ID);
    expect(workspace.remove).not.toHaveBeenCalled();
    expect(job).toMatchObject({ status: 'processing', cancelRequested: true });
  });

  it('refuses to cancel a job whose file is already being added to the book', async () => {
    const { service, jobs, worker, activity, notifier, workspace } = makeService();
    jobs.findById.mockResolvedValue(jobRow({ status: 'processing', stage: 'publishing' }));
    jobs.requestCancellation.mockResolvedValue(null);

    await expect(service.cancel(JOB_ID, OWNER)).rejects.toThrow(ConflictException);
    expect(worker.cancel).not.toHaveBeenCalled();
    expect(workspace.remove).not.toHaveBeenCalled();
    expect(activity.record).not.toHaveBeenCalled();
    expect(notifier.pushUpdate).not.toHaveBeenCalled();
  });

  it('refuses to cancel an approved job that a restart put back in the queue, since its file may be in the library', async () => {
    const { service, jobs, worker } = makeService();
    jobs.findById.mockResolvedValue(jobRow({ status: 'queued', stage: 'queued', publishApproved: true }));
    jobs.requestCancellation.mockResolvedValue(null);

    await expect(service.cancel(JOB_ID, OWNER)).rejects.toThrow(ConflictException);
    expect(worker.cancel).not.toHaveBeenCalled();
  });

  it('answers with the job as it now is when it finished before the cancel landed', async () => {
    const { service, jobs, worker, activity } = makeService();
    jobs.findById
      .mockResolvedValueOnce(jobRow({ status: 'processing', stage: 'aligning' }))
      .mockResolvedValueOnce(jobRow({ status: 'completed', stage: 'completed', outputFileId: 555 }));
    jobs.requestCancellation.mockResolvedValue(null);

    await expect(service.cancel(JOB_ID, OWNER)).resolves.toMatchObject({ status: 'completed', outputFileId: 555, cancelRequested: false });
    expect(worker.cancel).not.toHaveBeenCalled();
    expect(activity.record).not.toHaveBeenCalled();
  });

  it('logs, rather than leaks, a publish failure it cannot record', async () => {
    const { service, jobs, publisher } = makeService();
    const errors = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      jobs.claimForPublishing.mockResolvedValue(jobRow({ status: 'processing', stage: 'publishing' }));
      publisher.publish.mockRejectedValue(new Error('disk on fire'));
      jobs.fail.mockRejectedValue(new Error('database is down'));
      await expect(service.publish(JOB_ID, OWNER)).resolves.toMatchObject({ stage: 'publishing' });
      await flush();
      await flush();

      expect(errors).toHaveBeenCalledWith(expect.stringMatching(/^\[read_aloud\.publish\] \[fail\] jobId=.* error="database is down"/));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
      errors.mockRestore();
    }
  });

  it('publishes in the background and completes the job', async () => {
    const { service, jobs, publisher, notifier, workspace } = makeService();
    jobs.claimForPublishing.mockResolvedValue(jobRow({ status: 'processing', stage: 'publishing' }));
    jobs.complete.mockResolvedValue(jobRow({ status: 'completed', stage: 'completed', outputFileId: 555 }));
    const job = await service.publish(JOB_ID, OWNER);
    expect(job.stage).toBe('publishing');
    await flush();
    expect(publisher.publish).toHaveBeenCalled();
    expect(jobs.complete).toHaveBeenCalledWith(JOB_ID, 555, REPORT_TOTALS, [], COVERAGE, null);
    expect(workspace.remove).toHaveBeenCalledWith(JOB_ID);
    expect(notifier.notify).toHaveBeenCalledWith(expect.objectContaining({ status: 'completed' }), 'ready');
  });

  it('keeps the work and a retry window when publishing fails', async () => {
    const { service, jobs, publisher, workspace, notifier } = makeService();
    jobs.claimForPublishing.mockResolvedValue(jobRow({ status: 'processing', stage: 'publishing' }));
    publisher.publish.mockRejectedValue(new Error('disk on fire'));
    jobs.fail.mockResolvedValue(jobRow({ status: 'failed', errorCode: 'publication_failed' }));
    await service.publish(JOB_ID, OWNER);
    await flush();
    expect(jobs.fail).toHaveBeenCalledWith(JOB_ID, 'publication_failed', 'disk on fire', expect.any(Date));
    expect(workspace.remove).not.toHaveBeenCalled();
    expect(notifier.notify).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed' }), 'failed');
  });

  it('records why publishing from review failed with the same codes as automatic publishing', async () => {
    const { service, jobs, publisher, activity } = makeService();
    jobs.claimForPublishing.mockResolvedValue(jobRow({ status: 'processing', stage: 'publishing' }));
    publisher.publish.mockRejectedValue(new GeneratedFileError('insufficient_storage', 'Not enough free space in the library folder'));
    jobs.fail.mockResolvedValue(jobRow({ status: 'failed', errorCode: 'insufficient_storage' }));
    await service.publish(JOB_ID, OWNER);
    await flush();
    expect(jobs.fail).toHaveBeenCalledWith(JOB_ID, 'insufficient_storage', expect.any(String), expect.any(Date));
    // The raw message can carry SQL or server paths, and anyone who can see the book reads the log.
    expect(activity.record).toHaveBeenCalledWith(JOB_ID, 'error', 'publishing', 'insufficient_storage');

    jobs.fail.mockClear();
    publisher.validate.mockRejectedValue(new ReadAloudJobError('invalid_output', 'The generated EPUB could not be read'));
    jobs.claimForPublishing.mockResolvedValue(jobRow({ status: 'processing', stage: 'publishing' }));
    await service.publish(JOB_ID, OWNER);
    await flush();
    expect(jobs.fail).toHaveBeenCalledWith(JOB_ID, 'invalid_output', expect.any(String), expect.any(Date));
  });

  it('refuses to publish a job that is no longer awaiting review', async () => {
    const { service, jobs } = makeService();
    jobs.claimForPublishing.mockResolvedValue(null);
    await expect(service.publish(JOB_ID, OWNER)).rejects.toThrow(ConflictException);
  });

  it('re-syncs with the full decisions and resumes from alignment', async () => {
    const { service, jobs } = makeService();
    jobs.resync.mockResolvedValue(jobRow({ status: 'queued', resumeFrom: 'aligning' }));
    const dto = plainToInstance(ResyncReadAloudJobDto, { decisions: { chapters: { 'OEBPS/c1.xhtml': 'excluded' } } });
    await service.resync(JOB_ID, dto, OWNER);
    expect(jobs.resync).toHaveBeenCalledWith(JOB_ID, { chapters: { 'OEBPS/c1.xhtml': 'excluded' }, audio: [] }, 'aligning');
  });

  it('serves the stored chapter report after the work folder is gone', async () => {
    const { service, jobs, workspace } = makeService();
    const stored = [
      {
        index: 0,
        href: 'c1.xhtml',
        title: 'Chapter 1',
        zone: 'body' as const,
        status: 'aligned' as const,
        decision: null,
        sentenceCount: 100,
        matchedSentenceCount: 99,
        interpolatedSentenceCount: 0,
        droppedSentenceCount: 0,
        matchedSeconds: 590,
        score: null,
        preview: null,
        firstMatch: null,
        lastMatch: null,
        outsideNarration: false,
      },
    ];
    jobs.findById.mockResolvedValue(jobRow({ status: 'completed', report: REPORT_TOTALS, coverage: COVERAGE }));
    jobs.findReportChapters.mockResolvedValue(stored);
    await expect(service.report(JOB_ID, OWNER)).resolves.toEqual({ jobId: JOB_ID, totals: REPORT_TOTALS, coverage: COVERAGE, chapters: stored });
    expect(workspace.readReport).not.toHaveBeenCalled();
  });

  it('falls back to the work folder for a job validated before reports were stored', async () => {
    const { service, jobs, workspace } = makeService();
    jobs.findById.mockResolvedValue(jobRow({ status: 'awaiting_review', report: REPORT_TOTALS }));
    workspace.readReport.mockResolvedValue(JSON.stringify({ totals: REPORT_TOTALS, spine: [{ href: 'c1.xhtml', status: 'not-found' }] }));
    const report = await service.report(JOB_ID, OWNER);
    expect(report.chapters).toHaveLength(1);

    jobs.findById.mockResolvedValue(jobRow({ status: 'completed', report: REPORT_TOTALS }));
    await expect(service.report(JOB_ID, OWNER)).resolves.toMatchObject({ totals: REPORT_TOTALS, coverage: null, chapters: [] });
  });
});

describe('ReadAloudService queue controls', () => {
  it('pauses a queued job, keeping it queued with no place in line', async () => {
    const { service, jobs, notifier, activity } = makeService();
    jobs.pause.mockResolvedValue(jobRow({ pausedAt: new Date('2026-01-02T00:00:00Z') }));
    const job = await service.pause(JOB_ID, OWNER);
    expect(job).toMatchObject({ status: 'queued', queuePosition: null, pausedAt: '2026-01-02T00:00:00.000Z' });
    expect(jobs.queuePositions).not.toHaveBeenCalled();
    expect(activity.record).toHaveBeenCalledWith(JOB_ID, 'info', 'queued', 'paused');
    expect(notifier.pushUpdate).toHaveBeenCalled();
  });

  it('refuses to pause a job the worker has already picked up', async () => {
    const { service, jobs, worker } = makeService();
    worker.healthState.mockResolvedValue(okHealth({ activeJobId: JOB_ID }));
    await expect(service.pause(JOB_ID, OWNER)).rejects.toBeInstanceOf(ConflictException);
    expect(jobs.pause).not.toHaveBeenCalled();
  });

  it('refuses to pause a job that left the queue, and lets only its requester pause it', async () => {
    const { service, jobs } = makeService();
    jobs.findById.mockResolvedValue(jobRow({ status: 'processing' }));
    await expect(service.pause(JOB_ID, OWNER)).rejects.toBeInstanceOf(ConflictException);
    jobs.findById.mockResolvedValue(jobRow());
    await expect(service.pause(JOB_ID, OTHER)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('resumes a paused job, and leaves one that is not paused as it is', async () => {
    const { service, jobs, activity } = makeService();
    jobs.findById.mockResolvedValue(jobRow({ pausedAt: new Date() }));
    jobs.resume.mockResolvedValue(jobRow());
    await expect(service.resume(JOB_ID, OWNER)).resolves.toMatchObject({ pausedAt: null, queuePosition: 0 });
    expect(activity.record).toHaveBeenCalledWith(JOB_ID, 'info', 'queued', 'resumed');
    jobs.resume.mockResolvedValue(null);
    activity.record.mockClear();
    await service.resume(JOB_ID, OWNER);
    expect(activity.record).not.toHaveBeenCalled();
  });

  it('lets only a manager move a job ahead of everyone, without needing the book', async () => {
    const { service, jobs, books } = makeService();
    const manager = { ...OTHER, permissions: [Permission.ManageAppSettings] } as typeof OTHER;
    jobs.prioritize.mockResolvedValue(jobRow({ priority: 1 }));
    await expect(service.prioritize(JOB_ID, OWNER)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.prioritize(JOB_ID, manager)).resolves.toMatchObject({ priority: 1 });
    expect(books.verifyBookAccess).not.toHaveBeenCalled();
    jobs.prioritize.mockResolvedValue(null);
    await expect(service.prioritize(JOB_ID, manager)).rejects.toBeInstanceOf(ConflictException);
  });

  it("moves a job to the front of its requester's own jobs", async () => {
    const { service, jobs } = makeService();
    jobs.moveToTop.mockResolvedValue(jobRow({ userOrder: 0 }));
    await expect(service.moveToTop(JOB_ID, OWNER)).resolves.toMatchObject({ userOrder: 0 });
    await expect(service.moveToTop(JOB_ID, OTHER)).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('ReadAloudService.resolveProcessingContext', () => {
  it('builds the worker request from the stored selection', async () => {
    const { service } = makeService();
    const context = await service.resolveProcessingContext(jobRow({ resumeFrom: 'aligning', decisions: { chapters: { a: 'excluded' }, audio: [] } }));
    expect(context.request).toEqual({
      jobId: JOB_ID,
      epubPath: '/library/novel/novel.epub',
      audioPaths: ['/library/novel/01.mp3'],
      workDir: `/data/read-aloud/jobs/${JOB_ID}`,
      language: 'en-US',
      granularity: 'sentence',
      model: 'quartznet15x5',
      sourceBytes: 7_000,
      audioDurationSeconds: 300,
      decisions: { chapters: { a: 'excluded' }, audio: [] },
      resumeFrom: 'aligning',
    });
  });

  it('sends MMS for a language QuartzNet has no model for', async () => {
    const { service } = makeService();
    const context = await service.resolveProcessingContext(jobRow({ input: { ...jobRow().input, language: 'nl-NL' } }));
    expect(context.request.model).toBe('mms');
  });

  it('refuses sources that changed since the job was created', async () => {
    const { service, jobs } = makeService();
    jobs.findSourceFiles.mockResolvedValue(sourceFiles().map((file) => (file.id === 102 ? { ...file, fileHash: 'new' } : file)));
    await expect(service.resolveProcessingContext(jobRow())).rejects.toMatchObject({ code: 'source_changed' });
  });

  it.each([new NotFoundException('Book 12 not found'), new ForbiddenException('No access')])(
    'turns a requester who can no longer reach the book (%s) into a permanent, coded failure',
    async (denial) => {
      const { service, books, jobs } = makeService();
      books.verifyBookAccess.mockRejectedValue(denial);

      const failure = await service.resolveProcessingContext(jobRow()).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(ReadAloudJobError);
      expect(failure).toMatchObject({ code: 'source_missing' });
      expect(classifyReadAloudError(failure)).toBe('source_missing');
      expect(jobs.findSourceFiles).not.toHaveBeenCalled();
    },
  );

  it('lets an unexpected access-check failure through unchanged', async () => {
    const { service, books } = makeService();
    const outage = new Error('connection terminated');
    books.verifyBookAccess.mockRejectedValue(outage);
    await expect(service.resolveProcessingContext(jobRow())).rejects.toBe(outage);
  });
});

describe('ReadAloudService.queueBatchItem', () => {
  const options = { granularity: 'sentence' as const };

  it('queues a Dutch book on a worker that runs MMS', async () => {
    const { service, jobs } = makeService({ book: bookDetail({ language: 'Dutch' }), health: okHealth({ models: ['quartznet15x5', 'mms'] }) });
    jobs.findById.mockResolvedValueOnce(null);

    await expect(service.queueBatchItem(12, JOB_ID, options, OWNER)).resolves.toBeNull();
    expect(jobs.createForBatch).toHaveBeenCalledWith(JOB_ID, expect.objectContaining({ input: expect.objectContaining({ language: 'nl' }) }));
  });

  it('skips a Dutch book on a worker that predates MMS', async () => {
    const { service, jobs } = makeService({ book: bookDetail({ language: 'Dutch' }) });
    jobs.findById.mockResolvedValueOnce(null);

    await expect(service.queueBatchItem(12, JOB_ID, options, OWNER)).resolves.toBe('unsupported_language');
    expect(jobs.createForBatch).not.toHaveBeenCalled();
  });

  it('says a saved fallback language is unsupported instead of asking for a language', async () => {
    const { service, jobs } = makeService({ book: bookDetail({ language: '' }) });
    jobs.findById.mockResolvedValueOnce(null);

    await expect(service.queueBatchItem(12, JOB_ID, { ...options, fallbackLanguage: 'nl' }, OWNER)).resolves.toBe('unsupported_language');
  });

  it('keeps English on QuartzNet when the worker also runs MMS', async () => {
    const { service, jobs } = makeService({ health: okHealth({ models: ['quartznet15x5', 'mms'] }) });
    jobs.findById.mockResolvedValueOnce(null);

    await expect(service.queueBatchItem(12, JOB_ID, options, OWNER)).resolves.toBeNull();
    const created = await service.resolveProcessingContext(await jobs.createForBatch.mock.results[0]!.value);
    expect(created.request.model).toBe('quartznet15x5');
  });

  it('queues progress sync for a read-only library, and skips a book whose timings still fit', async () => {
    const { service, jobs, alignments } = makeService({ readOnly: true });
    jobs.findById.mockResolvedValue(null);
    const syncOnly = { ...options, output: 'sync_only' as const };
    await expect(service.queueBatchItem(12, JOB_ID, options, OWNER)).resolves.toBe('library_read_only');
    alignments.findForBook.mockResolvedValue([{ current: true, createdAt: new Date() }]);
    await expect(service.queueBatchItem(12, JOB_ID, syncOnly, OWNER)).resolves.toBe('already-aligned');
    expect(jobs.createForBatch).not.toHaveBeenCalled();
    alignments.findForBook.mockResolvedValue([{ current: false, createdAt: new Date() }]);
    await expect(service.queueBatchItem(12, JOB_ID, syncOnly, OWNER)).resolves.toBeNull();
    expect(jobs.createForBatch).toHaveBeenCalledWith(JOB_ID, expect.objectContaining({ input: expect.objectContaining({ output: 'sync_only' }) }));
  });
});
