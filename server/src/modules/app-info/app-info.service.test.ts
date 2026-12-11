import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SERVER_FEATURES } from '@bookorbit/types';

import { AI_SETTING_KEYS } from '../../common/constants/app-settings.constants';
import { AiSettingsService } from '../ai/ai-settings.service';
import { AppSettingsService } from '../app-settings/app-settings.service';
import { GITHUB_RELEASES_API, UPDATE_CHECK_INTERVAL_MS, UPDATE_CHECK_MAX_RESPONSE_BYTES, UPDATE_CHECK_TIMEOUT_MS } from './app-info.constants';
import { AppInfoService } from './app-info.service';
import { ServerIdentityService } from '../server-identity/server-identity.service';
import type { ReadingHelpService } from '../reading-help/reading-help.service';
import type { StoryGuidesService } from '../story-guides/story-guides.service';
import type { VisionScanService } from '../vision-scan/vision-scan.service';

const identity = {
  getIdentity: vi.fn().mockResolvedValue({ product: 'bookorbit', protocolVersion: 1, instanceId: '538a27ca-87ef-47bc-a195-13c8597c3529' }),
} as unknown as ServerIdentityService;

const storyGuides = {
  appInfo: vi.fn().mockResolvedValue({ building: true, served: false }),
} as unknown as StoryGuidesService;

const visionScan = {
  appInfo: vi.fn().mockReturnValue({ enabled: true }),
} as unknown as VisionScanService;

const readingHelp = {
  appInfo: vi.fn().mockReturnValue({ enabled: true, careful: false, passageTokens: 8000 }),
} as unknown as ReadingHelpService;

function makeConfig(version = 'v1.2.3'): ConfigService {
  return {
    get: vi.fn().mockImplementation((key: string) => {
      if (key === 'app.version') return version;
      return undefined;
    }),
  } as unknown as ConfigService;
}

function makeAppSettings(enabled = true): AppSettingsService {
  return {
    isUpdateCheckEnabled: vi.fn().mockResolvedValue(enabled),
    getMaxUploadSizeMb: vi.fn().mockResolvedValue(500),
    getValues: vi.fn().mockResolvedValue(new Map()),
  } as unknown as AppSettingsService;
}

type ReadAloudSettings = { workerUrl?: string; workerToken?: string };

function makeService(
  config = makeConfig(),
  appSettings = makeAppSettings(),
  identityService = identity,
  storyGuidesService = storyGuides,
  visionScanService = visionScan,
  readingHelpService = readingHelp,
  readAloud: ReadAloudSettings = {},
) {
  return new AppInfoService(
    config,
    appSettings,
    identityService,
    storyGuidesService,
    visionScanService,
    readingHelpService,
    new AiSettingsService(appSettings),
    readAloud as ConstructorParameters<typeof AppInfoService>[7],
  );
}

function makeGithubResponse(tagName: string): Response {
  return Response.json({ tag_name: tagName });
}

