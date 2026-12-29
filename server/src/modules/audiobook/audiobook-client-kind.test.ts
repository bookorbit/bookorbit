import { audiobookClientKind } from './audiobook-client-kind';

describe('audiobookClientKind', () => {
  it.each([
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15', 'browser'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148', 'browser'],
    ['BookOrbit/412 CFNetwork/1568.100.1 Darwin/24.0.0', 'app'],
    ['BookOrbit Watch App/412 CFNetwork/1568.100.1 Darwin/24.0.0', 'app'],
    ['SomeClient/1.0 CFNetwork/1498.700.2', 'app'],
    ['Something Darwin/23.6.0', 'app'],
    ['BookOrbit', 'app'],
    ['curl/8.7.1', 'other'],
    ['KOReader/2024.11', 'other'],
    ['', 'other'],
    [undefined, 'other'],
    [null, 'other'],
  ] as const)('reads %j as %s', (userAgent, kind) => {
    expect(audiobookClientKind(userAgent)).toBe(kind);
  });
});
