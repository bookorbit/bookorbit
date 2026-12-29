import { Permission } from '@bookorbit/types';

import type { NotificationChannelRow } from '../../../db/schema';
import { ChannelDestinations } from './channel-destinations.service';
import type { OpenedSecrets } from './channel-secrets.service';

const adapter = {
  service: 'ntfy',
  sharing: {
    join: (shared: { config: object; secrets: object }, own: { config: object }) => ({
      config: { ...shared.config, ...own.config },
      secrets: shared.secrets,
    }),
  },
};
const reader = { isSuperuser: false, permissions: [Permission.NotificationAccess] };
const channel = (overrides: Partial<NotificationChannelRow> = {}) =>
  ({ id: 1, userId: null, service: 'ntfy', config: { topic: 'books' }, secretsEnc: 'sealed', ...overrides }) as NotificationChannelRow;

function make(opened: OpenedSecrets = { values: { token: 'tk_abc' } }, shared?: NotificationChannelRow) {
  const registry = { find: vi.fn((service: string) => (service === 'ntfy' || service === 'web_push' ? { ...adapter, service } : undefined)) };
  const store = { open: vi.fn().mockResolvedValue(opened), seal: vi.fn().mockResolvedValue('sealed') };
  const channels = { findOne: vi.fn().mockResolvedValue(shared) };
  const auth = { findSessionsForDeviceAlerts: vi.fn((_userId: number, ids: number[]) => Promise.resolve(new Set(ids.filter((id) => id < 100)))) };
  return { destinations: new ChannelDestinations(registry as never, store as never, channels as never, auth as never), store, channels, auth };
}

describe('ChannelDestinations', () => {
  it('puts the settings, the secrets and what may be called together', async () => {
    const { destinations } = make();
    await expect(destinations.resolve(channel(), null)).resolves.toEqual({
      adapter,
      target: { config: { topic: 'books' }, secrets: { token: 'tk_abc' }, allowPrivate: true },
    });
  });

  it.each([
    ['a reader', reader, false],
    ['somebody who manages the server', { ...reader, permissions: [Permission.ManageAppSettings] }, true],
    ['an admin', { isSuperuser: true, permissions: [] }, true],
  ])('lets the own address of %s lead into the home network: %s', async (_, owner, allowPrivate) => {
    const { destinations } = make();
    await expect(destinations.resolve(channel({ userId: 7 }), owner)).resolves.toMatchObject({ target: { allowPrivate } });
  });

  describe('to a browser', () => {
    const browser = (id: number, sessionId: number | null) => channel({ id, userId: 7, service: 'web_push', sessionId });

    it('sends while its reader is signed in there', async () => {
      const { destinations, auth } = make();
      await expect(destinations.resolve(browser(1, 5), reader)).resolves.toMatchObject({ target: { secrets: { token: 'tk_abc' } } });
      expect(auth.findSessionsForDeviceAlerts).toHaveBeenCalledWith(7, [5]);
    });

    it.each([
      ['has ended', 500],
      ['was deleted', null],
    ])('stops, and does not even open the secrets, when that sign-in %s', async (_, sessionId) => {
      const { destinations, store } = make();
      await expect(destinations.resolve(browser(1, sessionId), reader)).resolves.toEqual({ unusable: { kind: 'pause', code: 'signed_out' } });
      expect(store.open).not.toHaveBeenCalled();
    });

    it('asks once for all browsers of a reader, and never about anything else', async () => {
      const { destinations, auth } = make();
      const rows = [channel({ id: 1, userId: 7 }), browser(2, 5), browser(3, 500), browser(4, null)];
      await expect(destinations.findSignedOut(rows)).resolves.toEqual([rows[2], rows[3]]);
      expect(auth.findSessionsForDeviceAlerts).toHaveBeenCalledExactlyOnceWith(7, [5, 500]);
      await expect(destinations.findSignedOut([rows[0]])).resolves.toEqual([]);
      expect(auth.findSessionsForDeviceAlerts).toHaveBeenCalledOnce();
    });
  });

  describe('through a shared channel', () => {
    const shared = channel({ id: 3, openToReaders: true, config: { server: 'http://10.0.0.5', topic: 'admins' } });
    const own = channel({ id: 9, userId: 7, usesShared: true, baseChannelId: 3, config: { topic: 'maya' }, secretsEnc: null });

    it('sends the reader’s part to the address of the shared one, wherever that is', async () => {
      const { destinations, channels } = make(undefined, shared);
      await expect(destinations.resolve(own, reader)).resolves.toMatchObject({
        target: { config: { server: 'http://10.0.0.5', topic: 'maya' }, secrets: { token: 'tk_abc' }, allowPrivate: true },
      });
      expect(channels.findOne).toHaveBeenCalledWith(null, 3);
    });

    it.each([
      ['closed', { ...shared, openToReaders: false }, own],
      ['of another service', { ...shared, service: 'webhook' as const }, own],
      ['gone', undefined, own],
      ['deleted', shared, { ...own, baseChannelId: null }],
    ])('pauses when that one is %s', async (_, base, channelOfReader) => {
      const { destinations } = make(undefined, base);
      await expect(destinations.resolve(channelOfReader, reader)).resolves.toEqual({ unusable: { kind: 'pause', code: 'base_unavailable' } });
    });

    it('waits for an admin when the secrets of the shared one cannot be read', async () => {
      const made = make({ unreadable: 'wrong_key' }, shared);
      // Its own part has none to read.
      made.store.open.mockResolvedValueOnce({ values: {} });
      await expect(made.destinations.resolve(own, reader)).resolves.toEqual({ unusable: { kind: 'retry', code: 'base_unavailable' } });
    });
  });

  it('pauses a channel whose secrets were lost, and tries again when only the key could not be read', async () => {
    const [lost, noKey] = [make({ unreadable: 'wrong_key' }).destinations, make({ unreadable: 'no_key' }).destinations];
    await expect(lost.resolve(channel(), null)).resolves.toEqual({ unusable: { kind: 'pause', code: 'secret_unreadable' } });
    await expect(noKey.resolve(channel(), null)).resolves.toEqual({ unusable: { kind: 'retry', code: 'secret_unreadable' } });
    // Whoever edits the channel enters them again in both cases.
    for (const destinations of [lost, noKey]) await expect(destinations.saved(channel())).resolves.toMatchObject({ secrets: null });
  });

  it('waits for a service this version does not know', async () => {
    await expect(make().destinations.resolve(channel({ service: 'telegram' }), null)).resolves.toEqual({
      unusable: { kind: 'retry', code: 'unreachable' },
    });
  });

  it('stores nothing, and needs no key, when there is no secret', async () => {
    const { destinations, store } = make();
    await expect(destinations.seal({})).resolves.toBeNull();
    await expect(destinations.seal({ token: undefined })).resolves.toBeNull();
    expect(store.seal).not.toHaveBeenCalled();
    await expect(destinations.seal({ token: 'tk_abc' })).resolves.toBe('sealed');
  });
});
