import { BookPlus, LibraryBig, type LucideIcon } from '@lucide/vue'
import {
  CHANNEL_PROBLEM_REQUEST_EVENTS,
  CHANNEL_REQUEST_EVENTS,
  ChannelOnlyEvent,
  NotificationLevel,
  Permission,
  categorySupportsProblemsLevel,
  channelLevel,
  channelLevelCategories,
  channelOfferOf,
  channelPresetEvents,
  mayBeOffered,
  presetWithinLibraries,
  requestEventsForLevel,
  requestLevelOf,
  type ChannelEvent,
  type ChannelEvents,
  type ChannelKind,
  type ChannelLevelCategory,
  type ChannelOffer,
  type ChannelOfferReader,
  type ChannelPreset,
  type ChannelRequestEvent,
} from '@bookorbit/types'

import { NOTIFICATION_CATEGORY_ICONS } from '@/features/notifications/lib/notification-category-groups'

export interface ChannelEventGroup {
  id: 'books' | 'library' | 'files' | 'integrations' | 'started' | 'personal'
  offers: readonly ChannelOffer[]
}

/** What one channel can be set to send, and how its form asks. */
export interface ChannelEventScope {
  kind: ChannelKind
  /** In the order the form lists them. */
  groups: readonly ChannelEventGroup[]
  /** Hears of the requests of everybody, and picks the events about them one by one. A reader sets one level for their own. */
  everyRequest: boolean
  /** The only libraries a shared channel can be given, for somebody who does not see all of them. */
  libraryIds: readonly number[] | null
}

export const SHARED_EVENT_SCOPE: ChannelEventScope = {
  kind: 'shared',
  everyRequest: true,
  libraryIds: null,
  groups: [
    { id: 'books', offers: ['bookRequests', 'newBooks'] },
    { id: 'library', offers: ['scanning', 'metadata', 'authorEnrichment', 'bulkActions'] },
    { id: 'files', offers: ['fileWriteBack', 'fileRename', 'bulkRename', 'readAloud', 'storyGuides', 'migration'] },
    { id: 'integrations', offers: ['bookDock', 'email'] },
  ],
}

/** First what is a reader's own, then what only somebody who looks after the server hears of. */
const PERSONAL_EVENT_GROUPS: readonly ChannelEventGroup[] = [
  { id: 'books', offers: ['bookRequests', 'newBooks'] },
  { id: 'started', offers: ['bulkActions', 'readAloud', 'storyGuides', 'email'] },
  { id: 'personal', offers: ['achievements'] },
  { id: 'library', offers: ['scanning', 'metadata', 'authorEnrichment'] },
  { id: 'files', offers: ['fileWriteBack', 'fileRename', 'bulkRename', 'migration'] },
  { id: 'integrations', offers: ['bookDock'] },
]

export function personalEventScope(reader: ChannelOfferReader): ChannelEventScope {
  return {
    kind: 'personal',
    everyRequest: reader.isSuperuser || reader.permissions.includes(Permission.ManageBookRequests),
    libraryIds: null,
    groups: PERSONAL_EVENT_GROUPS.map(({ id, offers }) => ({ id, offers: offers.filter((offer) => mayBeOffered(offer, reader)) })).filter(
      ({ offers }) => offers.length > 0,
    ),
  }
}

/**
 * For one channel, as it was saved. A choice of all libraries goes further than the limit and can
 * stay or be narrowed; whoever sees no library has nothing to choose from.
 */
export function scopeOfChannel(scope: ChannelEventScope, saved: ChannelEvents | null): ChannelEventScope {
  const { libraryIds, groups } = scope
  if (libraryIds === null || saved?.newBooks === 'all') return { ...scope, libraryIds: null }
  if (libraryIds.length > 0 || Array.isArray(saved?.newBooks)) return scope
  return { ...scope, groups: groups.map(({ id, offers }) => ({ id, offers: offers.filter((offer) => offer !== 'newBooks') })) }
}

