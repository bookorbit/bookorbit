import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

/**
 * Reject a path that resolves outside the vault root or passes through a
 * symbolic link. The root itself may be a symlink; its real path is the anchor.
 */
export async function assertInsideRoot(root: string, target: string): Promise<void> {
  const realRoot = await realpath(root);
  const givenRoot = resolve(root);
  const resolved = resolve(realRoot, relative(givenRoot, resolve(target)));
  const fromRoot = relative(realRoot, resolved);
  if (fromRoot === '..' || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) {
    throw new Error(`Path is outside the vault: ${target}`);
  }

  let current = realRoot;
  for (const part of fromRoot.split(sep).filter(Boolean)) {
    current = join(current, part);
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink()) {
        throw new Error(`Refusing to follow a symbolic link inside the vault: ${current}`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
  }
}
