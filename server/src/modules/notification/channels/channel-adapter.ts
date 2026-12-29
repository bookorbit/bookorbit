import type {
  ChannelDestinationInput,
  ChannelDestinationView,
  ChannelErrorCode,
  ChannelFacts,
  ChannelMessage,
  ChannelMessageEvent,
  ChannelReaderConfig,
  ChannelReaderPart,
  ChannelRequestError,
  ChannelService,
  Locale,
} from '@bookorbit/types';

import type { ChannelPicture } from './channel-covers.service';

/** What an answer means for the message and for its channel. The worker does the rest. */
export type SendResult =
  /** `config` is saved with the channel: something the adapter learned about its service. */
  | { kind: 'delivered'; status: number | null; config?: ChannelSettings }
  /** Asked to come back later. */
  | { kind: 'wait'; code: ChannelErrorCode; status?: number; afterMs: number }
  /** The channel backs off. `mayHaveArrived`: the message itself is given up, since a second try could deliver it twice. */
  | { kind: 'retry'; code: ChannelErrorCode; status?: number; mayHaveArrived?: true }
  /** Only this message is tried again later. The service works, so the others go on. */
  | { kind: 'later'; code: ChannelErrorCode; status?: number }
  /** This message will never work. `uncounted`: that says nothing about the next ones, however often it happens. */
  | { kind: 'rejected'; code: ChannelErrorCode; status?: number; uncounted?: true }
  /** The channel will never work as it is. */
  | { kind: 'pause'; code: ChannelErrorCode; status?: number }
  /** Web Push only: the browser cannot be reached at this address any more, and may come back with another one. */
  | { kind: 'gone' };

export type ChannelSettings = Record<string, unknown>;

/** The two halves of what a channel knows about its service: what may be shown again, and what may not. */
export interface ChannelDestination<Config = ChannelSettings, Secrets = ChannelSettings> {
  config: Config;
  secrets: Secrets;
}

/** `secrets` is null when they cannot be read any more: then every one of them has to come along again. */
export interface SavedDestination<Config = ChannelSettings, Secrets = ChannelSettings> {
  config: Config;
  secrets: Secrets | null;
}

export interface SendTarget<Config = ChannelSettings, Secrets = ChannelSettings> extends ChannelDestination<Config, Secrets> {
  /** Whether home-network addresses may be called. Link-local ones never are. */
  allowPrivate: boolean;
}

export interface OutgoingMessage {
  /** The same on every try. */
  id: string;
  event: ChannelMessageEvent;
  /** What happened, with the details left out when the channel hides them. */
  facts: ChannelFacts[];
  message: ChannelMessage;
  /** The language `message` is in. */
  locale: Locale;
  /** Null when the server does not know its own address. */
  link: string | null;
  createdAt: Date;
  picture: ChannelPicture | null;
  /** The one of `ChannelAdapter.recipients` this message is for. Null for all there are. */
  recipient: string | null;
}

export class InvalidDestinationError extends Error {
  constructor(
    readonly errorCode: Extract<ChannelRequestError, 'CHANNEL_INVALID' | 'SECRET_REQUIRED' | 'ADDRESS_NOT_ALLOWED' | 'SERVICE_UNREACHABLE'>,
    /** The setting it is about, as the request names it. */
    readonly field: string,
    message: string,
    /** Where in the setting, for one that is long. */
    readonly place?: Record<string, string | number>,
  ) {
    super(message);
    this.name = 'InvalidDestinationError';
  }
}

export const invalid = (field: string, message: string, place?: Record<string, string | number>): InvalidDestinationError =>
  new InvalidDestinationError('CHANNEL_INVALID', field, message, place);

export const secretRequired = (field: string): InvalidDestinationError =>
  new InvalidDestinationError('SECRET_REQUIRED', field, 'Enter this again: it was saved for another address, or cannot be read any more');

/** Most services know from the settings alone whether they can work. */
export type Awaitable<T> = T | Promise<T>;

export interface ConfiguredDestination<Config = ChannelSettings, Secrets = ChannelSettings> extends ChannelDestination<Config, Secrets> {
  /** Whether it goes somewhere else, or with other secrets, than what was saved. */
  changed: boolean;
}

export interface ConfiguredPart<Part = ChannelSettings, PartSecrets = ChannelSettings> extends ConfiguredDestination<Part, PartSecrets> {
  /** Nobody has shown yet that this place is the reader's, so nothing may be sent there. */
  unproven?: true;
}

