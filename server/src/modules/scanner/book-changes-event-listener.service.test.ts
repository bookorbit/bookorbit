import { BookChangesService } from '../../common/book-changes/book-changes.service';
import {
  ACHIEVEMENT_EVENT_BOOK_PROGRESS_CHANGED,
  ACHIEVEMENT_EVENT_BOOK_RATING_CHANGED,
  ACHIEVEMENT_EVENT_LIBRARY_CATALOG_CHANGED,
  AUDIOBOOK_PROGRESS_CHANGED_EVENT,
  AchievementEventsService,
} from '../achievement/achievement-events.service';
import { ReadingAttemptEventsService } from '../user-book-status/reading-attempt-events.service';
import { BookChangesEventListener } from './book-changes-event-listener.service';

function setup() {
  const changes = new BookChangesService();
  const heard = vi.fn();
  changes.listen(heard);
  const readingAttempts = new ReadingAttemptEventsService();
  const achievements = new AchievementEventsService();
  const listener = new BookChangesEventListener(changes, readingAttempts, achievements);
  listener.onModuleInit();
  return { listener, heard, readingAttempts, achievements };
}

describe('BookChangesEventListener', () => {
  it('passes one reader’s events on as that reader’s changes', () => {
    const { heard, readingAttempts, achievements } = setup();

    readingAttempts.notifyChanged(3);
    achievements.emit(ACHIEVEMENT_EVENT_BOOK_RATING_CHANGED, { userId: 4, bookIds: [1], rating: 5 });
    achievements.emit(ACHIEVEMENT_EVENT_BOOK_PROGRESS_CHANGED, { userId: 5, bookId: 1, progress: 10, source: 'koreader' });
    achievements.emit(AUDIOBOOK_PROGRESS_CHANGED_EVENT, { userId: 6, bookId: 1 });
    achievements.emit(ACHIEVEMENT_EVENT_LIBRARY_CATALOG_CHANGED, { userId: 8, libraryId: 7 });

    expect(heard.mock.calls).toEqual([[{ userId: 3 }], [{ userId: 4 }], [{ userId: 5 }], [{ userId: 6 }], [{ userId: 8 }]]);
  });

  it('passes a reading change that names nobody on to everyone', () => {
    const { heard, readingAttempts } = setup();

    readingAttempts.notifyChanged(null);

    expect(heard).toHaveBeenCalledExactlyOnceWith({ everyone: true });
  });

  it('stops hearing on shutdown', () => {
    const { listener, heard, readingAttempts, achievements } = setup();

    listener.onModuleDestroy();
    readingAttempts.notifyChanged(3);
    achievements.emit(AUDIOBOOK_PROGRESS_CHANGED_EVENT, { userId: 6, bookId: 1 });

    expect(heard).not.toHaveBeenCalled();
  });
});
