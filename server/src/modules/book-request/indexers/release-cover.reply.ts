import type { FastifyReply } from 'fastify';

import type { ReleaseCover } from './indexer-adapter';

/**
 * Private to the session that asked, and cached by the browser for as long as the server keeps it.
 * The type was read from the bytes, so the browser is told not to second-guess it.
 */
export function sendReleaseCover(reply: FastifyReply, cover: ReleaseCover) {
  reply.header('Content-Type', cover.contentType);
  reply.header('Cache-Control', 'private, max-age=3600');
  reply.header('X-Content-Type-Options', 'nosniff');
  return reply.send(cover.bytes);
}
