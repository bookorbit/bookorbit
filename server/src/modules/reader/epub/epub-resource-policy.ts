import { ForbiddenException } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';

/**
 * A book supplies these files, their paths and their declared types, and they are served from the
 * application's own origin, where the session cookie and every API route are reachable. Opening one
 * as a page, a frame, a script or a worker would run the book's code as the signed-in user. The
 * reader only ever fetches them, or loads them as passive media.
 */
const PASSIVE_FETCH_DESTINATIONS: ReadonlySet<string> = new Set(['empty', 'image', 'font', 'audio', 'video', 'track', 'style']);

/** Makes a document of any type inert if a browser renders it anyway: no scripts, and an opaque origin. */
const INERT_RESOURCE_CSP = "sandbox; default-src 'none'";

/**
 * Refuses a browser request that would execute or render the resource. Browsers name what a request
 * is for in `Sec-Fetch-Dest`; the iOS and Android readers and other API clients send none and are
 * served as before.
 */
export function assertPassiveFetch(request: Pick<FastifyRequest, 'headers'>): void {
  const destination = request.headers['sec-fetch-dest'];
  if (destination === undefined) return;
  if (typeof destination === 'string' && PASSIVE_FETCH_DESTINATIONS.has(destination)) return;
  throw new ForbiddenException('Book resources can only be fetched, not opened or embedded');
}

/**
 * `Vary` is what keeps the check above from being skipped: without it a browser answers a later
 * `<script src>` from a copy cached by an earlier `fetch()` or `<img>`, and the server never sees it.
 */
export function markResourceInert(reply: Pick<FastifyReply, 'header'>): void {
  reply.header('Content-Security-Policy', INERT_RESOURCE_CSP);
  reply.header('Vary', 'Sec-Fetch-Dest');
}

/** Narration is audio. A SMIL file can point `<audio src>` at any entry, and the manifest names its type. */
export function narrationContentType(declared: string): string {
  const type = declared.trim().toLowerCase();
  if (type.startsWith('audio/') || type.startsWith('video/') || type.startsWith('application/ogg')) return declared;
  return 'application/octet-stream';
}
