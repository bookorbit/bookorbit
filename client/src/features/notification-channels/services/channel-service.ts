import { nextTick, type Component } from 'vue'
import type {
  ChannelDestinationInput,
  ChannelDestinationView,
  ChannelErrorCode,
  ChannelKind,
  ChannelOfferedToReaders,
  ChannelReaderConfig,
  ChannelReaderPart,
  ChannelRequestError,
  Locale,
  NotificationChannel,
  PersonalChannel,
} from '@bookorbit/types'

import { ApiError } from '@/lib/api-json'

/** A secret in the form. The server never sends one back, so a saved one is either kept as it is or replaced. */
export interface SecretDraft {
  keep: boolean
  value: string
  /** Left out on purpose although one is saved, where the service works without it. */
  none?: boolean
}

/** How a field for a secret starts. */
export const secretDraft = (saved: boolean | undefined): SecretDraft => ({ keep: saved === true, value: '' })

/** Whether the saved one is what goes on being used. `usable` is false where it was saved for another address. */
export const isKept = (secret: SecretDraft, usable: boolean | undefined): boolean => usable === true && secret.keep

/**
 * A secret the service also works without, where nothing says yet what becomes of the saved one. It
 * goes only when that was said: by another one, or by choosing to go on without.
 */
export const isSecretOpen = (secret: SecretDraft, saved: boolean, usable: boolean): boolean =>
  saved && !secret.none && !secret.value.trim() && !isKept(secret, usable)

/** What is wrong with a field, as a catalog key. The names are the ones the server uses in `errorMeta.field`. */
export type FieldProblems = Record<string, string>

/** Where a saved channel goes. One that uses a shared channel has only the reader's part. */
export type SavedDestination = (ChannelDestinationView & { readerPart?: ChannelReaderPart; confirmed?: boolean }) | null

/** Whose form it is. */
export interface ChannelFormContext {
  kind: ChannelKind
  /** Null until the channel is saved. */
  channelId: number | null
  /** The shared channel a reader's one uses. Null for a destination of its own, and when that one was closed or deleted. */
  shared: ChannelOfferedToReaders | null
  /** Who is filling it in, for suggestions that carry their name. */
  username: string
}

/** What every form of a service is given. */
export interface ChannelServiceFormProps<D> {
  draft: D
  saved: SavedDestination
  problems: FieldProblems
  context: ChannelFormContext
}

/** What the form of every service can say. */
export interface ChannelServiceFormEvents<D> {
  'update:draft': [draft: D]
  /** What the draft starts with, for a form that has to ask the server first. Nobody typed it, so there is nothing to lose. */
  settle: [draft: D]
  /** The reader wants to go through the confirming step again. */
  confirm: []
}

/** What the part under "What it receives" is given. It edits the same draft as the form. */
export interface ChannelServiceBodyProps<D> {
  draft: D
  problems: FieldProblems
  kind: ChannelKind
  locale: Locale
  hideDetails: boolean
  /** Null when messages go out without a link. */
  linkBase: string | null
}

/** What a step is given in which a reader shows that a place is theirs. */
export interface ChannelConfirmProps {
  channel: PersonalChannel
  /** Just saved. Otherwise the step was opened again, and may have been begun before. */
  fresh: boolean
}
export interface ChannelConfirmEvents {
  confirmed: [channel: PersonalChannel]
  /** The server said no to something that is not of this step, such as a shared channel that was closed. */
  refused: [reason: unknown]
}

/** What a confirming step can say itself, because it may go right the next time. The rest is about the channel, and for the sheet to say. */
const PASSING: readonly string[] = ['CODE_LIMIT_REACHED', 'BOT_IN_USE', 'SERVICE_UNREACHABLE', 'TEST_LIMIT_REACHED'] satisfies ChannelRequestError[]

export const isPassing = (reason: unknown): boolean =>
  !(reason instanceof ApiError) || (reason.status !== 404 && (reason.errorCode === null || PASSING.includes(reason.errorCode)))

