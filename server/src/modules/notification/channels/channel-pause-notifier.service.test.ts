import { NotificationType, Permission, type ChannelErrorCode, type ChannelService } from '@bookorbit/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChannelPauseNotifier } from './channel-pause-notifier.service';

describe('ChannelPauseNotifier', () => {
  const notify = vi.fn();
  const notifier = new ChannelPauseNotifier({ notify } as never);
  const channel = (service: ChannelService, userId: number | null = null) => ({ id: 7, userId, name: 'Family', service });
  const messageOf = async (service: ChannelService, code: ChannelErrorCode): Promise<string> => {
    await notifier.announce(channel(service), code);
    return (notify.mock.lastCall as [{ message: string }])[0].message;
  };

  beforeEach(() => {
    notify.mockReset();
  });

  it('tells the admins of a shared channel, and only its reader of their own', async () => {
    await notifier.announceAll([channel('telegram'), channel('telegram', 5)], 'recipient_refused');

    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        type: NotificationType.NotificationChannelPaused,
        scope: { kind: 'permission', permission: Permission.ManageAppSettings },
        meta: { channelId: 7, channelName: 'Family', service: 'telegram', shared: true, code: 'recipient_refused' },
      }),
    );
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ scope: { kind: 'user', userId: 5 }, actionUrl: '/settings/notifications?tab=channels' }),
    );
  });

  it('says it in the words of the service, and in the common ones where it has none', async () => {
    const words = [
      await messageOf('telegram', 'recipient_refused'),
      await messageOf('email', 'recipient_refused'),
      await messageOf('webhook', 'recipient_refused'),
    ];

    expect(words.every((message) => message.length > 0)).toBe(true);
    expect(new Set(words).size).toBe(3);
    expect(words[0]).toContain('Start');
    const common = await messageOf('webhook', 'timed_out');
    expect(common).not.toBe('');
    expect(await messageOf('telegram', 'timed_out')).toBe(common);
  });

  it('says nothing about a browser its reader signed out of', async () => {
    await notifier.announce(channel('web_push', 5), 'signed_out');
    expect(notify).not.toHaveBeenCalled();
    await notifier.announce(channel('web_push', 5), 'secret_unreadable');
    expect(notify).toHaveBeenCalledOnce();
  });

  it('does not fail with the bell', async () => {
    notify.mockRejectedValue(new Error('offline'));

    await expect(notifier.announce(channel('discord'), 'gone')).resolves.toBeUndefined();
  });
});
