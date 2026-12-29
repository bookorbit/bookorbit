import { ChannelOnlyEvent, NotificationType, Permission, type ChannelEvent, type ChannelFacts } from '@bookorbit/types';

import type { DeliveryAudience } from '../../../db/schema';
import type { ChannelReader } from './channel-reader.repository';
import { ChannelReaders } from './channel-readers.service';

const reader = (overrides: Partial<ChannelReader> = {}): ChannelReader => ({
  id: 7,
  isSuperuser: false,
  permissions: [Permission.NotificationAccess, Permission.BookRequestAccess, Permission.LibraryGenerateStoryGuide],
  showBookRequests: true,
  locale: 'de',
  restricted: false,
  hiddenLibraryIds: [],
  ...overrides,
});
const admin = reader({ isSuperuser: true, permissions: [] });
const holding = (...permissions: Permission[]) => reader({ permissions: [Permission.NotificationAccess, ...permissions] });

function make(account: ChannelReader | null, openBooks: number[] = [], openLibraries: number[] = []) {
  const repository = {
    findOpenLibraries: vi.fn((_: unknown, ids: number[]) => Promise.resolve(new Set(ids.filter((id) => openLibraries.includes(id))))),
    findActive: vi.fn().mockResolvedValue(account ? [account] : []),
    findOpenBooks: vi.fn((_: unknown, ids: number[]) => Promise.resolve(new Set(ids.filter((id) => openBooks.includes(id))))),
  };
  return { readers: new ChannelReaders(repository as never), repository };
}

const approvers: DeliveryAudience = { permission: Permission.ManageBookRequests };

