import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';

import type { BooksPage, SeriesBooksPage, SeriesDetail, SeriesNextBookResponse, SeriesPage, SeriesSummary, SeriesUnitCounts } from '@bookorbit/types';
import {
  READER_OPENABLE_FORMATS,
  SERIES_COVER_PREVIEW_LIMIT,
  SERIES_GAP_PREVIEW_LIMIT,
  seriesRunOf,
  getOpenableFormatsForGroup,
  isOptInReaderFormat,
  isUnplacedInSeries,
  seriesUnitClass,
} from '@bookorbit/types';
import { MAX_OFFSET_ROWS, isOffsetWithinLimit } from '../../common/constants/pagination.constants';
import { withoutHiddenLibraries } from '../../common/library-visibility/library-visibility';
import type { RequestUser } from '../../common/types/request-user';
import { normalizeSeriesTotalBooks } from '../../common/utils/series-total-books.utils';
import { assembleBookCards } from '../book/utils/assemble-book-cards';
import { BookReadService } from '../book/book-read.service';
import { BookCoverStore, pickCoverVersions } from '../book-cover-store/book-cover-store.service';
import { LibraryService } from '../library/library.service';
import { FindNextSeriesBookDto } from './dto/find-next-series-book.dto';
import { ListSeriesBooksDto } from './dto/list-series-books.dto';
import { ListSeriesDto } from './dto/list-series.dto';
import { SeriesRepository, type SeriesVolumeMember } from './series.repository';
import { computeSeriesClassGaps, computeSeriesGaps } from './utils/series-gaps.utils';
import { buildVolumeLadder, countSeriesVolumes } from './utils/series-ladder.utils';

@Injectable()
export class SeriesService {
  private readonly logger = new Logger(SeriesService.name);

  constructor(
    private readonly seriesRepo: SeriesRepository,
    private readonly bookReadService: BookReadService,
    private readonly libraryService: LibraryService,
    private readonly coverStore: BookCoverStore,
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
      contentFilters: user.isSuperuser ? undefined : user.contentFilters,
    });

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

  /** Total series the user can browse; matches the unfiltered total of {@link findAll}. */
  async countAll(user: RequestUser): Promise<number> {
    const libraryIds = withoutHiddenLibraries(await this.libraryService.findAccessibleLibraryIds(user), user, 'series');
    if (libraryIds.length === 0) return 0;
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

    const load = (libraryIds: number[]) =>
      Promise.all([
        this.seriesRepo.findDetail({
          seriesId,
          userId: user.id,
          libraryIds,
          contentFilters: user.isSuperuser ? undefined : user.contentFilters,
        }),
        this.seriesRepo.findBookIds({
          seriesId,
          page,
          size,
          sort: dto.sort ?? 'seriesIndex',
          order: dto.order ?? 'asc',
          libraryIds,
          contentFilters: user.isSuperuser ? undefined : user.contentFilters,
          ...(dto.collapseLinked === true ? { collapseLinked: { userId: user.id } } : {}),
          ...(dto.unit ? { unitClass: dto.unit } : {}),
        }),
      ]);

    const shownLibraryIds = dto.libraryId ? accessibleLibraryIds : withoutHiddenLibraries(accessibleLibraryIds, user, 'series');
    const narrowed = shownLibraryIds.length > 0 && shownLibraryIds.length < accessibleLibraryIds.length;
    let [detail, bookPage] = await load(narrowed ? shownLibraryIds : accessibleLibraryIds);
    // A series kept entirely in hidden libraries still opens, from a book's page, with all its books.
    if (!detail && narrowed) [detail, bookPage] = await load(accessibleLibraryIds);

    if (!detail) {
      if (dto.libraryId) {
        const allLibraryIds = await this.resolveLibraryIds(user);
        const existsInAnyLibrary = await this.seriesRepo.findDetail({
          seriesId,
          userId: user.id,
          libraryIds: allLibraryIds,
          contentFilters: user.isSuperuser ? undefined : user.contentFilters,
        });
        if (existsInAnyLibrary) {
          const emptyInfo: SeriesDetail = {
            id: existsInAnyLibrary.id,
            name: existsInAnyLibrary.name,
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
          };
          return { items: [], total: 0, page, size, seriesInfo: emptyInfo };
        }
      }
      throw new NotFoundException('Series not found');
    }

    const members = detail.members ?? [];
    // A series with nothing classified keeps exactly the gaps it always had.
    const {
      gaps: possibleGaps,
      chapterGaps,
      chapterGapPositions,
    } = members.some((member) => seriesUnitClass(member.unit) === 'chapter')
      ? computeSeriesClassGaps(members, detail.expectedBookCount)
      : { gaps: computeSeriesGaps(detail.indices, detail.bookCount, detail.expectedBookCount), chapterGaps: [], chapterGapPositions: [] };
    const volumeCounts = detail.members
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
              }
            : card;
        })
        .sort((a, b) => (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0));
    }

    const seriesInfo: SeriesDetail = {
      id: detail.id,
      name: detail.name,
      bookCount: detail.bookCount,
      workCount: detail.workCount,
      readCount: detail.readCount,
      ownedVolumeCount: volumeCounts.ownedVolumeCount,
      readVolumeCount: volumeCounts.readVolumeCount,
      authors: detail.authors,
      possibleGaps,
      expectedBookCount: detail.expectedBookCount ?? null,
      ...countMemberUnits(detail.bookCount, members),
      chapterGaps,
      chapterGapPositions,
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
