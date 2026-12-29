import 'reflect-metadata';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { DeleteBookReadingSessionsDto, MoveBookReadingSessionsDto } from './book-reading-sessions-selection.dto';

const START = '2026-04-15T10:00:00.000Z';

async function errorsFor(type: typeof DeleteBookReadingSessionsDto, value: Record<string, unknown>) {
  return (await validate(plainToInstance(type, value))).map((error) => error.property);
}

const ids = (count: number) => Array.from({ length: count }, (_, index) => index + 1);

describe('sessions chosen by their reader', () => {
  it.each([[[1]], [[3, 1, 2]], [ids(500)]])('accepts a list of ids', async (sessionIds) => {
    expect(await errorsFor(DeleteBookReadingSessionsDto, { sessionIds })).toEqual([]);
    expect(await errorsFor(MoveBookReadingSessionsDto, { sessionIds, startedAt: START })).toEqual([]);
  });

  it.each([
    ['nothing', undefined],
    ['an empty list', []],
    ['more than a request may name', ids(501)],
    ['an id twice', [4, 4]],
    ['a text id', ['4']],
    ['zero', [0]],
    ['an id no row can have', [2_147_483_648]],
  ])('refuses %s', async (_label, sessionIds) => {
    expect(await errorsFor(DeleteBookReadingSessionsDto, { sessionIds })).toEqual(['sessionIds']);
    expect(await errorsFor(MoveBookReadingSessionsDto, { sessionIds, startedAt: START })).toEqual(['sessionIds']);
  });

  it('needs a start to move to', async () => {
    expect(await errorsFor(MoveBookReadingSessionsDto, { sessionIds: [1] })).toEqual(['startedAt']);
    expect(await errorsFor(MoveBookReadingSessionsDto, { sessionIds: [1], startedAt: 'soon' })).toEqual(['startedAt']);
  });
});
