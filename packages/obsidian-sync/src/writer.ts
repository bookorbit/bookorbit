import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { assertInsideRoot } from './paths.js';

/**
 * Write a file atomically (temp file + rename) so a partially-written note is
 * never left in the vault while Obsidian is watching the folder.
 */
export async function writeFileAtomic(path: string, content: string, vaultRoot?: string): Promise<void> {
  if (vaultRoot) await assertInsideRoot(vaultRoot, path);
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
  try {
    await writeFile(tmp, content, 'utf8');
    await rename(tmp, path);
  } catch (error) {
    await unlink(tmp).catch(() => {});
    throw error;
  }
}
