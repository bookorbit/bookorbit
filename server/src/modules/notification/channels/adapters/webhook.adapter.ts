import { createHmac } from 'crypto';
import { Injectable } from '@nestjs/common';
import {
  CHANNEL_LIMITS,
  WEBHOOK_SECRET_PREFIX,
  channelBodyValues,
  channelWebhookBody,
  fillChannelBody,
  findChannelBodyFault,
  isProtectedWebhookHeader,
  type ChannelBodyFault,
  type ChannelDestinationInput,
  type ChannelDestinationView,
  type WebhookHeaderInput,
} from '@bookorbit/types';

import {
  invalid,
  secretRequired,
  type ChannelAdapter,
  type ChannelDestination,
  type ConfiguredDestination,
  type OutgoingMessage,
  type SavedDestination,
  type SendResult,
  type SendTarget,
  type TypedAddress,
} from '../channel-adapter';
import { parseChannelAddress } from '../channel-address';
import { ChannelHttp, answerResult } from '../channel-http';

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
/** Without line breaks, or a value could add headers of its own. Node takes nothing beyond Latin-1. */
const HEADER_VALUE = /^[\t\x20-\x7e\xa0-\xff]*$/;
const MIN_SECRET_BYTES = 24;
const MAX_SECRET_BYTES = 64;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

export interface WebhookConfig {
  host: string;
  headerNames: string[];
  /** Left out for the standard body. */
  bodyTemplate?: string;
}

export interface WebhookSecrets {
  url: string;
  signingSecret: string;
  headers: { name: string; value: string }[];
}

type Saved = SavedDestination<WebhookConfig, WebhookSecrets>;

/** JSON to an address of one's own, signed as Standard Webhooks describes it. */
@Injectable()
export class WebhookAdapter implements ChannelAdapter<WebhookConfig, WebhookSecrets> {
  readonly service = 'webhook';
  readonly groups = false;

  constructor(private readonly http: ChannelHttp) {}

  configure({ webhook: input }: ChannelDestinationInput, saved: Saved | null): ConfiguredDestination<WebhookConfig, WebhookSecrets> {
    if (!input && !saved) throw invalid('webhook', 'The settings of the webhook are missing');
    const before: Partial<WebhookSecrets> = saved?.secrets ?? {};

    if (saved && input?.url === undefined && before.url === undefined) throw secretRequired('url');
    const url = parseChannelAddress(input?.url ?? before.url, 'url').href;
    // What was saved for another address stays there.
    const kept: Partial<WebhookSecrets> = url === before.url ? before : {};

    const signingSecret = input?.signingSecret?.trim() || kept.signingSecret;
    if (!signingSecret) throw saved ? secretRequired('signingSecret') : invalid('signingSecret', 'A signing secret is needed');
    if (!signingKey(signingSecret)) {
      throw invalid(
        'signingSecret',
        `The signing secret must be ${WEBHOOK_SECRET_PREFIX} and ${MIN_SECRET_BYTES} to ${MAX_SECRET_BYTES} bytes in base64`,
      );
    }

    if (input?.headers === undefined && kept.headers === undefined && saved && saved.config.headerNames.length > 0) throw secretRequired('headers');
    const headers = input?.headers === undefined ? (kept.headers ?? []) : readHeaders(input.headers, kept.headers ?? [], saved);

    const bodyTemplate = input?.bodyTemplate === undefined ? saved?.config.bodyTemplate : (input.bodyTemplate ?? undefined);
    if (typeof input?.bodyTemplate === 'string') checkBody(input.bodyTemplate);

    const secrets: WebhookSecrets = { url, signingSecret, headers };
    return {
      config: {
        host: new URL(url).host,
        headerNames: headers.map((header) => header.name),
        ...(bodyTemplate === undefined ? {} : { bodyTemplate }),
      },
      secrets,
      changed:
        bodyTemplate !== saved?.config.bodyTemplate ||
        JSON.stringify(secrets) !== JSON.stringify({ url: before.url, signingSecret: before.signingSecret, headers: before.headers }),
    };
  }

  view({ config: { host, headerNames, bodyTemplate }, secrets }: Saved): ChannelDestinationView {
    return { webhook: { host, headerNames, hasSecret: secrets !== null, bodyTemplate: bodyTemplate ?? null } };
  }

  host({ host }: WebhookConfig): string {
    return host;
  }

  address({ secrets }: ChannelDestination<WebhookConfig, WebhookSecrets>): TypedAddress {
    return { field: 'url', url: secrets.url };
  }

  wantsPicture(): boolean {
    return false;
  }

