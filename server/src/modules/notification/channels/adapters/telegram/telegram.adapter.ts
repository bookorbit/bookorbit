import { setTimeout as sleep } from 'timers/promises';
import { Injectable } from '@nestjs/common';
import {
  TELEGRAM_CHAT_ID_PATTERN,
  TELEGRAM_TOKEN_PATTERN,
  type ChannelDestinationInput,
  type ChannelDestinationView,
  type TelegramChat,
} from '@bookorbit/types';
import { FormData } from 'undici';

import {
  InvalidDestinationError,
  invalid,
  secretRequired,
  type ChannelAdapter,
  type ChannelSharing,
  type ConfiguredDestination,
  type OutgoingMessage,
  type SavedDestination,
  type SendResult,
  type SendTarget,
} from '../../channel-adapter';
import { CHANNEL_PICTURE_TIMEOUT_MS } from '../../channel-http';
import { cutText } from '../../channel-text';
import { TELEGRAM_HOST, TelegramApi, telegramChat, type TelegramAnswer, type TelegramApiChat, type TelegramRefusal } from './telegram-api';

const TEXT_LENGTH = 4096;
const CAPTION_LENGTH = 1024;
const TITLE_LENGTH = 256;
const DEFAULT_WAIT_MS = 30_000;
/** What Telegram asks for: one message a second in a chat, and twenty a minute in a group. */
const CHAT_GAP_MS = 1_000;
const GROUP_GAP_MS = 3_000;

export interface TelegramConfig {
  /** The bot's own id, which stays when it gets a new token. */
  botId: string;
  /** Its name, without the @. */
  bot: string;
  chat: TelegramChat;
}

export interface TelegramSecrets {
  token: string;
}

/** Without a chat until its reader has pressed Start. */
export type TelegramPart = Partial<Pick<TelegramConfig, 'chat'>>;

type Saved = SavedDestination<TelegramConfig, TelegramSecrets>;
type Target = SendTarget<TelegramConfig, TelegramSecrets>;

const telegramSharing: ChannelSharing<TelegramConfig, TelegramSecrets, TelegramPart, Record<string, never>> = {
  readerConfig: () => ({}),

  configure({ telegram: input }, saved) {
    if (input?.token !== undefined) throw invalid('token', 'The bot is the one of the shared channel');
    // Whoever may name a chat could send to any the bot is in.
    if (input?.chatId !== undefined) throw invalid('chatId', 'A chat is found by starting the bot in it');
    return { config: saved?.config ?? {}, secrets: {}, changed: saved === null, unproven: true };
  },

  view: ({ config: { chat } }) => ({ telegram: { chat: chat ? { name: chat.name, kind: chat.kind } : null } }),

  join: ({ config, secrets }, { config: { chat } }) => {
    if (!chat) throw new Error('No chat is linked yet');
    return { config: { ...config, chat }, secrets };
  },

  learned: ({ chat }) => ({ chat }),
};

@Injectable()
export class TelegramAdapter implements ChannelAdapter<TelegramConfig, TelegramSecrets> {
  readonly service = 'telegram';
  readonly groups = true;
  /** One bot may send thirty messages a second, which is more than two can. */
  readonly places = 2;
  readonly asksService = true;
  readonly sharing = telegramSharing;
  /** When a chat can have its next message. */
  private readonly freeAt = new Map<string, number>();

  constructor(private readonly api: TelegramApi) {}

  async configure(
    { telegram: input }: ChannelDestinationInput,
    saved: Saved | null,
  ): Promise<ConfiguredDestination<TelegramConfig, TelegramSecrets>> {
    if (!input && !saved) throw invalid('telegram', 'The settings for Telegram are missing');
    const before = saved?.secrets?.token;
    if (saved && input?.token === undefined && before === undefined) throw secretRequired('token');
    const token = (input?.token ?? before ?? '').trim();
    const botId = TELEGRAM_TOKEN_PATTERN.exec(token)?.[1];
    if (!botId) throw invalid('token', 'This is not the token of a bot');

    // Another bot is in other chats.
    const known = saved?.config.botId === botId ? saved.config : null;
    const chatId = input?.chatId?.trim() ?? known?.chat.id ?? '';
    if (!TELEGRAM_CHAT_ID_PATTERN.test(chatId)) throw invalid('chatId', 'A chat is needed');

    const isNewToken = token !== before;
    if (known && !isNewToken && chatId === known.chat.id) return { config: known, secrets: { token }, changed: false };
    const bot = known && !isNewToken ? known.bot : await this.botOf(token);
    const chat = await this.chatOf(token, chatId);
    return { config: { botId, bot, chat }, secrets: { token }, changed: true };
  }

  view({ config: { bot, chat }, secrets }: Saved): ChannelDestinationView {
    return { telegram: { bot, chat, hasSecret: secrets !== null } };
  }

  host(): string {
    return TELEGRAM_HOST;
  }

  wantsPicture(): boolean {
    return true;
  }

  /** The name of the bot behind a token, which is how a token is checked. */
  async botOf(token: string): Promise<string> {
    const answer = await this.api.call<{ username?: string }>(token, 'getMe', {});
    if ('refusal' in answer && isUnknownToken(answer.refusal)) throw invalid('token', 'Telegram does not know this token');
    if ('result' in answer && answer.result.username) return answer.result.username;
    throw unreachable('token');
  }

