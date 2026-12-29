import { Injectable } from '@nestjs/common';
import { PUSHOVER_KEY_PATTERN, type ChannelDestinationInput, type ChannelDestinationView } from '@bookorbit/types';

import {
  invalid,
  secretRequired,
  type ChannelAdapter,
  type ChannelSharing,
  type ConfiguredDestination,
  type OutgoingMessage,
  type SavedDestination,
  type SendResult,
  type SendTarget,
} from '../channel-adapter';
import { CHANNEL_PICTURE_TIMEOUT_MS, ChannelHttp, answerJson, answerResult, type ChannelAnswer } from '../channel-http';
import { cutText } from '../channel-text';

const HOST = 'api.pushover.net';
const TITLE_LENGTH = 250;
const TEXT_LENGTH = 1024;
const URL_LENGTH = 512;
const URL_TITLE_LENGTH = 100;

export interface PushoverSecrets {
  applicationToken: string;
  userKey: string;
}

type PushoverConfig = Record<string, never>;
type PushoverPartSecrets = Pick<PushoverSecrets, 'userKey'>;
type Saved = SavedDestination<PushoverConfig, PushoverSecrets>;

const pushoverSharing: ChannelSharing<PushoverConfig, PushoverSecrets, PushoverConfig, PushoverPartSecrets> = {
  readerConfig: () => ({}),

  configure({ pushover: input }, saved) {
    if (input?.applicationToken !== undefined) throw invalid('applicationToken', 'The application token is the one of the shared channel');
    const userKey = keyOf('userKey', input?.userKey, saved, saved?.secrets?.userKey);
    return { config: {}, secrets: { userKey }, changed: userKey !== saved?.secrets?.userKey };
  },

  view: ({ secrets }) => ({ pushover: { hasSecret: secrets !== null } }),

  join: ({ config, secrets }, own) => ({ config, secrets: { ...secrets, userKey: own.secrets.userKey } }),
};

@Injectable()
export class PushoverAdapter implements ChannelAdapter<PushoverConfig, PushoverSecrets> {
  readonly service = 'pushover';
  readonly groups = true;
  /** More connections at once, and Pushover may block the server. */
  readonly places = 2;
  readonly sharing = pushoverSharing;

  constructor(private readonly http: ChannelHttp) {}

  configure({ pushover: input }: ChannelDestinationInput, saved: Saved | null): ConfiguredDestination<PushoverConfig, PushoverSecrets> {
    if (!input && !saved) throw invalid('pushover', 'The settings for Pushover are missing');
    const before = saved?.secrets;
    const applicationToken = keyOf('applicationToken', input?.applicationToken, saved, before?.applicationToken);
    const userKey = keyOf('userKey', input?.userKey, saved, before?.userKey);
    return {
      config: {},
      secrets: { applicationToken, userKey },
      changed: applicationToken !== before?.applicationToken || userKey !== before?.userKey,
    };
  }

  view({ secrets }: Saved): ChannelDestinationView {
    return { pushover: { hasSecret: secrets !== null } };
  }

  host(): string {
    return HOST;
  }

  wantsPicture(): boolean {
    return true;
  }

  async send({ secrets }: SendTarget<PushoverConfig, PushoverSecrets>, message: OutgoingMessage, signal: AbortSignal): Promise<SendResult> {
    const result = pushoverResult(await this.post(secrets, message, message.picture, signal));
    // Too large, or no picture it knows: better without one than not at all.
    return message.picture && result.kind === 'rejected' ? pushoverResult(await this.post(secrets, message, null, signal)) : result;
  }

  private post(
    { applicationToken, userKey }: PushoverSecrets,
    { message, link, createdAt }: OutgoingMessage,
    picture: OutgoingMessage['picture'],
    signal: AbortSignal,
  ): Promise<ChannelAnswer> {
    // Without a text it takes no message, so the title is the text then, under the name of the application.
    const [title, text] = message.lines.length > 0 ? [message.title, message.lines.join('\n')] : ['', message.title];
    return this.http.request(`https://${HOST}/1/messages.json`, {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: applicationToken,
        user: userKey,
        ...(title ? { title: cutText(title, TITLE_LENGTH) } : {}),
        message: cutText(text, TEXT_LENGTH),
        // Half an address leads nowhere.
        ...(link && link.length <= URL_LENGTH ? { url: link, url_title: cutText(message.linkLabel, URL_TITLE_LENGTH) } : {}),
        timestamp: Math.floor(createdAt.getTime() / 1000),
        ...(picture ? { attachment_base64: picture.bytes.toString('base64'), attachment_type: picture.contentType } : {}),
      }),
      allowPrivate: false,
      timeoutMs: picture ? CHANNEL_PICTURE_TIMEOUT_MS : undefined,
      signal,
    });
  }
}

function keyOf(field: keyof PushoverSecrets, typed: string | undefined, saved: object | null, before: string | undefined): string {
  if (saved && typed === undefined && before === undefined) throw secretRequired(field);
  const key = (typed ?? before ?? '').trim();
  if (!PUSHOVER_KEY_PATTERN.test(key)) throw invalid(field, 'It has 30 letters and digits');
  return key;
}

function pushoverResult(answer: ChannelAnswer): SendResult {
  const body = answerJson(answer);
  if ('failure' in answer || !body) return answerResult(answer);
  const { status } = answer;
  if (status === 429) return { kind: 'pause', code: 'quota_reached', status };
  if (status >= 400 && status < 500) {
    // It names the one that is wrong, and asks not to be called with it again.
    if (body.token === 'invalid') return { kind: 'pause', code: 'unauthorized', status };
    if (body.user === 'invalid') return { kind: 'pause', code: 'recipient_refused', status };
  }
  return answerResult(answer);
}
