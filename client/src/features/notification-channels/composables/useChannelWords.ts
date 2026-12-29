import { useI18n } from 'vue-i18n'
import {
  DEFAULT_LOCALE,
  channelErrorKeys,
  channelMessage,
  type ChannelDelivery,
  type ChannelErrorCode,
  type ChannelMessage,
  type ChannelMessageInput,
  type ChannelMessageTools,
  type ChannelKind,
  type ChannelOffer,
  type ChannelService,
  type Locale,
  type NotificationChannel,
} from '@bookorbit/types'

import { formatConjunctionList, formatDate, formatList, formatRelativeFromNow, formatRelativeTime } from '@/i18n/formatters'
import type { AnyChannel } from '../api/channel-calls'
import type { ChannelChoice } from '../lib/channel-choices'
import { SHARED_EVENT_SCOPE, channelSends, type ChannelEventScope, type ChannelSends } from '../lib/channel-events'
import { channelState, httpAnswer } from '../lib/channel-status'
import { withShortNames } from '../lib/short-names'
import { serviceDefinition } from '../services'
import { useChannelClock } from './useChannelClock'

/** How long two names may be to stand on one line of the list. The sheet shows them all. */
const TWO_NAMES_LENGTH = 32
/** Chinese, Japanese and Korean letters are twice as wide as others. */
const lengthOnScreen = (text: string) => text.length + (text.match(/[\u1100-\u11ff\u2e80-\ud7ff\uf900-\ufaff\uff00-\uff60]/g)?.length ?? 0)

export interface SendsLine {
  tone: 'all' | 'problems' | 'none' | 'single'
  text: string
}

const DAY_MS = 86_400_000
const dayOf = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS
/** In days of the calendar: what was at eleven last night was yesterday. */
const daysSince = (then: Date, now: Date) => dayOf(now) - dayOf(then)

