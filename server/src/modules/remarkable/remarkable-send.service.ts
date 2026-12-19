import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import type { RemarkableSupportedFormat, SendToRemarkablePayload, SendToRemarkableResult } from '@bookorbit/types';
import { isContentBookFile } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { rankFilesByFormatPriority } from '../../common/utils/primary-file-selection.utils';
import type { BookFile } from '../../db/schema';
import { BookReadService } from '../book/book-read.service';
import { LibraryService } from '../library/library.service';
import { REMARKABLE_ALLOWED_FORMATS, REMARKABLE_MAX_FILE_BYTES } from './remarkable.constants';
import { RemarkableClientService, normalizeRemarkableFolderPath } from './remarkable-client.service';
import { RemarkableRepository } from './remarkable.repository';
import { RemarkableSettingsService } from './remarkable-settings.service';

@Injectable()
export class RemarkableSendService {
  constructor(
    private readonly repo: RemarkableRepository,
    private readonly settingsService: RemarkableSettingsService,
    private readonly client: RemarkableClientService,
    private readonly bookReadService: BookReadService,
    private readonly libraryService: LibraryService,
  ) {}

  async sendBook(user: RequestUser, payload: SendToRemarkablePayload): Promise<SendToRemarkableResult> {
    const connection = await this.settingsService.getActiveConnection(user.id);
    const book = await this.repo.findBookBasic(payload.bookId);
    if (!book) {
      throw new NotFoundException(`Book ${payload.bookId} not found`);
    }

    await this.libraryService.verifyAccess(user, book.libraryId);
    if (!user.isSuperuser) {
      const passes = await this.bookReadService.checkBookPassesContentFilters(book.id, user.contentFilters);
      if (!passes) {
        throw new NotFoundException(`Book ${book.id} not found`);
      }
    }

    const file = await this.selectFile(book.id, book.libraryId, book.primaryFileId, payload.fileId);
    const format = file.format?.toLowerCase() as RemarkableSupportedFormat;
    if (file.sizeBytes && Number(file.sizeBytes) > REMARKABLE_MAX_FILE_BYTES) {
      throw new BadRequestException('File exceeds the 100 MB reMarkable Cloud upload limit.');
    }

    const buffer = await readFile(file.absolutePath);
    if (buffer.byteLength > REMARKABLE_MAX_FILE_BYTES) {
      throw new BadRequestException('File exceeds the 100 MB reMarkable Cloud upload limit.');
    }

    const targetFolder = payload.targetFolder !== undefined ? normalizeRemarkableFolderPath(payload.targetFolder) : connection.targetFolder;
    const visibleName = this.buildVisibleName(book.title, file.absolutePath);

    try {
      const uploaded = await this.client.uploadBook({
        userId: user.id,
        deviceToken: connection.deviceToken,
        visibleName,
        format,
        buffer,
        targetFolder,
      });
      const sentAt = new Date();
      await this.repo.upsertSettings(user.id, { lastSentAt: sentAt, lastError: null });

      return {
        bookId: book.id,
        fileId: file.id,
        format,
        visibleName,
        targetFolder: uploaded.targetFolder,
        remoteId: uploaded.remoteId,
        sentAt: sentAt.toISOString(),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Upload failed';
      await this.repo.upsertSettings(user.id, { lastError: message.slice(0, 200) });
      throw error;
    }
  }

  private async selectFile(bookId: number, libraryId: number, primaryFileId: number | null, requestedFileId?: number): Promise<BookFile> {
    if (requestedFileId !== undefined) {
      const file = await this.repo.findFileForBook(bookId, requestedFileId);
      if (!file || !this.isSupported(file)) {
        throw new BadRequestException('Selected file is not available or is not a supported EPUB/PDF file.');
      }
      return file;
    }

    const allFiles = await this.repo.findFilesByBookId(bookId);
    const formatPriority = await this.repo.findLibraryFormatPriority(libraryId);
    const candidates = rankFilesByFormatPriority(
      allFiles.filter((file) => this.isSupported(file)),
      formatPriority,
      primaryFileId,
    );

    if (candidates.length === 0) {
      throw new NotFoundException('This book has no EPUB or PDF file that can be sent to reMarkable.');
    }

    // Prefer a plain EPUB over a read-along overlay copy when both exist for the same format.
    return candidates.find((file) => !file.mediaOverlayAvailable) ?? candidates[0];
  }

  private isSupported(file: BookFile): boolean {
    const format = file.format?.toLowerCase() ?? '';
    return isContentBookFile(file) && REMARKABLE_ALLOWED_FORMATS.has(format);
  }

  private buildVisibleName(title: string | null, absolutePath: string): string {
    const cleanedTitle = title?.trim();
    if (cleanedTitle) return cleanedTitle.slice(0, 180);
    const filename = basename(absolutePath);
    const extension = extname(filename);
    return (extension ? filename.slice(0, -extension.length) : filename).slice(0, 180);
  }
}
