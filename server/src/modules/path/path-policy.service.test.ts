import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { lstat, mkdtemp, mkdir, realpath, rm, rmdir, symlink } from 'fs/promises';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

import { canonicalizeWithExistingAncestor, PathPolicyService } from './path-policy.service';

vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  return { ...actual, lstat: vi.fn(actual.lstat), realpath: vi.fn(actual.realpath) };
});

const disk = await vi.importActual<typeof import('fs/promises')>('fs/promises');

describe('PathPolicyService', () => {
  const tempRoots: string[] = [];

  afterEach(async () => {
    vi.mocked(realpath).mockReset().mockImplementation(disk.realpath);
    vi.mocked(lstat).mockReset().mockImplementation(disk.lstat);
    await Promise.all(tempRoots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
  });

  it('uses the configured browse root when no path is provided', async () => {
    const root = await makeTempRoot();
    const service = makeService(root);

    await expect(service.resolveBrowsePath()).resolves.toBe(root);
    expect(service.getBrowseRoot()).toBe(root);
  });

  it('allows paths equal to or below the configured browse root', async () => {
    const root = await makeTempRoot();
    const child = join(root, 'authors');
    await mkdir(child);
    const service = makeService(root);

    await expect(service.assertWithinBrowseRoot(root)).resolves.toBe(root);
    await expect(service.assertWithinBrowseRoot(child)).resolves.toBe(child);
    await expect(service.isWithinBrowseRoot(child)).resolves.toBe(true);
  });

  it('rejects sibling paths with the same prefix as the configured browse root', async () => {
    const parent = await makeTempRoot();
    const root = join(parent, 'books');
    const sibling = join(parent, 'bookshelf');
    await mkdir(root);
    await mkdir(sibling);
    const service = makeService(root);

    await expect(service.assertWithinBrowseRoot(sibling)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.isWithinBrowseRoot(sibling)).resolves.toBe(false);
  });

  it('rejects normalized traversal paths before filesystem access', async () => {
    const parent = await makeTempRoot();
    const root = join(parent, 'books');
    await mkdir(root);
    const service = makeService(root);

    await expect(service.assertWithinBrowseRoot(join(root, '..', 'outside'))).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.isWithinBrowseRoot(join(root, '..', 'outside'))).resolves.toBe(false);
  });

  it('rejects oversized paths before resolving or accessing them', async () => {
    const root = await makeTempRoot();
    const service = makeService(root);
    const oversizedPath = `/${'a'.repeat(4097)}`;

    await expect(service.resolveBrowsePath(oversizedPath)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.isWithinBrowseRoot(oversizedPath)).resolves.toBe(false);
  });

  it('rejects paths that escape through a symlinked existing ancestor', async () => {
    const parent = await makeTempRoot();
    const root = join(parent, 'books');
    const outside = join(parent, 'outside');
    await mkdir(root);
    await mkdir(outside);
    await symlink(outside, join(root, 'escape'));
    const service = makeService(root);

    await expect(service.assertWithinBrowseRoot(join(root, 'escape', 'new-library'))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('fails closed when a path cannot be canonicalized safely', async () => {
    const root = await makeTempRoot();
    await symlink('loop', join(root, 'loop'));
    const service = makeService(root);

    await expect(service.assertWithinBrowseRoot(join(root, 'loop'))).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.isWithinBrowseRoot(join(root, 'loop'))).resolves.toBe(false);
  });

  it('resolves a symlinked data folder to the real path listings report', async () => {
    const root = await makeTempRoot();
    await mkdir(join(root, 'real-data'));
    await symlink(join(root, 'real-data'), join(root, 'data'));
    const service = new PathPolicyService({ libraryBrowseRoot: root, appDataPath: join(root, 'data') } as never);

    expect(service.getAppDataPath()).toBe(join(root, 'data'));
    await expect(service.getCanonicalAppDataPath()).resolves.toBe(await realpath(join(root, 'real-data')));
  });

  it('has no data folder when none is configured', async () => {
    const service = makeService(await makeTempRoot());

    await expect(service.getCanonicalAppDataPath()).resolves.toBeNull();
  });

  describe('while other work changes the same folders', () => {
    it('accepts a folder another upload creates between the two looks at it', async () => {
      const root = await makeTempRoot();
      const author = join(root, 'Author');
      const book = join(author, 'Book', 'book.epub');
      const service = makeService(root);
      afterMissing(author, () => mkdir(author));

      await expect(service.assertWithinRoot(book, root)).resolves.toBe(book);
    });

    it('answers with the real path of a folder that has just appeared', async () => {
      const root = await makeTempRoot();
      const author = join(root, 'Author');
      afterMissing(author, () => mkdir(author));

      await expect(canonicalizeWithExistingAncestor(join(author, 'book.epub'))).resolves.toBe(join(await disk.realpath(root), 'Author', 'book.epub'));
    });

    it('goes on past a folder that appears and is gone again', async () => {
      const root = await makeTempRoot();
      const author = join(root, 'Author');
      afterMissing(author, () => mkdir(author));
      afterFound(author, () => rmdir(author));

      await expect(canonicalizeWithExistingAncestor(author)).resolves.toBe(join(await disk.realpath(root), 'Author'));
    });

    it('still refuses a link that leads nowhere, inside the root or out of it', async () => {
      const parent = await makeTempRoot();
      const root = join(parent, 'books');
      await mkdir(root);
      await symlink(join(parent, 'not-made-yet'), join(root, 'outward'));
      await symlink(join(root, 'not-made-yet'), join(root, 'inward'));
      const service = makeService(root);

      for (const name of ['outward', 'inward']) {
        await expect(service.assertWithinRoot(join(root, name, 'book.epub'), root)).rejects.toBeInstanceOf(ForbiddenException);
        await expect(canonicalizeWithExistingAncestor(join(root, name))).rejects.toBeInstanceOf(ForbiddenException);
      }
    });

    it('refuses a link that leads nowhere even when its target is made meanwhile', async () => {
      const root = await makeTempRoot();
      const target = join(root, 'target');
      const link = join(root, 'link');
      await symlink(target, link);
      afterFound(link, () => mkdir(target));

      await expect(canonicalizeWithExistingAncestor(link)).rejects.toBeInstanceOf(ForbiddenException);
      expect((await disk.lstat(target)).isDirectory()).toBe(true);
    });

    it('refuses a link that appears between the two looks, wherever it leads', async () => {
      const parent = await makeTempRoot();
      const root = join(parent, 'books');
      const outside = join(parent, 'outside');
      await mkdir(root);
      await mkdir(outside);
      const author = join(root, 'Author');
      const service = makeService(root);
      afterMissing(author, () => symlink(outside, author));

      await expect(service.assertWithinRoot(join(author, 'book.epub'), root)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('refuses a new folder that is swapped for a link out of the root before it is read again', async () => {
      const parent = await makeTempRoot();
      const root = join(parent, 'books');
      const outside = join(parent, 'outside');
      await mkdir(root);
      await mkdir(outside);
      const author = join(root, 'Author');
      const service = makeService(root);
      afterMissing(author, () => mkdir(author));
      afterFound(author, async () => {
        await rmdir(author);
        await symlink(outside, author);
      });

      await expect(service.assertWithinRoot(join(author, 'book.epub'), root)).rejects.toBeInstanceOf(ForbiddenException);
      expect((await disk.lstat(author)).isSymbolicLink()).toBe(true);
    });

    it('gives up on a folder that never settles', async () => {
      const root = await makeTempRoot();
      const author = join(root, 'Author');
      await mkdir(author);
      vi.mocked(realpath).mockImplementation(((path: string) =>
        path === author ? Promise.reject(missingError()) : disk.realpath(path)) as typeof realpath);

      await expect(canonicalizeWithExistingAncestor(author)).rejects.toBeInstanceOf(ForbiddenException);
      expect(vi.mocked(realpath).mock.calls.length).toBeLessThan(50);
    });

    it('refuses an entry it is not allowed to look at', async () => {
      const root = await makeTempRoot();
      vi.mocked(lstat).mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'EACCES' }));

      await expect(canonicalizeWithExistingAncestor(join(root, 'Author'))).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  /** Lets something else change the disk right after a path was found missing, once. */
  function afterMissing(target: string, change: () => Promise<unknown>): void {
    let changed = false;
    vi.mocked(realpath).mockImplementation((async (path: string) => {
      if (path !== target || changed) return disk.realpath(path);
      changed = true;
      const failure: unknown = await disk.realpath(path).catch((error: unknown) => error);
      await change();
      throw failure;
    }) as typeof realpath);
  }

  /** Lets something else change the disk right after a path was seen to exist, once. */
  function afterFound(target: string, change: () => Promise<unknown>): void {
    let changed = false;
    vi.mocked(lstat).mockImplementation((async (path: string) => {
      const found = await disk.lstat(path);
      if (path === target && !changed) {
        changed = true;
        await change();
      }
      return found;
    }) as typeof lstat);
  }

  function missingError(): Error {
    return Object.assign(new Error('missing'), { code: 'ENOENT' });
  }

  async function makeTempRoot(): Promise<string> {
    const path = await mkdtemp(join(tmpdir(), 'bookorbit-path-policy-'));
    tempRoots.push(path);
    return resolve(path);
  }

  function makeService(root: string): PathPolicyService {
    return new PathPolicyService({ libraryBrowseRoot: root } as never);
  }
});
