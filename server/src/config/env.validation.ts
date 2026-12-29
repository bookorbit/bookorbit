import { parseIntoClientConfig } from 'pg-connection-string';
import { isAbsolute } from 'node:path';
import { isIP } from 'node:net';
import { z } from 'zod';

import { DEV_CLIENT_ORIGIN } from './dev-client-origin';

/** The value `.env.example` ships and `authConfig` falls back to, so it is public. */
const DEFAULT_JWT_SECRET = 'change-me-in-production';
const BOOLEAN_ENV_VALUES = ['true', 'false', '1', '0', 'yes', 'no', 'on', 'off'];
const TRUST_PROXY_BOOLEAN_VALUES = ['true', 'false', 'yes', 'no', 'on', 'off'];

function isValidPostgresConnectionString(value: string): boolean {
  if (!value.trim()) {
    return false;
  }

  if (!/^postgres(?:ql)?:\/\//i.test(value)) {
    return false;
  }

  try {
    parseIntoClientConfig(value);
    return true;
  } catch {
    return false;
  }
}

function isEnabledFlag(value: string | undefined): boolean {
  return value !== undefined && ['true', '1', 'yes', 'on'].includes(value);
}

function booleanEnvFlag(name: string) {
  return z
    .string()
    .trim()
    .toLowerCase()
    .refine((val) => BOOLEAN_ENV_VALUES.includes(val), {
      message: `${name} must be one of ${BOOLEAN_ENV_VALUES.join('/')}`,
    })
    .optional();
}

function trustProxyEnv() {
  return z
    .string()
    .trim()
    .refine((value) => value === '' || TRUST_PROXY_BOOLEAN_VALUES.includes(value.toLowerCase()) || Number.isNaN(Number(value)), {
      message: 'TRUST_PROXY must be a boolean value or trusted proxy IP/CIDR; numeric hop counts are not supported',
    })
    .optional();
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z
    .string()
    .trim()
    .refine((value) => value === '' || isIP(value) !== 0, 'HOST must be an IPv4 or IPv6 address without a port or brackets')
    .optional(),
  DATABASE_URL: z.string().refine(isValidPostgresConnectionString, 'DATABASE_URL must be a valid PostgreSQL connection string').optional(),
  JWT_SECRET: z.string().min(16, 'JWT_SECRET must be at least 16 characters'),
  JWT_EXPIRES_IN: z.string().default('15m'),
  JWT_REFRESH_EXPIRES_IN: z.string().default('7d'),
  SETUP_BOOTSTRAP_TOKEN: z.string().optional(),
  DISABLE_LOCAL_AUTH: booleanEnvFlag('DISABLE_LOCAL_AUTH'),
  PUBLIC_DEMO: booleanEnvFlag('PUBLIC_DEMO'),
  MAGIC_LINK_TURNSTILE_SITE_KEY: z.string().trim().optional(),
  MAGIC_LINK_TURNSTILE_SECRET_KEY: z.string().trim().optional(),
  MAGIC_LINK_TURNSTILE_HOSTNAME: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.union([z.literal(''), z.hostname()]))
    .optional(),
  APP_DATA_PATH: z.string().default('/data'),
  COVER_SLOTS_BACKFILL_MODE: z.enum(['background', 'sync', 'skip']).optional(),
  BOOK_DOCK_PATH: z
    .string()
    .transform((val) => val.trim())
    .optional(),
  LIBRARY_BROWSE_ROOT: z
    .string()
    .transform((val) => val.trim())
    .optional(),
  FILE_WRITE_DEBOUNCE_MS: z.coerce.number().int().positive().optional(),
  FILE_WRITE_MAX_CONCURRENT_WRITES: z.coerce.number().int().positive().optional(),
  BULK_RUNS_MAX_CONCURRENT: z.coerce.number().int().positive().max(20).optional(),
  DJVU_MAX_CONCURRENT: z.coerce.number().int().positive().max(8).optional(),
  DJVU_TIMEOUT_MS: z.coerce.number().int().positive().max(120_000).optional(),
  DJVU_MAX_SOURCE_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .max(512 * 1024 * 1024)
    .optional(),
  DJVU_CACHE_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .max(512 * 1024 * 1024)
    .optional(),
  AUDIOLESS_EPUB_MAX_CONCURRENT_BUILDS: z.coerce.number().int().positive().max(32).optional(),
  AUDIOLESS_EPUB_MAX_SOURCE_ENTRIES: z.coerce.number().int().positive().optional(),
  AUDIOLESS_EPUB_MAX_METADATA_BYTES: z.coerce.number().int().positive().optional(),
  AUDIOLESS_EPUB_MAX_OUTPUT_BYTES: z.coerce.number().int().positive().optional(),
  READ_ALOUD_WORKER_URL: z
    .string()
    .trim()
    .refine((value) => value === '' || /^https?:\/\//i.test(value), 'READ_ALOUD_WORKER_URL must use http or https')
    .optional(),
  // docker-compose.yml passes this as `${READ_ALOUD_WORKER_TOKEN:-}`, so every install that has not
  // opted in starts with an empty value; empty means unset, as it does for the worker URL.
  READ_ALOUD_WORKER_TOKEN: z
    .string()
    .trim()
    .refine((value) => value === '' || value.length >= 16, 'READ_ALOUD_WORKER_TOKEN must contain at least 16 characters')
    .optional(),
  READ_ALOUD_MAX_OUTPUT_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .max(100 * 1024 * 1024 * 1024)
    .optional(),
  READ_ALOUD_WORKER_REQUEST_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .positive()
    .max(5 * 60_000)
    .optional(),
  CLIENT_URL: z.string().url().optional(),
  APP_URL: z.string().url().default(DEV_CLIENT_ORIGIN),
  TRUST_PROXY: trustProxyEnv(),
  EMAIL_ENCRYPTION_KEY: z.string().optional(),
  MIGRATION_ENCRYPTION_KEY: z.string().optional(),
  BOOK_REQUEST_ENCRYPTION_KEY: z.string().optional(),
  AI_ENCRYPTION_KEY: z.string().optional(),
  NOTIFICATION_ENCRYPTION_KEY: z.string().optional(),
  MIGRATION_IMPORT_ROOT: z
    .string()
    .transform((val) => val.trim())
    .refine((val) => val === '' || isAbsolute(val), 'MIGRATION_IMPORT_ROOT must be an absolute path')
    .optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).optional(),
  OIDC_ALLOW_LOCAL_ISSUERS: booleanEnvFlag('OIDC_ALLOW_LOCAL_ISSUERS'),
  CSP_ALLOW_CLOUDFLARE_INSIGHTS: booleanEnvFlag('CSP_ALLOW_CLOUDFLARE_INSIGHTS'),
  SWAGGER_ENABLED: booleanEnvFlag('SWAGGER_ENABLED'),
  KOBO_CLOUDSCRAPER_PYTHON: z
    .string()
    .transform((val) => val.trim())
    .optional(),
  GITHUB_RELEASES_REPO: z
    .string()
    .transform((val) => val.trim())
    .optional(),
  GITHUB_RELEASES_TOKEN: z
    .string()
    .transform((val) => val.trim())
    .optional(),
  METADATA_PROVIDER_DIRECTORY_URL: z
    .string()
    .trim()
    .refine(
      (value) => value === '' || value.toLowerCase() === 'off' || /^https:\/\//i.test(value),
      'METADATA_PROVIDER_DIRECTORY_URL must be an https URL or off',
    )
    .optional(),
  KOREADER_PLUGIN_PATH: z
    .string()
    .transform((val) => val.trim())
    .optional(),
  FFMPEG_PATH: z
    .string()
    .transform((val) => val.trim())
    .optional(),
  AUDIO_SCAN_READER: z
    .string()
    .transform((val) => val.trim().toLowerCase())
    .pipe(z.enum(['builtin', 'ffprobe']))
    .optional(),
});

