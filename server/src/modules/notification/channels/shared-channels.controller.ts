import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Ip, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { AuditAction, AuditResource, Permission, type SharedChannel } from '@bookorbit/types';

import { InteractiveOnly } from '../../../common/decorators/api-key-policy.decorator';
import { Auditable } from '../../../common/decorators/auditable.decorator';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../../common/decorators/require-permission.decorator';
import type { RequestUser } from '../../../common/types/request-user';
import { ChannelConfigService } from './channel-config.service';
import { ListDeliveriesDto } from './dto/list-deliveries.dto';
import { CreateSharedChannelDto, TestSharedChannelDto, UpdateSharedChannelDto } from './dto/shared-channel.dto';
import { TelegramChatsDto } from './dto/telegram.dto';
import { TelegramChatsService } from './telegram-chats.service';

const channelMeta = (_req: unknown, res: unknown) => {
  const channel = res as SharedChannel | undefined;
  return { service: channel?.service, status: channel?.status };
};
const channelId = (_req: unknown, res: unknown) => (res as SharedChannel | undefined)?.id;
const channelName = (res: unknown) => (res as SharedChannel | undefined)?.name ?? 'unknown';

/**
 * The channels that belong to the server. A signed-in session only: an API key must not be able to
 * send what happens in BookOrbit somewhere else.
 */
@Controller('notification-channels/shared')
@RequirePermission(Permission.ManageAppSettings)
@InteractiveOnly()
export class SharedChannelsController {
  constructor(
    private readonly service: ChannelConfigService,
    private readonly telegram: TelegramChatsService,
  ) {}

  @Get()
  list(@CurrentUser() user: RequestUser) {
    return this.service.listShared(user);
  }

  @Post()
  @Auditable({
    action: AuditAction.NotificationChannelCreate,
    resource: AuditResource.NotificationChannel,
    getResourceId: channelId,
    getMeta: channelMeta,
    description: (_req, res) => `Added notification channel '${channelName(res)}'`,
  })
  create(@Body() dto: CreateSharedChannelDto, @CurrentUser() user: RequestUser, @Ip() ip: string) {
    return this.service.createShared(dto, user, ip);
  }

  @Post('test')
  @HttpCode(HttpStatus.OK)
  test(@Body() dto: TestSharedChannelDto, @CurrentUser() user: RequestUser) {
    return this.service.testShared(dto, user);
  }

  @Post('telegram/chats')
  @HttpCode(HttpStatus.OK)
  listTelegramChats(@Body() dto: TelegramChatsDto, @CurrentUser() user: RequestUser) {
    return this.telegram.list(dto, null, user);
  }

  @Get('deliveries')
  listDeliveries(@Query() dto: ListDeliveriesDto, @CurrentUser() user: RequestUser) {
    return this.service.listSharedDeliveries(dto, user);
  }

  @Post('deliveries/:id/resend')
  @HttpCode(HttpStatus.OK)
  resend(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: RequestUser) {
    return this.service.resendShared(id, user);
  }

  @Patch(':id')
  @Auditable({
    action: AuditAction.NotificationChannelUpdate,
    resource: AuditResource.NotificationChannel,
    getResourceId: channelId,
    // Which settings came along, never what they say.
    getMeta: (req, res) => ({ ...channelMeta(req, res), fields: Object.keys((req.body as Record<string, unknown> | undefined) ?? {}) }),
    description: (_req, res) => `Changed notification channel '${channelName(res)}'`,
  })
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateSharedChannelDto, @CurrentUser() user: RequestUser, @Ip() ip: string) {
    return this.service.updateShared(id, dto, user, ip);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Auditable({
    action: AuditAction.NotificationChannelDelete,
    resource: AuditResource.NotificationChannel,
    getResourceId: (req) => Number(req.params.id),
    description: (req) => `Deleted notification channel #${req.params.id}`,
  })
  async delete(@Param('id', ParseIntPipe) id: number): Promise<void> {
    await this.service.deleteShared(id);
  }
}
