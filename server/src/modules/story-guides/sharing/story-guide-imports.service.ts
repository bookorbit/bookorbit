import { createHash } from 'crypto';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  STORY_GUIDE_BATCH_ENDED,
  STORY_GUIDE_IMPORTS_FULL,
  STORY_GUIDE_IMPORTS_MAX,
  type StoryGuideImport,
  type StoryGuideImportBook,
  type StoryGuideImportDecision,
  type StoryGuideImportGroup,
  type StoryGuideImportList,
  type StoryGuideImportReason,
  type StoryGuideImportStatus,
} from '@bookorbit/types';

import type { RequestUser } from '../../../common/types/request-user';
import { isUniqueViolation } from '../../../common/utils/db-error.utils';
import type { StoryGuideBookHints } from '../../../db/schema';
import { BookService } from '../../book/book.service';
import { storyGuideBookImage } from '../story-guide.feature';
import { StoryGuidesRepository } from '../story-guides.repository';
import { STORY_GUIDE_LANGUAGES } from '../text/story-language';
import { GuideBookFinder } from './guide-book-finder.service';
import { GuideFileError, readGuideFile } from './guide-file-reader';
import { previousGuide } from './imported-guide';
import { StoryGuideImportBatches } from './story-guide-import-batches.service';
import { StoryGuideImportChecks } from './story-guide-import-checks.service';
import { StoryGuideSharingRepository, type StoryGuideImportChange, type StoryGuideImportInfo } from './story-guide-sharing.repository';

/** What the files kept for one account may take together. Guides are some 40 kB each. */
const KEPT_BYTES_MAX = 256 * 1024 * 1024;
const FILE_NAME_MAX = 255;
const TRIED_AGAIN: readonly StoryGuideImportStatus[] = ['refused', 'waiting'];

/** A file as it arrived; null bytes when it was larger than an import takes. */
export interface UploadedGuide {
  fileName: string;
  bytes: Buffer | null;
}

/** Where an uploaded file belongs: to one book, or with null to whichever it fits, and to files sent with it. */
export interface UploadTarget {
  bookId: number | null;
  fileId: number | null;
  batch: { id: string; files: number } | null;
}

/** What somebody can do with a guide file: import it, look how it is doing, decide, or try it on another book. */
@Injectable()
export class StoryGuideImportsService {
  constructor(
    private readonly repository: StoryGuideSharingRepository,
    private readonly checks: StoryGuideImportChecks,
    private readonly books: BookService,
    private readonly guides: StoryGuidesRepository,
    private readonly batches: StoryGuideImportBatches,
    private readonly finder: GuideBookFinder,
  ) {}

  /** The same file for the same book, or for any, is one import, however often it is sent. */
  async create({ bookId, fileId, batch }: UploadTarget, upload: UploadedGuide, user: RequestUser): Promise<StoryGuideImport> {
    if (bookId !== null) {
      await this.books.verifyBookAccess(bookId, user);
      await this.verifyFile(bookId, fileId ?? undefined);
    }
    const { bytes } = upload;
    const fileSha256 = bytes ? createHash('sha256').update(bytes).digest('hex') : '';
    const read = await readUpload(bytes);
    const open = async () =>
      bookId === null ? await this.repository.findOpenForAny(user.id, fileSha256) : await this.repository.findOpen(user.id, fileSha256, bookId);
    const known = 'reason' in read ? null : await open();
    // Counted after everything that can refuse the request, so that a file sent again counts once.
    if (!known && !('reason' in read)) await this.verifyRoom(user.id, bytes?.length ?? 0);
    if (batch && !(await this.batches.receive(batch.id, user.id, batch.files)))
      throw new ConflictException({ message: 'These files were stopped, or are all checked', errorCode: STORY_GUIDE_BATCH_ENDED });
    if (known) {
      if (batch) await this.batches.finish();
      return await this.answer(known, user);
    }
    const base = {
      userId: user.id,
      batchId: batch?.id ?? null,
      fileName: cleanFileName(upload.fileName),
      fileSha256,
      size: bytes?.length ?? 0,
      anyBook: bookId === null,
      bookId,
      fileId,
    };
    if ('reason' in read) {
      const { reason, detail } = read;
      const row = await this.repository.create({ ...base, status: 'refused', reason, details: detail ? { detail } : {} });
      if (batch) await this.batches.finish();
      return await this.answer(row!, user);
    }
    const row = (await this.repository.create({ ...base, status: 'checking', file: bytes, hints: read.hints })) ?? (await open());
    if (!row) throw new ConflictException('The story guide was imported a moment ago');
    this.checks.wake();
    return await this.answer(row, user);
  }

