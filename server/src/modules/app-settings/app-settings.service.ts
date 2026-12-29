import { BadRequestException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService, type ConfigType } from '@nestjs/config';

import {
  AUDIBLE_DOMAINS,
  DEFAULT_DISCOVERY_CONFIG,
  type DiscoveryConfig,
  INVITATION_LIFETIMES_MINUTES,
  type InvitationLifetimeMinutes,
  Permission,
  withRequiredPermissions,
  RESTRICTIVE_PERMISSIONS,
  type ApiKeySettings,
  type BookRequestImportFormats,
  BOOK_REQUEST_AUTOMATION_SETTING_KEYS,
  BOOK_REQUEST_IMPORT_FORMATS,
  DEFAULT_BOOK_REQUEST_AUTOMATION_SETTINGS,
  type DefaultLibraryAccessConfig,
  DEFAULT_DOWNLOAD_PATTERN,
  DEFAULT_UPLOAD_PATTERN_BOOK_PER_FILE,
  DEFAULT_UPLOAD_PATTERN_BOOK_PER_FOLDER,
  DEFAULT_METADATA_SCORE_WEIGHTS,
  type MetadataScoreWeights,
  type BookDockAutoFinalizeMetadataMode,
  type BookDockSettings,
  type UpdateBookDockSettingsRequest,
} from '@bookorbit/types';

import { StatsCache } from '../../common/cache/stats-cache';
import { storageConfig } from '../../config/config';
import {
  AI_MANAGED_SETTING_PREFIX,
  API_KEY_MANAGED_SETTING_KEYS,
  APP_SETTING_KEYS,
  BOOK_DOCK_MANAGED_SETTING_KEYS,
  DEFAULT_LIBRARY_ACCESS_CONFIG,
  DEFAULT_OIDC_CONFIG,
  MAX_API_KEY_LIFETIME_CAP_DAYS,
  MAX_AUDIT_RETENTION_DAYS,
  type OidcFullConfig,
} from '../../common/constants/app-settings.constants';
import { ensureSafeUrl } from '../../common/utils/ssrf.utils';
import { DEFAULT_MAX_UPLOAD_SIZE_MB, HARD_MAX_UPLOAD_SIZE_MB } from '../../common/constants/upload.constants';
import { AppSettingsRepository } from './app-settings.repository';

const OIDC_TEST_TIMEOUT_MS = 10_000;
const RUNTIME_SETTING_CACHE_TTL_MS = 30_000;

function parseSafe<T>(key: string, val: string | undefined, fallback: T, logger: Logger): T {
  if (!val) return fallback;
  try {
    return JSON.parse(val) as T;
  } catch {
    logger.warn(`[app-settings.parse] [fail] key=${key} error="invalid JSON stored" - falling back to defaults`);
    return fallback;
  }
}

function parseBooleanSetting(value: string | undefined, defaultValue: boolean): boolean {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return defaultValue;
}

function parseLifetimeCap(value: string | undefined): number | null {
  if (!value || !/^\d+$/.test(value.trim())) return null;
  const days = parseInt(value, 10);
  return days >= 1 && days <= MAX_API_KEY_LIFETIME_CAP_DAYS ? days : null;
}

@Injectable()
export class AppSettingsService {
  private readonly logger = new Logger(AppSettingsService.name);
  private readonly runtimeSettingCache = new StatsCache({ ttlMs: RUNTIME_SETTING_CACHE_TTL_MS, maxEntries: 8 });

  constructor(
    private readonly repo: AppSettingsRepository,
    private readonly config: ConfigService,
    @Inject(storageConfig.KEY) private readonly storage: ConfigType<typeof storageConfig>,
  ) {}

  listSettings() {
    return this.repo.listPublic();
  }

  async getInvitationLifetimeMinutes(): Promise<InvitationLifetimeMinutes> {
    const value = await this.getValue(APP_SETTING_KEYS.INVITATION_LIFETIME_MINUTES);
    return INVITATION_LIFETIMES_MINUTES.find((minutes) => String(minutes) === value) ?? 15;
  }

  async setInvitationLifetimeMinutes(minutes: InvitationLifetimeMinutes) {
    await this.repo.upsert(APP_SETTING_KEYS.INVITATION_LIFETIME_MINUTES, String(minutes));
  }

