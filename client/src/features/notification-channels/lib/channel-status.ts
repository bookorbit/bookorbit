import type { ChannelDelivery, NotificationChannel } from '@bookorbit/types'

/** What a pill says about one message, or about a channel as a whole. */
export type ChannelPillState =
  | 'delivered'
  | 'sending'
  | 'held'
  | 'waiting'
  | 'retrying'
  | 'failed'
  | 'dropped'
  | 'paused'
  /** Paused as well, but nothing is wrong: alerts to a browser start again when BookOrbit is opened there. */
  | 'signedOut'
  | 'noAlerts'
  | 'unconfirmed'
  | 'unused'

export function deliveryState({
  status,
  tries,
  held,
  nextAttemptAt,
}: Pick<ChannelDelivery, 'status' | 'tries' | 'held' | 'nextAttemptAt'>): ChannelPillState {
  if (status !== 'waiting') return status
  if (held) return 'held'
  return tries > 0 && nextAttemptAt !== null ? 'retrying' : 'waiting'
}

/** Why alerts to a browser rest: nobody is signed in there, or it takes none at the moment. Null for a channel that does not. */
export function restingState({
  service,
  status,
  pauseReason,
}: Pick<NotificationChannel, 'service' | 'status' | 'pauseReason'>): 'signedOut' | 'noAlerts' | null {
  if (service !== 'web_push' || status !== 'paused') return null
  if (pauseReason === 'signed_out') return 'signedOut'
  return pauseReason === 'gone' ? 'noAlerts' : null
}

export function channelState(
  channel: Pick<NotificationChannel, 'service' | 'status' | 'pauseReason' | 'failingSince' | 'nextAttemptAt' | 'lastDelivery'>,
): ChannelPillState {
  const resting = restingState(channel)
  if (resting) return resting
  if (channel.status === 'paused' || channel.status === 'unconfirmed') return channel.status
  if (channel.status === 'active' && channel.failingSince !== null && channel.nextAttemptAt !== null) return 'retrying'
  return channel.lastDelivery ? deliveryState(channel.lastDelivery) : 'unused'
}

/** Failed, or waits for a service: the log offers to send it again. One that is held is on its way as it should be. */
export function canResend(state: ChannelPillState): boolean {
  return state === 'failed' || state === 'dropped' || state === 'waiting' || state === 'retrying'
}

export function isOnItsWay({ status }: Pick<ChannelDelivery, 'status'>): boolean {
  return status === 'waiting' || status === 'sending'
}

const DAY_OF_TRIES_MS = 23 * 60 * 60_000

/** Paused after the last try, and not because one answer already said it all. */
export function pausedAfterADay({ failingSince, pausedAt }: Pick<NotificationChannel, 'failingSince' | 'pausedAt'>): boolean {
  return failingSince !== null && pausedAt !== null && Date.parse(pausedAt) - Date.parse(failingSince) >= DAY_OF_TRIES_MS
}

/** Switched on by a person. One that waits to be confirmed is, and says beside the switch what it waits for. */
export const isOn = ({ status }: Pick<NotificationChannel, 'status'>): boolean => status === 'active' || status === 'unconfirmed'

/** The names the HTTP standard gives them. They are looked up as they are, so they are not translated. */
const REASONS: Record<number, string> = {
  200: 'OK',
  201: 'Created',
  202: 'Accepted',
  204: 'No Content',
  301: 'Moved Permanently',
  302: 'Found',
  303: 'See Other',
  307: 'Temporary Redirect',
  308: 'Permanent Redirect',
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  408: 'Request Timeout',
  409: 'Conflict',
  410: 'Gone',
  413: 'Content Too Large',
  415: 'Unsupported Media Type',
  422: 'Unprocessable Content',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  501: 'Not Implemented',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
  507: 'Insufficient Storage',
}

export function httpAnswer(status: number): string {
  const reason = REASONS[status]
  return reason ? `${status} ${reason}` : String(status)
}
