import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { type IssueDateEdit, Permission, readIssuePath, type SeriesStatusRun } from '@bookorbit/types';

import { makeUser } from '../../common/test-utils/make-user';
import type { StoredIssueName } from '../metadata/issue-naming/issue-naming.repository';
import { applyKnownNaming } from '../metadata/issue-naming/issue-naming.service';
import type { IssueFileRow, IssueGroupRow } from './magazine.repository';
import { MagazineService, toStatusRuns } from './magazine.service';

const EDGE = 42;
const EDITOR = makeUser({ id: 7, permissions: [Permission.LibraryEditMetadata] });
const READER = makeUser({ id: 8 });
const VISIBLE = (libraryIds: number[]) => `visible in ${libraryIds.join(',')}`;

const issueOf = (bookId: number) => ({ date: `1928-07-${String(bookId).padStart(2, '0')}`, precision: 'day' });

function group(year: number | null, statuses: string, overrides: Partial<IssueGroupRow> = {}): IssueGroupRow {
  const codes = { r: 'read', g: 'reading', u: 'unread' } as const;
  const list = [...statuses].map((code) => codes[code as keyof typeof codes]);
  return {
    year,
    bookIds: list.map((_, index) => index + 1),
    statuses: list,
    hasCover: list.map(() => true),
    specialCount: 0,
    preciseDateCount: year === null ? 0 : list.length,
    ...overrides,
  };
}

function storedName(bookId: number, name: string, lockedFields: string[] = []): StoredIssueName {
  return { bookId, relPath: `Edge/${name}.pdf`, lockedFields } as StoredIssueName;
}

function setup(names: StoredIssueName[] = [], naming: { answers?: object; read?: object } | null = null, samples: number[] = []) {
  const repository = {
    findKind: vi.fn().mockResolvedValue({ name: 'Edge', kind: 'periodical', naming }),
    findNewestIssues: vi.fn().mockResolvedValue(new Map()),
    findLibraryNames: vi.fn().mockResolvedValue(new Map()),
    findReadingIssueId: vi.fn().mockResolvedValue(null),
    findNewestCovers: vi.fn().mockResolvedValue(new Map()),
    findIssues: vi.fn((seriesIds: number[], bookIds: number[]) => {
      const issues = new Map(bookIds.map((bookId) => [bookId, { bookId, issue: issueOf(bookId), status: 'unread' }]));
      return Promise.resolve(new Map(seriesIds.map((seriesId) => [seriesId, issues])));
    }),
    findIssueGroups: vi.fn().mockResolvedValue([] as IssueGroupRow[]),
    countIssues: vi.fn().mockResolvedValue({ all: 61, undated: 4 }),
    findIssueFiles: vi.fn().mockResolvedValue([] as IssueFileRow[]),
    findUndatedIssueIds: vi.fn().mockResolvedValue(names.map((row) => row.bookId).filter((bookId) => !samples.includes(bookId))),
    sampleIssueIds: vi.fn().mockResolvedValue(samples),
    findEditableIssueIds: vi.fn((_seriesId: number, bookIds: number[]) => Promise.resolve(bookIds)),
  };
  const seriesRepository = { buildVisibleBooksWhere: vi.fn((libraryIds: number[]) => VISIBLE(libraryIds)) };
  const libraryService = {
    findAccessibleLibraryIds: vi.fn().mockResolvedValue([1, 2]),
    findEditableLibraryIds: vi.fn().mockResolvedValue([1, 2]),
  };
  const coverStore = { versionsFor: vi.fn((ids: number[]) => Promise.resolve(new Map(ids.map((id) => [id, `v${id}`])))) };
  const issueNaming = {
    answer: vi.fn().mockResolvedValue({ decisions: [], changedBookIds: [] }),
    readStoredNames: vi.fn((_seriesId: number, rows: StoredIssueName[]) =>
      Promise.resolve(
        new Map(rows.map((row) => [row.bookId, applyKnownNaming(readIssuePath(row.relPath!.replace(/\.pdf$/, '')), naming ?? {})] as const)),
      ),
    ),
  };
  const issueNames = {
    findIssueNamesByBookIds: vi.fn((_seriesId: number, bookIds: number[]) => Promise.resolve(names.filter((row) => bookIds.includes(row.bookId)))),
    writeIssues: vi.fn((_seriesId: number, writes: { bookId: number }[]) => Promise.resolve(writes.map((write) => write.bookId))),
  };
  const bookService = { followMetadataEdit: vi.fn() };
  const service = new MagazineService(
    repository as never,
    seriesRepository as never,
    libraryService as never,
    coverStore as never,
    issueNaming as never,
    issueNames as never,
    bookService as never,
  );
  return { service, repository, seriesRepository, libraryService, coverStore, issueNaming, issueNames, bookService };
}

