import { BadRequestException, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  DEFAULT_DOWNLOAD_PATTERN,
  DEFAULT_METADATA_SCORE_WEIGHTS,
  DEFAULT_UPLOAD_PATTERN_BOOK_PER_FILE,
  DEFAULT_UPLOAD_PATTERN_BOOK_PER_FOLDER,
  type MetadataScoreWeights,
} from '@bookorbit/types';

vi.mock('../../common/utils/ssrf.utils', () => ({
  ensureSafeUrl: vi.fn().mockImplementation((url: string) => Promise.resolve(new URL(url.replace(/\/$/, '')))),
  ensureSafeRemoteHost: vi.fn().mockResolvedValue(undefined),
}));

import { ensureSafeUrl } from '../../common/utils/ssrf.utils';
import { AppSettingsRepository } from './app-settings.repository';
import { AppSettingsService } from './app-settings.service';

function makeRepo(): jest.Mocked<AppSettingsRepository> {
  return {
    listPublic: vi.fn().mockResolvedValue([]),
    findByKey: vi.fn().mockResolvedValue(undefined),
    findMany: vi.fn().mockResolvedValue([]),
    findExistingLibraryIds: vi.fn().mockResolvedValue([]),
    updateByKey: vi.fn().mockResolvedValue(null),
    upsert: vi.fn().mockResolvedValue(undefined),
    upsertMany: vi.fn().mockResolvedValue(undefined),
  } as unknown as jest.Mocked<AppSettingsRepository>;
}

function makeConfig(nodeEnv = 'development', oidcAllowLocalIssuers = false): ConfigService {
  return {
    get: vi.fn().mockImplementation((key: string) => {
      if (key === 'app.nodeEnv') return nodeEnv;
      if (key === 'app.oidcAllowLocalIssuers') return oidcAllowLocalIssuers;
      return undefined;
    }),
  } as unknown as ConfigService;
}

