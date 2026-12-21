import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';

import { Permission, AuditAction, AuditResource, type InvitationLifetimeSetting } from '@bookorbit/types';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import { Auditable } from '../../common/decorators/auditable.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { AppSettingsService } from './app-settings.service';
import { OidcProviderService } from './oidc-provider.service';
import { UpdateAppSettingDto } from './dto/update-app-setting.dto';
import { UpdateFilePatternDto } from './dto/update-file-pattern.dto';
import { UpdateBooleanSettingDto } from './dto/update-boolean-setting.dto';
import { UpdateApiKeySettingsDto } from './dto/update-api-key-settings.dto';
import { UpdateDefaultLibraryAccessDto } from './dto/update-default-library-access.dto';
import { CreateOidcProviderDto } from './dto/create-oidc-provider.dto';
import { UpdateOidcProviderDto } from './dto/update-oidc-provider.dto';
import { CreateGroupMappingDto } from './dto/create-group-mapping.dto';
import { UpdateGroupMappingDto } from './dto/update-group-mapping.dto';

import { InteractiveOnly } from '../../common/decorators/api-key-policy.decorator';
import { UpdateInvitationLifetimeDto } from './dto/update-invitation-lifetime.dto';
import { UpdateStartingPermissionsDto } from './dto/update-starting-permissions.dto';

/**
 * An OIDC provider decides who may sign in as which local account: with local linking on, whoever
 * controls the provider can authenticate as any existing user, a superuser included. That makes
 * writing one an account-takeover capability, so `ManageAppSettings` is the wrong bar, the same way
 * it is for installing an indexer plugin. Enforced here and not only hidden in the UI.
 */
function assertSuperuser(user: RequestUser): void {
  if (!user.isSuperuser) throw new ForbiddenException('Only administrators can manage single sign-on providers');
}

@Controller('app-settings')
@RequirePermission(Permission.ManageAppSettings)
export class AppSettingsController {
  constructor(
    private readonly appSettingsService: AppSettingsService,
    private readonly oidcProviderService: OidcProviderService,
  ) {}

  @Get()
  listSettings() {
    return this.appSettingsService.listSettings();
  }

  @Patch(':key')
  @HttpCode(HttpStatus.OK)
  @Auditable({
    action: AuditAction.AppSettingsUpdate,
    resource: AuditResource.AppSettings,
    description: (req) => `Updated app setting '${req.params['key']}'`,
  })
  update(@Param('key') key: string, @Body() dto: UpdateAppSettingDto) {
    return this.appSettingsService.update(key, dto.value);
  }

  @Get('upload-pattern')
  async getUploadPattern() {
    return { pattern: await this.appSettingsService.getUploadPattern() };
  }

  @Put('upload-pattern')
  @HttpCode(HttpStatus.OK)
  @Auditable({ action: AuditAction.AppSettingsUpdate, resource: AuditResource.AppSettings, description: 'Updated upload file pattern' })
  async setUploadPattern(@Body() dto: UpdateFilePatternDto) {
    await this.appSettingsService.setUploadPattern(dto.pattern);
    return { pattern: dto.pattern };
  }

  @Get('upload-pattern-folder')
  async getUploadPatternBookPerFolder() {
    return { pattern: await this.appSettingsService.getUploadPatternBookPerFolder() };
  }

  @Put('upload-pattern-folder')
  @HttpCode(HttpStatus.OK)
  @Auditable({
    action: AuditAction.AppSettingsUpdate,
    resource: AuditResource.AppSettings,
    description: 'Updated upload file pattern for folder-as-book libraries',
  })
  async setUploadPatternBookPerFolder(@Body() dto: UpdateFilePatternDto) {
    await this.appSettingsService.setUploadPatternBookPerFolder(dto.pattern);
    return { pattern: dto.pattern };
  }

  @Get('download-pattern')
  async getDownloadPattern() {
    return { pattern: await this.appSettingsService.getDownloadPattern() };
  }

  @Put('download-pattern')
  @HttpCode(HttpStatus.OK)
  @Auditable({ action: AuditAction.AppSettingsUpdate, resource: AuditResource.AppSettings, description: 'Updated download file pattern' })
  async setDownloadPattern(@Body() dto: UpdateFilePatternDto) {
    await this.appSettingsService.setDownloadPattern(dto.pattern);
    return { pattern: dto.pattern };
  }

