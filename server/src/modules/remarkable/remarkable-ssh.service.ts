import { BadGatewayException, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Client, type SFTPWrapper } from 'ssh2';
import type { RemarkableFolder, RemarkableSupportedFormat } from '@bookorbit/types';

import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { normalizeRemarkableFolderPath } from './remarkable-client.service';
import { REMARKABLE_SSH_DEFAULT_PORT, REMARKABLE_SSH_DEFAULT_USER, REMARKABLE_SSH_TIMEOUT_MS, REMARKABLE_XOCHITL_DIR } from './remarkable.constants';

export interface RemarkableSshConfig {
  host: string;
  port: number;
  username: string;
  password: string;
}

interface XochitlMetadataEntry {
  id: string;
  type: string;
  visibleName: string;
  parent?: string;
  deleted?: boolean;
  lastOpened?: string;
  lastOpenedPage?: number;
}

export interface RemarkableRemoteDocumentProgress {
  remoteId: string;
  visibleName: string;
  lastOpenedPage: number;
  totalPages: number | null;
  lastOpenedAt: Date | null;
  fileType: string | null;
}

function buildMetadataJson(visibleName: string, type: 'DocumentType' | 'CollectionType', parent: string): string {
  const now = String(Date.now());
  return JSON.stringify(
    {
      createdTime: now,
      deleted: false,
      lastModified: now,
      lastOpened: '',
      lastOpenedPage: 0,
      metadatamodified: false,
      modified: false,
      parent,
      pinned: false,
      synced: false,
      type,
      version: 1,
      visibleName,
    },
    null,
    4,
  );
}

function buildContentJson(format: RemarkableSupportedFormat): string {
  return JSON.stringify(
    {
      extraMetadata: {},
      fileType: format,
      fontName: '',
      lastOpenedPage: 0,
      lineHeight: -1,
      margins: 125,
      orientation: 'portrait',
      pageCount: 1,
      textScale: 1,
      transform: {
        m11: 1,
        m12: 0,
        m13: 0,
        m21: 0,
        m22: 1,
        m23: 0,
        m31: 0,
        m32: 0,
        m33: 1,
      },
    },
    null,
    4,
  );
}

@Injectable()
export class RemarkableSshService {
  private readonly logger = new Logger(RemarkableSshService.name);

  async testConnection(userId: number, config: RemarkableSshConfig): Promise<{ ok: boolean; message?: string }> {
    const start = Date.now();
    this.logger.log(`[remarkable.ssh.test] [start] userId=${userId} host="${sanitizeLogValue(config.host)}" port=${config.port} - testing SSH connection`);
    try {
      await this.withConnection(config, async (conn) => {
        const out = await this.execCommand(conn, `test -d '${REMARKABLE_XOCHITL_DIR}' && echo OK || echo MISSING`);
        if (!out.includes('OK')) {
          throw new Error(`Directory not found on device: ${REMARKABLE_XOCHITL_DIR}`);
        }
      });
      this.logger.log(`[remarkable.ssh.test] [end] userId=${userId} durationMs=${Date.now() - start} ok=true - SSH connection verified`);
      return { ok: true };
    } catch (error) {
      const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.warn(`[remarkable.ssh.test] [fail] userId=${userId} durationMs=${Date.now() - start} error="${message}" - SSH connection failed`);
      return { ok: false, message };
    }
  }

  async listFolders(userId: number, config: RemarkableSshConfig): Promise<RemarkableFolder[]> {
    try {
      return await this.withConnection(config, async (conn) => {
        const sftp = await this.openSftp(conn);
        const entries = await this.readMetadataEntries(sftp);
        return this.resolveFolders(entries);
      });
    } catch (error) {
      const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.warn(`[remarkable.ssh.list_folders] [fail] userId=${userId} error="${message}" - failed to list folders over SSH`);
      throw new BadGatewayException(`Failed to list folders on reMarkable via SSH: ${message}`);
    }
  }

