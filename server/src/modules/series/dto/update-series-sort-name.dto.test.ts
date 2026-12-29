import 'reflect-metadata';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { SERIES_SORT_NAME_MAX_LENGTH } from '@bookorbit/types';
import { UpdateSeriesSortNameDto } from './update-series-sort-name.dto';

const parse = (body: unknown) => plainToInstance(UpdateSeriesSortNameDto, body);

describe('UpdateSeriesSortNameDto', () => {
  it('accepts a Sort Name and trims it', async () => {
    const dto = parse({ sortName: '  Hobbit, The  ' });

    expect(await validate(dto)).toHaveLength(0);
    expect(dto.sortName).toBe('Hobbit, The');
  });

  it('accepts null, which returns the series to automatic', async () => {
    const dto = parse({ sortName: null });

    expect(await validate(dto)).toHaveLength(0);
    expect(dto.sortName).toBeNull();
  });

  it('accepts a blank string and leaves the service to read it as a reset', async () => {
    const dto = parse({ sortName: '   ' });

    expect(await validate(dto)).toHaveLength(0);
    expect(dto.sortName).toBe('');
  });

  it('takes the longest Sort Name the column holds and rejects one more character', async () => {
    expect(await validate(parse({ sortName: 'a'.repeat(SERIES_SORT_NAME_MAX_LENGTH) }))).toHaveLength(0);
    expect(await validate(parse({ sortName: 'a'.repeat(SERIES_SORT_NAME_MAX_LENGTH + 1) }))).not.toHaveLength(0);
  });

  it.each([{}, { sortName: 7 }])('rejects an omitted or invalid value', async (body) => {
    expect(await validate(parse(body))).not.toHaveLength(0);
  });
});
