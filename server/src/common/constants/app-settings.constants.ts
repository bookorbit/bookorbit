import type { AuthorAutoEnrichmentConfig, DefaultLibraryAccessConfig, OidcAutoProvision, OidcBaseConfig, OidcClaimMapping } from '@bookorbit/types';

export const APP_SETTING_KEYS = {
  DISCOVERY_CONFIG: 'discovery_config',
  ALLOW_REGISTRATION: 'allow_registration',
  OPDS_ENABLED: 'opds_enabled',
  BOOK_DOCK_PAUSED: 'book_dock_paused',
  BOOK_DOCK_AUTO_FETCH_METADATA: 'book_dock_auto_fetch_metadata',
  BOOK_DOCK_AUTO_FINALIZE_ENABLED: 'book_dock_auto_finalize_enabled',
  BOOK_DOCK_AUTO_FINALIZE_THRESHOLD: 'book_dock_auto_finalize_threshold',
  BOOK_DOCK_AUTO_FINALIZE_LIBRARY_ID: 'book_dock_auto_finalize_library_id',
  BOOK_DOCK_AUTO_FINALIZE_FOLDER_ID: 'book_dock_auto_finalize_folder_id',
  BOOK_DOCK_AUTO_FINALIZE_METADATA_MODE: 'book_dock_auto_finalize_metadata_mode',
  BOOK_DOCK_UNSORTED_AUTO_JOIN: 'book_dock_unsorted_auto_join',
  BOOK_DOCK_UNSORTED_KEEP_ORIGINAL: 'book_dock_unsorted_keep_original',
  AUTHORS_AUTO_ENRICHMENT_ENABLED: 'authors_auto_enrichment_enabled',
  AUTHORS_AUTO_ENRICHMENT_WRITE_MODE: 'authors_auto_enrichment_write_mode',
  AUTHORS_AUTO_ENRICHMENT_CONFIG: 'authors_auto_enrichment_config',
  AUTHORS_PROVIDER_AUDNEXUS_ENABLED: 'authors_provider_audnexus_enabled',
  AUTHORS_ENRICHMENT_PAUSED: 'authors_enrichment_paused',
  AUTHORS_METADATA_PREFERENCES: 'authors_metadata_preferences',
  OIDC_CONFIG: 'oidc_config',
  INVITATION_LIFETIME_MINUTES: 'invitation_lifetime_minutes',
  STARTING_PERMISSIONS: 'admin_starting_permissions',
  DEFAULT_LIBRARY_ACCESS: 'default_library_access',
  UPLOAD_FILE_PATTERN: 'upload_file_pattern',
  UPLOAD_FILE_PATTERN_BOOK_PER_FOLDER: 'upload_file_pattern_book_per_folder',
  DOWNLOAD_FILE_PATTERN: 'download_file_pattern',
  CROSS_PLATFORM_PATH_SANITIZATION_ENABLED: 'cross_platform_path_sanitization_enabled',
  METADATA_SCORE_WEIGHTS: 'metadata_score_weights',
  AUDIT_RETENTION_DAYS: 'audit_retention_days',
  AUDIT_TARGET_LABELS_BACKFILLED: 'audit_target_labels_backfilled',
  EPUB_OVERLAY_AUDIO_RECHECK_BEFORE: 'epub_overlay_audio_recheck_before',
  SERIES_HARDCOVER_TOTALS_RESET: 'series_hardcover_totals_reset_v1',
  // v2 runs again where v1 already ran, to pick up the run a volume folder names (#2043).
  SERIES_UNITS_BACKFILLED: 'series_units_backfilled_v2',
  READING_SESSIONS_LINKED_TO_READS: 'reading_sessions_linked_to_reads_v1',
  INITIAL_SETUP_COMPLETED_AT: 'initial_setup_completed_at',
  UPDATE_CHECK_ENABLED: 'update_check_enabled',
  MAX_UPLOAD_SIZE_MB: 'max_upload_size_mb',
  HARDCOVER_ENABLED: 'hardcover_enabled',
  API_KEYS_ENABLED: 'api_keys_enabled',
  API_KEYS_MAX_LIFETIME_DAYS: 'api_keys_max_lifetime_days',
} as const;

/** Written only through the API key settings endpoint, which validates them together. */
export const API_KEY_MANAGED_SETTING_KEYS: readonly string[] = [APP_SETTING_KEYS.API_KEYS_ENABLED, APP_SETTING_KEYS.API_KEYS_MAX_LIFETIME_DAYS];

export const MAX_API_KEY_LIFETIME_CAP_DAYS = 3650;

/**
 * AI settings, one key per concern so a client saving one part never clears another. Written only
 * through the AI admin endpoints; `ai.slot_health` only by the server itself.
 */
export const AI_SETTING_KEYS = {
  SLOTS: 'ai.slots',
  FEATURES: 'ai.features',
  BUDGET: 'ai.budget',
  PRIVACY: 'ai.privacy',
  SLOT_HEALTH: 'ai.slot_health',
} as const;

export const AI_MANAGED_SETTING_PREFIX = 'ai.';

export const BOOK_DOCK_MANAGED_SETTING_KEYS: readonly string[] = [
  APP_SETTING_KEYS.BOOK_DOCK_PAUSED,
  APP_SETTING_KEYS.BOOK_DOCK_AUTO_FETCH_METADATA,
  APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_ENABLED,
  APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_THRESHOLD,
  APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_LIBRARY_ID,
  APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_FOLDER_ID,
  APP_SETTING_KEYS.BOOK_DOCK_AUTO_FINALIZE_METADATA_MODE,
  APP_SETTING_KEYS.BOOK_DOCK_UNSORTED_AUTO_JOIN,
  APP_SETTING_KEYS.BOOK_DOCK_UNSORTED_KEEP_ORIGINAL,
];

export const DEFAULT_AUDIT_RETENTION_DAYS = 90;
export const MAX_AUDIT_RETENTION_DAYS = 3650;

export interface OidcFullConfig extends OidcBaseConfig {
  clientSecret: string;
}

export const DEFAULT_OIDC_CONFIG: OidcFullConfig = {
  enabled: false,
  providerName: '',
  issuerUri: '',
  clientId: '',
  clientSecret: '',
  scopes: 'openid profile email',
  claimMapping: { username: 'preferred_username', name: 'name', email: 'email', groups: 'groups' },
  autoProvision: { enabled: false, allowLocalLinking: true, defaultPermissionNames: [] },
};

export const DEFAULT_CLAIM_MAPPING: OidcClaimMapping = {
  username: 'preferred_username',
  name: 'name',
  email: 'email',
  groups: 'groups',
};

export const DEFAULT_AUTO_PROVISION: OidcAutoProvision = {
  enabled: false,
  allowLocalLinking: false,
  defaultPermissionNames: [],
};

export const DEFAULT_LIBRARY_ACCESS_CONFIG: DefaultLibraryAccessConfig = {
  libraryIds: [],
};

export const DEFAULT_AUTHOR_ENRICHMENT_CONFIG: AuthorAutoEnrichmentConfig = {
  enabled: false,
  triggerOnImport: true,
  conditions: {
    neverEnriched: true,
    missingBio: false,
    missingPhoto: false,
  },
};
