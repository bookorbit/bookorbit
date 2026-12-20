import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A guard that authenticates a stored credential must resolve its user through
 * `AuthService.findActingUser`, which also closes the account when it is a shared one whose magic
 * link has been revoked or has expired. Reading the user straight from `UserService` would leave
 * that credential working after the link is gone.
 */
const SRC_ROOT = join(__dirname, '..', '..');

function guardFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return entry === 'migrations' ? [] : guardFiles(path);
    return entry.endsWith('.guard.ts') ? [path] : [];
  });
}

describe('guards resolve the acting user', () => {
  const guards = guardFiles(SRC_ROOT).map((path) => ({ path, name: relative(SRC_ROOT, path).split(sep).join('/') }));

  it('finds the guards it is meant to cover', () => {
    const names = guards.map((guard) => guard.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'modules/kobo/guards/kobo-token.guard.ts',
        'modules/koreader/koreader-auth.guard.ts',
        'modules/opds/opds-auth.guard.ts',
      ]),
    );
  });

  it('never reads a user through UserService.findByIdWithPermissions', () => {
    const offenders = guards.filter((guard) => /\bfindByIdWithPermissions\b/.test(readFileSync(guard.path, 'utf8'))).map((guard) => guard.name);
    expect(offenders).toEqual([]);
  });
});
