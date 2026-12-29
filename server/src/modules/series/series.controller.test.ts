import 'reflect-metadata';

import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';

import { PERMISSION_KEY } from '../../common/decorators/require-permission.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { SeriesController } from './series.controller';
import { EMPTY_CONTENT_FILTER_RULES, Permission } from '@bookorbit/types';

function makeUser(overrides?: Partial<RequestUser>): RequestUser {
  return {
    id: 11,
    username: 'series-reader',
    name: 'Series Reader',
    email: null,
    active: true,
    isSuperuser: false,
    isDefaultPassword: false,
    tokenVersion: 1,
    settings: {},
    avatarUrl: null,
    provisioningMethod: 'local',
    permissions: [],
    ...overrides,

    contentFilters: EMPTY_CONTENT_FILTER_RULES,
  };
}

function makeController() {
  const seriesService = {
    findAll: vi.fn(),
    findBooks: vi.fn(),
    findNextBook: vi.fn(),
    countByKind: vi.fn(),
    updateSortName: vi.fn(),
  };
  const magazineService = {
    findYears: vi.fn(),
    findIssueDates: vi.fn(),
    updateIssueDates: vi.fn(),
  };

  const controller = new SeriesController(seriesService as any, magazineService as any);
  return { controller, seriesService, magazineService };
}

describe('SeriesController', () => {
  it('findAll delegates to service', async () => {
    const { controller, seriesService } = makeController();
    const user = makeUser();
    const dto = { page: 0, size: 50 };
    const expected = { items: [], total: 0, page: 0, size: 50 };
    seriesService.findAll.mockResolvedValue(expected);

    const result = await controller.findAll(user, dto as any);

    expect(seriesService.findAll).toHaveBeenCalledWith(user, dto);
    expect(result).toBe(expected);
  });

  it('findBooks delegates to service with numeric series id', async () => {
    const { controller, seriesService } = makeController();
    const user = makeUser();
    const dto = { page: 0, size: 50 };
    const expected = {
      items: [],
      total: 0,
      page: 0,
      size: 50,
      seriesInfo: { id: 42, name: 'Harry Potter', bookCount: 0, readCount: 0, authors: [], possibleGaps: [] },
    };
    seriesService.findBooks.mockResolvedValue(expected);

    const result = await controller.findBooks(user, 42, dto as any);

    expect(seriesService.findBooks).toHaveBeenCalledWith(user, 42, dto);
    expect(result).toBe(expected);
  });
  it('findNextBook delegates to service with numeric series and book ids', async () => {
    const { controller, seriesService } = makeController();
    const user = makeUser();
    const dto = { formatGroup: 'cbx' as const };
    const expected = { next: { bookId: 91, fileId: 501, format: 'cbz', title: 'Issue 10', seriesIndex: '10' } };
    seriesService.findNextBook.mockResolvedValue(expected);

    const result = await controller.findNextBook(user, 42, 90, dto);

    expect(seriesService.findNextBook).toHaveBeenCalledWith(user, 42, 90, dto);
    expect(result).toBe(expected);
  });

  it('updateSortName hands the user, the numeric series id and the body to the service', async () => {
    const { controller, seriesService } = makeController();
    const user = makeUser();
    const dto = { sortName: 'Hobbit, The' };
    const expected = { sortName: 'Hobbit, The', sortNameSource: 'manual', sortNameLanguage: null };
    seriesService.updateSortName.mockResolvedValue(expected);

    expect(await controller.updateSortName(user, 42, dto)).toBe(expected);
    expect(seriesService.updateSortName).toHaveBeenCalledWith(user, 42, dto);
  });

  it('serves the Sort Name edit on PUT :seriesId/sort-name', () => {
    const handler = SeriesController.prototype.updateSortName;
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(':seriesId/sort-name');
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.PUT);
  });

  it('countByKind delegates to service', async () => {
    const { controller, seriesService } = makeController();
    const user = makeUser();
    const expected = { books: 3, periodicals: 1 };
    seriesService.countByKind.mockResolvedValue(expected);

    expect(await controller.countByKind(user)).toBe(expected);
    expect(seriesService.countByKind).toHaveBeenCalledWith(user);
  });

  it('names the counts route before the ones that take a series id', () => {
    const paths = Object.getOwnPropertyNames(SeriesController.prototype)
      .map((name) => Reflect.getMetadata(PATH_METADATA, SeriesController.prototype[name as keyof SeriesController]) as string | undefined)
      .filter((path) => path !== undefined);

    expect(paths).toContain('counts');
    expect(paths.indexOf('counts')).toBeLessThan(paths.findIndex((path) => path.startsWith(':seriesId')));
  });

  it.each(['findYears', 'findIssueDates', 'updateIssueDates'] as const)(
    '%s hands the user, the series and the request to the magazine service',
    async (method) => {
      const { controller, magazineService } = makeController();
      const user = makeUser();
      const dto = {};
      const expected = {};
      magazineService[method].mockResolvedValue(expected);

      expect(await controller[method](user, 42, dto)).toBe(expected);
      expect(magazineService[method]).toHaveBeenCalledWith(user, 42, dto);
    },
  );

  it('asks for the right to edit metadata to see or set the dates of issues, and for nothing to read the rest', () => {
    const permissions = Object.fromEntries(
      (['findIssueDates', 'updateIssueDates', 'updateSortName', 'findAll', 'countByKind', 'findYears', 'findBooks', 'findNextBook'] as const).map(
        (method) => [method, Reflect.getMetadata(PERMISSION_KEY, SeriesController.prototype[method]) as unknown],
      ),
    );

    expect(permissions).toEqual({
      findIssueDates: Permission.LibraryEditMetadata,
      updateIssueDates: Permission.LibraryEditMetadata,
      updateSortName: Permission.LibraryEditMetadata,
      findAll: undefined,
      countByKind: undefined,
      findYears: undefined,
      findBooks: undefined,
      findNextBook: undefined,
    });
  });
});
