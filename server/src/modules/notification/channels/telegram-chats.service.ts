import { randomBytes } from 'crypto';
import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import {
  CHANNEL_LIMITS,
  TELEGRAM_TOKEN_PATTERN,
  type ChannelTelegramLink,
  type ChannelTelegramLinkCheck,
  type TelegramChatFound,
  type TelegramChats,
} from '@bookorbit/types';

import type { RequestUser } from '../../../common/types/request-user';
import { mapWithConcurrency } from '../../../common/utils/batch.utils';
import type { NotificationChannelRow } from '../../../db/schema';
import { TelegramApi } from './adapters/telegram/telegram-api';
import { TelegramUpdates, type TelegramRead } from './adapters/telegram/telegram-updates.service';
import { TelegramAdapter, type TelegramConfig } from './adapters/telegram/telegram.adapter';
import { invalid, secretRequired } from './channel-adapter';
import { CHANNEL_CLOCK, type ChannelClock } from './channel-clock';
import { ChannelCodeRepository } from './channel-code.repository';
import { ChannelDestinations } from './channel-destinations.service';
import { channelNotFound, checked, refused, serviceUnreachable, sharedChannelUnavailable, tooMany } from './channel-request-errors';
import { ChannelSecretsService } from './channel-secrets.service';
import { ChannelSetup } from './channel-setup.service';
import type { TelegramChatsDto } from './dto/telegram.dto';
import { MyChannelsService } from './my-channels.service';
import { NotificationChannelRepository } from './notification-channel.repository';

const COUNTS_AT_ONCE = 4;
/** Above it nobody looks for their chat in a list. */
const MAX_CHATS = 50;
const LINK_CODE_BYTES = 24;

/**
 * Finding the chat a bot should write to. Whoever has the token of a bot sees its chats, but for
 * those of readers who only linked theirs. A reader who uses the bot of a shared channel sees none:
 * they open it with a link that holds a code, and the chat the code comes back from is theirs.
 */
@Injectable()
export class TelegramChatsService {
  constructor(
    private readonly adapter: TelegramAdapter,
    private readonly api: TelegramApi,
    private readonly updates: TelegramUpdates,
    private readonly channels: NotificationChannelRepository,
    private readonly codes: ChannelCodeRepository,
    private readonly destinations: ChannelDestinations,
    private readonly secrets: ChannelSecretsService,
    private readonly setup: ChannelSetup,
    private readonly mine: MyChannelsService,
    @Inject(CHANNEL_CLOCK) private readonly now: ChannelClock,
  ) {}

  /** `owner` is the reader whose saved channel may be named, or null for a shared one. */
  async list({ channelId, token: typed }: TelegramChatsDto, owner: number | null, user: RequestUser): Promise<TelegramChats> {
    this.setup.countTest(user.id, 'look');
    const token = typed?.trim() || (await this.savedToken(owner, channelId));
    return checked(async () => {
      const botId = TELEGRAM_TOKEN_PATTERN.exec(token ?? '')?.[1];
      if (!token) throw channelId === undefined ? invalid('token', 'The token of a bot is needed') : secretRequired('token');
      if (!botId) throw invalid('token', 'This is not the token of a bot');
      const bot = await this.adapter.botOf(token);
      const read = await this.updates.read({ botId, token });
      if ('problem' in read && read.problem === 'unknown_token') throw invalid('token', 'Telegram does not know this token');
      const found = chatsOf(read);
      const ofReaders = await this.channels.findLinkedChats(
        botId,
        found.map((chat) => chat.id),
      );
      const chats = found.filter((chat) => !ofReaders.has(chat.id)).slice(0, MAX_CHATS);
      return { bot, chats: await mapWithConcurrency(chats, COUNTS_AT_ONCE, (chat) => this.withMembers(token, chat)) };
    });
  }

  async createLink(id: number, user: RequestUser): Promise<ChannelTelegramLink> {
    const { config } = await this.sharedBot(await this.findLinkable(id, user));
    const now = this.now();
    const code = randomBytes(LINK_CODE_BYTES).toString('base64url');
    const expiresAt = new Date(now.getTime() + CHANNEL_LIMITS.linkMinutes * 60_000);
    const made = await this.codes.create(
      { userId: user.id, channelId: id, kind: 'telegram', codeHash: await this.secrets.fingerprint('telegram', code), expiresAt },
      { perDay: CHANNEL_LIMITS.linksPerDay },
      now,
    );
    if ('nextAt' in made) {
      throw tooMany('CODE_LIMIT_REACHED', made.limit, `At most ${made.limit} links a day`, made.nextAt.getTime() - now.getTime());
    }
    return { url: `https://t.me/${config.bot}?start=${code}`, expiresAt: expiresAt.toISOString() };
  }

  /** Looks whether the bot was started with the link. Says nothing about the bot but that. */
  async checkLink(id: number, user: RequestUser): Promise<ChannelTelegramLinkCheck> {
    const channel = await this.findLinkable(id, user);
    this.setup.countTest(user.id, 'look');
    const { config, token } = await this.sharedBot(channel);
    if (!(await this.codes.wasLinked(user.id, id))) {
      const read = await this.updates.read({ botId: config.botId, token });
      // Another server may have read it first.
      if ('problem' in read && !(await this.codes.wasLinked(user.id, id))) chatsOf(read);
    }
    const [found, row] = await Promise.all([this.codes.wasLinked(user.id, id), this.channels.findOne(user.id, id)]);
    if (!row) throw channelNotFound();
    return { found, channel: await this.mine.presentOne(row, user) };
  }

  private async findLinkable(id: number, user: RequestUser): Promise<NotificationChannelRow> {
    const row = await this.channels.findOne(user.id, id);
    if (!row) throw channelNotFound();
    if (row.service !== 'telegram' || !row.usesShared) throw refused(BadRequestException, 'CHANNEL_INVALID', 'This channel has no chat to find');
    return row;
  }

  private async sharedBot({ baseChannelId }: NotificationChannelRow): Promise<{ config: TelegramConfig; token: string }> {
    const shared = await this.destinations.findShared(baseChannelId, this.setup.adapterFor('telegram'));
    if (!shared) throw sharedChannelUnavailable();
    const { config, secrets } = await this.destinations.saved(shared);
    if (typeof secrets?.token !== 'string') throw sharedChannelUnavailable();
    return { config: config as unknown as TelegramConfig, token: secrets.token };
  }

  private async savedToken(owner: number | null, channelId: number | undefined): Promise<string | undefined> {
    if (channelId === undefined) return undefined;
    const row = await this.channels.findOne(owner, channelId);
    if (!row) throw channelNotFound();
    if (row.service !== 'telegram' || row.usesShared) throw refused(BadRequestException, 'CHANNEL_INVALID', 'This channel has no bot of its own');
    const { secrets } = await this.destinations.saved(row);
    return typeof secrets?.token === 'string' ? secrets.token : undefined;
  }

  /** Good to know which group is which, and no reason to fail. */
  private async withMembers(token: string, chat: Omit<TelegramChatFound, 'members'>): Promise<TelegramChatFound> {
    if (chat.kind !== 'group') return { ...chat, members: null };
    const answer = await this.api.call<number>(token, 'getChatMemberCount', { chat_id: chat.id });
    return { ...chat, members: 'result' in answer && Number.isInteger(answer.result) ? Math.max(0, answer.result - 1) : null };
  }
}

function chatsOf(read: TelegramRead) {
  if ('chats' in read) return read.chats;
  if (read.problem === 'in_use') throw refused(ConflictException, 'BOT_IN_USE', 'Something else reads what is written to this bot');
  throw serviceUnreachable();
}
