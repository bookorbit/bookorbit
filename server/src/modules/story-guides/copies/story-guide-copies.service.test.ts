import type { StoryGuidePayloadV1 } from '@bookorbit/types';

import { AI_JOB_CHANGED, AiJobChanges } from '../../ai-jobs/ai-job-changes.service';
import { PRINT_VERSION } from '../print/print-rules';
import { publicDomainGuide } from '../print/public-domain-guide.testing';
import { guideAnchors } from '../print/spots';
import type { StoryFit } from '../print/story-print';
import type { StoryPrintAnswer, StoryPrintRequest } from '../print/story-print-reader';
import type { CarryWork, CarryWorkSource } from './story-guide-copies.repository';
import { StoryGuideCopiesService } from './story-guide-copies.service';

const FILE = { id: 5, bookId: 50, absolutePath: '/books/a.mobi', sizeBytes: 1, mtime: null, format: 'mobi' };

describe('StoryGuideCopiesService', () => {
  let guide: StoryGuidePayloadV1;

  beforeAll(async () => {
    guide = await publicDomainGuide();
  });

  const source = (sourceKey: string, overrides: Partial<CarryWorkSource> = {}): CarryWorkSource => ({
    sourceKey,
    sha256: `sha-${sourceKey}`,
    attempts: 1,
    letters: 1000,
    landmarks: Buffer.alloc(0),
    spots: Buffer.alloc(0),
    sections: [
      { s: 1, title: 'One', from: 0, to: 400 },
      { s: 2, title: 'Two', from: 400, to: 800 },
      { s: 3, title: null, from: 800, to: 1000 },
    ],
    version: 1,
    choice: null,
    ...overrides,
  });

  const fit = (overrides: Partial<StoryFit> = {}): StoryFit =>
    ({
      verdict: 'accept',
      reason: null,
      located: 1,
      covers: 1,
      share: 1,
      gap: 0,
      gapRange: null,
      placed: { exact: 1, own: 0, late: 0, lost: 0 },
      anchors: guideAnchors(guide),
      ...overrides,
    }) as StoryFit;

  function setup(options: { work?: CarryWork[]; fits?: StoryFit[] } = {}) {
    const work = [...(options.work ?? [])];
    const artifacts: Record<string, { sha256: string; copyOf: string | null }> = {};
    const repository = {
      guidesWithoutPrint: vi.fn().mockResolvedValue([]),
      findPrint: vi.fn().mockResolvedValue(null),
      savePrint: vi.fn().mockResolvedValue(undefined),
      hints: vi.fn().mockResolvedValue({ title: 'A', authors: [], isbns: [], series: null }),
      printsToLookAround: vi.fn().mockResolvedValue([]),
      lookedAround: vi.fn().mockResolvedValue(undefined),
      textsLike: vi.fn().mockResolvedValue([]),
      filesBeside: vi.fn().mockResolvedValue([]),
      filesOfText: vi.fn().mockResolvedValue([FILE]),
      bookIdsOfTexts: vi.fn((keys: string[]) => Promise.resolve(keys.includes('beside') || keys.includes('copy') ? [50] : [60])),
      sketchOf: vi.fn().mockResolvedValue([1, 2]),
      guidesFor: vi.fn().mockResolvedValue([]),
      addPairs: vi.fn((pairs: unknown[]) => Promise.resolve(pairs.length)),
      resetAttempts: vi.fn().mockResolvedValue(undefined),
      turnDown: vi.fn().mockResolvedValue(undefined),
      letGo: vi.fn().mockResolvedValue(undefined),
      claim: vi.fn(() => Promise.resolve(work.shift() ?? null)),
      saveVerdict: vi.fn().mockResolvedValue(undefined),
      postpone: vi.fn().mockResolvedValue(undefined),
      markCarried: vi.fn().mockResolvedValue(undefined),
      sweep: vi.fn().mockResolvedValue(0),
      copiesWithFixes: vi.fn().mockResolvedValue([]),
    };
    const jobs = {
      artifactInfo: vi.fn((_feature: string, key: string) =>
        Promise.resolve(
          key === 'copy'
            ? (artifacts.copy ?? null)
            : { sha256: `sha-${key}`, copyOf: null, pipeline: 'x1', coverage: 0.98, builtAt: new Date('2026-11-09T10:00:00Z') },
        ),
      ),
      readArtifact: vi.fn((_feature: string, key: string) =>
        Promise.resolve({ kind: 'found', format: 1, body: guide, sha256: `sha-${key}`, builtAt: new Date() }),
      ),
      replaceArtifact: vi.fn().mockResolvedValue({ result: 'replaced', sha256: 'new' }),
    };
    const answer = (request: StoryPrintRequest): StoryPrintAnswer =>
      ({
        textKey: 'copy',
        language: 'en',
        words: 40_000,
        sections: [],
        print: request.print ? { letters: 9, sketch: [1], landmarks: new Uint8Array(1), spots: new Uint8Array(1), sections: [] } : null,
        fits: options.fits ?? [],
      }) as unknown as StoryPrintAnswer;
    const reader = vi.fn((_path: string, request: StoryPrintRequest) => Promise.resolve(answer(request)));
    const texts = { onSaved: vi.fn(), enqueue: vi.fn(), compute: vi.fn() };
    const fixes = { sync: vi.fn().mockResolvedValue(undefined) };
    const bookChanges = { notify: vi.fn() };
    const changes = new AiJobChanges();
    const service = new StoryGuideCopiesService(
      repository as never,
      fixes as never,
      texts as never,
      jobs as never,
      changes,
      bookChanges as never,
      reader as never,
    );
    const run = async () => {
      service.wake();
      await service.idle();
    };
    return { service, repository, jobs, reader, texts, fixes, bookChanges, changes, artifacts, run };
  }

  it('carries the one guide that fits, marks the pair in the same write, and tells the book', async () => {
    const { service, repository, jobs, fixes, bookChanges, run } = setup({ work: [{ textKey: 'copy', sources: [source('a')] }], fits: [fit()] });
    const heard = vi.fn();
    service.onCarried(heard);
    await run();
    expect(jobs.replaceArtifact).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        subjectKey: 'copy',
        expected: null,
        artifact: expect.objectContaining({
          copyOf: 'a',
          pipeline: 'x1',
          coverage: 0.98,
          origin: { kind: 'copy', sourceSha256: 'sha-a', located: 1, builtAt: '2026-11-09T10:00:00.000Z', models: guide.models },
        }),
      }),
    );
    const { within } = jobs.replaceArtifact.mock.calls[0][0] as { within: (tx: unknown) => Promise<void> };
    await within('tx');
    expect(repository.markCarried).toHaveBeenCalledWith('tx', 'copy', 'a', 'sha-a', expect.any(Buffer));
    expect(repository.saveVerdict).toHaveBeenCalledWith('copy', 'a', expect.objectContaining({ verdict: 'accept' }), false);
    expect(fixes.sync).toHaveBeenCalledWith('a', 'copy', true);
    expect(bookChanges.notify).toHaveBeenCalledWith({ bookIds: [50] });
    expect(heard).toHaveBeenCalledWith([50]);
  });

  it('takes the best of several, and the one from the same book when they fit alike', async () => {
    const work = () => [{ textKey: 'copy', sources: [source('far'), source('beside'), source('worse')] }];
    const alike = setup({ work: work(), fits: [fit(), fit(), fit({ located: 0.97 })] });
    await alike.run();
    expect(alike.jobs.replaceArtifact.mock.calls.map(([call]) => (call as { artifact: { copyOf: string } }).artifact.copyOf)).toEqual(['beside']);
    const better = setup({ work: work(), fits: [fit(), fit({ located: 0.99 }), fit({ located: 0.97 })] });
    await better.run();
    expect(better.jobs.replaceArtifact.mock.calls.map(([call]) => (call as { artifact: { copyOf: string } }).artifact.copyOf)).toEqual(['far']);
  });

  it('keeps following the guide a copy has, even when another would fit better', async () => {
    const { jobs, artifacts, run } = setup({
      work: [{ textKey: 'copy', sources: [source('a'), source('b')] }],
      fits: [fit({ located: 0.96 }), fit()],
    });
    artifacts.copy = { sha256: 'old', copyOf: 'a' };
    await run();
    expect(jobs.replaceArtifact).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ expected: 'old', artifact: expect.objectContaining({ copyOf: 'a' }) }),
    );
  });

  it('only notes the verdict for a guide nobody has said yes to, one turned down, and a text with its own', async () => {
    const gap = { verdict: 'ask', reason: 'gap', gapRange: { from: 380, to: 820 } } as const;
    const asked = setup({ work: [{ textKey: 'copy', sources: [source('a')] }], fits: [fit(gap)] });
    await asked.run();
    expect(asked.jobs.replaceArtifact).not.toHaveBeenCalled();
    expect(asked.repository.saveVerdict).toHaveBeenCalledWith('copy', 'a', expect.objectContaining({ verdict: 'ask', missing: ['Two'] }), true);

    const yes = setup({ work: [{ textKey: 'copy', sources: [source('a', { choice: 'use' })] }], fits: [fit(gap)] });
    await yes.run();
    expect(yes.jobs.replaceArtifact).toHaveBeenCalledOnce();

    const no = setup({ work: [{ textKey: 'copy', sources: [source('a', { choice: 'skip' })] }], fits: [fit()] });
    await no.run();
    expect(no.jobs.replaceArtifact).not.toHaveBeenCalled();

    const own = setup({ work: [{ textKey: 'copy', sources: [source('a')] }], fits: [fit()] });
    own.artifacts.copy = { sha256: 'own', copyOf: null };
    await own.run();
    expect(own.jobs.replaceArtifact).not.toHaveBeenCalled();
  });

  it.each([
    [
      'the guide changed meanwhile',
      (all: ReturnType<typeof setup>) =>
        all.jobs.readArtifact.mockResolvedValue({ kind: 'found', format: 1, body: guide, sha256: 'other', builtAt: new Date() }),
    ],
    [
      'the copy is being built',
      (all: ReturnType<typeof setup>) => all.jobs.replaceArtifact.mockResolvedValue({ result: 'unfinished-job', sha256: 'new' }),
    ],
    [
      'the copy got another guide',
      (all: ReturnType<typeof setup>) => all.jobs.replaceArtifact.mockResolvedValue({ result: 'changed', sha256: 'new' }),
    ],
    ['the file cannot be read', (all: ReturnType<typeof setup>) => all.reader.mockRejectedValue(new Error('away'))],
  ])('puts the pair off and goes on when %s', async (_name, breakIt) => {
    const all = setup({
      work: [
        { textKey: 'copy', sources: [source('a', { attempts: 2 })] },
        { textKey: 'copy', sources: [] },
      ],
      fits: [fit()],
    });
    breakIt(all);
    const before = Date.now();
    await all.run();
    expect(all.repository.postpone).toHaveBeenCalledWith('copy', ['a'], expect.any(Date), expect.any(String));
    const [, , until] = all.repository.postpone.mock.calls[0] as [string, string[], Date, string];
    expect(until.getTime() - before).toBeGreaterThanOrEqual(30 * 60_000);
    expect(until.getTime() - before).toBeLessThan(31 * 60_000);
    expect(all.fixes.sync).not.toHaveBeenCalled();
    expect(all.repository.claim).toHaveBeenCalledTimes(3);
  });

  it('reads the next file of a text when the first is another book by now, and has that one read again', async () => {
    const { repository, reader, texts, jobs, run } = setup({ work: [{ textKey: 'copy', sources: [source('a')] }], fits: [fit()] });
    repository.filesOfText.mockResolvedValue([{ ...FILE, id: 4, absolutePath: '/books/replaced.mobi' }, FILE]);
    const original = reader.getMockImplementation()!;
    reader.mockImplementation(async (path, request) => {
      const answer = await original(path, request);
      return path.includes('replaced') ? { ...answer, textKey: 'other' } : answer;
    });
    await run();
    expect(texts.enqueue).toHaveBeenCalledExactlyOnceWith(4);
    expect(jobs.replaceArtifact).toHaveBeenCalledOnce();
  });

  it('makes missing prints first and leaves one that fails alone for a while', async () => {
    const { repository, reader, run } = setup();
    repository.guidesWithoutPrint.mockImplementation((except: string[]) =>
      Promise.resolve(except.includes('copy') ? [] : [{ textKey: 'copy', sha256: 'sha-copy' }]),
    );
    reader.mockRejectedValueOnce(new Error('away'));
    await run();
    expect(reader).toHaveBeenCalledOnce();
    expect(repository.savePrint).not.toHaveBeenCalled();
    await run();
    expect(reader).toHaveBeenCalledOnce();
  });

  it('saves a print with the guide it was made from', async () => {
    const { repository, run, artifacts } = setup();
    artifacts.copy = { sha256: 'sha-copy', copyOf: null };
    repository.guidesWithoutPrint.mockResolvedValueOnce([{ textKey: 'copy', sha256: 'sha-copy' }]);
    await run();
    expect(repository.savePrint).toHaveBeenCalledWith(expect.objectContaining({ textKey: 'copy', artifactSha256: 'sha-copy', letters: 9 }));
  });

  it('keeps the print it makes for a file, and hands out the stored one from then on', async () => {
    const { service, repository, reader, artifacts } = setup();
    artifacts.copy = { sha256: 'sha-copy', copyOf: null };
    const first = await service.guideWithPrint('copy');
    expect(repository.savePrint).toHaveBeenCalledExactlyOnceWith(first!.print);
    repository.findPrint.mockResolvedValue({ ...first!.print, version: PRINT_VERSION });
    await service.guideWithPrint('copy');
    expect(reader).toHaveBeenCalledOnce();
    service.onModuleDestroy();
  });

  it('reads a book once when its print is wanted twice at once', async () => {
    const { service, repository, reader, artifacts } = setup();
    artifacts.copy = { sha256: 'sha-copy', copyOf: null };
    repository.guidesWithoutPrint.mockResolvedValueOnce([{ textKey: 'copy', sha256: 'sha-copy' }]);
    const [first, second] = await Promise.all([service.guideWithPrint('copy'), service.guideWithPrint('copy'), (service.wake(), service.idle())]);
    expect(second!.print).toBe(first!.print);
    expect(reader).toHaveBeenCalledOnce();
    expect(repository.savePrint).toHaveBeenCalledOnce();
    service.onModuleDestroy();
  });

  it('keeps no print for a guide that is a copy', async () => {
    const { service, repository, artifacts } = setup();
    artifacts.copy = { sha256: 'sha-copy', copyOf: 'a' };
    await expect(service.guideWithPrint('copy')).resolves.toMatchObject({ print: { textKey: 'copy' } });
    expect(repository.savePrint).not.toHaveBeenCalled();
    service.onModuleDestroy();
  });

  it.each([
    ['was deleted', undefined],
    ['was replaced', { sha256: 'sha-newer', copyOf: null }],
  ])('keeps no print of a guide that %s while its book was read', async (_name, now) => {
    const { service, repository, reader, artifacts } = setup();
    artifacts.copy = { sha256: 'sha-copy', copyOf: null };
    const read = reader.getMockImplementation()!;
    reader.mockImplementationOnce(async (path, request) => {
      if (now) artifacts.copy = now;
      else delete artifacts.copy;
      return await read(path, request);
    });
    await expect(service.guideWithPrint('copy')).resolves.toMatchObject({ print: { artifactSha256: 'sha-copy' } });
    expect(repository.savePrint).not.toHaveBeenCalled();
    service.onModuleDestroy();
  });

  it('still hands out a print it cannot keep, and makes it again next time', async () => {
    const { service, repository, reader, artifacts } = setup();
    artifacts.copy = { sha256: 'sha-copy', copyOf: null };
    repository.savePrint.mockRejectedValueOnce(new Error('the database is away'));
    await expect(service.guideWithPrint('copy')).resolves.toMatchObject({ print: { textKey: 'copy' } });
    await service.guideWithPrint('copy');
    expect(reader).toHaveBeenCalledTimes(2);
    service.onModuleDestroy();
  });

  it('looks a text up once in a while, however often its page asks', async () => {
    const { service, repository } = setup();
    service.notice('copy');
    service.notice('copy');
    await vi.waitFor(() => expect(repository.guidesFor).toHaveBeenCalledOnce());
    service.notice('another');
    await vi.waitFor(() => expect(repository.guidesFor).toHaveBeenCalledTimes(2));
  });

  it('adds the guides that may fit a text as it is saved, and starts on them', async () => {
    const { service, repository, texts } = setup();
    service.onModuleInit();
    const saved = texts.onSaved.mock.calls[0][0] as (row: object) => Promise<void>;
    repository.guidesFor.mockResolvedValue(['a']);
    await saved({ outcome: 'ready', textKey: 'copy', sketch: [1] });
    expect(repository.resetAttempts).toHaveBeenCalledWith('copy');
    expect(repository.addPairs).toHaveBeenCalledWith([{ textKey: 'copy', sourceKey: 'a' }]);
    await service.idle();
    expect(repository.claim).toHaveBeenCalled();
    await saved({ outcome: 'unreadable', textKey: null, sketch: null });
    expect(repository.resetAttempts).toHaveBeenCalledOnce();
    service.onModuleDestroy();
  });

  it('starts when a build ends and not on its progress, and stops hearing on shutdown', async () => {
    const { service, changes, repository } = setup();
    service.onModuleInit();
    const change = { id: 'j', feature: 'story-guides', subjectRef: {}, requestedBy: null } as const;
    changes.emit(AI_JOB_CHANGED, { ...change, kind: 'progress' });
    changes.emit(AI_JOB_CHANGED, { ...change, feature: 'other', kind: 'state' });
    await service.idle();
    expect(repository.claim).not.toHaveBeenCalled();
    changes.emit(AI_JOB_CHANGED, { ...change, kind: 'state' });
    await service.idle();
    expect(repository.claim).toHaveBeenCalledOnce();
    service.onModuleDestroy();
    service.wake();
    await service.idle();
    expect(repository.claim).toHaveBeenCalledOnce();
  });

  it('survives a database that is away, and does the rest the next time', async () => {
    const { repository, run } = setup();
    repository.sweep.mockRejectedValueOnce(new Error('no connection'));
    await run();
    expect(repository.claim).not.toHaveBeenCalled();
    await run();
    expect(repository.claim).toHaveBeenCalled();
  });
});
