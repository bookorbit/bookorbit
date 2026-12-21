import { EMPTY_CONTENT_FILTER_RULES } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { ReadingAttemptEventsService } from '../user-book-status/reading-attempt-events.service';
import { DashboardRecapService } from './dashboard-recap.service';

const user = { id: 42, isSuperuser: false, settings: {}, permissions: [], contentFilters: EMPTY_CONTENT_FILTER_RULES } as unknown as RequestUser;
const position = {
  bookId: 1,
  fileId: 10,
  absolutePath: '/library/book.epub',
  cfi: 'epubcfi(/6/8!/4/2)',
  xpointer: null,
  lastReadAt: new Date('2026-12-09T10:00:00Z'),
};
const chapter = (href: string) => ({ chapterIndex: 0, href, text: 'A sentence of the story. '.repeat(100) });

function makeService() {
  const repository = {
    getLatestReadingPosition: vi.fn().mockResolvedValue(position),
    getBooks: vi.fn().mockResolvedValue(new Map([[1, { book: { bookId: 1, title: 'Book' }, progress: 40 }]])),
  };
  const bookWidgets = { timeLeftByBook: vi.fn().mockResolvedValue(new Map([[1, 600]])) };
  const readingHelp = {
    isOn: vi.fn().mockResolvedValue(true),
    answer: vi.fn().mockResolvedValue([{ type: 'done', text: 'Harry hears a snake.', cached: false, careful: false }]),
  };
  const positions = { textBefore: vi.fn().mockResolvedValue([chapter('11.xhtml'), chapter('12.xhtml')]) };
  const epubs = { chapterTitleForFile: vi.fn((_path: string, href: string) => Promise.resolve(`Chapter ${parseInt(href, 10)}`)) };
  const service = new DashboardRecapService(
    repository as never,
    bookWidgets as never,
    readingHelp as never,
    positions as never,
    epubs as never,
    { findAccessibleLibraryIds: vi.fn().mockResolvedValue([1]) } as never,
    new ReadingAttemptEventsService(),
    { versionsFor: vi.fn().mockResolvedValue(new Map()) } as never,
  );
  return { service, repository, readingHelp, positions };
}

describe('DashboardRecapService', () => {
  it('writes one line for each chapter up to the page', async () => {
    const { service, positions, readingHelp } = makeService();

    const recap = await service.getWhereWereWe(user, 'en');

    expect(positions.textBefore).toHaveBeenCalledWith(expect.objectContaining({ bookFileId: 10, cfi: position.cfi, xpointer: null, chapters: 3 }));
    expect(readingHelp.answer).toHaveBeenCalledWith(
      user,
      expect.objectContaining({ kind: 'recap-beat', fileId: 10, language: 'en' }),
      expect.anything(),
    );
    expect(recap).toEqual({
      status: 'ready',
      book: { bookId: 1, title: 'Book', progress: 40, secondsLeft: 600 },
      lastReadAt: '2026-12-09T10:00:00.000Z',
      beats: [
        { chapterTitle: 'Chapter 11', chapterNumber: 11, text: 'Harry hears a snake' },
        { chapterTitle: 'Chapter 12', chapterNumber: 12, text: 'Harry hears a snake' },
      ],
    });
  });

  it('keeps a recap while the reader stays on the same page', async () => {
    const { service, repository, readingHelp } = makeService();

    await service.getWhereWereWe(user, 'en');
    await service.getWhereWereWe(user, 'en');
    expect(readingHelp.answer).toHaveBeenCalledTimes(2);

    repository.getLatestReadingPosition.mockResolvedValue({ ...position, cfi: 'epubcfi(/6/10!/4/2)' });
    await service.getWhereWereWe(user, 'en');
    expect(readingHelp.answer).toHaveBeenCalledTimes(4);
  });

  it('says it is being written when the answer takes longer than the page should wait', async () => {
    const { service, readingHelp } = makeService();
    let finish: (events: unknown[]) => void = () => undefined;
    readingHelp.answer.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    vi.useFakeTimers();

    try {
      const pending = service.getWhereWereWe(user, 'en');
      await vi.advanceTimersByTimeAsync(1_300);
      await expect(pending).resolves.toMatchObject({ status: 'writing', beats: [] });
    } finally {
      vi.useRealTimers();
      finish([]);
    }
  });

  it('never asks the model when reading help is off', async () => {
    const { service, readingHelp } = makeService();
    readingHelp.isOn.mockResolvedValue(false);

    await expect(service.getWhereWereWe(user, 'en')).resolves.toMatchObject({ status: 'off', book: { bookId: 1 } });
    expect(readingHelp.answer).not.toHaveBeenCalled();
  });

  it('is unavailable without asking again at once when the place is lost or the answer fails', async () => {
    const lost = makeService();
    lost.positions.textBefore.mockResolvedValue(null);
    await expect(lost.service.getWhereWereWe(user, 'en')).resolves.toMatchObject({ status: 'unavailable', beats: [] });
    expect(lost.readingHelp.answer).not.toHaveBeenCalled();

    const failing = makeService();
    failing.readingHelp.answer.mockResolvedValue([{ type: 'error', errorCode: 'READING_HELP_BUDGET', message: '' }]);
    await expect(failing.service.getWhereWereWe(user, 'en')).resolves.toMatchObject({ status: 'unavailable' });
    const asked = failing.readingHelp.answer.mock.calls.length;
    await failing.service.getWhereWereWe(user, 'en');
    expect(failing.readingHelp.answer).toHaveBeenCalledTimes(asked);
  });

  it('has nothing to recall with no book open', async () => {
    const { service, repository } = makeService();
    repository.getLatestReadingPosition.mockResolvedValue(null);

    await expect(service.getWhereWereWe(user, 'en')).resolves.toEqual({ status: 'unavailable', book: null, lastReadAt: null, beats: [] });
  });
});