/**
 * For a place that could be somebody else's: a code sent there comes back only from a person who can
 * read it. Making codes, counting them and checking them is not the adapter's.
 */
export interface CodeProof<Config = ChannelSettings, Secrets = ChannelSettings, Part = ChannelSettings> {
  /** What the code proves. It counts for this place only. */
  place(part: Part): string;
  send(target: SendTarget<Config, Secrets>, code: string, locale: Locale, signal: AbortSignal): Promise<SendResult>;
}

/** `field` is what the form calls it. */
export interface TypedAddress {
  field: string;
  url: string;
}

/**
 * What an admin can open to readers. A personal channel that uses a shared one stores only its
 * reader's part, made and shown here. The address and the secrets of the shared one join it at the
 * moment of sending, and nothing of them is ever stored with the reader's channel or shown.
 */
export interface ChannelSharing<Config = ChannelSettings, Secrets = ChannelSettings, Part = ChannelSettings, PartSecrets = ChannelSettings> {
  /** Checks what readers are shown of the shared channel. Once it is `open` to them, nothing they need may be missing. */
  readerConfig(input: ChannelReaderConfig, open: boolean): ChannelReaderConfig;
  /** Puts what a reader's form sent together with what is saved. Refuses anything that is the admin's to set. */
  configure(input: ChannelDestinationInput, saved: SavedDestination<Part, PartSecrets> | null): Awaitable<ConfiguredPart<Part, PartSecrets>>;
  view(part: SavedDestination<Part, PartSecrets>): ChannelReaderPart;
  /** The whole, to send to. */
  join(shared: ChannelDestination<Config, Secrets>, own: ChannelDestination<Part, PartSecrets>): ChannelDestination<Config, Secrets>;
  /** The setting to pick another one of, when a channel an admin shares already sends to the same place. Left out where that is fine. */
  takenField?(joined: ChannelDestination<Config, Secrets>, others: readonly ChannelDestination<Config, Secrets>[]): string | null;
  /** The reader's half of what was learned about the service while sending. The rest is the admin's, and is not kept here. */
  learned?(config: Config): Part;
  readonly codeProof?: CodeProof<Config, Secrets, Part>;
}

/**
 * One service. An adapter reads its own settings, turns a message into a request and says what the
 * answer means. Retries, limits, the log and pausing are the worker's.
 */
export interface ChannelAdapter<Config = ChannelSettings, Secrets = ChannelSettings> {
  readonly service: ChannelService;
  /** The settings without what sending taught about the service. Left out by one that learns nothing. */
  withoutLearned?(config: Config): Config;
  /** False for a service that is read by programs, which want every event by itself. */
  readonly groups: boolean;
  /** How many of its channels are sent for at once, on all servers together. Left out, only the worker's own limits hold. */
  readonly places?: number;

  /**
   * Puts what a form sent together with what is saved. Throws `InvalidDestinationError` for
   * settings that cannot work, and when a saved secret would be used with an address it was not
   * saved for. May ask the service about new settings, and not about those that stay.
   */
  configure(input: ChannelDestinationInput, saved: SavedDestination<Config, Secrets> | null): Awaitable<ConfiguredDestination<Config, Secrets>>;
  /** What may be shown of a saved channel. */
  view(saved: SavedDestination<Config, Secrets>): ChannelDestinationView;
  /** The host that is called, for the result of a test. Null when the settings do not say it. */
  host(config: Config): string | null;
  /** Everybody a message goes to, when each gets one of their own: what fails for one is then not sent to the others again. */
  recipients?(config: Config): readonly string[];
  /** Only for a service where somebody types the address that is called, since only then it can lead into the home network. */
  address?(destination: ChannelDestination<Config, Secrets>): TypedAddress;

  /** Set when `configure` asks the service about new settings, so a reader's are counted like a test. */
  readonly asksService?: true;
  /** Set for alerts in a browser, which are turned on there: no list of services offers them. */
  readonly setUpInBrowser?: true;
  /** Set for a service readers can only use through a channel an admin shares. */
  readonly sharedOnly?: true;
  /** Only for a service an admin can open to readers. */
  readonly sharing?: ChannelSharing<Config, Secrets>;

  /** Whether a picture is worth loading for this channel. */
  wantsPicture(config: Config): boolean;
  send(target: SendTarget<Config, Secrets>, message: OutgoingMessage, signal: AbortSignal): Promise<SendResult>;
}
