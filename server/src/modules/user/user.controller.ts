import { Permission } from '@bookorbit/types';
import { AuditAction, AuditResource } from '@bookorbit/types';
import {
  Body,
  BadRequestException,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { createReadStream } from 'fs';
import { stat } from 'fs/promises';

import { InteractiveOnly } from '../../common/decorators/api-key-policy.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import { Auditable } from '../../common/decorators/auditable.decorator';
import { ForbidPermission } from '../../common/decorators/forbid-permission.decorator';
import type { MultipartRequest } from '../../common/types/multipart-request';
import type { RequestUser } from '../../common/types/request-user';
import { CreateUserDto } from './dto/create-user.dto';
import { CreateSharedUserDto } from './dto/create-shared-user.dto';
import { ListUsersDto } from './dto/list-users.dto';
import { SetLibrariesDto } from './dto/set-libraries.dto';
import { SetPermissionsDto } from './dto/set-permissions.dto';
import { SetSuperuserDto } from './dto/set-superuser.dto';
import { SetContentFiltersDto } from './dto/set-content-filters.dto';
import { UpdateMeDto } from './dto/update-me.dto';
import { UpdateMeSettingsDto } from './dto/update-me-settings.dto';
import { UpdateReaderStorageModeDto } from './dto/update-reader-storage-mode.dto';
import { UpdateThemeStorageModeDto } from './dto/update-theme-storage-mode.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { UpdateSeriesCollapsePreferencesDto } from './dto/update-series-collapse-preferences.dto';
import { MAX_USER_AVATAR_BYTES } from './user-avatar.service';
import { UserAvatarService } from './user-avatar.service';
import { UserService } from './user.service';

@Controller('users')
export class UserController {
  constructor(
    private readonly userService: UserService,
    private readonly userAvatarService: UserAvatarService,
  ) {}

  @Get()
  @RequirePermission(Permission.ManageUsers)
  findAll(@Query() query: ListUsersDto) {
    return this.userService.findAll(query);
  }

  // Must be before :id routes to avoid named segments being parsed as ints
  @Get('summary')
  @RequirePermission(Permission.ManageUsers)
  summary() {
    return this.userService.summary();
  }

  @Get('attention')
  @RequirePermission(Permission.ManageUsers)
  findNeedingAttention() {
    return this.userService.findNeedingAttention();
  }

  @Get('assignable')
  @RequirePermission(Permission.ManageLibraries)
  findAssignable() {
    return this.userService.findAssignable();
  }

  @Patch('me')
  @InteractiveOnly()
  @ForbidPermission(Permission.DemoRestricted, 'Demo-restricted account cannot edit account settings')
  @Auditable({
    action: AuditAction.UserSelfUpdate,
    resource: AuditResource.User,
    getResourceId: (req) => (req as unknown as { user?: { id: number } }).user?.id,
    description: () => `User updated their own profile`,
  })
  updateMe(@CurrentUser() user: RequestUser, @Body() dto: UpdateMeDto) {
    return this.userService.updateMe(user.id, dto);
  }

  @Patch('me/settings')
  updateMySettings(@CurrentUser() user: RequestUser, @Body() dto: UpdateMeSettingsDto) {
    return this.userService.updateMySettings(user, dto);
  }

  @Patch('me/reader-storage-mode')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ForbidPermission(Permission.DemoRestricted, 'Demo-restricted account cannot change reader storage mode')
  updateReaderStorageMode(@CurrentUser() user: RequestUser, @Body() dto: UpdateReaderStorageModeDto) {
    return this.userService.updateReaderStorageMode(user.id, dto.sync);
  }

  @Patch('me/theme-storage-mode')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ForbidPermission(Permission.DemoRestricted, 'Demo-restricted account cannot change theme storage mode')
  updateThemeStorageMode(@CurrentUser() user: RequestUser, @Body() dto: UpdateThemeStorageModeDto) {
    return this.userService.updateThemeStorageMode(user.id, dto.sync);
  }

  @Patch('me/series-collapse-preferences')
  @HttpCode(HttpStatus.NO_CONTENT)
  updateSeriesCollapsePreferences(@CurrentUser() user: RequestUser, @Body() dto: UpdateSeriesCollapsePreferencesDto) {
    return this.userService.updateSeriesCollapsePreferences(user.id, dto);
  }

  @Post('me/avatar')
  @ForbidPermission(Permission.DemoRestricted, 'Demo-restricted account cannot edit account settings')
  @Auditable({
    action: AuditAction.UserSelfUpdate,
    resource: AuditResource.User,
    getResourceId: (req) => (req as unknown as { user?: { id: number } }).user?.id,
    description: () => 'User uploaded a profile picture',
  })
  async uploadMyAvatar(@CurrentUser() user: RequestUser, @Req() req: MultipartRequest) {
    let data;
    try {
      data = await req.file({ limits: { fileSize: MAX_USER_AVATAR_BYTES } });
    } catch (error) {
      if (isMultipartFileTooLargeError(error)) {
        throw new BadRequestException('Image exceeds 5 MB limit');
      }
      throw error;
    }
    if (!data) throw new BadRequestException('No file provided');
    let buffer: Buffer;
    try {
      buffer = await data.toBuffer();
    } catch (error) {
      if (isMultipartFileTooLargeError(error)) {
        throw new BadRequestException('Image exceeds 5 MB limit');
      }
      throw error;
    }
    return this.userAvatarService.uploadOwnAvatar(user, buffer, data.mimetype);
  }

  @Delete('me/avatar')
  @ForbidPermission(Permission.DemoRestricted, 'Demo-restricted account cannot edit account settings')
  @Auditable({
    action: AuditAction.UserSelfUpdate,
    resource: AuditResource.User,
    getResourceId: (req) => (req as unknown as { user?: { id: number } }).user?.id,
    description: () => 'User removed their profile picture',
  })
  deleteMyAvatar(@CurrentUser() user: RequestUser) {
    return this.userAvatarService.removeOwnAvatar(user);
  }

  @Get(':id')
  @RequirePermission(Permission.ManageUsers)
  findById(@Param('id', ParseIntPipe) id: number) {
    return this.userService.findById(id);
  }

  @Get(':id/avatar')
  async getAvatar(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseIntPipe) id: number,
    @Res() reply: FastifyReply,
    @Headers('if-none-match') ifNoneMatch?: string,
  ) {
    const avatarPath = await this.userAvatarService.getAvatarPath(user, id);
    if (!avatarPath) {
      reply.status(404).send({ message: `No avatar for user ${id}` });
      return;
    }

    const { mtimeMs } = await stat(avatarPath);
    const etag = `"${Math.floor(mtimeMs)}"`;
    if (ifNoneMatch === etag) {
      reply.status(304).send();
      return;
    }

    reply.header('Cache-Control', 'no-cache');
    reply.header('ETag', etag);
    reply.type('image/jpeg');
    reply.send(createReadStream(avatarPath));
  }

  @Post()
  @InteractiveOnly()
  @RequirePermission(Permission.ManageUsers)
  @Auditable({
    action: AuditAction.UserCreate,
    resource: AuditResource.User,
    getResourceId: (_, res: unknown) => (res as { id?: number })?.id,
    description: (_, res: unknown) => `Created user '${(res as { username?: string })?.username ?? 'unknown'}'`,
  })
  createUser(@Body() dto: CreateUserDto) {
    return this.userService.createUser(dto);
  }

  @Post('shared')
  @RequirePermission(Permission.ManageUsers)
  @Auditable({
    action: AuditAction.UserCreate,
    resource: AuditResource.User,
    getResourceId: (_, res: unknown) => (res as { id?: number })?.id,
    description: (_, res: unknown) => `Created shared user '${(res as { username?: string })?.username ?? 'unknown'}'`,
  })
  createSharedUser(@Body() dto: CreateSharedUserDto, @CurrentUser() requestingUser: RequestUser) {
    if (!requestingUser.isSuperuser) {
      throw new BadRequestException('Only superusers can create shared accounts');
    }
    return this.userService.createSharedUser(dto);
  }

  @Get(':id/kindle-recipients')
  @RequirePermission(Permission.ManageUsers)
  recentKindleRecipients(@Param('id', ParseIntPipe) id: number, @CurrentUser() requester: RequestUser) {
    return this.userService.recentKindleRecipients(id, requester);
  }

  @Patch(':id')
  @RequirePermission(Permission.ManageUsers)
  @Auditable({
    action: AuditAction.UserUpdate,
    resource: AuditResource.User,
    getResourceId: (req) => parseInt(req.params['id'] as string, 10),
    description: (req) => `Updated user #${req.params['id']}`,
  })
  updateUser(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateUserDto, @CurrentUser() requestingUser: RequestUser) {
    return this.userService.updateUser(id, dto, requestingUser);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(Permission.ManageUsers)
  @Auditable({
    action: AuditAction.UserDelete,
    resource: AuditResource.User,
    getResourceId: (req) => parseInt(req.params['id'] as string, 10),
    description: (req) => `Deleted user #${req.params['id']}`,
  })
  deleteUser(@Param('id', ParseIntPipe) id: number, @CurrentUser() requestingUser: RequestUser) {
    return this.userService.deleteUser(id, requestingUser);
  }

  @Put(':id/permissions')
  @InteractiveOnly()
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(Permission.ManageUsers)
  @Auditable({
    action: AuditAction.UserPermissionSet,
    resource: AuditResource.User,
    getResourceId: (req) => parseInt(req.params['id'] as string, 10),
    description: (req) => `Updated permissions for user #${req.params['id']}`,
  })
  setPermissions(@Param('id', ParseIntPipe) id: number, @Body() dto: SetPermissionsDto, @CurrentUser() requestingUser: RequestUser) {
    return this.userService.setPermissions(id, dto, requestingUser);
  }

  @Put(':id/superuser')
  @InteractiveOnly()
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(Permission.ManageUsers)
  @Auditable({
    action: (req) => ((req.body as SetSuperuserDto).isSuperuser ? AuditAction.UserSuperuserEnable : AuditAction.UserSuperuserDisable),
    resource: AuditResource.User,
    getResourceId: (req) => parseInt(req.params['id'] as string, 10),
    description: (req) => {
      const body = req.body as { isSuperuser?: boolean };
      const action = body?.isSuperuser ? 'Enabled' : 'Disabled';
      return `${action} superuser for user #${req.params['id']}`;
    },
  })
  setSuperuser(@Param('id', ParseIntPipe) id: number, @Body() dto: SetSuperuserDto, @CurrentUser() requestingUser: RequestUser) {
    return this.userService.setSuperuser(id, dto.isSuperuser, requestingUser);
  }

  @Get(':id/libraries')
  @RequirePermission(Permission.ManageUsers)
  getLibraries(@Param('id', ParseIntPipe) id: number) {
    return this.userService.getLibraryIds(id);
  }

  @Get(':id/library-access')
  @RequirePermission(Permission.ManageUsers)
  getLibraryGrants(@Param('id', ParseIntPipe) id: number) {
    return this.userService.getLibraryGrants(id);
  }

  @Put(':id/libraries')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(Permission.ManageUsers)
  @Auditable({
    action: AuditAction.UserUpdate,
    resource: AuditResource.User,
    getResourceId: (req) => parseInt(req.params['id'] as string, 10),
    description: (req) => `Updated library access for user #${req.params['id']}`,
  })
  setLibraries(@Param('id', ParseIntPipe) id: number, @Body() dto: SetLibrariesDto, @CurrentUser() requestingUser: RequestUser) {
    return this.userService.setLibraries(id, dto.libraryIds, requestingUser);
  }

  @Post(':id/reset-password')
  @InteractiveOnly()
  @RequirePermission(Permission.ManageUsers)
  @Auditable({
    action: AuditAction.AuthPasswordAdminReset,
    resource: AuditResource.User,
    getResourceId: (req) => parseInt(req.params['id'] as string, 10),
    description: (req) => `Admin reset password for user #${req.params['id']}`,
  })
  adminResetPassword(@Param('id', ParseIntPipe) id: number, @CurrentUser() requestingUser: RequestUser) {
    return this.userService.adminResetPassword(id, requestingUser);
  }

  @Post(':id/unlock')
  @RequirePermission(Permission.ManageUsers)
  @Auditable({
    action: AuditAction.UserUnlock,
    resource: AuditResource.User,
    getResourceId: (req) => parseInt(req.params['id'] as string, 10),
    description: (req) => `Cleared login lockout for user #${req.params['id']}`,
  })
  unlockUser(@Param('id', ParseIntPipe) id: number, @CurrentUser() requestingUser: RequestUser) {
    return this.userService.unlockUser(id, requestingUser);
  }

  @Get('me/content-filters')
  getMyContentFilters(@CurrentUser() user: RequestUser) {
    return this.userService.getContentFilters(user.id, user);
  }

  @Get(':id/content-filters')
  @RequirePermission(Permission.ManageUsers)
  getContentFilters(@Param('id', ParseIntPipe) id: number, @CurrentUser() requestingUser: RequestUser) {
    return this.userService.getContentFilters(id, requestingUser);
  }

  @Put(':id/content-filters')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission(Permission.ManageUsers)
  @Auditable({
    action: AuditAction.UserContentFiltersSet,
    resource: AuditResource.User,
    getResourceId: (req) => parseInt(req.params['id'] as string, 10),
    description: (req) => `Updated content filters for user #${req.params['id']}`,
  })
  setContentFilters(@Param('id', ParseIntPipe) id: number, @Body() dto: SetContentFiltersDto, @CurrentUser() requestingUser: RequestUser) {
    return this.userService.setContentFilters(id, dto, requestingUser);
  }
}

function isMultipartFileTooLargeError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const value = error as { code?: unknown; statusCode?: unknown; message?: unknown };
  if (value.code === 'FST_REQ_FILE_TOO_LARGE') {
    return true;
  }
  return value.statusCode === 413 && typeof value.message === 'string' && value.message.toLowerCase().includes('file too large');
}
