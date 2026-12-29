import { isServiceFault } from '@bookorbit/types';

import type { SendResult } from './channel-adapter';
import { RETRY_AT_MS, deliveryOutcome } from './channel-backoff';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const start = new Date('2026-12-21T08:00:00Z');
const at = (ms: number) => new Date(start.getTime() + ms);

const message = (createdAt: Date, tries = 1, refusalCounts = true) => ({ createdAt, tries, refusalCounts });
const working = () => ({ failingSince: null as Date | null, failedTries: 0, rejectedInARow: 0, nextAttemptAt: null as Date | null });
const DOWN = { kind: 'retry', code: 'unreachable' } as const;

/** Tries whenever the channel may be tried again, as the worker does, and notes when that was. */
function keepFailing(result: Exclude<SendResult, { kind: 'gone' }> = DOWN) {
  const channel = working();
  const tries: number[] = [];
  let now = start;
  for (let i = 0; i < 50; i += 1) {
    tries.push(now.getTime() - start.getTime());
    const outcome = deliveryOutcome(channel, message(start), result, now);
    Object.assign(channel, outcome.channel);
    if (outcome.channel.status === 'paused') return { tries, outcome, pausedAt: now };
    now = channel.nextAttemptAt ?? now;
  }
  throw new Error('never paused');
}

