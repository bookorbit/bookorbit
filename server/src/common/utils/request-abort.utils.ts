import { AsyncLocalStorage } from 'node:async_hooks';

import { HttpException } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';

const CLIENT_CLOSED_REQUEST = 499;

const storage = new AsyncLocalStorage<AbortSignal>();

/** Why a request's signal aborted: the client hung up, so nobody will read the answer. */
export class ClientClosedRequestException extends HttpException {
  constructor() {
    super('Client closed the request', CLIENT_CLOSED_REQUEST);
  }
}

export async function withRequestAbort<T>(request: FastifyRequest, reply: FastifyReply, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const abort = () => {
    if (!reply.raw.writableEnded) controller.abort(new ClientClosedRequestException());
  };
  request.raw.once('aborted', abort);
  reply.raw.once('close', abort);
  // The client can hang up while the guards run, and the event does not come twice.
  if (reply.raw.destroyed) abort();
  try {
    return await run(controller.signal);
  } finally {
    request.raw.removeListener('aborted', abort);
    reply.raw.removeListener('close', abort);
  }
}

export function runWithRequestSignal<T>(signal: AbortSignal, fn: () => T): T {
  return storage.run(signal, fn);
}

/**
 * Aborts when the client of the request being handled hangs up. Only set on routes that use
 * `RequestAbortInterceptor`. Never hand it to work whose answer other requests share.
 */
export function currentRequestSignal(): AbortSignal | undefined {
  return storage.getStore();
}
