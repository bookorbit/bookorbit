import { basename } from 'path';

import type {
  BookCard,
  BookMetadataLockField,
  CollapsedSeriesInfo,
  CustomMetadataBookValue,
  CustomMetadataFieldType,
  CustomMetadataPrimitiveValue,
  SeriesKind,
  SeriesUnit,
  UserBookStatus,
} from '@bookorbit/types';
import { BOOK_METADATA_LOCK_FIELDS, compareSeriesPositions, isContentBookFile, normalizeCoverAspectRatio, seriesRunOf } from '@bookorbit/types';
import { type IssueColumns, toBookIssue } from '../../../common/utils/published-date-precision.utils';
import { mediaOverlayCapabilityFromFields } from '../../reader/epub/epub-media-overlay-capability';

const LOCK_FIELD_SET = new Set<string>(BOOK_METADATA_LOCK_FIELDS);

function normalizeLockedFields(raw: string[] | null | undefined): BookMetadataLockField[] {
  if (!raw?.length) return [];
  return raw.filter((f) => LOCK_FIELD_SET.has(f)) as BookMetadataLockField[];
}

type BookRow = {
  id: number;
  libraryId?: number;
  status: string;
  coverAspectRatio: string;
  primaryFileId?: number | null;
  folderPath: string;
  addedAt: Date;
  updatedAt?: Date;
  title: string | null;
  seriesId?: number | null;
  seriesName: string | null;
  seriesIndex: string | null;
  seriesUnit?: SeriesUnit | null;
  seriesVolumeIndex?: string | null;
  publishedDate: string | null;
  publishedYear: number | null;
  language: string | null;
  rating: number | null;
  ratingExact?: number | null;
  metadataScore?: number | null;
  coverSource: string | null;
  lockedFields: string[] | null;
  subtitle: string | null;
  publisher: string | null;
  editionName: string | null;
  pageCount: number | null;
  isbn13: string | null;
  hardcoverId: string | null;
  hardcoverEditionId: string | null;
};

type CollapsedBookRow = BookRow & {
  bookCount: number | null;
  readCount: number | null;
  coverBookIds: number[] | null;
  coverUpdatedAtByBookId?: Record<number, Date | null> | null;
  seriesLatestAddedAt: Date | null;
  firstVolumeBookId: number | null;
  latestVolumeBookId: number | null;
  firstUnreadBookId: number | null;
  firstIssueYear?: number | null;
  lastIssueYear?: number | null;
};

type NameRow = { bookId: number; name: string };
type NarratorRow = { bookId: number; name: string };
type FileRow = {
  bookId: number;
  id: number;
  format: string | null;
  role: string;
  sizeBytes: number | null;
  relPath?: string | null;
  mediaOverlayAvailable?: boolean | null;
  mediaOverlayDurationSeconds?: number | null;
  mediaOverlayCheckedAt?: Date | null;
};
export type CardSeriesMembershipRow = {
  bookId: number;
  seriesId: number;
  seriesName: string;
  seriesIndex: string | null;
  unit?: SeriesUnit | null;
  volumeIndex?: string | null;
  displayOrder: number;
  expectedBookCount?: number | null;
  kind?: SeriesKind;
} & Partial<Omit<IssueColumns, 'seriesIndex' | 'seriesVolumeIndex'>>;
type ProgressRow = { bookFileId: number; percentage: number | null };
type StatusRow = {
  bookId: number;
  status: string;
  source: string;
  startedAt: Date | null;
  finishedAt: Date | null;
  updatedAt: Date;
};
type CustomMetadataRow = {
  bookId: number;
  fieldId: number;
  key: string;
  label: string;
  type: CustomMetadataFieldType;
  displayOrder: number;
  value: CustomMetadataPrimitiveValue;
};

function serializeDateByBookId(values: Record<number, Date | null> | null | undefined): Record<number, string | null> {
  const result: Record<number, string | null> = {};
  for (const [bookId, value] of Object.entries(values ?? {})) {
    result[Number(bookId)] = value?.toISOString() ?? null;
  }
  return result;
}

