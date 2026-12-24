import 'reflect-metadata';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { UpdateBookReadingSessionDto } from './update-book-reading-session.dto';

async function errorsFor(value: Record<string, unknown>) {
  return (await validate(plainToInstance(UpdateBookReadingSessionDto, value))).map((error) => error.property);
}

describe('UpdateBookReadingSessionDto', () => {
  it.each([
    {},
    { startedAt: '2026-04-15T10:00:00.000Z' },
    { durationSeconds: 10 },
    { durationSeconds: 86_400 },
    { endProgress: 0 },
    { endProgress: 100 },
    { endProgress: null },
    { startedAt: '2026-04-15T10:00:00.000Z', durationSeconds: 1800, endProgress: 41.3 },
  ])('accepts %j', async (value) => {
    expect(await errorsFor(value)).toEqual([]);
  });

  it.each([
    ['startedAt', 'yesterday'],
    ['durationSeconds', 9],
    ['durationSeconds', 86_401],
    ['durationSeconds', 60.5],
    ['endProgress', -0.1],
    ['endProgress', 100.1],
    ['endProgress', '50'],
  ])('refuses %s = %s', async (field, value) => {
    expect(await errorsFor({ [field]: value })).toEqual([field]);
  });
});
