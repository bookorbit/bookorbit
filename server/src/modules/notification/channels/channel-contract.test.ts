import {
  CHANNEL_EVENTS,
  CHANNEL_LEVEL_CATEGORIES,
  CHANNEL_OFFERS,
  CHANNEL_PRESETS,
  CHANNEL_REACH,
  CHANNEL_REQUEST_EVENTS,
  ChannelOnlyEvent,
  NOTIFICATION_TYPE_META,
  NotificationLevel,
  NotificationType,
  Permission,
  channelOfferOf,
  channelPresetEvents,
  channelReaches,
  channelWants,
  channelWebhookBody,
  channelWebhookFields,
  channelWebhookType,
  channelPath,
  cleanChannelFacts,
  currentChannelEvents,
  hideChannelDetails,
  mayBeOffered,
  requestEventsForLevel,
  requestLevelOf,
  type ChannelEvents,
  type ChannelFacts,
  type ChannelOffer,
  type ChannelPreset,
} from '@bookorbit/types';

const events = (overrides: Partial<ChannelEvents> = {}): ChannelEvents => ({
  preset: 'custom',
  requestEvents: [],
  levels: {},
  newBooks: 'off',
  ...overrides,
});

describe('what a channel wants', () => {
  it('is nothing it was not told, the opposite of the bell', () => {
    for (const event of CHANNEL_EVENTS) expect([event, channelWants(events(), event)]).toEqual([event, false]);
  });

  it('follows the level: problems, everything, or none', () => {
    const problems = events({ levels: { scanning: NotificationLevel.Problems } });
    expect(channelWants(problems, NotificationType.ScanFailed)).toBe(true);
    expect(channelWants(problems, NotificationType.ScanCompleted)).toBe(false);
    const all = events({ levels: { scanning: NotificationLevel.All } });
    expect(channelWants(all, NotificationType.ScanCompleted)).toBe(true);
    expect(channelWants(events({ levels: { scanning: 'loud' as never } }), NotificationType.ScanFailed)).toBe(false);
  });

  it.each([
    ['requests_and_problems', true, false],
    ['problems', true, false],
    ['everything', true, true],
    ['custom', false, false],
  ] as const)('decides by the preset "%s" about a category a later version adds', (preset, problem, success) => {
    const saved = events({ preset, levels: {} });
    expect(channelWants(saved, NotificationType.ScanFailed)).toBe(problem);
    expect(channelWants(saved, NotificationType.ScanCompleted)).toBe(success);
  });

  it('takes new books from every library, some, or none', () => {
    const facts: ChannelFacts = { library: { id: 3, name: 'Fiction' }, count: 2 };
    expect(channelWants(events({ newBooks: 'all' }), ChannelOnlyEvent.BooksAdded, facts)).toBe(true);
    expect(channelWants(events({ newBooks: [3, 4] }), ChannelOnlyEvent.BooksAdded, facts)).toBe(true);
    expect(channelWants(events({ newBooks: [4] }), ChannelOnlyEvent.BooksAdded, facts)).toBe(false);
    expect(channelWants(events({ newBooks: [4] }), ChannelOnlyEvent.BooksAdded)).toBe(false);
  });

  it('follows a preset as it is today, and not the lists that were saved with it', () => {
    const saved = (preset: ChannelPreset) => events({ preset, requestEvents: [], levels: {}, newBooks: 'off' });
    expect(channelWants(saved('everything'), NotificationType.BookRequestSubmitted)).toBe(true);
    expect(channelWants(saved('everything'), NotificationType.ScanCompleted)).toBe(true);
    expect(channelWants(saved('everything'), ChannelOnlyEvent.BooksAdded)).toBe(true);
    expect(channelWants(saved('problems'), NotificationType.BookRequestSubmitted)).toBe(false);
    expect(channelWants(saved('problems'), NotificationType.BookRequestFailed)).toBe(true);
    expect(channelWants(saved('problems'), NotificationType.ScanFailed)).toBe(true);
    expect(currentChannelEvents(saved('everything'), 'personal')).toEqual(channelPresetEvents('everything', 'personal'));

    const byHand = saved('custom');
    expect(currentChannelEvents(byHand, 'personal')).toBe(byHand);
    for (const event of CHANNEL_EVENTS) expect(channelWants(byHand, event)).toBe(false);
  });

  it('never sends the news that a channel is paused through a channel', () => {
    for (const preset of CHANNEL_PRESETS) {
      expect(channelWants(channelPresetEvents(preset, 'shared'), NotificationType.NotificationChannelPaused)).toBe(false);
    }
  });

  it('starts with requests and problems, without the approvals nobody was asked for', () => {
    const start = channelPresetEvents('requests_and_problems', 'shared');
    expect(start.requestEvents).toEqual(CHANNEL_REQUEST_EVENTS.filter((event) => event !== ChannelOnlyEvent.BookRequestAutoApproved));
    expect(start.levels).not.toHaveProperty('achievements');
    expect(channelPresetEvents('everything', 'shared').requestEvents).toEqual([...CHANNEL_REQUEST_EVENTS]);
  });
});

