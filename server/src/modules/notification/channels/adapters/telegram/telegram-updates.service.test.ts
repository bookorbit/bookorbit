import { Logger } from '@nestjs/common';

import { FakeTelegram } from '../../testing/fake-telegram';
import { TelegramUpdates } from './telegram-updates.service';

const bot = { botId: '123456', token: '123456:token-part' };

interface Code {
  id: number;
  userId: number;
  channelId: number;
  botId: string;
  used?: boolean;
}

function setup() {
  const telegram = new FakeTelegram();
  const open = new Map<string, Code>();
  const linked: { userId: number; channelId: number; chat: unknown }[] = [];
  const codes = {
    findOpenLinks: vi.fn((hashes: string[], botId: string) =>
      Promise.resolve(
        hashes.flatMap((codeHash) => {
          const code = open.get(codeHash);
          return code && !code.used && code.botId === botId ? [{ ...code, codeHash }] : [];
        }),
      ),
    ),
    useLink: vi.fn((_tx: unknown, id: number, channelId: number) => {
      const used = [...open.values()].filter((each) => each.channelId === channelId && !each.used);
      for (const code of used) code.used = true;
      return Promise.resolve(used.some((code) => code.id === id));
    }),
  };
  const channels = {
    confirmOwn: vi.fn(
      async (userId: number, channelId: number, prove: (tx: unknown) => Promise<{ config: { chat: unknown } } | { refused: string }>) => {
        const proof = await prove({});
        if ('refused' in proof) return proof;
        linked.push({ userId, channelId, chat: proof.config.chat });
        return { id: channelId };
      },
    ),
  };
  const secrets = { fingerprint: vi.fn((...parts: string[]) => Promise.resolve(parts.join(':'))) };
  const signals = { changed: vi.fn() };
  const updates = new TelegramUpdates(telegram.api, codes as never, channels as never, secrets as never, signals as never, () => new Date());
  const code = (text: string, id: number, botId = bot.botId) => open.set(`telegram:${text}`, { id, userId: id, channelId: id * 10, botId });
  return { telegram, updates, linked, code, codes, channels, signals };
}

beforeEach(() => vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined));
afterEach(() => vi.restoreAllMocks());

