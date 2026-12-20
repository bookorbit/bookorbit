import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { basename } from 'node:path';

import {
  type BookIssue,
  ISSUE_LABEL_MAX_LENGTH,
  ISSUE_SHAPE_ANSWERS,
  type IssueDateEdit,
  type IssueDateQuestion,
  type IssueDateRow,
  type IssueDatesPage,
  type IssueNameAnswer,
  type IssueNameReading,
  type IssueNameShape,
  type IssueNameTwoWay,
  Permission,
  SERIES_YEAR_RUN_LIMIT,
  type SeriesIssue,
  type SeriesIssueGroup,
  type SeriesStatusRun,
  type SeriesSummary,
  type SeriesYears,
  type UpdateIssueDatesResult,
} from '@bookorbit/types';
import { withoutHiddenLibraries } from '../../common/library-visibility/library-visibility';
import type { RequestUser } from '../../common/types/request-user';
import { issueDateColumns } from '../../common/utils/published-date-precision.utils';
import { BookCoverStore } from '../book-cover-store/book-cover-store.service';
import { BookService } from '../book/book.service';
import { LibraryService } from '../library/library.service';
import { IssueNamingRepository, type IssueWrite } from '../metadata/issue-naming/issue-naming.repository';
import { IssueNamingService } from '../metadata/issue-naming/issue-naming.service';
import type { ListIssueDatesDto, UpdateIssueDatesDto } from './dto/issue-dates.dto';
import { type IssueGroupRow, type IssueRow, MagazineRepository } from './magazine.repository';
import { SeriesRepository } from './series.repository';
import { askedNumber, clearestExample, datedPartOf } from './utils/issue-question.utils';

const YEAR_COVERS = 3;
/** Undated names read to count the questions about them. Past it the page says how many lack a date and no more, and the dates window counts a minimum. */
const QUESTION_NAME_LIMIT = 5_000;
/** Names read to see how the dated issues are named, which a person can then correct for all of them. */
const SAMPLE_SIZE = 300;

type OpenName = { relPath: string | null; twoWay: IssueNameTwoWay };

type MagazineRowFields = Pick<SeriesSummary, 'latestIssue' | 'coverBookIds' | 'libraryNames'>;

/** Magazines: series whose books are issues in date order. Lists, years and the issue dates window. */
@Injectable()
export class MagazineService {
  constructor(
    private readonly repository: MagazineRepository,
    private readonly seriesRepository: SeriesRepository,
    private readonly libraryService: LibraryService,
    private readonly coverStore: BookCoverStore,
    private readonly issueNaming: IssueNamingService,
    private readonly issueNames: IssueNamingRepository,
    private readonly bookService: BookService,
  ) {}

  /** What a list row of a magazine shows instead of a ladder. Cover versions are the caller's. */
  async describeRows(user: RequestUser, seriesIds: readonly number[], libraryIds: number[]): Promise<Map<number, MagazineRowFields>> {
    if (seriesIds.length === 0) return new Map();
    const visible = this.visibleWhere(user, libraryIds);
    const [newest, libraryNames] = await Promise.all([
      this.repository.findNewestIssues(seriesIds, visible),
      this.repository.findLibraryNames(seriesIds, visible),
    ]);
    const latestIds = seriesIds.flatMap((seriesId) => newest.get(seriesId)?.[0]?.bookId ?? []);
    const [issues, covers] = await Promise.all([this.issuesFor(user, seriesIds, latestIds), this.repository.findNewestCovers(newest, visible)]);
    return new Map(
      seriesIds.map((seriesId) => {
        const books = newest.get(seriesId) ?? [];
        return [
          seriesId,
          {
            latestIssue: books[0] ? (issues.get(seriesId)?.get(books[0].bookId) ?? null) : null,
            coverBookIds: covers.get(seriesId) ?? [],
            libraryNames: libraryNames.get(seriesId) ?? [],
          },
        ];
      }),
    );
  }

  /** The newest issue and the one in progress, for the top of a magazine's page. */
  async findPageIssues(
    user: RequestUser,
    seriesId: number,
    libraryIds: number[],
  ): Promise<{ latestIssue: SeriesIssue | null; readingIssue: SeriesIssue | null }> {
    const visible = this.visibleWhere(user, libraryIds);
    const [newest, readingId] = await Promise.all([
      this.repository.findNewestIssues([seriesId], visible),
      this.repository.findReadingIssueId(seriesId, user.id, visible),
    ]);
    const latestId = newest.get(seriesId)?.[0]?.bookId ?? null;
    const issues = (
      await this.issuesFor(
        user,
        [seriesId],
        [latestId, readingId].filter((id): id is number => id !== null),
      )
    ).get(seriesId);
    return {
      latestIssue: latestId === null ? null : (issues?.get(latestId) ?? null),
      readingIssue: readingId === null ? null : (issues?.get(readingId) ?? null),
    };
  }

