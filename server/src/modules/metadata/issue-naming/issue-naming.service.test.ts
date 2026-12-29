import { Logger } from '@nestjs/common';
import { FOLDER_SERIES_REGEX_METADATA, MAGAZINES_REGEX_METADATA, readIssuePath, type RegexMetadataConfig } from '@bookorbit/types';

import { issueDateColumns } from '../../../common/utils/published-date-precision.utils';
import type { MagazineNaming } from '../../../db/schema';
import { RegexMetadataService } from '../regex/regex-metadata.service';
import type { IssueWrite, StoredIssueName } from './issue-naming.repository';
import { applyKnownNaming, IssueNamingService, issueWrite } from './issue-naming.service';

const QUIET = 5_000;
const MAX_WAIT = 120_000;
const EDGE = 42;

const reading = (name: string) => readIssuePath(`Edge/${name}`);

/** An issue as a scan stores it, read with nothing known about the other names. */
function issue(bookId: number, name: string, overrides: Partial<StoredIssueName> = {}): StoredIssueName {
  const { date, number, numberEnd } = reading(name);
  const columns = issueDateColumns(date);
  return {
    bookId,
    libraryId: 1,
    relPath: `Edge/${name}.pdf`,
    publishedDate: columns.publishedDate ?? null,
    publishedYear: columns.publishedYear ?? null,
    publishedDatePrecision: columns.publishedDatePrecision ?? null,
    issueEndDate: columns.issueEndDate ?? null,
    number,
    numberEnd,
    lockedFields: [],
    ...overrides,
  };
}

/** One magazine in memory, behind the repository's methods. */
function makeService(issues: StoredIssueName[] = [], naming: MagazineNaming = {}, rules: Record<number, RegexMetadataConfig | null> = {}) {
  const magazine = { id: EDGE, name: 'Edge', naming };
  const repository = {
    findMagazine: vi.fn().mockResolvedValue(magazine),
    findMagazineById: vi.fn(() => Promise.resolve({ ...magazine })),
    findMagazineIdOfBook: vi.fn().mockResolvedValue(EDGE),
    findPendingMagazineIds: vi.fn().mockResolvedValue([]),
    updateNaming: vi.fn((_seriesId: number, patch: MagazineNaming) => {
      magazine.naming = { ...magazine.naming, ...patch };
      return Promise.resolve();
    }),
    findRules: vi.fn((ids: number[]) =>
      Promise.resolve(new Map(ids.map((id) => [id, id in rules ? rules[id]! : MAGAZINES_REGEX_METADATA] as [number, RegexMetadataConfig | null]))),
    ),
    findIssueNames: vi.fn((_seriesId: number, afterBookId: number, limit: number) =>
      Promise.resolve(issues.filter((row) => row.bookId > afterBookId).slice(0, limit)),
    ),
    writeIssues: vi.fn((_seriesId: number, writes: IssueWrite[]) => {
      for (const write of writes)
        Object.assign(
          issues.find((row) => row.bookId === write.bookId)!,
          write.date,
          write.number,
        );
      return Promise.resolve(writes.map((write) => write.bookId));
    }),
  };
  const scoreService = { calculateAndSaveMany: vi.fn().mockResolvedValue(undefined) };
  const service = new IssueNamingService(repository as never, new RegexMetadataService(), scoreService as never);
  const dates = () => issues.map((row) => row.publishedDate ?? row.publishedYear);
  return { service, repository, scoreService, magazine, issues, dates };
}