describe('requests of a reader, as one level', () => {
  it('stands for a fixed list, and is read back from it', () => {
    expect(requestEventsForLevel(NotificationLevel.Problems)).toEqual([
      NotificationType.BookRequestRejected,
      NotificationType.BookRequestNeedsRelease,
      NotificationType.BookRequestNeedsReview,
      NotificationType.BookRequestFailed,
    ]);
    expect(requestEventsForLevel(NotificationLevel.All)).toHaveLength(6);
    for (const level of Object.values(NotificationLevel)) expect(requestLevelOf([...requestEventsForLevel(level)].reverse())).toBe(level);
    expect(requestLevelOf([NotificationType.BookRequestSubmitted])).toBeNull();
  });
});

describe('every bell type', () => {
  it('has a place: in the reach, in the webhook table, and with a category a channel can set', () => {
    for (const type of Object.values(NotificationType)) {
      expect(CHANNEL_REACH).toHaveProperty(type);
      expect(channelWebhookType(type)).toMatch(/^[a-z_]+\.[a-z_]+$/);
      const { category } = NOTIFICATION_TYPE_META[type];
      if (CHANNEL_REACH[type] === 'nowhere' || category === 'bookRequests') continue;
      expect(CHANNEL_LEVEL_CATEGORIES).toContain(category);
      expect(CHANNEL_OFFERS).toContain(channelOfferOf(type));
    }
    expect(channelReaches(NotificationType.AchievementUnlocked, 'shared')).toBe(false);
    expect(channelReaches(NotificationType.AchievementUnlocked, 'personal')).toBe(true);
  });
});

describe('what a reader may be offered', () => {
  const reader = (...permissions: Permission[]) => ({ isSuperuser: false, permissions });

  it('follows their permissions', () => {
    expect(CHANNEL_OFFERS.filter((offer) => mayBeOffered(offer, reader()))).toEqual(['newBooks', 'achievements']);
    expect(mayBeOffered('scanning', reader(Permission.ManageLibraries))).toBe(true);
    expect(CHANNEL_OFFERS.every((offer) => mayBeOffered(offer, { isSuperuser: true, permissions: [] }))).toBe(true);
  });

  it.each<[ChannelOffer, Permission[]]>([
    ['bulkActions', [Permission.LibraryEditMetadata, Permission.LibraryGenerateReadAloud, Permission.LibraryGenerateStoryGuide]],
    ['bulkRename', [Permission.LibraryEditMetadata, Permission.ManageLibraries]],
  ])('takes one of several rights for %s, as those who may start it have', (offer, permissions) => {
    for (const permission of permissions) expect(mayBeOffered(offer, reader(permission))).toBe(true);
    expect(mayBeOffered(offer, reader(Permission.EmailSend))).toBe(false);
  });

  it('leaves requests out for somebody who switched them off', () => {
    const permissions = [Permission.BookRequestAccess];
    expect(mayBeOffered('bookRequests', { isSuperuser: false, permissions })).toBe(true);
    expect(mayBeOffered('bookRequests', { isSuperuser: true, permissions, showBookRequests: false })).toBe(false);
  });
});

describe('the body of a webhook', () => {
  /**
   * PUBLIC CONTRACT. Receivers outside this project are written against these names. A new line
   * or a new field in this snapshot is fine; a changed or missing one breaks them.
   */
  it('keeps its names and fields', () => {
    const table = CHANNEL_EVENTS.map((event) => `${event}: ${channelWebhookType(event)} { ${channelWebhookFields(event).join(', ')} }`);
    expect(table.join('\n')).toMatchSnapshot();
    expect(channelWebhookType('test')).toBe('test');
    expect(channelWebhookType(NotificationType.BulkRenameCompleted, { moved: true })).toBe('books_moved.completed');
  });

  it('has a name of its own for everything', () => {
    const names = CHANNEL_EVENTS.map((event) => channelWebhookType(event));
    expect(new Set(names).size).toBe(names.length);
  });

  it('leaves out what is not known, and what is for BookOrbit only', () => {
    const body = channelWebhookBody(
      NotificationType.ScanCompleted,
      { library: { id: 3, name: 'Fiction' }, added: 2, path: '/library/3', cover: { bookId: 1 } },
      { url: null, timestamp: '2026-12-27T12:00:00Z' },
    );
    expect(body).toEqual({
      type: 'scan.completed',
      timestamp: '2026-12-27T12:00:00Z',
      data: { library: { id: 3, name: 'Fiction' }, added: 2, url: null },
    });
  });
});

