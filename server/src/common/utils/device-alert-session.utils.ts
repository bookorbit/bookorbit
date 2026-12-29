import ms, { type StringValue } from 'ms';
import { CHANNEL_LIMITS } from '@bookorbit/types';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Alerts keep coming to a browser for `deviceDays` after BookOrbit was last opened there, while the
 * sign-in that opens it ends sooner. One that ran out later than this still counts for them, and for
 * nothing else. Using a sign-in moves its end to `lifetime` from then, so the end also says when that was.
 */
export function deviceAlertsRunOutAfter(now: Date, lifetime: string): Date {
  return new Date(now.getTime() - Math.max(0, CHANNEL_LIMITS.deviceDays * DAY_MS - ms(lifetime as StringValue)));
}
