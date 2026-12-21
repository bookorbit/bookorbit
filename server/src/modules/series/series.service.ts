import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';

import type {
  BooksPage,
  SeriesBooksPage,
  SeriesDetail,
  SeriesKindCounts,
  SeriesNextBookResponse,
  SeriesPage,
  SeriesSummary,
  SeriesUnit,
  SeriesUnitCounts,
  SeriesVolumeSlot,
  SortTextSource,
  UpdateSeriesSortNameResult,
} from '@bookorbit/types';
import {
  Permission,
  READER_OPENABLE_FORMATS,
  SERIES_COVER_PREVIEW_LIMIT,
  SERIES_GAP_PREVIEW_LIMIT,
  seriesRunOf,
  getOpenableFormatsForGroup,
  isOptInReaderFormat,
  isUnplacedInSeries,
  seriesUnitClass,
} from '@bookorbit/types';
import { BookChangesService } from '../../common/book-changes/book-changes.service';
import { MAX_OFFSET_ROWS, isOffsetWithinLimit } from '../../common/constants/pagination.constants';
import { withoutHiddenLibraries } from '../../common/library-visibility/library-visibility';
import type { RequestUser } from '../../common/types/request-user';
import { normalizeSeriesTotalBooks } from '../../common/utils/series-total-books.utils';
import { seriesSortGenerationLanguage } from '../../db/book-sort-title';
import { assembleBookCards } from '../book/utils/assemble-book-cards';
import { BookReadService } from '../book/book-read.service';
import { BookCoverStore, pickCoverVersions } from '../book-cover-store/book-cover-store.service';
import { LibraryService } from '../library/library.service';
import { UserPreferencesService } from '../user-preferences/user-preferences.service';
import { FindNextSeriesBookDto } from './dto/find-next-series-book.dto';
import { ListSeriesBooksDto } from './dto/list-series-books.dto';
import { ListSeriesDto } from './dto/list-series.dto';
import type { UpdateSeriesSortNameDto } from './dto/update-series-sort-name.dto';
import { MagazineService } from './magazine.service';
import { SeriesRepository, type SeriesVolumeMember } from './series.repository';
import { computeSeriesClassGaps, computeSeriesGaps } from './utils/series-gaps.utils';
import { buildVolumeLadder, countSeriesVolumes } from './utils/series-ladder.utils';

/** One series as its ladder: every position it should have, in reading order. */
export interface SeriesLadderEntry {
  seriesId: number;
  name: string;
  unit: SeriesUnit | null;
  slots: SeriesVolumeSlot[];
  /** The book being read, else the first unread. Null once everything owned is read. */
  nextBookId: number | null;
  ownedCount: number;
  finishedCount: number;
  missingCount: number;
}

@Injectable()
export class SeriesService {
  private readonly logger = new Logger(SeriesService.name);

  constructor(
    private readonly seriesRepo: SeriesRepository,
    private readonly bookReadService: BookReadService,
    private readonly libraryService: LibraryService,
    private readonly coverStore: BookCoverStore,
    private readonly magazineService: MagazineService,
    private readonly userPreferences: UserPreferencesService,
    private readonly bookChanges: BookChangesService,
  ) {}

  private assertPaginationWindow(page: number, size: number): void {
    if (!isOffsetWithinLimit(page * size)) {
      throw new BadRequestException(`pagination window is too deep; page * size must be <= ${MAX_OFFSET_ROWS}`);
    }
  }

  async findAll(user: RequestUser, dto: ListSeriesDto): Promise<SeriesPage> {
    const page = dto.page ?? 0;
    const size = dto.size ?? 50;
    this.assertPaginationWindow(page, size);

    const libraryIds = await this.resolveSeriesPageLibraryIds(user, dto.libraryId);
    const result = await this.findPageForLibraries(user, libraryIds, { ...dto, page, size });
    if (result.items.length > 0) await this.attachCoverVersions(result.items);
    return result;
  }

