import { createHmac, hkdfSync, randomBytes } from 'crypto';
import { join } from 'path';
import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import type { ChannelRequestError } from '@bookorbit/types';

import { decryptAesGcm, encryptAesGcm, parseAesGcmKey } from '../../../common/secrets/aes-gcm-secret';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { notificationConfig, storageConfig } from '../../../config/config';
import { DamagedKeyFileError, makeKeyFile, readKeyFile } from './channel-key-file';

export const CHANNEL_KEY_FILE = join('secrets', 'notification-channels.key');

const KEY_BYTES = 32;

export type ChannelSecretValues = Record<string, unknown>;

/**
 * What a sealed value held, or why it cannot be told. `no_key`: the key could not be read just now,
 * so the next try may well work. `wrong_key`: there is a key, and it is not the one it was sealed with.
 */
export type OpenedSecrets = { values: ChannelSecretValues } | { unreadable: 'no_key' | 'wrong_key' };

/**
 * Addresses, tokens and keys of the channels, as one encrypted object per channel.
 *
 * The key is `NOTIFICATION_ENCRYPTION_KEY` when it is set. Otherwise the server makes one the first
 * time a channel is saved and keeps it under the data folder, so channels work without any setup.
 * Reading never throws: a secret that does not decrypt is a state of the channel ("enter it
 * again"), as after a database was restored without the key file.
 */
@Injectable()
export class ChannelSecretsService {
  private readonly logger = new Logger(ChannelSecretsService.name);
  private readonly override: string;
  private readonly keyPath: string;
  private key: Buffer | null = null;

  constructor(
    @Inject(notificationConfig.KEY) config: ConfigType<typeof notificationConfig>,
    @Inject(storageConfig.KEY) storage: ConfigType<typeof storageConfig>,
  ) {
    this.override = config.encryptionKey.trim();
    this.keyPath = join(storage.appDataPath, CHANNEL_KEY_FILE);
    this.key = parseAesGcmKey(this.override);
    if (this.override && !this.key) {
      this.logger.warn('NOTIFICATION_ENCRYPTION_KEY must be a 64-character hex string (32 bytes). Notification channels cannot be saved or used.');
    }
  }

  async seal(secrets: ChannelSecretValues): Promise<string> {
    const key = this.key ?? (await this.loadKey(true));
    if (!key) throw this.unusable('The key for notification channels could not be read');
    return encryptAesGcm(key, JSON.stringify(secrets));
  }

  async open(sealed: string | null): Promise<OpenedSecrets> {
    if (sealed === null) return { values: {} };
    const key = this.key ?? (await this.loadKey(false));
    if (!key) return { unreadable: 'no_key' };
    try {
      const values: unknown = JSON.parse(decryptAesGcm(key, sealed));
      if (typeof values === 'object' && values !== null && !Array.isArray(values)) return { values: values as ChannelSecretValues };
    } catch {
      // Sealed with another key.
    }
    return { unreadable: 'wrong_key' };
  }

  /**
   * A fingerprint only this server can make. Of something as short as a six-digit code a plain hash
   * would tell everything: whoever reads the table tries all million of them in a moment.
   */
  async fingerprint(...parts: (string | number)[]): Promise<string> {
    const key = this.key ?? (await this.loadKey(true));
    if (!key) throw this.unusable('The key for notification channels could not be read');
    const own = Buffer.from(hkdfSync('sha256', key, '', 'notification-channel-codes', KEY_BYTES));
    return createHmac('sha256', own).update(JSON.stringify(parts)).digest('hex');
  }

  private async loadKey(create: boolean): Promise<Buffer | null> {
    if (this.override) {
      if (!create) return null;
      throw this.unusable('NOTIFICATION_ENCRYPTION_KEY must be a 64-character hex string. Generate one with: openssl rand -hex 32');
    }
    try {
      if (create && (await makeKeyFile(this.keyPath, () => randomBytes(KEY_BYTES).toString('hex')))) {
        this.logger.log('[notification_channels.key] [end] - key for notification channels made in the data folder');
      }
      this.key = await readKeyFile(this.keyPath, parseAesGcmKey, { mayBeInTheMaking: create });
      return this.key;
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (!create && code === 'ENOENT') return null;
      this.logger.error(
        `[notification_channels.key] [fail] file=${CHANNEL_KEY_FILE} errorClass=${error instanceof Error ? error.name : 'Error'} code=${code ?? 'none'} error="${sanitizeLogValue(
          error instanceof Error ? error.message : String(error),
        )}" - key file could not be read or made`,
      );
      if (!create) return null;
      throw this.unusable(
        error instanceof DamagedKeyFileError
          ? `The key file ${CHANNEL_KEY_FILE} in the data folder is damaged. Put it back from a backup, or delete it and enter the secrets of the channels again.`
          : 'The key file for notification channels could not be made or read. Check that the data folder can be written to.',
      );
    }
  }

  private unusable(message: string): BadRequestException {
    return new BadRequestException({ message, errorCode: 'ENCRYPTION_KEY_UNUSABLE' satisfies ChannelRequestError });
  }
}