  async readDocumentProgress(userId: number, config: RemarkableSshConfig): Promise<RemarkableRemoteDocumentProgress[]> {
    const start = Date.now();
    this.logger.log(`[remarkable.ssh.progress] [start] userId=${userId} host="${sanitizeLogValue(config.host)}" - reading document progress over SSH`);
    try {
      const results = await this.withConnection(config, async (conn) => {
        const sftp = await this.openSftp(conn);
        const entries = await this.readMetadataEntries(sftp);
        const docs = entries.filter((entry) => entry.type === 'DocumentType' && !entry.deleted && entry.parent !== 'trash');
        const out: RemarkableRemoteDocumentProgress[] = [];

        for (const doc of docs) {
          let contentPageCount: number | null = null;
          let contentLastOpenedPage: number | null = null;
          let fileType: string | null = null;
          try {
            const rawContent = await this.readSftpFile(sftp, `${REMARKABLE_XOCHITL_DIR}/${doc.id}.content`);
            const parsed = JSON.parse(rawContent.toString('utf-8')) as {
              pageCount?: number;
              lastOpenedPage?: number;
              fileType?: string;
              pages?: unknown[];
              cPages?: { pages?: unknown[] };
            };
            if (typeof parsed.fileType === 'string') {
              fileType = parsed.fileType.toLowerCase();
            }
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
            // Content file missing or unreadable; fall back to metadata only.
          }

          const metaPage =
            typeof doc.lastOpenedPage === 'number' && Number.isFinite(doc.lastOpenedPage)
              ? Math.max(0, Math.floor(doc.lastOpenedPage))
              : 0;
          const lastOpenedPage = Math.max(metaPage, contentLastOpenedPage ?? 0);
          const lastOpenedMs = doc.lastOpened ? Number(doc.lastOpened) : NaN;
          const lastOpenedAt = Number.isFinite(lastOpenedMs) && lastOpenedMs > 0 ? new Date(lastOpenedMs) : null;

          out.push({
            remoteId: doc.id,
            visibleName: doc.visibleName,
            lastOpenedPage,
            totalPages: contentPageCount,
            lastOpenedAt,
            fileType,
          });
        }
        return out;
      });
      this.logger.log(`[remarkable.ssh.progress] [end] userId=${userId} docs=${results.length} durationMs=${Date.now() - start} - progress read complete`);
      return results;
    } catch (error) {
      const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.warn(`[remarkable.ssh.progress] [fail] userId=${userId} durationMs=${Date.now() - start} error="${message}" - failed to read progress over SSH`);
      throw new BadGatewayException(`Failed to read reading progress from reMarkable via SSH: ${message}`);
    }
  }

  async uploadBook(input: {
    userId: number;
    config: RemarkableSshConfig;
    visibleName: string;
    format: RemarkableSupportedFormat;
    buffer: Buffer;
    targetFolder: string;
  }): Promise<{ remoteId: string; targetFolder: string }> {
    const start = Date.now();
    const normalizedFolder = normalizeRemarkableFolderPath(input.targetFolder);
    this.logger.log(
      `[remarkable.ssh.upload] [start] userId=${input.userId} host="${sanitizeLogValue(input.config.host)}" format=${input.format} bytes=${input.buffer.byteLength} folder="${sanitizeLogValue(normalizedFolder)}" - uploading over SSH`,
    );

    try {
      const docId = randomUUID();
      await this.withConnection(input.config, async (conn) => {
        const sftp = await this.openSftp(conn);
        let parentId = '';

        if (normalizedFolder) {
          parentId = await this.ensureFolderPath(sftp, normalizedFolder);
        }

        const docBase = `${REMARKABLE_XOCHITL_DIR}/${docId}`;
        await this.writeSftpFile(sftp, `${docBase}.${input.format}`, input.buffer);
        await this.writeSftpFile(sftp, `${docBase}.content`, Buffer.from(buildContentJson(input.format), 'utf-8'));
        await this.writeSftpFile(sftp, `${docBase}.metadata`, Buffer.from(buildMetadataJson(input.visibleName, 'DocumentType', parentId), 'utf-8'));

        await this.execCommand(conn, 'systemctl restart xochitl');
      });

      this.logger.log(
        `[remarkable.ssh.upload] [end] userId=${input.userId} remoteId=${docId} durationMs=${Date.now() - start} - book uploaded over SSH`,
      );
      return { remoteId: docId, targetFolder: normalizedFolder };
    } catch (error) {
      const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.warn(
        `[remarkable.ssh.upload] [fail] userId=${input.userId} durationMs=${Date.now() - start} error="${message}" - SSH upload failed`,
      );
      throw new BadGatewayException(`Failed to send book to reMarkable via SSH: ${message}`);
    }
  }

  private async ensureFolderPath(sftp: SFTPWrapper, folderPath: string): Promise<string> {
    const entries = await this.readMetadataEntries(sftp);
    const collections = entries.filter((entry) => entry.type === 'CollectionType' && !entry.deleted && entry.parent !== 'trash');

    const segments = folderPath.split('/').filter(Boolean);
    let currentParent = '';

    for (const segment of segments) {
      const existing = collections.find((entry) => (entry.parent ?? '') === currentParent && entry.visibleName === segment);
      if (existing) {
        currentParent = existing.id;
        continue;
      }

      const folderId = randomUUID();
      const base = `${REMARKABLE_XOCHITL_DIR}/${folderId}`;
      await this.writeSftpFile(sftp, `${base}.content`, Buffer.from('{}', 'utf-8'));
      await this.writeSftpFile(sftp, `${base}.metadata`, Buffer.from(buildMetadataJson(segment, 'CollectionType', currentParent), 'utf-8'));
      collections.push({ id: folderId, type: 'CollectionType', visibleName: segment, parent: currentParent });
      currentParent = folderId;
    }

    return currentParent;
  }

