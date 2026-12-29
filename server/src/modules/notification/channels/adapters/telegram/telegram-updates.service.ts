import { setTimeout as sleep } from 'timers/promises';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { TelegramChat } from '@bookorbit/types';

import { queryFailureReason } from '../../../../../common/utils/db-error.utils';
import { sanitizeLogValue } from '../../../../../common/utils/log-sanitize.utils';
import { CHANNEL_CLOCK, type ChannelClock } from '../../channel-clock';
import { ChannelCodeRepository } from '../../channel-code.repository';
import { ChannelSecretsService } from '../../channel-secrets.service';
import { ChannelSignals } from '../../channel-signals.service';
import { NotificationChannelRepository } from '../../notification-channel.repository';
import { TelegramApi, telegramChat, type TelegramAnswer, type TelegramApiChat } from './telegram-api';

/** As many as one call can have. Fewer than that is all there is. */
const PAGE = 100;
const MAX_PAGES = 10;
const MAX_ANSWER_BYTES = 8 * 1024 * 1024;
/** Another server, or this one a moment ago, may be reading. */
const CONFLICT_PAUSE_MS = 1_000;
const START = /^\/start(?:@\w+)? ([A-Za-z0-9_-]{1,64})$/;

interface TelegramUpdate {
  update_id: number;
  message?: { chat: TelegramApiChat; text?: string; migrate_to_chat_id?: number };
  channel_post?: { chat: TelegramApiChat };
  my_chat_member?: { chat: TelegramApiChat; new_chat_member?: { status?: string } };
}

/** The first two are for whoever owns the bot to mend. */
export type TelegramRead = { chats: TelegramChat[] } | { problem: 'unknown_token' | 'in_use' | 'unreachable' };

/**
 * Reads what was written to a bot. Telegram hands an update out until it is confirmed, and to one
 * reader at a time, so each read is for everybody: it links every reader whose code is in it, and only
 * then confirms it. A code is stored before its link is shown, so a server that shares the database
 * with others does the same for the readers of those.
 */
@Injectable()
export class TelegramUpdates {
  private readonly logger = new Logger(TelegramUpdates.name);
  private readonly reads = new Map<string, { running: Promise<TelegramRead>; next: Promise<TelegramRead> | null }>();

  constructor(
    private readonly api: TelegramApi,
    private readonly codes: ChannelCodeRepository,
    private readonly channels: NotificationChannelRepository,
    private readonly secrets: ChannelSecretsService,
    private readonly signals: ChannelSignals,
    @Inject(CHANNEL_CLOCK) private readonly now: ChannelClock,
  ) {}

  /** One read of a bot at a time. Whoever asks meanwhile shares the next one, which sees what was written until then. */
  read(bot: { botId: string; token: string }): Promise<TelegramRead> {
    const current = this.reads.get(bot.botId);
    if (current) {
      const begin = () => this.begin(bot);
      current.next ??= current.running.then(begin, begin);
      return current.next;
    }
    return this.begin(bot);
  }

  private begin(bot: { botId: string; token: string }): Promise<TelegramRead> {
    const running = this.readAll(bot);
    const read = { running, next: null };
    this.reads.set(bot.botId, read);
    const done = () => {
      if (this.reads.get(bot.botId) === read && !read.next) this.reads.delete(bot.botId);
    };
    running.then(done, done);
    return running;
  }

  private async readAll({ botId, token }: { botId: string; token: string }): Promise<TelegramRead> {
    const chats = new Map<string, TelegramChat>();
    let offset: number | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const answer = await this.nextPage(token, offset);
      if (!('result' in answer)) return { problem: problemOf(answer) };
      const updates = answer.result;
      for (const update of updates) noteChat(chats, update);
      await this.link(botId, updates);
      // The next call confirms these, and they are gone then. What fits into one page is left for the next look.
      if (updates.length < PAGE) break;
      offset = updates[updates.length - 1].update_id + 1;
    }
    return { chats: [...chats.values()] };
  }

  private async nextPage(token: string, offset: number | undefined): Promise<TelegramAnswer<TelegramUpdate[]>> {
    const ask = () =>
      this.api.call<TelegramUpdate[]>(
        token,
        'getUpdates',
        { ...(offset === undefined ? {} : { offset }), limit: PAGE, timeout: 0, allowed_updates: ['message', 'channel_post', 'my_chat_member'] },
        { maxAnswerBytes: MAX_ANSWER_BYTES },
      );
    const answer = await ask();
    if (!('refusal' in answer) || answer.refusal.status !== 409) return answer;
    await sleep(CONFLICT_PAUSE_MS);
    return ask();
  }

  /** Links every reader whose code somebody sent. The chat with the bot of whoever has the code is theirs. */
  private async link(botId: string, updates: readonly TelegramUpdate[]): Promise<void> {
    const started = new Map<string, TelegramChat>();
    for (const { message } of updates) {
      const code = message?.chat.type === 'private' ? START.exec(message.text ?? '')?.[1] : undefined;
      if (message && code) started.set(await this.secrets.fingerprint('telegram', code), telegramChat(message.chat));
    }
    const open = await this.codes.findOpenLinks([...started.keys()], botId, this.now());
    for (const { id, codeHash, userId, channelId } of open) {
      const chat = started.get(codeHash);
      if (!chat) continue;
      try {
        const linked = await this.channels.confirmOwn(
          userId,
          channelId,
          async (tx) => ((await this.codes.useLink(tx, id, channelId, this.now())) ? { config: { chat } } : { refused: 'used' as const }),
          this.now(),
        );
        if (!linked || 'refused' in linked) continue;
        this.signals.changed();
        this.logger.log(`[notification_channels.link] [end] userId=${userId} channelId=${channelId} - Telegram chat linked`);
      } catch (error) {
        // The others in this read are not to wait for it. Its link is still open, so its reader can press Start again.
        const reason = queryFailureReason(error) ?? (error instanceof Error ? error.message : String(error));
        this.logger.warn(
          `[notification_channels.link] [fail] userId=${userId} channelId=${channelId} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(reason)}" - Telegram chat could not be linked`,
        );
      }
    }
  }
}

function problemOf(answer: Exclude<TelegramAnswer<unknown>, { result: unknown }>): Extract<TelegramRead, { problem: unknown }>['problem'] {
  const status = 'refusal' in answer ? answer.refusal.status : null;
  if (status === 401 || status === 404) return 'unknown_token';
  return status === 409 ? 'in_use' : 'unreachable';
}

/**
 * A chat the bot was taken out of is no longer one, and a group that grew has another id. Whoever
 * opened the bot with a link wrote to it for that alone, and that they opened it says no more.
 */
function noteChat(chats: Map<string, TelegramChat>, { message, channel_post, my_chat_member }: TelegramUpdate): void {
  const source = message?.chat ?? channel_post?.chat ?? my_chat_member?.chat;
  if (!source) return;
  const chat = telegramChat(source);
  const status = my_chat_member?.new_chat_member?.status;
  const isGone = status === 'left' || status === 'kicked';
  if (source.type === 'private' && !isGone && (!message || START.test(message.text ?? ''))) return;
  chats.delete(chat.id);
  if (isGone) return;
  if (message?.migrate_to_chat_id) chat.id = String(message.migrate_to_chat_id);
  chats.set(chat.id, chat);
}
