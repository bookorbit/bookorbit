import { Injectable, Logger } from '@nestjs/common';
import { basename, extname } from 'node:path';
import type { RemarkableProgressSyncItem, RemarkableProgressSyncResult, RemarkableTransportMode } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { BookService } from '../book/book.service';
import { RemarkableClientService } from './remarkable-client.service';
import { RemarkableRepository } from './remarkable.repository';
import { RemarkableSettingsService } from './remarkable-settings.service';
import { RemarkableSshService } from './remarkable-ssh.service';

function normalizeName(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, ' ');
}

function fileBaseName(absolutePath: string): string {
  const name = basename(absolutePath);
  const ext = extname(name);
  return ext ? name.slice(0, -ext.length) : name;
}

@Injectable()
export class RemarkableProgressSyncService {
  private readonly logger = new Logger(RemarkableProgressSyncService.name);

  constructor(
    private readonly repo: RemarkableRepository,
    private readonly settingsService: RemarkableSettingsService,
    private readonly client: RemarkableClientService,
    private readonly ssh: RemarkableSshService,
    private readonly bookService: BookService,
  ) {}

  async syncFromDevice(user: RequestUser, requestedMode?: RemarkableTransportMode): Promise<RemarkableProgressSyncResult> {
    const connection = await this.settingsService.getActiveConnection(user.id, requestedMode);
    const remoteDocs =
      connection.mode === 'ssh'
        ? await this.ssh.readDocumentProgress(user.id, connection.sshConfig)
        : await this.client.readDocumentProgress(user.id, connection.deviceToken);
    const existingLinks = await this.repo.findSyncedBooksByUser(user.id);
    const linkByRemoteId = new Map(existingLinks.map((row) => [row.remoteId, row]));

    // Build name index only if there are unlinked remote documents
    const hasUnlinked = remoteDocs.some((doc) => !linkByRemoteId.has(doc.remoteId));
    const candidatesByName = new Map<string, Array<{ bookId: number; fileId: number }>>();
    if (hasUnlinked) {
      const candidates = await this.repo.findCandidateBooksForMatching();
      for (const c of candidates) {
        const keys = new Set<string>();
        if (c.title?.trim()) keys.add(normalizeName(c.title.slice(0, 180)));
        keys.add(normalizeName(fileBaseName(c.absolutePath).slice(0, 180)));
        for (const k of keys) {
          if (!k) continue;
          const list = candidatesByName.get(k) ?? [];
          list.push({ bookId: c.bookId, fileId: c.fileId });
          candidatesByName.set(k, list);
        }
      }
    }

    const items: RemarkableProgressSyncItem[] = [];
    let matchedDocuments = 0;
    let updatedCount = 0;
    let skippedCount = 0;
    const syncedAt = new Date();

    for (const doc of remoteDocs) {
      let link = linkByRemoteId.get(doc.remoteId);

      if (!link) {
        const normName = normalizeName(doc.visibleName);
        const matches = candidatesByName.get(normName) ?? [];
        const uniqueBooks = new Map<number, { bookId: number; fileId: number }>();
        for (const m of matches) {
          if (!uniqueBooks.has(m.bookId)) uniqueBooks.set(m.bookId, m);
        }
        if (uniqueBooks.size === 1) {
          const picked = Array.from(uniqueBooks.values())[0];
          link = await this.repo.upsertSyncedBook({
            userId: user.id,
            bookId: picked.bookId,
            fileId: picked.fileId,
            remoteId: doc.remoteId,
            visibleName: doc.visibleName,
            transportMode: connection.mode,
          });
          linkByRemoteId.set(doc.remoteId, link);
        }
      }

      if (!link) {
        continue;
      }
      matchedDocuments += 1;

      const hasOpened = Boolean(doc.lastOpenedAt) || doc.lastOpenedPage > 0;
      if (!hasOpened) {
        skippedCount += 1;
        items.push({
          bookId: link.bookId,
          fileId: link.fileId,
          visibleName: doc.visibleName,
          pageNumber: 0,
          totalPages: doc.totalPages,
          percentage: 0,
          status: 'skipped',
        });
        continue;
      }

      const pageNumber = doc.lastOpenedPage + 1;
      const totalPages = doc.totalPages && doc.totalPages > 0 ? doc.totalPages : null;
      let percentage = 0;
      if (totalPages) {
        percentage = Math.min(100, Math.max(0, Math.round((pageNumber / totalPages) * 1000) / 10));
      }

      try {
        const applied = await this.bookService.saveProgress(
          user.id,
          link.fileId,
          {
            source: 'text',
            pageNumber,
            percentage,
          },
          user,
          doc.lastOpenedAt ?? undefined,
        );

        if (applied) {
          await this.repo.updateSyncedBookProgress(link.id, pageNumber, percentage, syncedAt);
          updatedCount += 1;
        } else {
          skippedCount += 1;
        }
        items.push({
          bookId: link.bookId,
          fileId: link.fileId,
          visibleName: doc.visibleName,
          pageNumber,
          totalPages,
          percentage,
          status: applied ? 'updated' : 'superseded',
        });
      } catch (err) {
        this.logger.warn(
          `[remarkable.sync_progress] [skip] userId=${user.id} bookId=${link.bookId} fileId=${link.fileId} error="${err instanceof Error ? err.message : String(err)}"`,
        );
        skippedCount += 1;
        items.push({
          bookId: link.bookId,
          fileId: link.fileId,
          visibleName: doc.visibleName,
          pageNumber,
          totalPages,
          percentage,
          status: 'skipped',
        });
      }
    }

    await this.repo.upsertSettings(user.id, { lastError: null });
    this.logger.log(
      `[remarkable.sync_progress] [end] userId=${user.id} scanned=${remoteDocs.length} matched=${matchedDocuments} updated=${updatedCount} skipped=${skippedCount}`,
    );

    return {
      scannedDocuments: remoteDocs.length,
      matchedDocuments,
      updatedCount,
      skippedCount,
      items,
      syncedAt: syncedAt.toISOString(),
    };
  }
}
