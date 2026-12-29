import { LibraryScopeService } from '../../common/library-scope/library-scope.service';
import { BadRequestException, ForbiddenException, HttpException, HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  ACTIVE_BOOK_REQUEST_DOWNLOAD_STATUSES,
  ACTIVE_BOOK_REQUEST_STATUSES,
  BOOK_REQUEST_ACTION_ERROR_CODES,
  BOOK_REQUEST_LIST_VIEWS,
  BOOK_REQUEST_MEDIA_KINDS,
  BOOK_REQUEST_SELECT_ALL_LIMIT,
  BOOK_REQUEST_STATUSES,
  BOOK_REQUEST_SUBMIT_ERROR_CODES,
  BOOK_REQUEST_VIEW_STATUSES,
  CANCELLABLE_BOOK_REQUEST_STATUSES,
  emptyResolvedRequestDestinations,
  NO_RESOLVED_REQUEST_DESTINATION,
  FULFILLABLE_BOOK_REQUEST_STATUSES,
  isBookRequestFulfiller,
  isCancellableBookRequestStatus,
  isBookRequestMediaKind,
  isFulfillableBookRequestStatus,
  isSettledBookRequestStatus,
  libraryTakesMedium,
  NotificationType,
  Permission,
  REQUEST_LANGUAGE_CODES,
  SETTLED_BOOK_REQUEST_STATUSES,
  toRequestLanguage,
  toRequestNarrator,
} from '@bookorbit/types';
import type {
  BookRequestAvailability,
  BookRequestAvailabilityQuery,
  BookRequestActionErrorCode,
  BookRequestFailureMeta,
  BookRequestSubmitErrorCode,
  BookRequestItem,
  BookRequestListView,
  BookRequestMediaKind,
  BookRequestMetadataSource,
  BookRequestPage,
  BookRequestPairSubmitResult,
  BookRequestRequesterOption,
  BookRequestStatus,
  BookRequestSubmitResult,
  BookRequestBulkFailure,
  BookRequestBulkResult,
  BookRequestSelection,
  BookRequestSelectionEntry,
  BookRequestSourceStatus,
  BookRequestSummary,
  BookRequestViewCounts,
  LegacyBookRequestMediaKind,
  ResolvedRequestDestination,
  ResolvedRequestDestinations,
} from '@bookorbit/types';

import { StatsCache } from '../../common/cache/stats-cache';
import { isUniqueViolation } from '../../common/utils/db-error.utils';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { principalCacheKey, type RequestUser } from '../../common/types/request-user';
import type { BookRequestRow, NewBookRequestRow } from '../../db/schema';
import { LibraryService } from '../library/library.service';
import { BookRequestAttributionService } from './book-request-attribution.service';
import { BookRequestDedupeService, dedupeKeyCandidates, primaryDedupeKey, type WorkIdentity } from './book-request-dedupe.service';
import { BookRequestGateway } from './book-request.gateway';
import { BookRequestNotifier, requestLink } from './book-request-notifier.service';
import { downloadAlwaysDeletesRemote, mapBookRequestRow } from './book-request.mapper';
import { BookRequestDownloadRepository } from './fulfillment/book-request-download.repository';
import { DownloadRemovalService } from './fulfillment/download-removal.service';
import {
  BookRequestRepository,
  type BookPlacement,
  type BookRequestJoinedRow,
  type BookRequestListRow,
  type BookRequestSelectionRequest,
  type RequestListFilters,
} from './book-request.repository';
import { RequestAutomationService } from './fulfillment/request-automation.service';
import { RequestCompanionService } from './fulfillment/request-companion.service';
import { RETIRED_MEDIUM_REFUSAL } from './retired-media';
import { RequestAutomationSettingsService } from './fulfillment/request-automation-settings.service';
import { IndexerConfigService } from './indexers/indexer-config.service';
import type { BookRequestWorkDto, CreateBookRequestDto } from './dto/create-book-request.dto';
import type { CreateBookRequestPairDto } from './dto/create-book-request-pair.dto';
import type { DecideBookRequestDto } from './dto/decide-book-request.dto';
import type { FulfillBookRequestDto } from './dto/fulfill-book-request.dto';
import type { BulkBookRequestsDto, BulkRejectBookRequestsDto } from './dto/bulk-book-requests.dto';
import type { ListAllBookRequestsDto, ListBookRequestsDto } from './dto/list-book-requests.dto';
import type { ListRequesterOptionsDto } from './dto/list-requester-options.dto';

/**
 * Statuses that still count as open work in the approver queue, which is exactly the set that
 * holds a claim on the work. Aliased rather than restated so the two cannot drift apart.
 */
const OPEN_STATUSES = ACTIVE_BOOK_REQUEST_STATUSES;

/**
 * The summary is five counts, two of them over a subquery, and every connected page asks for it
 * again on every change broadcast. Keyed on the gateway's change version, so a busy pipeline costs
 * one read per change rather than one per connected page, and the answer is never older than the
 * last change. The window is only what bounds a count that moved without a broadcast.
 */
const SUMMARY_CACHE_TTL_MS = 5_000;
const SUMMARY_CACHE_MAX_ENTRIES = 200;

/**
 * Everything but `available`: once the book is filed, the language and the narrator already decided
 * what was imported, and changing one now would describe the request as having asked for something
 * it did not get.
 */
const ASK_EDITABLE_STATUSES: readonly BookRequestStatus[] = BOOK_REQUEST_STATUSES.filter((status) => status !== 'available');

/**
 * How many times a submission will re-attempt its insert. Two, because the only reason a retry
 * helps is a dedupe winner that disappeared in the same instant it was found, and a second
 * disappearance is a caller looping against a queue that is being emptied faster than it fills.
 */
const SUBMIT_INSERT_ATTEMPTS = 2;

/** The one status approve and reject may be reached from. */
const PENDING_ONLY: readonly BookRequestStatus[] = ['pending'];

/** Request states that can own a transfer which is still downloading bytes. */
const ACTIVE_TRANSFER_REQUEST_STATUSES: readonly BookRequestStatus[] = ['grabbed', 'downloading'];

/**
 * How many self-serve requests one person may have in flight at once.
 *
 * Every live row is a release search that hits every enabled tracker, and an unbounded number of
 * them is how one account gets an instance banned. Generous enough that queueing an evening's
 * reading never touches it.
 */
const MAX_LIVE_SELF_SERVE_REQUESTS = 10;

/**
 * The statuses an existing request can be taken over from: nobody has decided on it, and nobody
 * has grabbed anything for it. Anything further along is work somebody is already driving, and a
 * self-fulfiller who collides with it is genuinely a subscriber.
 */
const CLAIMABLE_STATUSES: readonly BookRequestStatus[] = ['pending', 'approved'];

/**
 * A refusal the request form can say back in the reader's own language.
 *
 * Every sentence below is copy this application wrote about a rule this instance applies, so
 * handing the client the English and nothing else is handing it something it cannot translate.
 * The message stays as the fallback for a client that does not know the code yet, exactly as it
 * does for a grab; the code is what the form renders.
 */
function submitRefusal(errorCode: BookRequestSubmitErrorCode, message: string, errorMeta?: BookRequestFailureMeta): BadRequestException {
  return new BadRequestException({ message, errorCode, ...(errorMeta ? { errorMeta } : {}), statusCode: HttpStatus.BAD_REQUEST });
}

/** The same, for the refusals that are about what this person may do rather than what they sent. */
function submitForbidden(errorCode: BookRequestSubmitErrorCode, message: string, errorMeta?: BookRequestFailureMeta): ForbiddenException {
  return new ForbiddenException({ message, errorCode, ...(errorMeta ? { errorMeta } : {}), statusCode: HttpStatus.FORBIDDEN });
}

function actionRefusal(errorCode: BookRequestActionErrorCode, message: string, errorMeta?: BookRequestFailureMeta): BadRequestException {
  return new BadRequestException({ message, errorCode, ...(errorMeta ? { errorMeta } : {}), statusCode: HttpStatus.BAD_REQUEST });
}

function actionForbidden(errorCode: BookRequestActionErrorCode, message: string, errorMeta?: BookRequestFailureMeta): ForbiddenException {
  return new ForbiddenException({ message, errorCode, ...(errorMeta ? { errorMeta } : {}), statusCode: HttpStatus.FORBIDDEN });
}

/**
 * A list's filters with one view applied. Without a view the list is exactly what it was before
 * views existed; with one, the view alone decides whether the viewer's hidden rows are included.
 */
function withView(
  filters: RequestListFilters,
  viewerId: number,
  view: BookRequestListView | undefined,
  includeDismissed: boolean | undefined,
): RequestListFilters {
  if (view === undefined) return { ...filters, excludeDismissedFor: includeDismissed ? undefined : viewerId };
  if (view === 'hidden') return { ...filters, onlyDismissedFor: viewerId };
  return { ...filters, statuses: BOOK_REQUEST_VIEW_STATUSES[view], excludeDismissedFor: viewerId };
}

/** What a request asks for that somebody driving it may still change after it was made. */
type EditableAsk = 'language' | 'narrator';

function filedAskMessage(field: EditableAsk): string {
  return `A request that has already been filed can no longer change ${field}`;
}

/** What one medium of a submission decides for itself; the work is shared. */
interface SubmitHalf {
  mediaKind: BookRequestMediaKind;
  targetLibraryId: number | null;
  targetFolderId: number | null;
  preferredFormats: string[];
  narrator: string | null;
  coverUrl: string | null;
  /** The book a missing format was requested from, already checked against the requester. */
  targetBook: BookPlacement | null;
}

interface PlanBase {
  work: WorkIdentity;
  selfServe: boolean;
  /** The book this half's files should join when they arrive, when there is one to join. */
  joinsBook: BookPlacement | null;
}

/** A submission that folds into a request somebody already made. */
interface JoinPlan extends PlanBase {
  kind: 'join';
  existing: BookRequestRow;
}

