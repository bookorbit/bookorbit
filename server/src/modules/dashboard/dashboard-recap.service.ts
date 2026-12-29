import { createHash } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import type { Locale, StoryRecapBeat, WhereWereWeWidgetData } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { BookCoverStore } from '../book-cover-store/book-cover-store.service';
import { LibraryService } from '../library/library.service';
import { PositionConverterService } from '../position-converter/position-converter.service';
import { EpubService } from '../reader/epub/epub.service';
import { ReadingHelpService } from '../reading-help/reading-help.service';
import { ReadingAttemptEventsService } from '../user-book-status/reading-attempt-events.service';
import { DashboardBookWidgetRepository, type ReadingPosition } from './dashboard-book-widget.repository';
import { DashboardBookWidgetService } from './dashboard-book-widget.service';
import { beatLine, chapterNumberOf, settledPassage, splitPassage } from './dashboard-recap.calculations';
import { DashboardWidgetSource } from './dashboard-widget-source';

const BEATS = 3;
/** Less text than this is a title page or an epigraph, with no turn of the story to name. */
const MIN_PASSAGE_CHARS = 1_500;
const PASSAGE_STEP_CHARS = 3_000;
const MAX_PASSAGE_CHARS = 12_000;
/** A recap already written comes back within this; a new one is left to finish on its own. */
const ANSWER_WAIT_MS = 1_200;
const WRITE_TIMEOUT_MS = 60_000;
/** How long a recap that could not be written is left alone. */
const RETRY_AFTER_MS = 10 * 60_000;
const MAX_KEPT = 500;

interface RecapPassage {
  chapterTitle: string | null;
  text: string;
}

interface KeptRecap {
  /** Null when it could not be written. */
  beats: StoryRecapBeat[] | null;
  at: number;
}

/**
 * The story so far in the book the reader left last, one line for each of the last chapters. The
 * model only ever gets text from before the reader's page. A recap takes seconds to write, so it is
 * written in the background and the dashboard asks again for it; nothing else waits on it.
 */
@Injectable()
export class DashboardRecapService extends DashboardWidgetSource {
  private readonly logger = new Logger(DashboardRecapService.name);
  private readonly kept = new Map<string, KeptRecap>();
  private readonly writing = new Map<string, Promise<KeptRecap>>();

  constructor(
    private readonly repository: DashboardBookWidgetRepository,
    private readonly bookWidgets: DashboardBookWidgetService,
    private readonly readingHelp: ReadingHelpService,
    private readonly positions: PositionConverterService,
    private readonly epubs: EpubService,
    libraryService: LibraryService,
    readingAttemptEvents: ReadingAttemptEventsService,
    coverStore: BookCoverStore,
  ) {
    super(libraryService, readingAttemptEvents, coverStore);
  }

  async getWhereWereWe(user: RequestUser, locale: Locale): Promise<WhereWereWeWidgetData> {
    const scope = { userId: user.id, libraryIds: await this.getLibraryIds(user, 'shelves'), contentFilters: this.getContentFilters(user) };
    const [on, position] = await Promise.all([this.readingHelp.isOn(), this.repository.getLatestReadingPosition(scope)]);
    if (!position) return { status: on ? 'unavailable' : 'off', book: null, lastReadAt: null, beats: [] };

    const [rows, timeLeft] = await Promise.all([this.repository.getBooks(scope, [position.bookId]), this.bookWidgets.timeLeftByBook(user)]);
    const row = rows.get(position.bookId);
    const book = row
      ? await this.withCoverVersion({ ...row.book, progress: row.progress, secondsLeft: timeLeft.get(position.bookId) ?? null })
      : null;
    const answer = (status: WhereWereWeWidgetData['status'], beats: StoryRecapBeat[] = []): WhereWereWeWidgetData => ({
      status,
      book,
      lastReadAt: position.lastReadAt.toISOString(),
      beats,
    });
    if (!on) return answer('off');

    const recap = await this.recap(user, position, locale);
    if (recap === 'writing') return answer('writing');
    return recap.beats === null ? answer('unavailable') : answer('ready', recap.beats);
  }

