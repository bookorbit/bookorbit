import type { TelegramAnswer, TelegramApi, TelegramApiChat } from '../adapters/telegram/telegram-api';

type Update = { update_id: number } & Record<string, unknown>;

/** Behaves as Telegram does with updates: they stay until a later offset confirms them, and two readers at once is one too many. */
export class FakeTelegram {
  readonly updates: Update[] = [];
  readonly calls: { method: string; params: Record<string, unknown> }[] = [];
  reading = 0;
  mostAtOnce = 0;
  /** Set to hold a read until it is called. */
  gate: Promise<void> | null = null;
  webhookElsewhere = false;
  tokenKnown = true;
  /** Statuses for the next calls, whatever they are. */
  readonly refusals: number[] = [];
  /** What `getChat` knows, by id. */
  readonly chats = new Map<string, TelegramApiChat>();
  /** Groups that became larger ones, with their new ids. */
  readonly migrated = new Map<string, string>();
  private nextId = 1_000;

  readonly api = {
    call: async (_token: string, method: string, params: Record<string, unknown>): Promise<TelegramAnswer<unknown>> => {
      this.calls.push({ method, params });
      const refused = this.refusals.shift() ?? (this.tokenKnown ? undefined : 401);
      if (refused) return no(refused);
      if (method === 'getMe') return { result: { username: 'our_books_bot' } };
      if (method === 'getChatMemberCount') return { result: 5 };
      if (method === 'getUpdates') return this.getUpdates(params);
      const chatId = String(params.chat_id);
      if (method === 'getChat') {
        const chat = this.chats.get(chatId);
        return chat ? { result: chat } : no(400);
      }
      return this.migrated.has(chatId) ? no(400, this.migrated.get(chatId)) : { result: {} };
    },
  } as unknown as TelegramApi;

  write(chat: Partial<TelegramApiChat>, text: string, more: Record<string, unknown> = {}): void {
    this.updates.push({ update_id: this.nextId++, message: { chat: { type: 'private', ...chat }, text, ...more } });
  }

  member(chat: Partial<TelegramApiChat>, status: string): void {
    this.updates.push({ update_id: this.nextId++, my_chat_member: { chat: { type: 'group', ...chat }, new_chat_member: { status } } });
  }

  private async getUpdates({ offset, limit }: Record<string, unknown>): Promise<TelegramAnswer<unknown>> {
    if (this.webhookElsewhere || this.reading > 0) return no(409);
    this.reading += 1;
    this.mostAtOnce = Math.max(this.mostAtOnce, this.reading);
    try {
      if (typeof offset === 'number') this.updates.splice(0, this.updates.length, ...this.updates.filter(({ update_id }) => update_id >= offset));
      const page = this.updates.slice(0, Number(limit));
      await (this.gate ?? new Promise((resolve) => setImmediate(resolve)));
      return { result: page };
    } finally {
      this.reading -= 1;
    }
  }
}

const no = (status: number, migratedTo: string | null = null): TelegramAnswer<never> => ({ refusal: { status, retryAfterMs: null, migratedTo } });
