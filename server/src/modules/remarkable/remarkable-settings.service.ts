import { BadRequestException, Injectable } from '@nestjs/common';
import type {
  RemarkableConnectionTestResult,
  RemarkableFolder,
  RemarkableSettings,
  RemarkableTransportMode,
  UpdateRemarkableSettingsPayload,
} from '@bookorbit/types';

import { EmailEncryptionService } from '../email/email-encryption.service';
import { RemarkableClientService, normalizeRemarkableFolderPath } from './remarkable-client.service';
import { RemarkableSshService, type RemarkableSshConfig } from './remarkable-ssh.service';
import { REMARKABLE_SSH_DEFAULT_PORT, REMARKABLE_SSH_DEFAULT_USER } from './remarkable.constants';
import { RemarkableRepository } from './remarkable.repository';

export type ActiveRemarkableConnection =
  | { mode: 'cloud'; deviceToken: string; targetFolder: string }
  | { mode: 'ssh'; sshConfig: RemarkableSshConfig; targetFolder: string };

@Injectable()
export class RemarkableSettingsService {
  constructor(
    private readonly repo: RemarkableRepository,
    private readonly client: RemarkableClientService,
    private readonly ssh: RemarkableSshService,
    private readonly encryption: EmailEncryptionService,
  ) {}

  async getSettings(userId: number): Promise<RemarkableSettings> {
    const row = await this.repo.findSettings(userId);
    const cloudConfigured = Boolean(row?.deviceToken);
    const sshConfigured = Boolean(row?.sshHost?.trim() && row?.sshPassword);
    const transportMode: RemarkableTransportMode = row?.transportMode === 'ssh' ? 'ssh' : 'cloud';
    return {
      configured: cloudConfigured || sshConfigured,
      cloudConfigured,
      sshConfigured,
      transportMode,
      enabled: row?.enabled ?? false,
      targetFolder: row?.targetFolder ?? '',
      sshHost: row?.sshHost ?? '',
      sshPort: row?.sshPort ?? REMARKABLE_SSH_DEFAULT_PORT,
      sshUsername: row?.sshUsername ?? REMARKABLE_SSH_DEFAULT_USER,
      sshHasPassword: Boolean(row?.sshPassword),
      lastSentAt: row?.lastSentAt?.toISOString() ?? null,
      lastError: row?.lastError ?? null,
    };
  }

  async pair(userId: number, code: string): Promise<RemarkableSettings> {
    const deviceToken = await this.client.registerDevice(userId, code.trim());
    const encrypted = this.encryption.encrypt(deviceToken);
    await this.repo.upsertSettings(userId, {
      deviceToken: encrypted,
      enabled: true,
      lastError: null,
    });
    return this.getSettings(userId);
  }

  async disconnect(userId: number): Promise<RemarkableSettings> {
    await this.repo.clearDeviceToken(userId);
    return this.getSettings(userId);
  }

  async updateSettings(userId: number, payload: UpdateRemarkableSettingsPayload): Promise<RemarkableSettings> {
    const existing = await this.repo.findSettings(userId);
    const nextCloudConfigured = Boolean(existing?.deviceToken);
    const nextSshHost = payload.sshHost !== undefined ? payload.sshHost.trim() : (existing?.sshHost ?? '').trim();
    const nextSshPasswordPresent =
      payload.sshPassword === null
        ? false
        : typeof payload.sshPassword === 'string' && payload.sshPassword.length > 0
          ? true
          : Boolean(existing?.sshPassword);
    const nextSshConfigured = Boolean(nextSshHost && nextSshPasswordPresent);
    const nextMode: RemarkableTransportMode =
      payload.transportMode ?? (existing?.transportMode === 'ssh' ? 'ssh' : 'cloud');

    if (payload.enabled === true && !nextCloudConfigured && !nextSshConfigured) {
      throw new BadRequestException('Pair your reMarkable Cloud account or configure SSH before enabling.');
    }
    if (payload.enabled === true && nextMode === 'ssh' && !nextSshConfigured) {
      throw new BadRequestException('Configure SSH host and password before enabling SSH mode.');
    }
    if (payload.enabled === true && nextMode === 'cloud' && !nextCloudConfigured) {
      throw new BadRequestException('Pair your reMarkable Cloud account before enabling Cloud mode.');
    }

    const data: Parameters<RemarkableRepository['upsertSettings']>[1] = {};
    if (payload.transportMode !== undefined) {
      data.transportMode = payload.transportMode;
    }
    if (payload.enabled !== undefined) {
      data.enabled = payload.enabled;
    }
    if (payload.targetFolder !== undefined) {
      data.targetFolder = normalizeRemarkableFolderPath(payload.targetFolder);
    }
    if (payload.sshHost !== undefined) {
      data.sshHost = payload.sshHost.trim() || null;
    }
    if (payload.sshPort !== undefined) {
      data.sshPort = payload.sshPort;
    }
    if (payload.sshUsername !== undefined) {
      data.sshUsername = payload.sshUsername.trim() || REMARKABLE_SSH_DEFAULT_USER;
    }
    if (payload.sshPassword === null) {
      data.sshPassword = null;
    } else if (typeof payload.sshPassword === 'string' && payload.sshPassword.length > 0) {
      data.sshPassword = this.encryption.encrypt(payload.sshPassword);
    }

    await this.repo.upsertSettings(userId, data);
    return this.getSettings(userId);
  }

