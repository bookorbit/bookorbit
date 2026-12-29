import { readFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

/**
 * Minimal .env loader - no dependency. Real environment variables win,
 * so exported vars override anything in the file.
 */
export function loadEnvFile(path = '.env'): void {
  let content: string;
  try {
    content = readFileSync(resolve(path), 'utf8');
  } catch {
    return; // no .env file - rely on the environment
  }
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

export interface Config {
  url: string;
  apiKey?: string;
  username: string;
  password: string;
  vaultPath: string;
  outputDir: string;
  quiet: boolean;
  sessionFile: string;
  deviceLabel: string;
}

export class ConfigError extends Error {}

function requires(value: string | undefined, name: string): string {
  if (!value) {
    throw new ConfigError(`Missing required configuration: ${name}. Set it in .env or pass it as a flag (see README).`);
  }
  return value;
}

/**
 * Parse CLI flags. Supported:
 *   --url, --username, --password   BookOrbit connection (override .env)
 *   --api-key=<key>                 use an API key instead of a login session
 *   --vault=<dir>                   Obsidian vault path (override .env)
 *   --out=<dir>                     subfolder inside the vault
 *   --session-file=<path>           persisted login session path
 *   --quiet                         suppress progress output (for cron)
 *   --help                          print usage
 */
const BOOLEAN_FLAGS = new Set(['quiet']);

export function loadConfig(argv: string[]): Config {
  const flags = new Map<string, string>();
  let help = false;
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(arg);
    if (!m) continue;
    if (m[2] === undefined && !BOOLEAN_FLAGS.has(m[1])) {
      throw new ConfigError(`--${m[1]} requires a value.`);
    }
    flags.set(m[1], m[2] ?? 'true');
  }

  if (help) {
    printUsage();
    process.exit(0);
  }

  const apiKey = (flags.get('api-key') ?? process.env.BOOKORBIT_API_KEY)?.trim() || undefined;
  const config: Config = {
    url: requires(flags.get('url') ?? process.env.BOOKORBIT_URL, 'BOOKORBIT_URL'),
    apiKey,
    username: apiKey ? '' : requires(flags.get('username') ?? process.env.BOOKORBIT_USERNAME, 'BOOKORBIT_USERNAME'),
    password: apiKey ? '' : requires(flags.get('password') ?? process.env.BOOKORBIT_PASSWORD, 'BOOKORBIT_PASSWORD'),
    vaultPath: requires(flags.get('vault') ?? process.env.OBSIDIAN_VAULT_PATH, 'OBSIDIAN_VAULT_PATH'),
    outputDir: flags.get('out') ?? process.env.OBSIDIAN_OUTPUT_DIR ?? 'BookOrbit',
    quiet: flags.get('quiet') === 'true',
    sessionFile: flags.get('session-file') ?? process.env.BOOKORBIT_SESSION_FILE ?? join(process.cwd(), '.bookorbit-session.json'),
    deviceLabel: process.env.BOOKORBIT_DEVICE_LABEL ?? 'bookorbit-to-obsidian sync',
  };

  config.url = config.url.replace(/\/+$/, '');
  const outputSegments = config.outputDir.split(/[\\/]+/).filter(Boolean);
  if (outputSegments.some((segment) => segment === '.' || segment === '..')) {
    throw new ConfigError('OBSIDIAN_OUTPUT_DIR must stay inside the vault.');
  }
  config.outputDir = outputSegments.join('/') || 'BookOrbit';

  const vaultRoot = resolve(config.vaultPath);
  const outputRoot = resolve(vaultRoot, config.outputDir);
  const fromVault = relative(vaultRoot, outputRoot);
  if (fromVault === '..' || fromVault.startsWith(`..${sep}`) || isAbsolute(fromVault)) {
    throw new ConfigError('OBSIDIAN_OUTPUT_DIR must stay inside the vault.');
  }

  return config;
}

function printUsage(): void {
  console.log(`BookOrbit -> Obsidian highlights sync

Usage:
  pnpm --filter @bookorbit/obsidian-sync run sync [flags]

Flags:
  --url=<url>            BookOrbit server URL (override .env)
  --api-key=<key>        API key instead of a login (skips password/session)
  --username=<u>         login username
  --password=<p>         login password
  --vault=<dir>          Obsidian vault path
  --out=<dir>            subfolder inside the vault (default: BookOrbit)
  --session-file=<path>  persisted login session (default: .bookorbit-session.json)
  --quiet                suppress progress output (intended for cron)
  --help                 this help

Environment: BOOKORBIT_URL, BOOKORBIT_API_KEY, BOOKORBIT_USERNAME,
             BOOKORBIT_PASSWORD, OBSIDIAN_VAULT_PATH, OBSIDIAN_OUTPUT_DIR,
             BOOKORBIT_SESSION_FILE, BOOKORBIT_DEVICE_LABEL`);
}
