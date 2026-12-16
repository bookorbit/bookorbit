import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { AnyColumn, SQL, and, arrayContains, arrayOverlaps, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, ne, not, or, sql } from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { alias } from 'drizzle-orm/pg-core';

import {
  CAWPILE_SLOT_FIELDS,
  PLAIN_EPUB_FILTER_FORMAT,
  READ_ALONG_FORMAT_PRIORITY,
  STORY_GUIDE_FEATURE,
  cawpileScoreTenths,
  cawpileSlotOfField,
  isCawpileRuleField,
  isCawpileScoreRuleValue,
  isCawpileSlotRuleValue,
  isCawpileVariant,
  parseCustomRuleFieldId,
  parseCustomSortFieldId,
  parseSeriesIndex,
} from '@bookorbit/types';
import type {
  AuthorGender,
  CommunityRatingProvider,
  ContentFilterRules,
  CustomMetadataFieldTypeMap,
  GroupRule,
  ReadStatus,
  Rule,
  RuleValue,
  SortSpec,
} from '@bookorbit/types';
import { DB } from '../../db';
import { APP_SETTING_KEYS } from '../../common/constants/app-settings.constants';
import { bookLastReadAtSql } from '../../db/book-last-read';
import { seriesHasGapsSql } from '../../db/series-gaps-sql';
import { isDateKey, resolveTimeZone, toDateKeyInTimeZone } from '../../common/utils/timezone.utils';
import { excludeAudioOnlyBooks } from '../../common/utils/audio-only-book-sql.utils';
import { buildContentFilterClauses } from '../../common/utils/content-filter-sql.utils';
import { accentInsensitiveIlike, buildSearchPattern, escapeLikePattern } from '../../common/utils/accent-insensitive-search.utils';
import { compareSeriesIndexSql, seriesIndexSortKey, seriesIndexOrderBySql, seriesVolumeSortKey } from '../../common/utils/series-index-sql.utils';
import { seriesUnitRank } from '../../common/utils/series-unit.utils';
import { postgresTimeZone } from '../../db/postgres-timezone';
import * as schema from '../../db/schema';
import { activeCoverSlotSql, coverMediaSql } from '../book-cover-store/book-cover-store.repository';
import {
  BookSortBuilder,
  cawpileSortColumn,
  customMetadataValueColumn,
  resolveRandomSortSeed,
  type BookSortContext,
} from './book-sort-builder.service';
import {
  audiobookProgress,
  aiArtifacts,
  authors,
  appSettings,
  bookAuthors,
  bookCustomMetadataValues,
  bookFiles,
  bookFileTexts,
  bookGenres,
  bookCommunityRatings,
  bookMetadata,
  bookNarrators,
  bookRequesters,
  bookSeries,
  bookSeriesMemberships,
  books,
  bookTags,
  collectionBooks,
  collections,
  comicMetadata,
  readingProgress,
  userBookRatings,
  userBookStatus,
  userPermissions,
  users,
  genres,
  libraries,
  narrators,
  tags,
} from '../../db/schema';

type Db = NodePgDatabase<typeof schema>;

const INTEGER_MAX = 2_147_483_647;

/**
 * A rule value compared with an integer column. Postgres types a bare parameter from the integer it
 * meets, so a fraction or a number past the integer range would fail the whole query; as numeric it
 * compares exactly. A whole value in range stays a plain parameter so the column's index still applies.
 */
function integerColumnValue(value: number): number | SQL {
  return Number.isInteger(value) && Math.abs(value) <= INTEGER_MAX ? value : sql`${value}::numeric`;
}

function plainValue(value: number): number {
  return value;
}

/** What a rule can see beyond its own fields: who is asking and which books the query is limited to. */
type RuleContext = {
  userId?: number;
  canFilterOtherRequesters?: boolean;
  trustedAccountRequesterAdmin?: boolean;
  timeZone: string;
  accessibleLibraryIds: number[];
  implicitLibraryId?: number;
  contentFilters?: ContentFilterRules;
};

