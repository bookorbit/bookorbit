import { describe, expect, it } from 'vitest';

import { toAchievementCutoff } from './achievement-cutoff';

describe('toAchievementCutoff', () => {
  it('counts from the first instant of a day whose midnight a clock change skips', () => {
    expect(toAchievementCutoff('2026-09-06', 'America/Santiago')).toEqual({ day: '2026-09-06', from: new Date('2026-09-06T04:00:00.000Z') });
  });
});