  /** One group of the caller's imports, with how many there are of each. Comparisons leave out the people: `find` has them. */
  async list(group: StoryGuideImportGroup | undefined, offset: number, limit: number, user: RequestUser): Promise<StoryGuideImportList> {
    const asOf = new Date();
    const [rows, byStatus, runs] = await Promise.all([
      group ? this.repository.list(user.id, group, offset, limit) : [],
      this.repository.countByStatus(user.id),
      this.repository.openBatches(user.id),
    ]);
    const count = (status: StoryGuideImportStatus) => byStatus.get(status) ?? 0;
    const items = await this.answers(rows, user);
    return {
      items: items.map(({ compare, ...item }) => ({ ...item, ...(compare ? { compare: { ...compare, people: [] } } : {}) })),
      counts: {
        checking: count('checking'),
        choose: count('choose'),
        waiting: count('waiting'),
        refused: count('refused'),
        done: count('attached') + count('unchanged') + count('kept'),
      },
      attached: count('attached'),
      runs: runs.map(({ id, files, received, checking }) => ({ id, done: Math.max(0, received - checking), total: Math.max(files, received) })),
      asOf: asOf.toISOString(),
    };
  }

  async find(id: number, user: RequestUser): Promise<StoryGuideImport> {
    return await this.answer(await this.row(id, user), user);
  }

  /** A decision made twice, or after the import was settled another way, answers with how it is. */
  async decide(id: number, { use, tag }: StoryGuideImportDecision, user: RequestUser): Promise<StoryGuideImport> {
    const row = await this.row(id, user);
    const changed =
      row.status !== 'choose'
        ? null
        : use
          ? await this.repository.change(id, user.id, ['choose'], {
              status: 'checking',
              details: { ...row.details, accepted: { tag }, moved: undefined },
            })
          : await this.repository.change(id, user.id, ['choose'], { status: 'kept', file: null });
    if (changed && use) this.checks.wake();
    if (changed) this.batches.changed(user.id);
    return await this.answer(changed ?? (await this.row(id, user)), user);
  }

  /** The same decision about every import that waited for one at `asOf`. */
  async decideAll(use: boolean, asOf: Date, user: RequestUser): Promise<number> {
    const changed = await this.repository.decideAll(user.id, use, asOf);
    if (changed > 0) {
      if (use) this.checks.wake();
      this.batches.changed(user.id);
    }
    return changed;
  }

  /** Keeps a refused guide until a book arrives that it is for, starting with a look at those here. */
  async wait(id: number, user: RequestUser): Promise<StoryGuideImport> {
    const row = await this.row(id, user);
    if (row.status !== 'refused' || !row.hasFile) return await this.answer(row, user);
    const waits = { status: 'waiting', reason: null, textKey: null, details: {}, attempts: 0, nextAttemptAt: new Date(0), anyBook: true };
    return await this.tryAgain(row, { ...waits, bookId: null, fileId: null }, user, () => this.repository.findOpenForAny(user.id, row.fileSha256));
  }

  /** Tries a refused or waiting guide on another book, or on the same one again. */
  async moveTo(id: number, bookId: number, fileId: number | undefined, user: RequestUser): Promise<StoryGuideImport> {
    const row = await this.row(id, user);
    await this.books.verifyBookAccess(bookId, user);
    await this.verifyFile(bookId, fileId);
    if (!TRIED_AGAIN.includes(row.status as StoryGuideImportStatus) || !row.hasFile) return await this.answer(row, user);
    const { tried } = row.details;
    const again = { status: 'checking', reason: null, textKey: null, details: tried ? { tried } : {}, attempts: 0, nextAttemptAt: null };
    return await this.tryAgain(row, { ...again, bookId, fileId: fileId ?? null }, user, () =>
      this.repository.findOpen(user.id, row.fileSha256, bookId),
    );
  }

  /** Forgets an import. One being checked ends without changing anything. */
  async remove(id: number, user: RequestUser): Promise<void> {
    if (await this.repository.remove(id, user.id)) this.batches.changed(user.id);
  }

  /** Forgets every import of one group. Files still being sent for a batch are refused when its others are forgotten while checked. */
  async removeGroup(group: StoryGuideImportGroup, user: RequestUser): Promise<number> {
    if (group === 'checking') for (const { id } of await this.repository.openBatches(user.id)) await this.batches.stop(id, user.id);
    const removed = await this.repository.removeGroup(user.id, group);
    if (removed > 0) this.batches.changed(user.id);
    return removed;
  }

  /** Another import of the same file can be open for the same book: that one is the answer. */
  private async tryAgain(
    row: StoryGuideImportInfo,
    change: StoryGuideImportChange,
    user: RequestUser,
    other: () => Promise<StoryGuideImportInfo | null>,
  ): Promise<StoryGuideImport> {
    try {
      const changed = await this.repository.change(row.id, user.id, [row.status], change);
      if (changed) {
        this.checks.wake();
        this.batches.changed(user.id);
      }
      return await this.answer(changed ?? (await this.row(row.id, user)), user);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      return await this.answer((await other()) ?? (await this.row(row.id, user)), user);
    }
  }

