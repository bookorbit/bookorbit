import { Inject, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService, type ConfigType } from '@nestjs/config';

import { SERVER_FEATURES, type AppInfoResponse } from '@bookorbit/types';

import { readBoundedText } from '../../common/utils/bounded-response';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { readAloudConfig } from '../../config/config';
import { AiSettingsService } from '../ai/ai-settings.service';
import { AppSettingsService } from '../app-settings/app-settings.service';
import { ReadingHelpService } from '../reading-help/reading-help.service';
import { ServerIdentityService } from '../server-identity/server-identity.service';
import { StoryGuidesService } from '../story-guides/story-guides.service';
import { VisionScanService } from '../vision-scan/vision-scan.service';
import {
  GITHUB_RELEASES_API,
  SEMVER_RE,
  UPDATE_CHECK_INTERVAL_MS,
  UPDATE_CHECK_MAX_RESPONSE_BYTES,
  UPDATE_CHECK_TIMEOUT_MS,
} from './app-info.constants';

@Injectable()
export class AppInfoService implements OnApplicationBootstrap {
  private readonly logger = new Logger(AppInfoService.name);
  private updateAvailable: boolean | null = null;
  private latestVersion: string | null = null;
  private lastCheckTime: number | null = null;
  private updateCheckInFlight = false;

  constructor(
    private readonly config: ConfigService,
    private readonly appSettingsService: AppSettingsService,
    private readonly identity: ServerIdentityService,
    private readonly storyGuides: StoryGuidesService,
    private readonly visionScan: VisionScanService,
    private readonly readingHelp: ReadingHelpService,
    private readonly aiSettings: AiSettingsService,
    @Inject(readAloudConfig.KEY) private readonly readAloud: ConfigType<typeof readAloudConfig>,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const version = this.config.get<string>('app.version') ?? 'Local build';
    const enabled = await this.appSettingsService.isUpdateCheckEnabled();
    void this.checkForUpdate(version, enabled);
  }

  async getAppInfo(): Promise<AppInfoResponse> {
    const version = this.config.get<string>('app.version') ?? 'Local build';
    const enabled = await this.appSettingsService.isUpdateCheckEnabled();
    void this.checkForUpdate(version, enabled);

    const maxUploadSizeMb = await this.appSettingsService.getMaxUploadSizeMb();
    const [instanceId, aiInfo] = await Promise.all([this.instanceId(), this.aiInfo()]);

    return {
      ...(instanceId ? { instanceId } : {}),
      version,
      updateAvailable: this.updateAvailable,
      latestVersion: this.latestVersion,
      maxUploadSizeMb,
      features: [...SERVER_FEATURES],
      ...aiInfo,
      readAloud: { workerConfigured: Boolean(this.readAloud.workerUrl && this.readAloud.workerToken) },
    };
  }

  private async aiInfo(): Promise<Pick<AppInfoResponse, 'storyGuides' | 'visionScan' | 'readingHelp'>> {
    const settings = await this.optionalAiInfo('ai_settings', () => this.aiSettings.featureConfiguration());
    if (!settings) return {};

    const [storyGuides, visionScan, readingHelp] = await Promise.all([
      this.optionalAiInfo('story_guides', () => this.storyGuides.appInfo(settings)),
      this.optionalAiInfo('vision_scan', () => this.visionScan.appInfo(settings)),
      this.optionalAiInfo('reading_help', () => this.readingHelp.appInfo(settings)),
    ]);
    return {
      ...(storyGuides ? { storyGuides } : {}),
      ...(visionScan ? { visionScan } : {}),
      ...(readingHelp ? { readingHelp } : {}),
    };
  }

