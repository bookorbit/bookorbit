import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Patch, Post, Put, Query } from '@nestjs/common';

import {
  AuditAction,
  Permission,
  type BlockedGenresPage,
  type EntityType,
  type KeptApartPage,
  type LookAlikes,
  type NameChangeResult,
  type NameDeletePreview,
  type NameDeleteResult,
  type NameDetail,
  type NameMergePreview,
  type NameRule,
  type NameRulesPage,
  type NameSplitPreview,
  type NameSplitResult,
  type NamesPage,
  type NamesSummary,
  type NameUndoResult,
  type SameNameGroups,
} from '@bookorbit/types';
import { KeyReadSafe } from '../../../common/decorators/api-key-policy.decorator';
import { Auditable, type AuditRequest } from '../../../common/decorators/auditable.decorator';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../../common/decorators/require-permission.decorator';
import type { RequestUser } from '../../../common/types/request-user';
import { NameRulesService } from '../../name-rules/name-rules.service';
import { EntityTypePipe } from '../entity-type.pipe';
import { NameChangesService } from './name-changes.service';
import {
  BlockedGenreDto,
  CreateNameRuleDto,
  DeleteNamesDto,
  KeepApartDto,
  ListNamesDto,
  MergeNamesDto,
  NameDetailDto,
  NamePairDto,
  NameRuleDto,
  PageQueryDto,
  PreviewMergeDto,
  PreviewSplitDto,
  RememberMergesDto,
  RenameNameDto,
  SearchNamesDto,
  SelectNamesDto,
  SetSortNameDto,
  SplitNamesDto,
  UndoNamesDto,
} from './names.dto';
import { NamesService } from './names.service';

const bodyOf = <T>(req: AuditRequest): Partial<T> => (req.body ?? {}) as Partial<T>;

/** Authors, genres, tags, narrators, series, publishers and languages as names to tidy up. */
@Controller('names')
@RequirePermission(Permission.LibraryEditMetadata)
export class NamesController {
  constructor(
    private readonly names: NamesService,
    private readonly changes: NameChangesService,
    private readonly rules: NameRulesService,
  ) {}

  @Get('summary')
  summary(@CurrentUser() user: RequestUser): Promise<NamesSummary> {
    return this.names.summary(user);
  }

  @Get('kept-apart')
  keptApart(@Query() dto: PageQueryDto, @CurrentUser() user: RequestUser): Promise<KeptApartPage> {
    return this.names.listKeptApart(user, dto.search, dto.page, dto.pageSize);
  }

  @Get('rules')
  @RequirePermission(Permission.LibraryEditMetadata, Permission.ManageLibraries)
  listRules(@Query() dto: PageQueryDto): Promise<NameRulesPage> {
    return this.rules.list(dto.search, dto.page, dto.pageSize);
  }

  @Post('rules')
  @RequirePermission(Permission.LibraryEditMetadata, Permission.ManageLibraries)
  @Auditable({
    action: AuditAction.EntityManagerRuleChange,
    description: (req) => `Remembered ${bodyOf<CreateNameRuleDto>(req).kind} "${bodyOf<CreateNameRuleDto>(req).from}"`,
  })
  createRule(@Body() dto: CreateNameRuleDto, @CurrentUser() user: RequestUser): Promise<NameRule> {
    return this.rules.create(dto.kind, dto.from, dto.to, user.id, dto.createdAt);
  }

  @Put('rules/remember')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(Permission.LibraryEditMetadata, Permission.ManageLibraries)
  @Auditable({
    action: AuditAction.EntityManagerRuleChange,
    description: (req) => `Turned remembering merges ${bodyOf<RememberMergesDto>(req).on ? 'on' : 'off'}`,
  })
  setRemember(@Body() dto: RememberMergesDto): Promise<void> {
    return this.rules.setRemembersMerges(dto.on);
  }

  @Patch('rules/:id')
  @RequirePermission(Permission.LibraryEditMetadata, Permission.ManageLibraries)
  @Auditable({ action: AuditAction.EntityManagerRuleChange, description: (req) => `Changed remembered merge ${req.params.id}` })
  updateRule(@Param('id', ParseIntPipe) id: number, @Body() dto: NameRuleDto, @CurrentUser() user: RequestUser): Promise<NameRule> {
    return this.rules.update(id, dto.from, dto.to, user.id);
  }

