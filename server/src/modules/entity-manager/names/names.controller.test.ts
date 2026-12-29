import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { HTTP_CODE_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { Permission } from '@bookorbit/types';

import { KEY_READ_SAFE_KEY } from '../../../common/decorators/api-key-policy.decorator';
import { PermissionGuard } from '../../../common/guards/permission.guard';
import { PermissionService } from '../../../common/services/permission.service';
import type { RequestUser } from '../../../common/types/request-user';
import { NamesController } from './names.controller';

type Method = keyof NamesController;

const EDIT = [Permission.LibraryEditMetadata];
const RULES = [Permission.LibraryEditMetadata, Permission.ManageLibraries];
const BLOCKLIST = [Permission.LibraryEditMetadata, Permission.ManageMetadataConfig];

const REQUIRED: Record<Method, Permission[]> = {
  summary: EDIT,
  keptApart: EDIT,
  listRules: RULES,
  createRule: RULES,
  setRemember: RULES,
  updateRule: RULES,
  deleteRule: RULES,
  listBlocked: BLOCKLIST,
  block: BLOCKLIST,
  allow: BLOCKLIST,
  undo: EDIT,
  setSortName: EDIT,
  list: EDIT,
  sameNames: EDIT,
  lookAlikes: EDIT,
  detail: EDIT,
  previewMerge: EDIT,
  merge: EDIT,
  rename: EDIT,
  previewSplit: EDIT,
  split: EDIT,
  previewDelete: EDIT,
  delete: EDIT,
  keepApart: EDIT,
  matchAgain: EDIT,
};

const guard = new PermissionGuard(new Reflector(), new PermissionService());

function allows(method: Method, user: Partial<RequestUser>): boolean {
  const context = {
    getHandler: () => NamesController.prototype[method],
    getClass: () => NamesController,
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
  try {
    return guard.canActivate(context);
  } catch (error) {
    if (error instanceof ForbiddenException) return false;
    throw error;
  }
}

describe('NamesController permissions', () => {
  it('states what every one of its routes needs', () => {
    const routes = Object.getOwnPropertyNames(NamesController.prototype).filter(
      (name) => name !== 'constructor' && Reflect.hasMetadata(PATH_METADATA, NamesController.prototype[name as Method]),
    );

    expect(routes.sort()).toEqual(Object.keys(REQUIRED).sort());
  });

  it.each(Object.entries(REQUIRED) as [Method, Permission[]][])('lets %s through only with all its permissions', (method, required) => {
    expect(allows(method, { permissions: required })).toBe(true);
    expect(allows(method, { isSuperuser: true, permissions: [] })).toBe(true);
    for (const missing of required) {
      expect(allows(method, { permissions: Object.values(Permission).filter((permission) => permission !== missing) })).toBe(false);
    }
  });
});

describe('NamesController API keys', () => {
  const previews: Method[] = ['previewMerge', 'previewSplit', 'previewDelete'];

  it('lets a read-only key use the previews, and marks nothing else that way', () => {
    const marked = (Object.keys(REQUIRED) as Method[]).filter((method) => Reflect.getMetadata(KEY_READ_SAFE_KEY, NamesController.prototype[method]));

    expect(marked.sort()).toEqual([...previews].sort());
  });

  it.each(previews)('answers %s with 200, having created nothing', (method) => {
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, NamesController.prototype[method])).toBe(200);
  });
});