/** The issue a book is in the first magazine it belongs to. Its file name goes along only while nothing else tells it apart. */
function issueOf(memberships: readonly CardSeriesMembershipRow[] = [], relPath: string | null): Pick<BookCard, 'issue' | 'issueFileName'> {
  const inMagazines = memberships.filter((membership) => membership.kind === 'periodical').sort((a, b) => a.displayOrder - b.displayOrder);
  const [membership] = inMagazines;
  if (!membership) return {};
  const issue = toBookIssue({
    publishedDate: membership.publishedDate ?? null,
    publishedYear: membership.publishedYear ?? null,
    publishedDatePrecision: membership.publishedDatePrecision ?? null,
    issueEndDate: membership.issueEndDate ?? null,
    issueNumberEnd: membership.issueNumberEnd ?? null,
    issueLabel: membership.issueLabel ?? null,
    issueSpecial: membership.issueSpecial ?? null,
    seriesIndex: membership.seriesIndex,
    seriesVolumeIndex: membership.volumeIndex ?? null,
  });
  return issue.date === null && relPath ? { issue, issueFileName: basename(relPath) } : { issue };
}

export function assembleBookCards(
  rows: BookRow[],
  authorRows: NameRow[],
  fileRows: FileRow[],
  genreRows: NameRow[],
  progressRows: ProgressRow[],
  statusRows: StatusRow[] = [],
  narratorRows: NarratorRow[] = [],
  tagRows: NameRow[] = [],
  seriesMembershipRows: CardSeriesMembershipRow[] = [],
  customMetadataRows: CustomMetadataRow[] = [],
): BookCard[] {
  const authorsByBook = new Map<number, string[]>();
  for (const row of authorRows) {
    const list = authorsByBook.get(row.bookId) ?? [];
    list.push(row.name);
    authorsByBook.set(row.bookId, list);
  }

  const filesByBook = new Map<number, Omit<FileRow, 'bookId'>[]>();
  for (const row of fileRows) {
    const list = filesByBook.get(row.bookId) ?? [];
    list.push({
      id: row.id,
      format: row.format,
      role: row.role,
      sizeBytes: row.sizeBytes,
      relPath: row.relPath,
      mediaOverlayAvailable: row.mediaOverlayAvailable,
      mediaOverlayDurationSeconds: row.mediaOverlayDurationSeconds,
      mediaOverlayCheckedAt: row.mediaOverlayCheckedAt,
    });
    filesByBook.set(row.bookId, list);
  }

  const genresByBook = new Map<number, string[]>();
  for (const row of genreRows) {
    const list = genresByBook.get(row.bookId) ?? [];
    list.push(row.name);
    genresByBook.set(row.bookId, list);
  }

  const progressByFileId = new Map<number, number | null>();
  for (const row of progressRows) {
    progressByFileId.set(row.bookFileId, row.percentage);
  }

  const statusByBookId = new Map<number, UserBookStatus>();
  for (const row of statusRows) {
    statusByBookId.set(row.bookId, {
      status: row.status as UserBookStatus['status'],
      source: row.source as UserBookStatus['source'],
      startedAt: row.startedAt?.toISOString() ?? null,
      finishedAt: row.finishedAt?.toISOString() ?? null,
      updatedAt: row.updatedAt.toISOString(),
    });
  }

  const narratorsByBook = new Map<number, string[]>();
  for (const row of narratorRows) {
    const list = narratorsByBook.get(row.bookId) ?? [];
    list.push(row.name);
    narratorsByBook.set(row.bookId, list);
  }

  const tagsByBook = new Map<number, string[]>();
  for (const row of tagRows) {
    const list = tagsByBook.get(row.bookId) ?? [];
    list.push(row.name);
    tagsByBook.set(row.bookId, list);
  }

  const seriesMembershipsByBook = new Map<number, CardSeriesMembershipRow[]>();
  for (const row of seriesMembershipRows) {
    const list = seriesMembershipsByBook.get(row.bookId) ?? [];
    list.push(row);
    seriesMembershipsByBook.set(row.bookId, list);
  }

  const customMetadataByBook = new Map<number, CustomMetadataBookValue[]>();
  for (const row of customMetadataRows) {
    const list = customMetadataByBook.get(row.bookId) ?? [];
    list.push({
      fieldId: row.fieldId,
      key: row.key,
      label: row.label,
      type: row.type as CustomMetadataBookValue['type'],
      displayOrder: row.displayOrder,
      value: row.value,
    });
    customMetadataByBook.set(row.bookId, list);
  }

  return rows.map((row) => {
    const rawFiles = filesByBook.get(row.id) ?? [];
    // A cover or sidecar is never the primary: a book with no content file has none.
    const primaryFile =
      (row.primaryFileId != null ? rawFiles.find((f) => f.id === row.primaryFileId) : undefined) ??
      rawFiles.find((f) => isContentBookFile(f)) ??
      null;
    const files = rawFiles.map((f) => {
      const mediaOverlay = mediaOverlayCapabilityFromFields(f);
      return {
        id: f.id,
        format: f.format,
        role: primaryFile && f.id === primaryFile.id ? 'primary' : f.role,
        sizeBytes: f.sizeBytes,
        ...(mediaOverlay ? { mediaOverlay } : {}),
      };
    });
    const readingProgress = primaryFile != null ? (progressByFileId.get(primaryFile.id) ?? null) : null;

    return {
      id: row.id,
      libraryId: row.libraryId,
      status: row.status,
      coverAspectRatio: normalizeCoverAspectRatio(row.coverAspectRatio),
      title: row.title ?? basename(row.folderPath),
      seriesId: row.seriesId ?? null,
      seriesName: row.seriesName ?? null,
      seriesIndex: row.seriesIndex ?? null,
      seriesUnit: row.seriesUnit ?? null,
      seriesVolumeIndex: seriesRunOf(row.seriesUnit, row.seriesVolumeIndex),
      seriesMemberships: (seriesMembershipsByBook.get(row.id) ?? [])
        .slice()
        .sort((a, b) => a.displayOrder - b.displayOrder || a.seriesId - b.seriesId)
        .map((membership) => ({
          seriesId: membership.seriesId,
          seriesName: membership.seriesName,
          seriesIndex: membership.seriesIndex,
          unit: membership.unit ?? null,
          volumeIndex: membership.volumeIndex ?? null,
          displayOrder: membership.displayOrder,
          expectedBookCount: membership.expectedBookCount ?? null,
          kind: membership.kind ?? 'books',
        })),
      ...issueOf(seriesMembershipsByBook.get(row.id), primaryFile?.relPath ?? null),
      authors: authorsByBook.get(row.id) ?? [],
      files,
      publishedDate: row.publishedDate ?? null,
      publishedYear: row.publishedYear ?? null,
      language: row.language ?? null,
      genres: genresByBook.get(row.id) ?? [],
      rating: row.rating ?? null,
      ratingExact: row.ratingExact ?? null,
      readingProgress,
      readStatus: statusByBookId.get(row.id) ?? null,
      addedAt: row.addedAt.toISOString(),
      updatedAt: row.updatedAt?.toISOString() ?? null,
      coverVersion: `legacy:${(row.updatedAt ?? row.addedAt).toISOString()}`,
      metadataScore: row.metadataScore ?? null,
      hasCover: row.coverSource != null,
      hasMetadataLocks: (row.lockedFields?.length ?? 0) > 0,
      lockedFields: normalizeLockedFields(row.lockedFields),
      subtitle: row.subtitle ?? null,
      publisher: row.publisher ?? null,
      editionName: row.editionName ?? null,
      pageCount: row.pageCount ?? null,
      isbn13: row.isbn13 ?? null,
      hardcoverId: row.hardcoverId ?? null,
      hardcoverEditionId: row.hardcoverEditionId ?? null,
      narrators: narratorsByBook.get(row.id) ?? [],
      tags: tagsByBook.get(row.id) ?? [],
      customMetadata: customMetadataByBook.get(row.id) ?? [],
    };
  });
}

