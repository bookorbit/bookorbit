import { basename } from 'node:path';

import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import type { SQL } from 'drizzle-orm';
import { AUDIOBOOK_UP_NEXT_MAX, type AddAudiobookUpNextItem, type AudiobookUpNext, type AudiobookUpNextItem } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { audiobookLayout } from '../../common/utils/audiobook-chapters.utils';
import { BookCoverStore } from '../book-cover-store/book-cover-store.service';
import { BookService } from '../book/book.service';
import { audiobookTotalDurationMs } from './audiobook-duration';
import { AudiobookUpNextRepository, type UpNextAudioSummary, type UpNextRow } from './audiobook-up-next.repository';

export const AUDIOBOOK_UP_NEXT_FULL_ERROR_CODE = 'AUDIOBOOK_UP_NEXT_FULL';
export const AUDIOBOOK_NO_AUDIO_ERROR_CODE = 'AUDIOBOOK_NO_AUDIO';

@Injectable()
export class AudiobookUpNextService {
  private readonly logger = new Logger(AudiobookUpNextService.name);

  constructor(
    private readonly repo: AudiobookUpNextRepository,
    private readonly bookService: BookService,
    private readonly coverStore: BookCoverStore,
  ) {}

  async getQueue(user: RequestUser): Promise<AudiobookUpNext> {
    return this.read(user.id, await this.bookService.accessibleBooksWhere(user));
  }

  /**
   * Sets the whole queue in the order given. Lenient by design, since it also carries a phone's
   * queue from before the server kept one: repeats keep their first place, and books that are gone,
   * out of reach or without audio are dropped rather than refused.
   */
  async replace(user: RequestUser, bookIds: readonly number[]): Promise<AudiobookUpNext> {
    const startedAt = Date.now();
    const scope = await this.bookService.accessibleBooksWhere(user);
    const unique = [...new Set(bookIds)];
    const queueable = await this.repo.findQueueableBookIds(unique, scope);
    const ordered = unique.filter((bookId) => queueable.has(bookId));
    await this.repo.rewrite(user.id, scope, () => ordered);
    this.logger.debug(
      `[audiobook_up_next.replace] [end] userId=${user.id} requested=${bookIds.length} kept=${ordered.length} durationMs=${Date.now() - startedAt} - up next replaced`,
    );
    return this.read(user.id, scope);
  }

  /** Queues a book first or last. One already queued moves there; the queue never grows past its cap. */
  async add(user: RequestUser, bookId: number, placement: NonNullable<AddAudiobookUpNextItem['placement']> = 'last'): Promise<AudiobookUpNext> {
    await this.bookService.verifyBookAccess(bookId, user);
    if (!(await this.repo.findQueueableBookIds([bookId])).has(bookId)) {
      throw new BadRequestException({ message: 'Book has no audio files', errorCode: AUDIOBOOK_NO_AUDIO_ERROR_CODE });
    }
    const scope = await this.bookService.accessibleBooksWhere(user);
    await this.repo.rewrite(user.id, scope, (current) => {
      const rest = current.filter((queued) => queued !== bookId);
      if (rest.length === current.length && current.length >= AUDIOBOOK_UP_NEXT_MAX) {
        throw new BadRequestException({
          message: `Up Next holds at most ${AUDIOBOOK_UP_NEXT_MAX} books`,
          errorCode: AUDIOBOOK_UP_NEXT_FULL_ERROR_CODE,
          errorMeta: { limit: AUDIOBOOK_UP_NEXT_MAX },
        });
      }
      return placement === 'next' ? [bookId, ...rest] : [...rest, bookId];
    });
    return this.read(user.id, scope);
  }

  /** Takes a book out of the queue. One that is not queued leaves the queue as it is. */
  async remove(user: RequestUser, bookId: number): Promise<AudiobookUpNext> {
    const scope = await this.bookService.accessibleBooksWhere(user);
    await this.repo.rewrite(user.id, scope, (current) => current.filter((queued) => queued !== bookId));
    return this.read(user.id, scope);
  }

  private async read(userId: number, scope: SQL | undefined): Promise<AudiobookUpNext> {
    const rows = await this.repo.findItems(userId, scope);
    if (rows.length === 0) return { items: [] };
    const legacyVersions = new Map(rows.map((row) => [row.bookId, (row.coverUpdatedAt ?? row.bookUpdatedAt ?? row.bookAddedAt).toISOString()]));
    const coverVersions = await this.coverStore.versionsFor(
      rows.map((row) => row.bookId),
      legacyVersions,
    );
    return { items: rows.map((row) => this.toItem(row, coverVersions.get(row.bookId) ?? null)) };
  }

  private toItem(row: UpNextRow, coverVersion: string | null): AudiobookUpNextItem {
    return {
      bookId: row.bookId,
      title: row.title ?? basename(row.folderPath),
      author: row.author,
      hasCover: row.coverSource !== null,
      coverVersion,
      durationMs: this.durationMs(row.audio, row.storedDurationSeconds),
      addedAt: row.addedAt.toISOString(),
    };
  }

  /** The manifest's `totalDurationMs` for the book, or null when nothing about its length is known. */
  private durationMs(audio: UpNextAudioSummary, storedSeconds: number | null): number | null {
    let measuredMs = Number(audio.measuredSeconds) * 1000;
    let everyTrackMeasured = audio.everyTrackMeasured === true;
    if (audio.files) {
      const { tracks } = audiobookLayout(audio.files);
      measuredMs = tracks.reduce((sum, track) => sum + (track.durationSeconds === null ? 0 : Math.round(track.durationSeconds * 1000)), 0);
      everyTrackMeasured = tracks.every((track) => track.durationSeconds !== null && track.durationSeconds > 0);
    }
    const total = audiobookTotalDurationMs(measuredMs, everyTrackMeasured, storedSeconds);
    return total > 0 ? total : null;
  }
}
