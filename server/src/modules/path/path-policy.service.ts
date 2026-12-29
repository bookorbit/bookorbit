import type { ConfigType } from '@nestjs/config';
import { BadRequestException, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { lstat, realpath } from 'fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'path';

import { storageConfig } from '../../config/config';

const MAX_BROWSE_PATH_LENGTH = 4096;
/** How often one path may turn out to exist after all before the check gives up on it settling. */
const MAX_REAPPEARANCES = 10;

@Injectable()
export class PathPolicyService {
  private readonly browseRoot: string;
  private readonly appDataPath: string | null;
  private canonicalBrowseRootPromise: Promise<string> | null = null;
  private canonicalAppDataPathPromise: Promise<string | null> | null = null;

  constructor(@Inject(storageConfig.KEY) storage: ConfigType<typeof storageConfig>) {
    this.browseRoot = resolve(storage.libraryBrowseRoot);
    this.appDataPath = storage.appDataPath ? resolve(storage.appDataPath) : null;
  }

  getBrowseRoot(): string {
    return this.browseRoot;
  }

  getAppDataPath(): string | null {
    return this.appDataPath;
  }

  /** The data folder with symlinks resolved, so it matches paths read from the disk. */
  getCanonicalAppDataPath(): Promise<string | null> {
    if (!this.appDataPath) return Promise.resolve(null);
    this.canonicalAppDataPathPromise ??= realpath(this.appDataPath).catch(() => this.appDataPath);
    return this.canonicalAppDataPathPromise;
  }

  async resolveBrowsePath(rawPath?: string | null): Promise<string> {
    const inputPath = typeof rawPath === 'string' ? rawPath.trim() : '';
    if (inputPath.length > MAX_BROWSE_PATH_LENGTH) throw new BadRequestException('Path is too long');

    const path = resolve(inputPath || this.browseRoot);
    await this.assertWithinBrowseRoot(path);
    return path;
  }

  async assertWithinBrowseRoot(rawPath: string): Promise<string> {
    const path = resolve(rawPath);
    if (!(await this.isWithinBrowseRoot(path))) {
      throw new ForbiddenException('Path is outside the configured library browse root');
    }
    return path;
  }

  async isWithinBrowseRoot(rawPath: string): Promise<boolean> {
    if (typeof rawPath !== 'string' || rawPath.length > MAX_BROWSE_PATH_LENGTH) return false;

    return this.isWithinRoot(rawPath, this.browseRoot, await this.getCanonicalBrowseRoot());
  }

  async assertWithinRoot(rawPath: string, rawRoot: string): Promise<string> {
    const root = resolve(rawRoot);
    const canonicalRoot = await canonicalizeWithExistingAncestor(root);
    if (!(await this.isWithinRoot(rawPath, root, canonicalRoot))) {
      throw new ForbiddenException('Resolved path is outside the authorized root');
    }
    return resolve(rawPath);
  }

  private async isWithinRoot(rawPath: string, rootPath: string, canonicalRoot: string): Promise<boolean> {
    if (typeof rawPath !== 'string' || rawPath.length > MAX_BROWSE_PATH_LENGTH) return false;

    const resolvedPath = resolve(rawPath);
    const lexicalRelativePath = relative(rootPath, resolvedPath);
    if (lexicalRelativePath === '..' || lexicalRelativePath.startsWith(`..${sep}`) || isAbsolute(lexicalRelativePath)) return false;

    let canonicalPath: string;
    try {
      canonicalPath = await canonicalizeWithExistingAncestor(resolvedPath);
    } catch {
      return false;
    }

    const canonicalRelativePath = relative(canonicalRoot, canonicalPath);
    return (
      canonicalRelativePath === '' ||
      (!canonicalRelativePath.startsWith(`..${sep}`) && canonicalRelativePath !== '..' && !isAbsolute(canonicalRelativePath))
    );
  }

  private getCanonicalBrowseRoot(): Promise<string> {
    this.canonicalBrowseRootPromise ??= canonicalizeWithExistingAncestor(this.browseRoot);
    return this.canonicalBrowseRootPromise;
  }
}

export async function canonicalizeWithExistingAncestor(resolvedPath: string): Promise<string> {
  const suffixSegments: string[] = [];
  let current = resolvedPath;
  let reappearances = 0;

  while (true) {
    try {
      const canonical = await realpath(current);
      return suffixSegments.reduceRight((built, segment) => join(built, segment), canonical);
    } catch (error) {
      if (getErrorCode(error) !== 'ENOENT') throw unverifiablePath();
    }

    const found = await lstat(current).catch((error: unknown) => {
      if (getErrorCode(error) === 'ENOENT') return null;
      throw unverifiablePath();
    });
    if (found) {
      // realpath also reports ENOENT for a dangling link. A future write could create its target.
      if (found.isSymbolicLink() || ++reappearances > MAX_REAPPEARANCES) throw unverifiablePath();
      // Anything else was created since, as when books by one author upload side by side. It is resolved
      // again rather than assumed, so the answer is still the path the disk gives.
      continue;
    }

    const parent = dirname(current);
    if (parent === current) throw unverifiablePath();

    suffixSegments.push(basename(current));
    current = parent;
  }
}

function unverifiablePath(): ForbiddenException {
  return new ForbiddenException('Cannot verify the resolved filesystem path');
}

function getErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}