describe('NamesController', () => {
  const user = { id: 7 } as RequestUser;

  function makeController() {
    const answering = () => new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, { get: (target, name: string) => (target[name] ??= vi.fn()) });
    const names = answering();
    const changes = answering();
    const rules = answering();
    return { controller: new NamesController(names as never, changes as never, rules as never), names, changes, rules };
  }

  type Harness = ReturnType<typeof makeController>;

  const since = new Date('2026-03-04T05:06:07.000Z');
  const page = { search: 'an', page: 2, pageSize: 10 };
  const groups = [{ ids: [1, 2], keepId: 1 }];

  it.each([
    ['summary', (h: Harness) => h.controller.summary(user), 'names', 'summary', [user]],
    ['keptApart', (h: Harness) => h.controller.keptApart(page, user), 'names', 'listKeptApart', [user, 'an', 2, 10]],
    ['listRules', (h: Harness) => h.controller.listRules(page), 'rules', 'list', ['an', 2, 10]],
    [
      'createRule',
      (h: Harness) => h.controller.createRule({ kind: 'tag', from: 'a', to: ['b'], createdAt: since }, user),
      'rules',
      'create',
      ['tag', 'a', ['b'], 7, since],
    ],
    ['setRemember', (h: Harness) => h.controller.setRemember({ on: false }), 'rules', 'setRemembersMerges', [false]],
    ['updateRule', (h: Harness) => h.controller.updateRule(3, { from: 'a', to: ['b'] }, user), 'rules', 'update', [3, 'a', ['b'], 7]],
    ['deleteRule', (h: Harness) => h.controller.deleteRule(3), 'rules', 'forget', [3]],
    ['listBlocked', (h: Harness) => h.controller.listBlocked(page), 'rules', 'listBlocked', ['an', 2, 10]],
    ['block', (h: Harness) => h.controller.block({ name: 'Ebooks' }, user), 'changes', 'blockGenre', [user, 'Ebooks']],
    ['allow', (h: Harness) => h.controller.allow({ name: 'Ebooks' }), 'rules', 'allow', ['Ebooks']],
    ['undo', (h: Harness) => h.controller.undo({ ids: ['u'] }, user), 'changes', 'undo', [user, ['u']]],
    ['setSortName', (h: Harness) => h.controller.setSortName({ id: 4 }, user), 'changes', 'setSortName', [user, 4, null]],
    ['sameNames', (h: Harness) => h.controller.sameNames('tag', { search: 'an' }, user), 'names', 'sameNames', ['tag', user, 'an']],
    ['lookAlikes', (h: Harness) => h.controller.lookAlikes('tag', page, user), 'names', 'lookAlikes', ['tag', user, 'an', 2, 10]],
    ['detail', (h: Harness) => h.controller.detail('tag', { id: '5' }, user), 'names', 'detail', ['tag', user, '5']],
    ['previewMerge', (h: Harness) => h.controller.previewMerge('tag', { groups }, user), 'changes', 'previewMerge', ['tag', user, groups]],
    ['merge', (h: Harness) => h.controller.merge('tag', { groups }, user), 'changes', 'merge', ['tag', user, { groups }]],
    ['rename', (h: Harness) => h.controller.rename('tag', { id: 1, name: 'New' }, user), 'changes', 'rename', ['tag', user, 1, 'New', false]],
    [
      'previewSplit',
      (h: Harness) => h.controller.previewSplit('tag', { splits: [{ id: 1, names: ['a', 'b'] }] }, user),
      'changes',
      'previewSplit',
      ['tag', user, [{ id: 1, names: ['a', 'b'] }]],
    ],
    [
      'split',
      (h: Harness) => h.controller.split('tag', { splits: [{ id: 1, names: ['a', 'b'] }], remember: false }, user),
      'changes',
      'split',
      ['tag', user, { splits: [{ id: 1, names: ['a', 'b'] }], remember: false }],
    ],
    ['previewDelete', (h: Harness) => h.controller.previewDelete('tag', { ids: [1] }, user), 'changes', 'previewDelete', ['tag', user, { ids: [1] }]],
    ['delete', (h: Harness) => h.controller.delete('tag', { ids: [1] }, user), 'changes', 'delete', ['tag', user, { ids: [1] }]],
    [
      'keepApart',
      (h: Harness) => h.controller.keepApart('tag', { pairs: [{ a: 1, b: 2 }] }, user),
      'names',
      'keepApart',
      ['tag', user, [{ a: 1, b: 2 }]],
    ],
    ['matchAgain', (h: Harness) => h.controller.matchAgain('tag', { a: 1, b: 2 }, user), 'names', 'matchAgain', ['tag', user, 1, 2]],
  ] as const)('passes %s on with the current user where it matters', async (_route, call, service, method, expected) => {
    const harness = makeController();

    await call(harness);

    expect(harness[service][method]).toHaveBeenCalledExactlyOnceWith(...expected);
  });

  it('passes the list query on as it came', async () => {
    const { controller, names } = makeController();
    const query = { ...page, filter: 'empty' as const, sort: 'bookCount' as const, order: 'desc' as const };

    await controller.list('genre', query, user);

    expect(names.list).toHaveBeenCalledExactlyOnceWith('genre', user, query);
  });
});