  private async optionalAiInfo<T>(section: string, read: () => T | Promise<T>): Promise<T | undefined> {
    try {
      return await read();
    } catch (error) {
      const errorClass = error instanceof Error ? error.constructor.name : 'UnknownError';
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `[app-info.${section}] [fail] errorClass=${errorClass} error="${sanitizeLogValue(message)}" - omitting AI capability information`,
      );
      return undefined;
    }
  }

  /** Clients detect features through app-info, so an identity failure omits only the identity. */
  private async instanceId(): Promise<string | undefined> {
    try {
      return (await this.identity.getIdentity()).instanceId;
    } catch (error) {
      const errorClass = error instanceof Error ? error.constructor.name : 'UnknownError';
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `[app-info.identity] [fail] errorClass=${errorClass} error="${sanitizeLogValue(message)}" - installation identity unavailable, omitting instanceId`,
      );
      return undefined;
    }
  }

  private async checkForUpdate(currentVersion: string, enabled: boolean): Promise<void> {
    if (!enabled || !SEMVER_RE.test(currentVersion) || this.updateCheckInFlight) return;

    const start = Date.now();
    if (this.lastCheckTime !== null && start - this.lastCheckTime <= UPDATE_CHECK_INTERVAL_MS) return;

    this.lastCheckTime = start;
    this.updateCheckInFlight = true;
    try {
      this.logger.log(`[app-info.update_check] [start] version=${currentVersion} - checking for updates`);
      const response = await fetch(GITHUB_RELEASES_API, {
        headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
        signal: AbortSignal.timeout(UPDATE_CHECK_TIMEOUT_MS),
      });

      if (!response.ok) {
        void response.body?.cancel().catch(() => undefined);
        const durationMs = Date.now() - start;
        this.logger.warn(
          `[app-info.update_check] [fail] version=${currentVersion} durationMs=${durationMs} errorClass=HttpError error="GitHub API returned ${response.status}" - update check failed`,
        );
        return;
      }

      const data: unknown = JSON.parse(await readBoundedText(response, UPDATE_CHECK_MAX_RESPONSE_BYTES));
      const tagName = this.extractTagName(data);

      if (!tagName) {
        const durationMs = Date.now() - start;
        this.logger.warn(
          `[app-info.update_check] [fail] version=${currentVersion} durationMs=${durationMs} errorClass=ParseError error="unexpected response shape" - update check failed`,
        );
        return;
      }

      this.latestVersion = tagName;
      this.updateAvailable = this.isNewer(tagName, currentVersion);

      const durationMs = Date.now() - start;
      this.logger.log(
        `[app-info.update_check] [end] version=${currentVersion} latestVersion=${tagName} updateAvailable=${this.updateAvailable} durationMs=${durationMs} - update check completed`,
      );
    } catch (error) {
      const durationMs = Date.now() - start;
      const errorClass = error instanceof Error ? error.constructor.name : 'UnknownError';
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `[app-info.update_check] [fail] version=${currentVersion} durationMs=${durationMs} errorClass=${errorClass} error="${sanitizeLogValue(message)}" - update check failed`,
      );
    } finally {
      this.updateCheckInFlight = false;
    }
  }

  private extractTagName(data: unknown): string | null {
    if (typeof data !== 'object' || data === null) return null;
    const record = data as Record<string, unknown>;
    const tagName = record['tag_name'];
    if (typeof tagName !== 'string' || !SEMVER_RE.test(tagName)) return null;
    return tagName;
  }

  private isNewer(latestTag: string, currentVersion: string): boolean {
    const latest = this.parseSemver(latestTag.replace(/^v/, ''));
    const current = this.parseSemver(currentVersion.replace(/^v/, ''));
    if (!latest || !current) return false;
    if (latest[0] !== current[0]) return latest[0] > current[0];
    if (latest[1] !== current[1]) return latest[1] > current[1];
    return latest[2] > current[2];
  }

  private parseSemver(version: string): [number, number, number] | null {
    const parts = version.split('.').map(Number);
    if (parts.length < 3 || parts.some((p) => isNaN(p))) return null;
    return [parts[0], parts[1], parts[2]];
  }
}