  @Delete('rules/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(Permission.LibraryEditMetadata, Permission.ManageLibraries)
  @Auditable({ action: AuditAction.EntityManagerRuleChange, description: (req) => `Forgot remembered merge ${req.params.id}` })
  deleteRule(@Param('id', ParseIntPipe) id: number): Promise<void> {
    return this.rules.forget(id);
  }

  @Get('blocked-genres')
  @RequirePermission(Permission.LibraryEditMetadata, Permission.ManageMetadataConfig)
  listBlocked(@Query() dto: PageQueryDto): Promise<BlockedGenresPage> {
    return this.rules.listBlocked(dto.search, dto.page, dto.pageSize);
  }

  @Post('blocked-genres')
  @RequirePermission(Permission.LibraryEditMetadata, Permission.ManageMetadataConfig)
  @Auditable({ action: AuditAction.EntityManagerGenreBlock, description: (req) => `Blocked genre "${bodyOf<BlockedGenreDto>(req).name}"` })
  block(@Body() dto: BlockedGenreDto, @CurrentUser() user: RequestUser): Promise<NameDeleteResult> {
    return this.changes.blockGenre(user, dto.name);
  }

  @Post('blocked-genres/allow')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(Permission.LibraryEditMetadata, Permission.ManageMetadataConfig)
  @Auditable({ action: AuditAction.EntityManagerGenreBlock, description: (req) => `Allowed genre "${bodyOf<BlockedGenreDto>(req).name}" again` })
  allow(@Body() dto: BlockedGenreDto): Promise<void> {
    return this.rules.allow(dto.name);
  }

  @Post('undo')
  @HttpCode(HttpStatus.OK)
  @Auditable({ action: AuditAction.EntityManagerUndo, description: 'Undid a change to names' })
  undo(@Body() dto: UndoNamesDto, @CurrentUser() user: RequestUser): Promise<NameUndoResult> {
    return this.changes.undo(user, dto.ids);
  }

  @Post('author/sort-name')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Auditable({
    action: AuditAction.EntityManagerSortName,
    getResourceId: (req) => bodyOf<SetSortNameDto>(req).id,
    description: 'Set the sort name of an author',
  })
  setSortName(@Body() dto: SetSortNameDto, @CurrentUser() user: RequestUser): Promise<void> {
    return this.changes.setSortName(user, dto.id, dto.sortName ?? null);
  }

  @Get(':kind')
  list(@Param('kind', EntityTypePipe) kind: EntityType, @Query() dto: ListNamesDto, @CurrentUser() user: RequestUser): Promise<NamesPage> {
    return this.names.list(kind, user, dto);
  }

  @Get(':kind/same')
  sameNames(
    @Param('kind', EntityTypePipe) kind: EntityType,
    @Query() dto: SearchNamesDto,
    @CurrentUser() user: RequestUser,
  ): Promise<SameNameGroups> {
    return this.names.sameNames(kind, user, dto.search);
  }

  @Get(':kind/look-alikes')
  lookAlikes(@Param('kind', EntityTypePipe) kind: EntityType, @Query() dto: PageQueryDto, @CurrentUser() user: RequestUser): Promise<LookAlikes> {
    return this.names.lookAlikes(kind, user, dto.search, dto.page, dto.pageSize);
  }

  @Get(':kind/detail')
  detail(@Param('kind', EntityTypePipe) kind: EntityType, @Query() dto: NameDetailDto, @CurrentUser() user: RequestUser): Promise<NameDetail> {
    return this.names.detail(kind, user, dto.id);
  }

  @Post(':kind/merge/preview')
  @KeyReadSafe()
  @HttpCode(HttpStatus.OK)
  previewMerge(
    @Param('kind', EntityTypePipe) kind: EntityType,
    @Body() dto: PreviewMergeDto,
    @CurrentUser() user: RequestUser,
  ): Promise<NameMergePreview> {
    return this.changes.previewMerge(kind, user, dto.groups);
  }

  @Post(':kind/merge')
  @HttpCode(HttpStatus.OK)
  @Auditable({
    action: AuditAction.EntityManagerMerge,
    description: (req) => `Merged ${bodyOf<MergeNamesDto>(req).groups?.length ?? 0} groups of ${req.params.kind} names`,
  })
  merge(@Param('kind', EntityTypePipe) kind: EntityType, @Body() dto: MergeNamesDto, @CurrentUser() user: RequestUser): Promise<NameChangeResult> {
    return this.changes.merge(kind, user, dto);
  }

  @Post(':kind/rename')
  @HttpCode(HttpStatus.OK)
  @Auditable({
    action: AuditAction.EntityManagerRename,
    description: (req) => `Renamed ${req.params.kind} to "${bodyOf<RenameNameDto>(req).name}"`,
  })
  rename(@Param('kind', EntityTypePipe) kind: EntityType, @Body() dto: RenameNameDto, @CurrentUser() user: RequestUser): Promise<NameChangeResult> {
    return this.changes.rename(kind, user, dto.id, dto.name, dto.updateFiles ?? false);
  }

  @Post(':kind/split/preview')
  @KeyReadSafe()
  @HttpCode(HttpStatus.OK)
  previewSplit(
    @Param('kind', EntityTypePipe) kind: EntityType,
    @Body() dto: PreviewSplitDto,
    @CurrentUser() user: RequestUser,
  ): Promise<NameSplitPreview> {
    return this.changes.previewSplit(kind, user, dto.splits);
  }

  @Post(':kind/split')
  @HttpCode(HttpStatus.OK)
  @Auditable({
    action: AuditAction.EntityManagerSplit,
    getResourceId: (req) => (bodyOf<SplitNamesDto>(req).splits?.length === 1 ? bodyOf<SplitNamesDto>(req).splits![0]!.id : undefined),
    description: (req, result) => `Split ${(result as NameSplitResult | undefined)?.splits ?? 0} ${req.params.kind} names`,
  })
  split(@Param('kind', EntityTypePipe) kind: EntityType, @Body() dto: SplitNamesDto, @CurrentUser() user: RequestUser): Promise<NameSplitResult> {
    return this.changes.split(kind, user, dto);
  }

  @Post(':kind/delete/preview')
  @KeyReadSafe()
  @HttpCode(HttpStatus.OK)
  previewDelete(
    @Param('kind', EntityTypePipe) kind: EntityType,
    @Body() dto: SelectNamesDto,
    @CurrentUser() user: RequestUser,
  ): Promise<NameDeletePreview> {
    return this.changes.previewDelete(kind, user, dto);
  }

  @Post(':kind/delete')
  @HttpCode(HttpStatus.OK)
  @Auditable({
    action: AuditAction.EntityManagerDelete,
    description: (req, result) => `Deleted ${(result as NameDeleteResult | undefined)?.deleted ?? 0} ${req.params.kind} names`,
  })
  delete(@Param('kind', EntityTypePipe) kind: EntityType, @Body() dto: DeleteNamesDto, @CurrentUser() user: RequestUser): Promise<NameDeleteResult> {
    return this.changes.delete(kind, user, dto);
  }

  @Post(':kind/keep-apart')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Auditable({ action: AuditAction.EntityManagerDismiss, description: (req) => `Kept ${req.params.kind} names apart` })
  keepApart(@Param('kind', EntityTypePipe) kind: EntityType, @Body() dto: KeepApartDto, @CurrentUser() user: RequestUser): Promise<void> {
    return this.names.keepApart(kind, user, dto.pairs);
  }

  @Post(':kind/match-again')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Auditable({ action: AuditAction.EntityManagerUndismiss, description: (req) => `Matches two ${req.params.kind} names again` })
  matchAgain(@Param('kind', EntityTypePipe) kind: EntityType, @Body() dto: NamePairDto, @CurrentUser() user: RequestUser): Promise<void> {
    return this.names.matchAgain(kind, user, dto.a, dto.b);
  }
}
