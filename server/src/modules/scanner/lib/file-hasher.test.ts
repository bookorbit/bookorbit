vi.mock('./hash', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./hash')>();
  return { computeFileHash: vi.fn(actual.computeFileHash) };
});

import { mkdtemp, rm, stat, utimes, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { createFileHasher } from './file-hasher';
import { computeFileHash } from './hash';

const fingerprint = vi.mocked(computeFileHash);

let dir: string;

/** Writes a file last changed two minutes ago, as most of a library's files were. */
async function writeSettled(path: string, content: string): Promise<void> {
  await writeFile(path, content);
  const twoMinutesAgo = new Date(Date.now() - 120_000);
  await utimes(path, twoMinutesAgo, twoMinutesAgo);
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'scanner-file-hasher-'));
  fingerprint.mockClear();
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('createFileHasher', () => {
  it('reads an unchanged file once however often it is asked', async () => {
    const path = join(dir, 'book.epub');
    await writeSettled(path, 'first edition');
    const hashFile = createFileHasher();

    const first = await hashFile(path);
    const again = await hashFile(path);

    expect(fingerprint).toHaveBeenCalledTimes(1);
    expect(again).toBe(first);
    expect(first).toBe(await computeFileHash(path));
  });

  it('reads a file changed within the last minute every time, as one may still be arriving', async () => {
    const path = join(dir, 'book.epub');
    await writeFile(path, 'just downloaded');
    const hashFile = createFileHasher();

    const first = await hashFile(path);
    const again = await hashFile(path);

    expect(fingerprint).toHaveBeenCalledTimes(2);
    expect(again).toBe(first);
  });

  it('reads a file again once it has changed, as one still being copied would', async () => {
    const path = join(dir, 'book.epub');
    await writeSettled(path, 'half');
    const hashFile = createFileHasher();
    const partial = await hashFile(path);

    await writeSettled(path, 'half and the rest of it');
    const complete = await hashFile(path);

    expect(complete).not.toBe(partial);
    expect(complete).toBe(await computeFileHash(path));
  });

  it('reads a same-size rewrite again even when its modification time is put back', async () => {
    const path = join(dir, 'book.epub');
    await writeSettled(path, 'AAAA');
    const { atime, mtime } = await stat(path);
    const hashFile = createFileHasher();
    const before = await hashFile(path);

    await writeFile(path, 'BBBB');
    await utimes(path, atime, mtime);
    const after = await hashFile(path);

    expect(after).not.toBe(before);
    expect(after).toBe(await computeFileHash(path));
  });

  it('fails for a missing file exactly as fingerprinting it would, and keeps nothing', async () => {
    const path = join(dir, 'gone.epub');
    const hashFile = createFileHasher();

    await expect(hashFile(path)).rejects.toMatchObject({ code: 'ENOENT' });

    await writeSettled(path, 'arrived later');
    await expect(hashFile(path)).resolves.toBe(await computeFileHash(path));
  });

  it('keeps each hasher to itself', async () => {
    const path = join(dir, 'book.epub');
    await writeSettled(path, 'shared');

    await createFileHasher()(path);
    await createFileHasher()(path);

    expect(fingerprint).toHaveBeenCalledTimes(2);
  });
});
