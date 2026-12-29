import { ChannelOnlyEvent, NotificationType, Permission } from '@bookorbit/types';

import { BookRequestNotifier, requestLink } from './book-request-notifier.service';

function makeNotifier(
  interested: number[] = [3, 4],
  reachers: number[] = interested,
  libraryId: number | null = 5,
  restricted: number[] = [],
  exempt: number[] = [],
) {
  const notifications = { notify: vi.fn().mockResolvedValue(undefined), tellChannels: vi.fn() };
  const newBooks = { requestArrived: vi.fn() };
  const repo = {
    findInterestedUserIds: vi.fn().mockResolvedValue(interested),
    findBookLibraryId: vi.fn().mockResolvedValue(libraryId),
    findAnnounced: vi.fn().mockResolvedValue({
      id: 7,
      status: 'failed',
      mediaKind: 'audiobook',
      title: 'Dune',
      authors: ['Frank Herbert', 'Brian Herbert'],
      coverUrl: 'https://covers.example.com/dune.jpg',
      requesterName: 'Reader',
    }),
  };
  const libraries = { findUserIdsWithAccess: vi.fn().mockResolvedValue(new Set(reachers)) };
  const contentFilters = {
    hasAnyContentFilters: vi.fn().mockResolvedValue(new Set(restricted)),
    findExemptUserIds: vi.fn().mockResolvedValue(new Set(exempt)),
  };
  return {
    notifier: new BookRequestNotifier(notifications as never, repo as never, libraries as never, contentFilters as never, newBooks as never),
    notifications,
    newBooks,
    repo,
    libraries,
    contentFilters,
  };
}

const payload = { title: 'Book request download failed', message: '"Dune": the tracker went away', meta: { requestId: 7 } };

const available = { title: 'Your requested book is available', message: '"Dune" is ready', meta: { requestId: 7 } };

/** The link the bell gives one person. */
const linkFor = ({ notify }: { notify: ReturnType<typeof vi.fn> }, userId: number) => {
  const [[sent]] = notify.mock.calls;
  return sent.actionUrlFor?.get(userId) ?? sent.actionUrl;
};

describe('BookRequestNotifier.notifyResponsible', () => {
  it('tells the approvers about an ordinary request', async () => {
    const { notifier, notifications } = makeNotifier();

    await notifier.notifyResponsible({ id: 7, selfServe: false }, NotificationType.BookRequestFailed, payload);

    expect(notifications.notify).toHaveBeenCalledWith(
      expect.objectContaining({ scope: { kind: 'permission', permission: Permission.ManageBookRequests } }),
    );
  });

  /**
   * A self-serve row was deliberately kept out of the moderation queue on the way in. Telling every
   * approver when it goes wrong would put it back there, about work only its owner can act on.
   */
  it('tells the owner, and not the approvers, about a self-serve request', async () => {
    const { notifier, notifications } = makeNotifier([3]);

    await notifier.notifyResponsible({ id: 7, selfServe: true }, NotificationType.BookRequestFailed, payload);

    expect(notifications.notify).toHaveBeenCalledTimes(1);
    expect(notifications.notify).toHaveBeenCalledWith(expect.objectContaining({ scope: { kind: 'users', userIds: [3] } }));
  });

  it('reaches every subscriber of a self-serve request, not only its creator', async () => {
    const { notifier, notifications } = makeNotifier([3, 4]);

    await notifier.notifyResponsible({ id: 7, selfServe: true }, NotificationType.BookRequestNeedsReview, payload);

    expect(notifications.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ scope: { kind: 'users', userIds: [3, 4] } }));
  });
});

/**
 * Where a request files is allowed to be a library the requester cannot read; saying so with a
 * link that answers 403 is not. Both halves are asserted in one place because the two paths that
 * announce a filed book - automatic import and closing by hand - go through this method.
 */
describe('BookRequestNotifier.notifyBookAvailable', () => {
  it('links straight to the book for a recipient who can open it', async () => {
    const { notifier, notifications } = makeNotifier([3], [3]);

    await notifier.notifyBookAvailable(7, 42, available);

    expect(notifications.notify).toHaveBeenCalledTimes(1);
    expect(linkFor(notifications, 3)).toBe('/book/42');
  });

  it('sends a recipient who cannot reach the destination to their request list instead', async () => {
    const { notifier, notifications } = makeNotifier([3, 4], [3]);

    await notifier.notifyBookAvailable(7, 42, available);

    expect(notifications.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ scope: { kind: 'users', userIds: [3, 4] } }));
    expect(linkFor(notifications, 3)).toBe('/book/42');
    expect(linkFor(notifications, 4)).toBe('/requests');
  });

  it('sends everyone to the request list when nothing was filed as a book', async () => {
    const { notifier, notifications, libraries } = makeNotifier([3, 4]);

    await notifier.notifyBookAvailable(7, null, available);

    expect(libraries.findUserIdsWithAccess).not.toHaveBeenCalled();
    expect(notifications.notify).toHaveBeenCalledTimes(1);
    expect(linkFor(notifications, 3)).toBe('/requests');
    expect(linkFor(notifications, 4)).toBe('/requests');
  });

  /** A book row with no library is a row nothing can be opened through, so nobody gets its link. */
  it('sends everyone to the request list when the book names no library', async () => {
    const { notifier, notifications } = makeNotifier([3], [3], null);

    await notifier.notifyBookAvailable(7, 42, available);

    expect(linkFor(notifications, 3)).toBe('/requests');
  });
});

