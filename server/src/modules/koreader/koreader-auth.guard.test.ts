vi.mock('bcryptjs', () => ({ compare: vi.fn() }));
vi.mock('crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('crypto')>();
  return {
    ...actual,
    createHash: vi.fn((algorithm: string) => actual.createHash(algorithm)),
  };
});

import { ExecutionContext, ForbiddenException, HttpException, HttpStatus, Logger, UnauthorizedException } from '@nestjs/common';
import { compare } from 'bcryptjs';
import { createHash } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EMPTY_CONTENT_FILTER_RULES, Permission } from '@bookorbit/types';
import type { RequestUser } from '../../common/types/request-user';
import {
  KOREADER_AUTH_FAILURE_WINDOW_MS,
  KOREADER_AUTH_MAX_IP_FAILURES,
  KOREADER_AUTH_MAX_PAIR_FAILURES,
  KoreaderAuthFailureLimiter,
} from './koreader-auth-failure-limiter';
import { KoreaderRepository } from './koreader.repository';
import { KoreaderAuthGuard } from './koreader-auth.guard';

const mockCompare = vi.mocked(compare);
const mockCreateHash = vi.mocked(createHash);

vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

const DEFAULT_PASSWORD = 'secret';
const DEFAULT_PASSWORD_MD5 = createHash('md5').update(DEFAULT_PASSWORD).digest('hex');

function makeUser(overrides: Partial<RequestUser> = {}): RequestUser {
  return {
    id: 42,
    username: 'alice',
    name: 'Alice Reader',
    email: 'alice@example.com',
    active: true,
    isSuperuser: false,
    isDefaultPassword: false,
    tokenVersion: 1,
    settings: {},
    avatarUrl: null,
    provisioningMethod: 'local',
    permissions: [Permission.KoreaderSync],
    contentFilters: EMPTY_CONTENT_FILTER_RULES,
    ...overrides,
  };
}

function makeKoreaderUser(
  overrides: Partial<{
    userId: number;
    username: string;
    passwordHash: string;
    passwordMd5: string | null;
    syncEnabled: boolean;
  }> = {},
) {
  return {
    userId: 42,
    username: 'alice',
    passwordHash: 'bcrypt-hash',
    passwordMd5: DEFAULT_PASSWORD_MD5,
    syncEnabled: true,
    ...overrides,
  };
}