  /**
   * The Series page's list, counts, gaps and ladders over libraries the caller has already narrowed
   * to ones this user may see, such as Library Stats over the reader's Statistics libraries. Rows
   * carry no cover versions.
   */
  async findPageForLibraries(user: RequestUser, libraryIds: number[], dto: Omit<ListSeriesDto, 'libraryId'>): Promise<SeriesPage> {
    const page = dto.page ?? 0;
    const size = dto.size ?? 50;
    if (libraryIds.length === 0) {
      return { items: [], total: 0, page, size, facets: { all: 0, notStarted: 0, inProgress: 0, complete: 0, hasGaps: 0 } };
    }

    const titleOrder = await this.userPreferences.getTitleOrderMode(user.id);
    const result = await this.seriesRepo.findPage({
      q: dto.q,
      page,
      size,
      sort: dto.sort ?? 'name',
      order: dto.order ?? 'asc',
      libraryIds,
      userId: user.id,
      completionStatus: dto.completionStatus,
      author: dto.author,
      kind: dto.kind,
      contentFilters: user.isSuperuser ? undefined : user.contentFilters,
      titleOrder,
    });
    const magazines = await this.magazineService.describeRows(
      user,
      result.items.filter((row) => row.kind === 'periodical').map((row) => row.id),
      libraryIds,
    );

    const items: SeriesSummary[] = result.items.map((row) => {
      const ladder = buildVolumeLadder({
        members: row.members,
        truncated: row.membersTruncated,
        bookCount: row.bookCount,
        expectedBookCount: row.expectedBookCount,
      });
      const counts = ladder.counts ?? { ownedVolumeCount: row.bookCount, readVolumeCount: row.readCount, readingVolumeCount: row.readingCount };

      return {
        id: row.id,
        name: row.name,
        bookCount: row.bookCount,
        workCount: row.workCount,
        readCount: row.readCount,
        readingCount: row.readingCount,
        authors: row.authors,
        coverBookIds: row.coverBookIds,
        lastAddedAt: row.lastAddedAt ?? null,
        libraryNames: row.libraryNames,
        expectedBookCount: normalizeSeriesTotalBooks(row.expectedBookCount) ?? null,
        ownedVolumeCount: counts.ownedVolumeCount,
        readVolumeCount: counts.readVolumeCount,
        readingVolumeCount: counts.readingVolumeCount,
        volumes: ladder.volumes,
        volumesTruncated: ladder.truncated,
        gaps: ladder.gaps.slice(0, SERIES_GAP_PREVIEW_LIMIT),
        gapCount: ladder.gaps.length,
        nextBookId: ladder.next?.bookId ?? null,
        nextIndex: ladder.next?.index ?? null,
        nextTitle: ladder.next?.title ?? null,
        nextUnit: ladder.next?.unit ?? null,
        nextVolumeIndex: ladder.next?.volumeIndex ?? null,
        ...countUnits({
          bookCount: row.bookCount,
          chapter: row.chapterCount,
          issue: row.issueCount,
          unplaced: row.unplacedCount,
          chapterRead: row.chapterReadCount,
          unplacedRead: row.unplacedReadCount,
        }),
        chapterGaps: ladder.chapterGaps.slice(0, SERIES_GAP_PREVIEW_LIMIT),
        chapterGapCount: ladder.chapterGaps.length,
        chapterGapPositions: ladder.chapterGapPositions.slice(0, SERIES_GAP_PREVIEW_LIMIT),
        chapterGapPositionCount: ladder.chapterGapPositions.length,
        kind: row.kind,
        latestIssue: null,
        firstYear: row.firstYear,
        lastYear: row.lastYear,
        ...magazines.get(row.id),
      };
    });

    return { items, total: result.total, facets: result.facets, page: result.page, size: result.size };
  }

