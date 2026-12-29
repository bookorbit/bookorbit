import {
  CHANNEL_LIMITS,
  DEFAULT_LOCALE,
  type ChannelDestinationInput,
  type ChannelEvents,
  type ChannelReaderConfig,
  type ChannelRequestError,
  type ChannelService,
  type Locale,
} from '@bookorbit/types'

import type { AnyChannel, ChannelCreateRequest, ChannelUpdateRequest } from '../api/channel-calls'
import { PROBLEM, SECRET_AGAIN, type ChannelFormContext, type ChannelFormRules, type FieldProblems } from '../services/channel-service'
import { presetChoices, presetEvents, type ChannelEventScope } from './channel-events'

/** A channel as the form holds it. `destination` is the service's own part. */
export interface ChannelDraft {
  name: string
  destination: object
  events: ChannelEvents
  hideDetails: boolean
  /** Only of a shared channel: a personal one is in the language of its reader, and nobody else uses it. */
  shared?: SharedChannelDraft
}

export interface SharedChannelDraft {
  locale: Locale
  openToReaders: boolean
  readerConfig: ChannelReaderConfig
}

export function newChannelDraft(rules: ChannelFormRules, context: ChannelFormContext, scope: ChannelEventScope): ChannelDraft {
  const [preset = 'problems'] = presetChoices(scope)
  return {
    name: '',
    destination: rules.draft(null, context),
    events: presetEvents(preset, scope),
    hideDetails: false,
    ...(context.kind === 'shared' ? { shared: { locale: DEFAULT_LOCALE, openToReaders: false, readerConfig: {} } } : {}),
  }
}

export function savedChannelDraft(rules: ChannelFormRules, context: ChannelFormContext, channel: AnyChannel): ChannelDraft {
  return {
    name: channel.name,
    destination: rules.draft(channel, context),
    events: channel.events,
    hideDetails: channel.hideDetails,
    ...('locale' in channel
      ? { shared: { locale: channel.locale, openToReaders: channel.openToReaders, readerConfig: { ...channel.readerConfig } } }
      : {}),
  }
}

export const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** What readers are told is only on screen, and only checked, while the channel is open to them. */
const sharedPart = ({ shared }: ChannelDraft): Partial<SharedChannelDraft> =>
  shared
    ? { locale: shared.locale, openToReaders: shared.openToReaders, ...(shared.openToReaders ? { readerConfig: trimmed(shared.readerConfig) } : {}) }
    : {}

const trimmed = (config: ChannelReaderConfig): ChannelReaderConfig =>
  Object.fromEntries(Object.entries(config).map(([key, value]: [string, string]) => [key, value.trim()]))

export function createRequest(
  service: ChannelService,
  rules: ChannelFormRules,
  draft: ChannelDraft,
  sharedChannelId: number | null = null,
): ChannelCreateRequest {
  return {
    service,
    ...(sharedChannelId === null ? {} : { sharedChannelId }),
    name: draft.name.trim(),
    events: draft.events,
    hideDetails: draft.hideDetails,
    ...sharedPart(draft),
    ...rules.input(draft.destination, null),
  }
}

/** Nothing when it is as saved, so that a test of it is a test of the saved channel. */
export function destinationChange(
  rules: ChannelFormRules,
  draft: ChannelDraft,
  before: ChannelDraft,
  channel: AnyChannel | null,
): ChannelDestinationInput {
  return channel !== null && sameValue(draft.destination, before.destination) ? {} : rules.input(draft.destination, channel)
}

/** Only what was changed. */
export function updateRequest(rules: ChannelFormRules, draft: ChannelDraft, before: ChannelDraft, channel: AnyChannel): ChannelUpdateRequest {
  const request: ChannelUpdateRequest = destinationChange(rules, draft, before, channel)
  if (draft.name.trim() !== before.name) request.name = draft.name.trim()
  if (!sameValue(draft.events, before.events)) request.events = draft.events
  if (draft.hideDetails !== before.hideDetails) request.hideDetails = draft.hideDetails
  const { locale, openToReaders, readerConfig } = sharedPart(draft)
  if (locale !== before.shared?.locale) request.locale = locale
  if (openToReaders !== before.shared?.openToReaders) request.openToReaders = openToReaders
  if (readerConfig && !sameValue(readerConfig, before.shared?.readerConfig)) request.readerConfig = readerConfig
  return request
}

export function nameProblem(draft: ChannelDraft): FieldProblems {
  if (!draft.name.trim()) return { name: `${PROBLEM}.nameMissing` }
  return draft.name.trim().length > CHANNEL_LIMITS.nameLength ? { name: `${PROBLEM}.nameTooLong` } : {}
}

/** The server's refusal, put at the field it names. Null when it is about none of them. */
export function refusedField(rules: Pick<ChannelFormRules, 'refused' | 'taken'>, errorCode: string | null, field: unknown): FieldProblems | null {
  if (typeof field !== 'string') return null
  const invalid = field === 'name' ? `${PROBLEM}.nameMissing` : rules.refused[field]
  if (!invalid) return null
  switch (errorCode as ChannelRequestError) {
    case 'SECRET_REQUIRED':
      return { [field]: SECRET_AGAIN }
    case 'ADDRESS_NOT_ALLOWED':
      return { [field]: `${PROBLEM}.addressNotAllowed` }
    case 'ADDRESS_NOT_PUBLIC':
      return { [field]: `${PROBLEM}.addressNotPublic` }
    case 'CHANNEL_INVALID':
      return { [field]: invalid }
    case 'DESTINATION_LOCKED':
      return { [field]: `${PROBLEM}.destinationLocked` }
    case 'DESTINATION_TAKEN':
      return rules.taken?.[field] ? { [field]: rules.taken[field] } : null
    default:
      return null
  }
}
