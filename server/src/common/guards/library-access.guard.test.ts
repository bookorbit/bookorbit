import { BadRequestException, ExecutionContext, ForbiddenException } from '@nestjs/common';

import type { RequestUser } from '../types/request-user';
import { LibraryAccessGuard } from './library-access.guard';
import { LibraryScopeRepository } from '../library-scope/library-scope.repository';
import { LibraryScopeService } from '../library-scope/library-scope.service';
import { EMPTY_CONTENT_FILTER_RULES } from '@bookorbit/types';
import { KEY_LIBRARY_SCOPE_KEY, LIBRARY_ACCESS_KEY } from '../decorators/require-library-access.decorator';

function makeUser(overrides: Partial<RequestUser> = {}): RequestUser {
  return {
    id: 1,
    username: 'jdoe',
    name: 'Jane Doe',
    email: 'jdoe@example.com',
    active: true,
    isSuperuser: false,
    isDefaultPassword: false,
    tokenVersion: 1,
    settings: {},
    avatarUrl: null,
    provisioningMethod: 'local',
    permissions: [],
    ...overrides,

    contentFilters: EMPTY_CONTENT_FILTER_RULES,
  };
}

function makeContext(user: RequestUser, params: Record<string, string> = {}): ExecutionContext {
  return {
    getHandler: vi.fn(),
    getClass: vi.fn(),
    switchToHttp: () => ({
      getRequest: () => ({ user, params }),
    }),
  } as unknown as ExecutionContext;
}

function makeGuard(
  overrides: {
    required?: 'viewer' | 'editor' | 'owner' | undefined;
    keyScoped?: boolean;
    row?: { accessLevel: 'viewer' | 'editor' | 'owner' } | undefined;
  } = {},
) {
  const reflector = {
    getAllAndOverride: vi.fn((key: string) => {
      if (key === LIBRARY_ACCESS_KEY) return overrides.required;
      return key === KEY_LIBRARY_SCOPE_KEY ? overrides.keyScoped : undefined;
    }),
  };
  const findFirst = vi.fn().mockResolvedValue(overrides.row);
  const db = {
    query: {
      userLibraryAccess: {
        findFirst,
      },
    },
  };

  const guard = new LibraryAccessGuard(reflector as never, new LibraryScopeService(new LibraryScopeRepository(db as never)));
  return { guard, findFirst };
}

describe('LibraryAccessGuard', () => {
  it('allows routes without required metadata', async () => {
    const { guard, findFirst } = makeGuard({ required: undefined });
    await expect(guard.canActivate(makeContext(makeUser(), { libraryId: '1' }))).resolves.toBe(true);
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('allows superusers without querying access table', async () => {
    const { guard, findFirst } = makeGuard({ required: 'owner' });
    await expect(guard.canActivate(makeContext(makeUser({ isSuperuser: true }), { libraryId: '1' }))).resolves.toBe(true);
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('throws BadRequestException when libraryId is missing', async () => {
    const { guard } = makeGuard({ required: 'viewer' });
    await expect(guard.canActivate(makeContext(makeUser(), {}))).rejects.toThrow(BadRequestException);
  });

  it('accepts route param id as library id fallback', async () => {
    const { guard, findFirst } = makeGuard({
      required: 'viewer',
      row: { accessLevel: 'viewer' },
    });
    await expect(guard.canActivate(makeContext(makeUser(), { id: '12' }))).resolves.toBe(true);
    expect(findFirst).toHaveBeenCalled();
  });

  it('rejects partially numeric library ids', async () => {
    const { guard } = makeGuard({ required: 'viewer' });

    await expect(guard.canActivate(makeContext(makeUser(), { libraryId: '12x' }))).rejects.toThrow(BadRequestException);
  });

  it('throws ForbiddenException when no access row exists', async () => {
    const { guard } = makeGuard({ required: 'viewer', row: undefined });
    await expect(guard.canActivate(makeContext(makeUser(), { libraryId: '5' }))).rejects.toThrow(ForbiddenException);
  });

  it('throws ForbiddenException when access level is insufficient', async () => {
    const { guard } = makeGuard({
      required: 'owner',
      row: { accessLevel: 'editor' },
    });
    await expect(guard.canActivate(makeContext(makeUser(), { libraryId: '5' }))).rejects.toThrow(ForbiddenException);
  });

  it('allows when access level satisfies the requirement', async () => {
    const { guard } = makeGuard({
      required: 'editor',
      row: { accessLevel: 'owner' },
    });
    await expect(guard.canActivate(makeContext(makeUser(), { libraryId: '5' }))).resolves.toBe(true);
  });

  describe('a route scoped by key only', () => {
    function keyUser(libraryIds: readonly number[] | null): RequestUser {
      return makeUser({
        credential: { kind: 'api_key', keyId: 1, keyName: 'k', audience: 'api', access: 'write', libraryIds, ownerIsSuperuser: false },
      });
    }

    it('refuses a key limited to other libraries, without reading the grant table', async () => {
      const { guard, findFirst } = makeGuard({ keyScoped: true });

      await expect(guard.canActivate(makeContext(keyUser([1, 2]), { id: '3' }))).rejects.toThrow(ForbiddenException);
      await expect(guard.canActivate(makeContext(keyUser([]), { libraryId: '3' }))).rejects.toThrow(ForbiddenException);
      expect(findFirst).not.toHaveBeenCalled();
    });

    it('lets a key reach a library it was given, and one with no limit reach any', async () => {
      const { guard, findFirst } = makeGuard({ keyScoped: true });

      await expect(guard.canActivate(makeContext(keyUser([1, 3]), { id: '3' }))).resolves.toBe(true);
      await expect(guard.canActivate(makeContext(keyUser(null), { id: '3' }))).resolves.toBe(true);
      expect(findFirst).not.toHaveBeenCalled();
    });

    it('asks nothing more of a signed-in user, who is held to the route permission alone', async () => {
      const { guard, findFirst } = makeGuard({ keyScoped: true, row: undefined });

      await expect(guard.canActivate(makeContext(makeUser(), { id: '3' }))).resolves.toBe(true);
      expect(findFirst).not.toHaveBeenCalled();
    });

    it('still needs a library id to judge a limited key by', async () => {
      const { guard } = makeGuard({ keyScoped: true });

      await expect(guard.canActivate(makeContext(keyUser([1]), {}))).rejects.toThrow(BadRequestException);
    });

    it('leaves a route that is not marked alone', async () => {
      const { guard } = makeGuard({ keyScoped: false });

      await expect(guard.canActivate(makeContext(keyUser([1]), { id: '3' }))).resolves.toBe(true);
    });
  });
});
