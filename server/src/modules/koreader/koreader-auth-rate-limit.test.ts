import { createHash } from 'crypto';
import { Logger } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { EMPTY_CONTENT_FILTER_RULES, Permission } from '@bookorbit/types';
import { GlobalExceptionFilter } from '../../common/filters/http-exception.filter';
import { PermissionService } from '../../common/services/permission.service';
import type { RequestUser } from '../../common/types/request-user';
import { parseTrustProxy } from '../../common/utils/bootstrap.utils';
import { UserService } from '../user/user.service';
import { KoreaderAnnotationExchangeService } from './koreader-annotation-exchange.service';
import { KoreaderAuthFailureLimiter } from './koreader-auth-failure-limiter';
import { KoreaderAuthGuard } from './koreader-auth.guard';
import { KoreaderBookmarkExchangeService } from './koreader-bookmark-exchange.service';
import { KoreaderCatalogController } from './koreader-catalog.controller';
import { KoreaderCatalogService } from './koreader-catalog.service';
import { KoreaderController } from './koreader.controller';
import { KoreaderDeliveryController } from './koreader-delivery.controller';
import { KoreaderDeliveryService } from './koreader-delivery.service';
import { KoreaderHashLinkService } from './koreader-hash-link.service';
import { KoreaderPackageService } from './koreader-package.service';
import { KoreaderPluginAnnotationService } from './koreader-plugin-annotation.service';
import { KoreaderPluginController } from './koreader-plugin.controller';
import { KoreaderPluginService } from './koreader-plugin.service';
import { KoreaderRepository } from './koreader.repository';
import { KoreaderService } from './koreader.service';
import { KoreaderStatsService } from './koreader-stats.service';

vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

const VALID_PASSWORD = 'reader-pass-1';
const VALID_MD5 = createHash('md5').update(VALID_PASSWORD).digest('hex');

const ACTIVE_USER: RequestUser = {
  id: 42,
  username: 'alice',
  name: 'Alice',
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
};

