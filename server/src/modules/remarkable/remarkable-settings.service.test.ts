import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi, beforeEach } from 'vitest';

import { RemarkableSettingsService } from './remarkable-settings.service';
import type { RemarkableRepository } from './remarkable.repository';
import type { RemarkableClientService } from './remarkable-client.service';
import type { RemarkableSshService } from './remarkable-ssh.service';
import type { EmailEncryptionService } from '../email/email-encryption.service';

describe('RemarkableSettingsService', () => {
  const repo = {
    findSettings: vi.fn(),
    upsertSettings: vi.fn(),
    clearDeviceToken: vi.fn(),
  } as unknown as RemarkableRepository;

  const client = {
    registerDevice: vi.fn(),
    testConnection: vi.fn(),
    listFolders: vi.fn(),
  } as unknown as RemarkableClientService;

  const ssh = {
    testConnection: vi.fn(),
    listFolders: vi.fn(),
  } as unknown as RemarkableSshService;

  const encryption = {
    encrypt: vi.fn((val: string) => `enc:${val}`),
    decrypt: vi.fn((val: string) => val.replace(/^enc:/, '')),
  } as unknown as EmailEncryptionService;

  let service: RemarkableSettingsService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new RemarkableSettingsService(repo, client, ssh, encryption);
  });

  it('returns unconfigured defaults when no settings exist', async () => {
    vi.mocked(repo.findSettings).mockResolvedValue(null);

    await expect(service.getSettings(42)).resolves.toEqual({
      configured: false,
      cloudConfigured: false,
      sshConfigured: false,
      transportMode: 'cloud',
      enabled: false,
      targetFolder: '',
      sshHost: '',
      sshPort: 22,
      sshUsername: 'root',
      sshHasPassword: false,
      lastSentAt: null,
      lastError: null,
    });
  });

  it('encrypts the device token when pairing and never exposes it', async () => {
    vi.mocked(client.registerDevice).mockResolvedValue('raw-token');
    vi.mocked(repo.findSettings).mockResolvedValue({
      id: 1,
      userId: 42,
      deviceToken: 'enc:raw-token',
      transportMode: 'cloud',
      sshHost: null,
      sshPort: 22,
      sshUsername: 'root',
      sshPassword: null,
      enabled: true,
      targetFolder: '',
      lastSentAt: null,
      lastError: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const result = await service.pair(42, ' ABCD1234 ');

    expect(client.registerDevice).toHaveBeenCalledWith(42, 'ABCD1234');
    expect(encryption.encrypt).toHaveBeenCalledWith('raw-token');
    expect(repo.upsertSettings).toHaveBeenCalledWith(42, {
      deviceToken: 'enc:raw-token',
      enabled: true,
      lastError: null,
    });
    expect(result.configured).toBe(true);
    expect(result.cloudConfigured).toBe(true);
    expect(result.enabled).toBe(true);
    expect('deviceToken' in result).toBe(false);
  });

  it('encrypts SSH password and returns active SSH connection', async () => {
    vi.mocked(repo.findSettings).mockResolvedValue({
      id: 1,
      userId: 42,
      deviceToken: null,
      transportMode: 'ssh',
      sshHost: '192.168.1.50',
      sshPort: 22,
      sshUsername: 'root',
      sshPassword: 'enc:rm-pass',
      enabled: true,
      targetFolder: 'Comics',
      lastSentAt: null,
      lastError: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await service.updateSettings(42, {
      transportMode: 'ssh',
      sshHost: '192.168.1.50',
      sshPassword: 'rm-pass',
      enabled: true,
    });

    expect(encryption.encrypt).toHaveBeenCalledWith('rm-pass');
    expect(repo.upsertSettings).toHaveBeenCalledWith(42, {
      transportMode: 'ssh',
      sshHost: '192.168.1.50',
      sshPassword: 'enc:rm-pass',
      enabled: true,
    });

    await expect(service.getActiveConnection(42)).resolves.toEqual({
      mode: 'ssh',
      sshConfig: {
        host: '192.168.1.50',
        port: 22,
        username: 'root',
        password: 'rm-pass',
      },
      targetFolder: 'Comics',
    });
  });

  it('rejects enabling when neither cloud nor SSH is configured', async () => {
    vi.mocked(repo.findSettings).mockResolvedValue(null);

    await expect(service.updateSettings(42, { enabled: true })).rejects.toThrow(BadRequestException);
  });

  it('normalizes targetFolder path on update', async () => {
    vi.mocked(repo.findSettings).mockResolvedValue({
      id: 1,
      userId: 42,
      deviceToken: 'enc:token',
      transportMode: 'cloud',
      sshHost: null,
      sshPort: 22,
      sshUsername: 'root',
      sshPassword: null,
      enabled: true,
      targetFolder: 'Books/Sci-Fi',
      lastSentAt: null,
      lastError: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await service.updateSettings(42, { targetFolder: ' / Books / Sci-Fi / ' });

    expect(repo.upsertSettings).toHaveBeenCalledWith(42, { targetFolder: 'Books/Sci-Fi' });
  });

  it('clears device token on disconnect', async () => {
    vi.mocked(repo.findSettings).mockResolvedValue(null);

    await service.disconnect(42);

    expect(repo.clearDeviceToken).toHaveBeenCalledWith(42);
  });

  it('decrypts token in getActiveConnection for cloud mode', async () => {
    vi.mocked(repo.findSettings).mockResolvedValue({
      id: 1,
      userId: 42,
      deviceToken: 'enc:secret-token',
      transportMode: 'cloud',
      sshHost: null,
      sshPort: 22,
      sshUsername: 'root',
      sshPassword: null,
      enabled: true,
      targetFolder: 'Books',
      lastSentAt: null,
      lastError: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await expect(service.getActiveConnection(42)).resolves.toEqual({
      mode: 'cloud',
      deviceToken: 'secret-token',
      targetFolder: 'Books',
    });
  });
});
