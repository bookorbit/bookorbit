import type { AiSlot } from '@bookorbit/types';

import type { AiBudgetService } from '../ai/ai-budget.service';
import type { AiClient } from '../ai/ai-client.service';
import type { AiRequest, AiSlotChoice } from '../ai/ai-client.types';
import { AI_EVENTS, AiEventsService } from '../ai/ai-events.service';
import type { AiJobsBridge } from '../ai/ai-jobs-bridge.service';
import type { AiQuotaService } from '../ai/ai-quota.service';
import type { AiSettingsService } from '../ai/ai-settings.service';
import type { AiJobLifecycle } from '../ai-jobs/ai-job-lifecycle.service';
import type { AiJobsService } from '../ai-jobs/ai-jobs.service';
import type { AiRequest as AiJobRequest } from '../ai-jobs/ai-jobs.ports';
import { AiJobsConnection, createAiJobsPorts, healthReason } from './ai-jobs-connection';

interface Connection {
  status: string;
  failingCode: string | null;
  quotas: Array<{ model: string }>;
}

interface Hold {
  until: Date;
  known: boolean;
  since: Date;
}

function setup(
  slots: Partial<Record<AiSlot, AiSlotChoice>>,
  options: {
    connections?: Record<number, Connection>;
    holds?: Record<string, Hold>;
    tested?: { ok: boolean; steps: Array<{ ok: boolean; code?: string }> };
  } = {},
) {
  const sent: AiRequest[] = [];
  const client = {
    resolveSlot: vi.fn((slot: AiSlot) => {
      const choice = slots[slot];
      return choice ? Promise.resolve(choice) : Promise.reject(new Error('slot-empty'));
    }),
    complete: vi.fn((request: AiRequest) => Promise.resolve(void sent.push(request))),
  };
  const ports = createAiJobsPorts({
    client: client as unknown as AiClient,
    budget: {} as AiBudgetService,
    settings: {} as AiSettingsService,
    connections: {
      get: vi.fn((id: number) => {
        const connection = options.connections?.[id];
        return connection ? Promise.resolve(connection) : Promise.reject(new Error('missing'));
      }),
    } as never,
    tests: { testSaved: vi.fn(() => Promise.resolve(options.tested)) } as never,
    quotas: {
      holding: vi.fn((connectionId: number, model: string) => Promise.resolve(options.holds?.[`${connectionId}/${model}`] ?? null)),
    } as unknown as Pick<AiQuotaService, 'holding'>,
  });
  return { ports, sent };
}

const healthy: Connection = { status: 'healthy', failingCode: null, quotas: [] };

const careful = (overrides: Partial<AiSlotChoice> = {}): AiSlotChoice => ({
  slot: 'careful',
  connectionId: 1,
  model: 'm',
  prices: { input: 1, output: 4 },
  jsonMode: 'auto',
  ...overrides,
});
const jobRequest = (use: AiJobRequest['use']) =>
  ({ slot: 'careful', feature: 'story-guides', system: 's', user: 'u', maxOutputTokens: 100, use }) as AiJobRequest;

describe('createAiJobsPorts', () => {
  it('records the effort a slot chose, and nothing for a slot left on automatic', async () => {
    const { ports } = setup({ careful: careful({ effort: 'high' }), fast: careful({ slot: 'fast' }) });
    await expect(ports.slots.resolve('story-guides', ['careful', 'fast'])).resolves.toEqual({
      models: { careful: { connectionId: 1, model: 'm', effort: 'high' }, fast: { connectionId: 1, model: 'm' } },
      missing: [],
    });
  });

  it('keeps the effort a job recorded after the slot moves to another level', async () => {
    const { ports, sent } = setup({ careful: careful({ effort: 'low' }) });
    await ports.client.complete(jobRequest({ connectionId: 1, model: 'm', effort: 'high' }));
    await ports.client.complete(jobRequest({ connectionId: 1, model: 'm' }));
    expect(sent[0]!.use).toMatchObject({ model: 'm', prices: { input: 1, output: 4 }, effort: 'high' });
    expect(sent[1]!.use?.effort).toBeUndefined();
  });

  it('keeps the effort a job recorded after the slot moves to another model', async () => {
    const { ports, sent } = setup({ careful: careful({ model: 'n', effort: 'low' }) });
    await ports.client.complete(jobRequest({ connectionId: 1, model: 'm', effort: 'max' }));
    expect(sent[0]!.use).toEqual({ slot: 'careful', connectionId: 1, model: 'm', prices: null, jsonMode: 'auto', effort: 'max' });
  });
});

