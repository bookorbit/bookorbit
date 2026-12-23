import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { AuditAction, AuditResource, Permission } from '@bookorbit/types';

import { Auditable } from '../../common/decorators/auditable.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequireAnyPermission } from '../../common/decorators/require-any-permission.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { BookRequestService } from './book-request.service';
import { CheckAvailabilityDto } from './dto/check-availability.dto';
import { CreateBookRequestDto } from './dto/create-book-request.dto';
import { CreateBookRequestPairDto } from './dto/create-book-request-pair.dto';
import { BulkBookRequestsDto } from './dto/bulk-book-requests.dto';
import { ListBookRequestsDto } from './dto/list-book-requests.dto';
import { UpdateBookRequestLanguageDto } from './dto/update-book-request-language.dto';
import { UpdateBookRequestNarratorDto } from './dto/update-book-request-narrator.dto';
import { RemoveDownloadDto } from './dto/remove-download.dto';

@Controller('book-requests')
@RequirePermission(Permission.BookRequestAccess)
export class BookRequestController {
  constructor(private readonly service: BookRequestService) {}

  @Post()
  @Auditable({
    action: AuditAction.BookRequestCreate,
    resource: AuditResource.BookRequest,
    getResourceId: (_req, body) => (body as { request?: { id?: number } })?.request?.id,
    description: 'Created a book request',
  })
  submit(@Body() dto: CreateBookRequestDto, @CurrentUser() user: RequestUser) {
    return this.service.submit(dto, user);
  }

  /**
   * An ebook and an audiobook of one work in one submission. A separate route rather than a flag on
   * the one above, because the answer is two requests and a released client reads that route's
   * answer as exactly one. Advertised by the `book-request-pairs` server feature.
   */
  @Post('pairs')
  @Auditable({
    action: AuditAction.BookRequestCreate,
    resource: AuditResource.BookRequest,
    getResourceId: (_req, body) => {
      const pair = body as { ebook?: { request?: { id?: number } }; audiobook?: { request?: { id?: number } } } | undefined;
      return pair?.ebook?.request?.id ?? pair?.audiobook?.request?.id;
    },
    description: 'Created an ebook and audiobook book request pair',
  })
  submitPair(@Body() dto: CreateBookRequestPairDto, @CurrentUser() user: RequestUser) {
    return this.service.submitPair(dto, user);
  }

  @Get()
  listMine(@Query() query: ListBookRequestsDto, @CurrentUser() user: RequestUser) {
    return this.service.listMine(query, user);
  }

  @Get('summary')
  getSummary(@CurrentUser() user: RequestUser) {
    return this.service.getSummary(user);
  }

  /**
   * How many rows each view of this list holds under the same filters, so the page can label its
   * sections without loading them. Page, sort, view and grouping are accepted and ignored: every
   * figure is a count of grouped rows, one per view.
   */
  @Get('view-counts')
  getViewCounts(@Query() query: ListBookRequestsDto, @CurrentUser() user: RequestUser) {
    return this.service.getMineViewCounts(query, user);
  }

  /** Every request the list's filters match, in list order and bounded, for "select all matching". */
  @Get('selection')
  getSelection(@Query() query: ListBookRequestsDto, @CurrentUser() user: RequestUser) {
    return this.service.selectMine(query, user);
  }

  /**
   * Counts only, for the same reason `default-destinations` is here: it is instance configuration
   * a requester has to be told about, and the indexer list it comes from is admin-only. Without
   * it a request queued against nothing looks identical to one waiting its turn.
   *
   * Also answers to `ManageAppSettings`, which is the permission the automation tab requires: the
   * one warning that tab exists for is "auto-grab is on and there is nothing to search", and an
   * operator who is not also a requester was silently never shown it.
   */
  @Get('source-status')
  @RequireAnyPermission(Permission.BookRequestAccess, Permission.ManageAppSettings)
  getSourceStatus() {
    return this.service.getSourceStatus();
  }

  /**
   * Instance configuration rather than anything of this user's, but read from the request form,
   * so it is gated on requesting rather than on managing settings.
   */
  @Get('default-destinations')
  getDefaultDestinations() {
    return this.service.getDefaultDestinations();
  }

  /**
   * POST because the payload is a batch of candidates, not an addressable resource. Read-only,
   * so it is not audited.
   */
  @Post('availability')
  @HttpCode(HttpStatus.OK)
  checkAvailability(@Body() dto: CheckAvailabilityDto, @CurrentUser() user: RequestUser) {
    return this.service.checkAvailability(dto.items, user);
  }

