import { PassThrough, pipeline } from 'stream';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { isEmail } from 'class-validator';
import type { SendMailOptions } from 'nodemailer';
import { CHANNEL_LIMITS, type ChannelDestinationInput, type ChannelDestinationView, type ChannelMailServers, type Locale } from '@bookorbit/types';

import { mapWithConcurrency } from '../../common/utils/batch.utils';
import {
  invalid,
  type ChannelAdapter,
  type ChannelSharing,
  type ConfiguredDestination,
  type OutgoingMessage,
  type SavedDestination,
  type SendResult,
  type SendTarget,
} from '../notification/channels/channel-adapter';
import { ChannelAdapterRegistry } from '../notification/channels/channel-adapter.registry';
import { codeMail, notificationMail, type ChannelMail } from './email-channel-mail';
import { emailSendResult } from './email-channel-result';
import { EmailEncryptionService } from './email-encryption.service';
import { EmailProviderRepository } from './email-provider.repository';
import { EmailTransportService, type SmtpConfig } from './email-transport.service';

const TIMEOUTS = { connectMs: 10_000, greetingMs: 10_000, idleMs: 20_000 };
/** A mail server that keeps answering, and slowly, is given up as well. */
const TOTAL_MS = 30_000;
/** For a test only, which goes to all addresses at once. */
const MAILS_AT_ONCE = 5;
const DELIVERED: SendResult = { kind: 'delivered', status: 250 };

export interface EmailChannelConfig {
  mailServerId: number;
  addresses: string[];
}

type NoSecrets = Record<string, never>;
export type EmailChannelPart = { address: string };
type Target = SendTarget<EmailChannelConfig, NoSecrets>;

/**
 * Mail through a server that is set up under Email: the one BookOrbit itself uses, or one that is
 * shared with everybody. Each address gets a mail of its own, so nobody sees the others, and one that
 * is refused holds up none of them.
 */
@Injectable()
export class EmailChannelAdapter implements ChannelAdapter<EmailChannelConfig, NoSecrets>, OnModuleInit {
  readonly service = 'email';
  readonly groups = true;
  /** Many mail servers take only a few connections at once from one sender. */
  readonly places = 2;
  readonly sharedOnly = true;
  readonly sharing: ChannelSharing<EmailChannelConfig, NoSecrets, EmailChannelPart, NoSecrets> = {
    readerConfig: () => ({}),

    configure({ email: input }, saved) {
      for (const field of ['mailServerId', 'addresses'] as const) {
        if (input?.[field] !== undefined) throw invalid(field, 'This is set in the shared channel');
      }
      const address = emailAddress(input?.address ?? saved?.config.address, 'address');
      return { config: { address }, secrets: {}, changed: address.toLowerCase() !== saved?.config.address.toLowerCase(), unproven: true };
    },

    view: ({ config: { address } }) => ({ email: { address } }),

    join: ({ config: { mailServerId } }, { config: { address } }) => ({ config: { mailServerId, addresses: [address] }, secrets: {} }),

    codeProof: {
      place: ({ address }) => address.toLowerCase(),
      send: ({ config }, code, locale, signal) => this.sendCode(config, code, locale, signal),
    },
  };

