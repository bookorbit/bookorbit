import { Logger } from '@nestjs/common';
import { MetadataProviderKey } from '@bookorbit/types';

import { ProviderConfigService } from './provider-config.service';

function createInsertChain() {
  return {
    values: vi.fn().mockReturnThis(),
    onConflictDoUpdate: vi.fn().mockResolvedValue(undefined),
  };
}

function createDb() {
  const insertChain = createInsertChain();
  const txInsertChain = createInsertChain();
  const txUpdateChain = { set: vi.fn().mockReturnThis(), where: vi.fn().mockResolvedValue(undefined) };
  /** Rows answered by the "does a book hold this provider's id" probe. */
  const storedIdRows = vi.fn().mockResolvedValue([]);

  const tx = {
    execute: vi.fn().mockResolvedValue(undefined),
    query: {
      appSettings: {
        findFirst: vi.fn(),
      },
    },
    insert: vi.fn().mockReturnValue(txInsertChain),
    update: vi.fn().mockReturnValue(txUpdateChain),
  };

  return {
    query: {
      appSettings: {
        findFirst: vi.fn(),
      },
    },
    insert: vi.fn().mockReturnValue(insertChain),
    select: vi.fn(() => ({ from: () => ({ where: () => ({ limit: storedIdRows }) }) })),
    transaction: vi.fn((cb) => Promise.resolve(cb(tx))),
    __insertChain: insertChain,
    __tx: tx,
    __txInsertChain: txInsertChain,
    __txUpdateChain: txUpdateChain,
    __storedIdRows: storedIdRows,
  };
}