  async getValue(key: string): Promise<string | null> {
    const row = await this.repo.findByKey(key);
    return row?.value ?? null;
  }

  /** One round trip for a group of related settings, rather than a query per key. */
  async getValues(keys: string[]): Promise<Map<string, string>> {
    const rows = await this.repo.findMany(keys);
    return new Map(rows.map((row) => [row.key, row.value]));
  }

  async setValue(key: string, value: string): Promise<void> {
    await this.repo.upsert(key, value);
    this.clearRuntimeSettingCache(key);
  }

  async getDiscoveryConfig(): Promise<DiscoveryConfig> {
    const raw = await this.getValue(APP_SETTING_KEYS.DISCOVERY_CONFIG);
    if (raw === null) return structuredClone(DEFAULT_DISCOVERY_CONFIG);
    const stored = parseSafe<Partial<DiscoveryConfig> | null>(APP_SETTING_KEYS.DISCOVERY_CONFIG, raw, null, this.logger);
    const domain = stored?.audible?.domain;
    return {
      enabled: stored?.enabled === true,
      book: stored?.book !== false,
      dashboard: stored?.dashboard !== false,
      audible: {
        enabled: stored?.audible?.enabled !== false,
        domain: domain && AUDIBLE_DOMAINS.includes(domain) ? domain : DEFAULT_DISCOVERY_CONFIG.audible.domain,
      },
      goodreads: { enabled: stored?.goodreads?.enabled === true },
    };
  }

  async setDiscoveryConfig(config: DiscoveryConfig): Promise<DiscoveryConfig> {
    await this.setValue(APP_SETTING_KEYS.DISCOVERY_CONFIG, JSON.stringify(config));
    return config;
  }

  async update(key: string, value: string) {
    if (key === APP_SETTING_KEYS.DISCOVERY_CONFIG) {
      throw new BadRequestException('Use the discovery config endpoint to update this setting');
    }
    if (key === APP_SETTING_KEYS.INVITATION_LIFETIME_MINUTES) {
      throw new BadRequestException('Use the invitation lifetime endpoint to update this setting');
    }
    if (key === APP_SETTING_KEYS.STARTING_PERMISSIONS) {
      throw new BadRequestException('Use the starting permissions endpoint to update this setting');
    }
    if (BOOK_DOCK_MANAGED_SETTING_KEYS.includes(key)) {
      throw new BadRequestException(`Setting '${key}' is managed by the Library Dock endpoints and cannot be written here`);
    }
    if (API_KEY_MANAGED_SETTING_KEYS.includes(key)) {
      throw new BadRequestException(`Setting '${key}' is managed by the API key settings endpoint and cannot be written here`);
    }
    if (key.startsWith(AI_MANAGED_SETTING_PREFIX)) {
      throw new BadRequestException(`Setting '${key}' is managed by the AI settings endpoints and cannot be written here`);
    }
    if (key === APP_SETTING_KEYS.MAX_UPLOAD_SIZE_MB) {
      const parsed = parseInt(value, 10);
      if (isNaN(parsed) || parsed <= 0 || parsed > HARD_MAX_UPLOAD_SIZE_MB) {
        throw new BadRequestException(`Upload size limit must be an integer between 1 and ${HARD_MAX_UPLOAD_SIZE_MB}`);
      }
    }
    if (key === APP_SETTING_KEYS.AUDIT_RETENTION_DAYS) {
      const days = /^\d+$/.test(value.trim()) ? parseInt(value, 10) : NaN;
      if (!(days >= 1 && days <= MAX_AUDIT_RETENTION_DAYS)) {
        throw new BadRequestException(`Audit retention must be a whole number of days between 1 and ${MAX_AUDIT_RETENTION_DAYS}`);
      }
      value = String(days);
    }
    const setting = await this.repo.updateByKey(key, value);
    if (!setting) throw new NotFoundException(`Setting '${key}' not found`);
    this.clearRuntimeSettingCache(key);
    return setting;
  }