describe('IssueNamingService', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Reads the names of the magazine together, as the pass after a scan does. */
  async function settle(made: ReturnType<typeof makeService>) {
    const waiting = made.issues.find((row) => readIssuePath(row.relPath!.replace(/\.pdf$/, '')).twoWay)!;
    await made.service.noteStored(waiting.bookId, readIssuePath(waiting.relPath!.replace(/\.pdf$/, '')));
    await vi.advanceTimersByTimeAsync(QUIET);
  }

  describe('settling the names of a magazine', () => {
    it('reads a name that can mean two things the way another name proves', async () => {
      const made = makeService([issue(1, 'Edge 07-1993'), issue(2, 'Edge 14-1993'), issue(3, 'Edge 15-1993')]);
      expect(made.dates()).toEqual([null, 1993, 1993]);

      await settle(made);

      expect(made.issues[0]).toMatchObject({ publishedDate: null, publishedYear: 1993, publishedDatePrecision: 'year', number: '7' });
      expect(made.magazine.naming).toEqual({ read: { 'NN-YYYY': 'issue' }, pending: false });
      expect(made.scoreService.calculateAndSaveMany).toHaveBeenCalledExactlyOnceWith([1]);
    });

    it('leaves names that nothing proves without a date, and remembers that they are open', async () => {
      const made = makeService([issue(1, 'Edge 07-1993'), issue(2, 'Edge 08-1993')]);

      await settle(made);

      expect(made.dates()).toEqual([null, null]);
      expect(made.magazine.naming.read).toEqual({ 'NN-YYYY': null });
      expect(made.scoreService.calculateAndSaveMany).not.toHaveBeenCalled();
    });

    it('moves an issue from its usual reading to the one a later name proves', async () => {
      const made = makeService([issue(1, 'Edge 1993-07'), issue(2, 'Edge 1993-14'), issue(3, 'Edge 1993-15')]);
      expect(made.dates()).toEqual(['1993-07-01', 1993, 1993]);

      await settle(made);

      expect(made.issues[0]).toMatchObject({ publishedDate: null, publishedYear: 1993, number: '7' });
      expect(made.magazine.naming.read).toEqual({ 'YYYY-NN': 'issue' });
    });

    it('keeps no record of a shape that is read by its usual meaning', async () => {
      const made = makeService([issue(1, 'Edge 1993-07')], { read: { 'YYYY-NN': null } });

      await settle(made);

      expect(made.dates()).toEqual(['1993-07-01']);
      expect(made.magazine.naming.read).toEqual({});
    });

    it('reads by what a person said, over what other names prove', async () => {
      const made = makeService([issue(1, 'Edge 07-1993'), issue(2, 'Edge 14-1993'), issue(3, 'Edge 15-1993')], { answers: { 'NN-YYYY': 'month' } });

      await settle(made);

      expect(made.dates()).toEqual(['1993-07-01', 1993, 1993]);
      expect(made.magazine.naming.read).toEqual({ 'NN-YYYY': 'month' });
    });

    it('writes nothing the second time', async () => {
      const made = makeService([issue(1, 'Edge 07-1993'), issue(2, 'Edge 14-1993'), issue(3, 'Edge 15-1993')]);
      await settle(made);
      made.repository.writeIssues.mockClear();

      await settle(made);

      expect(made.repository.writeIssues).toHaveBeenCalledExactlyOnceWith(EDGE, []);
    });

    it('reads every page of a magazine before it decides', async () => {
      vi.useRealTimers();
      const made = makeService([
        ...Array.from({ length: 1_000 }, (_, index) =>
          issue(index + 1, `Edge ${String((index % 12) + 1).padStart(2, '0')}-${1900 + Math.floor(index / 12)}`),
        ),
        issue(1_001, 'Edge 14-1993'),
        issue(1_002, 'Edge 15-1993'),
      ]);

      const { changedBookIds } = await made.service.answer(EDGE, {}, [1]);

      expect(made.repository.findIssueNames.mock.calls.map(([, afterBookId]) => afterBookId)).toEqual([0, 1_000]);
      expect(changedBookIds).toHaveLength(1_000);
    });
  });

  describe('a shape that turns out open', () => {
    it('loses the dates its usual meaning gave', async () => {
      const made = makeService([issue(1, 'Edge 1993-07-08')]);
      await settle(made);
      expect(made.dates()).toEqual(['1993-07-08']);

      made.issues.push(issue(2, 'Edge 1993-09'));
      await settle(made);

      expect(made.dates()).toEqual([null, '1993-09-01']);
      expect(made.issues[0]).toMatchObject({ publishedYear: null, publishedDatePrecision: null });
      expect(made.magazine.naming.read).toEqual({ 'YYYY-NN-NN': null });
    });

    it('makes new names of that shape wait as well', async () => {
      const made = makeService([issue(1, 'Edge 1993-07-08'), issue(2, 'Edge 1993-09')]);
      await settle(made);

      const fields = await made.service.read({ seriesName: 'Edge', title: 'Edge 1993-10-11', issue: reading('Edge 1993-10-11') });

      expect(fields.issue).toMatchObject({ date: null, twoWay: { applied: null } });
    });

    it('dates its issues again once a name or a person settles it', async () => {
      const made = makeService([issue(1, 'Edge 1993-07-08'), issue(2, 'Edge 1993-09')]);
      await settle(made);
      expect(made.dates()).toEqual([null, '1993-09-01']);

      made.issues.push(issue(3, 'Edge 1993-10-20'));
      await settle(made);
      expect(made.dates()).toEqual(['1993-07-08', '1993-09-01', '1993-10-20']);

      await made.service.answer(EDGE, { 'YYYY-NN-NN': 'months' }, [1]);
      expect(made.issues[0]).toMatchObject({ publishedDate: '1993-07-01', publishedDatePrecision: 'month', issueEndDate: '1993-08-01' });
    });

    it('keeps the dates other names had proven when a later name contradicts them', async () => {
      const made = makeService([issue(1, 'Edge 03-04-1993'), issue(2, 'Edge 23-04-1993')]);
      await settle(made);
      expect(made.dates()).toEqual(['1993-04-03', '1993-04-23']);

      made.issues.push(issue(3, 'Edge 04-25-1993'));
      await settle(made);

      expect(made.dates()).toEqual(['1993-04-03', '1993-04-23', '1993-04-25']);
      expect(made.magazine.naming.read).toEqual({ 'NN-NN-YYYY': 'day-first' });
    });
  });

  describe('what a pass must not touch', () => {
    const proofs = () => [issue(8, 'Edge 14-1993'), issue(9, 'Edge 15-1993')];

    it('a date its name did not give', async () => {
      const byHand = { publishedDate: '1993-03-01', publishedYear: 1993, publishedDatePrecision: 'month' as const };
      const made = makeService([issue(1, 'Edge 07-1993', byHand), ...proofs()]);

      await settle(made);

      expect(made.issues[0]).toMatchObject({ ...byHand, number: null });
    });

    it('a locked date, though the number beside it may follow', async () => {
      const made = makeService([issue(1, 'Edge 1993-07', { lockedFields: ['publishedYear'] }), issue(2, 'Edge 1993-14'), issue(3, 'Edge 1993-15')]);

      await settle(made);

      expect(made.issues[0]).toMatchObject({ publishedDate: '1993-07-01', number: '7' });
    });

    it.each(['seriesIndex', 'seriesName'])('a number locked by %s', async (field) => {
      const made = makeService([issue(1, 'Edge 07-1993', { lockedFields: [field] }), ...proofs()]);

      await settle(made);

      expect(made.issues[0]).toMatchObject({ publishedYear: 1993, number: null });
    });

    it('a number a person gave', async () => {
      const made = makeService([issue(1, 'Edge 07-1993', { number: '112' }), ...proofs()]);

      await settle(made);

      expect(made.issues[0]).toMatchObject({ publishedYear: 1993, number: '112' });
    });

    it('an issue of a library whose rules read no issue from its path', async () => {
      const made = makeService([issue(1, 'Edge 07-1993', { libraryId: 2 }), ...proofs()], {}, { 2: null });

      await settle({ ...made, issues: [made.issues[1]!] });

      expect(made.issues[0]).toMatchObject({ publishedYear: null, number: null });
    });
  });

  describe('when the pass runs', () => {
    const open = reading('Edge 07-1993');

    it('once the scan has paused, and only once for all its files', async () => {
      const { service, repository } = makeService([issue(1, 'Edge 07-1993')]);

      for (let file = 0; file < 10; file++) {
        await service.noteStored(1, open);
        await vi.advanceTimersByTimeAsync(QUIET - 1);
      }
      expect(repository.findIssueNames).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(repository.findIssueNames).toHaveBeenCalledTimes(1);
    });

    it('after two minutes of a scan that never pauses', async () => {
      const { service, repository } = makeService([issue(1, 'Edge 07-1993')]);

      for (let elapsed = 0; elapsed < MAX_WAIT; elapsed += 1_000) {
        expect(repository.findIssueNames).not.toHaveBeenCalled();
        await service.noteStored(1, open);
        await vi.advanceTimersByTimeAsync(1_000);
      }

      expect(repository.findIssueNames).toHaveBeenCalledTimes(1);
    });

    it('marks the magazine as waiting, so a restart picks it up', async () => {
      const { service, repository, magazine } = makeService([issue(1, 'Edge 07-1993')]);

      await service.noteStored(1, open);
      await service.noteStored(1, open);
      expect(repository.updateNaming).toHaveBeenCalledExactlyOnceWith(EDGE, { pending: true });

      await vi.advanceTimersByTimeAsync(QUIET);
      expect(magazine.naming.pending).toBe(false);
    });

    it('keeps the magazine marked when another name arrives while its names are read', async () => {
      const { service, repository, magazine, issues } = makeService([issue(1, 'Edge 07-1993')]);
      repository.writeIssues.mockImplementationOnce(async () => {
        issues.push(issue(2, 'Edge 14-1993'));
        await service.noteStored(2, reading('Edge 14-1993'));
        return [];
      });

      await service.noteStored(1, open);
      await vi.advanceTimersByTimeAsync(QUIET);

      expect(magazine.naming.pending).toBe(true);
    });

    it('never for a name that can be read one way only, or a book outside a magazine', async () => {
      const { service, repository } = makeService([issue(1, 'Edge July 1993')]);

      await service.noteStored(1, reading('Edge July 1993'));
      repository.findMagazineIdOfBook.mockResolvedValue(null);
      await service.noteStored(1, open);
      await vi.advanceTimersByTimeAsync(MAX_WAIT);

      expect(repository.updateNaming).not.toHaveBeenCalled();
      expect(repository.findIssueNames).not.toHaveBeenCalled();
    });

    it('for the magazines a stopped server left waiting', async () => {
      const made = makeService([issue(1, 'Edge 07-1993'), issue(2, 'Edge 14-1993'), issue(3, 'Edge 15-1993')], { pending: true });
      made.repository.findPendingMagazineIds.mockResolvedValue([EDGE]);

      await made.service.onApplicationBootstrap();
      await vi.advanceTimersByTimeAsync(QUIET);

      expect(made.issues[0]).toMatchObject({ publishedYear: 1993, number: '7' });
      expect(made.magazine.naming.pending).toBe(false);
    });

    it('lets the server start when the waiting magazines cannot be read', async () => {
      const { service, repository } = makeService();
      repository.findPendingMagazineIds.mockRejectedValue(new Error('no database'));

      await expect(service.onApplicationBootstrap()).resolves.toBeUndefined();
      expect(Logger.prototype.warn).toHaveBeenCalledWith(expect.stringContaining('[magazine.settle_names] [fail]'));
    });

    it('goes on with the next magazine when one fails', async () => {
      const { service, repository } = makeService([issue(1, 'Edge 07-1993')]);
      repository.findPendingMagazineIds.mockResolvedValue([7, EDGE]);
      repository.findMagazineById.mockRejectedValueOnce(new Error('lost connection'));

      await service.onApplicationBootstrap();
      await vi.advanceTimersByTimeAsync(QUIET);

      expect(Logger.prototype.warn).toHaveBeenCalledWith(expect.stringContaining('seriesId=7 errorClass=Error error="lost connection"'));
      expect(repository.findIssueNames).toHaveBeenCalledExactlyOnceWith(EDGE, 0, 1_000);
    });

    it('not after the server began to stop', async () => {
      const { service, repository } = makeService([issue(1, 'Edge 07-1993')]);

      await service.noteStored(1, open);
      await service.onModuleDestroy();
      await service.noteStored(1, open);
      await vi.advanceTimersByTimeAsync(MAX_WAIT);

      expect(repository.findIssueNames).not.toHaveBeenCalled();
    });
  });

  describe('answer', () => {
    it('stores what a person said beside earlier answers and reads the names by it', async () => {
      const made = makeService([issue(1, 'Edge 07-1993'), issue(2, 'Edge 08-1993')], { answers: { 'YYYY-NN': 'month' } });

      const result = await made.service.answer(EDGE, { 'NN-YYYY': 'month' }, [1]);

      expect(result).toEqual({ decisions: [{ shape: 'NN-YYYY', count: 2, answer: 'month', by: 'person' }], changedBookIds: [1, 2] });
      expect(made.dates()).toEqual(['1993-07-01', '1993-08-01']);
      expect(made.magazine.naming.answers).toEqual({ 'YYYY-NN': 'month', 'NN-YYYY': 'month' });
    });

    it('reads the names anew when a person changes the answer', async () => {
      const made = makeService([issue(1, 'Edge 07-1993')]);
      await made.service.answer(EDGE, { 'NN-YYYY': 'month' }, [1]);

      await made.service.answer(EDGE, { 'NN-YYYY': 'issue' }, [1]);

      expect(made.issues[0]).toMatchObject({ publishedDate: null, publishedYear: 1993, number: '7' });
    });

    it('dates the issues of every library, names those of the given ones and scores the others itself', async () => {
      const made = makeService([issue(1, 'Edge 07-1993'), issue(2, 'Edge 08-1993', { libraryId: 2 })]);

      const { changedBookIds } = await made.service.answer(EDGE, { 'NN-YYYY': 'month' }, [1]);

      expect(made.dates()).toEqual(['1993-07-01', '1993-08-01']);
      expect(changedBookIds).toEqual([1]);
      expect(made.scoreService.calculateAndSaveMany).toHaveBeenCalledExactlyOnceWith([2]);
    });

    it('takes an issue of another library that is still read the other way, when the same answer is given again', async () => {
      const settled: MagazineNaming = { answers: { 'YYYY-NN': 'issue' }, read: { 'YYYY-NN': 'issue' } };
      const made = makeService([issue(1, 'Edge 1993-08', { libraryId: 2 })], settled);
      expect(made.dates()).toEqual(['1993-08-01']);

      const { changedBookIds } = await made.service.answer(EDGE, { 'YYYY-NN': 'issue' }, [1]);

      expect(made.issues[0]).toMatchObject({ publishedDate: null, publishedYear: 1993, number: '8' });
      expect(changedBookIds).toEqual([]);
      expect(made.scoreService.calculateAndSaveMany).toHaveBeenCalledExactlyOnceWith([1]);
    });

    it('changes nothing for a series that is no magazine', async () => {
      const { service, repository } = makeService();
      repository.findMagazineById.mockResolvedValue(null as never);

      await expect(service.answer(EDGE, { 'NN-YYYY': 'month' }, [1])).resolves.toEqual({ decisions: [], changedBookIds: [] });
      expect(repository.updateNaming).not.toHaveBeenCalled();
    });

    it('waits for the pass before it', async () => {
      const made = makeService([issue(1, 'Edge 07-1993')]);
      const order: string[] = [];
      made.repository.writeIssues.mockImplementation(async (_seriesId, writes) => {
        order.push('start');
        await new Promise((resolve) => setTimeout(resolve, 10));
        order.push('end');
        return writes.map((write) => write.bookId);
      });

      const answers = [made.service.answer(EDGE, { 'NN-YYYY': 'month' }, [1]), made.service.answer(EDGE, { 'NN-YYYY': 'issue' }, [1])];
      await vi.advanceTimersByTimeAsync(20);
      await Promise.all(answers);

      expect(order).toEqual(['start', 'end', 'start', 'end']);
    });
  });

  describe('read', () => {
    it('gives a file of a renamed magazine its name of now, read the way its names are', async () => {
      const { service, repository, magazine } = makeService([], { read: { 'NN-YYYY': 'issue' } });
      magazine.name = 'Edge UK';

      const fields = await service.read({ seriesName: 'EDGE', title: 'Edge 07-1993', issue: reading('Edge 07-1993') });

      expect(repository.findMagazine).toHaveBeenCalledWith('edge');
      expect(fields).toMatchObject({
        seriesName: 'Edge UK',
        title: 'Edge 07-1993',
        issue: { number: '7', date: { date: '1993-01-01', precision: 'year' } },
      });
    });

    it('leaves a new magazine, and fields that are no issue, as they were read', async () => {
      const { service, repository } = makeService();
      const book = { seriesName: 'Dune', seriesIndex: '1' };
      expect(await service.read(book)).toBe(book);
      expect(repository.findMagazine).not.toHaveBeenCalled();

      repository.findMagazine.mockResolvedValue(null);
      const first = { seriesName: 'Wired', issue: reading('Edge 07-1993') };
      expect(await service.read(first)).toBe(first);
    });
  });

  describe('readNames', () => {
    const rows = [issue(1, 'Edge 07-1993'), issue(2, 'Edge 08-1993', { libraryId: 2 }), issue(3, 'Edge 09-1993', { relPath: null })];

    it('leaves out issues without a file or a rule, unless told which magazine they are of', async () => {
      const { service } = makeService([], {}, { 2: null });

      expect([...(await service.readNames(rows)).keys()]).toEqual([1]);
      const readings = await service.readNames(rows, { fallback: { magazineName: 'Edge' } });
      expect([...readings.keys()]).toEqual([1, 2]);
      expect(readings.get(2)).toMatchObject({ seriesName: 'Edge', twoWay: { shape: 'NN-YYYY', token: '08' } });
    });

    it('asks for the rules of a library once', async () => {
      const { service, repository } = makeService();
      const rules = new Map<number, RegexMetadataConfig | null>();

      await service.readNames(rows, { rules });
      await service.readNames(rows, { rules });

      expect(repository.findRules.mock.calls).toEqual([[[1, 2]], [[]]]);
    });

    it('reads stored names by what the magazine has settled', async () => {
      const { service } = makeService([], { read: { 'NN-YYYY': 'issue' } }, { 2: null });

      const readings = await service.readStoredNames(EDGE, rows, 'Edge');

      expect([...readings].map(([bookId, { number }]) => [bookId, number])).toEqual([
        [1, '7'],
        [2, '8'],
      ]);
    });
  });
});

