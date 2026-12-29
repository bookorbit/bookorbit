import { readFileSync } from 'fs';
import { createRequire } from 'module';
import { join } from 'path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  CHANNEL_EVENTS,
  CHANNEL_REACH,
  CHANNEL_REQUEST_EVENTS,
  CHANNEL_SAMPLES,
  CHANNEL_TEST_EVENT,
  ChannelOnlyEvent,
  SUPPORTED_LOCALES,
  NotificationType,
  channelMessage,
  channelMessagePath,
  cleanChannelFacts,
  hideChannelDetails,
  type ChannelEvent,
  type ChannelFacts,
  type ChannelMessageTools,
  type Locale,
} from '@bookorbit/types';

import { serverMessages } from '../../../common/i18n/server-messages';
import { joinChannelFacts } from './channel-grouping';

const CLIENT = join(__dirname, '../../../../../client');
const SENT = CHANNEL_EVENTS.filter((event) => CHANNEL_REACH[event] !== 'nowhere');

const requestFacts = (index: number): ChannelFacts => ({
  request: { id: 200 + index, status: 'pending', formats: index % 2 ? ['ebook'] : ['ebook', 'audiobook'] },
  book: { title: `The Moonstone ${index}`, author: 'Wilkie Collins' },
  requestedBy: `Maya ${index}`,
  note: 'Not now',
  reason: 'discarded',
  path: `/requests/${200 + index}?tab=all`,
});

/** One of every kind of thing, as its caller gives it. */
function factsFor(event: ChannelEvent, index: number): ChannelFacts {
  if ((CHANNEL_REQUEST_EVENTS as readonly string[]).includes(event)) return requestFacts(index);
  const library = { id: 3, name: 'Comics' };
  const book = { id: index, title: `Book ${index}` };
  const byEvent: Partial<Record<ChannelEvent, ChannelFacts>> = {
    [ChannelOnlyEvent.BooksAdded]: {
      library,
      count: index,
      books: Array.from({ length: Math.min(index, 5) }, (_, n) => ({ id: n + 1, title: `New ${n + 1}`, author: 'Somebody' })),
    },
    [NotificationType.ScanCompleted]: { library, added: index, updated: 2, missing: 0 },
    [NotificationType.ScanFailed]: { library },
    [NotificationType.BooksUnavailable]: { library, count: index },
    [NotificationType.BooksRestored]: { library, count: index },
    [NotificationType.BulkRunCompleted]: { kind: 'book-refresh-metadata', total: index, succeeded: index, failed: 0, skipped: 0 },
    [NotificationType.BulkRunCompletedWithErrors]: { kind: 'book-move', total: 9, succeeded: 7, failed: 2, skipped: 0 },
    [NotificationType.BulkRunFailed]: { kind: 'book-reset-sort-title' },
    [NotificationType.BulkRunInterrupted]: { kind: 'book-story-guide' },
    [NotificationType.StoryGuidesImported]: { total: 8, attached: 5, choose: 1, waiting: 1, refused: 1 },
    [NotificationType.StoryGuidesImportedNeedsReview]: { total: 2, attached: 0, choose: 2 },
    [NotificationType.MigrationCompleted]: { matched: 12, unresolved: 3 },
    [NotificationType.AchievementUnlocked]: { key: 'books_finished_1', name: 'Ink Initiate' },
    [NotificationType.BookDockDigest]: { library: null, filed: index, held: 0 },
    [NotificationType.BookDockDigestNeedsReview]: { library, filed: index, held: 2 },
    [NotificationType.BookDockFinalized]: { succeeded: index, failed: 0 },
    [NotificationType.BookDockFinalizedWithErrors]: { succeeded: index, failed: 2 },
    [NotificationType.BulkRenameCompleted]: { succeeded: index, failed: 0 },
    [NotificationType.BulkRenameFailed]: { moved: true, library, succeeded: index, failed: 2 },
  };
  return byEvent[event] ?? { book, bookId: index, done: index, total: 9, failed: 1 };
}

/** The facts a message for `count` events has in the queue. */
function queued(event: ChannelEvent, count: number): ChannelFacts[] {
  const events = Array.from({ length: count }, (_, n) => [cleanChannelFacts(event, factsFor(event, n + 1))]);
  return events.reduce((facts, later) => joinChannelFacts(event, facts, later));
}

