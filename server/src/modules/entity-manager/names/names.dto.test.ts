import { BadRequestException, ValidationPipe, type Type } from '@nestjs/common';
import { NAMES_MAX_GROUP_SIZE, NAMES_MAX_MERGE_GROUPS, NAMES_MAX_PAGE_SIZE, NAMES_MAX_SPLIT, NAMES_MAX_SPLITS } from '@bookorbit/types';

import {
  BlockedGenreDto,
  CreateNameRuleDto,
  DeleteNamesDto,
  KeepApartDto,
  ListNamesDto,
  MergeNamesDto,
  NamePairDto,
  PreviewMergeDto,
  PreviewSplitDto,
  RenameNameDto,
  SetSortNameDto,
  SplitNamesDto,
  UndoNamesDto,
} from './names.dto';

const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
const check = <T>(metatype: Type<T>, value: unknown): Promise<T> => pipe.transform(value, { type: 'body', metatype }) as Promise<T>;
const many = <T>(length: number, make: (index: number) => T): T[] => Array.from({ length }, (_, index) => make(index));

describe('ListNamesDto', () => {
  it('starts on the first page of everything, by name', async () => {
    await expect(check(ListNamesDto, {})).resolves.toMatchObject({ page: 1, pageSize: 50, filter: 'all', sort: 'name', order: 'asc' });
  });

  it('reads the numbers of a query string', async () => {
    await expect(check(ListNamesDto, { page: '3', pageSize: String(NAMES_MAX_PAGE_SIZE) })).resolves.toMatchObject({
      page: 3,
      pageSize: NAMES_MAX_PAGE_SIZE,
    });
  });

  it.each([
    { page: '0' },
    { page: 'two' },
    { pageSize: String(NAMES_MAX_PAGE_SIZE + 1) },
    { filter: 'broken' },
    { sort: 'id' },
    { order: 'up' },
    { search: 'x'.repeat(201) },
    { libraryId: '1' },
  ])('refuses %o', async (query) => {
    await expect(check(ListNamesDto, query)).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('merging', () => {
  const group = (size = 2) => ({ ids: many(size, (index) => index + 1), keepId: 1 });

  it('takes ids of stored names and of values', async () => {
    await expect(check(MergeNamesDto, { groups: [group()], updateFiles: true, remember: false })).resolves.toBeInstanceOf(MergeNamesDto);
    await expect(check(MergeNamesDto, { groups: [{ ids: ['Tor', 'Orbit'], keepId: 'Tor', finalName: 'Tor Books' }] })).resolves.toBeDefined();
  });

  it('takes as many groups and names as the limits say', async () => {
    await expect(check(MergeNamesDto, { groups: many(NAMES_MAX_MERGE_GROUPS, () => group()) })).resolves.toBeDefined();
    await expect(check(MergeNamesDto, { groups: [group(NAMES_MAX_GROUP_SIZE)] })).resolves.toBeDefined();
  });

  it('previews a longer checklist than one merge carries', async () => {
    await expect(check(PreviewMergeDto, { groups: many(200, () => group()) })).resolves.toBeDefined();
    await expect(check(PreviewMergeDto, { groups: many(201, () => group()) })).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each([
    ['no groups', { groups: [] }],
    ['too many groups', { groups: many(NAMES_MAX_MERGE_GROUPS + 1, () => group()) }],
    ['an empty group', { groups: [{ ids: [], keepId: 1 }] }],
    ['too large a group', { groups: [group(NAMES_MAX_GROUP_SIZE + 1)] }],
    ['no name to keep', { groups: [{ ids: [1] }] }],
    ['an id of zero', { groups: [{ ids: [0], keepId: 1 }] }],
    ['a fraction as id', { groups: [{ ids: [1.5], keepId: 1 }] }],
    ['an id past the column', { groups: [{ ids: [2_147_483_648], keepId: 1 }] }],
    ['an empty id', { groups: [{ ids: [''], keepId: 1 }] }],
    ['too long a typed name', { groups: [{ ids: [1], keepId: 1, finalName: 'x'.repeat(501) }] }],
    ['an unknown field', { groups: [{ ids: [1], keepId: 1, kind: 'author' }] }],
  ])('refuses %s', async (_label, body) => {
    await expect(check(MergeNamesDto, body)).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('the other request bodies', () => {
  const uuid = '3f2b1c4e-9a1d-4a57-8d0a-1f3c2b7e6d10';

  it.each([
    ['RenameNameDto', RenameNameDto, { id: 1, name: 'x'.repeat(500) }],
    ['UndoNamesDto', UndoNamesDto, { ids: many(100, () => uuid) }],
    ['SetSortNameDto with null', SetSortNameDto, { id: 1, sortName: null }],
    ['SplitNamesDto', SplitNamesDto, { splits: many(NAMES_MAX_SPLITS, () => ({ id: 1, names: many(NAMES_MAX_SPLIT, (index) => `n${index}`) })) }],
    ['PreviewSplitDto', PreviewSplitDto, { splits: many(NAMES_MAX_PAGE_SIZE, () => ({ id: 1, names: ['A'] })) }],
    ['DeleteNamesDto by list', DeleteNamesDto, { ids: many(5000, (index) => index + 1), block: true }],
    ['DeleteNamesDto by filter', DeleteNamesDto, { match: { filter: 'empty', search: 'war' }, updateFiles: true }],
    ['KeepApartDto', KeepApartDto, { pairs: [{ a: 1, b: 2 }] }],
    ['CreateNameRuleDto', CreateNameRuleDto, { kind: 'author', from: 'A', to: ['B'] }],
    ['CreateNameRuleDto with its old date', CreateNameRuleDto, { kind: 'author', from: 'A', to: ['B'], createdAt: '2026-03-04T05:06:07.000Z' }],
    ['BlockedGenreDto', BlockedGenreDto, { name: 'x'.repeat(120) }],
  ] as [string, Type<object>, object][])('accepts a valid %s', async (_label, dto, body) => {
    await expect(check(dto, body)).resolves.toBeInstanceOf(dto);
  });

  it.each([
    ['a rename to nothing', RenameNameDto, { id: 1, name: '' }],
    ['an undo id that is no UUID', UndoNamesDto, { ids: ['1'] }],
    ['too many undos', UndoNamesDto, { ids: many(101, () => uuid) }],
    ['a sort name for a text id', SetSortNameDto, { id: 'Ann', sortName: 'Ann' }],
    ['a split into too many names', SplitNamesDto, { splits: [{ id: 1, names: many(NAMES_MAX_SPLIT + 1, (index) => `n${index}`) }] }],
    ['a split into an empty name', SplitNamesDto, { splits: [{ id: 1, names: ['A', ''] }] }],
    ['a split of a text id', SplitNamesDto, { splits: [{ id: 'Ann', names: ['A'] }] }],
    ['too many splits', SplitNamesDto, { splits: many(NAMES_MAX_SPLITS + 1, () => ({ id: 1, names: ['A'] })) }],
    ['a selection of too many ids', DeleteNamesDto, { ids: many(5001, (index) => index + 1) }],
    ['a selection by an unknown filter', DeleteNamesDto, { match: { filter: 'bad' } }],
    ['too many pairs', KeepApartDto, { pairs: many(NAMES_MAX_PAGE_SIZE + 1, () => ({ a: 1, b: 2 })) }],
    ['a pair with one side', NamePairDto, { a: 1 }],
    ['a rule for an unknown kind', CreateNameRuleDto, { kind: 'mood', from: 'A', to: ['B'] }],
    ['a rule since no real date', CreateNameRuleDto, { kind: 'author', from: 'A', to: ['B'], createdAt: 'yesterday' }],
    ['a rule to nothing', CreateNameRuleDto, { kind: 'author', from: 'A', to: [] }],
    ['a blocked genre that is too long', BlockedGenreDto, { name: 'x'.repeat(121) }],
  ] as [string, Type<object>, object][])('refuses %s', async (_label, dto, body) => {
    await expect(check(dto, body)).rejects.toBeInstanceOf(BadRequestException);
  });
});