describe('applyKnownNaming', () => {
  const open = reading('Edge 07-1993');

  it('prefers what a person said to how the names are read, and changes nothing while nothing is known', () => {
    expect(applyKnownNaming(open, {})).toBe(open);
    expect(applyKnownNaming(open, { read: { 'NN-YYYY': 'issue' } })).toMatchObject({ number: '7' });
    expect(applyKnownNaming(open, { read: { 'NN-YYYY': 'issue' }, answers: { 'NN-YYYY': 'month' } })).toMatchObject({
      number: null,
      date: { date: '1993-07-01', precision: 'month' },
    });
  });

  it('takes the date from a usual reading once its shape is open', () => {
    const usual = reading('Edge 1993-07-08');

    expect(usual.date).toEqual({ date: '1993-07-08', precision: 'day', endDate: null });
    expect(applyKnownNaming(usual, { read: { 'YYYY-NN-NN': null } }).date).toBeNull();
  });

  it('never changes a name that fits one answer only', () => {
    const proof = reading('Edge 14-1993');

    expect(applyKnownNaming(proof, { answers: { 'NN-YYYY': 'month' } })).toMatchObject({ number: '14', date: { date: '1993-01-01' } });
  });
});

describe('issueWrite', () => {
  const { month, issue: numbered } = reading('Edge 07-1993').twoWay!.readings;

  it('changes nothing that already says what the name means', () => {
    expect(issueWrite(issue(1, 'Edge July 1993'), month!, month!)).toBeNull();
    expect(issueWrite(issue(1, 'Edge 14-1993'), null, { ...numbered!, number: '14' })).toBeNull();
  });

  it('takes a date that says more than the name, such as a day inside the month, for one a person gave', () => {
    const day = issue(1, 'Edge 07-1993', { publishedDate: '1993-07-01', publishedYear: 1993, publishedDatePrecision: 'day' });

    expect(issueWrite(day, month!, numbered!)).toBeNull();
  });

  it('compares numbers by value', () => {
    const stored = issue(1, 'Edge 14-1993', { number: '7.0' });

    expect(issueWrite(stored, { ...numbered! }, { ...month! })).toEqual({
      bookId: 1,
      date: { publishedDate: '1993-07-01', publishedYear: 1993, publishedDatePrecision: 'month', issueEndDate: null },
      number: { number: null, numberEnd: null },
    });
  });
});

it('reads no issue from the folders of a comic library', async () => {
  const { service } = makeService([], {}, { 1: FOLDER_SERIES_REGEX_METADATA });
  const regex = vi.spyOn(RegexMetadataService.prototype, 'readIssue').mockResolvedValue(null);

  expect((await service.readNames([issue(1, 'Edge 07-1993')])).size).toBe(0);
  expect(regex).toHaveBeenCalledWith(expect.objectContaining({ preset: 'folder_series' }), 'Edge/Edge 07-1993.pdf');
  regex.mockRestore();
});
