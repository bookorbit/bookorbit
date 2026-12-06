import { Permission } from '@bookorbit/types';

import type { RequestUser } from '../../../common/types/request-user';
import { JobSourceRegistry } from '../../jobs/job-source.registry';
import type { SourceListQuery } from '../../jobs/job-source';
import { StoryGuideImportJobSource } from './story-guide-import-job-source';

const FIRST = '11111111-1111-4111-8111-111111111111';
const SECOND = '22222222-2222-4222-8222-222222222222';
const AT = new Date('2026-12-02T10:00:00.000Z');

const user = (id: number, permissions: Permission[] = [], isSuperuser = false) =>
  ({ id, active: true, isSuperuser, permissions }) as unknown as RequestUser;
const builder = user(7, [Permission.LibraryGenerateStoryGuide]);
const manager = user(2, [Permission.ManageAppSettings]);

const batch = (id: string, change: object = {}) => ({
  id,
  userId: builder.id,
  userName: 'Sam Whitfield',
  files: 120,
  received: 60,
  checking: 26,
  createdAt: AT,
  ...change,
});

function setup() {
  const registry = new JobSourceRegistry();
  const repository = {
    openBatches: vi
      .fn()
      .mockResolvedValue([batch(FIRST), batch(SECOND, { createdAt: new Date(AT.getTime() + 1_000), userId: 8, received: 0, checking: 0 })]),
    toDecide: vi.fn().mockResolvedValue([{ userId: builder.id, userName: 'Sam Whitfield', count: 3, since: AT.getTime() * 1000 }]),
  };
  const batches = { stop: vi.fn().mockResolvedValue(true) };
  const source = new StoryGuideImportJobSource(registry, repository as never, batches as never);
  source.onModuleInit();
  return { source, registry, repository, batches };
}

const query = (view: SourceListQuery['view'], change: object = {}) =>
  ({ view, owner: null, after: null, limit: 25, typeIndex: 9, ...change }) as unknown as SourceListQuery;

describe('StoryGuideImportJobSource', () => {
  it('shows builders their own, and managers everybody', () => {
    const { source } = setup();
    expect(source.access(builder)).toEqual({ own: true, all: false });
    expect(source.access(manager)).toEqual({ own: false, all: true });
    expect(source.access(user(1, [], true))).toEqual({ own: true, all: true });
    expect(source.access(user(9))).toEqual({ own: false, all: false });
    expect(source.access({ ...builder, active: false } as RequestUser)).toEqual({ own: false, all: false });
  });

  it('counts the files that were checked of those announced', async () => {
    const { source } = setup();
    const rows = await source.list(query('queue'));
    const first = rows.find((row) => row.nativeId === FIRST)!;
    expect(first.item).toMatchObject({ status: 'running', done: 34, total: 120, requester: { id: 7, name: 'Sam Whitfield' } });
    expect(rows).toHaveLength(2);
    expect(await source.counts({ owner: null } as never)).toEqual({ queue: 2, needsYou: 1, failed: 0, running: 2, queued: 0, paused: 0 });
  });

  it('goes on after the row a page ended with', async () => {
    const { source } = setup();
    const [first] = await source.list(query('queue', { limit: 1 }));
    const rest = await source.list(query('queue', { after: { ...first.key, typeIndex: 9 } }));
    expect(rest).toHaveLength(1);
    expect(rest[0].nativeId).not.toBe(first.nativeId);
  });

  it('asks for a choice with one row an account, and has nothing that failed or is history', async () => {
    const { source, repository } = setup();
    expect((await source.list(query('needs-you'))).map((row) => [row.nativeId, row.item.status, row.item.extra])).toEqual([
      ['decide-7', 'needs-you', { review: 3 }],
    ]);
    repository.toDecide.mockClear();
    expect(await source.list(query('failed'))).toEqual([]);
    expect(await source.list(query('history'))).toEqual([]);
    expect(repository.toDecide).not.toHaveBeenCalled();
  });

  it('links only to one’s own page, and is stopped by its owner or a manager', async () => {
    const { source } = setup();
    const [row] = (await source.list(query('queue'))).filter(({ nativeId }) => nativeId === FIRST);
    const own = { user: builder, access: source.access(builder) };
    const everybody = { user: manager, access: source.access(manager) };
    expect((await source.describe([row], own)).get(FIRST)?.url).toBe('/jobs/imported-guides');
    expect((await source.describe([row], everybody)).get(FIRST)?.url).toBeNull();
    expect(source.actions(row, own).actions).toEqual(['cancel']);
    expect(source.actions(row, everybody).actions).toEqual(['cancel']);
    expect(source.actions({ ...row, ownerId: 8 }, own).actions).toEqual([]);
    const [decide] = await source.list(query('needs-you'));
    expect(source.actions(decide, own).actions).toEqual([]);
  });

  it('answers each id on its own', async () => {
    const { source, batches } = setup();
    batches.stop.mockImplementation((id: string) => (id === SECOND ? Promise.reject(new Error('no database')) : Promise.resolve(true)));
    const viewer = { user: builder, access: source.access(builder) };
    const results = await source.act('cancel', [FIRST, 'decide-7', 'nonsense', SECOND, FIRST], viewer);
    expect(results.map(({ id, outcome }) => [id, outcome])).toEqual([
      [FIRST, 'done'],
      ['decide-7', 'skipped'],
      ['nonsense', 'not-found'],
      [SECOND, 'error'],
      [FIRST, 'done'],
    ]);
    expect(batches.stop.mock.calls).toEqual([
      [FIRST, builder.id],
      [SECOND, builder.id],
    ]);
    batches.stop.mockClear();
    await source.act('cancel', [FIRST], { user: manager, access: source.access(manager) });
    expect(batches.stop).toHaveBeenCalledWith(FIRST, null);
  });
});