describe('KOReader auth rate limiting over Fastify HTTP', () => {
  let app: NestFastifyApplication;
  const mockRepo = {
    findKoreaderUserByUsername: vi.fn(),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [KoreaderController, KoreaderPluginController, KoreaderCatalogController, KoreaderDeliveryController],
      providers: [
        KoreaderAuthFailureLimiter,
        KoreaderAuthGuard,
        { provide: KoreaderRepository, useValue: mockRepo },
        { provide: UserService, useValue: { findByIdWithPermissions: vi.fn().mockResolvedValue(ACTIVE_USER) } },
        { provide: PermissionService, useValue: { userHas: vi.fn().mockReturnValue(true) } },
        { provide: KoreaderService, useValue: { getProgress: vi.fn().mockResolvedValue({}), saveProgress: vi.fn().mockResolvedValue({}) } },
        { provide: KoreaderHashLinkService, useValue: {} },
        { provide: KoreaderPackageService, useValue: {} },
        { provide: KoreaderPluginService, useValue: { matchCheck: vi.fn().mockResolvedValue({ matched: [] }) } },
        { provide: KoreaderStatsService, useValue: {} },
        { provide: KoreaderPluginAnnotationService, useValue: {} },
        { provide: KoreaderAnnotationExchangeService, useValue: {} },
        { provide: KoreaderBookmarkExchangeService, useValue: {} },
        { provide: KoreaderCatalogService, useValue: { getRoot: vi.fn().mockReturnValue({ sections: [] }), streamFile: vi.fn() } },
        { provide: KoreaderDeliveryService, useValue: { getSettings: vi.fn().mockResolvedValue({ readAloudDelivery: null }) } },
      ],
    }).compile();

    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter({ logger: false, trustProxy: parseTrustProxy(undefined) }));
    app.setGlobalPrefix('api/v1');
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    mockRepo.findKoreaderUserByUsername.mockReset();
    mockRepo.findKoreaderUserByUsername.mockImplementation((username: string) => {
      if (username === 'alice') {
        return Promise.resolve({ userId: 42, username: 'alice', passwordHash: 'bcrypt-hash', passwordMd5: VALID_MD5, syncEnabled: true });
      }
      if (username === 'paused') {
        return Promise.resolve({ userId: 43, username: 'paused', passwordHash: 'bcrypt-hash', passwordMd5: VALID_MD5, syncEnabled: false });
      }
      return Promise.resolve(null);
    });
  });

  it('shares the failure counter across kosync, plugin, catalog, and delivery routes and returns 429 with Retry-After', async () => {
    const clientIp = '198.51.100.11';
    const headers = { 'x-auth-user': 'alice', 'x-auth-key': 'wrong-key', 'x-forwarded-for': clientIp };
    const attempts = [
      { method: 'GET' as const, url: '/api/v1/koreader/users/auth' },
      { method: 'GET' as const, url: '/api/v1/koreader/syncs/progress/doc-hash' },
      { method: 'POST' as const, url: '/api/v1/koreader/plugin/match-check' },
      { method: 'GET' as const, url: '/api/v1/koreader/plugin/catalog/root' },
      { method: 'GET' as const, url: '/api/v1/koreader/plugin/delivery-settings/dev-1' },
    ];

    for (const attempt of attempts) {
      const response = await app.inject({ ...attempt, headers, remoteAddress: '127.0.0.1' });
      expect(response.statusCode).toBe(401);
    }

    const blocked = await app.inject({
      method: 'GET',
      url: '/api/v1/koreader/plugin/catalog/files/1/download',
      headers,
      remoteAddress: '127.0.0.1',
    });
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(blocked.json()).toMatchObject({
      statusCode: 429,
      message: 'Too many failed KOReader authentication attempts',
      retryAfterSeconds: expect.any(Number),
    });
  });

  it('isolates clients behind a trusted proxy using X-Forwarded-For', async () => {
    for (let i = 0; i < 5; i++) {
      const failed = await app.inject({
        method: 'GET',
        url: '/api/v1/koreader/users/auth',
        headers: { 'x-auth-user': 'alice', 'x-auth-key': 'wrong-key', 'x-forwarded-for': '198.51.100.21' },
        remoteAddress: '127.0.0.1',
      });
      expect(failed.statusCode).toBe(401);
    }

    const blockedReader = await app.inject({
      method: 'GET',
      url: '/api/v1/koreader/users/auth',
      headers: { 'x-auth-user': 'alice', 'x-auth-key': VALID_MD5, 'x-forwarded-for': '198.51.100.21' },
      remoteAddress: '127.0.0.1',
    });
    expect(blockedReader.statusCode).toBe(429);

    const otherReader = await app.inject({
      method: 'GET',
      url: '/api/v1/koreader/users/auth',
      headers: { 'x-auth-user': 'alice', 'x-auth-key': VALID_MD5, 'x-forwarded-for': '198.51.100.22' },
      remoteAddress: '127.0.0.1',
    });
    expect(otherReader.statusCode).toBe(200);
  });

  it('ignores spoofed X-Forwarded-For headers from untrusted remote addresses', async () => {
    const untrustedPeer = '203.0.113.55';
    for (let i = 0; i < 5; i++) {
      const failed = await app.inject({
        method: 'GET',
        url: '/api/v1/koreader/users/auth',
        headers: { 'x-auth-user': 'alice', 'x-auth-key': 'wrong-key', 'x-forwarded-for': `198.51.100.${100 + i}` },
        remoteAddress: untrustedPeer,
      });
      expect(failed.statusCode).toBe(401);
    }

    const sixth = await app.inject({
      method: 'GET',
      url: '/api/v1/koreader/users/auth',
      headers: { 'x-auth-user': 'alice', 'x-auth-key': 'wrong-key', 'x-forwarded-for': '198.51.100.250' },
      remoteAddress: untrustedPeer,
    });
    expect(sixth.statusCode).toBe(429);
  });

  it('does not throttle bursts of valid authenticated plugin requests', async () => {
    for (let i = 0; i < 25; i++) {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/koreader/plugin/catalog/root',
        headers: { 'x-auth-user': 'alice', 'x-auth-key': VALID_MD5, 'x-forwarded-for': '198.51.100.30' },
        remoteAddress: '127.0.0.1',
      });
      expect(response.statusCode).toBe(200);
    }
  });

  it('answers unknown, active, and sync-disabled usernames identically on wrong passwords', async () => {
    const responses = await Promise.all([
      app.inject({
        method: 'GET',
        url: '/api/v1/koreader/users/auth',
        headers: { 'x-auth-user': 'nobody', 'x-auth-key': 'wrong-key', 'x-forwarded-for': '198.51.100.40' },
        remoteAddress: '127.0.0.1',
      }),
      app.inject({
        method: 'GET',
        url: '/api/v1/koreader/users/auth',
        headers: { 'x-auth-user': 'alice', 'x-auth-key': 'wrong-key', 'x-forwarded-for': '198.51.100.41' },
        remoteAddress: '127.0.0.1',
      }),
      app.inject({
        method: 'GET',
        url: '/api/v1/koreader/users/auth',
        headers: { 'x-auth-user': 'paused', 'x-auth-key': 'wrong-key', 'x-forwarded-for': '198.51.100.42' },
        remoteAddress: '127.0.0.1',
      }),
    ]);

    for (const response of responses) {
      expect(response.statusCode).toBe(401);
      expect(response.json()).toMatchObject({ statusCode: 401, message: 'Invalid credentials' });
    }

    const validPaused = await app.inject({
      method: 'GET',
      url: '/api/v1/koreader/users/auth',
      headers: { 'x-auth-user': 'paused', 'x-auth-key': VALID_MD5, 'x-forwarded-for': '198.51.100.43' },
      remoteAddress: '127.0.0.1',
    });
    expect(validPaused.statusCode).toBe(403);
    expect(validPaused.json()).toMatchObject({ statusCode: 403, message: 'Sync is disabled' });
  });
});
