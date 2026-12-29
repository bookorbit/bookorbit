import { createECDH } from 'crypto';
import { join } from 'path';
import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import type { ChannelRequestError } from '@bookorbit/types';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { storageConfig } from '../../../config/config';
import { DamagedKeyFileError, makeKeyFile, readKeyFile } from './channel-key-file';

export const DEVICE_KEY_FILE = join('secrets', 'web-push.key');

const CURVE = 'prime256v1';
const PRIVATE_KEY_BYTES = 32;
const PRIVATE_KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** Both in base64url. The public one is what a browser is given. */
export interface DeviceKeyPair {
  publicKey: string;
  privateKey: string;
}

/**
 * The key pair this server signs alerts to browsers with. A browser only takes them from the pair
 * it was turned on with, so a new pair means that each has to ask for its address again, which
 * the web app does when it starts. Only the private half is in the file: the other follows from it.
 */
@Injectable()
export class DeviceKeys {
  private readonly logger = new Logger(DeviceKeys.name);
  private readonly path: string;
  private pair: DeviceKeyPair | null = null;

  constructor(@Inject(storageConfig.KEY) storage: ConfigType<typeof storageConfig>) {
    this.path = join(storage.appDataPath, DEVICE_KEY_FILE);
  }

  /** For a browser that wants alerts. Makes the pair the first time. */
  async obtain(): Promise<DeviceKeyPair> {
    if (this.pair) return this.pair;
    try {
      if (await makeKeyFile(this.path, makePrivateKey)) {
        this.logger.log('[notification_channels.device_key] [end] - key for alerts in browsers made in the data folder');
      }
      this.pair = await readKeyFile(this.path, parsePair, { mayBeInTheMaking: true });
      return this.pair;
    } catch (error) {
      this.report(error);
      throw new BadRequestException({
        message:
          error instanceof DamagedKeyFileError
            ? `The key file ${DEVICE_KEY_FILE} in the data folder is damaged. Put it back from a backup, or delete it: browsers then ask for a new address the next time BookOrbit is opened in them.`
            : 'The key file for alerts could not be made or read. Check that the data folder can be written to.',
        errorCode: 'DEVICE_KEY_UNUSABLE' satisfies ChannelRequestError,
      });
    }
  }

  /** For sending. Null when it cannot be read just now: a data folder that is mounted late must not get a pair no browser knows. */
  async find(): Promise<DeviceKeyPair | null> {
    if (this.pair) return this.pair;
    try {
      this.pair = await readKeyFile(this.path, parsePair, { mayBeInTheMaking: false });
    } catch (error) {
      this.report(error);
    }
    return this.pair;
  }

  private report(error: unknown): void {
    this.logger.error(
      `[notification_channels.device_key] [fail] file=${DEVICE_KEY_FILE} errorClass=${error instanceof Error ? error.name : 'Error'} code=${
        (error as NodeJS.ErrnoException).code ?? 'none'
      } error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - key file could not be read or made`,
    );
  }
}

function makePrivateKey(): string {
  const curve = createECDH(CURVE);
  curve.generateKeys();
  const key = curve.getPrivateKey();
  // One that starts with a zero is given shorter.
  return Buffer.concat([Buffer.alloc(PRIVATE_KEY_BYTES - key.length), key]).toString('base64url');
}

function parsePair(privateKey: string): DeviceKeyPair | null {
  if (!PRIVATE_KEY_PATTERN.test(privateKey)) return null;
  const curve = createECDH(CURVE);
  try {
    curve.setPrivateKey(privateKey, 'base64url');
  } catch {
    return null;
  }
  return { publicKey: curve.getPublicKey('base64url'), privateKey };
}