  private async verifyRoom(userId: number, size: number): Promise<void> {
    const { files, bytes } = await this.repository.kept(userId);
    if (files < STORY_GUIDE_IMPORTS_MAX && bytes + size <= KEPT_BYTES_MAX) return;
    throw new ConflictException({
      message: `At most ${STORY_GUIDE_IMPORTS_MAX} imported story guides are kept for one account`,
      errorCode: STORY_GUIDE_IMPORTS_FULL,
      errorMeta: { limit: STORY_GUIDE_IMPORTS_MAX },
    });
  }

  private async row(id: number, user: RequestUser): Promise<StoryGuideImportInfo> {
    const row = await this.repository.find(id, user.id);
    if (!row) throw new NotFoundException(`Story guide import ${id} not found`);
    return row;
  }

  private async verifyFile(bookId: number, fileId: number | undefined): Promise<void> {
    if (fileId === undefined) return;
    const files = await this.guides.findFiles(bookId);
    if (!files.some((file) => file.id === fileId)) throw new NotFoundException(`Book file ${fileId} not found`);
  }

  private async answer(row: StoryGuideImportInfo, user: RequestUser): Promise<StoryGuideImport> {
    return (await this.answers([row], user))[0];
  }

  /** Imports with what is shown of their books. A book that is gone and one out of the caller's reach answer alike. */
  private async answers(rows: readonly StoryGuideImportInfo[], user: RequestUser): Promise<StoryGuideImport[]> {
    const asked = new Set(rows.flatMap((row) => [bookIdOf(row), row.details.suggestion?.bookId ?? null]).filter((id) => id !== null));
    const attached = rows.flatMap(({ id, status, textKey }) => (status === 'attached' && textKey ? [{ id, textKey }] : []));
    const open = asked.size > 0 ? await this.finder.openable([...asked], user) : new Set<number>();
    const [books, inUse] = await Promise.all([this.guides.summaries([...open]), this.repository.inUse(attached)]);
    const bookOf = (bookId: number | null, fileId: number | null): StoryGuideImportBook | null => {
      const book = bookId === null ? undefined : books.get(bookId);
      if (bookId === null || !book) return null;
      return { bookId, fileId, title: book.title, byline: book.authors.join(', ') || null, image: storyGuideBookImage(bookId, book.coverUpdatedAt) };
    };
    return rows.map((row) => {
      const { detail, fit, guide, compare, suggestion, fixesAdded, moved } = row.details;
      const status = row.status as StoryGuideImportStatus;
      const result: StoryGuideImport = {
        id: row.id,
        fileName: row.fileName,
        status,
        createdAt: row.createdAt.toISOString(),
        source: row.hints ? { title: row.hints.title, authors: row.hints.authors } : null,
        book: bookOf(bookIdOf(row), row.fileId),
        guide: guide ?? null,
      };
      if (status === 'checking') return result;
      if (row.reason) result.reason = row.reason as StoryGuideImportReason;
      if (detail !== undefined) result.detail = detail;
      if (row.reason === 'language') result.languages = [...STORY_GUIDE_LANGUAGES];
      if (fit) result.fit = fit;
      if (status === 'choose' && compare) result.compare = compare;
      if (status === 'choose' && moved) result.moved = true;
      if (fixesAdded !== undefined) result.fixesAdded = fixesAdded;
      const other = suggestion && row.hasFile ? bookOf(suggestion.bookId, suggestion.fileId) : null;
      if (other) result.suggestion = other;
      if (status === 'attached') {
        const previous = inUse.get(row.id);
        if (previous) result.previous = previousGuide(previous);
        if (previous === undefined) result.superseded = true;
      }
      return result;
    });
  }
}

/** A guide that waits again after a book was picked for it still says which that was. */
function bookIdOf({ bookId, status, details }: StoryGuideImportInfo): number | null {
  return bookId ?? (status === 'waiting' ? (details.picked ?? null) : null);
}

/** Reads a file at once, so that one that is no guide is refused without being kept. */
async function readUpload(bytes: Buffer | null): Promise<{ hints: StoryGuideBookHints } | { reason: StoryGuideImportReason; detail: string | null }> {
  if (!bytes) return { reason: 'too-large', detail: null };
  try {
    const { title, authors, isbns, series } = (await readGuideFile(bytes)).book;
    return { hints: { title, authors, isbns, series } };
  } catch (error) {
    if (error instanceof GuideFileError) return { reason: error.reason, detail: error.detail };
    throw error;
  }
}

/** The name as it is shown back to whoever sent it: without folders, control characters or half characters. */
export function cleanFileName(name: string): string {
  const last = name.split(/[\\/]/).at(-1) ?? '';
  const clean = last.replace(/[\p{Cc}\p{Cs}]+/gu, ' ').trim();
  return clean.slice(0, FILE_NAME_MAX).replace(/\p{Cs}$/u, '') || 'guide.storyguide';
}
