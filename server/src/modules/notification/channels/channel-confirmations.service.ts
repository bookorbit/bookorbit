import { randomInt } from 'crypto';
import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import { CHANNEL_LIMITS, DEFAULT_LOCALE, type ChannelCodeSent, type PersonalChannel } from '@bookorbit/types';

import type { RequestUser } from '../../../common/types/request-user';
import { withDeadline } from '../../../common/utils/with-deadline.utils';
import type { NotificationChannelRow } from '../../../db/schema';
import type { CodeProof, SendResult } from './channel-adapter';
import { CHANNEL_CLOCK, type ChannelClock } from './channel-clock';
import { ChannelCodeRepository, type CodeRefusal } from './channel-code.repository';
import { ChannelDestinations } from './channel-destinations.service';
import { ChannelReaders } from './channel-readers.service';
import { channelNotFound, refused, serviceUnreachable, sharedChannelUnavailable, tooMany } from './channel-request-errors';
import { ChannelSecretsService } from './channel-secrets.service';
import { ChannelSetup } from './channel-setup.service';
import { ChannelSignals } from './channel-signals.service';
import { MyChannelsService } from './my-channels.service';
import { NotificationChannelRepository } from './notification-channel.repository';

const SEND_DEADLINE_MS = 40_000;

/**
 * A place that could be somebody else's gets nothing but a code, until its reader has typed that
 * code here. Whether the place exists is never told: the answer is the same, and it counts the same.
 */
@Injectable()
export class ChannelConfirmations {
  private readonly logger = new Logger(ChannelConfirmations.name);

  constructor(
    private readonly channels: NotificationChannelRepository,
    private readonly codes: ChannelCodeRepository,
    private readonly secrets: ChannelSecretsService,
    private readonly destinations: ChannelDestinations,
    private readonly readers: ChannelReaders,
    private readonly setup: ChannelSetup,
    private readonly mine: MyChannelsService,
    private readonly signals: ChannelSignals,
    @Inject(CHANNEL_CLOCK) private readonly now: ChannelClock,
  ) {}

  async sendCode(id: number, user: RequestUser): Promise<ChannelCodeSent> {
    const row = await this.findOwn(id, user);
    const adapter = this.setup.adapterFor(row.service);
    const proof = this.proofFor(row);
    if (row.confirmed) throw refused(BadRequestException, 'CHANNEL_INVALID', 'There is nothing to confirm');
    const shared = await this.destinations.findShared(row.baseChannelId, adapter);
    if (!shared) throw sharedChannelUnavailable();

    const now = this.now();
    const code = String(randomInt(10 ** 6)).padStart(6, '0');
    const expiresAt = new Date(now.getTime() + CHANNEL_LIMITS.codeMinutes * 60_000);
    // Counted before it is sent, or a slow mail server would let any number through.
    const made = await this.codes.create(
      { userId: user.id, channelId: id, kind: 'email', codeHash: await this.fingerprint(row, proof, code), expiresAt },
      { perDay: CHANNEL_LIMITS.codesPerDay, askedPerDay: CHANNEL_LIMITS.codesAskedPerDay },
      now,
    );
    if ('nextAt' in made) {
      throw tooMany('CODE_LIMIT_REACHED', made.limit, `At most ${made.limit} codes a day`, made.nextAt.getTime() - now.getTime());
    }

    const startedAt = performance.now();
    const locale = (await this.readers.find(user.id))?.locale ?? DEFAULT_LOCALE;
    const resolved = await this.destinations.join(shared, { config: row.config, secrets: {} }, adapter);
    const deadline = AbortSignal.timeout(SEND_DEADLINE_MS);
    const result =
      'unusable' in resolved
        ? resolved.unusable
        : await withDeadline(proof.send(resolved.target, code, locale, deadline), deadline).catch((): SendResult => ({
            kind: 'retry',
            code: 'timed_out',
            mayHaveArrived: true,
          }));
    const reason = 'code' in result ? result.code : 'none';
    this.logger.log(
      `[notification_channels.code] [end] userId=${user.id} channelId=${id} service=${row.service} result=${result.kind} code=${reason} durationMs=${Math.round(performance.now() - startedAt)} - code to confirm a channel sent`,
    );
    if (surelyLost(result)) {
      await this.codes.markUnsent(made.id);
      throw serviceUnreachable();
    }
    return { expiresAt: expiresAt.toISOString(), codesLeft: made.left };
  }

  async confirm(id: number, code: string, user: RequestUser): Promise<PersonalChannel> {
    const row = await this.findOwn(id, user);
    if (row.confirmed) return this.mine.presentOne(row, user);
    const proof = this.proofFor(row);
    const now = this.now();
    const confirmed = await this.channels.confirmOwn<CodeRefusal>(
      user.id,
      id,
      // For the place it has now, which may have been changed since the code was asked for.
      async (tx, channel) =>
        this.codes.spend(
          tx,
          { userId: user.id, channelId: id, codeHash: await this.fingerprint(channel, proof, code), maxTries: CHANNEL_LIMITS.codeTries },
          now,
        ),
      now,
    );
    if (!confirmed) throw channelNotFound();
    if ('refused' in confirmed) {
      if (confirmed.refused === 'expired') throw refused(BadRequestException, 'CODE_EXPIRED', 'This code does not count any more');
      throw refused(BadRequestException, 'CODE_WRONG', 'This is not the code', { left: confirmed.refused.left });
    }
    this.signals.changed();
    return this.mine.presentOne(confirmed, user);
  }

  private proofFor(row: NotificationChannelRow): CodeProof {
    const proof = row.usesShared ? this.setup.adapterFor(row.service).sharing?.codeProof : undefined;
    if (!proof) throw refused(BadRequestException, 'CHANNEL_INVALID', 'Channels of this service are not confirmed with a code');
    return proof;
  }

  private fingerprint({ id, userId, config }: NotificationChannelRow, proof: CodeProof, code: string): Promise<string> {
    return this.secrets.fingerprint('email', userId ?? 0, id, proof.place(config), code);
  }

  private async findOwn(id: number, user: RequestUser): Promise<NotificationChannelRow> {
    const row = await this.channels.findOne(user.id, id);
    if (!row) throw channelNotFound();
    return row;
  }
}

/**
 * The service never had it. One that may have it counts as sent, and its code stays good, since it
 * could be read any moment. A refused place is something else, and stays untold.
 */
const surelyLost = (result: SendResult): boolean =>
  result.kind === 'pause' || result.kind === 'wait' || (result.kind === 'retry' && !result.mayHaveArrived);
