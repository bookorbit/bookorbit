import { ForbiddenException, Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { z } from 'zod';

import { readBoundedText } from '../../common/utils/bounded-response';
import { authConfig } from '../../config/config';

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const verification = z.object({
  success: z.boolean(),
  hostname: z.string().optional(),
  action: z.string().optional(),
});

@Injectable()
export class MagicLinkTurnstileService {
  constructor(@Inject(authConfig.KEY) private readonly auth: ConfigType<typeof authConfig>) {}

  /** Passes when Turnstile is not configured or Siteverify accepts the token; throws otherwise. */
  async verify(token?: string): Promise<void> {
    const secret = this.auth.magicLinkTurnstileSecretKey;
    if (!secret) return;

    const denied = { errorCode: 'magic_link_verification_failed', message: 'Magic link verification failed' };
    if (!token?.trim()) throw new ForbiddenException(denied);

    let result: z.infer<typeof verification>;
    try {
      const response = await fetch(SITEVERIFY_URL, {
        method: 'POST',
        body: new URLSearchParams({ secret, response: token }),
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new ServiceUnavailableException();
      }
      result = verification.parse(JSON.parse(await readBoundedText(response, 16 * 1024)));
    } catch {
      throw new ServiceUnavailableException({ errorCode: 'magic_link_verification_unavailable', message: 'Magic link verification unavailable' });
    }

    if (!result.success || !result.hostname || result.hostname !== this.auth.magicLinkTurnstileHostname || result.action !== 'magic_link_login') {
      throw new ForbiddenException(denied);
    }
  }
}