  async send(
    { config, secrets, allowPrivate }: SendTarget<WebhookConfig, WebhookSecrets>,
    message: OutgoingMessage,
    signal: AbortSignal,
  ): Promise<SendResult> {
    const body = config.bodyTemplate === undefined ? standardBody(message) : ownBody(config.bodyTemplate, message);
    if (typeof body !== 'string') return body;
    const sentAt = Math.floor(Date.now() / 1000);
    const answer = await this.http.request(secrets.url, {
      headers: {
        ...Object.fromEntries(secrets.headers.filter(({ name }) => !isProtectedWebhookHeader(name)).map(({ name, value }) => [name, value])),
        'Content-Type': 'application/json',
        'webhook-id': message.id,
        'webhook-timestamp': String(sentAt),
        'webhook-signature': signWebhook(secrets.signingSecret, message.id, sentAt, body),
      },
      body,
      allowPrivate,
      signal,
    });
    return answerResult(answer);
  }
}

function standardBody({ event, facts: [facts = {}], link, createdAt }: OutgoingMessage): string {
  const timestamp = createdAt.toISOString().replace(/\.\d+Z$/, 'Z');
  return JSON.stringify(channelWebhookBody(event, facts, { url: link, timestamp }));
}

/** Or what becomes of the message, when nothing can be made of it that a receiver would understand. */
function ownBody(template: string, { event, facts: [facts = {}], message, link }: OutgoingMessage): string | SendResult {
  const body = fillChannelBody(template, channelBodyValues(event, facts, { message, url: link }));
  if (Buffer.byteLength(body) > CHANNEL_LIMITS.bodyBytes) return { kind: 'rejected', code: 'body_unusable', uncounted: true };
  try {
    JSON.parse(body);
    return body;
  } catch {
    return { kind: 'rejected', code: 'body_unusable' };
  }
}

function checkBody(template: string): void {
  const fault = findChannelBodyFault(template);
  if (!fault) return;
  const { reason, line, column, variable } = fault;
  const place = `line ${line}, column ${column}`;
  const messages: Record<ChannelBodyFault['reason'], string> = {
    empty: 'The body is empty',
    too_long: `The body has more than ${CHANNEL_LIMITS.bodyTemplateLength} characters`,
    unknown_variable: `There is no variable {{${variable}}} (${place})`,
    not_quoted: `{{${variable}}} has to stand between quotation marks (${place})`,
    not_json: `The body is no JSON (${place})`,
  };
  throw invalid('bodyTemplate', messages[reason], { reason, line, column, ...(variable === undefined ? {} : { variable }) });
}

/** The bytes a signing secret stands for, or null when it is not one. */
function signingKey(secret: string): Buffer | null {
  if (!secret.startsWith(WEBHOOK_SECRET_PREFIX)) return null;
  const encoded = secret.slice(WEBHOOK_SECRET_PREFIX.length);
  if (!BASE64.test(encoded)) return null;
  const key = Buffer.from(encoded, 'base64');
  return key.length >= MIN_SECRET_BYTES && key.length <= MAX_SECRET_BYTES ? key : null;
}

export function signWebhook(secret: string, id: string, timestamp: number, body: string): string {
  const key = signingKey(secret);
  if (!key) throw new Error('The signing secret is not usable');
  return `v1,${createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64')}`;
}

/** A header without a value keeps the one it has. */
function readHeaders(input: readonly WebhookHeaderInput[], kept: WebhookSecrets['headers'], saved: Saved | null): WebhookSecrets['headers'] {
  if (input.length > CHANNEL_LIMITS.headers) throw invalid('headers', `At most ${CHANNEL_LIMITS.headers} headers`);
  const seen = new Set<string>();
  return input.map(({ name: rawName, value: newValue }) => {
    const name = rawName.trim();
    const lower = name.toLowerCase();
    if (!HEADER_NAME.test(name) || name.length > CHANNEL_LIMITS.headerNameLength) throw invalid('headers', 'A header name is not valid');
    if (isProtectedWebhookHeader(name)) throw invalid('headers', 'BookOrbit sets this header itself');
    if (seen.has(lower)) throw invalid('headers', 'A header is there twice');
    seen.add(lower);

    const value = newValue ?? kept.find((header) => header.name.toLowerCase() === lower)?.value;
    if (value === undefined) {
      const known = saved?.config.headerNames.some((header) => header.toLowerCase() === lower);
      throw known ? secretRequired('headers') : invalid('headers', 'A header has no value');
    }
    if (!HEADER_VALUE.test(value) || value.length > CHANNEL_LIMITS.headerValueLength) throw invalid('headers', 'A header value is not valid');
    return { name, value };
  });
}
