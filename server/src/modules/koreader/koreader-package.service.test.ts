import { BadRequestException, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import * as unzipper from 'unzipper';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { KoreaderPackageService } from './koreader-package.service';
import { SELF_UPDATE_MIN_PLUGIN_VERSION } from './koreader-plugin-update.util';

function makeCredentialsRow(overrides?: Record<string, unknown>) {
  return {
    userId: 7,
    username: 'reader',
    passwordHash: 'stored-bcrypt-hash',
    passwordMd5: '0123456789abcdef0123456789abcdef',
    syncEnabled: true,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

describe('KoreaderPackageService', () => {
  let service: KoreaderPackageService;
  let mockRepo: { findKoreaderUser: ReturnType<typeof vi.fn> };
  let mockPluginRepo: { listDevicePluginVersions: ReturnType<typeof vi.fn> };
  let pluginDir: string;

  function makeService(sourcePath?: string, version = 'test-server-version') {
    return new KoreaderPackageService(
      mockRepo as never,
      mockPluginRepo as never,
      {
        koreaderPluginSourcePath: sourcePath ?? pluginDir,
        version,
      } as never,
    );
  }

  async function readZipEntries(zip: Buffer): Promise<Map<string, string>> {
    const directory = await unzipper.Open.buffer(zip);
    const entries = new Map<string, string>();
    for (const file of directory.files) {
      if (file.type === 'File') {
        entries.set(file.path, (await file.buffer()).toString('utf8'));
      }
    }
    return entries;
  }

  beforeAll(() => {
    pluginDir = mkdtempSync(join(tmpdir(), 'bookorbit-koplugin-test-'));
    writeFileSync(join(pluginDir, 'main.lua'), 'local PLUGIN_VERSION = "1.2.3"\nreturn {}\n');
    writeFileSync(join(pluginDir, '_meta.lua'), 'return { name = "bookorbit" }\n');
    writeFileSync(join(pluginDir, '.DS_Store'), 'junk');
    mkdirSync(join(pluginDir, 'assets'));
    writeFileSync(join(pluginDir, 'assets', 'note.txt'), 'nested\n');
  });

  afterAll(() => {
    rmSync(pluginDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});

    mockRepo = { findKoreaderUser: vi.fn() };
    mockPluginRepo = { listDevicePluginVersions: vi.fn().mockResolvedValue([]) };
    service = makeService();
  });

  it('throws NotFoundException when no credentials exist', async () => {
    mockRepo.findKoreaderUser.mockResolvedValue(undefined);

    await expect(service.buildPluginPackage(7, 'https://books.example.com')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('throws BadRequestException when stored credentials have no md5', async () => {
    mockRepo.findKoreaderUser.mockResolvedValue(makeCredentialsRow({ passwordMd5: null }));

    await expect(service.buildPluginPackage(7, 'https://books.example.com')).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each(['not a url', 'ftp://books.example.com', ''])('rejects invalid origin %j', async (origin) => {
    mockRepo.findKoreaderUser.mockResolvedValue(makeCredentialsRow());

    await expect(service.buildPluginPackage(7, origin)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('throws ServiceUnavailableException when the plugin source folder is missing', async () => {
    mockRepo.findKoreaderUser.mockResolvedValue(makeCredentialsRow());
    service = makeService(join(pluginDir, 'does-not-exist'));

    await expect(service.buildPluginPackage(7, 'https://books.example.com')).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('builds a zip with the plugin files and a provision file', async () => {
    mockRepo.findKoreaderUser.mockResolvedValue(makeCredentialsRow());

    const zip = await service.buildPluginPackage(7, 'https://books.example.com');
    const entries = await readZipEntries(zip);

    expect(entries.has('bookorbit.koplugin/main.lua')).toBe(true);
    expect(entries.has('bookorbit.koplugin/_meta.lua')).toBe(true);
    expect(entries.has('bookorbit.koplugin/assets/note.txt')).toBe(true);
    expect(entries.has('bookorbit.koplugin/.DS_Store')).toBe(false);

    const provision = entries.get('bookorbit.koplugin/bookorbit_provision.lua');
    expect(provision).toBeDefined();
    expect(provision).toContain('server_url = "https://books.example.com"');
    expect(provision).toContain('username = "reader"');
    expect(provision).toContain('userkey = "0123456789abcdef0123456789abcdef"');
    expect(provision).toContain('generated_at = "');
  });

  it('normalizes the origin to scheme and host only', async () => {
    mockRepo.findKoreaderUser.mockResolvedValue(makeCredentialsRow());

    const zip = await service.buildPluginPackage(7, 'https://books.example.com:8443/library/books?tab=1');
    const entries = await readZipEntries(zip);

    expect(entries.get('bookorbit.koplugin/bookorbit_provision.lua')).toContain('server_url = "https://books.example.com:8443"');
  });

  it('escapes lua string characters in the username', async () => {
    mockRepo.findKoreaderUser.mockResolvedValue(makeCredentialsRow({ username: 'rea"der\\one' }));

    const zip = await service.buildPluginPackage(7, 'https://books.example.com');
    const entries = await readZipEntries(zip);

    expect(entries.get('bookorbit.koplugin/bookorbit_provision.lua')).toContain('username = "rea\\"der\\\\one"');
  });

  describe('buildRawPluginPackage', () => {
    it('throws ServiceUnavailableException when the plugin source folder is missing', async () => {
      service = makeService(join(pluginDir, 'does-not-exist'));

      await expect(service.buildRawPluginPackage(7)).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('builds a zip with the plugin files and no provision file', async () => {
      const zip = await service.buildRawPluginPackage(7);
      const entries = await readZipEntries(zip);

      expect(entries.has('bookorbit.koplugin/main.lua')).toBe(true);
      expect(entries.has('bookorbit.koplugin/_meta.lua')).toBe(true);
      expect(entries.has('bookorbit.koplugin/assets/note.txt')).toBe(true);
      expect(entries.has('bookorbit.koplugin/.DS_Store')).toBe(false);
      expect(entries.has('bookorbit.koplugin/bookorbit_provision.lua')).toBe(false);
    });

    it('does not require user credentials', async () => {
      mockRepo.findKoreaderUser.mockResolvedValue(undefined);

      const zip = await service.buildRawPluginPackage(7);

      expect(zip).toBeInstanceOf(Buffer);
      expect(mockRepo.findKoreaderUser).not.toHaveBeenCalled();
    });
  });

  describe('getVersionInfo', () => {
    it('returns pluginVersion from main.lua and serverVersion from config', async () => {
      const result = await service.getVersionInfo();

      expect(result.pluginVersion).toBe('1.2.3');
      expect(result.serverVersion).toBe('test-server-version');
    });

    it('advertises the wire capabilities the plugin selects routes on', async () => {
      const result = await service.getVersionInfo();

      expect(result.capabilities).toContain('catalogBulkManifest');
      expect(result.capabilities).toContain('bookmarkSync');
      expect(result.capabilities).toContain('catalogListsV2');
      expect(result.capabilities).toContain('catalogPublishedSort');
      expect(result.capabilities).toContain('catalogBooksQuery');
      expect(result.capabilities).toContain('catalogDeviceBooks');
      expect(result.capabilities).toContain('bookStateEditTimes');
    });

    it('returns pluginVersion=unknown when the plugin source dir does not exist', async () => {
      service = makeService(join(pluginDir, 'does-not-exist'));

      const result = await service.getVersionInfo();

      expect(result.pluginVersion).toBe('unknown');
      expect(result.serverVersion).toBe('test-server-version');
    });

    it('returns pluginVersion=unknown when main.lua has no PLUGIN_VERSION declaration', async () => {
      const altDir = mkdtempSync(join(tmpdir(), 'bookorbit-alt-test-'));
      writeFileSync(join(altDir, 'main.lua'), '-- no version line\nreturn {}\n');
      try {
        const result = await makeService(altDir).getVersionInfo();
        expect(result.pluginVersion).toBe('unknown');
      } finally {
        rmSync(altDir, { recursive: true, force: true });
      }
    });

    it('returns the configured serverVersion regardless of plugin dir availability', async () => {
      service = makeService(join(pluginDir, 'missing'), '2.0.0-rc1');

      const result = await service.getVersionInfo();

      expect(result.serverVersion).toBe('2.0.0-rc1');
    });
  });

  describe('getVersionInfoForSelfUpdate', () => {
    it('evaluates a current identified device independently of stale devices on the account', async () => {
      mockPluginRepo.listDevicePluginVersions.mockResolvedValue(['1.3.1']);

      const result = await service.getVersionInfoForSelfUpdate(7, {
        deviceId: 'current-device',
        pluginVersion: '1.5.4',
      });

      expect(result.pluginVersion).toBe('1.2.3');
      expect(mockPluginRepo.listDevicePluginVersions).not.toHaveBeenCalled();
    });

    it('allows the first self-update-safe version for an identified device', async () => {
      const result = await service.getVersionInfoForSelfUpdate(7, {
        deviceId: 'current-device',
        pluginVersion: SELF_UPDATE_MIN_PLUGIN_VERSION,
      });

      expect(result.pluginVersion).toBe('1.2.3');
      expect(mockPluginRepo.listDevicePluginVersions).not.toHaveBeenCalled();
    });

    it('withholds the version from an identified device whose updater can crash', async () => {
      mockPluginRepo.listDevicePluginVersions.mockResolvedValue(['1.5.4']);

      const result = await service.getVersionInfoForSelfUpdate(7, {
        deviceId: 'outdated-device',
        pluginVersion: '1.3.1',
      });

      expect(result.pluginVersion).toBe('unknown');
      expect(mockPluginRepo.listDevicePluginVersions).not.toHaveBeenCalled();
    });

    it.each(['', 'nightly'])('withholds the version for an identified device reporting %j', async (pluginVersion) => {
      const result = await service.getVersionInfoForSelfUpdate(7, {
        deviceId: 'current-device',
        pluginVersion,
      });

      expect(result.pluginVersion).toBe('unknown');
      expect(mockPluginRepo.listDevicePluginVersions).not.toHaveBeenCalled();
    });

    it.each([
      { client: { pluginVersion: '1.5.4' }, label: 'a missing device id' },
      { client: { deviceId: 'current-device' }, label: 'a missing plugin version' },
      { client: { deviceId: '../current-device', pluginVersion: '1.5.4' }, label: 'an invalid device id' },
    ])('retains the user-wide fallback for $label', async ({ client }) => {
      mockPluginRepo.listDevicePluginVersions.mockResolvedValue(['1.3.1']);

      const result = await service.getVersionInfoForSelfUpdate(7, client);

      expect(result.pluginVersion).toBe('unknown');
      expect(mockPluginRepo.listDevicePluginVersions).toHaveBeenCalledWith(7);
    });

    it('returns the real plugin version when every device can self-update', async () => {
      mockPluginRepo.listDevicePluginVersions.mockResolvedValue(['1.4.0', '1.5.2']);

      const result = await service.getVersionInfoForSelfUpdate(7);

      expect(result.pluginVersion).toBe('1.2.3');
      expect(mockPluginRepo.listDevicePluginVersions).toHaveBeenCalledWith(7);
    });

    it('returns the real plugin version when the user has no devices yet', async () => {
      mockPluginRepo.listDevicePluginVersions.mockResolvedValue([]);

      const result = await service.getVersionInfoForSelfUpdate(7);

      expect(result.pluginVersion).toBe('1.2.3');
    });

    it('withholds the plugin version when a device runs a build that crashes on update', async () => {
      mockPluginRepo.listDevicePluginVersions.mockResolvedValue(['1.3.0']);

      const result = await service.getVersionInfoForSelfUpdate(7);

      expect(result.pluginVersion).toBe('unknown');
    });

    it('withholds the plugin version when only one device of several is too old', async () => {
      mockPluginRepo.listDevicePluginVersions.mockResolvedValue(['1.5.0', '1.3.1', '1.4.0']);

      const result = await service.getVersionInfoForSelfUpdate(7);

      expect(result.pluginVersion).toBe('unknown');
    });

    it('withholds the plugin version when a device never reported one', async () => {
      mockPluginRepo.listDevicePluginVersions.mockResolvedValue([null]);

      const result = await service.getVersionInfoForSelfUpdate(7);

      expect(result.pluginVersion).toBe('unknown');
    });

    it('withholds the plugin version when a reported version cannot be parsed', async () => {
      mockPluginRepo.listDevicePluginVersions.mockResolvedValue(['nightly']);

      const result = await service.getVersionInfoForSelfUpdate(7);

      expect(result.pluginVersion).toBe('unknown');
    });

    // A blank version is the one blocker whose own value is falsy, so it is the
    // case a truthiness check on the blocker would wrongly let through.
    it('withholds the plugin version when a device reported a blank version', async () => {
      mockPluginRepo.listDevicePluginVersions.mockResolvedValue(['']);

      const result = await service.getVersionInfoForSelfUpdate(7);

      expect(result.pluginVersion).toBe('unknown');
    });

    it('still withholds when a blank version sits alongside current devices', async () => {
      mockPluginRepo.listDevicePluginVersions.mockResolvedValue(['1.5.0', '']);

      const result = await service.getVersionInfoForSelfUpdate(7);

      expect(result.pluginVersion).toBe('unknown');
    });

    it('still reports serverVersion and capabilities while withholding the plugin version', async () => {
      mockPluginRepo.listDevicePluginVersions.mockResolvedValue(['1.3.0']);

      const result = await service.getVersionInfoForSelfUpdate(7);

      expect(result.serverVersion).toBe('test-server-version');
      expect(result.capabilities).toContain('catalogBulkManifest');
    });
  });
});
