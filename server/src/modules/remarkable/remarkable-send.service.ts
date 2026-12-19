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
import { REMARKABLE_ALLOWED_FORMATS, REMARKABLE_CONVERTIBLE_FORMATS, REMARKABLE_MAX_FILE_BYTES } from './remarkable.constants';
import { RemarkableClientService, normalizeRemarkableFolderPath } from './remarkable-client.service';
import { RemarkableConverterService } from './remarkable-converter.service';
import { RemarkableRepository } from './remarkable.repository';
import { RemarkableSettingsService } from './remarkable-settings.service';
import { RemarkableSshService } from './remarkable-ssh.service';

@Injectable()
export class RemarkableSendService {
  constructor(
    private readonly repo: RemarkableRepository,
    private readonly settingsService: RemarkableSettingsService,
    private readonly client: RemarkableClientService,
    private readonly ssh: RemarkableSshService,
    private readonly converter: RemarkableConverterService,
    private readonly bookReadService: BookReadService,
    private readonly libraryService: LibraryService,
  ) {}

  async sendBook(user: RequestUser, payload: SendToRemarkablePayload): Promise<SendToRemarkableResult> {
    const connection = await this.settingsService.getActiveConnection(user.id, payload.transportMode);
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
    const sourceFormat = file.format?.toLowerCase() ?? '';
    const isConvertible = REMARKABLE_CONVERTIBLE_FORMATS.has(sourceFormat);

    let format: RemarkableSupportedFormat;
    let buffer: Buffer;
    let convertedFrom: string | undefined;

    if (isConvertible) {
      buffer = await this.converter.convertComicToPdf({
        userId: user.id,
        bookId: book.id,
        absolutePath: file.absolutePath,
        sourceFormat: sourceFormat as 'cbz' | 'cbr',
      });
      format = 'pdf';
      convertedFrom = sourceFormat;
    } else {
      if (connection.mode === 'cloud' && file.sizeBytes && Number(file.sizeBytes) > REMARKABLE_MAX_FILE_BYTES) {
        throw new BadRequestException('File exceeds the 100 MB reMarkable Cloud upload limit.');
      }
      buffer = await readFile(file.absolutePath);
      if (connection.mode === 'cloud' && buffer.byteLength > REMARKABLE_MAX_FILE_BYTES) {
        throw new BadRequestException('File exceeds the 100 MB reMarkable Cloud upload limit.');
      }
      format = sourceFormat as RemarkableSupportedFormat;
    }

    const targetFolder = payload.targetFolder !== undefined ? normalizeRemarkableFolderPath(payload.targetFolder) : connection.targetFolder;
    const visibleName = this.buildVisibleName(book.title, file.absolutePath);

    try {
      const uploaded =
        connection.mode === 'ssh'
          ? await this.ssh.uploadBook({
              userId: user.id,
              config: connection.sshConfig,
              visibleName,
              format,
              buffer,
              targetFolder,
            })
          : await this.client.uploadBook({
              userId: user.id,
              deviceToken: connection.deviceToken,
              visibleName,
              format,
              buffer,
              targetFolder,
            });
      const sentAt = new Date();
      await this.repo.upsertSyncedBook?.({
        userId: user.id,
        bookId: book.id,
        fileId: file.id,
        remoteId: uploaded.remoteId,
        visibleName,
        transportMode: connection.mode,
      });
      await this.repo.upsertSettings(user.id, { lastSentAt: sentAt, lastError: null });

      return {
        bookId: book.id,
        fileId: file.id,
        format,
        ...(convertedFrom ? { convertedFrom } : {}),
        visibleName,
        targetFolder: uploaded.targetFolder,
        transportMode: connection.mode,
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
      if (!file || (!this.isNative(file) && !this.isConvertible(file))) {
        throw new BadRequestException('Selected file is not available or is not a supported EPUB, PDF, CBZ, or CBR file.');
      }
      return file;
    }

    const allFiles = await this.repo.findFilesByBookId(bookId);
    const formatPriority = await this.repo.findLibraryFormatPriority(libraryId);

    const nativeCandidates = rankFilesByFormatPriority(
      allFiles.filter((file) => this.isNative(file)),
      formatPriority,
      primaryFileId,
    );
    if (nativeCandidates.length > 0) {
      // Prefer a plain EPUB over a read-along overlay copy when both exist for the same format.
      return nativeCandidates.find((file) => !file.mediaOverlayAvailable) ?? nativeCandidates[0];
    }

    const convertibleCandidates = rankFilesByFormatPriority(
      allFiles.filter((file) => this.isConvertible(file)),
      formatPriority,
      primaryFileId,
    );
    if (convertibleCandidates.length > 0) {
      return convertibleCandidates[0];
    }

    throw new NotFoundException('This book has no EPUB, PDF, CBZ, or CBR file that can be sent to reMarkable.');
  }

  private isNative(file: BookFile): boolean {
    const format = file.format?.toLowerCase() ?? '';
    return isContentBookFile(file) && REMARKABLE_ALLOWED_FORMATS.has(format);
  }

  private isConvertible(file: BookFile): boolean {
    const format = file.format?.toLowerCase() ?? '';
    return isContentBookFile(file) && REMARKABLE_CONVERTIBLE_FORMATS.has(format);
  }

  private buildVisibleName(title: string | null, absolutePath: string): string {
    const cleanedTitle = title?.trim();
    if (cleanedTitle) return cleanedTitle.slice(0, 180);
    const filename = basename(absolutePath);
    const extension = extname(filename);
    return (extension ? filename.slice(0, -extension.length) : filename).slice(0, 180);
  }
}