  async send({ config, secrets: { token } }: Target, message: OutgoingMessage, signal: AbortSignal): Promise<SendResult> {
    const answer = await this.post(token, config.chat.id, message, signal);
    if (!('refusal' in answer)) return resultOf(answer);
    const { migratedTo } = answer.refusal;
    if (!migratedTo) return this.refused(token, config.chat.id, answer.refusal, signal);

    const again = await this.post(token, migratedTo, message, signal);
    if ('refusal' in again) return this.refused(token, migratedTo, again.refusal, signal);
    const result = resultOf(again);
    return result.kind === 'delivered' ? { ...result, config: { ...config, chat: { ...config.chat, id: migratedTo } } } : result;
  }

  private async chatOf(token: string, chatId: string): Promise<TelegramChat> {
    const answer = await this.api.call<TelegramApiChat>(token, 'getChat', { chat_id: chatId });
    if ('result' in answer) return telegramChat(answer.result);
    if ('refusal' in answer && isUnknownToken(answer.refusal)) throw invalid('token', 'Telegram does not know this token');
    if ('refusal' in answer && isUnknownChat(answer.refusal)) throw invalid('chatId', 'The bot is not in this chat');
    throw unreachable('chatId');
  }

  private async post(token: string, chatId: string, message: OutgoingMessage, signal: AbortSignal): Promise<TelegramAnswer<unknown>> {
    const caption = message.picture && telegramText(message);
    // The words come first: with more of them than fit under a picture it goes without one.
    if (message.picture && caption && caption.text.length <= CAPTION_LENGTH) {
      const form = new FormData();
      form.set('chat_id', chatId);
      form.set('caption', caption.text);
      form.set('caption_entities', JSON.stringify(caption.entities));
      form.set('photo', new Blob([new Uint8Array(message.picture.bytes)], { type: message.picture.contentType }), message.picture.fileName);
      await this.waitForTurn(chatId, signal);
      const answer = await this.api.call(token, 'sendPhoto', form, { signal, timeoutMs: CHANNEL_PICTURE_TIMEOUT_MS });
      const pictureRefused = 'refusal' in answer && (answer.refusal.status === 413 || (answer.refusal.status === 400 && !answer.refusal.migratedTo));
      if (!pictureRefused) return answer;
    }
    await this.waitForTurn(chatId, signal);
    const text = telegramText(message);
    return this.api.call(token, 'sendMessage', { chat_id: chatId, ...text, link_preview_options: { is_disabled: true } }, { signal });
  }

  /** What Telegram's "no" means. Its texts are not documented, so none of them decides anything. */
  private async refused(token: string, chatId: string, refusal: TelegramRefusal, signal: AbortSignal): Promise<SendResult> {
    const known = refusalResult(refusal);
    if (known) return known;
    // Either the message is wrong, or the chat is gone. Only the chat itself can tell, and without its answer nobody knows yet.
    const chat = await this.api.call(token, 'getChat', { chat_id: chatId }, { signal });
    if ('otherwise' in chat) return { kind: 'retry', code: 'code' in chat.otherwise ? chat.otherwise.code : 'server_error' };
    if (!('refusal' in chat)) return { kind: 'rejected', code: 'bad_request', status: refusal.status };
    return refusalResult(chat.refusal) ?? { kind: 'pause', code: 'recipient_refused', status: refusal.status };
  }

  /** Channels can share a chat, so each message takes its turn before it is sent. */
  private async waitForTurn(chatId: string, signal: AbortSignal): Promise<void> {
    const now = Date.now();
    for (const [id, at] of this.freeAt) if (at <= now) this.freeAt.delete(id);
    const at = Math.max(now, this.freeAt.get(chatId) ?? 0);
    // Only the ids of people are positive.
    this.freeAt.set(chatId, at + (chatId.startsWith('-') ? GROUP_GAP_MS : CHAT_GAP_MS));
    if (at > now) await sleep(at - now, undefined, { signal });
  }
}

const isUnknownToken = ({ status }: Pick<TelegramRefusal, 'status'>): boolean => status === 401 || status === 404;
const isUnknownChat = ({ status }: TelegramRefusal): boolean => status === 400 || status === 403;
const unreachable = (field: string) => new InvalidDestinationError('SERVICE_UNREACHABLE', field, 'Telegram does not answer as it should right now');

/** Null when it can be about the message as well as about the chat. */
function refusalResult({ status, retryAfterMs }: TelegramRefusal): SendResult | null {
  if (isUnknownToken({ status })) return { kind: 'pause', code: 'unauthorized', status };
  if (status === 403) return { kind: 'pause', code: 'recipient_refused', status };
  if (status === 429) return { kind: 'wait', code: 'rate_limited', status, afterMs: retryAfterMs ?? DEFAULT_WAIT_MS };
  if (status >= 500) return { kind: 'retry', code: 'server_error', status };
  return status === 413 ? { kind: 'rejected', code: 'too_large', status } : null;
}

const resultOf = (answer: Exclude<TelegramAnswer<unknown>, { refusal: unknown }>): SendResult =>
  'otherwise' in answer ? answer.otherwise : { kind: 'delivered', status: 200 };

/** Plain text, with a note which part of it is bold. So nothing in a title can be taken for formatting, and nothing has to be escaped. */
function telegramText({ message, link }: OutgoingMessage) {
  const title = cutText(message.title.trim(), TITLE_LENGTH);
  // As it is, on a line of its own: a word with an address behind it is dropped when the address is one at home.
  const ending = link ? `\n${link}` : '';
  const lines = message.lines.length > 0 ? `\n${cutText(message.lines.join('\n'), TEXT_LENGTH - title.length - ending.length - 1)}` : '';
  return { text: `${title}${lines}${ending}`, entities: [{ type: 'bold', offset: 0, length: title.length }] };
}
