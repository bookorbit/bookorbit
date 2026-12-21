import { Signer } from '@fastify/cookie';
import type { ConfigType } from '@nestjs/config';
import type { FastifyReply, FastifyRequest } from 'fastify';

import type { authConfig } from '../../config/config';

type DemoGrantConfig = Pick<ConfigType<typeof authConfig>, 'jwtSecret' | 'magicLinkTurnstileHostname'>;
const COOKIE = '__Host-bookorbit-demo';
const MAX_AGE_SECONDS = 2 * 60 * 60;
const cookieOptions = { httpOnly: true, secure: true, sameSite: 'strict', path: '/' } as const;

const IMAGE_ROUTES = new Set([
  '/api/v1/books/:id/cover',
  '/api/v1/books/:id/thumbnail',
  '/api/v1/authors/:id/thumbnail',
  '/api/v1/authors/:id/image',
]);

/** Demo replies never reach a shared cache. Images may stay in the visitor's browser for as long as a grant lasts. */
export function demoCacheControl(routeUrl: string | undefined): string | undefined {
  if (!routeUrl?.startsWith('/api/')) return undefined;
  return IMAGE_ROUTES.has(routeUrl) ? `private, max-age=${MAX_AGE_SECONDS}` : 'private, no-store';
}

/**
 * The public demo restricts its visitors, not the server: a shared account signed in on the demo is a
 * visitor, while admins and every other real account keep their normal access and sign-in.
 */
export function isPublicDemoVisitor(
  config: Pick<ConfigType<typeof authConfig>, 'publicDemo'>,
  user: { provisioningMethod?: string | null; isSuperuser: boolean },
): boolean {
  return config.publicDemo && user.provisioningMethod === 'shared' && !user.isSuperuser;
}

// Only a successful Siteverify exchange can create this grant. JWT rotation cannot extend it.
export function issueDemoGrant(reply: FastifyReply, config: DemoGrantConfig, userId: number, sessionId: number) {
  const expiry = Date.now() + MAX_AGE_SECONDS * 1000;
  const value = new Signer(config.jwtSecret).sign(`demo:${config.magicLinkTurnstileHostname}:${userId}:${sessionId}:${expiry}`);
  reply.setCookie(COOKIE, value, { ...cookieOptions, maxAge: MAX_AGE_SECONDS });
}

export function clearDemoGrant(reply: FastifyReply) {
  reply.clearCookie(COOKIE, cookieOptions);
}

export function hasDemoGrant(req: FastifyRequest, config: DemoGrantConfig, userId: number, sessionId: number): boolean {
  const cookie = req.cookies?.[COOKIE];
  if (!cookie || cookie.length > 512) return false;
  const result = new Signer(config.jwtSecret).unsign(cookie);
  if (!result.valid) return false;
  const prefix = `demo:${config.magicLinkTurnstileHostname}:${userId}:${sessionId}:`;
  return result.value.startsWith(prefix) && Number(result.value.slice(prefix.length)) > Date.now();
}
