import { Injectable } from '@nestjs/common';
import type { TelegramChat } from '@bookorbit/types';

import type { SendResult } from '../../channel-adapter';
import { ChannelHttp, answerJson, answerResult, type ChannelRequestInit } from '../../channel-http';
import { cutText } from '../../channel-text';

export const TELEGRAM_HOST = 'api.telegram.org';
const NAME_LENGTH = 255;

export interface TelegramApiChat {
  id: number;
  type: 'private' | 'group' | 'supergroup' | 'channel';
  title?: string;
  first_name?: string;
  last_name?: string;
  username?: string;
}

export interface TelegramRefusal {
  status: number;
  retryAfterMs: number | null;
  /** A group that became a larger one has another id from then on. */
  migratedTo: string | null;
}

/** `otherwise`: no answer, or one that is not Telegram's own, as from a proxy in between. */
export type TelegramAnswer<T> = { result: T } | { refusal: TelegramRefusal } | { otherwise: SendResult };

export type TelegramCallOptions = Pick<ChannelRequestInit, 'signal' | 'timeoutMs' | 'maxAnswerBytes'>;

/**
 * Telegram's bot API. The token is a part of the address, so the address stays in here: no answer,
 * error or log line has it.
 */
@Injectable()
export class TelegramApi {
  constructor(private readonly http: ChannelHttp) {}

  /** `params` as an object, or as a form when a file is among them. */
  async call<T>(token: string, method: string, params: object, options: TelegramCallOptions = {}): Promise<TelegramAnswer<T>> {
    const isForm = 'append' in params;
    const answer = await this.http.request(`https://${TELEGRAM_HOST}/bot${token}/${method}`, {
      ...options,
      ...(isForm ? {} : { headers: { 'Content-Type': 'application/json' } }),
      body: isForm ? (params as BodyInit) : JSON.stringify(params),
      allowPrivate: false,
    });
    const body = answerJson(answer);
    if (body?.ok === true) return { result: body.result as T };
    if ('failure' in answer || body?.ok !== false) return { otherwise: answerResult(answer) };
    const parameters = (body.parameters ?? {}) as { retry_after?: unknown; migrate_to_chat_id?: unknown };
    return {
      refusal: {
        status: answer.status,
        retryAfterMs: typeof parameters.retry_after === 'number' ? parameters.retry_after * 1000 : answer.retryAfterMs,
        migratedTo: typeof parameters.migrate_to_chat_id === 'number' ? String(parameters.migrate_to_chat_id) : null,
      },
    };
  }
}

export function telegramChat({ id, type, title, first_name, last_name, username }: TelegramApiChat): TelegramChat {
  const person = [first_name, last_name].filter(Boolean).join(' ');
  return {
    id: String(id),
    name: cutText(title || person || username || String(id), NAME_LENGTH),
    kind: type === 'supergroup' ? 'group' : type,
  };
}
