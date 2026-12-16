import { Inject, Injectable } from '@nestjs/common';
import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gt,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  not,
  notExists,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { alias } from 'drizzle-orm/pg-core';
import {
  ACTIVE_BOOK_REQUEST_STATUSES,
  BOOK_REQUEST_FORMATS_BY_MEDIA_KIND,
  BOOK_REQUEST_MEDIA_KINDS,
  WORKER_WRITABLE_BOOK_REQUEST_STATUSES,
} from '@bookorbit/types';
import type {
  BookRequestHandbackCode,
  BookRequestMediaKind,
  BookRequestRequesterOption,
  BookRequestSortDirection,
  BookRequestSortField,
  BookRequestStatus,
} from '@bookorbit/types';

import { isUniqueViolation } from '../../common/utils/db-error.utils';
import { buildContentFilterClauses } from '../../common/utils/content-filter-sql.utils';
import type { ContentFilterRules } from '@bookorbit/types';
import { DB } from '../../db';
import * as schema from '../../db/schema';
import {
  authors,
  bookAuthors,
  bookDockFiles,
  bookFiles,
  bookMetadata,
  bookRequestDedupeAliases,
  bookRequestDismissals,
  bookRequestDownloads,
  bookRequesters,
  bookRequestSubscribers,
  bookRequests,
  books,
  libraries,
  libraryFolders,
  users,
  type BookRequestRow,
  type NewBookRequestRow,
} from '../../db/schema';

/**
 * What happened to a grab claim. `moved` is somebody else's decision landing first; `duplicate` is
 * another live request already holding the dedupe claim on the same work.
 */
export type GrabClaimOutcome = 'claimed' | 'moved' | 'duplicate';

type Db = NodePgDatabase<typeof schema>;
/** What the write helpers below need, so they take a transaction as readily as the pool. */
type RequestWriteExecutor = Pick<Db, 'insert' | 'execute'>;
type RequestReadExecutor = Pick<Db, 'select'>;

/**
 * A new `statusReason` clears the classified fields unless the caller supplies them, so a stale
 * code can never translate a failure that is no longer there.
 */
function withFailureFields(data: Partial<NewBookRequestRow>): Partial<NewBookRequestRow> {
  return 'statusReason' in data && !('failureCode' in data) ? { ...data, failureCode: null, failureMeta: null } : data;
}

/**
 * In-flight self-serve work one person is driving, which is what bounds their tracker traffic.
 *
 * Driving it, not having asked for it: a request somebody else claimed is their download to run,
 * and a request this person claimed counts against them even though the row names another
 * requester. An unclaimed self-serve row is driven by whoever created it.
 */
async function countLiveSelfServe(executor: RequestReadExecutor, userId: number): Promise<number> {
  const [row] = await executor
    .select({ total: count() })
    .from(bookRequests)
    .where(
      and(
        eq(bookRequests.selfServe, true),
        inArray(bookRequests.status, [...ACTIVE_BOOK_REQUEST_STATUSES]),
        or(eq(bookRequests.fulfillerUserId, userId), and(isNull(bookRequests.fulfillerUserId), eq(bookRequests.userId, userId))),
      ),
    );
  return row?.total ?? 0;
}

const REQUESTER_OPTION_LIMIT = 100;