  async testConnection(userId: number, requestedMode?: RemarkableTransportMode): Promise<RemarkableConnectionTestResult> {
    const row = await this.repo.findSettings(userId);
    const mode: RemarkableTransportMode = requestedMode ?? (row?.transportMode === 'ssh' ? 'ssh' : 'cloud');

    const result =
      mode === 'ssh'
        ? await this.ssh.testConnection(userId, await this.getDecryptedSshConfig(userId))
        : await this.client.testConnection(userId, await this.getDecryptedDeviceToken(userId));

    await this.repo.upsertSettings(userId, {
      lastError: result.ok ? null : (result.message ?? 'Connection test failed'),
    });
    return result;
  }

  async listFolders(userId: number, requestedMode?: RemarkableTransportMode): Promise<RemarkableFolder[]> {
    const row = await this.repo.findSettings(userId);
    const mode: RemarkableTransportMode = requestedMode ?? (row?.transportMode === 'ssh' ? 'ssh' : 'cloud');

    if (mode === 'ssh') {
      const config = await this.getDecryptedSshConfig(userId);
      return this.ssh.listFolders(userId, config);
    }
    const token = await this.getDecryptedDeviceToken(userId);
    return this.client.listFolders(userId, token);
  }

  async getActiveConnection(userId: number, requestedMode?: RemarkableTransportMode): Promise<ActiveRemarkableConnection> {
    const row = await this.repo.findSettings(userId);
    if (!row) {
      throw new BadRequestException('reMarkable is not configured. Configure it in Settings > reMarkable.');
    }
    if (!row.enabled) {
      throw new BadRequestException('reMarkable integration is disabled. Enable it in Settings > reMarkable.');
    }

    const mode: RemarkableTransportMode = requestedMode ?? (row.transportMode === 'ssh' ? 'ssh' : 'cloud');
    if (mode === 'ssh') {
      if (!row.sshHost?.trim() || !row.sshPassword) {
        throw new BadRequestException('reMarkable SSH is not configured. Enter host and password in Settings > reMarkable.');
      }
      return {
        mode: 'ssh',
        sshConfig: {
          host: row.sshHost.trim(),
          port: row.sshPort || REMARKABLE_SSH_DEFAULT_PORT,
          username: row.sshUsername || REMARKABLE_SSH_DEFAULT_USER,
          password: this.encryption.decrypt(row.sshPassword),
        },
        targetFolder: row.targetFolder,
      };
    }

    if (!row.deviceToken) {
      throw new BadRequestException('reMarkable Cloud is not paired. Configure it in Settings > reMarkable.');
    }
    return {
      mode: 'cloud',
      deviceToken: this.encryption.decrypt(row.deviceToken),
      targetFolder: row.targetFolder,
    };
  }

  private async getDecryptedDeviceToken(userId: number): Promise<string> {
    const row = await this.repo.findSettings(userId);
    if (!row?.deviceToken) {
      throw new BadRequestException('reMarkable Cloud is not paired. Configure it in Settings > reMarkable.');
    }
    return this.encryption.decrypt(row.deviceToken);
  }

  private async getDecryptedSshConfig(userId: number): Promise<RemarkableSshConfig> {
    const row = await this.repo.findSettings(userId);
    if (!row?.sshHost?.trim() || !row.sshPassword) {
      throw new BadRequestException('reMarkable SSH is not configured. Enter host and password in Settings > reMarkable.');
    }
    return {
      host: row.sshHost.trim(),
      port: row.sshPort || REMARKABLE_SSH_DEFAULT_PORT,
      username: row.sshUsername || REMARKABLE_SSH_DEFAULT_USER,
      password: this.encryption.decrypt(row.sshPassword),
    };
  }
}
