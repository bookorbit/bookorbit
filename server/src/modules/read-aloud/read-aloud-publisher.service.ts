import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { readAloudOutputOf, type ReadAloudNarrationCoverage, type ReadAloudReportSummary, type ReadAloudWarningCode } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { readAloudConfig } from '../../config/config';
import type { ReadAloudJobRow, ReadAloudSourceTrack } from '../../db/schema';
import { FileWriteService } from '../file-write/file-write.service';
import { type AlignmentSummary, ReadAloudAlignmentService } from '../read-aloud-alignment/read-aloud-alignment.service';
import { buildEpubMediaOverlayPlaylistFromFile } from '../reader/epub/epub-media-overlay';
import { GENERATED_FILENAME_MAX_BYTES, GeneratedBookFileService, truncateUtf8 } from '../upload/generated-book-file.service';
import { ReadAloudActivityService } from './read-aloud-activity.service';
import { errorMessage, ReadAloudJobError } from './read-aloud-errors';
import { ReadAloudJobRepository, type ReadAloudJobPayload } from './read-aloud-job.repository';
import { canReplaceReadAlong } from './read-aloud-presenter.service';
import { assessCoverage, parseAlignmentReport, reportWarnings } from './read-aloud-report';
import { ReadAloudWorkspace } from './read-aloud-workspace.service';
import { READ_ALOUD_HEARTBEAT_MS } from './read-aloud.constants';

const READ_ALONG_SUFFIX = '.readaloud.epub';

export type ReadAloudValidation = {
  report: ReadAloudReportSummary;
  coverage: ReadAloudNarrationCoverage | null;
  warnings: ReadAloudWarningCode[];
  requiresReview: boolean;
  outputBytes: number;
  sourceTracks: ReadAloudSourceTrack[] | null;
};

@Injectable()
export class ReadAloudPublisher {
  private readonly logger = new Logger(ReadAloudPublisher.name);

  constructor(
    @Inject(readAloudConfig.KEY) private readonly config: ConfigType<typeof readAloudConfig>,
    private readonly jobs: ReadAloudJobRepository,
    private readonly workspace: ReadAloudWorkspace,
    private readonly files: GeneratedBookFileService,
    private readonly activity: ReadAloudActivityService,
    private readonly fileWrite: FileWriteService,
    private readonly alignments: ReadAloudAlignmentService,
  ) {}

  /** Checks the worker's output on the server side before anything reaches the library. */
  async validate(row: ReadAloudJobRow): Promise<ReadAloudValidation> {
    const outputPath = this.workspace.outputPath(row.id);
    const output = await this.workspace.inspect(row.id, outputPath);
    if (!output?.isFile() || output.size <= 0 || output.size > this.config.maxOutputBytes) {
      throw new ReadAloudJobError('invalid_output', 'The generated EPUB is missing, empty, or exceeds the configured size limit');
    }
    const timingsOnly = readAloudOutputOf(row.input) === 'sync_only';
    const playlist = await buildEpubMediaOverlayPlaylistFromFile(outputPath, row.bookId, null, { timingsOnly }).catch((error: unknown) => {
      throw new ReadAloudJobError('invalid_output', 'The generated EPUB could not be read', { cause: error });
    });
    if (playlist.items.length === 0 || playlist.resources.length === 0) {
      throw new ReadAloudJobError('invalid_output', 'The generated EPUB does not contain a playable media overlay');
    }
    const raw = await this.workspace.readReport(row.id);
    if (raw == null) throw new ReadAloudJobError('invalid_output', 'The alignment report is missing');
    const parsed = parseAlignmentReport(raw, row.input.audioFileIds);
    const { coverage, chapters } = assessCoverage(parsed.totals, parsed.chapters);
    const { warnings, requiresReview } = reportWarnings(parsed.totals, coverage, parsed.tracks);
    await this.jobs.saveReportChapters(row.id, chapters);
    return { report: parsed.totals, coverage, warnings, requiresReview, outputBytes: output.size, sourceTracks: parsed.sourceTracks };
  }

  /** Keeps the job's lease alive while `fn` runs; validating and copying a large audiobook takes minutes. */
  async withHeartbeat<T>(jobId: string, fn: () => Promise<T>): Promise<T> {
    const heartbeat = setInterval(() => void this.jobs.heartbeat(jobId).catch(() => undefined), READ_ALOUD_HEARTBEAT_MS);
    try {
      return await fn();
    } finally {
      clearInterval(heartbeat);
    }
  }

  /**
   * Adds the output to the book and saves its timings for progress sync. A sync-only job adds no file
   * and has only the timings to show for itself, so there it returns null and fails without them.
   */
  async publish(row: ReadAloudJobRow, user: RequestUser, sourceTracks: ReadAloudSourceTrack[] | null): Promise<number | null> {
    if (readAloudOutputOf(row.input) === 'sync_only') {
      const saved = await this.saveAlignment(row, sourceTracks);
      await this.activity.record(row.id, 'info', 'publishing', 'alignment_saved', 'Saved the timings for progress sync', saved);
      return null;
    }
    const fileId = await this.addToBook(row, user);
    await this.saveAlignment(row, sourceTracks).catch((error: unknown) => {
      this.logger.warn(
        `[read_aloud.save_alignment] [fail] jobId=${row.id} bookId=${row.bookId} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(errorMessage(error))}" - read-along added without its timings`,
      );
    });
    return fileId;
  }