describe('ChannelReaders', () => {
  it.each<[string, ChannelReader | null, ChannelEvent, DeliveryAudience | null, boolean]>([
    ['a reader and their request', reader(), NotificationType.BookRequestAvailable, null, true],
    ['nobody without a working account', null, NotificationType.BookRequestAvailable, null, false],
    ['nobody without notifications', reader({ permissions: [Permission.BookRequestAccess] }), NotificationType.BookRequestAvailable, null, false],
    ['no visitor of a demo', holding(Permission.BookRequestAccess, Permission.DemoRestricted), NotificationType.BookRequestAvailable, null, false],
    ['nobody who cannot ask for books', holding(), NotificationType.BookRequestAvailable, null, false],
    ['nobody who hides requests', reader({ showBookRequests: false }), NotificationType.BookRequestAvailable, null, false],
    ['an approver', holding(Permission.BookRequestAccess, Permission.ManageBookRequests), NotificationType.BookRequestSubmitted, approvers, true],
    ['a former approver not', reader(), NotificationType.BookRequestSubmitted, approvers, false],
    ['an admin, who holds everything', admin, NotificationType.BookRequestSubmitted, approvers, true],
    ['a reader and a scan not', reader(), NotificationType.ScanFailed, { libraryId: 3 }, false],
    ['a library manager and a scan', holding(Permission.ManageLibraries), NotificationType.ScanFailed, { libraryId: 3 }, true],
    ['a reader and new books', reader(), ChannelOnlyEvent.BooksAdded, { libraryId: 3 }, true],
    ['nobody who hides the library', reader({ hiddenLibraryIds: [3] }), ChannelOnlyEvent.BooksAdded, { libraryId: 3 }, false],
    [
      'a manager of the library they hide, once its scan fails',
      reader({ ...admin, hiddenLibraryIds: [3] }),
      NotificationType.ScanFailed,
      { libraryId: 3 },
      true,
    ],
    ['a reader and a request that nobody had to decide on not', reader(), ChannelOnlyEvent.BookRequestAutoApproved, approvers, false],
    ['nobody of what stays in the bell', admin, NotificationType.NotificationChannelPaused, null, false],
  ])('tells %s', async (_, account, event, audience, expected) => {
    const { readers, repository } = make(account);
    const allowed = await readers.whoMayHear([7], event, audience);
    expect(allowed.has(7)).toBe(expected);
    expect(repository.findActive).toHaveBeenCalledExactlyOnceWith([7], audience && 'libraryId' in audience ? 3 : undefined);
  });

  describe('before sending', () => {
    const recheck = (made: ReturnType<typeof make>, event: ChannelEvent, facts: ChannelFacts[], audience: DeliveryAudience | null = null) =>
      made.readers.recheck(7, { event, facts, count: facts.length, audience });
    const guide = (id: number): ChannelFacts => ({ book: { id, title: `Book ${id}` }, cover: { bookId: id }, path: `/book/${id}` });

    it('gives the message back with its reader as they are now', async () => {
      const made = make(reader(), [5]);
      await expect(recheck(made, NotificationType.StoryGuideReady, [guide(5)])).resolves.toEqual({
        reader: expect.objectContaining({ locale: 'de' }),
        facts: [guide(5)],
        count: 1,
      });
    });

    it('withdraws it from somebody who may not hear of it any more', async () => {
      const made = make(reader(), [5]);
      const facts = [{ request: { id: 1, status: 'pending', formats: [] } }] as unknown as ChannelFacts[];
      await expect(recheck(made, NotificationType.BookRequestSubmitted, facts, approvers)).resolves.toBeNull();
      expect(made.repository.findOpenBooks).not.toHaveBeenCalled();
    });

    it('takes a book out that the reader cannot open any more, and the message when nothing is left', async () => {
      await expect(recheck(make(reader(), [5]), NotificationType.StoryGuideReady, [guide(4), guide(5), guide(6)])).resolves.toMatchObject({
        facts: [guide(5)],
        count: 1,
      });
      await expect(recheck(make(reader()), NotificationType.StoryGuideReady, [guide(4)])).resolves.toBeNull();
      // Also when the details were hidden: a link is one as well.
      await expect(recheck(make(reader()), NotificationType.StoryGuideReady, [{ path: '/book/4' }])).resolves.toBeNull();
    });

    it('keeps a request, whose title the reader knows, without the link to the book and its picture', async () => {
      const facts = {
        request: { id: 1, status: 'available', formats: ['ebook'] },
        book: { title: 'Dune' },
        cover: { bookId: 4, url: 'https://covers.example.com/1.jpg' },
        requestedBy: 'Maya',
        path: '/book/4',
      } as ChannelFacts;
      const result = await recheck(make(reader()), NotificationType.BookRequestAvailable, [facts]);
      expect(result?.facts).toEqual([
        { request: facts.request, book: facts.book, cover: { url: 'https://covers.example.com/1.jpg' }, path: '/requests' },
      ]);
    });

    it('leaves the picture of a book out that landed where the reader cannot look, although nothing links to it', async () => {
      const facts = {
        request: { id: 1, status: 'available', formats: ['ebook'] },
        book: { title: 'Dune' },
        cover: { bookId: 4 },
        path: '/requests',
      } as ChannelFacts;
      const result = await recheck(make(reader()), NotificationType.BookRequestAvailable, [facts]);
      expect(result?.facts).toEqual([{ request: facts.request, book: facts.book, path: '/requests' }]);
    });

    it('sends the number alone when the five that have a name are closed, and others are left', async () => {
      const facts = [1, 2, 3, 4, 5].map(guide);
      const recheckOf = (count: number, open: number[]) =>
        make(reader(), open).readers.recheck(7, { event: NotificationType.StoryGuideReady, facts, count, audience: null });
      await expect(recheckOf(8, [])).resolves.toMatchObject({ facts: [{}], count: 3 });
      await expect(recheckOf(8, [2])).resolves.toMatchObject({ facts: [guide(2)], count: 4 });
      await expect(recheckOf(5, [])).resolves.toBeNull();
    });

    it('does not name a library the reader cannot open any more, unless its audience says who may hear of it', async () => {
      const digest = (id: number): ChannelFacts => ({ library: { id, name: `Library ${id}` }, filed: 2, path: `/library/${id}` });
      const account = reader({ permissions: [Permission.NotificationAccess, Permission.BookDockAccess, Permission.ManageBookDock] });
      const made = make(account, [], [3]);
      await expect(recheck(made, NotificationType.BookDockDigest, [digest(3), digest(4)])).resolves.toMatchObject({
        facts: [digest(3), { filed: 2, path: '/' }],
        count: 2,
      });
      const audience: DeliveryAudience = { permission: Permission.ManageBookDock };
      await expect(recheck(made, NotificationType.BookDockDigest, [digest(4)], audience)).resolves.toMatchObject({ facts: [digest(4)] });
    });

    describe('about new books', () => {
      const added: ChannelFacts = {
        library: { id: 3, name: 'Fiction' },
        count: 12,
        books: [4, 5].map((id) => ({ id, title: `Book ${id}` })),
        path: '/library/3',
      };
      const audience: DeliveryAudience = { libraryId: 3 };

      it('leaves out the titles that are closed by now, and keeps the number', async () => {
        const made = make(reader(), [5]);
        await expect(recheck(made, ChannelOnlyEvent.BooksAdded, [added], audience)).resolves.toMatchObject({
          facts: [{ ...added, books: [{ id: 5, title: 'Book 5' }] }],
          count: 1,
        });
        expect(made.repository.findOpenBooks).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 7 }), [4, 5]);
      });

      it('names no number and no title to somebody whose books were restricted in between', async () => {
        const result = await recheck(make(reader({ restricted: true }), [4, 5]), ChannelOnlyEvent.BooksAdded, [added], audience);
        expect(result?.facts).toEqual([{ library: added.library, path: added.path }]);
      });

      it('is withdrawn once the reader hides the library', async () => {
        await expect(recheck(make(reader({ hiddenLibraryIds: [3] }), [4, 5]), ChannelOnlyEvent.BooksAdded, [added], audience)).resolves.toBeNull();
      });
    });

    it('asks once for all the books of a message', async () => {
      const made = make(reader(), [4, 5]);
      await recheck(made, NotificationType.StoryGuideReady, [guide(4), guide(5), guide(4)]);
      expect(made.repository.findOpenBooks).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 7 }), [4, 5]);
    });
  });
});
