import { afterEach, describe, expect, it, vi } from 'vitest';

const files = vi.hoisted(() => new Map<string, string>());
vi.mock('fs', async (importOriginal) => {
  const original = await importOriginal<typeof import('fs')>();
  const stand = (path: unknown) => files.get(String(path).split('/').pop() ?? '');
  return {
    ...original,
    existsSync: (path: string) => stand(path) !== undefined || original.existsSync(path),
    readFileSync: (path: string, options: never) => stand(path) ?? original.readFileSync(path, options),
  };
});

import { resetServerMessages, serverMessages } from './server-messages';

const catalog = (messages: object) => JSON.stringify({ notificationChannels: { messages } });

afterEach(() => {
  files.clear();
  resetServerMessages();
});

describe('serverMessages', () => {
  it('fills in values, and never reads a value as a message', () => {
    files.set('en.json', catalog({ hello: "{name} wrote to {'@'}{ place }" }));

    expect(serverMessages('en').t('notificationChannels.messages.hello', { name: '{place}', place: 'x' })).toBe('{place} wrote to @x');
    expect(serverMessages('en').t('notificationChannels.messages.hello', { place: 'x' })).toBe(' wrote to @x');
  });

  it("uses each language's own plural rules, and English ones for English text", () => {
    files.set('en.json', catalog({ books: '{count, plural, one {# book} other {# books}}', only: '{count, plural, one {# day} other {# days}}' }));
    files.set('pl.json', catalog({ books: '{count, plural, one {# książka} few {# książki} many {# książek} other {# książki}}' }));
    const { t } = serverMessages('pl');

    expect([1, 2, 5, 22].map((count) => t('notificationChannels.messages.books', { count }))).toEqual([
      '1 książka',
      '2 książki',
      '5 książek',
      '22 książki',
    ]);
    expect(t('notificationChannels.messages.only', { count: 2 })).toBe('2 days');
  });

  it('gives English for a message that is missing, empty, not text or broken', () => {
    files.set('en.json', catalog({ a: 'A', b: 'B', c: 'C', d: '{count, plural, one {# day} other {# days}}' }));
    files.set('de.json', catalog({ b: ' ', c: { nested: 'x' }, d: '{count, plural, one {# {unit}} other {# {unit}}}' }));
    const { t } = serverMessages('de');

    expect(['a', 'b', 'c'].map((key) => t(`notificationChannels.messages.${key}`))).toEqual(['A', 'B', 'C']);
    expect(t('notificationChannels.messages.d', { count: 1 })).toBe('1 day');
  });

  it('gives English for a language without a catalog, or with one that cannot be read', () => {
    files.set('en.json', catalog({ a: 'A' }));
    files.set('fr.json', '{ not json');

    expect(serverMessages('fr').t('notificationChannels.messages.a')).toBe('A');
  });

  it('knows which keys exist, and does not find what every object has', () => {
    files.set('en.json', catalog({ a: 'A' }));
    files.set('de.json', catalog({}));
    const { has, t } = serverMessages('de');

    expect(has('notificationChannels.messages.a')).toBe(true);
    expect(has('notificationChannels.messages.b')).toBe(false);
    expect(has('notificationChannels.messages')).toBe(false);
    expect(has('notificationChannels.messages.constructor')).toBe(false);
    expect(t('notificationChannels.messages.b')).toBe('notificationChannels.messages.b');
  });

  it('joins a list the way the language does', () => {
    files.set('en.json', catalog({}));

    expect(serverMessages('en').list(['A', 'B', 'C'])).toBe('A, B, and C');
    expect(serverMessages('de').list(['A', 'B', 'C'])).toBe('A, B und C');
    expect(serverMessages('ja').list(['A', 'B'])).toBe('A、B');
  });
});
