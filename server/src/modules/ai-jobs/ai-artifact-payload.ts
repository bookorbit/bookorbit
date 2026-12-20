import { createHash } from 'crypto';
import { gzipSync } from 'zlib';

/** An output as an artifact stores it: gzipped JSON, with the hash of the JSON. */
export function artifactPayload(output: unknown): { payload: Buffer; sha256: string; size: number } {
  const json = Buffer.from(JSON.stringify(output));
  const payload = gzipSync(json);
  return { payload, sha256: createHash('sha256').update(json).digest('hex'), size: payload.length };
}
