import {
  BadRequestException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { access } from 'fs/promises';
import { basename } from 'path';
import {
  canonicalizeBookRequestIsbn,
  DEFAULT_BOOK_REQUEST_AUTOMATION_SETTINGS,
  isBookRequestMediaKind,
  NotificationType,
  UNSETTLED_BOOK_REQUEST_DOWNLOAD_STATUSES,
} from '@bookorbit/types';
import type {
  BookDockMetadata,
  BookRequestStatus,
  BookRequestReview,
  BookRequestReviewEdition,
  BookRequestReviewFile,
  BookRequestVerificationReason,
  BookRequestVerificationRow,
  BookRequestVerificationVerdict,
  RequestDestination,
} from '@bookorbit/types';

import { normalizeMetadataIsbn } from '../../../common/text-match/isbn-normalize';
import {
  inferSeriesPositionFromTitle,
  parseSeriesPosition,
  sameSeriesName,
  type SeriesPositionRange,
} from '../../../common/text-match/series-position-match';
import { mainTitlePart, symmetricTitleSimilarity } from '../../../common/text-match/title-match';
import type { RequestUser } from '../../../common/types/request-user';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { parsePublishedYear } from '../../../common/utils/published-date.utils';
import type { BookDockFileRow, BookRequestDownloadRow, BookRequestRow } from '../../../db/schema';
import { BookDockEventsService, BOOK_DOCK_FILE_INGESTED, type BookDockOwnedFileExitReport } from '../../book-dock/book-dock-events.service';
import { BookDockFinalizeService } from '../../book-dock/book-dock-finalize.service';
import { BookDockRepository } from '../../book-dock/book-dock.repository';
import { BookDockService } from '../../book-dock/book-dock.service';
import { LibraryService } from '../../library/library.service';
import { UploadValidatorService } from '../../upload/upload-validator.service';
import { BookRequestGateway } from '../book-request.gateway';
import { BookRequestNotifier, requestLink } from '../book-request-notifier.service';
import { BookRequestRepository } from '../book-request.repository';
import { BookRequestDownloadRepository } from './book-request-download.repository';
import { RequestAutomationSettingsService } from './request-automation-settings.service';
import { RequestCompanionService } from './request-companion.service';
import { RequestFulfillmentService } from './request-fulfillment.service';

/**
 * Below this, the imported file is held in the dock for a human to look at rather than filed.
 * Deliberately forgiving: subtitles, series suffixes and translated editions all cost points, and
 * the cost of a false hold is one click while the cost of a false pass is a wrong book in a
 * library.
 *
 * The operator can move it, because the right number depends on an instance's own trackers and
 * metadata providers and cannot be guessed from here. This is the value they start from.
 */
const DEFAULT_VERIFICATION_THRESHOLD = DEFAULT_BOOK_REQUEST_AUTOMATION_SETTINGS.verificationThreshold;

/** Prose for the stored reason and the notification. The drawer reads `heldOnRequest` instead. */
const HELD_ON_REQUEST_REASON = 'the release was sent to be reviewed before it is filed';

/** Stored on the request and the attempt, whether the discard came from the request or the Book Dock. */
const HELD_IMPORT_DISCARDED_REASON = 'The imported file was discarded during review';

const TITLE_WEIGHT = 0.7;
const AUTHOR_WEIGHT = 0.3;

/**
 * How many years older than the requested edition an ebook has to say it is, while stating a
 * different ISBN, before it is held as another edition. Providers and publishers disagree by a year
 * or two about when one printing came out, which is not worth sending anyone to look at.
 */
const EDITION_YEAR_GAP = 3;

/**
 * The two statuses a finished import may be filed from: the automatic path arrives at `importing`,
 * and an approver force-filing a held one arrives at `needs_review`. Anything else has been settled
 * by a person, and their decision outranks a score that finished after they made it.
 */
const FILEABLE_FROM: readonly BookRequestStatus[] = ['importing', 'needs_review'];

export interface VerificationOutcome {
  score: number;
  passed: boolean;
  /** Prose, for the stored failure reason and the logs. The client localizes from `code` instead. */
  reason: string;
  code: BookRequestVerificationReason;
  rows: BookRequestVerificationRow[];
}

/**
 * Scores the imported file against the **request snapshot**, which is not what
 * `book_dock_files.confidence` measures.
 *
 * `computeConfidence(embedded, fetched)` compares the file's own metadata against what the
 * providers returned for it: internal consistency. Request Dune, receive Dune Messiah, and both
 * sides agree on Dune Messiah for a confidence of 95. That score is structurally incapable of
 * catching a wrong-book grab, which is the one failure this step exists for.
 */
@Injectable()
export class RequestVerificationService implements OnModuleInit {
  private readonly logger = new Logger(RequestVerificationService.name);
  /** The tail of each pair's filing turns, so the two halves never file at the same time. */
  private readonly pairFilings = new Map<number, Promise<void>>();

  constructor(
    private readonly events: BookDockEventsService,
    private readonly dockRepo: BookDockRepository,
    private readonly dock: BookDockService,
    private readonly finalizeService: BookDockFinalizeService,
    private readonly downloads: BookRequestDownloadRepository,
    private readonly requests: BookRequestRepository,
    private readonly fulfillment: RequestFulfillmentService,
    private readonly notifier: BookRequestNotifier,
    private readonly gateway: BookRequestGateway,
    private readonly settings: RequestAutomationSettingsService,
    private readonly companions: RequestCompanionService,
    private readonly libraryService: LibraryService,
    private readonly validator: UploadValidatorService,
  ) {}

  onModuleInit(): void {
    this.events.on(BOOK_DOCK_FILE_INGESTED, (fileId: number) => {
      void this.handleIngested(fileId).catch((err: unknown) => {
        const message = sanitizeLogValue(err instanceof Error ? err.message : String(err));
        this.logger.error(`[book_request.verify] [fail] dockFileId=${fileId} error="${message}" - verification handler failed`);
      });
    });
    this.events.onOwnedFileExit((fileIds) => this.watchHeldFiles(fileIds));
  }

  private async handleIngested(fileId: number): Promise<void> {
    // Every dock ingest fires this. Rows nobody requested are not ours and ride the generic path.
    const download = await this.downloads.findByBookDockFileId(fileId);
    if (!download || download.status !== 'importing') return;

    const joined = await this.requests.findById(download.requestId);
    if (!joined) {
      await this.fulfillment.failDownload(download, 'The request this download belongs to no longer exists');
      return;
    }

    const row = await this.dockRepo.findById(fileId);
    if (!row) {
      await this.fulfillment.failDownload(download, 'The Library Dock entry for this download disappeared');
      return;
    }

    const { verificationEnabled, verificationThreshold } = await this.settings.get();
    // Off means the operator has chosen to trust the grab: the import goes straight into the
    // target library without waiting on a score, and nothing is held for a human to look at
    // unless the person who sent the release asked to look at it.
    if (!verificationEnabled) {
      if (download.holdForReview) {
        await this.holdOnRequest(download, joined.request, fileId);
        return;
      }
      this.logger.log(
        `[book_request.verify] [end] requestId=${joined.request.id} dockFileId=${fileId} enabled=false - verification is off, filing the import as grabbed`,
      );
      await this.finalize(download, joined.request, row);
      return;
    }

    const outcome = verifyAgainstRequest(joined.request, row.fetchedMetadata, row.embeddedMetadata, verificationThreshold, unitTitleFallback(row));
    this.logger.log(
      `[book_request.verify] [end] requestId=${joined.request.id} dockFileId=${fileId} score=${outcome.score} passed=${outcome.passed} - ${outcome.reason}`,
    );

    if (!outcome.passed) {
      await this.holdForReview(download, joined.request, outcome);
      return;
    }
    // After the score rather than instead of it: a release that also failed verification is held
    // for that reason, which says more than "you asked".
    if (download.holdForReview) {
      await this.holdOnRequest(download, joined.request, fileId);
      return;
    }

    await this.finalize(download, joined.request, row);
  }

  /** The sender's own request to look first outranks a passing score and verification being off. */
  private async holdOnRequest(download: BookRequestDownloadRow, request: BookRequestRow, fileId: number): Promise<void> {
    this.logger.log(
      `[book_request.verify] [end] requestId=${request.id} dockFileId=${fileId} holdForReview=true - held for the review the sender asked for`,
    );
    await this.fulfillment.holdForReview(download, request, HELD_ON_REQUEST_REASON, { notice: { reviewCode: 'held_on_request' } });
  }

  private async finalize(download: BookRequestDownloadRow, request: BookRequestRow, file: BookDockFileRow): Promise<void> {
    const filed = await this.fileIntoLibrary(download, request, file);
    if (!filed.ok) {
      const extra = filed.code ? { notice: { reviewCode: filed.code } } : {};
      await this.fulfillment.holdForReview(download, request, filed.reason, extra);
    }
  }

  /**
   * The filing step with no opinion on what a failure means. The automatic path turns a failure
   * into another hold; an approver who force-filed one wants the message thrown back at them
   * instead, and neither should have to reimplement the half that works.
   */
  private async fileIntoLibrary(
    download: BookRequestDownloadRow,
    request: BookRequestRow,
    file: BookDockFileRow,
  ): Promise<{ ok: true; bookId: number | null } | { ok: false; reason: string; code?: 'no_destination_folder' }> {
    // The two halves of a pair can finish within moments of each other. Filed side by side, each
    // would find the other not yet landed and both would become books of their own; one after the
    // other, the second finds the first's book and joins it.
    return this.serializeByPair(request, async () => {
      // Read again inside the turn: the half that filed first may have just pointed this one at its book.
      const current = (await this.requests.findById(request.id))?.request ?? request;
      return this.fileIntoLibraryNow(download, current, file);
    });
  }

  private async fileIntoLibraryNow(
    download: BookRequestDownloadRow,
    request: BookRequestRow,
    file: BookDockFileRow,
  ): Promise<{ ok: true; bookId: number | null } | { ok: false; reason: string; code?: 'no_destination_folder' }> {
    const join = await this.companions.resolveJoin(request, file.fileName);
    const fallback = join ? null : await this.resolvePinnedFormatFallback(request, file.fileName);
    const libraryId = join?.libraryId ?? fallback?.libraryId ?? request.targetLibraryId;

    // A request with no folder still has a library; take the instance default's folder when that is
    // this library, and its first folder otherwise, rather than falling through to the Book Dock's
    // global default, which is usually unset and never the point here.
    const folderId = join?.folderId ?? fallback?.folderId ?? request.targetFolderId ?? (await this.resolveFolder(libraryId, request.mediaKind));
    if (folderId === null) return { ok: false, reason: 'the destination library has no folder to file the book into', code: 'no_destination_folder' };

    const result = await this.finalizeService.finalizeManagedFile(file.id, {
      libraryId: libraryId ?? undefined,
      folderId,
      ...(join ? { joinBook: join.joinBook } : {}),
    });
    if (!result.success) return { ok: false, reason: result.message ?? 'the Library Dock could not file this book' };
    if (join) {
      this.logger.log(
        `[book_request.join_book] [end] requestId=${request.id} bookId=${join.joinBook.bookId} landedBookId=${result.bookId ?? 'none'} - filed as another format of an existing book`,
      );
    }

    // Conditional, like every other write in the pipeline. Scoring an import and handing it to the
    // Book Dock takes long enough for somebody to cancel the request underneath it, and an
    // unconditional `available` here would undo their decision and tell the requester their book
    // had arrived. The file is already placed by this point, which is why the refusal is logged
    // rather than swallowed: the library has a book the request no longer claims.
    const filed = await this.requests.updateIf(request.id, FILEABLE_FROM, {
      status: 'available',
      matchedBookId: result.bookId ?? null,
      bookDockFileId: null,
      statusReason: null,
      ...(fallback && { targetBookId: null, targetLibraryId: fallback.libraryId, targetFolderId: fallback.folderId }),
    });
    if (!filed) {
      // The bytes did become a book, so the attempt is settled either way rather than left for the
      // resume sweep to offer up again every fifteen seconds.
      await this.downloads.updateIf(download.id, UNSETTLED_BOOK_REQUEST_DOWNLOAD_STATUSES, { status: 'imported', importedAt: new Date() });
      this.logger.warn(
        `[book_request.verify] [fail] requestId=${request.id} downloadId=${download.id} dockFileId=${file.id} bookId=${result.bookId ?? 'none'} - the request was settled while this import was being filed, so the book was filed but the request was left alone`,
      );
      this.gateway.emitChanged();
      return { ok: false, reason: 'the request was settled while this import was being filed' };
    }

    if (!(await this.downloads.updateIf(download.id, UNSETTLED_BOOK_REQUEST_DOWNLOAD_STATUSES, { status: 'imported', importedAt: new Date() }))) {
      this.logger.warn(
        `[book_request.verify] [fail] requestId=${request.id} downloadId=${download.id} - the attempt was settled while its import was being filed, so it keeps the outcome it reached`,
      );
    }

    await this.notifier.notifyBookAvailable(request.id, result.bookId ?? null, {
      title: 'Your requested book is available',
      message: `"${request.title}" is ready`,
      meta: { requestId: request.id, bookId: result.bookId ?? null, bookTitle: request.title },
    });
    if (result.bookId != null) await this.companions.handOn(request, result.bookId);
    this.gateway.emitChanged();

    return { ok: true, bookId: result.bookId ?? null };
  }

  private async resolvePinnedFormatFallback(request: BookRequestRow, fileName: string): Promise<RequestDestination | null> {
    const { targetBookId, companionRequestId, targetLibraryId, mediaKind } = request;
    if (targetBookId === null || companionRequestId !== null || targetLibraryId === null || !isBookRequestMediaKind(mediaKind)) return null;

    // A book-page request stores the source library as its destination before the file is known.
    // Dropping the join alone would still file there. An approved destination that accepts the file stays in effect.
    const target = await this.dockRepo.findLibraryFormats(targetLibraryId);
    if (!target || this.validator.isAllowedByLibrary(fileName, target.allowedFormats)) return null;

    const fallback = await this.settings.resolveDestinationFor(mediaKind);
    if (fallback.libraryId === null || fallback.folderId === null || fallback.libraryId === targetLibraryId) return null;
    const library = await this.dockRepo.findLibraryFormats(fallback.libraryId);
    if (!library || !this.validator.isAllowedByLibrary(fileName, library.allowedFormats)) return null;

    if (request.selfServe) {
      const fulfiller = request.fulfillerUserId ?? request.userId;
      const reachable = await this.libraryService.findUserIdsWithAccess(fallback.libraryId, [fulfiller]);
      if (!reachable.has(fulfiller)) return null;
    }
    return fallback;
  }

  /**
   * Runs one filing at a time per pair, keyed on the pair rather than on either request so both
   * halves queue behind the same turn. A request made on its own is never held up by anything.
   */
  private async serializeByPair<T>(request: BookRequestRow, run: () => Promise<T>): Promise<T> {
    if (request.companionRequestId === null) return run();
    const key = Math.min(request.id, request.companionRequestId);

    const previous = this.pairFilings.get(key) ?? Promise.resolve();
    const turn = previous.then(run, run);
    const settled = turn.then(
      () => undefined,
      () => undefined,
    );
    this.pairFilings.set(key, settled);
    try {
      return await turn;
    } finally {
      if (this.pairFilings.get(key) === settled) this.pairFilings.delete(key);
    }
  }

  /**
   * What the drawer shows an approver about a held import: the files that actually landed, and
   * the field-by-field comparison behind the score.
   *
   * The score is recomputed rather than replayed from the hold, so an approver who corrects the
   * metadata in the Book Dock and comes back sees the corrected number instead of the stale one
   * that sent them there.
   */
  async getReview(requestId: number): Promise<BookRequestReview> {
    const { request, download, fileId } = await this.loadHeld(requestId);

    const row = fileId === null ? undefined : await this.dockRepo.findById(fileId);
    const canFile = (request.targetFolderId ?? (await this.resolveFolder(request.targetLibraryId, request.mediaKind))) !== null;

    const heldOnRequest = download?.holdForReview ?? false;
    const releaseInfoUrl = download?.releaseInfoUrl ?? null;

    // A dock file deleted from disk empties both pointers to it, which leaves the request held over
    // a file that is not there any more. Saying so is the only useful thing left.
    if (!row) {
      return {
        requestId,
        bookDockFileId: null,
        verification: null,
        files: [],
        totalSizeBytes: null,
        canFile: false,
        heldOnRequest,
        releaseInfoUrl,
        edition: null,
        hasCover: false,
      };
    }

    const [unitFiles, settings] = await Promise.all([
      row.unitDirectory ? this.dockRepo.findUnitFiles(row.id) : Promise.resolve([]),
      this.settings.get(),
    ]);

    // A loose single file has no unit rows, and the anchor already describes it completely.
    const files: BookRequestReviewFile[] = unitFiles.length
      ? unitFiles.map((file) => ({
          fileName: file.fileName,
          fileSize: file.fileSize === null ? null : Number(file.fileSize),
          format: file.format,
          role: file.role as BookRequestReviewFile['role'],
        }))
      : [{ fileName: row.fileName, fileSize: row.fileSize === null ? null : Number(row.fileSize), format: row.format, role: 'content' }];

    const sized = files.filter((file) => file.fileSize !== null);
    const outcome = settings.verificationEnabled
      ? verifyAgainstRequest(request, row.fetchedMetadata, row.embeddedMetadata, settings.verificationThreshold, unitTitleFallback(row))
      : null;

    return {
      requestId,
      bookDockFileId: row.id,
      verification: outcome
        ? {
            score: outcome.score,
            threshold: settings.verificationThreshold,
            passed: outcome.passed,
            reason: outcome.code,
            rows: outcome.rows,
          }
        : null,
      files,
      totalSizeBytes: sized.length ? sized.reduce((total, file) => total + (file.fileSize ?? 0), 0) : null,
      canFile,
      heldOnRequest,
      releaseInfoUrl,
      edition: editionFacts(row.embeddedMetadata),
      hasCover: Boolean(row.coverPath),
    };
  }

  /**
   * Where the cover found in a held import is on disk. Read through the request rather than the
   * Book Dock's own route, because the person reviewing an import need not hold Book Dock
   * permissions; the request route has already decided they may look at this one.
   */
  async getReviewCoverPath(requestId: number): Promise<string> {
    const { fileId } = await this.loadHeld(requestId);
    const row = fileId === null ? undefined : await this.dockRepo.findById(fileId);
    if (!row?.coverPath) throw new NotFoundException('This import has no cover');
    try {
      await access(row.coverPath);
    } catch {
      throw new NotFoundException('This import has no cover');
    }
    return row.coverPath;
  }

  /**
   * An approver has looked at a held import and decided it is the right book anyway. Runs exactly
   * the filing a passing score would have run. The score is not rewritten on the way through: it
   * was right about what it measured, and this is a human overruling it rather than correcting it.
   */
  async fileHeldImport(requestId: number, user: RequestUser): Promise<void> {
    const { request, download, fileId } = await this.loadHeld(requestId);
    const file = fileId === null ? undefined : await this.dockRepo.findById(fileId);
    if (!file || download === null) {
      throw new BadRequestException('The Library Dock entry this request was held over is gone, so there is nothing left to file');
    }

    const filed = await this.fileIntoLibrary(download, request, file);
    if (!filed.ok) {
      this.logger.warn(
        `[book_request.force_file] [fail] requestId=${requestId} dockFileId=${fileId} userId=${user.id} error="${sanitizeLogValue(filed.reason)}" - approver could not file the held import`,
      );
      throw new BadRequestException(`This import could not be filed: ${filed.reason}`);
    }

    this.logger.log(
      `[book_request.force_file] [end] requestId=${requestId} dockFileId=${fileId} bookId=${filed.bookId ?? 'none'} userId=${user.id} - approver filed a held import`,
    );
  }

  /**
   * The other answer to a held import: this is the wrong book, so throw it away.
   *
   * Filing needs a destination and Book Dock permissions the fulfiller may not hold, and until now
   * the only alternative was cancelling the request, which left the dock entry behind as an orphan
   * nobody would ever connect back to a request. Discarding removes the entry through the dock's
   * own primitive, so the staged files are cleaned up exactly as a hand discard cleans them up,
   * and fails the request so it stops claiming a person's attention.
   *
   * The torrent is deliberately untouched. Removing a seed is its own explicit action with its own
   * confirmation, and a discard is a statement about the import rather than about the transfer.
   */
  async discardHeldImport(requestId: number, user: RequestUser): Promise<void> {
    const { request, download, fileId } = await this.loadHeld(requestId);
    const reason = HELD_IMPORT_DISCARDED_REASON;
    const startedAt = Date.now();

    const claimed = await this.requests.updateIf(requestId, ['needs_review'], {
      status: 'failed',
      statusReason: reason,
      failureCode: null,
      failureMeta: null,
    });
    if (!claimed) {
      throw new BadRequestException('This request is no longer waiting for review');
    }

    const claimedDownload = download
      ? await this.downloads.updateIf(download.id, ['needs_review'], { status: 'failed', errorMessage: reason, failureCode: 'discarded' })
      : undefined;
    if (download && !claimedDownload) {
      await this.requests.updateIf(requestId, ['failed'], {
        status: 'needs_review',
        statusReason: request.statusReason,
        failureCode: request.failureCode,
        failureMeta: request.failureMeta,
      });
      throw new BadRequestException('This import is no longer waiting for review');
    }

    try {
      if (fileId !== null) {
        // The request route already authorized this destructive action. Passing the dock's
        // all-files scope is what lets a moderator or self-fulfiller clean up an import uploaded
        // by the pipeline even when they do not separately hold ManageBookDock.
        await this.dock.discardFile(fileId, user.id, true);
      }
    } catch (error) {
      if (error instanceof NotFoundException) {
        // A person may have discarded the dock row directly after this request was loaded. The
        // desired filesystem outcome already holds, and the foreign keys have cleared themselves.
      } else {
        await Promise.allSettled([
          this.requests.updateIf(requestId, ['failed'], {
            status: 'needs_review',
            statusReason: request.statusReason,
            failureCode: request.failureCode,
            failureMeta: request.failureMeta,
          }),
          download && claimedDownload
            ? this.downloads.updateIf(download.id, ['failed'], { status: 'needs_review', errorMessage: download.errorMessage })
            : Promise.resolve(),
        ]);
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(
          `[book_request.discard_import] [fail] requestId=${requestId} dockFileId=${fileId ?? 'none'} downloadId=${download?.id ?? 'none'} userId=${user.id} durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.constructor.name : typeof error} error="${sanitizeLogValue(message)}" - a held import could not be discarded`,
        );
        if (error instanceof HttpException) throw error;
        throw new InternalServerErrorException('The held import could not be discarded');
      }
    }

    this.logger.log(
      `[book_request.discard_import] [end] requestId=${requestId} dockFileId=${fileId ?? 'none'} downloadId=${download?.id ?? 'none'} userId=${user.id} durationMs=${Date.now() - startedAt} title="${sanitizeLogValue(request.title)}" - a held import was discarded`,
    );
    await this.notifyDiscarded(request, download?.id ?? null, fileId);
    this.gateway.emitChanged();
  }

  /**
   * A person can answer a hold from the Book Dock as well as from the request, by filing the held
   * file there or discarding it. The request waits on that file, so it settles the way the
   * request's own File or Discard would have; left alone it would sit in review over a file that
   * is gone.
   *
   * Read before the dock acts, because removing the dock row empties the columns that tie the hold
   * to it. The request's own File never reaches here, and its Discard settles the hold before it
   * touches the dock, so neither is settled twice.
   */
  private async watchHeldFiles(fileIds: number[]): Promise<BookDockOwnedFileExitReport> {
    const held = new Map((await this.downloads.findHeldOverDockFiles(fileIds)).map((row) => [row.fileId, row]));
    return async (fileId, exit) => {
      const row = held.get(fileId);
      if (!row) return;
      held.delete(fileId);
      if (exit.kind === 'filed') await this.settleFiledInDock(row.request, row.download, fileId, exit.bookId);
      else await this.settleDiscardedInDock(row.request, row.download, fileId);
    };
  }

  private async settleFiledInDock(request: BookRequestRow, download: BookRequestDownloadRow, fileId: number, bookId: number): Promise<void> {
    // Conditional, like every write in the pipeline: somebody may have answered the hold on the
    // request while the dock was filing, and that answer stands.
    const filed = await this.requests.updateIf(request.id, ['needs_review'], {
      status: 'available',
      matchedBookId: bookId,
      bookDockFileId: null,
      statusReason: null,
    });
    if (!filed) {
      this.logger.log(
        `[book_request.dock_filed] [end] requestId=${request.id} dockFileId=${fileId} bookId=${bookId} - the request left review before its held file was filed in the Library Dock, so it was left alone`,
      );
      return;
    }

    try {
      if (!(await this.downloads.updateIf(download.id, ['needs_review'], { status: 'imported', importedAt: new Date() }))) {
        this.logger.warn(
          `[book_request.dock_filed] [fail] requestId=${request.id} downloadId=${download.id} - the attempt left review while its file was filed in the Library Dock, so it keeps the outcome it reached`,
        );
      }
      this.logger.log(
        `[book_request.dock_filed] [end] requestId=${request.id} downloadId=${download.id} dockFileId=${fileId} bookId=${bookId} - a held import was filed from the Library Dock, so its request is available`,
      );
      await this.notifier.notifyBookAvailable(request.id, bookId, {
        title: 'Your requested book is available',
        message: `"${request.title}" is ready`,
        meta: { requestId: request.id, bookId, bookTitle: request.title },
      });
      await this.companions.handOn(request, bookId);
    } finally {
      this.gateway.emitChanged();
    }
  }

  private async settleDiscardedInDock(request: BookRequestRow, download: BookRequestDownloadRow, fileId: number): Promise<void> {
    const claimed = await this.requests.updateIf(request.id, ['needs_review'], {
      status: 'failed',
      statusReason: HELD_IMPORT_DISCARDED_REASON,
      failureCode: null,
      failureMeta: null,
    });
    if (!claimed) {
      this.logger.log(
        `[book_request.dock_discarded] [end] requestId=${request.id} dockFileId=${fileId} - the request left review before its held file was discarded in the Library Dock, so it was left alone`,
      );
      return;
    }

    try {
      // Unlike a discard from the request, nothing is put back when the attempt has moved on: the
      // file is already gone, and a request returned to review would be waiting on nothing.
      const claimedDownload = await this.downloads.updateIf(download.id, ['needs_review'], {
        status: 'failed',
        errorMessage: HELD_IMPORT_DISCARDED_REASON,
        failureCode: 'discarded',
      });
      if (!claimedDownload) {
        this.logger.warn(
          `[book_request.dock_discarded] [fail] requestId=${request.id} downloadId=${download.id} - the attempt left review while its file was discarded in the Library Dock, so it keeps the outcome it reached`,
        );
      }
      this.logger.log(
        `[book_request.dock_discarded] [end] requestId=${request.id} downloadId=${download.id} dockFileId=${fileId} - a held import was discarded from the Library Dock, so its request failed`,
      );
      await this.notifyDiscarded(request, download.id, fileId);
    } finally {
      this.gateway.emitChanged();
    }
  }

  private async notifyDiscarded(request: BookRequestRow, downloadId: number | null, fileId: number | null): Promise<void> {
    await this.notifier.notifyResponsible(request, NotificationType.BookRequestFailed, {
      title: 'Book request import discarded',
      message: `"${request.title}": ${HELD_IMPORT_DISCARDED_REASON}`,
      actionUrl: requestLink(request.id, request.selfServe),
      meta: { requestId: request.id, downloadId, dockFileId: fileId, bookTitle: request.title, discarded: true },
    });
  }

  /**
   * The one place that decides a request is genuinely sitting in the dock waiting on a person.
   *
   * The dock file is looked up through the request first and the attempt second, and may still
   * come back null: both columns reference `book_dock_files` with `on delete set null`. Filing or
   * discarding the entry in the dock settles the hold (`watchHeldFiles`), but a file deleted from
   * disk empties them together without saying how it went, and the hold outlives its file.
   */
  private async loadHeld(requestId: number): Promise<{ request: BookRequestRow; download: BookRequestDownloadRow | null; fileId: number | null }> {
    const joined = await this.requests.findById(requestId);
    if (!joined) throw new NotFoundException('Book request not found');
    if (joined.request.status !== 'needs_review') throw new BadRequestException('This request is not waiting for review');

    const latest = await this.downloads.findLatestForRequests([requestId]);
    const download = latest.get(requestId)?.download ?? null;

    return { request: joined.request, download, fileId: joined.request.bookDockFileId ?? download?.bookDockFileId ?? null };
  }

  /** The file stays in the dock, so an approver can look at it and file it by hand. */
  private async holdForReview(download: BookRequestDownloadRow, request: BookRequestRow, outcome: VerificationOutcome): Promise<void> {
    await this.fulfillment.holdForReview(download, request, outcome.reason, { notice: { reviewCode: outcome.code } });
  }

  private async resolveFolder(libraryId: number | null, mediaKind: string): Promise<number | null> {
    if (libraryId === null) return null;
    const preferred = isBookRequestMediaKind(mediaKind) ? await this.settings.defaultFolderIn(mediaKind, libraryId) : null;
    return preferred ?? (await this.requests.findFirstFolderId(libraryId));
  }
}

/**
 * ISBN13 agreement is decisive when both sides carry one. A mismatch alone is not, because an ISBN
 * names one format of one edition and a request's is often just the one a provider listed first, so
 * it falls through to the title and author comparison rather than failing outright. The exception
 * is a file that also says it is years older than the requested edition: see `findOlderEdition`.
 *
 * Every path returns the field-by-field comparison as well as the number, because a bare score is
 * unactionable: an approver deciding whether to file this anyway needs to see that the title
 * gained a "Book 1 (Unabridged)" suffix, not that something somewhere came to 65.
 */
export function verifyAgainstRequest(
  request: Pick<
    BookRequestRow,
    'title' | 'subtitle' | 'authors' | 'seriesName' | 'seriesIndex' | 'isbn10' | 'isbn13' | 'publishedYear' | 'mediaKind'
  >,
  fetched: BookDockMetadata | null,
  embedded: BookDockMetadata | null,
  threshold: number = DEFAULT_VERIFICATION_THRESHOLD,
  titleFallback: string | null = null,
): VerificationOutcome {
  const extractedTitle = fetched?.title?.trim() || embedded?.title?.trim() || '';
  // A track title is not a book title. The audio extractor already prefers the `album` tag, so
  // this catches only the release that carries no album at all, where `title` is "Chapter 3" and
  // would score near zero against the request no matter how right the book is.
  const importedTitle = titleFallback !== null && (!extractedTitle || isChapterLikeTitle(extractedTitle)) ? titleFallback : extractedTitle;
  const importedAuthors = (fetched?.authors?.length ? fetched.authors : (embedded?.authors ?? [])).filter(Boolean);
  const importedIsbn = normalizeMetadataIsbn(fetched?.isbn13 ?? embedded?.isbn13 ?? null);
  const requestedIsbn = normalizeMetadataIsbn(request.isbn13);
  const requestedAuthors = (request.authors ?? []).filter(Boolean);

  const titleScore = importedTitle ? bestTitleSimilarity(request.title, request.subtitle, importedTitle) : 0;
  const authorScore = requestedAuthors.length && importedAuthors.length ? bestPairSimilarity(requestedAuthors, importedAuthors) : null;

  const rows = (isbnVerdict: BookRequestVerificationVerdict, olderEdition: OlderEdition | null = null): BookRequestVerificationRow[] => [
    {
      field: 'title',
      requested: joinTitle(request.title, request.subtitle),
      imported: importedTitle || null,
      verdict: importedTitle ? verdictFor(titleScore) : 'unknown',
    },
    {
      field: 'authors',
      requested: requestedAuthors.length ? requestedAuthors.join(', ') : null,
      imported: importedAuthors.length ? importedAuthors.join(', ') : null,
      verdict: authorScore === null ? 'unknown' : verdictFor(authorScore),
    },
    // The normalizer answers '' rather than null for a missing ISBN, and an empty row would
    // read as a blank value rather than as a field neither side filled in.
    { field: 'isbn13', requested: requestedIsbn || null, imported: importedIsbn || null, verdict: isbnVerdict },
    // Shown only when it is what held the import: elsewhere a year is not compared, and a row
    // that never affects the outcome would invite approvers to read it as if it did.
    ...(olderEdition
      ? [
          {
            field: 'year' as const,
            requested: String(olderEdition.requestedYear),
            imported: String(olderEdition.importedYear),
            verdict: 'mismatch' as const,
          },
        ]
      : []),
  ];

  if (requestedIsbn && importedIsbn && requestedIsbn === importedIsbn) {
    return { score: 100, passed: true, reason: 'ISBN13 matches the requested edition exactly', code: 'isbn_match', rows: rows('match') };
  }

  const isbnVerdict: BookRequestVerificationVerdict = requestedIsbn && importedIsbn ? 'mismatch' : 'unknown';

  const position = resolveImportedSeriesPosition(request.seriesName, importedTitle, fetched, embedded);
  // A release can contain the requested volume without identifying which book this file is.
  if (request.seriesIndex !== null && position && (position.from !== request.seriesIndex || position.to !== request.seriesIndex)) {
    return {
      score: 0,
      passed: false,
      reason:
        position.from === position.to
          ? `imported series position ${position.from} does not match requested position ${request.seriesIndex}`
          : `imported series range ${position.from}-${position.to} does not identify a single volume`,
      code: 'below_threshold',
      rows: rows(isbnVerdict),
    };
  }

  if (!importedTitle) {
    return { score: 0, passed: false, reason: 'the imported file has no readable title to compare', code: 'no_title', rows: rows(isbnVerdict) };
  }

  // Both sides named an author and they have nothing in common. A right-title wrong-author file
  // is the "three different books called It" case, and no title score should carry it through.
  if (authorScore === 0) {
    return {
      score: Math.round(titleScore * TITLE_WEIGHT * 100),
      passed: false,
      reason: `imported "${importedTitle}" is by ${importedAuthors.join(', ')}, not ${requestedAuthors.join(', ')}`,
      code: 'author_mismatch',
      rows: rows(isbnVerdict),
    };
  }

  const combined = authorScore === null ? titleScore : titleScore * TITLE_WEIGHT + authorScore * AUTHOR_WEIGHT;
  const score = Math.round(combined * 100);
  const passed = score >= threshold;

  // Looked for only once the file would otherwise be filed, so it can add a hold and never changes
  // why an import that already failed did.
  const olderEdition = passed ? findOlderEdition(request, fetched, embedded) : null;
  if (olderEdition) {
    return {
      score: 0,
      passed: false,
      reason: `the file is from ${olderEdition.importedYear}, ${olderEdition.requestedYear - olderEdition.importedYear} years before the ${olderEdition.requestedYear} edition that was requested, and carries a different ISBN`,
      code: 'edition_mismatch',
      rows: rows('mismatch', olderEdition),
    };
  }

  return {
    score,
    passed,
    reason: passed
      ? `imported "${importedTitle}" scored ${score} against the request`
      : `imported "${importedTitle}" scored ${score}, below the ${threshold} needed to file it automatically`,
    code: passed ? 'above_threshold' : 'below_threshold',
    rows: rows(isbnVerdict),
  };
}

interface OlderEdition {
  requestedYear: number;
  importedYear: number;
}

/**
 * The one case where a different ISBN counts against an import: an ebook whose own metadata names
 * an ISBN other than the requested one and a year at least `EDITION_YEAR_GAP` years before the
 * requested edition's. A request for a textbook's third edition that receives its first is the
 * case; both editions share a title and an author, so nothing else in the score can tell them apart.
 *
 * Neither signal is enough alone. An ISBN names one format of one edition, so an epub rarely
 * carries the print ISBN a request holds, and a year drifts with each provider's idea of "published".
 *
 * The limits are each there to keep a correct import from being held:
 * - The evidence is the file's own metadata. A provider's match is a guess at the edition, so it can
 *   only clear an import, never convict one. A file that states no ISBN or year, and a request that
 *   names no edition (no ISBN, or no year), keep being judged on title and author.
 * - Only a file older than the request. Providers often report a work's first publication year, so a
 *   newer file is the ordinary case rather than a different edition.
 * - Only ebooks. An audiobook's ISBN and date describe a recording, and its tags are rarely trustworthy.
 * - Only the request's own ISBN clears an import. The other ISBNs a request carries come from every
 *   edition its search results grouped together, so one of them proves nothing about this one.
 */
function findOlderEdition(
  request: Pick<BookRequestRow, 'isbn10' | 'isbn13' | 'publishedYear' | 'mediaKind'>,
  fetched: BookDockMetadata | null,
  embedded: BookDockMetadata | null,
): OlderEdition | null {
  if (request.mediaKind !== 'ebook') return null;

  const requestedIsbn = canonicalizeBookRequestIsbn(request.isbn10, request.isbn13);
  const requestedYear = parsePublishedYear(request.publishedYear);
  const embeddedIsbn = canonicalizeBookRequestIsbn(embedded?.isbn10, embedded?.isbn13);
  const embeddedYear = statedYear(embedded);
  if (requestedIsbn === null || requestedYear === undefined || embeddedIsbn === null || embeddedYear === null) return null;

  if (embeddedIsbn === requestedIsbn || canonicalizeBookRequestIsbn(fetched?.isbn10, fetched?.isbn13) === requestedIsbn) return null;

  // The newest year any source states, so a provider that places the file in the requested era
  // outweighs a file that says otherwise.
  const importedYear = Math.max(embeddedYear, statedYear(fetched) ?? embeddedYear);
  return requestedYear - importedYear >= EDITION_YEAR_GAP ? { requestedYear, importedYear } : null;
}

function statedYear(metadata: BookDockMetadata | null): number | null {
  return parsePublishedYear(metadata?.publishedYear) ?? parsePublishedYear(metadata?.publishedDate) ?? null;
}

function resolveImportedSeriesPosition(
  requestedSeriesName: string | null,
  importedTitle: string,
  fetched: BookDockMetadata | null,
  embedded: BookDockMetadata | null,
): SeriesPositionRange | null {
  for (const metadata of [fetched, embedded]) {
    if (!metadata) continue;

    if (requestedSeriesName) {
      const membership = metadata.seriesMemberships?.find((item) => sameSeriesName(item.seriesName, requestedSeriesName));
      const membershipIndex = parseSeriesPosition(membership?.seriesIndex);
      if (membershipIndex !== null) return { from: membershipIndex, to: membershipIndex };

      if (sameSeriesName(metadata.seriesName, requestedSeriesName)) {
        const primaryIndex = parseSeriesPosition(metadata.seriesIndex);
        if (primaryIndex !== null) return { from: primaryIndex, to: primaryIndex };
      }

      if (metadata.seriesName || metadata.seriesMemberships?.length) continue;
    }

    const unnamedIndex = parseSeriesPosition(metadata.seriesIndex);
    if (unnamedIndex !== null) return { from: unnamedIndex, to: unnamedIndex };
  }

  return inferSeriesPositionFromTitle(importedTitle, requestedSeriesName);
}

/**
 * The bar a single field has to clear to read as agreement. Deliberately looser than exact: a
 * subtitle the request omitted, or "Herbert, Frank" against "Frank Herbert", is the same book by
 * the same person and marking either one red would send approvers looking for a problem.
 */
const FIELD_MATCH_SIMILARITY = 0.9;

function verdictFor(similarity: number): BookRequestVerificationVerdict {
  return similarity >= FIELD_MATCH_SIMILARITY ? 'match' : 'mismatch';
}

function joinTitle(title: string, subtitle: string | null): string {
  return subtitle?.trim() ? `${title}: ${subtitle.trim()}` : title;
}

/**
 * The unit's own directory name, which is what a release names after the book. Only offered for a
 * multi-file unit: a loose single file has no directory that means anything.
 */
/** Null when the file states none of it, so the drawer draws no empty section. */
function editionFacts(metadata: BookDockMetadata | null): BookRequestReviewEdition | null {
  if (!metadata) return null;
  const facts: BookRequestReviewEdition = {
    publisher: nonEmpty(metadata.publisher),
    publishedDate: nonEmpty(metadata.publishedDate) ?? (isCount(metadata.publishedYear) ? String(metadata.publishedYear) : null),
    language: nonEmpty(metadata.language),
    pageCount: isCount(metadata.pageCount) ? metadata.pageCount : null,
    isbn10: nonEmpty(metadata.isbn10),
    narrators: Array.isArray(metadata.narrators) ? metadata.narrators.map((narrator) => nonEmpty(narrator)).filter((name) => name !== null) : [],
    durationSeconds: isCount(metadata.durationSeconds) ? metadata.durationSeconds : null,
    abridged: typeof metadata.abridged === 'boolean' ? metadata.abridged : null,
    chapterCount: Array.isArray(metadata.chapters) && metadata.chapters.length > 0 ? metadata.chapters.length : null,
  };
  const stated = Object.values(facts).some((value) => (Array.isArray(value) ? value.length > 0 : value !== null));
  return stated ? facts : null;
}

function nonEmpty(value: string | null | undefined): string | null {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed === '' ? null : trimmed;
}

function isCount(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function unitTitleFallback(row: { unitDirectory: string | null }): string | null {
  if (!row.unitDirectory) return null;
  const name = basename(row.unitDirectory)
    .replace(/^request-\d+-/, '')
    .replace(/[\s._-]+/g, ' ')
    .trim();
  return name || null;
}

const CHAPTER_LIKE_TITLE = /^(?:chapter|track|part|disc|cd|section|episode)[\s._-]*\d*$/i;

function isChapterLikeTitle(title: string): boolean {
  return CHAPTER_LIKE_TITLE.test(title.trim());
}

/**
 * Compares both full titles and both main titles, so an imported edition that carries a subtitle
 * the request did not still matches, while a sequel that merely extends the title does not.
 */
function bestTitleSimilarity(requestTitle: string, requestSubtitle: string | null, importedTitle: string): number {
  const requested = [requestTitle, requestSubtitle ? `${requestTitle} ${requestSubtitle}` : null, mainTitlePart(requestTitle)].filter(
    (value): value is string => Boolean(value),
  );
  const imported = [importedTitle, mainTitlePart(importedTitle)];
  return bestPairSimilarity(requested, imported);
}

function bestPairSimilarity(left: string[], right: string[]): number {
  let best = 0;
  for (const a of left) {
    for (const b of right) {
      best = Math.max(best, symmetricTitleSimilarity(a, b));
      if (best === 1) return best;
    }
  }
  return best;
}
