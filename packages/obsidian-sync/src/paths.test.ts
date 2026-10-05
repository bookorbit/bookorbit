import { mkdtemp, mkdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertInsideRoot } from './paths.js';

let root: string;
let outside: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'bo-vault-'));
  outside = await mkdtemp(join(tmpdir(), 'bo-outside-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

describe('assertInsideRoot', () => {
  it('accepts a nested folder inside the vault and one that does not exist yet', async () => {
    await mkdir(join(root, 'BookOrbit'));
    await expect(assertInsideRoot(root, join(root, 'BookOrbit', 'Highlights'))).resolves.toBeUndefined();
  });

  it('rejects a symlink that points outside the vault', async () => {
    await symlink(outside, join(root, 'linked'));
    await expect(assertInsideRoot(root, join(root, 'linked', 'note.md'))).rejects.toThrow('symbolic link');
  });
});
