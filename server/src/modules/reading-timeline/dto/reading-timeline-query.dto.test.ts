import 'reflect-metadata';

import { type ClassConstructor, plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { ReadingTimelineDayDto, ReadingTimelineDaysDto, ReadingTimelineFilterDto } from './reading-timeline-query.dto';

async function check<T extends object>(type: ClassConstructor<T>, query: Record<string, unknown>) {
  const dto = plainToInstance(type, query);
  const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
  return { dto, refused: errors.map((error) => error.property) };
}

describe('Reading timeline queries', () => {
  it('reads numbers from the address and trims the search', async () => {
    const { dto, refused } = await check(ReadingTimelineDaysDto, {
      libraryId: '3',
      bookId: '40',
      search: '  night owl ',
      medium: 'listening',
      device: 'unknown',
      order: 'oldest',
      cursor: '2026-03-10',
      limit: '31',
    });
    expect(refused).toEqual([]);
    expect(dto).toEqual({
      libraryId: 3,
      bookId: 40,
      search: 'night owl',
      medium: 'listening',
      device: 'unknown',
      order: 'oldest',
      cursor: '2026-03-10',
      limit: 31,
    });
  });

  it('needs nothing, and takes a blank search as none', async () => {
    for (const type of [ReadingTimelineFilterDto, ReadingTimelineDayDto, ReadingTimelineDaysDto]) expect((await check(type, {})).refused).toEqual([]);
    const { dto, refused } = await check(ReadingTimelineFilterDto, { search: '   ' });
    expect(refused).toEqual([]);
    expect(dto.search).toBeUndefined();
  });

  it.each([
    ['libraryId', '0'],
    ['libraryId', '1.5'],
    ['libraryId', '2147483648'],
    ['bookId', 'x'],
    ['bookId', '-1'],
    ['bookId', '2147483648'],
    ['search', 'x'.repeat(201)],
    ['search', ['a', 'b']],
    ['medium', 'watching'],
    ['device', 'toaster'],
    ['order', 'random'],
    ['cursor', '2026-3-1'],
    ['cursor', '2026-03-10T00:00:00Z'],
    ['limit', '0'],
    ['limit', '32'],
    ['offset', '10'],
  ])('refuses %s=%s', async (property, value) => {
    expect((await check(ReadingTimelineDaysDto, { [property]: value })).refused).toEqual([property]);
  });

  it('takes paging only where there are pages', async () => {
    expect((await check(ReadingTimelineFilterDto, { order: 'oldest' })).refused).toEqual(['order']);
    expect((await check(ReadingTimelineDayDto, { order: 'oldest' })).refused).toEqual([]);
    expect((await check(ReadingTimelineDayDto, { cursor: '2026-03-10', limit: '5' })).refused).toEqual(['cursor', 'limit']);
  });
});