  @Get('cross-platform-path-sanitization')
  async getCrossPlatformPathSanitization() {
    return { enabled: await this.appSettingsService.isCrossPlatformPathSanitizationEnabled() };
  }

  @Put('cross-platform-path-sanitization')
  @HttpCode(HttpStatus.OK)
  @Auditable({
    action: AuditAction.AppSettingsUpdate,
    resource: AuditResource.AppSettings,
    description: 'Updated cross-platform path sanitization setting',
  })
  async setCrossPlatformPathSanitization(@Body() dto: UpdateBooleanSettingDto) {
    await this.appSettingsService.setCrossPlatformPathSanitizationEnabled(dto.enabled);
    return { enabled: dto.enabled };
  }

  @Get('api-keys')
  getApiKeySettings() {
    return this.appSettingsService.getApiKeySettings();
  }

  @Put('api-keys')
  @HttpCode(HttpStatus.OK)
  @Auditable({ action: AuditAction.AppSettingsUpdate, resource: AuditResource.AppSettings, description: 'Updated API key settings' })
  updateApiKeySettings(@Body() dto: UpdateApiKeySettingsDto) {
    return this.appSettingsService.updateApiKeySettings({ enabled: dto.enabled, maxLifetimeDays: dto.maxLifetimeDays });
  }

  @Get('invitation-lifetime')
  @RequirePermission(Permission.ManageUsers)
  async getInvitationLifetime(): Promise<InvitationLifetimeSetting> {
    return { minutes: await this.appSettingsService.getInvitationLifetimeMinutes() };
  }

  @Put('invitation-lifetime')
  @InteractiveOnly()
  @RequirePermission(Permission.ManageUsers)
  @Auditable({ action: AuditAction.AppSettingsUpdate, resource: AuditResource.AppSettings, description: 'Updated invitation link lifetime' })
  async setInvitationLifetime(@Body() dto: UpdateInvitationLifetimeDto): Promise<InvitationLifetimeSetting> {
    await this.appSettingsService.setInvitationLifetimeMinutes(dto.minutes);
    return { minutes: dto.minutes };
  }

  @Get('starting-permissions')
  @RequirePermission(Permission.ManageUsers)
  getStartingPermissions() {
    return this.appSettingsService.getStartingPermissions();
  }

  @Put('starting-permissions')
  @InteractiveOnly()
  @RequirePermission(Permission.ManageUsers)
  @Auditable({
    action: AuditAction.AppSettingsUpdate,
    resource: AuditResource.AppSettings,
    description: 'Updated starting permissions for admin-created accounts',
  })
  setStartingPermissions(@Body() dto: UpdateStartingPermissionsDto) {
    return this.appSettingsService.setStartingPermissions(dto.permissionNames);
  }

  @Get('default-library-access')
  @RequirePermission(Permission.ManageUsers)
  getDefaultLibraryAccess() {
    return this.appSettingsService.getDefaultLibraryAccess();
  }

  @Put('default-library-access')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(Permission.ManageUsers)
  @Auditable({
    action: AuditAction.AppSettingsUpdate,
    resource: AuditResource.AppSettings,
    description: 'Updated default library access',
  })
  setDefaultLibraryAccess(@Body() dto: UpdateDefaultLibraryAccessDto) {
    return this.appSettingsService.setDefaultLibraryAccess({ libraryIds: dto.libraryIds });
  }

  // --- OIDC Provider CRUD ---

  @Public()
  @Get('oidc/providers/public')
  async getOidcProvidersPublic() {
    const providers = await this.oidcProviderService.findEnabled();
    return providers.map((p) => ({
      slug: p.slug,
      displayName: p.displayName,
      enabled: p.enabled,
      iconUrl: p.iconUrl,
      clientId: p.clientId,
      scopes: p.scopes,
    }));
  }

  @Get('oidc/providers')
  async listOidcProviders(@CurrentUser() user: RequestUser) {
    assertSuperuser(user);
    const providers = await this.oidcProviderService.findAll();
    return providers.map((provider) => ({ ...provider, clientSecret: provider.clientSecret ? '***' : '' }));
  }

