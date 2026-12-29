import fastifyCookie from '@fastify/cookie';
import { Controller, Get, Post, Res, type ExecutionContext } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import type { FastifyReply } from 'fastify';

import { authConfig } from '../../config/config';
import { issueDemoGrant } from '../utils/public-demo';
import { MagicLinkTurnstileService } from '../../modules/auth/magic-link-turnstile.service';
import { PublicDemoGuard } from './public-demo.guard';

const config = {
  publicDemo: true,
  jwtSecret: 'demo-test-signing-key',
  magicLinkTurnstileSiteKey: 'site',
  magicLinkTurnstileSecretKey: 'secret',
  magicLinkTurnstileHostname: 'demo.example.org',
};
const session = { id: 8, authenticationMethod: 'magic_link', provisioningMethod: 'shared', credential: { kind: 'session', sessionId: 13 } };

@Controller()
class DemoFixture {
  constructor(private readonly verifier: MagicLinkTurnstileService) {}

  @Post('api/v1/auth/magic-links/login')
  async login(@Res({ passthrough: true }) reply: FastifyReply) {
    await this.verifier.verify('test-response');
    issueDemoGrant(reply, config, session.id, session.credential.sessionId);
    return {};
  }

  @Get([
    'api/v1/health',
    'api/v1/books/:id',
    'api/v1/books/:id/thumbnail',
    'api/v1/books/files/:fileId/serve',
    'api/v1/books/files/:fileId/download',
    'api/v1/epub/:bookId/file/*',
    'api/v1/cbz/files/:fileId/pages/:pageIndex',
    'api/v1/audiobooks/:bookId/assets/:assetId/content',
    'api/v1/opds/:bookId/download',
    'api/v1/watch-downloads/files/:id',
    'api/kobo/:device/v1/books/:bookId/download',
    'api/v1/future',
  ])
  read() {
    return { ok: true };
  }

  @Post(['api/v1/libraries/:id/books', 'api/v1/auth/login', 'api/v1/books/export', 'api/v1/auth/register'])
  query() {
    return { ok: true };
  }
}

describe('Public demo policy with Fastify route matching', () => {
  let app: NestFastifyApplication;
  let cookie: string;
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [DemoFixture],
      providers: [{ provide: authConfig.KEY, useValue: config }, MagicLinkTurnstileService, { provide: APP_GUARD, useClass: PublicDemoGuard }],
    }).compile();
    app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter(), { logger: false });
    await app.register(fastifyCookie as never);
    app
      .getHttpAdapter()
      .getInstance()
      .addHook('onRequest', (req: { headers: Record<string, string>; user?: unknown }, _reply: unknown, done: () => void) => {
        const identity = req.headers['test-identity'];
        if (identity !== 'none') {
          req.user = {
            ...session,
            isSuperuser: identity === 'admin',
            provisioningMethod: identity === 'admin' || identity === 'local' ? 'local' : 'shared',
            id: identity === 'other-user' ? 9 : 8,
            authenticationMethod: identity === 'password' ? 'password' : 'magic_link',
            credential: { kind: identity === 'key' ? 'api_key' : 'session', sessionId: identity === 'other-session' ? 42 : 13 },
          };
        }
        done();
      });
    await app.init();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(Response.json({ success: true, action: 'magic_link_login', hostname: config.magicLinkTurnstileHostname })),
    );
    try {
      const login = await app.inject({ method: 'POST', url: '/api/v1/auth/magic-links/login' });
      expect(login.statusCode).toBe(201);
      const header = String(login.headers['set-cookie']);
      expect(header).toMatch(/__Host-bookorbit-demo=.*HttpOnly.*Secure.*SameSite=Strict/i);
      cookie = header.split(';')[0];
    } finally {
      vi.unstubAllGlobals();
    }
  });
  afterAll(async () => {
    await app?.close();
  });

  it('keeps health public and permits verified catalog reads and queries', async () => {
    expect((await app.inject({ url: '/api/v1/health' })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/v1/books/7?view=details', headers: { cookie } })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/v1/books/7/thumbnail', headers: { cookie } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/v1/libraries/2/books', headers: { cookie } })).statusCode).toBe(201);
  });

  it.each(['key', 'password', 'other-user', 'other-session'])('rejects a demo visitor on %s even with a signed grant', async (identity) => {
    expect((await app.inject({ url: '/api/v1/books/7', headers: { cookie, 'test-identity': identity } })).statusCode).toBe(401);
  });

  it.each(['admin', 'local'])('leaves the %s account its normal access, downloads and devices included', async (identity) => {
    for (const url of ['/api/v1/books/7', '/api/v1/books/files/8/download', '/api/v1/future', '/api/kobo/device/v1/books/3/download']) {
      expect((await app.inject({ url, headers: { 'test-identity': identity } })).statusCode, url).toBe(200);
    }
  });

  it('passes anonymous requests on to sign-in and to the authentication each route does', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { 'test-identity': 'none' } })).statusCode).toBe(201);
    expect((await app.inject({ url: '/api/v1/books/7', headers: { 'test-identity': 'none' } })).statusCode).toBe(200);
  });

  it('rejects missing, changed and expired grants', async () => {
    for (const value of ['', cookie + 'x']) expect((await app.inject({ url: '/api/v1/books/7', headers: { cookie: value } })).statusCode).toBe(401);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 7_201_000);
    try {
      expect((await app.inject({ url: '/api/v1/books/7', headers: { cookie } })).statusCode).toBe(401);
    } finally {
      clock.mockRestore();
    }
  });

  it.each(['books/files/8/serve', 'epub/7/file/OEBPS/chapter.xhtml', 'cbz/files/8/pages/1', 'audiobooks/7/assets/2/content'])(
    'streams %s to the readers and the player',
    async (path) => {
      for (const method of ['GET', 'HEAD'] as const) {
        expect((await app.inject({ method, url: '/api/v1/' + path, headers: { cookie, range: 'bytes=0-63' } })).statusCode).toBe(200);
      }
    },
  );

  it.each(['books/files/8/download', 'watch-downloads/files/8', 'opds/7/download', 'future'])(
    'refuses full and partial responses from %s',
    async (path) => {
      for (const method of ['GET', 'HEAD'] as const) {
        const result = await app.inject({ method, url: '/api/v1/' + path, headers: { cookie, range: 'bytes=0-63' } });
        expect(result.statusCode).toBe(403);
        expect(result.headers['content-range']).toBeUndefined();
      }
    },
  );

  it('keeps a demo visitor off sign-in, export and device routes', async () => {
    for (const path of ['auth/login', 'auth/register', 'books/export']) {
      expect((await app.inject({ method: 'POST', url: '/api/v1/' + path, headers: { cookie } })).statusCode).toBe(403);
    }
    expect((await app.inject({ url: '/api/kobo/device/v1/books/3/download', headers: { cookie } })).statusCode).toBe(403);
  });

  it('does not restrict normal installs or the magic-link scope', () => {
    const guard = new PublicDemoGuard({ ...config, publicDemo: false } as never);
    expect(guard.canActivate({} as ExecutionContext)).toBe(true);
  });
});
