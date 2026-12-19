import { BadRequestException, Injectable } from '@nestjs/common';
import type { RemarkableConnectionTestResult, RemarkableFolder, RemarkableSettings, UpdateRemarkableSettingsPayload } from '@bookorbit/types';

import { EmailEncryptionService } from '../email/email-encryption.service';
import { RemarkableClientService, normalizeRemarkableFolderPath } from './remarkable-client.service';
import { RemarkableRepository } from './remarkable.repository';

@Injectable()
export class RemarkableSettingsService {
  constructor(
    private readonly repo: RemarkableRepository,
    private readonly client: RemarkableClientService,
    private readonly encryption: EmailEncryptionService,
  ) {}

  async getSettings(userId: number): Promise<RemarkableSettings> {
    const row = await this.repo.findSettings(userId);
    return {
      configured: Boolean(row?.deviceToken),
      enabled: row?.enabled ?? false,
      targetFolder: row?.targetFolder ?? '',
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
    if (payload.enabled === true && !existing?.deviceToken) {
      throw new BadRequestException('Pair your reMarkable account before enabling it.');
    }

    const data: Parameters<RemarkableRepository['upsertSettings']>[1] = {};
    if (payload.enabled !== undefined) {
      data.enabled = payload.enabled;
    }
    if (payload.targetFolder !== undefined) {
      data.targetFolder = normalizeRemarkableFolderPath(payload.targetFolder);
    }

    await this.repo.upsertSettings(userId, data);
    return this.getSettings(userId);
  }

  async testConnection(userId: number): Promise<RemarkableConnectionTestResult> {
    const token = await this.getDecryptedDeviceToken(userId);
    const result = await this.client.testConnection(userId, token);
    await this.repo.upsertSettings(userId, {
      lastError: result.ok ? null : (result.message ?? 'Connection test failed'),
    });
    return result;
  }

  async listFolders(userId: number): Promise<RemarkableFolder[]> {
    const token = await this.getDecryptedDeviceToken(userId);
    return this.client.listFolders(userId, token);
  }

  async getActiveConnection(userId: number): Promise<{ deviceToken: string; targetFolder: string }> {
    const row = await this.repo.findSettings(userId);
    if (!row?.deviceToken) {
      throw new BadRequestException('reMarkable is not paired. Configure it in Settings > reMarkable.');
    }
    if (!row.enabled) {
      throw new BadRequestException('reMarkable integration is disabled. Enable it in Settings > reMarkable.');
    }
    return {
      deviceToken: this.encryption.decrypt(row.deviceToken),
      targetFolder: row.targetFolder,
    };
  }

  private async getDecryptedDeviceToken(userId: number): Promise<string> {
    const row = await this.repo.findSettings(userId);
    if (!row?.deviceToken) {
      throw new BadRequestException('reMarkable is not paired. Configure it in Settings > reMarkable.');
    }
    return this.encryption.decrypt(row.deviceToken);
  }
}
