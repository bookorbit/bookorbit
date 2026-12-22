import type { AiDailyHours } from '@bookorbit/types';

const MINUTE_MS = 60_000;

/** Hours from `from` to `to` minutes from now on this machine's clock, which is the server's. */
export function hoursAround(from: number, to: number, now = Date.now()): AiDailyHours {
  return { from: timeAt(now + from * MINUTE_MS), to: timeAt(now + to * MINUTE_MS) };
}

function timeAt(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}
