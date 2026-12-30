import { ISSUE_LABEL_MAX_LENGTH, type IssueNameReading, type RegexMetadataFields, type SeriesKind, seriesUnitClass } from '@bookorbit/types';
import { issueDateColumns, touchesPublishedDate, withIssueDetails } from '../../common/utils/published-date-precision.utils';
import { IssueNamingService } from './issue-naming/issue-naming.service';
import {
  type DecidedRegexFields,
  decideRegexFields,
  mergeRegexMetadata,
  type RegexDecisionOptions,
  comicInfoDate,
  silentPathKeepsVolume,
} from './regex/merge-regex-metadata';
import type { FiledSeriesVolume } from './regex/regex-metadata.service';
import { stat } from 'fs/promises';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { and, count, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { audioToolsConfig } from '../../config/config';
import { DB } from '../../db';
import * as schema from '../../db/schema';
import { mapWithConcurrency } from '../../common/utils/batch.utils';
import { isFileDerivedChapterSource, preferredAudioVersion } from '../../common/utils/audiobook-chapters.utils';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { ResponseTooLargeError, readBoundedBytes } from '../../common/utils/bounded-response';
import { isRefusedDestination, safeFetchFollowingRedirects } from '../../common/utils/safe-fetch';
import { inNameOrder } from '../../common/utils/insert-lock-order.utils';
import { isKnownPlaceholderCover } from '../../common/utils/placeholder-cover.utils';
import {
  chooseCanonicalMetadataTextRow,
  normalizeMetadataText,
  normalizeMetadataTextKey,
  normalizeMetadataTextKeySql,
} from '../../common/utils/metadata-text-normalize.utils';
import { normalizePublishedDate, publishedYearFromDateKey } from '../../common/utils/published-date.utils';
import { boundProviderId } from '../../common/utils/provider-id.utils';
import { SeriesIdentityService } from '../../common/services/series-identity.service';
import { SeriesExpectedCountService } from '../../common/services/series-expected-count.service';
import { SeriesMembershipService } from '../../common/services/series-membership.service';
import { refreshPrimaryAuthorSortNamesForAuthors, refreshPrimaryAuthorSortNamesForBooks } from '../../db/book-author-sort-key';
import { applyEmbeddedSortTitles, captureSortInputs, refreshSortTitlesForBooks, touchesSortInputs } from '../../db/book-sort-title';
import { AudiobookChaptersService } from '../audiobook-chapters/audiobook-chapters.service';
import { BookEmbedderService } from '../embedding/book-embedder.service';
import { BookMetadataLockService } from '../book-metadata-lock/book-metadata-lock.service';
import { ComicMetadataRepository } from './comic-metadata.repository';
import { MetadataScoreService } from '../metadata-score/metadata-score.service';
import { NameRulesService } from '../name-rules/name-rules.service';
import { NarratorService } from '../narrator/narrator.service';
import { bookSeries, authors, bookAuthors, bookGenres, bookMetadata, bookTags, genres, tags } from '../../db/schema';
import {
  type AudiobookChapter,
  type ComicMetadataFields,
  type CoverMedium,
  coverShapeFromSize,
  isAudioFormat,
  MIN_COVER_SHORT_SIDE_PX,
} from '@bookorbit/types';
import { chaptersReachLastFile, mergeAudioChapters, type AudioChapterSource } from './extractors/audio-chapter-merge';
import { probeAudioChapters, probeAudioFile, type AudioChapterProbe, type AudioFileProbe } from './extractors/audio.extractor';
import type { FormatExtractOptions, ParsedBookData } from './extractors/format-extractor.interface';
import { METADATA_AUDIO_FORMATS, MetadataExtractionService } from './metadata-extraction.service';
import { openCoverImage, withoutPngText } from './lib/cover';
import { MetadataEventsService, METADATA_AUTHORS_REPLACED } from './metadata-events.service';
import { BookCoverStore } from '../book-cover-store/book-cover-store.service';
import type { BookCoverOrigin } from '../book-cover-store/book-cover-store.repository';

type Db = NodePgDatabase<typeof schema>;
type RelationMutationExecutor = Pick<Db, 'delete' | 'execute' | 'insert' | 'select' | 'update'>;

interface RelationMutationOptions {
  executor?: RelationMutationExecutor;
  emitEvent?: boolean;
}

const MAX_RELATION_NAME_LENGTH = 200;
const MIN_PUBLISHED_YEAR = 1000;
const MAX_PUBLISHED_YEAR = 2200;
const MAX_COVER_DOWNLOADS = 3;
const MAX_COVER_DOWNLOAD_BYTES = 20 * 1024 * 1024;
const COVER_DOWNLOAD_TIMEOUT_MS = 15_000;
const MAX_COVER_REDIRECTS = 5;
const AUDIO_DURATION_PROBE_CONCURRENCY = 4;

/** A fetched cover and how the provider's stated shape fits the slot it is meant for. */
export type CoverDownloadChoice = { url: string; fit?: 'match' | 'unknown' | 'mismatch' };
const NORMALIZED_AUTHOR_NAME_SQL = normalizeMetadataTextKeySql(authors.name);

function normalizePublishedYear(year: number | null | undefined): number | null | undefined {
  if (year === undefined) return undefined;
  if (year === null) return null;
  if (!Number.isInteger(year)) return null;
  if (year < MIN_PUBLISHED_YEAR || year > MAX_PUBLISHED_YEAR) return null;
  return year;
}

export interface MetadataSourceFile {
  key: string;
  absolutePath: string;
  format: string;
}

/** What applying path rules did to a book; `unreadable` means its files could not be read, so nothing was written. */
export type RegexRulesWriteResult = 'updated' | 'unchanged' | 'unreadable';

/** Rules lead when nothing was read from the files or the library ranks regex above the source that was. */
function regexLeads(precedence: string[], selectedKey: string | undefined): boolean {
  const regexIndex = precedence.indexOf('regex');
  const baseIndex = selectedKey ? precedence.indexOf(selectedKey) : -1;
  return !selectedKey || (regexIndex !== -1 && (baseIndex === -1 || regexIndex < baseIndex));
}

/** A name without a number or a volume says nothing about it, so the stored one stays. */
function issueNumberColumns(issue: IssueNameReading): Partial<typeof schema.bookMetadata.$inferInsert> {
  return {
    ...(issue.number === null ? {} : { seriesIndex: issue.number, issueNumberEnd: issue.numberEnd }),
    ...(issue.volume === null ? {} : { seriesUnit: 'issue', seriesVolumeIndex: issue.volume }),
  };
}

/** Likewise for the date and the name on the cover. */
function issueNameColumns(issue: IssueNameReading): Partial<typeof schema.bookMetadata.$inferInsert> {
  return {
    ...(issue.date ? issueDateColumns(issue.date) : {}),
    ...(issue.label === null ? {} : { issueLabel: issue.label.slice(0, ISSUE_LABEL_MAX_LENGTH) }),
    ...(issue.special ? { issueSpecial: true } : {}),
  };
}

/** Where a stored issue may have got what its name does not say, other than from a person. */
export interface IssueOrigins {
  /** The reading of the name the file had before. */
  previous?: IssueNameReading | null;
  /** The number the rule for series folders reads in the same name. */
  seriesFolderNumber?: string | null;
}

type StoredIssue = Pick<
  typeof schema.bookMetadata.$inferSelect,
  'seriesIndex' | 'seriesVolumeIndex' | 'publishedYear' | 'publishedDate' | 'publishedDatePrecision' | 'issueLabel' | 'issueSpecial'
> & { kind: SeriesKind | null };

/**
 * What a name does not say stays, because a person may have filled it in. This is the rest: a detail
 * still as the file's old name gave it, the date inside the file, which is the day it was exported, and
 * the number a book had in a series of books.
 */
function outdatedIssueColumns(
  issue: IssueNameReading,
  stored: StoredIssue,
  origins: IssueOrigins,
  file: ParsedBookData | null,
): { number: Partial<typeof schema.bookMetadata.$inferInsert>; name: Partial<typeof schema.bookMetadata.$inferInsert> } {
  const { previous } = origins;
  const before: Partial<StoredIssue> = previous ? { ...issueNumberColumns(previous), ...issueNameColumns(previous) } : {};
  const fromOldName = (column: keyof StoredIssue) => before[column] != null && before[column] === stored[column];
  const fromSeriesFolder =
    stored.kind !== 'periodical' && !!origins.seriesFolderNumber && Number(origins.seriesFolderNumber) === Number(stored.seriesIndex ?? NaN);

  const fileDate = normalizePublishedDate(file?.publishedDate) ?? null;
  const fileYear = fileDate ? publishedYearFromDateKey(fileDate) : normalizePublishedYear(file?.publishedYear);
  const fromFile =
    fileYear !== null && stored.publishedDatePrecision === null && stored.publishedYear === fileYear && stored.publishedDate === fileDate;
  const dateFromOldName = fromOldName('publishedYear') && (before.publishedDate ?? null) === stored.publishedDate;

  return {
    number: {
      ...(issue.number === null && (fromOldName('seriesIndex') || fromSeriesFolder) ? { seriesIndex: null, issueNumberEnd: null } : {}),
      ...(issue.volume === null && fromOldName('seriesVolumeIndex') ? { seriesVolumeIndex: null } : {}),
    },
    name: {
      ...(issue.date === null && (fromFile || dateFromOldName) ? issueDateColumns(null) : {}),
      ...(issue.label === null && fromOldName('issueLabel') ? { issueLabel: null } : {}),
      ...(!issue.special && previous?.special ? { issueSpecial: false } : {}),
    },
  };
}

@Injectable()
export class MetadataService {
  private readonly logger = new Logger(MetadataService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly extractionService: MetadataExtractionService,
    private readonly scoreService: MetadataScoreService,
    private readonly narratorService: NarratorService,
    private readonly comicMetadataRepository: ComicMetadataRepository,
    private readonly bookMetadataLockService: BookMetadataLockService,
    private readonly coverStore: BookCoverStore,
    private readonly audiobookChapters: AudiobookChaptersService,
    @Inject(audioToolsConfig.KEY) private readonly audioTools: ConfigType<typeof audioToolsConfig>,
    @Optional() private readonly embedder: BookEmbedderService,
    @Optional() private readonly metadataEvents?: MetadataEventsService,
    @Optional() private readonly seriesIdentity?: SeriesIdentityService,
    @Optional() private readonly seriesMemberships?: SeriesMembershipService,
    @Optional() private readonly seriesExpectedCount?: SeriesExpectedCountService,
    @Optional() private readonly issueNaming?: IssueNamingService,
    @Optional() private readonly nameRules?: NameRulesService,
  ) {}

  // ── Public API ───────────────────────────────────────────────────────────────

  async extractAndSave(bookId: number, absolutePath: string, format: string): Promise<void> {
    await this.extractAndSaveIfAvailable(bookId, absolutePath, format);
  }

  async extractAndSaveIfAvailable(bookId: number, absolutePath: string, format: string): Promise<boolean> {
    const event = 'metadata.extract_and_save';
    const startedAt = Date.now();
    this.logger.debug(`[${event}] [start] bookId=${bookId} format=${format} - metadata extraction started`);

    try {
      if (!this.extractionService.supports(format)) {
        this.logger.debug(
          `[${event}] [end] bookId=${bookId} format=${format} durationMs=${Date.now() - startedAt} extractorFound=false - metadata extraction skipped`,
        );
        return false;
      }

      const data = await this.extractionService.extract(absolutePath, format);
      if (!data) {
        this.logger.debug(
          `[${event}] [end] bookId=${bookId} format=${format} durationMs=${Date.now() - startedAt} parsed=false - metadata extraction skipped`,
        );
        return false;
      }

      await Promise.all([
        this.persistMetadata(bookId, data, format),
        data.cover ? this.persistSourceCover(bookId, format, data.cover) : Promise.resolve(),
        this.persistFixedLayout(bookId, absolutePath, data.isFixedLayout),
      ]);

      await this.scoreService.calculateAndSave(bookId);

      this.logger.debug(
        `[${event}] [end] bookId=${bookId} format=${format} durationMs=${Date.now() - startedAt} coverExtracted=${data.cover != null} - metadata extraction completed`,
      );
      return true;
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'Error';
      const errorMessage = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.warn(
        `[${event}] [fail] bookId=${bookId} format=${format} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - metadata extraction failed`,
      );
      throw error;
    }
  }

  async extractAndSaveWithRegex(
    bookId: number,
    sources: MetadataSourceFile[],
    regex: RegexMetadataFields,
    precedence: string[],
    options: RegexDecisionOptions & IssueOrigins = { units: false },
  ): Promise<void> {
    const startedAt = Date.now();
    this.logger.debug(`[metadata.extract_with_regex] [start] bookId=${bookId} sourceCount=${sources.length} - metadata extraction started`);
    try {
      const { base, selected } = await this.readFirstMetadataSource(bookId, sources, regex.issue ? { isbn: false } : undefined);
      const fields = (await this.issueNaming?.read(regex)) ?? regex;
      const data = mergeRegexMetadata(base, fields, regexLeads(precedence, selected?.key), options);
      await this.persistMetadata(bookId, data, selected?.format ?? 'regex', true);
      if (fields.issue) await this.clearOutdatedIssueDetails(bookId, fields, options, base);
      if (selected) {
        if (base?.cover) await this.persistSourceCover(bookId, selected.format, base.cover);
        await this.persistFixedLayout(bookId, selected.absolutePath, base?.isFixedLayout);
      }
      if (fields.issue) await this.issueNaming?.noteStored(bookId, fields.issue);
      await this.scoreService.calculateAndSave(bookId);
      this.logger.debug(
        `[metadata.extract_with_regex] [end] bookId=${bookId} durationMs=${Date.now() - startedAt} fileSourceFound=${selected !== undefined} - metadata extraction completed`,
      );
    } catch (error) {
      this.logger.warn(
        `[metadata.extract_with_regex] [fail] bookId=${bookId} durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - metadata extraction failed`,
      );
      throw error;
    }
  }

  /**
   * Writes only the fields a library's path rules decide for this book, so applying rules to books
   * already in a library leaves every value a file, a provider or a person supplied alone. Covers
   * are not read.
   */
  async applyRegexMetadataRules(
    bookId: number,
    sources: MetadataSourceFile[],
    regex: RegexMetadataFields,
    precedence: string[],
    options: RegexDecisionOptions & IssueOrigins = { units: false },
  ): Promise<RegexRulesWriteResult> {
    const { base, selected, readFailed } = await this.readFirstMetadataSource(bookId, sources, {
      cover: false,
      ...(regex.issue ? { isbn: false } : {}),
    });
    // A file that exists but cannot be read right now is not a file without metadata: letting the
    // rules lead would replace what it says, and an unchanged file is never re-read to repair that.
    if (!base && readFailed) return 'unreadable';
    const fields = (await this.issueNaming?.read(regex)) ?? regex;
    const read = decideRegexFields(base, fields, regexLeads(precedence, selected?.key), options);
    if (Object.keys(read).length === 0) return 'unchanged';
    const decided = (await this.nameRules?.apply(read)) ?? read;
    if (decided.issue) return this.applyIssueRules(bookId, decided, decided.issue, await this.withKnownNaming(fields, options), base);

    const [current] = await this.db
      .select({
        title: bookMetadata.title,
        seriesName: bookMetadata.seriesName,
        seriesIndex: bookMetadata.seriesIndex,
        seriesUnit: bookMetadata.seriesUnit,
        seriesVolumeIndex: bookMetadata.seriesVolumeIndex,
        publishedYear: bookMetadata.publishedYear,
        publishedDate: bookMetadata.publishedDate,
        kind: bookSeries.kind,
      })
      .from(bookMetadata)
      .leftJoin(bookSeries, eq(bookSeries.id, bookMetadata.seriesId))
      .where(eq(bookMetadata.bookId, bookId))
      .limit(1);
    if (!current) return 'unchanged';

    const update: Parameters<BookMetadataLockService['filterAutomatedBookUpdate']>[1] = {};
    if (decided.title !== undefined && decided.title !== current.title) update.title = decided.title;
    const seriesName = normalizeMetadataText(decided.seriesName);
    // A rule for books that names the series of a magazine issue undoes a layout that took its files for issues.
    const leavesMagazine = !!seriesName && current.kind === 'periodical';
    if (seriesName && (seriesName !== current.seriesName || leavesMagazine)) update.seriesName = seriesName;
    if (decided.seriesIndex !== undefined && decided.seriesIndex !== current.seriesIndex) update.seriesIndex = decided.seriesIndex;
    // The unit describes the rule's number, so it only lands on a book that keeps that number.
    const numberAfter = decided.seriesIndex ?? current.seriesIndex;
    const unitChanged =
      decided.seriesUnit !== undefined &&
      numberAfter !== null &&
      Number(numberAfter) === Number(regex.seriesIndex) &&
      !(decided.seriesUnit === null && silentPathKeepsVolume(current, { seriesName: seriesName ?? undefined, seriesIndex: numberAfter })) &&
      (decided.seriesUnit !== current.seriesUnit || (decided.seriesVolumeIndex ?? null) !== current.seriesVolumeIndex);
    // The unit shares the series lock; sending the number with it lets the lock filter decide both.
    if (unitChanged) update.seriesIndex = numberAfter;
    if (Object.prototype.hasOwnProperty.call(decided, 'publishedYear')) {
      const publishedDate = normalizePublishedDate(decided.publishedDate) ?? null;
      const publishedYear = publishedDate ? publishedYearFromDateKey(publishedDate) : normalizePublishedYear(decided.publishedYear);
      if (publishedYear !== current.publishedYear || publishedDate !== current.publishedDate) {
        update.publishedYear = publishedYear;
        update.publishedDate = publishedDate;
      }
    }
    if (decided.authors?.length) {
      const currentAuthors = await this.db
        .select({ name: authors.name })
        .from(bookAuthors)
        .innerJoin(authors, eq(authors.id, bookAuthors.authorId))
        .where(eq(bookAuthors.bookId, bookId))
        .orderBy(bookAuthors.displayOrder);
      const key = (names: (string | null)[]) => names.map((name) => normalizeMetadataTextKey(name)).join('\u0000');
      if (key(decided.authors) !== key(currentAuthors.map((author) => author.name))) update.authors = decided.authors;
    }
    if (Object.keys(update).length === 0) return 'unchanged';

    const { dto: filtered } = await this.bookMetadataLockService.filterAutomatedBookUpdate(bookId, update);
    const scalarFields: Partial<typeof schema.bookMetadata.$inferInsert> = {};
    if (filtered.title !== undefined) scalarFields.title = filtered.title;
    if (filtered.seriesName !== undefined) scalarFields.seriesName = filtered.seriesName;
    if (filtered.seriesIndex !== undefined) scalarFields.seriesIndex = filtered.seriesIndex;
    if (unitChanged && filtered.seriesIndex !== undefined) {
      scalarFields.seriesUnit = decided.seriesUnit;
      scalarFields.seriesVolumeIndex = decided.seriesVolumeIndex ?? null;
    }
    if (filtered.publishedYear !== undefined) {
      scalarFields.publishedYear = filtered.publishedYear;
      scalarFields.publishedDate = filtered.publishedDate ?? null;
    }
    const writesAuthors = filtered.authors !== undefined;
    if (Object.keys(scalarFields).length === 0 && !writesAuthors) return 'unchanged';

    if (Object.keys(scalarFields).length > 0) {
      scalarFields.updatedAt = new Date();
      const kind = leavesMagazine && scalarFields.seriesName !== undefined ? ('books' as const) : undefined;
      if (kind) {
        scalarFields.seriesUnit = decided.seriesUnit ?? null;
        scalarFields.seriesVolumeIndex = decided.seriesVolumeIndex ?? null;
      }
      const patch =
        (await this.seriesIdentity?.resolveMetadataPatch(withIssueDetails(scalarFields), this.db, { kind, bookIds: [bookId] })) ?? scalarFields;
      const sortInputsBefore = touchesSortInputs(patch) ? await captureSortInputs(this.db, [bookId]) : undefined;
      await this.db.update(bookMetadata).set(patch).where(eq(bookMetadata.bookId, bookId));
      if (sortInputsBefore) await refreshSortTitlesForBooks(this.db, [bookId], sortInputsBefore);
      if (scalarFields.seriesName !== undefined || scalarFields.seriesIndex !== undefined)
        await this.seriesMemberships?.syncPrimaryFromMetadata(bookId, this.db, kind);
      else if (touchesPublishedDate(scalarFields)) await this.seriesMemberships?.syncOrderDates([bookId]);
    }
    if (writesAuthors) {
      await this.replaceAuthors(
        bookId,
        filtered.authors!.map((name) => ({ name, sortName: null })),
      );
    }
    await this.scoreService.calculateAndSave(bookId);
    return 'updated';
  }

  /** {@link applyRegexMetadataRules} for a rule that makes the book a magazine issue. */
  private async applyIssueRules(
    bookId: number,
    decided: DecidedRegexFields,
    issue: IssueNameReading,
    origins: IssueOrigins,
    file: ParsedBookData | null,
  ): Promise<RegexRulesWriteResult> {
    const [current] = await this.db
      .select({
        title: bookMetadata.title,
        seriesName: bookMetadata.seriesName,
        seriesIndex: bookMetadata.seriesIndex,
        seriesUnit: bookMetadata.seriesUnit,
        seriesVolumeIndex: bookMetadata.seriesVolumeIndex,
        publishedYear: bookMetadata.publishedYear,
        publishedDate: bookMetadata.publishedDate,
        publishedDatePrecision: bookMetadata.publishedDatePrecision,
        issueEndDate: bookMetadata.issueEndDate,
        issueNumberEnd: bookMetadata.issueNumberEnd,
        issueLabel: bookMetadata.issueLabel,
        issueSpecial: bookMetadata.issueSpecial,
        kind: bookSeries.kind,
      })
      .from(bookMetadata)
      .leftJoin(bookSeries, eq(bookSeries.id, bookMetadata.seriesId))
      .where(eq(bookMetadata.bookId, bookId))
      .limit(1);
    if (!current) return 'unchanged';

    const { dto: filtered } = await this.bookMetadataLockService.filterAutomatedBookUpdate(bookId, {
      title: decided.title,
      seriesName: normalizeMetadataText(decided.seriesName),
      publishedYear: current.publishedYear,
    });
    const outdated = outdatedIssueColumns(issue, current, origins, file);
    const next: Partial<typeof schema.bookMetadata.$inferInsert> = {
      ...(filtered.title !== undefined ? { title: filtered.title } : {}),
      ...(filtered.seriesName ? { seriesName: filtered.seriesName, ...outdated.number, ...issueNumberColumns(issue) } : {}),
      ...(filtered.publishedYear !== undefined ? { ...outdated.name, ...issueNameColumns(issue) } : {}),
    };
    const becomesIssue = next.seriesName !== undefined && current.kind !== 'periodical';
    const changed = Object.entries(next).some(([column, value]) => current[column as keyof typeof current] !== value);
    if (!changed && !becomesIssue) return 'unchanged';

    const patch = (await this.seriesIdentity?.resolveMetadataPatch({ ...next, updatedAt: new Date() }, this.db, { kind: 'periodical' })) ?? next;
    const sortInputsBefore = touchesSortInputs(patch) ? await captureSortInputs(this.db, [bookId]) : undefined;
    await this.db.update(bookMetadata).set(patch).where(eq(bookMetadata.bookId, bookId));
    if (sortInputsBefore) await refreshSortTitlesForBooks(this.db, [bookId], sortInputsBefore);
    if (next.seriesName !== undefined) await this.seriesMemberships?.syncPrimaryFromMetadata(bookId, this.db, 'periodical');
    else await this.seriesMemberships?.syncOrderDates([bookId]);
    await this.issueNaming?.noteStored(bookId, issue);
    await this.scoreService.calculateAndSave(bookId);
    return 'updated';
  }

  private async withKnownNaming(fields: RegexMetadataFields, origins: IssueOrigins): Promise<IssueOrigins> {
    if (!origins.previous || !this.issueNaming) return origins;
    return { ...origins, previous: (await this.issueNaming.read({ ...fields, issue: origins.previous })).issue };
  }

  /** {@link outdatedIssueColumns} for an issue whose details are already written. */
  private async clearOutdatedIssueDetails(
    bookId: number,
    fields: RegexMetadataFields,
    options: IssueOrigins,
    file: ParsedBookData | null,
  ): Promise<void> {
    const [stored] = await this.db
      .select({
        seriesIndex: bookMetadata.seriesIndex,
        seriesVolumeIndex: bookMetadata.seriesVolumeIndex,
        publishedYear: bookMetadata.publishedYear,
        publishedDate: bookMetadata.publishedDate,
        publishedDatePrecision: bookMetadata.publishedDatePrecision,
        issueLabel: bookMetadata.issueLabel,
        issueSpecial: bookMetadata.issueSpecial,
        kind: bookSeries.kind,
      })
      .from(bookMetadata)
      .leftJoin(bookSeries, eq(bookSeries.id, bookMetadata.seriesId))
      .where(eq(bookMetadata.bookId, bookId))
      .limit(1);
    if (!stored || !fields.issue) return;
    const issue = { ...fields.issue, date: fields.issue.date ?? comicInfoDate(file) };
    const { number, name } = outdatedIssueColumns(issue, stored, await this.withKnownNaming(fields, options), file);
    if (Object.keys(number).length === 0 && Object.keys(name).length === 0) return;

    const locks = await this.bookMetadataLockService.filterAutomatedBookUpdate(bookId, {
      seriesIndex: stored.seriesIndex,
      publishedYear: stored.publishedYear,
    });
    const patch = {
      ...(locks.dto.seriesIndex === undefined ? {} : number),
      ...(locks.dto.publishedYear === undefined ? {} : name),
    };
    if (Object.keys(patch).length === 0) return;
    await this.db
      .update(bookMetadata)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(bookMetadata.bookId, bookId));
    await this.seriesMemberships?.syncPrimaryFromMetadata(bookId);
  }

  /**
   * Gives a book back the volume its file was filed under. Path rules read the path the file was
   * given, and a naming pattern need not leave the number or its marker there to be read, so the
   * volume would be lost and the book's next rename would move it out. A volume the path does name
   * stands, as does a number that is no longer the one filed.
   */
  async keepFiledVolume(bookId: number, filed: FiledSeriesVolume): Promise<void> {
    const [current] = await this.db
      .select({
        seriesName: bookMetadata.seriesName,
        seriesIndex: bookMetadata.seriesIndex,
        seriesVolumeIndex: bookMetadata.seriesVolumeIndex,
      })
      .from(bookMetadata)
      .where(eq(bookMetadata.bookId, bookId))
      .limit(1);
    if (!current?.seriesName || current.seriesVolumeIndex !== null) return;
    if (current.seriesIndex === null || Number(current.seriesIndex) !== Number(filed.seriesIndex)) return;

    // The unit and volume share the series number's lock.
    const { dto: filtered } = await this.bookMetadataLockService.filterAutomatedBookUpdate(bookId, { seriesIndex: current.seriesIndex });
    if (filtered.seriesIndex === undefined) return;

    await this.db
      .update(bookMetadata)
      .set({ seriesUnit: filed.seriesUnit, seriesVolumeIndex: filed.seriesVolumeIndex, updatedAt: new Date() })
      .where(eq(bookMetadata.bookId, bookId));
    await this.seriesMemberships?.syncPrimaryFromMetadata(bookId);
  }

  /** The first configured source that yields metadata, with a failing source logged and skipped. */
  private async readFirstMetadataSource(
    bookId: number,
    sources: MetadataSourceFile[],
    options?: FormatExtractOptions,
  ): Promise<{ base: ParsedBookData | null; selected: MetadataSourceFile | undefined; readFailed: boolean }> {
    let readFailed = false;
    for (const source of sources) {
      const sourceStartedAt = Date.now();
      try {
        const base = options
          ? await this.extractionService.extract(source.absolutePath, source.format, options)
          : await this.extractionService.extract(source.absolutePath, source.format);
        if (base) return { base, selected: source, readFailed };
      } catch (error) {
        readFailed = true;
        this.logger.warn(
          `[metadata.extract_source] [fail] bookId=${bookId} source="${sanitizeLogValue(source.key)}" format="${sanitizeLogValue(source.format)}" durationMs=${Date.now() - sourceStartedAt} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - file metadata extraction failed; continuing with remaining sources and regex`,
        );
      }
    }
    return { base: null, selected: undefined, readFailed };
  }

  // Called when ebook is the winner but audio files are also present.
  // Saves audio-specific fields that no ebook format can provide, plus audio provider IDs, and the
  // track's art into the audio slot. The leading source owns the ebook slot, and a custom audio
  // cover survives because this write never overwrites one.
  async extractAudioChaptersAndNarrators(bookId: number, absolutePath: string, format: string): Promise<void> {
    if (!this.extractionService.supports(format)) return;
    const data = await this.extractionService.extract(absolutePath, format);
    if (!data) return;

    const { dto: filtered } = await this.bookMetadataLockService.filterAutomatedBookUpdate(bookId, {
      audibleId: boundProviderId('audibleId', data.audibleId),
      librofmId: boundProviderId('librofmId', data.librofmId),
      audioMetadata: {
        // Omitted when the tags name none: this pass fills in fields the shared metadata source
        // cannot carry, so an untagged file must not erase narrators another source already set.
        ...(data.narrators && data.narrators.length > 0 ? { narrators: data.narrators } : {}),
        chapters: data.chapters && data.chapters.length > 0 ? data.chapters : null,
      },
    });

    const updates: Promise<unknown>[] = [];

    if (filtered.audibleId !== undefined) {
      updates.push(this.db.update(bookMetadata).set({ audibleId: filtered.audibleId, updatedAt: new Date() }).where(eq(bookMetadata.bookId, bookId)));
    }

    if (filtered.librofmId !== undefined) {
      updates.push(this.db.update(bookMetadata).set({ librofmId: filtered.librofmId, updatedAt: new Date() }).where(eq(bookMetadata.bookId, bookId)));
    }

    if (filtered.audioMetadata?.chapters !== undefined) {
      updates.push(this.audiobookChapters.applyFileChapters(bookId, filtered.audioMetadata.chapters));
    }

    if (filtered.audioMetadata?.narrators !== undefined) {
      updates.push(this.narratorService.replaceForBook(bookId, filtered.audioMetadata.narrators));
    }

    if (data.cover) {
      updates.push(this.coverStore.saveExtracted(bookId, 'audio', data.cover, { origin: 'embedded', overwrite: false, skipIfUnchanged: true }));
    }

    await Promise.all(updates);
  }

  /**
   * Saves a fetched cover into one slot, trying the choices in order. An image that is too small or
   * the wrong shape for the slot moves on to the next choice, up to three downloads, and is kept
   * only as a last resort for an empty slot: a wrong-shape image never replaces a cover. A cover the
   * user picked by hand skips the shape check.
   */
  async downloadAndSaveCover(
    choices: readonly CoverDownloadChoice[],
    bookId: number,
    medium: CoverMedium,
    options: { userChosen?: boolean } = {},
  ): Promise<boolean> {
    const event = 'metadata.cover_download';
    const startedAt = Date.now();
    const checkShape = options.userChosen !== true;
    this.logger.debug(`[${event}] [start] bookId=${bookId} medium=${medium} choices=${choices.length} - cover download started`);

    try {
      const lockField = medium === 'ebook' ? 'cover' : 'audioCover';
      if (await this.bookMetadataLockService.isFieldLocked(bookId, lockField)) {
        this.logger.debug(
          `[${event}] [end] bookId=${bookId} medium=${medium} durationMs=${Date.now() - startedAt} saved=false locked=true - cover download skipped`,
        );
        return false;
      }
      const slotFilled = checkShape ? await this.coverStore.hasActiveSlot(bookId, medium) : false;

      let lastResort: Buffer | null = null;
      let downloads = 0;
      let skipped = 0;
      let saved = false;
      for (const choice of choices) {
        if (downloads >= MAX_COVER_DOWNLOADS) break;
        if (checkShape && choice.fit === 'mismatch' && (slotFilled || lastResort)) continue;
        downloads++;
        const bytes = await this.fetchCoverBytes(choice.url);
        if (!bytes) {
          skipped++;
          continue;
        }
        if (!checkShape) {
          saved = await this.persistDownloadedCover(bookId, medium, bytes);
          break;
        }
        const fit = await this.measureCoverFit(bytes, medium);
        if (fit === 'fits') {
          saved = await this.persistDownloadedCover(bookId, medium, bytes);
          break;
        }
        skipped++;
        if (fit === 'wrong_shape' && !slotFilled && !lastResort) lastResort = bytes;
      }
      if (!saved && lastResort) saved = await this.persistDownloadedCover(bookId, medium, lastResort);

      this.logger.debug(
        `[${event}] [end] bookId=${bookId} medium=${medium} durationMs=${Date.now() - startedAt} downloads=${downloads} skipped=${skipped} saved=${saved} - cover download completed`,
      );
      if (!saved) return false;
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'Error';
      const errorMessage = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.warn(
        `[${event}] [fail] bookId=${bookId} medium=${medium} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - cover download failed`,
      );
      return false;
    }

    await this.scoreService.calculateAndSave(bookId);
    return true;
  }

  private async fetchCoverBytes(url: string): Promise<Buffer | null> {
    let res: Response;
    try {
      res = await safeFetchFollowingRedirects(url, { signal: AbortSignal.timeout(COVER_DOWNLOAD_TIMEOUT_MS) }, { maxRedirects: MAX_COVER_REDIRECTS });
    } catch (error) {
      // A cover URL comes from a provider's answer or a person's input, so one that is refused (a
      // private address, a bad scheme, a redirect loop) skips that choice rather than the whole download.
      if (!isRefusedDestination(error)) throw error;
      this.logger.warn(`[metadata.cover_download] [fail] errorClass=${error.name} error="${sanitizeLogValue(error.message)}" - cover URL refused`);
      return null;
    }
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => undefined);
      return null;
    }

    try {
      const bytes = await readBoundedBytes(res, MAX_COVER_DOWNLOAD_BYTES);
      return bytes.length > 0 ? bytes : null;
    } catch (error) {
      if (error instanceof ResponseTooLargeError) return null;
      throw error;
    }
  }

  private async measureCoverFit(bytes: Buffer, medium: CoverMedium): Promise<'fits' | 'wrong_shape' | 'unusable'> {
    let width: number | undefined;
    let height: number | undefined;
    try {
      ({ width, height } = await openCoverImage(bytes, 'none').metadata());
    } catch {
      return 'unusable';
    }
    if (!width || !height || Math.min(width, height) < MIN_COVER_SHORT_SIDE_PX || isKnownPlaceholderCover(bytes)) return 'unusable';
    return coverShapeFromSize(width, height) === (medium === 'audio' ? 'square' : 'portrait') ? 'fits' : 'wrong_shape';
  }

  /** Whether a book's cover slot for this medium holds nothing, active or dormant. */
  async coverSlotIsEmpty(bookId: number, medium: CoverMedium): Promise<boolean> {
    return this.coverStore.slotIsEmpty(bookId, medium);
  }

  async saveExtractedCoverBytes(bookId: number, bytes: Buffer, medium?: CoverMedium): Promise<void> {
    const target = medium ?? (await this.coverStore.chooseWriteMedium(bookId, bytes));
    if (await this.persistCover(bookId, target, bytes, true, 'dock')) await this.scoreService.calculateAndSave(bookId);
  }

  async refreshCoverForBook(
    bookId: number,
    absolutePath: string,
    format: string,
    requestedMedium?: CoverMedium,
    options?: { replaceCustom?: boolean },
  ): Promise<boolean> {
    const event = 'metadata.cover_refresh';
    const startedAt = Date.now();
    if (!this.extractionService.supports(format)) {
      this.logger.debug(
        `[${event}] [end] bookId=${bookId} format=${format} durationMs=${Date.now() - startedAt} refreshed=false extractorFound=false - cover refresh skipped`,
      );
      return false;
    }

    try {
      const medium = requestedMedium ?? this.mediumForFormat(format);
      const lockField = medium === 'ebook' ? 'cover' : 'audioCover';
      if (await this.bookMetadataLockService.isFieldLocked(bookId, lockField)) {
        this.logger.debug(
          `[${event}] [end] bookId=${bookId} format=${format} durationMs=${Date.now() - startedAt} refreshed=false locked=true - cover refresh skipped`,
        );
        return false;
      }
      const cover = await this.readCoverToRefresh(absolutePath, format, medium);
      if (!cover) {
        this.logger.debug(
          `[${event}] [end] bookId=${bookId} format=${format} durationMs=${Date.now() - startedAt} refreshed=false coverFound=false - cover refresh skipped`,
        );
        return false;
      }
      if (!(await this.persistCover(bookId, medium, cover, options?.replaceCustom === true, 'embedded'))) return false;
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'Error';
      const errorMessage = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.warn(
        `[${event}] [fail] bookId=${bookId} format=${format} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${errorMessage}" - cover refresh failed`,
      );
      return false;
    }

    await this.scoreService.calculateAndSave(bookId);
    this.logger.debug(
      `[${event}] [end] bookId=${bookId} format=${format} durationMs=${Date.now() - startedAt} refreshed=true - cover refresh completed`,
    );
    return true;
  }

  /** An EPUB's audio slot refreshes from the audiobook cover it declares; its book cover belongs to the ebook slot. */
  private async readCoverToRefresh(absolutePath: string, format: string, medium: CoverMedium): Promise<Buffer | null> {
    if (medium === 'audio' && format.toLowerCase() === 'epub') return this.extractionService.extractEmbeddedCover(absolutePath, format, 'audio');
    return (await this.extractionService.extract(absolutePath, format))?.cover ?? null;
  }

  // ── Audio helpers ────────────────────────────────────────────────────────────

  /**
   * Records whether the extracted file is a fixed-layout EPUB. Kobo sync reads this to announce
   * comics as EPUB3FL so the device renders them full screen instead of adding reflow margins.
   */
  private async persistFixedLayout(bookId: number, absolutePath: string, isFixedLayout: boolean | null | undefined): Promise<void> {
    if (isFixedLayout == null) return;
    // `is distinct from` keeps a re-extraction of an unchanged file from touching the row at all.
    // Any write bumps book_files.updatedAt, which feeds the KOReader library token and OPDS entry
    // timestamps, so a no-op update would invalidate both for nothing.
    await this.db
      .update(schema.bookFiles)
      .set({ isFixedLayout })
      .where(
        and(
          eq(schema.bookFiles.bookId, bookId),
          eq(schema.bookFiles.absolutePath, absolutePath),
          sql`${schema.bookFiles.isFixedLayout} is distinct from ${isFixedLayout}`,
        ),
      );
  }

  /**
   * Rebuilds the chapter list of an audiobook split across several files.
   *
   * Metadata extraction reads a single file, and each file of a multi-file audiobook embeds only its
   * own chapters, numbered from zero. Probing every file in playback order is what turns those
   * per-file lists into one book-length list.
   *
   * With no file changed this first checks the stored list against the files, so books scanned
   * before chapters were merged are repaired without re-probing every audiobook on every scan. A
   * locked list, or one a provider, a migration or a person supplied, is never re-derived that way.
   *
   * `probes` carries files the caller has just read, so a scan that measured each file's length does
   * not launch ffprobe a second time per file for the same answer.
   */
  async extractMergedAudioChapters(
    bookId: number,
    absolutePaths: string[],
    options: { filesChanged: boolean; probes?: ReadonlyMap<string, AudioChapterProbe> },
  ): Promise<void> {
    const event = 'metadata.merge_audio_chapters';
    const startedAt = Date.now();
    if (absolutePaths.length < 2) return;
    if (await this.bookMetadataLockService.isFieldLocked(bookId, 'chapters')) return;
    if (!options.filesChanged && (await this.storedChaptersCoverBook(bookId, absolutePaths))) return;

    const hints = await this.audiobookChapters.fileChapterHints(bookId);
    const byPath = new Map(hints.map((file) => [file.absolutePath, file]));
    const probes = await mapWithConcurrency(absolutePaths, AUDIO_DURATION_PROBE_CONCURRENCY, async (absolutePath) =>
      // A chapter write was verified against ffprobe's reading of the file, and only the same
      // reading can confirm the file still holds exactly those chapters.
      byPath.get(absolutePath)?.chapterWriteProvenance
        ? probeAudioChapters(absolutePath)
        : (options.probes?.get(absolutePath) ?? probeAudioChapters(absolutePath, this.audioTools.scanReader)),
    );
    const sources: AudioChapterSource[] = [];
    for (const [index, absolutePath] of absolutePaths.entries()) {
      const { chapters, durationMs } = probes[index]!;
      const hint = byPath.get(absolutePath);
      const stamp = hint?.chapterWriteProvenance;
      const stats = stamp ? await stat(absolutePath) : null;
      const verified =
        stamp &&
        stats &&
        stamp.sizeBytes === stats.size &&
        stamp.mtimeMs === stats.mtime.getTime() &&
        JSON.stringify(stamp.chapters) === JSON.stringify(chapters);
      sources.push({
        absolutePath,
        chapters: verified ? chapters.map((chapter, index) => ({ ...chapter, startMs: stamp.startsMs[index]! })) : chapters,
        durationMs: hint?.durationSeconds != null ? hint.durationSeconds * 1000 : durationMs === null ? null : Math.round(durationMs / 1000) * 1000,
        continuation: verified ? stamp.continuation : undefined,
      });
    }

    // Uploads can probe chapters before the duration write completes. Use the same
    // rounded lengths as the merge, including those measured in this pass.
    const preferred = preferredAudioVersion(
      sources.map((source) => ({
        source,
        absolutePath: source.absolutePath,
        format: byPath.get(source.absolutePath)?.format ?? null,
        durationSeconds: source.durationMs === null ? null : source.durationMs / 1000,
      })),
    );
    const version = preferred?.source;
    const chapterSource = version?.chapters.length ? version : sources.find((source) => source.chapters.length);
    const merged = mergeAudioChapters(preferred && chapterSource ? [chapterSource] : sources);
    if (merged === null) {
      this.logger.warn(
        `[${event}] [fail] bookId=${bookId} files=${absolutePaths.length} durationMs=${Date.now() - startedAt} errorClass=UnknownFileDuration error="a file length could not be read" - chapters left unchanged`,
      );
      return;
    }
    if (merged.length === 0) {
      this.logger.debug(
        `[${event}] [end] bookId=${bookId} files=${absolutePaths.length} durationMs=${Date.now() - startedAt} chapters=0 - no embedded chapters to merge`,
      );
      return;
    }

    const { dto: filtered } = await this.bookMetadataLockService.filterAutomatedBookUpdate(bookId, {
      audioMetadata: { chapters: merged },
    });
    if (filtered.audioMetadata?.chapters === undefined) return;

    const written = await this.audiobookChapters.applyFileChapters(bookId, filtered.audioMetadata.chapters);

    this.logger.debug(
      `[${event}] [end] bookId=${bookId} files=${absolutePaths.length} durationMs=${Date.now() - startedAt} chapters=${merged.length} written=${written} - merged audio chapters saved`,
    );
  }

  /**
   * The chapters a book's audio files carry right now, merged onto one timeline in the given
   * playback order. Null when a file's length cannot be read, since every later offset would be wrong.
   */
  async readEmbeddedChapters(
    orderedAudioPaths: readonly string[],
    bookId?: number,
    onProgress?: (done: number, total: number) => Promise<void>,
  ): Promise<AudiobookChapter[] | null> {
    const hints = bookId === undefined ? [] : await this.audiobookChapters.fileChapterHints(bookId);
    const byPath = new Map(hints.map((file) => [file.absolutePath, file]));
    const sources: AudioChapterSource[] = [];
    await onProgress?.(0, orderedAudioPaths.length);
    for (const absolutePath of orderedAudioPaths) {
      const hint = byPath.get(absolutePath);
      const stamp = hint?.chapterWriteProvenance;
      // Read as a scan does, so that a revert restores the chapters the scan found.
      const { chapters, durationMs } = stamp
        ? await probeAudioChapters(absolutePath)
        : await probeAudioChapters(absolutePath, this.audioTools.scanReader);
      // A failed probe also reads as "no chapters", so a missing or unreadable file would otherwise
      // pass for a chapterless one and a revert would clear the stored list.
      if (durationMs === null) return null;
      const stats = stamp ? await stat(absolutePath) : null;
      const verified =
        stamp &&
        stats &&
        stamp.sizeBytes === stats.size &&
        stamp.mtimeMs === stats.mtime.getTime() &&
        JSON.stringify(stamp.chapters) === JSON.stringify(chapters);
      sources.push({
        absolutePath,
        chapters: verified ? chapters.map((chapter, index) => ({ ...chapter, startMs: stamp.startsMs[index]! })) : chapters,
        durationMs: hint?.durationSeconds != null ? hint.durationSeconds * 1000 : durationMs === null ? null : Math.round(durationMs / 1000) * 1000,
        continuation: verified ? stamp.continuation : undefined,
      });
      await onProgress?.(sources.length, orderedAudioPaths.length);
    }
    return mergeAudioChapters(sources);
  }

  private async storedChaptersCoverBook(bookId: number, orderedAudioPaths: string[]): Promise<boolean> {
    const [meta] = await this.db
      .select({ chapters: bookMetadata.chapters, source: bookMetadata.chaptersSource })
      .from(bookMetadata)
      .where(eq(bookMetadata.bookId, bookId))
      .limit(1);
    const stored = (meta?.chapters ?? []) as AudiobookChapter[];
    if (stored.length === 0 || !isFileDerivedChapterSource(meta?.source)) return true;

    const fileRows = await this.db
      .select({ absolutePath: schema.bookFiles.absolutePath, durationSeconds: schema.bookFiles.durationSeconds, format: schema.bookFiles.format })
      .from(schema.bookFiles)
      .where(eq(schema.bookFiles.bookId, bookId));
    if (preferredAudioVersion(fileRows.filter((file) => file.format && isAudioFormat(file.format)))) return true;

    const durationByPath = new Map(fileRows.map((row) => [row.absolutePath, row.durationSeconds]));
    const orderedDurationsMs = orderedAudioPaths.map((absolutePath) => {
      const durationSeconds = durationByPath.get(absolutePath);
      return durationSeconds === null || durationSeconds === undefined ? null : durationSeconds * 1000;
    });

    return chaptersReachLastFile(stored, orderedDurationsMs);
  }

  async extractAudioFileDuration(bookId: number, absolutePath: string): Promise<number | null> {
    return (await this.measureAudioFile(bookId, absolutePath))?.durationSeconds ?? null;
  }

  /**
   * Saves one audio file's length and returns everything its probe read, chapters included, so a
   * chapter merge in the same pass can reuse it. Null when the file could not be read.
   */
  async measureAudioFile(bookId: number, absolutePath: string): Promise<AudioFileProbe | null> {
    const probe = await probeAudioFile(absolutePath, this.audioTools.scanReader);
    if (probe?.durationSeconds == null) return probe;
    await this.db
      .update(schema.bookFiles)
      .set({ durationSeconds: probe.durationSeconds })
      .where(and(eq(schema.bookFiles.bookId, bookId), eq(schema.bookFiles.absolutePath, absolutePath)));
    return probe;
  }

  /**
   * Measures the audio files of a book that have no duration yet, then re-totals the book. The
   * audiobook player measures progress only once every file has a duration; a book left with a gap
   * only gets an estimate, which never finishes it. A file that cannot be measured leaves the total
   * alone: summing only the rest would shrink it.
   */
  async measureMissingAudioDurations(bookId: number): Promise<{ measured: number; failed: number }> {
    const files = await this.db
      .select({ absolutePath: schema.bookFiles.absolutePath })
      .from(schema.bookFiles)
      .where(
        and(
          eq(schema.bookFiles.bookId, bookId),
          eq(schema.bookFiles.role, 'content'),
          inArray(schema.bookFiles.format, [...METADATA_AUDIO_FORMATS]),
          or(isNull(schema.bookFiles.durationSeconds), lte(schema.bookFiles.durationSeconds, 0)),
        ),
      );
    if (files.length === 0) return { measured: 0, failed: 0 };

    const outcomes = await mapWithConcurrency(files, AUDIO_DURATION_PROBE_CONCURRENCY, async (file) => {
      const durationSeconds = await this.extractAudioFileDuration(bookId, file.absolutePath);
      return durationSeconds !== null && durationSeconds > 0;
    });
    const measured = outcomes.filter(Boolean).length;
    const failed = files.length - measured;
    if (failed === 0) await this.aggregateAudioDuration(bookId);
    return { measured, failed };
  }

  async aggregateAudioDuration(bookId: number): Promise<void> {
    if (await this.bookMetadataLockService.isFieldLocked(bookId, 'durationSeconds')) return;
    const [primary] = await this.db
      .select({ format: schema.bookFiles.format })
      .from(schema.books)
      .innerJoin(schema.bookFiles, eq(schema.bookFiles.id, schema.books.primaryFileId))
      .where(eq(schema.books.id, bookId));
    if (!primary?.format) return;

    const audioFormats = isAudioFormat(primary.format) ? [primary.format] : [...METADATA_AUDIO_FORMATS];
    // Keep large multipart books in Postgres. Only one-file formats can be alternate encodings.
    const rows = await this.db
      .select({
        format: schema.bookFiles.format,
        fileCount: count(),
        absolutePath: sql<string>`min(${schema.bookFiles.absolutePath})`,
        durationSeconds: sql<number>`coalesce(sum(${schema.bookFiles.durationSeconds}), 0)`.mapWith(Number),
      })
      .from(schema.bookFiles)
      .where(and(eq(schema.bookFiles.bookId, bookId), eq(schema.bookFiles.role, 'content'), inArray(schema.bookFiles.format, audioFormats)))
      .groupBy(schema.bookFiles.format);

    const preferred = rows.every((row) => row.fileCount === 1) ? preferredAudioVersion(rows) : null;
    const total = preferred?.durationSeconds ?? rows.reduce((sum, file) => sum + file.durationSeconds, 0);
    if (total > 0) {
      await this.db.update(bookMetadata).set({ durationSeconds: total }).where(eq(bookMetadata.bookId, bookId));
    }
  }

  async extractAndAggregateAudioDuration(bookId: number, absolutePath: string): Promise<void> {
    await this.extractAudioFileDuration(bookId, absolutePath);
    await this.aggregateAudioDuration(bookId);
  }

  // ── Authors ──────────────────────────────────────────────────────────────────

  async replaceAuthors(
    bookId: number,
    parsedAuthors: { name: string; sortName: string | null }[],
    options: RelationMutationOptions = {},
  ): Promise<number[]> {
    const normalized = parsedAuthors
      .map((author) => ({
        name: normalizeMetadataText(author.name),
        sortName: normalizeMetadataText(author.sortName),
      }))
      .filter((author): author is { name: string; sortName: string | null } => author.name !== null);

    const seen = new Set<string>();
    const unique = normalized.filter((author) => {
      const key = normalizeMetadataTextKey(author.name);
      if (!key) return false;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    const linkedAuthorIds = options.executor
      ? await this.replaceAuthorsInExecutor(options.executor, bookId, unique)
      : await this.db.transaction(async (tx) => this.replaceAuthorsInExecutor(tx, bookId, unique));

    const emitEvent = options.emitEvent ?? true;
    if (emitEvent && linkedAuthorIds.length > 0) {
      this.emitAuthorsReplaced(bookId, linkedAuthorIds);
    }

    return linkedAuthorIds;
  }

  emitAuthorsReplaced(bookId: number, authorIds: number[]): void {
    if (authorIds.length === 0) return;
    this.metadataEvents?.emit(METADATA_AUTHORS_REPLACED, { bookId, authorIds });
  }

  // ── Genres ───────────────────────────────────────────────────────────────────

  async replaceNarrators(bookId: number, narratorNames: { name: string; sortName: string | null }[]) {
    await this.narratorService.replaceForBook(bookId, narratorNames);
  }

  async upsertComicMetadata(bookId: number, fields: ComicMetadataFields) {
    await this.comicMetadataRepository.upsert(bookId, fields);
  }

  async replaceGenres(bookId: number, parsedGenres: string[], options: RelationMutationOptions = {}) {
    const uniqueGenres = this.normalizeUniqueRelationNames(parsedGenres);

    if (options.executor) {
      await this.replaceGenresInExecutor(options.executor, bookId, uniqueGenres);
      return;
    }

    await this.db.transaction(async (tx) => {
      await this.replaceGenresInExecutor(tx, bookId, uniqueGenres);
    });
  }

  // ── Tags ─────────────────────────────────────────────────────────────────────

  async replaceTags(bookId: number, userTags: string[], options: RelationMutationOptions = {}) {
    const uniqueTags = this.normalizeUniqueRelationNames(userTags);

    if (options.executor) {
      await this.replaceTagsInExecutor(options.executor, bookId, uniqueTags);
      return;
    }

    await this.db.transaction(async (tx) => {
      await this.replaceTagsInExecutor(tx, bookId, uniqueTags);
    });
  }

  /**
   * Replaces whichever of a book's name lists a file read produced, in one transaction: a scan
   * saves thousands of books, and every commit waits for the database to reach disk. The lists go
   * in the metadata editor's order, so the two never take each other's locks the other way round.
   */
  private async replaceBookRelations(
    bookId: number,
    relations: {
      authors?: { name: string; sortName: string | null }[];
      narrators?: Parameters<NarratorService['replaceForBook']>[1];
      genres?: string[];
      tags?: string[];
    },
  ): Promise<void> {
    const { authors, narrators, genres, tags } = relations;
    if (authors === undefined && narrators === undefined && genres === undefined && tags === undefined) return;

    let linkedAuthorIds: number[] = [];
    await this.db.transaction(async (tx) => {
      if (authors !== undefined) linkedAuthorIds = await this.replaceAuthors(bookId, authors, { executor: tx, emitEvent: false });
      if (narrators !== undefined) await this.narratorService.replaceForBook(bookId, narrators, { executor: tx });
      if (genres !== undefined) await this.replaceGenres(bookId, genres, { executor: tx });
      if (tags !== undefined) await this.replaceTags(bookId, tags, { executor: tx });
    });
    this.emitAuthorsReplaced(bookId, linkedAuthorIds);
  }

  private async replaceAuthorsInExecutor(
    executor: RelationMutationExecutor,
    bookId: number,
    uniqueAuthors: { name: string; sortName: string | null }[],
  ): Promise<number[]> {
    await executor.delete(bookAuthors).where(eq(bookAuthors.bookId, bookId));

    if (uniqueAuthors.length === 0) {
      await refreshPrimaryAuthorSortNamesForBooks(executor, [bookId]);
      return [];
    }

    const authorByNameKey = new Map<string, { id: number }>();
    await this.addExistingAuthorsByNormalizedName(
      executor,
      authorByNameKey,
      uniqueAuthors.map((author) => author.name),
    );

    const missingAuthors = uniqueAuthors.filter((author) => {
      const key = normalizeMetadataTextKey(author.name);
      return key ? !authorByNameKey.has(key) : false;
    });

    if (missingAuthors.length > 0) {
      const insertedAuthors = await executor
        .insert(authors)
        .values(inNameOrder(missingAuthors.map((author) => ({ name: author.name, sortName: author.sortName }))))
        .onConflictDoNothing()
        .returning({ id: authors.id, name: authors.name });
      for (const row of insertedAuthors) {
        const key = normalizeMetadataTextKey(row.name);
        if (key) authorByNameKey.set(key, { id: row.id });
      }
    }

    await this.addExistingAuthorsByNormalizedName(
      executor,
      authorByNameKey,
      uniqueAuthors.filter((author) => !authorByNameKey.has(normalizeMetadataTextKey(author.name) ?? '')).map((author) => author.name),
    );

    const links = uniqueAuthors.flatMap((author, index) => {
      const key = normalizeMetadataTextKey(author.name);
      const match = key ? authorByNameKey.get(key) : undefined;
      if (!match) return [];
      return [{ bookId, authorId: match.id, displayOrder: index }];
    });

    if (links.length > 0) {
      await executor.insert(bookAuthors).values(links).onConflictDoNothing();
    }

    await refreshPrimaryAuthorSortNamesForBooks(executor, [bookId]);

    return links.map((link) => link.authorId);
  }

  private async addExistingAuthorsByNormalizedName(
    executor: RelationMutationExecutor,
    authorByNameKey: Map<string, { id: number }>,
    names: string[],
  ): Promise<void> {
    const keys = [...new Set(names.map((name) => normalizeMetadataTextKey(name)).filter((key): key is string => key !== null))].filter(
      (key) => !authorByNameKey.has(key),
    );
    if (keys.length === 0) return;

    const existingAuthors = await executor
      .select({ id: authors.id, name: authors.name, normalizedName: NORMALIZED_AUTHOR_NAME_SQL })
      .from(authors)
      .where(inArray(NORMALIZED_AUTHOR_NAME_SQL, keys));

    const desiredNameByKey = new Map<string, string>();
    for (const name of names) {
      const key = normalizeMetadataTextKey(name);
      const displayName = normalizeMetadataText(name);
      if (key && displayName && !desiredNameByKey.has(key)) {
        desiredNameByKey.set(key, displayName);
      }
    }

    const rowsByKey = new Map<string, typeof existingAuthors>();
    for (const row of existingAuthors) {
      const key = normalizeMetadataTextKey(row.normalizedName) ?? normalizeMetadataTextKey(row.name);
      if (!key || authorByNameKey.has(key)) continue;
      const rows = rowsByKey.get(key) ?? [];
      rows.push(row);
      rowsByKey.set(key, rows);
    }

    const canonicalizedAuthorIds: number[] = [];
    for (const [key, rows] of rowsByKey) {
      const desiredName = desiredNameByKey.get(key);
      const match = chooseCanonicalMetadataTextRow(rows, { desiredName });
      if (!match) continue;

      const canonicalName = normalizeMetadataText(match.name);
      if (canonicalName && match.name !== canonicalName && !rows.some((row) => row.id !== match.id && row.name === canonicalName)) {
        await executor.update(authors).set({ name: canonicalName }).where(eq(authors.id, match.id));
        canonicalizedAuthorIds.push(match.id);
      }
      authorByNameKey.set(key, { id: match.id });
    }

    if (canonicalizedAuthorIds.length > 0) {
      await refreshPrimaryAuthorSortNamesForAuthors(executor, canonicalizedAuthorIds);
    }
  }

  private async replaceGenresInExecutor(executor: RelationMutationExecutor, bookId: number, uniqueGenres: string[]): Promise<void> {
    await executor.delete(bookGenres).where(eq(bookGenres.bookId, bookId));
    if (uniqueGenres.length === 0) return;

    const genreByName = new Map<string, { id: number }>();
    const insertedGenres = await executor
      .insert(genres)
      .values(inNameOrder(uniqueGenres.map((name) => ({ name }))))
      .onConflictDoNothing()
      .returning({ id: genres.id, name: genres.name });
    for (const row of insertedGenres) {
      genreByName.set(row.name, { id: row.id });
    }

    const unresolvedNames = uniqueGenres.filter((name) => !genreByName.has(name));
    if (unresolvedNames.length > 0) {
      const existingGenres = await executor.select({ id: genres.id, name: genres.name }).from(genres).where(inArray(genres.name, unresolvedNames));
      for (const row of existingGenres) {
        genreByName.set(row.name, { id: row.id });
      }
    }

    const links = uniqueGenres.flatMap((name) => {
      const match = genreByName.get(name);
      if (!match) return [];
      return [{ bookId, genreId: match.id }];
    });

    if (links.length > 0) {
      await executor.insert(bookGenres).values(links).onConflictDoNothing();
    }
  }

  private async replaceTagsInExecutor(executor: RelationMutationExecutor, bookId: number, uniqueTags: string[]): Promise<void> {
    await executor.delete(bookTags).where(eq(bookTags.bookId, bookId));
    if (uniqueTags.length === 0) return;

    const tagByName = new Map<string, { id: number }>();
    const insertedTags = await executor
      .insert(tags)
      .values(inNameOrder(uniqueTags.map((name) => ({ name }))))
      .onConflictDoNothing()
      .returning({ id: tags.id, name: tags.name });
    for (const row of insertedTags) {
      tagByName.set(row.name, { id: row.id });
    }

    const unresolvedNames = uniqueTags.filter((name) => !tagByName.has(name));
    if (unresolvedNames.length > 0) {
      const existingTags = await executor.select({ id: tags.id, name: tags.name }).from(tags).where(inArray(tags.name, unresolvedNames));
      for (const row of existingTags) {
        tagByName.set(row.name, { id: row.id });
      }
    }

    const links = uniqueTags.flatMap((name) => {
      const match = tagByName.get(name);
      if (!match) return [];
      return [{ bookId, tagId: match.id }];
    });

    if (links.length > 0) {
      await executor.insert(bookTags).values(links).onConflictDoNothing();
    }
  }

  // ── Persistence ──────────────────────────────────────────────────────────────

  private async persistMetadata(bookId: number, parsed: ParsedBookData, format: string, preserveAbsentRelations = false): Promise<void> {
    const data = (await this.nameRules?.apply(parsed)) ?? parsed;
    if (isAudioFormat(format)) {
      await this.persistAudioMetadata(bookId, data, preserveAbsentRelations);
    } else {
      await this.persistBookMetadata(bookId, data, format, preserveAbsentRelations);
    }
    this.embedder?.embedBook(bookId).catch((error: Error) => {
      this.logger.warn(
        `[metadata.embedding] [fail] bookId=${bookId} errorClass=${error.name} error="${sanitizeLogValue(error.message)}" - book embedding failed`,
      );
    });
  }

  private async persistAudioMetadata(bookId: number, data: ParsedBookData, preserveAbsentRelations = false): Promise<void> {
    const { dto: filtered } = await this.bookMetadataLockService.filterAutomatedBookUpdate(bookId, {
      title: data.title,
      subtitle: data.subtitle,
      description: data.description,
      publisher: normalizeMetadataText(data.publisher),
      publishedDate: data.publishedDate,
      publishedYear: data.publishedYear,
      language: data.language,
      seriesName: normalizeMetadataText(data.seriesName),
      seriesIndex: data.seriesIndex,
      authors: preserveAbsentRelations && !data.authors.length ? undefined : data.authors.map((author) => author.name),
      genres: preserveAbsentRelations && !data.genres.length ? undefined : data.genres,
      audibleId: boundProviderId('audibleId', data.audibleId),
      librofmId: boundProviderId('librofmId', data.librofmId),
      audioMetadata: {
        durationSeconds: data.durationSeconds ?? null,
        chapters: data.chapters && data.chapters.length > 0 ? data.chapters : null,
        narrators: data.narrators,
      },
    });

    const scalarFields: Partial<typeof schema.bookMetadata.$inferInsert> = {};
    if (filtered.title !== undefined) scalarFields.title = filtered.title;
    if (filtered.subtitle !== undefined) scalarFields.subtitle = filtered.subtitle;
    if (filtered.description !== undefined) scalarFields.description = filtered.description;
    if (filtered.publisher !== undefined) scalarFields.publisher = normalizeMetadataText(filtered.publisher);
    const publishedDate = normalizePublishedDate(filtered.publishedDate);
    if (publishedDate !== undefined) {
      scalarFields.publishedDate = publishedDate;
      if (publishedDate !== null) scalarFields.publishedYear = publishedYearFromDateKey(publishedDate);
    }
    if (filtered.publishedYear !== undefined && publishedDate === undefined) {
      scalarFields.publishedDate = null;
      scalarFields.publishedYear = normalizePublishedYear(filtered.publishedYear);
    } else if (filtered.publishedYear !== undefined && publishedDate === null) {
      scalarFields.publishedYear = normalizePublishedYear(filtered.publishedYear);
    }
    if (filtered.language !== undefined) scalarFields.language = filtered.language;
    if (filtered.seriesName !== undefined) scalarFields.seriesName = normalizeMetadataText(filtered.seriesName);
    if (filtered.seriesIndex !== undefined) scalarFields.seriesIndex = filtered.seriesIndex;
    if (filtered.audibleId !== undefined) scalarFields.audibleId = filtered.audibleId;
    if (filtered.librofmId !== undefined) scalarFields.librofmId = filtered.librofmId;
    if (filtered.audioMetadata?.durationSeconds !== undefined) scalarFields.durationSeconds = filtered.audioMetadata.durationSeconds;
    if (Object.keys(scalarFields).length > 0) {
      const shouldSyncSeries =
        Object.prototype.hasOwnProperty.call(scalarFields, 'seriesName') || Object.prototype.hasOwnProperty.call(scalarFields, 'seriesIndex');
      scalarFields.updatedAt = new Date();
      const patch = (await this.seriesIdentity?.resolveMetadataPatch(withIssueDetails(scalarFields), this.db, { bookIds: [bookId] })) ?? scalarFields;
      const sortInputsBefore = touchesSortInputs(patch) ? await captureSortInputs(this.db, [bookId]) : undefined;
      await this.db.update(bookMetadata).set(patch).where(eq(bookMetadata.bookId, bookId));
      if (sortInputsBefore) await refreshSortTitlesForBooks(this.db, [bookId], sortInputsBefore);
      if (shouldSyncSeries) {
        await this.seriesMemberships?.syncPrimaryFromMetadata(bookId);
      } else if (touchesPublishedDate(scalarFields)) {
        await this.seriesMemberships?.syncOrderDates([bookId]);
      }
    }
    await applyEmbeddedSortTitles(this.db, [{ bookId, sortTitle: data.sortTitle, displayTitle: data.title }]);

    await this.replaceBookRelations(bookId, {
      authors: filtered.authors !== undefined ? data.authors : undefined,
      narrators: filtered.audioMetadata?.narrators,
      genres: filtered.genres,
    });

    if (filtered.audioMetadata?.chapters !== undefined) {
      await this.audiobookChapters.applyFileChapters(bookId, filtered.audioMetadata.chapters);
    }

    this.logger.debug(`[metadata.persist_audio] [end] bookId=${bookId} title="${sanitizeLogValue(data.title ?? '')}" - audio metadata persisted`);
  }

  /** The unit class the book holds once this write lands: the one written, else the one stored. */
  private async unitClassAfterWrite(bookId: number, written: ParsedBookData['seriesUnit']): Promise<'volume' | 'chapter'> {
    if (written !== undefined) return seriesUnitClass(written);
    const [row] = await this.db.select({ seriesUnit: bookMetadata.seriesUnit }).from(bookMetadata).where(eq(bookMetadata.bookId, bookId)).limit(1);
    return seriesUnitClass(row?.seriesUnit);
  }

  /** The unit to write: undefined leaves the stored one, which a path that names none does for a book with a volume. */
  private async resolveUnitToWrite(
    bookId: number,
    unit: ParsedBookData['seriesUnit'],
    next: { seriesName?: string | null; seriesIndex?: string | null },
  ): Promise<ParsedBookData['seriesUnit']> {
    if (unit !== null || next.seriesIndex == null) return unit;
    const [stored] = await this.db
      .select({
        seriesName: bookMetadata.seriesName,
        seriesIndex: bookMetadata.seriesIndex,
        seriesVolumeIndex: bookMetadata.seriesVolumeIndex,
      })
      .from(bookMetadata)
      .where(eq(bookMetadata.bookId, bookId))
      .limit(1);
    return silentPathKeepsVolume(stored, { seriesName: next.seriesName, seriesIndex: next.seriesIndex }) ? undefined : null;
  }

  private async persistBookMetadata(bookId: number, data: ParsedBookData, format: string, preserveAbsentRelations = false): Promise<void> {
    const { dto: filtered } = await this.bookMetadataLockService.filterAutomatedBookUpdate(bookId, {
      title: data.title,
      subtitle: data.subtitle,
      description: data.description,
      isbn10: data.isbn10 ? data.isbn10.replace(/[^0-9Xx]/g, '') : data.isbn10,
      isbn13: data.isbn13 ? data.isbn13.replace(/[^0-9]/g, '') : data.isbn13,
      publisher: normalizeMetadataText(data.publisher),
      publishedDate: data.publishedDate,
      publishedYear: data.publishedYear,
      language: data.language,
      seriesName: normalizeMetadataText(data.seriesName),
      seriesIndex: data.seriesIndex,
      authors: preserveAbsentRelations && !data.authors.length ? undefined : data.authors.map((author) => author.name),
      genres: preserveAbsentRelations && !data.genres.length ? undefined : data.genres,
      tags: data.tags,
      rating: normalizeImportedRating(data.rating),
      pageCount: data.pageCount,
      // Every extractor feeds this path, so the column bound is enforced once here rather than
      // trusted to each parser: an identifier that overflows would otherwise fail the write with
      // a Postgres 22001 and take the rest of the book's metadata down with it.
      googleBooksId: boundProviderId('googleBooksId', data.googleBooksId),
      goodreadsId: boundProviderId('goodreadsId', data.goodreadsId),
      amazonId: boundProviderId('amazonId', data.amazonId),
      hardcoverId: boundProviderId('hardcoverId', data.hardcoverId),
      hardcoverEditionId: boundProviderId('hardcoverEditionId', data.hardcoverEditionId),
      openLibraryId: boundProviderId('openLibraryId', data.openLibraryId),
      ranobedbId: boundProviderId('ranobedbId', data.ranobedbId),
      koboId: boundProviderId('koboId', data.koboId),
      comicvineId: boundProviderId('comicvineId', data.comicvineId),
      lubimyczytacId: boundProviderId('lubimyczytacId', data.lubimyczytacId),
      aladinId: boundProviderId('aladinId', data.aladinId),
      itunesId: boundProviderId('itunesId', data.itunesId),
      comicMetadata: data.comicMetadata ?? undefined,
      // A sidecar can name narrators (OPF role="nrt"); only sent when it did, so an extractor that
      // has no narrator concept never reaches the replace below.
      audioMetadata: data.narrators && data.narrators.length > 0 ? { narrators: data.narrators } : undefined,
    });

    const scalarFields: Partial<typeof schema.bookMetadata.$inferInsert> = {};
    if (filtered.title !== undefined) scalarFields.title = filtered.title;
    if (filtered.subtitle !== undefined) scalarFields.subtitle = filtered.subtitle;
    if (filtered.description !== undefined) scalarFields.description = filtered.description;
    if (filtered.isbn10 !== undefined) scalarFields.isbn10 = filtered.isbn10;
    if (filtered.isbn13 !== undefined) scalarFields.isbn13 = filtered.isbn13;
    if (filtered.publisher !== undefined) scalarFields.publisher = normalizeMetadataText(filtered.publisher);
    const publishedDate = normalizePublishedDate(filtered.publishedDate);
    if (publishedDate !== undefined) {
      scalarFields.publishedDate = publishedDate;
      if (publishedDate !== null) scalarFields.publishedYear = publishedYearFromDateKey(publishedDate);
    }
    if (filtered.publishedYear !== undefined && publishedDate === undefined) {
      scalarFields.publishedDate = null;
      scalarFields.publishedYear = normalizePublishedYear(filtered.publishedYear);
    } else if (filtered.publishedYear !== undefined && publishedDate === null) {
      scalarFields.publishedYear = normalizePublishedYear(filtered.publishedYear);
    }
    if (filtered.language !== undefined) scalarFields.language = filtered.language;
    if (filtered.seriesName !== undefined) scalarFields.seriesName = normalizeMetadataText(filtered.seriesName);
    if (filtered.seriesIndex !== undefined) scalarFields.seriesIndex = filtered.seriesIndex;
    // Path rules set a unit only beside a number, so a number the lock kept out keeps the unit out too.
    const seriesUnit = await this.resolveUnitToWrite(bookId, data.seriesUnit, filtered);
    if (seriesUnit !== undefined && filtered.seriesIndex !== undefined) {
      scalarFields.seriesUnit = seriesUnit;
      scalarFields.seriesVolumeIndex = data.seriesVolumeIndex ?? null;
    }
    if (data.issue) {
      if (filtered.seriesName !== undefined) Object.assign(scalarFields, issueNumberColumns(data.issue));
      if (!(await this.bookMetadataLockService.isFieldLocked(bookId, 'publishedYear'))) Object.assign(scalarFields, issueNameColumns(data.issue));
    }
    if (filtered.rating !== undefined) scalarFields.rating = filtered.rating;
    if (filtered.pageCount !== undefined) scalarFields.pageCount = filtered.pageCount;
    if (filtered.googleBooksId !== undefined) scalarFields.googleBooksId = filtered.googleBooksId;
    if (filtered.goodreadsId !== undefined) scalarFields.goodreadsId = filtered.goodreadsId;
    if (filtered.amazonId !== undefined) scalarFields.amazonId = filtered.amazonId;
    if (filtered.hardcoverId !== undefined) scalarFields.hardcoverId = filtered.hardcoverId;
    if (filtered.hardcoverEditionId !== undefined) scalarFields.hardcoverEditionId = filtered.hardcoverEditionId;
    if (filtered.openLibraryId !== undefined) scalarFields.openLibraryId = filtered.openLibraryId;
    if (filtered.ranobedbId !== undefined) scalarFields.ranobedbId = filtered.ranobedbId;
    if (filtered.koboId !== undefined) scalarFields.koboId = filtered.koboId;
    if (filtered.comicvineId !== undefined) scalarFields.comicvineId = filtered.comicvineId;
    if (filtered.lubimyczytacId !== undefined) scalarFields.lubimyczytacId = filtered.lubimyczytacId;
    if (filtered.aladinId !== undefined) scalarFields.aladinId = filtered.aladinId;
    if (filtered.itunesId !== undefined) scalarFields.itunesId = filtered.itunesId;
    if (Object.keys(scalarFields).length > 0) {
      const shouldSyncSeries =
        Object.prototype.hasOwnProperty.call(scalarFields, 'seriesName') || Object.prototype.hasOwnProperty.call(scalarFields, 'seriesIndex');
      scalarFields.updatedAt = new Date();
      // Only a path rule makes a book an issue; everything else leaves it in the kind of series it is in.
      const kind = data.issue ? ('periodical' as const) : undefined;
      const patch =
        (await this.seriesIdentity?.resolveMetadataPatch(withIssueDetails(scalarFields), this.db, { kind, bookIds: [bookId] })) ?? scalarFields;
      const sortInputsBefore = touchesSortInputs(patch) ? await captureSortInputs(this.db, [bookId]) : undefined;
      await this.db.update(bookMetadata).set(patch).where(eq(bookMetadata.bookId, bookId));
      if (sortInputsBefore) await refreshSortTitlesForBooks(this.db, [bookId], sortInputsBefore);
      if (shouldSyncSeries) {
        await this.seriesMemberships?.syncPrimaryFromMetadata(bookId, this.db, filtered.seriesName === undefined ? undefined : kind);
      } else if (touchesPublishedDate(scalarFields)) {
        await this.seriesMemberships?.syncOrderDates([bookId]);
      }
    }
    await applyEmbeddedSortTitles(this.db, [{ bookId, sortTitle: data.sortTitle, displayTitle: data.title }]);

    await this.replaceBookRelations(bookId, {
      authors: filtered.authors !== undefined ? data.authors : undefined,
      narrators: filtered.audioMetadata?.narrators,
      genres: filtered.genres,
      tags: filtered.tags,
    });

    if (filtered.comicMetadata) {
      await this.comicMetadataRepository.upsert(bookId, filtered.comicMetadata);
    }

    // ComicInfo Count describes the series the file names, so it is read from the parsed file
    // rather than the lock-filtered patch: a locked seriesName still leaves the count truthful.
    // A chapter's or an issue's Count totals the run's chapters, not the volumes the series counts.
    if (data.issue) {
      this.logger.debug(`[metadata.persist_book] [end] bookId=${bookId} format=${format} issue=true - magazine issue persisted`);
      return;
    }
    if (data.seriesTotalBooks == null || (await this.unitClassAfterWrite(bookId, seriesUnit)) === 'volume') {
      await this.seriesExpectedCount?.record(data.seriesName, data.seriesTotalBooks);
    }

    this.logger.debug(
      `[metadata.persist_book] [end] bookId=${bookId} format=${format} title="${sanitizeLogValue(data.title ?? '')}" - book metadata persisted`,
    );
  }

  // ── Cover ────────────────────────────────────────────────────────────────────

  /**
   * Saves extracted cover bytes into the medium's slot, resolving false when the slot is locked.
   * When overwrite is false a custom cover in the slot is kept and only its extracted fallback is
   * refreshed. When overwrite is true the extracted cover replaces it (used for the leading source
   * and fetched covers).
   */
  private async persistCover(bookId: number, medium: CoverMedium, bytes: Buffer, overwrite: boolean, origin: BookCoverOrigin): Promise<boolean> {
    return this.coverStore.saveExtracted(bookId, medium, bytes, { origin, overwrite });
  }

  /** Stored without its PNG text, which every later reader of the file would inflate into memory again. */
  private async persistDownloadedCover(bookId: number, medium: CoverMedium, bytes: Buffer): Promise<boolean> {
    return this.persistCover(bookId, medium, withoutPngText(bytes), true, 'provider');
  }

  /** An OPF image belongs to no medium, so on a book with both media its shape picks the slot. */
  private async persistSourceCover(bookId: number, format: string, bytes: Buffer): Promise<boolean> {
    if (format === 'opf') {
      const medium = await this.coverStore.chooseSidecarMedium(bookId, bytes);
      return this.persistCover(bookId, medium, bytes, true, 'opf');
    }
    return this.persistCover(bookId, this.mediumForFormat(format), bytes, true, 'embedded');
  }

  private mediumForFormat(format: string): CoverMedium {
    return isAudioFormat(format) ? 'audio' : 'ebook';
  }

  private normalizeUniqueRelationNames(values: string[]): string[] {
    const names = values.map((value) => {
      const truncated = normalizeMetadataText(value)?.substring(0, MAX_RELATION_NAME_LENGTH);
      // Truncating can strand a trailing space, so normalize again after the cut.
      return normalizeMetadataText(truncated);
    });
    return [...new Set(names.filter((name): name is string => name !== null))];
  }
}

function normalizeImportedRating(value: number | null | undefined): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (!Number.isFinite(value)) return null;
  const normalized = Math.round(value);
  return normalized >= 1 && normalized <= 10 ? normalized : null;
}
