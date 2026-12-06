import { ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import {
  AuditAction,
  AuditResource,
  STORY_GUIDE_EXPORT_UNREADABLE,
  STORY_GUIDE_FILE_EXTENSION,
  type StoryGuideExport,
  type StoryGuideExportFixes,
} from '@bookorbit/types';

import type { RequestUser } from '../../../common/types/request-user';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { appConfig } from '../../../config/config';
import type { StoryGuideBookHints, StoryGuideFixRow } from '../../../db/schema';
import { AuditService } from '../../audit/audit.service';
import { StoryGuideCopiesRepository } from '../copies/story-guide-copies.repository';
import { StoryGuideCopiesService } from '../copies/story-guide-copies.service';
import { StoryGuideFixesRepository } from '../fixes/story-guide-fixes.repository';
import { guideBody } from '../print/guide-body';
import { StoryGuidesService, type StoryGuidePlace } from '../story-guides.service';
import { guideFileJson, packGuideFile } from './guide-file-writer';
import { guideFacts } from './guide-facts';

const NAME_MAX = 150;

/** No file here holds the text of the guide, or it cannot be read now, and it was not made ready before. */
export class UnreadableGuide extends Error {}

export interface StoryGuideFileDownload {
  fileName: string;
  bytes: Buffer;
}

/** A book file's guide as a file: the one its readers see, for a copy that of the copy it follows. */
@Injectable()
export class StoryGuideExportService {
  private readonly logger = new Logger(StoryGuideExportService.name);

  constructor(
    private readonly guides: StoryGuidesService,
    private readonly copies: StoryGuideCopiesService,
    private readonly copiesRepository: StoryGuideCopiesRepository,
    private readonly fixes: StoryGuideFixesRepository,
    private readonly audit: AuditService,
    @Inject(appConfig.KEY) private readonly app: ConfigType<typeof appConfig>,
  ) {}

  async describe(bookId: number, fileId: number | undefined, user: RequestUser): Promise<StoryGuideExport> {
    const place = await this.place(bookId, fileId, user);
    const { guide, fixes, fileName, bytes } = await this.writeFor(place, bookId, 'include');
    return {
      fileName,
      bytes: bytes.length,
      guide: guideFacts(guideBody(guide), { builtAt: guide.builtAt, models: guide.models, fixes: fixes.length }),
    };
  }

  async file(bookId: number, fileId: number | undefined, choice: StoryGuideExportFixes, user: RequestUser): Promise<StoryGuideFileDownload> {
    const place = await this.place(bookId, fileId, user);
    const { fileName, bytes, fixes } = await this.writeFor(place, bookId, choice);
    await this.audit
      .record({
        userId: user.id,
        actorUsername: user.username,
        action: AuditAction.StoryGuideExport,
        resource: AuditResource.Book,
        resourceId: bookId,
        description: `Exported the story guide of book #${bookId}`,
        meta: { fileId: place.asked.id, fixes: fixes.length },
      })
      .catch((error: unknown) => this.warn('audit', bookId, error));
    return { fileName, bytes };
  }

  private async place(bookId: number, fileId: number | undefined, user: RequestUser): Promise<StoryGuidePlace & { key: string }> {
    const place = await this.guides.place(bookId, fileId, user);
    if (!place?.key || !place.artifact) throw new NotFoundException(`Book ${bookId} has no story guide`);
    return { ...place, key: place.key };
  }

  private async writeFor({ key }: { key: string }, bookId: number, choice: StoryGuideExportFixes) {
    const written = await this.write(key, bookId, choice).catch((error: unknown) => {
      if (!(error instanceof UnreadableGuide)) throw error;
      throw new ConflictException({
        message: "The story guide cannot be exported: its book's file cannot be read now",
        errorCode: STORY_GUIDE_EXPORT_UNREADABLE,
      });
    });
    if (!written) throw new NotFoundException(`Book ${bookId} has no story guide`);
    return written;
  }

  /** The guide of a text as a file that names this book, or the one it was made from when there is none. Null when the text has no guide. */
  async write(key: string, bookId: number | null, choice: StoryGuideExportFixes) {
    const found = await this.copies.guideWithPrint(key).catch((error: unknown) => {
      this.warn('print', bookId, error);
      throw new UnreadableGuide();
    });
    if (!found) return null;
    const { guide, print } = found;
    const book = bookId === null ? print.hints : await this.copiesRepository.hints(bookId);
    const fixes: StoryGuideFixRow[] = choice === 'include' ? await this.fixes.listLive(key) : [];
    const json = guideFileJson({
      payload: guide,
      print: { ...print, language: print.language ?? null },
      book,
      fixes,
      appVersion: this.app.version,
      exportedOn: new Date(),
    });
    return { guide, fixes: json.fixes, fileName: guideFileName(book), bytes: await packGuideFile(json) };
  }

  private warn(step: string, bookId: number | null, error: unknown): void {
    this.logger.warn(
      `[story_guide_export.${step}] [fail] bookId=${bookId ?? 'none'} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error)).slice(0, 200)}" - step failed`,
    );
  }
}

/** "Title - Author.storyguide", with nothing a file system refuses. */
export function guideFileName({ title, authors }: Pick<StoryGuideBookHints, 'title' | 'authors'>): string {
  const name = [title, authors[0]]
    .filter(Boolean)
    .join(' - ')
    .replace(/[\p{Cc}\p{Cs}<>:"/\\|?*]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[. ]+|[. ]+$/g, '');
  const short = [...name].slice(0, NAME_MAX).join('').trim();
  return `${short || 'Story guide'}${STORY_GUIDE_FILE_EXTENSION}`;
}
