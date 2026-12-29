import 'reflect-metadata';
import { BadRequestException, type Type, ValidationPipe } from '@nestjs/common';

import { ListSeriesBooksDto } from './list-series-books.dto';
import { ListSeriesDto } from './list-series.dto';

const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });

const query = <T>(metatype: Type<T>, value: unknown) => pipe.transform(value, { type: 'query', metatype }) as Promise<T>;

describe('ListSeriesDto', () => {
  it('lists every kind for a released client, which names none', async () => {
    const dto = await query(ListSeriesDto, { page: '0', size: '50', sort: 'lastAddedAt', order: 'desc' });

    expect(dto.kind).toBeUndefined();
    expect(dto).toMatchObject({ page: 0, size: 50, sort: 'lastAddedAt', order: 'desc' });
  });

  it('lists one kind, sorted by the newest issue', async () => {
    await expect(query(ListSeriesDto, { kind: 'periodical', sort: 'latestIssue' })).resolves.toMatchObject({
      kind: 'periodical',
      sort: 'latestIssue',
    });
    await expect(query(ListSeriesDto, { kind: 'books' })).resolves.toMatchObject({ kind: 'books' });
  });

  it('rejects an unknown kind', async () => {
    await expect(query(ListSeriesDto, { kind: 'magazine' })).rejects.toThrow(BadRequestException);
  });
});

describe('ListSeriesBooksDto', () => {
  it('names no year for a released client', async () => {
    const dto = await query(ListSeriesBooksDto, { page: '0', size: '50' });

    expect(dto.year).toBeUndefined();
  });

  it.each([
    ['1928', 1928],
    ['1000', 1000],
    ['none', 'none'],
  ])('reads the year %s', async (year, expected) => {
    expect((await query(ListSeriesBooksDto, { year })).year).toBe(expected);
  });

  it.each(['', '28', '2201', '1928.5', '1928-07', 'None', 'all'])('rejects the year "%s"', async (year) => {
    await expect(query(ListSeriesBooksDto, { year })).rejects.toThrow(BadRequestException);
  });
});