describe('createAiJobsPorts with a used-up quota', () => {
  const models = { fast: { connectionId: 1, model: 'f' }, careful: { connectionId: 2, model: 'c' } };

  it('pauses for the quota of any model the job needs, and only that model', async () => {
    const waiting = setup({}, { connections: { 1: healthy, 2: { ...healthy, quotas: [{ model: 'c' }] } } });
    await expect(waiting.ports.health.check('story-guides', models)).resolves.toBe('quota');
    const other = setup({}, { connections: { 1: healthy, 2: { ...healthy, quotas: [{ model: 'someone-else' }] } } });
    await expect(other.ports.health.check('story-guides', models)).resolves.toBeNull();
  });

  it('reads a failing connection before its quotas, so a dead key still asks for a fix', async () => {
    const { ports } = setup({}, { connections: { 1: { status: 'failing', failingCode: 'key-rejected', quotas: [{ model: 'f' }] }, 2: healthy } });
    await expect(ports.health.check('story-guides', models)).resolves.toBe('provider-auth');
  });

  it('reads a quota from Try again, whose test records it', async () => {
    const { ports } = setup({}, { tested: { ok: false, steps: [{ ok: true }, { ok: false, code: 'quota' }] } });
    await expect(ports.health.retest('story-guides', models)).resolves.toBe('quota');
  });

  it('waits for the quota that ends last, since the job needs every model', async () => {
    const early = { until: new Date('2026-12-01T12:00:00Z'), known: true, since: new Date('2026-12-01T08:00:00Z') };
    const late = { until: new Date('2026-12-02T09:00:00Z'), known: false, since: new Date('2026-12-01T09:00:00Z') };
    const { ports } = setup({}, { holds: { '1/f': early, '2/c': late } });
    await expect(ports.health.quota('story-guides', models)).resolves.toEqual(late);
  });

  it('has no hold when no model waits', async () => {
    const { ports } = setup({});
    await expect(ports.health.quota('story-guides', models)).resolves.toBeNull();
  });

  it('maps the quota failure code to its own reason and keeps a plain throttle as provider-down', () => {
    expect(healthReason('quota')).toBe('quota');
    expect(healthReason('rate-limited')).toBe('provider-down');
  });
});

describe('AiJobsConnection', () => {
  it('resumes paused jobs as soon as a quota clears', async () => {
    const events = new AiEventsService();
    const resumePaused = vi.fn(() => Promise.resolve());
    const connection = new AiJobsConnection(
      { register: vi.fn() } as unknown as AiJobsBridge,
      events,
      {} as AiJobsService,
      { resumePaused } as unknown as AiJobLifecycle,
    );
    connection.onModuleInit();
    events.emit(AI_EVENTS.QUOTA_CLEARED, { connectionId: 1, model: 'm' });
    await vi.waitFor(() => expect(resumePaused).toHaveBeenCalledTimes(1));
  });

  it("looks for jobs to start once a feature's settings change", () => {
    const events = new AiEventsService();
    const wake = vi.fn();
    const connection = new AiJobsConnection(
      { register: vi.fn() } as unknown as AiJobsBridge,
      events,
      { wake } as unknown as AiJobsService,
      { resumePaused: vi.fn(() => Promise.resolve()) } as unknown as AiJobLifecycle,
    );
    connection.onModuleInit();
    events.emit(AI_EVENTS.QUOTA_CLEARED, { connectionId: 1, model: 'm' });
    expect(wake).not.toHaveBeenCalled();
    events.emit(AI_EVENTS.FEATURE_CHANGED, { feature: 'story-guides', enabled: true });
    expect(wake).toHaveBeenCalledOnce();
  });
});
