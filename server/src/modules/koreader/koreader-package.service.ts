import { BadRequestException, Inject, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { ZipArchive } from 'archiver';
import { existsSync } from 'fs';
import { readFile } from 'fs/promises';
import { join, resolve } from 'path';

import type { KoreaderPluginCapability, KoreaderPluginVersionInfo } from '@bookorbit/types';
import { appConfig } from '../../config/config';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { KOREADER_DEVICE_ID_REGEX } from './dto/koreader-device-param.dto';
import { KoreaderPluginRepository } from './koreader-plugin.repository';
import { SELF_UPDATE_MIN_PLUGIN_VERSION, pluginRequiresManualUpdate } from './koreader-plugin-update.util';
import { KoreaderRepository } from './koreader.repository';

const PACKAGE_EVENT = 'koreader.plugin_package';
const SELF_UPDATE_GATE_EVENT = 'koreader.plugin_self_update_gate';
const PLUGIN_FOLDER = 'bookorbit.koplugin';
const PROVISION_FILE = 'bookorbit_provision.lua';

interface SelfUpdateClientIdentity {
  deviceId?: string;
  pluginVersion?: string;
}

// Wire features this server advertises. The plugin selects a new route only
// when its name appears here, so a downgraded server transparently returns the
// plugin to its legacy path.
const SERVER_CAPABILITIES: readonly KoreaderPluginCapability[] = [
  'catalogBulkManifest',
  'catalogDashboardSections',
  'bookmarkSync',
  'readAloudDeliveryVariants',
  'readAloudDeliverySettings',
  'catalogListsV2',
  'catalogPublishedSort',
  'sidecarState',
  'annotationPendingBooks',
  'annotationExchangeLongText',
  'catalogBooksQuery',
  'catalogDeviceBooks',
  'bookStateEditTimes',
];

@Injectable()
export class KoreaderPackageService {
  private readonly logger = new Logger(KoreaderPackageService.name);

  constructor(
    private readonly repo: KoreaderRepository,
    private readonly pluginRepo: KoreaderPluginRepository,
    @Inject(appConfig.KEY) private readonly config: ConfigType<typeof appConfig>,
  ) {}

  async buildPluginPackage(userId: number, origin: string): Promise<Buffer> {
    const startedAt = Date.now();
    this.logger.log(`[${PACKAGE_EVENT}] [start] userId=${userId} - building preconfigured plugin package`);

    try {
      const serverUrl = this.normalizeOrigin(origin);
      const credentials = await this.repo.findKoreaderUser(userId);
      if (!credentials) throw new NotFoundException('Create KOReader sync credentials first');
      if (!credentials.passwordMd5) {
        throw new BadRequestException('Update your KOReader password once to enable the preconfigured download');
      }

      const pluginDir = this.resolvePluginSourceDir();
      const provision = this.renderProvisionFile(serverUrl, credentials.username, credentials.passwordMd5);
      const zip = await this.zipPlugin(pluginDir, provision);

      this.logger.log(`[${PACKAGE_EVENT}] [end] userId=${userId} durationMs=${Date.now() - startedAt} bytes=${zip.length} - plugin package built`);
      return zip;
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.logger.warn(
        `[${PACKAGE_EVENT}] [fail] userId=${userId} durationMs=${Date.now() - startedAt} errorClass=${error.constructor.name} error="${sanitizeLogValue(error.message)}" - plugin package failed`,
      );
      throw err;
    }
  }

  async buildRawPluginPackage(userId: number): Promise<Buffer> {
    const startedAt = Date.now();
    this.logger.log(`[${PACKAGE_EVENT}] [start] userId=${userId} - building raw plugin update package`);

    try {
      const pluginDir = this.resolvePluginSourceDir();
      const zip = await this.zipPlugin(pluginDir);

      this.logger.log(
        `[${PACKAGE_EVENT}] [end] userId=${userId} durationMs=${Date.now() - startedAt} bytes=${zip.length} - raw plugin update package built`,
      );
      return zip;
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.logger.warn(
        `[${PACKAGE_EVENT}] [fail] userId=${userId} durationMs=${Date.now() - startedAt} errorClass=${error.constructor.name} error="${sanitizeLogValue(error.message)}" - raw plugin update package failed`,
      );
      throw err;
    }
  }

  async getVersionInfo(): Promise<KoreaderPluginVersionInfo> {
    return {
      pluginVersion: await this.readPluginVersion(),
      serverVersion: this.config.version,
      capabilities: [...SERVER_CAPABILITIES],
    };
  }

  /**
   * Version info for the plugin's own update check.
   *
   * Withholds `pluginVersion` from users who still run a plugin that would crash
   * KOReader trying to apply the update. Those clients treat "unknown" as "the
   * server could not tell me" and show a message instead of the update prompt,
   * so the crashing path stays unreachable. Current clients identify themselves
   * on the request and are evaluated independently. Older clients carry no
   * identity, so they retain the conservative user-wide gate.
   */
  async getVersionInfoForSelfUpdate(userId: number, client: SelfUpdateClientIdentity = {}): Promise<KoreaderPluginVersionInfo> {
    const startedAt = Date.now();
    const info = await this.getVersionInfo();
    // Only `null` means "every device can self-update". A device that reported a
    // blank version is a blocker whose label is falsy, so testing truthiness here
    // would open the gate for exactly the unparseable case it exists to catch.
    const reportedBlocker = this.getReportedSelfUpdateBlocker(client);
    const blockedBy = reportedBlocker === undefined ? await this.findSelfUpdateBlocker(userId) : reportedBlocker;
    if (blockedBy === null) return info;

    this.logger.log(
      `[${SELF_UPDATE_GATE_EVENT}] [end] userId=${userId} devicePluginVersion="${sanitizeLogValue(blockedBy)}" minVersion=${SELF_UPDATE_MIN_PLUGIN_VERSION} durationMs=${Date.now() - startedAt} - withholding plugin version, device cannot self-update`,
    );
    return { ...info, pluginVersion: 'unknown' };
  }

  /** `undefined` means the client did not provide a complete usable identity. */
  private getReportedSelfUpdateBlocker(client: SelfUpdateClientIdentity): string | null | undefined {
    if (typeof client.deviceId !== 'string' || !KOREADER_DEVICE_ID_REGEX.test(client.deviceId)) return undefined;
    if (typeof client.pluginVersion !== 'string') return undefined;
    if (!pluginRequiresManualUpdate(client.pluginVersion)) return null;
    return client.pluginVersion || 'unreported';
  }

  /**
   * The reported plugin version of one device that cannot self-update, or null
   * when every device can. Versions that are absent or blank report as
   * `unreported` so the caller never receives a falsy blocker.
   */
  private async findSelfUpdateBlocker(userId: number): Promise<string | null> {
    const versions = await this.pluginRepo.listDevicePluginVersions(userId);
    const blocked = versions.find(pluginRequiresManualUpdate);
    if (blocked === undefined) return null;
    return blocked || 'unreported';
  }

  private async readPluginVersion(): Promise<string> {
    try {
      const pluginDir = this.resolvePluginSourceDir();
      const content = await readFile(join(pluginDir, 'main.lua'), 'utf8');
      const match = content.match(/^local PLUGIN_VERSION = "(.+)"$/m);
      return match?.[1] ?? 'unknown';
    } catch {
      return 'unknown';
    }
  }

  private normalizeOrigin(rawOrigin: string): string {
    let parsed: URL;
    try {
      parsed = new URL(rawOrigin);
    } catch {
      throw new BadRequestException('origin must be a valid http(s) URL');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new BadRequestException('origin must be a valid http(s) URL');
    }
    return parsed.origin;
  }

  private resolvePluginSourceDir(): string {
    const configured = this.config.koreaderPluginSourcePath;
    const candidates = configured
      ? [resolve(configured)]
      : [resolve(process.cwd(), '..', 'koreader-plugin', PLUGIN_FOLDER), resolve(process.cwd(), 'koreader-plugin', PLUGIN_FOLDER)];
    const found = candidates.find((dir) => existsSync(join(dir, 'main.lua')));
    if (!found) {
      throw new ServiceUnavailableException('KOReader plugin source is not available on this server');
    }
    return found;
  }

  private renderProvisionFile(serverUrl: string, username: string, userkey: string): string {
    return [
      '-- Generated by BookOrbit. Applied automatically when KOReader starts, then removed.',
      'return {',
      `    server_url = ${luaQuote(serverUrl)},`,
      `    username = ${luaQuote(username)},`,
      `    userkey = ${luaQuote(userkey)},`,
      `    generated_at = ${luaQuote(new Date().toISOString())},`,
      '}',
      '',
    ].join('\n');
  }

  private zipPlugin(pluginDir: string, provisionContent?: string): Promise<Buffer> {
    return new Promise((resolveZip, reject) => {
      const archive = new ZipArchive({ zlib: { level: 9 } });
      const chunks: Buffer[] = [];
      archive.on('data', (chunk: Buffer) => chunks.push(chunk));
      archive.on('warning', reject);
      archive.on('error', reject);
      archive.on('end', () => resolveZip(Buffer.concat(chunks)));
      archive.directory(pluginDir, PLUGIN_FOLDER, (entry) => (isHiddenPath(entry.name) ? false : entry));
      if (provisionContent !== undefined) {
        archive.append(provisionContent, { name: `${PLUGIN_FOLDER}/${PROVISION_FILE}` });
      }
      void archive.finalize();
    });
  }
}

function isHiddenPath(entryName: string): boolean {
  return entryName.split('/').some((part) => part.startsWith('.'));
}

function luaQuote(value: string): string {
  const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r/g, '\\r').replace(/\n/g, '\\n');
  return `"${escaped}"`;
}