export function validateEnv(config: Record<string, unknown>) {
  const result = envSchema.safeParse(config);
  if (!result.success) {
    const errors = result.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Environment validation failed:\n${errors}`);
  }
  // Judged on the parsed NODE_ENV, not process.env: the config module validates before it copies
  // a value from .env into the process environment, so process.env can still be unset here.
  if (result.data.NODE_ENV === 'production' && result.data.JWT_SECRET.trim() === DEFAULT_JWT_SECRET) {
    throw new Error('Environment validation failed:\n  JWT_SECRET: JWT_SECRET must be changed from the default value in production');
  }
  if (result.data.NODE_ENV === 'production' && !result.data.SETUP_BOOTSTRAP_TOKEN?.trim()) {
    throw new Error('Environment validation failed:\n  SETUP_BOOTSTRAP_TOKEN: SETUP_BOOTSTRAP_TOKEN is required in production');
  }
  if (result.data.READ_ALOUD_WORKER_URL && !result.data.READ_ALOUD_WORKER_TOKEN) {
    throw new Error(
      'Environment validation failed:\n  READ_ALOUD_WORKER_TOKEN: READ_ALOUD_WORKER_TOKEN is required when the worker URL is configured',
    );
  }
  const { MAGIC_LINK_TURNSTILE_SITE_KEY: siteKey, MAGIC_LINK_TURNSTILE_SECRET_KEY: secretKey, MAGIC_LINK_TURNSTILE_HOSTNAME: hostname } = result.data;
  if (Boolean(siteKey) !== Boolean(secretKey) || (siteKey && siteKey === secretKey)) {
    throw new Error(
      'Environment validation failed:\n  MAGIC_LINK_TURNSTILE_SITE_KEY: MAGIC_LINK_TURNSTILE_SITE_KEY and MAGIC_LINK_TURNSTILE_SECRET_KEY must be set together, to different values',
    );
  }
  if (Boolean(siteKey) !== Boolean(hostname)) {
    throw new Error(
      'Environment validation failed:\n  MAGIC_LINK_TURNSTILE_HOSTNAME: MAGIC_LINK_TURNSTILE_HOSTNAME must be set together with both Turnstile keys',
    );
  }
  if (isEnabledFlag(result.data.PUBLIC_DEMO) && !siteKey) {
    throw new Error('Environment validation failed:\n  PUBLIC_DEMO: PUBLIC_DEMO requires the three MAGIC_LINK_TURNSTILE_* settings');
  }
  return result.data;
}
