import { BadGatewayException, BadRequestException, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import type { RemarkableFolder, RemarkableSupportedFormat } from '@bookorbit/types';

import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { REMARKABLE_PUT_MAX_RETRIES } from './remarkable.constants';
import type { RemarkableRemoteDocumentProgress } from './remarkable-ssh.service';

interface RmapiEntry {
  id: string;
  type: string;
  visibleName: string;
  parent?: string;
}

interface RmapiRawApi {
  getEntries(ref: { id: string; hash: string }): Promise<{ entries: Array<{ id: string; hash: string }> }>;
  getText(ref: { id: string; hash: string }): Promise<string>;
}

interface RmapiClient {
  listItems(refresh?: boolean): Promise<RmapiEntry[]>;
  listRefs?(refresh?: boolean): Promise<Array<{ id: string; hash: string }>>;
  raw?: RmapiRawApi;
  putFolder(visibleName: string, opts?: { parent?: string }, refresh?: boolean): Promise<{ id: string }>;
  putEpub(visibleName: string, buffer: Uint8Array, opts?: { parent?: string }): Promise<{ id: string }>;
  putPdf(visibleName: string, buffer: Uint8Array, opts?: { parent?: string }): Promise<{ id: string }>;
  uploadEpub(visibleName: string, buffer: Uint8Array): Promise<{ id: string }>;
  uploadPdf(visibleName: string, buffer: Uint8Array): Promise<{ id: string }>;
}

interface RmapiModule {
  register(code: string): Promise<string>;
  remarkable(deviceToken: string): Promise<RmapiClient>;
  GenerationError?: new (...args: unknown[]) => Error;
  AuthError?: new (...args: unknown[]) => Error;
  RegisterError?: new (...args: unknown[]) => Error;
}

export function normalizeRemarkableFolderPath(rawPath: string | null | undefined): string {
  if (!rawPath) return '';
  return rawPath
    .split('/')
    .map((segment) => segment.trim())
    .filter(Boolean)
    .join('/');
}

@Injectable()
export class RemarkableClientService {
  private readonly logger = new Logger(RemarkableClientService.name);

  protected async loadRmapi(): Promise<RmapiModule> {
    return (await import('rmapi-js')) as unknown as RmapiModule;
  }

  async registerDevice(userId: number, code: string): Promise<string> {
    const start = Date.now();
    this.logger.log(`[remarkable.pair] [start] userId=${userId} - pairing reMarkable device`);
    try {
      const rmapi = await this.loadRmapi();
      const token = await rmapi.register(code);
      this.logger.log(`[remarkable.pair] [end] userId=${userId} durationMs=${Date.now() - start} - reMarkable device paired`);
      return token;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `[remarkable.pair] [fail] userId=${userId} durationMs=${Date.now() - start} errorClass=${this.getErrorName(error)} error="${sanitizeLogValue(message)}" - reMarkable pairing failed`,
      );
      throw new BadRequestException('Failed to pair with reMarkable Cloud. Verify your one-time code and try again.');
    }
  }

  async testConnection(userId: number, deviceToken: string): Promise<{ ok: boolean; message?: string }> {
    const start = Date.now();
    this.logger.log(`[remarkable.test] [start] userId=${userId} - testing reMarkable Cloud connection`);
    try {
      const rmapi = await this.loadRmapi();
      const api = await rmapi.remarkable(deviceToken);
      if (typeof api.listRefs === 'function') {
        await api.listRefs(true);
      } else {
        await api.listItems(true);
      }
      this.logger.log(`[remarkable.test] [end] userId=${userId} durationMs=${Date.now() - start} ok=true - connection verified`);
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `[remarkable.test] [fail] userId=${userId} durationMs=${Date.now() - start} errorClass=${this.getErrorName(error)} error="${sanitizeLogValue(message)}" - connection test failed`,
      );
      return { ok: false, message: sanitizeLogValue(message) };
    }
  }

  async listFolders(userId: number, deviceToken: string): Promise<RemarkableFolder[]> {
    const rmapi = await this.loadRmapi();
    try {
      const api = await rmapi.remarkable(deviceToken);
      const entries = await this.safeListMetadataEntries(api);
      const collections = entries.filter((entry) => entry.type === 'CollectionType' && entry.parent !== 'trash' && entry.id !== 'trash');
      const byId = new Map(collections.map((entry) => [entry.id, entry]));

      const resolvePath = (entry: RmapiEntry): string => {
        const parts: string[] = [];
        const visited = new Set<string>();
        let current: RmapiEntry | undefined = entry;
        while (current && !visited.has(current.id)) {
          visited.add(current.id);
          parts.unshift(current.visibleName);
          current = current.parent ? byId.get(current.parent) : undefined;
        }
        return parts.join('/');
      };

      return collections
        .map((entry) => ({
          id: entry.id,
          visibleName: entry.visibleName,
          path: resolvePath(entry),
        }))
        .sort((a, b) => a.path.localeCompare(b.path));
    } catch (error) {
      this.handleCloudError(userId, 'remarkable.list_folders', rmapi, error);
    }
  }

  async readDocumentProgress(userId: number, deviceToken: string): Promise<RemarkableRemoteDocumentProgress[]> {
    const start = Date.now();
    this.logger.log(`[remarkable.cloud.progress] [start] userId=${userId} - reading document progress from reMarkable Cloud`);
    const rmapi = await this.loadRmapi();
    try {
      const api = await rmapi.remarkable(deviceToken);
      if (typeof api.listRefs !== 'function' || !api.raw?.getEntries || !api.raw?.getText) {
        return [];
      }
      const refs = await api.listRefs(true);
      const results = await Promise.all(
        refs.map(async (ref): Promise<RemarkableRemoteDocumentProgress | null> => {
          try {
            const { entries } = await api.raw!.getEntries(ref);
            const metaEntry = entries.find((e) => e.id.endsWith('.metadata'));
            if (!metaEntry) return null;
            const metaRaw = await api.raw!.getText(metaEntry);
            const meta = JSON.parse(metaRaw) as {
              type?: string;
              visibleName?: string;
              parent?: string;
              deleted?: boolean;
              lastOpened?: string;
              lastOpenedPage?: number;
            };
            if (meta.type !== 'DocumentType' || !meta.visibleName || meta.deleted || meta.parent === 'trash') {
              return null;
            }

            let contentPageCount: number | null = null;
            let contentLastOpenedPage: number | null = null;
            let fileType: string | null = null;
            const contentEntry = entries.find((e) => e.id.endsWith('.content'));
            if (contentEntry) {
              try {
                const contentRaw = await api.raw!.getText(contentEntry);
                const parsed = JSON.parse(contentRaw) as {
                  pageCount?: number;
                  lastOpenedPage?: number;
                  fileType?: string;
                  pages?: unknown[];
                  cPages?: { pages?: unknown[] };
                };
                if (typeof parsed.fileType === 'string') fileType = parsed.fileType.toLowerCase();
                if (typeof parsed.lastOpenedPage === 'number' && Number.isFinite(parsed.lastOpenedPage)) {
                  contentLastOpenedPage = Math.max(0, Math.floor(parsed.lastOpenedPage));
                }
                const activeCPages = Array.isArray(parsed.cPages?.pages)
                  ? parsed.cPages.pages.filter((page) => !(typeof page === 'object' && page !== null && (page as { deleted?: unknown }).deleted))
                  : null;
                const pagesLen = Array.isArray(parsed.pages) ? parsed.pages.length : 0;
                const declared = typeof parsed.pageCount === 'number' && parsed.pageCount > 0 ? Math.floor(parsed.pageCount) : 0;
                const bestTotal = activeCPages && activeCPages.length > 0 ? activeCPages.length : Math.max(pagesLen, declared);
                contentPageCount = bestTotal > 0 ? bestTotal : null;
              } catch {
                // Ignore malformed content JSON
              }
            }

            const metaPage =
              typeof meta.lastOpenedPage === 'number' && Number.isFinite(meta.lastOpenedPage)
                ? Math.max(0, Math.floor(meta.lastOpenedPage))
                : 0;
            const lastOpenedPage = Math.max(metaPage, contentLastOpenedPage ?? 0);
            const lastOpenedMs = meta.lastOpened ? Number(meta.lastOpened) : NaN;
            const lastOpenedAt = Number.isFinite(lastOpenedMs) && lastOpenedMs > 0 ? new Date(lastOpenedMs) : null;

            return {
              remoteId: ref.id,
              visibleName: meta.visibleName,
              lastOpenedPage,
              totalPages: contentPageCount,
              lastOpenedAt,
              fileType,
            };
          } catch {
            return null;
          }
        }),
      );
      const docs = results.filter((d): d is RemarkableRemoteDocumentProgress => d !== null);
      this.logger.log(`[remarkable.cloud.progress] [end] userId=${userId} docs=${docs.length} durationMs=${Date.now() - start} - cloud progress read complete`);
      return docs;
    } catch (error) {
      this.handleCloudError(userId, 'remarkable.cloud.progress', rmapi, error);
    }
  }

  async uploadBook(input: {
    userId: number;
    deviceToken: string;
    visibleName: string;
    format: RemarkableSupportedFormat;
    buffer: Buffer;
    targetFolder: string;
  }): Promise<{ remoteId: string; targetFolder: string }> {
    const normalizedFolder = normalizeRemarkableFolderPath(input.targetFolder);
    const start = Date.now();
    this.logger.log(
      `[remarkable.upload] [start] userId=${input.userId} format=${input.format} bytes=${input.buffer.byteLength} hasFolder=${normalizedFolder.length > 0} - uploading book to reMarkable`,
    );
    const rmapi = await this.loadRmapi();
    try {
      const api = await rmapi.remarkable(input.deviceToken);
      let ref: { id: string };

      if (!normalizedFolder) {
        ref = input.format === 'epub' ? await api.uploadEpub(input.visibleName, input.buffer) : await api.uploadPdf(input.visibleName, input.buffer);
      } else {
        const parentId = await this.ensureFolderPath(api, rmapi, normalizedFolder);
        ref = await this.retryOnGenerationError(rmapi, () =>
          input.format === 'epub'
            ? api.putEpub(input.visibleName, input.buffer, { parent: parentId })
            : api.putPdf(input.visibleName, input.buffer, { parent: parentId }),
        );
      }

      this.logger.log(
        `[remarkable.upload] [end] userId=${input.userId} durationMs=${Date.now() - start} format=${input.format} hasFolder=${normalizedFolder.length > 0} - book uploaded to reMarkable`,
      );
      return { remoteId: ref.id, targetFolder: normalizedFolder };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `[remarkable.upload] [fail] userId=${input.userId} durationMs=${Date.now() - start} errorClass=${this.getErrorName(error)} error="${sanitizeLogValue(message)}" - reMarkable upload failed`,
      );
      this.handleCloudError(input.userId, 'remarkable.upload', rmapi, error);
    }
  }

  private async safeListMetadataEntries(api: RmapiClient): Promise<RmapiEntry[]> {
    if (typeof api.listRefs !== 'function' || !api.raw?.getEntries || !api.raw?.getText) {
      return api.listItems(true);
    }
    const refs = await api.listRefs(true);
    const results = await Promise.all(
      refs.map(async (ref): Promise<RmapiEntry | null> => {
        try {
          const { entries } = await api.raw!.getEntries(ref);
          const metaEntry = entries.find((e) => e.id.endsWith('.metadata'));
          if (!metaEntry) return null;
          const rawText = await api.raw!.getText(metaEntry);
          const parsed = JSON.parse(rawText) as { type?: string; visibleName?: string; parent?: string; deleted?: boolean };
          if (!parsed.type || !parsed.visibleName || parsed.deleted) return null;
          return {
            id: ref.id,
            type: parsed.type,
            visibleName: parsed.visibleName,
            parent: parsed.parent ?? '',
          };
        } catch {
          return null;
        }
      }),
    );
    return results.filter((entry): entry is RmapiEntry => entry !== null);
  }

  private async ensureFolderPath(api: RmapiClient, rmapi: RmapiModule, normalizedPath: string): Promise<string> {
    const segments = normalizedPath.split('/').filter(Boolean);
    const entries = await this.safeListMetadataEntries(api);
    const folders = entries.filter((entry) => entry.type === 'CollectionType' && entry.parent !== 'trash' && entry.id !== 'trash');

    let parentId = '';
    for (const segment of segments) {
      const existing = folders.find((folder) => (folder.parent ?? '') === parentId && folder.visibleName.toLowerCase() === segment.toLowerCase());
      if (existing) {
        parentId = existing.id;
        continue;
      }
      const created = await this.retryOnGenerationError(rmapi, () => api.putFolder(segment, { parent: parentId }, true));
      folders.push({ id: created.id, type: 'CollectionType', visibleName: segment, parent: parentId });
      parentId = created.id;
    }

    return parentId;
  }

  private async retryOnGenerationError<T>(rmapi: RmapiModule, operation: () => Promise<T>): Promise<T> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= REMARKABLE_PUT_MAX_RETRIES; attempt += 1) {
      try {
        return await operation();
      } catch (error) {
        lastError = error;
        const isGenerationError = (rmapi.GenerationError && error instanceof rmapi.GenerationError) || this.getErrorName(error) === 'GenerationError';
        if (!isGenerationError || attempt === REMARKABLE_PUT_MAX_RETRIES) {
          throw error;
        }
      }
    }
    throw lastError;
  }

  private handleCloudError(userId: number, event: string, rmapi: RmapiModule, error: unknown): never {
    const message = error instanceof Error ? error.message : String(error);
    const isAuthError = (rmapi.AuthError && error instanceof rmapi.AuthError) || this.getErrorName(error) === 'AuthError';
    if (isAuthError) {
      this.logger.warn(`[${event}] [fail] userId=${userId} errorClass=AuthError - reMarkable token rejected`);
      throw new UnauthorizedException('Your reMarkable connection has expired or been revoked. Please pair again.');
    }
    throw new BadGatewayException(`reMarkable Cloud request failed: ${sanitizeLogValue(message)}`);
  }

  private getErrorName(error: unknown): string {
    return error instanceof Error ? error.name : 'UnknownError';
  }
}
