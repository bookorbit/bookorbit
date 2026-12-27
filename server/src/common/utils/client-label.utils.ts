import type { RequestUser } from '../types/request-user';

export const CLIENT_LABEL_MAX_LENGTH = 100;

/** `BookOrbit/3.14.0 (iPhone; iOS 26.2)`: how the BookOrbit apps name the device they run on. */
const APP_AGENT = /^BookOrbit\/\S+ \(([^;)]+)/;

const SYSTEMS: readonly (readonly [RegExp, string])[] = [
  [/iPhone|iPod/, 'iPhone'],
  [/iPad/, 'iPad'],
  // Ahead of Linux, which Android and ChromeOS also name.
  [/Android/, 'Android'],
  [/CrOS/, 'ChromeOS'],
  [/Windows/, 'Windows'],
  [/Macintosh/, 'Mac'],
  [/Linux/, 'Linux'],
];

// Ordered: every Chromium browser also claims Chrome, and nearly every browser claims Safari.
const BROWSERS: readonly (readonly [RegExp, string])[] = [
  [/\bEdg(?:e|A|iOS)?\//, 'Edge'],
  [/\b(?:OPR|OPiOS|Opera)\//, 'Opera'],
  [/\bSamsungBrowser\//, 'Samsung Internet'],
  [/\b(?:Firefox|FxiOS)\//, 'Firefox'],
  [/\b(?:Chrome|Chromium|CriOS)\//, 'Chrome'],
  [/\bVersion\/\S+.*\bSafari\//, 'Safari'],
];

// Engines that only run on a real Mac. An iPad asks for desktop sites by default and then says it
// is a Macintosh, so a WebKit browser naming one may be either.
const DESKTOP_ENGINE = /\b(?:Chrome|Chromium|Firefox)\//;

function firstMatch(rules: readonly (readonly [RegExp, string])[], value: string): string | null {
  return rules.find(([pattern]) => pattern.test(value))?.[1] ?? null;
}

/** A name fit for one line on a small screen, or null when nothing readable is left. */
export function normalizeClientLabel(value: string | null | undefined): string | null {
  const cleaned = value
    ?.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
    .trim()
    .slice(0, CLIENT_LABEL_MAX_LENGTH)
    .replace(/[\uD800-\uDBFF]$/, '')
    .trim();
  return cleaned || null;
}

/**
 * A browser by its product names alone, such as `Chrome (Windows)`. KOReader shows the label as it
 * arrives and cannot translate it, so it never carries an ordinary word.
 */
export function browserLabel(userAgent: string | null | undefined): string | null {
  if (!userAgent?.includes('Mozilla/')) return null;
  const browser = firstMatch(BROWSERS, userAgent);
  const system = firstMatch(SYSTEMS, userAgent);
  const known = system === 'Mac' && !DESKTOP_ENGINE.test(userAgent) ? null : system;
  if (browser && known) return `${browser} (${known})`;
  return browser ?? known;
}

/**
 * What to call the client behind a request when naming where a reading position came from. The
 * device an app names on the request comes first: a session keeps the label it signed in with.
 */
export function clientLabel(user: Pick<RequestUser, 'credential'> | null | undefined, userAgent: string | null | undefined): string | null {
  const credential = user?.credential;
  if (credential?.kind === 'api_key') return normalizeClientLabel(credential.keyName);
  return normalizeClientLabel(userAgent?.match(APP_AGENT)?.[1]) ?? normalizeClientLabel(credential?.deviceLabel) ?? browserLabel(userAgent);
}
