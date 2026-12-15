import { createReadStream } from 'node:fs';
import type { FastifyReply } from 'fastify';

import { fileValidators, planFileResponse, type FileConditionalHeaders } from './file-range.utils';

export function sendFileResponse(
  reply: FastifyReply,
  file: { id: number; path: string; size: number; mtimeMs: number },
  conditionalHeaders: FileConditionalHeaders,
): void {
  const validators = fileValidators(file);
  reply.header('Accept-Ranges', 'bytes');
  reply.header('ETag', validators.etag);
  reply.header('Last-Modified', validators.lastModified);
  reply.header('Cache-Control', 'private, no-cache');

  const plan = planFileResponse(file.size, validators, conditionalHeaders);
  switch (plan.kind) {
    case 'not-modified':
      reply.status(304).send();
      return;
    case 'unsatisfiable':
      reply.status(416).header('Content-Range', `bytes */${file.size}`).send();
      return;
    case 'partial':
      reply.status(206);
      reply.header('Content-Range', `bytes ${plan.start}-${plan.end}/${file.size}`);
      reply.header('Content-Length', plan.end - plan.start + 1);
      reply.send(createReadStream(file.path, { start: plan.start, end: plan.end }));
      return;
    case 'full':
      reply.header('Content-Length', file.size);
      reply.send(createReadStream(file.path));
      return;
  }
}