const offersOf = ({ groups }: ChannelEventScope) => groups.flatMap(({ offers }) => offers)
const hasOwnChoice = (offer: ChannelOffer): offer is 'bookRequests' | 'newBooks' => offer === 'bookRequests' || offer === 'newBooks'
const levelsOf = (scope: ChannelEventScope) => offersOf(scope).filter((offer): offer is ChannelLevelCategory => !hasOwnChoice(offer))

/** The ones this channel can send: all of them, or those a level of a reader stands for. None without a row for requests. */
function requestEventsOf(scope: ChannelEventScope): readonly ChannelRequestEvent[] {
  if (!offersOf(scope).includes('bookRequests')) return []
  return scope.everyRequest ? CHANNEL_REQUEST_EVENTS : requestEventsForLevel(NotificationLevel.All)
}

/** The presets to start from, without those that would send nothing of what this form lists. */
export function presetChoices(scope: ChannelEventScope): ChannelPreset[] {
  if (offersOf(scope).includes('bookRequests')) return ['requests_and_problems', 'problems', 'everything']
  return levelsOf(scope).some(categorySupportsProblemsLevel) ? ['problems', 'everything'] : ['everything']
}

export const presetEvents = (preset: ChannelPreset, { kind, libraryIds }: ChannelEventScope) =>
  libraryIds === null ? channelPresetEvents(preset, kind) : presetWithinLibraries(preset, libraryIds)

const sameItems = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((item) => b.includes(item))
const sameNewBooks = (a: ChannelEvents['newBooks'], b: ChannelEvents['newBooks']) =>
  a === b || (Array.isArray(a) && Array.isArray(b) && sameItems(a, b))

export function listedRequestEvents(events: ChannelEvents, scope: ChannelEventScope): ChannelRequestEvent[] {
  return requestEventsOf(scope).filter((event) => events.requestEvents.includes(event))
}

/** The level a reader's form shows for requests, or null when single events were picked that no level stands for. */
export function requestLevel(events: ChannelEvents, scope: ChannelEventScope): NotificationLevel | null {
  return requestLevelOf(listedRequestEvents(events, scope))
}

/** The preset the form would show the same for, so undoing a change also brings its choice back. */
function matchingPreset(events: ChannelEvents, scope: ChannelEventScope): ChannelPreset | undefined {
  return presetChoices(scope).find((preset) => {
    const candidate = presetEvents(preset, scope)
    return (
      sameItems(listedRequestEvents(candidate, scope), listedRequestEvents(events, scope)) &&
      sameNewBooks(candidate.newBooks, events.newBooks) &&
      levelsOf(scope).every((category) => channelLevel(candidate, category) === channelLevel(events, category))
    )
  })
}

/** The one to show as chosen. With only some libraries it is saved as a choice by hand. */
export function chosenPreset(events: ChannelEvents, scope: ChannelEventScope): ChannelPreset {
  return events.preset === 'custom' ? (matchingPreset(events, scope) ?? 'custom') : events.preset
}

/**
 * One change by hand ends the preset, so every level is written out. What a preset includes but
 * the form does not list is left behind: a channel sends nothing its form did not show.
 */
function changed(events: ChannelEvents, scope: ChannelEventScope, change: Partial<Omit<ChannelEvents, 'preset'>>): ChannelEvents {
  const custom = events.preset === 'custom'
  const levels = Object.fromEntries(
    channelLevelCategories(scope.kind).map((category) => [
      category,
      custom || levelsOf(scope).includes(category) ? channelLevel(events, category) : NotificationLevel.Off,
    ]),
  )
  const next: ChannelEvents = {
    preset: 'custom',
    requestEvents: change.requestEvents ?? (custom ? events.requestEvents : listedRequestEvents(events, scope)),
    levels: { ...levels, ...change.levels },
    newBooks: change.newBooks ?? events.newBooks,
  }
  const preset = matchingPreset(next, scope)
  return preset ? presetEvents(preset, scope) : next
}

