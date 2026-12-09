import 'reflect-metadata';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { ReadingStatsQueryDto } from './reading-stats-query.dto';
import { StoppedBooksQueryDto } from './stopped-books-query.dto';
import { UpdateUserSessionTimelineSessionDto } from './update-user-session-timeline-session.dto';
import { UserSessionTimelineQueryDto } from './user-session-timeline-query.dto';
import { UserStatisticsFilterQueryDto } from './user-statistics-filter-query.dto';

describe('User statistics DTOs', () => {
  it('transforms and validates library id filters', async () => {
    const dto = plainToInstance(UserStatisticsFilterQueryDto, { libraryIds: '7' });

    expect(dto.libraryIds).toEqual([7]);
    expect(await validate(dto)).toEqual([]);
  });

  it('accepts a four-digit year or the rolling period and nothing else', async () => {
    const valid = ['2026', '1970', 'last-12-months'].map((period) => plainToInstance(ReadingStatsQueryDto, { period, libraryIds: ['1', '3'] }));
    const invalid = ['26', '2026-01', 'last-12-month', 'LAST-12-MONTHS', ''].map((period) => plainToInstance(ReadingStatsQueryDto, { period }));

    for (const dto of valid) expect(await validate(dto)).toEqual([]);
    expect(valid[0]!.libraryIds).toEqual([1, 3]);
    expect(await validate(plainToInstance(ReadingStatsQueryDto, {}))).toEqual([]);
    for (const dto of invalid) expect((await validate(dto)).length).toBeGreaterThan(0);
  });

  it('requires a known stop stage and allows only known media', async () => {
    const valid = plainToInstance(StoppedBooksQueryDto, { stage: 'after-75', medium: 'listening', period: 'last-12-months' });
    const defaultMedium = plainToInstance(StoppedBooksQueryDto, { stage: 'before-25' });
    const missingStage = plainToInstance(StoppedBooksQueryDto, { medium: 'all' });
    const badStage = plainToInstance(StoppedBooksQueryDto, { stage: 'after-99' });
    const badMedium = plainToInstance(StoppedBooksQueryDto, { stage: '25-to-50', medium: 'watching' });

    expect(await validate(valid)).toEqual([]);
    expect(await validate(defaultMedium)).toEqual([]);
    expect((await validate(missingStage)).length).toBeGreaterThan(0);
    expect((await validate(badStage)).length).toBeGreaterThan(0);
    expect((await validate(badMedium)).length).toBeGreaterThan(0);
  });

  it('enforces session timeline bounds', async () => {
    const timeline = plainToInstance(UserSessionTimelineQueryDto, {
      year: 2026,
      week: 12,
      libraryIds: '9',
    });
    const badTimeline = plainToInstance(UserSessionTimelineQueryDto, {
      year: 1800,
      week: 99,
    });

    expect(timeline.libraryIds).toEqual([9]);
    expect(await validate(timeline)).toEqual([]);
    expect((await validate(badTimeline)).length).toBeGreaterThan(0);
  });

  it('requires ISO timestamps when updating timeline sessions', async () => {
    const valid = plainToInstance(UpdateUserSessionTimelineSessionDto, {
      startedAt: '2026-04-12T10:00:00.000Z',
      endedAt: '2026-04-12T10:30:00.000Z',
    });
    const invalid = plainToInstance(UpdateUserSessionTimelineSessionDto, {
      startedAt: 'not-a-date',
      endedAt: 'still-not-a-date',
    });

    expect(await validate(valid)).toEqual([]);
    expect((await validate(invalid)).length).toBeGreaterThan(0);
  });
});
