import type { ApiKeyCredential } from '../types/request-user';
import { browserLabel, clientLabel, CLIENT_LABEL_MAX_LENGTH, normalizeClientLabel } from './client-label.utils';

const WEBKIT = 'AppleWebKit/605.1.15 (KHTML, like Gecko)';
const CHROMIUM = 'AppleWebKit/537.36 (KHTML, like Gecko)';
const CHROME_WINDOWS = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROMIUM} Chrome/151.0.0.0 Safari/537.36`;
const SHIPPED_IOS = 'BookOrbit/412 CFNetwork/1568.100.1 Darwin/24.0.0';

const session = (deviceLabel?: string | null) => ({ credential: { kind: 'session' as const, sessionId: 3, deviceLabel } });
const apiKey = (keyName: string) => ({ credential: { kind: 'api_key', keyName } as ApiKeyCredential });

describe('browserLabel', () => {
  it.each([
    [CHROME_WINDOWS, 'Chrome (Windows)'],
    [`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${CHROMIUM} Chrome/151.0.0.0 Safari/537.36`, 'Chrome (Mac)'],
    [`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROMIUM} Chrome/151.0.0.0 Safari/537.36 Edg/151.0.0.0`, 'Edge (Windows)'],
    [`Mozilla/5.0 (X11; Linux x86_64) ${CHROMIUM} Chrome/151.0.0.0 Safari/537.36 OPR/120.0.0.0`, 'Opera (Linux)'],
    [`Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) ${CHROMIUM} Chrome/151.0.0.0 Safari/537.36`, 'Chrome (ChromeOS)'],
    [`Mozilla/5.0 (Linux; Android 10; K) ${CHROMIUM} Chrome/151.0.0.0 Mobile Safari/537.36`, 'Chrome (Android)'],
    [`Mozilla/5.0 (Linux; Android 10; K) ${CHROMIUM} SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36`, 'Samsung Internet (Android)'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:145.0) Gecko/20100101 Firefox/145.0', 'Firefox (Mac)'],
    [`Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) ${WEBKIT} Version/26.0 Mobile/15E148 Safari/604.1`, 'Safari (iPhone)'],
    [`Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) ${WEBKIT} CriOS/151.0.0.0 Mobile/15E148 Safari/604.1`, 'Chrome (iPhone)'],
    [`Mozilla/5.0 (iPad; CPU OS 18_7 like Mac OS X) ${WEBKIT} FxiOS/145.0 Mobile/15E148 Safari/604.1`, 'Firefox (iPad)'],
  ])('names the browser and system of %s', (userAgent, label) => {
    expect(browserLabel(userAgent)).toBe(label);
  });

  it.each([
    [`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${WEBKIT} Version/26.0 Safari/605.1.15`, 'Safari'],
    [`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${WEBKIT} CriOS/151 Version/26.0 Safari/605.1.15`, 'Chrome'],
    [`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${WEBKIT}`, null],
  ])('does not call it a Mac when an iPad sends the same agent: %s', (userAgent, label) => {
    expect(browserLabel(userAgent)).toBe(label);
  });

  it('names the system alone for a web app opened from the home screen', () => {
    expect(browserLabel(`Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) ${WEBKIT} Mobile/15E148`)).toBe('iPhone');
  });

  it.each([undefined, null, '', 'curl/8.7.1', 'ktor-client', 'Mozilla/5.0'])('has no name for %j', (userAgent) => {
    expect(browserLabel(userAgent)).toBeNull();
  });
});

describe('clientLabel', () => {
  it('takes the device a BookOrbit app names on the request over the label its session signed in with', () => {
    expect(clientLabel(session('iOS'), 'BookOrbit/1.17.0 (iPhone; iOS 26.2)')).toBe('iPhone');
    expect(clientLabel(session('iOS'), 'BookOrbit/1.17.0 (iPad; iOS 26.2)')).toBe('iPad');
  });

  it('uses the session label for app builds that do not name their device', () => {
    expect(clientLabel(session('iOS'), SHIPPED_IOS)).toBe('iOS');
    expect(clientLabel(session('Google Pixel 9'), 'ktor-client')).toBe('Google Pixel 9');
  });

  it('names the browser for a web session, which signs in without a label', () => {
    expect(clientLabel(session(null), CHROME_WINDOWS)).toBe('Chrome (Windows)');
  });

  it('names an API key by its own name, whatever it sends', () => {
    expect(clientLabel(apiKey('Absorb'), 'BookOrbit/1.17.0 (iPhone; iOS 26.2)')).toBe('Absorb');
  });

  it('is null when nothing identifies the client', () => {
    expect(clientLabel(session(null), SHIPPED_IOS)).toBeNull();
    expect(clientLabel(undefined, undefined)).toBeNull();
    expect(clientLabel(session('  '), 'BookOrbit/1.17.0 ( ; iOS 26.2)')).toBeNull();
  });
});

describe('normalizeClientLabel', () => {
  it('keeps a label to one clean line', () => {
    expect(normalizeClientLabel('  Reading\n\tKobo\u0000 \u202e2  ')).toBe('Reading Kobo 2');
    expect(normalizeClientLabel('é'.repeat(300))).toHaveLength(CLIENT_LABEL_MAX_LENGTH);
    expect(normalizeClientLabel(' \n ')).toBeNull();
  });

  it('does not cut a character in half', () => {
    expect(normalizeClientLabel('a'.repeat(CLIENT_LABEL_MAX_LENGTH - 1) + '📚')).toBe('a'.repeat(CLIENT_LABEL_MAX_LENGTH - 1));
  });
});