  async isBookDockAutoFetchEnabled(): Promise<boolean> {
    const row = await this.repo.findByKey(APP_SETTING_KEYS.BOOK_DOCK_AUTO_FETCH_METADATA);
    return parseBooleanSetting(row?.value, true);
  }

  async isBookDockPaused(): Promise<boolean> {
    const row = await this.repo.findByKey(APP_SETTING_KEYS.BOOK_DOCK_PAUSED);
    return parseBooleanSetting(row?.value, false);
  }

  async setBookDockPaused(paused: boolean): Promise<void> {
    await this.repo.upsert(APP_SETTING_KEYS.BOOK_DOCK_PAUSED, String(paused));
  }

  async getBookDockSettings(): Promise<BookDockSettings> {
    const keys = [
      APP_SETTING_KEYS.BOOK_DOCK_AUTO_FETCH_METADATA,
      APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_ENABLED,
      APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_THRESHOLD,
      APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_LIBRARY_ID,
      APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_FOLDER_ID,
      APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_METADATA_MODE,
      APP_SETTING_KEYS.BOOK_DOCK_UNSORTED_AUTO_JOIN,
      APP_SETTING_KEYS.BOOK_DOCK_UNSORTED_KEEP_ORIGINAL,
    ];
    const rows = await this.repo.findMany(keys);
    const settings = new Map(rows.map((row) => [row.key, row.value]));
    const libraryId = parseOptionalPositiveInt(settings.get(APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_LIBRARY_ID));
    const folderId = parseOptionalPositiveInt(settings.get(APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_FOLDER_ID));

    return {
      bookDockPath: this.storage.bookDockPath,
      autoFetchMetadata: parseBooleanSetting(settings.get(APP_SETTING_KEYS.BOOK_DOCK_AUTO_FETCH_METADATA), true),
      autoFinalizeEnabled: parseBooleanSetting(settings.get(APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_ENABLED), false),
      autoFinalizeThreshold: parseAutoFinalizeThreshold(settings.get(APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_THRESHOLD)),
      autoFinalizeLibraryId: libraryId,
      autoFinalizeFolderId: folderId,
      autoFinalizeMetadataMode: parseAutoFinalizeMetadataMode(settings.get(APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_METADATA_MODE)),
      unsortedAutoJoin: parseBooleanSetting(settings.get(APP_SETTING_KEYS.BOOK_DOCK_UNSORTED_AUTO_JOIN), false),
      unsortedKeepOriginal: parseBooleanSetting(settings.get(APP_SETTING_KEYS.BOOK_DOCK_UNSORTED_KEEP_ORIGINAL), false),
    };
  }

  async updateBookDockSettings(settings: UpdateBookDockSettingsRequest): Promise<BookDockSettings> {
    await this.repo.upsertMany([
      { key: APP_SETTING_KEYS.BOOK_DOCK_AUTO_FETCH_METADATA, value: String(settings.autoFetchMetadata) },
      { key: APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_ENABLED, value: String(settings.autoFinalizeEnabled) },
      { key: APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_THRESHOLD, value: String(settings.autoFinalizeThreshold) },
      { key: APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_LIBRARY_ID, value: settings.autoFinalizeLibraryId?.toString() ?? '' },
      { key: APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_FOLDER_ID, value: settings.autoFinalizeFolderId?.toString() ?? '' },
      { key: APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_METADATA_MODE, value: settings.autoFinalizeMetadataMode },
      // Older clients do not send Unsorted's toggles; leaving them out keeps what is stored.
      ...(settings.unsortedAutoJoin == null
        ? []
        : [{ key: APP_SETTING_KEYS.BOOK_DOCK_UNSORTED_AUTO_JOIN, value: String(settings.unsortedAutoJoin) }]),
      ...(settings.unsortedKeepOriginal == null
        ? []
        : [{ key: APP_SETTING_KEYS.BOOK_DOCK_UNSORTED_KEEP_ORIGINAL, value: String(settings.unsortedKeepOriginal) }]),
    ]);

    return this.getBookDockSettings();
  }

