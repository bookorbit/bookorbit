import type { AiHttpRequest } from '../ai-network';
import type { AiAdapterRequest, AiAdapterTarget } from './ai-adapter.interface';
import { AiProviderFailure } from './ai-adapter.interface';
import { loadFixture } from './fixtures/load-fixture';
import { OpenAiChatAdapter } from './openai-chat.adapter';

const adapter = new OpenAiChatAdapter();
const fixture = (name: string) => loadFixture('openai-chat', name);

const target: AiAdapterTarget = { baseUrl: 'http://localhost:8317/v1', key: 'sk-client-key-123456', headers: [{ name: 'X-Extra', value: 'yes' }] };
const schema = {
  type: 'object',
  properties: {
    names: {
      type: 'array',
      items: {
        type: 'object',
        properties: { name: { type: 'string' }, kind: { type: 'string' } },
        required: ['name', 'kind'],
        additionalProperties: false,
      },
    },
  },
  required: ['names'],
  additionalProperties: false,
};
const request = (overrides: Partial<AiAdapterRequest> = {}): AiAdapterRequest => ({
  model: 'gpt-6-luna',
  system: 'Find the names.',
  messages: [{ role: 'user', content: 'It is a truth universally acknowledged...' }],
  json: 'schema',
  schema,
  maxOutputTokens: 800,
  omit: new Set(),
  ...overrides,
});
const bodyOf = (built: AiHttpRequest) => JSON.parse(built.body ?? '{}') as Record<string, any>;