const VARIANTS = [1, 2, 7].map((count) => ({ count, facts: (event: ChannelEvent) => queued(event, count) }));

/** The web's own `t`, set up as `client/src/i18n/index.ts` does. */
async function webMessages(locale: Locale): Promise<ChannelMessageTools> {
  const require = createRequire(join(CLIENT, 'package.json'));
  const { createI18n } = require('vue-i18n') as {
    createI18n: (options: object) => { global: { t: ChannelMessageTools['t']; te: (key: string, locale: string) => boolean } };
  };
  // Not part of the server's build, so the path is only known here.
  const { compileIcuCatalog } = (await import(/* @vite-ignore */ join(CLIENT, 'src/i18n/icu.ts'))) as {
    compileIcuCatalog: (catalog: object, locale: Locale) => object;
  };
  const read = (name: Locale) => compileIcuCatalog(JSON.parse(readFileSync(join(CLIENT, `src/locales/${name}.json`), 'utf8')) as object, name);
  const { global } = createI18n({
    legacy: false,
    locale,
    fallbackLocale: 'en',
    missingWarn: false,
    fallbackWarn: false,
    messages: { en: read('en'), [locale]: read(locale) },
  });
  return {
    t: (key, params) => global.t(key, params ?? {}),
    has: (key) => global.te(key, locale) || global.te(key, 'en'),
    list: (values) => new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(values),
  };
}