  /**
   * A card requests its covers by version, as a book card does, so a cover that changed is a new URL
   * to every cache. Without it the request is the bare path, which a client that missed the change
   * keeps answering with the old image. One lookup serves the whole page, whatever its size.
   */
  private async attachCoverVersions(items: SeriesSummary[]): Promise<void> {
    const previewIdsByItem = items.map((item) => [
      ...new Set([
        ...item.volumes.flatMap((slot) => (slot.bookId === null ? [] : [slot.bookId])).slice(0, SERIES_COVER_PREVIEW_LIMIT),
        ...item.coverBookIds.slice(0, SERIES_COVER_PREVIEW_LIMIT),
      ]),
    ]);
    const versions = await this.coverStore.versionsFor(previewIdsByItem.flat());

    items.forEach((item, index) => {
      item.coverVersionByBookId = pickCoverVersions(previewIdsByItem[index]!, versions);
    });
  }

  /**
   * The whole ladder of a few series, in the order asked for, over libraries the caller has already
   * narrowed to ones this user may see. `slotLimit` bounds each one.
   */
  async findLadders(user: RequestUser, libraryIds: number[], seriesIds: number[], slotLimit: number): Promise<SeriesLadderEntry[]> {
    const rows = await this.seriesRepo.findLadderRows({
      seriesIds,
      userId: user.id,
      libraryIds,
      contentFilters: user.isSuperuser ? undefined : user.contentFilters,
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    return seriesIds.flatMap((seriesId) => {
      const row = byId.get(seriesId);
      if (!row) return [];
      const ladder = buildVolumeLadder({
        members: row.members,
        truncated: row.membersTruncated,
        bookCount: row.members.length,
        expectedBookCount: row.expectedBookCount,
        slotLimit,
      });
      const onLadder = new Set(ladder.volumes.map((slot) => slot.bookId));
      return [
        {
          seriesId,
          name: row.name,
          unit: row.members.find((member) => onLadder.has(member.bookId))?.unit ?? null,
          slots: ladder.volumes,
          nextBookId: ladder.next?.bookId ?? null,
          ownedCount: ladder.counts?.ownedVolumeCount ?? row.members.length,
          finishedCount: ladder.counts?.readVolumeCount ?? 0,
          missingCount: ladder.volumes.filter((slot) => slot.status === 'missing').length,
        },
      ];
    });
  }

  /** Series of each kind the user can browse; together they match the unfiltered total of {@link findAll}. */
  async countByKind(user: RequestUser): Promise<SeriesKindCounts> {
    const libraryIds = withoutHiddenLibraries(await this.libraryService.findAccessibleLibraryIds(user), user, 'series');
    return this.seriesRepo.countSeries({ libraryIds, contentFilters: user.isSuperuser ? undefined : user.contentFilters });
  }

  async findBooks(user: RequestUser, seriesId: number, dto: ListSeriesBooksDto): Promise<SeriesBooksPage> {
    const page = dto.page ?? 0;
    const size = dto.size ?? 50;
    this.assertPaginationWindow(page, size);

    const accessibleLibraryIds = await this.resolveLibraryIds(user, dto.libraryId);
    if (accessibleLibraryIds.length === 0) {
      throw new NotFoundException('Series not found');
    }

    const loadDetail = (libraryIds: number[]) =>
      this.seriesRepo.findDetail({
        seriesId,
        userId: user.id,
        libraryIds,
        contentFilters: user.isSuperuser ? undefined : user.contentFilters,
      });

    const shownLibraryIds = dto.libraryId ? accessibleLibraryIds : withoutHiddenLibraries(accessibleLibraryIds, user, 'series');
    const narrowed = shownLibraryIds.length > 0 && shownLibraryIds.length < accessibleLibraryIds.length;
    let listedLibraryIds = narrowed ? shownLibraryIds : accessibleLibraryIds;
    let detail = await loadDetail(listedLibraryIds);
    // A series kept entirely in hidden libraries still opens, from a book's page, with all its books.
    if (!detail && narrowed) {
      listedLibraryIds = accessibleLibraryIds;
      detail = await loadDetail(listedLibraryIds);
    }

    if (!detail) {
      if (dto.libraryId) {
        const allLibraryIds = await this.resolveLibraryIds(user);
        const existsInAnyLibrary = await loadDetail(allLibraryIds);
        if (existsInAnyLibrary) {
          const emptyInfo: SeriesDetail = {
            id: existsInAnyLibrary.id,
            name: existsInAnyLibrary.name,
            ...(await this.describeSortName(existsInAnyLibrary)),
            canEditSortName: await this.canEditSharedSortName(user, seriesId),
            bookCount: 0,
            workCount: 0,
            readCount: 0,
            ownedVolumeCount: 0,
            readVolumeCount: 0,
            authors: existsInAnyLibrary.authors,
            possibleGaps: [],
            expectedBookCount: existsInAnyLibrary.expectedBookCount ?? null,
            unitCounts: { volume: 0, chapter: 0, issue: 0 },
            chapterGaps: [],
            chapterGapPositions: [],
            chapterReadCount: 0,
            kind: existsInAnyLibrary.kind,
            firstYear: null,
            lastYear: null,
            undatedCount: 0,
            latestIssue: null,
            readingIssue: null,
          };
          return { items: [], total: 0, page, size, seriesInfo: emptyInfo };
        }
      }
      throw new NotFoundException('Series not found');
    }

    const titleOrder = dto.sort === 'title' ? await this.userPreferences.getTitleOrderMode(user.id) : undefined;
    const bookPage = await this.seriesRepo.findBookIds({
      seriesId,
      kind: detail.kind,
      page,
      size,
      sort: dto.sort ?? 'seriesIndex',
      order: dto.order ?? 'asc',
      libraryIds: listedLibraryIds,
      contentFilters: user.isSuperuser ? undefined : user.contentFilters,
      ...(dto.collapseLinked === true ? { collapseLinked: { userId: user.id } } : {}),
      ...(dto.unit ? { unitClass: dto.unit } : {}),
      ...(dto.year === undefined ? {} : { year: dto.year }),
      ...(titleOrder ? { titleOrder } : {}),
    });
    const isMagazine = detail.kind === 'periodical';
    const members = detail.members ?? [];
    // A series with nothing classified keeps exactly the gaps it always had.
    const {
      gaps: possibleGaps,
      chapterGaps,
      chapterGapPositions,
    } = members.some((member) => seriesUnitClass(member.unit) === 'chapter')
      ? computeSeriesClassGaps(members, detail.expectedBookCount)
      : {
          gaps: isMagazine ? [] : computeSeriesGaps(detail.indices, detail.bookCount, detail.expectedBookCount),
          chapterGaps: [],
          chapterGapPositions: [],
        };
    const volumeCounts =
      detail.members && !isMagazine
        ? countSeriesVolumes({ members: detail.members, bookCount: detail.bookCount, expectedBookCount: detail.expectedBookCount })
        : { ownedVolumeCount: detail.bookCount, readVolumeCount: detail.readCount };

    let items: BooksPage['items'] = [];
    if (bookPage.bookIds.length > 0) {
      const cardData = await this.bookReadService.findCardsByBookIds(bookPage.bookIds, user.id);
      const cards = assembleBookCards(
        cardData.rows,
        cardData.authorRows,
        cardData.fileRows,
        cardData.genreRows,
        cardData.progressRows,
        cardData.statusRows,
        cardData.narratorRows,
        cardData.tagRows,
        cardData.seriesMembershipRows,
      );
      await this.coverStore.enrichCardFaces(cards);
      await this.bookReadService.attachCardGuides(cards);
      if (dto.collapseLinked === true) {
        const visibleLibraryIds = await this.resolveLibraryIds(user);
        await this.bookReadService.attachCardLinks(
          cards,
          this.seriesRepo.buildVisibleBooksWhere(visibleLibraryIds, user.isSuperuser ? undefined : user.contentFilters),
        );
      }
      const orderMap = new Map(bookPage.bookIds.map((id, i) => [id, i]));
      items = cards
        .map((card) => {
          const contextualSeries = (card.seriesMemberships ?? []).find((membership) => membership.seriesId === seriesId);
          return contextualSeries
            ? {
                ...card,
                seriesId: contextualSeries.seriesId,
                seriesName: contextualSeries.seriesName,
                seriesIndex: contextualSeries.seriesIndex,
                seriesUnit: contextualSeries.unit ?? null,
                seriesVolumeIndex: seriesRunOf(contextualSeries.unit, contextualSeries.volumeIndex),
                // An issue in two magazines carries the number it has in this one.
                ...(isMagazine && card.issue
                  ? { issue: { ...card.issue, number: contextualSeries.seriesIndex, volume: contextualSeries.volumeIndex ?? null } }
                  : {}),
              }
            : card;
        })
        .sort((a, b) => (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0));
    }

    const seriesInfo: SeriesDetail = {
      id: detail.id,
      name: detail.name,
      ...(await this.describeSortName(detail)),
      canEditSortName: await this.canEditSharedSortName(user, seriesId),
      bookCount: detail.bookCount,
      workCount: detail.workCount,
      readCount: detail.readCount,
      ownedVolumeCount: volumeCounts.ownedVolumeCount,
      readVolumeCount: volumeCounts.readVolumeCount,
      authors: detail.authors,
      possibleGaps,
      expectedBookCount: detail.expectedBookCount ?? null,
      ...(isMagazine
        ? { unitCounts: { volume: 0, chapter: 0, issue: detail.bookCount }, chapterReadCount: detail.readCount }
        : countMemberUnits(detail.bookCount, members)),
      chapterGaps,
      chapterGapPositions,
      kind: detail.kind,
      firstYear: detail.firstYear,
      lastYear: detail.lastYear,
      undatedCount: isMagazine ? detail.undatedCount : 0,
      // Only the first page of a listing draws them; a year's panel and later pages ask for issues alone.
      ...(isMagazine && page === 0 && dto.year === undefined ? await this.magazineService.findPageIssues(user, seriesId, listedLibraryIds) : {}),
    };

    return {
      items,
      total: bookPage.total,
      ...(dto.collapseLinked === true ? { bookTotal: bookPage.bookTotal, workTotal: bookPage.total } : {}),
      page,
      size,
      seriesInfo,
    };
  }

  /**
   * A series is shared by every library holding one of its books, so its Sort Name changes only for
   * someone who may edit all of them. A series the reader cannot see at all is not found, and nothing
   * of the other libraries is named when one of them refuses.
   */
  async updateSortName(user: RequestUser, seriesId: number, dto: UpdateSeriesSortNameDto): Promise<UpdateSeriesSortNameResult> {
    const accessibleLibraryIds = await this.libraryService.findAccessibleLibraryIds(user);
    const visibleLibraryIds =
      accessibleLibraryIds.length === 0
        ? []
        : await this.seriesRepo.findMemberLibraryIds(
            seriesId,
            this.seriesRepo.buildVisibleBooksWhere(accessibleLibraryIds, user.isSuperuser ? undefined : user.contentFilters),
          );
    if (visibleLibraryIds.length === 0) throw new NotFoundException('Series not found');

    if (!(await this.canEditSharedSortName(user, seriesId))) throw new ForbiddenException('You cannot edit this series');

    await this.seriesRepo.setSortName(seriesId, dto.sortName);
    this.bookChanges.notify({ everyone: true });

    const row = await this.seriesRepo.findSortNameRow(seriesId);
    if (!row) throw new NotFoundException('Series not found');
    return this.describeSortName(row);
  }

  private async canEditSharedSortName(user: RequestUser, seriesId: number): Promise<boolean> {
    if (!user.isSuperuser && !user.permissions?.includes(Permission.LibraryEditMetadata)) return false;
    const [editableIds, memberLibraryIds] = await Promise.all([
      this.libraryService.findEditableLibraryIds(user),
      this.seriesRepo.findMemberLibraryIds(seriesId),
    ]);
    const editable = new Set(editableIds);
    return memberLibraryIds.length > 0 && memberLibraryIds.every((id) => editable.has(id));
  }

  /** What the editors show: the filed name, where it came from, and the language that generated it while it is automatic. */
  private async describeSortName(row: {
    id: number;
    name: string;
    sortName: string | null;
    sortNameSource: SortTextSource;
  }): Promise<UpdateSeriesSortNameResult> {
    const languages = row.sortNameSource === 'auto' ? await this.seriesRepo.findMemberLanguages(row.id) : [];
    return {
      sortName: row.sortName ?? row.name,
      sortNameSource: row.sortNameSource,
      sortNameLanguage: seriesSortGenerationLanguage(row.sortNameSource, languages),
    };
  }

  /**
   * Backs the reader's end-of-book handoff. A neighbour the user cannot see, a book with no
   * readable file, and a book outside any series all resolve to null rather than an error, so
   * the reader can ask about every book it opens.
   */
  async findNextBook(user: RequestUser, seriesId: number, bookId: number, dto: FindNextSeriesBookDto): Promise<SeriesNextBookResponse> {
    const libraryIds = await this.resolveLibraryIds(user);
    if (libraryIds.length === 0) return { next: null };

    const row = await this.seriesRepo.findNextReadableBook({
      seriesId,
      bookId,
      libraryIds,
      formats: (dto.formatGroup ? getOpenableFormatsForGroup(dto.formatGroup) : [...READER_OPENABLE_FORMATS]).filter(
        (format) => dto.includeDjvu === true || !isOptInReaderFormat(format),
      ),
      contentFilters: user.isSuperuser ? undefined : user.contentFilters,
    });

    if (!row?.format) return { next: null };

    return {
      next: {
        bookId: row.bookId,
        fileId: row.fileId,
        format: row.format,
        title: row.title,
        seriesIndex: row.seriesIndex,
        seriesUnit: row.seriesUnit ?? null,
        seriesVolumeIndex: seriesRunOf(row.seriesUnit, row.seriesVolumeIndex),
        ...(row.issue ? { issue: row.issue } : {}),
      },
    };
  }

  /** A library filter wins; otherwise the Series page reads every visible library not hidden from it. */
  private async resolveSeriesPageLibraryIds(user: RequestUser, scopedLibraryId?: number): Promise<number[]> {
    const libraryIds = await this.resolveLibraryIds(user, scopedLibraryId);
    return scopedLibraryId ? libraryIds : withoutHiddenLibraries(libraryIds, user, 'series');
  }

  private async resolveLibraryIds(user: RequestUser, scopedLibraryId?: number): Promise<number[]> {
    const accessibleIds = await this.libraryService.findAccessibleLibraryIds(user);

    if (!scopedLibraryId) return accessibleIds;
    return accessibleIds.includes(scopedLibraryId) ? [scopedLibraryId] : [];
  }
}

/**
 * Books per unit, always adding up to the series' book count. Unclassified books count as volumes.
 * In a series without any volume the unplaced ones count with its chapters or issues, so a special
 * does not make a series of issues look like one that holds a volume too.
 */
function countUnits(books: { bookCount: number; chapter: number; issue: number; unplaced: number; chapterRead: number; unplacedRead: number }): {
  unitCounts: SeriesUnitCounts;
  chapterReadCount: number;
} {
  const { chapter, issue, unplaced } = books;
  const volume = Math.max(0, books.bookCount - chapter - issue);
  const joinsChapters = unplaced > 0 && unplaced === volume && chapter + issue > 0;
  if (!joinsChapters) return { unitCounts: { volume, chapter, issue }, chapterReadCount: books.chapterRead };
  return {
    unitCounts: issue > chapter ? { volume: 0, chapter, issue: issue + unplaced } : { volume: 0, chapter: chapter + unplaced, issue },
    chapterReadCount: books.chapterRead + books.unplacedRead,
  };
}

function countMemberUnits(bookCount: number, members: readonly SeriesVolumeMember[]): ReturnType<typeof countUnits> {
  const chapters = members.filter((member) => seriesUnitClass(member.unit) === 'chapter');
  const unplaced = members.filter(isUnplacedInSeries);
  return countUnits({
    bookCount,
    chapter: chapters.filter((member) => member.unit === 'chapter').length,
    issue: chapters.filter((member) => member.unit === 'issue').length,
    unplaced: unplaced.length,
    chapterRead: chapters.filter((member) => member.status === 'read').length,
    unplacedRead: unplaced.filter((member) => member.status === 'read').length,
  });
}
