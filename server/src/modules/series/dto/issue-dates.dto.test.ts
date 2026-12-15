import 'reflect-metadata';
import { BadRequestException, type Type, ValidationPipe } from '@nestjs/common';
import { ISSUE_DATE_EDIT_LIMIT } from '@bookorbit/types';

import { ListIssueDatesDto, SeriesYearsDto, UpdateIssueDatesDto } from './issue-dates.dto';

const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });

const body = (value: unknown) => pipe.transform(value, { type: 'body', metatype: UpdateIssueDatesDto }) as Promise<UpdateIssueDatesDto>;
const query = <T>(metatype: Type<T>, value: unknown) => pipe.transform(value, { type: 'query', metatype }) as Promise<T>;

describe('UpdateIssueDatesDto', () => {
  it('accepts answers for every file name shape', async () => {
    const answers = { 'NN-YYYY': 'issue', 'YYYY-NN': 'month', 'YYYY/NN': 'issue', 'NN-NN-YYYY': 'day-first', 'YYYY-NN-NN': 'months' };

    await expect(body({ answers })).resolves.toMatchObject({ answers });
  });

  it.each([
    ['an unknown shape', { 'YY-NN': 'month' }],
    ['an answer of another shape', { 'NN-YYYY': 'day-first' }],
    ['an unknown answer', { 'NN-YYYY': 'week' }],
    ['no answer', { 'NN-YYYY': null }],
    ['a list', ['month']],
    ['a word', 'month'],
  ])('rejects answers with %s', async (_case, answers) => {
    await expect(body({ answers })).rejects.toThrow(BadRequestException);
  });

  it('accepts an edit of every field, and one that clears them', async () => {
    const edit = {
      bookId: 7,
      date: { date: '1928-07-01', precision: 'month', endDate: '1928-08-01' },
      number: '4',
      numberEnd: '5',
      label: 'Annual',
      special: true,
    };
    const cleared = { bookId: 8, date: null, number: null, numberEnd: null, label: null, special: false };

    await expect(body({ edits: [edit, cleared] })).resolves.toEqual({ edits: [edit, cleared] });
  });

  it.each([
    ['no book', { number: '4' }],
    ['a book id that is no id', { bookId: 0 }],
    ['a number that is no number', { bookId: 7, number: 'four' }],
    ['an end that is no number', { bookId: 7, numberEnd: '5a' }],
    ['a label past its length', { bookId: 7, label: 'x'.repeat(201) }],
    ['a word for special', { bookId: 7, special: 'yes' }],
    ['a date that does not exist', { bookId: 7, date: { date: '1928-02-30', precision: 'day', endDate: null } }],
    ['a range that ends before it starts', { bookId: 7, date: { date: '1928-08-01', precision: 'month', endDate: '1928-07-01' } }],
    ['a date as text', { bookId: 7, date: '1928-07-01' }],
    ['an unknown field', { bookId: 7, title: 'July' }],
  ])('rejects an edit with %s', async (_case, edit) => {
    await expect(body({ edits: [edit] })).rejects.toThrow(BadRequestException);
  });

  it('takes a limited number of edits at once', async () => {
    const edits = (count: number) => Array.from({ length: count }, (_, index) => ({ bookId: index + 1 }));

    await expect(body({ edits: edits(ISSUE_DATE_EDIT_LIMIT) })).resolves.toBeInstanceOf(UpdateIssueDatesDto);
    await expect(body({ edits: edits(ISSUE_DATE_EDIT_LIMIT + 1) })).rejects.toThrow(BadRequestException);
  });
});

describe('ListIssueDatesDto', () => {
  it('lists the first hundred undated issues unless told otherwise', async () => {
    await expect(query(ListIssueDatesDto, {})).resolves.toEqual({ scope: 'undated', page: 0, size: 100 });
    await expect(query(ListIssueDatesDto, { scope: 'all', page: '2', size: '200', libraryId: '3' })).resolves.toEqual({
      scope: 'all',
      page: 2,
      size: 200,
      libraryId: 3,
    });
  });

  it.each([{ scope: 'dated' }, { page: '-1' }, { size: '0' }, { size: '201' }, { libraryId: 'x' }])('rejects %o', async (value) => {
    await expect(query(ListIssueDatesDto, value)).rejects.toThrow(BadRequestException);
  });
});

describe('SeriesYearsDto', () => {
  it('reads a library and the edition setting from a query string', async () => {
    await expect(query(SeriesYearsDto, {})).resolves.toEqual({});
    await expect(query(SeriesYearsDto, { libraryId: '3', collapseLinked: 'true' })).resolves.toEqual({ libraryId: 3, collapseLinked: true });
    await expect(query(SeriesYearsDto, { collapseLinked: 'false' })).resolves.toEqual({ collapseLinked: false });
    await expect(query(SeriesYearsDto, { libraryId: '0' })).rejects.toThrow(BadRequestException);
  });
});