/** What a form asks for, and how that travels. */
export interface ChannelFormRules<D extends object = object> {
  draft(saved: SavedDestination, context: ChannelFormContext): D
  /** Only what the draft has to say: a secret that stays is left out. */
  input(draft: D, saved: SavedDestination): ChannelDestinationInput
  check(draft: D, saved: SavedDestination): FieldProblems
  /** What to say at a field the server did not take. The names are those of `errorMeta.field`. */
  refused: FieldProblems
  /** What to say at a field when the shared channel sends to the same place. */
  taken?: FieldProblems
  /** The field that most likely explains a test that did not arrive. */
  testProblem?(code: ChannelErrorCode): FieldProblems
  /** Where to look for a test that arrived, as a catalog key. */
  arrivedHint?: string
}

/** How readers use a shared channel of a service. A service without it cannot be opened to them. */
export interface ChannelSharingRules<D extends object = object> {
  /** The smaller form of a reader: their own part, and nothing of the address or its secrets. */
  reader: ChannelFormRules<D>
  /** Where a reader's channel goes, after the name of the shared one. */
  readerPlace(part: ChannelReaderPart): string[]
  /** What an admin has to say before it can be opened. The names start with `readerConfig.`, as those of the server do. */
  checkConfig(config: ChannelReaderConfig): FieldProblems
  /** As in `ChannelFormRules`, for `readerConfig`. */
  refusedConfig: FieldProblems
}

/** Everything the page knows about one service beside its forms: its look, and how its settings travel. */
export interface ChannelServiceRules<D extends object = object> extends ChannelFormRules<D> {
  icon: Component
  /** Another picture for some of its channels. */
  iconOf?(view: ChannelDestinationView): Component
  /** From the source palette, which both themes tune. */
  color: string
  group: 'phoneAndChat' | 'everythingElse'
  /** It gets no cover of a book. */
  withoutCover?: true
  /** A click on the message itself opens the page, so it says nothing about a link. */
  withoutLink?: true
  /** Turned on in the browser it goes to, and never picked from a list. */
  setUpInBrowser?: true
  /** The receiver is a program: the form shows what it gets instead of a preview in words. */
  machine?: boolean
  /** Whether such a program gets words after all, which are then in a language. */
  hasWords?(draft: D): boolean
  /** Where it goes, for the list. The phone only has room for the last part. */
  place(view: ChannelDestinationView): string[]
  /** In words instead, as a catalog key, for one whose place has no name. */
  placeWords?(channel: NotificationChannel): string
  /** Whether only the browser it goes to can start a paused channel again. A test from here cannot. */
  resumesThere?(reason: ChannelErrorCode | null): boolean
  /** What starts a paused channel again, as a catalog key, where the form has nothing to correct. */
  pausedHint?(reason: ChannelErrorCode | null): string
  /** How the number it answers with reads, for one that does not speak HTTP. */
  answer?(status: number): string
}

export interface ChannelFormDefinition extends ChannelFormRules {
  /** Edits `draft` through `update:draft`, and puts `problems` at its fields. */
  form: Component
}

export interface ChannelServiceDefinition extends ChannelServiceRules, ChannelFormDefinition {
  /** What a program receives, for a `machine`: `ChannelServiceBodyProps` in, `update:draft` out. */
  body?: Component
  sharing?: Omit<ChannelSharingRules, 'reader'> & {
    reader: ChannelFormDefinition
    /** What an admin fills in about it for readers: edits `config` through `update:config`. Left out when there is nothing to say. */
    configForm?: Component
    /** Nothing is sent before a reader went through this: `ChannelConfirmProps` in, `ChannelConfirmEvents` out. */
    confirm?: Component
  }
}

export const PROBLEM = 'notificationChannels.form.problems'
/** The server cannot use a saved secret, for a reason of its own. */
export const SECRET_AGAIN = `${PROBLEM}.secretAgain`

export function httpAddress(value: string): URL | null {
  try {
    const url = new URL(value.trim())
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname ? url : null
  } catch {
    return null
  }
}

/** The same address, however it is written. */
export const plainAddress = (value: string): string | null => httpAddress(value)?.href.replace(/\/+$/, '') ?? null

/** Nothing for an admin to say to readers. */
export const NO_READER_CONFIG = { checkConfig: (): FieldProblems => ({}), refusedConfig: {} }

/** After a button that went away with what it did, such as "Keep the saved one". */
export async function focusField(inputId: string): Promise<void> {
  await nextTick()
  document.getElementById(inputId)?.focus()
}