describe('BookRequestNotifier.notifyBookAvailable content restrictions', () => {
  it('sends a restricted recipient to their request list, not to a book their rules hide', async () => {
    const { notifier, notifications } = makeNotifier([3], [3], 5, [3], []);

    await notifier.notifyBookAvailable(7, 55, payload);

    expect(linkFor(notifications, 3)).toBe('/requests');
  });

  it('links a restricted recipient straight to the book when they are exempt for their own requests', async () => {
    const { notifier, notifications } = makeNotifier([3], [3], 5, [3], [3]);

    await notifier.notifyBookAvailable(7, 55, payload);

    expect(linkFor(notifications, 3)).toBe('/book/55');
  });
});

describe('BookRequestNotifier for notification channels', () => {
  it('describes the request once, however many people hear of it', async () => {
    const { notifier, notifications, repo } = makeNotifier([3, 4, 5]);

    await notifier.notifyInterested(7, NotificationType.BookRequestApproved, { ...payload, actionUrl: '/requests' });

    expect(repo.findAnnounced).toHaveBeenCalledExactlyOnceWith(7);
    expect(notifications.notify).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        actionUrl: '/requests',
        sharedActionUrl: '/requests/7?tab=all',
        facts: {
          request: { id: 7, status: 'failed', formats: ['audiobook'] },
          book: { title: 'Dune', author: 'Frank Herbert, Brian Herbert' },
          requestedBy: 'Reader',
          cover: { url: 'https://covers.example.com/dune.jpg' },
        },
      }),
    );
  });

  it('links a shared channel to the book that landed, and to the request when none did', async () => {
    const filed = makeNotifier([3], []);
    await filed.notifier.notifyBookAvailable(7, 42, available);
    expect(filed.notifications.notify.mock.calls[0][0]).toMatchObject({ sharedActionUrl: '/book/42', facts: { cover: { bookId: 42 } } });

    const closed = makeNotifier([3]);
    await closed.notifier.notifyBookAvailable(7, null, available);
    expect(closed.notifications.notify.mock.calls[0][0]).toMatchObject({ sharedActionUrl: '/requests/7?tab=all' });
  });

  it('says both formats for a pair, and passes a note and a stable reason on', async () => {
    const { notifier, notifications } = makeNotifier();

    await notifier.notifyApprovers(NotificationType.BookRequestNeedsReview, {
      ...payload,
      meta: { requestId: 7, bothFormats: true, note: 'In German, please', reviewCode: 'wrong-language' },
    });

    expect(notifications.notify.mock.calls[0][0].facts).toMatchObject({
      request: { formats: ['ebook', 'audiobook'] },
      note: 'In German, please',
      reason: 'wrong-language',
    });
  });

  it('still tells everybody when the request cannot be read again', async () => {
    const { notifier, notifications, repo } = makeNotifier([3]);
    repo.findAnnounced.mockRejectedValue(new Error('database away'));

    await notifier.notifyInterested(7, NotificationType.BookRequestApproved, payload);

    expect(notifications.notify).toHaveBeenCalledTimes(1);
    expect(notifications.notify.mock.calls[0][0]).not.toHaveProperty('facts');
  });
});

describe('BookRequestNotifier for a request nobody has to decide on', () => {
  const asked = { requesterId: 3, bothFormats: false };

  it('tells the channels of whoever manages requests, and nobody through the bell', async () => {
    const { notifier, notifications } = makeNotifier();

    await notifier.announceAutoApproved(7, asked);

    expect(notifications.notify).not.toHaveBeenCalled();
    expect(notifications.tellChannels).toHaveBeenCalledExactlyOnceWith(ChannelOnlyEvent.BookRequestAutoApproved, {
      scope: { kind: 'permission', permission: Permission.ManageBookRequests },
      actionUrl: '/requests/7?tab=all',
      causedByUserId: 3,
      facts: {
        request: { id: 7, status: 'failed', formats: ['audiobook'] },
        book: { title: 'Dune', author: 'Frank Herbert, Brian Herbert' },
        requestedBy: 'Reader',
        cover: { url: 'https://covers.example.com/dune.jpg' },
      },
    });
  });

  it('says both formats for a pair, and goes out without details when they cannot be read', async () => {
    const { notifier, notifications, repo } = makeNotifier();
    await notifier.announceAutoApproved(7, { ...asked, bothFormats: true });
    expect(notifications.tellChannels.mock.calls[0][1].facts.request.formats).toEqual(['ebook', 'audiobook']);

    repo.findAnnounced.mockRejectedValue(new Error('database away'));
    await expect(notifier.announceAutoApproved(7, asked)).resolves.toBeUndefined();
    expect(notifications.tellChannels.mock.calls[1][1]).not.toHaveProperty('facts');
  });
});

describe('BookRequestNotifier and the message about new books', () => {
  it('says who hears of the book as the one they asked for', async () => {
    const landed = makeNotifier([3, 4], []);
    await landed.notifier.notifyBookAvailable(7, 42, available);
    expect(landed.newBooks.requestArrived).toHaveBeenCalledExactlyOnceWith(42, [3, 4]);

    const closed = makeNotifier([3]);
    await closed.notifier.notifyBookAvailable(7, null, available);
    expect(closed.newBooks.requestArrived).not.toHaveBeenCalled();
  });
});

describe('requestLink', () => {
  it('opens the request over the list it sits in for whoever is told', () => {
    expect(requestLink(7, false)).toBe('/requests/7?tab=all');
    expect(requestLink(7, true)).toBe('/requests/7?tab=mine');
  });
});
