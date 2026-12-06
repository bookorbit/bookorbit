import type { ServerResponse } from 'http';
import { BadRequestException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { ZipArchive } from 'archiver';
import {
  AuditAction,
  AuditResource,
  Permission,
  STORY_GUIDE_EXPORT_MAX,
  STORY_GUIDE_EXPORT_TOO_MANY,
  type StoryGuideExportFixes,
  type StoryGuideExportPreview,
} from '@bookorbit/types';

import type { RequestUser } from '../../../common/types/request-user';
import { contentDispositionHeader } from '../../../common/utils/content-disposition.utils';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { AuditService } from '../../audit/audit.service';
import { BookService } from '../../book/book.service';
import type { StoryGuideExportManyDto } from '../dto/story-guide.dto';
import { GuideBookFinder } from './guide-book-finder.service';
import { StoryGuideExportService } from './story-guide-export.service';
import { StoryGuideSharingRepository, type ExportableGuide } from './story-guide-sharing.repository';

/** Inside the ZIP, for guides that could not be written. English, as a file has no reader's language. */
const SKIPPED = 'skipped.txt';

interface Plan {
  books: number | null;
  guides: ExportableGuide[];
}

/** Many guides in one ZIP, written one at a time while it is sent. */
@Injectable()
export class StoryGuideBulkExportService {
  private readonly logger = new Logger(StoryGuideBulkExportService.name);

  constructor(
    private readonly repository: StoryGuideSharingRepository,
    private readonly exports: StoryGuideExportService,
    private readonly finder: GuideBookFinder,
    private readonly books: BookService,
    private readonly audit: AuditService,
  ) {}

  async preview(dto: StoryGuideExportManyDto, user: RequestUser): Promise<StoryGuideExportPreview> {
    const { books, guides } = await this.plan(dto, user);
    const readable = guides.filter((guide) => guide.readable);
    return {
      books,
      guides: readable.length,
      unreadable: guides.length - readable.length,
      bytes: readable.reduce((total, guide) => total + guide.bytes, 0),
    };
  }

  /** Answers through `response` itself. What can be refused is refused before its first byte. */
  async send(dto: StoryGuideExportManyDto, user: RequestUser, response: ServerResponse): Promise<void> {
    const started = Date.now();
    const { books, guides } = await this.plan(dto, user);
    if (guides.length > STORY_GUIDE_EXPORT_MAX)
      throw new BadRequestException({
        message: `One ZIP holds at most ${STORY_GUIDE_EXPORT_MAX} story guides`,
        errorCode: STORY_GUIDE_EXPORT_TOO_MANY,
        errorMeta: { limit: STORY_GUIDE_EXPORT_MAX },
      });
    const release = this.books.acquireExportSlot(user.id);
    const context = `userId=${user.id} books=${books ?? 'all'} guides=${guides.length}`;
    // Guide files are packed already.
    const archive = new ZipArchive({ zlib: { level: 0 } });
    let left = false;
    response.on('close', () => {
      left = !response.writableFinished;
      if (left) archive.abort();
    });
    const failure = new Promise<never>((_, reject) => {
      archive.on('warning', reject);
      archive.on('error', reject);
    });
    failure.catch(() => undefined);
    try {
      response.setHeader('Content-Type', 'application/zip');
      response.setHeader('Content-Disposition', contentDispositionHeader('attachment', zipName(), 'story-guides.zip'));
      response.setHeader('Cache-Control', 'private, no-store');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      archive.pipe(response);
      const add = async (name: string, content: Buffer) => {
        // One at a time, so a slow connection does not gather them all in memory.
        const added = new Promise<void>((resolve) => archive.once('entry', () => resolve()));
        archive.append(content, { name });
        await Promise.race([added, failure, gone(response)]);
      };
      const names = new Set<string>([SKIPPED]);
      const skipped: string[] = [];
      for (const guide of guides) {
        if (left) break;
        const file = await this.write(guide, dto.fixes ?? 'include');
        if (file) await add(uniqueName(file.fileName, names), file.bytes);
        else skipped.push(guide.title ?? 'Untitled book');
      }
      if (!left && skipped.length > 0) await add(SKIPPED, Buffer.from(skippedText(skipped)));
      if (!left) await Promise.race([archive.finalize(), failure, gone(response)]);
      this.logger.log(
        `[story_guide_export.many] [end] ${context} skipped=${skipped.length} disconnected=${left} durationMs=${Date.now() - started} - guides exported`,
      );
      if (!left) await this.record(user, books, guides.length - skipped.length);
    } catch (error) {
      if (left) return;
      this.failed('many', context, error);
      // The answer has begun, so cutting it off is the only way to say that it is not whole.
      if (response.headersSent) response.destroy();
      else throw error;
    } finally {
      release();
    }
  }

  private async plan(dto: StoryGuideExportManyDto, user: RequestUser): Promise<Plan> {
    if (dto.all) {
      if (dto.bookIds || dto.query) throw new BadRequestException('all, bookIds and query are mutually exclusive');
      if (!user.isSuperuser && !user.permissions.includes(Permission.ManageAppSettings))
        throw new ForbiddenException('Only those who manage the server can export every story guide');
      return { books: null, guides: await this.repository.exportable(null) };
    }
    const ids = [...new Set(await this.books.resolveSelectionToIds(dto, user))];
    const open = await this.finder.openable(ids, user);
    return { books: ids.length, guides: await this.repository.exportable(ids.filter((id) => open.has(id))) };
  }

  /** Null for one that cannot be written now, which must not cost the others. */
  private async write({ key, bookId, readable }: ExportableGuide, fixes: StoryGuideExportFixes): Promise<{ fileName: string; bytes: Buffer } | null> {
    if (!readable) return null;
    try {
      return await this.exports.write(key, bookId, fixes);
    } catch (error) {
      this.failed('one', `bookId=${bookId ?? 'none'}`, error);
      return null;
    }
  }

  private async record(user: RequestUser, books: number | null, guides: number): Promise<void> {
    await this.audit
      .record({
        userId: user.id,
        actorUsername: user.username,
        action: AuditAction.StoryGuideExport,
        resource: AuditResource.Book,
        description: `Exported ${guides} story guides`,
        meta: { books, guides },
      })
      .catch((error: unknown) => this.failed('audit', `userId=${user.id}`, error));
  }

  private failed(step: string, context: string, error: unknown): void {
    this.logger.warn(
      `[story_guide_export.${step}] [fail] ${context} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error)).slice(0, 200)}" - step failed`,
    );
  }
}

function zipName(): string {
  return `BookOrbit story guides ${new Date().toISOString().slice(0, 10)}.zip`;
}

/** "Emma - Jane Austen (2).storyguide" for another edition's guide. Case does not tell files apart everywhere. */
export function uniqueName(fileName: string, taken: Set<string>): string {
  const dot = fileName.lastIndexOf('.');
  let name = fileName;
  for (let number = 2; taken.has(name.toLowerCase()); number++) name = `${fileName.slice(0, dot)} (${number})${fileName.slice(dot)}`;
  taken.add(name.toLowerCase());
  return name;
}

function skippedText(titles: readonly string[]): string {
  return `These story guides could not be exported, because no file here holds their book's text any more or it cannot be read now:\n\n${titles.map((title) => `- ${title.replace(/\s+/g, ' ')}`).join('\n')}\n`;
}

/** Whoever asked is gone: nobody takes what is still to come. */
function gone(response: ServerResponse): Promise<void> {
  return response.destroyed ? Promise.resolve() : new Promise((resolve) => response.once('close', resolve));
}