export function assembleCollapsedBookCards(
  rows: CollapsedBookRow[],
  authorRows: NameRow[],
  fileRows: FileRow[],
  genreRows: NameRow[],
  progressRows: ProgressRow[],
  statusRows: StatusRow[] = [],
  narratorRows: NarratorRow[] = [],
  tagRows: NameRow[] = [],
  seriesMembershipRows: CardSeriesMembershipRow[] = [],
  customMetadataRows: CustomMetadataRow[] = [],
): BookCard[] {
  const base = assembleBookCards(
    rows,
    authorRows,
    fileRows,
    genreRows,
    progressRows,
    statusRows,
    narratorRows,
    tagRows,
    seriesMembershipRows,
    customMetadataRows,
  );

  for (let i = 0; i < base.length; i++) {
    const row = rows[i];
    if (row && row.bookCount !== null) {
      const collapsed: CollapsedSeriesInfo = {
        bookCount: row.bookCount,
        readCount: row.readCount ?? 0,
        coverBookIds: row.coverBookIds ?? [],
        coverUpdatedAtByBookId: {
          ...serializeDateByBookId(row.coverUpdatedAtByBookId),
          [row.id]: row.updatedAt?.toISOString() ?? row.addedAt.toISOString(),
        },
        seriesLatestAddedAt: row.seriesLatestAddedAt?.toISOString() ?? null,
        firstVolumeBookId: row.firstVolumeBookId ?? null,
        latestVolumeBookId: row.latestVolumeBookId ?? null,
        firstUnreadBookId: row.firstUnreadBookId ?? null,
        kind: seriesKindOf(base[i]!),
      };
      if (collapsed.kind === 'periodical') {
        collapsed.firstYear = row.firstIssueYear ?? null;
        collapsed.lastYear = row.lastIssueYear ?? null;
      }
      base[i] = { ...base[i]!, collapsedSeries: collapsed };
    }
  }

  return base;
}

