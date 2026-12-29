import { randomUUID } from 'crypto';
import { access, chmod, link, mkdir, open, readFile, rm } from 'fs/promises';
import { dirname } from 'path';
import { setTimeout as sleep } from 'timers/promises';

/** On a disk without hard links another process may be writing the file. It is done long before this is over. */
const READ_ATTEMPTS = 20;
const READ_PAUSE_MS = 25;

export class DamagedKeyFileError extends Error {
  override readonly name = 'DamagedKeyFileError';

  constructor() {
    super('The key file is damaged');
  }
}

/**
 * Writes a key this server makes for itself, unless the file is there. It gets its name only once it
 * is complete, so a crash or a full disk never leaves an empty one behind, and the name goes to one
 * of several processes only. True when it was made here.
 */
export async function makeKeyFile(path: string, make: () => string): Promise<boolean> {
  if (await exists(path)) return false;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const draft = `${path}.${randomUUID()}.tmp`;
  const content = `${make()}\n`;
  try {
    await writeNewFile(draft, content);
    await link(draft, path).catch(async (error: NodeJS.ErrnoException) => {
      if (error.code === 'EEXIST') throw error;
      // Some network shares have no links.
      await writeNewFile(path, content);
    });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    return false;
  } finally {
    await rm(draft, { force: true }).catch(() => undefined);
  }
}

/** `parse` gives null for what is not a whole key. */
export async function readKeyFile<Key>(
  path: string,
  parse: (text: string) => Key | null,
  { mayBeInTheMaking }: { mayBeInTheMaking: boolean },
): Promise<Key> {
  for (let attempt = 1; ; attempt++) {
    const key = parse((await readFile(path, 'utf8')).trim());
    if (key !== null) return key;
    if (!mayBeInTheMaking || attempt >= READ_ATTEMPTS) throw new DamagedKeyFileError();
    await sleep(READ_PAUSE_MS);
  }
}

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return false;
      throw error;
    },
  );

/** Fails when the name is taken, and leaves nothing behind when it cannot be written to the end. */
async function writeNewFile(path: string, content: string): Promise<void> {
  const file = await open(path, 'wx', 0o600);
  try {
    await file.writeFile(content);
    await file.sync();
  } catch (error) {
    await rm(path, { force: true }).catch(() => undefined);
    throw error;
  } finally {
    await file.close();
  }
  // Some network shares have no permissions to set, and the key works without them.
  await chmod(path, 0o600).catch(() => undefined);
}
