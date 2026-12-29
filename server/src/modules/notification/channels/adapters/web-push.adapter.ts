import { ECDH } from 'crypto';
import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { CHANNEL_LIMITS, LOCALE_DIRECTIONS, type SaveDeviceRequest } from '@bookorbit/types';

import { appConfig } from '../../../../config/config';
import {
  invalid,
  type ChannelAdapter,
  type ChannelDestination,
  type OutgoingMessage,
  type SavedDestination,
  type SendResult,
  type SendTarget,
} from '../channel-adapter';
import { ChannelHttp, answerResult, type ChannelAnswer } from '../channel-http';
import { linkBaseOf } from '../channel-outgoing.service';
import { refused } from '../channel-request-errors';
import { cutText } from '../channel-text';
import { DeviceKeys } from '../device-keys.service';

/** What fits into the 4,096 bytes every push service takes, once it is encrypted. */
const PAYLOAD_BYTES = 3993;
/** Far more than any system shows, and it leaves the text its room. */
const TITLE_BYTES = 600;
/** How long the push service keeps a message for a device that is off. */
const KEPT_SECONDS = 24 * 60 * 60;
const DEFAULT_WAIT_MS = 60_000;

/** `serverKey` is the public key the browser was turned on with. It takes nothing signed with another one. */
export interface WebPushConfig {
  serverKey: string;
  installed: boolean;
  mobile: boolean;
}

/** Whoever has these can write to the browser, or read what is sent to it. */
export interface WebPushSecrets {
  endpoint: string;
  p256dh: string;
  auth: string;
}

type Saved = SavedDestination<WebPushConfig, WebPushSecrets>;

/**
 * Alerts in a reader's own browser. The browser hands over where to send them, so there is no form
 * for it: `DeviceAlerts` saves what comes from there, and the rest of a channel is changed as usual.
 */
@Injectable()
export class WebPushAdapter implements ChannelAdapter<WebPushConfig, WebPushSecrets> {
  readonly service = 'web_push';
  readonly groups = true;
  /**
   * Nearly all browsers are reached through the same few hosts. When one of those hangs, every one of
   * its channels finds out for itself, and without a limit they would take all places for minutes.
   */
  readonly places = 4;
  readonly setUpInBrowser = true;

  /** Who runs this server, for the push services. They only take an https address or a mail address, and nobody's mail address is given away. */
  readonly contact: string | null;

  constructor(
    private readonly http: ChannelHttp,
    private readonly keys: DeviceKeys,
    @Inject(appConfig.KEY) app: ConfigType<typeof appConfig>,
  ) {
    const base = linkBaseOf(app.appUrl);
    this.contact = base?.startsWith('https:') ? base : null;
  }

  configure(): never {
    throw refused(BadRequestException, 'SERVICE_UNAVAILABLE', 'Alerts on a device are turned on in its browser');
  }

  /** Whose browser it is only the service of the reader knows, and adds. */
  view({ config: { installed, mobile } }: Saved) {
    return { web_push: { installed, mobile, thisDevice: false } };
  }

  host(): null {
    return null;
  }

  wantsPicture(): boolean {
    return false;
  }

  async send({ config, secrets }: SendTarget<WebPushConfig, WebPushSecrets>, message: OutgoingMessage, signal: AbortSignal): Promise<SendResult> {
    if (!this.contact) return { kind: 'pause', code: 'no_https' };
    const pair = await this.keys.find();
    if (!pair) return { kind: 'retry', code: 'secret_unreadable' };
    if (pair.publicKey !== config.serverKey) return { kind: 'pause', code: 'secret_unreadable' };

    const { generateRequestDetails } = await import('web-push');
    const { endpoint, headers, body } = generateRequestDetails(
      { endpoint: secrets.endpoint, keys: { p256dh: secrets.p256dh, auth: secrets.auth } },
      alertPayload(message),
      {
        vapidDetails: { subject: this.contact, ...pair },
        TTL: KEPT_SECONDS,
        contentEncoding: 'aes128gcm',
        // A second try of the same message takes the place of the first where that still waits for its device.
        topic: message.id.replaceAll('-', ''),
      },
    );
    // Also for an admin: a browser says where this goes, and a push service is never at home.
    return pushResult(await this.http.request(endpoint, { headers: asText(headers), body, allowPrivate: false, signal }));
  }
}

/** Checks what a browser handed over. The keys are only used when a message is sent, much too late to find a mistake. */
export function deviceDestination(input: SaveDeviceRequest): ChannelDestination<WebPushConfig, WebPushSecrets> {
  const { p256dh, auth } = input.keys;
  if (!isPushAddress(input.endpoint)) throw invalid('endpoint', 'This is not the address of a push service');
  if (!isPointOnCurve(p256dh)) throw invalid('keys', 'These are not the keys of a browser');
  return {
    config: { serverKey: input.serverKey, installed: input.installed ?? false, mobile: input.mobile ?? false },
    secrets: { endpoint: input.endpoint, p256dh, auth },
  };
}

function isPushAddress(value: string): boolean {
  if (value.length > CHANNEL_LIMITS.urlLength || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password;
}

function isPointOnCurve(key: string): boolean {
  try {
    ECDH.convertKey(key, 'prime256v1', 'base64url');
    return true;
  } catch {
    return false;
  }
}

const bytesInJson = (text: string): number => Buffer.byteLength(JSON.stringify(text)) - 2;

/** What `push-sw.js` in the web app reads. An older one may read it, so nothing is renamed or taken away. */
export function alertPayload(outgoing: OutgoingMessage): string {
  const { id, message, locale, link } = outgoing;
  const payload = { id, title: '', body: '', path: pathOf(link), lang: locale, dir: LOCALE_DIRECTIONS[locale] };
  const room = PAYLOAD_BYTES - Buffer.byteLength(JSON.stringify(payload));
  // Only a path in full-width letters can be this long, and half of one leads nowhere.
  if (room < TITLE_BYTES) return alertPayload({ ...outgoing, link: null });
  payload.title = cutText(message.title, TITLE_BYTES, bytesInJson);
  payload.body = cutText(message.lines.join('\n'), room - bytesInJson(payload.title), bytesInJson);
  return JSON.stringify(payload);
}

/** Without the host: the worker opens it at the address its reader uses, where they are signed in. */
function pathOf(link: string | null): string {
  if (link === null) return '/';
  return link.slice(new URL(link).origin.length) || '/';
}

function pushResult(answer: ChannelAnswer): SendResult {
  if ('failure' in answer) return answerResult(answer);
  switch (answer.status) {
    case 404:
    case 410:
      return { kind: 'gone' };
    // How Microsoft asks for less.
    case 406:
      return { kind: 'wait', code: 'rate_limited', status: answer.status, afterMs: answer.retryAfterMs ?? DEFAULT_WAIT_MS };
  }
  return answerResult(answer);
}

/** Without its length, which `fetch` counts itself. */
function asText(headers: Record<string, string | number>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).flatMap(([name, value]) => (name === 'Content-Length' ? [] : [[name, String(value)]])));
}