/** A submission that becomes a row of its own. */
interface CreatePlan extends PlanBase {
  kind: 'create';
  insert: NewBookRequestRow;
  aliasKeys: string[];
  autoApproved: boolean;
  availableOnCreate: boolean;
  settledOnCreate: boolean;
}

type SubmitPlan = JoinPlan | CreatePlan;

function normalizeMetadataSources(sources: CreateBookRequestDto['metadataSources']): BookRequestMetadataSource[] {
  const seen = new Set<string>();
  const normalized: BookRequestMetadataSource[] = [];
  for (const source of sources ?? []) {
    const providerKey = source.providerKey.trim();
    const providerId = source.providerId.trim();
    if (!providerKey || !providerId) continue;
    const key = `${providerKey}\u0000${providerId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push({
      providerKey,
      providerId,
      providerLabel: source.providerLabel.trim() || providerKey,
      isbn10: source.isbn10?.trim() || null,
      isbn13: source.isbn13?.trim() || null,
    });
  }
  return normalized;
}

@Injectable()
export class BookRequestService {
  private readonly logger = new Logger(BookRequestService.name);
  private readonly summaryCache = new StatsCache({ ttlMs: SUMMARY_CACHE_TTL_MS, maxEntries: SUMMARY_CACHE_MAX_ENTRIES });

  constructor(
    private readonly repo: BookRequestRepository,
    private readonly dedupe: BookRequestDedupeService,
    private readonly libraryService: LibraryService,
    private readonly notifier: BookRequestNotifier,
    private readonly downloads: BookRequestDownloadRepository,
    private readonly automation: RequestAutomationService,
    private readonly automationSettings: RequestAutomationSettingsService,
    private readonly removal: DownloadRemovalService,
    private readonly gateway: BookRequestGateway,
    private readonly attribution: BookRequestAttributionService,
    private readonly indexers: IndexerConfigService,
    private readonly companions: RequestCompanionService,
    private readonly libraryScope: LibraryScopeService,
  ) {}

  canManageAll(user: RequestUser): boolean {
    return user.isSuperuser || user.permissions.includes(Permission.ManageBookRequests);
  }

  private canAutoApprove(user: RequestUser): boolean {
    return user.isSuperuser || user.permissions.includes(Permission.BookRequestAutoApprove);
  }

  canSelfFulfil(user: RequestUser): boolean {
    return user.isSuperuser || user.permissions.includes(Permission.BookRequestSelfFulfill);
  }

  /**
   * The libraries a reference may point into, or null for somebody who reaches all of them.
   *
   * Null rather than the full list of ids so the query stays a plain lookup for a superuser on an
   * instance with hundreds of libraries.
   */
  private async reachableLibraryIds(user: RequestUser): Promise<number[] | null> {
    return this.libraryScope.visibleIdsOrAll(user);
  }

  /**
   * Whose dock items a reference may point at: null for somebody who manages the whole dock, and
   * the caller's own id for everybody else. The same rule the Book Dock applies to itself, read
   * from the same permission, so an approver cannot reach a file through a request that the dock
   * would not have shown them.
   */
  private dockUploaderScope(user: RequestUser): number | null {
    return user.isSuperuser || user.permissions.includes(Permission.ManageBookDock) ? null : user.id;
  }

  /**
   * Who may drive fulfilment on one request: a moderator on any of them, or the self-server whose
   * request it is to drive.
   *
   * Usually that is the requester, because a self-serve row is created by the person about to
   * fulfil it. It is not always: one live request per work, so a self-fulfiller whose submission
   * collides with somebody else's undriven request takes that row on instead of opening a second,
   * and `fulfillerUserId` is what records that it is now theirs to drive.
   */
  async assertCanFulfil(requestId: number, user: RequestUser): Promise<BookRequestJoinedRow> {
    const joined = await this.repo.findById(requestId);
    if (!joined) throw new NotFoundException('Book request not found');
    if (this.canManageAll(user)) return joined;
    if (this.canSelfFulfil(user) && isBookRequestFulfiller(joined.request, user.id)) return joined;
    throw new ForbiddenException('You cannot fulfil this book request');
  }

  async submit(dto: CreateBookRequestDto, actor: RequestUser): Promise<BookRequestSubmitResult> {
    // Who this request is *for*, which is the caller unless an integration named somebody else.
    // Everything below asks about the subject and never about the actor: their permissions, their
    // libraries, their cap, their notifications. The actor stays the actor in the audit log.
    const subject = await this.attribution.resolveSubject(actor, dto.userId);
    const selfServe = this.resolveSelfServe(dto, subject);

    const half: SubmitHalf = {
      mediaKind: dto.mediaKind,
      targetLibraryId: dto.targetLibraryId ?? null,
      targetFolderId: dto.targetFolderId ?? null,
      preferredFormats: dto.preferredFormats ?? [],
      narrator: dto.narrator ?? null,
      coverUrl: dto.coverUrl ?? null,
      targetBook: dto.targetBookId === undefined ? null : await this.resolveTargetBook(dto.targetBookId, dto.mediaKind, subject),
    };

    const plan = await this.planSubmission(dto, half, subject, actor, selfServe);
    if (plan.kind === 'join') return this.joinPlanned(plan, subject, actor);

    let row: BookRequestRow | undefined;
    // Two people hitting Request on the same book at once: the loser of the insert race is folded
    // into the winner rather than shown a 500. The winner can be gone by the time we look for it -
    // cancelled, rejected or deleted in that same instant - and then the claim it held is free
    // again, so the insert that just lost would now succeed. One retry is the whole difference
    // between that submission going through and a requester being told a book they can have does
    // not exist.
    for (let attempt = 0; row === undefined; attempt++) {
      const lastAttempt = attempt >= SUBMIT_INSERT_ATTEMPTS - 1;
      try {
        row = await this.createRequest(plan.selfServe && !plan.availableOnCreate, plan.insert, plan.aliasKeys);
      } catch (error: unknown) {
        if (!isUniqueViolation(error)) throw error;
        const winner = await this.dedupe.findActiveRequestFor(plan.work);
        if (!winner) {
          if (lastAttempt) throw error;
          continue;
        }
        try {
          return await this.joinPlanned(
            { kind: 'join', existing: winner, work: plan.work, selfServe: plan.selfServe, joinsBook: plan.joinsBook },
            subject,
            actor,
          );
        } catch (joinError: unknown) {
          // The winner was deleted between finding it and reading it back. Same recovery.
          if (!(joinError instanceof NotFoundException)) throw joinError;
          if (lastAttempt) throw error;
        }
      }
    }

    this.afterCreate(row, plan);
    this.gateway.emitChanged();

    if (!plan.settledOnCreate) {
      await this.notifier.notifyApprovers(NotificationType.BookRequestSubmitted, {
        title: 'New book request',
        message: `${subject.name} requested "${row.title}"`,
        actionUrl: requestLink(row.id, false),
        causedByUserId: subject.id,
        meta: { requestId: row.id, bookTitle: row.title, requesterName: subject.name },
      });
    } else if (!plan.availableOnCreate) {
      await this.notifier.announceAutoApproved(row.id, { requesterId: subject.id, bothFormats: false });
    }

    const joined = await this.repo.findById(row.id);
    if (!joined) throw new NotFoundException('Book request not found');
    return { request: await this.toItem(joined, actor, subject.id), subscribed: false };
  }

  /**
   * An ebook and an audiobook of one work, asked for together.
   *
   * Each half goes through exactly the rules a single request does - it may join a request that
   * already exists, arrive already available, or be created - and both are worked out before
   * either is written, so a half the rules refuse never leaves the other one behind. What the pair
   * adds is the link between the halves, one announcement for the approvers rather than two, and
   * the book the second half should join when the first is already on the shelf.
   */
  async submitPair(dto: CreateBookRequestPairDto, actor: RequestUser): Promise<BookRequestPairSubmitResult> {
    const subject = await this.attribution.resolveSubject(actor, dto.userId);
    const selfServe = this.resolveSelfServe(dto, subject);
    const halves = BOOK_REQUEST_MEDIA_KINDS.map((mediaKind): SubmitHalf => {
      const half = dto[mediaKind];
      return {
        mediaKind,
        targetLibraryId: half?.targetLibraryId ?? null,
        targetFolderId: half?.targetFolderId ?? null,
        preferredFormats: half?.preferredFormats ?? [],
        narrator: dto.audiobook?.narrator ?? null,
        coverUrl: half?.coverUrl ?? dto.coverUrl ?? null,
        targetBook: null,
      };
    });

    for (let attempt = 0; ; attempt++) {
      const lastAttempt = attempt >= SUBMIT_INSERT_ATTEMPTS - 1;
      // Sequential on purpose: the second half's ownership probe is the same query as the first's,
      // and a refusal on the ebook should not have spent the audiobook's lookups.
      const plans: SubmitPlan[] = [];
      for (const half of halves) plans.push(await this.planSubmission(dto, half, subject, actor, selfServe));
      await this.pointAtOwnedCompanion(plans);

      const creates = plans.filter((plan): plan is CreatePlan => plan.kind === 'create');
      let created: BookRequestRow[] = [];
      if (creates.length > 0) {
        const newSelfServe = creates.filter((plan) => plan.selfServe && !plan.availableOnCreate).length;
        try {
          const rows = await this.repo.createPair(
            creates.map((plan) => ({ data: plan.insert, aliasKeys: plan.aliasKeys })),
            newSelfServe > 0 ? { userId: subject.id, maxLive: MAX_LIVE_SELF_SERVE_REQUESTS, newRows: newSelfServe } : null,
          );
          if (!rows) throw this.selfServeLimitRefusal();
          created = rows;
        } catch (error: unknown) {
          // Somebody claimed one of these works between planning and inserting. Both inserts rolled
          // back together, so planning again sees that request and joins it instead.
          if (!isUniqueViolation(error) || lastAttempt) throw error;
          continue;
        }
      }

      const results = new Map<BookRequestMediaKind, BookRequestSubmitResult>();
      const rowIds = new Map<BookRequestMediaKind, number>();
      for (const plan of plans) {
        const mediaKind = plan.work.mediaKind as BookRequestMediaKind;
        if (plan.kind === 'join') {
          const result = await this.joinPlanned(plan, subject, actor);
          results.set(mediaKind, result);
          rowIds.set(mediaKind, result.request.id);
          continue;
        }
        const row = created.find((candidate) => candidate.mediaKind === mediaKind);
        if (!row) throw new NotFoundException('Book request not found');
        rowIds.set(mediaKind, row.id);
        this.afterCreate(row, plan);
      }

      // Two new halves were linked inside their own transaction; anything that joined an existing
      // request is linked to its partner here, against whatever that request is paired with now.
      const ebookId = rowIds.get('ebook')!;
      const audiobookId = rowIds.get('audiobook')!;
      if (created.length < 2) await this.repo.linkCompanions(ebookId, audiobookId);

      this.gateway.emitChanged();
      await this.announcePair(subject, creates, created);

      for (const mediaKind of BOOK_REQUEST_MEDIA_KINDS) {
        if (results.has(mediaKind)) {
          // Re-read after linking, so the joined half reports the companion it now has.
          const joined = await this.repo.findById(rowIds.get(mediaKind)!);
          if (joined) results.set(mediaKind, { ...results.get(mediaKind)!, request: await this.toItem(joined, actor, subject.id) });
          continue;
        }
        const joined = await this.repo.findById(rowIds.get(mediaKind)!);
        if (!joined) throw new NotFoundException('Book request not found');
        results.set(mediaKind, { request: await this.toItem(joined, actor, subject.id), subscribed: false });
      }

      this.logger.log(
        `[book_request.create_pair] [end] userId=${subject.id} ebookRequestId=${ebookId} audiobookRequestId=${audiobookId} created=${created.length} - book request pair submitted`,
      );
      return { ebook: results.get('ebook')!, audiobook: results.get('audiobook')! };
    }
  }

  /**
   * Explicit rather than inferred from the permission. Inferring it would silently turn
   * `BookRequestSelfFulfill` into auto-approval for every ordinary request its holder makes.
   */
  private resolveSelfServe(dto: { selfServe?: boolean }, subject: RequestUser): boolean {
    const selfServe = dto.selfServe === true;
    if (selfServe && !this.canSelfFulfil(subject)) {
      throw submitForbidden('SUBMIT_SELF_FULFIL_FORBIDDEN', 'You cannot fulfil your own book requests');
    }
    return selfServe;
  }

  /**
   * The book a missing format was asked for from, checked the way any other reference to a book is:
   * it has to be somewhere the requester can reach, and it has to actually be missing that format.
   */
  private async resolveTargetBook(bookId: number, mediaKind: BookRequestMediaKind, subject: RequestUser): Promise<BookPlacement> {
    const [placement, reachable] = await Promise.all([this.repo.findBookPlacement(bookId), this.reachableLibraryIds(subject)]);
    if (!placement || placement.status !== 'present' || (reachable !== null && !reachable.includes(placement.libraryId))) {
      throw submitRefusal('SUBMIT_TARGET_BOOK_NOT_FOUND', 'That book is not in a library you can reach');
    }
    if ((await this.repo.findBookMediaKinds(bookId)).has(mediaKind)) {
      throw submitRefusal('SUBMIT_TARGET_BOOK_HAS_MEDIUM', `That book already has a ${mediaKind}`, { mediaKind });
    }
    return placement;
  }

  /**
   * One medium's submission, worked out but not yet written: either the live request it joins, or
   * the row it would insert. Every refusal a submission can raise is raised here, before anything
   * is written, which is what lets a pair refuse both halves cleanly.
   */
  private async planSubmission(
    dto: BookRequestWorkDto,
    half: SubmitHalf,
    subject: RequestUser,
    actor: RequestUser,
    selfServe: boolean,
  ): Promise<SubmitPlan> {
    const metadataSources = normalizeMetadataSources(dto.metadataSources);
    const work: WorkIdentity = {
      title: dto.title.trim(),
      authors: dto.authors ?? [],
      isbn13: dto.isbn13 ?? null,
      providerKey: dto.providerKey ?? null,
      providerId: dto.providerId ?? null,
      metadataSources,
      mediaKind: half.mediaKind,
    };

    if (!work.title) throw submitRefusal('SUBMIT_TITLE_REQUIRED', 'A title is required');

    // A book that can hold another format pins where this one lands: next to the format it has.
    // A loose-file library cannot hold two formats as one book, and a library limited to other
    // formats would refuse the files, so there the request lands the way any other does and
    // becomes a book of its own.
    const joinsBook =
      half.targetBook !== null &&
      half.targetBook.organizationMode === 'book_per_folder' &&
      libraryTakesMedium(half.targetBook.allowedFormats, half.mediaKind)
        ? half.targetBook
        : null;

    // Fold into an existing live request rather than opening a second one. A second grab of the
    // same torrent is exactly what the dedupe claim exists to prevent, so even a self-server is
    // folded - but folded as the person who is going to fulfil it, not as a bystander.
    const existing = await this.dedupe.findActiveRequestFor(work);
    if (existing) return { kind: 'join', existing, selfServe, work, joinsBook };

    const maySeeRequestedBooks = subject.contentFilters.exemptRequestsFromUserId === subject.id;
    const existingBookId = maySeeRequestedBooks ? await this.dedupe.findOwnedBookFor(work, await this.reachableLibraryIds(subject)) : null;

    let targetLibraryId: number | null = null;
    let targetFolderId: number | null = null;

    if (existingBookId === null && joinsBook) {
      targetLibraryId = joinsBook.libraryId;
      targetFolderId = joinsBook.libraryFolderId;
    } else if (existingBookId === null) {
      targetLibraryId = await this.resolveRequestedLibrary(half.targetLibraryId, subject);
      targetFolderId = await this.resolveDestinationFolder(half.targetFolderId, targetLibraryId);

      // Naming the library the operator set as this medium's default, but no folder in it, still
      // means the operator's folder. A library with no default of its own is left to file into its
      // first folder, as before.
      if (targetLibraryId !== null && targetFolderId === null) {
        targetFolderId = await this.automationSettings.defaultFolderIn(half.mediaKind, targetLibraryId);
      }

      // The instance default for this medium, which is the last rung: the requester named nowhere,
      // and the medium is the only thing about the eventual file that is known this early.
      //
      // Not checked against what this user can reach, unlike a library they named themselves. The
      // operator chose it for the whole instance, and a requester who cannot see that library is
      // exactly who the default exists for.
      if (targetLibraryId === null) {
        const fallback = await this.automationSettings.resolveDestinationFor(half.mediaKind);

        // The one exception to "the operator chose it for the instance". A self-server is the person
        // filing the book, with nobody reviewing where it lands, so an unreachable default would let
        // them write into a library they cannot even read. They are asked to name one instead.
        if (selfServe && fallback.libraryId !== null) {
          const reachable = await this.libraryService.findAccessibleLibraryIds(subject);
          if (!reachable.includes(fallback.libraryId)) {
            throw submitRefusal(
              'SUBMIT_DEFAULT_LIBRARY_UNREACHABLE',
              'Pick a destination library you can reach: the instance default for this medium is not one of yours',
            );
          }
        }

        targetLibraryId = fallback.libraryId;
        targetFolderId = fallback.folderId;
      }
    }

    const autoApproved = this.canAutoApprove(subject);
    const availableOnCreate = existingBookId !== null;
    // A self-serve request is approved by construction: its requester is the person about to fulfil
    // it, so there is no decision left to make and nothing for an approver to see.
    const approvedOnCreate = autoApproved || selfServe;
    const settledOnCreate = availableOnCreate || approvedOnCreate;

    // Nobody decides on this request after it is made, so there is no later point where a
    // destination could be picked, and fulfilment refuses a request that has none.
    if (!availableOnCreate && settledOnCreate && targetLibraryId === null) {
      throw submitRefusal('SUBMIT_DESTINATION_REQUIRED', 'Pick a destination library: your own requests are approved without a second pair of eyes');
    }

    const insert: NewBookRequestRow = {
      userId: subject.id,
      createdByUserId: this.attribution.createdByUserIdFor(actor, subject),
      mediaKind: half.mediaKind,
      status: availableOnCreate ? 'available' : approvedOnCreate ? 'approved' : 'pending',
      selfServe,
      title: work.title,
      subtitle: dto.subtitle ?? null,
      authors: work.authors ?? [],
      seriesName: dto.seriesName ?? null,
      seriesIndex: dto.seriesIndex ?? null,
      isbn10: dto.isbn10 ?? null,
      isbn13: dto.isbn13 ?? null,
      publishedYear: dto.publishedYear ?? null,
      // Normalised on the way in, because providers state it every which way: "spa", "English",
      // or nothing at all. The matcher compares codes, so anything else is a filter that either
      // rejects everything or agrees by accident.
      language: toRequestLanguage(dto.language),
      coverUrl: half.coverUrl,
      providerKey: dto.providerKey ?? null,
      providerId: dto.providerId ?? null,
      metadataSources,
      preferredFormats: half.preferredFormats,
      narrator: half.mediaKind === 'audiobook' ? toRequestNarrator(half.narrator) : null,
      note: dto.note ?? null,
      targetLibraryId,
      targetFolderId,
      matchedBookId: existingBookId,
      targetBookId: availableOnCreate ? null : (joinsBook?.bookId ?? null),
      dedupeKey: primaryDedupeKey(work),
      decidedByUserId: approvedOnCreate ? subject.id : null,
      decidedAt: approvedOnCreate ? new Date() : null,
    };

    return {
      kind: 'create',
      work,
      insert,
      // Every other key this work could have hashed to, so a later requester who reaches it a
      // different way still collides with this row rather than opening a second one.
      aliasKeys: dedupeKeyCandidates(work),
      selfServe,
      autoApproved,
      availableOnCreate,
      settledOnCreate,
      joinsBook,
    };
  }

  /**
   * Joining a live request, as the person who is going to fulfil it when they asked to. A request
   * made from a book's page also tells the joined request which book to land in, unless that
   * request already lands somewhere else.
   */
  private async joinPlanned(plan: JoinPlan, subject: RequestUser, actor: RequestUser): Promise<BookRequestSubmitResult> {
    if (plan.selfServe) await this.tryTakeOn(plan.existing, subject);
    const result = await this.attachTo(plan.existing.id, subject, actor);
    if (plan.joinsBook && plan.existing.targetLibraryId === plan.joinsBook.libraryId) {
      await this.repo.setTargetBookIfUnset(plan.existing.id, plan.joinsBook.bookId);
    }
    return result;
  }

  /**
   * When one half of a pair is already on the shelf, the half still to come should land beside it
   * rather than wherever its own metadata would file it. Only within one library that keeps a book
   * per folder: a pair asked for into two different libraries is two books by the requester's own
   * choice, and a loose-file library cannot hold two formats as one book.
   */
  private async pointAtOwnedCompanion(plans: SubmitPlan[]): Promise<void> {
    const owned = plans.find((plan): plan is CreatePlan => plan.kind === 'create' && plan.availableOnCreate);
    const pending = plans.find((plan): plan is CreatePlan => plan.kind === 'create' && !plan.availableOnCreate);
    if (!owned?.insert.matchedBookId || !pending || pending.insert.targetBookId) return;

    const placement = await this.repo.findBookPlacement(owned.insert.matchedBookId);
    if (!placement || placement.status !== 'present' || placement.organizationMode !== 'book_per_folder') return;
    if (pending.insert.targetLibraryId !== placement.libraryId) return;
    pending.insert.targetBookId = placement.bookId;
  }

  /** Everything a freshly inserted request sets in motion besides the announcement. */
  private afterCreate(row: BookRequestRow, plan: CreatePlan): void {
    this.logger.log(
      `[book_request.create] [end] requestId=${row.id} userId=${row.userId} createdByUserId=${row.createdByUserId ?? '-'} mediaKind=${row.mediaKind} autoApproved=${plan.autoApproved} selfServe=${plan.selfServe} availableOnCreate=${plan.availableOnCreate} title="${sanitizeLogValue(row.title)}" - book request created`,
    );

    // An auto-approving user never waits for a decision, so there is nobody to open the picker:
    // if automation is on, this is the point their request goes looking for a release. The trigger
    // says so, because a request nobody decided on is also a request nobody is watching, and
    // automation has to announce it if it gives up.
    //
    // Never for a self-server, who is on their way to the picker right now. Automation would race
    // them onto a release they did not choose, which is the opposite of what they asked for.
    if (!plan.availableOnCreate && plan.autoApproved && !plan.selfServe) this.automation.considerRequest(row.id, 'auto_approval');
  }

  /**
   * One announcement for a pair, naming both media when both are waiting. Two notifications for
   * one ask is the queue counting the same person twice.
   */
  private async announcePair(subject: RequestUser, plans: CreatePlan[], rows: BookRequestRow[]): Promise<void> {
    const rowsOf = (matches: (plan: CreatePlan) => boolean) =>
      rows.filter((row) => plans.some((plan) => plan.insert.mediaKind === row.mediaKind && matches(plan)));
    const leadOf = (asked: BookRequestRow[]) => asked.find((row) => row.mediaKind === 'ebook') ?? asked[0]!;

    const settled = rowsOf((plan) => plan.settledOnCreate && !plan.availableOnCreate);
    if (settled.length > 0) {
      await this.notifier.announceAutoApproved(leadOf(settled).id, { requesterId: subject.id, bothFormats: settled.length > 1 });
    }

    const waiting = rowsOf((plan) => !plan.settledOnCreate);
    if (waiting.length === 0) return;

    const lead = leadOf(waiting);
    await this.notifier.notifyApprovers(NotificationType.BookRequestSubmitted, {
      title: 'New book request',
      message:
        waiting.length > 1 ? `${subject.name} requested "${lead.title}" as an ebook and an audiobook` : `${subject.name} requested "${lead.title}"`,
      actionUrl: requestLink(lead.id, false),
      causedByUserId: subject.id,
      meta: { requestId: lead.id, bookTitle: lead.title, requesterName: subject.name, bothFormats: waiting.length > 1 },
    });
  }

  private selfServeLimitRefusal(): ForbiddenException {
    return submitForbidden(
      'SUBMIT_SELF_SERVE_LIMIT',
      `Finish or cancel some downloads first: ${MAX_LIVE_SELF_SERVE_REQUESTS} can be in flight at once`,
      {
        limit: MAX_LIVE_SELF_SERVE_REQUESTS,
      },
    );
  }

  /**
   * The insert, with the self-serve cap enforced across it.
   *
   * A self-server holds no place in the moderation queue, so what is bounded instead is work in
   * flight: a cap on how many downloads one person can have open at once, which is what stops a
   * holder from queueing a hundred searches against every tracker. Counted inside the insert's own
   * transaction, because counting first and inserting after is not a cap - two submissions for
   * different works each see nine and both proceed.
   */
  private async createRequest(selfServe: boolean, data: Parameters<BookRequestRepository['create']>[0], aliasKeys: string[]) {
    if (!selfServe) return this.repo.create(data, aliasKeys);

    const row = await this.repo.createWithinSelfServeCap(data, aliasKeys, MAX_LIVE_SELF_SERVE_REQUESTS);
    if (!row) throw this.selfServeLimitRefusal();
    return row;
  }

  /**
   * What a self-fulfiller's submission does when somebody has already asked for the same work.
   *
   * One live request per work, so their own row cannot be opened alongside it. Subscribing them
   * and stopping there is what the dedupe fold does for everybody else, and for a self-fulfiller
   * it is a dead end: they asked to fetch this book and are handed a request every fulfilment
   * route then refuses them on. So an undriven request is taken on instead - approved, marked
   * self-serve, and recorded as theirs to drive - which is the same outcome their own row would
   * have had, minus the second grab of the same torrent.
   *
   * Taking one on is deliberately narrow. A request somebody has already grabbed a release for is
   * work in progress, and a destination this caller cannot reach would let them file a book into
   * a library they cannot even read - the same rule a fresh self-serve submission is held to.
   * Either way they are subscribed, which is honest: somebody else is driving it.
   */
  private async tryTakeOn(existing: BookRequestRow, user: RequestUser): Promise<void> {
    if (existing.userId === user.id) return;
    if (!(await this.canTakeOn(existing, user))) return;

    const claimed = await this.repo.claimForSelfServe(existing.id, user.id, CLAIMABLE_STATUSES, MAX_LIVE_SELF_SERVE_REQUESTS);
    if (!claimed) return;

    this.logger.log(
      `[book_request.take_on] [end] requestId=${existing.id} userId=${user.id} requesterId=${existing.userId} from=${existing.status} - a self-fulfiller took on a request somebody else had asked for`,
    );

    // Before the caller is subscribed, so the announcement reaches the person whose request this
    // was rather than also telling the caller about their own action. A request that was waiting
    // on a decision has effectively had one, and approval is announced everywhere else it happens.
    await this.notifier.notifyInterested(existing.id, NotificationType.BookRequestApproved, {
      title: 'Book request approved',
      message: `"${existing.title}" was approved: ${user.name} is fetching it`,
      actionUrl: '/requests',
      causedByUserId: user.id,
      meta: { requestId: existing.id, bookTitle: existing.title, fetcherName: user.name },
    });

    this.gateway.emitChanged();
  }

  private async canTakeOn(existing: BookRequestRow, user: RequestUser): Promise<boolean> {
    if (existing.selfServe || existing.fulfillerUserId !== null) return false;
    if (!CLAIMABLE_STATUSES.includes(existing.status as BookRequestStatus)) return false;
    // A grab that already happened is somebody driving it, whatever the status says.
    if ((await this.downloads.findLatestForRequests([existing.id])).size > 0) return false;
    if (existing.targetLibraryId === null) return false;

    const reachable = await this.libraryService.findAccessibleLibraryIds(user);
    return reachable.includes(existing.targetLibraryId);
  }

  /** Puts the caller's name against a request that already exists rather than making a second one. */
  private async attachTo(requestId: number, user: RequestUser, actor: RequestUser): Promise<BookRequestSubmitResult> {
    const joined = await this.repo.findById(requestId);
    if (!joined) throw new NotFoundException('Book request not found');

    // Before toItem, which reads the subscriber list, so the caller sees themselves on it.
    if (joined.request.userId !== user.id) await this.repo.addSubscriber(requestId, user.id);
    return { request: await this.toItem(joined, actor, user.id), subscribed: true };
  }

  /**
   * Leaving a request somebody else made.
   *
   * Joining is how a second person asking for the same book is folded into one request, and until
   * now it was one-way: the only way out was to wait for the thing to settle. Only the
   * subscription is removed; the request itself is untouched, and the people still waiting on it
   * are unaffected.
   *
   * The requester cannot leave, because there would be nothing left of the request to belong to
   * them, and neither can a fulfiller who took the row on: their subscription is what makes their
   * own work visible to them.
   */
  async unsubscribe(id: number, user: RequestUser): Promise<void> {
    const joined = await this.requireVisible(id, user);
    if (joined.request.userId === user.id) {
      throw new BadRequestException('This is your own request, so cancel or hide it rather than leaving it');
    }
    if (isBookRequestFulfiller(joined.request, user.id)) {
      throw new BadRequestException('You are fulfilling this request, so hand it back before leaving it');
    }

    if (!(await this.repo.removeSubscriber(id, user.id))) {
      throw new NotFoundException('You are not following this book request');
    }

    this.gateway.emitChanged();
  }

  /**
   * The requester picks from libraries they can actually reach. An unreachable id is rejected
   * rather than quietly dropped, so a request never lands somewhere the requester cannot see.
   */
  private async resolveRequestedLibrary(targetLibraryId: number | null, user: RequestUser): Promise<number | null> {
    if (targetLibraryId === null) return null;
    try {
      await this.libraryService.verifyAccess(user, targetLibraryId);
    } catch (error) {
      // The rule belongs to the library service; only the sentence is ours, and the form has to be
      // able to translate this the way it translates every other reason a submission is refused.
      if (error instanceof ForbiddenException) throw submitForbidden('SUBMIT_LIBRARY_FORBIDDEN', error.message);
      throw error;
    }
    return targetLibraryId;
  }

  /**
   * Whether this instance can search for anything at all. Counts only, never names or addresses:
   * this is read by everybody who may file a request, and the list it comes from is admin-only.
   */
  getSourceStatus(): Promise<BookRequestSourceStatus> {
    return this.indexers.countSources();
  }

  /**
   * Where an unpicked request of each medium would land, named so the form can say so.
   *
   * The request form has to state this: without it the destination select sits empty and the
   * requester submits with no idea where the book goes. Not filtered by what this user can browse,
   * for the same reason the default itself is not: the operator chose it for the instance, and a
   * requester who cannot see that library is exactly who is looking at an empty select.
   *
   * The retired `comic` is still answered, always with no destination: released iOS builds decode
   * it as a required field, and without it their whole request screen fails to load.
   */
  async getDefaultDestinations(): Promise<ResolvedRequestDestinations & Record<LegacyBookRequestMediaKind, ResolvedRequestDestination>> {
    const resolved = await Promise.all(
      BOOK_REQUEST_MEDIA_KINDS.map(async (mediaKind) => [mediaKind, await this.automationSettings.resolveDestinationFor(mediaKind)] as const),
    );
    const names = await this.repo.findLibraryNames(resolved.map(([, destination]) => destination.libraryId).filter((id) => id !== null));

    const destinations = emptyResolvedRequestDestinations();
    for (const [mediaKind, destination] of resolved) {
      if (destination.libraryId === null) continue;
      destinations[mediaKind] = {
        libraryId: destination.libraryId,
        libraryName: names.get(destination.libraryId) ?? null,
        folderId: destination.folderId,
      };
    }
    return { ...destinations, comic: { ...NO_RESOLVED_REQUEST_DESTINATION } };
  }

  async listMine(dto: ListBookRequestsDto, user: RequestUser): Promise<BookRequestPage> {
    const { items, total } = await this.repo.findAll({
      ...withView(this.mineFilters(dto, user), user.id, dto.view, dto.includeDismissed),
      page: dto.page ?? 1,
      limit: dto.limit ?? 20,
      sortBy: dto.sortBy,
      sortDir: dto.sortDir,
      groupPairs: dto.groupPairs,
    });
    return { items: await this.toListItems(items, user, dto.groupPairs === true), total };
  }

  async listAll(dto: ListAllBookRequestsDto, user: RequestUser): Promise<BookRequestPage> {
    if (!this.canManageAll(user)) throw new ForbiddenException('You cannot view all book requests');
    const { items, total } = await this.repo.findAll({
      ...withView(this.allFilters(dto), user.id, dto.view, dto.includeDismissed),
      page: dto.page ?? 1,
      limit: dto.limit ?? 20,
      sortBy: dto.sortBy,
      sortDir: dto.sortDir,
      groupPairs: dto.groupPairs,
    });
    return { items: await this.toListItems(items, user, dto.groupPairs === true), total };
  }

  async getMineViewCounts(dto: ListBookRequestsDto, user: RequestUser): Promise<BookRequestViewCounts> {
    return this.countViews(this.mineFilters(dto, user), user.id);
  }

  async getAllViewCounts(dto: ListAllBookRequestsDto, user: RequestUser): Promise<BookRequestViewCounts> {
    if (!this.canManageAll(user)) throw new ForbiddenException('You cannot view all book requests');
    return this.countViews(this.allFilters(dto), user.id);
  }

  async selectMine(dto: ListBookRequestsDto, user: RequestUser): Promise<BookRequestSelection> {
    return this.selectMatching(withView(this.mineFilters(dto, user), user.id, dto.view, dto.includeDismissed), dto, user.id);
  }

  async selectAll(dto: ListAllBookRequestsDto, user: RequestUser): Promise<BookRequestSelection> {
    if (!this.canManageAll(user)) throw new ForbiddenException('You cannot view all book requests');
    return this.selectMatching(withView(this.allFilters(dto), user.id, dto.view, dto.includeDismissed), dto, user.id);
  }

  /** The personal list: what the caller asked for or follows, narrowed by what they filtered on. */
  private mineFilters(dto: ListBookRequestsDto, user: RequestUser): RequestListFilters {
    return { status: dto.status, mediaKind: dto.mediaKind, selfServe: dto.selfServe, search: dto.q, userId: user.id };
  }

  /** The approver queue: everybody's requests, narrowed by what the approver filtered on. */
  private allFilters(dto: ListAllBookRequestsDto): RequestListFilters {
    return { status: dto.status, mediaKind: dto.mediaKind, selfServe: dto.selfServe, search: dto.q, requesterUserId: dto.requesterUserId };
  }

  /**
   * One count per view, each the total the grouped list would report for that view under the same
   * filters. Read in parallel, and through the same where clause the list is built from.
   */
  private async countViews(filters: RequestListFilters, viewerId: number): Promise<BookRequestViewCounts> {
    const unhidden: RequestListFilters = { ...filters, excludeDismissedFor: viewerId };
    const [active, awaitingManualPick, ...perView] = await Promise.all([
      this.repo.countRows(unhidden),
      this.repo.countRows({ ...unhidden, statuses: ['approved'], failureCode: 'AUTOMATION_DISABLED' }),
      ...BOOK_REQUEST_LIST_VIEWS.map((view) => this.repo.countRows(withView(filters, viewerId, view, undefined))),
    ]);
    const byView = Object.fromEntries(BOOK_REQUEST_LIST_VIEWS.map((view, index) => [view, perView[index] ?? 0])) as Record<
      BookRequestListView,
      number
    >;
    return { active, ...byView, awaitingManualPick };
  }

  /**
   * "Select all matching": every request in the first rows of the grouped list, in list order. A
   * pair's companion is reported alongside its lead and under the lead's row, because that is the
   * row a selection on the page holds it by.
   */
  private async selectMatching(
    filters: RequestListFilters,
    dto: Pick<ListBookRequestsDto, 'sortBy' | 'sortDir'>,
    viewerId: number,
  ): Promise<BookRequestSelection> {
    const { rows, totalRows } = await this.repo.findSelection(
      { ...filters, sortBy: dto.sortBy, sortDir: dto.sortDir },
      viewerId,
      BOOK_REQUEST_SELECT_ALL_LIMIT,
    );
    const entry = (request: BookRequestSelectionRequest, rowId: number): BookRequestSelectionEntry => ({
      id: request.id,
      rowId,
      title: request.title,
      mediaKind: request.mediaKind as BookRequestMediaKind,
      status: request.status as BookRequestStatus,
      userId: request.userId,
      fulfillerUserId: request.fulfillerUserId,
      dismissed: request.dismissed,
      subscribed: request.subscribed && request.userId !== viewerId,
    });
    const items = rows.flatMap(({ lead, companion }) => (companion ? [entry(lead, lead.id), entry(companion, lead.id)] : [entry(lead, lead.id)]));
    return { items, totalRows, truncated: totalRows > BOOK_REQUEST_SELECT_ALL_LIMIT };
  }

  listRequesterOptions(dto: ListRequesterOptionsDto): Promise<BookRequestRequesterOption[]> {
    return this.repo.findRequesterOptions(dto.search ?? null);
  }

  async getOne(id: number, user: RequestUser): Promise<BookRequestItem> {
    const joined = await this.requireVisible(id, user);
    return this.toItem(joined, user);
  }

  /**
   * The refusal a transition that lost its race should have raised.
   *
   * Every lifecycle method reads the request, checks the status it found, and commits
   * conditionally on that status still holding. When the conditional write finds nothing, another
   * decision landed in between; re-reading here means the message names the status the request is
   * actually in now, which is exactly what the pre-read guard would have said had the winner
   * committed a moment earlier.
   */
  private async staleTransition(id: number, describe: (status: BookRequestStatus) => string): Promise<HttpException> {
    const joined = await this.repo.findById(id);
    if (!joined) return new NotFoundException('Book request not found');
    return new BadRequestException(describe(joined.request.status as BookRequestStatus));
  }

  private async staleLifecycleTransition(id: number, action: 'approve' | 'reject' | 'cancel'): Promise<HttpException> {
    const joined = await this.repo.findById(id);
    if (!joined) return new NotFoundException('Book request not found');
    const status = joined.request.status as BookRequestStatus;
    return actionRefusal('BOOK_REQUEST_STALE_TRANSITION', `The request changed before ${action} could be applied; it is now ${status}`, {
      action,
      status,
    });
  }

  /**
   * Who may steer or stop one request: its requester, a moderator, or the self-fulfiller who took
   * it on. The last of those matters because a fulfiller who cannot cancel the transfer they
   * started, or correct the language the picker is matching against, has taken on work they can
   * only run forwards.
   */
  canDrive(request: Pick<BookRequestRow, 'userId' | 'fulfillerUserId'>, user: RequestUser): boolean {
    if (request.userId === user.id || this.canManageAll(user)) return true;
    return this.canSelfFulfil(user) && isBookRequestFulfiller(request, user.id);
  }

  /**
   * Who may read one request. The fulfiller is named alongside the requester rather than left to
   * the subscription that taking a request on also creates: whoever is driving the work can see
   * it, and that must not depend on a side effect somebody could later undo.
   */
  private async requireVisible(id: number, user: RequestUser): Promise<BookRequestJoinedRow> {
    const joined = await this.repo.findById(id);
    if (!joined) throw new NotFoundException('Book request not found');
    if (this.canManageAll(user)) return joined;
    if (joined.request.userId === user.id) return joined;
    if (this.canSelfFulfil(user) && isBookRequestFulfiller(joined.request, user.id)) return joined;
    if (await this.repo.isSubscriber(id, user.id)) return joined;
    throw new ForbiddenException('You cannot view this book request');
  }

  /**
   * Stop, at any point before the request has settled. A request that is mid-download is stopped
   * at its transfer handler too. Torrent data is kept because an import may hardlink from it, and a
   * torrent that already finished is left seeding unless the caller asked for its files to go;
   * partial direct-download staging has no reuse and is deleted.
   *
   * The removal is best-effort on purpose. A download client that is unreachable must not be the
   * reason a stuck request stays stuck, so the cancellation stands either way and the request
   * carries a note that a transfer may still be sitting in the client.
   */
  async cancel(id: number, user: RequestUser, deleteFiles = false): Promise<BookRequestItem> {
    const joined = await this.repo.findById(id);
    if (!joined) throw new NotFoundException('Book request not found');

    if (!this.canDrive(joined.request, user)) {
      throw actionForbidden('BOOK_REQUEST_ACTION_FORBIDDEN', 'You cannot cancel this book request', { action: 'cancel' });
    }
    if (!isCancellableBookRequestStatus(joined.request.status as BookRequestStatus)) {
      throw actionRefusal('BOOK_REQUEST_NOT_CANCELLABLE', `A request that is ${joined.request.status} can no longer be cancelled`, {
        status: joined.request.status,
      });
    }

    // The transition first, and only then the client. Detaching first would hand the seed of a
    // request that finished during the click to a cancellation that is then refused, and the
    // ordering bought nothing: once the row says cancelled, the monitor's own writes are
    // conditional on statuses it no longer holds, so there is no attempt left to revive.
    const updated = await this.repo.updateIf(id, CANCELLABLE_BOOK_REQUEST_STATUSES, {
      status: 'cancelled',
      decidedByUserId: user.id,
      decidedAt: new Date(),
      statusReason: null,
    });
    if (!updated) throw await this.staleLifecycleTransition(id, 'cancel');

    const outcome = await this.removal.removeLatestForRequest(id, deleteFiles, user.username);
    // The cancellation stands either way; the note is what tells the requester a transfer may
    // still be sitting in the client. Conditional, so it cannot resurrect a row a delete removed.
    if (outcome.error) {
      await this.repo.updateIf(id, ['cancelled'], {
        statusReason: `Cancelled, but the active download could not be stopped: ${outcome.error}`,
      });
    }

    this.logger.log(
      `[book_request.cancel] [end] requestId=${id} userId=${user.id} from=${joined.request.status} downloadRemoved=${outcome.removed} - book request cancelled`,
    );

    this.gateway.emitChanged();
    return this.getOne(id, user);
  }

  /**
   * Stop only the active transfer and put the request back where another release can be chosen.
   * This is intentionally separate from `cancel`: the request, its subscribers, and its approval
   * remain intact.
   */
  async cancelDownload(id: number, downloadId: number, user: RequestUser, deleteFiles = false): Promise<BookRequestItem> {
    const joined = await this.repo.findById(id);
    if (!joined) throw new NotFoundException('Book request not found');
    if (!this.canDrive(joined.request, user)) throw new ForbiddenException('You cannot cancel this book request download');

    const download = await this.downloads.findById(downloadId);
    if (!download || download.requestId !== id) throw new NotFoundException('That download attempt does not belong to this request');
    if (!(ACTIVE_BOOK_REQUEST_DOWNLOAD_STATUSES as readonly string[]).includes(download.status)) {
      throw new BadRequestException(`A download that is ${download.status} can no longer be cancelled`);
    }

    const stopped = await this.removal.removeAttempt(id, downloadId, deleteFiles, user.username);
    if (!stopped) throw new BadRequestException('The download finished before it could be cancelled');

    await this.repo.updateIf(id, ACTIVE_TRANSFER_REQUEST_STATUSES, { status: 'approved', statusReason: null });
    this.gateway.emitChanged();

    return this.getOne(id, user);
  }

  /**
   * The language a request asks for, changed after it was made.
   *
   * Worth being able to change, because this one field silently decides the outcome: it arrives
   * from whichever edition was picked in the metadata results, so a request can end up asking for
   * a translation nobody chose. Without this the only remedy is to cancel and start again, and an
   * approver looking at a picker full of the wrong language has no way to correct it.
   */
  async setLanguage(id: number, language: string | null, user: RequestUser): Promise<BookRequestItem> {
    const request = await this.requireEditableAsk(id, user, 'language');

    // Normalised rather than stored as given, because a request created before this existed may
    // hold "spa" or "English", and the picker's facets compare codes.
    // Stricter than the create path on purpose. This one is a person picking from a list, so a code
    // outside it is a mistake worth reporting; a language a provider stated is data we already have
    // and narrowing that would drop a filter that used to work.
    const normalized = language === null ? null : toRequestLanguage(language);
    if (language !== null && (normalized === null || !REQUEST_LANGUAGE_CODES.includes(normalized))) {
      throw new BadRequestException(`"${language}" is not a language releases can be matched against`);
    }

    return this.changeAsk(request, user, 'language', normalized);
  }

  /** The reader an audiobook request asks for, changed after it was made. Null accepts any recording. */
  async setNarrator(id: number, narrator: string | null, user: RequestUser): Promise<BookRequestItem> {
    const request = await this.requireEditableAsk(id, user, 'narrator');
    if (request.mediaKind !== 'audiobook') throw new BadRequestException('Only an audiobook request can ask for a narrator');
    return this.changeAsk(request, user, 'narrator', toRequestNarrator(narrator));
  }

  private async requireEditableAsk(id: number, user: RequestUser, field: EditableAsk): Promise<BookRequestRow> {
    const joined = await this.repo.findById(id);
    if (!joined) throw new NotFoundException('Book request not found');

    if (!this.canDrive(joined.request, user)) throw new ForbiddenException('You cannot change this book request');
    if (joined.request.status === 'available') throw new BadRequestException(filedAskMessage(field));
    return joined.request;
  }

  private async changeAsk(request: BookRequestRow, user: RequestUser, field: EditableAsk, value: string | null): Promise<BookRequestItem> {
    const updated = await this.repo.updateIf(request.id, ASK_EDITABLE_STATUSES, { [field]: value });
    if (!updated) throw await this.staleTransition(request.id, () => filedAskMessage(field));

    this.logger.log(
      `[book_request.set_${field}] [end] requestId=${request.id} userId=${user.id} from="${sanitizeLogValue(request[field] ?? 'any')}" to="${sanitizeLogValue(value ?? 'any')}" - request ${field} changed`,
    );

    this.gateway.emitChanged();
    return this.getOne(request.id, user);
  }

  /**
   * "Stop showing me this." Personal to the caller, so tidying your own list never takes a row off
   * the approver queue or off the other people who asked for the same book. Only a settled request
   * can be hidden; open work is cancelled, not swept under the rug.
   */
  async dismiss(id: number, user: RequestUser): Promise<BookRequestItem> {
    const joined = await this.requireVisible(id, user);
    if (!isSettledBookRequestStatus(joined.request.status as BookRequestStatus)) {
      throw new BadRequestException(`A request that is ${joined.request.status} is still being worked on; cancel it instead`);
    }

    if (!(await this.repo.dismissIf(id, user.id, SETTLED_BOOK_REQUEST_STATUSES))) {
      throw await this.staleTransition(id, (status) => `A request that is ${status} is still being worked on; cancel it instead`);
    }
    return this.getOne(id, user);
  }

  async restore(id: number, user: RequestUser): Promise<BookRequestItem> {
    await this.requireVisible(id, user);
    await this.repo.restore(id, user.id);
    return this.getOne(id, user);
  }

  /**
   * The escape hatch, for rows that are worth nothing to anybody: the audit trail of who asked and
   * who decided goes with them, which is why this is a moderator action and dismissal is what
   * everyone else gets.
   *
   * A settled request can still own client state, so the attempt is detached first: deleting the
   * row before that would leave a running transfer with nothing pointing at it. A finished torrent
   * is the exception. Without consent to delete its files it is left seeding, and the client, not
   * BookOrbit, owns it from then on. Direct-download staging is disposable.
   */
  async remove(id: number, user: RequestUser, deleteFiles = false): Promise<void> {
    const joined = await this.repo.findById(id);
    if (!joined) throw new NotFoundException('Book request not found');
    if (!this.canManageAll(user)) throw new ForbiddenException('You cannot delete book requests');
    if (!isSettledBookRequestStatus(joined.request.status as BookRequestStatus)) {
      throw new BadRequestException(`A request that is ${joined.request.status} is still being worked on; cancel it before deleting it`);
    }

    // Failed is the one settled status that can be grabbed again. Reserve it before touching the
    // client so a concurrent retry cannot start a healthy transfer that this deletion then stops.
    // The other settled statuses have no outgoing transition and need no temporary claim.
    const reservedFailed = joined.request.status === 'failed';
    if (reservedFailed && !(await this.repo.updateIf(id, ['failed'], { status: 'cancelled' }))) {
      throw await this.staleTransition(id, (status) => `A request that is ${status} is still being worked on; cancel it before deleting it`);
    }

    const outcome = await this.removal.removeLatestForRequest(id, deleteFiles, user.username);
    if (outcome.error) {
      if (reservedFailed) await this.repo.updateIf(id, ['cancelled'], { status: 'failed' });
      throw new BadRequestException(`Remove the download from its client first: ${outcome.error}`);
    }

    if (!(await this.repo.remove(id, SETTLED_BOOK_REQUEST_STATUSES))) {
      throw await this.staleTransition(id, (status) => `A request that is ${status} is still being worked on; cancel it before deleting it`);
    }

    this.logger.log(
      `[book_request.delete] [end] requestId=${id} userId=${user.id} status=${joined.request.status} downloadRemoved=${outcome.removed} title="${sanitizeLogValue(joined.request.title)}" - book request deleted`,
    );

    this.gateway.emitChanged();
  }

  async approve(id: number, dto: DecideBookRequestDto, user: RequestUser): Promise<BookRequestItem> {
    const joined = await this.repo.findById(id);
    if (!joined) throw new NotFoundException('Book request not found');
    const mediaKind = joined.request.mediaKind;
    // A request for a retired medium can still be rejected, cancelled or deleted, but approving it
    // would hand automation a search for something no source is configured to look for.
    if (!isBookRequestMediaKind(mediaKind)) throw new BadRequestException(RETIRED_MEDIUM_REFUSAL);
    if (joined.request.status !== 'pending') {
      throw actionRefusal('BOOK_REQUEST_NOT_PENDING', `Only a pending request can be approved; this one is ${joined.request.status}`, {
        action: 'approve',
        status: joined.request.status,
      });
    }

    // Clients can echo the saved destination. Only a change requires the approver's own access.
    let targetLibraryId = dto.targetLibraryId ?? joined.request.targetLibraryId;
    const rerouted = targetLibraryId !== joined.request.targetLibraryId;
    const changedFolder = dto.targetFolderId != null && dto.targetFolderId !== joined.request.targetFolderId;

    // A stored folder belongs to the saved library and cannot follow a reroute.
    let carriedFolderId = dto.targetFolderId ?? (rerouted ? null : joined.request.targetFolderId);
    const useInstanceDefault = targetLibraryId === null;
    if (targetLibraryId === null) {
      const fallback = await this.automationSettings.resolveDestinationFor(mediaKind);
      targetLibraryId = fallback.libraryId;
      carriedFolderId ??= fallback.folderId;
    }

    // Fulfilment has nowhere to file the book without one, and an approval that skips it only
    // fails much later, at the grab or after a whole download has already run.
    if (targetLibraryId === null) {
      throw actionRefusal('BOOK_REQUEST_DESTINATION_REQUIRED', 'Pick a destination library before approving this request');
    }

    if (rerouted || changedFolder) await this.libraryService.verifyAccess(user, targetLibraryId);
    if (!useInstanceDefault) carriedFolderId ??= await this.automationSettings.defaultFolderIn(mediaKind, targetLibraryId);
    const targetFolderId = await this.resolveDestinationFolder(carriedFolderId, targetLibraryId);

    // Nothing below this line happens unless the approval is the one that committed. Two
    // moderators deciding at once would otherwise both announce their decision and both hand the
    // request to automation, for a request only one of them actually changed.
    if (
      !(await this.repo.updateIf(id, PENDING_ONLY, {
        status: 'approved',
        decidedByUserId: user.id,
        decidedAt: new Date(),
        decisionNote: dto.decisionNote ?? null,
        targetLibraryId,
        targetFolderId,
      }))
    ) {
      throw await this.staleLifecycleTransition(id, 'approve');
    }

    this.gateway.emitChanged();

    await this.notifier.notifyInterested(id, NotificationType.BookRequestApproved, {
      title: 'Book request approved',
      message: `"${joined.request.title}" was approved`,
      actionUrl: '/requests',
      causedByUserId: user.id,
      meta: { requestId: id, bookTitle: joined.request.title },
    });

    this.automation.considerRequest(id);

    return this.getOne(id, user);
  }

  /**
   * Runs one per-request action across a selection, one at a time.
   *
   * Sequential rather than concurrent on purpose: an approval hands the request to automation, and
   * forty simultaneous searches against the same private tracker is what a rate limit looks like
   * from the other side. Nothing is rolled back on a failure either, because an approval that has
   * already reached automation cannot be taken back cleanly; the caller is told which ids fell out
   * instead.
   *
   * An action that takes the request off the caller's list has no item to report, so its `run`
   * resolves to null and the id lands in `removed`. Only those actions report `removed` at all; the
   * ones that existed before it keep the two-list answer released clients decode.
   */
  private async runBulk(
    event: string,
    ids: number[],
    user: RequestUser,
    fallbackReason: string,
    run: (id: number) => Promise<BookRequestItem | null>,
    options: { reportsRemoved?: boolean } = {},
  ): Promise<BookRequestBulkResult> {
    const startedAt = Date.now();
    this.logger.log(`[${event}] [start] userId=${user.id} count=${ids.length} - applying an action to a selection of book requests`);

    const updated: BookRequestItem[] = [];
    const removed: number[] = [];
    const failed: BookRequestBulkFailure[] = [];

    for (const id of ids) {
      const itemStartedAt = Date.now();
      try {
        const item = await run(id);
        if (item === null) removed.push(id);
        else updated.push(item);
      } catch (error) {
        // An HttpException is this service refusing on a rule it states, and the reason is the
        // sentence the operator reads. Anything else is a defect, and folding it into the same
        // generic per-item failure without a line here is what made one undiagnosable.
        if (!(error instanceof HttpException)) {
          this.logger.error(
            `[${event}] [fail] userId=${user.id} requestId=${id} durationMs=${Date.now() - itemStartedAt} errorClass=${error instanceof Error ? error.constructor.name : typeof error} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - a request in the selection failed unexpectedly`,
          );
        }
        const reason = error instanceof HttpException ? error.message : fallbackReason;
        const joined = await this.repo.findById(id);
        const response = error instanceof HttpException ? error.getResponse() : null;
        const body = typeof response === 'object' && response !== null ? (response as { errorCode?: unknown; errorMeta?: unknown }) : null;
        const errorCode =
          typeof body?.errorCode === 'string' &&
          ([...BOOK_REQUEST_ACTION_ERROR_CODES, ...BOOK_REQUEST_SUBMIT_ERROR_CODES] as readonly string[]).includes(body.errorCode)
            ? (body.errorCode as BookRequestActionErrorCode | BookRequestSubmitErrorCode)
            : null;
        const errorMeta = typeof body?.errorMeta === 'object' && body.errorMeta !== null ? (body.errorMeta as BookRequestFailureMeta) : null;
        failed.push({ id, title: joined?.request.title ?? String(id), reason, errorCode, errorMeta });
      }
    }

    this.logger.log(
      `[${event}] [end] userId=${user.id} updated=${updated.length} removed=${removed.length} failed=${failed.length} durationMs=${Date.now() - startedAt} - selection applied`,
    );

    return options.reportsRemoved ? { updated, failed, removed } : { updated, failed };
  }

  async approveMany(dto: BulkBookRequestsDto, user: RequestUser): Promise<BookRequestBulkResult> {
    return this.runBulk('book_request.approve_many', [...new Set(dto.ids)], user, 'Could not approve that request', (id) =>
      this.approve(id, {}, user),
    );
  }

  /**
   * Rejecting a selection, with one shared sentence. Unlike a reroute, a reason is exactly the
   * kind of thing that applies to the whole batch: "not available anywhere" is one answer to
   * forty requests, and making the approver type it forty times is why it went unwritten.
   */
  async rejectMany(dto: BulkRejectBookRequestsDto, user: RequestUser): Promise<BookRequestBulkResult> {
    return this.runBulk('book_request.reject_many', [...new Set(dto.ids)], user, 'Could not reject that request', (id) =>
      this.reject(id, { decisionNote: dto.decisionNote }, user),
    );
  }

  /** Hiding is personal, so this needs no moderator permission and touches nobody else's list. */
  async dismissMany(dto: BulkBookRequestsDto, user: RequestUser): Promise<BookRequestBulkResult> {
    return this.runBulk('book_request.dismiss_many', [...new Set(dto.ids)], user, 'Could not hide that request', (id) => this.dismiss(id, user));
  }

  /**
   * Cancelling a selection. Each request's files are deleted exactly when cancelling that one row
   * from the page would delete them: only where its client always removes the data with the
   * transfer, so the bulk action never deletes more than the single one would have.
   */
  async cancelMany(dto: BulkBookRequestsDto, user: RequestUser): Promise<BookRequestBulkResult> {
    const ids = [...new Set(dto.ids)];
    const deletesRemote = await this.remoteDeletingRequestIds(ids);
    return this.runBulk('book_request.cancel_many', ids, user, 'Could not cancel that request', (id) => this.cancel(id, user, deletesRemote.has(id)));
  }

  async restoreMany(dto: BulkBookRequestsDto, user: RequestUser): Promise<BookRequestBulkResult> {
    return this.runBulk('book_request.restore_many', [...new Set(dto.ids)], user, 'Could not restore that request', (id) => this.restore(id, user));
  }

  /** Leaving a selection of requests somebody else made. Each one leaves the caller's list. */
  async leaveMany(dto: BulkBookRequestsDto, user: RequestUser): Promise<BookRequestBulkResult> {
    return this.runBulk(
      'book_request.leave_many',
      [...new Set(dto.ids)],
      user,
      'Could not leave that request',
      async (id) => {
        await this.unsubscribe(id, user);
        return null;
      },
      { reportsRemoved: true },
    );
  }

  /** Deleting a selection, with the same file rule `cancelMany` applies. */
  async removeMany(dto: BulkBookRequestsDto, user: RequestUser): Promise<BookRequestBulkResult> {
    const ids = [...new Set(dto.ids)];
    const deletesRemote = await this.remoteDeletingRequestIds(ids);
    return this.runBulk(
      'book_request.delete_many',
      ids,
      user,
      'Could not delete that request',
      async (id) => {
        await this.remove(id, user, deletesRemote.has(id));
        return null;
      },
      { reportsRemoved: true },
    );
  }

  /**
   * The requests whose latest attempt sits with a client that always deletes the data along with
   * the transfer, read in one batch. The same test the request's own `download.alwaysDeletesRemote`
   * answers, which is what the page consults before a single cancel or delete.
   */
  private async remoteDeletingRequestIds(ids: number[]): Promise<Set<number>> {
    const latest = await this.downloads.findLatestForRequests(ids);
    return new Set([...latest].filter(([, download]) => downloadAlwaysDeletesRemote(download)).map(([id]) => id));
  }

  /**
   * A folder only means anything alongside its own library. Rerouting the library while leaving
   * a folder from the old one behind would carry the book back into that library at finalize
   * time, and both ids are individually valid so no constraint would catch it.
   */
  private async resolveDestinationFolder(folderId: number | null, libraryId: number | null): Promise<number | null> {
    if (folderId === null) return null;
    if (libraryId === null) throw submitRefusal('SUBMIT_FOLDER_NEEDS_LIBRARY', 'A destination folder needs a destination library');
    if (!(await this.repo.folderBelongsToLibrary(folderId, libraryId))) {
      throw submitRefusal('SUBMIT_FOLDER_NOT_IN_LIBRARY', 'That folder is not part of the destination library');
    }
    return folderId;
  }

  async reject(id: number, dto: DecideBookRequestDto, user: RequestUser): Promise<BookRequestItem> {
    const joined = await this.repo.findById(id);
    if (!joined) throw new NotFoundException('Book request not found');
    if (joined.request.status !== 'pending') {
      throw actionRefusal('BOOK_REQUEST_NOT_PENDING', `Only a pending request can be rejected; this one is ${joined.request.status}`, {
        action: 'reject',
        status: joined.request.status,
      });
    }

    if (
      !(await this.repo.updateIf(id, PENDING_ONLY, {
        status: 'rejected',
        decidedByUserId: user.id,
        decidedAt: new Date(),
        decisionNote: dto.decisionNote ?? null,
      }))
    ) {
      throw await this.staleLifecycleTransition(id, 'reject');
    }

    this.gateway.emitChanged();

    await this.notifier.notifyInterested(id, NotificationType.BookRequestRejected, {
      title: 'Book request rejected',
      message: dto.decisionNote?.trim() ? `"${joined.request.title}": ${dto.decisionNote.trim()}` : `"${joined.request.title}" was rejected`,
      actionUrl: `/requests/${id}?tab=mine`,
      causedByUserId: user.id,
      meta: { requestId: id, bookTitle: joined.request.title, note: dto.decisionNote?.trim() || null },
    });

    return this.getOne(id, user);
  }

  /**
   * Phase 1 fulfilment: the approver went and got the book themselves and is closing the loop.
   * Later phases drive the same transition from the download pipeline.
   */
  async markFulfilled(id: number, dto: FulfillBookRequestDto, user: RequestUser): Promise<BookRequestItem> {
    const joined = await this.repo.findById(id);
    if (!joined) throw new NotFoundException('Book request not found');
    if (joined.request.status === 'available') throw new BadRequestException('This request is already fulfilled');
    if (!isFulfillableBookRequestStatus(joined.request.status as BookRequestStatus)) {
      throw new BadRequestException(`A ${joined.request.status} request cannot be fulfilled`);
    }
    if (dto.matchedBookId == null && dto.bookDockFileId == null) {
      throw new BadRequestException('Provide either a book or a Library Dock file to close the request');
    }

    // Scoped to what this actor can reach, not merely to what exists. `ManageBookRequests` says
    // they may close a request; it says nothing about which libraries they can read or whose dock
    // items are theirs, and an unscoped id here files a permanent reference to a resource they
    // could never have opened.
    if (dto.matchedBookId != null && !(await this.repo.bookExists(dto.matchedBookId, await this.reachableLibraryIds(user)))) {
      throw new BadRequestException('That book no longer exists');
    }
    if (dto.bookDockFileId != null && !(await this.repo.bookDockFileExists(dto.bookDockFileId, this.dockUploaderScope(user)))) {
      throw new BadRequestException('That Library Dock file no longer exists');
    }

    // Before the transition, like cancel and delete: the person has the book already, so a transfer
    // still running is work nothing will ever use. A finished torrent is a seed, not unused work,
    // and the removal leaves it in the client. Detaching after the row settled would leave
    // a window where the poll loop still owns an attempt against a filed request; leaving it out
    // altogether, as this used to, left a mid-download torrent running in the client with nothing
    // in BookOrbit pointing at it. Best-effort, so a client that is down cannot block the filing.
    const outcome = await this.removal.removeLatestForRequest(id, false, user.username);

    if (
      !(await this.repo.updateIf(id, FULFILLABLE_BOOK_REQUEST_STATUSES, {
        status: 'available',
        matchedBookId: dto.matchedBookId ?? null,
        bookDockFileId: dto.bookDockFileId ?? null,
        decisionNote: dto.note ?? joined.request.decisionNote,
        decidedByUserId: user.id,
        decidedAt: new Date(),
        statusReason: outcome.error ? `Fulfilled by hand, but the active download could not be stopped: ${outcome.error}` : null,
      }))
    ) {
      throw await this.staleTransition(id, (status) =>
        status === 'available' ? 'This request is already fulfilled' : `A ${status} request cannot be fulfilled`,
      );
    }

    // After the transition, not before: an attempt still running belongs to a request that is now
    // filed, and one left in flight is one the poll loop would go on reporting progress for and
    // would eventually import a second copy of the book from. `removeLatestForRequest` above only
    // settles the newest attempt, so this is what catches an older one still in flight.
    let abandoned: number;
    try {
      abandoned = await this.downloads.failInFlightForRequest(id, `Fulfilled by hand by ${user.username}`);
    } finally {
      this.gateway.emitChanged();
    }

    this.logger.log(
      `[book_request.fulfill] [end] requestId=${id} userId=${user.id} bookId=${dto.matchedBookId ?? 'none'} dockFileId=${dto.bookDockFileId ?? 'none'} downloadRemoved=${outcome.removed} abandonedAttempts=${abandoned} - book request fulfilled`,
    );

    await this.notifier.notifyBookAvailable(id, dto.matchedBookId ?? null, {
      title: 'Your requested book is available',
      message: `"${joined.request.title}" is ready`,
      meta: { requestId: id, bookId: dto.matchedBookId ?? null, bookTitle: joined.request.title },
    });
    // Closing one half of a pair by hand still tells the other half where it belongs.
    if (dto.matchedBookId != null && (await this.companions.handOn(joined.request, dto.matchedBookId))) this.gateway.emitChanged();

    return this.getOne(id, user);
  }

  async checkAvailability(queries: BookRequestAvailabilityQuery[], user: RequestUser): Promise<BookRequestAvailability[]> {
    const libraryIds = await this.libraryScope.visibleIdsOrAll(user);
    return this.dedupe.checkAvailability(queries, user.id, libraryIds);
  }

  getSummary(user: RequestUser): Promise<BookRequestSummary> {
    return this.summaryCache.get('book-request-summary', principalCacheKey(user, `${user.id}:${this.gateway.changeVersion}`), () =>
      this.loadSummary(user),
    );
  }

  private async loadSummary(user: RequestUser): Promise<BookRequestSummary> {
    const canManage = this.canManageAll(user);
    const [pending, active, mine, mineTotal, allTotal] = await Promise.all([
      canManage ? this.repo.countByStatuses(['pending']) : Promise.resolve(0),
      canManage ? this.repo.countByStatuses(OPEN_STATUSES) : Promise.resolve(0),
      this.repo.countForUser(user.id, OPEN_STATUSES),
      this.repo.countForUser(user.id, [], true),
      canManage ? this.repo.countByStatuses([], user.id) : Promise.resolve(0),
    ]);
    return { pending, active, mine, mineTotal, allTotal };
  }

  private async toItems(rows: BookRequestJoinedRow[], viewer: RequestUser, dismissedFor = viewer.id): Promise<BookRequestItem[]> {
    const ids = rows.map((r) => r.request.id);
    const [subscribers, downloads, dismissed, visibleIds] = await Promise.all([
      this.repo.findSubscribers(ids),
      this.downloads.findLatestForRequests(ids),
      this.repo.findDismissedRequestIds(dismissedFor, ids),
      rows.some((row) => row.targetLibraryName != null) ? this.reachableLibraryIds(viewer) : [],
    ]);
    const visible = visibleIds === null ? null : new Set(visibleIds);
    return rows.map((row) =>
      mapBookRequestRow(
        row,
        subscribers.get(row.request.id) ?? [],
        downloads.get(row.request.id) ?? null,
        dismissed.has(row.request.id),
        visible === null || (row.request.targetLibraryId !== null && visible.has(row.request.targetLibraryId)),
      ),
    );
  }

  /**
   * A page of the list, with each pair's folded-away half attached to the half that leads it. The
   * companions are read in one batch for the page, never one at a time.
   */
  private async toListItems(rows: BookRequestListRow[], viewer: RequestUser, groupPairs: boolean): Promise<BookRequestItem[]> {
    if (!groupPairs) return this.toItems(rows, viewer);

    const companionIds = rows.map((row) => row.visibleCompanionId).filter((id): id is number => id !== null);
    const companions = companionIds.length ? await this.repo.findByIds(companionIds) : [];
    const items = await this.toItems([...rows, ...companions], viewer);
    const byId = new Map(items.slice(rows.length).map((item) => [item.id, item]));
    return items.slice(0, rows.length).map((item, index) => {
      const companionId = rows[index]!.visibleCompanionId;
      return { ...item, companion: companionId === null ? null : (byId.get(companionId) ?? null) };
    });
  }

  private async toItem(row: BookRequestJoinedRow, viewer: RequestUser, dismissedFor = viewer.id): Promise<BookRequestItem> {
    const [item] = await this.toItems([row], viewer, dismissedFor);
    return item;
  }
}