describe('MagazineService', () => {
  describe('describeRows', () => {
    it('names the newest issue of each magazine, its covers and its libraries', async () => {
      const { service, repository } = setup();
      const newest = new Map([[EDGE, [{ bookId: 9, hasCover: false }]]]);
      repository.findNewestIssues.mockResolvedValue(newest);
      repository.findNewestCovers.mockResolvedValue(new Map([[EDGE, [8, 7]]]));
      repository.findLibraryNames.mockResolvedValue(new Map([[EDGE, ['Magazines']]]));

      const rows = await service.describeRows(READER, [EDGE, 43], [1]);

      expect(rows.get(EDGE)).toEqual({
        latestIssue: { bookId: 9, issue: issueOf(9), status: 'unread', coverVersion: 'v9' },
        coverBookIds: [8, 7],
        libraryNames: ['Magazines'],
      });
      expect(rows.get(43)).toEqual({ latestIssue: null, coverBookIds: [], libraryNames: [] });
      expect(repository.findNewestIssues).toHaveBeenCalledExactlyOnceWith([EDGE, 43], VISIBLE([1]));
      expect(repository.findNewestCovers).toHaveBeenCalledExactlyOnceWith(newest, VISIBLE([1]));
    });

    it('tells the two numbers of a book apart that is an issue of two magazines', async () => {
      const { service, repository } = setup();
      repository.findNewestIssues.mockResolvedValue(new Map([EDGE, 43].map((seriesId) => [seriesId, [{ bookId: 9, hasCover: true }]])));
      const numbered = (number: string) => new Map([[9, { bookId: 9, issue: { number } }]]);
      repository.findIssues.mockResolvedValue(
        new Map([
          [EDGE, numbered('12')],
          [43, numbered('99')],
        ]) as never,
      );

      const rows = await service.describeRows(READER, [EDGE, 43], [1]);

      expect([EDGE, 43].map((seriesId) => rows.get(seriesId)!.latestIssue!.issue.number)).toEqual(['12', '99']);
    });

    it('asks nothing for a page without magazines', async () => {
      const { service, repository } = setup();

      expect((await service.describeRows(READER, [], [1])).size).toBe(0);
      expect(repository.findNewestIssues).not.toHaveBeenCalled();
    });

    it('applies the content filters of a reader and none for a superuser', async () => {
      const { service, seriesRepository } = setup();

      await service.describeRows(READER, [EDGE], [1]);
      await service.describeRows(makeUser({ isSuperuser: true }), [EDGE], [1]);

      expect(seriesRepository.buildVisibleBooksWhere.mock.calls).toEqual([
        [[1], READER.contentFilters],
        [[1], undefined],
      ]);
    });
  });

  describe('findPageIssues', () => {
    it('gives the newest issue and the one in progress', async () => {
      const { service, repository } = setup();
      repository.findNewestIssues.mockResolvedValue(new Map([[EDGE, [{ bookId: 9, hasCover: true }]]]));
      repository.findReadingIssueId.mockResolvedValue(4);

      await expect(service.findPageIssues(READER, EDGE, [1])).resolves.toMatchObject({ latestIssue: { bookId: 9 }, readingIssue: { bookId: 4 } });
      expect(repository.findReadingIssueId).toHaveBeenCalledWith(EDGE, READER.id, VISIBLE([1]));
    });

    it('gives neither for an empty magazine nobody reads', async () => {
      await expect(setup().service.findPageIssues(READER, EDGE, [1])).resolves.toEqual({ latestIssue: null, readingIssue: null });
    });
  });

  describe('findYears', () => {
    it('lists the newest year first, each with its counts, ends, status and covers', async () => {
      const { service, repository } = setup();
      repository.findIssueGroups.mockResolvedValue([
        group(1926, 'rr', { bookIds: [1, 2] }),
        group(1928, 'rguuu', { bookIds: [11, 12, 13, 14, 15], hasCover: [true, true, true, false, true], specialCount: 1 }),
      ]);

      const { years, undated } = await service.findYears(READER, EDGE, {});

      expect(years.map((year) => year.year)).toEqual([1928, 1926]);
      expect(years[0]).toEqual({
        year: 1928,
        bookCount: 5,
        readCount: 1,
        readingCount: 1,
        specialCount: 1,
        runs: [
          { status: 'read', count: 1 },
          { status: 'reading', count: 1 },
          { status: 'unread', count: 1 },
          { status: 'unread', count: 1 },
          { status: 'unread', count: 1 },
        ],
        first: issueOf(11),
        last: issueOf(15),
        covers: [
          { bookId: 15, coverVersion: 'v15' },
          { bookId: 13, coverVersion: 'v13' },
          { bookId: 12, coverVersion: 'v12' },
        ],
        next: { bookId: 12, issue: issueOf(12), status: 'unread', coverVersion: 'v12' },
      });
      expect(undated).toBeNull();
    });

    it.each([
      ['the issue in progress, the latest when there are several', 'ugugu', 4],
      ['the oldest unread one otherwise, though newer ones are read', 'rurru', 2],
      ['nothing in a year read to its end', 'rrr', undefined],
    ])('offers %s', async (_case, statuses, bookId) => {
      const { service, repository } = setup();
      repository.findIssueGroups.mockResolvedValue([group(1928, statuses)]);

      const { years } = await service.findYears(READER, EDGE, {});

      expect(years[0]!.next?.bookId).toBe(bookId);
    });

    it('uses precise dates for the range and offers their covers first', async () => {
      const { service, repository } = setup();
      repository.findIssueGroups.mockResolvedValue([group(1928, 'uuuu', { preciseDateCount: 2 })]);

      const { years } = await service.findYears(READER, EDGE, {});

      expect(years[0]).toMatchObject({ first: issueOf(1), last: issueOf(2) });
      expect(years[0]!.covers.map(({ bookId }) => bookId)).toEqual([2, 1, 4]);
    });

    it('reads only the issues it names, however many a year has', async () => {
      const { service, repository } = setup();
      repository.findIssueGroups.mockResolvedValue([group(1928, 'u'.repeat(366))]);

      await service.findYears(READER, EDGE, {});

      expect(repository.findIssues).toHaveBeenCalledExactlyOnceWith([EDGE], [1, 366, 365, 364], READER.id);
    });

    describe('the undated issues', () => {
      const names = [storedName(1, 'Edge 07-1993'), storedName(2, 'Edge 08-1993'), storedName(3, 'Cover scan')];

      it('come apart, without ends, saying how many of their names one answer would date', async () => {
        const { service, repository } = setup(names);
        repository.findIssueGroups.mockResolvedValue([group(1928, 'r', { bookIds: [9] }), group(null, 'uuu')]);

        const { years, undated } = await service.findYears(EDITOR, EDGE, {});

        expect(years).toHaveLength(1);
        expect(undated).toMatchObject({ year: null, bookCount: 3, first: null, last: null, needAnswerCount: 2 });
      });

      it('say nothing of answers to a reader who cannot edit, nor when there are too many to read', async () => {
        const made = setup(names);
        made.repository.findIssueGroups.mockResolvedValue([group(null, 'uuu')]);
        expect((await made.service.findYears(READER, EDGE, {})).undated!.needAnswerCount).toBeNull();

        made.repository.findIssueGroups.mockResolvedValue([group(null, 'u'.repeat(5_001))]);
        expect((await made.service.findYears(EDITOR, EDGE, {})).undated!.needAnswerCount).toBeNull();
        expect(made.issueNaming.readStoredNames).not.toHaveBeenCalled();
      });

      it('count only names of libraries the reader may edit, and nothing when there are none', async () => {
        const made = setup(names);
        made.repository.findIssueGroups.mockResolvedValue([group(null, 'uuu')]);
        made.libraryService.findEditableLibraryIds.mockResolvedValue([2]);
        made.repository.findEditableIssueIds.mockResolvedValueOnce([2, 3]).mockResolvedValueOnce([]);

        expect((await made.service.findYears(EDITOR, EDGE, {})).undated!.needAnswerCount).toBe(1);
        expect(made.repository.findEditableIssueIds).toHaveBeenCalledWith(EDGE, [1, 2, 3], [2], VISIBLE([2]));
        expect((await made.service.findYears(EDITOR, EDGE, {})).undated!.needAnswerCount).toBeNull();
      });
    });

    it('reads the libraries a list shows, and the hidden ones only when nothing is left', async () => {
      const { service, repository } = setup();
      const user = { ...READER, settings: { libraryVisibility: { hidden: { series: [2] } } } };

      repository.findIssueGroups.mockResolvedValueOnce([group(1928, 'u')]);
      await service.findYears(user, EDGE, { collapseLinked: true });
      expect(repository.findIssueGroups.mock.calls).toEqual([[{ seriesId: EDGE, userId: user.id, visible: VISIBLE([1]), collapseLinked: true }]]);

      repository.findIssueGroups.mockClear().mockResolvedValue([]);
      await expect(service.findYears(user, EDGE, {})).rejects.toThrow(NotFoundException);
      expect(repository.findIssueGroups.mock.calls.map(([params]) => params.visible)).toEqual([VISIBLE([1]), VISIBLE([1, 2])]);
    });

    it('is empty for a library of the reader that has no issue of it', async () => {
      const { service, repository } = setup();
      repository.findIssueGroups.mockResolvedValue([]);

      await expect(service.findYears(READER, EDGE, { libraryId: 1 })).resolves.toEqual({ years: [], undated: null });
    });

    it('is not found in a library the reader has no access to', async () => {
      const { service, repository } = setup();

      await expect(service.findYears(READER, EDGE, { libraryId: 3 })).rejects.toThrow(NotFoundException);
      expect(repository.findIssueGroups).not.toHaveBeenCalled();
    });

    it.each([null, { name: 'Dune', kind: 'books', naming: null }])('is not found for %o', async (series) => {
      const { service, repository } = setup();
      repository.findKind.mockResolvedValue(series);

      await expect(service.findYears(READER, EDGE, {})).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.findIssueDates(EDITOR, EDGE, {})).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.updateIssueDates(EDITOR, EDGE, {})).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('toStatusRuns', () => {
    const runs = (statuses: string) => toStatusRuns(group(1928, statuses).statuses);

    it('gives every issue its own entry up to sixty', () => {
      expect(runs('u'.repeat(60))).toEqual(Array.from({ length: 60 }, () => ({ status: 'unread', count: 1 })));
      expect(runs('')).toEqual([]);
    });

    it.each([61, 119, 120, 366, 3_000])('sums %i issues into sixty stretches that leave none out', (count) => {
      const stretches = runs('u'.repeat(count));

      expect(stretches).toHaveLength(60);
      expect(stretches.reduce((sum, stretch) => sum + stretch.count, 0)).toBe(count);
      const sizes = stretches.map((stretch) => stretch.count);
      expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
    });

    it('gives a stretch the status most of it has, and never hides an issue in progress', () => {
      const first = (stretch: string): SeriesStatusRun => runs(stretch.repeat(60))[0]!;

      expect(first('rru')).toEqual({ status: 'read', count: 3 });
      expect(first('ruu')).toEqual({ status: 'unread', count: 3 });
      expect(first('ru')).toEqual({ status: 'read', count: 2 });
      expect(first('rrrg')).toEqual({ status: 'reading', count: 4 });
    });
  });

  describe('findIssueDates', () => {
    const row = (bookId: number, overrides: Partial<IssueFileRow> = {}): IssueFileRow =>
      ({
        bookId,
        relPath: `Edge/1993/Edge 0${bookId}-1993.pdf`,
        title: null,
        hasCover: true,
        lockedFields: [],
        issue: { date: null },
        ...overrides,
      }) as IssueFileRow;

    it('lists a page of the undated issues with the file each is read from', async () => {
      const { service, repository } = setup([storedName(7, 'Edge 07-1993')]);
      repository.findIssueFiles.mockResolvedValue([row(7)]);

      const page = await service.findIssueDates(EDITOR, EDGE, {});

      expect(repository.findIssueFiles).toHaveBeenCalledWith({
        seriesId: EDGE,
        libraryIds: [1, 2],
        visible: VISIBLE([1, 2]),
        scope: 'undated',
        page: 0,
        size: 100,
      });
      expect(page).toMatchObject({ total: 4, allCount: 61, undatedCount: 4, page: 0, size: 100 });
      expect(page.items).toEqual([
        expect.objectContaining({
          bookId: 7,
          fileName: 'Edge 07-1993.pdf',
          coverVersion: 'v7',
          dateLocked: false,
          numberLocked: false,
          suggestion: null,
        }),
      ]);
      expect(page.items[0]!.twoWay).toMatchObject({ shape: 'NN-YYYY', token: '07', applied: null });
    });

    it('counts every issue when asked for all', async () => {
      await expect(setup().service.findIssueDates(EDITOR, EDGE, { scope: 'all', page: 1, size: 50 })).resolves.toMatchObject({
        total: 61,
        page: 1,
        size: 50,
      });
    });

    it('suggests what the name says only for an issue without a date, and shows no second reading where there is none', async () => {
      const { service, repository } = setup([storedName(1, 'Edge July 1993 No. 4'), storedName(2, 'Edge July 1993'), storedName(3, 'Edge 14-1993')]);
      repository.findIssueFiles.mockResolvedValue([row(1), row(2, { issue: { date: '1993-08-01' } as never }), row(3)]);

      const { items } = await service.findIssueDates(EDITOR, EDGE, { scope: 'all' });

      expect(items.map((item) => item.suggestion)).toEqual([
        { date: { date: '1993-07-01', precision: 'month', endDate: null }, number: '4', numberEnd: null, volume: null, label: null, special: false },
        null,
        expect.objectContaining({ number: '14' }),
      ]);
      expect(items.map((item) => item.twoWay)).toEqual([null, null, null]);
    });

    it('says which fields a lock on the book protects, and names a book without a file by its title', async () => {
      const { service, repository } = setup();
      repository.findIssueFiles.mockResolvedValue([
        row(1, { lockedFields: ['publishedYear'] }),
        row(2, { lockedFields: ['seriesIndex'] }),
        row(3, { lockedFields: ['seriesName'], relPath: null, title: 'July 1993' }),
      ]);

      const { items } = await service.findIssueDates(EDITOR, EDGE, {});

      expect(items.map((item) => [item.dateLocked, item.numberLocked])).toEqual([
        [true, false],
        [false, true],
        [false, true],
      ]);
      expect(items[2]!.fileName).toBe('July 1993');
    });

    it('shows only libraries whose metadata the user may edit', async () => {
      const { service, repository, libraryService } = setup();
      libraryService.findEditableLibraryIds.mockResolvedValue([2]);

      await service.findIssueDates(EDITOR, EDGE, {});
      expect(repository.findIssueFiles).toHaveBeenCalledWith(expect.objectContaining({ libraryIds: [2], visible: VISIBLE([2]) }));

      repository.findIssueFiles.mockClear();
      await expect(service.findIssueDates(EDITOR, EDGE, { libraryId: 1 })).resolves.toEqual({
        items: [],
        total: 0,
        allCount: 0,
        undatedCount: 0,
        page: 0,
        size: 100,
        questions: [],
      });
      expect(repository.findIssueFiles).not.toHaveBeenCalled();
    });

    describe('questions', () => {
      it('ask once for each way of writing a date, the one that dates most first', async () => {
        const { service } = setup([
          storedName(1, 'Edge 01-1993'),
          storedName(2, 'Edge 03-04-1993'),
          storedName(3, 'Edge 07-1993'),
          storedName(4, 'Cover scan'),
          storedName(5, 'Edge 14-1993'),
        ]);

        const { questions } = await service.findIssueDates(EDITOR, EDGE, {});

        expect(questions).toEqual([
          {
            shape: 'NN-YYYY',
            example: '07-1993',
            asked: '07',
            count: 2,
            options: [
              { answer: 'month', reading: expect.objectContaining({ number: null, date: expect.objectContaining({ date: '1993-07-01' }) }) },
              { answer: 'issue', reading: expect.objectContaining({ number: '7', date: expect.objectContaining({ precision: 'year' }) }) },
            ],
            answer: null,
          },
          expect.objectContaining({ shape: 'NN-NN-YYYY', example: '03-04-1993', asked: null, count: 1 }),
        ]);
      });

      it('leave out a name whose date is locked, which no answer changes', async () => {
        const { service } = setup([storedName(1, 'Edge 07-1993', ['publishedYear'])]);

        expect((await service.findIssueDates(EDITOR, EDGE, {})).questions).toEqual([]);
      });

      it('end with the answers given, so a wrong one can be changed', async () => {
        const { service } = setup([storedName(1, 'Edge 07-1993')], { answers: { 'YYYY-NN': 'month' } });

        const { questions } = await service.findIssueDates(EDITOR, EDGE, {});

        expect(questions!.map(({ shape, answer, count }) => [shape, answer, count])).toEqual([
          ['NN-YYYY', null, 1],
          ['YYYY-NN', 'month', 0],
        ]);
      });

      it('show how the dated names are read when nobody was asked, so that can be changed too', async () => {
        const { service, repository } = setup(
          [storedName(1, 'Edge 1993-07'), storedName(2, 'Edge 1993-08'), storedName(3, 'Edge July 1993'), storedName(4, 'Edge 07-1993')],
          { read: { 'NN-YYYY': 'issue' } },
          [1, 2, 3, 4],
        );

        const { questions } = await service.findIssueDates(EDITOR, EDGE, {});

        expect(repository.sampleIssueIds).toHaveBeenCalledWith(EDGE, [1, 2], VISIBLE([1, 2]), 300);
        expect(questions).toEqual([
          expect.objectContaining({
            shape: 'YYYY-NN',
            example: expect.stringMatching(/^1993-0[78]$/),
            asked: expect.any(String),
            count: 0,
            answer: 'month',
            isAssumed: true,
          }),
          expect.objectContaining({ shape: 'NN-YYYY', example: '07-1993', asked: '07', count: 0, answer: 'issue', isAssumed: true }),
        ]);
        expect(questions![0]!.options.map((option) => option.answer)).toEqual(['month', 'issue']);
      });

      it('come with the first page only', async () => {
        const { service, repository } = setup([storedName(1, 'Edge 07-1993')]);

        expect(await service.findIssueDates(EDITOR, EDGE, { page: 1 })).not.toHaveProperty('questions');
        expect(repository.findUndatedIssueIds).not.toHaveBeenCalled();
      });

      it('say that they count a minimum once a magazine has more undated issues than are read', async () => {
        const { service, repository } = setup([storedName(1, 'Edge 07-1993')]);
        repository.findUndatedIssueIds.mockResolvedValue(Array.from({ length: 5_000 }, (_, index) => index + 1));

        const { questions } = await service.findIssueDates(EDITOR, EDGE, {});

        expect(repository.findUndatedIssueIds).toHaveBeenCalledWith(EDGE, [1, 2], VISIBLE([1, 2]), 5_000);
        expect(questions![0]).toMatchObject({ count: 1, countIsMinimum: true });
      });
    });
  });

  describe('updateIssueDates', () => {
    const july = { date: '1993-07-01', precision: 'month' as const, endDate: null };
    const writesFor = async (edit: Partial<IssueDateEdit>, lockedFields: string[] = []) => {
      const made = setup([storedName(1, 'Edge 07-1993', lockedFields)]);
      const result = await made.service.updateIssueDates(EDITOR, EDGE, { edits: [{ bookId: 1, ...edit }] });
      return { ...made, result, writes: made.issueNames.writeIssues.mock.calls[0]![1] };
    };

    it('writes only what an edit names', async () => {
      expect((await writesFor({ date: july })).writes).toEqual([
        { bookId: 1, date: { publishedDate: '1993-07-01', publishedYear: 1993, publishedDatePrecision: 'month', issueEndDate: null } },
      ]);
      expect((await writesFor({ date: null })).writes).toEqual([
        { bookId: 1, date: { publishedDate: null, publishedYear: null, publishedDatePrecision: null, issueEndDate: null } },
      ]);
      expect((await writesFor({ number: '7', numberEnd: '8' })).writes).toEqual([{ bookId: 1, number: { number: '7', numberEnd: '8' } }]);
      expect((await writesFor({ number: null, numberEnd: '8' })).writes).toEqual([{ bookId: 1, number: { number: null, numberEnd: null } }]);
      expect((await writesFor({ label: '  Annual ', special: true })).writes).toEqual([{ bookId: 1, label: 'Annual', special: true }]);
      expect((await writesFor({ label: ' ' })).writes).toEqual([{ bookId: 1, label: null }]);
      expect((await writesFor({})).writes).toEqual([]);
    });

    it('stores an issue known by its year as a year', async () => {
      expect((await writesFor({ date: { date: '1993-01-01', precision: 'year', endDate: null } })).writes).toEqual([
        { bookId: 1, date: { publishedDate: null, publishedYear: 1993, publishedDatePrecision: 'year', issueEndDate: null } },
      ]);
    });

    it('leaves locked fields alone, writes the rest and says so', async () => {
      const dateLocked = await writesFor({ date: july, label: 'Annual', number: '7' }, ['publishedYear']);
      expect(dateLocked.writes).toEqual([{ bookId: 1, number: { number: '7', numberEnd: null } }]);
      expect(dateLocked.result).toEqual({ updated: 1, skippedLocked: 1, undatedCount: 4 });

      for (const field of ['seriesIndex', 'seriesName']) {
        const numberLocked = await writesFor({ number: '7' }, [field]);
        expect(numberLocked.writes).toEqual([]);
        expect(numberLocked.result).toMatchObject({ updated: 0, skippedLocked: 1 });
        expect(numberLocked.bookService.followMetadataEdit).not.toHaveBeenCalled();
      }
    });

    it('writes nothing at all when one of the books is no issue of this magazine the user may edit', async () => {
      const { service, repository, issueNaming, issueNames } = setup([storedName(1, 'Edge 07-1993')]);
      repository.findEditableIssueIds.mockResolvedValue([1]);

      await expect(
        service.updateIssueDates(EDITOR, EDGE, {
          answers: { 'NN-YYYY': 'month' },
          edits: [
            { bookId: 1, date: july },
            { bookId: 99, date: july },
          ],
        }),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(repository.findEditableIssueIds).toHaveBeenCalledWith(EDGE, [1, 99], [1, 2], VISIBLE([1, 2]));
      expect(issueNaming.answer).not.toHaveBeenCalled();
      expect(issueNames.writeIssues).not.toHaveBeenCalled();
    });

    it('reads the names by an answer before it applies edits, and follows up every book once', async () => {
      const { service, issueNaming, issueNames, bookService } = setup([storedName(1, 'Edge 07-1993'), storedName(2, 'Edge 08-1993')]);
      issueNaming.answer.mockResolvedValue({ decisions: [], changedBookIds: [1, 2] });

      const result = await service.updateIssueDates(EDITOR, EDGE, { answers: { 'NN-YYYY': 'month' }, edits: [{ bookId: 1, date: null }] });

      expect(issueNaming.answer).toHaveBeenCalledExactlyOnceWith(EDGE, { 'NN-YYYY': 'month' }, [1, 2]);
      expect(issueNaming.answer.mock.invocationCallOrder[0]).toBeLessThan(issueNames.writeIssues.mock.invocationCallOrder[0]!);
      expect(result.updated).toBe(2);
      expect(bookService.followMetadataEdit).toHaveBeenCalledExactlyOnceWith([1, 2], EDITOR.id);
    });

    it('gives no answer when none was sent', async () => {
      const { service, issueNaming } = setup();

      await service.updateIssueDates(EDITOR, EDGE, { answers: {} });

      expect(issueNaming.answer).not.toHaveBeenCalled();
    });

    it('takes no answer from a user who may edit none of its issues', async () => {
      const { service, repository, libraryService, issueNaming } = setup();
      libraryService.findEditableLibraryIds.mockResolvedValue([3]);
      repository.countIssues.mockResolvedValue({ all: 0, undated: 0 });

      await expect(service.updateIssueDates(EDITOR, EDGE, { answers: { 'NN-YYYY': 'month' } })).rejects.toBeInstanceOf(ForbiddenException);

      expect(issueNaming.answer).not.toHaveBeenCalled();
    });
  });
});
