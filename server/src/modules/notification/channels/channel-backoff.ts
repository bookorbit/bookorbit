import type { ChannelErrorCode } from '@bookorbit/types';

import type { NotificationChannelRow, NotificationDeliveryRow } from '../../../db/schema';
import type { SendResult } from './channel-adapter';
import type { DeliveryOutcome } from './notification-delivery.repository';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** When a channel is tried again, counted from its first failure. After the last one it is paused. */
export const RETRY_AT_MS = [30 * SECOND, 3 * MINUTE, 15 * MINUTE, 45 * MINUTE, 2 * HOUR, 5 * HOUR, 11 * HOUR, 18 * HOUR, 24 * HOUR] as const;
const MAX_WAIT_MS = HOUR;
const MIN_WAIT_MS = SECOND;
const MAX_REJECTED_IN_A_ROW = 5;

type ChannelState = Pick<NotificationChannelRow, 'failingSince' | 'failedTries' | 'rejectedInARow'>;
type Undelivered = Exclude<SendResult, { kind: 'delivered' } | { kind: 'gone' }>;

const WORKING = { failingSince: null, nextAttemptAt: null, failedTries: 0 } as const;

/** What the answer to one message means for that message and for its channel. */
export function deliveryOutcome(
  channel: ChannelState,
  message: Pick<NotificationDeliveryRow, 'createdAt' | 'tries'> & { refusalCounts: boolean },
  result: Exclude<SendResult, { kind: 'gone' }>,
  now: Date,
): DeliveryOutcome {
  if (result.kind === 'delivered') {
    return {
      status: 'delivered',
      responseStatus: result.status,
      errorCode: null,
      channel: { ...WORKING, rejectedInARow: 0, lastSuccessAt: now, ...(result.config ? { config: result.config } : {}) },
    };
  }

  switch (result.kind) {
    case 'pause':
      return paused(result, now);
    case 'rejected': {
      const rejectedInARow = channel.rejectedInARow + (message.refusalCounts && !result.uncounted ? 1 : 0);
      if (rejectedInARow >= MAX_REJECTED_IN_A_ROW) return paused(result, now);
      // The service is there and answers, so the next message need not wait. Unless it was never asked.
      return { ...answerOf(result), status: 'failed', channel: { ...(result.code === 'body_unusable' ? {} : WORKING), rejectedInARow } };
    }
    case 'wait': {
      const waitMs = Math.min(Math.max(result.afterMs, MIN_WAIT_MS), MAX_WAIT_MS);
      // Not a failure, until it has kept a message for a day.
      if (now.getTime() - message.createdAt.getTime() < DAY) {
        return { ...answerOf(result), status: 'waiting', channel: { nextAttemptAt: new Date(now.getTime() + waitMs) } };
      }
      return failedTry(channel, result, now, waitMs);
    }
    case 'later': {
      // Counted by the message and not by the channel, whose other messages go out meanwhile.
      const gapMs = gapBeforeTry(message.tries - 1);
      if (gapMs === null) return { ...answerOf(result), status: 'failed', channel: WORKING };
      return { ...answerOf(result), status: 'waiting', dueAt: new Date(now.getTime() + gapMs), channel: WORKING };
    }
    case 'retry': {
      const outcome = failedTry(channel, result, now, 0);
      return result.mayHaveArrived ? { ...outcome, status: 'failed' } : outcome;
    }
  }
}

/** The time between two tries, not since the first: a server that was off for a night must not use up its tries in a minute. Null after the last. */
function gapBeforeTry(failedTries: number): number | null {
  if (failedTries >= RETRY_AT_MS.length) return null;
  return RETRY_AT_MS[failedTries] - (RETRY_AT_MS[failedTries - 1] ?? 0);
}

function failedTry(channel: ChannelState, result: Undelivered, now: Date, minWaitMs: number): DeliveryOutcome {
  const { failedTries } = channel;
  const gapMs = gapBeforeTry(failedTries);
  if (gapMs === null) return paused(result, now);
  return {
    ...answerOf(result),
    status: 'waiting',
    channel: {
      failingSince: channel.failingSince ?? now,
      failedTries: failedTries + 1,
      nextAttemptAt: new Date(now.getTime() + Math.max(gapMs, minWaitMs)),
    },
  };
}

function paused(result: Undelivered, now: Date): DeliveryOutcome {
  return {
    ...answerOf(result),
    // Somebody signed out of the browser it was for, and that is no failure.
    status: result.code === 'signed_out' ? 'dropped' : 'failed',
    channel: { status: 'paused', pauseReason: result.code, pausedAt: now, nextAttemptAt: null },
  };
}

const answerOf = (result: { code: ChannelErrorCode; status?: number }) => ({ responseStatus: result.status ?? null, errorCode: result.code });