  private async recap(user: RequestUser, position: ReadingPosition, locale: Locale): Promise<KeptRecap | 'writing'> {
    const place = createHash('sha1')
      .update(`${position.cfi ?? ''}|${position.xpointer ?? ''}`)
      .digest('hex');
    const key = `${user.id}:${position.fileId}:${locale}:${place}`;
    const kept = this.kept.get(key);
    if (kept && (kept.beats !== null || Date.now() - kept.at < RETRY_AFTER_MS)) return kept;

    let pending = this.writing.get(key);
    if (!pending) {
      pending = this.write(user, position, locale).finally(() => this.writing.delete(key));
      this.writing.set(key, pending);
      void pending.then((recap) => this.keep(key, recap));
    }
    let timer: NodeJS.Timeout | undefined;
    const patience = new Promise<'writing'>((resolve) => {
      timer = setTimeout(() => resolve('writing'), ANSWER_WAIT_MS);
    });
    try {
      return await Promise.race([pending, patience]);
    } finally {
      clearTimeout(timer);
    }
  }

  private keep(key: string, recap: KeptRecap): void {
    this.kept.delete(key);
    this.kept.set(key, recap);
    if (this.kept.size > MAX_KEPT) this.kept.delete(this.kept.keys().next().value!);
  }

  /** Never rejects: a recap that fails is kept as one, so a page that asks every few seconds does not start it again. */
  private async write(user: RequestUser, position: ReadingPosition, locale: Locale): Promise<KeptRecap> {
    const startedAt = Date.now();
    try {
      const passages = await this.passagesBefore(position);
      if (passages.length === 0) return { beats: null, at: Date.now() };
      const signal = AbortSignal.timeout(WRITE_TIMEOUT_MS);
      const beats = await Promise.all(
        passages.map(async (passage): Promise<StoryRecapBeat> => ({
          chapterTitle: passage.chapterTitle,
          chapterNumber: chapterNumberOf(passage.chapterTitle),
          text: beatLine(await this.ask(user, position.fileId, locale, passage.text, signal)),
        })),
      );
      return { beats, at: Date.now() };
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        `[dashboard.story_recap] [fail] userId=${user.id} fileId=${position.fileId} durationMs=${Date.now() - startedAt} errorClass=${err.constructor.name} error="${sanitizeLogValue(err.message)}" - story recap failed`,
      );
      return { beats: null, at: Date.now() };
    }
  }

  private async passagesBefore(position: ReadingPosition): Promise<RecapPassage[]> {
    const chapters = await this.positions.textBefore({
      bookFileId: position.fileId,
      cfi: position.cfi,
      xpointer: position.cfi ? null : position.xpointer,
      chapters: BEATS,
      minChars: MIN_PASSAGE_CHARS,
    });
    if (!chapters || chapters.length === 0) return [];

    const titled = await Promise.all(
      chapters.map(async (chapter) => ({
        chapterTitle: await this.epubs.chapterTitleForFile(position.absolutePath, chapter.href),
        text: chapter.text,
      })),
    );
    const parts =
      titled.length > 1
        ? titled
        : splitPassage(titled[0]!.text, BEATS, MIN_PASSAGE_CHARS).map((text) => ({ chapterTitle: titled[0]!.chapterTitle, text }));
    return parts.map((part) => ({ ...part, text: settledPassage(part.text, PASSAGE_STEP_CHARS, MAX_PASSAGE_CHARS) }));
  }

  private async ask(user: RequestUser, fileId: number, locale: Locale, passage: string, signal: AbortSignal): Promise<string> {
    const events = await this.readingHelp.answer(user, { kind: 'recap-beat', fileId, language: locale, passages: [passage] }, signal);
    for await (const event of events) {
      if (event.type === 'done') return event.text;
      if (event.type === 'error') throw new Error(event.errorCode);
    }
    throw new Error('The answer ended before it was whole');
  }
}