/** Puts channels and their messages into words. */
export function useChannelWords() {
  const { t, te } = useI18n({ useScope: 'global' })
  const now = useChannelClock()

  function tools(locale?: Locale): ChannelMessageTools {
    return {
      t: (key, params = {}) => (locale ? t(key, params, { locale }) : t(key, params)),
      has: (key) => te(key, locale) || te(key, DEFAULT_LOCALE),
      list: (values) => formatConjunctionList(values, locale),
    }
  }

  /** In the reader's language, or in the one the channel sends in. */
  function message(input: ChannelMessageInput, locale?: Locale): ChannelMessage {
    return channelMessage(input, tools(locale))
  }

  /** One line about a message: as it was sent, and short enough to always tell what happened. */
  function summary({ event, facts, count, outOfSight }: Pick<ChannelDelivery, 'event' | 'facts' | 'count' | 'outOfSight'>): {
    full: string
    short: string
  } {
    const unseen = t('notificationChannels.log.outOfSight')
    if (outOfSight) return { full: unseen, short: unseen }
    return { full: message({ event, facts, count }).summary, short: message({ event, facts: facts.map(withShortNames), count }).summary }
  }

  function ago(at: string): string {
    return formatRelativeFromNow(new Date(at), now.value)
  }

  /** A whole sentence. The words a service answered with are never shown. */
  function problem(code: ChannelErrorCode | null, service: ChannelService | null): string {
    const key = code === null ? undefined : channelErrorKeys(service ?? '', code).find((known) => te(known, DEFAULT_LOCALE))
    return t(key ?? 'notificationChannels.failures.unknown')
  }

  /** What a service answered with: "200 OK", or the bare number where it speaks something else than HTTP. */
  function answerWords(service: ChannelService | null, status: number): string {
    return (service && serviceDefinition(service)?.answer?.(status)) || httpAnswer(status)
  }

  /** As short as the log needs it: "200 OK", "Timed out". */
  function answer({ responseStatus, errorCode }: Pick<ChannelDelivery, 'responseStatus' | 'errorCode'>, service: ChannelService | null): string {
    if (responseStatus !== null) return answerWords(service, responseStatus)
    const key = `notificationChannels.answers.${errorCode}`
    return errorCode !== null && te(key, DEFAULT_LOCALE) ? t(key) : ''
  }

  /** What the service last answered, when that is why the channel is paused. */
  function pauseAnswer({ lastDelivery, pauseReason, service }: Pick<NotificationChannel, 'lastDelivery' | 'pauseReason' | 'service'>): string | null {
    return lastDelivery?.responseStatus && lastDelivery.errorCode === pauseReason ? answerWords(service, lastDelivery.responseStatus) : null
  }

  function offerName(offer: ChannelOffer, { everyRequest }: ChannelEventScope): string {
    if (offer === 'newBooks') return t('notificationChannels.sends.newBooks')
    if (offer !== 'bookRequests') return t(`notifications.preferences.categories.${offer}.label`)
    return t(everyRequest ? 'notificationChannels.sends.requests' : 'notificationChannels.sends.myRequests')
  }

  /** The two lines of the "Sends" column. */
  function sendsLines(channel: Pick<NotificationChannel, 'service' | 'events'>, scope = SHARED_EVENT_SCOPE): [SendsLine, SendsLine] {
    const sends = channelSends(channel.events, scope)
    const text = (key: string, params: Record<string, string | number> = {}) => t(`notificationChannels.sends.${key}`, params)
    const nothingElse: SendsLine = { tone: 'none', text: text('nothingElse') }

    if (sends.extent === 'nothing') {
      return [
        { tone: 'none', text: text('nothing') },
        { tone: 'none', text: text('nothingHint') },
      ]
    }
    if (sends.extent === 'everything') {
      const singly = serviceDefinition(channel.service)?.machine === true
      return [
        { tone: 'all', text: text('everything') },
        { tone: 'single', text: text(singly ? 'singly' : 'grouped') },
      ]
    }
    const { problems, silent } = sends
    const [exception] = silent
    if (sends.extent === 'problems') {
      const where: SendsLine =
        exception === undefined
          ? nothingElse
          : {
              tone: 'problems',
              text:
                silent.length === 1
                  ? text('allBut', { name: offerName(exception, scope) })
                  : text('inSome', { chosen: problems.length, count: problems.length + silent.length }),
            }
      return [{ tone: 'problems', text: text('problemsOnly') }, where]
    }

    const names = sends.full.map((offer) => {
      if (offer === 'bookRequests' && sends.someRequests) return text('someRequests')
      return offer === 'newBooks' && sends.newBooksIn !== null ? text('newBooksIn', { count: sends.newBooksIn }) : offerName(offer, scope)
    })
    const rest: SendsLine =
      problems.length === 0
        ? nothingElse
        : { tone: 'problems', text: silent.length === 0 ? text('problemsInRest') : text('problemsInMore', { count: problems.length }) }
    return [{ tone: 'all', text: requestsAndNewBooks(sends, scope) ?? inFull(names) }, rest]
  }

  /** What a new channel sends, as one phrase: as two names in a list, the second would start with a capital. */
  function requestsAndNewBooks({ full, someRequests, newBooksIn }: ChannelSends, { everyRequest }: ChannelEventScope): string | null {
    if (full.length !== 2 || newBooksIn !== null || !full.includes('bookRequests') || !full.includes('newBooks')) return null
    const requests = someRequests ? 'someRequests' : everyRequest ? 'requests' : 'myRequests'
    return t(`notificationChannels.sends.${requests}AndNewBooks`)
  }

  /** Two names, or the first one and how many more there are. */
  function inFull(names: string[]): string {
    const all = formatList(names)
    const [name = ''] = names
    return names.length === 1 || (names.length === 2 && lengthOnScreen(all) <= TWO_NAMES_LENGTH)
      ? all
      : t('notificationChannels.sends.andMore', { name, count: names.length - 1 })
  }

  /** The line under the pill: how long ago, since when, or how many wait. */
  function when(channel: AnyChannel): string {
    const { lastDelivery } = channel
    const state = channelState(channel)
    if (channel.status === 'paused' && channel.pausedAt) {
      const since = new Date(channel.pausedAt)
      const time =
        daysSince(since, now.value) === 0
          ? formatDate(since, { hour: 'numeric', minute: '2-digit' })
          : formatDate(since, { month: 'short', day: 'numeric' })
      return t('notificationChannels.list.since', { time })
    }
    if ((state === 'retrying' || state === 'waiting' || state === 'held') && channel.waitingCount > 0) {
      return t('notificationChannels.list.waiting', { count: channel.waitingCount })
    }
    if (lastDelivery) return ago(lastDelivery.finishedAt ?? lastDelivery.createdAt)
    const days = daysSince(new Date(channel.createdAt), now.value)
    return t('notificationChannels.list.added', { time: days < 30 ? formatRelativeTime(-days, 'day') : ago(channel.createdAt) })
  }

  function serviceName(service: ChannelService): string {
    const key = `notificationChannels.services.${service}.name`
    return te(key, DEFAULT_LOCALE) ? t(key) : service
  }

  /** What a service is for. A reader's own cannot reach into the home network, so theirs may say something else. */
  function serviceAbout(service: ChannelService, kind: ChannelKind): string {
    const personal = `notificationChannels.services.${service}.aboutPersonal`
    return t(kind === 'personal' && te(personal, DEFAULT_LOCALE) ? personal : `notificationChannels.services.${service}.about`)
  }

  /** The line on a card to pick. */
  function choiceAbout({ service, shared }: ChannelChoice, kind: ChannelKind): string {
    return shared ? t(`notificationChannels.services.${service}.offered`, { name: shared.name }) : serviceAbout(service, kind)
  }

  /** Where it goes, most important part last. */
  function place(channel: AnyChannel): string[] {
    const definition = serviceDefinition(channel.service)
    if (!('usesShared' in channel && channel.usesShared)) return definition?.place(channel) ?? []
    const part = channel.readerPart ? (definition?.sharing?.readerPlace(channel.readerPart) ?? []) : []
    return channel.sharedChannel ? [channel.sharedChannel.name, ...part] : part
  }

  /** The service and where it goes, for the line under the name of a channel. */
  function whereabouts(channel: AnyChannel): string[] {
    const words = serviceDefinition(channel.service)?.placeWords?.(channel)
    return words ? [t(words)] : [serviceName(channel.service), ...place(channel)]
  }

  return {
    message,
    summary,
    ago,
    problem,
    answer,
    answerWords,
    pauseAnswer,
    sendsLines,
    when,
    serviceName,
    serviceAbout,
    choiceAbout,
    place,
    whereabouts,
  }
}