describe('AppInfoService', () => {
  let logSpy: ReturnType<typeof vi.spyOn>;
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logSpy = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  describe('getAppInfo', () => {
    it('returns version from config', async () => {
      const service = makeService(makeConfig('v2.0.0'), makeAppSettings(false));
      expect((await service.getAppInfo()).version).toBe('v2.0.0');
    });

    it('defaults to "Local build" when config returns undefined', async () => {
      const config = { get: vi.fn().mockReturnValue(undefined) } as unknown as ConfigService;
      const service = makeService(config, makeAppSettings());
      expect((await service.getAppInfo()).version).toBe('Local build');
    });

    it('returns null for updateAvailable when update check is skipped', async () => {
      const service = makeService(makeConfig('Local build'), makeAppSettings());
      const info = await service.getAppInfo();
      expect(info.updateAvailable).toBeNull();
      expect(info.latestVersion).toBeNull();
    });

    it('does not expose the Book Dock filesystem path', async () => {
      const service = makeService(makeConfig('Local build'), makeAppSettings());
      const info = await service.getAppInfo();
      expect(info).toMatchObject({
        version: 'Local build',
        updateAvailable: null,
        latestVersion: null,
        maxUploadSizeMb: 500,
      });
      expect(info).not.toHaveProperty('bookDockPath');
    });

    it('includes the installation identity for connection verification', async () => {
      const service = makeService(makeConfig('Local build'), makeAppSettings());
      expect((await service.getAppInfo()).instanceId).toBe('538a27ca-87ef-47bc-a195-13c8597c3529');
    });

    it('still answers without the identity when it cannot be read', async () => {
      const unavailable = {
        getIdentity: vi.fn().mockRejectedValue(new Error('database unavailable')),
      } as unknown as ServerIdentityService;
      const service = makeService(makeConfig('Local build'), makeAppSettings(), unavailable);
      const info = await service.getAppInfo();
      expect(info).not.toHaveProperty('instanceId');
      expect(info.features).toEqual([...SERVER_FEATURES]);
      expect(warnSpy).toHaveBeenCalledOnce();
    });

    it('reports whether story guides build and are served', async () => {
      const service = makeService(makeConfig('Local build'), makeAppSettings());
      expect((await service.getAppInfo()).storyGuides).toEqual({ building: true, served: false });
      expect((await service.getAppInfo()).features).toContain('story-guides');
    });

    it('reports a read-aloud worker as set up only with both its address and token', async () => {
      const service = (readAloud: ReadAloudSettings) =>
        makeService(makeConfig('Local build'), makeAppSettings(), identity, storyGuides, visionScan, readingHelp, readAloud);
      expect((await service({ workerUrl: 'http://worker:8000', workerToken: 'secret' }).getAppInfo()).readAloud).toEqual({
        workerConfigured: true,
      });
      expect((await service({ workerUrl: 'http://worker:8000' }).getAppInfo()).readAloud).toEqual({ workerConfigured: false });
      expect((await service({}).getAppInfo()).readAloud).toEqual({ workerConfigured: false });
    });

    it('omits storyGuides when it cannot be read, and still answers', async () => {
      const failing = { appInfo: vi.fn().mockRejectedValue(new Error('database unavailable')) } as unknown as StoryGuidesService;
      const service = makeService(makeConfig('Local build'), makeAppSettings(), identity, failing);
      const info = await service.getAppInfo();
      expect(info).not.toHaveProperty('storyGuides');
      expect(info.features).toEqual([...SERVER_FEATURES]);
      expect(warnSpy).toHaveBeenCalledOnce();
    });

    it('reports whether photo scans can run', async () => {
      const service = makeService(makeConfig('Local build'), makeAppSettings());
      const info = await service.getAppInfo();
      expect(info.visionScan).toEqual({ enabled: true });
      expect(info.features).toContain('vision-scan');
    });

    it('omits visionScan when it cannot be read, and still answers', async () => {
      const failing = {
        appInfo: () => {
          throw new Error('vision settings unavailable');
        },
      } as unknown as VisionScanService;
      const service = makeService(makeConfig('Local build'), makeAppSettings(), identity, storyGuides, failing);
      const info = await service.getAppInfo();
      expect(info).not.toHaveProperty('visionScan');
      expect(info).toHaveProperty('storyGuides');
      expect(warnSpy).toHaveBeenCalledOnce();
    });

    it('reports whether reading help can answer', async () => {
      const service = makeService(makeConfig('Local build'), makeAppSettings());
      const info = await service.getAppInfo();
      expect(info.readingHelp).toEqual({ enabled: true, careful: false, passageTokens: 8000 });
      expect(info.features).toContain('reading-help');
    });

    it('omits readingHelp when it cannot be read, and still answers', async () => {
      const failing = {
        appInfo: () => {
          throw new Error('reading help settings unavailable');
        },
      } as unknown as ReadingHelpService;
      const service = makeService(makeConfig('Local build'), makeAppSettings(), identity, storyGuides, visionScan, failing);
      const info = await service.getAppInfo();
      expect(info).not.toHaveProperty('readingHelp');
      expect(info).toHaveProperty('visionScan');
      expect(warnSpy).toHaveBeenCalledOnce();
    });

    it('batches the two AI settings and passes the same configuration to every feature', async () => {
      const appSettings = makeAppSettings(false);
      const service = makeService(makeConfig(), appSettings);

      await service.getAppInfo();

      expect(appSettings.getValues).toHaveBeenCalledExactlyOnceWith([AI_SETTING_KEYS.FEATURES, AI_SETTING_KEYS.SLOTS]);
      const [settings] = vi.mocked(storyGuides.appInfo).mock.calls[0];
      expect(settings.features).toBeDefined();
      expect(vi.mocked(visionScan.appInfo).mock.calls[0][0]).toBe(settings);
      expect(vi.mocked(readingHelp.appInfo).mock.calls[0][0]).toBe(settings);
    });

    it('still answers when the shared AI configuration cannot be read', async () => {
      const appSettings = makeAppSettings(false);
      vi.mocked(appSettings.getValues).mockRejectedValue(new Error('database unavailable'));
      const info = await makeService(makeConfig(), appSettings).getAppInfo();

      expect(info.features).toEqual([...SERVER_FEATURES]);
      expect(info).not.toHaveProperty('storyGuides');
      expect(info).not.toHaveProperty('visionScan');
      expect(info).not.toHaveProperty('readingHelp');
      expect(warnSpy).toHaveBeenCalledOnce();
    });

    it('advertises every server feature so clients can detect support', async () => {
      const service = makeService(makeConfig('Local build'), makeAppSettings());
      const info = await service.getAppInfo();
      expect(info.features).toEqual([...SERVER_FEATURES]);
      expect(info.features).toEqual(
        expect.arrayContaining([
          'annotation-stars',
          'annotation-color-names',
          'annotation-trash',
          'book-journal',
          'bookmark-edit',
          'author-metadata-match',
          'read-along-filter',
          'plain-epub-filter',
          'cawpile-rules',
          'pdf-page-bookmarks',
        ]),
      );
    });

    it('lists the PDF page bookmark feature once, after the entries that shipped before it', async () => {
      const service = makeService(makeConfig('Local build'), makeAppSettings());
      const features = (await service.getAppInfo()).features ?? [];

      expect(features.filter((feature) => feature === 'pdf-page-bookmarks')).toHaveLength(1);
      expect(features.indexOf('pdf-page-bookmarks')).toBeGreaterThan(features.indexOf('cawpile-rules'));
    });

    it('returns a fresh features array per call so a caller cannot mutate the shared list', async () => {
      const service = makeService(makeConfig('Local build'), makeAppSettings());
      const first = await service.getAppInfo();
      first.features?.push('book-journal');
      expect((await service.getAppInfo()).features).toEqual([...SERVER_FEATURES]);
    });

    it('returns the cached result while a stale check runs and starts only one check at a time', async () => {
      const fresh = Promise.withResolvers<Response>();
      const stalled = Promise.withResolvers<Response>();
      const fetchSpy = vi.spyOn(global, 'fetch').mockReturnValueOnce(fresh.promise).mockReturnValueOnce(stalled.promise);
      const start = Date.now();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
      const service = makeService();

      await expect(service.getAppInfo()).resolves.toMatchObject({ updateAvailable: null, latestVersion: null });
      expect(fetchSpy).toHaveBeenCalledOnce();
      fresh.resolve(makeGithubResponse('v1.3.0'));
      await vi.waitFor(() => expect(service.getAppInfo()).resolves.toMatchObject({ updateAvailable: true, latestVersion: 'v1.3.0' }));
      expect(fetchSpy).toHaveBeenCalledOnce();

      clock.mockReturnValue(start + UPDATE_CHECK_INTERVAL_MS + 1);
      await expect(service.getAppInfo()).resolves.toMatchObject({ updateAvailable: true, latestVersion: 'v1.3.0' });
      clock.mockReturnValue(start + 2 * (UPDATE_CHECK_INTERVAL_MS + 1));
      await expect(service.getAppInfo()).resolves.toMatchObject({ updateAvailable: true, latestVersion: 'v1.3.0' });
      expect(fetchSpy).toHaveBeenCalledTimes(2);

      stalled.reject(new TypeError('fetch failed'));
      await vi.waitFor(() => expect(warnSpy).toHaveBeenCalledOnce());
      fetchSpy.mockResolvedValue(makeGithubResponse('v1.4.0'));
      await vi.waitFor(() => expect(service.getAppInfo()).resolves.toMatchObject({ updateAvailable: true, latestVersion: 'v1.4.0' }));
      expect(fetchSpy).toHaveBeenCalledTimes(3);
    });
  });

  describe('onApplicationBootstrap', () => {
    it('finishes bootstrap while the release response body is pending and aborts it at the timeout', async () => {
      const timeout = new AbortController();
      const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);
      const readBody = vi.fn();
      const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation((_url, init) => {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason), { once: true });
          },
          pull: readBody,
        });
        return Promise.resolve(new Response(body));
      });
      const service = makeService();

      await service.onApplicationBootstrap();
      expect(timeoutSpy).toHaveBeenCalledExactlyOnceWith(UPDATE_CHECK_TIMEOUT_MS);
      expect(readBody).toHaveBeenCalled();
      await expect(service.getAppInfo()).resolves.toMatchObject({ updateAvailable: null, latestVersion: null });
      expect(fetchSpy).toHaveBeenCalledOnce();

      timeout.abort();
      await vi.waitFor(() => expect(warnSpy).toHaveBeenCalledOnce());
    });

    it('fetches GitHub API and sets updateAvailable: true when newer version exists', async () => {
      vi.spyOn(global, 'fetch').mockResolvedValue(makeGithubResponse('v1.3.0'));

      const service = makeService();
      await service.onApplicationBootstrap();

      const info = await service.getAppInfo();
      expect(info.updateAvailable).toBe(true);
      expect(info.latestVersion).toBe('v1.3.0');
      expect(fetch).toHaveBeenCalledWith(GITHUB_RELEASES_API, expect.objectContaining({ headers: expect.any(Object) }));
    });

    it('sets updateAvailable: false when already on latest', async () => {
      vi.spyOn(global, 'fetch').mockResolvedValue(makeGithubResponse('v1.2.3'));

      const service = makeService();
      await service.onApplicationBootstrap();

      expect((await service.getAppInfo()).updateAvailable).toBe(false);
    });

    it('sets updateAvailable: false when running newer than latest (downgrade scenario)', async () => {
      vi.spyOn(global, 'fetch').mockResolvedValue(makeGithubResponse('v1.2.2'));

      const service = makeService();
      await service.onApplicationBootstrap();

      expect((await service.getAppInfo()).updateAvailable).toBe(false);
    });

    it('correctly compares minor version bumps', async () => {
      vi.spyOn(global, 'fetch').mockResolvedValue(makeGithubResponse('v1.3.0'));

      const service = makeService(makeConfig('v1.2.9'), makeAppSettings(true));
      await service.onApplicationBootstrap();

      expect((await service.getAppInfo()).updateAvailable).toBe(true);
    });

    it('correctly compares major version bumps', async () => {
      vi.spyOn(global, 'fetch').mockResolvedValue(makeGithubResponse('v2.0.0'));

      const service = makeService(makeConfig('v1.9.9'), makeAppSettings(true));
      await service.onApplicationBootstrap();

      expect((await service.getAppInfo()).updateAvailable).toBe(true);
    });

    it('skips fetch and leaves updateAvailable: null when version is "Local build"', async () => {
      const fetchSpy = vi.spyOn(global, 'fetch');

      const service = makeService(makeConfig('Local build'), makeAppSettings(true));
      await service.onApplicationBootstrap();

      expect(fetchSpy).not.toHaveBeenCalled();
      expect((await service.getAppInfo()).updateAvailable).toBeNull();
    });

    it('skips fetch when version is a sha-prefixed string', async () => {
      const fetchSpy = vi.spyOn(global, 'fetch');

      const service = makeService(makeConfig('sha-abc1234'), makeAppSettings(true));
      await service.onApplicationBootstrap();

      expect(fetchSpy).not.toHaveBeenCalled();
      expect((await service.getAppInfo()).updateAvailable).toBeNull();
    });

    it('skips fetch when update checks are disabled', async () => {
      const fetchSpy = vi.spyOn(global, 'fetch');

      const service = makeService(makeConfig('v1.2.3'), makeAppSettings(false));
      await service.onApplicationBootstrap();

      expect(fetchSpy).not.toHaveBeenCalled();
      expect((await service.getAppInfo()).updateAvailable).toBeNull();
    });

    it('leaves updateAvailable: null on network error (does not throw)', async () => {
      vi.spyOn(global, 'fetch').mockRejectedValue(new TypeError('fetch failed'));

      const service = makeService();
      await expect(service.onApplicationBootstrap()).resolves.not.toThrow();

      expect((await service.getAppInfo()).updateAvailable).toBeNull();
      expect(warnSpy).toHaveBeenCalledOnce();
    });

    it('leaves updateAvailable: null on AbortError timeout (does not throw)', async () => {
      const abortError = new Error('The operation was aborted');
      abortError.name = 'AbortError';
      vi.spyOn(global, 'fetch').mockRejectedValue(abortError);

      const service = makeService();
      await expect(service.onApplicationBootstrap()).resolves.not.toThrow();

      expect((await service.getAppInfo()).updateAvailable).toBeNull();
      expect(warnSpy).toHaveBeenCalledOnce();
    });

    it('leaves updateAvailable: null when GitHub API returns non-200', async () => {
      vi.spyOn(global, 'fetch').mockResolvedValue(new Response(null, { status: 403 }));

      const service = makeService();
      await service.onApplicationBootstrap();

      expect((await service.getAppInfo()).updateAvailable).toBeNull();
      expect(warnSpy).toHaveBeenCalledOnce();
    });

    it('leaves updateAvailable: null when GitHub API returns null body', async () => {
      vi.spyOn(global, 'fetch').mockResolvedValue(Response.json(null));

      const service = makeService();
      await service.onApplicationBootstrap();

      expect((await service.getAppInfo()).updateAvailable).toBeNull();
      expect(warnSpy).toHaveBeenCalledOnce();
    });

    it('leaves updateAvailable: null when tag_name is missing from response', async () => {
      vi.spyOn(global, 'fetch').mockResolvedValue(Response.json({ name: 'Release 1.3.0' }));

      const service = makeService();
      await service.onApplicationBootstrap();

      expect((await service.getAppInfo()).updateAvailable).toBeNull();
      expect(warnSpy).toHaveBeenCalledOnce();
    });

    it('leaves updateAvailable: null when tag_name is not a valid semver', async () => {
      vi.spyOn(global, 'fetch').mockResolvedValue(makeGithubResponse('not-a-version'));

      const service = makeService();
      await service.onApplicationBootstrap();

      expect((await service.getAppInfo()).updateAvailable).toBeNull();
      expect(warnSpy).toHaveBeenCalledOnce();
    });

    it('leaves updateAvailable: null when response body is not an object', async () => {
      vi.spyOn(global, 'fetch').mockResolvedValue(Response.json('just a string'));

      const service = makeService();
      await service.onApplicationBootstrap();

      expect((await service.getAppInfo()).updateAvailable).toBeNull();
      expect(warnSpy).toHaveBeenCalledOnce();
    });

    it('drops a release response that exceeds the configured body limit', async () => {
      const response = Response.json({ tag_name: 'v1.3.0', body: 'x'.repeat(UPDATE_CHECK_MAX_RESPONSE_BYTES) });
      vi.spyOn(global, 'fetch').mockResolvedValue(response);

      const service = makeService();
      await service.onApplicationBootstrap();

      await vi.waitFor(() => expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('errorClass=ResponseTooLargeError')));
      await expect(service.getAppInfo()).resolves.toMatchObject({ updateAvailable: null, latestVersion: null });
    });

    it('logs start and end on success', async () => {
      vi.spyOn(global, 'fetch').mockResolvedValue(makeGithubResponse('v1.3.0'));

      const service = makeService();
      await service.onApplicationBootstrap();

      await vi.waitFor(() => expect(logSpy).toHaveBeenCalledTimes(2));
      expect(logSpy.mock.calls[0][0]).toContain('[start]');
      expect(logSpy.mock.calls[1][0]).toContain('[end]');
    });

    it('logs warn on failure', async () => {
      vi.spyOn(global, 'fetch').mockRejectedValue(new Error('network error'));

      const service = makeService();
      await service.onApplicationBootstrap();

      expect(warnSpy).toHaveBeenCalledOnce();
      expect(warnSpy.mock.calls[0][0]).toContain('[fail]');
    });
  });
});