  private resolveFolders(entries: XochitlMetadataEntry[]): RemarkableFolder[] {
    const collections = entries.filter((entry) => entry.type === 'CollectionType' && !entry.deleted && entry.parent !== 'trash' && entry.id !== 'trash');
    const byId = new Map(collections.map((entry) => [entry.id, entry]));

    const resolvePath = (entry: XochitlMetadataEntry): string => {
      const parts: string[] = [];
      const visited = new Set<string>();
      let current: XochitlMetadataEntry | undefined = entry;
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
  }

  private async readMetadataEntries(sftp: SFTPWrapper): Promise<XochitlMetadataEntry[]> {
    const files = await this.listSftpDir(sftp, REMARKABLE_XOCHITL_DIR);
    const metadataFiles = files.filter((name) => name.endsWith('.metadata'));
    const entries: XochitlMetadataEntry[] = [];

    for (const filename of metadataFiles) {
      const id = filename.slice(0, -'.metadata'.length);
      try {
        const raw = await this.readSftpFile(sftp, `${REMARKABLE_XOCHITL_DIR}/${filename}`);
        const parsed = JSON.parse(raw.toString('utf-8')) as Partial<XochitlMetadataEntry>;
        if (parsed.type && parsed.visibleName) {
          entries.push({
            id,
            type: parsed.type,
            visibleName: parsed.visibleName,
            parent: parsed.parent ?? '',
            deleted: Boolean(parsed.deleted),
            lastOpened: typeof parsed.lastOpened === 'string' ? parsed.lastOpened : undefined,
            lastOpenedPage: typeof parsed.lastOpenedPage === 'number' ? parsed.lastOpenedPage : undefined,
          });
        }
      } catch {
        // Ignore unreadable or malformed metadata files on device.
      }
    }

    return entries;
  }

  private async withConnection<T>(config: RemarkableSshConfig, fn: (conn: Client) => Promise<T>): Promise<T> {
    const conn = new Client();
    try {
      await new Promise<void>((resolve, reject) => {
        conn
          .once('ready', resolve)
          .once('error', reject)
          .connect({
            host: config.host,
            port: config.port || REMARKABLE_SSH_DEFAULT_PORT,
            username: config.username || REMARKABLE_SSH_DEFAULT_USER,
            password: config.password,
            readyTimeout: REMARKABLE_SSH_TIMEOUT_MS,
          });
      });
      return await fn(conn);
    } finally {
      conn.end();
    }
  }

  private openSftp(conn: Client): Promise<SFTPWrapper> {
    return new Promise((resolve, reject) => {
      conn.sftp((err, sftp) => {
        if (err) reject(err);
        else resolve(sftp);
      });
    });
  }

  private listSftpDir(sftp: SFTPWrapper, path: string): Promise<string[]> {
    return new Promise((resolve, reject) => {
      sftp.readdir(path, (err, list) => {
        if (err) reject(err);
        else resolve(list.map((item) => item.filename));
      });
    });
  }

  private readSftpFile(sftp: SFTPWrapper, path: string): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      const stream = sftp.createReadStream(path);
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
      stream.once('error', reject);
      stream.once('end', () => resolve(Buffer.concat(chunks)));
    });
  }

  private writeSftpFile(sftp: SFTPWrapper, path: string, content: Buffer): Promise<void> {
    return new Promise((resolve, reject) => {
      const stream = sftp.createWriteStream(path);
      stream.once('error', reject);
      stream.once('close', () => resolve());
      stream.end(content);
    });
  }

  private execCommand(conn: Client, command: string): Promise<string> {
    return new Promise((resolve, reject) => {
      conn.exec(command, (err, stream) => {
        if (err) {
          reject(err);
          return;
        }
        let stdout = '';
        let stderr = '';
        stream.on('data', (chunk: Buffer) => {
          stdout += chunk.toString('utf-8');
        });
        stream.stderr.on('data', (chunk: Buffer) => {
          stderr += chunk.toString('utf-8');
        });
        stream.once('close', (code: number | null) => {
          if (code !== 0 && code !== null) {
            reject(new Error(`Remote command failed (exit ${code}): ${stderr.trim() || stdout.trim()}`));
          } else {
            resolve(stdout);
          }
        });
      });
    });
  }
}