describe('TelegramUpdates', () => {
  it('links two readers who press Start at the same moment, whoever asks', async () => {
    const { telegram, updates, linked, code } = setup();
    code('codeMaya', 1);
    code('codeTom', 2);
    telegram.write({ id: 71, first_name: 'Maya' }, '/start codeMaya');
    telegram.write({ id: 72, first_name: 'Tom', last_name: 'B' }, '/start codeTom');

    await Promise.all([updates.read(bot), updates.read(bot), updates.read(bot)]);

    expect(linked).toEqual([
      { userId: 1, channelId: 10, chat: { id: '71', name: 'Maya', kind: 'private' } },
      { userId: 2, channelId: 20, chat: { id: '72', name: 'Tom B', kind: 'private' } },
    ]);
    expect(telegram.mostAtOnce).toBe(1);
    // The two who came while the first read was running share one.
    expect(telegram.calls.filter(({ method }) => method === 'getUpdates')).toHaveLength(2);
  });

  it('sees in the shared read what was written after the first had begun', async () => {
    const { telegram, updates, linked, code } = setup();
    code('late', 3);
    let open = () => {};
    telegram.gate = new Promise((resolve) => (open = resolve));
    const first = updates.read(bot);
    await vi.waitFor(() => expect(telegram.reading).toBe(1));
    telegram.write({ id: 73, first_name: 'Kim' }, '/start late');
    const second = updates.read(bot);
    open();
    await first;
    expect(linked).toEqual([]);
    await second;
    expect(linked).toEqual([{ userId: 3, channelId: 30, chat: { id: '73', name: 'Kim', kind: 'private' } }]);
  });

  it('confirms a page only when it was full, and only after its codes are stored', async () => {
    const { telegram, updates, linked, code, channels } = setup();
    code('first', 1);
    code('last', 2);
    telegram.write({ id: 71 }, '/start first');
    for (let i = 0; i < 120; i += 1) telegram.write({ id: 500 + i }, 'hello');
    telegram.write({ id: 72 }, '/start last');
    const readsWhenLinked: number[] = [];
    const store = channels.confirmOwn.getMockImplementation();
    channels.confirmOwn.mockImplementation(async (...given) => {
      readsWhenLinked.push(telegram.calls.length);
      return store!(...given);
    });

    await updates.read(bot);

    expect(linked.map(({ userId }) => userId)).toEqual([1, 2]);
    expect(readsWhenLinked).toEqual([1, 2]);
    expect(telegram.calls.map(({ params }) => params.offset)).toEqual([undefined, 1_100]);
    // What the second page held is still there for the next look, and for another server.
    expect(telegram.updates).toHaveLength(22);
  });

  it('keeps the updates when they could not be stored', async () => {
    const { telegram, updates, code, codes, linked } = setup();
    code('codeMaya', 1);
    for (let i = 0; i < 99; i += 1) telegram.write({ id: 500 }, 'hello');
    telegram.write({ id: 71 }, '/start codeMaya');
    codes.findOpenLinks.mockRejectedValueOnce(new Error('database away'));

    const failing = updates.read(bot);
    // Neither those who wait for it nor those after it fail with it.
    const waiting = updates.read(bot);
    await expect(failing).rejects.toThrow('database away');
    await expect(waiting).resolves.toHaveProperty('chats');
    await expect(updates.read(bot)).resolves.toHaveProperty('chats');
    expect(linked).toHaveLength(1);
  });

  it('links the others of a read when one cannot be saved', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { telegram, updates, code, channels, linked } = setup();
    code('codeMaya', 1);
    code('codeTom', 2);
    telegram.write({ id: 71 }, '/start codeMaya');
    telegram.write({ id: 72 }, '/start codeTom');
    channels.confirmOwn.mockRejectedValueOnce(new Error('no such text'));

    await expect(updates.read(bot)).resolves.toHaveProperty('chats');
    expect(linked.map(({ userId }) => userId)).toEqual([2]);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/\[fail\] userId=1 channelId=10 .*error="no such text"/));
    // Its link was not used up.
    await updates.read(bot);
    expect(linked.map(({ userId }) => userId)).toEqual([2, 1]);
  });

  it('does not list a person who only opened the bot with a link', async () => {
    const { telegram, updates, code } = setup();
    code('codeMaya', 1);
    telegram.member({ id: 71, type: 'private', first_name: 'Maya' }, 'member');
    telegram.write({ id: 71, first_name: 'Maya' }, '/start codeMaya');
    telegram.write({ id: 72, first_name: 'Late' }, '/start codeOfYesterday');
    telegram.write({ id: 73, first_name: 'Admin' }, '/start');
    telegram.write({ id: 74, first_name: 'Kim' }, 'hello');
    telegram.write({ id: -5, type: 'group', title: 'Family' }, '/start codeMaya');

    const { chats } = (await updates.read(bot)) as { chats: { name: string }[] };
    expect(chats.map(({ name }) => name)).toEqual(['Admin', 'Kim', 'Family']);
  });

  it('cuts a long name between characters, or the database would refuse it', async () => {
    const { telegram, updates } = setup();
    telegram.write({ id: 74, first_name: '👩‍👩‍👧'.repeat(40) }, 'hello');
    const { chats } = (await updates.read(bot)) as { chats: { name: string }[] };
    expect(chats[0].name.length).toBeLessThanOrEqual(255);
    expect(chats[0].name).toMatch(/^(👩‍👩‍👧)+…$/u);
  });

  it('counts a code from a chat with the bot only, for this bot, once', async () => {
    const { telegram, updates, linked, code } = setup();
    code('codeMaya', 1);
    code('otherBot', 2, '999');
    telegram.write({ id: -5, type: 'group', title: 'Family' }, '/start codeMaya');
    telegram.write({ id: 71 }, 'codeMaya');
    telegram.write({ id: 72 }, '/start otherBot');
    await updates.read(bot);
    expect(linked).toEqual([]);

    telegram.write({ id: 71, first_name: 'Maya' }, '/start codeMaya');
    await updates.read(bot);
    await updates.read(bot);
    expect(linked).toHaveLength(1);
  });

  it('lists the chats as they are now', async () => {
    const { telegram, updates } = setup();
    telegram.member({ id: -5, title: 'Family' }, 'member');
    telegram.member({ id: -6, title: 'Old group' }, 'member');
    telegram.write({ id: 71, username: 'maya' }, 'hello');
    telegram.member({ id: -6, title: 'Old group' }, 'kicked');
    telegram.write({ id: -5, type: 'group', title: 'Family' }, '', { migrate_to_chat_id: -100_5 });
    telegram.updates.push({ update_id: 5_000, channel_post: { chat: { id: -7, type: 'channel', title: 'News' } } });

    await expect(updates.read(bot)).resolves.toEqual({
      chats: [
        { id: '71', name: 'maya', kind: 'private' },
        { id: '-1005', name: 'Family', kind: 'group' },
        { id: '-7', name: 'News', kind: 'channel' },
      ],
    });
  });

  it('asks once more when somebody else is reading, and then says so', async () => {
    const { telegram, updates } = setup();
    telegram.refusals.push(409);
    await expect(updates.read(bot)).resolves.toEqual({ chats: [] });
    telegram.webhookElsewhere = true;
    await expect(updates.read(bot)).resolves.toEqual({ problem: 'in_use' });
  });

  it('says when Telegram does not know the token, or has trouble', async () => {
    const { telegram, updates } = setup();
    telegram.refusals.push(401, 500);
    await expect(updates.read(bot)).resolves.toEqual({ problem: 'unknown_token' });
    await expect(updates.read(bot)).resolves.toEqual({ problem: 'unreachable' });
  });
});