describe('OpenAiChatAdapter', () => {
  describe('buildRequest', () => {
    it('posts Chat Completions with a bearer key and the extra headers', () => {
      const built = adapter.buildRequest(target, request());
      expect(built).toMatchObject({ method: 'POST', url: 'http://localhost:8317/v1/chat/completions' });
      expect(built.headers).toMatchObject({ authorization: 'Bearer sk-client-key-123456', 'content-type': 'application/json', 'X-Extra': 'yes' });
      expect(bodyOf(built)).toMatchObject({
        model: 'gpt-6-luna',
        stream: false,
        max_tokens: 800,
        temperature: 0,
        messages: [
          { role: 'system', content: 'Find the names.' },
          { role: 'user', content: 'It is a truth universally acknowledged...' },
        ],
        response_format: { type: 'json_schema', json_schema: { name: 'reply', schema, strict: true } },
      });
    });

    it('sends no authorization header for a keyless local runner', () => {
      expect(adapter.buildRequest({ ...target, key: null }, request()).headers.authorization).toBeUndefined();
    });

    it('asks for a non-strict schema when the schema has optional properties', () => {
      const loose = { type: 'object', properties: { a: { type: 'string' }, b: { type: 'string' } }, required: ['a'] };
      expect(bodyOf(adapter.buildRequest(target, request({ schema: loose }))).response_format.json_schema.strict).toBe(false);
    });

    it('uses JSON mode with the schema in the prompt, which also gives DeepSeek the word it needs', () => {
      const body = bodyOf(adapter.buildRequest(target, request({ json: 'json' })));
      expect(body.response_format).toEqual({ type: 'json_object' });
      expect(body.messages[0].content).toContain('JSON');
      expect(body.messages[0].content).toContain('"names"');
    });

    it('puts the schema in the prompt and asks for nothing else in instructions mode', () => {
      const body = bodyOf(adapter.buildRequest(target, request({ json: 'instructions' })));
      expect(body.response_format).toBeUndefined();
      expect(body.messages[0].content).toMatch(/^Find the names\.\n\nReply with a single JSON object/);
    });

    it('requires parameters and reports cost on OpenRouter', () => {
      const body = bodyOf(adapter.buildRequest({ ...target, baseUrl: 'https://openrouter.ai/api/v1' }, request()));
      expect(body.provider).toEqual({ require_parameters: true });
      expect(body.usage).toEqual({ include: true });
      expect(bodyOf(adapter.buildRequest(target, request())).provider).toBeUndefined();
    });

    it('leaves out what the connection rejected before', () => {
      const body = bodyOf(adapter.buildRequest(target, request({ omit: new Set(['max_tokens', 'temperature', 'response_format']) })));
      expect(body.max_tokens).toBeUndefined();
      expect(body.max_completion_tokens).toBe(800);
      expect(body.temperature).toBeUndefined();
      expect(body.response_format).toBeUndefined();
      expect(body.messages[0].content).toContain('JSON schema');
    });

    it('sends reasoning_effort only when effort is asked', () => {
      expect(bodyOf(adapter.buildRequest(target, request({ effort: 'medium' }))).reasoning_effort).toBe('medium');
      expect(bodyOf(adapter.buildRequest(target, request())).reasoning_effort).toBeUndefined();
    });

    it('leaves effort out where OpenRouter must match every parameter', () => {
      const router = { ...target, baseUrl: 'https://openrouter.ai/api/v1' };
      expect(bodyOf(adapter.buildRequest(router, request({ effort: 'medium' }))).reasoning_effort).toBeUndefined();
      expect(bodyOf(adapter.buildRequest(router, request({ effort: 'medium', json: 'json' }))).reasoning_effort).toBe('medium');
      const unfiltered = request({ effort: 'medium', omit: new Set(['provider']) });
      expect(bodyOf(adapter.buildRequest(router, unfiltered)).reasoning_effort).toBe('medium');
    });

    it('sends a level the slot chose to OpenRouter as reasoning, which every provider it picks must take', () => {
      const router = { ...target, baseUrl: 'https://openrouter.ai/api/v1' };
      const body = bodyOf(adapter.buildRequest(router, request({ effort: 'xhigh', effortChosen: true })));
      expect(body.reasoning).toEqual({ effort: 'xhigh' });
      expect(body.reasoning_effort).toBeUndefined();
      expect(body.provider).toEqual({ require_parameters: true });
      expect(bodyOf(adapter.buildRequest(target, request({ effort: 'xhigh', effortChosen: true }))).reasoning_effort).toBe('xhigh');
    });

    it('drops reasoning_effort once it was rejected', () => {
      const body = bodyOf(adapter.buildRequest(target, request({ effort: 'medium', omit: new Set(['reasoning_effort']) })));
      expect(body.reasoning_effort).toBeUndefined();
      expect(body.response_format).toMatchObject({ type: 'json_schema' });
    });
  });

  describe('parseResponse', () => {
    it('reads text, usage with cached and reasoning tokens, and the reported model', () => {
      expect(adapter.parseResponse(fixture('success'))).toEqual({
        text: 'Elizabeth Bennet is the second of five daughters.',
        finish: 'stop',
        usage: { input: 412, output: 38, reasoning: 0, cached: 128 },
        usageReported: true,
        model: 'gpt-6-luna-2026-10-01',
      });
    });

    it('reads a schema reply as text for the client to validate', () => {
      expect(adapter.parseResponse(fixture('schema'))).toMatchObject({
        text: '{"names":[{"name":"Elizabeth Bennet","kind":"person"}]}',
        usage: { reasoning: 24 },
      });
      expect(adapter.parseResponse(fixture('json-mode'))?.text).toContain('```json');
    });

    it('normalises length, refusal and filter', () => {
      expect(adapter.parseResponse(fixture('length'))?.finish).toBe('length');
      expect(adapter.parseResponse(fixture('refusal'))).toMatchObject({ finish: 'refused', text: '' });
      expect(adapter.parseResponse(fixture('filtered'))?.finish).toBe('filtered');
    });

    it("prefers OpenRouter's own cost", () => {
      expect(adapter.parseResponse(fixture('openrouter-cost'))?.usage).toEqual({ input: 500, output: 60, reasoning: 10, cached: 0, cost: 0.00008 });
    });

    it('returns null for a body that is not a reply, such as a web page', () => {
      expect(adapter.parseResponse(fixture('web-page'))).toBeNull();
    });
  });

  describe('parseError', () => {
    it.each([
      ['rejected-parameter', { kind: 'bad-parameter', parameter: 'max_tokens', status: 400 }],
      ['rejected-temperature', { kind: 'bad-parameter', parameter: 'temperature' }],
      ['rejected-effort', { kind: 'bad-parameter', parameter: 'reasoning_effort', status: 400 }],
      ['unrecognized-argument', { kind: 'bad-parameter', parameter: 'reasoning_effort', status: 400 }],
      ['unauthorized', { kind: 'auth', status: 401 }],
      ['model-missing', { kind: 'model-missing', status: 404 }],
      ['rate-limited', { kind: 'rate-limited', retryAfterSeconds: 40 }],
      ['out-of-credit', { kind: 'credit', status: 402 }],
      ['context-length', { kind: 'context-length' }],
      ['server-error', { kind: 'server', status: 503 }],
      ['web-page', { kind: 'not-api' }],
      ['cliproxy-model-cooldown', { kind: 'rate-limited', status: 429, retryAfterSeconds: 1119, resetAfterSeconds: 1119, quota: true }],
      ['codex-usage-limit', { kind: 'rate-limited', status: 429, retryAfterSeconds: 13_446, resetAfterSeconds: 13_446, quota: true }],
      ['insufficient-quota', { kind: 'credit', status: 429 }],
      [
        'gemini-daily-quota',
        { kind: 'rate-limited', status: 429, resetAfterSeconds: 1, quota: true, message: 'You exceeded your current quota. Please retry in 1s.' },
      ],
    ])('%s', (name, expected) => {
      expect(adapter.parseError(fixture(name))).toMatchObject(expected);
    });

    it('keeps a plain throttle a pace, not a quota', () => {
      const error = adapter.parseError(fixture('rate-limited'));
      expect(error).toMatchObject({ kind: 'rate-limited', retryAfterSeconds: 40, resetAfterSeconds: 40 });
      expect(error.quota).toBeUndefined();
    });

    const answer = (status: number, body: unknown, headers: Record<string, string> = {}) => ({
      status,
      headers: new Headers({ 'content-type': 'application/json', ...headers }),
      text: JSON.stringify(body),
      durationMs: 1,
    });

    it.each([
      ['credit_balance_exhausted', 'Your credit balance is exhausted'],
      ['organization_usage_limit_exceeded', 'Your organization has reached its usage limit'],
    ])('reads %s on a 429 as out of credit, which waits for the admin', (code, message) => {
      expect(adapter.parseError(answer(429, { error: { code, type: 'insufficient_quota', message } })).kind).toBe('credit');
    });

    it('reads a budget refusal that names its reset as a wait, even on a 402 or 403', () => {
      const resetsAt = new Date(Date.now() + 2 * 3600_000).toISOString();
      for (const status of [402, 403]) {
        const error = adapter.parseError(
          answer(status, { error: { message: 'Key budget exceeded for this period', metadata: { resets_at: resetsAt } } }),
        );
        expect(error).toMatchObject({ kind: 'rate-limited', status, quota: true });
        expect(error.resetAfterSeconds).toBeGreaterThan(7100);
      }
    });

    it('still reads a 403 without a reset as a refused key', () => {
      expect(adapter.parseError(answer(403, { error: { message: 'Quota project not set' } })).kind).toBe('auth');
    });

    it.each([
      'Invalid reasoning_effort: minimal. Valid values are low, medium, high.',
      'Model grok-5 does not support parameter reasoningEffort.',
      '"gemma4" does not support thinking',
    ])('reads a refused effort worded as %s', (message) => {
      const text = JSON.stringify({ error: { message, type: 'invalid_request_error', param: null, code: null } });
      const response = { status: 400, headers: new Headers({ 'content-type': 'application/json' }), text, durationMs: 1 };
      expect(adapter.parseError(response)).toMatchObject({ kind: 'bad-parameter', parameter: 'reasoning_effort' });
    });

    it.each([
      [400, '{"error":{"message":"Rate limit exceeded: 10 requests per minute","type":"invalid_request_error","code":null}}'],
      [400, '{"error":{"message":"Quota exceeded for requests per minute","status":"RESOURCE_EXHAUSTED","code":"RESOURCE_EXHAUSTED"}}'],
      [400, '{"error":{"message":"Too many concurrent requests for this model"}}'],
      [422, '{"detail":"Throttled: slow down"}'],
    ])('retries throttling a server answers with %i instead of 429', (status, text) => {
      const response = { status, headers: new Headers({ 'content-type': 'application/json' }), text, durationMs: 1 };
      expect(adapter.parseError(response)).toMatchObject({ kind: 'rate-limited', status });
    });

    it('keeps an exhausted quota as a credit problem, not throttling', () => {
      const text =
        '{"error":{"message":"You exceeded your current quota, rate limits apply","type":"insufficient_quota","code":"insufficient_quota"}}';
      const response = { status: 400, headers: new Headers({ 'content-type': 'application/json' }), text, durationMs: 1 };
      expect(adapter.parseError(response).kind).toBe('credit');
    });

    it('keeps a plain refusal as a refused request', () => {
      const text = '{"error":{"message":"Invalid value for messages[0].role","type":"invalid_request_error"}}';
      const response = { status: 400, headers: new Headers({ 'content-type': 'application/json' }), text, durationMs: 1 };
      expect(adapter.parseError(response)).toMatchObject({ kind: 'bad-request', message: 'Invalid value for messages[0].role' });
    });

    it('tells a missing endpoint from a missing model', () => {
      const response = { status: 404, headers: new Headers({ 'content-type': 'text/plain' }), text: '404 page not found', durationMs: 1 };
      expect(adapter.parseError(response).kind).toBe('endpoint-missing');
    });

    it('retries a proxy that timed out on a dropped reply stream', () => {
      const text = '{"error":{"message":"stream error: stream disconnected before completion","type":"invalid_request_error"}}';
      const response = { status: 408, headers: new Headers({ 'content-type': 'application/json' }), text, durationMs: 1 };
      expect(adapter.parseError(response).kind).toBe('server');
    });
  });

  describe('listModels', () => {
    const sendFixture = (name: string) => vi.fn<(req: AiHttpRequest) => Promise<ReturnType<typeof fixture>>>(() => Promise.resolve(fixture(name)));

    it('reads { data: [...] }', async () => {
      const send = sendFixture('models');
      await expect(adapter.listModels(target, send)).resolves.toEqual({ listed: true, models: [{ id: 'gpt-6-luna' }, { id: 'gpt-6.1-terra' }] });
      expect(send.mock.calls[0][0]).toMatchObject({ method: 'GET', url: 'http://localhost:8317/v1/models' });
    });

    it("reads OpenRouter's prices per million and context", async () => {
      const list = await adapter.listModels(target, sendFixture('models-openrouter'));
      expect(list.models[0]).toEqual({
        id: 'openai/gpt-6-luna',
        name: 'OpenAI: GPT-6 Luna',
        contextLength: 400000,
        maxOutputTokens: 128000,
        prices: { input: 0.1, output: 0.5 },
      });
      expect(list.models[1].prices).toEqual({ input: 3, output: 15 });
    });

    it('reads a bare array', async () => {
      await expect(adapter.listModels(target, sendFixture('models-bare-array'))).resolves.toMatchObject({
        listed: true,
        models: [{ id: 'meta-llama/Llama-4-Scout', contextLength: 327680 }, { id: 'Qwen/Qwen3-235B' }],
      });
    });

    it('treats an empty or missing list as a typed model', async () => {
      await expect(adapter.listModels(target, sendFixture('models-empty'))).resolves.toEqual({ listed: false, models: [] });
      const missing = vi.fn(() => Promise.resolve({ status: 404, headers: new Headers(), text: '', durationMs: 1 }));
      await expect(adapter.listModels(target, missing)).resolves.toEqual({ listed: false, models: [] });
    });

    it('throws a rejected key', async () => {
      const error = await adapter.listModels(target, sendFixture('unauthorized')).catch((err: unknown) => err);
      expect(error).toBeInstanceOf(AiProviderFailure);
      expect((error as AiProviderFailure).error.kind).toBe('auth');
    });
  });

  it("checks the key with OpenRouter's key route only", async () => {
    const send = vi.fn(() => Promise.resolve({ status: 401, headers: new Headers(), text: '{}', durationMs: 1 }));
    await expect(adapter.checkKey({ ...target, baseUrl: 'https://openrouter.ai/api/v1' }, send)).resolves.toBe(false);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://openrouter.ai/api/v1/key' }));
    await expect(adapter.checkKey(target, send)).resolves.toBeNull();
  });
});