  async findYears(user: RequestUser, seriesId: number, options: { libraryId?: number; collapseLinked?: boolean }): Promise<SeriesYears> {
    await this.requireMagazine(seriesId);
    const load = async (libraryIds: number[]) =>
      libraryIds.length === 0
        ? []
        : this.repository.findIssueGroups({
            seriesId,
            userId: user.id,
            visible: this.visibleWhere(user, libraryIds),
            collapseLinked: options.collapseLinked === true,
          });
    const accessible = await this.accessibleLibraryIds(user, options.libraryId);
    const shown = options.libraryId ? accessible : withoutHiddenLibraries(accessible, user, 'series');
    let groups = await load(shown);
    // A magazine kept entirely in hidden libraries still opens with all its issues, as a series does.
    if (groups.length === 0 && shown.length < accessible.length) groups = await load(accessible);
    // A library without issues of it is an empty page; a magazine none of whose issues may be seen is not there at all.
    if (groups.length === 0 && (!options.libraryId || accessible.length === 0)) throw new NotFoundException('Magazine not found');

    const details = (await this.issuesFor(user, [seriesId], groups.flatMap(namedIssues))).get(seriesId) ?? new Map<number, SeriesIssue>();
    const years = groups.filter((group) => group.year !== null).map((group) => toIssueGroup(group, details));
    const undated = groups.find((group) => group.year === null);
    return {
      years: years.reverse(),
      undated: undated
        ? { ...toIssueGroup(undated, details), first: null, last: null, needAnswerCount: await this.countOpenNames(user, seriesId, undated.bookIds) }
        : null,
    };
  }

  async findIssueDates(user: RequestUser, seriesId: number, dto: ListIssueDatesDto): Promise<IssueDatesPage> {
    const magazine = await this.requireMagazine(seriesId);
    const scope = dto.scope ?? 'undated';
    const page = dto.page ?? 0;
    const size = dto.size ?? 100;
    const { libraryIds, visible } = await this.editScope(user, dto.libraryId);
    if (libraryIds.length === 0) return { items: [], total: 0, allCount: 0, undatedCount: 0, page, size, ...(page === 0 ? { questions: [] } : {}) };

    const [counts, rows] = await Promise.all([
      this.repository.countIssues(seriesId, libraryIds, visible),
      this.repository.findIssueFiles({ seriesId, libraryIds, visible, scope, page, size }),
    ]);
    const ids = rows.map((row) => row.bookId);
    const [versions, readings] = await Promise.all([this.coverStore.versionsFor(ids), this.readIssues(seriesId, magazine.name, ids)]);
    const items = rows.map((row): IssueDateRow => {
      const reading = readings.get(row.bookId);
      const undated = row.issue.date === null;
      const numberLocked = row.lockedFields.includes('seriesIndex') || row.lockedFields.includes('seriesName');
      return {
        bookId: row.bookId,
        coverVersion: versions.get(row.bookId) ?? null,
        hasCover: row.hasCover,
        fileName: row.relPath ? basename(row.relPath) : (row.title ?? ''),
        issue: row.issue,
        dateLocked: row.lockedFields.includes('publishedYear'),
        numberLocked,
        twoWay: reading?.twoWay && bothReadings(reading) ? reading.twoWay : null,
        suggestion: undated && reading?.date ? pickNameFields(reading) : null,
      };
    });
    return {
      items,
      total: scope === 'undated' ? counts.undated : counts.all,
      allCount: counts.all,
      undatedCount: counts.undated,
      page,
      size,
      ...(page === 0 ? { questions: await this.findQuestions(seriesId, magazine, libraryIds, visible) } : {}),
    };
  }