describe('deliveryOutcome', () => {
  it('tries again after 30 seconds, 3, 15 and 45 minutes, 2, 5, 11, 18 and 24 hours, and then pauses', () => {
    const { tries, outcome, pausedAt } = keepFailing();

    expect(tries).toEqual([0, 30_000, 3 * MINUTE, 15 * MINUTE, 45 * MINUTE, 2 * HOUR, 5 * HOUR, 11 * HOUR, 18 * HOUR, 24 * HOUR]);
    expect(tries.slice(1)).toEqual([...RETRY_AT_MS]);
    expect(outcome).toEqual({
      status: 'failed',
      responseStatus: null,
      errorCode: 'unreachable',
      channel: { status: 'paused', pauseReason: 'unreachable', pausedAt, nextAttemptAt: null },
    });
  });

  it('leaves a message out, and does not call it failed, when nobody is signed in where it was going', () => {
    expect(deliveryOutcome(working(), message(start), { kind: 'pause', code: 'signed_out' }, start)).toEqual({
      status: 'dropped',
      responseStatus: null,
      errorCode: 'signed_out',
      channel: { status: 'paused', pauseReason: 'signed_out', pausedAt: start, nextAttemptAt: null },
    });
  });

  it('remembers since when the service fails', () => {
    const first = deliveryOutcome(working(), message(start), DOWN, start);
    expect(first).toMatchObject({ status: 'waiting', channel: { failingSince: start, failedTries: 1, nextAttemptAt: at(30_000) } });
    const second = deliveryOutcome({ ...working(), ...first.channel } as never, message(start), DOWN, at(30_000));
    expect(second.channel).toMatchObject({ failingSince: start, failedTries: 2 });
  });

  it('starts from the beginning after a message went through: down on Monday and on Friday is not down all week', () => {
    const monday = { ...working(), failingSince: start, failedTries: 6, rejectedInARow: 2 };
    const recovered = deliveryOutcome(monday, message(start), { kind: 'delivered', status: 200 }, at(HOUR));
    expect(recovered).toEqual({
      status: 'delivered',
      responseStatus: 200,
      errorCode: null,
      channel: { failingSince: null, nextAttemptAt: null, failedTries: 0, rejectedInARow: 0, lastSuccessAt: at(HOUR) },
    });

    const friday = at(4 * 24 * HOUR);
    expect(deliveryOutcome({ ...monday, ...recovered.channel }, message(friday), DOWN, friday)).toMatchObject({
      status: 'waiting',
      channel: { failingSince: friday, failedTries: 1, nextAttemptAt: new Date(friday.getTime() + 30_000) },
    });
  });

  it('does not use up its tries while the server itself was off', () => {
    const failing = { ...working(), failingSince: start, failedTries: 2 };
    const morning = at(12 * HOUR);
    expect(deliveryOutcome(failing, message(start), DOWN, morning)).toMatchObject({
      status: 'waiting',
      channel: { failedTries: 3, nextAttemptAt: new Date(morning.getTime() + 12 * MINUTE) },
    });
  });

  it('keeps what an adapter learned about its service', () => {
    expect(deliveryOutcome(working(), message(start), { kind: 'delivered', status: 200, config: { pictures: false } }, start).channel.config).toEqual(
      {
        pictures: false,
      },
    );
  });

  describe('asked to wait', () => {
    const wait = (afterMs: number) => ({ kind: 'wait', code: 'rate_limited', status: 429, afterMs }) as const;

    it('waits that long, and does not call it a failure', () => {
      expect(deliveryOutcome(working(), message(start), wait(90_000), start)).toEqual({
        status: 'waiting',
        responseStatus: 429,
        errorCode: 'rate_limited',
        channel: { nextAttemptAt: at(90_000) },
      });
    });

    it('waits for an hour at most, and never for no time at all', () => {
      expect(deliveryOutcome(working(), message(start), wait(9 * HOUR), start).channel.nextAttemptAt).toEqual(at(HOUR));
      expect(deliveryOutcome(working(), message(start), wait(0), start).channel.nextAttemptAt).toEqual(at(1_000));
    });

    it('counts as a failure once a message has waited for a day, or it would wait forever', () => {
      const now = at(24 * HOUR);
      expect(deliveryOutcome(working(), message(start), wait(40 * MINUTE), now)).toMatchObject({
        status: 'waiting',
        channel: { failingSince: now, failedTries: 1, nextAttemptAt: new Date(now.getTime() + 40 * MINUTE) },
      });
      expect(keepFailing(wait(HOUR)).outcome.channel).toMatchObject({ status: 'paused', pauseReason: 'rate_limited' });
    });
  });

  describe('a message the service does not take', () => {
    const rejected = { kind: 'rejected', code: 'bad_request', status: 400 } as const;

    it('is given up at once, and the next one need not wait', () => {
      const failing = { ...working(), failingSince: start, failedTries: 3 };
      expect(deliveryOutcome(failing, message(start), rejected, at(HOUR))).toEqual({
        status: 'failed',
        responseStatus: 400,
        errorCode: 'bad_request',
        channel: { failingSince: null, nextAttemptAt: null, failedTries: 0, rejectedInARow: 1 },
      });
    });

    it('pauses the channel when it is the fifth in a row', () => {
      expect(deliveryOutcome({ ...working(), rejectedInARow: 3 }, message(start), rejected, start).channel.status).toBeUndefined();
      expect(deliveryOutcome({ ...working(), rejectedInARow: 4 }, message(start), rejected, start)).toMatchObject({
        status: 'failed',
        channel: { status: 'paused', pauseReason: 'bad_request', pausedAt: start },
      });
    });

    it.each([
      ['another address may still take it, or has', false, rejected],
      ['part of it arrived', true, { kind: 'rejected', code: 'partly_failed', status: 424, uncounted: true } as const],
    ])('neither counts nor forgets those before it when %s', (_, refusalCounts, result) => {
      const outcome = deliveryOutcome({ ...working(), rejectedInARow: 4 }, message(start, 1, refusalCounts), result, start);
      expect(outcome).toMatchObject({ status: 'failed', channel: { rejectedInARow: 4 } });
      expect(outcome.channel.status).toBeUndefined();
    });
  });

  describe('a message that BookOrbit itself did not send', () => {
    const unsent = { kind: 'rejected', code: 'body_unusable' } as const;
    const failing = { ...working(), failingSince: start, failedTries: 3, rejectedInARow: 1 };

    it('says nothing about the service, so what is remembered of failed tries stays', () => {
      expect(deliveryOutcome(failing, message(start), { ...unsent, uncounted: true }, at(HOUR))).toEqual({
        status: 'failed',
        responseStatus: null,
        errorCode: 'body_unusable',
        channel: { rejectedInARow: 1 },
      });
    });

    it('is no fault of the service, so nothing waits for that to answer again', () => {
      expect(isServiceFault('body_unusable')).toBe(false);
      expect(isServiceFault('unreachable')).toBe(true);
    });

    it('still pauses a channel whose every message is like that', () => {
      expect(deliveryOutcome(failing, message(start), unsent, start).channel).toEqual({ rejectedInARow: 2 });
      expect(deliveryOutcome({ ...failing, rejectedInARow: 4 }, message(start), unsent, start).channel).toMatchObject({
        status: 'paused',
        pauseReason: 'body_unusable',
      });
    });
  });

  it('pauses at once when the service says that it is over', () => {
    expect(deliveryOutcome(working(), message(start), { kind: 'pause', code: 'gone', status: 410 }, start)).toEqual({
      status: 'failed',
      responseStatus: 410,
      errorCode: 'gone',
      channel: { status: 'paused', pauseReason: 'gone', pausedAt: start, nextAttemptAt: null },
    });
  });

  describe('for a message that may have arrived', () => {
    const cutOff = { ...DOWN, code: 'timed_out', mayHaveArrived: true } as const;

    it('gives up the message, since a second try could deliver it twice, and lets the channel back off', () => {
      expect(deliveryOutcome(working(), message(start), cutOff, start)).toMatchObject({
        status: 'failed',
        errorCode: 'timed_out',
        channel: { failingSince: start, failedTries: 1, nextAttemptAt: at(30_000) },
      });
    });

    it('still pauses a channel that never does anything else', () => {
      expect(keepFailing(cutOff).tries).toHaveLength(RETRY_AT_MS.length + 1);
    });
  });

  describe('for a message that is asked for again later', () => {
    const later = { kind: 'later', code: 'recipient_refused', status: 451 } as const;

    it('waits with this message only, longer after each try', () => {
      const failing = { ...working(), failingSince: start, failedTries: 3 };
      const first = deliveryOutcome(failing, message(start, 1), later, start);
      expect(first).toEqual({
        status: 'waiting',
        responseStatus: 451,
        errorCode: 'recipient_refused',
        dueAt: at(30_000),
        // The service answered, so whatever was wrong with it is over.
        channel: { failingSince: null, nextAttemptAt: null, failedTries: 0 },
      });
      expect(deliveryOutcome(working(), message(start, 3), later, start)).toMatchObject({ dueAt: at(12 * MINUTE) });
    });

    it('gives it up after a day of tries', () => {
      expect(deliveryOutcome(working(), message(start, RETRY_AT_MS.length), later, start).status).toBe('waiting');
      const last = deliveryOutcome(working(), message(start, RETRY_AT_MS.length + 1), later, start);
      expect(last).toMatchObject({ status: 'failed', errorCode: 'recipient_refused' });
      expect(last.channel.status).toBeUndefined();
    });
  });
});