describe('ProviderConfigService', () => {
  let db: ReturnType<typeof createDb>;
  let service: ProviderConfigService;
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    db = createDb();
    service = new ProviderConfigService(db as never);
    warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    warnSpy.mockRestore();
    vi.unstubAllGlobals();
  });

  it('returns defaults when no stored config exists', async () => {
    db.query.appSettings.findFirst.mockResolvedValue(undefined);

    const config = await service.getConfig();

    expect(config).toEqual({
      google: { enabled: false, apiKey: '', coverSearchEnabled: false },
      amazon: { enabled: true, domain: 'amazon.com', cookie: '' },
      goodreads: { enabled: true },
      hardcover: { enabled: false, apiKey: '' },
      openLibrary: { enabled: true },
      itunes: { enabled: true, coverResolution: 'high' },
      audible: { enabled: false, domain: 'com' },
      audnexus: { enabled: false },
      librofm: { enabled: false },
      comicvine: { enabled: false, apiKey: '' },
      ranobedb: { enabled: false },
      kobo: { enabled: false, country: 'us', language: 'en' },
    });
  });

  it('returns fresh default objects to avoid cross-request mutation leaks', async () => {
    db.query.appSettings.findFirst.mockResolvedValue(undefined);

    const first = await service.getConfig();
    first.google.enabled = false;
    first.amazon.domain = 'example.invalid';

    const second = await service.getConfig();

    expect(second.google.enabled).toBe(false);
    expect(second.amazon.domain).toBe('amazon.com');
  });

  it('returns only the normalized Amazon domain for provider links', async () => {
    db.query.appSettings.findFirst.mockResolvedValue({
      value: JSON.stringify({
        amazon: { enabled: true, domain: 'amazon.de', cookie: 'private-session-cookie' },
      }),
    });

    await expect(service.getLinkSettings()).resolves.toEqual({ amazonDomain: 'amazon.de' });
  });

  it('merges stored partial config with defaults', async () => {
    db.query.appSettings.findFirst.mockResolvedValue({
      value: JSON.stringify({
        google: { apiKey: 'key-1' },
        hardcover: { enabled: true, apiKey: 'hardcover-key' },
        itunes: { enabled: false },
      }),
    });

    const config = await service.getConfig();

    expect(config.google).toEqual({ enabled: false, apiKey: 'key-1', coverSearchEnabled: false });
    expect(config.amazon).toEqual({ enabled: true, domain: 'amazon.com', cookie: '' });
    expect(config.hardcover).toEqual({ enabled: true, apiKey: 'hardcover-key' });
    expect(config.itunes).toEqual({ enabled: false, coverResolution: 'high' });
  });

  it('handles malformed provider sections without discarding valid sections', async () => {
    db.query.appSettings.findFirst.mockResolvedValue({
      value: JSON.stringify({
        google: { enabled: false, apiKey: 'g-key' },
        amazon: null,
        goodreads: 'invalid',
      }),
    });

    const config = await service.getConfig();

    expect(config.google).toEqual({ enabled: false, apiKey: 'g-key', coverSearchEnabled: false });
    expect(config.amazon).toEqual({ enabled: true, domain: 'amazon.com', cookie: '' });
    expect(config.goodreads).toEqual({ enabled: true });
  });

  it('normalizes stored Google Books config to disabled when API key is missing', async () => {
    db.query.appSettings.findFirst.mockResolvedValue({
      value: JSON.stringify({
        google: { enabled: true, apiKey: '' },
      }),
    });

    const config = await service.getConfig();

    expect(config.google).toEqual({ enabled: false, apiKey: '', coverSearchEnabled: false });
  });

  it('drops unsupported properties from stored provider sections', async () => {
    db.query.appSettings.findFirst.mockResolvedValue({
      value: JSON.stringify({
        google: { enabled: true, apiKey: 'g-key', extra: 'ignored' },
        audible: { enabled: true, domain: 'audible.com', cookie: 'legacy-cookie' },
      }),
    });

    const config = await service.getConfig();

    expect(config.google).toEqual({ enabled: true, apiKey: 'g-key', coverSearchEnabled: false });
    expect(config.audible).toEqual({ enabled: true, domain: 'audible.com' });
    expect((config.audible as Record<string, unknown>).cookie).toBeUndefined();
  });

  it('falls back to defaults when stored JSON is invalid', async () => {
    db.query.appSettings.findFirst.mockResolvedValue({ value: '{not-json' });

    const config = await service.getConfig();

    expect(config.google.apiKey).toBe('');
    expect(config.hardcover.enabled).toBe(false);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[metadata_provider_config.parse] [fail] key=metadata_provider_config source=get durationMs='),
    );
  });

  it('escapes quotes in parse errors before logging', async () => {
    db.query.appSettings.findFirst.mockResolvedValue({ value: '{"google":{"enabled":true}}' });
    const parseSpy = vi.spyOn(JSON, 'parse').mockImplementationOnce(() => {
      throw new Error('bad "json" value');
    });

    await service.getConfig();

    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('error="bad \\"json\\" value"'));
    parseSpy.mockRestore();
  });

  it('updates config via deep merge and persists the complete object', async () => {
    db.__tx.query.appSettings.findFirst.mockResolvedValue({
      value: JSON.stringify({
        google: { enabled: true, apiKey: 'old' },
        amazon: { enabled: true, domain: 'amazon.com', cookie: '' },
      }),
    });
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          data: { me: [{ username: 'reader' }] },
        }),
        { status: 200 },
      ),
    );

    const updated = await service.updateConfig({
      google: { enabled: false },
      amazon: { cookie: 'session-cookie' },
      hardcover: { enabled: true, apiKey: 'h-key' },
      itunes: { coverResolution: 'standard' },
    });

    expect(updated.google).toEqual({ enabled: false, apiKey: 'old', coverSearchEnabled: false });
    expect(updated.amazon).toEqual({ enabled: true, domain: 'amazon.com', cookie: 'session-cookie' });
    expect(updated.hardcover).toEqual({ enabled: true, apiKey: 'h-key' });
    expect(updated.itunes).toEqual({ enabled: true, coverResolution: 'standard' });
    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(db.__tx.execute).toHaveBeenCalledTimes(1);
    expect(db.__tx.insert).toHaveBeenCalledTimes(1);
    expect(db.__txInsertChain.values).toHaveBeenCalledWith(
      expect.objectContaining({
        key: 'metadata_provider_config',
        value: JSON.stringify(updated),
      }),
    );
  });

  it('normalizes enabling Google Books without an API key back to disabled', async () => {
    db.__tx.query.appSettings.findFirst.mockResolvedValue({
      value: JSON.stringify({
        google: { enabled: false, apiKey: '' },
      }),
    });

    const updated = await service.updateConfig({ google: { enabled: true, coverSearchEnabled: true } });
    expect(updated.google).toEqual({ enabled: false, apiKey: '', coverSearchEnabled: false });
    expect(db.__tx.insert).toHaveBeenCalledTimes(1);
  });

  it('accepts a cover search opt-in with the existing key and preserves it during a legacy update', async () => {
    db.__tx.query.appSettings.findFirst.mockResolvedValue({
      value: JSON.stringify({ google: { enabled: true, apiKey: 'existing-key' } }),
    });

    const updated = await service.updateConfig({ google: { coverSearchEnabled: true } });
    expect(updated.google).toEqual({ enabled: true, apiKey: 'existing-key', coverSearchEnabled: true });

    db.__tx.query.appSettings.findFirst.mockResolvedValue({ value: JSON.stringify(updated) });
    const rotated = await service.updateConfig({ google: { apiKey: 'rotated-key' } });
    expect(rotated.google.coverSearchEnabled).toBe(true);
  });

  it('rejects enabling Hardcover without an API key', async () => {
    db.__tx.query.appSettings.findFirst.mockResolvedValue(undefined);

    await expect(service.updateConfig({ hardcover: { enabled: true } })).rejects.toThrow('Hardcover requires an API key before it can be enabled');
    expect(db.__tx.insert).not.toHaveBeenCalled();
  });

  it('rejects enabling ComicVine without an API key', async () => {
    db.__tx.query.appSettings.findFirst.mockResolvedValue(undefined);

    await expect(service.updateConfig({ comicvine: { enabled: true } })).rejects.toThrow('ComicVine requires an API key before it can be enabled');
    expect(db.__tx.insert).not.toHaveBeenCalled();
  });

  it('rejects enabling Hardcover when live token validation fails', async () => {
    db.__tx.query.appSettings.findFirst.mockResolvedValue(undefined);
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          errors: [{ message: 'Malformed Authorization header' }],
        }),
        { status: 200 },
      ),
    );

    await expect(service.updateConfig({ hardcover: { enabled: true, apiKey: 'invalid-token' } })).rejects.toThrow(
      'Hardcover API error: Malformed Authorization header',
    );
    expect(db.__tx.insert).not.toHaveBeenCalled();
  });

  it('rejects enabling Hardcover when the live validation request times out', async () => {
    db.__tx.query.appSettings.findFirst.mockResolvedValue(undefined);
    const timeout = new Error('aborted');
    timeout.name = 'TimeoutError';
    fetchMock.mockRejectedValue(timeout);

    await expect(service.updateConfig({ hardcover: { enabled: true, apiKey: 'token-123' } })).rejects.toThrow(
      'Hardcover validation timed out. Please try again.',
    );
    expect(db.__tx.insert).not.toHaveBeenCalled();
  });

  it('rejects enabling Hardcover when the live validation request errors', async () => {
    db.__tx.query.appSettings.findFirst.mockResolvedValue(undefined);
    fetchMock.mockRejectedValue(new Error('network down'));

    await expect(service.updateConfig({ hardcover: { enabled: true, apiKey: 'token-123' } })).rejects.toThrow(
      'Could not reach Hardcover to validate the token.',
    );
    expect(db.__tx.insert).not.toHaveBeenCalled();
  });

  it('does not revalidate unchanged enabled Hardcover credentials for unrelated updates', async () => {
    db.__tx.query.appSettings.findFirst.mockResolvedValue({
      value: JSON.stringify({
        hardcover: { enabled: true, apiKey: 'existing-token' },
        amazon: { enabled: true, domain: 'amazon.com', cookie: '' },
      }),
    });

    const updated = await service.updateConfig({
      amazon: { cookie: 'session-cookie' },
    });

    expect(updated.hardcover).toEqual({ enabled: true, apiKey: 'existing-token' });
    expect(updated.amazon.cookie).toBe('session-cookie');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('normalizes legacy enabled Google Books config during unrelated updates', async () => {
    db.__tx.query.appSettings.findFirst.mockResolvedValue({
      value: JSON.stringify({
        google: { enabled: true, apiKey: '' },
      }),
    });

    const updated = await service.updateConfig({ amazon: { cookie: 'session-cookie' } });

    expect(updated.google).toEqual({ enabled: false, apiKey: '', coverSearchEnabled: false });
    expect(updated.amazon.cookie).toBe('session-cookie');
  });

  it('normalizes Amazon cookie and Hardcover token formats before persisting', async () => {
    db.__tx.query.appSettings.findFirst.mockResolvedValue(undefined);

    const updated = await service.updateConfig({
      amazon: { cookie: 'Cookie: session-id=abc; ubid-main=xyz' },
      hardcover: { apiKey: 'Bearer hardcover-token' },
    });

    expect(updated.amazon.cookie).toBe('session-id=abc; ubid-main=xyz');
    expect(updated.hardcover.apiKey).toBe('hardcover-token');
  });

  it('acquires advisory lock before reading config inside update transaction', async () => {
    db.__tx.query.appSettings.findFirst.mockResolvedValue(undefined);

    const updated = await service.updateConfig({
      google: { enabled: false },
    });

    expect(updated.google.enabled).toBe(false);
    expect(db.__tx.execute.mock.invocationCallOrder[0]).toBeLessThan(db.__tx.query.appSettings.findFirst.mock.invocationCallOrder[0]);
  });

  it('falls back to defaults and logs parse failures during update', async () => {
    db.__tx.query.appSettings.findFirst.mockResolvedValue({ value: '{bad-json' });

    const updated = await service.updateConfig({
      audible: { enabled: true },
    });

    expect(updated.audible.enabled).toBe(true);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[metadata_provider_config.parse] [fail] key=metadata_provider_config source=update durationMs='),
    );
  });

  it('builds provider statuses including provider-specific configuration hints', async () => {
    const statuses = await service.getProviderStatuses({
      google: { enabled: true, apiKey: '' },
      amazon: { enabled: true, domain: 'amazon.com', cookie: '' },
      goodreads: { enabled: false },
      hardcover: { enabled: true, apiKey: '' },
      openLibrary: { enabled: true },
      itunes: { enabled: true, coverResolution: 'high' },
      audible: { enabled: false, domain: 'com' },
      audnexus: { enabled: false },
      librofm: { enabled: false },
      comicvine: { enabled: false, apiKey: '' },
      ranobedb: { enabled: false },
      kobo: { enabled: false, country: 'us', language: 'en' },
    });

    expect(statuses.map((s) => s.key)).toEqual([
      MetadataProviderKey.GOOGLE,
      MetadataProviderKey.AMAZON,
      MetadataProviderKey.GOODREADS,
      MetadataProviderKey.HARDCOVER,
      MetadataProviderKey.OPEN_LIBRARY,
      MetadataProviderKey.ITUNES,
      MetadataProviderKey.AUDIBLE,
      MetadataProviderKey.AUDNEXUS,
      MetadataProviderKey.LIBROFM,
      MetadataProviderKey.COMICVINE,
      MetadataProviderKey.RANOBEDB,
      MetadataProviderKey.KOBO,
      MetadataProviderKey.LUBIMYCZYTAC,
      MetadataProviderKey.ALADIN,
    ]);
    expect(statuses.find((s) => s.key === MetadataProviderKey.LUBIMYCZYTAC)).toMatchObject({
      source: 'external',
      enabled: false,
      movedOut: { image: 'ghcr.io/bookorbit/lubimyczytac-provider', inUse: false },
    });
    // Aladin closed its API, so there is no image to point at.
    expect(statuses.find((s) => s.key === MetadataProviderKey.ALADIN)).toMatchObject({
      enabled: false,
      hint: 'Aladin closed the service BookOrbit used.',
      movedOut: { image: null, inUse: false },
    });
    expect(statuses.find((s) => s.key === MetadataProviderKey.GOOGLE)?.configured).toBe(false);
    expect(statuses.find((s) => s.key === MetadataProviderKey.GOOGLE)?.hint).toContain('API key required');
    expect(statuses.find((s) => s.key === MetadataProviderKey.AMAZON)?.hint).toContain('Cookie recommended');
    expect(statuses.find((s) => s.key === MetadataProviderKey.HARDCOVER)?.configured).toBe(false);
    expect(statuses.find((s) => s.key === MetadataProviderKey.HARDCOVER)?.hint).toContain('Run Test');
    expect(statuses.find((s) => s.key === MetadataProviderKey.COMICVINE)?.configured).toBe(false);
    expect(statuses.find((s) => s.key === MetadataProviderKey.COMICVINE)?.hint).toContain('API key required');
    expect(statuses.find((s) => s.key === MetadataProviderKey.GOODREADS)?.enabled).toBe(false);
  });

  it('says a moved-out source is in use when a field rule names it or a book holds its id', async () => {
    const preferences = { providersNamedInRules: vi.fn().mockResolvedValue(new Set(['aladin'])) };
    service = new ProviderConfigService(db as never, undefined, preferences as never);
    db.__storedIdRows.mockResolvedValueOnce([{ bookId: 7 }]);

    const statuses = await service.getProviderStatuses(await service.getConfig());

    expect(statuses.find((s) => s.key === MetadataProviderKey.LUBIMYCZYTAC)?.movedOut?.inUse).toBe(true);
    expect(statuses.find((s) => s.key === MetadataProviderKey.ALADIN)?.movedOut?.inUse).toBe(true);
    // Aladin was settled by the field rule, so only LubimyCzytac needed the id probe.
    expect(db.__storedIdRows).toHaveBeenCalledTimes(1);
  });

  it('does not count the stored ids of a closed source, which need nothing done', async () => {
    const preferences = { providersNamedInRules: vi.fn().mockResolvedValue(new Set()) };
    service = new ProviderConfigService(db as never, undefined, preferences as never);
    db.__storedIdRows.mockResolvedValue([{ bookId: 7 }]);

    const statuses = await service.getProviderStatuses(await service.getConfig());

    expect(statuses.find((s) => s.key === MetadataProviderKey.LUBIMYCZYTAC)?.movedOut?.inUse).toBe(true);
    expect(statuses.find((s) => s.key === MetadataProviderKey.ALADIN)?.movedOut?.inUse).toBe(false);
    expect(db.__storedIdRows).toHaveBeenCalledTimes(1);
  });

  it('lists a moved-out source only until it is registered again', async () => {
    const httpProviders = {
      registered: () => [{ key: 'lubimyczytac', label: 'LubimyCzytac', enabled: true, status: 'ok', info: { supportedFields: ['title'] } }],
    };
    service = new ProviderConfigService(db as never, httpProviders as never);

    const statuses = await service.getProviderStatuses(await service.getConfig());

    expect(statuses.filter((s) => s.movedOut).map((s) => s.key)).toEqual([MetadataProviderKey.ALADIN]);
  });

  it('deletes the stored settings of sources that moved out, Aladin key included', async () => {
    db.__tx.query.appSettings.findFirst.mockResolvedValue({
      value: JSON.stringify({
        google: { enabled: true, apiKey: 'g' },
        aladin: { enabled: true, ttbKey: 'ttb-secret' },
        lubimyczytac: { enabled: true },
      }),
    });

    await service.onModuleInit();

    expect(db.__txUpdateChain.set).toHaveBeenCalledWith({ value: JSON.stringify({ google: { enabled: true, apiKey: 'g' } }) });
  });

  it('leaves stored settings alone when no moved-out source is in them', async () => {
    db.__tx.query.appSettings.findFirst.mockResolvedValue({ value: JSON.stringify({ google: { enabled: true, apiKey: 'g' } }) });

    await service.onModuleInit();

    expect(db.__tx.update).not.toHaveBeenCalled();
  });

  it('reports hardcover as configured when api key is present', async () => {
    const statuses = await service.getProviderStatuses({
      google: { enabled: true, apiKey: 'g' },
      amazon: { enabled: true, domain: 'amazon.com', cookie: 'c' },
      goodreads: { enabled: true },
      hardcover: { enabled: true, apiKey: 'h-key' },
      openLibrary: { enabled: true },
      itunes: { enabled: true, coverResolution: 'high' },
      audible: { enabled: false, domain: 'com' },
      audnexus: { enabled: false },
      librofm: { enabled: false },
      comicvine: { enabled: false, apiKey: '' },
      ranobedb: { enabled: false },
      kobo: { enabled: false, country: 'us', language: 'en' },
    });

    expect(statuses.find((s) => s.key === MetadataProviderKey.HARDCOVER)?.configured).toBe(true);
    expect(statuses.find((s) => s.key === MetadataProviderKey.GOOGLE)?.hint).toBeUndefined();
    expect(statuses.find((s) => s.key === MetadataProviderKey.AMAZON)?.hint).toBeUndefined();
  });

  it('tests Hardcover provider using bearer-stripped token from patch config', async () => {
    db.query.appSettings.findFirst.mockResolvedValue(undefined);
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          data: { me: [{ username: 'reader' }] },
        }),
        { status: 200 },
      ),
    );

    const result = await service.testProvider(MetadataProviderKey.HARDCOVER, {
      hardcover: { apiKey: 'Bearer token-123' },
    });

    expect(result).toEqual({
      key: MetadataProviderKey.HARDCOVER,
      ok: true,
      status: 'success',
      message: 'Connected as reader.',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.hardcover.app/v1/graphql',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer token-123',
        }),
      }),
    );
  });

  it('tests Hardcover provider with quoted bearer token input', async () => {
    db.query.appSettings.findFirst.mockResolvedValue(undefined);
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          data: { me: [{ username: 'reader' }] },
        }),
        { status: 200 },
      ),
    );

    await service.testProvider(MetadataProviderKey.HARDCOVER, {
      hardcover: { apiKey: '"Bearer token-123"' },
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.hardcover.app/v1/graphql',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer token-123',
        }),
      }),
    );
  });

  it('returns warning for Amazon bot-check responses', async () => {
    db.query.appSettings.findFirst.mockResolvedValue(undefined);
    fetchMock.mockResolvedValue(
      new Response('<html><title>Robot Check</title>Sorry, we just need to make sure you are not a robot.</html>', {
        status: 200,
      }),
    );

    const result = await service.testProvider(MetadataProviderKey.AMAZON, {
      amazon: { cookie: 'Cookie: x-main=abc' },
    });

    expect(result.ok).toBe(false);
    expect(result.status).toBe('warning');
    expect(result.message).toContain('bot-check');
    expect(fetchMock.mock.calls[0][1]?.headers).not.toHaveProperty('referer');
  });

  it('returns warning for Amazon interstitial challenge responses', async () => {
    db.query.appSettings.findFirst.mockResolvedValue(undefined);
    fetchMock.mockResolvedValue(
      new Response(
        '<script>function triggerInterstitialChallenge() { xhr.open("POST", "/_sec/verify?provider=interstitial"); xhr.send(JSON.stringify({"bm-verify":"token"})); }</script>',
        { status: 200 },
      ),
    );

    const result = await service.testProvider(MetadataProviderKey.AMAZON, {
      amazon: { cookie: 'session-cookie' },
    });

    expect(result).toEqual({
      key: MetadataProviderKey.AMAZON,
      ok: false,
      status: 'warning',
      message: 'Amazon responded with a bot-check page. Use a fresh browser session cookie.',
    });
  });

  it('falls back to the allowlisted Amazon origin for an untrusted domain', async () => {
    db.query.appSettings.findFirst.mockResolvedValue(undefined);
    fetchMock.mockResolvedValue(new Response('<html>Amazon results</html>', { status: 200 }));

    await service.testProvider(MetadataProviderKey.AMAZON, {
      amazon: { domain: 'localhost' },
    });

    const requestUrl = fetchMock.mock.calls[0]?.[0];
    expect(requestUrl).toBeInstanceOf(URL);
    expect((requestUrl as URL).hostname).toBe('www.amazon.com');
  });

  it('rejects unsupported provider test requests', async () => {
    await expect(service.testProvider(MetadataProviderKey.GOODREADS, {})).rejects.toThrow('Provider test not supported');
  });
});