  private async saveAlignment(row: ReadAloudJobRow, sourceTracks: ReadAloudSourceTrack[] | null): Promise<AlignmentSummary> {
    if (!sourceTracks) {
      throw new ReadAloudJobError('worker_incompatible', 'Update the read-aloud worker: this one does not report where its tracks came from');
    }
    const { epubFileId, audioFileIds, sourceHashes } = row.input as ReadAloudJobPayload;
    const files = new Map((await this.jobs.findSourceFiles(row.bookId, [epubFileId, ...audioFileIds])).map((file) => [file.id, file]));
    const source = (id: number) => {
      const file = files.get(id);
      if (!file) throw new ReadAloudJobError('source_missing', 'A selected source file no longer exists');
      // The hash of the file that was aligned, so one changed since is noticed.
      const hash = sourceHashes[String(id)];
      if (!hash) throw new ReadAloudJobError('invalid_source', 'A selected source file has no content hash to recognise it by');
      return { ...file, hash };
    };
    const epub = source(epubFileId);
    const saved = await this.alignments.save({
      jobId: row.id,
      epub: { id: epub.id, hash: epub.hash, path: epub.absolutePath },
      audio: audioFileIds.map((id) => {
        const file = source(id);
        if (file.durationSeconds == null) throw new ReadAloudJobError('invalid_source', 'A selected audiobook file has no known length');
        return { audioFileId: id, fileHash: file.hash, durationSeconds: file.durationSeconds };
      }),
      alignedEpubPath: this.workspace.outputPath(row.id),
      sourceTracks,
    });
    if (!saved) throw new ReadAloudJobError('invalid_output', 'No sentence of the generated EPUB could be found in the source EPUB');
    return saved;
  }

  /** Copies the output into the library, or over the read-along the user chose to replace. */
  private async addToBook(row: ReadAloudJobRow, user: RequestUser): Promise<number> {
    await this.embedAudioCover(row);
    const source = {
      bookId: row.bookId,
      sourcePath: this.workspace.outputPath(row.id),
      partialKey: row.id.slice(0, 8),
      maxBytes: this.config.maxOutputBytes,
      user,
    };
    const replaceTarget = await this.replaceTarget(row);
    // Permissions can change while a job waits in the queue or for review, and a superuser may be
    // the one publishing, so the check is on whoever publishes, as of now.
    if (replaceTarget != null && canReplaceReadAlong(user)) {
      const { fileId } = await this.files.replaceFile({ ...source, fileId: replaceTarget });
      await this.activity.record(row.id, 'info', 'publishing', 'file_replaced', 'Replaced the existing read-along', { fileId });
      return fileId;
    }
    if (replaceTarget != null) {
      await this.activity.record(
        row.id,
        'warn',
        'publishing',
        'replace_not_permitted',
        'Replacing the read-along needs permission to delete books; adding a new file instead',
      );
    } else if (row.replaceFileId != null) {
      await this.activity.record(
        row.id,
        'warn',
        'publishing',
        'replace_target_missing',
        'The read-along chosen for replacement is gone; adding a new file instead',
      );
    }
    const { fileId, reused } = await this.files.addFile({ ...source, filename: await this.outputFilename(row) });
    await this.activity.record(row.id, 'info', 'publishing', reused ? 'file_already_attached' : 'file_added', 'Added the read-along to the book', {
      fileId,
    });
    return fileId;
  }

  /**
   * Carries the book's audiobook cover into the generated EPUB, the way Storyteller does, so the
   * file holds its own square cover and an audio screen does not fall back to the portrait one.
   * It is best effort: a book with no audiobook cover, or an image or disk that will not take the
   * write, leaves the EPUB as the worker made it and the job still publishes.
   */
  private async embedAudioCover(row: ReadAloudJobRow): Promise<void> {
    const outputPath = this.workspace.outputPath(row.id);
    // A link in place of the output could point the write at another library's file.
    if (!(await this.workspace.inspect(row.id, outputPath))?.isFile()) return;
    const result = await this.fileWrite.embedAudioCoverInDraft(row.bookId, outputPath);
    if (result.code === 'embedded') {
      await this.activity.record(row.id, 'info', 'publishing', 'audio_cover_embedded', 'Added the audiobook cover to the read-along');
    } else if (result.code === 'failed') {
      await this.activity.record(row.id, 'warn', 'publishing', 'audio_cover_failed', 'The audiobook cover could not be added to the read-along', {
        reason: result.reason ?? null,
      });
    }
  }

  private async replaceTarget(row: ReadAloudJobRow): Promise<number | null> {
    if (row.replaceFileId == null) return null;
    const readAlongs = await this.jobs.findReadAlongFiles(row.bookId);
    return readAlongs.some((file) => file.fileId === row.replaceFileId) ? row.replaceFileId : null;
  }

  private async outputFilename(row: ReadAloudJobRow): Promise<string> {
    const input = row.input as ReadAloudJobPayload;
    const [source] = await this.jobs.findSourceFiles(row.bookId, [input.epubFileId]);
    const stem = (source?.filename ?? 'book.epub').replace(/\.epub$/i, '').replace(/\.readaloud(?:-[a-z0-9]+)?$/i, '');
    // Shorten the book's part, not the suffix, so a long name still ends in `.readaloud.epub`.
    const fitted = truncateUtf8(stem, GENERATED_FILENAME_MAX_BYTES - Buffer.byteLength(READ_ALONG_SUFFIX)).trimEnd() || 'book';
    return `${fitted}${READ_ALONG_SUFFIX}`;
  }
}