  async updateIssueDates(user: RequestUser, seriesId: number, dto: UpdateIssueDatesDto): Promise<UpdateIssueDatesResult> {
    await this.requireMagazine(seriesId);
    const { libraryIds, visible } = await this.editScope(user);
    const edits = dto.edits ?? [];
    const editable = new Set(
      await this.repository.findEditableIssueIds(
        seriesId,
        edits.map((edit) => edit.bookId),
        libraryIds,
        visible,
      ),
    );
    if (edits.some((edit) => !editable.has(edit.bookId))) throw new NotFoundException('One or more issues were not found in this magazine');

    const updated = new Set<number>();
    if (dto.answers && Object.keys(dto.answers).length > 0) {
      // An answer holds for the whole magazine and every file that joins it, so it takes someone who may edit a part of it.
      if ((await this.repository.countIssues(seriesId, libraryIds, visible)).all === 0) {
        throw new ForbiddenException('You cannot edit any issue of this magazine');
      }
      const { changedBookIds } = await this.issueNaming.answer(seriesId, dto.answers, libraryIds);
      for (const bookId of changedBookIds) updated.add(bookId);
    }

    const locks = new Map((await this.issueNames.findIssueNamesByBookIds(seriesId, [...editable])).map((row) => [row.bookId, row.lockedFields]));
    const skipped = new Set<number>();
    const writes = edits.flatMap((edit) => {
      const { write, locked } = toIssueWrite(edit, locks.get(edit.bookId) ?? []);
      if (locked) skipped.add(edit.bookId);
      return write ? [write] : [];
    });
    for (const bookId of await this.issueNames.writeIssues(seriesId, writes)) updated.add(bookId);

    if (updated.size > 0) this.bookService.followMetadataEdit([...updated], user.id);
    const counts = await this.repository.countIssues(seriesId, libraryIds, visible);
    return { updated: updated.size, skippedLocked: skipped.size, undatedCount: counts.undated };
  }

  /** The questions open names raise, then how the other names are read, so a wrong reading can be changed whoever made it. */
  private async findQuestions(
    seriesId: number,
    magazine: { name: string; naming: { answers?: Partial<Record<IssueNameShape, IssueNameAnswer>> } | null },
    libraryIds: readonly number[],
    visible: ReturnType<MagazineService['visibleWhere']>,
  ): Promise<IssueDateQuestion[]> {
    const [undatedIds, sampleIds] = await Promise.all([
      this.repository.findUndatedIssueIds(seriesId, libraryIds, visible, QUESTION_NAME_LIMIT),
      this.repository.sampleIssueIds(seriesId, libraryIds, visible, SAMPLE_SIZE),
    ]);
    const open = new Map<IssueNameShape, OpenName[]>();
    for (const name of await this.readOpenNames(seriesId, magazine.name, undatedIds)) {
      const names = open.get(name.twoWay.shape);
      if (names) names.push(name);
      else open.set(name.twoWay.shape, [name]);
    }
    const ask = (shape: IssueNameShape, names: OpenName[]) => {
      const example = clearestExample(names);
      return {
        shape,
        example: datedPartOf(example),
        asked: askedNumber(example.twoWay),
        options: ISSUE_SHAPE_ANSWERS[shape].map((answer) => ({ answer, reading: example.twoWay.readings[answer]! })),
      };
    };
    const questions = [...open].map(([shape, names]): IssueDateQuestion => ({
      ...ask(shape, names),
      count: names.length,
      ...(undatedIds.length === QUESTION_NAME_LIMIT ? { countIsMinimum: true } : {}),
      answer: null,
    }));
    const answered = Object.entries(magazine.naming?.answers ?? {}).filter(([shape]) => !open.has(shape as IssueNameShape));
    const assumed = new Map<IssueNameShape, OpenName[]>();
    const samples = await this.issueNames.findIssueNamesByBookIds(seriesId, sampleIds);
    const readings = await this.issueNaming.readStoredNames(seriesId, samples, magazine.name);
    for (const { bookId, relPath } of samples) {
      const reading = readings.get(bookId);
      const shape = reading?.twoWay?.shape;
      if (!shape || !bothReadings(reading) || reading.date === null || open.has(shape) || magazine.naming?.answers?.[shape]) continue;
      assumed.set(shape, [...(assumed.get(shape) ?? []), { relPath, twoWay: reading.twoWay! }]);
    }
    return [
      ...questions.sort((a, b) => b.count - a.count),
      ...answered.map(([shape, answer]): IssueDateQuestion => ({ shape: shape as IssueNameShape, example: '', count: 0, options: [], answer })),
      ...[...assumed].map(([shape, names]): IssueDateQuestion => ({
        ...ask(shape, names),
        count: 0,
        answer: answerInForce(names[0]!.twoWay),
        isAssumed: true,
      })),
    ];
  }