describe('what is stored of an event', () => {
  it('is what the event is documented to have, each of the right type', () => {
    const hostile = {
      library: { id: 3, name: 'Fiction\r\nX: 1', path: '/srv/books' },
      added: '5; drop table',
      updated: -1,
      missing: 2,
      note: 'token=abc',
      reason: 'ENOENT: /srv/books',
      path: '//evil.example.com',
      cover: { url: 'file:///etc/passwd' },
    } as unknown as ChannelFacts;
    expect(cleanChannelFacts(NotificationType.ScanCompleted, hostile)).toEqual({ library: { id: 3, name: 'Fiction X: 1' }, missing: 2 });
  });

  it('never holds half of a character, which PostgreSQL refuses', () => {
    const cutInTwo = `${'a'.repeat(998)}📚📚`;
    const facts: ChannelFacts = {
      request: { id: 7, status: 'declined', formats: ['ebook'] },
      note: cutInTwo,
      book: { title: 'Broken \ud83d title' },
      requestedBy: '\udcda',
      cover: { url: 'https://covers.example.com/\ud83d.jpg' },
      path: '/requests/7?q=\ud83d',
    };
    const cleaned = cleanChannelFacts(NotificationType.BookRequestRejected, facts);
    expect(cleaned).toMatchObject({ note: `${'a'.repeat(998)}…`, book: { title: 'Broken \ufffd title' } });
    expect(JSON.stringify(cleaned)).not.toMatch(/\\ud[89a-f]/i);
    expect(cleaned.cover?.url).toBeUndefined();

    const emoji = cleanChannelFacts(NotificationType.BookRequestRejected, { note: '📚'.repeat(600) }).note;
    expect(emoji).toBe(`${'📚'.repeat(499)}…`);
  });

  it('takes a link and a picture address only without control characters', () => {
    expect(channelPath('/requests/7?tab=all')).toBe('/requests/7?tab=all');
    for (const path of ['/a\u0000', '/a\u007f', '/a\ud83d', '/a b', '//evil.example.com', '/\\evil']) expect(channelPath(path), path).toBeUndefined();
    const cover = (url: string) => cleanChannelFacts(NotificationType.BookRequestAvailable, { cover: { url } }).cover?.url;
    expect(cover('https://covers.example.com/a.jpg')).toBe('https://covers.example.com/a.jpg');
    for (const url of ['https://a.example.com/\u0000', 'https://a.example.com/a b', 'ftp://a.example.com/']) expect(cover(url), url).toBeUndefined();
  });

  it('takes a reason only when it is a code', () => {
    const facts = { request: { id: 7, status: 'failed', formats: ['ebook', '../x'] }, reason: 'connect ECONNREFUSED 10.0.0.1' };
    expect(cleanChannelFacts(NotificationType.BookRequestFailed, facts)).toEqual({
      request: { id: 7, status: 'failed', formats: ['ebook'] },
      reason: null,
    });
    expect(cleanChannelFacts(NotificationType.BookRequestFailed, { reason: 'wrong-language' })).toEqual({ reason: 'wrong-language' });
  });

  it('holds nothing of a book or a person once the details are hidden', () => {
    const facts: ChannelFacts = {
      request: { id: 7, status: 'pending', formats: ['ebook'] },
      book: { id: 5, title: 'Dune', author: 'Frank Herbert' },
      books: [{ id: 5, title: 'Dune' }],
      requestedBy: 'Reader',
      note: 'For my holiday',
      library: { id: 3, name: 'Fiction' },
      cover: { bookId: 5, url: 'https://covers.example.com/dune.jpg' },
      count: 2,
      path: '/book/5',
    };
    expect(hideChannelDetails(facts)).toEqual({
      request: { id: 7, status: 'pending', formats: ['ebook'] },
      book: { id: 5 },
      library: { id: 3, name: 'Fiction' },
      count: 2,
      path: '/book/5',
    });
  });
});