  @Get('oidc/providers/:slug')
  async getOidcProvider(@CurrentUser() user: RequestUser, @Param('slug') slug: string) {
    assertSuperuser(user);
    const provider = await this.oidcProviderService.findBySlugOrFail(slug);
    return { ...provider, clientSecret: provider.clientSecret ? '***' : '' };
  }

  @Post('oidc/providers')
  @HttpCode(HttpStatus.CREATED)
  @Auditable({
    action: AuditAction.AppSettingsUpdate,
    resource: AuditResource.AppSettings,
    description: (req) => {
      const slug = (req.body as Record<string, unknown> | undefined)?.slug;
      return `Created OIDC provider '${typeof slug === 'string' ? slug : 'unknown'}'`;
    },
  })
  createOidcProvider(@CurrentUser() user: RequestUser, @Body() dto: CreateOidcProviderDto) {
    assertSuperuser(user);
    return this.oidcProviderService.create(dto);
  }

  @Put('oidc/providers/:slug')
  @Auditable({
    action: AuditAction.AppSettingsUpdate,
    resource: AuditResource.AppSettings,
    description: (req) => `Updated OIDC provider '${req.params['slug']}'`,
  })
  updateOidcProvider(@CurrentUser() user: RequestUser, @Param('slug') slug: string, @Body() dto: UpdateOidcProviderDto) {
    assertSuperuser(user);
    return this.oidcProviderService.update(slug, dto);
  }

  @Delete('oidc/providers/:slug')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Auditable({
    action: AuditAction.AppSettingsUpdate,
    resource: AuditResource.AppSettings,
    description: (req) => `Deleted OIDC provider '${req.params['slug']}'`,
  })
  deleteOidcProvider(@CurrentUser() user: RequestUser, @Param('slug') slug: string) {
    assertSuperuser(user);
    return this.oidcProviderService.remove(slug);
  }

  @Post('oidc/providers/:slug/test')
  @HttpCode(HttpStatus.OK)
  async testOidcProviderConnection(@CurrentUser() user: RequestUser, @Param('slug') slug: string, @Query('issuerUri') issuerUri?: string) {
    assertSuperuser(user);
    const uri = issuerUri || (await this.oidcProviderService.findBySlugOrFail(slug)).issuerUri;
    return this.oidcProviderService.testConnection(uri);
  }

  @Put('oidc/providers/reorder')
  @HttpCode(HttpStatus.OK)
  @Auditable({ action: AuditAction.AppSettingsUpdate, resource: AuditResource.AppSettings, description: 'Reordered OIDC providers' })
  reorderOidcProviders(@CurrentUser() user: RequestUser, @Body() body: { slugs: string[] }) {
    assertSuperuser(user);
    return this.oidcProviderService.reorder(body.slugs);
  }

  // --- Provider-scoped group mappings ---

  @Get('oidc/providers/:slug/group-mappings')
  listProviderGroupMappings(@CurrentUser() user: RequestUser, @Param('slug') slug: string) {
    assertSuperuser(user);
    return this.oidcProviderService.listGroupMappings(slug);
  }

  @Post('oidc/providers/:slug/group-mappings')
  @HttpCode(HttpStatus.CREATED)
  createProviderGroupMapping(@CurrentUser() user: RequestUser, @Param('slug') slug: string, @Body() dto: CreateGroupMappingDto) {
    assertSuperuser(user);
    return this.oidcProviderService.createGroupMapping(slug, dto.oidcGroupClaim, dto.permissionName);
  }

  @Put('oidc/providers/:slug/group-mappings/:id')
  @HttpCode(HttpStatus.OK)
  updateProviderGroupMapping(
    @CurrentUser() user: RequestUser,
    @Param('slug') slug: string,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateGroupMappingDto,
  ) {
    assertSuperuser(user);
    return this.oidcProviderService.updateGroupMapping(slug, id, dto.permissionName);
  }

  @Delete('oidc/providers/:slug/group-mappings/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteProviderGroupMapping(@CurrentUser() user: RequestUser, @Param('slug') slug: string, @Param('id', ParseIntPipe) id: number) {
    assertSuperuser(user);
    return this.oidcProviderService.deleteGroupMapping(slug, id);
  }
}