  /** Null for someone who may not edit any of them, as for a magazine with too many to read here. */
  private async countOpenNames(user: RequestUser, seriesId: number, undatedIds: readonly number[]): Promise<number | null> {
    if (undatedIds.length > QUESTION_NAME_LIMIT) return null;
    if (!user.isSuperuser && !user.permissions.includes(Permission.LibraryEditMetadata)) return null;
    const { libraryIds, visible } = await this.editScope(user);
    const editableIds = await this.repository.findEditableIssueIds(seriesId, undatedIds, libraryIds, visible);
    if (editableIds.length === 0) return null;
    const magazine = await this.requireMagazine(seriesId);
    return (await this.readOpenNames(seriesId, magazine.name, editableIds)).length;
  }

  /** The names only an answer can date, in the order the books were added. An answer leaves a locked date alone, so those are no reason to ask. */
  private async readOpenNames(seriesId: number, magazineName: string, bookIds: readonly number[]): Promise<OpenName[]> {
    const stored = await this.issueNames.findIssueNamesByBookIds(seriesId, bookIds);
    const readings = await this.issueNaming.readStoredNames(seriesId, stored, magazineName);
    return stored
      .sort((a, b) => a.bookId - b.bookId)
      .flatMap(({ bookId, relPath, lockedFields }) => {
        const reading = readings.get(bookId);
        return reading?.twoWay && isOpen(reading) && !lockedFields.includes('publishedYear') ? [{ relPath, twoWay: reading.twoWay }] : [];
      });
  }

  private async readIssues(seriesId: number, magazineName: string, bookIds: readonly number[]): Promise<Map<number, IssueNameReading>> {
    const stored = await this.issueNames.findIssueNamesByBookIds(seriesId, bookIds);
    return this.issueNaming.readStoredNames(seriesId, stored, magazineName);
  }

  /** By magazine and book id: one book can be a different number of each of two magazines. */
  private async issuesFor(
    user: RequestUser,
    seriesIds: readonly number[],
    bookIds: readonly number[],
  ): Promise<Map<number, Map<number, SeriesIssue>>> {
    const ids = [...new Set(bookIds)];
    const [rows, versions] = await Promise.all([this.repository.findIssues(seriesIds, ids, user.id), this.coverStore.versionsFor(ids)]);
    const withCover = (issues: Map<number, IssueRow>) =>
      new Map([...issues].map(([bookId, row]) => [bookId, { ...row, coverVersion: versions.get(bookId) ?? null }]));
    return new Map([...rows].map(([seriesId, issues]) => [seriesId, withCover(issues)]));
  }

  private async requireMagazine(seriesId: number) {
    const series = await this.repository.findKind(seriesId);
    if (series?.kind !== 'periodical') throw new NotFoundException('Magazine not found');
    return series;
  }

  /** Libraries whose metadata the reader may change. Hidden ones are left out only when a list would show them. */
  private async editScope(user: RequestUser, libraryId?: number) {
    const editable = await this.libraryService.findEditableLibraryIds(user);
    const libraryIds = libraryId ? editable.filter((id) => id === libraryId) : editable;
    return { libraryIds, visible: this.visibleWhere(user, libraryIds) };
  }

  private async accessibleLibraryIds(user: RequestUser, libraryId?: number): Promise<number[]> {
    const ids = await this.libraryService.findAccessibleLibraryIds(user);
    return libraryId ? ids.filter((id) => id === libraryId) : ids;
  }

  private visibleWhere(user: RequestUser, libraryIds: number[]) {
    return this.seriesRepository.buildVisibleBooksWhere(libraryIds, user.isSuperuser ? undefined : user.contentFilters);
  }
}

/** The issues a year's row names: its ends, its newest covers and what to read next. */
function namedIssues(group: IssueGroupRow): number[] {
  const { bookIds } = group;
  return [bookIds[0]!, lastDatedIssue(group), ...newestCovers(group), nextOf(group)].filter((id): id is number => id !== null);
}

function lastDatedIssue({ bookIds, preciseDateCount }: IssueGroupRow): number {
  return bookIds[(preciseDateCount || bookIds.length) - 1]!;
}

function newestCovers({ bookIds, hasCover, preciseDateCount }: IssueGroupRow): number[] {
  const covers: number[] = [];
  for (const [start, end] of [
    [0, preciseDateCount],
    [preciseDateCount, bookIds.length],
  ] as const) {
    for (let index = end - 1; index >= start && covers.length < YEAR_COVERS; index--) if (hasCover[index]) covers.push(bookIds[index]!);
  }
  return covers;
}