describe('the words of a channel message', () => {
  describe.each(SUPPORTED_LOCALES)('in %s', (locale) => {
    let web!: ChannelMessageTools;
    beforeAll(async () => {
      web = await webMessages(locale);
    });

    it('are the same on the server and on the web, for every event', () => {
      const server = serverMessages(locale);
      for (const event of SENT) {
        for (const { count, facts } of VARIANTS) {
          for (const hideDetails of [false, true]) {
            const input = { event, facts: facts(event), count, hideDetails };
            const message = channelMessage(input, server);
            expect(message, `${event} x${count}${hideDetails ? ' hidden' : ''}`).toEqual(channelMessage(input, web));
            for (const text of [message.title, message.summary, message.linkLabel, ...message.lines]) {
              expect(text.trim(), event).not.toBe('');
              // No key, no placeholder and no plural syntax that nobody filled in.
              expect(text, event).not.toMatch(/notificationChannels\.|notifications\.|jobsArea\.|\{|undefined|NaN/);
            }
          }
        }
      }
    });
  });

  it('read well in English for one, two and seven things', () => {
    const { t, has, list } = serverMessages('en');
    const lines = SENT.flatMap((event) =>
      VARIANTS.map(({ count, facts }) => {
        const message = channelMessage({ event, facts: facts(event), count }, { t, has, list });
        return `${event} x${count}: ${[message.title, ...message.lines].join(' / ')} [${message.linkLabel}] (${message.summary})`;
      }),
    );
    expect(lines.join('\n')).toMatchSnapshot();
  });

  it('say what to do for several things as for one', () => {
    const tools = serverMessages('en');
    const last = (event: ChannelEvent, count: number, hideDetails = false) =>
      channelMessage({ event, facts: queued(event, count), count, hideDetails }, tools).lines.at(-1);
    for (const event of [
      NotificationType.BookRequestFailed,
      NotificationType.BookRequestNeedsReview,
      NotificationType.BulkRunFailed,
      NotificationType.BulkRunInterrupted,
    ]) {
      const hint = last(event, 1);
      expect(hint, event).toMatch(/\.$/);
      expect([last(event, 2), last(event, 7), last(event, 7, true)], event).toEqual([hint, hint, hint]);
    }
  });

  it('say nothing of the book or the person when details are hidden', () => {
    const tools = serverMessages('en');
    for (const event of SENT) {
      for (const { count, facts } of VARIANTS) {
        const text = JSON.stringify(channelMessage({ event, facts: facts(event), count, hideDetails: true }, tools));
        expect(text, event).not.toMatch(/Moonstone|Wilkie|Maya|Not now|Book \d|New \d|Somebody/);
      }
    }
    expect(
      channelMessage({ event: ChannelOnlyEvent.BooksAdded, facts: [factsFor(ChannelOnlyEvent.BooksAdded, 3)], count: 1, hideDetails: true }, tools),
    ).toMatchObject({
      title: '3 books added to Comics',
      lines: [],
    });
    expect(hideChannelDetails({ ...requestFacts(1), library: { id: 1, name: 'Comics' } })).toEqual({
      request: { id: 201, status: 'pending', formats: ['ebook'] },
      reason: 'discarded',
      library: { id: 1, name: 'Comics' },
      path: '/requests/201?tab=all',
    });
  });

  it('say no number of new books once one of two messages keeps it to itself', () => {
    const library = { id: 3, name: 'Comics' };
    const counted: ChannelFacts = { library, count: 2, books: [{ title: 'One' }, { title: 'Two' }], path: '/library/3' };
    const uncounted: ChannelFacts = { library, path: '/library/3' };
    const say = (first: ChannelFacts, next: ChannelFacts) => {
      const facts = joinChannelFacts(ChannelOnlyEvent.BooksAdded, [first], [next]);
      const { title, lines } = channelMessage({ event: ChannelOnlyEvent.BooksAdded, facts, count: 2 }, serverMessages('en'));
      return [title, ...lines];
    };
    const nothing = ['New books in Comics'];
    expect([say(uncounted, counted), say(counted, uncounted), say(uncounted, uncounted)]).toEqual([nothing, nothing, nothing]);
    expect(say(counted, counted)[0]).toBe('4 books added to Comics');
  });

  it('never carry what the bell stored as text, however hostile', () => {
    const secret = '/srv/books/secret tk_live_123 https://10.0.0.1/hook smtp://user:pass@mail';
    const hostile = {
      message: secret,
      title: secret,
      error: secret,
      path: `https://evil.example/${secret}`,
      reason: secret,
      kind: secret,
      key: secret,
      succeeded: secret,
      failed: { toString: () => secret },
      library: { id: 'x', name: secret },
      cover: { url: 'file:///etc/passwd' },
      request: { id: '1; drop table', status: secret, formats: [secret] },
      stack: secret,
    } as unknown as ChannelFacts;
    for (const event of SENT) {
      const facts = [cleanChannelFacts(event, hostile)];
      const message = channelMessage({ event, facts, count: 1 }, serverMessages('en'));
      expect(JSON.stringify([facts, message, channelMessagePath(event, facts)]), event).not.toMatch(
        /secret|tk_live|10\.0\.0\.1|smtp|passwd|evil|drop table/,
      );
    }
  });

  it('keep a line break or a control character out of a title', () => {
    const facts = [
      cleanChannelFacts(NotificationType.BookRequestAvailable, { ...requestFacts(1), book: { title: 'One\r\nTwo\u0000\u2028Three', author: null } }),
    ];
    expect(channelMessage({ event: NotificationType.BookRequestAvailable, facts, count: 1 }, serverMessages('en')).title).toBe(
      'One Two Three is ready',
    );
  });

  it('lead to the page of one thing, and to the list for several', () => {
    const paths = (event: ChannelEvent, count: number) =>
      channelMessagePath(event, VARIANTS.find((variant) => variant.count === count)?.facts(event) ?? []);
    expect(paths(NotificationType.BookRequestSubmitted, 1)).toBe('/requests/201?tab=all');
    expect(paths(NotificationType.BookRequestSubmitted, 2)).toBe('/requests?tab=all');
    expect(channelMessagePath(NotificationType.BookRequestSubmitted, [{ path: '/requests/1' }, { path: '/requests/2' }])).toBe('/requests');
    expect(channelMessagePath(NotificationType.ReadAloudReady, [{ path: '/book/1' }, { path: '/book/2' }])).toBe('/');
    expect(channelMessagePath(CHANNEL_TEST_EVENT, [])).toBe('/');
  });

  it('have a test message, a sample, and something for an event of a later version', () => {
    const tools = serverMessages('en');
    expect(channelMessage({ event: CHANNEL_TEST_EVENT, facts: [], count: 1 }, tools)).toMatchObject({
      severity: 'success',
      linkLabel: 'Open BookOrbit',
    });
    expect(channelMessage(CHANNEL_SAMPLES.shared, tools)).toMatchObject({ title: 'Maya asked for a book', linkLabel: 'Open the request' });
    expect(channelMessage(CHANNEL_SAMPLES.personal, tools)).toMatchObject({ title: 'The Moonstone is ready', linkLabel: 'Open the book' });
    expect(channelMessage({ event: 'from_the_future' as ChannelEvent, facts: [], count: 1 }, tools).title).toBe('Something happened in BookOrbit');
  });
});