  async getOidcConfig(): Promise<OidcFullConfig> {
    const row = await this.repo.findByKey(APP_SETTING_KEYS.OIDC_CONFIG);
    const stored = parseSafe<Partial<OidcFullConfig>>(APP_SETTING_KEYS.OIDC_CONFIG, row?.value, {}, this.logger);
    return mergeOidcConfig(DEFAULT_OIDC_CONFIG, stored);
  }

  /**
   * How many formats of one book to keep when a release carried several.
   *
   * Read here rather than through the book-request module's own settings service because the dock
   * is where placement happens, and a folder dropped in by hand has no request behind it at all.
   * Falls back to the shipped default, so a hand-edited row cannot stall a finalize.
   */
  async getBookRequestImportFormats(): Promise<BookRequestImportFormats> {
    const row = await this.repo.findByKey(BOOK_REQUEST_AUTOMATION_SETTING_KEYS.IMPORT_FORMATS);
    return BOOK_REQUEST_IMPORT_FORMATS.includes(row?.value as BookRequestImportFormats)
      ? (row!.value as BookRequestImportFormats)
      : DEFAULT_BOOK_REQUEST_AUTOMATION_SETTINGS.importFormats;
  }

  async getUploadPattern(): Promise<string> {
    const row = await this.repo.findByKey(APP_SETTING_KEYS.UPLOAD_FILE_PATTERN);
    return row?.value ?? DEFAULT_UPLOAD_PATTERN_BOOK_PER_FILE;
  }

  async setUploadPattern(pattern: string): Promise<void> {
    await this.repo.upsert(APP_SETTING_KEYS.UPLOAD_FILE_PATTERN, pattern);
  }

  async getUploadPatternBookPerFolder(): Promise<string> {
    const row = await this.repo.findByKey(APP_SETTING_KEYS.UPLOAD_FILE_PATTERN_BOOK_PER_FOLDER);
    return row?.value ?? DEFAULT_UPLOAD_PATTERN_BOOK_PER_FOLDER;
  }

  async setUploadPatternBookPerFolder(pattern: string): Promise<void> {
    await this.repo.upsert(APP_SETTING_KEYS.UPLOAD_FILE_PATTERN_BOOK_PER_FOLDER, pattern);
  }

  async getDownloadPattern(): Promise<string> {
    const row = await this.repo.findByKey(APP_SETTING_KEYS.DOWNLOAD_FILE_PATTERN);
    return row?.value ?? DEFAULT_DOWNLOAD_PATTERN;
  }

  async setDownloadPattern(pattern: string): Promise<void> {
    await this.repo.upsert(APP_SETTING_KEYS.DOWNLOAD_FILE_PATTERN, pattern);
  }

  async isCrossPlatformPathSanitizationEnabled(): Promise<boolean> {
    return this.runtimeSettingCache.get('app-settings', APP_SETTING_KEYS.CROSS_PLATFORM_PATH_SANITIZATION_ENABLED, async () => {
      const row = await this.repo.findByKey(APP_SETTING_KEYS.CROSS_PLATFORM_PATH_SANITIZATION_ENABLED);
      return parseBooleanSetting(row?.value, true);
    });
  }

  async setCrossPlatformPathSanitizationEnabled(enabled: boolean): Promise<void> {
    await this.repo.upsert(APP_SETTING_KEYS.CROSS_PLATFORM_PATH_SANITIZATION_ENABLED, String(enabled));
    this.clearRuntimeSettingCache(APP_SETTING_KEYS.CROSS_PLATFORM_PATH_SANITIZATION_ENABLED);
  }

  private clearRuntimeSettingCache(key: string): void {
    if (
      key === APP_SETTING_KEYS.CROSS_PLATFORM_PATH_SANITIZATION_ENABLED ||
      key === APP_SETTING_KEYS.METADATA_SCORE_WEIGHTS ||
      API_KEY_MANAGED_SETTING_KEYS.includes(key)
    ) {
      this.runtimeSettingCache.clearForScope('app-settings');
    }
  }

  /** Read on every API key request, so it is cached like the other per-request settings. */
  async getApiKeySettings(): Promise<ApiKeySettings> {
    return this.runtimeSettingCache.get('app-settings', 'api-keys', async () => {
      const settings = await this.getValues([...API_KEY_MANAGED_SETTING_KEYS]);
      return {
        enabled: parseBooleanSetting(settings.get(APP_SETTING_KEYS.API_KEYS_ENABLED), true),
        maxLifetimeDays: parseLifetimeCap(settings.get(APP_SETTING_KEYS.API_KEYS_MAX_LIFETIME_DAYS)),
      };
    });
  }