@Injectable()
export class BookQueryBuilder {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly sortBuilder: BookSortBuilder,
  ) {}

  buildWhere(
    filter: GroupRule | null | undefined,
    ctx: {
      accessibleLibraryIds: number[];
      implicitLibraryId?: number;
      userId?: number;
      canFilterOtherRequesters?: boolean;
      trustedAccountRequesterAdmin?: boolean;
      q?: string;
      timeZone?: string;
      contentFilters?: ContentFilterRules;
    },
  ): SQL | undefined {
    if (ctx.accessibleLibraryIds.length === 0) {
      return sql`1 = 0`;
    }
    const timeZone = resolveTimeZone(ctx.timeZone, 'UTC');

    const clauses: SQL[] = [inArray(books.libraryId, ctx.accessibleLibraryIds)];

    if (ctx.implicitLibraryId !== undefined) {
      clauses.push(eq(books.libraryId, ctx.implicitLibraryId));
    }

    if (filter) {
      clauses.push(
        this.groupToSql(filter, 0, {
          userId: ctx.userId,
          canFilterOtherRequesters: ctx.canFilterOtherRequesters,
          trustedAccountRequesterAdmin: ctx.trustedAccountRequesterAdmin,
          timeZone,
          accessibleLibraryIds: ctx.accessibleLibraryIds,
          implicitLibraryId: ctx.implicitLibraryId,
          contentFilters: ctx.contentFilters,
        }),
      );
    }

    if (ctx.q?.trim()) {
      const searchLibraryIds = ctx.implicitLibraryId === undefined ? ctx.accessibleLibraryIds : [ctx.implicitLibraryId];
      clauses.push(this.buildQuickSearch(ctx.q.trim(), searchLibraryIds));
    }

    if (ctx.contentFilters) {
      clauses.push(...buildContentFilterClauses(ctx.contentFilters, this.db));
    }

    return and(...clauses);
  }

  buildQuickSearch(q: string, libraryIds: number[]): SQL {
    const pattern = buildSearchPattern(q);
    // Unanchored patterns without a run of three word characters can scan the entire trigram index.
    const useTrigramSearch = /[\p{L}\p{N}]{3}/u.test(q);

    const metadataPredicates = [
      accentInsensitiveIlike(bookMetadata.title, pattern),
      accentInsensitiveIlike(bookMetadata.subtitle, pattern),
      accentInsensitiveIlike(bookMetadata.seriesName, pattern),
    ];
    const authorMatches = this.db
      .select({ bookId: bookAuthors.bookId })
      .from(bookAuthors)
      .innerJoin(authors, eq(bookAuthors.authorId, authors.id))
      .where(and(accentInsensitiveIlike(authors.name, pattern), useTrigramSearch ? undefined : eq(bookAuthors.bookId, books.id)));
    const seriesMatches = this.db
      .select({ bookId: bookSeriesMemberships.bookId })
      .from(bookSeriesMemberships)
      .innerJoin(bookSeries, eq(bookSeries.id, bookSeriesMemberships.seriesId))
      .where(and(accentInsensitiveIlike(bookSeries.name, pattern), useTrigramSearch ? undefined : eq(bookSeriesMemberships.bookId, books.id)));
    const narratorMatches = this.db
      .select({ bookId: bookNarrators.bookId })
      .from(bookNarrators)
      .innerJoin(narrators, eq(bookNarrators.narratorId, narrators.id))
      .where(and(accentInsensitiveIlike(narrators.name, pattern), useTrigramSearch ? undefined : eq(bookNarrators.bookId, books.id)));

    if (!useTrigramSearch) {
      return or(...metadataPredicates, sql`exists (${authorMatches})`, sql`exists (${seriesMatches})`, sql`exists (${narratorMatches})`)!;
    }

    // Keeping the metadata predicates together lets Postgres combine their indexes or start from the library for broad matches.
    const scopedBooks = alias(books, 'quick_search_books');
    const metadataMatches = this.db
      .select({ bookId: bookMetadata.bookId })
      .from(bookMetadata)
      .innerJoin(scopedBooks, eq(scopedBooks.id, bookMetadata.bookId))
      .where(and(inArray(scopedBooks.libraryId, libraryIds), or(...metadataPredicates)));
    return inArray(books.id, sql`(${metadataMatches} union all ${authorMatches} union all ${seriesMatches} union all ${narratorMatches})`);
  }

  buildOrderBy(sort: SortSpec[], userId?: number, customFieldTypes?: CustomMetadataFieldTypeMap, context?: BookSortContext): SQL[] {
    return this.sortBuilder.build(sort, userId, customFieldTypes, context);
  }

  private groupToSql(node: GroupRule, depth: number, ctx: RuleContext): SQL {
    if (depth > 5) throw new BadRequestException('Filter nesting exceeds maximum depth of 5');
    // A group's CAWPILE rules all read the same rating row, so they share one lookup.
    const cawpileRules = node.rules.filter((r): r is Rule => r.type !== 'group' && isCawpileRuleField(r.field));
    const clauses: SQL[] = [];
    for (const r of node.rules) {
      if (r.type === 'group') clauses.push(this.groupToSql(r, depth + 1, ctx));
      else if (!isCawpileRuleField(r.field)) clauses.push(this.ruleToSql(r, ctx));
      else if (r === cawpileRules[0]) clauses.push(...this.cawpileRulesToSql(cawpileRules, node.join, ctx.userId));
    }
    return node.join === 'AND' ? and(...clauses)! : or(...clauses)!;
  }

  private ruleToSql(rule: Rule, ctx: RuleContext): SQL {
    const { userId, timeZone } = ctx;
    const { field, operator, value, valueTo } = rule;
    const customFieldId = parseCustomRuleFieldId(field);
    if (customFieldId !== null) {
      return this.customFieldRuleToSql(customFieldId, operator, value, valueTo, timeZone);
    }
    switch (field) {
      case 'title':
        return this.textRuleToSql(bookMetadata.title, operator, value as string);
      case 'publisher':
        return Array.isArray(value)
          ? this.textSetRuleToSql(bookMetadata.publisher, operator, value as string[])
          : this.textRuleToSql(bookMetadata.publisher, operator, value as string);
      case 'language':
        return Array.isArray(value)
          ? this.textSetRuleToSql(bookMetadata.language, operator, value as string[])
          : this.textRuleToSql(bookMetadata.language, operator, value as string);
      case 'series':
        return this.seriesRuleToSql(operator, value as string | string[] | undefined);
      case 'publishedDate':
        return this.publishedDateRuleToSql(operator, value as string | number, valueTo as string | number | undefined, timeZone);
      case 'publishedYear':
        return this.numericRuleToSql(bookMetadata.publishedYear, operator, value as number, valueTo as number | undefined, integerColumnValue);
      case 'originalPublishedYear':
        return this.numericRuleToSql(
          bookMetadata.originalPublishedYear,
          operator,
          value as number,
          valueTo as number | undefined,
          integerColumnValue,
        );
      case 'seriesIndex':
        return this.seriesIndexRuleToSql(operator, value as string, valueTo as string | undefined);
      case 'pageCount':
        return this.numericRuleToSql(bookMetadata.pageCount, operator, value as number, valueTo as number | undefined, integerColumnValue);
      case 'rating':
        if (userId === undefined) throw new BadRequestException('rating filter requires an authenticated user');
        return this.ratingRuleToSql(operator, value as number | undefined, valueTo as number | undefined, userId);
      case 'communityRating':
        return this.communityRatingRuleToSql(
          bookCommunityRatings.rating,
          'communityRating',
          operator,
          value as number | undefined,
          valueTo as number | undefined,
          rule.provider,
        );
      case 'communityRatingCount':
        return this.communityRatingRuleToSql(
          bookCommunityRatings.ratingCount,
          'communityRatingCount',
          operator,
          value as number | undefined,
          valueTo as number | undefined,
          rule.provider,
        );
      case 'author':
        return this.authorRuleToSql(operator, value as string[]);
      case 'authorGender':
        return this.authorGenderRuleToSql(operator, value as AuthorGender[]);
      case 'narrator':
        return this.narratorRuleToSql(operator, value as string[]);
      case 'storyArc':
        return this.storyArcRuleToSql(operator, value as string[]);
      case 'genre':
        return this.genreRuleToSql(operator, value as string[]);
      case 'tag':
        return this.tagRuleToSql(operator, value as string[]);
      case 'collection':
        return this.collectionRuleToSql(operator, value as string[], userId);
      case 'library':
        return this.libraryRuleToSql(operator, value as string[]);
      case 'requestedBy':
        return this.requestedByRuleToSql(
          operator,
          value as string[] | undefined,
          userId,
          ctx.canFilterOtherRequesters,
          ctx.trustedAccountRequesterAdmin,
        );
      case 'format':
        return this.formatRuleToSql(operator, value as string[]);
      case 'storyGuide':
        return this.storyGuideRuleToSql(operator);
      case 'fileSize':
        return this.numericRuleToSql(
          sql<number>`(SELECT ${bookFiles.sizeBytes} FROM ${bookFiles} WHERE ${bookFiles.id} = ${books.primaryFileId})`,
          operator,
          value as number,
          valueTo as number | undefined,
          integerColumnValue,
        );
      case 'addedAt':
        return this.dateRuleToSql(operator, value as string | number, valueTo as string | undefined);
      case 'startedAt':
      case 'finishedAt':
        return this.readStatusDateRuleToSql(field, operator, value as string | number, valueTo as string | number | undefined, userId, timeZone);
      case 'fileAvailability':
        return this.statusRuleToSql(operator);
      case 'readProgress':
        return this.readProgressRuleToSql(operator, userId);
      case 'readStatus':
        return this.readStatusRuleToSql(operator, value as string[] | undefined, userId);
      case 'description':
        return this.textRuleToSql(bookMetadata.description, operator, value as string);
      case 'isbn':
        return this.isbnRuleToSql(operator, value as string | undefined);
      case 'metadataScore':
        return this.numericRuleToSql(bookMetadata.metadataScore, operator, value as number, valueTo as number | undefined, integerColumnValue);
      case 'cover':
        return this.coverRuleToSql(operator);
      case 'audioCover':
        return this.audioCoverRuleToSql(operator);
      case 'lockStatus':
        return this.lockStatusRuleToSql(operator);
      case 'seriesStatus':
        return this.seriesStatusRuleToSql(operator, ctx);
      default:
        throw new BadRequestException(`Unknown filter field: ${String(field)}`);
    }
  }

  private requestedByRuleToSql(
    operator: string,
    values: string[] | undefined,
    userId: number | undefined,
    isAdmin = false,
    trustedAccount = false,
  ): SQL {
    if (userId === undefined) throw new BadRequestException('requestedBy filter requires an authenticated user');
    if (operator !== 'includesAny') throw new BadRequestException(`Invalid operator '${operator}' for requestedBy`);
    if (!Array.isArray(values) || values.length === 0) return sql`1 = 0`;
    const ids = [...new Set(values.map((value) => (value === 'me' ? userId : Number(value))))];
    if (ids.some((id) => !Number.isInteger(id) || id <= 0 || id > INTEGER_MAX)) {
      throw new BadRequestException('Invalid requester');
    }
    const setting = sql`exists (select 1 from ${appSettings} where ${appSettings.key} = ${APP_SETTING_KEYS.ALLOW_FILTER_OTHER_REQUESTERS} and ${appSettings.value} = 'true')`;
    const accountAdmin = trustedAccount
      ? sql`(exists (select 1 from ${users} where ${users.id} = ${userId} and ${users.isSuperuser} = true) or exists (select 1 from ${userPermissions} where ${userPermissions.userId} = ${userId} and ${userPermissions.permissionName} = 'manage_app_settings'))`
      : sql`false`;
    const maySeeOthers = isAdmin ? sql`true` : sql`(${setting} or ${accountAdmin})`;
    return sql`exists (
      select 1 from ${bookRequesters}
      where ${bookRequesters.bookId} = ${books.id}
        and ${inArray(bookRequesters.userId, ids)}
        and (${bookRequesters.userId} = ${userId} or ${maySeeOthers})
    )`;
  }

  private textRuleToSql(col: AnyColumn, operator: string, value?: string): SQL {
    const VALUE_REQUIRED = ['contains', 'notContains', 'startsWith', 'endsWith', 'eq', 'notEq'];
    if (VALUE_REQUIRED.includes(operator) && !value) {
      throw new BadRequestException(`Operator '${operator}' requires a non-empty value`);
    }
    switch (operator) {
      case 'contains':
        return accentInsensitiveIlike(col, `%${escapeLikePattern(value!)}%`);
      case 'notContains':
        return or(isNull(col), not(accentInsensitiveIlike(col, `%${escapeLikePattern(value!)}%`)))!;
      case 'startsWith':
        return accentInsensitiveIlike(col, `${escapeLikePattern(value!)}%`);
      case 'endsWith':
        return accentInsensitiveIlike(col, `%${escapeLikePattern(value!)}`);
      case 'eq':
        return accentInsensitiveIlike(col, escapeLikePattern(value!));
      case 'notEq':
        return or(isNull(col), not(accentInsensitiveIlike(col, escapeLikePattern(value!))))!;
      case 'isEmpty':
        return or(isNull(col), eq(col, ''))!;
      case 'isNotEmpty':
        return and(isNotNull(col), ne(col, ''))!;
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for text field`);
    }
  }

  private textSetRuleToSql(col: AnyColumn, operator: string, values?: string[]): SQL {
    switch (operator) {
      case 'includesAny':
        if (!values?.length) return sql`1 = 0`;
        return inArray(col, values);
      case 'excludesAll':
        if (!values?.length) return sql`1 = 1`;
        return or(isNull(col), not(inArray(col, values)))!;
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for text set field`);
    }
  }

  private numericRuleToSql(
    col: AnyColumn | SQL,
    operator: string,
    value?: number,
    valueTo?: number,
    bind: (value: number) => number | SQL = plainValue,
  ): SQL {
    const expression = col as SQL;
    switch (operator) {
      case 'eq':
        this.assertNumber(value, operator, 'value');
        return eq(expression, bind(value!));
      case 'notEq':
        this.assertNumber(value, operator, 'value');
        return ne(expression, bind(value!));
      case 'gt':
        this.assertNumber(value, operator, 'value');
        return gt(expression, bind(value!));
      case 'gte':
        this.assertNumber(value, operator, 'value');
        return gte(expression, bind(value!));
      case 'lt':
        this.assertNumber(value, operator, 'value');
        return lt(expression, bind(value!));
      case 'lte':
        this.assertNumber(value, operator, 'value');
        return lte(expression, bind(value!));
      case 'between':
        this.assertNumber(value, operator, 'value');
        this.assertNumber(valueTo, operator, 'valueTo');
        return and(gte(expression, bind(value!)), lte(expression, bind(valueTo!)))!;
      case 'isEmpty':
        return isNull(expression);
      case 'isNotEmpty':
        return isNotNull(expression);
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for numeric field`);
    }
  }

  /**
   * User-defined custom metadata fields, addressed as `custom:<id>`.
   *
   * Negated operators negate the whole EXISTS so that books carrying no value for the field
   * still match, the same way `notContains` treats a null column on a built-in field.
   */
  private customFieldRuleToSql(
    fieldId: number,
    operator: string,
    value: RuleValue | undefined,
    valueTo: string | number | undefined,
    timeZone: string,
  ): SQL {
    const existsValue = (whereClause: SQL) => {
      const sq = this.db
        .select({ one: sql`1` })
        .from(bookCustomMetadataValues)
        .where(and(eq(bookCustomMetadataValues.bookId, books.id), eq(bookCustomMetadataValues.fieldId, fieldId), whereClause)!);
      return sql`exists (${sq})`;
    };

    switch (operator) {
      case 'isEmpty':
        return not(existsValue(this.customValuePresentSql()));
      case 'isNotEmpty':
        return existsValue(this.customValuePresentSql());
      case 'notContains':
        return not(existsValue(this.customValueMatchSql('contains', value, valueTo, timeZone)));
      case 'notEq':
        return not(existsValue(this.customValueMatchSql('eq', value, valueTo, timeZone)));
      default:
        return existsValue(this.customValueMatchSql(operator, value, valueTo, timeZone));
    }
  }

  /** True for a row holding a value of any kind, so presence is answered without knowing the field's type. */
  private customValuePresentSql(): SQL {
    return or(
      isNotNull(bookCustomMetadataValues.valueText),
      isNotNull(bookCustomMetadataValues.valueNumber),
      isNotNull(bookCustomMetadataValues.valueDate),
      isNotNull(bookCustomMetadataValues.valueBoolean),
    )!;
  }

  /**
   * Predicate over a single `book_custom_metadata_values` row.
   *
   * `book_custom_metadata_values` keeps one typed column per value kind, and a field's type is
   * fixed at creation, so the column to compare follows from the operator. The operators more
   * than one type offers (`eq`, `between`) split on the value's runtime type instead. A rule
   * whose operator does not suit its field therefore reads a column that is always null and
   * matches nothing, which is how an archived or deleted field behaves too.
   */
  private customValueMatchSql(operator: string, value: RuleValue | undefined, valueTo: string | number | undefined, timeZone: string): SQL {
    switch (operator) {
      case 'contains':
      case 'startsWith':
      case 'endsWith':
        return this.textRuleToSql(bookCustomMetadataValues.valueText, operator, value as string);
      case 'eq':
        return typeof value === 'number'
          ? this.numericRuleToSql(bookCustomMetadataValues.valueNumber, operator, value)
          : this.textRuleToSql(bookCustomMetadataValues.valueText, operator, value as string);
      case 'gt':
      case 'gte':
      case 'lt':
      case 'lte':
        return this.numericRuleToSql(bookCustomMetadataValues.valueNumber, operator, value as number, valueTo as number | undefined);
      case 'between':
        return typeof value === 'number'
          ? this.numericRuleToSql(bookCustomMetadataValues.valueNumber, operator, value, valueTo as number | undefined)
          : this.dateExprRuleToSql(sql`${bookCustomMetadataValues.valueDate}`, operator, value as string, valueTo, timeZone, 'custom metadata');
      case 'before':
      case 'after':
      case 'withinLast':
      case 'moreThanAgo':
        return this.dateExprRuleToSql(sql`${bookCustomMetadataValues.valueDate}`, operator, value as string, valueTo, timeZone, 'custom metadata');
      case 'isTrue':
        return eq(bookCustomMetadataValues.valueBoolean, true);
      case 'isFalse':
        return eq(bookCustomMetadataValues.valueBoolean, false);
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for custom metadata field`);
    }
  }

  private seriesRuleToSql(operator: string, value?: string | string[]): SQL {
    const existsSeries = (whereClause?: SQL) => {
      const predicates: SQL[] = [eq(bookSeriesMemberships.bookId, books.id)];
      if (whereClause) predicates.push(whereClause);
      const sq = this.db
        .select({ one: sql`1` })
        .from(bookSeriesMemberships)
        .innerJoin(bookSeries, eq(bookSeries.id, bookSeriesMemberships.seriesId))
        .where(and(...predicates)!);
      return sql`exists (${sq})`;
    };

    if (Array.isArray(value)) {
      switch (operator) {
        case 'includesAny':
          if (!value.length) return sql`1 = 0`;
          return existsSeries(inArray(bookSeries.name, value));
        case 'excludesAll':
          if (!value.length) return sql`1 = 1`;
          return not(existsSeries(inArray(bookSeries.name, value)));
        default:
          throw new BadRequestException(`Invalid operator '${operator}' for series field`);
      }
    }

    const VALUE_REQUIRED = ['contains', 'notContains', 'startsWith', 'endsWith', 'eq', 'notEq'];
    if (VALUE_REQUIRED.includes(operator) && !value) {
      throw new BadRequestException(`Operator '${operator}' requires a non-empty value`);
    }

    switch (operator) {
      case 'contains':
        return existsSeries(accentInsensitiveIlike(bookSeries.name, `%${escapeLikePattern(value!)}%`));
      case 'notContains':
        return not(existsSeries(accentInsensitiveIlike(bookSeries.name, `%${escapeLikePattern(value!)}%`)));
      case 'startsWith':
        return existsSeries(accentInsensitiveIlike(bookSeries.name, `${escapeLikePattern(value!)}%`));
      case 'endsWith':
        return existsSeries(accentInsensitiveIlike(bookSeries.name, `%${escapeLikePattern(value!)}`));
      case 'eq':
        return existsSeries(accentInsensitiveIlike(bookSeries.name, escapeLikePattern(value!)));
      case 'notEq':
        return not(existsSeries(accentInsensitiveIlike(bookSeries.name, escapeLikePattern(value!))));
      case 'isEmpty':
        return not(existsSeries());
      case 'isNotEmpty':
        return existsSeries();
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for series field`);
    }
  }

  private seriesIndexRuleToSql(operator: string, value?: string, valueTo?: string): SQL {
    const existsSeriesIndex = (whereClause?: SQL) => {
      const predicates: SQL[] = [eq(bookSeriesMemberships.bookId, books.id)];
      if (whereClause) predicates.push(whereClause);
      const sq = this.db
        .select({ one: sql`1` })
        .from(bookSeriesMemberships)
        .where(and(...predicates)!);
      return sql`exists (${sq})`;
    };

    switch (operator) {
      case 'eq':
        return existsSeriesIndex(eq(bookSeriesMemberships.seriesIndex, this.requireSeriesIndex(value, operator, 'value')));
      case 'notEq':
        return existsSeriesIndex(ne(bookSeriesMemberships.seriesIndex, this.requireSeriesIndex(value, operator, 'value')));
      case 'gt':
        return existsSeriesIndex(compareSeriesIndexSql(bookSeriesMemberships.seriesIndex, '>', this.requireSeriesIndex(value, operator, 'value')));
      case 'gte':
        return existsSeriesIndex(compareSeriesIndexSql(bookSeriesMemberships.seriesIndex, '>=', this.requireSeriesIndex(value, operator, 'value')));
      case 'lt':
        return existsSeriesIndex(compareSeriesIndexSql(bookSeriesMemberships.seriesIndex, '<', this.requireSeriesIndex(value, operator, 'value')));
      case 'lte':
        return existsSeriesIndex(compareSeriesIndexSql(bookSeriesMemberships.seriesIndex, '<=', this.requireSeriesIndex(value, operator, 'value')));
      case 'between':
        return existsSeriesIndex(
          and(
            compareSeriesIndexSql(bookSeriesMemberships.seriesIndex, '>=', this.requireSeriesIndex(value, operator, 'value')),
            compareSeriesIndexSql(bookSeriesMemberships.seriesIndex, '<=', this.requireSeriesIndex(valueTo, operator, 'valueTo')),
          )!,
        );
      case 'isEmpty':
        return not(existsSeriesIndex(isNotNull(bookSeriesMemberships.seriesIndex)));
      case 'isNotEmpty':
        return existsSeriesIndex(isNotNull(bookSeriesMemberships.seriesIndex));
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for series index field`);
    }
  }

  private requireSeriesIndex(value: unknown, operator: string, name: string): string {
    const parsed = parseSeriesIndex(value);
    if (parsed === null) throw new BadRequestException(`Operator '${operator}' requires a valid series index ${name}`);
    return parsed;
  }

  private ratingRuleToSql(operator: string, value: number | undefined, valueTo: number | undefined, userId: number): SQL {
    const ratingExpr = sql<
      number | null
    >`(SELECT ${userBookRatings.rating} FROM ${userBookRatings} WHERE ${userBookRatings.bookId} = ${books.id} AND ${userBookRatings.userId} = ${userId})`;
    switch (operator) {
      case 'eq':
        this.assertNumber(value, operator, 'value');
        return sql`${ratingExpr} = ${integerColumnValue(value!)}`;
      case 'notEq':
        this.assertNumber(value, operator, 'value');
        return sql`${ratingExpr} <> ${integerColumnValue(value!)}`;
      case 'gt':
        this.assertNumber(value, operator, 'value');
        return sql`${ratingExpr} > ${integerColumnValue(value!)}`;
      case 'gte':
        this.assertNumber(value, operator, 'value');
        return sql`${ratingExpr} >= ${integerColumnValue(value!)}`;
      case 'lt':
        this.assertNumber(value, operator, 'value');
        return sql`${ratingExpr} < ${integerColumnValue(value!)}`;
      case 'lte':
        this.assertNumber(value, operator, 'value');
        return sql`${ratingExpr} <= ${integerColumnValue(value!)}`;
      case 'between':
        this.assertNumber(value, operator, 'value');
        this.assertNumber(valueTo, operator, 'valueTo');
        return sql`${ratingExpr} >= ${integerColumnValue(value!)} and ${ratingExpr} <= ${integerColumnValue(valueTo!)}`;
      case 'isEmpty':
        return sql`${ratingExpr} is null`;
      case 'isNotEmpty':
        return sql`${ratingExpr} is not null`;
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for numeric field`);
    }
  }

  /**
   * One group's CAWPILE rules against the reader's own book-level rating row. The comparisons go into
   * a single EXISTS joined by the group's own join, which Postgres runs as a semi-join over the reader's
   * rated books, and a book without scores never matches one, `notEq` included. `isEmpty` is the one
   * rule a book without a row satisfies, so it stays a separate NOT EXISTS.
   */
  private cawpileRulesToSql(rules: Rule[], join: GroupRule['join'], userId: number | undefined): SQL[] {
    if (userId === undefined) throw new BadRequestException(`${rules[0]!.field} filter requires an authenticated user`);
    const existsRating = (condition: SQL) => {
      const sq = this.db
        .select({ one: sql`1` })
        .from(userBookRatings)
        .where(and(eq(userBookRatings.bookId, books.id), eq(userBookRatings.userId, userId), condition)!);
      return sql`exists (${sq})`;
    };

    const matches: SQL[] = [];
    let unscored = false;
    for (const rule of rules) {
      if (rule.operator === 'isEmpty' && rule.field !== 'cawpileKind') unscored = true;
      else matches.push(this.cawpileMatchSql(rule));
    }

    const clauses: SQL[] = [];
    if (matches.length > 0) clauses.push(existsRating(join === 'AND' ? and(...matches)! : or(...matches)!));
    // The variant and the seven scores are null together, so one null test stands for every field.
    if (unscored) clauses.push(not(existsRating(isNotNull(userBookRatings.cawpileScoreTenths))));
    return clauses;
  }

  private cawpileMatchSql(rule: Rule): SQL {
    const { field, operator, value, valueTo } = rule;
    if (field === 'cawpileKind') {
      if (operator !== 'eq' && operator !== 'notEq') throw new BadRequestException(`Invalid operator '${operator}' for ${field} field`);
      if (!isCawpileVariant(value)) throw new BadRequestException(`Operator '${operator}' requires 'fiction' or 'nonfiction'`);
      return operator === 'eq' ? eq(userBookRatings.cawpileVariant, value) : ne(userBookRatings.cawpileVariant, value);
    }

    const slot = cawpileSlotOfField(field);
    const column = slot ? userBookRatings[CAWPILE_SLOT_FIELDS[slot]] : userBookRatings.cawpileScoreTenths;
    const stored = (input: unknown, name: string): number => {
      if (slot) {
        if (!isCawpileSlotRuleValue(input)) throw new BadRequestException(`Operator '${operator}' requires a whole number from 1 to 10 as ${name}`);
        return input;
      }
      if (!isCawpileScoreRuleValue(input)) throw new BadRequestException(`Operator '${operator}' requires a score from 1 to 10 as ${name}`);
      return cawpileScoreTenths(input);
    };
    switch (operator) {
      case 'eq':
        return eq(column, stored(value, 'value'));
      case 'notEq':
        return ne(column, stored(value, 'value'));
      case 'gt':
        return gt(column, stored(value, 'value'));
      case 'gte':
        return gte(column, stored(value, 'value'));
      case 'lt':
        return lt(column, stored(value, 'value'));
      case 'lte':
        return lte(column, stored(value, 'value'));
      case 'between':
        return and(gte(column, stored(value, 'value')), lte(column, stored(valueTo, 'valueTo')))!;
      case 'isNotEmpty':
        return isNotNull(column);
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for ${field} field`);
    }
  }

  private communityRatingRuleToSql(
    metricColumn: AnyColumn,
    field: 'communityRating' | 'communityRatingCount',
    operator: string,
    value: number | undefined,
    valueTo: number | undefined,
    provider: CommunityRatingProvider | undefined,
  ): SQL {
    const selectedProvider = provider && provider !== 'any' ? provider : undefined;
    const existsCommunityRating = (whereClause?: SQL) => {
      const predicates: SQL[] = [eq(bookCommunityRatings.bookId, books.id)];
      if (selectedProvider) predicates.push(eq(bookCommunityRatings.provider, selectedProvider));
      if (whereClause) predicates.push(whereClause);
      const sq = this.db
        .select({ one: sql`1` })
        .from(bookCommunityRatings)
        .where(and(...predicates)!);
      return sql`exists (${sq})`;
    };

    const bind = field === 'communityRatingCount' ? integerColumnValue : plainValue;
    switch (operator) {
      case 'eq':
        this.assertNumber(value, operator, 'value');
        return existsCommunityRating(eq(metricColumn, bind(value!)));
      case 'notEq':
        this.assertNumber(value, operator, 'value');
        return existsCommunityRating(ne(metricColumn, bind(value!)));
      case 'gt':
        this.assertNumber(value, operator, 'value');
        return existsCommunityRating(gt(metricColumn, bind(value!)));
      case 'gte':
        this.assertNumber(value, operator, 'value');
        return existsCommunityRating(gte(metricColumn, bind(value!)));
      case 'lt':
        this.assertNumber(value, operator, 'value');
        return existsCommunityRating(lt(metricColumn, bind(value!)));
      case 'lte':
        this.assertNumber(value, operator, 'value');
        return existsCommunityRating(lte(metricColumn, bind(value!)));
      case 'between':
        this.assertNumber(value, operator, 'value');
        this.assertNumber(valueTo, operator, 'valueTo');
        return existsCommunityRating(and(gte(metricColumn, bind(value!)), lte(metricColumn, bind(valueTo!)))!);
      case 'isEmpty':
        return not(existsCommunityRating(isNotNull(metricColumn)));
      case 'isNotEmpty':
        return existsCommunityRating(isNotNull(metricColumn));
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for ${field} field`);
    }
  }

  private authorRuleToSql(operator: string, values?: string[]): SQL {
    const existsAuthor = (whereClause?: SQL) => {
      const predicates: SQL[] = [eq(bookAuthors.bookId, books.id)];
      if (whereClause) predicates.push(whereClause);
      const sq = this.db
        .select({ one: sql`1` })
        .from(bookAuthors)
        .innerJoin(authors, eq(bookAuthors.authorId, authors.id))
        .where(and(...predicates)!);
      return sql`exists (${sq})`;
    };

    switch (operator) {
      case 'includesAny':
        if (!values?.length) return sql`1 = 0`;
        return existsAuthor(or(...values.map((v) => accentInsensitiveIlike(authors.name, `%${v}%`)))!);
      case 'includesAll':
        if (!values?.length) return sql`1 = 0`;
        return and(...values.map((v) => existsAuthor(accentInsensitiveIlike(authors.name, `%${v}%`))))!;
      case 'excludesAll':
        if (!values?.length) return sql`1 = 1`;
        return not(existsAuthor(or(...values.map((v) => accentInsensitiveIlike(authors.name, `%${v}%`)))!));
      case 'isEmpty':
        return not(existsAuthor());
      case 'isNotEmpty':
        return existsAuthor();
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for author field`);
    }
  }

  private narratorRuleToSql(operator: string, values?: string[]): SQL {
    const existsNarrator = (whereClause?: SQL) => {
      const predicates: SQL[] = [eq(bookNarrators.bookId, books.id)];
      if (whereClause) predicates.push(whereClause);
      const sq = this.db
        .select({ one: sql`1` })
        .from(bookNarrators)
        .innerJoin(narrators, eq(bookNarrators.narratorId, narrators.id))
        .where(and(...predicates)!);
      return sql`exists (${sq})`;
    };

    switch (operator) {
      case 'includesAny':
        if (!values?.length) return sql`1 = 0`;
        return existsNarrator(or(...values.map((v) => accentInsensitiveIlike(narrators.name, `%${v}%`)))!);
      case 'includesAll':
        if (!values?.length) return sql`1 = 0`;
        return and(...values.map((v) => existsNarrator(accentInsensitiveIlike(narrators.name, `%${v}%`))))!;
      case 'excludesAll':
        if (!values?.length) return sql`1 = 1`;
        return not(existsNarrator(or(...values.map((v) => accentInsensitiveIlike(narrators.name, `%${v}%`)))!));
      case 'isEmpty':
        return not(existsNarrator());
      case 'isNotEmpty':
        return existsNarrator();
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for narrator field`);
    }
  }

  private authorGenderRuleToSql(operator: string, values?: AuthorGender[]): SQL {
    const existsAuthorGender = (whereClause?: SQL) => {
      const predicates: SQL[] = [eq(bookAuthors.bookId, books.id)];
      if (whereClause) predicates.push(whereClause);
      const sq = this.db
        .select({ one: sql`1` })
        .from(bookAuthors)
        .innerJoin(authors, eq(bookAuthors.authorId, authors.id))
        .where(and(...predicates)!);
      return sql`exists (${sq})`;
    };

    switch (operator) {
      case 'includesAny':
        if (!values?.length) return sql`1 = 0`;
        return existsAuthorGender(inArray(authors.gender, values));
      case 'excludesAll':
        if (!values?.length) return sql`1 = 1`;
        return not(existsAuthorGender(inArray(authors.gender, values)));
      case 'isEmpty':
        return not(existsAuthorGender(isNotNull(authors.gender)));
      case 'isNotEmpty':
        return existsAuthorGender(isNotNull(authors.gender));
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for authorGender field`);
    }
  }

  private storyGuideRuleToSql(operator: string): SQL {
    const sq = this.db
      .select({ one: sql`1` })
      .from(bookFiles)
      .innerJoin(bookFileTexts, eq(bookFileTexts.fileId, bookFiles.id))
      .innerJoin(aiArtifacts, and(eq(aiArtifacts.feature, STORY_GUIDE_FEATURE), eq(aiArtifacts.subjectKey, bookFileTexts.textKey))!)
      .where(eq(bookFiles.bookId, books.id));
    const hasStoryGuide = sql`exists (${sq})`;

    switch (operator) {
      case 'isPresent':
        return hasStoryGuide;
      case 'isMissing':
        return not(hasStoryGuide);
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for storyGuide field`);
    }
  }

  private storyArcRuleToSql(operator: string, values: string[]): SQL {
    const arcs = comicMetadata.storyArcs;
    const hasArcs = (condition: SQL) => sql`exists (
      select 1 from ${comicMetadata} where ${comicMetadata.bookId} = ${books.id} and ${condition}
    )`;

    switch (operator) {
      case 'includesAny':
        return hasArcs(arrayOverlaps(arcs, values));
      case 'includesAll':
        return hasArcs(arrayContains(arcs, values));
      case 'excludesAll':
        return not(hasArcs(arrayOverlaps(arcs, values)));
      case 'isEmpty':
        return not(hasArcs(sql`cardinality(${arcs}) > 0`));
      case 'isNotEmpty':
        return hasArcs(sql`cardinality(${arcs}) > 0`);
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for storyArc field`);
    }
  }

  private genreRuleToSql(operator: string, values?: string[]): SQL {
    const existsGenre = (whereClause?: SQL) => {
      const predicates: SQL[] = [eq(bookGenres.bookId, books.id)];
      if (whereClause) predicates.push(whereClause);
      const sq = this.db
        .select({ one: sql`1` })
        .from(bookGenres)
        .innerJoin(genres, eq(bookGenres.genreId, genres.id))
        .where(and(...predicates)!);
      return sql`exists (${sq})`;
    };

    switch (operator) {
      case 'includesAny':
        if (!values?.length) return sql`1 = 0`;
        return existsGenre(or(...values.map((v) => eq(genres.name, v)))!);
      case 'includesAll':
        if (!values?.length) return sql`1 = 0`;
        return and(...values.map((v) => existsGenre(eq(genres.name, v))))!;
      case 'excludesAll':
        if (!values?.length) return sql`1 = 1`;
        return not(existsGenre(or(...values.map((v) => eq(genres.name, v)))!));
      case 'isEmpty':
        return not(existsGenre());
      case 'isNotEmpty':
        return existsGenre();
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for genre field`);
    }
  }

  private formatRuleToSql(operator: string, values?: string[]): SQL {
    const existsFormat = (whereClause?: SQL) => {
      const predicates: SQL[] = [eq(bookFiles.bookId, books.id)];
      if (whereClause) predicates.push(whereClause);
      const sq = this.db
        .select({ one: sql`1` })
        .from(bookFiles)
        .where(and(...predicates)!);
      return sql`exists (${sq})`;
    };

    const matchesFormats = (): SQL | undefined => {
      if (!values?.length) return undefined;
      const physicalFormats = values.filter((value) => value !== READ_ALONG_FORMAT_PRIORITY && value !== PLAIN_EPUB_FILTER_FORMAT);
      const clauses: SQL[] = [];
      if (physicalFormats.length > 0) clauses.push(inArray(bookFiles.format, physicalFormats));
      if (values.includes(READ_ALONG_FORMAT_PRIORITY)) {
        clauses.push(and(eq(bookFiles.format, 'epub'), eq(bookFiles.mediaOverlayAvailable, true))!);
      }
      if (values.includes(PLAIN_EPUB_FILTER_FORMAT)) {
        clauses.push(and(eq(bookFiles.format, 'epub'), eq(bookFiles.mediaOverlayAvailable, false))!);
      }
      return or(...clauses);
    };
    const match = matchesFormats();

    switch (operator) {
      case 'includesAny':
        return match ? existsFormat(match) : sql`1 = 0`;
      case 'excludesAll':
        return match ? not(existsFormat(match)) : sql`1 = 1`;
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for format field`);
    }
  }

  private dateRuleToSql(operator: string, value?: string | number, valueTo?: string): SQL {
    switch (operator) {
      case 'before':
        return lt(books.addedAt, this.parseDate(value, operator, 'value'));
      case 'after':
        return gt(books.addedAt, this.parseDate(value, operator, 'value'));
      case 'between':
        return and(gte(books.addedAt, this.parseDate(value, operator, 'value')), lte(books.addedAt, this.parseDate(valueTo, operator, 'valueTo')))!;
      case 'withinLast': {
        const days = typeof value === 'string' ? Number(value) : value;
        this.assertNumber(days, operator, 'value');
        if (days! < 0) throw new BadRequestException(`Operator '${operator}' requires a non-negative value`);
        return sql`${books.addedAt} >= NOW() - (${days} * INTERVAL '1 day')`;
      }
      case 'moreThanAgo': {
        const days = typeof value === 'string' ? Number(value) : value;
        this.assertNumber(days, operator, 'value');
        if (days! < 0) throw new BadRequestException(`Operator '${operator}' requires a non-negative value`);
        return sql`${books.addedAt} < NOW() - (${days} * INTERVAL '1 day')`;
      }
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for date field`);
    }
  }

  private readStatusDateRuleToSql(
    field: 'startedAt' | 'finishedAt',
    operator: string,
    value: string | number | undefined,
    valueTo: string | number | undefined,
    userId: number | undefined,
    timeZone: string,
  ): SQL {
    if (userId === undefined) {
      throw new BadRequestException(`${field} filter requires an authenticated user`);
    }
    const dateExpr = this.readStatusDateExpr(field, userId, timeZone);
    switch (operator) {
      case 'before':
        return sql`${dateExpr} < ${this.parseDateKey(value, operator, 'value', timeZone)}`;
      case 'after':
        return sql`${dateExpr} > ${this.parseDateKey(value, operator, 'value', timeZone)}`;
      case 'between': {
        const from = this.parseDateKey(value, operator, 'value', timeZone);
        const to = this.parseDateKey(valueTo, operator, 'valueTo', timeZone);
        return sql`${dateExpr} >= ${from} and ${dateExpr} <= ${to}`;
      }
      case 'withinLast': {
        const days = typeof value === 'string' ? Number(value) : value;
        this.assertNumber(days, operator, 'value');
        if (days! < 0) throw new BadRequestException(`Operator '${operator}' requires a non-negative value`);
        const wholeDays = Math.floor(days!);
        const shiftDays = wholeDays > 0 ? wholeDays - 1 : 0;
        return sql`${dateExpr} >= (timezone(${postgresTimeZone(timeZone)}, now())::date - ${shiftDays}::int)`;
      }
      case 'moreThanAgo': {
        const days = typeof value === 'string' ? Number(value) : value;
        this.assertNumber(days, operator, 'value');
        if (days! < 0) throw new BadRequestException(`Operator '${operator}' requires a non-negative value`);
        const wholeDays = Math.floor(days!);
        const shiftDays = wholeDays > 0 ? wholeDays - 1 : 0;
        return sql`${dateExpr} < (timezone(${postgresTimeZone(timeZone)}, now())::date - ${shiftDays}::int)`;
      }
      case 'isEmpty':
        return sql`${dateExpr} is null`;
      case 'isNotEmpty':
        return sql`${dateExpr} is not null`;
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for ${field} field`);
    }
  }

  private publishedDateRuleToSql(operator: string, value: string | number | undefined, valueTo: string | number | undefined, timeZone: string): SQL {
    const dateExpr = sql`coalesce(${bookMetadata.publishedDate}, make_date(${bookMetadata.publishedYear}, 1, 1))`;
    switch (operator) {
      case 'isEmpty':
        return and(isNull(bookMetadata.publishedDate), isNull(bookMetadata.publishedYear))!;
      case 'isNotEmpty':
        return or(isNotNull(bookMetadata.publishedDate), isNotNull(bookMetadata.publishedYear))!;
      default:
        return this.dateExprRuleToSql(dateExpr, operator, value, valueTo, timeZone, 'publishedDate');
    }
  }

  /** Date comparisons shared by every date-valued expression: `publishedDate` and custom date fields. */
  private dateExprRuleToSql(
    dateExpr: SQL,
    operator: string,
    value: string | number | undefined,
    valueTo: string | number | undefined,
    timeZone: string,
    fieldLabel: string,
  ): SQL {
    switch (operator) {
      case 'before':
        return sql`${dateExpr} < ${this.parseDateKey(value, operator, 'value', timeZone)}::date`;
      case 'after':
        return sql`${dateExpr} > ${this.parseDateKey(value, operator, 'value', timeZone)}::date`;
      case 'between':
        return sql`${dateExpr} >= ${this.parseDateKey(value, operator, 'value', timeZone)}::date and ${dateExpr} <= ${this.parseDateKey(valueTo, operator, 'valueTo', timeZone)}::date`;
      case 'withinLast': {
        const days = typeof value === 'string' ? Number(value) : value;
        this.assertNumber(days, operator, 'value');
        if (days! < 0) throw new BadRequestException(`Operator '${operator}' requires a non-negative value`);
        const wholeDays = Math.floor(days!);
        const shiftDays = wholeDays > 0 ? wholeDays - 1 : 0;
        return sql`${dateExpr} >= (timezone(${postgresTimeZone(timeZone)}, now())::date - ${shiftDays}::int)`;
      }
      case 'moreThanAgo': {
        const days = typeof value === 'string' ? Number(value) : value;
        this.assertNumber(days, operator, 'value');
        if (days! < 0) throw new BadRequestException(`Operator '${operator}' requires a non-negative value`);
        const wholeDays = Math.floor(days!);
        const shiftDays = wholeDays > 0 ? wholeDays - 1 : 0;
        return sql`${dateExpr} < (timezone(${postgresTimeZone(timeZone)}, now())::date - ${shiftDays}::int)`;
      }
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for ${fieldLabel} field`);
    }
  }

  private readStatusDateExpr(field: 'startedAt' | 'finishedAt', userId: number, timeZone: string): SQL {
    const column = field === 'startedAt' ? userBookStatus.startedAt : userBookStatus.finishedAt;
    return sql`(SELECT (${column} AT TIME ZONE ${postgresTimeZone(timeZone)})::date FROM ${userBookStatus} WHERE ${userBookStatus.bookId} = ${books.id} AND ${userBookStatus.userId} = ${userId})`;
  }

  private parseDateKey(value: string | number | undefined, operator: string, key: 'value' | 'valueTo', timeZone: string): string {
    if (value === undefined || value === null || value === '') {
      throw new BadRequestException(`Operator '${operator}' requires a valid date ${key}`);
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) {
        throw new BadRequestException(`Operator '${operator}' requires a valid date ${key}`);
      }
      if (isDateKey(trimmed)) return trimmed;
      const parsed = new Date(trimmed);
      if (Number.isNaN(parsed.getTime())) {
        throw new BadRequestException(`Operator '${operator}' requires a valid date ${key}`);
      }
      return toDateKeyInTimeZone(parsed, timeZone);
    }
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException(`Operator '${operator}' requires a valid date ${key}`);
    }
    return toDateKeyInTimeZone(parsed, timeZone);
  }

  private assertNumber(value: number | undefined, operator: string, key: 'value' | 'valueTo'): void {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new BadRequestException(`Operator '${operator}' requires a valid numeric ${key}`);
    }
  }

  private parseDate(value: string | number | undefined, operator: string, key: 'value' | 'valueTo'): Date {
    if (value === undefined || value === null || value === '') {
      throw new BadRequestException(`Operator '${operator}' requires a valid date ${key}`);
    }
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException(`Operator '${operator}' requires a valid date ${key}`);
    }
    return parsed;
  }

  private statusRuleToSql(operator: string): SQL {
    switch (operator) {
      case 'isMissing':
        return eq(books.status, 'missing');
      case 'isPresent':
        return eq(books.status, 'present');
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for status field`);
    }
  }

  private coverRuleToSql(operator: string): SQL {
    switch (operator) {
      case 'isMissing':
        return isNull(bookMetadata.coverSource);
      case 'isPresent':
        return isNotNull(bookMetadata.coverSource);
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for cover field`);
    }
  }

  // Only books whose cover media include audio have an audio slot to fill, so both operators
  // leave ebook-only books out rather than reporting them as missing one.
  private audioCoverRuleToSql(operator: string): SQL {
    const activeAudioSlot = activeCoverSlotSql(books.id, 'audio');
    const { hasAudio } = coverMediaSql(books.id);
    switch (operator) {
      case 'isMissing':
        return and(hasAudio, not(activeAudioSlot))!;
      case 'isPresent':
        return and(hasAudio, activeAudioSlot)!;
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for audio cover field`);
    }
  }

  private lockStatusRuleToSql(operator: string): SQL {
    switch (operator) {
      case 'isLocked':
        return sql`coalesce(cardinality(${bookMetadata.lockedFields}), 0) > 0`;
      case 'isUnlocked':
        return sql`coalesce(cardinality(${bookMetadata.lockedFields}), 0) = 0`;
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for lockStatus field`);
    }
  }

  private seriesStatusRuleToSql(operator: string, ctx: RuleContext): SQL {
    switch (operator) {
      case 'isUpNext':
        if (ctx.userId === undefined) throw new BadRequestException('Series status filter requires an authenticated user');
        return this.upNextInSeriesSql(ctx.userId);
      case 'hasGaps':
        return this.inSeriesWithGapsSql(ctx);
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for seriesStatus field`);
    }
  }

  /**
   * Books in a series the Series page lists under Gaps, decided by the same `seriesHasGapsSql`.
   * A series is judged on every member the query is allowed to see (its libraries and content
   * filters), not only the books the rest of the filter keeps: "by this author and has gaps" must
   * still count a volume by a co-author, or it would name a gap the Series page does not. Books
   * outside the user's libraries are left out for the same reason, and so they cannot fill a gap
   * or reveal one.
   */
  private inSeriesWithGapsSql(ctx: RuleContext): SQL {
    const scope: SQL[] = [inArray(books.libraryId, ctx.accessibleLibraryIds)];
    if (ctx.implicitLibraryId !== undefined) scope.push(eq(books.libraryId, ctx.implicitLibraryId));
    if (ctx.contentFilters) scope.push(...buildContentFilterClauses(ctx.contentFilters, this.db));

    return sql`${books.id} in (
      select ${bookSeriesMemberships.bookId} from ${bookSeriesMemberships}
      where ${bookSeriesMemberships.seriesId} in (
        select ${bookSeries.id}
        from ${books}
        inner join ${bookMetadata} on ${bookMetadata.bookId} = ${books.id}
        inner join ${bookSeriesMemberships} on ${bookSeriesMemberships.bookId} = ${books.id}
        inner join ${bookSeries} on ${bookSeries.id} = ${bookSeriesMemberships.seriesId}
        where ${and(...scope)}
        group by ${bookSeries.id}, ${bookSeries.expectedBookCount}
        having ${seriesHasGapsSql()}
      )
    )`;
  }

  /**
   * Set membership against the same window-function pipeline as the "Up Next in Series" shelf
   * (DashboardRepository.findUpNextInSeriesBookIds): per (library, series), the next unstarted book
   * whose immediately preceding entry is finished and whose read status is unset, unread or want to
   * read. The status gate applies to candidates only, so an abandoned volume ends the series rather
   * than letting the volume after it through. Implemented as a subquery (not a per-row predicate)
   * so results match the shelf exactly. Keep the merged-progress / completion definitions in sync with
   * that repository. Library scoping is omitted here because the window partitions by library already;
   * the surrounding query restricts to the user's accessible libraries.
   */
  private upNextInSeriesSql(userId: number): SQL {
    const mergedProgress = sql`coalesce(
      case
        when rp.last_read_at is null then ab.percentage
        when ab.updated_at is null then rp.percentage
        when rp.last_read_at >= ab.updated_at then rp.percentage
        else ab.percentage
      end,
      rp.percentage,
      ab.percentage,
      0
    )`;
    const isCompleted = sql`(ubs.status in ('read', 'skimmed') or ${mergedProgress} >= 100)`;
    return sql`${books.id} in (
      with scoped as (
        select
          b.id as id,
          b.library_id as library_id,
          m.series_id as series_id,
          m.series_index as series_index,
          ${seriesUnitRank(sql.raw('m.series_unit'))} as unit_rank,
          ${seriesVolumeSortKey(sql.raw('m.series_volume_index'))} as run_key,
          b.added_at as added_at,
          ${mergedProgress} as current_progress,
          ubs.status as read_status,
          case when ${isCompleted} then true else false end as is_completed
        from ${books} b
        inner join ${bookMetadata} m on m.book_id = b.id
        inner join ${bookSeries} bs on bs.id = m.series_id and bs.kind = 'books'
        left join ${bookFiles} bf on bf.id = b.primary_file_id
        left join ${readingProgress} rp on rp.book_file_id = bf.id and rp.user_id = ${userId}
        left join ${audiobookProgress} ab on ab.book_id = b.id and ab.user_id = ${userId}
        left join ${userBookStatus} ubs on ubs.book_id = b.id and ubs.user_id = ${userId}
        where b.status = 'present' and m.series_id is not null and m.series_index is not null
      ),
      ordered as (
        select
          s.id,
          s.library_id,
          s.series_id,
          s.series_index,
          s.unit_rank,
          s.run_key,
          s.added_at,
          s.is_completed,
          s.current_progress,
          s.read_status,
          lag(s.is_completed) over (
            partition by s.library_id, s.series_id, s.unit_rank
            order by s.run_key asc, ${seriesIndexSortKey(sql.raw('s.series_index'))} asc,
              s.series_index collate "C" asc, s.added_at asc, s.id asc
          ) as previous_is_completed
        from scoped s
      )
      select distinct on (o.library_id, o.series_id, o.unit_rank) o.id
      from ordered o
      where o.previous_is_completed = true and o.is_completed = false and o.current_progress = 0
        and (o.read_status is null or o.read_status in ('unread', 'want_to_read'))
      order by o.library_id, o.series_id, o.unit_rank, o.run_key asc, ${seriesIndexSortKey(sql.raw('o.series_index'))} asc,
        o.series_index collate "C" asc, o.added_at asc, o.id asc
    )`;
  }

  private readProgressRuleToSql(operator: string, userId?: number): SQL {
    if (userId === undefined) throw new BadRequestException('Reading progress filter requires an authenticated user');
    const existsMatchingProgress = (matchesPercentage: (percentage: AnyColumn) => SQL) => {
      const fileProgress = this.db
        .select({ one: sql`1` })
        .from(readingProgress)
        .innerJoin(bookFiles, eq(readingProgress.bookFileId, bookFiles.id))
        .where(and(eq(bookFiles.bookId, books.id), eq(readingProgress.userId, userId), matchesPercentage(readingProgress.percentage)));

      // Counting playback on mixed-format books would silently change existing scopes for those books.
      const listeningProgress = this.db
        .select({ one: sql`1` })
        .from(audiobookProgress)
        .where(
          and(
            eq(audiobookProgress.bookId, books.id),
            eq(audiobookProgress.userId, userId),
            matchesPercentage(audiobookProgress.percentage),
            not(excludeAudioOnlyBooks(audiobookProgress.bookId)),
          ),
        );

      return sql`(exists (${fileProgress}) or exists (${listeningProgress}))`;
    };

    switch (operator) {
      case 'isUnread':
        return not(existsMatchingProgress((percentage) => gt(percentage, 0)));
      case 'isInProgress':
        return existsMatchingProgress((percentage) => and(gt(percentage, 0), lt(percentage, 100))!);
      case 'isFinished':
        return existsMatchingProgress((percentage) => gte(percentage, 100));
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for readProgress field`);
    }
  }

  private readStatusRuleToSql(operator: string, values: string[] | undefined, userId?: number): SQL {
    if (userId === undefined) throw new BadRequestException('Read status filter requires an authenticated user');
    const existsStatus = (whereClause?: SQL) => {
      const predicates: SQL[] = [eq(userBookStatus.bookId, books.id), eq(userBookStatus.userId, userId)];
      if (whereClause) predicates.push(whereClause);
      const sq = this.db
        .select({ one: sql`1` })
        .from(userBookStatus)
        .where(and(...predicates)!);
      return sql`exists (${sq})`;
    };

    // A book only gets a user_book_status row once a status is set explicitly or derived from
    // progress. Everywhere else (sorting, jump buckets, OPDS, the UI) a missing row reads as
    // 'unread', so filtering on 'unread' has to cover row-less books too.
    const targetsUnread = values?.includes('unread') ?? false;

    switch (operator) {
      case 'includesAny': {
        if (!values?.length) return sql`1 = 0`;
        const matches = existsStatus(inArray(userBookStatus.status, values as ReadStatus[]));
        return targetsUnread ? or(matches, not(existsStatus()))! : matches;
      }
      case 'excludesAll': {
        if (!values?.length) return sql`1 = 1`;
        const matches = existsStatus(inArray(userBookStatus.status, values as ReadStatus[]));
        return targetsUnread ? and(not(matches), existsStatus())! : not(matches);
      }
      case 'isEmpty':
        return not(existsStatus());
      case 'isNotEmpty':
        return existsStatus();
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for readStatus field`);
    }
  }

  private tagRuleToSql(operator: string, values?: string[]): SQL {
    const existsTag = (whereClause?: SQL) => {
      const predicates: SQL[] = [eq(bookTags.bookId, books.id)];
      if (whereClause) predicates.push(whereClause);
      const sq = this.db
        .select({ one: sql`1` })
        .from(bookTags)
        .innerJoin(tags, eq(bookTags.tagId, tags.id))
        .where(and(...predicates)!);
      return sql`exists (${sq})`;
    };

    switch (operator) {
      case 'includesAny':
        if (!values?.length) return sql`1 = 0`;
        return existsTag(or(...values.map((v) => eq(tags.name, v)))!);
      case 'includesAll':
        if (!values?.length) return sql`1 = 0`;
        return and(...values.map((v) => existsTag(eq(tags.name, v))))!;
      case 'excludesAll':
        if (!values?.length) return sql`1 = 1`;
        return not(existsTag(or(...values.map((v) => eq(tags.name, v)))!));
      case 'isEmpty':
        return not(existsTag());
      case 'isNotEmpty':
        return existsTag();
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for tag field`);
    }
  }

  private collectionRuleToSql(operator: string, values?: string[], userId?: number): SQL {
    if (userId === undefined) throw new BadRequestException('Collection filter requires an authenticated user');
    const existsCollection = (whereClause?: SQL) => {
      const predicates: SQL[] = [eq(collectionBooks.bookId, books.id)];
      if (whereClause) predicates.push(whereClause);
      const sq = this.db
        .select({ one: sql`1` })
        .from(collectionBooks)
        .innerJoin(
          collections,
          and(eq(collectionBooks.collectionId, collections.id), or(eq(collections.userId, userId), eq(collections.isPublic, true))),
        )
        .where(and(...predicates)!);
      return sql`exists (${sq})`;
    };

    switch (operator) {
      case 'includesAny':
        if (!values?.length) return sql`1 = 0`;
        return existsCollection(or(...values.map((v) => eq(collections.name, v)))!);
      case 'excludesAll':
        if (!values?.length) return sql`1 = 1`;
        return not(existsCollection(or(...values.map((v) => eq(collections.name, v)))!));
      case 'isEmpty':
        return not(existsCollection());
      case 'isNotEmpty':
        return existsCollection();
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for collection field`);
    }
  }

  private libraryRuleToSql(operator: string, values?: string[]): SQL {
    const existsLibrary = (whereClause?: SQL) => {
      const predicates: SQL[] = [eq(libraries.id, books.libraryId)];
      if (whereClause) predicates.push(whereClause);
      const sq = this.db
        .select({ one: sql`1` })
        .from(libraries)
        .where(and(...predicates)!);
      return sql`exists (${sq})`;
    };

    switch (operator) {
      case 'includesAny':
        if (!values?.length) return sql`1 = 0`;
        return existsLibrary(or(...values.map((v) => eq(libraries.name, v)))!);
      case 'excludesAll':
        if (!values?.length) return sql`1 = 1`;
        return not(existsLibrary(or(...values.map((v) => eq(libraries.name, v)))!));
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for library field`);
    }
  }

  private isbnRuleToSql(operator: string, value?: string): SQL {
    switch (operator) {
      case 'isEmpty':
        return and(isNull(bookMetadata.isbn13), isNull(bookMetadata.isbn10))!;
      case 'isNotEmpty':
        return or(isNotNull(bookMetadata.isbn13), isNotNull(bookMetadata.isbn10))!;
      case 'eq':
        if (!value) throw new BadRequestException("Operator 'eq' requires a non-empty value");
        return or(eq(bookMetadata.isbn13, value), eq(bookMetadata.isbn10, value))!;
      default:
        throw new BadRequestException(`Invalid operator '${operator}' for isbn field`);
    }
  }

  static hasSeriesSelectionFilter(node: GroupRule | Rule | undefined): boolean {
    if (!node) return false;
    if (node.type === 'rule') return node.field === 'series' && node.operator !== 'isEmpty' && node.operator !== 'isNotEmpty';
    return node.rules.some((r) => BookQueryBuilder.hasSeriesSelectionFilter(r));
  }

  static buildCollapseOrderBy(sort: SortSpec[], userId: number, customFieldTypes?: CustomMetadataFieldTypeMap, context?: BookSortContext): SQL {
    if (sort.length === 0) return sql`sort_title ASC NULLS LAST, r.id ASC`;

    if (!Number.isSafeInteger(userId)) throw new BadRequestException('Invalid userId for collapse order');
    const safeUserId = String(Math.trunc(userId));

    const parts: (string | SQL)[] = [];
    for (const { field, dir } of sort) {
      const D = dir.toUpperCase();
      if (D !== 'ASC' && D !== 'DESC') continue;
      // Custom field ids are parsed to bounded integers and the column comes from a fixed
      // map, so both are safe to inline into this raw ORDER BY.
      const customFieldId = parseCustomSortFieldId(field);
      if (customFieldId !== null) {
        const column = customMetadataValueColumn(customFieldId, customFieldTypes);
        if (column) {
          parts.push(
            `(SELECT v.${column} FROM book_custom_metadata_values v WHERE v.book_id = r.id AND v.field_id = ${customFieldId}) ${D} NULLS LAST`,
          );
        }
        continue;
      }
      switch (field) {
        case 'title':
          parts.push(`sort_title ${D} NULLS LAST`);
          break;
        // sort_series is NULL for standalone books, so series stacks lead in both directions
        // and the standalones that follow are ordered by title.
        case 'series':
          parts.push(`sort_series ${D} NULLS LAST`);
          parts.push(`sort_title ${D} NULLS LAST`);
          break;
        case 'addedAt':
          parts.push(`sort_added_at ${D} NULLS LAST`);
          break;
        // Precomputed by the collapsed query as the earliest membership position in the group,
        // so a collapsed series sits where its first-added volume was added.
        case 'collectionOrder':
          parts.push(`sort_collection_position ${D} NULLS LAST`);
          break;
        case 'seriesIndex':
          parts.push(seriesIndexOrderBySql(null, D));
          if (!sort.some((s) => s.field === 'series')) {
            parts.push(`sort_title ${D} NULLS LAST`);
          }
          break;
        case 'publishedYear':
          parts.push(`published_year ${D} NULLS LAST`);
          break;
        case 'originalPublishedYear':
          parts.push(`original_published_year ${D} NULLS LAST`);
          break;
        case 'publishedDate':
          parts.push(`coalesce(published_date, make_date(published_year, 1, 1)) ${D} NULLS LAST`);
          break;
        case 'rating':
          parts.push(`rating ${D} NULLS LAST`);
          break;
        // Projected from the reader's rating row by both collapsed representatives CTEs.
        case 'cawpileScore':
        case 'cawpileC':
        case 'cawpileA':
        case 'cawpileW':
        case 'cawpileP':
        case 'cawpileI':
        case 'cawpileL':
        case 'cawpileE':
          parts.push(`r.${cawpileSortColumn(field)} ${D} NULLS LAST`);
          break;
        case 'publisher':
          parts.push(`publisher ${D} NULLS LAST`);
          break;
        case 'language':
          parts.push(`r.language ${D} NULLS LAST`);
          break;
        case 'pageCount':
          parts.push(`page_count ${D} NULLS LAST`);
          break;
        case 'metadataScore':
          parts.push(`metadata_score ${D} NULLS LAST`);
          break;
        case 'updatedAt':
          parts.push(`updated_at ${D} NULLS LAST`);
          break;
        case 'author':
          parts.push(`author_sort_name ${D} NULLS LAST`);
          break;
        case 'fileSize':
          parts.push(`(SELECT bf.size_bytes FROM book_files bf WHERE bf.id = r.primary_file_id) ${D} NULLS LAST`);
          break;
        case 'readProgress':
          parts.push(
            `(SELECT max(rp.percentage) FROM reading_progress rp INNER JOIN book_files bf ON rp.book_file_id = bf.id WHERE bf.book_id = r.id AND rp.user_id = ${safeUserId}) ${D} NULLS LAST`,
          );
          break;
        case 'lastReadAt':
          parts.push(sql`${bookLastReadAtSql()} ${sql.raw(D)} NULLS LAST`);
          break;
        case 'finishedAt':
          parts.push(`(SELECT ubs.finished_at FROM user_book_status ubs WHERE ubs.book_id = r.id AND ubs.user_id = ${safeUserId}) ${D} NULLS LAST`);
          break;
        case 'startedAt':
          parts.push(`(SELECT ubs.started_at FROM user_book_status ubs WHERE ubs.book_id = r.id AND ubs.user_id = ${safeUserId}) ${D} NULLS LAST`);
          break;
        case 'random': {
          const seed = Math.trunc(resolveRandomSortSeed(context, userId));
          parts.push(`md5(r.id::text || ':' || ${seed}::text) ${D}`);
          parts.push(`r.id ${D}`);
          break;
        }
        case 'readStatus':
          parts.push(
            `COALESCE((SELECT ubs.status FROM user_book_status ubs WHERE ubs.book_id = r.id AND ubs.user_id = ${safeUserId}), 'unread') ${D} NULLS LAST`,
          );
          break;
        case 'format':
          parts.push(`(SELECT bf.format FROM book_files bf WHERE bf.id = r.primary_file_id) ${D} NULLS LAST`);
          break;
      }
    }
    if (parts.length === 0) parts.push('sort_title ASC NULLS LAST');
    parts.push('r.id ASC');
    return sql.join(
      parts.map((part) => (typeof part === 'string' ? sql.raw(part) : part)),
      sql`, `,
    );
  }
}