  @Get(':id')
  getOne(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser) {
    return this.service.getOne(id, user);
  }

  /**
   * Not audited alongside the decisions: this changes what the request is asking for, not whether
   * it was allowed, and the service logs the before and after either way.
   */
  @Post(':id/language')
  @HttpCode(HttpStatus.OK)
  setLanguage(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateBookRequestLanguageDto, @CurrentUser() user: RequestUser) {
    return this.service.setLanguage(id, dto.language, user);
  }

  @Post(':id/narrator')
  @HttpCode(HttpStatus.OK)
  setNarrator(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateBookRequestNarratorDto, @CurrentUser() user: RequestUser) {
    return this.service.setNarrator(id, dto.narrator, user);
  }

  /**
   * Bulk cancellation, declared before `:id/cancel` for readability; the two paths never collide.
   * Each request's files go only where cancelling that row alone would have taken them.
   */
  @Post('cancel')
  @HttpCode(HttpStatus.OK)
  @Auditable({
    action: AuditAction.BookRequestCancel,
    resource: AuditResource.BookRequest,
    getMeta: (_req, body) => {
      const result = body as { updated?: unknown[]; failed?: unknown[] } | null;
      return { cancelled: result?.updated?.length ?? 0, failed: result?.failed?.length ?? 0 };
    },
    description: 'Cancelled a selection of book requests',
  })
  cancelMany(@Body() dto: BulkBookRequestsDto, @CurrentUser() user: RequestUser) {
    return this.service.cancelMany(dto, user);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @Auditable({
    action: AuditAction.BookRequestCancel,
    resource: AuditResource.BookRequest,
    getResourceId: (req) => Number(req.params.id),
    description: 'Cancelled a book request',
  })
  cancel(@Param('id', ParseIntPipe) id: number, @Body() dto: RemoveDownloadDto, @CurrentUser() user: RequestUser) {
    return this.service.cancel(id, user, dto?.deleteFiles ?? false);
  }

  @Post(':id/downloads/:downloadId/cancel')
  @HttpCode(HttpStatus.OK)
  @Auditable({
    action: AuditAction.BookRequestRemoveDownload,
    resource: AuditResource.BookRequest,
    getResourceId: (req) => Number(req.params.id),
    description: 'Cancelled an active book request download',
  })
  cancelDownload(
    @Param('id', ParseIntPipe) id: number,
    @Param('downloadId', ParseIntPipe) downloadId: number,
    @Body() dto: RemoveDownloadDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.service.cancelDownload(id, downloadId, user, dto?.deleteFiles ?? false);
  }

  /**
   * Leaving a selection of requests somebody else made. Not audited, like leaving one; every id
   * left comes back in `removed`.
   */
  @Post('leave')
  @HttpCode(HttpStatus.OK)
  leaveMany(@Body() dto: BulkBookRequestsDto, @CurrentUser() user: RequestUser) {
    return this.service.leaveMany(dto, user);
  }

  /**
   * Leaving a request somebody else made, which is the way back out of joining one. Not audited
   * for the same reason dismissal is not: it changes nothing anybody else can see.
   */
  @Delete(':id/subscription')
  @HttpCode(HttpStatus.NO_CONTENT)
  unsubscribe(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser) {
    return this.service.unsubscribe(id, user);
  }

  /**
   * Bulk hiding, declared before `:id/dismiss` for readability; the two paths never collide.
   * Not audited: what one person keeps on their own list is not a moderation event.
   */
  @Post('dismiss')
  @HttpCode(HttpStatus.OK)
  dismissMany(@Body() dto: BulkBookRequestsDto, @CurrentUser() user: RequestUser) {
    return this.service.dismissMany(dto, user);
  }

  /**
   * Hiding a settled request from your own list. Not audited: it changes nothing anybody else can
   * see, and a log of who stopped looking at what is noise.
   */
  @Post(':id/dismiss')
  @HttpCode(HttpStatus.OK)
  dismiss(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser) {
    return this.service.dismiss(id, user);
  }

  /** Bulk un-hiding, declared before `:id/restore`; not audited, like dismissal. */
  @Post('restore')
  @HttpCode(HttpStatus.OK)
  restoreMany(@Body() dto: BulkBookRequestsDto, @CurrentUser() user: RequestUser) {
    return this.service.restoreMany(dto, user);
  }

  @Post(':id/restore')
  @HttpCode(HttpStatus.OK)
  restore(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser) {
    return this.service.restore(id, user);
  }
}