  constructor(
    private readonly registry: ChannelAdapterRegistry,
    private readonly mailServers: EmailProviderRepository,
    private readonly encryption: EmailEncryptionService,
    private readonly transport: EmailTransportService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async listMailServers(): Promise<ChannelMailServers> {
    return { servers: await this.mailServers.findForServer() };
  }

  async configure(
    { email: input }: ChannelDestinationInput,
    saved: SavedDestination<EmailChannelConfig, NoSecrets> | null,
  ): Promise<ConfiguredDestination<EmailChannelConfig, NoSecrets>> {
    if (!input && !saved) throw invalid('email', 'The settings for email are missing');
    if (input?.address !== undefined) throw invalid('address', 'This is for a channel that uses a shared one');
    const mailServerId = input?.mailServerId ?? saved?.config.mailServerId;
    if (mailServerId === undefined) throw invalid('mailServerId', 'A mail server is needed');
    if (mailServerId !== saved?.config.mailServerId) {
      const [found] = await this.mailServers.findOneForServer(mailServerId);
      if (!found) throw invalid('mailServerId', 'This mail server is not there, or not shared');
    }
    const addresses = input?.addresses === undefined && saved ? saved.config.addresses : distinctAddresses(input?.addresses ?? []);
    const before = saved?.config;
    const changed = mailServerId !== before?.mailServerId || addresses.join() !== before.addresses.join();
    return { config: { mailServerId, addresses }, secrets: {}, changed };
  }

  view({ config: { mailServerId, addresses } }: SavedDestination<EmailChannelConfig, NoSecrets>): ChannelDestinationView {
    return { email: { mailServerId, addresses } };
  }

  /** Which mail server it is shows by its name. */
  host(): null {
    return null;
  }

  recipients({ addresses }: EmailChannelConfig): readonly string[] {
    return addresses;
  }

  wantsPicture(): boolean {
    return true;
  }

  async send({ config }: Target, message: OutgoingMessage, signal: AbortSignal): Promise<SendResult> {
    const mail = notificationMail(message);
    const addresses = message.recipient === null ? config.addresses : [message.recipient];
    return this.sendAll(config.mailServerId, addresses, mail, signal, message.id);
  }

  private sendCode({ mailServerId, addresses }: EmailChannelConfig, code: string, locale: Locale, signal: AbortSignal): Promise<SendResult> {
    return this.sendAll(mailServerId, addresses, codeMail(code, locale), signal);
  }

  /** What went wrong for one of them counts for all. */
  private async sendAll(
    mailServerId: number,
    addresses: readonly string[],
    mail: ChannelMail,
    signal: AbortSignal,
    id?: string,
  ): Promise<SendResult> {
    const [server] = await this.mailServers.findOneForServer(mailServerId);
    if (!server) return { kind: 'pause', code: 'gone' };
    let password: string | null;
    try {
      password = server.passwordEnc ? this.encryption.decrypt(server.passwordEnc) : null;
    } catch {
      return { kind: 'retry', code: 'secret_unreadable' };
    }
    const sender = server.fromAddress ?? server.username ?? '';
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(TOTAL_MS)]);
    const results = await mapWithConcurrency(addresses, MAILS_AT_ONCE, (address, index) =>
      this.sendOne(
        { ...server, password, timeouts: TIMEOUTS },
        {
          ...(sender.includes('@') ? { from: { name: server.fromName ?? 'BookOrbit', address: sender } } : {}),
          to: { name: '', address },
          ...mail,
          // The same on every try, so whoever has it already can tell.
          ...(id ? { messageId: `<${id}.${index}@${sender.split('@')[1] || 'bookorbit'}>` } : {}),
          headers: { 'Auto-Submitted': 'auto-generated' },
          signal: deadline,
        },
      ),
    );
    return results.find((result) => result.kind !== 'delivered') ?? DELIVERED;
  }

  private async sendOne(server: SmtpConfig, mail: SendMailOptions & { signal: AbortSignal }): Promise<SendResult> {
    const transporter = this.transport.buildTransporter(server);
    let handedOver = false;
    // The mail is only read once the mail server has asked for it, and the end of it is what makes it theirs.
    transporter.use('stream', ({ message }, done) => {
      message.processFunc((source) => pipeline(source, new PassThrough(), () => undefined).once('end', () => (handedOver = true)));
      done();
    });
    try {
      await transporter.sendMail(mail);
      return DELIVERED;
    } catch (error) {
      return emailSendResult(error, handedOver);
    }
  }
}

function distinctAddresses(values: readonly string[]): string[] {
  const addresses = new Map<string, string>();
  for (const value of values) {
    const address = emailAddress(value, 'addresses');
    if (!addresses.has(address.toLowerCase())) addresses.set(address.toLowerCase(), address);
  }
  if (addresses.size === 0) throw invalid('addresses', 'An address is needed');
  if (addresses.size > CHANNEL_LIMITS.emailAddresses) throw invalid('addresses', `At most ${CHANNEL_LIMITS.emailAddresses} addresses`);
  return [...addresses.values()];
}

function emailAddress(value: string | undefined, field: string): string {
  const address = (value ?? '').trim();
  if (address.length > CHANNEL_LIMITS.emailAddressLength || !isEmail(address)) throw invalid(field, 'This is not an email address');
  return address;
}