describe('AppSettingsService', () => {
  let service: AppSettingsService;
  let repo: ReturnType<typeof makeRepo>;
  let config: ConfigService;

  beforeEach(() => {
    repo = makeRepo();
    config = makeConfig();
    service = new AppSettingsService(repo, config, { appDataPath: '/data', bookDockPath: '/data/book-dock', libraryBrowseRoot: '/' });
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('listSettings', () => {
    it('delegates to repo.listPublic', async () => {
      const rows = [{ key: 'allow_registration', value: 'true' }];
      repo.listPublic.mockResolvedValue(rows as never);
      const result = await service.listSettings();
      expect(result).toEqual(rows);
      expect(repo.listPublic).toHaveBeenCalledOnce();
    });
  });

  describe('getValue', () => {
    it('returns the stored value', async () => {
      repo.findByKey.mockResolvedValue({ key: 'opds_enabled', value: 'false' } as never);
      expect(await service.getValue('opds_enabled')).toBe('false');
    });

    it('returns null when key not found', async () => {
      repo.findByKey.mockResolvedValue(undefined);
      expect(await service.getValue('missing')).toBeNull();
    });
  });

  describe('setValue', () => {
    it('upserts the key/value pair', async () => {
      await service.setValue('achievements_backfill_signature', 'abc123');
      expect(repo.upsert).toHaveBeenCalledWith('achievements_backfill_signature', 'abc123');
    });
  });

  describe('update', () => {
    it('returns updated setting', async () => {
      const setting = { key: 'allow_registration', value: 'true' };
      repo.updateByKey.mockResolvedValue(setting as never);
      const result = await service.update('allow_registration', 'true');
      expect(result).toEqual(setting);
    });

    it('throws NotFoundException when key does not exist', async () => {
      repo.updateByKey.mockResolvedValue(null);
      await expect(service.update('nonexistent_key', 'value')).rejects.toThrow(NotFoundException);
    });

    it.each([
      'book_dock_paused',
      'book_dock_auto_fetch_metadata',
      'book_dock_auto_finalize_enabled',
      'book_dock_auto_finalize_threshold',
      'book_dock_auto_finalize_library_id',
      'book_dock_auto_finalize_folder_id',
      'book_dock_auto_finalize_metadata_mode',
    ])('rejects %s so it cannot bypass the Book Dock validation', async (key) => {
      await expect(service.update(key, 'anything')).rejects.toThrow(BadRequestException);
      expect(repo.updateByKey).not.toHaveBeenCalled();
    });

    it.each(['ai.slots', 'ai.features', 'ai.budget', 'ai.privacy', 'ai.slot_health'])(
      'rejects %s so it cannot bypass the AI settings validation',
      async (key) => {
        await expect(service.update(key, '{}')).rejects.toThrow(BadRequestException);
        expect(repo.updateByKey).not.toHaveBeenCalled();
      },
    );
  });

  describe('API key settings', () => {
    it('defaults to keys on with no lifetime limit when nothing is stored', async () => {
      repo.findMany.mockResolvedValue([] as never);
      await expect(service.getApiKeySettings()).resolves.toEqual({ enabled: true, maxLifetimeDays: null });
    });

    it('reads a stored limit and ignores an invalid one', async () => {
      repo.findMany.mockResolvedValue([
        { key: 'api_keys_enabled', value: 'false' },
        { key: 'api_keys_max_lifetime_days', value: '30' },
      ] as never);
      await expect(service.getApiKeySettings()).resolves.toEqual({ enabled: false, maxLifetimeDays: 30 });

      repo.findMany.mockResolvedValue([{ key: 'api_keys_max_lifetime_days', value: 'soon' }] as never);
      await service.updateApiKeySettings({ enabled: true, maxLifetimeDays: null });
      await expect(service.getApiKeySettings()).resolves.toEqual({ enabled: true, maxLifetimeDays: null });
    });

    it('writes both values together, drops the cached copy, and refuses an out-of-range limit', async () => {
      repo.findMany.mockResolvedValue([] as never);
      await service.getApiKeySettings();
      repo.findMany.mockResolvedValue([{ key: 'api_keys_max_lifetime_days', value: '365' }] as never);

      await expect(service.updateApiKeySettings({ enabled: true, maxLifetimeDays: 365 })).resolves.toEqual({ enabled: true, maxLifetimeDays: 365 });
      expect(repo.upsertMany).toHaveBeenCalledWith([
        { key: 'api_keys_enabled', value: 'true' },
        { key: 'api_keys_max_lifetime_days', value: '365' },
      ]);
      await expect(service.updateApiKeySettings({ enabled: true, maxLifetimeDays: 0 })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('keeps the generic setting route away from the API key settings', async () => {
      await expect(service.update('api_keys_enabled', 'false')).rejects.toBeInstanceOf(BadRequestException);
      expect(repo.updateByKey).not.toHaveBeenCalled();
    });
  });

  describe('metadata score weights', () => {
    const field = Object.keys(DEFAULT_METADATA_SCORE_WEIGHTS)[0] as keyof MetadataScoreWeights;
    const stored = (weight: number) => ({ key: 'metadata_score_weights', value: JSON.stringify({ [field]: weight }) }) as never;

    it('reads the stored weights once for a run of books, filling the rest from the defaults', async () => {
      repo.findByKey.mockResolvedValue(stored(7));

      const first = await service.getMetadataScoreWeights();
      await service.getMetadataScoreWeights();
      await service.getMetadataScoreWeights();

      expect(first).toEqual({ ...DEFAULT_METADATA_SCORE_WEIGHTS, [field]: 7 });
      expect(repo.findByKey).toHaveBeenCalledTimes(1);
    });

    it('answers a saved change at once, whichever route saved it', async () => {
      repo.findByKey.mockResolvedValue(stored(1));
      await service.getMetadataScoreWeights();

      repo.findByKey.mockResolvedValue(stored(2));
      await service.setMetadataScoreWeights({ ...DEFAULT_METADATA_SCORE_WEIGHTS, [field]: 2 });
      await expect(service.getMetadataScoreWeights()).resolves.toMatchObject({ [field]: 2 });

      repo.findByKey.mockResolvedValue(stored(3));
      repo.updateByKey.mockResolvedValue({ key: 'metadata_score_weights', value: '{}' } as never);
      await service.update('metadata_score_weights', JSON.stringify({ [field]: 3 }));
      await expect(service.getMetadataScoreWeights()).resolves.toMatchObject({ [field]: 3 });
    });

    it('hands each caller its own copy', async () => {
      repo.findByKey.mockResolvedValue(stored(4));
      const first = await service.getMetadataScoreWeights();
      first[field] = 99;

      await expect(service.getMetadataScoreWeights()).resolves.toMatchObject({ [field]: 4 });
    });
  });

  describe('isBookDockAutoFetchEnabled', () => {
    it('returns true by default when setting is absent', async () => {
      repo.findByKey.mockResolvedValue(undefined);
      expect(await service.isBookDockAutoFetchEnabled()).toBe(true);
    });

    it('returns false when value is "false"', async () => {
      repo.findByKey.mockResolvedValue({ key: 'book_dock_auto_fetch_metadata', value: 'false' } as never);
      expect(await service.isBookDockAutoFetchEnabled()).toBe(false);
    });

    it('returns true when value is "true"', async () => {
      repo.findByKey.mockResolvedValue({ key: 'book_dock_auto_fetch_metadata', value: 'true' } as never);
      expect(await service.isBookDockAutoFetchEnabled()).toBe(true);
    });

    it('returns true when value is unrecognised', async () => {
      repo.findByKey.mockResolvedValue({ key: 'book_dock_auto_fetch_metadata', value: 'yes' } as never);
      expect(await service.isBookDockAutoFetchEnabled()).toBe(true);
    });
  });

  describe('Book Dock paused state', () => {
    it('defaults to false when setting is absent', async () => {
      repo.findByKey.mockResolvedValue(undefined);
      expect(await service.isBookDockPaused()).toBe(false);
    });

    it('reads and writes paused state as string booleans', async () => {
      repo.findByKey.mockResolvedValue({ key: 'book_dock_paused', value: 'true' } as never);
      expect(await service.isBookDockPaused()).toBe(true);

      await service.setBookDockPaused(false);
      expect(repo.upsert).toHaveBeenCalledWith('book_dock_paused', 'false');
    });
  });

  describe('getOidcConfig', () => {
    it('returns default config when no row in db', async () => {
      repo.findByKey.mockResolvedValue(undefined);
      const config = await service.getOidcConfig();
      expect(config.enabled).toBe(false);
      expect(config.scopes).toBe('openid profile email');
      expect(config.claimMapping.username).toBe('preferred_username');
    });

    it('returns stored config when present', async () => {
      const stored = {
        enabled: true,
        providerName: 'Keycloak',
        issuerUri: 'https://kc.example.com/realms/main',
        clientId: 'bookorbit',
        clientSecret: 'secret',
        scopes: 'openid profile email groups',
        claimMapping: { username: 'preferred_username', name: 'name', email: 'email', groups: 'groups' },
        autoProvision: { enabled: true, allowLocalLinking: false, defaultPermissionNames: ['library_download'] },
      };
      repo.findByKey.mockResolvedValue({ key: 'oidc_config', value: JSON.stringify(stored) } as never);
      const config = await service.getOidcConfig();
      expect(config).toEqual(stored);
    });

    it('merges missing stored fields with defaults', async () => {
      const stored = {
        enabled: true,
        issuerUri: 'https://kc.example.com/realms/main',
        clientId: 'bookorbit',
        claimMapping: { username: 'upn' },
      };
      repo.findByKey.mockResolvedValue({ key: 'oidc_config', value: JSON.stringify(stored) } as never);

      const config = await service.getOidcConfig();
      expect(config.enabled).toBe(true);
      expect(config.providerName).toBe('');
      expect(config.clientId).toBe('bookorbit');
      expect(config.claimMapping.username).toBe('upn');
      expect(config.claimMapping.groups).toBe('groups');
      expect(config.autoProvision.allowLocalLinking).toBe(true);
    });

    it('returns default config and warns when stored value is corrupt JSON', async () => {
      repo.findByKey.mockResolvedValue({ key: 'oidc_config', value: 'not-json' } as never);
      const warnSpy = vi.spyOn(Logger.prototype, 'warn');
      const config = await service.getOidcConfig();
      expect(config.enabled).toBe(false);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('oidc_config'));
    });
  });

  describe('updateOidcConfig', () => {
    it('merges partial config into existing', async () => {
      const existing = {
        enabled: false,
        providerName: '',
        issuerUri: '',
        clientId: '',
        clientSecret: '',
        scopes: 'openid profile email',
        claimMapping: { username: 'preferred_username', name: 'name', email: 'email', groups: 'groups' },
        autoProvision: { enabled: false, allowLocalLinking: true, defaultPermissionNames: [] },
      };
      repo.findByKey.mockResolvedValue({ key: 'oidc_config', value: JSON.stringify(existing) } as never);

      const result = await service.updateOidcConfig({ enabled: true, clientId: 'new-client' });
      expect(result.enabled).toBe(true);
      expect(result.clientId).toBe('new-client');
      expect(result.scopes).toBe('openid profile email');
      expect(repo.upsert).toHaveBeenCalledOnce();
    });

    it('deep-merges claimMapping and autoProvision', async () => {
      repo.findByKey.mockResolvedValue(undefined);

      const result = await service.updateOidcConfig({
        claimMapping: { groups: 'cognito:groups', username: 'preferred_username', name: 'name', email: 'email' },
        autoProvision: { enabled: true, allowLocalLinking: true, defaultPermissionNames: [] },
      });
      expect(result.claimMapping.username).toBe('preferred_username');
      expect(result.claimMapping.groups).toBe('cognito:groups');
      expect(result.autoProvision.enabled).toBe(true);
      expect(result.autoProvision.allowLocalLinking).toBe(true);
    });
  });

  describe('default library access', () => {
    it('returns an empty list when no setting is stored', async () => {
      repo.findByKey.mockResolvedValue(undefined);
      await expect(service.getDefaultLibraryAccess()).resolves.toEqual({ libraryIds: [] });
    });

    it('normalizes stored IDs and drops IDs for deleted libraries', async () => {
      repo.findByKey.mockResolvedValue({ key: 'default_library_access', value: JSON.stringify({ libraryIds: [3, 3, 5, -1, '7'] }) } as never);
      repo.findExistingLibraryIds.mockResolvedValue([5, 3]);

      await expect(service.getDefaultLibraryAccess()).resolves.toEqual({ libraryIds: [3, 5] });
      expect(repo.findExistingLibraryIds).toHaveBeenCalledWith([3, 5]);
    });

    it('stores validated default library IDs', async () => {
      repo.findExistingLibraryIds.mockResolvedValue([2, 4]);

      const result = await service.setDefaultLibraryAccess({ libraryIds: [2, 4] });

      expect(result).toEqual({ libraryIds: [2, 4] });
      expect(repo.upsert).toHaveBeenCalledWith('default_library_access', JSON.stringify({ libraryIds: [2, 4] }));
    });

    it('rejects unknown default library IDs', async () => {
      repo.findExistingLibraryIds.mockResolvedValue([2]);

      await expect(service.setDefaultLibraryAccess({ libraryIds: [2, 9] })).rejects.toThrow(BadRequestException);
      expect(repo.upsert).not.toHaveBeenCalled();
    });
  });

  describe('testOidcConnection', () => {
    const discoveryDoc = {
      issuer: 'https://kc.example.com/realms/main',
      authorization_endpoint: 'https://kc.example.com/realms/main/protocol/openid-connect/auth',
    };

    it('throws BadRequestException when no issuer URI is configured', async () => {
      repo.findByKey.mockResolvedValue(undefined);
      await expect(service.testOidcConnection()).rejects.toThrow(BadRequestException);
    });

    it('returns success with issuer and authorizationEndpoint on valid discovery doc', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(discoveryDoc) }));
      const result = await service.testOidcConnection('https://kc.example.com/realms/main');
      expect(result.success).toBe(true);
      expect(result.issuer).toBe(discoveryDoc.issuer);
      expect(result.authorizationEndpoint).toBe(discoveryDoc.authorization_endpoint);
      vi.unstubAllGlobals();
    });

    it('throws BadRequestException when provider returns non-ok HTTP status', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404 }));
      await expect(service.testOidcConnection('https://kc.example.com/realms/main')).rejects.toThrow(BadRequestException);
      vi.unstubAllGlobals();
    });

    it('throws BadRequestException when discovery doc is missing required fields', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ issuer: 'only-issuer' }) }));
      await expect(service.testOidcConnection('https://kc.example.com/realms/main')).rejects.toThrow(BadRequestException);
      vi.unstubAllGlobals();
    });

    it('throws BadRequestException when fetch rejects (network error)', async () => {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('ECONNREFUSED')));
      await expect(service.testOidcConnection('https://bad.host')).rejects.toThrow(BadRequestException);
      vi.unstubAllGlobals();
    });

    it('strips trailing slash from issuer URI before building discovery URL', async () => {
      const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(discoveryDoc) });
      vi.stubGlobal('fetch', fetchMock);
      await service.testOidcConnection('https://kc.example.com/realms/main/');
      expect(fetchMock).toHaveBeenCalledWith(
        'https://kc.example.com/realms/main/.well-known/openid-configuration',
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
      vi.unstubAllGlobals();
    });

    it('uses saved issuerUri when none is provided via argument', async () => {
      const stored = JSON.stringify({
        enabled: true,
        issuerUri: 'https://saved.host',
        clientId: '',
        clientSecret: '',
        providerName: '',
        scopes: '',
        claimMapping: { username: '', name: '', email: '', groups: '' },
        autoProvision: { enabled: false, allowLocalLinking: true, defaultPermissionNames: [] },
      });
      repo.findByKey.mockResolvedValue({ key: 'oidc_config', value: stored } as never);
      const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(discoveryDoc) });
      vi.stubGlobal('fetch', fetchMock);
      await service.testOidcConnection();
      expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('https://saved.host'), expect.any(Object));
      vi.unstubAllGlobals();
    });
    it('passes allowLocal: true when nodeEnv is development', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(discoveryDoc) }));
      await service.testOidcConnection('https://auth.bookorbit.app:9093');
      expect(vi.mocked(ensureSafeUrl)).toHaveBeenCalledWith('https://auth.bookorbit.app:9093', { allowLocal: true, allowPrivate: true });
      vi.unstubAllGlobals();
    });

    it('passes allowLocal: false when nodeEnv is production', async () => {
      const prodService = new AppSettingsService(repo, makeConfig('production'), {
        appDataPath: '/data',
        bookDockPath: '/data/book-dock',
        libraryBrowseRoot: '/',
      });
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(discoveryDoc) }));
      await prodService.testOidcConnection('https://kc.example.com/realms/main');
      expect(vi.mocked(ensureSafeUrl)).toHaveBeenCalledWith('https://kc.example.com/realms/main', { allowLocal: false, allowPrivate: false });
      vi.unstubAllGlobals();
    });

    it('passes allowLocal: true when production override is enabled', async () => {
      const prodService = new AppSettingsService(repo, makeConfig('production', true), {
        appDataPath: '/data',
        bookDockPath: '/data/book-dock',
        libraryBrowseRoot: '/',
      });
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(discoveryDoc) }));
      await prodService.testOidcConnection('https://kc.example.com/realms/main');
      expect(vi.mocked(ensureSafeUrl)).toHaveBeenCalledWith('https://kc.example.com/realms/main', { allowLocal: true, allowPrivate: true });
      vi.unstubAllGlobals();
    });
  });

  describe('getAutoFinalizeSettings', () => {
    it('returns defaults when no rows exist', async () => {
      repo.findMany.mockResolvedValue([]);

      const result = await service.getAutoFinalizeSettings();
      expect(result.enabled).toBe(false);
      expect(result.threshold).toBe(85);
      expect(result.libraryId).toBeNull();
      expect(result.folderId).toBeNull();
      expect(result.metadataMode).toBe('safe_merge');
    });

    it('parses stored values correctly', async () => {
      repo.findMany.mockResolvedValue([
        { key: 'book_dock_auto_finalize_enabled', value: 'true' },
        { key: 'book_dock_auto_finalize_threshold', value: '90' },
        { key: 'book_dock_auto_finalize_library_id', value: '5' },
        { key: 'book_dock_auto_finalize_folder_id', value: '12' },
        { key: 'book_dock_auto_finalize_metadata_mode', value: 'fetched_only' },
      ] as never);

      const result = await service.getAutoFinalizeSettings();
      expect(result.enabled).toBe(true);
      expect(result.threshold).toBe(90);
      expect(result.libraryId).toBe(5);
      expect(result.folderId).toBe(12);
      expect(result.metadataMode).toBe('fetched_only');
    });

    it('returns null for library/folder when values are not valid numbers', async () => {
      repo.findMany.mockResolvedValue([
        { key: 'book_dock_auto_finalize_library_id', value: 'abc' },
        { key: 'book_dock_auto_finalize_folder_id', value: '' },
      ] as never);

      const result = await service.getAutoFinalizeSettings();
      expect(result.libraryId).toBeNull();
      expect(result.folderId).toBeNull();
      expect(result.metadataMode).toBe('safe_merge');
    });

    it('falls back to safe_merge when metadata mode is invalid', async () => {
      repo.findMany.mockResolvedValue([{ key: 'book_dock_auto_finalize_metadata_mode', value: 'invalid_mode' }] as never);

      const result = await service.getAutoFinalizeSettings();
      expect(result.metadataMode).toBe('safe_merge');
    });

    it('accepts embedded_only as a valid metadata mode', async () => {
      repo.findMany.mockResolvedValue([{ key: 'book_dock_auto_finalize_metadata_mode', value: 'embedded_only' }] as never);

      const result = await service.getAutoFinalizeSettings();
      expect(result.metadataMode).toBe('embedded_only');
    });
  });

  describe('Book Dock settings', () => {
    it('returns the protected configuration with safe defaults', async () => {
      repo.findMany.mockResolvedValue([
        { key: 'book_dock_auto_fetch_metadata', value: 'invalid' },
        { key: 'book_dock_auto_finalize_enabled', value: 'invalid' },
        { key: 'book_dock_auto_finalize_threshold', value: '101' },
        { key: 'book_dock_auto_finalize_library_id', value: '-1' },
        { key: 'book_dock_auto_finalize_folder_id', value: 'abc' },
        { key: 'book_dock_auto_finalize_metadata_mode', value: 'invalid' },
      ] as never);

      await expect(service.getBookDockSettings()).resolves.toEqual({
        bookDockPath: '/data/book-dock',
        autoFetchMetadata: true,
        autoFinalizeEnabled: false,
        autoFinalizeThreshold: 85,
        autoFinalizeLibraryId: null,
        autoFinalizeFolderId: null,
        autoFinalizeMetadataMode: 'safe_merge',
        unsortedAutoJoin: false,
        unsortedKeepOriginal: false,
      });
    });

    it('parses stored configuration values', async () => {
      repo.findMany.mockResolvedValue([
        { key: 'book_dock_auto_fetch_metadata', value: 'false' },
        { key: 'book_dock_auto_finalize_enabled', value: 'true' },
        { key: 'book_dock_auto_finalize_threshold', value: '95' },
        { key: 'book_dock_auto_finalize_library_id', value: '7' },
        { key: 'book_dock_auto_finalize_folder_id', value: '11' },
        { key: 'book_dock_auto_finalize_metadata_mode', value: 'embedded_only' },
        { key: 'book_dock_unsorted_auto_join', value: 'true' },
        { key: 'book_dock_unsorted_keep_original', value: 'true' },
      ] as never);

      await expect(service.getBookDockSettings()).resolves.toMatchObject({
        autoFetchMetadata: false,
        autoFinalizeEnabled: true,
        autoFinalizeThreshold: 95,
        autoFinalizeLibraryId: 7,
        autoFinalizeFolderId: 11,
        autoFinalizeMetadataMode: 'embedded_only',
        unsortedAutoJoin: true,
        unsortedKeepOriginal: true,
      });
    });

    it('updates the complete configuration together and returns the refreshed settings', async () => {
      repo.findMany.mockResolvedValue([]);
      const request = {
        autoFetchMetadata: false,
        autoFinalizeEnabled: true,
        autoFinalizeThreshold: 90,
        autoFinalizeLibraryId: 4,
        autoFinalizeFolderId: null,
        autoFinalizeMetadataMode: 'fetched_only' as const,
      };

      await service.updateBookDockSettings(request);

      expect(repo.upsertMany).toHaveBeenCalledWith([
        { key: 'book_dock_auto_fetch_metadata', value: 'false' },
        { key: 'book_dock_auto_finalize_enabled', value: 'true' },
        { key: 'book_dock_auto_finalize_threshold', value: '90' },
        { key: 'book_dock_auto_finalize_library_id', value: '4' },
        { key: 'book_dock_auto_finalize_folder_id', value: '' },
        { key: 'book_dock_auto_finalize_metadata_mode', value: 'fetched_only' },
      ]);
      expect(repo.findMany).toHaveBeenCalledAfter(repo.upsertMany);
    });

    it("writes Unsorted's toggles only when the request carries them", async () => {
      repo.findMany.mockResolvedValue([]);
      const base = {
        autoFetchMetadata: true,
        autoFinalizeEnabled: false,
        autoFinalizeThreshold: 85,
        autoFinalizeLibraryId: null,
        autoFinalizeFolderId: null,
        autoFinalizeMetadataMode: 'safe_merge' as const,
      };

      await service.updateBookDockSettings({ ...base, unsortedAutoJoin: true, unsortedKeepOriginal: false });
      expect(repo.upsertMany).toHaveBeenLastCalledWith(
        expect.arrayContaining([
          { key: 'book_dock_unsorted_auto_join', value: 'true' },
          { key: 'book_dock_unsorted_keep_original', value: 'false' },
        ]),
      );

      await service.updateBookDockSettings(base);
      const keys = (repo.upsertMany.mock.lastCall?.[0] as Array<{ key: string }>).map((entry) => entry.key);
      expect(keys).not.toContain('book_dock_unsorted_auto_join');
      expect(keys).not.toContain('book_dock_unsorted_keep_original');
    });
  });

  describe('getUploadPattern / getDownloadPattern / getUploadPatternBookPerFolder', () => {
    it('returns DEFAULT_UPLOAD_PATTERN_BOOK_PER_FILE when not set', async () => {
      repo.findByKey.mockResolvedValue(undefined);
      expect(await service.getUploadPattern()).toBe(DEFAULT_UPLOAD_PATTERN_BOOK_PER_FILE);
    });

    it('returns stored upload pattern', async () => {
      repo.findByKey.mockResolvedValue({ key: 'upload_file_pattern', value: '{title}' } as never);
      expect(await service.getUploadPattern()).toBe('{title}');
    });

    it(`returns '${DEFAULT_DOWNLOAD_PATTERN}' as default download pattern`, async () => {
      repo.findByKey.mockResolvedValue(undefined);
      expect(await service.getDownloadPattern()).toBe(DEFAULT_DOWNLOAD_PATTERN);
    });

    it('returns stored download pattern', async () => {
      repo.findByKey.mockResolvedValue({ key: 'download_file_pattern', value: '{author} - {title}' } as never);
      expect(await service.getDownloadPattern()).toBe('{author} - {title}');
    });

    it('upserts upload pattern on setUploadPattern', async () => {
      await service.setUploadPattern('{title}');
      expect(repo.upsert).toHaveBeenCalledWith('upload_file_pattern', '{title}');
    });

    it('upserts download pattern on setDownloadPattern', async () => {
      await service.setDownloadPattern('{title}');
      expect(repo.upsert).toHaveBeenCalledWith('download_file_pattern', '{title}');
    });

    it('returns DEFAULT_UPLOAD_PATTERN_BOOK_PER_FOLDER when book_per_folder pattern is not set', async () => {
      repo.findByKey.mockResolvedValue(undefined);
      expect(await service.getUploadPatternBookPerFolder()).toBe(DEFAULT_UPLOAD_PATTERN_BOOK_PER_FOLDER);
    });

    it('returns stored book_per_folder upload pattern', async () => {
      repo.findByKey.mockResolvedValue({ key: 'upload_file_pattern_book_per_folder', value: '{title}/' } as never);
      expect(await service.getUploadPatternBookPerFolder()).toBe('{title}/');
    });

    it('upserts book_per_folder upload pattern on setUploadPatternBookPerFolder', async () => {
      await service.setUploadPatternBookPerFolder('{title}/');
      expect(repo.upsert).toHaveBeenCalledWith('upload_file_pattern_book_per_folder', '{title}/');
    });

    it('cross-platform path sanitization defaults to true when not set', async () => {
      repo.findByKey.mockResolvedValue(undefined);
      expect(await service.isCrossPlatformPathSanitizationEnabled()).toBe(true);
    });

    it('cross-platform path sanitization returns true when enabled', async () => {
      repo.findByKey.mockResolvedValue({ key: 'cross_platform_path_sanitization_enabled', value: 'true' } as never);
      expect(await service.isCrossPlatformPathSanitizationEnabled()).toBe(true);
    });

    it('upserts cross-platform path sanitization setting', async () => {
      await service.setCrossPlatformPathSanitizationEnabled(true);
      expect(repo.upsert).toHaveBeenCalledWith('cross_platform_path_sanitization_enabled', 'true');
    });

    it('cross-platform path sanitization returns false when explicitly set to false', async () => {
      repo.findByKey.mockResolvedValue({ key: 'cross_platform_path_sanitization_enabled', value: 'false' } as never);
      expect(await service.isCrossPlatformPathSanitizationEnabled()).toBe(false);
    });

    it('caches cross-platform path sanitization reads and invalidates after updates', async () => {
      repo.findByKey
        .mockResolvedValueOnce({ key: 'cross_platform_path_sanitization_enabled', value: 'true' } as never)
        .mockResolvedValueOnce({ key: 'cross_platform_path_sanitization_enabled', value: 'false' } as never);

      await expect(service.isCrossPlatformPathSanitizationEnabled()).resolves.toBe(true);
      await expect(service.isCrossPlatformPathSanitizationEnabled()).resolves.toBe(true);
      expect(repo.findByKey).toHaveBeenCalledTimes(1);

      await service.setCrossPlatformPathSanitizationEnabled(false);

      await expect(service.isCrossPlatformPathSanitizationEnabled()).resolves.toBe(false);
      expect(repo.findByKey).toHaveBeenCalledTimes(2);
    });

    it('upserts false when setCrossPlatformPathSanitizationEnabled is called with false', async () => {
      await service.setCrossPlatformPathSanitizationEnabled(false);
      expect(repo.upsert).toHaveBeenCalledWith('cross_platform_path_sanitization_enabled', 'false');
    });
  });

  describe('getMetadataScoreWeights', () => {
    it('returns defaults when not configured', async () => {
      repo.findByKey.mockResolvedValue(undefined);
      const weights = await service.getMetadataScoreWeights();
      expect(typeof weights).toBe('object');
    });

    it('merges stored weights over defaults', async () => {
      const stored = { title: 99 };
      repo.findByKey.mockResolvedValue({ key: 'metadata_score_weights', value: JSON.stringify(stored) } as never);
      const weights = await service.getMetadataScoreWeights();
      expect(weights.title).toBe(99);
    });

    it('returns defaults and warns when stored weights are corrupt JSON', async () => {
      repo.findByKey.mockResolvedValue({ key: 'metadata_score_weights', value: 'bad-json' } as never);
      const warnSpy = vi.spyOn(Logger.prototype, 'warn');
      await service.getMetadataScoreWeights();
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('metadata_score_weights'));
    });
  });

  describe('setMetadataScoreWeights', () => {
    it('upserts and returns the provided weights', async () => {
      const weights = { title: 10, author: 20, isbn: 30, cover: 5, description: 5, publisher: 5, year: 5, language: 5, series: 5, tags: 5 };
      const result = await service.setMetadataScoreWeights(weights as never);
      expect(result).toEqual(weights);
      expect(repo.upsert).toHaveBeenCalledOnce();
    });
  });

  describe('isUpdateCheckEnabled', () => {
    it('returns true by default when setting is absent', async () => {
      repo.findByKey.mockResolvedValue(undefined);
      expect(await service.isUpdateCheckEnabled()).toBe(true);
    });

    it('returns false when value is "false"', async () => {
      repo.findByKey.mockResolvedValue({ key: 'update_check_enabled', value: 'false' } as never);
      expect(await service.isUpdateCheckEnabled()).toBe(false);
    });

    it('returns true when value is "true"', async () => {
      repo.findByKey.mockResolvedValue({ key: 'update_check_enabled', value: 'true' } as never);
      expect(await service.isUpdateCheckEnabled()).toBe(true);
    });
  });

  describe('getMaxUploadSizeMb', () => {
    it('returns 4096 by default when setting is absent', async () => {
      repo.findByKey.mockResolvedValue(undefined);
      expect(await service.getMaxUploadSizeMb()).toBe(4096);
    });

    it('returns parsed integer value when valid', async () => {
      repo.findByKey.mockResolvedValue({ key: 'max_upload_size_mb', value: '1024' } as never);
      expect(await service.getMaxUploadSizeMb()).toBe(1024);
    });

    it('preserves an existing 500 MB limit', async () => {
      repo.findByKey.mockResolvedValue({ key: 'max_upload_size_mb', value: '500' } as never);
      expect(await service.getMaxUploadSizeMb()).toBe(500);
    });

    it('returns 4096 when value is invalid or <= 0', async () => {
      repo.findByKey.mockResolvedValue({ key: 'max_upload_size_mb', value: '-50' } as never);
      expect(await service.getMaxUploadSizeMb()).toBe(4096);
    });
  });

  describe('update max_upload_size_mb validation', () => {
    it('allows valid positive integer', async () => {
      const setting = { key: 'max_upload_size_mb', value: '1000' };
      repo.updateByKey.mockResolvedValue(setting as never);
      const result = await service.update('max_upload_size_mb', '1000');
      expect(result).toEqual(setting);
      expect(repo.updateByKey).toHaveBeenCalledWith('max_upload_size_mb', '1000');
    });

    it('throws BadRequestException for invalid integer', async () => {
      await expect(service.update('max_upload_size_mb', 'invalid')).rejects.toThrow(BadRequestException);
      await expect(service.update('max_upload_size_mb', '-10')).rejects.toThrow(BadRequestException);
      await expect(service.update('max_upload_size_mb', '0')).rejects.toThrow(BadRequestException);
      expect(repo.updateByKey).not.toHaveBeenCalled();
    });
  });

  describe('update audit_retention_days validation', () => {
    it('stores a whole number of days', async () => {
      repo.updateByKey.mockResolvedValue({ key: 'audit_retention_days', value: '365' } as never);
      await service.update('audit_retention_days', ' 365 ');
      expect(repo.updateByKey).toHaveBeenCalledWith('audit_retention_days', '365');
    });

    it('rejects anything that is not between 1 and 3650 days', async () => {
      for (const value of ['0', '-1', '3651', '12.5', '90 days', 'forever']) {
        await expect(service.update('audit_retention_days', value)).rejects.toThrow(BadRequestException);
      }
      expect(repo.updateByKey).not.toHaveBeenCalled();
    });
  });
});
