import { Injectable } from '@nestjs/common';
import { discordWebhookAddress, type ChannelDestinationInput, type ChannelDestinationView, type NotificationSeverity } from '@bookorbit/types';
import { FormData } from 'undici';

import {
  invalid,
  secretRequired,
  type ChannelAdapter,
  type ConfiguredDestination,
  type OutgoingMessage,
  type SavedDestination,
  type SendResult,
  type SendTarget,
} from '../channel-adapter';
import { CHANNEL_PICTURE_TIMEOUT_MS, ChannelHttp, answerJson, answerResult, type ChannelAnswer } from '../channel-http';
import { cutText } from '../channel-text';

/** All of an embed together may have 6,000, which these stay below. */
const TITLE_LENGTH = 256;
const TEXT_LENGTH = 4096;
const URL_LENGTH = 2048;

const COLORS: Record<NotificationSeverity, number> = { success: 0x3ba55d, warning: 0xf0a020, error: 0xd83c3e };

/** The numbers Discord itself gives its errors. They say more than the status, which it does not document for all of them. */
const UNKNOWN_WEBHOOK = 10015;
const INVALID_WEBHOOK_TOKEN = 50027;
const FORUM_NEEDS_A_THREAD = 220001;

export interface DiscordSecrets {
  url: string;
}

type DiscordConfig = Record<string, never>;
type Saved = SavedDestination<DiscordConfig, DiscordSecrets>;

@Injectable()
export class DiscordAdapter implements ChannelAdapter<DiscordConfig, DiscordSecrets> {
  readonly service = 'discord';
  readonly groups = true;

  constructor(private readonly http: ChannelHttp) {}

  configure({ discord: input }: ChannelDestinationInput, saved: Saved | null): ConfiguredDestination<DiscordConfig, DiscordSecrets> {
    if (!input && !saved) throw invalid('discord', 'The settings for Discord are missing');
    const before = saved?.secrets?.url;
    if (saved && input?.url === undefined && before === undefined) throw secretRequired('url');
    const url = discordWebhookAddress(input?.url ?? before ?? '');
    if (!url) throw invalid('url', 'This is not the address of a Discord webhook');
    return { config: {}, secrets: { url }, changed: url !== before };
  }

  view({ secrets }: Saved): ChannelDestinationView {
    return { discord: { hasSecret: secrets !== null } };
  }

  host(): string {
    return 'discord.com';
  }

  wantsPicture(): boolean {
    return true;
  }

  async send({ secrets }: SendTarget<DiscordConfig, DiscordSecrets>, message: OutgoingMessage, signal: AbortSignal): Promise<SendResult> {
    let next: Sent | null = { picture: message.picture !== null, link: message.link ? 'title' : 'none' };
    let result: SendResult;
    do {
      result = discordResult(await this.post(secrets.url, message, next, signal));
      next = plainer(next, result);
    } while (next);
    return result;
  }

  private post(url: string, message: OutgoingMessage, sent: Sent, signal: AbortSignal): Promise<ChannelAnswer> {
    const payload = JSON.stringify(discordMessage(message, sent));
    const init = { allowPrivate: false, signal };
    // Without `wait` a message that was not taken is not reported.
    const address = `${url}${url.includes('?') ? '&' : '?'}wait=true`;
    if (!sent.picture || !message.picture)
      return this.http.request(address, { ...init, headers: { 'Content-Type': 'application/json' }, body: payload });
    const body = new FormData();
    body.set('payload_json', payload);
    body.set('files[0]', new Blob([new Uint8Array(message.picture.bytes)], { type: message.picture.contentType }), message.picture.fileName);
    return this.http.request(address, { ...init, body: body as unknown as BodyInit, timeoutMs: CHANNEL_PICTURE_TIMEOUT_MS });
  }
}

interface Sent {
  picture: boolean;
  link: 'title' | 'text' | 'none';
}

/** What to try after a refusal, since it does not always say what it is about. Null when nothing is left to change. */
function plainer(sent: Sent, result: SendResult): Sent | null {
  if (result.kind !== 'rejected') return null;
  // An address at home may be one it does not take as a link. As a text it can still be opened.
  if (sent.link === 'title' && result.code !== 'too_large') return { ...sent, link: 'text' };
  return sent.picture ? { ...sent, picture: false } : null;
}

/** A title is what a book is called, never formatting. A backslash in front of a sign shows the sign; some only mean something where a line starts. */
const escaped = (text: string): string => text.replace(/[\\*_~`|<[\]]/g, '\\$&').replace(/^([ \t]*)([#>+-])/gm, '$1\\$2');
const lengthEscaped = (text: string): number => text.length + (text.match(/[\\*_~`|<[\]#>+-]/g)?.length ?? 0);
/** Cut first, so that never half of an escape is left. */
const shown = (text: string, max: number): string => escaped(cutText(text, max, lengthEscaped));

function discordMessage({ message, link, createdAt, picture }: OutgoingMessage, sent: Sent) {
  const url = link && link.length <= URL_LENGTH ? link : null;
  const ending = url && sent.link === 'text' ? `\n${url}` : '';
  const text = shown(message.lines.join('\n'), TEXT_LENGTH - ending.length) + ending;
  return {
    embeds: [
      {
        title: shown(message.title, TITLE_LENGTH),
        ...(text ? { description: text.trimStart() } : {}),
        ...(url && sent.link === 'title' ? { url } : {}),
        color: COLORS[message.severity],
        timestamp: createdAt.toISOString(),
        ...(sent.picture && picture ? { thumbnail: { url: `attachment://${picture.fileName}` } } : {}),
      },
    ],
    ...(sent.picture && picture ? { attachments: [{ id: 0, filename: picture.fileName }] } : {}),
    // Or a book called "@everyone" would ping everybody.
    allowed_mentions: { parse: [] },
  };
}

const statusOf = (answer: ChannelAnswer): number | null => ('failure' in answer ? null : answer.status);

function errorNumber(answer: ChannelAnswer): number | null {
  const code = answerJson(answer)?.code;
  return typeof code === 'number' ? code : null;
}

function discordResult(answer: ChannelAnswer): SendResult {
  const body = answerJson(answer);
  const status = statusOf(answer);
  // Without its own words it was not Discord that answered, but something on the way to it.
  if (status === null || !body || status < 400) return answerResult(answer);
  const code = errorNumber(answer);
  if (code === UNKNOWN_WEBHOOK || status === 404) return { kind: 'pause', code: 'gone', status };
  if (code === INVALID_WEBHOOK_TOKEN || status === 401) return { kind: 'pause', code: 'unauthorized', status };
  if (code === FORUM_NEEDS_A_THREAD) return { kind: 'pause', code: 'recipient_refused', status };
  if (status === 403) return { kind: 'pause', code: 'forbidden', status };
  if (status === 429 && typeof body.retry_after === 'number' && body.retry_after >= 0) {
    return { kind: 'wait', code: 'rate_limited', status, afterMs: Math.ceil(body.retry_after * 1000) };
  }
  return answerResult(answer);
}
