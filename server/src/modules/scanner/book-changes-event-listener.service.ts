import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { EventEmitter } from 'node:events';

import { BookChangesService } from '../../common/book-changes/book-changes.service';
import {
  ACHIEVEMENT_EVENT_BOOK_PROGRESS_CHANGED,
  ACHIEVEMENT_EVENT_BOOK_RATING_CHANGED,
  ACHIEVEMENT_EVENT_LIBRARY_CATALOG_CHANGED,
  AUDIOBOOK_PROGRESS_CHANGED_EVENT,
  AchievementEventsService,
} from '../achievement/achievement-events.service';
import {
  READING_ATTEMPT_CHANGED,
  ReadingAttemptEventsService,
  type ReadingAttemptChangedPayload,
} from '../user-book-status/reading-attempt-events.service';

/** Each carries the one reader it concerns. A catalog change is announced to every reader of the library in turn. */
const READER_EVENTS = [
  ACHIEVEMENT_EVENT_BOOK_RATING_CHANGED,
  ACHIEVEMENT_EVENT_BOOK_PROGRESS_CHANGED,
  AUDIOBOOK_PROGRESS_CHANGED_EVENT,
  ACHIEVEMENT_EVENT_LIBRARY_CATALOG_CHANGED,
];

/**
 * Reading, ratings, scans and deletes already raise events of their own. This passes them on as book
 * changes, so whoever keeps something derived from books listens to {@link BookChangesService} alone.
 */
@Injectable()
export class BookChangesEventListener implements OnModuleInit, OnModuleDestroy {
  private stops: (() => void)[] = [];

  constructor(
    private readonly changes: BookChangesService,
    private readonly readingAttempts: ReadingAttemptEventsService,
    private readonly achievements: AchievementEventsService,
  ) {}

  onModuleInit(): void {
    this.stops = [
      this.hear(this.readingAttempts, READING_ATTEMPT_CHANGED, ({ userId }: ReadingAttemptChangedPayload) =>
        this.changes.notify(userId === null ? { everyone: true } : { userId }),
      ),
      ...READER_EVENTS.map((event) => this.hear(this.achievements, event, ({ userId }: { userId: number }) => this.changes.notify({ userId }))),
    ];
  }

  onModuleDestroy(): void {
    for (const stop of this.stops) stop();
    this.stops = [];
  }

  private hear<T>(emitter: EventEmitter, event: string, listener: (payload: T) => void): () => void {
    emitter.on(event, listener);
    return () => emitter.off(event, listener);
  }
}
