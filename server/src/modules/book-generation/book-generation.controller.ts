import { Body, Controller, Get, HttpCode, HttpStatus, Ip, NotFoundException, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { AuditAction, AuditResource, BOOK_GENERATION_KINDS, Permission, type BookGenerationKind, type BookGenerationRun } from '@bookorbit/types';

import { AllowApiKey, InteractiveOnly } from '../../common/decorators/api-key-policy.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ForbidPermission } from '../../common/decorators/forbid-permission.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import type { RequestUser } from '../../common/types/request-user';
import type { BulkRunRow } from '../../db/schema';
import { BookService } from '../book/book.service';
import { BulkRunsService } from '../bulk-runs/bulk-runs.service';
import { StoryGuidesService } from '../story-guides/story-guides.service';
import { UserPreferencesService } from '../user-preferences/user-preferences.service';
import { BookGenerationDto, ReadAloudBatchDto } from './book-generation.dto';

function present(run: BulkRunRow, kind: BookGenerationKind, titles?: Map<number, string | null>): BookGenerationRun {
  return {
    id: run.id,
    kind,
    status: run.status,
    total: run.total,
    processed: run.processed,
    queued: run.succeeded,
    skipped: run.skipped,
    failed: run.failed,
    issues: run.failures.map(({ id, code }) => ({ bookId: id, reason: code, title: titles?.get(id) || undefined })),
  };
}

@Controller('books/generation')
@InteractiveOnly()
@ForbidPermission(Permission.DemoRestricted)
export class BookGenerationController {
  constructor(
    private readonly books: BookService,
    private readonly runs: BulkRunsService,
    private readonly storyGuides: StoryGuidesService,
    private readonly preferences: UserPreferencesService,
  ) {}

  @Post('read-aloud')
  @AllowApiKey()
  @RequirePermission(Permission.LibraryGenerateReadAloud)
  @HttpCode(HttpStatus.ACCEPTED)
  async queueReadAlouds(@Body() dto: ReadAloudBatchDto, @CurrentUser() actor: RequestUser, @Ip() ip: string) {
    const subjectIds = [...new Set(dto.bookIds)];
    await this.books.verifySelectedBooks(subjectIds, actor);
    const defaults = await this.preferences.getReadAloudPreferences(actor.id);
    const run = await this.runs.create(
      {
        kind: 'book-read-aloud',
        subjectIds,
        options: {
          language: dto.language,
          fallbackLanguage: dto.fallbackLanguage === undefined ? defaults.defaultLanguage : dto.fallbackLanguage,
          granularity: dto.granularity ?? defaults.defaultGranularity ?? 'sentence',
          output: dto.output ?? 'read_along',
        },
        actor,
        audit: {
          resource: AuditResource.Book,
          action: AuditAction.BookBulkReadAloud,
          description: (count) => `Requested ${dto.output === 'sync_only' ? 'progress sync' : 'read-alouds'} for ${count} books`,
        },
      },
      ip,
    );
    return present(run, 'book-read-aloud');
  }

  @Post('story-guides/preview')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(Permission.LibraryGenerateStoryGuide)
  previewStoryGuides(@Body() dto: BookGenerationDto, @CurrentUser() actor: RequestUser) {
    return this.storyGuides.batchPreview([...new Set(dto.bookIds)], actor);
  }

  @Post('story-guides')
  @RequirePermission(Permission.LibraryGenerateStoryGuide)
  @HttpCode(HttpStatus.ACCEPTED)
  async queueStoryGuides(@Body() dto: BookGenerationDto, @CurrentUser() actor: RequestUser, @Ip() ip: string) {
    const subjectIds = [...new Set(dto.bookIds)];
    await this.books.verifySelectedBooks(subjectIds, actor);
    const run = await this.runs.create(
      {
        kind: 'book-story-guide',
        subjectIds,
        actor,
        audit: {
          resource: AuditResource.Book,
          action: AuditAction.BookBulkStoryGuide,
          description: (count) => `Requested story guides for ${count} books`,
        },
      },
      ip,
    );
    return present(run, 'book-story-guide');
  }

  @Get(':runId')
  @AllowApiKey()
  async result(@Param('runId', new ParseUUIDPipe({ version: '4' })) id: string, @CurrentUser() user: RequestUser) {
    const run = await this.runs.readable(id, user);
    const kind = BOOK_GENERATION_KINDS.find((entry) => entry === run.kind);
    if (!kind) throw new NotFoundException('Book generation batch not found');
    return present(
      run,
      kind,
      await this.books.visibleBookTitles(
        run.failures.map(({ id: bookId }) => bookId),
        user,
      ),
    );
  }
}