  async updateApiKeySettings(settings: ApiKeySettings): Promise<ApiKeySettings> {
    const cap = settings.maxLifetimeDays;
    if (cap !== null && !(Number.isInteger(cap) && cap >= 1 && cap <= MAX_API_KEY_LIFETIME_CAP_DAYS)) {
      throw new BadRequestException(`The longest key lifetime must be a whole number of days between 1 and ${MAX_API_KEY_LIFETIME_CAP_DAYS}`);
    }
    await this.repo.upsertMany([
      { key: APP_SETTING_KEYS.API_KEYS_ENABLED, value: String(settings.enabled) },
      { key: APP_SETTING_KEYS.API_KEYS_MAX_LIFETIME_DAYS, value: cap === null ? '' : String(cap) },
    ]);
    this.runtimeSettingCache.clearForScope('app-settings');
    return this.getApiKeySettings();
  }

  async updateOidcConfig(config: Partial<OidcFullConfig>): Promise<OidcFullConfig> {
    const current = await this.getOidcConfig();
    const merged = mergeOidcConfig(current, config);
    await this.repo.upsert(APP_SETTING_KEYS.OIDC_CONFIG, JSON.stringify(merged));
    return merged;
  }

  async getStartingPermissions(): Promise<Permission[]> {
    const key = APP_SETTING_KEYS.STARTING_PERMISSIONS;
    const row = await this.repo.findByKey(key);
    const saved = parseSafe<unknown>(key, row?.value, [], this.logger);
    if (!Array.isArray(saved)) return [];
    const allowed = Object.values(Permission).filter((name) => !RESTRICTIVE_PERMISSIONS.includes(name));
    return withRequiredPermissions(allowed.filter((name) => saved.includes(name)));
  }

  async setStartingPermissions(names: Permission[]): Promise<Permission[]> {
    const permissions = withRequiredPermissions(names);
    await this.repo.upsert(APP_SETTING_KEYS.STARTING_PERMISSIONS, JSON.stringify(permissions));
    return permissions;
  }

  async getDefaultLibraryAccess(): Promise<DefaultLibraryAccessConfig> {
    const row = await this.repo.findByKey(APP_SETTING_KEYS.DEFAULT_LIBRARY_ACCESS);
    const stored = parseSafe<unknown>(APP_SETTING_KEYS.DEFAULT_LIBRARY_ACCESS, row?.value, DEFAULT_LIBRARY_ACCESS_CONFIG, this.logger);
    const normalized = normalizeDefaultLibraryAccess(stored);
    if (normalized.libraryIds.length === 0) return normalized;
    const existingIds = await this.repo.findExistingLibraryIds(normalized.libraryIds);
    return { libraryIds: normalized.libraryIds.filter((id) => existingIds.includes(id)) };
  }

  async getDefaultLibraryAccessLibraryIds(): Promise<number[]> {
    return (await this.getDefaultLibraryAccess()).libraryIds;
  }

  async setDefaultLibraryAccess(config: DefaultLibraryAccessConfig): Promise<DefaultLibraryAccessConfig> {
    const normalized = normalizeDefaultLibraryAccess(config);
    await this.assertKnownLibraryIds(normalized.libraryIds);
    await this.repo.upsert(APP_SETTING_KEYS.DEFAULT_LIBRARY_ACCESS, JSON.stringify(normalized));
    return normalized;
  }

  private async assertKnownLibraryIds(libraryIds: number[]): Promise<void> {
    if (libraryIds.length === 0) return;
    const existingIds = await this.repo.findExistingLibraryIds(libraryIds);
    const existingSet = new Set(existingIds);
    const missing = libraryIds.filter((id) => !existingSet.has(id));
    if (missing.length > 0) {
      throw new BadRequestException(`Unknown library IDs: ${missing.join(', ')}`);
    }
  }