describe('KoreaderAuthGuard', () => {
  const mockRepo = {
    findKoreaderUserByUsername: vi.fn(),
  };

  const mockUserService = {
    findByIdWithPermissions: vi.fn(),
  };

  const mockPermissionService = {
    userHas: vi.fn(),
  };

  const mockRequest: {
    headers: Record<string, string | string[]>;
    ip: string;
    user?: RequestUser;
    koreaderUserId?: number;
  } = {
    headers: {},
    ip: '198.51.100.10',
  };

  const mockReply = {
    header: vi.fn(),
  };

  const mockContext = {
    switchToHttp: () => ({ getRequest: () => mockRequest, getResponse: () => mockReply }),
  };

  let failureLimiter: KoreaderAuthFailureLimiter;
  let guard: KoreaderAuthGuard;

  beforeEach(() => {
    vi.clearAllMocks();

    mockRequest.headers = {};
    mockRequest.ip = '198.51.100.10';
    delete mockRequest.user;
    delete mockRequest.koreaderUserId;

    mockRepo.findKoreaderUserByUsername.mockResolvedValue(makeKoreaderUser());
    mockUserService.findByIdWithPermissions.mockResolvedValue(makeUser());
    mockPermissionService.userHas.mockReturnValue(true);
    mockCompare.mockResolvedValue(false);

    failureLimiter = new KoreaderAuthFailureLimiter();
    guard = new KoreaderAuthGuard(
      mockRepo as unknown as KoreaderRepository,
      mockUserService as never,
      mockPermissionService as never,
      failureLimiter,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function expectGuardToReject(
    expectedType: typeof UnauthorizedException | typeof ForbiddenException | typeof HttpException,
    expectedStatus: number,
    expectedMessage: string,
  ) {
    try {
      await guard.canActivate(mockContext as ExecutionContext);
      throw new Error('Expected guard to reject the request');
    } catch (error) {
      expect(error).toBeInstanceOf(expectedType);
      expect((error as HttpException).getStatus()).toBe(expectedStatus);
      const response = (error as HttpException).getResponse();
      const message = typeof response === 'string' ? response : (response as { message?: string }).message;
      expect(message).toBe(expectedMessage);
    }
  }

  it('returns 401 when x-auth-user is missing', async () => {
    mockRequest.headers['x-auth-key'] = DEFAULT_PASSWORD;

    await expectGuardToReject(UnauthorizedException, 401, 'Missing KOReader credentials');
    expect(mockRepo.findKoreaderUserByUsername).not.toHaveBeenCalled();
  });

  it('returns 401 when x-auth-key is missing', async () => {
    mockRequest.headers['x-auth-user'] = 'alice';

    await expectGuardToReject(UnauthorizedException, 401, 'Missing KOReader credentials');
    expect(mockRepo.findKoreaderUserByUsername).not.toHaveBeenCalled();
  });

  it('returns 401 when headers are empty strings or arrays', async () => {
    mockRequest.headers['x-auth-user'] = '';
    mockRequest.headers['x-auth-key'] = '';

    await expectGuardToReject(UnauthorizedException, 401, 'Missing KOReader credentials');

    mockRequest.headers['x-auth-user'] = ['alice', 'bob'];
    mockRequest.headers['x-auth-key'] = DEFAULT_PASSWORD;

    await expectGuardToReject(UnauthorizedException, 401, 'Missing KOReader credentials');
    expect(mockRepo.findKoreaderUserByUsername).not.toHaveBeenCalled();
  });

  it('returns 401 when the KOReader user does not exist and runs matching MD5 work', async () => {
    mockRequest.headers['x-auth-user'] = 'unknown';
    mockRequest.headers['x-auth-key'] = DEFAULT_PASSWORD;
    mockRepo.findKoreaderUserByUsername.mockResolvedValueOnce(null);

    await expectGuardToReject(UnauthorizedException, 401, 'Invalid credentials');
    expect(mockCreateHash).toHaveBeenCalledWith('md5');
    expect(mockCompare).not.toHaveBeenCalled();
    expect(mockUserService.findByIdWithPermissions).not.toHaveBeenCalled();
  });

  it('returns 401 instead of 403 when sync is disabled and the password is wrong', async () => {
    mockRequest.headers['x-auth-user'] = 'alice';
    mockRequest.headers['x-auth-key'] = 'wrong-secret';
    mockRepo.findKoreaderUserByUsername.mockResolvedValueOnce(makeKoreaderUser({ syncEnabled: false }));

    await expectGuardToReject(UnauthorizedException, 401, 'Invalid credentials');
    expect(mockCompare).not.toHaveBeenCalled();
    expect(mockUserService.findByIdWithPermissions).not.toHaveBeenCalled();
  });

  it('returns 403 when sync is disabled and the credentials are valid', async () => {
    mockRequest.headers['x-auth-user'] = 'alice';
    mockRequest.headers['x-auth-key'] = DEFAULT_PASSWORD;
    mockRepo.findKoreaderUserByUsername.mockResolvedValueOnce(makeKoreaderUser({ syncEnabled: false }));

    await expectGuardToReject(ForbiddenException, 403, 'Sync is disabled');
    expect(mockUserService.findByIdWithPermissions).not.toHaveBeenCalled();
  });

  it('passes bcrypt authentication for plaintext clients when no md5 is stored', async () => {
    mockRequest.headers['x-auth-user'] = 'alice';
    mockRequest.headers['x-auth-key'] = DEFAULT_PASSWORD;
    mockRepo.findKoreaderUserByUsername.mockResolvedValueOnce(makeKoreaderUser({ passwordMd5: null }));
    mockCompare.mockResolvedValueOnce(true);

    await expect(guard.canActivate(mockContext as ExecutionContext)).resolves.toBe(true);

    expect(mockCompare).toHaveBeenCalledWith(DEFAULT_PASSWORD, 'bcrypt-hash');
    expect(mockRequest.koreaderUserId).toBe(42);
    expect(mockRequest.user).toEqual(expect.objectContaining({ id: 42, username: 'alice' }));
    expect(mockCreateHash).not.toHaveBeenCalled();
  });

  it('passes MD5 authentication for a plaintext key without running bcrypt', async () => {
    mockRequest.headers['x-auth-user'] = 'alice';
    mockRequest.headers['x-auth-key'] = DEFAULT_PASSWORD;

    await expect(guard.canActivate(mockContext as ExecutionContext)).resolves.toBe(true);

    expect(mockCreateHash).toHaveBeenCalledWith('md5');
    expect(mockCompare).not.toHaveBeenCalled();
    expect(mockRequest.koreaderUserId).toBe(42);
  });

  it('returns 401 on a wrong plaintext password without running bcrypt when md5 is stored', async () => {
    mockRequest.headers['x-auth-user'] = 'alice';
    mockRequest.headers['x-auth-key'] = 'wrong-secret';

    await expectGuardToReject(UnauthorizedException, 401, 'Invalid credentials');
    expect(mockCreateHash).toHaveBeenCalledWith('md5');
    expect(mockCompare).not.toHaveBeenCalled();
    expect(mockUserService.findByIdWithPermissions).not.toHaveBeenCalled();
  });

  it('sets koreaderUserId on the request after successful authentication', async () => {
    mockRequest.headers['x-auth-user'] = 'alice';
    mockRequest.headers['x-auth-key'] = DEFAULT_PASSWORD;
    mockRepo.findKoreaderUserByUsername.mockResolvedValueOnce(makeKoreaderUser({ userId: 99 }));
    mockUserService.findByIdWithPermissions.mockResolvedValueOnce(makeUser({ id: 99, username: 'alice' }));

    await guard.canActivate(mockContext as ExecutionContext);

    expect(mockRequest.koreaderUserId).toBe(99);
    expect(mockRequest.user).toEqual(expect.objectContaining({ id: 99, username: 'alice' }));
  });

  it('returns 401 when user account is not found after credential validation', async () => {
    mockRequest.headers['x-auth-user'] = 'alice';
    mockRequest.headers['x-auth-key'] = DEFAULT_PASSWORD;
    mockUserService.findByIdWithPermissions.mockResolvedValueOnce(null);

    await expectGuardToReject(UnauthorizedException, 401, 'Account not found or disabled');
  });

  it('returns 401 when user account is disabled', async () => {
    mockRequest.headers['x-auth-user'] = 'alice';
    mockRequest.headers['x-auth-key'] = DEFAULT_PASSWORD;
    mockUserService.findByIdWithPermissions.mockResolvedValueOnce(makeUser({ active: false }));

    await expectGuardToReject(UnauthorizedException, 401, 'Account not found or disabled');
  });

  it('returns 401 when user lacks koreader_sync permission', async () => {
    mockRequest.headers['x-auth-user'] = 'alice';
    mockRequest.headers['x-auth-key'] = DEFAULT_PASSWORD;
    mockPermissionService.userHas.mockReturnValueOnce(false);

    await expectGuardToReject(UnauthorizedException, 401, 'KOReader sync permission revoked');
  });

  it('passes when user is superuser (bypasses permission check)', async () => {
    mockRequest.headers['x-auth-user'] = 'alice';
    mockRequest.headers['x-auth-key'] = DEFAULT_PASSWORD;
    mockUserService.findByIdWithPermissions.mockResolvedValueOnce(makeUser({ isSuperuser: true, permissions: [] }));
    mockPermissionService.userHas.mockReturnValueOnce(true);

    await expect(guard.canActivate(mockContext as ExecutionContext)).resolves.toBe(true);
    expect(mockPermissionService.userHas).toHaveBeenCalledWith(expect.objectContaining({ isSuperuser: true }), Permission.KoreaderSync);
  });

  it('passes when incoming key is exactly 32 hex chars matching md5 hash (pre-hashed key) without running bcrypt', async () => {
    const md5Key = 'abcdef0123456789abcdef0123456789';
    mockRequest.headers['x-auth-user'] = 'alice';
    mockRequest.headers['x-auth-key'] = md5Key;
    mockRepo.findKoreaderUserByUsername.mockResolvedValueOnce(makeKoreaderUser({ passwordMd5: md5Key }));

    await expect(guard.canActivate(mockContext as ExecutionContext)).resolves.toBe(true);
    expect(mockCreateHash).not.toHaveBeenCalled();
    expect(mockCompare).not.toHaveBeenCalled();
  });

  it('matches a pre-hashed key regardless of hex case', async () => {
    mockRequest.headers['x-auth-user'] = 'alice';
    mockRequest.headers['x-auth-key'] = 'ABCDEF0123456789ABCDEF0123456789';
    mockRepo.findKoreaderUserByUsername.mockResolvedValueOnce(makeKoreaderUser({ passwordMd5: 'abcdef0123456789abcdef0123456789' }));

    await expect(guard.canActivate(mockContext as ExecutionContext)).resolves.toBe(true);
    expect(mockCreateHash).not.toHaveBeenCalled();
    expect(mockCompare).not.toHaveBeenCalled();
  });

  it('matches a 32-hex plaintext password via md5 without falling back to bcrypt', async () => {
    const hexPassword = '0123456789abcdef0123456789abcdef';
    const storedMd5 = createHash('md5').update(hexPassword).digest('hex');
    mockCreateHash.mockClear();

    mockRequest.headers['x-auth-user'] = 'alice';
    mockRequest.headers['x-auth-key'] = hexPassword;
    mockRepo.findKoreaderUserByUsername.mockResolvedValueOnce(makeKoreaderUser({ passwordMd5: storedMd5 }));

    await expect(guard.canActivate(mockContext as ExecutionContext)).resolves.toBe(true);
    expect(mockCreateHash).toHaveBeenCalledWith('md5');
    expect(mockCompare).not.toHaveBeenCalled();
  });

  it('returns 401 when a pre-hashed key does not match without running bcrypt', async () => {
    mockRequest.headers['x-auth-user'] = 'alice';
    mockRequest.headers['x-auth-key'] = '00000000000000000000000000000000';

    await expectGuardToReject(UnauthorizedException, 401, 'Invalid credentials');
    expect(mockCompare).not.toHaveBeenCalled();
    expect(mockUserService.findByIdWithPermissions).not.toHaveBeenCalled();
  });

  it('returns 401 when bcrypt rejects and no md5 is stored', async () => {
    mockRequest.headers['x-auth-user'] = 'alice';
    mockRequest.headers['x-auth-key'] = 'wrong-secret';
    mockCompare.mockResolvedValueOnce(false);
    mockRepo.findKoreaderUserByUsername.mockResolvedValueOnce(makeKoreaderUser({ passwordMd5: null }));

    await expectGuardToReject(UnauthorizedException, 401, 'Invalid credentials');
    expect(mockCompare).toHaveBeenCalledWith('wrong-secret', 'bcrypt-hash');
  });

  it('returns 429 with Retry-After after 5 failed attempts for a (clientIp, username) pair and skips DB work', async () => {
    vi.useFakeTimers();
    mockRequest.headers['x-auth-user'] = 'alice';
    mockRequest.headers['x-auth-key'] = 'wrong-secret';

    for (let i = 0; i < KOREADER_AUTH_MAX_PAIR_FAILURES; i++) {
      await expectGuardToReject(UnauthorizedException, 401, 'Invalid credentials');
    }

    mockRepo.findKoreaderUserByUsername.mockClear();
    mockReply.header.mockClear();

    await expectGuardToReject(HttpException, HttpStatus.TOO_MANY_REQUESTS, 'Too many failed KOReader authentication attempts');
    expect(mockReply.header).toHaveBeenCalledWith('Retry-After', '60');
    expect(mockRepo.findKoreaderUserByUsername).not.toHaveBeenCalled();

    // Once the window passes, valid credentials succeed again.
    vi.advanceTimersByTime(KOREADER_AUTH_FAILURE_WINDOW_MS);
    mockRequest.headers['x-auth-key'] = DEFAULT_PASSWORD;
    await expect(guard.canActivate(mockContext as ExecutionContext)).resolves.toBe(true);
  });

  it('clears the pair failure count after a successful sign-in', async () => {
    mockRequest.headers['x-auth-user'] = 'alice';
    mockRequest.headers['x-auth-key'] = 'wrong-secret';

    for (let i = 0; i < KOREADER_AUTH_MAX_PAIR_FAILURES - 1; i++) {
      await expectGuardToReject(UnauthorizedException, 401, 'Invalid credentials');
    }

    mockRequest.headers['x-auth-key'] = DEFAULT_PASSWORD;
    await expect(guard.canActivate(mockContext as ExecutionContext)).resolves.toBe(true);

    mockRequest.headers['x-auth-key'] = 'wrong-secret';
    for (let i = 0; i < KOREADER_AUTH_MAX_PAIR_FAILURES - 1; i++) {
      await expectGuardToReject(UnauthorizedException, 401, 'Invalid credentials');
    }

    // Still below the pair cap because the valid sign-in reset the count.
    mockRequest.headers['x-auth-key'] = DEFAULT_PASSWORD;
    await expect(guard.canActivate(mockContext as ExecutionContext)).resolves.toBe(true);
  });

  it('does not let 429 retries from one broken device lock out another user on the same IP', async () => {
    mockRequest.headers['x-auth-user'] = 'alice';
    mockRequest.headers['x-auth-key'] = 'wrong-secret';

    for (let i = 0; i < KOREADER_AUTH_MAX_PAIR_FAILURES; i++) {
      await expectGuardToReject(UnauthorizedException, 401, 'Invalid credentials');
    }
    for (let i = 0; i < KOREADER_AUTH_MAX_IP_FAILURES + 5; i++) {
      await expectGuardToReject(HttpException, HttpStatus.TOO_MANY_REQUESTS, 'Too many failed KOReader authentication attempts');
    }

    mockRequest.headers['x-auth-user'] = 'bob';
    mockRequest.headers['x-auth-key'] = DEFAULT_PASSWORD;
    mockRepo.findKoreaderUserByUsername.mockResolvedValueOnce(makeKoreaderUser({ userId: 77, username: 'bob' }));
    mockUserService.findByIdWithPermissions.mockResolvedValueOnce(makeUser({ id: 77, username: 'bob' }));

    await expect(guard.canActivate(mockContext as ExecutionContext)).resolves.toBe(true);
  });

  it('blocks an IP spraying wrong credentials across many usernames', async () => {
    mockRepo.findKoreaderUserByUsername.mockResolvedValue(null);
    mockRequest.headers['x-auth-key'] = 'wrong-secret';

    for (let i = 0; i < KOREADER_AUTH_MAX_IP_FAILURES; i++) {
      mockRequest.headers['x-auth-user'] = `probe-${i}`;
      await expectGuardToReject(UnauthorizedException, 401, 'Invalid credentials');
    }

    mockRequest.headers['x-auth-user'] = 'alice';
    mockRepo.findKoreaderUserByUsername.mockClear();

    await expectGuardToReject(HttpException, HttpStatus.TOO_MANY_REQUESTS, 'Too many failed KOReader authentication attempts');
    expect(mockRepo.findKoreaderUserByUsername).not.toHaveBeenCalled();
  });
});
