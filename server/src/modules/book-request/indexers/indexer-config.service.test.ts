import { BadGatewayException, BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { DEFAULT_INDEXER_CATEGORIES, INDEXER_COLORS } from '@bookorbit/types';

import type { RequestIndexerManagerRow, RequestIndexerRow } from '../../../db/schema';
import { IndexerSearchException } from './indexer-adapter';
import { IndexerConfigService } from './indexer-config.service';
import { PluginIndexerAdapter } from './plugins/plugin-host';

function indexerRow(overrides: Partial<RequestIndexerRow> = {}): RequestIndexerRow {
  return {
    id: 9,
    name: 'jackett',
    adapterType: 'torznab',
    managerId: null,
    managerExternalId: null,
    managerAvailable: true,
    managerLastSeenAt: null,
    managerMetadata: null,
    enabled: true,
    // TEST-NET-3 literal: no DNS lookup in tests, and not a private address.
    baseUrl: 'http://203.0.113.10:9117',
    credentialsEnc: 'cipher',
    allowPrivateAddress: false,
    applyTrackerSeedGoals: true,
    seedRatioGoal: null,
    seedTimeMinutes: null,
    categories: null,
    disabledMediaKinds: [],
    isbnSearchDisabled: false,
    settings: null,
    networkProfile: null,
    lastTestedAt: null,
    lastTestOk: null,
    lastErrorMessage: null,
    lastSearchAt: null,
    lastSearchOk: null,
    lastSearchError: null,
    searchFailureStreak: 0,
    createdAt: new Date('2026-08-18T00:00:00Z'),
    updatedAt: new Date('2026-08-18T00:00:00Z'),
    ...overrides,
  };
}

function makeService(
  overrides: {
    repo?: Record<string, unknown>;
    credentials?: Record<string, unknown>;
    adapter?: Record<string, unknown>;
    registry?: Record<string, unknown>;
    managers?: Record<string, unknown>;
  } = {},
) {
  const repo = {
    findAll: vi.fn().mockResolvedValue([indexerRow()]),
    findAssignedColors: vi.fn().mockResolvedValue([null]),
    findById: vi.fn().mockResolvedValue(indexerRow()),
    findSeedPolicyById: vi.fn().mockResolvedValue({
      managerId: null,
      inheritSeedLimits: null,
      id: 9,
      adapterType: 'torznab',
      applyTrackerSeedGoals: true,
      seedRatioGoal: null,
      seedTimeMinutes: null,
    }),
    findAllEnabled: vi.fn().mockResolvedValue([indexerRow()]),
    create: vi.fn().mockResolvedValue(indexerRow()),
    update: vi.fn().mockResolvedValue(indexerRow()),
    delete: vi.fn().mockResolvedValue(undefined),
    recordTestResult: vi.fn().mockResolvedValue(undefined),
    ...overrides.repo,
  };
  const credentials = {
    encrypt: vi.fn().mockReturnValue('cipher'),
    decrypt: vi.fn().mockReturnValue('api-key'),
    isConfigured: vi.fn().mockReturnValue(true),
    ...overrides.credentials,
  };
  const adapter = {
    label: 'Torznab',
    requiresCredential: false,
    test: vi.fn().mockResolvedValue({ success: true, indexerName: 'Jackett' }),
    forget: vi.fn(),
    ...overrides.adapter,
  };
  const registry = {
    require: vi.fn().mockReturnValue(adapter),
    find: vi.fn().mockReturnValue(adapter),
    defaultCategories: vi.fn().mockReturnValue(DEFAULT_INDEXER_CATEGORIES.torznab),
    seedsBack: vi.fn().mockReturnValue(true),
    ...overrides.registry,
  };
  const managers = {
    findRowsByIds: vi.fn().mockResolvedValue([]),
    findRowById: vi.fn().mockResolvedValue(undefined),
    findById: vi.fn().mockResolvedValue(undefined),
    ...overrides.managers,
  };
  return {
    service: new IndexerConfigService(repo as never, credentials as never, registry as never, managers as never),
    repo,
    credentials,
    registry,
    adapter,
    managers,
  };
}

const createDto = { name: 'jackett', adapterType: 'torznab' as const, baseUrl: 'http://203.0.113.10:9117' };

describe('IndexerConfigService', () => {
  it('resolves a managed child with its manager credential and policy', async () => {
    const managed = indexerRow({
      managerId: 3,
      managerExternalId: '7',
      managerMetadata: { displayName: 'Managed books', implementation: 'Cardigann', protocol: 'torrent', priority: 5 },
      credentialsEnc: null,
    });
    const manager = {
      id: 3,
      credentialsEnc: 'manager-cipher',
      allowPrivateAddress: true,
      networkProfile: { resolvers: ['1.1.1.1'] },
      perIndexerTimeoutSeconds: 90,
      overallSearchBudgetSeconds: 120,
      autoExpandCategories: true,
    } as RequestIndexerManagerRow;
    const { service, credentials } = makeService({
      repo: { findAllEnabled: vi.fn().mockResolvedValue([managed]) },
      managers: { findRowsByIds: vi.fn().mockResolvedValue([manager]) },
    });

    await expect(service.resolveEnabledConfigs()).resolves.toEqual([
      expect.objectContaining({
        id: 9,
        name: 'Managed books',
        managerId: 3,
        managerPriority: 5,
        managerImplementation: 'Cardigann',
        credential: 'api-key',
        allowPrivateAddress: true,
        networkProfile: { resolvers: ['1.1.1.1'] },
        perIndexerTimeoutSeconds: 90,
        overallSearchBudgetSeconds: 120,
        autoExpandCategories: true,
      }),
    ]);
    expect(credentials.decrypt).toHaveBeenCalledWith('manager-cipher');
  });

  it("resolves one managed child without reading its manager's other sources", async () => {
    const managed = indexerRow({
      managerId: 3,
      managerExternalId: '7',
      managerMetadata: { displayName: 'Managed books', implementation: null, protocol: 'torrent', priority: 5 },
      credentialsEnc: null,
    });
    const manager = { id: 3, credentialsEnc: 'manager-cipher', allowPrivateAddress: true, perIndexerTimeoutSeconds: 90 } as RequestIndexerManagerRow;
    const { service, managers, credentials } = makeService({
      repo: { findById: vi.fn().mockResolvedValue(managed) },
      managers: { findRowById: vi.fn().mockResolvedValue(manager) },
    });

    await expect(service.resolveConfig(9)).resolves.toEqual(
      expect.objectContaining({ id: 9, name: 'Managed books', managerId: 3, credential: 'api-key', perIndexerTimeoutSeconds: 90 }),
    );
    expect(credentials.decrypt).toHaveBeenCalledWith('manager-cipher');
    // A search resolves every enabled row in turn, so reading the manager's whole source list here
    // would cost one full read of it per managed indexer being searched.
    expect(managers.findById).not.toHaveBeenCalled();
  });

  describe('resolveNetworkProfile', () => {
    const proxied = { proxyUrl: 'http://gluetun:8888' };

    it("returns the source's own profile without decrypting its credential", async () => {
      const { service, credentials } = makeService({
        repo: { findById: vi.fn().mockResolvedValue(indexerRow({ networkProfile: proxied, credentialsEnc: 'cipher' })) },
      });

      await expect(service.resolveNetworkProfile(9)).resolves.toEqual(proxied);
      expect(credentials.decrypt).not.toHaveBeenCalled();
    });

    /** A managed source is reached the way its manager is, the same rule `resolveConfig` applies. */
    it("prefers the manager's profile for a managed source", async () => {
      const managed = indexerRow({ managerId: 3, managerExternalId: '7', networkProfile: { proxyUrl: 'http://stale:1' } });
      const { service } = makeService({
        repo: { findById: vi.fn().mockResolvedValue(managed) },
        managers: { findRowById: vi.fn().mockResolvedValue({ id: 3, networkProfile: proxied } as RequestIndexerManagerRow) },
      });

      await expect(service.resolveNetworkProfile(9)).resolves.toEqual(proxied);
    });

    it('answers null for a source that no longer exists', async () => {
      const { service } = makeService({ repo: { findById: vi.fn().mockResolvedValue(undefined) } });

      await expect(service.resolveNetworkProfile(9)).resolves.toBeNull();
    });
  });

  it('refuses direct edits and deletion of a managed child', async () => {
    const managed = indexerRow({
      managerId: 3,
      managerExternalId: '7',
      managerMetadata: { displayName: 'Managed', implementation: null, protocol: 'torrent', priority: null },
    });
    const { service, repo } = makeService({ repo: { findById: vi.fn().mockResolvedValue(managed) } });

    await expect(service.update(9, { enabled: false })).rejects.toThrow(/manager/);
    await expect(service.remove(9)).rejects.toThrow(/manager/);
    expect(repo.update).not.toHaveBeenCalled();
    expect(repo.delete).not.toHaveBeenCalled();
  });

  it('never returns the stored credential, only whether there is one', async () => {
    const { service } = makeService();

    const { indexers } = await service.findAll();

    expect(indexers[0].hasCredential).toBe(true);
    expect(JSON.stringify(indexers[0])).not.toContain('cipher');
  });

  it('encrypts a credential rather than storing it in the clear', async () => {
    const { service, credentials, repo } = makeService();

    await service.create({ ...createDto, credential: 'api-key' });

    expect(credentials.encrypt).toHaveBeenCalledWith('api-key');
    expect(repo.create).toHaveBeenCalledWith(expect.objectContaining({ credentialsEnc: 'cipher' }));
  });

  it('creates explicit seed policy and defaults unset policy safely', async () => {
    const { service, repo } = makeService();

    await service.create({
      ...createDto,
      applyTrackerSeedGoals: false,
      seedRatioGoal: 1.25,
      seedTimeMinutes: 60,
    });
    expect(repo.create).toHaveBeenLastCalledWith(expect.objectContaining({ applyTrackerSeedGoals: false, seedRatioGoal: 1.25, seedTimeMinutes: 60 }));

    await service.create(createDto);
    expect(repo.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ applyTrackerSeedGoals: true, seedRatioGoal: null, seedTimeMinutes: null }),
    );
  });

  it('patches and clears each seed dimension independently', async () => {
    const { service, repo } = makeService();

    await service.update(9, { seedRatioGoal: 2 });
    expect(repo.update).toHaveBeenLastCalledWith(9, { seedRatioGoal: 2 });

    await service.update(9, { seedRatioGoal: null, seedTimeMinutes: null });
    expect(repo.update).toHaveBeenLastCalledWith(9, { seedRatioGoal: null, seedTimeMinutes: null });
  });

  it.each([{ seedTimeMinutes: 60 }, { applyTrackerSeedGoals: false }])(
    'rejects non-default seed policy for a non-seeding adapter before writing',
    async (policy) => {
      const { service, repo } = makeService({ registry: { seedsBack: vi.fn().mockReturnValue(false) } });

      await expect(service.update(9, policy)).rejects.toMatchObject({
        response: expect.objectContaining({ errorCode: 'INDEXER_SETTINGS_INVALID' }),
      });
      expect(repo.update).not.toHaveBeenCalled();
    },
  );

  it('clears inert policy on a successful save to a loaded non-seeding adapter', async () => {
    const { service, repo } = makeService({ registry: { seedsBack: vi.fn().mockReturnValue(false) } });

    await service.update(9, { enabled: false });

    expect(repo.update).toHaveBeenCalledWith(9, {
      enabled: false,
      applyTrackerSeedGoals: true,
      seedRatioGoal: null,
      seedTimeMinutes: null,
    });
  });

  it('refuses saves without clearing policy while a plugin adapter is unavailable', async () => {
    const { service, repo } = makeService({
      registry: {
        require: vi.fn().mockImplementation(() => {
          throw new BadRequestException('Unknown indexer type: missing-plugin');
        }),
        seedsBack: vi.fn().mockReturnValue(false),
      },
    });

    await expect(service.update(9, { enabled: false })).rejects.toBeInstanceOf(BadRequestException);
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('preserves host seed policy across a seeding-to-seeding adapter change when omitted', async () => {
    const { service, repo } = makeService();

    await service.update(9, { adapterType: 'other-torrent' });

    const patch = repo.update.mock.calls.at(-1)?.[1];
    expect(patch).not.toHaveProperty('seedRatioGoal');
    expect(patch).not.toHaveProperty('seedTimeMinutes');
  });

  it('reads current seed policy without decrypting credentials', async () => {
    const { service, repo, credentials } = makeService();

    await expect(service.resolveSeedPolicy(9)).resolves.toEqual({
      id: 9,
      adapterType: 'torznab',
      seedsBack: true,
      applyTrackerSeedGoals: true,
      seedRatioGoal: null,
      seedTimeMinutes: null,
    });
    expect(repo.findSeedPolicyById).toHaveBeenCalledWith(9);
    expect(credentials.decrypt).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: 'disabled manager with stale inherited values',
      managerId: 3,
      inheritSeedLimits: false,
      applyTrackerSeedGoals: true,
      expectedTracker: false,
      expectedRatio: null,
      expectedTime: null,
    },
    {
      name: 'enabled manager with configured limits',
      managerId: 3,
      inheritSeedLimits: true,
      applyTrackerSeedGoals: false,
      expectedTracker: false,
      expectedRatio: 1,
      expectedTime: 4320,
    },
    {
      name: 'missing manager',
      managerId: 3,
      inheritSeedLimits: null,
      applyTrackerSeedGoals: true,
      expectedTracker: false,
      expectedRatio: null,
      expectedTime: null,
    },
    {
      name: 'standalone source with tracker fallback',
      managerId: null,
      inheritSeedLimits: null,
      applyTrackerSeedGoals: true,
      expectedTracker: true,
      expectedRatio: 1,
      expectedTime: 4320,
    },
    {
      name: 'standalone source with manual overrides only',
      managerId: null,
      inheritSeedLimits: null,
      applyTrackerSeedGoals: false,
      expectedTracker: false,
      expectedRatio: 1,
      expectedTime: 4320,
    },
  ])(
    'resolves seed policy for a $name',
    async ({ managerId, inheritSeedLimits, applyTrackerSeedGoals, expectedTracker, expectedRatio, expectedTime }) => {
      const { service, credentials, managers } = makeService({
        repo: {
          findSeedPolicyById: vi.fn().mockResolvedValue({
            id: 9,
            adapterType: 'torznab',
            managerId,
            inheritSeedLimits,
            applyTrackerSeedGoals,
            seedRatioGoal: 1,
            seedTimeMinutes: 4320,
          }),
        },
      });

      await expect(service.resolveSeedPolicy(9)).resolves.toEqual({
        id: 9,
        adapterType: 'torznab',
        seedsBack: true,
        applyTrackerSeedGoals: expectedTracker,
        seedRatioGoal: expectedRatio,
        seedTimeMinutes: expectedTime,
      });
      expect(credentials.decrypt).not.toHaveBeenCalled();
      expect(managers.findById).not.toHaveBeenCalled();
      expect(managers.findRowById).not.toHaveBeenCalled();
    },
  );

  it('uses the current manager toggle on each grab without waiting for a source synchronization', async () => {
    const row = {
      id: 9,
      adapterType: 'torznab',
      managerId: 3,
      inheritSeedLimits: true,
      applyTrackerSeedGoals: true,
      seedRatioGoal: 1,
      seedTimeMinutes: 4320,
    };
    const { service } = makeService({ repo: { findSeedPolicyById: vi.fn().mockImplementation(() => Promise.resolve({ ...row })) } });

    await expect(service.resolveSeedPolicy(9)).resolves.toMatchObject({ applyTrackerSeedGoals: false, seedRatioGoal: 1, seedTimeMinutes: 4320 });
    row.inheritSeedLimits = false;
    await expect(service.resolveSeedPolicy(9)).resolves.toMatchObject({ applyTrackerSeedGoals: false, seedRatioGoal: null, seedTimeMinutes: null });
    row.inheritSeedLimits = true;
    await expect(service.resolveSeedPolicy(9)).resolves.toMatchObject({ applyTrackerSeedGoals: false, seedRatioGoal: 1, seedTimeMinutes: 4320 });
  });

  it('assigns a random unused color when a new indexer does not name one', async () => {
    const existing = INDEXER_COLORS.filter((color) => color !== 'teal');
    const { service, repo } = makeService({ repo: { findAssignedColors: vi.fn().mockResolvedValue(existing) } });

    await service.create(createDto);

    expect(repo.create).toHaveBeenCalledWith(expect.objectContaining({ color: 'teal' }));
  });

  it('preserves an explicit no-color choice on a new indexer', async () => {
    const { service, repo } = makeService();

    await service.create({ ...createDto, color: null });

    expect(repo.findAssignedColors).not.toHaveBeenCalled();
    expect(repo.create).toHaveBeenCalledWith(expect.objectContaining({ color: null }));
  });

  /** The refusal is the point: a tracker key in the clear is worse than a form that will not save. */
  it('lets the refusal to encrypt without a key surface instead of saving plaintext', async () => {
    const { service, repo } = makeService({
      credentials: {
        encrypt: vi.fn(() => {
          throw new BadRequestException({ message: 'no key', errorCode: 'REQUEST_ENCRYPTION_KEY_MISSING' });
        }),
      },
    });

    await expect(service.create({ ...createDto, credential: 'api-key' })).rejects.toThrow(BadRequestException);
    expect(repo.create).not.toHaveBeenCalled();
  });

  /**
   * Unlike a download client this defaults to off: a public tracker has no business resolving to a
   * private address, and a self-hosted torznab proxy is the one case worth opting into.
   */
  it('refuses a private address unless the row opts in', async () => {
    const { service, repo } = makeService();

    await expect(service.create({ ...createDto, baseUrl: 'http://192.168.1.10:9117' })).rejects.toMatchObject({
      response: expect.objectContaining({ errorCode: 'INDEXER_URL_PRIVATE' }),
    });
    expect(repo.create).not.toHaveBeenCalled();

    await expect(service.create({ ...createDto, baseUrl: 'http://192.168.1.10:9117', allowPrivateAddress: true })).resolves.toBeDefined();
  });

  it('keeps the stored credential when the form omits one', async () => {
    const { service, repo } = makeService();

    await service.update(9, { enabled: false });

    expect(repo.update).toHaveBeenCalledWith(9, { enabled: false });
  });

  it('clears the credential when the form sends an empty one', async () => {
    const { service, repo } = makeService();

    await service.update(9, { credential: '' });

    expect(repo.update).toHaveBeenCalledWith(9, { credentialsEnc: null });
  });

  /**
   * A rotated or unset `BOOK_REQUEST_ENCRYPTION_KEY` leaves stored credentials unreadable. One such
   * row used to abort the whole resolve, so a search fanned out over nothing and the picker showed
   * an error with no sources in it.
   */
  it('carries the refusal on the row rather than abandoning every other enabled source', async () => {
    const { service, credentials } = makeService({
      repo: { findAllEnabled: vi.fn().mockResolvedValue([indexerRow({ id: 1 }), indexerRow({ id: 2, credentialsEnc: null })]) },
    });
    credentials.decrypt.mockImplementation(() => {
      throw new BadRequestException('Stored credentials could not be decrypted');
    });

    const configs = await service.resolveEnabledConfigs();

    expect(configs).toHaveLength(2);
    expect(configs[0]).toMatchObject({ id: 1, credential: null, credentialError: expect.stringContaining('could not be decrypted') });
    // A source holding no credential never touched the key, so it is unaffected.
    expect(configs[1]).toMatchObject({ id: 2, credential: null, credentialError: null });
  });

  /** The single-indexer resolve is about that one indexer, so its caller wants the refusal thrown. */
  it('still throws when a single indexer is resolved by id', async () => {
    const { service, credentials } = makeService();
    credentials.decrypt.mockImplementation(() => {
      throw new BadRequestException('Stored credentials could not be decrypted');
    });

    await expect(service.resolveConfig(9)).rejects.toThrow(BadRequestException);
  });

  /** A cached session outliving its config would keep talking to the old host with the old key. */
  it('drops the adapter session when the connection details change', async () => {
    const { service, adapter } = makeService();

    await service.update(9, { baseUrl: 'http://203.0.113.11:9117' });
    expect(adapter.forget).toHaveBeenCalledWith(9);

    adapter.forget.mockClear();
    await service.update(9, { enabled: false });
    expect(adapter.forget).not.toHaveBeenCalled();
  });

  /** A plugin's in-memory session otherwise outranks the stored credential until the process restarts. */
  it('drops a plugin-backed session when its connection details change', async () => {
    const forget = vi.fn();
    const adapter = new PluginIndexerAdapter(
      {
        apiVersion: 1,
        type: 'demo-tracker',
        label: 'Demo Tracker',
        requiresCredential: true,
        credentialKind: 'sessionId',
        mediaKinds: ['ebook'],
        usesCategories: false,
        seedsBack: true,
        search: () => Promise.resolve([]),
        test: () => Promise.resolve({ success: true }),
        fetchTorrentFile: () => Promise.resolve(new Uint8Array()),
        forget,
      },
      {} as never,
    );
    const { service } = makeService({
      repo: { findById: vi.fn().mockResolvedValue(indexerRow({ adapterType: 'demo-tracker' })) },
      registry: { require: vi.fn().mockReturnValue(adapter), find: vi.fn().mockReturnValue(adapter) },
    });

    await service.update(9, { credential: 'a-new-session' });
    await service.update(9, { baseUrl: 'http://203.0.113.11:9117' });
    await service.update(9, { allowPrivateAddress: true });
    expect(forget.mock.calls).toEqual([[9], [9], [9]]);

    forget.mockClear();
    await service.update(9, { name: 'renamed', enabled: false });
    expect(forget).not.toHaveBeenCalled();
  });

  it('falls back to the adapter default categories for a medium left blank', async () => {
    const { service, repo } = makeService();

    await service.create({ ...createDto, categories: { ebook: [8010] } });

    expect(repo.create).toHaveBeenCalledWith(expect.objectContaining({ categories: { ebook: [8010], audiobook: [3030] } }));
  });

  /** A key for one tracker is not a key for another, and its settings are the old adapter's. */
  it('drops the stored credential and settings when the adapter type changes', async () => {
    const { service, repo } = makeService({
      repo: { findById: vi.fn().mockResolvedValue(indexerRow({ adapterType: 'torznab', credentialsEnc: 'cipher', settings: { seedTime: 4 } })) },
    });

    await service.update(1, { adapterType: 'newznab' as never });

    expect(repo.update).toHaveBeenCalledWith(1, expect.objectContaining({ credentialsEnc: null, settings: null }));
  });

  it('does not carry an overlapping setting key into a different adapter', async () => {
    const { service, repo } = makeService({
      repo: { findById: vi.fn().mockResolvedValue(indexerRow({ adapterType: 'old-plugin', settings: { minSeeders: 4 } })) },
      registry: {
        require: vi.fn().mockReturnValue({ settingsFields: [{ key: 'minSeeders', label: 'Minimum seeders', type: 'number' }] }),
      },
    });

    await service.update(1, { adapterType: 'new-plugin' as never });

    expect(repo.update).toHaveBeenCalledWith(1, expect.objectContaining({ settings: null }));
  });

  it('keeps the stored credential when the adapter type is unchanged', async () => {
    const { service, repo } = makeService({
      repo: { findById: vi.fn().mockResolvedValue(indexerRow({ adapterType: 'torznab', credentialsEnc: 'cipher' })) },
    });

    await service.update(1, { name: 'renamed' });

    expect(repo.update).toHaveBeenCalledWith(1, { name: 'renamed' });
  });

  /** A plugin declares its own; the compile-time map only knows the built-ins. */
  it('falls back to a plugin adapter default categories rather than to nothing', async () => {
    const { service, repo } = makeService({
      registry: { defaultCategories: vi.fn().mockReturnValue({ ebook: [4040], audiobook: [4050] }) },
    });

    await service.create({ ...createDto, adapterType: 'librivox' as never, categories: undefined });

    expect(repo.create).toHaveBeenCalledWith(expect.objectContaining({ categories: { ebook: [4040], audiobook: [4050] } }));
  });

  it('reports a duplicate name as a conflict rather than a 500', async () => {
    const { service } = makeService({
      repo: { create: vi.fn().mockRejectedValue(new Error('Failed query', { cause: Object.assign(new Error('dupe'), { code: '23505' }) })) },
    });

    await expect(service.create(createDto)).rejects.toThrow(ConflictException);
  });

  it('404s an indexer that does not exist', async () => {
    const { service } = makeService({ repo: { findById: vi.fn().mockResolvedValue(undefined) } });

    await expect(service.findOne(9)).rejects.toThrow(NotFoundException);
  });

  it('refuses a source-only delete for a plugin-backed indexer', async () => {
    const { service, repo } = makeService({ repo: { findById: vi.fn().mockResolvedValue(indexerRow({ adapterType: 'demo-tracker' })) } });

    await expect(service.remove(9)).rejects.toThrow(/deleted with its plugin/i);
    expect(repo.delete).not.toHaveBeenCalled();
  });

  /**
   * An indexer that needs a key rejects every search without one, and doing so as a per-indexer
   * failure in the picker hides it from the one person who could fix it.
   */
  it('refuses to save an adapter that cannot work without a credential', async () => {
    const { service, repo } = makeService({ adapter: { label: 'Torznab', requiresCredential: true } });

    await expect(service.create({ ...createDto, adapterType: 'torznab' })).rejects.toMatchObject({
      response: expect.objectContaining({ errorCode: 'INDEXER_CREDENTIAL_REQUIRED' }),
    });
    expect(repo.create).not.toHaveBeenCalled();

    await expect(service.create({ ...createDto, adapterType: 'torznab', credential: 'an-api-key' })).resolves.toBeDefined();
  });

  /** Editing an unrelated field must not trip the rule on a row that already holds a session. */
  it('counts the stored credential when the form omits one', async () => {
    const { service, repo } = makeService({ adapter: { label: 'Torznab', requiresCredential: true } });

    await expect(service.update(9, { enabled: false })).resolves.toBeDefined();
    expect(repo.update).toHaveBeenCalledWith(9, { enabled: false });

    await expect(service.update(9, { credential: '' })).rejects.toMatchObject({
      response: expect.objectContaining({ errorCode: 'INDEXER_CREDENTIAL_REQUIRED' }),
    });
  });

  it('stamps the row with the test outcome so the settings card can show it', async () => {
    const { service, repo } = makeService();

    await expect(service.test(9)).resolves.toMatchObject({ success: true });
    expect(repo.recordTestResult).toHaveBeenCalledWith(9, true, null);
  });

  describe('account', () => {
    it("returns what the source's adapter says about the account", async () => {
      const status = { className: 'VIP', unsatisfied: { count: 3, limit: 50 } };
      const { service } = makeService({ adapter: { account: vi.fn().mockResolvedValue(status) } });

      await expect(service.account(9)).resolves.toBe(status);
    });

    it('404s a source that cannot describe its account', async () => {
      const { service } = makeService();

      await expect(service.account(9)).rejects.toBeInstanceOf(NotFoundException);
    });

    it("reports the source's refusal as a bad gateway with its own message", async () => {
      const { service } = makeService({
        adapter: { account: vi.fn().mockRejectedValue(new IndexerSearchException('unauthorized', 'MyAnonaMouse: the session expired')) },
      });

      const error = await service.account(9).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(BadGatewayException);
      expect((error as BadGatewayException).getResponse()).toMatchObject({
        message: 'MyAnonaMouse: the session expired',
        errorCode: 'INDEXER_ACCOUNT_FAILED',
      });
    });
  });

  it('keeps bounded plugin strings large enough for challenge cookies', async () => {
    const { service, repo } = makeService({
      adapter: { settingsFields: [{ key: 'challengeCookies', type: 'string', label: 'Challenge cookies' }] },
    });
    const challengeCookies = 'x'.repeat(2_048);

    await service.create({ ...createDto, settings: { challengeCookies } });

    expect(repo.create).toHaveBeenCalledWith(expect.objectContaining({ settings: { challengeCookies } }));
  });

  it('drops plugin strings above the bounded setting limit', async () => {
    const { service, repo } = makeService({
      adapter: { settingsFields: [{ key: 'challengeCookies', type: 'string', label: 'Challenge cookies' }] },
    });

    await service.create({ ...createDto, settings: { challengeCookies: 'x'.repeat(2_049) } });

    expect(repo.create).toHaveBeenCalledWith(expect.objectContaining({ settings: null }));
  });

  it('canonicalizes a constrained plugin list before storing it', async () => {
    const { service, repo } = makeService({
      adapter: {
        settingsFields: [
          {
            key: 'ebookFormats',
            type: 'string',
            format: 'list',
            label: 'Ebook formats',
            options: ['epub', 'mobi', 'pdf'],
            minItems: 1,
          },
        ],
      },
    });

    await service.create({ ...createDto, settings: { ebookFormats: ' EPUB, mobi,epub ' } });

    expect(repo.create).toHaveBeenCalledWith(expect.objectContaining({ settings: { ebookFormats: 'epub,mobi' } }));
  });

  it.each(['epubdsdsd', ''])('refuses an unusable constrained plugin list: %s', async (ebookFormats) => {
    const { service, repo } = makeService({
      adapter: {
        settingsFields: [
          {
            key: 'ebookFormats',
            type: 'string',
            format: 'list',
            label: 'Ebook formats',
            options: ['epub', 'mobi', 'pdf'],
            minItems: 1,
          },
        ],
      },
    });

    await expect(service.create({ ...createDto, settings: { ebookFormats } })).rejects.toMatchObject({
      response: expect.objectContaining({ errorCode: 'INDEXER_SETTINGS_INVALID' }),
    });
    expect(repo.create).not.toHaveBeenCalled();
  });
});