  async testOidcConnection(issuerUri?: string): Promise<{
    success: boolean;
    issuer?: string;
    authorizationEndpoint?: string;
    tokenEndpoint?: string;
    userinfoEndpoint?: string;
    jwksUri?: string;
    supportedScopes?: string[];
    supportedGrantTypes?: string[];
    codeChallengeMethodsSupported?: string[];
    backchannelLogoutSupported?: boolean;
    error?: string;
  }> {
    const uri = issuerUri || (await this.getOidcConfig()).issuerUri;
    if (!uri) {
      throw new BadRequestException('Issuer URI is not configured');
    }

    const isProduction = this.config.get<string>('app.nodeEnv') === 'production';
    const allowPrivateOidcIssuers = !isProduction || this.config.get<boolean>('app.oidcAllowLocalIssuers') === true;
    const parsedIssuer = await ensureSafeUrl(uri, { allowLocal: allowPrivateOidcIssuers, allowPrivate: allowPrivateOidcIssuers });
    const normalizedIssuer = parsedIssuer.href.replace(/\/$/, '');
    const discoveryUrl = `${normalizedIssuer}/.well-known/openid-configuration`;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), OIDC_TEST_TIMEOUT_MS);

    const start = Date.now();
    try {
      const res = await fetch(discoveryUrl, { signal: controller.signal, redirect: 'manual' });
      if (!res.ok) {
        throw new BadRequestException(`Provider returned HTTP ${res.status}`);
      }
      const json: unknown = await res.json();
      if (!isOidcDiscoveryDoc(json)) {
        throw new BadRequestException('Provider returned an invalid discovery document');
      }
      this.logger.log(`[app-settings.oidc_test] [end] issuerUri=${uri} durationMs=${Date.now() - start} - OIDC connection test succeeded`);
      return {
        success: true,
        issuer: json.issuer,
        authorizationEndpoint: json.authorization_endpoint,
        tokenEndpoint: (json as Record<string, unknown>).token_endpoint as string | undefined,
        userinfoEndpoint: (json as Record<string, unknown>).userinfo_endpoint as string | undefined,
        jwksUri: (json as Record<string, unknown>).jwks_uri as string | undefined,
        supportedScopes: (json as Record<string, unknown>).scopes_supported as string[] | undefined,
        supportedGrantTypes: (json as Record<string, unknown>).grant_types_supported as string[] | undefined,
        codeChallengeMethodsSupported: (json as Record<string, unknown>).code_challenge_methods_supported as string[] | undefined,
        backchannelLogoutSupported: (json as Record<string, unknown>).backchannel_logout_supported as boolean | undefined,
      };
    } catch (err) {
      const durationMs = Date.now() - start;
      const errorClass = err instanceof Error ? err.constructor.name : 'UnknownError';
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof BadRequestException) {
        this.logger.warn(
          `[app-settings.oidc_test] [fail] issuerUri=${uri} durationMs=${durationMs} errorClass=${errorClass} error="${message}" - OIDC test rejected by provider`,
        );
        throw err;
      }
      this.logger.warn(
        `[app-settings.oidc_test] [fail] issuerUri=${uri} durationMs=${durationMs} errorClass=${errorClass} error="${message}" - OIDC connection test failed`,
      );
      throw new BadRequestException(`OIDC connection test failed: ${message}`);
    } finally {
      clearTimeout(timeout);
    }
  }

  async getAutoFinalizeSettings(): Promise<{
    enabled: boolean;
    threshold: number;
    libraryId: number | null;
    folderId: number | null;
    metadataMode: BookDockAutoFinalizeMetadataMode;
  }> {
    const keys = [
      APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_ENABLED,
      APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_THRESHOLD,
      APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_LIBRARY_ID,
      APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_FOLDER_ID,
      APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_METADATA_MODE,
      APP_SETTING_KEYS.BOOK_DOCK_UNSORTED_AUTO_JOIN,
      APP_SETTING_KEYS.BOOK_DOCK_UNSORTED_KEEP_ORIGINAL,
    ];
    const rows = await this.repo.findMany(keys);
    const map = new Map(rows.map((r) => [r.key, r.value]));

    const libVal = map.get(APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_LIBRARY_ID);
    const folderVal = map.get(APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_FOLDER_ID);
    const libId = libVal ? parseInt(libVal, 10) : null;
    const folderId = folderVal ? parseInt(folderVal, 10) : null;

    return {
      enabled: parseBooleanSetting(map.get(APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_ENABLED), false),
      threshold: parseInt(map.get(APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_THRESHOLD) ?? '85', 10),
      libraryId: libId && !isNaN(libId) ? libId : null,
      folderId: folderId && !isNaN(folderId) ? folderId : null,
      metadataMode: parseAutoFinalizeMetadataMode(map.get(APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_METADATA_MODE)),
    };
  }

  /** Read for every book whose metadata is saved, so a scan would otherwise read it once a book. */
  async getMetadataScoreWeights(): Promise<MetadataScoreWeights> {
    const weights = await this.runtimeSettingCache.get('app-settings', APP_SETTING_KEYS.METADATA_SCORE_WEIGHTS, async () => {
      const row = await this.repo.findByKey(APP_SETTING_KEYS.METADATA_SCORE_WEIGHTS);
      const stored = parseSafe<Partial<MetadataScoreWeights>>(APP_SETTING_KEYS.METADATA_SCORE_WEIGHTS, row?.value, {}, this.logger);
      return { ...DEFAULT_METADATA_SCORE_WEIGHTS, ...stored };
    });
    return { ...weights };
  }

  async setMetadataScoreWeights(weights: MetadataScoreWeights): Promise<MetadataScoreWeights> {
    await this.repo.upsert(APP_SETTING_KEYS.METADATA_SCORE_WEIGHTS, JSON.stringify(weights));
    this.clearRuntimeSettingCache(APP_SETTING_KEYS.METADATA_SCORE_WEIGHTS);
    return weights;
  }

  async isUpdateCheckEnabled(): Promise<boolean> {
    const row = await this.repo.findByKey(APP_SETTING_KEYS.UPDATE_CHECK_ENABLED);
    return parseBooleanSetting(row?.value, true);
  }

  async getMaxUploadSizeMb(): Promise<number> {
    const row = await this.repo.findByKey(APP_SETTING_KEYS.MAX_UPLOAD_SIZE_MB);
    const size = row?.value ? parseInt(row.value, 10) : DEFAULT_MAX_UPLOAD_SIZE_MB;
    return isNaN(size) || size <= 0 ? DEFAULT_MAX_UPLOAD_SIZE_MB : Math.min(size, HARD_MAX_UPLOAD_SIZE_MB);
  }
}