function nextOf({ bookIds, statuses }: IssueGroupRow): number | null {
  const reading = statuses.lastIndexOf('reading');
  const index = reading >= 0 ? reading : statuses.indexOf('unread');
  return index >= 0 ? bookIds[index]! : null;
}

function toIssueGroup(group: IssueGroupRow, details: ReadonlyMap<number, SeriesIssue>): SeriesIssueGroup {
  const issueOf = (bookId: number): BookIssue | null => details.get(bookId)?.issue ?? null;
  const next = nextOf(group);
  return {
    year: group.year,
    bookCount: group.bookIds.length,
    readCount: group.statuses.filter((status) => status === 'read').length,
    readingCount: group.statuses.filter((status) => status === 'reading').length,
    specialCount: group.specialCount,
    runs: toStatusRuns(group.statuses),
    first: issueOf(group.bookIds[0]!),
    last: issueOf(lastDatedIssue(group)),
    covers: newestCovers(group).map((bookId) => ({ bookId, coverVersion: details.get(bookId)?.coverVersion ?? null })),
    next: next === null ? null : (details.get(next) ?? null),
  };
}

/** One entry per issue up to the limit; beyond it, equal stretches that take the status most of their issues have. */
export function toStatusRuns(statuses: readonly SeriesStatusRun['status'][]): SeriesStatusRun[] {
  if (statuses.length <= SERIES_YEAR_RUN_LIMIT) return statuses.map((status) => ({ status, count: 1 }));
  return Array.from({ length: SERIES_YEAR_RUN_LIMIT }, (_, index) => {
    const stretch = statuses.slice(
      Math.floor((index * statuses.length) / SERIES_YEAR_RUN_LIMIT),
      Math.floor(((index + 1) * statuses.length) / SERIES_YEAR_RUN_LIMIT),
    );
    const read = stretch.filter((status) => status === 'read').length;
    const status = stretch.includes('reading') ? 'reading' : read * 2 >= stretch.length ? 'read' : 'unread';
    return { status, count: stretch.length };
  });
}

function bothReadings(reading: IssueNameReading): boolean {
  const twoWay = reading.twoWay;
  return !!twoWay && ISSUE_SHAPE_ANSWERS[twoWay.shape].every((answer) => twoWay.readings[answer]);
}

/** A name only an answer can date. */
function isOpen(reading: IssueNameReading): boolean {
  return bothReadings(reading) && reading.twoWay!.applied === null && reading.date === null;
}

/** A name that can be read two ways and has a date is read by what its magazine settled, or else as such names usually are. */
function answerInForce(twoWay: IssueNameTwoWay): IssueNameAnswer {
  return twoWay.applied ?? ISSUE_SHAPE_ANSWERS[twoWay.shape][0];
}

function pickNameFields({ date, number, numberEnd, volume, label, special }: IssueNameReading) {
  return { date, number, numberEnd, volume, label, special };
}

function toIssueWrite(edit: IssueDateEdit, lockedFields: readonly string[]): { write: IssueWrite | null; locked: boolean } {
  const dateLocked = lockedFields.includes('publishedYear');
  const numberLocked = lockedFields.includes('seriesIndex') || lockedFields.includes('seriesName');
  const wantsName = edit.date !== undefined || edit.label !== undefined || edit.special !== undefined;
  const wantsNumber = edit.number !== undefined;
  const write: IssueWrite = { bookId: edit.bookId };
  if (!dateLocked) {
    if (edit.date !== undefined) {
      const columns = issueDateColumns(edit.date);
      write.date = {
        publishedDate: (columns.publishedDate as string | null | undefined) ?? null,
        publishedYear: (columns.publishedYear as number | null | undefined) ?? null,
        publishedDatePrecision: edit.date?.precision ?? null,
        issueEndDate: (columns.issueEndDate as string | null | undefined) ?? null,
      };
    }
    if (edit.label !== undefined) write.label = edit.label?.trim().slice(0, ISSUE_LABEL_MAX_LENGTH) || null;
    if (edit.special !== undefined) write.special = edit.special;
  }
  if (wantsNumber && !numberLocked) write.number = { number: edit.number ?? null, numberEnd: edit.number ? (edit.numberEnd ?? null) : null };
  const changes = Object.keys(write).length > 1;
  return { write: changes ? write : null, locked: (wantsName && dateLocked) || (wantsNumber && numberLocked) };
}
