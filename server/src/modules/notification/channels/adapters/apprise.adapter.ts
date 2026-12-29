import { Injectable } from '@nestjs/common';
import {
  APPRISE_KEY_PATTERN,
  APPRISE_TAGS_PATTERN,
  CHANNEL_LIMITS,
  type ChannelDestinationInput,
  type ChannelDestinationView,
  type NotificationSeverity,
} from '@bookorbit/types';

import {
  invalid,
  secretRequired,
  type ChannelAdapter,
  type ChannelDestination,
  type ChannelSharing,
  type ConfiguredDestination,
  type OutgoingMessage,
  type SavedDestination,
  type SendResult,
  type SendTarget,
  type TypedAddress,
} from '../channel-adapter';
import { sameHost, serverAddress } from '../channel-address';
import { ChannelHttp, answerResult, type ChannelAnswer } from '../channel-http';
import { cutText } from '../channel-text';

/** It answers once all of its services have, one after the other. Longer than reaching a server can take, so when it runs out Apprise has the message. */
const TIMEOUT_MS = 30_000;
const TITLE_LENGTH = 250;
const TEXT_LENGTH = 30_000;
const TYPES: Record<NotificationSeverity, string> = { success: 'success', warning: 'warning', error: 'failure' };

export interface AppriseConfig {
  server: string;
  /** Empty for all of them. */
  tags: string;
  username: string;
}

export interface AppriseSecrets {
  key: string;
  password?: string;
}

type ApprisePart = Record<string, never>;
type ApprisePartSecrets = Pick<AppriseSecrets, 'key'>;
type Saved = SavedDestination<AppriseConfig, AppriseSecrets>;

const appriseSharing: ChannelSharing<AppriseConfig, AppriseSecrets, ApprisePart, ApprisePartSecrets> = {
  readerConfig: () => ({}),

  configure({ apprise: input }, saved) {
    for (const field of ['server', 'tags', 'username', 'password'] as const) {
      if (input?.[field] !== undefined) throw invalid(field, 'This is set in the shared channel');
    }
    const before = saved?.secrets?.key;
    if (saved && input?.key === undefined && before === undefined) throw secretRequired('key');
    const key = configurationKey(input?.key ?? before);
    return { config: {}, secrets: { key }, changed: key !== before };
  },

  view: ({ secrets }) => ({ apprise: { hasSecret: secrets !== null } }),

  // The tags are those the admin gave to services under another key.
  join: ({ config, secrets }, own) => ({ config: { ...config, tags: '' }, secrets: { ...secrets, key: own.secrets.key } }),

  takenField: ({ config, secrets }, others) =>
    others.some((other) => other.secrets.key === secrets.key && sameHost(other.config.server, config.server)) ? 'key' : null,
};

/** Passes messages on to whatever is saved under a key of an Apprise server. */
@Injectable()
export class AppriseAdapter implements ChannelAdapter<AppriseConfig, AppriseSecrets> {
  readonly service = 'apprise';
  readonly groups = true;
  readonly sharedOnly = true;
  readonly sharing = appriseSharing;

  constructor(private readonly http: ChannelHttp) {}

  configure({ apprise: input }: ChannelDestinationInput, saved: Saved | null): ConfiguredDestination<AppriseConfig, AppriseSecrets> {
    if (!input && !saved) throw invalid('apprise', 'The settings for Apprise are missing');
    const server = input?.server === undefined && saved ? saved.config.server : serverAddress(input?.server, 'server');
    const tags = (input?.tags ?? saved?.config.tags ?? '').trim();
    if (tags && (!APPRISE_TAGS_PATTERN.test(tags) || tags.length > CHANNEL_LIMITS.appriseTagsLength)) throw invalid('tags', 'The tags are not valid');
    const username = (input?.username ?? saved?.config.username ?? '').trim();
    // It would end where the password starts.
    if (username.includes(':')) throw invalid('username', 'A user name has no colon');

    const before = saved?.secrets;
    // What was saved for another server stays there.
    const kept = saved && server === saved.config.server ? before : null;
    if (saved && input?.key === undefined && !kept) throw secretRequired('key');
    const key = configurationKey(input?.key ?? kept?.key);
    if (input?.password === undefined && !kept && (before === null || before?.password !== undefined)) throw secretRequired('password');
    const password = (input?.password === undefined ? kept?.password : input.password) || undefined;
    if (password !== undefined && !username) throw invalid('username', 'A password needs a user name');

    const next = { server, tags, username };
    return {
      config: next,
      secrets: { key, ...(password === undefined ? {} : { password }) },
      changed:
        !before ||
        key !== before.key ||
        password !== before.password ||
        (Object.keys(next) as (keyof AppriseConfig)[]).some((field) => next[field] !== saved?.config[field]),
    };
  }

  view({ config: { server, tags, username }, secrets }: Saved): ChannelDestinationView {
    return { apprise: { server, tags, username, hasSecret: secrets !== null, hasPassword: secrets?.password !== undefined } };
  }

  host({ server }: AppriseConfig): string {
    return new URL(server).host;
  }

  address({ config }: ChannelDestination<AppriseConfig, AppriseSecrets>): TypedAddress {
    return { field: 'server', url: config.server };
  }

  wantsPicture(): boolean {
    return false;
  }

  async send(
    { config: { server, tags, username }, secrets: { key, password = '' }, allowPrivate }: SendTarget<AppriseConfig, AppriseSecrets>,
    { message, link }: OutgoingMessage,
    signal: AbortSignal,
  ): Promise<SendResult> {
    const [title, lines] = message.lines.length > 0 ? [message.title, message.lines] : ['BookOrbit', [message.title]];
    const ending = link ? `\n${link}` : '';
    const answer = await this.http.request(`${server}/notify/${encodeURIComponent(key)}`, {
      headers: {
        'Content-Type': 'application/json',
        ...(username ? { Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}` } : {}),
      },
      body: JSON.stringify({
        title: cutText(title, TITLE_LENGTH),
        body: `${cutText(lines.join('\n'), TEXT_LENGTH - ending.length)}${ending}`,
        type: TYPES[message.severity],
        format: 'text',
        // Without one, only services that have no tag would get it.
        tag: tags || 'all',
      }),
      allowPrivate,
      timeoutMs: TIMEOUT_MS,
      signal,
    });
    return appriseResult(answer);
  }
}

function configurationKey(value: string | undefined): string {
  const key = (value ?? '').trim();
  if (!APPRISE_KEY_PATTERN.test(key)) throw invalid('key', 'A key has letters, digits, _ and - only');
  return key;
}

function appriseResult(answer: ChannelAnswer): SendResult {
  if ('failure' in answer) {
    // It may still be passing the message on, one service after the other. A second try would reach the first of them again.
    return answer.waited ? { kind: 'retry', code: answer.failure, mayHaveArrived: true } : answerResult(answer);
  }
  const { status } = answer;
  // Nothing is saved under the key, in the words of its older versions.
  if (status === 204) return { kind: 'retry', code: 'not_found', status };
  // Some of its services may have the message, so it is not sent again. One of them can be broken for good while the others go on.
  if (status === 424) return { kind: 'rejected', code: 'partly_failed', status, uncounted: true };
  return answerResult(answer);
}