function parseAutoFinalizeMetadataMode(value: string | undefined): BookDockAutoFinalizeMetadataMode {
  if (value === 'fetched_only' || value === 'embedded_only') return value;
  return 'safe_merge';
}

function parseOptionalPositiveInt(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function parseAutoFinalizeThreshold(value: string | undefined): number {
  const parsed = parseInt(value ?? '85', 10);
  return Number.isInteger(parsed) && parsed >= 50 && parsed <= 100 ? parsed : 85;
}

function mergeOidcConfig(base: OidcFullConfig, patch: Partial<OidcFullConfig>): OidcFullConfig {
  return {
    ...base,
    ...patch,
    claimMapping: { ...base.claimMapping, ...(patch.claimMapping ?? {}) },
    autoProvision: { ...base.autoProvision, ...(patch.autoProvision ?? {}) },
  };
}

function normalizeDefaultLibraryAccess(value: unknown): DefaultLibraryAccessConfig {
  if (typeof value !== 'object' || value === null || !Array.isArray((value as { libraryIds?: unknown }).libraryIds)) {
    return { ...DEFAULT_LIBRARY_ACCESS_CONFIG };
  }

  const libraryIds = (value as { libraryIds: unknown[] }).libraryIds.filter(
    (id): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0,
  );
  return { libraryIds: Array.from(new Set(libraryIds)) };
}

function isOidcDiscoveryDoc(val: unknown): val is { issuer: string; authorization_endpoint: string } {
  return (
    typeof val === 'object' &&
    val !== null &&
    typeof (val as Record<string, unknown>)['issuer'] === 'string' &&
    typeof (val as Record<string, unknown>)['authorization_endpoint'] === 'string'
  );
}
