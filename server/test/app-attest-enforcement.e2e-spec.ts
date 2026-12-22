import { randomBytes } from 'node:crypto';

import { GUARDS_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import type { CreatedApiKey } from '@bookorbit/types';

import { AppAttestGuard } from '../src/modules/app-attest/app-attest.guard';
import { androidAttestClientData, appAttestBodySha256 } from '../src/modules/app-attest/app-attest.service';
import { androidAssertion, androidChain } from '../src/modules/app-attest/test-fixtures/android-attestation-test-helpers';
import { closeE2EContext, createE2EContext, type E2EContext } from './e2e/app-harness';

const TIMEOUT = 120_000;
const ID = '0b6c1f0e-8d3a-4c43-9f0f-2a5f2f1d7c11';

/**
 * Every route only the mobile apps call. Adding or removing one means changing `AppAttestPolicy` in
 * the iOS app and `AttestedRoutes` in the Android app in the same release: a route an app does not
 * sign is refused, and a signed route the server does not guard gains nothing.
 */
const GUARDED_ROUTES: Array<[method: string, path: string]> = [
  ['GET', '/notebook/entries'],
  ['GET', '/notebook/overview'],
  ['GET', '/notebook/books'],
  ['GET', '/notebook/review'],
  ['GET', '/notebook/on-this-day'],
  ['POST', '/dashboard/refresh'],
  ['GET', '/dashboard/widgets/reading-goal'],
  ['GET', '/dashboard/widgets/currently-reading'],
  ['GET', '/dashboard/widgets/reading-streak'],
  ['GET', '/dashboard/widgets/highlight-of-the-day'],
  ['GET', '/dashboard/widgets/highlights'],
  ['GET', '/dashboard/widgets/monthly-challenge'],
  ['GET', '/dashboard/widgets/year-projection'],
  ['GET', '/dashboard/widgets/reading-rhythm'],
  ['GET', '/user-statistics/activity-overview'],
  ['GET', '/user-statistics/activity-calendar/2026'],
  ['GET', '/user-statistics/activity-days/2026-11-05'],
  ['GET', '/user-statistics/activity-details/session-patterns'],
  ['GET', '/user-statistics/activity-details/completion-speed'],
  ['GET', '/user-statistics/activity-details/genre-time'],
  ['GET', '/user-statistics/activity-details/pace'],
  ['GET', '/smart-scopes/1/books'],
  ['GET', '/books/1/journal'],
  ['POST', '/books/1/journal'],
  ['PATCH', `/books/1/journal/${ID}`],
  ['DELETE', `/books/1/journal/${ID}`],
  ['POST', `/books/1/journal/${ID}/restore`],
  ['DELETE', `/books/1/journal/${ID}/permanent`],
  ['GET', '/user-preferences/annotation-colors'],
  ['PUT', '/user-preferences/annotation-colors'],
  ['POST', '/achievements/celebrations/claim'],
  ['POST', `/achievements/celebrations/${ID}/acknowledge`],
  ['POST', '/tts/synthesize/captioned'],
  ['POST', '/watch-downloads'],
  ['POST', '/watch-downloads/media-overlay'],
  ['POST', '/mobile/books/files/1/locate-text'],
  ['GET', '/mobile/year-review/2026'],
  ['POST', '/mobile/visual-match'],
  ['POST', '/mobile/shelf-match'],
  ['GET', '/mobile/books/1/story-edits'],
  ['PUT', `/mobile/books/1/story-edits/${ID}`],
  ['GET', '/mobile/books/files/1/story-guide?format=1'],
  ['GET', '/mobile/books/files/1/story-guide/fixes'],
  ['PUT', `/mobile/books/files/1/story-guide/fixes/${ID}`],
  ['POST', '/mobile/vision-scan'],
  ['POST', '/mobile/reading-help'],
];

/**
 * Guarded routes that also accept a request with no assertion outside production. The status
 * shows that each valid request reached its handler.
 */
const UNSIGNED_OUTSIDE_PRODUCTION: Array<[method: string, path: string, body: object | undefined, status: number]> = [
  ['POST', '/mobile/vision-scan', { kind: 'cover', image: 'AAAA' }, 400],
  ['POST', '/mobile/reading-help', { kind: 'recap-note', fileId: 1, language: 'en', passages: ['He came in.', 'She left.'] }, 400],
];

const UNGUARDED_ROUTES: Array<[method: string, path: string]> = [
  ['GET', '/dashboard/widgets/library-overview'],
  ['GET', '/search?q=dune'],
  ['GET', '/notebook/trash'],
  ['GET', '/reading-history/summary'],
];

/**
 * Upload sessions, which the web client uses for large files. The apps keep signing them: an older
 * server still guards them.
 */
const SHARED_UPLOAD_ROUTES: Array<[method: string, path: string]> = [
  ['GET', '/uploads/capabilities'],
  ['POST', '/uploads'],
  ['GET', `/uploads/${ID}`],
  ['POST', `/uploads/${ID}/chunks`],
  ['POST', `/uploads/${ID}/complete`],
  ['DELETE', `/uploads/${ID}`],
];

const THIRD_PARTY_PROGRESS_ROUTES: Array<[method: string, path: string]> = [
  ['GET', '/books/files/1/progress'],
  ['POST', '/books/files/1/progress'],
  ['DELETE', '/books/files/1/progress'],
];

const STORY_GUIDE_SESSION_ROUTES: Array<[method: string, path: string]> = [
  ['GET', '/books/1/story-guide'],
  ['POST', '/books/1/story-guide'],
  ['DELETE', '/books/1/story-guide'],
  ['POST', '/books/1/story-guide/retry'],
  ['POST', '/books/1/story-guide/cancel'],
  ['POST', '/books/1/story-guide/match'],
  ['POST', '/books/generation/story-guides'],
  ['POST', '/books/generation/story-guides/preview'],
  ['GET', '/ai/jobs'],
  ['POST', '/ai/jobs/actions'],
  ['GET', '/jobs'],
  ['GET', '/jobs/summary'],
  ['POST', '/jobs/actions'],
  ['GET', '/admin/ai/features/story-guides'],
  ['GET', '/admin/ai/features/story-guides/guides'],
  ['GET', '/admin/ai/features/story-guides/history'],
  ['POST', '/admin/ai/features/story-guides/delete-all'],
  ['GET', '/admin/ai/features/story-guides/speeds'],
  ['POST', '/admin/ai/features/story-guides/speeds/reset'],
];

describe('App Attest enforcement (e2e)', { timeout: TIMEOUT }, () => {
  let ctx: E2EContext;

  beforeAll(async () => {
    // A production server: every guarded route refuses a request with no assertion.
    ctx = await createE2EContext({ isolateAppData: true, realAppAttest: true, appAttestNodeEnv: 'production' });
  });

  afterAll(async () => {
    await closeE2EContext(ctx);
  });

  function send(method: string, path: string, headers: Record<string, string> = { authorization: `Bearer ${ctx.adminToken}` }) {
    const hasBody = method !== 'GET' && method !== 'DELETE';
    return ctx.app.inject({
      method: method as 'GET',
      url: `/api/v1${path}`,
      headers: { ...(hasBody ? { 'content-type': 'application/json' } : {}), ...headers },
      ...(hasBody ? { payload: '{}' } : {}),
    });
  }

  it.each([
    ['GET', '/books/1/story-guide/export'],
    ['GET', '/books/1/story-guide/file'],
    ['POST', '/books/1/story-guide/previous/restore'],
    ['POST', '/story-guides/export/preview'],
    ['POST', '/story-guides/export'],
    ['GET', '/story-guides/imports'],
    ['POST', '/story-guides/imports'],
  ])('has no story guide transfer route for %s %s', async (method, path) => {
    const response = await send(method, path);
    expect(response.statusCode).toBe(404);
    expect(response.json<{ message: string }>().message).toBe(`Cannot ${method} /api/v1${path}`);
  });

  it('refuses every guarded route that carries no assertion', async () => {
    const failures: string[] = [];
    for (const [method, path] of GUARDED_ROUTES) {
      const response = await send(method, path);
      const errorCode = (response.json() as { errorCode?: string }).errorCode;
      if (response.statusCode !== 403 || errorCode !== 'APP_ATTEST_REQUIRED')
        failures.push(`${method} ${path} -> ${response.statusCode} ${errorCode}`);
    }
    expect(failures).toEqual([]);
  });

  it('refuses a typed question that carries no assertion, as every reading help request', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mobile/reading-help',
      headers: { authorization: `Bearer ${ctx.adminToken}`, 'content-type': 'application/json' },
      payload: { kind: 'question', fileId: 1, language: 'en', question: 'Why?', passages: ['He came in.'] },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json<{ errorCode?: string }>().errorCode).toBe('APP_ATTEST_REQUIRED');
  });

  it('refuses a forged assertion on every guarded route', async () => {
    const forged = {
      authorization: `Bearer ${ctx.adminToken}`,
      'x-bookorbit-attest-key': 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      'x-bookorbit-attest-assertion': 'AAAA',
      'x-bookorbit-attest-time': String(Date.now()),
    };
    const failures: string[] = [];
    for (const [method, path] of GUARDED_ROUTES) {
      const response = await send(method, path, forged);
      const errorCode = (response.json() as { errorCode?: string }).errorCode;
      if (response.statusCode !== 403 || errorCode !== 'APP_ATTEST_KEY_UNKNOWN')
        failures.push(`${method} ${path} -> ${response.statusCode} ${errorCode}`);
    }
    expect(failures).toEqual([]);
  });

  it('refuses an unrestricted API key on attested routes, attestation registration and Story Guide controls', async () => {
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/api-keys',
      headers: { authorization: `Bearer ${ctx.adminToken}` },
      payload: { name: 'App Attest enforcement', access: 'write', admin: true },
    });
    expect(created.statusCode).toBe(201);
    const { token } = created.json<CreatedApiKey>();
    const failures: string[] = [];

    for (const [header, value] of [
      ['x-api-key', token],
      ['authorization', `Bearer ${token}`],
    ]) {
      const headers = { [header]: value };
      const me = await send('GET', '/auth/me', headers);
      expect(me.statusCode).toBe(200);
      expect(me.json()).toMatchObject({ authenticationMethod: 'api_key', isSuperuser: true });

      const routes = [
        ...GUARDED_ROUTES,
        ...STORY_GUIDE_SESSION_ROUTES,
        ['POST', '/app-attest/challenges'],
        ['POST', '/app-attest/keys'],
        ['POST', '/app-attest/android-keys'],
      ];
      for (const [method, path] of routes) {
        const response = await send(method, path, headers);
        const errorCode = response.json<{ errorCode?: string }>().errorCode;
        if (response.statusCode !== 403 || errorCode !== 'API_KEY_ROUTE_FORBIDDEN')
          failures.push(`${header} ${method} ${path} -> ${response.statusCode} ${errorCode}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('leaves the routes the web client shares open', async () => {
    for (const [method, path] of UNGUARDED_ROUTES) {
      expect((await send(method, path)).statusCode, `${method} ${path}`).toBe(200);
    }
  });

  it('leaves upload sessions open to the web client', async () => {
    for (const [method, path] of SHARED_UPLOAD_ROUTES) {
      const response = await send(method, path);
      const errorCode = (response.json() as { errorCode?: string }).errorCode ?? '';
      expect({ method, path, appAttest: errorCode.startsWith('APP_ATTEST') }).toEqual({ method, path, appAttest: false });
    }
  });

  it('leaves per-file progress routes open to third-party clients', async () => {
    for (const [method, path] of THIRD_PARTY_PROGRESS_ROUTES) {
      expect((await send(method, path)).statusCode, `${method} ${path}`).not.toBe(403);
    }
  });

  it('guards exactly the routes listed here', () => {
    let guarded = 0;
    for (const module of ctx.app.get(ModulesContainer).values()) {
      for (const wrapper of module.controllers.values()) {
        const prototype = wrapper.metatype?.prototype as Record<string, unknown> | undefined;
        if (!prototype || !wrapper.metatype) continue;
        const classGuarded = hasAppAttestGuard(Reflect.getMetadata(GUARDS_METADATA, wrapper.metatype));
        for (const name of Object.getOwnPropertyNames(prototype)) {
          const handler = prototype[name];
          if (typeof handler !== 'function' || Reflect.getMetadata(METHOD_METADATA, handler) === undefined) continue;
          if (classGuarded || hasAppAttestGuard(Reflect.getMetadata(GUARDS_METADATA, handler))) guarded++;
        }
      }
    }
    expect(guarded).toBe(GUARDED_ROUTES.length);
  });
});

describe('App Attest turned off on a production server (e2e)', { timeout: TIMEOUT }, () => {
  let ctx: E2EContext;

  beforeAll(async () => {
    ctx = await createE2EContext({ isolateAppData: true, realAppAttest: true, appAttestNodeEnv: 'production', appAttestEnabled: false });
  });

  afterAll(async () => {
    await closeE2EContext(ctx);
  });

  function send(method: string, path: string, headers: Record<string, string>) {
    const hasBody = method !== 'GET' && method !== 'DELETE';
    return ctx.app.inject({
      method: method as 'GET',
      url: `/api/v1${path}`,
      headers: { ...(hasBody ? { 'content-type': 'application/json' } : {}), ...headers },
      ...(hasBody ? { payload: '{}' } : {}),
    });
  }

  it('lets a signed-in user past the check on every guarded route, with or without an assertion', async () => {
    const signedIn = { authorization: `Bearer ${ctx.adminToken}` };
    const unverifiable = { ...signedIn, 'x-bookorbit-attest-key': 'AAAA', 'x-bookorbit-attest-assertion': 'AAAA', 'x-bookorbit-attest-time': '0' };
    const failures: string[] = [];
    for (const [method, path] of GUARDED_ROUTES) {
      for (const headers of [signedIn, unverifiable]) {
        const response = await send(method, path, headers);
        if (response.statusCode === 401 || response.statusCode === 403 || response.body.includes('APP_ATTEST_'))
          failures.push(`${method} ${path} -> ${response.statusCode} ${response.body.slice(0, 200)}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('still refuses a signed-out request on every guarded route', async () => {
    const failures: string[] = [];
    for (const [method, path] of GUARDED_ROUTES) {
      const response = await send(method, path, {});
      if (response.statusCode !== 401) failures.push(`${method} ${path} -> ${response.statusCode}`);
    }
    expect(failures).toEqual([]);
  });
});

describe('App Attest enforcement outside production (e2e)', { timeout: TIMEOUT }, () => {
  let ctx: E2EContext;

  beforeAll(async () => {
    ctx = await createE2EContext({ isolateAppData: true, realAppAttest: true, appAttestNodeEnv: 'development' });
  });

  afterAll(async () => {
    await closeE2EContext(ctx);
  });

  function send(method: string, path: string, body?: object, headers: Record<string, string> = {}) {
    return ctx.app.inject({
      method: method as 'GET',
      url: `/api/v1${path}`,
      headers: { authorization: `Bearer ${ctx.adminToken}`, ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
      ...(body ? { payload: body } : {}),
    });
  }

  it('accepts an unsigned request on the routes marked for it, and still verifies a signed one', async () => {
    for (const [method, path, body, status] of UNSIGNED_OUTSIDE_PRODUCTION) {
      const unsigned = await send(method, path, body);
      expect({ method, path, status: unsigned.statusCode }).toEqual({ method, path, status });
      const forged = await send(method, path, body, {
        'x-bookorbit-attest-key': 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
        'x-bookorbit-attest-assertion': 'AAAA',
        'x-bookorbit-attest-time': String(Date.now()),
      });
      expect(forged.statusCode).toBe(403);
      expect((forged.json() as { errorCode?: string }).errorCode).toBe('APP_ATTEST_KEY_UNKNOWN');
    }
  });

  it('still refuses an unsigned request on every other guarded route', async () => {
    const marked = new Set(UNSIGNED_OUTSIDE_PRODUCTION.map(([method, path]) => `${method} ${path}`));
    const failures: string[] = [];
    for (const [method, path] of GUARDED_ROUTES) {
      if (marked.has(`${method} ${path}`)) continue;
      const hasBody = method !== 'GET' && method !== 'DELETE';
      const response = await ctx.app.inject({
        method: method as 'GET',
        url: `/api/v1${path}`,
        headers: { authorization: `Bearer ${ctx.adminToken}`, ...(hasBody ? { 'content-type': 'application/json' } : {}) },
        ...(hasBody ? { payload: '{}' } : {}),
      });
      const errorCode = (response.json() as { errorCode?: string }).errorCode;
      if (response.statusCode !== 403 || errorCode !== 'APP_ATTEST_REQUIRED')
        failures.push(`${method} ${path} -> ${response.statusCode} ${errorCode}`);
    }
    expect(failures).toEqual([]);
  });

  it('accepts a registered Android key on a guarded route, once per nonce', async () => {
    const challenge = (
      await ctx.app.inject({ method: 'POST', url: '/api/v1/app-attest/challenges', headers: { authorization: `Bearer ${ctx.adminToken}` } })
    ).json() as {
      challenge: string;
    };
    // A server outside production takes the debug build's software attestation, as the emulator makes it.
    const chain = androidChain({
      challenge: Buffer.from(challenge.challenge),
      packageName: 'app.bookorbit.reader.debug',
      securityLevel: 0,
      softwareOnly: true,
    });
    const registration = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/app-attest/android-keys',
      headers: { authorization: `Bearer ${ctx.adminToken}`, 'content-type': 'application/json' },
      payload: { keyId: chain.keyId, certificateChain: chain.chain.map((der) => der.toString('base64')), challenge: challenge.challenge },
    });
    expect(registration.statusCode).toBe(201);
    expect(registration.json()).toEqual({ keyId: chain.keyId, environment: 'development' });

    const timestamp = String(Date.now());
    function assertionHeaders(method: string, path: string, body?: object) {
      const nonce = randomBytes(16).toString('base64url');
      const clientData = androidAttestClientData(
        method,
        `/api/v1${path}`,
        timestamp,
        appAttestBodySha256(Buffer.from(body ? JSON.stringify(body) : '')),
        nonce,
      );
      return {
        'x-bookorbit-attest-key': chain.keyId,
        'x-bookorbit-attest-assertion': androidAssertion(clientData, chain.leafKey).toString('base64'),
        'x-bookorbit-attest-time': timestamp,
        'x-bookorbit-attest-nonce': nonce,
      };
    }

    const path = '/notebook/overview';
    const headers = assertionHeaders('GET', path);

    expect((await send('GET', path, undefined, headers)).statusCode).toBe(200);
    const replay = await send('GET', path, undefined, headers);
    expect(replay.statusCode).toBe(403);
    expect((replay.json() as { errorCode?: string }).errorCode).toBe('APP_ATTEST_INVALID');

    for (const [method, guidePath] of GUARDED_ROUTES.filter(([, route]) => route.includes('/story-guide'))) {
      const body =
        method === 'PUT' ? { kind: 'hide', target: { key: 'tom', names: [] }, data: {}, updatedAt: '2026-11-10T10:00:00.000Z' } : undefined;
      const response = await send(method, guidePath, body, assertionHeaders(method, guidePath, body));
      expect(response.statusCode, `${method} ${guidePath}`).toBe(403);
      expect(response.json()).toMatchObject({ errorCode: 'APP_ATTEST_INVALID' });
    }
  });
});

function hasAppAttestGuard(guards: unknown): boolean {
  return Array.isArray(guards) && guards.some((guard) => guard === AppAttestGuard || guard?.constructor === AppAttestGuard);
}
