import { describe, expect, it } from 'vitest';

import { postgresTimeZone } from './postgres-timezone';

describe('postgresTimeZone', () => {
  it.each([
    'Africa/Asmera',
    'America/Buenos_Aires',
    'America/Catamarca',
    'America/Cordoba',
    'America/Godthab',
    'America/Indianapolis',
    'America/Jujuy',
    'America/Louisville',
    'America/Mendoza',
    'Asia/Calcutta',
    'Asia/Choibalsan',
    'Asia/Katmandu',
    'Asia/Rangoon',
    'Asia/Saigon',
    'Atlantic/Faeroe',
    'Australia/LHI',
    'Canada/Newfoundland',
    'Europe/Kiev',
    'Europe/Uzhgorod',
    'Europe/Zaporozhye',
    'Japan',
    'Pacific/Enderbury',
    'Pacific/Ponape',
    'Pacific/Truk',
    'US/Eastern',
  ])('replaces %s without shifting the local clock in winter or summer', (alias) => {
    const target = postgresTimeZone(alias);
    expect(target).not.toBe(alias);
    expect(postgresTimeZone(target)).toBe(target);

    const clock = (timeZone: string) => new Intl.DateTimeFormat('en', { timeZone, dateStyle: 'short', timeStyle: 'short' });
    const before = clock(alias);
    const after = clock(target);
    for (const month of [0, 6]) {
      const instant = Date.UTC(2026, month, 15, 18, 30);
      expect(after.format(instant)).toBe(before.format(instant));
    }
  });

  it('matches aliases case-insensitively like Intl', () => {
    expect(postgresTimeZone('asia/CALCUTTA')).toBe('Asia/Kolkata');
  });

  it.each([
    ['CST6CDT', 'America/Chicago'],
    ['EST5EDT', 'America/New_York'],
    ['MST7MDT', 'America/Denver'],
    ['PST8PDT', 'America/Los_Angeles'],
  ])('keeps historical daylight saving rules for %s', (alias, target) => {
    expect(postgresTimeZone(alias)).toBe(target);
  });

  it.each(['UTC', 'CET', 'EST', 'Etc/GMT+5', 'Asia/Kolkata', 'America/New_York', 'Europe/Kyiv', 'Pacific/Auckland'])('preserves %s', (zone) => {
    expect(postgresTimeZone(zone)).toBe(zone);
  });
});