/** A `%fragment%` ILIKE pattern in which the wildcards a person typed match only themselves. */
function containsPattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, '\\$&')}%`;
}

/**
 * The two states an untouched self-serve row can be sitting in. Anything further along has a
 * download behind it, and anything settled is nobody's problem.
 */
const ABANDONABLE_SELF_SERVE_STATUSES: readonly BookRequestStatus[] = ['approved', 'searching'];

/**
 * An arbitrary but stable namespace for the per-user advisory lock the self-serve cap is counted
 * under, so it cannot collide with a lock any other feature takes on the same user id.
 */
const SELF_SERVE_CAP_LOCK_NAMESPACE = 248_001;

/** What narrows a list, as opposed to how it is paged and ordered. */
export interface RequestListFilters {
  status?: BookRequestStatus;
  /** Any of these statuses, which is what a list view asks for. Combines with `status`. */
  statuses?: readonly BookRequestStatus[];
  mediaKind?: BookRequestMediaKind;
  /** Exact original requester. Unlike userId, this does not include subscribers. */
  requesterUserId?: number;
  /** Restricts to requests this user owns or subscribes to. Omitted for the approver queue. */
  userId?: number;
  /** Drops the rows this user has hidden. Applies to the approver queue too: dismissal is personal. */
  excludeDismissedFor?: number;
  /** Keeps only the rows this user has hidden, which is the hidden view. */
  onlyDismissedFor?: number;
  /** Narrows to self-served rows, or to the ones that went through approval. */
  selfServe?: boolean;
  /** A fragment of the title or of any author, matched case-insensitively. */
  search?: string;
  /** Why automation handed the request back, for a count of the rows handed back for one reason. */
  failureCode?: BookRequestHandbackCode;
}

export interface ListRequestsOptions extends RequestListFilters {
  page: number;
  limit: number;
  sortBy?: BookRequestSortField;
  sortDir?: BookRequestSortDirection;
  /**
   * One row per visible pair, led by its ebook half. The other half is folded away and named in
   * `visibleCompanionId` instead, and the pair matches a filter when either half does.
   */
  groupPairs?: boolean;
}

/** One request as "select all matching" reports it: enough to decide which bulk actions reach it. */
export interface BookRequestSelectionRequest {
  id: number;
  title: string;
  mediaKind: string;
  status: string;
  userId: number;
  fulfillerUserId: number | null;
  /** Hidden by the viewer. */
  dismissed: boolean;
  /** The viewer is among the subscribers, which for the requester is not the same as following it. */
  subscribed: boolean;
}

/** A row of the grouped list: the request that leads it and the companion folded into it, if any. */
export interface BookRequestSelectionRow {
  lead: BookRequestSelectionRequest;
  companion: BookRequestSelectionRequest | null;
}

/** A list row, plus the companion folded into it when the list groups pairs. */
export type BookRequestListRow = BookRequestJoinedRow & { visibleCompanionId: number | null };

/** Where a book lives, which is everything filing a second format into it has to agree with. */
export interface BookPlacement {
  bookId: number;
  libraryId: number;
  libraryFolderId: number;
  folderPath: string;
  status: string;
  organizationMode: string;
  allowedFormats: string[];
}

/** The other half of a pair, joined back onto the same table. */
const companionRequests = alias(bookRequests, 'companion');

/** The visibility and filter rules are asked of a request and of its companion alike. */
type RequestTable = typeof bookRequests | typeof companionRequests;

export interface BookRequestJoinedRow {
  request: BookRequestRow;
  requesterUsername: string;
  requesterName: string;
  decidedByUsername: string | null;
  decidedByName: string | null;
  targetLibraryName: string | null;
  targetLibraryReadOnly?: boolean | null;
}

/** A book that shares a title with a search candidate, plus the authors that decide the match. */
export interface OwnedTitleMatch {
  bookId: number;
  authorNames: string[];
}

export interface OwnedMatchLookup {
  byIsbn13: Map<string, number>;
  byTitle: Map<string, OwnedTitleMatch[]>;
}

@Injectable()
export class BookRequestRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  /**
   * Who may see a row on this list: the requester or a subscriber when the list is personal, and
   * never a row this viewer hid (or, for the hidden view, only those). Built against a table rather
   * than `bookRequests` itself, so the same rule can be asked of a pair's other half.
   */
  private visibilityConditions(table: RequestTable, opts: RequestListFilters): SQL[] {
    const conditions: SQL[] = [];
    if (opts.userId !== undefined) {
      const subscribed = this.db
        .select({ id: bookRequestSubscribers.requestId })
        .from(bookRequestSubscribers)
        .where(eq(bookRequestSubscribers.userId, opts.userId));
      conditions.push(or(eq(table.userId, opts.userId), inArray(table.id, subscribed)) as SQL);
    }
    if (opts.excludeDismissedFor !== undefined) {
      const dismissed = this.db
        .select({ id: bookRequestDismissals.requestId })
        .from(bookRequestDismissals)
        .where(eq(bookRequestDismissals.userId, opts.excludeDismissedFor));
      conditions.push(notInArray(table.id, dismissed));
    }
    if (opts.onlyDismissedFor !== undefined) {
      const dismissed = this.db
        .select({ id: bookRequestDismissals.requestId })
        .from(bookRequestDismissals)
        .where(eq(bookRequestDismissals.userId, opts.onlyDismissedFor));
      conditions.push(inArray(table.id, dismissed));
    }
    return conditions;
  }

  /** What the viewer narrowed the list to, as opposed to what they are allowed to see. */
  private filterConditions(table: RequestTable, opts: RequestListFilters): SQL[] {
    const conditions: SQL[] = [];
    if (opts.status) conditions.push(eq(table.status, opts.status));
    if (opts.statuses) conditions.push(inArray(table.status, [...opts.statuses]));
    if (opts.mediaKind) conditions.push(eq(table.mediaKind, opts.mediaKind));
    if (opts.requesterUserId !== undefined) conditions.push(eq(table.userId, opts.requesterUserId));
    if (opts.selfServe !== undefined) conditions.push(eq(table.selfServe, opts.selfServe));
    if (opts.failureCode) conditions.push(eq(table.failureCode, opts.failureCode));
    if (opts.search) {
      const pattern = containsPattern(opts.search);
      // Element by element rather than over the array's JSON text, so a pattern cannot match the
      // quotes and commas between two names.
      const author = sql`exists (select 1 from jsonb_array_elements_text(${table.authors}) as author(value) where author.value ilike ${pattern})`;
      conditions.push(or(ilike(table.title, pattern), author) as SQL);
    }
    return conditions;
  }

  /** Both pointers have to agree, so a half-written link can never fold a row away. */
  private pairJoin(): SQL {
    return and(
      eq(companionRequests.id, bookRequests.companionRequestId),
      eq(companionRequests.companionRequestId, bookRequests.id),
      ne(companionRequests.mediaKind, bookRequests.mediaKind),
    ) as SQL;
  }

  /**
   * The where clause of a list. Shared by the page, its total, the view counts and "select all
   * matching", so no figure the page shows can disagree with the rows it lists.
   *
   * Grouped, it also answers whether each row's companion is visible, which is what folds a pair
   * into one row; the query it is used in must join the companion with `pairJoin`.
   */
  private listWhere(opts: RequestListFilters, groupPairs: boolean): { where: SQL | undefined; companionVisible: SQL | null } {
    const visible = this.visibilityConditions(bookRequests, opts);
    const filters = this.filterConditions(bookRequests, opts);

    if (!groupPairs) {
      const conditions = [...visible, ...filters];
      return { where: conditions.length ? and(...conditions) : undefined, companionVisible: null };
    }

    const companion = companionRequests;
    const companionVisible = and(isNotNull(companion.id), ...this.visibilityConditions(companion, opts)) as SQL;
    const companionFilters = this.filterConditions(companion, opts);
    const companionMatches = companionFilters.length ? (and(companionVisible, ...companionFilters) as SQL) : companionVisible;

    const conditions: SQL[] = [...visible];
    // The pair is one row, so it stays on the list when either half is what the viewer asked for.
    if (filters.length) conditions.push(or(and(...filters), companionMatches) as SQL);
    // The audiobook half folds into its ebook whenever the viewer can see both.
    conditions.push(not(and(companionVisible, eq(bookRequests.mediaKind, 'audiobook')) as SQL));
    return { where: and(...conditions), companionVisible };
  }

  private listOrder(opts: Pick<ListRequestsOptions, 'sortBy' | 'sortDir'>): SQL[] {
    const direction = opts.sortDir === 'asc' ? asc : desc;
    const SORT_COLUMNS = {
      createdAt: bookRequests.createdAt,
      title: bookRequests.title,
      mediaKind: bookRequests.mediaKind,
      requester: users.name,
      status: bookRequests.status,
    } as const;
    // The id tie-break runs the same way as the sort, so a row cannot sit on both sides of a page
    // boundary when two requests share a title or a timestamp.
    return [direction(SORT_COLUMNS[opts.sortBy ?? 'createdAt']), direction(bookRequests.id)];
  }

  async findAll(opts: ListRequestsOptions): Promise<{ items: BookRequestListRow[]; total: number }> {
    const groupPairs = opts.groupPairs === true;
    const orderBy = this.listOrder(opts);
    const { where, companionVisible } = this.listWhere(opts, groupPairs);

    if (!companionVisible) {
      const [rows, total] = await Promise.all([
        this.db
          .select({
            request: bookRequests,
            requesterUsername: users.username,
            requesterName: users.name,
            targetLibraryName: libraries.name,
          })
          .from(bookRequests)
          .innerJoin(users, eq(users.id, bookRequests.userId))
          .leftJoin(libraries, eq(libraries.id, bookRequests.targetLibraryId))
          .where(where)
          .orderBy(...orderBy)
          .limit(opts.limit)
          .offset((opts.page - 1) * opts.limit),
        this.countRows(opts, false),
      ]);
      return { items: await this.withDecidedBy(rows.map((row) => ({ ...row, visibleCompanionId: null }))), total };
    }

    const companion = companionRequests;
    const [rows, total] = await Promise.all([
      this.db
        .select({
          request: bookRequests,
          requesterUsername: users.username,
          requesterName: users.name,
          targetLibraryName: libraries.name,
          visibleCompanionId: sql<number | null>`case when ${companionVisible} then ${companion.id} else null end`,
        })
        .from(bookRequests)
        .innerJoin(users, eq(users.id, bookRequests.userId))
        .leftJoin(libraries, eq(libraries.id, bookRequests.targetLibraryId))
        .leftJoin(companion, this.pairJoin())
        .where(where)
        .orderBy(...orderBy)
        .limit(opts.limit)
        .offset((opts.page - 1) * opts.limit),
      this.countRows(opts, true),
    ]);

    return { items: await this.withDecidedBy(rows), total };
  }

  /**
   * The rows a list would report as its total under these filters. Grouped by default, because
   * every count the page shows is a count of the rows it would list.
   */
  async countRows(opts: RequestListFilters, groupPairs = true): Promise<number> {
    const { where } = this.listWhere(opts, groupPairs);
    const [row] = groupPairs
      ? await this.db.select({ total: count() }).from(bookRequests).leftJoin(companionRequests, this.pairJoin()).where(where)
      : await this.db.select({ total: count() }).from(bookRequests).where(where);
    return row?.total ?? 0;
  }

  /**
   * "Select all matching": the grouped list in its own order, up to `limit` rows, with only what a
   * bulk action needs to know about each request. Whether the viewer hid or follows each one is
   * answered in the same statement, so the batch costs two queries however many rows it holds.
   */
  async findSelection(
    opts: RequestListFilters & Pick<ListRequestsOptions, 'sortBy' | 'sortDir'>,
    viewerId: number,
    limit: number,
  ): Promise<{ rows: BookRequestSelectionRow[]; totalRows: number }> {
    const { where, companionVisible } = this.listWhere(opts, true);
    const companion = companionRequests;
    const dismissedBy = (table: RequestTable) =>
      sql<boolean>`${exists(
        this.db
          .select({ id: bookRequestDismissals.requestId })
          .from(bookRequestDismissals)
          .where(and(eq(bookRequestDismissals.requestId, table.id), eq(bookRequestDismissals.userId, viewerId))),
      )}`;
    const subscribedBy = (table: RequestTable) =>
      sql<boolean>`${exists(
        this.db
          .select({ id: bookRequestSubscribers.requestId })
          .from(bookRequestSubscribers)
          .where(and(eq(bookRequestSubscribers.requestId, table.id), eq(bookRequestSubscribers.userId, viewerId))),
      )}`;

    const [rows, totalRows] = await Promise.all([
      this.db
        .select({
          id: bookRequests.id,
          title: bookRequests.title,
          mediaKind: bookRequests.mediaKind,
          status: bookRequests.status,
          userId: bookRequests.userId,
          fulfillerUserId: bookRequests.fulfillerUserId,
          dismissed: dismissedBy(bookRequests),
          subscribed: subscribedBy(bookRequests),
          visibleCompanionId: sql<number | null>`case when ${companionVisible} then ${companion.id} else null end`,
          companionTitle: companion.title,
          companionMediaKind: companion.mediaKind,
          companionStatus: companion.status,
          companionUserId: companion.userId,
          companionFulfillerUserId: companion.fulfillerUserId,
          companionDismissed: dismissedBy(companion),
          companionSubscribed: subscribedBy(companion),
        })
        .from(bookRequests)
        .innerJoin(users, eq(users.id, bookRequests.userId))
        .leftJoin(companion, this.pairJoin())
        .where(where)
        .orderBy(...this.listOrder(opts))
        .limit(limit),
      this.countRows(opts, true),
    ]);

    return {
      rows: rows.map((row) => ({
        lead: {
          id: row.id,
          title: row.title,
          mediaKind: row.mediaKind,
          status: row.status,
          userId: row.userId,
          fulfillerUserId: row.fulfillerUserId,
          dismissed: row.dismissed,
          subscribed: row.subscribed,
        },
        companion:
          row.visibleCompanionId === null
            ? null
            : {
                // A visible companion is a joined row, so its required columns are present.
                id: row.visibleCompanionId,
                title: row.companionTitle!,
                mediaKind: row.companionMediaKind!,
                status: row.companionStatus!,
                userId: row.companionUserId!,
                fulfillerUserId: row.companionFulfillerUserId,
                dismissed: row.companionDismissed,
                subscribed: row.companionSubscribed,
              },
      })),
      totalRows,
    };
  }

  /** The joined form of a set of requests, in no particular order, for a pair's folded-away halves. */
  async findByIds(ids: number[]): Promise<BookRequestJoinedRow[]> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return [];
    const rows = await this.db
      .select({
        request: bookRequests,
        requesterUsername: users.username,
        requesterName: users.name,
        targetLibraryName: libraries.name,
      })
      .from(bookRequests)
      .innerJoin(users, eq(users.id, bookRequests.userId))
      .leftJoin(libraries, eq(libraries.id, bookRequests.targetLibraryId))
      .where(inArray(bookRequests.id, unique));
    return this.withDecidedBy(rows);
  }

  private async withDecidedBy<T extends { request: BookRequestRow }>(
    rows: T[],
  ): Promise<Array<T & { decidedByUsername: string | null; decidedByName: string | null }>> {
    const deciders = await this.findDeciders(rows.map((r) => r.request.decidedByUserId));
    return rows.map((row) => {
      const decider = row.request.decidedByUserId != null ? deciders.get(row.request.decidedByUserId) : undefined;
      return { ...row, decidedByUsername: decider?.username ?? null, decidedByName: decider?.name ?? null };
    });
  }

  /**
   * Who the moderator filter can be pointed at, narrowed by a search rather than by luck.
   *
   * The limit stays: a select with every requester on an instance in it is not a control anybody
   * can use. What the search adds is that the limit bounds the *answer* rather than the question,
   * so somebody who sorts past the hundredth name is still reachable by typing it.
   */
  async findRequesterOptions(search: string | null): Promise<BookRequestRequesterOption[]> {
    const term = search?.trim();
    const pattern = term ? containsPattern(term) : null;

    return this.db
      .selectDistinct({ userId: users.id, username: users.username, name: users.name })
      .from(bookRequests)
      .innerJoin(users, eq(users.id, bookRequests.userId))
      .where(pattern === null ? undefined : or(ilike(users.name, pattern), ilike(users.username, pattern)))
      .orderBy(asc(users.name), asc(users.username), asc(users.id))
      .limit(REQUESTER_OPTION_LIMIT);
  }

  async findBookRequesterOptions(
    search: string | null,
    libraryIds: number[],
    contentFilters?: ContentFilterRules,
  ): Promise<BookRequestRequesterOption[]> {
    if (libraryIds.length === 0) return [];
    const pattern = search?.trim() ? containsPattern(search.trim()) : null;
    return this.db
      .selectDistinct({ userId: users.id, username: users.username, name: users.name })
      .from(bookRequesters)
      .innerJoin(users, eq(users.id, bookRequesters.userId))
      .innerJoin(books, eq(books.id, bookRequesters.bookId))
      .where(
        and(
          inArray(books.libraryId, libraryIds),
          pattern ? or(ilike(users.name, pattern), ilike(users.username, pattern)) : undefined,
          ...(contentFilters ? buildContentFilterClauses(contentFilters, this.db) : []),
        ),
      )
      .orderBy(asc(users.name), asc(users.username), asc(users.id))
      .limit(REQUESTER_OPTION_LIMIT);
  }

  async findAssignableRequesterOptions(search: string | null): Promise<BookRequestRequesterOption[]> {
    const pattern = search?.trim() ? containsPattern(search.trim()) : null;
    return this.db
      .select({ userId: users.id, username: users.username, name: users.name })
      .from(users)
      .where(and(eq(users.active, true), pattern ? or(ilike(users.name, pattern), ilike(users.username, pattern)) : undefined))
      .orderBy(asc(users.name), asc(users.username), asc(users.id))
      .limit(REQUESTER_OPTION_LIMIT);
  }

  async findBooksForRequesterAssignment(bookIds: number[], contentFilters?: ContentFilterRules): Promise<Array<{ id: number; libraryId: number }>> {
    return this.db
      .select({ id: books.id, libraryId: books.libraryId })
      .from(books)
      .where(and(inArray(books.id, bookIds), ...(contentFilters ? buildContentFilterClauses(contentFilters, this.db) : [])));
  }

  async requesterExists(userId: number): Promise<boolean> {
    const [row] = await this.db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, userId), eq(users.active, true)))
      .limit(1);
    return row !== undefined;
  }

  async addBookRequester(bookIds: number[], userId: number): Promise<number> {
    const rows = await this.db
      .insert(bookRequesters)
      .values(bookIds.map((bookId) => ({ bookId, userId })))
      .onConflictDoNothing()
      .returning({ bookId: bookRequesters.bookId });
    return rows.length;
  }

  async findById(id: number): Promise<BookRequestJoinedRow | undefined> {
    const [row] = await this.db
      .select({
        request: bookRequests,
        requesterUsername: users.username,
        requesterName: users.name,
        targetLibraryName: libraries.name,
        targetLibraryReadOnly: libraries.readOnly,
      })
      .from(bookRequests)
      .innerJoin(users, eq(users.id, bookRequests.userId))
      .leftJoin(libraries, eq(libraries.id, bookRequests.targetLibraryId))
      .where(eq(bookRequests.id, id))
      .limit(1);

    if (!row) return undefined;

    const [withDecider] = await this.withDecidedBy([row]);
    return withDecider;
  }

  private async findDeciders(ids: Array<number | null>): Promise<Map<number, { username: string; name: string }>> {
    const unique = [...new Set(ids.filter((id): id is number => id != null))];
    if (unique.length === 0) return new Map();
    const rows = await this.db.select({ id: users.id, username: users.username, name: users.name }).from(users).where(inArray(users.id, unique));
    return new Map(rows.map((r) => [r.id, { username: r.username, name: r.name }]));
  }

  /**
   * The aliases go in with the row rather than after it: a request that exists without them is one
   * the next requester will not collide with, and nothing would ever notice.
   */
  async create(data: NewBookRequestRow, aliasKeys: string[] = []): Promise<BookRequestRow> {
    return this.db.transaction(async (tx) => this.insertWithAliases(tx, data, aliasKeys));
  }

  /**
   * `create`, refused once the caller already has `maxLive` self-serve requests in flight.
   *
   * Counted inside the transaction and behind a per-user advisory lock, because counting and then
   * inserting is not a cap: two submissions for different works each see nine and each proceed,
   * and the limit an operator was promised turns out to be a suggestion. The lock is per user, so
   * two people submitting at the same time never wait on each other. Null means the cap refused.
   */
  async createWithinSelfServeCap(data: NewBookRequestRow, aliasKeys: string[], maxLive: number): Promise<BookRequestRow | null> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${SELF_SERVE_CAP_LOCK_NAMESPACE}, ${data.userId})`);
      if ((await countLiveSelfServe(tx, data.userId)) >= maxLive) return null;
      return this.insertWithAliases(tx, data, aliasKeys);
    });
  }

  /**
   * Both new halves of a pair in one transaction, linked to each other before it commits.
   *
   * One transaction rather than two creates, because a pair that half exists is worse than either
   * outcome: the cap could refuse the second half after the first was already queued, and a unique
   * violation on the second would leave the first behind for the caller to retry into a fold.
   * Rolling both back makes the retry see the world exactly as it was. Null means the cap refused.
   */
  async createPair(
    entries: Array<{ data: NewBookRequestRow; aliasKeys: string[] }>,
    selfServeCap: { userId: number; maxLive: number; newRows: number } | null,
  ): Promise<BookRequestRow[] | null> {
    return this.db.transaction(async (tx) => {
      if (selfServeCap && selfServeCap.newRows > 0) {
        await tx.execute(sql`select pg_advisory_xact_lock(${SELF_SERVE_CAP_LOCK_NAMESPACE}, ${selfServeCap.userId})`);
        if ((await countLiveSelfServe(tx, selfServeCap.userId)) + selfServeCap.newRows > selfServeCap.maxLive) return null;
      }

      const rows: BookRequestRow[] = [];
      for (const entry of entries) rows.push(await this.insertWithAliases(tx, entry.data, entry.aliasKeys));

      if (rows.length === 2) {
        const [first, second] = rows as [BookRequestRow, BookRequestRow];
        await tx.update(bookRequests).set({ companionRequestId: second.id }).where(eq(bookRequests.id, first.id));
        await tx.update(bookRequests).set({ companionRequestId: first.id }).where(eq(bookRequests.id, second.id));
        first.companionRequestId = second.id;
        second.companionRequestId = first.id;
      }
      return rows;
    });
  }

  /**
   * Points two requests at each other, when neither is already paired with something still live.
   *
   * Used when a half of a pair joined a request that already existed. That request may have been
   * paired before; a partner that is still live is the one the dedupe claim says this pair should
   * have joined anyway, so the link is refused rather than stolen, and a settled partner is let go
   * so it stops pointing at a request that no longer points back. Locked, because two pairs for the
   * same work can be submitted at the same moment.
   */
  async linkCompanions(firstId: number, secondId: number): Promise<boolean> {
    if (firstId === secondId) return false;
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .select({ id: bookRequests.id, mediaKind: bookRequests.mediaKind, companionRequestId: bookRequests.companionRequestId })
        .from(bookRequests)
        .where(inArray(bookRequests.id, [firstId, secondId]))
        .for('update');
      if (rows.length !== 2 || rows[0]!.mediaKind === rows[1]!.mediaKind) return false;
      if (rows.every((row) => row.companionRequestId === (row.id === firstId ? secondId : firstId))) return true;

      const previous = rows.map((row) => row.companionRequestId).filter((id): id is number => id !== null && id !== firstId && id !== secondId);
      if (previous.length > 0) {
        const partners = await tx
          .select({ id: bookRequests.id, status: bookRequests.status })
          .from(bookRequests)
          .where(inArray(bookRequests.id, previous))
          .for('update');
        if (partners.some((partner) => ACTIVE_BOOK_REQUEST_STATUSES.includes(partner.status as BookRequestStatus))) return false;
        await tx
          .update(bookRequests)
          .set({ companionRequestId: null })
          .where(and(inArray(bookRequests.id, previous), inArray(bookRequests.companionRequestId, [firstId, secondId])));
      }

      await tx.update(bookRequests).set({ companionRequestId: secondId }).where(eq(bookRequests.id, firstId));
      await tx.update(bookRequests).set({ companionRequestId: firstId }).where(eq(bookRequests.id, secondId));
      return true;
    });
  }

  /**
   * Names the book a request's files should join, unless one is already named or the request has
   * already landed. A request somebody pointed at a book on purpose keeps that book.
   */
  async setTargetBookIfUnset(id: number, bookId: number): Promise<boolean> {
    const rows = await this.db
      .update(bookRequests)
      .set({ targetBookId: bookId })
      .where(
        and(eq(bookRequests.id, id), isNull(bookRequests.targetBookId), inArray(bookRequests.status, [...WORKER_WRITABLE_BOOK_REQUEST_STATUSES])),
      )
      .returning({ id: bookRequests.id });
    return rows.length > 0;
  }

  /** Where a book lives, or undefined when it is gone. */
  async findBookPlacement(bookId: number): Promise<BookPlacement | undefined> {
    const [row] = await this.db
      .select({
        bookId: books.id,
        libraryId: books.libraryId,
        libraryFolderId: books.libraryFolderId,
        folderPath: books.folderPath,
        status: books.status,
        organizationMode: libraries.organizationMode,
        allowedFormats: libraries.allowedFormats,
      })
      .from(books)
      .innerJoin(libraries, eq(libraries.id, books.libraryId))
      .where(eq(books.id, bookId))
      .limit(1);
    return row;
  }

  /** Which media a book already holds, judged by its content files the way ownership is. */
  async findBookMediaKinds(bookId: number): Promise<Set<BookRequestMediaKind>> {
    const rows = await this.db
      .selectDistinct({ format: bookFiles.format })
      .from(bookFiles)
      .where(and(eq(bookFiles.bookId, bookId), eq(bookFiles.role, 'content')));
    const formats = new Set(rows.map((row) => row.format?.toLowerCase()).filter((format): format is string => Boolean(format)));
    return new Set(BOOK_REQUEST_MEDIA_KINDS.filter((kind) => BOOK_REQUEST_FORMATS_BY_MEDIA_KIND[kind].some((format) => formats.has(format))));
  }

  private async insertWithAliases(tx: RequestWriteExecutor, data: NewBookRequestRow, aliasKeys: string[]): Promise<BookRequestRow> {
    const [row] = await tx.insert(bookRequests).values(data).returning();

    const keys = [...new Set(aliasKeys)].filter((key) => key !== row.dedupeKey);
    if (keys.length > 0) {
      await tx.insert(bookRequestDedupeAliases).values(keys.map((dedupeKey) => ({ requestId: row.id, dedupeKey })));
    }
    if (row.matchedBookId != null) await this.recordRequesters(tx, row.id);
    return row;
  }

  private async recordRequesters(tx: RequestWriteExecutor, requestId: number): Promise<void> {
    await tx.execute(sql`
      insert into ${bookRequesters} (book_id, user_id)
      select ${bookRequests.matchedBookId}, ${bookRequests.userId}
      from ${bookRequests}
      where ${bookRequests.id} = ${requestId} and ${bookRequests.matchedBookId} is not null
      union
      select ${bookRequests.matchedBookId}, ${bookRequestSubscribers.userId}
      from ${bookRequests}
      inner join ${bookRequestSubscribers} on ${bookRequestSubscribers.requestId} = ${bookRequests.id}
      where ${bookRequests.id} = ${requestId} and ${bookRequests.matchedBookId} is not null
      on conflict do nothing
    `);
  }

  async backfillRequesters(afterId: number, limit: number): Promise<number | null> {
    const rows = await this.db
      .select({ id: bookRequests.id })
      .from(bookRequests)
      .where(and(gt(bookRequests.id, afterId), isNotNull(bookRequests.matchedBookId)))
      .orderBy(asc(bookRequests.id))
      .limit(limit);
    if (rows.length === 0) return null;
    const ids = rows.map((row) => row.id);
    await this.db.execute(sql`
      insert into ${bookRequesters} (book_id, user_id)
      select ${bookRequests.matchedBookId}, ${bookRequests.userId}
      from ${bookRequests}
      where ${inArray(bookRequests.id, ids)} and ${bookRequests.matchedBookId} is not null
      union
      select ${bookRequests.matchedBookId}, ${bookRequestSubscribers.userId}
      from ${bookRequests}
      inner join ${bookRequestSubscribers} on ${bookRequestSubscribers.requestId} = ${bookRequests.id}
      where ${inArray(bookRequests.id, ids)} and ${bookRequests.matchedBookId} is not null
      on conflict do nothing
    `);
    return ids[ids.length - 1]!;
  }

  /**
   * Writing a new `statusReason` clears the classified fields unless the caller supplies them,
   * which is the invariant that keeps a stale code from translating a failure that is no longer
   * there. Enforced here rather than at each call site because most writers of `statusReason`
   * have never heard of a code and should not have to.
   */
  async update(id: number, data: Partial<NewBookRequestRow>): Promise<BookRequestRow | undefined> {
    if (data.matchedBookId != null) {
      return this.db.transaction(async (tx) => {
        const [row] = await tx.update(bookRequests).set(withFailureFields(data)).where(eq(bookRequests.id, id)).returning();
        if (row) await this.recordRequesters(tx, id);
        return row;
      });
    }
    const [row] = await this.db.update(bookRequests).set(withFailureFields(data)).where(eq(bookRequests.id, id)).returning();
    return row;
  }

  /**
   * `update`, refused unless the row is still in one of the statuses the caller decided against.
   *
   * Every lifecycle transition reads the request, decides, and writes, and the gap between the
   * read and the write is real: a moderator clicks while a twenty-second client poll is in flight,
   * two moderators click at once, an import spends minutes extracting an archive. An unconditional
   * write lets the later one land whether or not it was ever entitled to, so the loser's decision
   * is silently undone and both are told they succeeded. Returns undefined when the row moved on,
   * which is the caller's cue to refuse rather than to report success.
   */
  async updateIf(id: number, expected: readonly BookRequestStatus[], data: Partial<NewBookRequestRow>): Promise<BookRequestRow | undefined> {
    if (expected.length === 0) return undefined;
    if (data.matchedBookId != null) {
      return this.db.transaction(async (tx) => {
        const [row] = await tx
          .update(bookRequests)
          .set(withFailureFields(data))
          .where(and(eq(bookRequests.id, id), inArray(bookRequests.status, [...expected])))
          .returning();
        if (row) await this.recordRequesters(tx, id);
        return row;
      });
    }
    const [row] = await this.db
      .update(bookRequests)
      .set(withFailureFields(data))
      .where(and(eq(bookRequests.id, id), inArray(bookRequests.status, [...expected])))
      .returning();
    return row;
  }

  /**
   * Moves a request out of the grabbable set atomically, so only the first of two concurrent
   * attempts proceeds. The duplicate-hash index already stops the same release twice; this is what
   * stops two *different* releases being started for one request.
   *
   * `duplicate` is the third outcome, and it is reachable through the documented retry path rather
   * than through any race: `failed` sits outside the partial unique index on an active dedupe key,
   * so once a request fails, the work can legitimately be requested again. Claiming the failed one
   * moves it back inside the index, where the new request is already sitting. Uncaught, the 23505
   * reached the approver as a 500 on the "try another release" button.
   */
  async claimForGrab(id: number, from: readonly BookRequestStatus[]): Promise<GrabClaimOutcome> {
    try {
      return (await this.updateIf(id, from, { status: 'grabbed' })) !== undefined ? 'claimed' : 'moved';
    } catch (error) {
      if (isUniqueViolation(error)) return 'duplicate';
      throw error;
    }
  }

  /** The live request holding a claim on this work, if any. */
  async findActiveByDedupeKey(dedupeKey: string): Promise<BookRequestRow | undefined> {
    const [row] = await this.db
      .select()
      .from(bookRequests)
      .where(and(eq(bookRequests.dedupeKey, dedupeKey), inArray(bookRequests.status, [...ACTIVE_BOOK_REQUEST_STATUSES])))
      .limit(1);
    return row;
  }

  /**
   * Batched form, so annotating a page of search results is one query. Takes every key shape a
   * candidate could hash to, not just its preferred one: the same work reached through two
   * providers can produce two different keys, and missing that is what turns one wanted book
   * into two grabs.
   */
  async findActiveByDedupeKeys(dedupeKeys: string[]): Promise<Map<string, BookRequestRow>> {
    if (dedupeKeys.length === 0) return new Map();

    const live = inArray(bookRequests.status, [...ACTIVE_BOOK_REQUEST_STATUSES]);
    const [direct, aliased] = await Promise.all([
      this.db
        .select()
        .from(bookRequests)
        .where(and(inArray(bookRequests.dedupeKey, dedupeKeys), live)),
      this.db
        .select({ key: bookRequestDedupeAliases.dedupeKey, request: bookRequests })
        .from(bookRequestDedupeAliases)
        .innerJoin(bookRequests, eq(bookRequests.id, bookRequestDedupeAliases.requestId))
        .where(and(inArray(bookRequestDedupeAliases.dedupeKey, dedupeKeys), live)),
    ]);

    // Keyed by the key that was *asked about*, not by the one the row was filed under, because the
    // caller probes its candidates in order of specificity and looks each one up by name.
    const matches = new Map<string, BookRequestRow>();
    // Aliases first, so a row found both ways is the one that owns the key rather than borrows it.
    for (const row of aliased) matches.set(row.key, row.request);
    for (const row of direct) matches.set(row.dedupeKey, row);
    return matches;
  }

  async addSubscriber(requestId: number, userId: number): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [request] = await tx
        .select({ matchedBookId: bookRequests.matchedBookId })
        .from(bookRequests)
        .where(eq(bookRequests.id, requestId))
        .for('update');
      await tx.insert(bookRequestSubscribers).values({ requestId, userId }).onConflictDoNothing();
      if (request?.matchedBookId != null) await this.recordRequesters(tx, requestId);
    });
  }

  /** True when a subscription was actually there to remove, so the caller can 404 on a stale one. */
  async removeSubscriber(requestId: number, userId: number): Promise<boolean> {
    const rows = await this.db
      .delete(bookRequestSubscribers)
      .where(and(eq(bookRequestSubscribers.requestId, requestId), eq(bookRequestSubscribers.userId, userId)))
      .returning({ userId: bookRequestSubscribers.userId });
    return rows.length > 0;
  }

  async isSubscriber(requestId: number, userId: number): Promise<boolean> {
    const [row] = await this.db
      .select({ userId: bookRequestSubscribers.userId })
      .from(bookRequestSubscribers)
      .where(and(eq(bookRequestSubscribers.requestId, requestId), eq(bookRequestSubscribers.userId, userId)))
      .limit(1);
    return row !== undefined;
  }

  async findSubscribedRequestIds(userId: number, requestIds: number[]): Promise<Set<number>> {
    if (requestIds.length === 0) return new Set();
    const rows = await this.db
      .select({ requestId: bookRequestSubscribers.requestId })
      .from(bookRequestSubscribers)
      .where(and(eq(bookRequestSubscribers.userId, userId), inArray(bookRequestSubscribers.requestId, requestIds)));
    return new Set(rows.map((r) => r.requestId));
  }

  /**
   * Who may see each of these requests without managing all of them: the requester and everybody
   * subscribed. Moderators are deliberately absent - they reach every request, so listing them
   * per request would mean reading the whole permission table on every progress tick.
   *
   * One query for the batch, because the caller is the poll loop and asking per download would
   * add a round trip per active transfer per tick.
   */
  async findRequestViewerIds(requestIds: number[]): Promise<Map<number, number[]>> {
    if (requestIds.length === 0) return new Map();
    const [owners, subscribed] = await Promise.all([
      this.db.select({ requestId: bookRequests.id, userId: bookRequests.userId }).from(bookRequests).where(inArray(bookRequests.id, requestIds)),
      this.db
        .select({ requestId: bookRequestSubscribers.requestId, userId: bookRequestSubscribers.userId })
        .from(bookRequestSubscribers)
        .where(inArray(bookRequestSubscribers.requestId, requestIds)),
    ]);

    const map = new Map<number, number[]>();
    for (const row of [...owners, ...subscribed]) {
      const bucket = map.get(row.requestId);
      if (!bucket) map.set(row.requestId, [row.userId]);
      else if (!bucket.includes(row.userId)) bucket.push(row.userId);
    }
    return map;
  }

  async findSubscribers(requestIds: number[]): Promise<Map<number, Array<{ userId: number; username: string; name: string }>>> {
    if (requestIds.length === 0) return new Map();
    const rows = await this.db
      .select({
        requestId: bookRequestSubscribers.requestId,
        userId: bookRequestSubscribers.userId,
        username: users.username,
        name: users.name,
      })
      .from(bookRequestSubscribers)
      .innerJoin(users, eq(users.id, bookRequestSubscribers.userId))
      .where(inArray(bookRequestSubscribers.requestId, requestIds));

    const map = new Map<number, Array<{ userId: number; username: string; name: string }>>();
    for (const row of rows) {
      const bucket = map.get(row.requestId) ?? [];
      bucket.push({ userId: row.userId, username: row.username, name: row.name });
      map.set(row.requestId, bucket);
    }
    return map;
  }

  async dismiss(requestId: number, userId: number): Promise<void> {
    await this.db.insert(bookRequestDismissals).values({ requestId, userId }).onConflictDoNothing();
  }

  /**
   * Hiding a request, refused unless it is still in one of the statuses the caller checked for.
   *
   * The guard lives in a transaction rather than in the insert because the two rows are in
   * different tables: locking the request for the length of the insert is what stops a retry
   * re-grabbing it in the gap and leaving live work hidden from the person driving it.
   */
  async dismissIf(requestId: number, userId: number, expected: readonly BookRequestStatus[]): Promise<boolean> {
    if (expected.length === 0) return false;
    return this.db.transaction(async (tx) => {
      const [row] = await tx.select({ status: bookRequests.status }).from(bookRequests).where(eq(bookRequests.id, requestId)).for('update').limit(1);
      if (!row || !expected.includes(row.status as BookRequestStatus)) return false;
      await tx.insert(bookRequestDismissals).values({ requestId, userId }).onConflictDoNothing();
      return true;
    });
  }

  async restore(requestId: number, userId: number): Promise<void> {
    await this.db.delete(bookRequestDismissals).where(and(eq(bookRequestDismissals.requestId, requestId), eq(bookRequestDismissals.userId, userId)));
  }

  /** Batched, so a page of rows costs one query to annotate with the viewer's own dismissals. */
  async findDismissedRequestIds(userId: number, requestIds: number[]): Promise<Set<number>> {
    if (requestIds.length === 0) return new Set();
    const rows = await this.db
      .select({ requestId: bookRequestDismissals.requestId })
      .from(bookRequestDismissals)
      .where(and(eq(bookRequestDismissals.userId, userId), inArray(bookRequestDismissals.requestId, requestIds)));
    return new Set(rows.map((r) => r.requestId));
  }

  /** Everyone's, not one viewer's: a request coming back to life belongs on every list again. */
  async clearDismissals(requestId: number): Promise<void> {
    await this.db.delete(bookRequestDismissals).where(eq(bookRequestDismissals.requestId, requestId));
  }

  /**
   * Subscribers, dismissals and download attempts all cascade from the request row.
   *
   * `expected` is the same guard `updateIf` applies to a status change: deleting is a lifecycle
   * transition too, and a request re-grabbed between the caller's read and this delete must not
   * disappear from under the transfer it just started.
   */
  async remove(id: number, expected: readonly BookRequestStatus[]): Promise<boolean> {
    if (expected.length === 0) return false;
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .select({ id: bookRequests.id, matchedBookId: bookRequests.matchedBookId })
        .from(bookRequests)
        .where(and(eq(bookRequests.id, id), inArray(bookRequests.status, [...expected])))
        .for('update');
      if (!row) return false;
      if (row.matchedBookId != null) await this.recordRequesters(tx, id);
      await tx.delete(bookRequests).where(eq(bookRequests.id, id));
      return true;
    });
  }

  /** Requester plus every subscriber, for "it landed" notifications. */
  async findInterestedUserIds(requestId: number): Promise<number[]> {
    const [row] = await this.db.select({ userId: bookRequests.userId }).from(bookRequests).where(eq(bookRequests.id, requestId)).limit(1);
    if (!row) return [];
    const subs = await this.db
      .select({ userId: bookRequestSubscribers.userId })
      .from(bookRequestSubscribers)
      .where(eq(bookRequestSubscribers.requestId, requestId));
    return [...new Set([row.userId, ...subs.map((s) => s.userId)])];
  }

  /**
   * Self-serve rows nobody ever grabbed anything for: a search somebody opened and walked away
   * from. They matter because a live row holds the dedupe claim on its work, so an abandoned one
   * quietly subscribes the next person to ask for that book to a request nobody is driving.
   *
   * Timed from when the row became self-serve, which `decidedAt` records both for a request made
   * self-serve and for one a fulfiller took on, not from `createdAt`: an older request taken on
   * was already past the limit and was cancelled at the next sweep under its new fulfiller.
   *
   * Bounded, because this runs on a timer and a backlog must not turn into one enormous sweep.
   */
  async findAbandonedSelfServe(olderThan: Date, limit: number): Promise<BookRequestRow[]> {
    const selfServeSince = sql`coalesce(${bookRequests.decidedAt}, ${bookRequests.createdAt})`;
    const withAttempt = this.db
      .select({ id: bookRequestDownloads.requestId })
      .from(bookRequestDownloads)
      .where(eq(bookRequestDownloads.requestId, bookRequests.id));

    return this.db
      .select()
      .from(bookRequests)
      .where(
        and(
          eq(bookRequests.selfServe, true),
          inArray(bookRequests.status, [...ABANDONABLE_SELF_SERVE_STATUSES]),
          lt(selfServeSince, olderThan),
          notExists(withAttempt),
        ),
      )
      .orderBy(asc(selfServeSince))
      .limit(limit);
  }

  /**
   * Conditional, so a row somebody picked a release for between the sweep reading it and acting on
   * it is left alone rather than cancelled out from under them.
   */
  async cancelAbandoned(id: number, reason: string, code: string): Promise<boolean> {
    const rows = await this.db
      .update(bookRequests)
      .set({ status: 'cancelled', statusReason: reason, failureCode: code, decidedAt: new Date() })
      .where(and(eq(bookRequests.id, id), inArray(bookRequests.status, [...ABANDONABLE_SELF_SERVE_STATUSES])))
      .returning({ id: bookRequests.id });
    return rows.length > 0;
  }

  /**
   * Requests still sitting at `searching` that nothing is searching.
   *
   * `searching` is claimed by a fire-and-forget task that lives only in this process, so the
   * status outlives the work every time: the task dies with a restart, or throws somewhere its
   * own handler cannot reach. What is left keeps the dedupe claim on its work, which quietly
   * subscribes everybody who asks for that book next to a request nobody is driving.
   *
   * Bounded, because a backlog must not turn into one enormous sweep.
   */
  async findStrandedSearching(olderThan: Date, limit: number): Promise<BookRequestRow[]> {
    return this.db
      .select()
      .from(bookRequests)
      .where(and(eq(bookRequests.status, 'searching'), lt(bookRequests.updatedAt, olderThan)))
      .orderBy(asc(bookRequests.updatedAt))
      .limit(limit);
  }

  /**
   * Approved requests nothing has found a release for yet and that are due another look.
   *
   * Three conditions, and each one keeps a class of request out of the sweep rather than being
   * decided again per row afterwards. `approved` alone, so nothing in flight is disturbed and a
   * settled request is never reopened. A destination, because a grab refuses a request with
   * nowhere to file the book and re-declaring that every night would rewrite the same reason on a
   * row nobody is going to act on until a person edits it. And a cut-off, so a book that never
   * appears stops costing tracker traffic.
   *
   * The interval itself is per-row rather than one constant: it doubles for each week the request
   * has been waiting, capped, so a growing backlog of old requests does not become a growing
   * nightly load against every configured tracker. `updated_at` is the clock because a pass writes
   * the status twice, so a request that was searched at all has a fresh one.
   *
   * Bounded, and oldest first, so a backlog is worked off across ticks instead of in one sweep.
   */
  async findDueForResearch(
    baseIntervalHours: number,
    maxAgeDays: number,
    backoffCap: number,
    weekMs: number,
    limit: number,
  ): Promise<BookRequestRow[]> {
    return this.db
      .select()
      .from(bookRequests)
      .where(
        and(
          eq(bookRequests.status, 'approved'),
          // A request for a retired medium is never searched, so it is never due either.
          inArray(bookRequests.mediaKind, [...BOOK_REQUEST_MEDIA_KINDS]),
          sql`${bookRequests.targetLibraryId} is not null`,
          sql`${bookRequests.createdAt} > now() - make_interval(days => ${maxAgeDays})`,
          sql`now() - ${bookRequests.updatedAt} >= make_interval(hours => ${baseIntervalHours}) * least(
            ${backoffCap}::double precision,
            power(2, floor(extract(epoch from now() - ${bookRequests.createdAt}) * 1000 / ${weekMs}))
          )`,
        ),
      )
      .orderBy(asc(bookRequests.updatedAt))
      .limit(limit);
  }

  /**
   * Hands an undriven request to a self-fulfiller who asked for the same work.
   *
   * One live request per work, so their own submission cannot open a second row; without this
   * they are attached to somebody else's as a subscriber and then refused by every fulfilment
   * route, which is a dead end with no explanation on it. Approving it is the honest reading of
   * what they did: they asked for this book and said they would fetch it themselves.
   *
   * Conditional on the row still being unclaimed and still in a status nobody has acted on, and
   * capped under the same per-user advisory lock a fresh self-serve submission is, because a claim
   * is in-flight work for them exactly as an insert would have been. Null means it was refused.
   */
  async claimForSelfServe(
    id: number,
    fulfillerUserId: number,
    expected: readonly BookRequestStatus[],
    maxLive: number,
  ): Promise<BookRequestRow | null> {
    if (expected.length === 0) return null;
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${SELF_SERVE_CAP_LOCK_NAMESPACE}, ${fulfillerUserId})`);
      if ((await countLiveSelfServe(tx, fulfillerUserId)) >= maxLive) return null;

      const [row] = await tx
        .update(bookRequests)
        .set({ selfServe: true, fulfillerUserId, status: 'approved', decidedByUserId: fulfillerUserId, decidedAt: new Date() })
        .where(
          and(
            eq(bookRequests.id, id),
            inArray(bookRequests.status, [...expected]),
            eq(bookRequests.selfServe, false),
            isNull(bookRequests.fulfillerUserId),
          ),
        )
        .returning();
      return row ?? null;
    });
  }

  async countByStatuses(statuses: readonly BookRequestStatus[], excludeDismissedFor?: number): Promise<number> {
    const conditions: SQL[] = [];
    if (statuses.length) conditions.push(inArray(bookRequests.status, statuses));
    if (excludeDismissedFor !== undefined) {
      const dismissed = this.db
        .select({ id: bookRequestDismissals.requestId })
        .from(bookRequestDismissals)
        .where(eq(bookRequestDismissals.userId, excludeDismissedFor));
      conditions.push(notInArray(bookRequests.id, dismissed));
    }
    const [row] = await this.db
      .select({ total: count() })
      .from(bookRequests)
      .where(conditions.length ? and(...conditions) : undefined);
    return row?.total ?? 0;
  }

  /** Owned or subscribed, so the summary count agrees with what `findAll` puts on the page. */
  async countForUser(userId: number, statuses: readonly BookRequestStatus[], excludeDismissed = false): Promise<number> {
    const subscribed = this.db
      .select({ id: bookRequestSubscribers.requestId })
      .from(bookRequestSubscribers)
      .where(eq(bookRequestSubscribers.userId, userId));

    const conditions: SQL[] = [or(eq(bookRequests.userId, userId), inArray(bookRequests.id, subscribed)) as SQL];
    if (statuses.length) conditions.push(inArray(bookRequests.status, statuses));
    if (excludeDismissed) {
      const dismissed = this.db
        .select({ id: bookRequestDismissals.requestId })
        .from(bookRequestDismissals)
        .where(eq(bookRequestDismissals.userId, userId));
      conditions.push(notInArray(bookRequests.id, dismissed));
    }
    const [row] = await this.db
      .select({ total: count() })
      .from(bookRequests)
      .where(and(...conditions));
    return row?.total ?? 0;
  }

  /**
   * "Do we already have this?" for a page of search candidates.
   *
   * Bounded by the candidate list, never by the library. ISBN13 rides `bm_isbn13_idx` and the
   * title probe uses `lower(title)` verbatim so it rides `bm_title_lower_idx` - normalizing any
   * harder than the index expression would turn this into a sequential scan over every book on
   * the instance.
   *
   * The title probe carries each match's authors back with it, because a title on its own is not
   * an identity: three different books called "It" would otherwise all read as owned.
   */
  async findOwnedMatches(
    isbn13s: string[],
    lowerTitles: string[],
    libraryIds: number[] | null,
    mediaKind: BookRequestMediaKind,
  ): Promise<OwnedMatchLookup> {
    const byIsbn13 = new Map<string, number>();
    const byTitle = new Map<string, OwnedTitleMatch[]>();
    if (libraryIds !== null && libraryIds.length === 0) return { byIsbn13, byTitle };

    const scope = libraryIds !== null ? [inArray(books.libraryId, libraryIds)] : [];
    const present = eq(books.status, 'present');
    const hasRequestedMedia = exists(
      this.db
        .select({ id: bookFiles.id })
        .from(bookFiles)
        .where(
          and(
            eq(bookFiles.bookId, books.id),
            eq(bookFiles.role, 'content'),
            inArray(bookFiles.format, [...BOOK_REQUEST_FORMATS_BY_MEDIA_KIND[mediaKind]]),
          ),
        ),
    );

    if (isbn13s.length) {
      const rows = await this.db
        .select({ bookId: books.id, isbn13: bookMetadata.isbn13 })
        .from(bookMetadata)
        .innerJoin(books, eq(books.id, bookMetadata.bookId))
        .where(and(inArray(bookMetadata.isbn13, isbn13s), present, hasRequestedMedia, ...scope));
      for (const row of rows) if (row.isbn13 && !byIsbn13.has(row.isbn13)) byIsbn13.set(row.isbn13, row.bookId);
    }

    if (lowerTitles.length) {
      const titleKey = sql<string>`lower(${bookMetadata.title})`;
      const rows = await this.db
        .select({ bookId: books.id, titleKey, authorName: authors.name })
        .from(bookMetadata)
        .innerJoin(books, eq(books.id, bookMetadata.bookId))
        .leftJoin(bookAuthors, eq(bookAuthors.bookId, books.id))
        .leftJoin(authors, eq(authors.id, bookAuthors.authorId))
        .where(and(inArray(titleKey, lowerTitles), present, hasRequestedMedia, ...scope));

      const byBookId = new Map<number, OwnedTitleMatch>();
      for (const row of rows) {
        const bucket = byTitle.get(row.titleKey) ?? [];
        let match = byBookId.get(row.bookId);
        if (!match) {
          match = { bookId: row.bookId, authorNames: [] };
          byBookId.set(row.bookId, match);
          bucket.push(match);
          byTitle.set(row.titleKey, bucket);
        }
        if (row.authorName) match.authorNames.push(row.authorName);
      }
    }

    return { byIsbn13, byTitle };
  }

  /** Which library a filed book landed in, so a link to it can be offered only to who can open it. */
  async findBookLibraryId(bookId: number): Promise<number | null> {
    const [row] = await this.db.select({ libraryId: books.libraryId }).from(books).where(eq(books.id, bookId)).limit(1);
    return row?.libraryId ?? null;
  }

  /**
   * Guards "mark fulfilled" against pointing a request at a book row that is not there, and
   * against pointing it at one the person closing the request could not otherwise open.
   *
   * `libraryIds` is null for somebody who reaches every library, and the empty array is a real
   * answer rather than a missing filter: a reader with access to nothing can name nothing.
   */
  async bookExists(bookId: number, libraryIds: number[] | null): Promise<boolean> {
    if (libraryIds !== null && libraryIds.length === 0) return false;
    const where = libraryIds === null ? eq(books.id, bookId) : and(eq(books.id, bookId), inArray(books.libraryId, libraryIds));
    const [row] = await this.db.select({ id: books.id }).from(books).where(where).limit(1);
    return row !== undefined;
  }

  /**
   * Same guard for the dock file: without it a stale id is a foreign key error, so a 500, and an
   * id belonging to somebody else is a reference the actor could never have opened.
   *
   * `uploaderId` is null for somebody who may manage every dock item; otherwise only their own
   * uploads count, which is the same rule the dock itself applies.
   */
  async bookDockFileExists(fileId: number, uploaderId: number | null): Promise<boolean> {
    const where = uploaderId === null ? eq(bookDockFiles.id, fileId) : and(eq(bookDockFiles.id, fileId), eq(bookDockFiles.uploadedBy, uploaderId));
    const [row] = await this.db.select({ id: bookDockFiles.id }).from(bookDockFiles).where(where).limit(1);
    return row !== undefined;
  }

  /**
   * Names for the libraries the instance defaults point at. One query for all three media rather
   * than one per medium, and the media usually share fewer libraries than there are of them.
   */
  async findLibraryNames(libraryIds: number[]): Promise<Map<number, string>> {
    if (libraryIds.length === 0) return new Map();
    const rows = await this.db
      .select({ id: libraries.id, name: libraries.name })
      .from(libraries)
      .where(inArray(libraries.id, [...new Set(libraryIds)]));
    return new Map(rows.map((row) => [row.id, row.name]));
  }

  /**
   * The fallback destination when a request names a library but no folder. Finalize refuses to
   * resolve a destination without one, and the Book Dock's global default folder is usually unset
   * and belongs to a different library anyway.
   */
  async findFirstFolderId(libraryId: number): Promise<number | null> {
    const [row] = await this.db
      .select({ id: libraryFolders.id })
      .from(libraryFolders)
      .where(eq(libraryFolders.libraryId, libraryId))
      .orderBy(libraryFolders.id)
      .limit(1);
    return row?.id ?? null;
  }

  /**
   * A folder from another library would carry the book into that library at finalize time, and
   * the foreign key cannot see the mismatch because both ids are individually valid.
   */
  async folderBelongsToLibrary(folderId: number, libraryId: number): Promise<boolean> {
    const [row] = await this.db
      .select({ id: libraryFolders.id })
      .from(libraryFolders)
      .where(and(eq(libraryFolders.id, folderId), eq(libraryFolders.libraryId, libraryId)))
      .limit(1);
    return row !== undefined;
  }
}
