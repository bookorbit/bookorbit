import { Inject, Injectable } from '@nestjs/common';
import { CHANNEL_LIMITS } from '@bookorbit/types';

import { CHANNEL_CLOCK, type ChannelClock } from './channel-clock';

const WINDOW_MS = 60_000;

/** Looking for a Telegram chat has a count of its own: the page asks by itself each time its reader comes back to it. */
export const PER_MINUTE = { test: CHANNEL_LIMITS.testsPerMinute, look: 30 } as const;

/** Counts by person: `@Throttle` runs before the sign-in is known, so it can only count by address. */
@Injectable()
export class ChannelTestLimiter {
  private readonly taken = new Map<string, number[]>();

  constructor(@Inject(CHANNEL_CLOCK) private readonly now: ChannelClock) {}

  /** Null when it may run, and is counted. Otherwise how long to wait. */
  take(userId: number, what: keyof typeof PER_MINUTE = 'test'): number | null {
    const now = this.now().getTime();
    for (const [key, times] of this.taken) if (times[times.length - 1] <= now - WINDOW_MS) this.taken.delete(key);

    const key = `${what}:${userId}`;
    const recent = (this.taken.get(key) ?? []).filter((time) => time > now - WINDOW_MS);
    if (recent.length >= PER_MINUTE[what]) return recent[0] + WINDOW_MS - now;
    this.taken.set(key, [...recent, now]);
    return null;
  }
}
