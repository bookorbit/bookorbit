import { Injectable } from '@nestjs/common';
import type { ChannelErrorCode } from '@bookorbit/types';

import { ResponseTooLargeError, readBoundedText } from '../../../common/utils/bounded-response';
import { safeFetch } from '../../../common/utils/safe-fetch';
import { PrivateAddressException, RemoteHostResolutionException } from '../../../common/utils/ssrf.utils';
import type { SendResult } from './channel-adapter';

const MAX_ANSWER_BYTES = 64 * 1024;
export const CHANNEL_TIMEOUT_MS = 10_000;
export const CHANNEL_PICTURE_TIMEOUT_MS = 20_000;
const DEFAULT_WAIT_MS = 60_000;
const MAX_CAUSES = 5;

export interface ChannelRequestInit {
  method?: 'GET' | 'POST' | 'PUT';
  headers?: Record<string, string>;
  /** `FormData` has to be the one from `undici`: the global one arrives as plain text. */
  body?: string | Buffer | BodyInit;
  allowPrivate: boolean;
  timeoutMs?: number;
  /** For a service whose answer is what is wanted, and is long. */
  maxAnswerBytes?: number;
  signal?: AbortSignal;
}

/** Either an answer, or why there was none. `waited`: all the time it was given ran out, and not just that for reaching the service. */
export type ChannelAnswer = { status: number; text: string; retryAfterMs: number | null } | { failure: ChannelErrorCode; waited?: true };

/**
 * The one way out for channel messages: the address that was checked is the one connected to, no
 * redirect is followed, link-local and cloud metadata addresses are refused for everybody, and an
 * answer is read up to 64 KB. Its text is for an adapter to look for a code in; it is never
 * logged, stored or shown. Neither is the address, which is a secret for some services: what went
 * wrong is told as a code only.
 */
@Injectable()
export class ChannelHttp {
  async request(
    url: string,
    { method = 'POST', headers, body, allowPrivate, timeoutMs = CHANNEL_TIMEOUT_MS, maxAnswerBytes = MAX_ANSWER_BYTES, signal }: ChannelRequestInit,
  ): Promise<ChannelAnswer> {
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      const response = await safeFetch(
        url,
        {
          method,
          headers: withUserAgent(headers),
          body: body as BodyInit | undefined,
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        },
        { allowPrivate, blockLinkLocal: true, pinResolvedAddress: true },
      );
      return {
        status: response.status,
        text: await this.answerText(response, maxAnswerBytes),
        retryAfterMs: retryAfterMs(response.headers.get('retry-after')),
      };
    } catch (error) {
      const failure = failureCode(error);
      return failure === 'timed_out' && timeout.aborted ? { failure, waited: true } : { failure };
    }
  }

  /** The status decides. A service that says 200 and then too much, or hangs up, has the message all the same. */
  private async answerText(response: Response, maxBytes: number): Promise<string> {
    try {
      return await readBoundedText(response, maxBytes);
    } catch (error) {
      if (response.ok || error instanceof ResponseTooLargeError) return '';
      throw error;
    }
  }
}

function withUserAgent(headers: Record<string, string> = {}): Record<string, string> {
  return Object.keys(headers).some((name) => name.toLowerCase() === 'user-agent') ? headers : { ...headers, 'User-Agent': 'BookOrbit' };
}

/** What an answer means for every service, unless its adapter knows better. */
export function answerResult(answer: ChannelAnswer): SendResult {
  if ('failure' in answer) return { kind: 'retry', code: answer.failure };
  const { status } = answer;
  if (status >= 200 && status < 300) return { kind: 'delivered', status };
  switch (status) {
    case 429:
      return { kind: 'wait', code: 'rate_limited', status, afterMs: answer.retryAfterMs ?? DEFAULT_WAIT_MS };
    case 400:
    case 422:
      return { kind: 'rejected', code: 'bad_request', status };
    case 413:
      return { kind: 'rejected', code: 'too_large', status };
    case 410:
      return { kind: 'pause', code: 'gone', status };
    // At home, a proxy that is just starting gives all of these for a service that is fine.
    case 401:
      return { kind: 'retry', code: 'unauthorized', status };
    case 403:
      return { kind: 'retry', code: 'forbidden', status };
    case 404:
    case 405:
      return { kind: 'retry', code: 'not_found', status };
    case 408:
      return { kind: 'retry', code: 'timed_out', status };
  }
  if (status >= 300 && status < 400) return { kind: 'retry', code: 'redirected', status };
  if (status === 425 || status >= 500) return { kind: 'retry', code: 'server_error', status };
  return { kind: 'rejected', code: 'bad_request', status };
}

const NAME_NOT_FOUND = new Set(['ENOTFOUND', 'EAI_AGAIN', 'EAI_NODATA', 'EAI_NONAME', 'ENODATA']);
const TIMED_OUT = new Set(['ETIMEDOUT', 'ESOCKETTIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);
const TLS = /^(ERR_TLS_|ERR_SSL_|CERT_|UNABLE_TO_|SELF_SIGNED_|DEPTH_ZERO_|EPROTO$|HOSTNAME_MISMATCH$|INVALID_CA$)/;

/** `fetch` wraps the real error, sometimes more than once, and an address that is tried on two families holds several. */
function* causes(error: unknown, depth = 0): Generator<Error> {
  if (!(error instanceof Error) || depth > MAX_CAUSES) return;
  yield error;
  if (error instanceof AggregateError) for (const inner of error.errors) yield* causes(inner, depth + 1);
  yield* causes(error.cause, depth + 1);
}

export function failureCode(error: unknown): ChannelErrorCode {
  const chain = [...causes(error)];
  const codes = chain.map((cause) => (cause as NodeJS.ErrnoException).code).filter((code): code is string => typeof code === 'string');
  if (chain.some((cause) => cause instanceof PrivateAddressException)) return 'private_address';
  if (chain.some((cause) => cause instanceof RemoteHostResolutionException) || codes.some((code) => NAME_NOT_FOUND.has(code)))
    return 'name_not_found';
  if (chain.some((cause) => cause.name === 'TimeoutError') || codes.some((code) => TIMED_OUT.has(code))) return 'timed_out';
  if (codes.some((code) => TLS.test(code))) return 'tls';
  return 'unreachable';
}

/** The object in an answer, or null when it holds none: a proxy in between answers in its own way. */
export function answerJson(answer: ChannelAnswer): Record<string, unknown> | null {
  if ('failure' in answer) return null;
  try {
    const value: unknown = JSON.parse(answer.text);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** `Retry-After` in seconds or as a date. */
export function retryAfterMs(header: string | null, now = Date.now()): number | null {
  if (!header) return null;
  const value = header.trim();
  const ms = /^\d+(\.\d+)?$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isFinite(ms) ? Math.max(0, Math.ceil(ms)) : null;
}
