import { describe, expect, it } from 'vitest'

import { channelDelivery, deviceChannel, sharedChannel } from '../testing/channel-fixtures'
import { canResend, channelState, deliveryState, httpAnswer, isOn, pausedAfterADay } from './channel-status'

const later = '2026-12-27T11:00:00.000Z'

describe('the state of a message', () => {
  it('tells waiting for its turn from waiting for another try', () => {
    expect(deliveryState(channelDelivery({ status: 'waiting', tries: 0, nextAttemptAt: later }))).toBe('waiting')
    expect(deliveryState(channelDelivery({ status: 'waiting', tries: 2, nextAttemptAt: later }))).toBe('retrying')
    // Nothing is tried while the channel is off.
    expect(deliveryState(channelDelivery({ status: 'waiting', tries: 2, nextAttemptAt: null }))).toBe('waiting')
  })

  it('knows one that is held for others of its kind, which is no trouble', () => {
    const held = channelDelivery({ status: 'waiting', tries: 0, held: true, nextAttemptAt: later })

    expect(deliveryState(held)).toBe('held')
    expect(canResend('held')).toBe(false)
    expect(channelState(sharedChannel({ lastDelivery: held, waitingCount: 1 }))).toBe('held')
  })

  it('offers to send again only what did not arrive', () => {
    expect((['failed', 'dropped', 'waiting', 'retrying'] as const).every(canResend)).toBe(true)
    expect((['delivered', 'sending'] as const).some(canResend)).toBe(false)
  })
})

describe('the state of a channel', () => {
  const lastDelivery = channelDelivery()

  it('puts a pause before everything else', () => {
    expect(channelState(sharedChannel({ status: 'paused', lastDelivery, failingSince: later, nextAttemptAt: later }))).toBe('paused')
  })

  it('calls a browser that takes none calm, and the same end of any other service a pause', () => {
    const gone = { status: 'paused', pauseReason: 'gone', lastDelivery } as const
    expect(channelState(deviceChannel(gone))).toBe('noAlerts')
    expect(channelState(deviceChannel({ ...gone, pauseReason: 'signed_out' }))).toBe('signedOut')
    expect(channelState(deviceChannel({ ...gone, pauseReason: 'secret_unreadable' }))).toBe('paused')
    expect(channelState(sharedChannel(gone))).toBe('paused')
  })

  it('says that one waits to be confirmed, which is switched on all the same', () => {
    expect(channelState(sharedChannel({ status: 'unconfirmed', lastDelivery }))).toBe('unconfirmed')
    expect((['active', 'unconfirmed'] as const).every((status) => isOn({ status }))).toBe(true)
    expect((['off', 'paused'] as const).some((status) => isOn({ status }))).toBe(false)
  })

  it('shows trouble although the last message only waits behind it', () => {
    const waiting = channelDelivery({ status: 'waiting', tries: 0 })

    expect(channelState(sharedChannel({ failingSince: later, nextAttemptAt: later, lastDelivery: waiting }))).toBe('retrying')
    expect(channelState(sharedChannel({ status: 'off', failingSince: later, nextAttemptAt: later, lastDelivery: waiting }))).toBe('waiting')
  })

  it('shows the last message, and says when there was none', () => {
    expect(channelState(sharedChannel({ lastDelivery }))).toBe('delivered')
    expect(channelState(sharedChannel())).toBe('unused')
  })

  it('knows a pause after a day from one that came at once', () => {
    const pausedAt = '2026-12-28T10:00:05.000Z'

    expect(pausedAfterADay({ failingSince: '2026-12-27T10:00:00.000Z', pausedAt })).toBe(true)
    expect(pausedAfterADay({ failingSince: '2026-12-28T10:00:00.000Z', pausedAt })).toBe(false)
    expect(pausedAfterADay({ failingSince: null, pausedAt })).toBe(false)
  })
})

describe('httpAnswer', () => {
  it('names the statuses people look up, and shows the others as they are', () => {
    expect(httpAnswer(404)).toBe('404 Not Found')
    expect(httpAnswer(599)).toBe('599')
  })
})
