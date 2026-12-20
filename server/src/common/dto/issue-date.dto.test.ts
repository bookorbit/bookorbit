import 'reflect-metadata';
import { BadRequestException, ValidationPipe } from '@nestjs/common';

import { IssueDateDto } from './issue-date.dto';

const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });

const validate = (body: unknown) => pipe.transform(body, { type: 'body', metatype: IssueDateDto }) as Promise<IssueDateDto>;

describe('IssueDateDto', () => {
  it.each([
    ['a day', { date: '1928-07-15', precision: 'day', endDate: null }],
    ['a range of days', { date: '2024-05-08', precision: 'day', endDate: '2024-05-14' }],
    ['a double month across New Year', { date: '1923-12-01', precision: 'month', endDate: '1924-01-01' }],
    ['a year', { date: '1928-01-01', precision: 'year', endDate: null }],
    ['a leap day', { date: '1928-02-29', precision: 'day', endDate: null }],
    ['the oldest year', { date: '1000-01-01', precision: 'year', endDate: null }],
  ])('accepts %s', async (_case, body) => {
    await expect(validate(body)).resolves.toEqual(body);
  });

  it.each([
    ['a date that does not exist', { date: '2023-02-29', precision: 'day', endDate: null }],
    ['an end that does not exist', { date: '2023-02-01', precision: 'day', endDate: '2023-02-30' }],
    ['a month without a day', { date: '1928-07', precision: 'month', endDate: null }],
    ['a timestamp', { date: '1928-07-01T00:00:00Z', precision: 'day', endDate: null }],
    ['a year before the year 1000', { date: '0999-07-01', precision: 'day', endDate: null }],
    ['a year past the year 2199', { date: '2200-07-01', precision: 'day', endDate: null }],
    ['an end before the start', { date: '1928-07-15', precision: 'day', endDate: '1928-07-14' }],
    ['an end on the start', { date: '1928-07-01', precision: 'month', endDate: '1928-07-01' }],
    ['an unknown precision', { date: '1928-07-01', precision: 'week', endDate: null }],
    ['no precision', { date: '1928-07-01', endDate: null }],
    ['no word on the end', { date: '1928-07-01', precision: 'month' }],
    ['no date', { date: null, precision: 'month', endDate: null }],
    ['an unknown field', { date: '1928-07-01', precision: 'month', endDate: null, label: 'July' }],
  ])('rejects %s', async (_case, body) => {
    await expect(validate(body)).rejects.toThrow(BadRequestException);
  });
});
