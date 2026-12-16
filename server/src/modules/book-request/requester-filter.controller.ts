import { Body, Controller, Get, Post, Put, Query } from '@nestjs/common';
import { AuditAction, AuditResource, Permission } from '@bookorbit/types';

import { Auditable } from '../../common/decorators/auditable.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { UpdateBooleanSettingDto } from '../app-settings/dto/update-boolean-setting.dto';
import { ListRequesterOptionsDto } from './dto/list-requester-options.dto';
import { AssignBookRequesterDto } from './dto/assign-book-requester.dto';
import { RequesterFilterService } from './requester-filter.service';

@Controller('requester-filter')
export class RequesterFilterController {
  constructor(private readonly service: RequesterFilterService) {}

  @Get()
  options(@CurrentUser() user: RequestUser, @Query() query: ListRequesterOptionsDto) {
    return this.service.options(user, query.search ?? null);
  }

  @Get('assignable')
  @RequirePermission(Permission.ManageAppSettings)
  assignable(@Query() query: ListRequesterOptionsDto) {
    return this.service.assignable(query.search ?? null);
  }

  @Post('assign')
  @RequirePermission(Permission.ManageAppSettings)
  @Auditable({ action: AuditAction.BookBulkSetMetadata, resource: AuditResource.Book, description: 'Assigned book requester' })
  assign(@Body() dto: AssignBookRequesterDto, @CurrentUser() user: RequestUser) {
    return this.service.assign(dto.bookIds, dto.userId, user);
  }

  @Put()
  @RequirePermission(Permission.ManageAppSettings)
  @Auditable({ action: AuditAction.AppSettingsUpdate, resource: AuditResource.AppSettings, description: 'Updated requester filter visibility' })
  update(@Body() dto: UpdateBooleanSettingDto) {
    return this.service.update(dto.enabled);
  }
}
