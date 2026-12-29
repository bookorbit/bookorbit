import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** On Linux a container leaves files owned by its own users in a bind mount, which the test user can then neither change nor remove. */
export async function reclaimOwnership(image: string, path: string): Promise<void> {
  if (!process.getuid || !process.getgid) return;
  const owner = `${process.getuid()}:${process.getgid()}`;
  await run('docker', ['run', '--rm', '--user', '0', '--entrypoint', 'chown', '-v', `${path}:/reclaim`, image, '-R', owner, '/reclaim'], {
    timeout: 60_000,
  });
}
