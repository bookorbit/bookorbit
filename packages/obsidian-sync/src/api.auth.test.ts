import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { BookOrbitClient } from './api.js';

interface MockState {
  loginCount: number;
  refreshCount: number;
  currentAccess: string | null;
  currentRefresh: string | null;
  rejectNextRefresh: boolean;
  nextRefreshStatus: number | null;
}

const state: MockState = {
  loginCount: 0,
  refreshCount: 0,
  currentAccess: null,
  currentRefresh: null,
  rejectNextRefresh: false,
  nextRefreshStatus: null,
};

function creds(accessToken: string, refreshToken: string, accessExpiresMs: number) {
  return {
    accessToken,
    accessTokenExpiresAt: new Date(Date.now() + accessExpiresMs).toISOString(),
    refreshToken,
    refreshTokenExpiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    sessionId: 1,
  };
}

let server: Server;
let baseUrl: string;
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const send = (code: number, body: unknown) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const readBody = () =>
      new Promise<unknown>((resolve) => {
        let raw = '';
        req.on('data', (c) => (raw += c));
        req.on('end', () => resolve(raw ? JSON.parse(raw) : {}));
      });

    void (async () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const isAuthorized = req.headers.authorization === `Bearer ${state.currentAccess}` || req.headers.authorization === 'Bearer bok_test';

      if (req.method === 'POST' && url.pathname === '/api/v1/auth/login') {
        state.loginCount += 1;
        state.currentAccess = 'access-1';
        state.currentRefresh = 'refresh-1';
        // Access token issued already expired so the next process must refresh.
        send(200, { ...creds('access-1', 'refresh-1', -1000), user: {} });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/v1/auth/refresh') {
        const body = (await readBody()) as Record<string, unknown>;
        if (state.nextRefreshStatus !== null) {
          const status = state.nextRefreshStatus;
          state.nextRefreshStatus = null;
          send(status, { message: 'temporary failure' });
          return;
        }
        if (state.rejectNextRefresh || body.refreshToken !== state.currentRefresh) {
          state.rejectNextRefresh = false;
          send(401, { message: 'Unauthorized' });
          return;
        }
        state.refreshCount += 1;
        state.currentAccess = 'access-2';
        state.currentRefresh = 'refresh-2';
        send(200, creds('access-2', 'refresh-2', 15 * 60 * 1000));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/v1/annotations') {
        if (!isAuthorized) {
          send(401, { message: 'Unauthorized' });
          return;
        }
        send(200, {
          items: [],
          total: 0,
          page: 1,
          pageSize: 100,
          stats: { books: 0, withNotes: 0, originBreakdown: [] },
        });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/v1/books/10') {
        if (!isAuthorized) {
          send(401, { message: 'Unauthorized' });
          return;
        }
        send(200, { id: 10 });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/v1/books/41') {
        if (!isAuthorized) {
          send(401, { message: 'Unauthorized' });
          return;
        }
        send(404, {
          statusCode: 404,
          message: 'Book was merged into another book',
          errorCode: 'BOOK_MERGED',
          errorMeta: { targetBookId: 42 },
        });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/v1/books/999') {
        if (!isAuthorized) {
          send(401, { message: 'Unauthorized' });
          return;
        }
        send(404, { statusCode: 404, message: 'Book 999 not found' });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/v1/books/42/annotations') {
        if (!isAuthorized) {
          send(401, { message: 'Unauthorized' });
          return;
        }
        send(200, { items: [], total: 3, page: 1, pageSize: 1, stats: {} });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/control') {
        const body = (await readBody()) as Record<string, unknown>;
        if (body.rejectNextRefresh) state.rejectNextRefresh = true;
        if (typeof body.nextRefreshStatus === 'number') state.nextRefreshStatus = body.nextRefreshStatus;
        send(200, { ok: true });
        return;
      }
      send(404, { message: 'not found' });
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('refresh-token reuse flow', () => {
  it('logs in once, then refreshes and reuses across client instances', async () => {
    const dir = makeTempDir('bo-auth-test-');
    const sessionFile = join(dir, 'session.json');
    const list = () => new BookOrbitClient(baseUrl, 'u', 'p', { sessionFile }).listAllAnnotations();

    // First client: fresh login, session persisted at 0600.
    expect(await list()).toEqual([]);
    expect(state.loginCount).toBe(1);
    expect(state.refreshCount).toBe(0);
    expect(readFileSync(sessionFile, 'utf8')).toContain('refresh-1');
    if (process.platform !== 'win32') {
      expect(statSync(sessionFile).mode & 0o777).toBe(0o600);
    }

    // Second client (fresh instance, persisted access token expired): refresh, no login.
    expect(await list()).toEqual([]);
    expect(state.loginCount).toBe(1);
    expect(state.refreshCount).toBe(1);
    expect(readFileSync(sessionFile, 'utf8')).toContain('refresh-2');

    // Third client: valid stored access token is reused without any auth call.
    expect(await list()).toEqual([]);
    expect(state.loginCount).toBe(1);
    expect(state.refreshCount).toBe(1);

    // Fourth client: expired access + revoked refresh falls back to login.
    await fetch(`${baseUrl}/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rejectNextRefresh: true }),
    });
    const stale = JSON.parse(readFileSync(sessionFile, 'utf8'));
    stale.accessTokenExpiresAt = new Date(Date.now() - 60_000).toISOString();
    writeFileSync(sessionFile, JSON.stringify(stale));
    expect(await list()).toEqual([]);
    expect(state.loginCount).toBe(2);
    expect(state.refreshCount).toBe(1);
  });

  it('uses an API key without logging in', async () => {
    const before = { login: state.loginCount, refresh: state.refreshCount };
    const client = new BookOrbitClient(baseUrl, '', '', { apiKey: 'bok_test' });
    expect(await client.listAllAnnotations()).toEqual([]);
    expect(state.loginCount).toBe(before.login);
    expect(state.refreshCount).toBe(before.refresh);
  });

  it('does not replace a session when refresh fails transiently', async () => {
    const dir = makeTempDir('bo-auth-transient-');
    const sessionFile = join(dir, 'session.json');
    writeFileSync(
      sessionFile,
      JSON.stringify({
        accessToken: 'expired',
        accessTokenExpiresAt: new Date(Date.now() - 60_000).toISOString(),
        refreshToken: 'refresh-transient',
        refreshTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        sessionId: 1,
        serverUrl: `${baseUrl}/api/v1`,
        username: 'u',
      }),
    );
    await fetch(`${baseUrl}/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nextRefreshStatus: 503 }),
    });

    const before = state.loginCount;
    const client = new BookOrbitClient(baseUrl, 'u', 'p', { sessionFile });
    await expect(client.listAllAnnotations()).rejects.toThrow('Refresh failed (503)');
    expect(state.loginCount).toBe(before);
  });
});

describe('book resolution and annotation counts', () => {
  it('resolves active, merged, and missing books and reads annotation totals', async () => {
    const client = new BookOrbitClient(baseUrl, '', '', { apiKey: 'bok_test' });
    await expect(client.resolveBookId(10)).resolves.toBe(10);
    await expect(client.resolveBookId(41)).resolves.toBe(42);
    await expect(client.resolveBookId(999)).resolves.toBeNull();
    await expect(client.getBookAnnotationCount(42)).resolves.toBe(3);
  });
});