export function withLevel(events: ChannelEvents, scope: ChannelEventScope, category: ChannelLevelCategory, level: NotificationLevel): ChannelEvents {
  return changed(events, scope, { levels: { [category]: level } })
}

/** `all` also stands for some libraries only: which ones is a choice of its own. */
export const newBooksLevel = ({ newBooks }: ChannelEvents): NotificationLevel => (newBooks === 'off' ? NotificationLevel.Off : NotificationLevel.All)

export function withNewBooks(events: ChannelEvents, scope: ChannelEventScope, newBooks: ChannelEvents['newBooks']): ChannelEvents {
  return changed(events, scope, { newBooks })
}

/** All requests of a reader at once. */
export function withRequestLevel(events: ChannelEvents, scope: ChannelEventScope, level: NotificationLevel): ChannelEvents {
  return changed(events, scope, { requestEvents: requestEventsForLevel(level) })
}

export function withRequestEvent(events: ChannelEvents, scope: ChannelEventScope, event: ChannelRequestEvent, on: boolean): ChannelEvents {
  const chosen = new Set(listedRequestEvents(events, scope))
  if (on) chosen.add(event)
  else chosen.delete(event)
  return changed(events, scope, { requestEvents: requestEventsOf(scope).filter((candidate) => chosen.has(candidate)) })
}

/** What the "Sends" column says, before it is put into words. */
export interface ChannelSends {
  /** `problems` when nothing is sent in full. */
  extent: 'everything' | 'problems' | 'some' | 'nothing'
  /** Sent in full. */
  full: ChannelOffer[]
  /** Requests are among them, but not each kind of news about one that a new channel sends. */
  someRequests: boolean
  /** New books are among them, but only of this many libraries. */
  newBooksIn: number | null
  /** Only when something goes wrong. */
  problems: ChannelOffer[]
  /** Not even then. What cannot go wrong is not among them. */
  silent: ChannelOffer[]
}

export function channelSends(events: ChannelEvents, scope: ChannelEventScope): ChannelSends {
  const requests = listedRequestEvents(events, scope)
  const full: ChannelOffer[] = []
  const problems: ChannelOffer[] = []
  const silent: ChannelOffer[] = []
  let off = 0

  for (const offer of offersOf(scope)) {
    let level: NotificationLevel
    let hasProblems = true
    if (offer === 'bookRequests') {
      level = requests.length === 0 ? 'off' : requests.every((event) => CHANNEL_PROBLEM_REQUEST_EVENTS.includes(event)) ? 'problems' : 'all'
    } else if (offer === 'newBooks') {
      level = newBooksLevel(events)
      hasProblems = false
    } else {
      level = channelLevel(events, offer)
      hasProblems = categorySupportsProblemsLevel(offer)
    }
    if (level === 'all') full.push(offer)
    else if (level === 'problems') problems.push(offer)
    else {
      off += 1
      if (hasProblems) silent.push(offer)
    }
  }

  const missing = full.includes('bookRequests') ? requestEventsOf(scope).filter((event) => !requests.includes(event)) : []
  // A new channel leaves out what needed no approval, and still sends "requests".
  const someRequests = missing.some((event) => event !== ChannelOnlyEvent.BookRequestAutoApproved)
  const newBooksIn = Array.isArray(events.newBooks) ? events.newBooks.length : null
  const extent =
    full.length + problems.length === 0
      ? 'nothing'
      : problems.length + off + missing.length === 0 && newBooksIn === null
        ? 'everything'
        : full.length === 0
          ? 'problems'
          : 'some'
  return { extent, full, someRequests, newBooksIn, problems, silent }
}

export function offerIcon(offer: ChannelOffer): LucideIcon {
  if (offer === 'newBooks') return LibraryBig
  return offer === 'bookRequests' ? BookPlus : NOTIFICATION_CATEGORY_ICONS[offer]
}

export function eventIcon(event: ChannelEvent): LucideIcon {
  const offer = channelOfferOf(event)
  return offer ? offerIcon(offer) : NOTIFICATION_CATEGORY_ICONS.channels
}