function seriesKindOf(card: BookCard): SeriesKind {
  return card.seriesMemberships?.find((membership) => membership.seriesId === card.seriesId)?.kind ?? 'books';
}

/** The order `seriesLeadOrderBySql` gives: newest issue first, the undated ones after them by highest number. */
function compareNewestIssue(a: BookCard, b: BookCard): number {
  const dates = (b.issue?.date ?? '').localeCompare(a.issue?.date ?? '');
  if (dates) return dates;
  const unnumbered = a.issue?.date ? 0 : Number(a.seriesIndex === null) - Number(b.seriesIndex === null);
  return unnumbered || compareSeriesPositions(positionOf(b), positionOf(a)) || (b.issue?.date ? b.id - a.id : a.id - b.id);
}

function issueYearsOf(newestFirst: readonly BookCard[]): Pick<CollapsedSeriesInfo, 'firstYear' | 'lastYear'> {
  const years = newestFirst.flatMap((card) => (card.issue?.date ? [Number(card.issue.date.slice(0, 4))] : []));
  return { firstYear: years.at(-1) ?? null, lastYear: years[0] ?? null };
}

function positionOf(card: BookCard) {
  return { seriesIndex: card.seriesIndex, unit: card.seriesUnit, volumeIndex: card.seriesVolumeIndex };
}

export function collapseBookCards(cards: BookCard[]): BookCard[] {
  const seriesGroups = new Map<string, { firstIndex: number; books: BookCard[] }>();
  const standalones: { index: number; card: BookCard }[] = [];

  for (let i = 0; i < cards.length; i++) {
    const card = cards[i]!;
    if (card.seriesName?.trim()) {
      const key = `${seriesKindOf(card)}:${card.seriesName.trim().toLowerCase()}`;
      const group = seriesGroups.get(key);
      if (group) {
        group.books.push(card);
      } else {
        seriesGroups.set(key, { firstIndex: i, books: [card] });
      }
    } else {
      standalones.push({ index: i, card });
    }
  }

  const result: { index: number; card: BookCard }[] = [];

  for (const [, { firstIndex, books: group }] of seriesGroups) {
    const kind = seriesKindOf(group[0]!);
    const isMagazine = kind === 'periodical';
    const sorted = [...group].sort(
      isMagazine
        ? compareNewestIssue
        : (a, b) => compareSeriesPositions(positionOf(a), positionOf(b)) || new Date(a.addedAt).getTime() - new Date(b.addedAt).getTime(),
    );

    const representative = { ...sorted[0]! };
    const readCount = group.filter((b) => b.readStatus?.status === 'read').length;
    const seriesLatestAddedAt =
      [...group]
        .map((b) => b.addedAt)
        .sort()
        .at(-1) ?? null;

    const coverIds = sorted
      .filter((b) => b.hasCover)
      .slice(0, 4)
      .map((b) => b.id);
    const fallbackIds = sorted.slice(0, 4).map((b) => b.id);

    const firstUnread = sorted.find((b) => b.readStatus?.status !== 'read');
    const lastWithIndex = sorted.findLast((b) => b.seriesIndex !== null);

    representative.collapsedSeries = {
      bookCount: group.length,
      readCount,
      coverBookIds: coverIds.length > 0 ? coverIds : fallbackIds,
      coverUpdatedAtByBookId: Object.fromEntries(group.map((book) => [book.id, book.updatedAt ?? book.addedAt])),
      seriesLatestAddedAt,
      firstVolumeBookId: sorted[0]!.id,
      latestVolumeBookId: (isMagazine ? sorted[0]! : (lastWithIndex ?? sorted[sorted.length - 1]!)).id,
      firstUnreadBookId: firstUnread?.id ?? null,
      kind,
      ...(isMagazine ? issueYearsOf(sorted) : {}),
    };
    result.push({ index: firstIndex, card: representative });
  }

  for (const { index, card } of standalones) {
    result.push({ index, card });
  }

  return result.sort((a, b) => a.index - b.index).map((r) => r.card);
}
